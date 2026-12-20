//! Local YouTube engine: manages a private copy of yt-dlp (plus the small
//! QuickJS runtime YouTube now requires), downloads audio-only tracks into the
//! app cache and exposes Tauri commands that mirror the old web API routes.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, SystemTime};

use base64::Engine;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tokio::process::Command;
use tokio::sync::Mutex;

use crate::audio;

/// Longest video we accept (audio-only download of ~3h is ~170 MB).
const MAX_VIDEO_SEC: f64 = 3.0 * 3600.0;
/// Same window limit as the web waveform route.
const MAX_WAVEFORM_WINDOW_SEC: f64 = 360.0;
/// Cached audio older than this is deleted on startup.
const CACHE_MAX_AGE: Duration = Duration::from_secs(3 * 24 * 3600);
/// yt-dlp self-update cadence (YouTube changes often).
const UPDATE_EVERY: Duration = Duration::from_secs(24 * 3600);

static TOOLS_LOCK: Mutex<()> = Mutex::const_new(());

#[cfg(target_os = "windows")]
const YTDLP_ASSET: &str = "yt-dlp.exe";
#[cfg(target_os = "macos")]
const YTDLP_ASSET: &str = "yt-dlp_macos";
#[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
const YTDLP_ASSET: &str = "yt-dlp_linux";

#[cfg(target_os = "windows")]
const QJS_ASSET: Option<&str> = Some("qjs-windows-x86_64.exe");
#[cfg(target_os = "linux")]
const QJS_ASSET: Option<&str> = Some("qjs-linux-x86_64");
#[cfg(not(any(target_os = "windows", target_os = "linux")))]
const QJS_ASSET: Option<&str> = None;

#[cfg(target_os = "windows")]
const EXE_SUFFIX: &str = ".exe";
#[cfg(not(target_os = "windows"))]
const EXE_SUFFIX: &str = "";

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct VideoInfo {
    pub video_id: String,
    pub title: String,
    pub author: String,
    pub duration_sec: f64,
    pub thumbnail_url: String,
    pub has_audio_stream: bool,
    pub bot_blocked: bool,
    /// Absolute path of the cached audio file, for local preview playback.
    pub local_audio_path: String,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Waveform {
    pub video_id: String,
    pub start_sec: f64,
    pub end_sec: f64,
    pub peaks: Vec<f64>,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ToolsProgress {
    stage: String,
    message: String,
}

fn bin_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("Cartella dati non disponibile: {e}"))?
        .join("bin");
    std::fs::create_dir_all(&dir).map_err(|e| format!("Impossibile creare {}: {e}", dir.display()))?;
    Ok(dir)
}

fn cache_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| format!("Cartella cache non disponibile: {e}"))?
        .join("youtube");
    std::fs::create_dir_all(&dir).map_err(|e| format!("Impossibile creare {}: {e}", dir.display()))?;
    Ok(dir)
}

fn ytdlp_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(bin_dir(app)?.join(format!("yt-dlp{EXE_SUFFIX}")))
}

fn qjs_path(app: &AppHandle) -> Result<PathBuf, String> {
    // yt-dlp requires the QuickJS executable to be named exactly `qjs`.
    Ok(bin_dir(app)?.join(format!("qjs{EXE_SUFFIX}")))
}

pub fn is_valid_video_id(id: &str) -> bool {
    id.len() == 11
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn watch_url(id: &str) -> String {
    format!("https://www.youtube.com/watch?v={id}")
}

fn command(program: &Path) -> Command {
    let mut cmd = Command::new(program);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(target_os = "windows")]
    {
        // CREATE_NO_WINDOW: never flash a console window at the user.
        cmd.creation_flags(0x0800_0000);
    }
    cmd
}

async fn download_file(url: &str, dest: &Path) -> Result<(), String> {
    let client = reqwest::Client::builder()
        .user_agent("HikaSound-Desktop")
        .timeout(Duration::from_secs(300))
        .build()
        .map_err(|e| format!("Client HTTP: {e}"))?;
    let res = client
        .get(url)
        .send()
        .await
        .map_err(|e| format!("Download non riuscito ({url}): {e}"))?;
    if !res.status().is_success() {
        return Err(format!("Download non riuscito ({url}): HTTP {}", res.status()));
    }
    let bytes = res
        .bytes()
        .await
        .map_err(|e| format!("Download interrotto ({url}): {e}"))?;
    let tmp = dest.with_extension("download");
    tokio::fs::write(&tmp, &bytes)
        .await
        .map_err(|e| format!("Scrittura file non riuscita: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o755));
    }
    tokio::fs::rename(&tmp, dest)
        .await
        .map_err(|e| format!("Installazione file non riuscita: {e}"))?;
    Ok(())
}

fn emit_progress(app: &AppHandle, stage: &str, message: &str) {
    let _ = app.emit(
        "media-tools-progress",
        ToolsProgress {
            stage: stage.into(),
            message: message.into(),
        },
    );
}

/// Downloads yt-dlp and QuickJS on first use. Serialised by a global lock.
async fn ensure_tools(app: &AppHandle) -> Result<PathBuf, String> {
    let _guard = TOOLS_LOCK.lock().await;
    let ytdlp = ytdlp_path(app)?;
    if !ytdlp.exists() {
        emit_progress(app, "download", "Primo avvio: scarico il motore YouTube (circa 25 MB)…");
        download_file(
            &format!("https://github.com/yt-dlp/yt-dlp/releases/latest/download/{YTDLP_ASSET}"),
            &ytdlp,
        )
        .await?;
    }
    if let Some(asset) = QJS_ASSET {
        let qjs = qjs_path(app)?;
        if !qjs.exists() {
            emit_progress(app, "download", "Scarico il componente JavaScript per YouTube (2 MB)…");
            // Non-fatal: yt-dlp still works for many videos without it.
            if let Err(e) = download_file(
                &format!("https://github.com/quickjs-ng/quickjs/releases/latest/download/{asset}"),
                &qjs,
            )
            .await
            {
                eprintln!("QuickJS download failed: {e}");
            }
        }
    }
    emit_progress(app, "ready", "");
    Ok(ytdlp)
}

/// Runs `yt-dlp -U` when the binary is older than a day. Called at startup and
/// after a failed extraction.
pub async fn update_ytdlp(app: &AppHandle, force: bool) -> bool {
    let Ok(ytdlp) = ytdlp_path(app) else { return false };
    if !ytdlp.exists() {
        return false;
    }
    let stamp = ytdlp.with_extension("updated");
    if !force {
        let fresh = std::fs::metadata(&stamp)
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| SystemTime::now().duration_since(t).ok())
            .map(|age| age < UPDATE_EVERY)
            .unwrap_or(false);
        if fresh {
            return false;
        }
    }
    let _guard = TOOLS_LOCK.lock().await;
    let ok = command(&ytdlp)
        .args(["-U", "--update-to", "stable"])
        .output()
        .await
        .map(|o| o.status.success())
        .unwrap_or(false);
    let _ = std::fs::write(&stamp, b"");
    ok
}

fn base_args(app: &AppHandle) -> Vec<String> {
    let mut args = vec![
        "--no-playlist".to_string(),
        "--no-warnings".to_string(),
        "--no-progress".to_string(),
        "--encoding".to_string(),
        "utf-8".to_string(),
        "--ignore-config".to_string(),
    ];
    if let Ok(qjs) = qjs_path(app) {
        if qjs.exists() {
            args.push("--js-runtimes".into());
            args.push(format!("quickjs:{}", qjs.display()));
        }
    }
    args
}

fn last_error_line(stderr: &[u8]) -> String {
    let text = String::from_utf8_lossy(stderr);
    text.lines()
        .rev()
        .find(|l| l.contains("ERROR"))
        .or_else(|| text.lines().rev().find(|l| !l.trim().is_empty()))
        .unwrap_or("errore sconosciuto")
        .trim()
        .chars()
        .take(400)
        .collect()
}

fn friendly_error(raw: &str) -> String {
    let lower = raw.to_lowercase();
    if lower.contains("sign in to confirm") || lower.contains("not a bot") {
        "YouTube ha chiesto una verifica anti-bot. Riprova tra qualche minuto.".into()
    } else if lower.contains("private video") {
        "Questo video è privato.".into()
    } else if lower.contains("video unavailable") {
        "Video non disponibile (rimosso o bloccato nel tuo paese).".into()
    } else if lower.contains("age") && lower.contains("confirm") {
        "Video con limite di età: non può essere scaricato senza accesso.".into()
    } else if lower.contains("unable to download") || lower.contains("getaddrinfo") || lower.contains("network") {
        "Connessione a YouTube non riuscita. Controlla la connessione internet.".into()
    } else {
        format!("YouTube: {raw}")
    }
}

async fn run_ytdlp(app: &AppHandle, extra: &[String]) -> Result<Vec<u8>, String> {
    let ytdlp = ensure_tools(app).await?;
    let mut attempt = 0;
    loop {
        attempt += 1;
        let out = command(&ytdlp)
            .args(base_args(app))
            .args(extra)
            .output()
            .await
            .map_err(|e| format!("Impossibile avviare yt-dlp: {e}"))?;
        if out.status.success() {
            return Ok(out.stdout);
        }
        let err = last_error_line(&out.stderr);
        // YouTube breaks old yt-dlp versions regularly: update once and retry.
        if attempt == 1 && !err.to_lowercase().contains("private video") && update_ytdlp(app, true).await {
            continue;
        }
        return Err(friendly_error(&err));
    }
}

fn find_cached_audio(dir: &Path, id: &str) -> Option<PathBuf> {
    let entries = std::fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let p = entry.path();
        let stem_ok = p.file_stem().and_then(|s| s.to_str()) == Some(id);
        let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("");
        if stem_ok && matches!(ext, "m4a" | "mp4" | "mp3" | "webm" | "ogg") {
            return Some(p);
        }
    }
    None
}

async fn load_info(app: &AppHandle, id: &str) -> Result<serde_json::Value, String> {
    let dir = cache_dir(app)?;
    let json_path = dir.join(format!("{id}.json"));
    if let Ok(raw) = tokio::fs::read_to_string(&json_path).await {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) {
            return Ok(v);
        }
    }
    let stdout = run_ytdlp(
        app,
        &[
            "-J".into(),
            "--skip-download".into(),
            "--".into(),
            watch_url(id),
        ],
    )
    .await?;
    let full: serde_json::Value =
        serde_json::from_slice(&stdout).map_err(|_| "Risposta di yt-dlp non valida.".to_string())?;
    // Keep only what we need: the full JSON can be several MB.
    let slim = serde_json::json!({
        "id": full.get("id"),
        "title": full.get("title"),
        "uploader": full.get("uploader").or_else(|| full.get("channel")),
        "duration": full.get("duration"),
        "is_live": full.get("is_live"),
        "live_status": full.get("live_status"),
        "thumbnail": full.get("thumbnail"),
    });
    let _ = tokio::fs::write(&json_path, slim.to_string()).await;
    Ok(slim)
}

async fn ensure_audio(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    let dir = cache_dir(app)?;
    if let Some(p) = find_cached_audio(&dir, id) {
        return Ok(p);
    }
    let template = dir.join("%(id)s.%(ext)s");
    run_ytdlp(
        app,
        &[
            // AAC first: it decodes natively without ffmpeg.
            "-f".into(),
            "bestaudio[ext=m4a]/bestaudio[acodec^=mp4a]/140/bestaudio[acodec=mp3]".into(),
            "--no-part".into(),
            "-o".into(),
            template.display().to_string(),
            "--".into(),
            watch_url(id),
        ],
    )
    .await?;
    find_cached_audio(&dir, id)
        .ok_or_else(|| "Download audio completato ma file non trovato.".to_string())
}

fn str_field(v: &serde_json::Value, key: &str) -> String {
    v.get(key).and_then(|x| x.as_str()).unwrap_or("").to_string()
}

#[tauri::command]
pub async fn yt_info(app: AppHandle, video_id: String) -> Result<VideoInfo, String> {
    if !is_valid_video_id(&video_id) {
        return Err("Inserisci un link YouTube valido (youtube.com o youtu.be).".into());
    }
    let info = load_info(&app, &video_id).await?;
    let duration = info.get("duration").and_then(|d| d.as_f64()).unwrap_or(0.0);
    let is_live = info.get("is_live").and_then(|v| v.as_bool()).unwrap_or(false)
        || str_field(&info, "live_status") == "is_live";
    if is_live || duration <= 0.0 {
        return Err("Le dirette streaming non sono supportate. Scegli un video registrato.".into());
    }
    if duration > MAX_VIDEO_SEC {
        return Err("Il video è troppo lungo (massimo 3 ore).".into());
    }
    emit_progress(&app, "audio", "Scarico l'audio del video…");
    let audio = ensure_audio(&app, &video_id).await?;
    emit_progress(&app, "ready", "");

    let thumb = str_field(&info, "thumbnail");
    Ok(VideoInfo {
        video_id: video_id.clone(),
        title: str_field(&info, "title"),
        author: str_field(&info, "uploader"),
        duration_sec: duration,
        thumbnail_url: if thumb.is_empty() {
            format!("https://i.ytimg.com/vi/{video_id}/hqdefault.jpg")
        } else {
            thumb
        },
        has_audio_stream: true,
        bot_blocked: false,
        local_audio_path: audio.display().to_string(),
    })
}

#[tauri::command]
pub async fn yt_waveform(
    app: AppHandle,
    video_id: String,
    start: f64,
    end: f64,
    bars: usize,
) -> Result<Waveform, String> {
    if !is_valid_video_id(&video_id) {
        return Err("ID video non valido.".into());
    }
    let path = ensure_audio(&app, &video_id).await?;
    let start = if start.is_finite() { start.max(0.0) } else { 0.0 };
    let window = if end.is_finite() { end - start } else { MAX_WAVEFORM_WINDOW_SEC };
    let window = window.clamp(1.0, MAX_WAVEFORM_WINDOW_SEC);
    let bars = bars.clamp(24, 200);
    tauri::async_runtime::spawn_blocking(move || {
        let pcm = audio::decode_range(&path, start, Some(start + window))?;
        Ok(Waveform {
            video_id,
            start_sec: start,
            end_sec: start + window,
            peaks: audio::compute_peaks(&pcm, bars),
        })
    })
    .await
    .map_err(|e| format!("Errore interno: {e}"))?
}

#[tauri::command]
pub async fn yt_extract(
    app: AppHandle,
    video_id: String,
    start_sec: f64,
    end_sec: f64,
    fade_in: bool,
    fade_out: bool,
) -> Result<audio::ClipResult, String> {
    if !is_valid_video_id(&video_id) {
        return Err("ID o link YouTube non valido.".into());
    }
    if !start_sec.is_finite() || !end_sec.is_finite() || start_sec < 0.0 || end_sec <= start_sec {
        return Err("Intervallo temporale non valido.".into());
    }
    if end_sec - start_sec > audio::MAX_CLIP_SEC + 0.05 {
        return Err(format!(
            "La durata massima per ogni pad è di {} secondi.",
            audio::MAX_CLIP_SEC
        ));
    }
    let title = load_info(&app, &video_id)
        .await
        .map(|v| str_field(&v, "title"))
        .unwrap_or_default();
    let path = ensure_audio(&app, &video_id).await?;
    tauri::async_runtime::spawn_blocking(move || {
        let pcm = audio::decode_range(&path, start_sec, Some(end_sec))?;
        audio::finish_clip(pcm, start_sec, fade_in, fade_out, &video_id, &title)
    })
    .await
    .map_err(|e| format!("Errore interno: {e}"))?
}

/// Encodes a clip from PCM decoded in the web view (recordings and local
/// files). Body: interleaved little-endian f32; parameters in headers.
#[tauri::command]
pub async fn clip_from_pcm(request: tauri::ipc::Request<'_>) -> Result<audio::ClipResult, String> {
    let tauri::ipc::InvokeBody::Raw(body) = request.body() else {
        return Err("Dati audio mancanti.".into());
    };
    let header = |name: &str| -> String {
        request
            .headers()
            .get(name)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_string()
    };
    let sample_rate: u32 = header("x-sample-rate").parse().map_err(|_| "Frequenza non valida.")?;
    let channels: usize = header("x-channels").parse().map_err(|_| "Canali non validi.")?;
    let start_sec: f64 = header("x-start-sec").parse().unwrap_or(0.0);
    let fade_in = header("x-fade-in") == "1";
    let fade_out = header("x-fade-out") == "1";
    let title = percent_decode(&header("x-title"));
    if !(1..=8).contains(&channels) || !(8_000..=192_000).contains(&sample_rate) || body.len() % 4 != 0 {
        return Err("Formato audio non valido.".into());
    }
    let samples: Vec<f32> = body
        .chunks_exact(4)
        .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]]).clamp(-1.0, 1.0))
        .collect();
    let pcm = audio::Pcm {
        samples,
        sample_rate,
        channels,
    };
    tauri::async_runtime::spawn_blocking(move || {
        audio::finish_clip(pcm, start_sec, fade_in, fade_out, "", &title)
    })
    .await
    .map_err(|e| format!("Errore interno: {e}"))?
}

pub fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Thumbnail as a data URL so the web view can draw it on a canvas.
#[tauri::command]
pub async fn yt_thumbnail(video_id: String) -> Result<String, String> {
    if !is_valid_video_id(&video_id) {
        return Err("ID video non valido.".into());
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())?;
    for name in ["maxresdefault.jpg", "hqdefault.jpg", "mqdefault.jpg"] {
        let url = format!("https://i.ytimg.com/vi/{video_id}/{name}");
        if let Ok(res) = client.get(&url).send().await {
            if res.status().is_success() {
                if let Ok(bytes) = res.bytes().await {
                    if bytes.len() > 1000 {
                        let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
                        return Ok(format!("data:image/jpeg;base64,{b64}"));
                    }
                }
            }
        }
    }
    Err("Miniatura YouTube non disponibile.".into())
}

/// Called once at startup: prune old cache entries and refresh yt-dlp.
pub fn startup_maintenance(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        if let Ok(dir) = cache_dir(&app) {
            if let Ok(entries) = std::fs::read_dir(&dir) {
                for entry in entries.flatten() {
                    let old = entry
                        .metadata()
                        .and_then(|m| m.modified())
                        .ok()
                        .and_then(|t| SystemTime::now().duration_since(t).ok())
                        .map(|age| age > CACHE_MAX_AGE)
                        .unwrap_or(false);
                    if old {
                        let _ = std::fs::remove_file(entry.path());
                    }
                }
            }
        }
        update_ytdlp(&app, false).await;
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn video_id_validation() {
        assert!(is_valid_video_id("dQw4w9WgXcQ"));
        assert!(!is_valid_video_id("dQw4w9WgXc"));
        assert!(!is_valid_video_id("--help--xyz;"));
        assert!(!is_valid_video_id("dQw4w9WgX c"));
    }

    #[test]
    fn percent_decoding() {
        assert_eq!(percent_decode("Ciao%20mondo%21"), "Ciao mondo!");
        assert_eq!(percent_decode("caff%C3%A8"), "caffè");
        assert_eq!(percent_decode("100%"), "100%");
    }
}
