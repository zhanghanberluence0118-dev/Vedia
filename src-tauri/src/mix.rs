//! One independent sound check at a time. Cancellation never touches MP4
//! rendering. Registration lasts through the worker's cleanup, including a
//! window disappearing before its IPC response can be delivered.
use crate::{error::VediaError, timeutil::new_id};
use std::{
    collections::VecDeque,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};

#[derive(Default)]
struct Jobs {
    active: Option<(String, Arc<AtomicBool>)>,
    // A quick cancel may arrive while Tauri is still decoding the project.
    early: VecDeque<(String, Instant)>,
}

#[derive(Default, Clone)]
pub(crate) struct MixJobs(Arc<Mutex<Jobs>>);

struct Task {
    jobs: MixJobs,
    cancel: Arc<AtomicBool>,
}

fn busy() -> VediaError {
    VediaError::new("mix_busy", "已有峰值检查正在进行，请稍后重试。")
}

impl MixJobs {
    fn begin(&self, id: Option<String>) -> Result<Task, VediaError> {
        let id = id.unwrap_or_else(new_id);
        let mut jobs = self.0.lock().map_err(|_| busy())?;
        jobs.early
            .retain(|(_, at)| at.elapsed() < Duration::from_secs(30));
        if let Some(index) = jobs.early.iter().position(|(key, _)| *key == id) {
            jobs.early.remove(index);
            return Err(VediaError::new("cancelled", "已停止检查混音峰值。"));
        }
        if jobs.active.is_some() {
            return Err(busy());
        }
        let cancel = Arc::new(AtomicBool::new(false));
        jobs.active = Some((id, cancel.clone()));
        Ok(Task {
            jobs: self.clone(),
            cancel,
        })
    }

    fn cancel(&self, id: String) -> Result<(), VediaError> {
        let mut jobs = self.0.lock().map_err(|_| busy())?;
        if let Some((key, flag)) = &jobs.active {
            if *key == id {
                flag.store(true, Ordering::Release);
                return Ok(());
            }
        }
        if id.len() <= 128 {
            if jobs.early.len() >= 16 {
                jobs.early.pop_front();
            }
            jobs.early.push_back((id, Instant::now()));
        }
        Ok(())
    }
}

impl Drop for Task {
    fn drop(&mut self) {
        if let Ok(mut jobs) = self.jobs.0.lock() {
            jobs.active = None;
        }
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
