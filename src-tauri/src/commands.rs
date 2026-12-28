use crate::error::VediaError;
use crate::export_fcpxml::{export_fcpxml, FcpxmlExportResult};
use crate::export_jianying::{export_jianying_draft, JianyingExportResult};
use crate::media::{
    cache_loudness, clear_media_cache, detect_toolchain, measure_integrated_lufs, probe_assets,
    render_mp4, Mp4ExportResult, ToolchainStatus,
};
use crate::model::{Asset, Project, Scene};
use crate::preview::{
    clear_preview_cache, inspect_preview, prepare_preview_proxy, preview_cache_status,
    PreviewCacheStatus, PreviewInspect, PreviewProxyResult,
};
use crate::project_io::{load_project_file, parse_script_into_scenes, save_project_file};
use std::path::PathBuf;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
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
) -> Result<Vec<Asset>, VediaError> {
    let thumb_dir = app
        .path()
        .app_cache_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("vedia-cache"))
        .join("thumbs");
    tauri::async_runtime::spawn_blocking(move || {
        let paths: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
        probe_assets(&paths, &thumb_dir)
    })
    .await
    .map_err(|e| VediaError::new("probe_failed", e.to_string()))?
}

#[tauri::command]
pub fn parse_storyboard_script(text: String) -> Vec<Scene> {
    parse_script_into_scenes(&text)
}

#[derive(Default)]
pub struct ExportJob(Mutex<Option<(String, Arc<AtomicBool>)>>);

#[tauri::command]
pub fn cancel_export(job: tauri::State<'_, ExportJob>, job_id: String) -> Result<(), VediaError> {
    let active = job
        .0
        .lock()
        .map_err(|_| VediaError::new("job_error", "无法读取导出状态。"))?;
    if let Some((id, flag)) = active.as_ref() {
        if id == &job_id {
            flag.store(true, Ordering::Release);
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn export_mp4_cmd(
    project: Project,
    output_path: String,
    job_id: String,
    progress: tauri::ipc::Channel<u8>,
    job: tauri::State<'_, ExportJob>,
) -> Result<Mp4ExportResult, VediaError> {
    let flag = Arc::new(AtomicBool::new(false));
    {
        let mut active = job
            .0
            .lock()
            .map_err(|_| VediaError::new("job_error", "无法读取导出状态。"))?;
        if active.is_some() {
            return Err(VediaError::new("busy", "已有导出任务正在运行。"));
        }
        *active = Some((job_id, flag.clone()));
    }
    let result = tauri::async_runtime::spawn_blocking(move || {
        render_mp4(&project, &PathBuf::from(output_path), &flag, |percent| {
            let _ = progress.send(percent);
        })
    })
    .await;
    if let Ok(mut active) = job.0.lock() {
        *active = None;
    }
    result.map_err(|e| VediaError::new("export_failed", e.to_string()))?
}

#[tauri::command]
pub fn export_jianying_cmd(
    project: Project,
    parent_dir: String,
) -> Result<JianyingExportResult, VediaError> {
    export_jianying_draft(&project, &PathBuf::from(parent_dir))
}

#[tauri::command]
pub fn export_fcpxml_cmd(
    project: Project,
    output_path: String,
) -> Result<FcpxmlExportResult, VediaError> {
    export_fcpxml(&project, &PathBuf::from(output_path))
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
    .map_err(|e| VediaError::new("review_failed", e.to_string()))
}

#[tauri::command]
pub fn export_document_cmd(
    project: Project,
    output_path: String,
    kind: String,
) -> Result<PathBuf, VediaError> {
    crate::documents::export_document(&project, &PathBuf::from(output_path), &kind)
}

fn preview_dir(app: &AppHandle) -> PathBuf {
    app.path()
        .app_cache_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("vedia-cache"))
        .join("preview")
}

fn media_cache_dir(app: &AppHandle) -> PathBuf {
    app.path()
        .app_cache_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("vedia-cache"))
        .join("thumbs")
}

#[tauri::command]
pub fn inspect_preview_cmd(path: String) -> Result<PreviewInspect, VediaError> {
    inspect_preview(&PathBuf::from(path))
}

#[tauri::command]
pub async fn prepare_preview_proxy_cmd(
    app: AppHandle,
    path: String,
) -> Result<PreviewProxyResult, VediaError> {
    let cache = preview_dir(&app);
    tauri::async_runtime::spawn_blocking(move || prepare_preview_proxy(&PathBuf::from(path), &cache))
        .await
        .map_err(|e| VediaError::new("preview_failed", e.to_string()))?
}

#[tauri::command]
pub fn preview_cache_status_cmd(app: AppHandle) -> PreviewCacheStatus {
    preview_cache_status(&preview_dir(&app))
}

#[tauri::command]
pub fn clear_preview_cache_cmd(app: AppHandle) -> Result<PreviewCacheStatus, VediaError> {
    clear_preview_cache(&preview_dir(&app))
}

#[tauri::command]
pub fn import_srt_cmd(mut project: Project, path: String) -> Result<Project, VediaError> {
    let text = std::fs::read_to_string(&path).map_err(|e| VediaError::io("读取字幕文件", e))?;
    crate::subtitles::apply_srt_to_project(&mut project, &text)?;
    Ok(project)
}

#[tauri::command]
pub async fn measure_loudness_cmd(
    app: AppHandle,
    path: String,
    asset_id: String,
) -> Result<f32, VediaError> {
    let cache_dir = media_cache_dir(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let lufs = measure_integrated_lufs(&PathBuf::from(&path))?;
        let _ = cache_loudness(&cache_dir, &asset_id, lufs);
        Ok(lufs)
    })
    .await
    .map_err(|e| VediaError::new("loudness_failed", e.to_string()))?
}

#[tauri::command]
pub fn clear_media_cache_cmd(app: AppHandle) -> Result<u64, VediaError> {
    clear_media_cache(&media_cache_dir(&app))
}
