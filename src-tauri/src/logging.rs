/*
 * logging.rs — 统一日志管线（Phase 2，2026-11-06 决议）
 *
 * tauri-plugin-log 单一管线：Rust log:: 宏 + 前端 plugin-log JS API 都汇入
 * 同一份文件日志。v1 零配置（路径/级别写死，无 UI 配置项）。
 *
 * - 文件：`app_log_dir()` = ~/Library/Logs/{bundle-id}/cundu.log
 * - 级别：dev Debug / release Info（cfg!(debug_assertions) 分流，非配置文件）
 * - 轮转：KeepAll（存档 cundu_YYYY-MM-DD_HH-MM-SS.log，时间戳字典序即时间序）
 *   + max_file_size 1MB；存档上限 7 个（启动时清理，见 prune_archives）
 * - 目标：LogDir 文件 + Webview（前端 attachConsole 消费）+ Stdout（仅 dev）
 */
use log::LevelFilter;
use tauri::Runtime;
use tauri_plugin_log::{RotationStrategy, Target, TargetKind, TimezoneStrategy};

/// 日志基础文件名：当前文件 `cundu.log`，轮转存档 `cundu_<timestamp>.log`
const LOG_NAME: &str = "cundu";
/// 存档上限：超出后按文件名字典序（即时间序）清理最旧
const MAX_ARCHIVES: usize = 7;

pub fn plugin<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
    let mut targets = vec![
        Target::new(TargetKind::LogDir {
            file_name: Some(LOG_NAME.into()),
        }),
        Target::new(TargetKind::Webview),
    ];
    // stdout 在打包产物中不可见，仅 dev 输出到终端
    if cfg!(debug_assertions) {
        targets.push(Target::new(TargetKind::Stdout));
    }

    tauri_plugin_log::Builder::new()
        .level(if cfg!(debug_assertions) {
            LevelFilter::Debug
        } else {
            LevelFilter::Info
        })
        .timezone_strategy(TimezoneStrategy::UseLocal)
        .rotation_strategy(RotationStrategy::KeepAll)
        .max_file_size(1_024 * 1_024)
        // 第三方静音（ETL 引入后逐个补）。wry 在运行时以 tauri_runtime_wry 为目标名
        .level_for("tao", LevelFilter::Warn)
        .level_for("wry", LevelFilter::Warn)
        .level_for("tauri_runtime_wry", LevelFilter::Warn)
        .level_for("reqwest", LevelFilter::Warn)
        .targets(targets)
        .build()
}

/// KeepAll 轮转只增不减：启动时清理最旧存档（仅 `cundu_*.log` 含时间戳的
/// 轮转档与 `.log.bak` 冲突副本，绝不触碰当前文件 `cundu.log`）。
pub fn prune_archives(log_dir: &std::path::Path) {
    let Ok(entries) = std::fs::read_dir(log_dir) else {
        return;
    };
    let mut archives: Vec<std::path::PathBuf> = entries
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .map(|n| {
                    n.starts_with(LOG_NAME)
                        && n != format!("{LOG_NAME}.log")
                        && (n.ends_with(".log") || n.ends_with(".log.bak"))
                })
                .unwrap_or(false)
        })
        .collect();
    archives.sort();
    if archives.len() > MAX_ARCHIVES {
        for old in &archives[..archives.len() - MAX_ARCHIVES] {
            let _ = std::fs::remove_file(old);
        }
    }
}
