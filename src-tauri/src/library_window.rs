/*
 * library_window.rs — Phase 6：藏书册二级窗口（FR-07，A8 决议）
 *
 * 普通可激活窗口（非 NSPanel、无 skipTaskbar），允许正常焦点——
 * 不影响主微窗零抢焦（NonactivatingPanel 语义独立于普通窗口）。
 * 仅从菜单栏菜单唤出；目标 Tab 由菜单项携带：
 *   - 首次创建经 URL query（?view=library&tab=…）注入，规避 webview
 *     加载窗口期事件丢失；
 *   - 已存在则 show + set_focus 并 emit library:navigate 切换 Tab。
 */
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder, Wry};

pub const LABEL: &str = "library";

fn open(app: &AppHandle<Wry>, tab: &str) -> tauri::Result<()> {
    if let Some(win) = app.get_webview_window(LABEL) {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
        let _ = app.emit_to(LABEL, "library:navigate", tab.to_string());
        return Ok(());
    }
    let url = WebviewUrl::App(format!("index.html?view=library&tab={tab}").into());
    let win = WebviewWindowBuilder::new(app, LABEL, url)
        .title("藏书册 · 寸读")
        .inner_size(640.0, 660.0)
        .min_inner_size(520.0, 520.0)
        .center()
        .resizable(true)
        .build()?;
    log::info!("library window created (tab={tab})");
    let _ = win.set_focus();

    Ok(())
}

pub fn open_library(app: &AppHandle<Wry>) {
    if let Err(e) = open(app, "favorites") {
        log::info!("open library failed: {e}");
    }
}

pub fn open_history(app: &AppHandle<Wry>) {
    if let Err(e) = open(app, "history") {
        log::info!("open history failed: {e}");
    }
}

pub fn open_settings(app: &AppHandle<Wry>) {
    if let Err(e) = open(app, "settings") {
        log::info!("open settings failed: {e}");
    }
}
