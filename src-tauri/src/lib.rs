use std::path::PathBuf;

// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/
#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
}

fn startup_pdf_path() -> Option<PathBuf> {
    std::env::args().skip(1).find_map(|arg| {
        let cleaned = arg
            .strip_prefix("file://")
            .map(|path| path.replace("%20", " "))
            .unwrap_or(arg);
        let path = PathBuf::from(cleaned);
        let is_pdf = path
            .extension()
            .and_then(|extension| extension.to_str())
            .map(|extension| extension.eq_ignore_ascii_case("pdf"))
            .unwrap_or(false);

        (path.exists() && is_pdf).then_some(path)
    })
}

#[tauri::command]
fn get_startup_file() -> Option<String> {
    startup_pdf_path().map(|path| path.to_string_lossy().to_string())
}

#[tauri::command]
fn read_startup_pdf_bytes() -> Result<Vec<u8>, String> {
    let path = startup_pdf_path().ok_or_else(|| "No startup PDF path was provided".to_string())?;
    std::fs::read(&path)
        .map_err(|error| format!("Failed to read startup PDF '{}': {error}", path.display()))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            greet,
            get_startup_file,
            read_startup_pdf_bytes
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
