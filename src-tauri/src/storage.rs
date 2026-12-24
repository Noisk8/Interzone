// Persistencia atómica nativa en disco para sesiones .zone y exportaciones WAV/MIDI.
// Usa escritura temporal + fsync (sync_all) + rename atómico para evitar corrupción ante cortes de energía.

use serde::Serialize;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutosaveWriteDto {
    pub saved_at: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutosaveReadDto {
    pub saved_at: u64,
    pub bytes: Vec<u8>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportFileDto {
    pub saved: bool,
    pub path: String,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn atomic_write_bytes(target: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = target.with_extension("tmp");
    {
        let mut f = File::create(&tmp).map_err(|e| e.to_string())?;
        f.write_all(bytes).map_err(|e| e.to_string())?;
        f.sync_all().map_err(|e| e.to_string())?;
    }
    fs::rename(&tmp, target).map_err(|e| e.to_string())
}

fn autosave_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    Ok(dir.join("autosave").join("current-session.zone"))
}

fn exports_dir(app: &AppHandle) -> PathBuf {
    app.path()
        .document_dir()
        .or_else(|_| app.path().download_dir())
        .unwrap_or_else(|_| std::env::temp_dir())
        .join("INTERZONE")
}

#[tauri::command]
pub fn storage_autosave_write(
    app: AppHandle,
    bytes: Vec<u8>,
) -> Result<AutosaveWriteDto, String> {
    let path = autosave_path(&app)?;
    atomic_write_bytes(&path, &bytes)?;
    Ok(AutosaveWriteDto { saved_at: now_ms() })
}

#[tauri::command]
pub fn storage_autosave_read(app: AppHandle) -> Result<Option<AutosaveReadDto>, String> {
    let path = autosave_path(&app)?;
    if !path.exists() {
        return Ok(None);
    }
    let meta = fs::metadata(&path).map_err(|e| e.to_string())?;
    let saved_at = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or_else(now_ms);
    let bytes = fs::read(&path).map_err(|e| e.to_string())?;
    Ok(Some(AutosaveReadDto { saved_at, bytes }))
}

#[tauri::command]
pub fn storage_export_file(
    app: AppHandle,
    #[allow(non_snake_case)] defaultName: String,
    ext: String,
    bytes: Vec<u8>,
) -> Result<ExportFileDto, String> {
    let clean_name: String = Path::new(&defaultName)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("interzone-export")
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' {
                c
            } else {
                '_'
            }
        })
        .collect();

    let sub = match ext.as_str() {
        "zone" => "Sessions",
        "wav" => "Audio",
        "mid" | "midi" => "MIDI",
        _ => "Exports",
    };
    let target = exports_dir(&app).join(sub).join(clean_name);
    atomic_write_bytes(&target, &bytes)?;
    Ok(ExportFileDto {
        saved: true,
        path: target.to_string_lossy().into_owned(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn atomic_write_creates_and_replaces_without_leftover_tmp() {
        let dir = std::env::temp_dir().join(format!("iz-rust-test-{}", now_ms()));
        let target = dir.join("nested").join("session.zone");
        atomic_write_bytes(&target, b"ZONEv1-a").expect("first atomic write");
        assert_eq!(fs::read(&target).unwrap(), b"ZONEv1-a");
        assert!(!target.with_extension("tmp").exists());

        atomic_write_bytes(&target, b"ZONEv1-updated").expect("second atomic write");
        assert_eq!(fs::read(&target).unwrap(), b"ZONEv1-updated");
        assert!(!target.with_extension("tmp").exists());
        let _ = fs::remove_dir_all(&dir);
    }
}
