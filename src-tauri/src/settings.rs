/*
 * settings.rs — Phase 5：偏好持久化（FR-07 get_settings / set_settings）
 *
 * settings.json（tauri-plugin-store）承载非几何偏好：字号三档 / 聚焦深度 /
 * 手绘模式 / 首次引导已读标记。停靠边不在本文件——dot-anchor.json（P4）是
 * 唯一事实来源，Settings DTO 读取时实时并入（写边走 set_dot_anchor 同一路径，
 * 持久化 + 重定位 + 事件全链复用）。
 *
 * 字号 scale 与 Calm 模式的「生效」（重算三档布局 / 墨迹密度收敛）按 ROADMAP
 * 属 Phase 6 设置页；本阶段职责 = 持久化 + 菜单勾选态 + settings:changed 分发。
 * 聚焦深度即时生效（遮罩强度，focus.rs apply_depth）。
 */
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Wry};
use tauri_plugin_store::StoreExt;

const SETTINGS_FILE: &str = "settings.json";

/// 聚焦遮罩暗化强度（DESIGN §4.2：轻 8–12% / 深 16–20%，取区间中值）
pub const FOCUS_ALPHA_LIGHT: f64 = 0.10;
pub const FOCUS_ALPHA_DEEP: f64 = 0.18;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FontScale {
    Compact,
    Standard,
    Relaxed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FocusDepth {
    Light,
    Deep,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum InkMode {
    Sketch,
    Calm,
}

/// Settings DTO（前端 snake_case 透传；edge 为 dot-anchor 实时镜像）
#[derive(Debug, Clone, Serialize)]
pub struct Settings {
    pub font_scale: FontScale,
    pub edge: &'static str,
    pub focus_depth: FocusDepth,
    pub ink_mode: InkMode,
    pub gesture_hint_seen: bool,
}

impl Settings {
    pub fn focus_alpha(&self) -> f64 {
        match self.focus_depth {
            FocusDepth::Light => FOCUS_ALPHA_LIGHT,
            FocusDepth::Deep => FOCUS_ALPHA_DEEP,
        }
    }
}

fn read<T: DeserializeOwned>(
    store: Option<&tauri_plugin_store::Store<Wry>>,
    key: &str,
    default: T,
) -> T {
    store
        .and_then(|s| s.get(key))
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or(default)
}

pub fn load_settings(app: &AppHandle<Wry>) -> Settings {
    let store = app.store(SETTINGS_FILE).ok();
    Settings {
        font_scale: read(store.as_deref(), "font_scale", FontScale::Standard),
        edge: crate::panel::current_anchor(app).edge.as_str(),
        focus_depth: read(store.as_deref(), "focus_depth", FocusDepth::Light),
        ink_mode: read(store.as_deref(), "ink_mode", InkMode::Sketch),
        gesture_hint_seen: read(store.as_deref(), "gesture_hint_seen", false),
    }
}

fn persist<T: Serialize>(app: &AppHandle<Wry>, key: &str, value: T) {
    if let Ok(store) = app.store(SETTINGS_FILE) {
        store.set(
            key,
            serde_json::to_value(value).unwrap_or(serde_json::Value::Null),
        );
        if let Err(e) = store.save() {
            log::info!("settings save failed ({key}): {e}");
        }
    }
}

/// 广播当前偏好：前端 useSettings 镜像 + 菜单勾选态刷新。
/// set_settings / 菜单切换 / set_dot_anchor（拖拽换边）三条写路径共用。
pub fn broadcast(app: &AppHandle<Wry>) {
    let s = load_settings(app);
    let payload = serde_json::to_value(&s).unwrap_or(serde_json::Value::Null);
    let _ = app.emit("settings:changed", payload);
    crate::menu::sync_checks(app);
}

pub fn set_font_scale(app: &AppHandle<Wry>, v: FontScale) {
    persist(app, "font_scale", v);
    broadcast(app);
}

pub fn set_edge(app: &AppHandle<Wry>, edge: &str) {
    if crate::panel::set_edge_only(app, edge).is_ok() {
        broadcast(app);
    }
}

/* ---------------- IPC ---------------- */

#[tauri::command]
pub fn get_settings(app: AppHandle<Wry>) -> Settings {
    load_settings(&app)
}

#[tauri::command]
pub fn set_settings(
    app: AppHandle<Wry>,
    font_scale: Option<String>,
    edge: Option<String>,
    focus_depth: Option<String>,
    ink_mode: Option<String>,
) -> Result<Settings, String> {
    let parse = |v: &String| -> serde_json::Value { serde_json::Value::String(v.clone()) };
    if let Some(v) = &font_scale {
        let f: FontScale = serde_json::from_value(parse(v))
            .map_err(|_| format!("bad font_scale {v}"))?;
        persist(&app, "font_scale", f);
    }
    if let Some(v) = &edge {
        crate::panel::set_edge_only(&app, v)?;
    }
    if let Some(v) = &focus_depth {
        let d: FocusDepth =
            serde_json::from_value(parse(v)).map_err(|_| format!("bad focus_depth {v}"))?;
        persist(&app, "focus_depth", d);
        crate::focus::apply_depth(&app); // 聚焦进行中 → 遮罩强度即时生效
    }
    if let Some(v) = &ink_mode {
        let m: InkMode =
            serde_json::from_value(parse(v)).map_err(|_| format!("bad ink_mode {v}"))?;
        persist(&app, "ink_mode", m);
    }
    broadcast(&app);
    log::info!("settings updated");
    Ok(load_settings(&app))
}

#[tauri::command]
pub fn mark_gesture_hint_seen(app: AppHandle<Wry>) {
    persist(&app, "gesture_hint_seen", true);
}
