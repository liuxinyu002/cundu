mod db;
mod focus;
mod library_window;
mod logging;
mod panel;
mod settings;

use tauri::Manager;

// Regular 激活策略（默认）：显示 Dock 图标；单击 Dock 图标 → RunEvent::Reopen
// → library_window::open_or_focus 唤出软件页面（FR-07，2026-11-25 决议变更）。
// NonactivatingPanel 语义独立于 App 激活策略，微点面板不受影响。

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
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
            focus::init(app.handle())?;
            // 开发辅助：启动即唤出藏书册二级窗口（免点菜单；生产包不受影响，
            // 与 CUNDU_DEV_AUTOEXPAND 同模式）
            if std::env::var("CUNDU_DEV_OPEN_LIBRARY").as_deref() == Ok("1") {
                library_window::open_library(app.handle());
            }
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
            db::list_favorites,
            db::list_history,
            db::search_works,
            panel::get_dot_anchor,
            panel::set_dot_anchor,
            panel::nudge_dot,
            panel::commit_dot_position,
            settings::get_settings,
            settings::set_settings,
            settings::mark_gesture_hint_seen,
            focus::set_focus,
            focus::toggle_focus,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    // 左键单击 Dock 图标（应用运行中）→ 直接唤出软件页面（FR-07，2026-11-25 决议变更）
    app.run(|app, event| {
        if let tauri::RunEvent::Reopen { .. } = event {
            library_window::open_or_focus(app);
        }
    });
}
