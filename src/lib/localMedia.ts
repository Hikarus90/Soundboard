/**
 * Desktop (Tauri) replacements for the web server's media routes.
 *
 * In the desktop app YouTube audio is downloaded and cut on the user's own PC
 * (src-tauri/src/youtube.rs), so no HikaSound server is needed and YouTube's
 * anti-bot checks against cloud servers no longer apply.
 */
import type { ExtractedAudioResult, YouTubeVideoInfo } from '../types/soundboard';
import { isTauriApp } from './tauriBridge';

export { isTauriApp as isDesktopApp };

const VIDEO_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;
const ALLOWED_YT_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
  'www.youtu.be',
]);

/** Same rules as the web server's parser. */
export function parseYouTubeVideoId(rawInput: string): string | null {
  const trimmed = rawInput.trim();
  if (!trimmed || trimmed.length > 500) return null;
  if (VIDEO_ID_REGEX.test(trimmed)) return trimmed;

  let parsed: URL;
  try {
    parsed = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_YT_HOSTS.has(host)) return null;

  let candidate: string | null = null;
  if (host === 'youtu.be' || host === 'www.youtu.be') {
    candidate = parsed.pathname.split('/').filter(Boolean)[0] ?? null;
  } else {
    candidate = parsed.searchParams.get('v');
    if (!candidate) {
      const parts = parsed.pathname.split('/').filter(Boolean);
      if (parts.length >= 2 && ['shorts', 'embed', 'live'].includes(parts[0])) {
        candidate = parts[1];
      }
    }
  }
  return candidate && VIDEO_ID_REGEX.test(candidate) ? candidate : null;
}

export type DesktopVideoInfo = YouTubeVideoInfo & { localAudioPath: string };

async function invoke<T>(cmd: string, args?: unknown, options?: { headers: Record<string, string> }) {
  const core = await import('@tauri-apps/api/core');
  try {
    return await core.invoke<T>(cmd, args as Record<string, unknown>, options);
  } catch (err) {
    // Rust commands reject with a plain string message.
    throw new Error(typeof err === 'string' ? err : err instanceof Error ? err.message : String(err));
  }
}

export async function desktopYouTubeInfo(url: string): Promise<DesktopVideoInfo> {
  const videoId = parseYouTubeVideoId(url);
  if (!videoId) {
    throw new Error('Inserisci un link YouTube valido (youtube.com o youtu.be).');
  }
  return invoke<DesktopVideoInfo>('yt_info', { videoId });
}

export async function desktopWaveform(
  videoId: string,
  start: number,
  end: number,
  bars: number,
): Promise<number[]> {
  const res = await invoke<{ peaks: number[] }>('yt_waveform', { videoId, start, end, bars });
  return res.peaks;
}

export async function desktopExtract(params: {
  videoId: string;
  startSec: number;
  endSec: number;
  fadeIn: boolean;
  fadeOut: boolean;
}): Promise<ExtractedAudioResult> {
  return invoke<ExtractedAudioResult>('yt_extract', params);
}

export async function desktopThumbnailDataUrl(videoId: string): Promise<string> {
  return invoke<string>('yt_thumbnail', { videoId });
}

/** URL the <audio> element can play for the locally cached YouTube track. */
export async function desktopPreviewUrl(localAudioPath: string): Promise<string> {
  const { convertFileSrc } = await import('@tauri-apps/api/core');
  return convertFileSrc(localAudioPath);
}

/**
 * Cuts and encodes a recording or local file. Decoding happens in the web
 * view (it understands every format the browser does, including microphone
 * WebM/Opus); MP3 encoding happens in Rust.
 */
export async function desktopClipFromBlob(params: {
  blob: Blob;
  startSec: number;
  endSec: number;
  fadeIn: boolean;
  fadeOut: boolean;
  title: string;
}): Promise<ExtractedAudioResult> {
  const ctx = new AudioContext();
  let decoded: AudioBuffer;
  try {
    decoded = await ctx.decodeAudioData(await params.blob.arrayBuffer());
  } catch {
    throw new Error('Formato audio non supportato.');
  } finally {
    void ctx.close();
  }

  const sr = decoded.sampleRate;
  const channels = Math.min(2, decoded.numberOfChannels);
  const from = Math.max(0, Math.floor(params.startSec * sr));
  const to = Math.min(decoded.length, Math.floor(params.endSec * sr));
  if (to <= from) throw new Error('Intervallo temporale non valido.');

  const frames = to - from;
  const interleaved = new Float32Array(frames * channels);
  for (let c = 0; c < channels; c++) {
    const data = decoded.getChannelData(c).subarray(from, to);
    for (let i = 0; i < frames; i++) interleaved[i * channels + c] = data[i];
  }

  return invoke<ExtractedAudioResult>('clip_from_pcm', new Uint8Array(interleaved.buffer), {
    headers: {
      'x-sample-rate': String(sr),
      'x-channels': String(channels),
      'x-start-sec': String(params.startSec),
      'x-fade-in': params.fadeIn ? '1' : '0',
      'x-fade-out': params.fadeOut ? '1' : '0',
      'x-title': encodeURIComponent(params.title.slice(0, 180)),
    },
  });
}

/** Status messages while the YouTube engine downloads on first use. */
export async function onMediaToolsProgress(cb: (message: string) => void): Promise<() => void> {
  if (!isTauriApp()) return () => {};
  const { listen } = await import('@tauri-apps/api/event');
  return listen<{ stage: string; message: string }>('media-tools-progress', (e) => {
    cb(e.payload.message);
  });
}
