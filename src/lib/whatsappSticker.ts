import { audioEngine, base64ToUint8Array, triggerFileDownload } from './audioEngine';
import { desktopClipFromBlob, isDesktopApp } from './localMedia';
import { fetchAudioBlobBytes } from './soundboardService';
import type { ExtractedAudioResult, PadColor, SoundPad } from '../types/soundboard';

/**
 * Prepares the two files WhatsApp's own sticker editor needs for a "sound
 * sticker": a square picture of the pad and its sound (at most 10 seconds).
 * Third-party apps cannot yet hand WhatsApp a finished sound sticker from the
 * web or a PC, so the user joins the two in WhatsApp (see the modal's steps).
 */

export const STICKER_MAX_AUDIO_SEC = 10;
const STICKER_SIZE = 512;

export type StickerPlatform = 'android' | 'ios' | 'pc';

export function detectStickerPlatform(): StickerPlatform {
  const ua = navigator.userAgent || '';
  if (/android/i.test(ua)) return 'android';
  if (/iphone|ipad|ipod/i.test(ua)) return 'ios';
  // iPadOS reports itself as a Mac with a touch screen.
  if (/macintosh/i.test(ua) && navigator.maxTouchPoints > 1) return 'ios';
  return 'pc';
}

const PAD_HEX: Record<PadColor, [string, string]> = {
  amber: ['#F59E0B', '#92400E'],
  coral: ['#FF6B2C', '#9A3412'],
  emerald: ['#10B981', '#065F46'],
  cyan: ['#06B6D4', '#155E75'],
  indigo: ['#6366F1', '#3730A3'],
  violet: ['#8B5CF6', '#5B21B6'],
  rose: ['#F43F5E', '#9F1239'],
  slate: ['#64748B', '#1E293B'],
};

export function stickerFileBaseName(pad: SoundPad): string {
  return pad.label.replace(/[^a-zA-Z0-9_\- ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'sticker';
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    if (!src.startsWith('data:')) img.crossOrigin = 'anonymous';
    img.referrerPolicy = 'no-referrer';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function roundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (ctx.measureText(next).width <= maxWidth || !current) {
      current = next;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    let last = kept[maxLines - 1];
    while (last.length > 1 && ctx.measureText(`${last}…`).width > maxWidth) last = last.slice(0, -1);
    kept[maxLines - 1] = `${last}…`;
    return kept;
  }
  return lines.map((line) => {
    let l = line;
    while (l.length > 1 && ctx.measureText(l).width > maxWidth) l = l.slice(0, -1);
    return l === line ? line : `${l}…`;
  });
}

const EMOJI_FONT = '"Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif';

/** Draws the pad as a 512×512 PNG with transparent corners, like a sticker. */
export async function renderStickerImage(pad: SoundPad, showLabel: boolean): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = STICKER_SIZE;
  canvas.height = STICKER_SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Impossibile creare l’immagine.');

  const inset = 18;
  const size = STICKER_SIZE - inset * 2;
  const radius = 84;
  const [light, dark] = PAD_HEX[pad.color] || PAD_HEX.amber;

  // White sticker outline with a soft shadow.
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.35)';
  ctx.shadowBlur = 14;
  ctx.shadowOffsetY = 4;
  roundedRect(ctx, inset, inset, size, size, radius);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.restore();

  const border = 10;
  const ix = inset + border;
  const isz = size - border * 2;
  ctx.save();
  roundedRect(ctx, ix, ix, isz, isz, radius - border);
  ctx.clip();

  const image = pad.imageDataUrl ? await loadImage(pad.imageDataUrl) : null;
  let drewImage = false;
  if (image && image.naturalWidth > 0) {
    const scale = Math.max(isz / image.naturalWidth, isz / image.naturalHeight);
    const w = image.naturalWidth * scale;
    const h = image.naturalHeight * scale;
    ctx.drawImage(image, ix + (isz - w) / 2, ix + (isz - h) / 2, w, h);
    drewImage = true;
  }
  if (!drewImage) {
    const grad = ctx.createLinearGradient(ix, ix, ix + isz, ix + isz);
    grad.addColorStop(0, light);
    grad.addColorStop(1, dark);
    ctx.fillStyle = grad;
    ctx.fillRect(ix, ix, isz, isz);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `${showLabel ? 190 : 240}px ${EMOJI_FONT}`;
    ctx.fillText(pad.emoji || '🔊', STICKER_SIZE / 2, showLabel ? STICKER_SIZE / 2 - 50 : STICKER_SIZE / 2 + 8);
  }

  if (showLabel && pad.label.trim()) {
    ctx.font = 'bold 46px "Manrope","Segoe UI",Roboto,Helvetica,Arial,sans-serif';
    const lines = wrapLines(ctx, pad.label.trim(), isz - 56, 2);
    const lineHeight = 54;
    const blockH = lines.length * lineHeight + 34;
    if (drewImage) {
      const shade = ctx.createLinearGradient(0, ix + isz - blockH - 60, 0, ix + isz);
      shade.addColorStop(0, 'rgba(0,0,0,0)');
      shade.addColorStop(1, 'rgba(0,0,0,0.78)');
      ctx.fillStyle = shade;
      ctx.fillRect(ix, ix + isz - blockH - 60, isz, blockH + 60);
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 8;
    ctx.strokeStyle = 'rgba(0,0,0,0.55)';
    ctx.fillStyle = '#FFFFFF';
    lines.forEach((line, i) => {
      const y = ix + isz - 30 - (lines.length - 1 - i) * lineHeight;
      ctx.strokeText(line, STICKER_SIZE / 2, y);
      ctx.fillText(line, STICKER_SIZE / 2, y);
    });
  }
  ctx.restore();

  const blob = await new Promise<Blob | null>((resolve) => {
    try {
      canvas.toBlob(resolve, 'image/png');
    } catch {
      resolve(null); // canvas tainted by a cross-origin picture
    }
  });
  if (blob) return blob;
  if (pad.imageDataUrl) {
    // Picture not readable (no CORS): draw again with the pad colour instead.
    return renderStickerImage({ ...pad, imageDataUrl: undefined }, showLabel);
  }
  throw new Error('Impossibile creare l’immagine.');
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

async function loadPadAudio(pad: SoundPad): Promise<{ bytes: Uint8Array; mimeType: string }> {
  const cached = await audioEngine.getFromIndexedDb(pad.audioBlobId);
  if (cached) return cached;
  const data = await fetchAudioBlobBytes(pad.audioBlobId);
  await audioEngine.saveToCache(pad.audioBlobId, data.bytes, data.mimeType);
  return data;
}

/** The pad's MP3, cut to the first 10 seconds (with a short fade) if longer. */
export async function prepareStickerAudio(pad: SoundPad): Promise<{ blob: Blob; trimmed: boolean }> {
  const { bytes, mimeType } = await loadPadAudio(pad);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const original = new Blob([copy.buffer], { type: mimeType || 'audio/mpeg' });
  if (!(pad.durationSec > STICKER_MAX_AUDIO_SEC + 0.05)) return { blob: original, trimmed: false };

  let result: ExtractedAudioResult;
  if (isDesktopApp()) {
    result = await desktopClipFromBlob({
      blob: original,
      startSec: 0,
      endSec: STICKER_MAX_AUDIO_SEC,
      fadeIn: false,
      fadeOut: true,
      title: pad.label,
    });
  } else {
    const res = await fetch('/api/audio/trim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        audioBase64: bytesToBase64(copy),
        startSec: 0,
        endSec: STICKER_MAX_AUDIO_SEC,
        fadeIn: false,
        fadeOut: true,
        title: pad.label,
        videoId: '',
      }),
    });
    const data = (await res.json()) as ExtractedAudioResult & { error?: string };
    if (!res.ok) throw new Error(data.error || 'Taglio audio non riuscito.');
    result = data;
  }
  const out = base64ToUint8Array(result.audioBase64);
  const outCopy = new Uint8Array(out.byteLength);
  outCopy.set(out);
  return { blob: new Blob([outCopy.buffer], { type: 'audio/mpeg' }), trimmed: true };
}

/**
 * Saves a file. On phones the system share sheet is used when it can take
 * files (on iPhone that is the only way to put a picture in Photos);
 * otherwise the file is downloaded. Must be called straight from a click.
 */
export async function saveStickerFile(file: File, preferShare: boolean): Promise<'shared' | 'downloaded' | 'cancelled'> {
  const nav = navigator as Navigator & { canShare?: (data: ShareData) => boolean };
  if (preferShare && typeof nav.share === 'function' && nav.canShare?.({ files: [file] })) {
    try {
      await nav.share({ files: [file] });
      return 'shared';
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return 'cancelled';
      // Share not allowed here: fall back to a normal download.
    }
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  triggerFileDownload(bytes, file.type, file.name);
  return 'downloaded';
}
