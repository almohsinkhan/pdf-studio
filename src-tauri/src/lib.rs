#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

static OCR_FILE_COUNTER: AtomicU64 = AtomicU64::new(0);
static PDF_TOOL_COUNTER: AtomicU64 = AtomicU64::new(0);

struct TempDirectory(PathBuf);

impl Drop for TempDirectory {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn create_pdf_tool_temp_dir(prefix: &str) -> Result<TempDirectory, String> {
    let base = std::env::temp_dir();
    for _ in 0..100 {
        let counter = PDF_TOOL_COUNTER.fetch_add(1, Ordering::Relaxed);
        let path = base.join(format!(
            "pdf_studio_{prefix}_{}_{}",
            std::process::id(),
            counter
        ));
        let mut builder = std::fs::DirBuilder::new();
        #[cfg(unix)]
        builder.mode(0o700);
        match builder.create(&path) {
            Ok(()) => {
                let temp_dir = TempDirectory(path);
                #[cfg(unix)]
                if let Err(error) =
                    std::fs::set_permissions(&temp_dir.0, std::fs::Permissions::from_mode(0o700))
                {
                    return Err(format!("Failed to secure temporary PDF workspace: {error}"));
                }
                return Ok(temp_dir);
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => {
                return Err(format!("Failed to create temporary PDF workspace: {error}"));
            }
        }
    }
    Err("Failed to create a unique temporary PDF workspace.".to_string())
}

fn write_temp_file(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    options.mode(0o600);
    let mut file = options.open(path)?;
    #[cfg(unix)]
    file.set_permissions(std::fs::Permissions::from_mode(0o600))?;
    std::io::Write::write_all(&mut file, bytes)
}

#[cfg(all(test, unix))]
mod temp_permissions_tests {
    use super::{create_pdf_tool_temp_dir, write_temp_file};
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn temporary_workspace_and_file_are_owner_only() {
        let temp_dir = create_pdf_tool_temp_dir("permissions-test").unwrap();
        assert_eq!(
            std::fs::metadata(&temp_dir.0).unwrap().permissions().mode() & 0o777,
            0o700
        );

        let path = temp_dir.0.join("private.tmp");
        write_temp_file(&path, b"private").unwrap();
        assert_eq!(
            std::fs::metadata(path).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }
}

fn run_pdf_tool(command: &mut Command, tool: &str) -> Result<std::process::Output, String> {
    command.output().map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            format!("{tool} is not installed. Install it with your system package manager.")
        } else {
            format!("Failed to run {tool}: {error}")
        }
    })
}

fn check_pdf_tool_output(
    output: std::process::Output,
    tool: &str,
    failure_message: &str,
) -> Result<(), String> {
    if output.status.success() {
        return Ok(());
    }
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    Err(if stderr.is_empty() {
        format!(
            "{failure_message} ({tool} exited with status {}).",
            output.status
        )
    } else {
        format!("{failure_message}: {stderr}")
    })
}

#[tauri::command]
fn compress_pdf(input_bytes: Vec<u8>, compression_level: u8) -> Result<Vec<u8>, String> {
    if compression_level > 100 {
        return Err("Compression level must be between 0 and 100.".to_string());
    }
    let level = u32::from(compression_level);
    let dpi = 300 - (level * 228 + 50) / 100;
    let quality = 95 - (level * 55 + 50) / 100;
    let temp_dir = create_pdf_tool_temp_dir("compress")?;
    let input_path = temp_dir.0.join("input.pdf");
    let output_path = temp_dir.0.join("output.pdf");
    write_temp_file(&input_path, &input_bytes)
        .map_err(|error| format!("Failed to write temporary input PDF: {error}"))?;

    let mut command = Command::new("gs");
    command
        .arg("-sDEVICE=pdfwrite")
        .arg("-dCompatibilityLevel=1.4")
        .arg("-dDownsampleColorImages=true")
        .arg(format!("-dColorImageResolution={dpi}"))
        .arg("-dColorImageDownsampleType=/Bicubic")
        .arg("-dDownsampleGrayImages=true")
        .arg(format!("-dGrayImageResolution={dpi}"))
        .arg("-dGrayImageDownsampleType=/Bicubic")
        .arg("-dDownsampleMonoImages=true")
        .arg(format!("-dMonoImageResolution={dpi}"))
        .arg("-dAutoFilterColorImages=false")
        .arg("-dColorImageFilter=/DCTEncode")
        .arg(format!("-dJPEGQ={quality}"))
        .arg("-dNOPAUSE")
        .arg("-dQUIET")
        .arg("-dBATCH")
        .arg(format!("-sOutputFile={}", output_path.display()))
        .arg(&input_path);
    let output = run_pdf_tool(&mut command, "Ghostscript (gs)")?;
    check_pdf_tool_output(output, "Ghostscript", "PDF compression failed")?;
    std::fs::read(&output_path).map_err(|error| format!("Failed to read compressed PDF: {error}"))
}

#[tauri::command]
fn protect_or_unlock_pdf(
    input_bytes: Vec<u8>,
    mode: String,
    password: String,
) -> Result<Vec<u8>, String> {
    if mode == "protect" && password.is_empty() {
        return Err("Enter a password.".to_string());
    }
    let temp_dir = create_pdf_tool_temp_dir("qpdf")?;
    let input_path = temp_dir.0.join("input.pdf");
    let output_path = temp_dir.0.join("output.pdf");
    write_temp_file(&input_path, &input_bytes)
        .map_err(|error| format!("Failed to write temporary input PDF: {error}"))?;

    let mut command = Command::new("qpdf");
    match mode.as_str() {
        "protect" => {
            command
                .arg("--encrypt")
                .arg(&password)
                .arg(&password)
                .arg("256")
                .arg("--")
                .arg(&input_path)
                .arg(&output_path);
        }
        "unlock" => {
            command
                .arg(format!("--password={password}"))
                .arg("--decrypt")
                .arg(&input_path)
                .arg(&output_path);
        }
        _ => return Err("Choose Protect or Unlock mode.".to_string()),
    }
    let output = run_pdf_tool(&mut command, "qpdf")?;
    if !(output.status.success() || (mode == "unlock" && output.status.code() == Some(3))) {
        check_pdf_tool_output(
            output,
            "qpdf",
            if mode == "unlock" {
                "Could not unlock the PDF. Check the password and try again"
            } else {
                "Could not protect the PDF"
            },
        )?;
    }
    std::fs::read(&output_path).map_err(|error| format!("Failed to read processed PDF: {error}"))
}

#[tauri::command]
fn convert_office_to_pdf(input_bytes: Vec<u8>, filename: String) -> Result<Vec<u8>, String> {
    let extension = PathBuf::from(&filename)
        .extension()
        .and_then(|extension| extension.to_str())
        .map(str::to_ascii_lowercase)
        .ok_or_else(|| "Choose a supported Office document.".to_string())?;
    if !["docx", "pptx", "xlsx", "odt", "ods", "odp"].contains(&extension.as_str()) {
        return Err("Supported formats are DOCX, PPTX, XLSX, ODT, ODS, and ODP.".to_string());
    }

    let temp_dir = create_pdf_tool_temp_dir("office")?;
    let input_path = temp_dir.0.join(format!("input.{extension}"));
    let output_path = temp_dir.0.join("input.pdf");
    write_temp_file(&input_path, &input_bytes)
        .map_err(|error| format!("Failed to write temporary Office document: {error}"))?;

    let mut command = Command::new("libreoffice");
    command
        .arg("--headless")
        .arg("--convert-to")
        .arg("pdf")
        .arg("--outdir")
        .arg(&temp_dir.0)
        .arg(&input_path);
    let output = run_pdf_tool(&mut command, "LibreOffice (libreoffice)")?;
    check_pdf_tool_output(output, "LibreOffice", "Office-to-PDF conversion failed")?;
    std::fs::read(&output_path)
        .map_err(|error| format!("LibreOffice did not produce the expected PDF output: {error}"))
}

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
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    options.mode(0o600);
    let mut file = options
        .open(&temp_path)
        .map_err(|error| format!("Failed to create temporary OCR image: {error}"))?;
    let temp_png = TempPng(temp_path.clone());
    #[cfg(unix)]
    file.set_permissions(std::fs::Permissions::from_mode(0o600))
        .map_err(|error| format!("Failed to secure temporary OCR image: {error}"))?;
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
fn read_startup_pdf_bytes() -> Result<tauri::ipc::Response, String> {
    let path = startup_pdf_path().ok_or_else(|| "No startup PDF path was provided".to_string())?;
    let bytes = std::fs::read(&path)
        .map_err(|error| format!("Failed to read startup PDF '{}': {error}", path.display()))?;
    Ok(tauri::ipc::Response::new(bytes))
}

fn render_pdf_page_one_preview(path: PathBuf) -> Result<tauri::ipc::Response, String> {
    let temp_dir = create_pdf_tool_temp_dir("preview")?;
    let output_prefix = temp_dir.0.join("page-one");
    let output = Command::new("pdftoppm")
        .args(["-png", "-r", "120", "-f", "1", "-l", "1", "-singlefile"])
        .arg(&path)
        .arg(&output_prefix)
        .output()
        .map_err(|error| format!("Failed to start pdftoppm: {error}"))?;

    if !output.status.success() {
        return Err(format!(
            "pdftoppm failed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }

    let preview_path = output_prefix.with_extension("png");
    let bytes = std::fs::read(&preview_path).map_err(|error| {
        format!(
            "Failed to read PDF page preview '{}': {error}",
            preview_path.display()
        )
    })?;
    if bytes.is_empty() {
        return Err("pdftoppm produced an empty page preview".to_string());
    }

    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
async fn render_startup_pdf_page_one_preview() -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let path = startup_pdf_path()
            .ok_or_else(|| "No startup PDF path was provided".to_string())?;
        render_pdf_page_one_preview(path)
    })
    .await
    .map_err(|error| format!("Failed to render startup PDF preview: {error}"))?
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
        .invoke_handler(tauri::generate_handler![
            greet,
            get_startup_file,
            read_startup_pdf_bytes,
            render_startup_pdf_page_one_preview,
            ocr_image_bytes,
            open_containing_folder,
            compress_pdf,
            protect_or_unlock_pdf,
            convert_office_to_pdf
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
