pub mod commands;
pub mod error;
pub mod export_fcpxml;
pub mod export_jianying;
pub mod media;
pub mod model;
pub mod project_io;
pub mod timeutil;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .invoke_handler(tauri::generate_handler![
            commands::get_toolchain_status,
            commands::create_project,
            commands::open_project,
            commands::save_project,
            commands::probe_local_files,
            commands::parse_storyboard_script,
            commands::export_mp4_cmd,
            commands::export_jianying_cmd,
            commands::export_fcpxml_cmd,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Vedia application");
}
