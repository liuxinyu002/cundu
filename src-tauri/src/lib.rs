mod panel;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_nspanel::init())
        .setup(|app| {
            panel::init(app.handle())?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![panel::set_region])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
