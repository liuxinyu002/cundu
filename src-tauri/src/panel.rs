/*
 * panel.rs — NSPanel 窗口基座（Phase 1）
 *
 * 架构（PRD §5.2 双窗口配合之「单一固定包络」方案）：
 * - 固定 440×480 无边框透明非激活 NSPanel，右缘停靠、距顶 22% 屏高
 * - IDLE 态仅右缘 20×44 热区可交互，其余区域 set_ignore_cursor_events 穿透；
 *   EXPANDED 态可交互区 = 卡片 + 16px 离场缓冲带（由前端 set_region 推送）
 * - 区域进出裁决由全局/本地 NSEvent 鼠标监听统一驱动（App 未激活时全局监听
 *   仍送达；App 激活时由本地监听兜底），翻转时向前端回发 region:enter/exit
 * - 全屏共存：styleMask 补 NonactivatingPanel + collectionBehavior
 *   CanJoinAllSpaces + FullScreenAuxiliary，原生全屏空间下微点保持可见且
 *   可悬停展开（FR-09 决议变更 2026-11-05；根因定位 2026-11-06）
 * - 零抢焦：悬停展开绝不 makeKey；点击卡片由 AppKit 使面板成为 key 窗口
 *   （NonactivatingPanel 语义），单键/Cmd+C 仅在点击后才可捕获——结论记录
 *   于 ROADMAP「验证记录」
 *
 * Phase 4（FR-01）：微点停靠锚点 {edge, y_ratio} 持久化于 tauri-plugin-store
 * （dot-anchor.json）；左右镜像停靠，沿边缘拖拽实时 nudge、松手按百分比提交。
 */
use std::ptr::NonNull;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use block2::RcBlock;
use objc2_app_kit::{
    NSEventMask, NSApplicationDidChangeScreenParametersNotification,
    NSWindowStyleMask, NSWorkspace, NSWorkspaceActiveSpaceDidChangeNotification,
};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow, Wry};
use tauri_nspanel::{tauri_panel, CollectionBehavior, PanelHandle, WebviewWindowExt};
use tauri_nspanel::objc2_foundation::NSNotificationName;
use tauri_plugin_store::StoreExt;
// 注：tauri_panel! 宏展开会向本模块引入 objc2::{Message, AnyObject, MainThreadMarker,
// ...}、objc2_app_kit::NSEvent 与 objc2_foundation::{NSNotification, NSPoint, ...}，
// 上述路径无需（也不可）重复导入。

/// 包络尺寸（CSS px / 逻辑坐标）；2026-11-09 排印调参 420→440（L 档卡宽 400 + 缓冲带）
pub const ENVELOPE_W: f64 = 440.0;
pub const ENVELOPE_H: f64 = 480.0;

/// IDLE 态唯一可交互热区：右缘 20×44（与前端 stores/useReaderMachine.HOTZONE 一致；
/// 从包络常量推导，防止包络变更时两处漂移——2026-11-09 包络 420→440 时曾因此漏改）
const HOTZONE_W: f64 = 20.0;
const HOTZONE_H: f64 = 44.0;
const HOTZONE: [f64; 4] = [
    ENVELOPE_W - HOTZONE_W,
    ENVELOPE_H / 2.0 - HOTZONE_H / 2.0,
    HOTZONE_W,
    HOTZONE_H,
];

/// 默认停靠：距顶 22% 屏高（微点中心）
const DOT_Y_RATIO: f64 = 0.22;

/// 微点停靠锚点持久化文件（app_store_dir 下）
const DOT_STORE_FILE: &str = "dot-anchor.json";

/// 停靠边缘（FR-01 左右镜像）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Edge {
    Left,
    Right,
}

impl Edge {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Edge::Left => "left",
            Edge::Right => "right",
        }
    }
}

/// 微点停靠锚点：边缘 + 垂直位置（微点中心占屏高比例）
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DotAnchor {
    pub edge: Edge,
    pub y_ratio: f64,
}

const DEFAULT_ANCHOR: DotAnchor = DotAnchor {
    edge: Edge::Right,
    y_ratio: DOT_Y_RATIO,
};

/// 锚点 DTO（IPC 往返）
#[derive(Debug, Clone, Copy, serde::Serialize)]
pub struct AnchorDto {
    pub edge: &'static str,
    pub y_ratio: f64,
}

impl From<DotAnchor> for AnchorDto {
    fn from(a: DotAnchor) -> Self {
        AnchorDto { edge: a.edge.as_str(), y_ratio: a.y_ratio }
    }
}

/// 从 store 读锚点（缺省/损坏值回退默认，y_ratio 钳制在合理区间）
fn load_anchor(app: &AppHandle<Wry>) -> DotAnchor {
    let mut a = DEFAULT_ANCHOR;
    if let Ok(store) = app.store(DOT_STORE_FILE) {
        if let Some(v) = store.get("edge") {
            if v.as_str() == Some("left") {
                a.edge = Edge::Left;
            }
        }
        if let Some(v) = store.get("y_ratio") {
            if let Some(f) = v.as_f64() {
                if (0.02..=0.98).contains(&f) {
                    a.y_ratio = f;
                }
            }
        }
    }
    a
}

fn persist_anchor(app: &AppHandle<Wry>, anchor: DotAnchor) {
    if let Ok(store) = app.store(DOT_STORE_FILE) {
        store.set("edge", anchor.edge.as_str());
        store.set("y_ratio", anchor.y_ratio);
        if let Err(e) = store.save() {
            log::info!("dot anchor save failed: {e}");
        }
    }
}

/// 应用新锚点：更新状态 + 持久化 + 主线程重定位面板（镜像含 x 轴）
fn apply_anchor(app: &AppHandle<Wry>, anchor: DotAnchor) {
    *app.state::<Interaction>().anchor.lock().unwrap() = anchor;
    persist_anchor(app, anchor);
    let app2 = app.clone();
    let _ = app.run_on_main_thread(move || {
        let state = app2.state::<Interaction>();
        if let Err(e) = position_panel(&state.panel, anchor) {
            log::info!("reposition dot failed: {e:?}");
        }
    });
}

tauri_panel! {
    panel!(CunduPanel {
        config: {
            can_become_key_window: true,
            can_become_main_window: false
        }
    })
}

#[derive(Debug, Clone, serde::Deserialize)]
pub struct RegionRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Kind {
    Hotzone,
    Card,
}

impl Kind {
    fn as_str(self) -> &'static str {
        match self {
            Kind::Hotzone => "hotzone",
            Kind::Card => "card",
        }
    }
}


struct Region {
    kind: Kind,
    /// 窗口相对逻辑坐标 [x, y, w, h]（左上原点）
    rect: [f64; 4],
    /// 当前窗口是否整体鼠标穿透（ignoresMouseEvents）
    ignoring: bool,
}

pub struct Interaction {
    /// 层级在阅读 NSPanel 之下、普通窗口之上；焦点遮罩窗也读它定位层级
    pub(crate) panel: PanelHandle<Wry>,
    pub(crate) window: WebviewWindow<Wry>,
    region: Mutex<Region>,
    /// 微点停靠锚点（edge + y_ratio；拖拽/换边命令更新，启动时从 store 读入）
    anchor: Mutex<DotAnchor>,
    /// 键窗状态（用于诊断「点击卡片 → 面板成为 key 窗口」链路）
    key_state: Mutex<bool>,
    /// 微点位置拖拽进行中（nudge→true，commit→false）：屏幕变化通知重钉时
    /// 不抢拖拽中的窗口（否则松手 commit 与重钉互相覆盖）
    dot_dragging: AtomicBool,
}

impl Interaction {
    /// 光标位置 → 区域进出裁决。仅在主线程调用（监控回调与 run_on_main_thread）。
    fn evaluate(&self) {
        let Ok(mut region) = self.region.try_lock() else {
            return;
        };
        // NSEvent.mouseLocation 与 NSWindow.frame 同为全局坐标（左下原点、点单位）
        let frame = self.panel.as_panel().frame();
        let loc = NSEvent::mouseLocation();
        let rel_x = loc.x - frame.origin.x;
        let rel_y = (frame.origin.y + frame.size.height) - loc.y;
        let [rx, ry, rw, rh] = region.rect;
        // 迟滞带（方案 A，2026-11-10）：enter 判定用外扩框、exit 判定用内缩框。
        // 鼠标贴着裁决域边缘 1–2px 移动（如移向右上角钉住贴纸、顶部横移）
        // 时单线判定会反复跨线 → exit→250ms→收起；迟滞带内保持原状态。
        // 日志实锭：15:33 十连击 y 恒 36–37 vs rect 顶 37；20:28 十二连击 y=120–137 vs 顶 138
        //
        // 按区域最小边收缩（2026-11-12）：固定 8px 对 hotzone（20×44）会把内缩
        // 框压成 4×28 的细条，光标在热区外圈（x 421–428，占宽度 40%）1px 步进
        // 时反复 exit/enter → 蓄力计时器反复打断（卡顿）+ 每次翻转刷两行日志。
        // 卡片最小边 ≥412px 仍吃满 8px。
        let hyst = (rw.min(rh) / 10.0).clamp(2.0, 8.0);
        // 贴屏边不内缩（2026-12-01）：停靠边（左/右）与屏幕可见区边缘重合，
        // 光标无法从该侧「走出去」——内缩只会把热区外侧 hyst 宽（卡片档 8px，
        // 占 20px 热区 40%）判成「已离场」：悬停蓄力 → 展开 → 跨 kind 立即
        // exit → 收起 → 再 enter，180+600ms 一周期反复开/关（光标静止亦自持）。
        // 上下边与内侧边仍可跨越，保留迟滞防贴缘抖动。
        let dock_left = self
            .anchor
            .try_lock()
            .map(|a| a.edge == Edge::Left)
            .unwrap_or(false);
        let (l_in, r_in) = if dock_left { (0.0, hyst) } else { (hyst, 0.0) };
        let (ix, iy, iw, ih) = if region.ignoring {
            // 穿透中（光标在场外）：外扩框接住进场
            (rx - hyst, ry - hyst, rw + hyst * 2.0, rh + hyst * 2.0)
        } else {
            // 在场（光标在域内）：内缩框才算真离场（贴屏边除外）
            (
                rx + l_in,
                ry + hyst,
                (rw - l_in - r_in).max(1.0),
                (rh - hyst * 2.0).max(1.0),
            )
        };
        let inside =
            rel_x >= ix && rel_x <= ix + iw && rel_y >= iy && rel_y <= iy + ih;

        if inside == region.ignoring {
            region.ignoring = !inside;
            let kind = region.kind;
            let event = if inside { "region:enter" } else { "region:exit" };
            log::debug!(
                "{event} kind={} rel=({rel_x:.0},{rel_y:.0}) rect=[{rx:.0},{ry:.0},{rw:.0},{rh:.0}]",
                kind.as_str()
            );
            drop(region);
            let want = !inside;
            // 同步设置穿透：Tauri 的 set_ignore_cursor_events 走事件循环异步消息
            // （send_user_message），回读与裁决脱节 → ignore mismatch 高频刷屏，且
            // 切篇后实际穿透态可能错位（面板卡在穿透态 → wheel 双指横滑失效，
            // 需点击重评估才恢复）。tauri-nspanel 直连 msg_send 同步生效。
            self.panel.set_ignores_mouse_events(want);
            let actual = self.panel.as_panel().ignoresMouseEvents();
            if actual != want {
                log::error!(
                    "ignore mismatch: want={want} actual={actual} kind={}",
                    kind.as_str()
                );
            }
            let _ = self.window.emit(event, serde_json::json!({ "kind": kind.as_str() }));
        }

        // 键窗翻转诊断（低频，仅状态变化时输出；firstResponder 判键盘链路）
        let p = self.panel.as_panel();
        let is_key = p.isKeyWindow();
        if let Ok(mut last) = self.key_state.try_lock() {
            if is_key != *last {
                *last = is_key;
                let fr = p
                    .firstResponder()
                    .map(|r| r.class().name())
                    .map(|c| c.to_string_lossy().into_owned())
                    .unwrap_or_else(|| "nil".to_string());
                log::debug!("key-window -> {is_key} firstResponder={fr}");
            }
        }
    }

    /// Cocoa 全局坐标（左下原点）→ 当前可交互区命中判定（focus.rs 点击外部
    /// 退出聚焦用）。点击是点事件，不需要 evaluate() 的 8px 迟滞带。
    pub fn point_in_region(&self, loc: NSPoint) -> bool {
        let Ok(region) = self.region.lock() else {
            return false;
        };
        let frame = self.panel.as_panel().frame();
        let rel_x = loc.x - frame.origin.x;
        let rel_y = (frame.origin.y + frame.size.height) - loc.y;
        let [rx, ry, rw, rh] = region.rect;
        rel_x >= rx && rel_x <= rx + rw && rel_y >= ry && rel_y <= ry + rh
    }
}

/// 前端推送当前可交互区域（kind: "hotzone" | "card"）
#[tauri::command]
pub fn set_region(
    app: AppHandle<Wry>,
    kind: String,
    rect: Option<RegionRect>,
) {
    let k = match kind.as_str() {
        "card" => Kind::Card,
        _ => Kind::Hotzone,
    };
    let r = rect.map(|r| [r.x, r.y, r.width, r.height]).unwrap_or(HOTZONE);
    let prev_kind = {
        let state = app.state::<Interaction>();
        let mut region = state.region.lock().unwrap();
        let prev = region.kind;
        region.kind = k;
        region.rect = r;
        prev
    };
    log::debug!(
        "set_region [{}->{}] rect=[{:.0},{:.0},{:.0},{:.0}] eval={}",
        prev_kind.as_str(),
        k.as_str(),
        r[0],
        r[1],
        r[2],
        r[3],
        prev_kind != k
    );
    // 同 kind 矩形替换（切篇估算 → 渲染实测刷新）不立即裁决：
    // 矩形更新不是事件源，光标位置变化才是。否则切换瞬间用静止的旧
    // 鼠标位置 × 新矩形会误判 exit → 阅读中卡片被错误关闭（2026-11-06）。
    // 跨 kind（hotzone↔card，展开/收起链路）仍需立即裁决。
    if prev_kind != k {
        let app2 = app.clone();
        let _ = app.run_on_main_thread(move || {
            app2.state::<Interaction>().evaluate();
        });
    }
}

/// 静止隐藏光标（change reading-experience-polish R2.3）：隐藏至下一次鼠标移动
/// 自动恢复（NSCursor 语义）。非激活 NSPanel 下 CSS cursor 会被系统光标覆盖，故走
/// AppKit；与 panel.rs 其余路径一致，必须在主线程派发（异步运行时线程调 AppKit 会崩）。
#[tauri::command]
pub fn hide_cursor_until_move(app: AppHandle<Wry>) {
    let _ = app.run_on_main_thread(move || {
        let _mtm = objc2::MainThreadMarker::new().expect("main thread");
        objc2_app_kit::NSCursor::setHiddenUntilMouseMoves(true);
    });
}

pub fn init(app: &AppHandle<Wry>) -> tauri::Result<()> {
    log::info!("session start");
    // R2.3 光标隐藏：方案 A（原生 NSCursor.setHiddenUntilMouseMoves）实机验证通过。
    // spike 结论一次/启动记录，防刷屏：静止隐藏 ✓ / 移动即恢复 ✓ / 移出或收起不残留 ✓；
    // PINNED 态不隐藏为设计预期（约束：仅展开态 + 指针在卡内才触发计时）。
    log::debug!("光标隐藏方案 A（原生 setHiddenUntilMouseMoves）：静止 2s 隐藏✓ 移动恢复✓ 移出/收起不残留✓；PINNED 不隐藏为设计预期");

    let window = app
        .get_webview_window("main")
        .ok_or_else(|| tauri::Error::AssetNotFound("main window".into()))?;

    let panel = window.to_panel::<CunduPanel>()?;
    panel.set_floating_panel(true); // NSFloatingWindowLevel
    // tauri-nspanel 的 to_panel 仅 object_setClass，不改 styleMask；tao 建的是普通
    // borderless 窗口。全屏共存（CanJoinAllSpaces + FullScreenAuxiliary）的前提是
    // 窗口为非激活面板——缺 NonactivatingPanel 位时行为位虽已生效（回读 257），
    // 全屏空间下仍不可见（2026-11-06 实测定位，详见 ROADMAP 验证记录）
    let mask = NSWindowStyleMask::Borderless | NSWindowStyleMask::NonactivatingPanel;
    if let Err(e) = panel.set_style_mask(mask) {
        log::info!("set_style_mask FAILED: {e:?}");
    }
    panel.set_collection_behavior(
        // CanJoinAllSpaces + FullScreenAuxiliary：常规与全屏空间均可见（FR-09 决议变更）
        CollectionBehavior::new()
            .can_join_all_spaces()
            .full_screen_auxiliary()
            .value(),
    );
    panel.set_hides_on_deactivate(false);
    panel.set_transparent(true);
    panel.set_has_shadow(false);
    // tao 默认 setSharingType(None) 会把窗口排除在屏幕捕获之外，恢复为可捕获
    // （便于开发调试截屏；正式版若需防截屏可在 P7 加回）
    panel
        .as_panel()
        .setSharingType(objc2_app_kit::NSWindowSharingType::ReadOnly);
    panel.set_accepts_mouse_moved_events(true);
    panel.set_ignores_mouse_events(true);

    // 先上屏再定位：隐藏窗口期的 set_position 不总被 macOS 采纳
    panel.show();
    let anchor = load_anchor(app);
    log::info!(
        "dot anchor: edge={} y={:.3}",
        anchor.edge.as_str(),
        anchor.y_ratio
    );
    let (cocoa_x, cocoa_y) = position_panel(&panel, anchor)?;

    // tao 首次上屏后会重排窗口位置：300ms 后在主线程强制回钉停靠点
    let panel2 = panel.clone();
    let app2 = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(300));
        let _ = app2.run_on_main_thread(move || {
            panel2
                .as_panel()
                .setFrameOrigin(NSPoint::new(cocoa_x, cocoa_y));
            log::debug!(
                "re-pinned frame={:?} behavior={:?}",
                panel2.as_panel().frame(),
                panel2.as_panel().collectionBehavior()
            );
        });
    });

    app.manage(Interaction {
        panel: panel.clone(),
        window: window.clone(),
        region: Mutex::new(Region {
            kind: Kind::Hotzone,
            rect: HOTZONE,
            ignoring: true,
        }),
        anchor: Mutex::new(anchor),
        key_state: Mutex::new(false),
        dot_dragging: AtomicBool::new(false),
    });

    install_mouse_monitors(app);
    install_space_observer(app);
    install_screen_observer(app);
    Ok(())
}

/// 包络停靠：锚点边缘（左/右镜像）+ 微点中心距顶 y_ratio 屏高，整体钳制在
/// 可用安全区（visibleFrame = 全屏减去菜单栏与 Dock）内。直接用 Cocoa
/// setFrameOrigin（tauri 的 LogicalPosition 映射在此场景不可靠）。
/// 主屏取 screens()[0]：显示器拔除时 macOS 自动重排主屏 → 天然回退（FR-09）。
fn position_panel(
    panel: &PanelHandle<Wry>,
    anchor: DotAnchor,
) -> tauri::Result<(f64, f64)> {
    // 坐标以 Cocoa NSScreen 为准（tauri Monitor 的 size/scale 在该设备报告失真，见验证记录）
    let mtm = objc2::MainThreadMarker::new().expect("main thread");
    let screen = objc2_app_kit::NSScreen::screens(mtm)
        .iter()
        .next()
        .expect("at least one screen");
    let frame = screen.frame(); // 点单位；主屏 origin=(0,0)
    let visible = screen.visibleFrame(); // 自动避让菜单栏与 Dock（P5）
    let screen_h = frame.origin.y + frame.size.height;
    let x = if anchor.edge == Edge::Left {
        visible.origin.x
    } else {
        (visible.origin.x + visible.size.width - ENVELOPE_W).round()
    };
    // y_ratio = 微点中心距屏幕底部的比例（与 commit_dot_position 反算同一
    // 约定，2026-11-10 实证修复：原实现按顶部原点换算再回翻，上下整个
    // 镜像——拖到上方换边/重启后跑到下方，持久化值在会话间来回翻转）
    let dot_center_y = (screen_h * anchor.y_ratio).round();
    let origin_y = (dot_center_y - ENVELOPE_H / 2.0).round().clamp(
        visible.origin.y,
        (visible.origin.y + visible.size.height - ENVELOPE_H).max(visible.origin.y),
    );
    // Cocoa 全局坐标：左下原点，origin_y 即帧原点，无需翻转
    let cocoa_x = x;
    let cocoa_y = origin_y;
    panel.as_panel().setFrameOrigin(NSPoint::new(cocoa_x, cocoa_y));
    Ok((cocoa_x, cocoa_y))
}

/// 全局 + 本地 NSEvent 鼠标监听：App 未激活时全局监听送达；App 激活时本地兜底。
/// 返回的 monitor 对象以 mem::forget 故意泄漏——需在应用生命周期内保持注册。
fn install_mouse_monitors(app: &AppHandle<Wry>) {
    let mask = NSEventMask::MouseMoved | NSEventMask::LeftMouseDragged;

    let app_g = app.clone();
    let global_block = RcBlock::new(move |_: NonNull<NSEvent>| {
        app_g.state::<Interaction>().evaluate();
    });
    if let Some(monitor) = NSEvent::addGlobalMonitorForEventsMatchingMask_handler(mask, &global_block)
    {
        std::mem::forget(monitor);
        log::debug!("global mouse monitor installed");
    }

    let app_l = app.clone();
    let local_block =
        RcBlock::new(move |evt: NonNull<NSEvent>| -> *mut NSEvent {
            app_l.state::<Interaction>().evaluate();
            evt.as_ptr()
        });
    if let Some(monitor) = unsafe {
        NSEvent::addLocalMonitorForEventsMatchingMask_handler(mask, &local_block)
    } {
        std::mem::forget(monitor);
        log::debug!("local mouse monitor installed");
    }
}

/// NSWorkspace 空间切换监听（验证项 3 + P5 系统环境感知基础）
fn install_space_observer(app: &AppHandle<Wry>) {
    let name: &'static NSNotificationName =
        unsafe { NSWorkspaceActiveSpaceDidChangeNotification };
    let ws = NSWorkspace::sharedWorkspace();
    let center = ws.notificationCenter();
    let app2 = app.clone();
    let block = RcBlock::new(move |_: NonNull<NSNotification>| {
        // 【诊断】空间切换瞬间的面板全量状态（判别：行为位丢失/被隐藏/不在活跃空间/被遮挡）
        let state = app2.state::<Interaction>();
        let p = state.panel.as_panel();
        log::debug!(
            "space-changed: behavior={:?} visible={} onActiveSpace={} key={} hidesOnDeact={} occlusion={:?} frame={:?} level={}",
            p.collectionBehavior(),
            p.isVisible(),
            p.isOnActiveSpace(),
            p.isKeyWindow(),
            p.hidesOnDeactivate(),
            p.occlusionState(),
            p.frame(),
            p.level(),
        );
        let _ = app2.emit("system:space-changed", ());
    });
    let observer = unsafe {
        center.addObserverForName_object_queue_usingBlock(
            Some(name),
            None,
            None,
            &block,
        )
    };
    std::mem::forget(observer);
}

/* ---------------- Phase 5：多屏热插拔 / 分辨率变化（FR-09） ---------------- */

/// 屏幕参数变化（热插拔 / 分辨率 / DPI / Dock 显隐）→ 重钉微点停靠点 +
/// 聚焦遮罩框重算。拔除微点所在屏时 screens()[0] 语义天然回退主屏。
/// 注：Dock 显隐改变 visibleFrame，同样走本通知。
fn install_screen_observer(app: &AppHandle<Wry>) {
    let name: &'static NSNotificationName =
        unsafe { NSApplicationDidChangeScreenParametersNotification };
    let app2 = app.clone();
    let block = RcBlock::new(move |_: NonNull<NSNotification>| {
        let state = app2.state::<Interaction>();
        log::info!(
            "screen-params changed: panel_frame={:?}",
            state.panel.as_panel().frame()
        );
        repin_panel(&app2);
        crate::focus::update_mask_frame(&app2);
        let _ = app2.emit("system:screen-changed", ());
    });
    // NSApplication 屏幕参数通知走默认通知中心（NSWorkspace 通知才走
    // workspace 专属中心，两者不可混淆）；重复触发也只是幂等重钉
    let default_center = objc2_foundation::NSNotificationCenter::defaultCenter();
    let observer = unsafe {
        default_center.addObserverForName_object_queue_usingBlock(
            Some(name),
            None,
            None,
            &block,
        )
    };
    std::mem::forget(observer);
}

/// 按持久化锚点重钉包络（屏幕变化后的重算入口）。微点拖拽进行中跳过——
/// 否则重钉用旧锚点覆盖拖拽跟随位置，与松手 commit 互相覆盖。
fn repin_panel(app: &AppHandle<Wry>) {
    let state = app.state::<Interaction>();
    if state.dot_dragging.load(Ordering::SeqCst) {
        log::debug!("screen change during dot drag: skip repin");
        return;
    }
    let anchor = *state.anchor.lock().unwrap();
    if let Err(e) = position_panel(&state.panel, anchor) {
        log::info!("repin failed: {e:?}");
    }
}

/* ---------------- Phase 4：微点停靠锚点（FR-01 拖拽与持久化） ---------------- */

pub fn current_anchor(app: &AppHandle<Wry>) -> DotAnchor {
    *app.state::<Interaction>().anchor.lock().unwrap()
}

/// 仅换边（菜单/设置页路径；拖拽路径走 set_dot_anchor）：复用锚点应用链
/// （持久化 + 主线程重定位），y_ratio 保持。
pub fn set_edge_only(app: &AppHandle<Wry>, edge: &str) -> Result<(), String> {
    let e = match edge {
        "left" => Edge::Left,
        "right" => Edge::Right,
        other => return Err(format!("bad edge {other}")),
    };
    let mut a = current_anchor(app);
    if a.edge == e {
        return Ok(());
    }
    a.edge = e;
    apply_anchor(app, a);
    log::info!("edge set: {}", a.edge.as_str());
    Ok(())
}

/// 读当前锚点（启动时前端校正镜像布局）
#[tauri::command]
pub fn get_dot_anchor(app: AppHandle<Wry>) -> AnchorDto {
    current_anchor(&app).into()
}

/// 设置锚点（可只改一边）：持久化 + 重定位。换边时 y_ratio 保持。
#[tauri::command]
pub fn set_dot_anchor(
    app: AppHandle<Wry>,
    edge: Option<String>,
    y_ratio: Option<f64>,
) -> Result<AnchorDto, String> {
    let mut a = current_anchor(&app);
    if let Some(e) = edge {
        a.edge = match e.as_str() {
            "left" => Edge::Left,
            "right" => Edge::Right,
            other => return Err(format!("bad edge {other}")),
        };
    }
    if let Some(r) = y_ratio {
        if !(0.0..=1.0).contains(&r) {
            return Err("y_ratio out of range".into());
        }
        a.y_ratio = r;
    }
    apply_anchor(&app, a);
    log::info!(
        "dot anchor set: edge={} y={:.3}",
        a.edge.as_str(),
        a.y_ratio
    );
    // 广播偏好（拖拽换边时同步菜单勾选态与前端镜像）
    crate::settings::broadcast(&app);
    Ok(a.into())
}

/// 沿边缘拖拽：垂直位置实时随动（前端按 rAF 合并增量调用）。
/// 钳制包络完整留在屏内（上下各留 4px 余量）。
#[tauri::command]
pub fn nudge_dot(app: AppHandle<Wry>, dy_px: f64) {
    if !dy_px.is_finite() || dy_px == 0.0 {
        return;
    }
    app.state::<Interaction>()
        .dot_dragging
        .store(true, Ordering::SeqCst);
    let app2 = app.clone();
    let _ = app.run_on_main_thread(move || {
        let Some(mtm) = objc2::MainThreadMarker::new() else {
            return;
        };
        let state = app2.state::<Interaction>();
        let p = state.panel.as_panel();
        let screen = objc2_app_kit::NSScreen::screens(mtm)
            .iter()
            .next()
            .expect("at least one screen");
        // 钳制在可用安全区（visibleFrame）内，避开菜单栏与 Dock（P5）
        let visible = screen.visibleFrame();
        let lo = visible.origin.y + 4.0;
        let hi = (visible.origin.y + visible.size.height - ENVELOPE_H - 4.0).max(lo);
        let mut f = p.frame();
        // 符号：webview dy 原点在左上（下移为正），AppKit frame 原点在左下
        //（上移为正）——鼠标上移 dy<0 → origin.y 增大 → 窗口上移
        f.origin.y = (f.origin.y - dy_px).clamp(lo, hi);
        p.setFrameOrigin(NSPoint::new(f.origin.x, f.origin.y));
    });
}

/// 拖拽结束：由当前帧位置反算 y_ratio（屏高百分比）并持久化。
#[tauri::command]
pub fn commit_dot_position(app: AppHandle<Wry>) -> Result<AnchorDto, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    let app2 = app.clone();
    let _ = app.run_on_main_thread(move || {
        let send = |a: Result<DotAnchor, String>| {
            let _ = tx.send(a);
        };
        let Some(mtm) = objc2::MainThreadMarker::new() else {
            send(Err("no main thread marker".into()));
            return;
        };
        let state = app2.state::<Interaction>();
        state.dot_dragging.store(false, Ordering::SeqCst);
        let frame = state.panel.as_panel().frame();
        let screen = objc2_app_kit::NSScreen::screens(mtm)
            .iter()
            .next()
            .expect("at least one screen");
        let screen_h = screen.frame().origin.y + screen.frame().size.height;
        // 微点中心 = 包络垂直中点（距屏幕底部）；换算为屏高百分比并钳制
        let center_y = frame.origin.y + frame.size.height / 2.0;
        let mut a = *state.anchor.lock().unwrap();
        a.y_ratio = (center_y / screen_h).clamp(0.02, 0.98);
        // 回写内存锚点：换边等后续命令读 current_anchor 时拿到的才是新鲜值。
        // 只持久化不回写 → set_dot_anchor 用陈旧 y 重摆窗口，拖拽高度丢失
        *state.anchor.lock().unwrap() = a;
        send(Ok(a));
    });
    let anchor = rx
        .recv_timeout(Duration::from_secs(1))
        .map_err(|_| "main thread commit timeout")??;
    persist_anchor(&app, anchor);
    log::info!(
        "dot position committed: edge={} y={:.3}",
        anchor.edge.as_str(),
        anchor.y_ratio
    );
    Ok(anchor.into())
}

