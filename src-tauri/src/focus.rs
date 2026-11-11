/*
 * focus.rs — Phase 5：视觉聚焦遮罩（FR-08）
 *
 * 独立全屏透明遮罩窗：纯 AppKit NSWindow（无 webview，恒久 setIgnoresMouseEvents，
 * 100% 鼠标穿透）。层级 = 阅读 NSPanel 之下、普通窗口之上（panel.level() - 1），
 * 暗化强度取 DESIGN §4.2 区间中值（轻 10% / 深 18%）。collectionBehavior
 * CanJoinAllSpaces + FullScreenAuxiliary + Stationary：常规/全屏空间均覆盖，
 * 且遮罩框 = 全部 NSScreen 帧的并集（多屏热插拔时随 screen-changed 重算）。
 *
 * 退出路径（全部经 focus:changed 事件同步前端镜像态与菜单勾选态）：
 *   - F 键 / 菜单「聚焦模式」（toggle_focus）
 *   - 点击卡片可交互区之外：全局/本地 LeftMouseDown 监听（与 P1 区域裁决同一
 *     坐标系与同款双通道模式）；遮罩本身穿透，点击落到下方 App，聚焦自动退出
 *   - 卡片收起：前端 collapse() 调 set_focus(false)（聚焦依附阅读场景）
 *   - Esc：前端先退聚焦再收起（DESIGN §4.2 层级链单次按压全退）
 */
use std::ptr::NonNull;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::{MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{
    NSEvent, NSEventMask, NSBackingStoreType, NSColor, NSScreen, NSWindow,
    NSWindowCollectionBehavior, NSWindowStyleMask,
};
use objc2_foundation::{NSPoint, NSRect, NSSize};
use tauri::{AppHandle, Emitter, Manager, Wry};

pub struct FocusMask(Retained<NSWindow>);
// SAFETY: NSWindow 只允许主线程解引用。跨线程仅转移所有权（经 Mutex 携带，
// 一切访问都发生在 run_on_main_thread 闭包内），从不解引用。
unsafe impl Send for FocusMask {}

pub struct FocusState {
    active: AtomicBool,
    mask: Mutex<Option<FocusMask>>,
}

pub fn init(app: &AppHandle<Wry>) -> tauri::Result<()> {
    app.manage(FocusState {
        active: AtomicBool::new(false),
        mask: Mutex::new(None),
    });
    install_click_monitors(app);
    log::debug!("focus module ready");
    Ok(())
}

pub fn is_active(app: &AppHandle<Wry>) -> bool {
    app.state::<FocusState>()
        .active
        .load(Ordering::SeqCst)
}

fn alpha_current(app: &AppHandle<Wry>) -> f64 {
    crate::settings::load_settings(app).focus_alpha()
}

/// 遮罩开关（前端 F 键 / Esc / collapse 与菜单共用）。返回新状态。
/// 幂等：状态不变时不重复 orderFront/Out，事件与勾选态仍照常刷新。
pub fn set_focus_state(app: &AppHandle<Wry>, on: bool) -> bool {
    let prev = app.state::<FocusState>().active.swap(on, Ordering::SeqCst);
    if prev != on {
        let app2 = app.clone();
        let _ = app.run_on_main_thread(move || {
            apply_window(&app2, on);
        });
        log::info!("focus {}", if on { "on" } else { "off" });
    }
    let _ = app.emit("focus:changed", serde_json::json!({ "active": on }));
    crate::menu::sync_checks(app);
    on
}

fn apply_window(app: &AppHandle<Wry>, on: bool) {
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    let state = app.state::<FocusState>();
    let mut guard = state.mask.lock().unwrap();
    if guard.is_none() {
        match create_mask(app, mtm) {
            Ok(m) => *guard = Some(m),
            Err(e) => {
                log::error!("focus mask create failed: {e:?}");
                return;
            }
        }
    }
    let Some(mask) = guard.as_ref() else { return };
    if on {
        mask.0.setAlphaValue(alpha_current(app));
        mask.0.orderFrontRegardless(); // App 非激活（Accessory）也能上屏
    } else {
        mask.0.orderOut(None);
    }
}

/// 聚焦深度切换时即时生效（settings.rs set_settings 调用）
pub fn apply_depth(app: &AppHandle<Wry>) {
    if !is_active(app) {
        return;
    }
    let app2 = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(mask) = app2.state::<FocusState>().mask.lock().unwrap().as_ref() {
            mask.0.setAlphaValue(alpha_current(&app2));
        }
    });
}

/// 多屏热插拔 / 分辨率变化：遮罩框重算为当前全部屏幕的并集（panel.rs 通知调用）
pub fn update_mask_frame(app: &AppHandle<Wry>) {
    let app2 = app.clone();
    let _ = app.run_on_main_thread(move || {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        if let Some(mask) = app2.state::<FocusState>().mask.lock().unwrap().as_ref() {
            mask.0.setFrame_display(screens_union(mtm), false);
        }
    });
}

fn create_mask(app: &AppHandle<Wry>, mtm: MainThreadMarker) -> Result<FocusMask, tauri::Error> {
    let frame = screens_union(mtm);
    let win = unsafe {
        NSWindow::initWithContentRect_styleMask_backing_defer(
            NSWindow::alloc(mtm),
            frame,
            NSWindowStyleMask::Borderless,
            NSBackingStoreType::Buffered,
            false,
        )
    };
    unsafe { win.setReleasedWhenClosed(false) };
    win.setOpaque(false);
    win.setHasShadow(false);
    let black = NSColor::blackColor();
    win.setBackgroundColor(Some(&black));
    win.setIgnoresMouseEvents(true); // 恒久穿透：聚焦下一切点击直达下方 App
    // 层级：阅读 NSPanel（NSFloatingWindowLevel）之下、普通窗口之上（DESIGN：桌面之上）
    let panel_level = app
        .state::<crate::panel::Interaction>()
        .panel
        .as_panel()
        .level();
    win.setLevel(panel_level - 1);
    win.setCollectionBehavior(
        NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::Stationary
            | NSWindowCollectionBehavior::FullScreenAuxiliary,
    );
    win.setFrame_display(frame, false);
    log::info!("focus mask created frame={frame:?} level={}", panel_level - 1);
    Ok(FocusMask(win))
}

/// 全部 NSScreen 帧（Cocoa 全局坐标，左下原点）的并集——单一遮罩窗跨屏覆盖
fn screens_union(mtm: MainThreadMarker) -> NSRect {
    let screens = NSScreen::screens(mtm);
    let (mut min_x, mut min_y, mut max_x, mut max_y) = (f64::MAX, f64::MAX, f64::MIN, f64::MIN);
    for s in screens.iter() {
        let f = s.frame();
        min_x = min_x.min(f.origin.x);
        min_y = min_y.min(f.origin.y);
        max_x = max_x.max(f.origin.x + f.size.width);
        max_y = max_y.max(f.origin.y + f.size.height);
    }
    NSRect::new(
        NSPoint::new(min_x, min_y),
        NSSize::new((max_x - min_x).max(1.0), (max_y - min_y).max(1.0)),
    )
}

/* ---------------- 点击外部自动退出（FR-08） ---------------- */

fn install_click_monitors(app: &AppHandle<Wry>) {
    let mask = NSEventMask::LeftMouseDown;

    let app_g = app.clone();
    let global_block = RcBlock::new(move |_: NonNull<NSEvent>| {
        on_click(&app_g);
    });
    if let Some(monitor) =
        NSEvent::addGlobalMonitorForEventsMatchingMask_handler(mask, &global_block)
    {
        std::mem::forget(monitor);
        log::debug!("focus global click monitor installed");
    }

    let app_l = app.clone();
    let local_block =
        RcBlock::new(move |evt: NonNull<NSEvent>| -> *mut NSEvent {
            on_click(&app_l);
            evt.as_ptr() // 透传：面板/菜单自身的事件流不受影响
        });
    if let Some(monitor) = unsafe {
        NSEvent::addLocalMonitorForEventsMatchingMask_handler(mask, &local_block)
    } {
        std::mem::forget(monitor);
        log::debug!("focus local click monitor installed");
    }
}

fn on_click(app: &AppHandle<Wry>) {
    if !is_active(app) {
        return;
    }
    // NSEvent.mouseLocation 与 P1 区域裁决同坐标系（Cocoa 全局，左下原点）。
    // 点击落在当前可交互区（卡片∪缓冲带 / 热区）内 → 保留聚焦；之外 → 退出。
    let loc = NSEvent::mouseLocation();
    let inside = app
        .state::<crate::panel::Interaction>()
        .point_in_region(loc);
    if !inside {
        log::info!("focus exit: click outside region");
        set_focus_state(app, false);
    }
}

/* ---------------- IPC ---------------- */

#[tauri::command]
pub fn set_focus(app: AppHandle<Wry>, on: bool) -> bool {
    set_focus_state(&app, on)
}

#[tauri::command]
pub fn toggle_focus(app: AppHandle<Wry>) -> bool {
    let on = !is_active(&app);
    set_focus_state(&app, on)
}
