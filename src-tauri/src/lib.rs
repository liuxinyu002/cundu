mod db;
mod focus;
mod library_window;
mod logging;
mod menu;
mod panel;
mod settings;

use objc2_app_kit::{NSApplication, NSApplicationActivationPolicy};
use tauri::Manager;

/// 无 Dock 图标（FR-07 / LSUIElement 语义）：dev 裸二进制没有 Info.plist 可改，
/// 运行时切 Accessory 等价实现——菜单栏常驻、面板点击成键不受影响
///（NonactivatingPanel 语义独立于 App 激活策略）。
fn set_accessory_policy() {
    let Some(mtm) = objc2::MainThreadMarker::new() else {
        return;
    };
    let app = NSApplication::sharedApplication(mtm);
    app.setActivationPolicy(NSApplicationActivationPolicy::Accessory);
    log::info!("activation policy = accessory (no Dock icon)");
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(logging::plugin())
        .plugin(tauri_nspanel::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .setup(|app| {
            set_accessory_policy();
            if let Ok(dir) = app.path().app_log_dir() {
                logging::prune_archives(&dir);
            }
            db::init(app.handle())
                .map_err(|e| -> Box<dyn std::error::Error> { e.into() })?;
            panel::init(app.handle())?;
            focus::init(app.handle())?;
            menu::init(app.handle())?;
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
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
