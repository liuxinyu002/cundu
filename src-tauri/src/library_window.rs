/*
 * library_window.rs — Phase 6：藏书册二级窗口（FR-07；2026-11-25 决议变更：
 * Dock 图标单击直达本窗口，原生菜单已移除）
 *
 * 普通可激活窗口（非 NSPanel、无 skipTaskbar），允许正常焦点——
 * 不影响主微窗零抢焦（NonactivatingPanel 语义独立于普通窗口）。
 * 唤出入口：Dock 图标单击（open_or_focus，已开仅聚焦不切 Tab）；
 * 目标 Tab 注入：首次创建经 URL query（?view=library&tab=…），规避
 * webview 加载窗口期事件丢失；已存在则 show + set_focus 并 emit
 * library:navigate 切换 Tab。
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
        // macOS Overlay 融合标题栏（2026-11-27 UI 统一）：原生居中标题隐藏（由前端 h1 承担），
        // 内容延伸至红绿灯下方与暖纸内容区贯通。两方法均 `#[cfg(target_os = "macos")]`。
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .inner_size(640.0, 660.0)
        .min_inner_size(520.0, 520.0)
        .center()
        .resizable(true)
        .build()?;
    log::info!("library window created (tab={tab})");
    let _ = win.set_focus();

    Ok(())
}

/// Dock 图标单击（FR-07）：已有藏书册窗口仅 show+focus（不切 Tab），
/// 否则以合集页新建。
pub fn open_or_focus(app: &AppHandle<Wry>) {
    if let Some(win) = app.get_webview_window(LABEL) {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
        return;
    }
    open_library(app);
}

pub fn open_library(app: &AppHandle<Wry>) {
    if let Err(e) = open(app, "collections") {
        log::info!("open library failed: {e}");
    }
}
