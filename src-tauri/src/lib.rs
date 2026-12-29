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
#[cfg(any(test, all(feature = "desktop", target_os = "macos")))]
mod finder;
pub mod import_folders;
mod jobs;
pub mod media;
#[cfg(any(test, all(feature = "desktop", target_os = "macos")))]
mod menu;
#[cfg(any(feature = "desktop", test))]
mod mix;
pub mod model;
pub mod preview;
pub mod project_io;
pub mod relink;
pub mod timeutil;

#[cfg(feature = "desktop")]
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .manage(commands::ExportJob::default())
        .manage(mix::MixJobs::default())
        .manage(media::still::storyboard::StoryboardJobs::default())
        .manage(archive::ArchiveJobs::default())
        .manage(preview::PreviewJobs::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init());
    #[cfg(target_os = "macos")]
    let builder = menu::macos::configure(builder.manage(finder::Requests::default()));
    let app = builder
        .invoke_handler(tauri::generate_handler![
            commands::get_toolchain_status,
            commands::create_project,
            archive::plan_archive,
            archive::browser::plan_browser_archive,
            archive::browser::write_browser_archive,
            archive::browser::open_browser_archive,
            archive::write_archive,
            archive::cancel_archive,
            #[cfg(target_os = "macos")]
            finder::macos::pending_document,
            #[cfg(target_os = "macos")]
            finder::macos::acknowledge_document,
            #[cfg(target_os = "macos")]
            menu::macos::edit_context,
            commands::open_project,
            example::open_example_project,
            board_frames::persist_board_frames,
            board_frames::board_frames_directory,
            commands::save_project,
            commands::export_document_cmd,
            media::still::export_still,
            media::still::storyboard::render_storyboard,
            media::still::storyboard::cancel_storyboard,
            media::still::storyboard::save_storyboard,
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
            mix::analyze_mix,
            mix::cancel_mix,
            commands::export_jianying_cmd,
            commands::export_fcpxml_cmd,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Vedia application");
    #[cfg(target_os = "macos")]
    app.run(finder::macos::on_event);
    #[cfg(not(target_os = "macos"))]
    app.run(|_, _| {});
}
