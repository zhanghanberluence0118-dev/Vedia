//! Direct interchange with the browser's portable Vedia v2 project. This is
//! deliberately not an extractor for general ZIPs. See src/lib/portable*.ts.
mod document;
mod open;
mod paths;
mod stage;
mod write;
mod zip;

use super::{cancelled, changed, invalid, ArchivePlan, AssetKind, Project, VediaError};
use serde::Serialize;
use std::{
    io,
    path::PathBuf,
    sync::atomic::AtomicBool,
    time::{Duration, Instant},
};

pub use open::open;
pub(crate) use stage::Stage as OutputStage;
pub use write::{plan, write};

const MANIFEST: &str = "project.vedia.json";
const BLOCK: usize = 1024 * 1024;
const MAX_MANIFEST: u64 = 32 * BLOCK as u64;
const MAX_ARCHIVE: u64 = 0xffff_fffe;
const MAX_FILES: usize = 0xfffe;

#[derive(Debug, Serialize)]
pub struct Written {
    pub path: PathBuf,
    pub thumbnails: usize,
    pub skipped: usize,
}

#[derive(Debug, Serialize)]
pub struct Opened {
    pub path: PathBuf,
    pub project: Project,
}

#[derive(Debug, Serialize)]
pub struct Progress {
    pub bytes: u64,
    pub total: u64,
    pub completed: usize,
    pub count: usize,
    pub name: String,
}

struct Job<'a> {
    cancel: &'a AtomicBool,
    send: &'a mut dyn FnMut(Progress),
    last: Option<(usize, Instant)>,
    bytes: u64,
    total: u64,
    completed: usize,
    count: usize,
}

impl<'a> Job<'a> {
    fn new(
        cancel: &'a AtomicBool,
        send: &'a mut dyn FnMut(Progress),
        total: u64,
        count: usize,
    ) -> Self {
        Self {
            cancel,
            send,
            last: None,
            bytes: 0,
            total,
            completed: 0,
            count,
        }
    }

    // Throttle IPC, never cancellation. Reserve the final event for after
    // the exclusive rename so a failed checksum cannot appear successful.
    fn advance(&mut self, name: &str, delta: usize) -> Result<(), VediaError> {
        cancelled(self.cancel)?;
        self.bytes += delta as u64;
        if self.last.is_none_or(|(previous, at)| {
            (self.count <= 24 && previous != self.completed)
                || at.elapsed() >= Duration::from_millis(70)
        }) {
            (self.send)(Progress {
                bytes: self.bytes.min(self.total.saturating_sub(1)),
                total: self.total,
                completed: self.completed.min(self.count.saturating_sub(1)),
                count: self.count,
                name: name.into(),
            });
            self.last = Some((self.completed, Instant::now()));
        }
        cancelled(self.cancel)
    }

    fn finish(&mut self) {
        (self.send)(Progress {
            bytes: self.total,
            total: self.total,
            completed: self.count,
            count: self.count,
            name: MANIFEST.into(),
        });
    }
}

fn too_large() -> VediaError {
    invalid("浏览器便携工程包需小于 4 GiB，请拆分工程，或改用便携目录。")
}

fn no_space() -> VediaError {
    VediaError::new(
        "no_space",
        "目标可用空间不足，或磁盘不支持此大小的文件。请更换目标目录。",
    )
}

fn read_error(error: io::Error) -> VediaError {
    match error.kind() {
        io::ErrorKind::UnexpectedEof => invalid("工程包或原件不完整，请重新下载或检查源文件。"),
        io::ErrorKind::NotFound => invalid("文件已移动或不存在，请重新选择。"),
        _ => VediaError::new(
            "io_error",
            "无法读取工程包或原件，请检查文件权限与存储设备。",
        ),
    }
}

fn write_error(error: io::Error) -> VediaError {
    match error.kind() {
        io::ErrorKind::StorageFull | io::ErrorKind::QuotaExceeded | io::ErrorKind::FileTooLarge => {
            no_space()
        }
        io::ErrorKind::AlreadyExists => changed(),
        io::ErrorKind::InvalidFilename => {
            invalid("工程路径太长或文件名无效，请选择较短的目标目录。")
        }
        _ => VediaError::new("io_error", "无法保存便携工程，请检查文件夹权限和可用空间。"),
    }
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn plan_browser_archive(
    project: Project,
    folders: Vec<PathBuf>,
    parent: PathBuf,
) -> Result<ArchivePlan, VediaError> {
    tauri::async_runtime::spawn_blocking(move || plan(&project, &folders, &parent))
        .await
        .map_err(|_| invalid("无法完成工程包预检。"))?
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn write_browser_archive(
    project: Project,
    folders: Vec<PathBuf>,
    parent: PathBuf,
    reviewed: ArchivePlan,
    job_id: String,
    progress: tauri::ipc::Channel<Progress>,
    jobs: tauri::State<'_, super::ArchiveJobs>,
) -> Result<Written, VediaError> {
    jobs.run(job_id, move |cancel| {
        write(&project, &folders, &parent, &reviewed, cancel, |event| {
            let _ = progress.send(event);
        })
    })
    .await
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn open_browser_archive(
    path: PathBuf,
    parent: PathBuf,
    job_id: String,
    progress: tauri::ipc::Channel<Progress>,
    jobs: tauri::State<'_, super::ArchiveJobs>,
) -> Result<Opened, VediaError> {
    jobs.run(job_id, move |cancel| {
        open(&path, &parent, cancel, |event| {
            let _ = progress.send(event);
        })
    })
    .await
}
