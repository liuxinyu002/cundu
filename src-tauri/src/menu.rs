/*
 * menu.rs — Phase 5：系统菜单栏托盘与原生 NSMenu（FR-07，A8 决议 2026-11-11）
 *
 * 菜单结构（全部原生 tauri::menu，底层 NSMenu 毛玻璃；严禁 HTML 菜单）：
 *   常用 ▸   字号（紧凑/标准/舒展 CheckMenuItem 单选）
 *           ───
 *           贴边（贴左缘/贴右缘 单选）
 *           ───
 *           聚焦模式（F）开关
 *   ───
 *   打开藏书册 / 历史 / 设置…     （P5 占位：仅 emit menu:open-*，P6 二级窗口接线）
 *   ───
 *   手势说明                     （重看 FR-10 首次引导提示条）
 *   ───
 *   退出
 *
 * 微点/卡片右键无响应由前端 contextmenu preventDefault 保证（App.tsx），
 * 本文件不提供任何卡片级菜单。无 Dock 图标（LSUIElement 语义）由 lib.rs
 * 启动时 setActivationPolicy(Accessory) 实现（dev 裸二进制无 Info.plist）。
 */
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::TrayIconBuilder,
    AppHandle, Emitter, Manager, Wry,
};

use crate::settings::{self, FontScale};

/// 菜单项句柄（勾选态刷新用）；TrayIcon 一并持有保活
pub struct MenuHandles {
    font: [CheckMenuItem<Wry>; 3], // compact / standard / relaxed
    edge: [CheckMenuItem<Wry>; 2], // left / right
    focus: CheckMenuItem<Wry>,
}

struct TrayHolder {
    _tray: tauri::tray::TrayIcon<Wry>,
}

pub fn init(app: &AppHandle<Wry>) -> tauri::Result<()> {
    let font_c = CheckMenuItem::with_id(app, "font_compact", "紧凑", true, false, None::<&str>)?;
    let font_s = CheckMenuItem::with_id(app, "font_standard", "标准", true, false, None::<&str>)?;
    let font_r = CheckMenuItem::with_id(app, "font_relaxed", "舒展", true, false, None::<&str>)?;
    let sep_font = PredefinedMenuItem::separator(app)?;
    let edge_l = CheckMenuItem::with_id(app, "edge_left", "贴左缘", true, false, None::<&str>)?;
    let edge_r = CheckMenuItem::with_id(app, "edge_right", "贴右缘", true, false, None::<&str>)?;
    let sep_edge = PredefinedMenuItem::separator(app)?;
    let focus = CheckMenuItem::with_id(app, "focus_toggle", "聚焦模式（F）", true, false, None::<&str>)?;
    let common = Submenu::with_items(
        app,
        "常用",
        true,
        &[&font_c, &font_s, &font_r, &sep_font, &edge_l, &edge_r, &sep_edge, &focus],
    )?;

    let sep1 = PredefinedMenuItem::separator(app)?;
    let open_lib = MenuItem::with_id(app, "open_library", "打开藏书册", true, None::<&str>)?;
    let open_hist = MenuItem::with_id(app, "open_history", "历史", true, None::<&str>)?;
    let open_set = MenuItem::with_id(app, "open_settings", "设置…", true, None::<&str>)?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let gesture = MenuItem::with_id(app, "gesture_hint", "手势说明", true, None::<&str>)?;
    let sep3 = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "quit", "退出寸读", true, None::<&str>)?;

    let menu = Menu::with_items(
        app,
        &[&common, &sep1, &open_lib, &open_hist, &open_set, &sep2, &gesture, &sep3, &quit],
    )?;

    app.manage(MenuHandles {
        font: [font_c, font_s, font_r],
        edge: [edge_l, edge_r],
        focus,
    });

    // 菜单事件统一经 AppHandle 分发（Tauri v2 无 Menu::on_menu_event）
    app.on_menu_event(|app, event| handle_menu_event(app, event.id().as_ref()));

    let mut tray = TrayIconBuilder::with_id("cundu-tray")
        .menu(&menu)
        .show_menu_on_left_click(true) // 左键即出菜单（macOS 菜单栏惯例）
        .tooltip("寸读");
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    let tray = tray.build(app)?;
    app.manage(TrayHolder { _tray: tray });

    sync_checks(app); // 初始勾选态（settings.json / dot-anchor.json 持久值）
    log::info!("tray + native menu ready");
    Ok(())
}

/// 全量刷新菜单勾选态。任何偏好写路径（set_settings / 菜单切换 / 拖拽换边 /
/// 聚焦开关）结束后都调用，保证菜单与实际状态一致。
pub fn sync_checks(app: &AppHandle<Wry>) {
    let Some(state) = app.try_state::<MenuHandles>() else {
        return;
    };
    let s = settings::load_settings(app);
    let _ = state.font[0].set_checked(s.font_scale == FontScale::Compact);
    let _ = state.font[1].set_checked(s.font_scale == FontScale::Standard);
    let _ = state.font[2].set_checked(s.font_scale == FontScale::Relaxed);
    let _ = state.edge[0].set_checked(s.edge == "left");
    let _ = state.edge[1].set_checked(s.edge == "right");
    let _ = state
        .focus
        .set_checked(crate::focus::is_active(app));
}

fn handle_menu_event(app: &AppHandle<Wry>, id: &str) {
    log::info!("menu event: {id}");
    match id {
        "font_compact" => settings::set_font_scale(app, FontScale::Compact),
        "font_standard" => settings::set_font_scale(app, FontScale::Standard),
        "font_relaxed" => settings::set_font_scale(app, FontScale::Relaxed),
        "edge_left" => settings::set_edge(app, "left"),
        "edge_right" => settings::set_edge(app, "right"),
        "focus_toggle" => {
            crate::focus::set_focus_state(app, !crate::focus::is_active(app));
        }
        // P6 二级窗口接线占位：菜单项先建，点击仅广播事件
        "open_library" => {
            let _ = app.emit("menu:open-library", ());
        }
        "open_history" => {
            let _ = app.emit("menu:open-history", ());
        }
        "open_settings" => {
            let _ = app.emit("menu:open-settings", ());
        }
        "gesture_hint" => {
            let _ = app.emit("hint:show", ());
        }
        "quit" => app.exit(0),
        _ => {}
    }
}
