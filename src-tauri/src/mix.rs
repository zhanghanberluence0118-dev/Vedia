//! One independent sound check at a time. Cancellation never touches MP4
//! rendering. Registration lasts through the worker's cleanup, including a
//! window disappearing before its IPC response can be delivered.
use crate::{
    error::VediaError,
    jobs::single::{Error as JobError, Slot, Task},
    timeutil::new_id,
};

#[derive(Default, Clone)]
pub(crate) struct MixJobs(Slot);

fn mix_job_error(error: JobError) -> VediaError {
    match error {
        JobError::Busy | JobError::Unavailable => {
            VediaError::new("mix_busy", "已有峰值检查正在进行，请稍后重试。")
        }
        JobError::Cancelled => VediaError::new("cancelled", "已停止检查混音峰值。"),
    }
}

impl MixJobs {
    fn begin(&self, id: Option<String>) -> Result<Task, VediaError> {
        self.0
            .begin(id.unwrap_or_else(new_id))
            .map_err(mix_job_error)
    }

    fn cancel(&self, id: String) -> Result<(), VediaError> {
        self.0.cancel(&id).map_err(mix_job_error)
    }
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub(crate) async fn analyze_mix(
    project: crate::model::Project,
    range: Option<crate::media::RenderRange>,
    job_id: Option<String>,
    jobs: tauri::State<'_, MixJobs>,
) -> Result<crate::media::MixAnalysis, VediaError> {
    let task = jobs.begin(job_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        crate::media::analyze_mix(&project, range, &task.cancel)
    })
    .await
    .map_err(|_| VediaError::new("mix_failed", "未能完成峰值检查，请稍后重试。"))?
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub(crate) fn cancel_mix(
    job_id: String,
    jobs: tauri::State<'_, MixJobs>,
) -> Result<(), VediaError> {
    jobs.cancel(job_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::Ordering;

    #[test]
    fn cancellations_are_scoped_to_their_job_even_when_the_request_arrives_first() {
        let jobs = MixJobs::default();
        jobs.cancel("early".into()).unwrap();
        assert_eq!(
            jobs.begin(Some("early".into())).err().unwrap().code,
            "cancelled"
        );
        let first = jobs.begin(Some("first".into())).unwrap();
        assert_eq!(jobs.begin(None).err().unwrap().code, "mix_busy");
        jobs.cancel("other".into()).unwrap();
        assert!(!first.cancel.load(Ordering::Acquire));
        jobs.cancel("first".into()).unwrap();
        assert!(first.cancel.load(Ordering::Acquire));
        drop(first);
        assert!(jobs.begin(None).is_ok());
    }
}
