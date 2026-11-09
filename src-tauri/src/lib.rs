mod db;
mod logging;
mod panel;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(logging::plugin())
        .plugin(tauri_nspanel::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .setup(|app| {
            if let Ok(dir) = app.path().app_log_dir() {
                logging::prune_archives(&dir);
            }
            db::init(app.handle())
                .map_err(|e| -> Box<dyn std::error::Error> { e.into() })?;
            panel::init(app.handle())?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            panel::set_region,
            db::get_today_queue,
            db::get_work,
            db::get_work_state,
            db::mark_main_pick_viewed,
            db::set_favorite,
            db::save_scroll_progress,
            panel::get_dot_anchor,
            panel::set_dot_anchor,
            panel::nudge_dot,
            panel::commit_dot_position,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
