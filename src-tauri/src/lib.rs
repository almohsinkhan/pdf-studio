use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

static OCR_FILE_COUNTER: AtomicU64 = AtomicU64::new(0);

struct TempPng(PathBuf);

impl Drop for TempPng {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    let clean: Vec<u8> = input
        .bytes()
        .filter(|byte| !byte.is_ascii_whitespace())
        .collect();
    if clean.len() % 4 != 0 {
        return Err("Invalid base64 image data.".to_string());
    }

    fn value(byte: u8) -> Option<u8> {
        match byte {
            b'A'..=b'Z' => Some(byte - b'A'),
            b'a'..=b'z' => Some(byte - b'a' + 26),
            b'0'..=b'9' => Some(byte - b'0' + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    }

    let mut decoded = Vec::with_capacity(clean.len() / 4 * 3);
    let groups = clean.chunks_exact(4);
    let group_count = groups.len();
    for (index, group) in groups.enumerate() {
        let final_group = index + 1 == group_count;
        let first = value(group[0]).ok_or("Invalid base64 image data.")?;
        let second = value(group[1]).ok_or("Invalid base64 image data.")?;
        let third_padding = group[2] == b'=';
        let fourth_padding = group[3] == b'=';
        if (!final_group && (third_padding || fourth_padding)) || (third_padding && !fourth_padding)
        {
            return Err("Invalid base64 image data.".to_string());
        }

        decoded.push((first << 2) | (second >> 4));
        if !third_padding {
            let third = value(group[2]).ok_or("Invalid base64 image data.")?;
            decoded.push((second << 4) | (third >> 2));
            if !fourth_padding {
                let fourth = value(group[3]).ok_or("Invalid base64 image data.")?;
                decoded.push((third << 6) | fourth);
            } else if group[3] != b'=' {
                return Err("Invalid base64 image data.".to_string());
            }
        }
    }

    Ok(decoded)
}

#[tauri::command]
fn ocr_image_bytes(image_base64: String) -> Result<String, String> {
    let image_base64 = if image_base64
        .get(.."data:image/png;base64,".len())
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("data:image/png;base64,"))
    {
        &image_base64["data:image/png;base64,".len()..]
    } else {
        image_base64.as_str()
    };
    let image_bytes = decode_base64(image_base64)?;
    let counter = OCR_FILE_COUNTER.fetch_add(1, Ordering::Relaxed);
    let temp_path = std::env::temp_dir().join(format!(
        "pdf_studio_ocr_{}_{}.png",
        std::process::id(),
        counter
    ));
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temp_path)
        .map_err(|error| format!("Failed to create temporary OCR image: {error}"))?;
    let temp_png = TempPng(temp_path.clone());
    std::io::Write::write_all(&mut file, &image_bytes)
        .map_err(|error| format!("Failed to write temporary OCR image: {error}"))?;
    drop(file);

    let output = Command::new("tesseract")
        .arg(&temp_path)
        .arg("stdout")
        .arg("--psm")
        .arg("3")
        .output();
    drop(temp_png);

    let output = output.map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            "Tesseract is not installed. Run: sudo dnf install tesseract".to_string()
        } else {
            format!("Failed to run Tesseract: {error}")
        }
    })?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            format!("Tesseract exited with status {}.", output.status)
        } else {
            format!("Tesseract OCR failed: {stderr}")
        });
    }

    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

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

#[tauri::command]
fn open_containing_folder(path: String) -> Result<(), String> {
    let file_path = PathBuf::from(path);
    let folder = file_path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| std::path::Path::new("."));

    #[cfg(target_os = "linux")]
    let mut command = {
        let mut command = Command::new("xdg-open");
        command.arg(folder);
        command
    };
    #[cfg(target_os = "macos")]
    let mut command = {
        let mut command = Command::new("open");
        command.arg(folder);
        command
    };
    #[cfg(target_os = "windows")]
    let mut command = {
        let mut command = Command::new("explorer");
        command.arg(folder);
        command
    };

    command
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("Failed to open containing folder: {error}"))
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
            read_startup_pdf_bytes,
            ocr_image_bytes,
            open_containing_folder
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
