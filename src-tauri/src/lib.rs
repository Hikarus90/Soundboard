mod audio;
mod discord_setup;
mod google_auth;
mod youtube;

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopInfo {
    pub platform: String,
    pub arch: String,
    pub version: String,
    pub is_windows: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DesktopAudioConfig {
    pub output_device_id: Option<String>,
    pub output_device_label: Option<String>,
    pub mic_device_id: Option<String>,
    pub mic_volume: Option<f64>,
    pub mic_gate_enabled: Option<bool>,
    pub mic_gate_threshold_db: Option<f64>,
    pub sound_normalize_enabled: Option<bool>,
    pub sound_boost: Option<f64>,
    pub local_monitor: Option<bool>,
    pub auto_reconnect_routing: Option<bool>,
    pub global_hotkeys_enabled: Option<bool>,
    pub global_hotkey_modifier: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VBCableCheckResult {
    pub detected: bool,
    pub details: String,
}

fn config_file_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("Unable to resolve app config directory: {e}"))?;
    fs::create_dir_all(&dir).map_err(|e| format!("Unable to create config directory: {e}"))?;
    Ok(dir.join("hikasound-desktop.json"))
}

#[tauri::command]
fn get_desktop_info(app: AppHandle) -> DesktopInfo {
    DesktopInfo {
        platform: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        version: app.package_info().version.to_string(),
        is_windows: cfg!(target_os = "windows"),
    }
}

#[tauri::command]
fn load_desktop_config(app: AppHandle) -> Result<Option<DesktopAudioConfig>, String> {
    let path = config_file_path(&app)?;
    if !path.exists() {
        return Ok(None);
    }
    let raw = fs::read_to_string(&path).map_err(|e| format!("Failed to read desktop config: {e}"))?;
    let parsed: DesktopAudioConfig =
        serde_json::from_str(&raw).map_err(|e| format!("Invalid desktop config JSON: {e}"))?;
    Ok(Some(parsed))
}

#[tauri::command]
fn save_desktop_config(app: AppHandle, config: DesktopAudioConfig) -> Result<(), String> {
    let path = config_file_path(&app)?;
    let serialized = serde_json::to_string_pretty(&config)
        .map_err(|e| format!("Failed to serialize desktop config: {e}"))?;
    fs::write(&path, serialized).map_err(|e| format!("Failed to write desktop config: {e}"))?;
    Ok(())
}

#[tauri::command]
fn open_windows_sound_settings() -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::process::Command;
        let status = Command::new("cmd")
            .args(["/C", "start", "", "ms-settings:sound"])
            .status();
        if status.is_ok() {
            return Ok(());
        }
        Command::new("control")
            .arg("mmsys.cpl")
            .spawn()
            .map_err(|e| format!("Unable to open Windows Sound settings: {e}"))?;
        return Ok(());
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("Windows Sound settings are only available on Windows.".to_string())
    }
}

#[tauri::command]
fn detect_windows_vbcable() -> VBCableCheckResult {
    #[cfg(target_os = "windows")]
    {
        use std::process::Command;
        let output = Command::new("powershell")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "Get-CimInstance Win32_SoundDevice | Where-Object { $_.Name -match 'VB-Audio|CABLE|VoiceMeeter' } | Select-Object -ExpandProperty Name",
            ])
            .output();
        match output {
            Ok(out) => {
                let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
                let detected = !text.is_empty();
                VBCableCheckResult {
                    detected,
                    details: text,
                }
            }
            Err(e) => VBCableCheckResult {
                detected: false,
                details: format!("Check unavailable: {e}"),
            },
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        VBCableCheckResult {
            detected: false,
            details: "Non-Windows OS".to_string(),
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .invoke_handler(tauri::generate_handler![
            get_desktop_info,
            load_desktop_config,
            save_desktop_config,
            open_windows_sound_settings,
            detect_windows_vbcable,
            youtube::yt_info,
            youtube::yt_waveform,
            youtube::yt_extract,
            youtube::yt_thumbnail,
            youtube::clip_from_pcm,
            google_auth::google_login,
            google_auth::google_login_cancel,
            google_auth::google_login_available,
            discord_setup::list_capture_devices,
            discord_setup::discord_mode_status,
            discord_setup::discord_mode_enable,
            discord_setup::discord_mode_disable,
            discord_setup::install_vbcable,
            discord_setup::cable_fix_levels,
            discord_setup::cable_input_peak,
            discord_setup::prepare_for_update
        ])
        .setup(|app| {
            youtube::startup_maintenance(app.handle().clone());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building HikaSound desktop application")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                discord_setup::restore_on_exit(app);
            }
        });
}
