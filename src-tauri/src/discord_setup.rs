//! One-click Discord setup on Windows.
//!
//! 1. Installs VB-Cable (downloaded from vb-audio.com, the official source)
//!    with a single administrator prompt.
//! 2. "Discord mode": makes "CABLE Output" the Windows default microphone, so
//!    Discord (whose input is "Default" out of the box) hears HikaSound's mix
//!    of your real microphone + the soundboard without touching Discord's
//!    settings. The previous default microphone is remembered and restored
//!    when HikaSound closes or Discord mode is turned off.

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

#[derive(Debug, Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct CaptureDevice {
    pub id: String,
    pub name: String,
    pub is_default: bool,
    pub is_virtual_cable: bool,
}

#[derive(Debug, Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct DiscordModeState {
    active: bool,
    previous_id: Option<String>,
    previous_name: Option<String>,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DiscordModeStatus {
    pub supported: bool,
    pub active: bool,
    pub cable_installed: bool,
    /// The user's real microphone (Windows default before Discord mode).
    pub physical_mic_name: Option<String>,
}

pub fn is_virtual_cable_name(name: &str) -> bool {
    let n = name.to_lowercase();
    n.contains("vb-audio") || n.contains("cable output") || n.contains("cable input") || n.contains("voicemeeter")
}

fn state_path(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("Cartella configurazione non disponibile: {e}"))?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("discord-mode.json"))
}

fn load_state(app: &AppHandle) -> DiscordModeState {
    state_path(app)
        .ok()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_state(app: &AppHandle, state: &DiscordModeState) {
    if let Ok(p) = state_path(app) {
        let _ = std::fs::write(p, serde_json::to_string_pretty(state).unwrap_or_default());
    }
}

/// Picks the VB-Cable zip with the highest version number linked from the page.
pub fn pick_vbcable_url(page: &str) -> Option<String> {
    const MARK: &str = "VBCABLE_Driver_Pack";
    let mut best: Option<u32> = None;
    let mut rest = page;
    while let Some(pos) = rest.find(MARK) {
        let after = &rest[pos + MARK.len()..];
        let digits: String = after.chars().take_while(|c| c.is_ascii_digit()).collect();
        if !digits.is_empty() && after[digits.len()..].to_lowercase().starts_with(".zip") {
            if let Ok(n) = digits.parse::<u32>() {
                best = Some(best.map_or(n, |b| b.max(n)));
            }
        }
        rest = &after[..];
    }
    best.map(|n| format!("https://download.vb-audio.com/Download_CABLE/VBCABLE_Driver_Pack{n}.zip"))
}

#[cfg(target_os = "windows")]
#[allow(non_snake_case)]
mod win {
    use super::CaptureDevice;
    use std::ffi::c_void;
    use windows::core::{GUID, HRESULT, PCWSTR};
    use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
    use windows::Win32::Media::Audio::{
        eCapture, eCommunications, eConsole, eMultimedia, ERole, IMMDeviceEnumerator, MMDeviceEnumerator,
        DEVICE_STATE_ACTIVE,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED,
        STGM_READ,
    };

    /// Undocumented but stable since Windows 7; used by every "switch default
    /// audio device" tool (SoundSwitch, AudioDeviceCmdlets, NirCmd…).
    #[windows_core::interface("f8679f50-850a-41cf-9c72-430f290290c8")]
    unsafe trait IPolicyConfig: windows_core::IUnknown {
        fn GetMixFormat(&self, device: PCWSTR, format: *mut *mut c_void) -> HRESULT;
        fn GetDeviceFormat(&self, device: PCWSTR, default: i32, format: *mut *mut c_void) -> HRESULT;
        fn ResetDeviceFormat(&self, device: PCWSTR) -> HRESULT;
        fn SetDeviceFormat(&self, device: PCWSTR, endpoint: *mut c_void, mix: *mut c_void) -> HRESULT;
        fn GetProcessingPeriod(&self, device: PCWSTR, default: i32, a: *mut i64, b: *mut i64) -> HRESULT;
        fn SetProcessingPeriod(&self, device: PCWSTR, period: *mut i64) -> HRESULT;
        fn GetShareMode(&self, device: PCWSTR, mode: *mut c_void) -> HRESULT;
        fn SetShareMode(&self, device: PCWSTR, mode: *mut c_void) -> HRESULT;
        fn GetPropertyValue(&self, device: PCWSTR, key: *const c_void, value: *mut c_void) -> HRESULT;
        fn SetPropertyValue(&self, device: PCWSTR, key: *const c_void, value: *mut c_void) -> HRESULT;
        fn SetDefaultEndpoint(&self, device: PCWSTR, role: ERole) -> HRESULT;
        fn SetEndpointVisibility(&self, device: PCWSTR, visible: i32) -> HRESULT;
    }

    const CLSID_POLICY_CONFIG: GUID = GUID::from_u128(0x870af99c_171d_4f9e_af0d_e63df40c2bc9);

    /// Runs `f` on a fresh thread with COM initialised (avoids clashing with
    /// the apartment of the web view thread).
    fn with_com<T: Send + 'static>(
        f: impl FnOnce() -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        std::thread::spawn(move || unsafe {
            let hr = CoInitializeEx(None, COINIT_MULTITHREADED);
            let result = f();
            if hr.is_ok() {
                CoUninitialize();
            }
            result
        })
        .join()
        .map_err(|_| "Errore interno audio.".to_string())?
    }

    pub fn list_capture() -> Result<Vec<CaptureDevice>, String> {
        with_com(|| unsafe {
            let enumerator: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(|e| e.to_string())?;
            let default_id = enumerator
                .GetDefaultAudioEndpoint(eCapture, eConsole)
                .ok()
                .and_then(|d| d.GetId().ok())
                .map(|p| {
                    let s = p.to_string().unwrap_or_default();
                    CoTaskMemFree(Some(p.0 as *const c_void));
                    s
                })
                .unwrap_or_default();
            let collection = enumerator
                .EnumAudioEndpoints(eCapture, DEVICE_STATE_ACTIVE)
                .map_err(|e| e.to_string())?;
            let count = collection.GetCount().map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            for i in 0..count {
                let Ok(device) = collection.Item(i) else { continue };
                let Ok(pid) = device.GetId() else { continue };
                let id = pid.to_string().unwrap_or_default();
                CoTaskMemFree(Some(pid.0 as *const c_void));
                let name = device
                    .OpenPropertyStore(STGM_READ)
                    .and_then(|store| store.GetValue(&PKEY_Device_FriendlyName))
                    .map(|v| v.to_string())
                    .unwrap_or_default();
                out.push(CaptureDevice {
                    is_default: id == default_id,
                    is_virtual_cable: super::is_virtual_cable_name(&name),
                    id,
                    name,
                });
            }
            Ok(out)
        })
    }

    pub fn set_default_capture(id: String) -> Result<(), String> {
        with_com(move || unsafe {
            let policy: IPolicyConfig =
                CoCreateInstance(&CLSID_POLICY_CONFIG, None, CLSCTX_ALL).map_err(|e| e.to_string())?;
            let wide: Vec<u16> = id.encode_utf16().chain(std::iter::once(0)).collect();
            for role in [eConsole, eMultimedia, eCommunications] {
                policy
                    .SetDefaultEndpoint(PCWSTR(wide.as_ptr()), role)
                    .ok()
                    .map_err(|e| format!("Impossibile cambiare il microfono predefinito: {e}"))?;
            }
            Ok(())
        })
    }

    /// Finds the active endpoint of `flow` whose friendly name contains `needle`.
    unsafe fn find_endpoint(
        enumerator: &IMMDeviceEnumerator,
        flow: windows::Win32::Media::Audio::EDataFlow,
        needle: &str,
    ) -> Option<windows::Win32::Media::Audio::IMMDevice> {
        let collection = enumerator.EnumAudioEndpoints(flow, DEVICE_STATE_ACTIVE).ok()?;
        let count = collection.GetCount().ok()?;
        for i in 0..count {
            let Ok(device) = collection.Item(i) else { continue };
            let name = device
                .OpenPropertyStore(STGM_READ)
                .and_then(|store| store.GetValue(&PKEY_Device_FriendlyName))
                .map(|v| v.to_string())
                .unwrap_or_default()
                .to_lowercase();
            if name.contains(needle) {
                return Some(device);
            }
        }
        None
    }

    /// Unmutes both ends of VB-Cable and sets them to 100 %: a muted or
    /// silent cable is a common, invisible cause of "Discord hears nothing".
    pub fn fix_cable_levels() -> Result<(), String> {
        use windows::Win32::Media::Audio::eRender;
        use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
        with_com(|| unsafe {
            let enumerator: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(|e| e.to_string())?;
            for (flow, needle) in [(eRender, "cable input"), (eCapture, "cable output")] {
                if let Some(device) = find_endpoint(&enumerator, flow, needle) {
                    if let Ok(vol) = device.Activate::<IAudioEndpointVolume>(CLSCTX_ALL, None) {
                        let _ = vol.SetMute(false, std::ptr::null());
                        let _ = vol.SetMasterVolumeLevelScalar(1.0, std::ptr::null());
                    }
                }
            }
            Ok(())
        })
    }

    /// Highest peak (0..1) played into "CABLE Input" during `ms` milliseconds:
    /// tells whether HikaSound's audio really reaches the cable.
    pub fn cable_input_peak(ms: u64) -> Result<f32, String> {
        use windows::Win32::Media::Audio::eRender;
        use windows::Win32::Media::Audio::Endpoints::IAudioMeterInformation;
        with_com(move || unsafe {
            let enumerator: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(|e| e.to_string())?;
            let device = find_endpoint(&enumerator, eRender, "cable input")
                .ok_or_else(|| "Cavo virtuale non trovato.".to_string())?;
            let meter = device
                .Activate::<IAudioMeterInformation>(CLSCTX_ALL, None)
                .map_err(|e| e.to_string())?;
            let mut peak = 0f32;
            let steps = (ms / 20).max(1);
            for _ in 0..steps {
                if let Ok(p) = meter.GetPeakValue() {
                    peak = peak.max(p);
                }
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            Ok(peak)
        })
    }

    /// Runs an installer elevated (UAC prompt) and waits for it.
    pub fn run_elevated_and_wait(exe: &std::path::Path, args: &str) -> Result<u32, String> {
        use windows::core::w;
        use windows::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0};
        use windows::Win32::System::Threading::{GetExitCodeProcess, WaitForSingleObject};
        use windows::Win32::UI::Shell::{ShellExecuteExW, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW};
        use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

        let file: Vec<u16> = exe.as_os_str().to_string_lossy().encode_utf16().chain([0]).collect();
        let params: Vec<u16> = args.encode_utf16().chain([0]).collect();
        let dir: Vec<u16> = exe
            .parent()
            .map(|p| p.as_os_str().to_string_lossy().to_string())
            .unwrap_or_default()
            .encode_utf16()
            .chain([0])
            .collect();
        unsafe {
            let mut info = SHELLEXECUTEINFOW {
                cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
                fMask: SEE_MASK_NOCLOSEPROCESS,
                lpVerb: w!("runas"),
                lpFile: PCWSTR(file.as_ptr()),
                lpParameters: PCWSTR(params.as_ptr()),
                lpDirectory: PCWSTR(dir.as_ptr()),
                nShow: SW_SHOWNORMAL.0,
                ..Default::default()
            };
            ShellExecuteExW(&mut info).map_err(|e| {
                if e.code().0 as u32 == 0x800704C7 {
                    "Installazione annullata: serve il permesso di amministratore (clicca Sì).".to_string()
                } else {
                    format!("Impossibile avviare l'installazione: {e}")
                }
            })?;
            if info.hProcess.is_invalid() {
                return Ok(0);
            }
            let wait = WaitForSingleObject(info.hProcess, 5 * 60 * 1000);
            let mut code = 0u32;
            let _ = GetExitCodeProcess(info.hProcess, &mut code);
            let _ = CloseHandle(info.hProcess);
            if wait != WAIT_OBJECT_0 {
                return Err("L'installazione non ha risposto in tempo.".into());
            }
            Ok(code)
        }
    }
}

#[cfg(not(target_os = "windows"))]
mod win {
    use super::CaptureDevice;
    const MSG: &str = "Disponibile solo su Windows.";
    pub fn list_capture() -> Result<Vec<CaptureDevice>, String> {
        Err(MSG.into())
    }
    pub fn set_default_capture(_id: String) -> Result<(), String> {
        Err(MSG.into())
    }
    pub fn run_elevated_and_wait(_exe: &std::path::Path, _args: &str) -> Result<u32, String> {
        Err(MSG.into())
    }
    pub fn fix_cable_levels() -> Result<(), String> {
        Err(MSG.into())
    }
    pub fn cable_input_peak(_ms: u64) -> Result<f32, String> {
        Err(MSG.into())
    }
}

/// Makes sure the cable is not muted, then measures what reaches it.
#[tauri::command]
pub async fn cable_fix_levels() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(win::fix_cable_levels)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn cable_input_peak(ms: u64) -> Result<f32, String> {
    let ms = ms.clamp(100, 5000);
    tauri::async_runtime::spawn_blocking(move || win::cable_input_peak(ms))
        .await
        .map_err(|e| e.to_string())?
}

fn find_cable_capture(devices: &[CaptureDevice]) -> Option<&CaptureDevice> {
    devices
        .iter()
        .find(|d| d.name.to_lowercase().contains("cable output"))
        .or_else(|| devices.iter().find(|d| d.is_virtual_cable))
}

#[tauri::command]
pub async fn list_capture_devices() -> Result<Vec<CaptureDevice>, String> {
    tauri::async_runtime::spawn_blocking(win::list_capture)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn discord_mode_status(app: AppHandle) -> Result<DiscordModeStatus, String> {
    let state = load_state(&app);
    let devices = if cfg!(target_os = "windows") {
        list_capture_devices().await.unwrap_or_default()
    } else {
        Vec::new()
    };
    let current_default = devices.iter().find(|d| d.is_default);
    let physical = match current_default {
        Some(d) if !d.is_virtual_cable => Some(d.name.clone()),
        _ => state.previous_name.clone(),
    };
    let cable = find_cable_capture(&devices);
    Ok(DiscordModeStatus {
        supported: cfg!(target_os = "windows"),
        active: cable.is_some_and(|c| c.is_default),
        cable_installed: cable.is_some(),
        physical_mic_name: physical,
    })
}

/// Makes CABLE Output the default Windows microphone, remembering the old one.
#[tauri::command]
pub async fn discord_mode_enable(app: AppHandle) -> Result<DiscordModeStatus, String> {
    let devices = list_capture_devices().await?;
    let cable = find_cable_capture(&devices)
        .cloned()
        .ok_or_else(|| "Cavo virtuale non trovato: installalo prima.".to_string())?;
    let mut state = load_state(&app);
    if let Some(current) = devices.iter().find(|d| d.is_default && !d.is_virtual_cable) {
        state.previous_id = Some(current.id.clone());
        state.previous_name = Some(current.name.clone());
    }
    if !cable.is_default {
        let id = cable.id.clone();
        tauri::async_runtime::spawn_blocking(move || win::set_default_capture(id))
            .await
            .map_err(|e| e.to_string())??;
    }
    state.active = true;
    save_state(&app, &state);
    discord_mode_status(app).await
}

/// Puts the user's real microphone back as the Windows default.
#[tauri::command]
pub async fn discord_mode_disable(app: AppHandle) -> Result<DiscordModeStatus, String> {
    restore_previous(&app)?;
    discord_mode_status(app).await
}

fn restore_previous(app: &AppHandle) -> Result<(), String> {
    let mut state = load_state(app);
    if !state.active {
        return Ok(());
    }
    if let Some(prev) = state.previous_id.clone() {
        let devices = win::list_capture().unwrap_or_default();
        let target = devices
            .iter()
            .find(|d| d.id == prev)
            .or_else(|| {
                let name = state.previous_name.clone().unwrap_or_default();
                devices.iter().find(|d| d.name == name)
            })
            .or_else(|| devices.iter().find(|d| !d.is_virtual_cable));
        if let Some(t) = target {
            win::set_default_capture(t.id.clone())?;
        }
    }
    state.active = false;
    save_state(app, &state);
    Ok(())
}

/// Called when the app exits: never leave the user's PC with a "dead" mic.
pub fn restore_on_exit(app: &AppHandle) {
    let _ = restore_previous(app);
}

/// Called right before an update installs: the updater ends the process
/// without the normal exit event, so give Windows its own mic back first.
/// The app turns Discord mode on again by itself when it reopens.
#[tauri::command]
pub fn prepare_for_update(app: AppHandle) {
    restore_on_exit(&app);
}

/// Downloads VB-Cable from vb-audio.com and installs it (one UAC prompt).
#[tauri::command]
pub async fn install_vbcable(app: AppHandle) -> Result<(), String> {
    if !cfg!(target_os = "windows") {
        return Err("Disponibile solo su Windows.".into());
    }
    let client = reqwest::Client::builder()
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) HikaSound-Desktop")
        .timeout(std::time::Duration::from_secs(180))
        .build()
        .map_err(|e| e.to_string())?;

    let page = client
        .get("https://vb-audio.com/Cable/")
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| format!("Sito VB-Audio non raggiungibile: {e}"))?
        .text()
        .await
        .unwrap_or_default();
    let url = pick_vbcable_url(&page)
        .unwrap_or_else(|| "https://download.vb-audio.com/Download_CABLE/VBCABLE_Driver_Pack45.zip".into());

    let bytes = client
        .get(&url)
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| format!("Download del cavo virtuale non riuscito: {e}"))?
        .bytes()
        .await
        .map_err(|e| format!("Download interrotto: {e}"))?;

    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("vbcable");
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;

    let dir_clone = dir.clone();
    let setup = tauri::async_runtime::spawn_blocking(move || -> Result<std::path::PathBuf, String> {
        let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes.to_vec()))
            .map_err(|_| "Archivio VB-Cable non valido.".to_string())?;
        archive
            .extract(&dir_clone)
            .map_err(|e| format!("Estrazione non riuscita: {e}"))?;
        let exe = if cfg!(target_arch = "aarch64") {
            "VBCABLE_Setup_ARM64.exe"
        } else {
            "VBCABLE_Setup_x64.exe"
        };
        let path = dir_clone.join(exe);
        if path.exists() {
            Ok(path)
        } else {
            Err("Programma di installazione VB-Cable non trovato nell'archivio.".into())
        }
    })
    .await
    .map_err(|e| e.to_string())??;

    // -i: install, -h: no main window (the Windows driver prompt may still appear).
    tauri::async_runtime::spawn_blocking(move || win::run_elevated_and_wait(&setup, "-i -h"))
        .await
        .map_err(|e| e.to_string())??;

    // Windows needs a moment to publish the new audio endpoints.
    for _ in 0..20 {
        if find_cable_capture(&win::list_capture().unwrap_or_default()).is_some() {
            return Ok(());
        }
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    }
    Err("Installazione completata ma il cavo non è ancora visibile: riavvia il PC e riprova.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_highest_vbcable_pack() {
        let page = r#"<a href="https://download.vb-audio.com/Download_CABLE/VBCABLE_Driver_Pack43.zip">old</a>
                      <a href="https://download.vb-audio.com/Download_CABLE/VBCABLE_Driver_Pack45.zip">new</a>
                      VBCABLE_Driver_Pack_Mac.zip"#;
        assert_eq!(
            pick_vbcable_url(page).as_deref(),
            Some("https://download.vb-audio.com/Download_CABLE/VBCABLE_Driver_Pack45.zip")
        );
        assert_eq!(pick_vbcable_url("nothing here"), None);
    }

    #[test]
    fn detects_virtual_cable_names() {
        assert!(is_virtual_cable_name("CABLE Output (VB-Audio Virtual Cable)"));
        assert!(!is_virtual_cable_name("Microfono (Realtek(R) Audio)"));
    }
}
