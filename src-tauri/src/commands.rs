use crate::error::VediaError;
use crate::export_fcpxml::{export_fcpxml, FcpxmlExportResult};
use crate::export_jianying::{export_jianying_draft, JianyingExportResult};
use crate::export_presets::{
    builtin_presets, estimate_export, missing_export_media, ExportEstimate, ExportPreset, MissingMedia,
};
use crate::media::{
    detect_toolchain, probe_asset, render_mp4_with_preset, Mp4ExportResult, ToolchainStatus,
};
use crate::model::{Asset, Project, Scene};
use crate::project_io::{load_project_file, parse_script_into_scenes, save_project_file};
use crate::snapshots::{
    clear_snapshots, list_snapshots, restore_snapshot, write_snapshot, SnapshotInfo,
};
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
        let mut assets = Vec::with_capacity(paths.len());
        for p in paths {
            let asset = probe_asset(&PathBuf::from(&p), &thumb_dir)?;
            assets.push(asset);
        }
        Ok(assets)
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
    preset_id: Option<String>,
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
    let missing = missing_export_media(&project);
    if !missing.is_empty() {
        if let Ok(mut active) = job.0.lock() {
            *active = None;
        }
        let detail = missing
            .iter()
            .map(|m| format!("{} · {}", m.reason, m.file_name))
            .collect::<Vec<_>>()
            .join("；");
        return Err(VediaError::new(
            "missing_file",
            format!("导出前发现缺失素材：{detail}"),
        ));
    }
    let result = tauri::async_runtime::spawn_blocking(move || {
        render_mp4_with_preset(
            &project,
            &PathBuf::from(output_path),
            preset_id.as_deref(),
            &flag,
            |percent| {
                let _ = progress.send(percent);
            },
        )
    })
    .await;
    if let Ok(mut active) = job.0.lock() {
        *active = None;
    }
    result.map_err(|e| VediaError::new("export_failed", e.to_string()))?
}

#[tauri::command]
pub fn list_export_presets() -> Vec<ExportPreset> {
    builtin_presets()
}

#[tauri::command]
pub fn estimate_export_cmd(
    project: Project,
    preset_id: Option<String>,
) -> Result<ExportEstimate, VediaError> {
    estimate_export(&project, preset_id.as_deref())
}

#[tauri::command]
pub fn missing_export_media_cmd(project: Project) -> Vec<MissingMedia> {
    missing_export_media(&project)
}

fn snapshot_root(app: &AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("vedia-data"))
        .join("snapshots")
}

#[tauri::command]
pub fn write_snapshot_cmd(app: AppHandle, project: Project) -> Result<SnapshotInfo, VediaError> {
    write_snapshot(&snapshot_root(&app), &project)
}

#[tauri::command]
pub fn list_snapshots_cmd(app: AppHandle, project_id: String) -> Result<Vec<SnapshotInfo>, VediaError> {
    list_snapshots(&snapshot_root(&app), &project_id)
}

#[tauri::command]
pub fn restore_snapshot_cmd(path: String) -> Result<Project, VediaError> {
    restore_snapshot(&PathBuf::from(path))
}

#[tauri::command]
pub fn clear_snapshots_cmd(app: AppHandle, project_id: String) -> Result<usize, VediaError> {
    clear_snapshots(&snapshot_root(&app), &project_id)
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
