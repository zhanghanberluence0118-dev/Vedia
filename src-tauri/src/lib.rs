pub mod audio_mix;
#[cfg(feature = "desktop")]
pub mod commands;
pub mod documents;
pub mod error;
pub mod export_fcpxml;
pub mod export_jianying;
pub mod media;
pub mod model;
pub mod preview;
pub mod project_io;
pub mod subtitles;
pub mod timeutil;
pub mod transitions;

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
            commands::inspect_preview_cmd,
            commands::prepare_preview_proxy_cmd,
            commands::preview_cache_status_cmd,
            commands::clear_preview_cache_cmd,
            commands::import_srt_cmd,
            commands::measure_loudness_cmd,
            commands::clear_media_cache_cmd,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Vedia application");
}
