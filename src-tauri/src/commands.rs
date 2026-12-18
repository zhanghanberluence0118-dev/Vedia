use crate::error::VediaError;
use crate::export_fcpxml::{export_fcpxml, FcpxmlExportResult};
use crate::export_jianying::{export_jianying_draft, JianyingExportResult};
use crate::media::{detect_toolchain, export_mp4, probe_asset, Mp4ExportResult, ToolchainStatus};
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
pub fn probe_local_files(app: AppHandle, paths: Vec<String>) -> Result<Vec<Asset>, VediaError> {
    let thumb_dir = app
        .path()
        .app_cache_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("vedia-cache"))
        .join("thumbs");
    let mut assets = Vec::with_capacity(paths.len());
    for p in paths {
        let asset = probe_asset(&PathBuf::from(&p), &thumb_dir)?;
        assets.push(asset);
    }
    Ok(assets)
}

#[tauri::command]
pub fn parse_storyboard_script(text: String) -> Vec<Scene> {
    parse_script_into_scenes(&text)
}

#[tauri::command]
pub fn export_mp4_cmd(project: Project, output_path: String) -> Result<Mp4ExportResult, VediaError> {
    export_mp4(&project, &PathBuf::from(output_path))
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
