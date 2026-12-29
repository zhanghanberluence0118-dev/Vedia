use crate::error::VediaError;
use crate::export_fcpxml::{export_fcpxml, FcpxmlExportResult};
use crate::export_jianying::{export_jianying_draft, JianyingExportResult};
use crate::jobs::single::{Error as JobError, Slot};
use crate::media::{
    detect_toolchain, probe_asset, probe_asset_metadata, render_mp4_range, Mp4ExportResult,
    RenderRange, ToolchainStatus,
};
use crate::model::{Asset, Project, Scene};
use crate::project_io::{load_project_file, parse_script_into_scenes, save_project_file};
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

#[tauri::command]
pub fn get_toolchain_status() -> ToolchainStatus {
    detect_toolchain()
}

#[tauri::command]
pub fn create_project(name: String, aspect: String, fps: String) -> Project {
    Project::new(name, &aspect, &fps)
}

#[tauri::command]
pub fn open_project(path: String) -> Result<Project, VediaError> {
    load_project_file(&PathBuf::from(path))
}

#[tauri::command]
pub fn save_project(path: String, mut project: Project) -> Result<Project, VediaError> {
    save_project_file(&PathBuf::from(path), &mut project)?;
    Ok(project)
}

#[tauri::command]
pub async fn probe_local_files(
    app: AppHandle,
    paths: Vec<String>,
    metadata_only: Option<bool>,
) -> Result<Vec<Asset>, VediaError> {
    let thumb_dir = (!metadata_only.unwrap_or(false)).then(|| {
        app.path()
            .app_cache_dir()
            .unwrap_or_else(|_| std::env::temp_dir().join("vedia-cache"))
            .join("thumbs")
    });
    tauri::async_runtime::spawn_blocking(move || {
        let mut assets = Vec::with_capacity(paths.len());
        for p in paths {
            let path = PathBuf::from(p);
            let asset = match &thumb_dir {
                Some(dir) => probe_asset(&path, dir)?,
                None => probe_asset_metadata(&path)?,
            };
            assets.push(asset);
        }
        Ok(assets)
    })
    .await
    .map_err(|_| VediaError::new("probe_failed", "未能读取素材，请检查原件后重试。"))?
}

#[tauri::command]
pub fn parse_storyboard_script(text: String) -> Vec<Scene> {
    parse_script_into_scenes(&text)
}

#[derive(Default)]
pub struct ExportJob(Slot);

fn export_job_error(error: JobError) -> VediaError {
    match error {
        JobError::Busy => VediaError::new("busy", "已有导出任务正在运行。"),
        JobError::Cancelled => VediaError::new("cancelled", "已取消导出，原文件未更改。"),
        JobError::Unavailable => VediaError::new("job_error", "无法读取导出状态。"),
    }
}

#[tauri::command]
pub fn cancel_export(job: tauri::State<'_, ExportJob>, job_id: String) -> Result<(), VediaError> {
    job.0.cancel(&job_id).map_err(export_job_error)
}

#[tauri::command]
pub async fn export_mp4_cmd(
    range: Option<RenderRange>,
    project: Project,
    output_path: String,
    job_id: String,
    progress: tauri::ipc::Channel<u8>,
    job: tauri::State<'_, ExportJob>,
) -> Result<Mp4ExportResult, VediaError> {
    let task = job.0.begin(job_id).map_err(export_job_error)?;
    tauri::async_runtime::spawn_blocking(move || {
        render_mp4_range(
            &project,
            &PathBuf::from(output_path),
            range,
            &task.cancel,
            |percent| {
                let _ = progress.send(percent);
            },
        )
    })
    .await
    .map_err(|_| VediaError::new("export_failed", "未能完成导出，请核对目标文件后重试。"))?
}

#[tauri::command]
pub async fn export_jianying_cmd(
    project: Project,
    parent_dir: String,
) -> Result<JianyingExportResult, VediaError> {
    tauri::async_runtime::spawn_blocking(move || {
        export_jianying_draft(&project, &PathBuf::from(parent_dir))
    })
    .await
    .map_err(|_| VediaError::new("export_failed", "未能导出剪映草稿，请稍后重试。"))?
}

#[tauri::command]
pub async fn export_fcpxml_cmd(
    project: Project,
    output_path: String,
) -> Result<FcpxmlExportResult, VediaError> {
    tauri::async_runtime::spawn_blocking(move || {
        export_fcpxml(&project, &PathBuf::from(output_path))
    })
    .await
    .map_err(|_| VediaError::new("export_failed", "未能导出 FCPXML，请稍后重试。"))?
}

#[tauri::command]
pub async fn missing_assets(project: Project) -> Result<Vec<String>, VediaError> {
    tauri::async_runtime::spawn_blocking(move || {
        project
            .assets
            .into_iter()
            .filter(|a| !std::path::Path::new(&a.source_path).is_file())
            .map(|a| a.id)
            .collect()
    })
    .await
    .map_err(|_| VediaError::new("review_failed", "未能检查素材，请稍后重试。"))
}

#[tauri::command]
pub fn export_document_cmd(
    project: Project,
    output_path: String,
    kind: String,
) -> Result<PathBuf, VediaError> {
    crate::documents::export_document(&project, &PathBuf::from(output_path), &kind)
}
