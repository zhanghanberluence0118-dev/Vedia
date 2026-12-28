#[cfg(feature = "desktop")]
pub mod commands;
pub mod documents;
pub mod error;
pub mod export_fcpxml;
pub mod export_jianying;
pub mod export_presets;
pub mod media;
pub mod model;
pub mod progress;
pub mod project_io;
pub mod snapshots;
pub mod timeutil;

#[cfg(feature = "desktop")]
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(commands::ExportJob::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .invoke_handler(tauri::generate_handler![
            commands::get_toolchain_status,
            commands::create_project,
            commands::open_project,
            commands::save_project,
            commands::export_document_cmd,
            commands::probe_local_files,
            commands::missing_assets,
            commands::parse_storyboard_script,
            commands::export_mp4_cmd,
            commands::cancel_export,
            commands::export_jianying_cmd,
            commands::export_fcpxml_cmd,
            commands::list_export_presets,
            commands::estimate_export_cmd,
            commands::missing_export_media_cmd,
            commands::write_snapshot_cmd,
            commands::list_snapshots_cmd,
            commands::restore_snapshot_cmd,
            commands::clear_snapshots_cmd,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Vedia application");
}
