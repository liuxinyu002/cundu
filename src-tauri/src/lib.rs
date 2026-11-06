mod panel;

/// 开发诊断：webview console 桥接到终端/诊断文件
#[tauri::command]
fn dev_log(msg: String) {
    panel::diag_log(&format!("[webview] {msg}"));
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_nspanel::init())
        .setup(|app| {
            panel::init(app.handle())?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![panel::set_region, dev_log])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
