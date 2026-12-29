pub mod archive;
#[cfg(any(feature = "desktop", test))]
pub mod board_frames;
#[cfg(feature = "desktop")]
pub mod commands;
pub mod documents;
pub mod error;
pub mod example;
pub mod export_fcpxml;
pub mod export_jianying;
pub mod filmstrip;
pub mod import_folders;
pub mod media;
pub mod model;
pub mod preview;
pub mod project_io;
pub mod relink;
pub mod timeutil;

#[cfg(feature = "desktop")]
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(commands::ExportJob::default())
        .manage(archive::ArchiveJobs::default())
        .manage(preview::PreviewJobs::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .invoke_handler(tauri::generate_handler![
            commands::get_toolchain_status,
            commands::create_project,
            archive::plan_archive,
            archive::browser::plan_browser_archive,
            archive::browser::write_browser_archive,
            archive::browser::open_browser_archive,
            archive::write_archive,
            archive::cancel_archive,
            commands::open_project,
            example::open_example_project,
            board_frames::persist_board_frames,
            board_frames::board_frames_directory,
            commands::save_project,
            commands::export_document_cmd,
            commands::probe_local_files,
            filmstrip::preview_sheet,
            preview::prepare_preview_proxy_cmd,
            preview::cancel_preview_proxy_cmd,
            preview::preview_cache_status_cmd,
            preview::clear_preview_cache_cmd,
            commands::missing_assets,
            relink::find_relink_files,
            import_folders::list_shot_folders,
            commands::parse_storyboard_script,
            commands::export_mp4_cmd,
            commands::cancel_export,
            commands::export_jianying_cmd,
            commands::export_fcpxml_cmd,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Vedia application");
}
