mod collections;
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

/// dev 模式 Dock 显示裸二进制的通用图标（icons/ 仅在打包成 .app 时生效），
/// 运行时显式设置 Dock 图标；打包后与 icns 结果一致，无副作用。
fn apply_dock_icon() {
    use objc2::{AnyThread, MainThreadMarker};
    use objc2_app_kit::{NSApplication, NSImage};
    use objc2_foundation::NSData;

    let bytes = include_bytes!("../icons/icon.png");
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    let data = unsafe { NSData::dataWithBytes_length(bytes.as_ptr().cast(), bytes.len()) };
    let Some(icon) = NSImage::initWithData(NSImage::alloc(), &data) else {
        return;
    };
    unsafe { NSApplication::sharedApplication(mtm).setApplicationIconImage(Some(&icon)) };
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(logging::plugin())
        .plugin(tauri_nspanel::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            apply_dock_icon();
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
            panel::hide_cursor_until_move,
            db::get_today_queue,
            db::get_work,
            db::get_work_state,
            db::mark_main_pick_viewed,
            db::set_favorite,
            db::save_scroll_progress,
            db::list_favorites,
            db::search_works,
            collections::list_collections,
            collections::create_collection,
            collections::rename_collection,
            collections::delete_collection,
            collections::list_collection_items,
            collections::add_to_collection,
            collections::remove_from_collection,
            collections::create_user_doc,
            collections::import_user_doc,
            collections::delete_user_doc,
            collections::list_user_docs,
            collections::get_user_doc,
            collections::mark_item_opened,
            collections::save_user_doc_progress,
            collections::get_user_doc_state,
            collections::list_history,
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
