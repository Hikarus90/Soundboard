//! Pure audio helpers: decode a time range of a media file, build waveform
//! peaks and encode compact MP3 clips. No Tauri types here so the logic can be
//! unit-tested on its own.

use std::fs::File;
use std::path::Path;

use base64::Engine;
use mp3lame_encoder::{Bitrate, Builder, FlushNoGap, InterleavedPcm, MonoPcm};
use serde::Serialize;
use symphonia::core::audio::sample::Sample;
use symphonia::core::codecs::audio::AudioDecoderOptions;
use symphonia::core::errors::Error as SymError;
use symphonia::core::formats::probe::Hint;
use symphonia::core::formats::{FormatOptions, SeekMode, SeekTo, TrackType};
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::units::Time;

pub const MIN_CLIP_SEC: f64 = 0.2;
pub const MAX_CLIP_SEC: f64 = 45.0;
/// Same limit as the cloud save path (Firestore document chunks).
pub const MAX_CLIP_BYTES: usize = 700_000;

/// Interleaved f32 PCM in the range -1.0..=1.0.
pub struct Pcm {
    pub samples: Vec<f32>,
    pub sample_rate: u32,
    pub channels: usize,
}

impl Pcm {
    pub fn frames(&self) -> usize {
        if self.channels == 0 {
            0
        } else {
            self.samples.len() / self.channels
        }
    }

    pub fn duration_sec(&self) -> f64 {
        if self.sample_rate == 0 {
            0.0
        } else {
            self.frames() as f64 / self.sample_rate as f64
        }
    }

    fn mono(&self) -> Vec<f32> {
        if self.channels <= 1 {
            return self.samples.clone();
        }
        self.samples
            .chunks_exact(self.channels)
            .map(|f| f.iter().sum::<f32>() / self.channels as f32)
            .collect()
    }
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ClipResult {
    pub video_id: String,
    pub title: String,
    pub mime_type: String,
    pub byte_size: usize,
    pub start_sec: f64,
    pub end_sec: f64,
    pub duration_sec: f64,
    pub waveform_peaks: Vec<f64>,
    pub audio_base64: String,
}

/// Decodes `[start_sec, end_sec)` of a media file. `end_sec = None` means "to the end".
pub fn decode_range(path: &Path, start_sec: f64, end_sec: Option<f64>) -> Result<Pcm, String> {
    let file = File::open(path).map_err(|e| format!("Impossibile aprire il file audio: {e}"))?;
    let mss = MediaSourceStream::new(Box::new(file), Default::default());
    let mut hint = Hint::new();
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        hint.with_extension(ext);
    }

    let mut format = symphonia::default::get_probe()
        .probe(&hint, mss, FormatOptions::default(), MetadataOptions::default())
        .map_err(|_| "Formato audio non supportato.".to_string())?;

    let track = format
        .default_track(TrackType::Audio)
        .ok_or_else(|| "Nessuna traccia audio trovata nel file.".to_string())?;
    let track_id = track.id;
    let time_base = track.time_base;
    let audio_params = track
        .codec_params
        .as_ref()
        .and_then(|p| p.audio())
        .ok_or_else(|| "Codec audio non riconosciuto.".to_string())?
        .clone();

    let mut decoder = symphonia::default::get_codecs()
        .make_audio_decoder(&audio_params, &AudioDecoderOptions::default())
        .map_err(|_| "Codec audio non supportato.".to_string())?;

    if start_sec > 0.05 {
        if let Some(time) = Time::try_from_secs_f64(start_sec) {
            // A failed seek is not fatal: we fall back to decoding from the start
            // and dropping samples until `start_sec`.
            let _ = format.seek(
                SeekMode::Accurate,
                SeekTo::Time {
                    time,
                    track_id: Some(track_id),
                },
            );
            decoder.reset();
        }
    }

    let mut out: Vec<f32> = Vec::new();
    let mut buf: Vec<f32> = Vec::new();
    let mut sample_rate = audio_params.sample_rate.unwrap_or(0);
    let mut channels = audio_params.channels.as_ref().map(|c| c.count()).unwrap_or(0);

    loop {
        let packet = match format.next_packet() {
            Ok(Some(p)) => p,
            Ok(None) => break,
            Err(SymError::ResetRequired) => {
                decoder.reset();
                continue;
            }
            Err(SymError::IoError(_)) => break,
            Err(e) => return Err(format!("Errore di lettura audio: {e}")),
        };
        if packet.track_id != track_id {
            continue;
        }

        let packet_start = time_base
            .and_then(|tb| tb.calc_time(packet.pts))
            .map(|t| t.as_secs_f64());

        if let (Some(ps), Some(end)) = (packet_start, end_sec) {
            if ps >= end {
                break;
            }
        }

        let decoded = match decoder.decode(&packet) {
            Ok(b) => b,
            Err(SymError::DecodeError(_)) => continue,
            Err(e) => return Err(format!("Errore di decodifica audio: {e}")),
        };

        let spec = decoded.spec();
        sample_rate = spec.rate();
        channels = spec.channels().count().max(1);
        buf.resize(decoded.samples_interleaved(), f32::MID);
        decoded.copy_to_slice_interleaved(&mut buf);

        let frames = buf.len() / channels;
        let buf_start = packet_start.unwrap_or_else(|| {
            // Without timestamps, assume continuous decoding from zero.
            (out.len() / channels) as f64 / sample_rate.max(1) as f64
        });
        let sr = sample_rate as f64;

        let mut first = 0usize;
        if buf_start < start_sec {
            first = ((start_sec - buf_start) * sr).round().max(0.0) as usize;
        }
        let mut last = frames;
        if let Some(end) = end_sec {
            let until = ((end - buf_start) * sr).round();
            if until < frames as f64 {
                last = until.max(0.0) as usize;
            }
        }
        if first < last {
            out.extend_from_slice(&buf[first * channels..last * channels]);
        }
    }

    if sample_rate == 0 || channels == 0 {
        return Err("Impossibile leggere l'audio del file.".to_string());
    }

    Ok(Pcm {
        samples: out,
        sample_rate,
        channels,
    })
}

/// Same shape as the web server's `computePeaksFromPcm16`: blend of RMS and
/// peak per bar, normalised to 0.06..=1.
pub fn compute_peaks(pcm: &Pcm, bars: usize) -> Vec<f64> {
    let mono = pcm.mono();
    if mono.is_empty() || bars == 0 {
        return vec![0.2; bars];
    }
    let per_bar = (mono.len() / bars).max(1);
    let mut raw = Vec::with_capacity(bars);
    let mut max_val = 0.0001f64;
    for i in 0..bars {
        let s = (i * per_bar).min(mono.len());
        let e = if i == bars - 1 {
            mono.len()
        } else {
            ((i + 1) * per_bar).min(mono.len())
        };
        let mut sum_sq = 0f64;
        let mut local_max = 0f64;
        for &v in &mono[s..e] {
            let a = (v as f64).abs().min(1.0);
            sum_sq += a * a;
            if a > local_max {
                local_max = a;
            }
        }
        let count = e.saturating_sub(s);
        let rms = if count > 0 { (sum_sq / count as f64).sqrt() } else { 0.0 };
        let blended = rms * 0.65 + local_max * 0.35;
        if blended > max_val {
            max_val = blended;
        }
        raw.push(blended);
    }
    raw.into_iter()
        .map(|v| ((v / max_val).clamp(0.06, 1.0) * 1000.0).round() / 1000.0)
        .collect()
}

fn apply_fades(pcm: &mut Pcm, fade_in: bool, fade_out: bool) {
    let dur = pcm.duration_sec();
    let ch = pcm.channels.max(1);
    let frames = pcm.frames();
    let sr = pcm.sample_rate as f64;
    if fade_in && dur > 0.25 {
        let n = ((0.06 * sr) as usize).min(frames);
        for f in 0..n {
            let g = f as f32 / n as f32;
            for c in 0..ch {
                pcm.samples[f * ch + c] *= g;
            }
        }
    }
    if fade_out && dur > 0.3 {
        let n = ((0.1 * sr) as usize).min(frames);
        for i in 0..n {
            let f = frames - n + i;
            let g = 1.0 - (i as f32 / n as f32);
            for c in 0..ch {
                pcm.samples[f * ch + c] *= g;
            }
        }
    }
}

/// LAME accepts 8k..48k sample rates; anything else is resampled linearly to 44.1k.
fn normalise_rate(pcm: Pcm) -> Pcm {
    const OK: [u32; 9] = [8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000];
    if OK.contains(&pcm.sample_rate) {
        return pcm;
    }
    let target = 44_100u32;
    let ch = pcm.channels.max(1);
    let in_frames = pcm.frames();
    if in_frames == 0 {
        return Pcm { samples: vec![], sample_rate: target, channels: ch };
    }
    let ratio = pcm.sample_rate as f64 / target as f64;
    let out_frames = ((in_frames as f64) / ratio).floor() as usize;
    let mut out = Vec::with_capacity(out_frames * ch);
    for i in 0..out_frames {
        let pos = i as f64 * ratio;
        let i0 = (pos.floor() as usize).min(in_frames - 1);
        let i1 = (i0 + 1).min(in_frames - 1);
        let t = (pos - i0 as f64) as f32;
        for c in 0..ch {
            let a = pcm.samples[i0 * ch + c];
            let b = pcm.samples[i1 * ch + c];
            out.push(a + (b - a) * t);
        }
    }
    Pcm { samples: out, sample_rate: target, channels: ch }
}

fn to_mono_or_stereo(pcm: Pcm, want_stereo: bool) -> Pcm {
    match (pcm.channels, want_stereo) {
        (2, true) | (1, _) => pcm,
        (_, false) => {
            let mono = pcm.mono();
            Pcm { samples: mono, sample_rate: pcm.sample_rate, channels: 1 }
        }
        (n, true) => {
            // Keep the first two channels of multichannel audio.
            let samples = pcm
                .samples
                .chunks_exact(n)
                .flat_map(|f| [f[0], f[1]])
                .collect();
            Pcm { samples, sample_rate: pcm.sample_rate, channels: 2 }
        }
    }
}

pub fn encode_mp3(pcm: &Pcm, kbps: Bitrate) -> Result<Vec<u8>, String> {
    let mut builder = Builder::new().ok_or("Encoder MP3 non disponibile.")?;
    builder
        .set_num_channels(pcm.channels as u8)
        .map_err(|e| format!("MP3: {e:?}"))?;
    builder
        .set_sample_rate(pcm.sample_rate)
        .map_err(|e| format!("MP3: {e:?}"))?;
    builder.set_brate(kbps).map_err(|e| format!("MP3: {e:?}"))?;
    builder
        .set_quality(mp3lame_encoder::Quality::Good)
        .map_err(|e| format!("MP3: {e:?}"))?;
    let mut enc = builder.build().map_err(|e| format!("MP3: {e:?}"))?;

    let mut out: Vec<u8> = Vec::new();
    out.reserve(mp3lame_encoder::max_required_buffer_size(pcm.frames()) + 7200);
    let written = if pcm.channels == 1 {
        enc.encode(MonoPcm(&pcm.samples), out.spare_capacity_mut())
    } else {
        enc.encode(InterleavedPcm(&pcm.samples), out.spare_capacity_mut())
    }
    .map_err(|e| format!("MP3: {e:?}"))?;
    unsafe { out.set_len(out.len() + written) };
    let flushed = enc
        .flush::<FlushNoGap>(out.spare_capacity_mut())
        .map_err(|e| format!("MP3: {e:?}"))?;
    unsafe { out.set_len(out.len() + flushed) };
    Ok(out)
}

/// Turns decoded PCM into the same JSON payload the web server returned.
pub fn finish_clip(
    pcm: Pcm,
    start_sec: f64,
    fade_in: bool,
    fade_out: bool,
    video_id: &str,
    title: &str,
) -> Result<ClipResult, String> {
    let duration = (pcm.duration_sec() * 1000.0).round() / 1000.0;
    if duration < MIN_CLIP_SEC {
        return Err("La selezione deve durare almeno 0.2 secondi.".into());
    }
    if duration > MAX_CLIP_SEC + 0.05 {
        return Err(format!(
            "La durata massima per ogni pad è di {} secondi (selezionati {:.1}s).",
            MAX_CLIP_SEC, duration
        ));
    }

    let (kbps, stereo) = if duration <= 20.0 {
        (Bitrate::Kbps96, true)
    } else if duration <= 35.0 {
        (Bitrate::Kbps64, false)
    } else {
        (Bitrate::Kbps48, false)
    };

    let mut pcm = normalise_rate(to_mono_or_stereo(pcm, stereo));
    apply_fades(&mut pcm, fade_in, fade_out);
    let mp3 = encode_mp3(&pcm, kbps)?;
    if mp3.is_empty() {
        return Err("L'estrazione audio ha prodotto un file vuoto. Prova un altro intervallo.".into());
    }
    if mp3.len() > MAX_CLIP_BYTES {
        return Err(
            "La clip supera la dimensione massima consentita per il salvataggio. Riduci leggermente la durata."
                .into(),
        );
    }

    let peaks = compute_peaks(&pcm, 48);
    let r3 = |v: f64| (v * 1000.0).round() / 1000.0;
    Ok(ClipResult {
        video_id: video_id.to_string(),
        title: title.chars().take(180).collect(),
        mime_type: "audio/mpeg".into(),
        byte_size: mp3.len(),
        start_sec: r3(start_sec),
        end_sec: r3(start_sec + duration),
        duration_sec: duration,
        waveform_peaks: peaks,
        audio_base64: base64::engine::general_purpose::STANDARD.encode(&mp3),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sine(sr: u32, ch: usize, secs: f64) -> Pcm {
        let frames = (sr as f64 * secs) as usize;
        let mut samples = Vec::with_capacity(frames * ch);
        for i in 0..frames {
            let v = (i as f32 * 440.0 * std::f32::consts::TAU / sr as f32).sin() * 0.5;
            for _ in 0..ch {
                samples.push(v);
            }
        }
        Pcm { samples, sample_rate: sr, channels: ch }
    }

    #[test]
    fn encodes_and_decodes_roundtrip_range() {
        let clip = finish_clip(sine(44_100, 2, 10.0), 0.0, true, true, "", "t").unwrap();
        assert!(clip.byte_size > 1000);
        assert_eq!(clip.waveform_peaks.len(), 48);

        let bytes = base64::engine::general_purpose::STANDARD
            .decode(&clip.audio_base64)
            .unwrap();
        let dir = std::env::temp_dir().join("hikasound-test");
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("clip.mp3");
        std::fs::write(&p, &bytes).unwrap();

        let part = decode_range(&p, 2.0, Some(5.0)).unwrap();
        assert!((part.duration_sec() - 3.0).abs() < 0.1, "got {}", part.duration_sec());
        let all = decode_range(&p, 0.0, None).unwrap();
        assert!((all.duration_sec() - 10.0).abs() < 0.15, "got {}", all.duration_sec());
    }

    #[test]
    fn rejects_too_long_and_resamples_odd_rates() {
        assert!(finish_clip(sine(44_100, 1, 50.0), 0.0, false, false, "", "").is_err());
        let ok = finish_clip(sine(37_000, 1, 2.0), 0.0, false, false, "", "").unwrap();
        assert!(ok.byte_size > 0);
    }
}

#[cfg(test)]
mod aac_tests {
    use super::*;

    /// Needs a fixture made with ffmpeg; skipped when absent.
    #[test]
    fn decodes_aac_m4a_with_seek() {
        let Ok(p) = std::env::var("HIKASOUND_TEST_M4A") else { return };
        let p = std::path::PathBuf::from(p);
        let t = std::time::Instant::now();
        let part = decode_range(&p, 60.0, Some(65.5)).unwrap();
        assert!((part.duration_sec() - 5.5).abs() < 0.05, "got {}", part.duration_sec());
        let peaks = compute_peaks(&part, 120);
        assert_eq!(peaks.len(), 120);
        let clip = finish_clip(part, 60.0, true, true, "abc", "x").unwrap();
        assert!(clip.byte_size > 10_000);
        let wave = decode_range(&p, 0.0, Some(120.0)).unwrap();
        assert!((wave.duration_sec() - 120.0).abs() < 0.1, "got {}", wave.duration_sec());
        eprintln!("aac test took {:?}", t.elapsed());
    }
}
