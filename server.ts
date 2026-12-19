import express, { type Request, type Response } from 'express';
import {
  Ytdl,
  chooseFormat,
  createPoTokenProvider,
  Quality,
  type PoTokenProvider,
  type VideoInfo,
  type VideoFormat,
} from '@distube/ytdl-core';
import { spawn } from 'child_process';
import crypto from 'crypto';
import fsSync from 'fs';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import cookieParser from 'cookie-parser';
import ffmpegStatic from 'ffmpeg-static';
import { Innertube } from 'youtubei.js';
import {
  DISCORD_ASSET_HASH_REGEX,
  DISCORD_SNOWFLAKE_REGEX,
  OAUTH_COOKIE_BASE,
  SESSION_COOKIE_NAME,
  STATE_COOKIE_NAME,
  createDiscordSession,
  deleteDiscordSession,
  getDiscordSession,
  getRedirectUri,
  isAllowedRequestOrigin,
  issueOAuthState,
  renderOAuthCallbackHtml,
  verifyAndConsumeOAuthState,
  verifyFirebaseIdToken,
} from './server/oauthHelpers.ts';

dotenv.config();

const __serverDir = path.dirname(fileURLToPath(import.meta.url));
let FIREBASE_PROJECT_ID = (process.env.FIREBASE_PROJECT_ID || '').trim();
if (!FIREBASE_PROJECT_ID) {
  try {
    const rawCfg = JSON.parse(
      fsSync.readFileSync(path.join(__serverDir, 'firebase-applet-config.json'), 'utf8'),
    ) as { projectId?: string };
    FIREBASE_PROJECT_ID = (rawCfg.projectId || '').trim();
  } catch {
    FIREBASE_PROJECT_ID = '';
  }
}
const MAX_BASE64_AUDIO_CHARS = 28_000_000;

function resolveFfmpegBin(): string {
  const candidates = [
    process.env.FFMPEG_PATH,
    typeof ffmpegStatic === 'string' ? ffmpegStatic : null,
    '/usr/bin/ffmpeg',
  ].filter((v): v is string => Boolean(v && v.trim()));

  for (const binPath of candidates) {
    try {
      if (fsSync.existsSync(binPath)) {
        try {
          fsSync.chmodSync(binPath, 0o755);
        } catch {
          // ignore chmod error on read-only filesystems
        }
        return binPath;
      }
    } catch {
      // try next candidate
    }
  }
  return 'ffmpeg';
}

const FFMPEG_BIN = resolveFfmpegBin();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const ALLOWED_YT_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
  'www.youtu.be',
]);
const VIDEO_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;
const NOTUBE_SHARD_HOST_REGEX = /^s\d+\.notube\.(?:link|net)$/;
const MAX_CLIP_DURATION_SEC = 45;
const MIN_CLIP_DURATION_SEC = 0.2;
const MAX_AUDIO_BYTES = 700_000;
const MAX_NOTUBE_DOWNLOAD_BYTES = 35 * 1024 * 1024;

interface CachedVideoEntry {
  videoId: string;
  title: string;
  author: string;
  durationSec: number;
  thumbnailUrl: string;
  isLive: boolean;
  sourceKind: 'googlevideo' | 'notube-buffer';
  bestAudioUrl?: string;
  bestAudioMime: string;
  lowestAudioUrl?: string;
  streamUserAgent?: string;
  audioBuffer?: Buffer;
  expiresAt: number;
}

const IOS_USER_AGENT =
  'com.google.ios.youtube/19.29.1 (iPhone16,2; U; CPU iOS 17_5_1 like Mac OS X)';

let iosInnertubePromise: Promise<Innertube> | null = null;
async function getIosInnertube(): Promise<Innertube> {
  if (!iosInnertubePromise) {
    iosInnertubePromise = Innertube.create({
      retrieve_player: false,
      client_type: 'IOS' as never,
    }).catch((err) => {
      iosInnertubePromise = null;
      throw err;
    });
  }
  return iosInnertubePromise;
}

const videoCache = new Map<string, CachedVideoEntry>();

let poTokenProviderPromise: Promise<PoTokenProvider | undefined> | null = null;
async function getSafePoTokenProvider(): Promise<PoTokenProvider | undefined> {
  if (!poTokenProviderPromise) {
    poTokenProviderPromise = createPoTokenProvider({ timeoutMs: 12_000 }).catch(() => undefined);
  }
  return poTokenProviderPromise;
}

async function createYtdlInstance(): Promise<Ytdl> {
  const getPoToken = await getSafePoTokenProvider();
  const cookieHeader = process.env.YOUTUBE_COOKIES?.trim();
  return new Ytdl({
    ...(getPoToken ? { getPoToken } : {}),
    ...(cookieHeader ? { cookies: cookieHeader } : {}),
  });
}

function isBotCheckError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  return (
    msg.includes('not a bot') ||
    msg.includes('sign in to confirm') ||
    msg.includes('login_required') ||
    msg.includes('non essere un bot') ||
    msg.includes('captcha') ||
    msg.includes('turnstile') ||
    msg.includes('could not play')
  );
}

async function fetchYouTubeOEmbed(videoId: string): Promise<{
  title: string;
  author: string;
  thumbnailUrl: string;
}> {
  const fallback = {
    title: `Video YouTube (${videoId})`,
    author: 'YouTube',
    thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
  };
  try {
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(
      `https://www.youtube.com/watch?v=${videoId}`,
    )}&format=json`;
    const res = await fetch(oembedUrl, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return fallback;
    const data = (await res.json()) as {
      title?: string;
      author_name?: string;
      thumbnail_url?: string;
    };
    return {
      title: (data.title || fallback.title).slice(0, 180),
      author: (data.author_name || fallback.author).slice(0, 100),
      thumbnailUrl: data.thumbnail_url || fallback.thumbnailUrl,
    };
  } catch {
    return fallback;
  }
}

async function discoverNotubeShards(): Promise<number[]> {
  const fallback = [52, 55, 60, 48, 45, 70, 42, 65];
  try {
    const page = await fetch('https://notube.lol/it/youtube-app-284', {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      },
      signal: AbortSignal.timeout(5000),
    });
    if (!page.ok) return fallback;
    const html = await page.text();
    const match = html.match(/\[(?:40|41|42|43|44|45)[0-9,\s]+\]/);
    if (!match) return fallback;
    const parsed = JSON.parse(match[0]) as unknown;
    if (!Array.isArray(parsed)) return fallback;
    const nums = parsed.filter((n): n is number => typeof n === 'number' && n >= 1 && n <= 200);
    if (nums.length === 0) return fallback;
    // Shuffle a copy so load spreads across shards
    for (let i = nums.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [nums[i], nums[j]] = [nums[j], nums[i]];
    }
    return nums;
  } catch {
    return fallback;
  }
}

async function fetchBufferWithLimit(url: string, maxBytes: number, headers: Record<string, string>): Promise<Buffer> {
  const res = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(25_000),
  });
  if (!res.ok) {
    throw new Error(`Download audio fallito (HTTP ${res.status}).`);
  }
  const contentLength = Number(res.headers.get('content-length') || 0);
  if (contentLength > maxBytes) {
    throw new Error('Video troppo lungo per l’estrazione automatica (oltre 35 MB).');
  }
  if (!res.body) {
    throw new Error('Risposta audio vuota.');
  }

  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        reader.cancel().catch(() => {});
        throw new Error('Video troppo lungo per l’estrazione automatica (oltre 35 MB).');
      }
      chunks.push(Buffer.from(value));
    }
  }
  return Buffer.concat(chunks);
}

async function resolveViaNotube(videoId: string): Promise<CachedVideoEntry> {
  const ytUrl = `https://www.youtube.com/watch?v=${videoId}`;
  const shards = await discoverNotubeShards();
  const metaPromise = fetchYouTubeOEmbed(videoId);

  let lastError = 'Servizio di estrazione non disponibile al momento.';
  for (const shard of shards.slice(0, 4)) {
    const shardBase = `https://s${shard}.notube.link`;
    try {
      const wRes = await fetch(`${shardBase}/recover_weight.php`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          Origin: 'https://notube.lol',
          Referer: 'https://notube.lol/',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        },
        body: new URLSearchParams({
          url: ytUrl,
          format: 'mp3',
          lang: 'it',
          subscribed: 'false',
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (!wRes.ok) continue;

      const wJson = (await wRes.json()) as {
        token?: string;
        name_mp4?: string;
        titre_mp4?: string;
        VevoUSA?: string;
        VideoDuration?: string;
      };
      if (!wJson.token || wJson.VevoUSA === '1' || wJson.VideoDuration === '1') {
        lastError = 'Questo video non è estraibile (durata o restrizione diritti).';
        continue;
      }

      const fRes = await fetch(`${shardBase}/recover_file.php`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          Origin: 'https://notube.lol',
          Referer: 'https://notube.lol/',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        },
        body: new URLSearchParams({
          url: ytUrl,
          format: 'mp3',
          name_mp4: wJson.name_mp4 || `${videoId}.mp4`,
          lang: 'it',
          token: wJson.token,
          subscribed: 'false',
          playlist: 'false',
          adblock: 'false',
        }),
        signal: AbortSignal.timeout(25_000),
      });
      if (!fRes.ok) continue;

      const fText = await fRes.text();
      if (fText.includes('cf-turnstile') || fText.includes('challenges.cloudflare.com')) {
        throw new Error(
          'Verifica anti-bot richiesta dal servizio esterno (captcha). Usa il pulsante per scaricare l’MP3 manualmente o carica un file audio.',
        );
      }

      let finalToken = wJson.token;
      let statusOk = fText.trim() === 'OK';
      try {
        const fJson = JSON.parse(fText) as { retour?: string; token?: string };
        if (fJson.retour === 'OK') statusOk = true;
        if (fJson.token) finalToken = fJson.token;
      } catch {
        // plain text response
      }
      if (!statusOk) continue;

      const dlPageRes = await fetch(
        `https://notube.lol/it/download?token=${encodeURIComponent(finalToken)}`,
        {
          headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
          signal: AbortSignal.timeout(8000),
        },
      );
      if (!dlPageRes.ok) continue;

      const dlHtml = await dlPageRes.text();
      const dlMatch = dlHtml.match(/https:\/\/s\d+\.notube\.(?:link|net)\/download\.php\?token=[^"'<\s]+/);
      if (!dlMatch) continue;

      const dlUrlObj = new URL(dlMatch[0]);
      if (dlUrlObj.protocol !== 'https:' || !NOTUBE_SHARD_HOST_REGEX.test(dlUrlObj.hostname.toLowerCase())) {
        continue;
      }

      const audioBuffer = await fetchBufferWithLimit(dlUrlObj.toString(), MAX_NOTUBE_DOWNLOAD_BYTES, {
        Referer: 'https://notube.lol/',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      });
      if (audioBuffer.length < 1024) continue;

      const durationSec = await measureAudioDurationSec(audioBuffer);
      const meta = await metaPromise;

      const entry: CachedVideoEntry = {
        videoId,
        title: meta.title,
        author: meta.author,
        durationSec: Math.max(1, durationSec),
        thumbnailUrl: meta.thumbnailUrl,
        isLive: false,
        sourceKind: 'notube-buffer',
        bestAudioMime: 'audio/mpeg',
        audioBuffer,
        expiresAt: Date.now() + 12 * 60 * 1000,
      };
      return entry;
    } catch (err) {
      lastError = err instanceof Error ? err.message : lastError;
      if (lastError.toLowerCase().includes('captcha')) {
        throw new Error(lastError);
      }
    }
  }

  throw new Error(lastError);
}

async function resolveViaYoutubeiIos(videoId: string): Promise<CachedVideoEntry> {
  const yt = await getIosInnertube();
  const info = await yt.getBasicInfo(videoId, { client: 'IOS' });
  const status = info.playability_status?.status;
  if (status !== 'OK') {
    throw new Error(info.playability_status?.reason || status || 'Video non riproducibile su iOS');
  }

  const allFmts = [
    ...(info.streaming_data?.adaptive_formats || []),
    ...(info.streaming_data?.formats || []),
  ];
  const audioOnly = allFmts
    .filter((f) => f.has_audio && !f.has_video && typeof f.url === 'string' && isAllowedGoogleVideoUrl(f.url))
    .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
  const anyAudio = allFmts
    .filter((f) => f.has_audio && typeof f.url === 'string' && isAllowedGoogleVideoUrl(f.url))
    .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));

  const pool = audioOnly.length > 0 ? audioOnly : anyAudio;
  if (pool.length === 0 || !pool[0].url) {
    throw new Error('Nessun flusso audio compatibile trovato.');
  }

  const best = pool[0];
  const lowest = pool[pool.length - 1];
  const basic = info.basic_info;
  const durationSec = Number(basic?.duration || 0);
  const thumbs = basic?.thumbnail || [];
  const bestThumb =
    thumbs.length > 0
      ? thumbs[thumbs.length - 1].url
      : `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

  return {
    videoId,
    title: (basic?.title || 'Audio YouTube').slice(0, 180),
    author: (basic?.author || 'YouTube').slice(0, 100),
    durationSec,
    thumbnailUrl: bestThumb,
    isLive: Boolean(basic?.is_live) && durationSec === 0,
    sourceKind: 'googlevideo',
    bestAudioUrl: best.url,
    bestAudioMime: best.mime_type?.split(';')[0]?.trim() || 'audio/mp4',
    lowestAudioUrl: lowest.url || best.url,
    streamUserAgent: IOS_USER_AGENT,
    expiresAt: Date.now() + 8 * 60 * 1000,
  };
}

async function measureAudioDurationSec(audioBuffer: Buffer): Promise<number> {
  const tmpBase = path.resolve(os.tmpdir());
  const tmpFile = path.resolve(tmpBase, `clipdeck_dur_${crypto.randomUUID()}.mp3`);
  try {
    await fs.writeFile(tmpFile, audioBuffer);
    const stderrOut = await new Promise<string>((resolve, reject) => {
      const proc = spawn(FFMPEG_BIN, ['-hide_banner', '-i', tmpFile], { shell: false });
      const errChunks: Buffer[] = [];
      const timer = setTimeout(() => {
        proc.kill('SIGKILL');
        reject(new Error('ffmpeg duration timeout'));
      }, 8000);
      proc.stderr.on('data', (c: Buffer) => errChunks.push(c));
      proc.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      proc.on('close', () => {
        clearTimeout(timer);
        resolve(Buffer.concat(errChunks).toString('utf8'));
      });
    });
    const match = stderrOut.match(/Duration:\s*(\d{2,}):(\d{2}):(\d{2}(?:\.\d+)?)/);
    if (match) {
      const hours = Number(match[1]);
      const mins = Number(match[2]);
      const secs = Number(match[3]);
      const total = hours * 3600 + mins * 60 + secs;
      if (Number.isFinite(total) && total > 0) {
        return Number(total.toFixed(2));
      }
    }
  } catch {
    // Fallback below
  } finally {
    await fs.unlink(tmpFile).catch(() => {});
  }
  // Rough 128kbps fallback estimate
  return Math.max(1, Math.round(audioBuffer.length / 16000));
}

function parseYouTubeVideoId(rawInput: unknown): string | null {
  if (typeof rawInput !== 'string') return null;
  const trimmed = rawInput.trim();
  if (!trimmed || trimmed.length > 500) return null;

  if (VIDEO_ID_REGEX.test(trimmed)) {
    return trimmed;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_YT_HOSTS.has(host)) {
    return null;
  }

  let candidate: string | null = null;
  if (host === 'youtu.be' || host === 'www.youtu.be') {
    const seg = parsed.pathname.split('/').filter(Boolean)[0];
    candidate = seg ?? null;
  } else {
    const vParam = parsed.searchParams.get('v');
    if (vParam) {
      candidate = vParam;
    } else {
      const parts = parsed.pathname.split('/').filter(Boolean);
      if (parts.length >= 2 && (parts[0] === 'shorts' || parts[0] === 'embed' || parts[0] === 'live')) {
        candidate = parts[1];
      }
    }
  }

  if (candidate && VIDEO_ID_REGEX.test(candidate)) {
    return candidate;
  }
  return null;
}

function isAllowedGoogleVideoUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'googlevideo.com' || host.endsWith('.googlevideo.com');
  } catch {
    return false;
  }
}

function storeInCache(videoId: string, entry: CachedVideoEntry) {
  videoCache.set(videoId, entry);
  // Keep memory bounded (especially when storing full MP3 buffers)
  if (videoCache.size > 12) {
    const firstKey = videoCache.keys().next().value;
    if (firstKey) videoCache.delete(firstKey);
  }
}

async function getCachedVideoEntry(videoId: string): Promise<CachedVideoEntry> {
  if (!VIDEO_ID_REGEX.test(videoId)) {
    throw new Error('ID video YouTube non valido.');
  }

  const now = Date.now();
  const cached = videoCache.get(videoId);
  if (cached && cached.expiresAt > now) {
    return cached;
  }

  try {
    const ytdl = await createYtdlInstance();
    const info: VideoInfo = await ytdl.getInfo(videoId);
    const details = info.videoDetails;
    const durationSec = Number(details?.lengthSeconds || 0);
    const isLive = Boolean(details?.isLive) && durationSec === 0;

    let bestAudio: VideoFormat | undefined;
    let lowestAudio: VideoFormat | undefined;
    try {
      bestAudio = chooseFormat(info.formats, {
        quality: Quality.HighestAudio,
        filter: { hasAudio: true, hasVideo: false },
      });
    } catch {
      bestAudio = chooseFormat(info.formats, {
        quality: Quality.HighestAudio,
        filter: { hasAudio: true },
      });
    }

    try {
      lowestAudio = chooseFormat(info.formats, {
        quality: Quality.LowestAudio,
        filter: { hasAudio: true, hasVideo: false },
      });
    } catch {
      lowestAudio = bestAudio;
    }

    if (!bestAudio?.url || !isAllowedGoogleVideoUrl(bestAudio.url)) {
      throw new Error('Impossibile ottenere il flusso audio per questo video.');
    }

    const lowestUrl =
      lowestAudio?.url && isAllowedGoogleVideoUrl(lowestAudio.url)
        ? lowestAudio.url
        : bestAudio.url;

    const thumbs = details?.thumbnails || [];
    const bestThumb =
      thumbs.length > 0
        ? thumbs[thumbs.length - 1].url
        : `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

    const entry: CachedVideoEntry = {
      videoId,
      title: (details?.title || 'Audio YouTube').slice(0, 180),
      author: (details?.author?.name || 'YouTube').slice(0, 100),
      durationSec,
      thumbnailUrl: bestThumb,
      isLive,
      sourceKind: 'googlevideo',
      bestAudioUrl: bestAudio.url,
      bestAudioMime: bestAudio.mimeType?.split(';')[0]?.trim() || 'audio/mp4',
      lowestAudioUrl: lowestUrl,
      expiresAt: now + 8 * 60 * 1000,
    };

    storeInCache(videoId, entry);
    return entry;
  } catch (ytdlErr) {
    // Fallback 1: Direct YouTube iOS Innertube client
    try {
      const iosEntry = await resolveViaYoutubeiIos(videoId);
      storeInCache(videoId, iosEntry);
      return iosEntry;
    } catch (iosErr) {
      // Fallback 2: Notube (only if not blocked by Cloudflare Turnstile)
      if (isBotCheckError(ytdlErr) || isBotCheckError(iosErr)) {
        const notubeEntry = await resolveViaNotube(videoId);
        storeInCache(videoId, notubeEntry);
        return notubeEntry;
      }
      throw iosErr instanceof Error ? iosErr : ytdlErr;
    }
  }
}

function computePeaksFromPcm16(pcmBuffer: Buffer, barCount: number): number[] {
  const totalSamples = Math.floor(pcmBuffer.length / 2);
  if (totalSamples <= 0 || barCount <= 0) {
    return Array.from({ length: barCount }, () => 0.2);
  }

  const samplesPerBar = Math.max(1, Math.floor(totalSamples / barCount));
  const rawPeaks: number[] = [];
  let maxVal = 0.0001;

  for (let i = 0; i < barCount; i++) {
    const startSample = i * samplesPerBar;
    const endSample =
      i === barCount - 1 ? totalSamples : Math.min(totalSamples, (i + 1) * samplesPerBar);
    let sumSq = 0;
    let count = 0;
    let localMax = 0;

    for (let s = startSample; s < endSample; s++) {
      const sample = Math.abs(pcmBuffer.readInt16LE(s * 2)) / 32768;
      sumSq += sample * sample;
      if (sample > localMax) localMax = sample;
      count++;
    }

    const rms = count > 0 ? Math.sqrt(sumSq / count) : 0;
    const blended = rms * 0.65 + localMax * 0.35;
    if (blended > maxVal) maxVal = blended;
    rawPeaks.push(blended);
  }

  return rawPeaks.map((v) => Number(Math.max(0.06, Math.min(1, v / maxVal)).toFixed(3)));
}

function runFfmpegToBuffer(args: string[], inputBuffer?: Buffer, timeoutMs = 25_000): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const ff = spawn(FFMPEG_BIN, args, { shell: false });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    const timer = setTimeout(() => {
      ff.kill('SIGKILL');
      reject(new Error('Timeout elaborazione audio ffmpeg.'));
    }, timeoutMs);

    ff.stdout.on('data', (chunk: Buffer) => {
      stdoutChunks.push(chunk);
    });

    ff.stderr.on('data', (chunk: Buffer) => {
      stderrChunks.push(chunk);
    });

    ff.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });

    ff.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) {
        resolve(Buffer.concat(stdoutChunks));
      } else {
        const errText = Buffer.concat(stderrChunks).toString('utf8').slice(0, 300);
        reject(new Error(`Errore ffmpeg (codice ${code}): ${errText || 'elaborazione fallita'}`));
      }
    });

    if (inputBuffer) {
      ff.stdin.on('error', () => {
        // Ignore broken pipe if ffmpeg closes early
      });
      ff.stdin.end(inputBuffer);
    }
  });
}

async function withTempAudioFile<T>(buffer: Buffer, fn: (tmpFilePath: string) => Promise<T>): Promise<T> {
  const tmpBase = path.resolve(os.tmpdir());
  const tmpFile = path.resolve(tmpBase, `clipdeck_${crypto.randomUUID()}.bin`);
  if (!tmpFile.startsWith(tmpBase + path.sep)) {
    throw new Error('Percorso temporaneo non valido.');
  }
  await fs.writeFile(tmpFile, buffer);
  try {
    return await fn(tmpFile);
  } finally {
    await fs.unlink(tmpFile).catch(() => {});
  }
}

async function transcodeToDiscordMp3(inputBuf: Buffer): Promise<Buffer> {
  if (inputBuf.length === 0 || inputBuf.length > 20 * 1024 * 1024) {
    throw new Error('Dati audio non validi o troppo grandi.');
  }

  const encodeWithBitrate = (bitrate: string) =>
    withTempAudioFile(inputBuf, (tmpFile) =>
      runFfmpegToBuffer(
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-t',
          '5.0',
          '-i',
          tmpFile,
          '-vn',
          '-acodec',
          'libmp3lame',
          '-b:a',
          bitrate,
          '-ac',
          '1',
          '-ar',
          '44100',
          '-f',
          'mp3',
          'pipe:1',
        ],
        undefined,
        20_000,
      ),
    );

  let out = await encodeWithBitrate('64k');
  if (out.length > 500_000) {
    out = await encodeWithBitrate('48k');
  }
  if (out.length === 0) {
    throw new Error('Conversione MP3 per Discord non riuscita.');
  }
  if (out.length > 505_000) {
    throw new Error('La clip supera i 512 KB consentiti dalla Soundboard di Discord.');
  }
  return out;
}

const GUILD_ID_REGEX = DISCORD_SNOWFLAKE_REGEX;
const DISCORD_WEBHOOK_REGEX =
  /^https:\/\/(?:discord\.com|discordapp\.com)\/api\/webhooks\/\d{15,25}\/[A-Za-z0-9_-]{20,120}$/;

const rateBuckets = new Map<string, number[]>();
function checkRateLimit(key: string, maxRequests: number, windowMs: number): boolean {
  const now = Date.now();
  const cutoff = now - windowMs;
  if (rateBuckets.size > 5000) {
    for (const [k, stamps] of rateBuckets.entries()) {
      const kept = stamps.filter((t) => t > cutoff);
      if (kept.length === 0) rateBuckets.delete(k);
      else rateBuckets.set(k, kept);
    }
  }
  const existing = (rateBuckets.get(key) || []).filter((t) => t > cutoff);
  if (existing.length >= maxRequests) {
    rateBuckets.set(key, existing);
    return false;
  }
  existing.push(now);
  rateBuckets.set(key, existing);
  return true;
}

function getClientIp(req: Request): string {
  return (req.ip || req.socket.remoteAddress || 'unknown').slice(0, 64);
}

async function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'microphone=(self), camera=()');
    next();
  });

  app.use(cookieParser());
  app.use(express.json({ limit: '25mb' }));

  app.use('/api', (req, res, next) => {
    if (req.path === '/health') {
      next();
      return;
    }
    const ip = getClientIp(req);
    const isHeavyRoute =
      req.method === 'POST' &&
      (req.path === '/youtube/extract' ||
        req.path === '/audio/trim' ||
        req.path === '/audio/discord-ready' ||
        req.path === '/discord/webhook' ||
        /^\/discord\/guilds\/\d+\/soundboard$/.test(req.path));

    if (isHeavyRoute && !checkRateLimit(`heavy:${ip}`, 20, 60_000)) {
      res.status(429).json({ error: 'Troppe richieste ravvicinate. Attendi qualche secondo.' });
      return;
    }
    if (!checkRateLimit(`api:${ip}`, 180, 60_000)) {
      res.status(429).json({ error: 'Limite di richieste superato. Riprova tra poco.' });
      return;
    }
    next();
  });

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  app.post('/api/youtube/info', async (req: Request, res: Response) => {
    if (!isAllowedRequestOrigin(req.headers.origin, req)) {
      res.status(403).json({ error: 'Origine non autorizzata.' });
      return;
    }
    const videoId = parseYouTubeVideoId(req.body?.url);
    if (!videoId) {
      res.status(400).json({ error: 'Inserisci un link YouTube valido (youtube.com o youtu.be).' });
      return;
    }

    try {
      const entry = await getCachedVideoEntry(videoId);
      if (entry.isLive || entry.durationSec <= 0) {
        res.status(400).json({ error: 'Le dirette streaming non sono supportate. Scegli un video registrato.' });
        return;
      }

      res.json({
        videoId: entry.videoId,
        title: entry.title,
        author: entry.author,
        durationSec: entry.durationSec,
        thumbnailUrl: entry.thumbnailUrl,
        hasAudioStream: true,
        botBlocked: false,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.warn('YouTube info fallback:', msg);
      if (isBotCheckError(error)) {
        const meta = await fetchYouTubeOEmbed(videoId);
        res.json({
          videoId,
          title: meta.title,
          author: meta.author,
          durationSec: 0,
          thumbnailUrl: meta.thumbnailUrl,
          hasAudioStream: false,
          botBlocked: true,
        });
        return;
      }
      res.status(422).json({
        error: msg || 'Impossibile leggere le informazioni del video YouTube.',
      });
    }
  });

  app.get('/api/youtube/stream/:videoId', async (req: Request, res: Response) => {
    try {
      const videoId = String(req.params.videoId || '');
      if (!VIDEO_ID_REGEX.test(videoId)) {
        res.status(400).json({ error: 'ID video non valido.' });
        return;
      }

      const entry = await getCachedVideoEntry(videoId);

      // Serve cached MP3 buffer directly with full HTTP Range support
      if (entry.sourceKind === 'notube-buffer' && entry.audioBuffer) {
        const total = entry.audioBuffer.length;
        const rangeHeader = req.headers.range;
        res.setHeader('Content-Type', entry.bestAudioMime);
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('Cache-Control', 'private, max-age=300');

        if (typeof rangeHeader === 'string' && /^bytes=\d+-\d*$/.test(rangeHeader)) {
          const [startStr, endStr] = rangeHeader.replace('bytes=', '').split('-');
          const start = Math.min(total - 1, Math.max(0, Number(startStr)));
          const end = endStr ? Math.min(total - 1, Number(endStr)) : total - 1;
          const chunk = entry.audioBuffer.subarray(start, end + 1);
          res.status(206);
          res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
          res.setHeader('Content-Length', chunk.length);
          res.end(chunk);
          return;
        }

        res.status(200);
        res.setHeader('Content-Length', total);
        res.end(entry.audioBuffer);
        return;
      }

      if (!entry.bestAudioUrl) {
        res.status(502).json({ error: 'Flusso audio non disponibile.' });
        return;
      }

      const headers: Record<string, string> = {
        'User-Agent':
          entry.streamUserAgent || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      };
      const rangeHeader = req.headers.range;
      if (typeof rangeHeader === 'string' && /^bytes=\d+-\d*$/.test(rangeHeader)) {
        headers.Range = rangeHeader;
      }

      const upstream = await fetch(entry.bestAudioUrl, { headers });
      if (!upstream.ok && upstream.status !== 206) {
        videoCache.delete(videoId);
        const refreshed = await getCachedVideoEntry(videoId);
        if (refreshed.sourceKind === 'notube-buffer' && refreshed.audioBuffer) {
          res.setHeader('Content-Type', refreshed.bestAudioMime);
          res.setHeader('Content-Length', refreshed.audioBuffer.length);
          res.status(200).end(refreshed.audioBuffer);
          return;
        }
        const retryUpstream = await fetch(refreshed.bestAudioUrl!, { headers });
        if (!retryUpstream.ok && retryUpstream.status !== 206) {
          res.status(502).json({ error: 'Flusso audio YouTube non disponibile al momento.' });
          return;
        }
        await pipeUpstreamResponse(retryUpstream, res, refreshed.bestAudioMime);
        return;
      }

      await pipeUpstreamResponse(upstream, res, entry.bestAudioMime);
    } catch (error) {
      console.warn('YouTube stream proxy warning:', error instanceof Error ? error.message : String(error));
      if (!res.headersSent) {
        res.status(500).json({ error: 'Errore durante lo streaming audio.' });
      }
    }
  });

  app.get('/api/youtube/waveform/:videoId', async (req: Request, res: Response) => {
    try {
      const videoId = String(req.params.videoId || '');
      if (!VIDEO_ID_REGEX.test(videoId)) {
        res.status(400).json({ error: 'ID video non valido.' });
        return;
      }

      const entry = await getCachedVideoEntry(videoId);
      const startParam = Number(req.query.start ?? 0);
      const endParam = Number(req.query.end ?? entry.durationSec);
      const barsParam = Math.min(200, Math.max(24, Math.floor(Number(req.query.bars ?? 120))));

      const startSec = Number.isFinite(startParam) ? Math.max(0, startParam) : 0;
      const maxWindow = 360;
      const rawEnd = Number.isFinite(endParam) ? Math.min(entry.durationSec, endParam) : entry.durationSec;
      const windowDuration = Math.max(1, Math.min(maxWindow, rawEnd - startSec));

      let pcmBuffer: Buffer;
      if (entry.sourceKind === 'notube-buffer' && entry.audioBuffer) {
        pcmBuffer = await withTempAudioFile(entry.audioBuffer, (tmpFile) =>
          runFfmpegToBuffer(
            [
              '-hide_banner',
              '-loglevel',
              'error',
              '-ss',
              startSec.toFixed(3),
              '-t',
              windowDuration.toFixed(3),
              '-i',
              tmpFile,
              '-vn',
              '-ac',
              '1',
              '-ar',
              '800',
              '-f',
              's16le',
              'pipe:1',
            ],
            undefined,
            20_000,
          ),
        );
      } else {
        const ffArgs: string[] = ['-hide_banner', '-loglevel', 'error'];
        if (entry.streamUserAgent) {
          ffArgs.push('-user_agent', entry.streamUserAgent);
        }
        ffArgs.push(
          '-ss',
          startSec.toFixed(3),
          '-t',
          windowDuration.toFixed(3),
          '-i',
          entry.lowestAudioUrl!,
          '-vn',
          '-ac',
          '1',
          '-ar',
          '800',
          '-f',
          's16le',
          'pipe:1',
        );
        pcmBuffer = await runFfmpegToBuffer(ffArgs, undefined, 20_000);
      }

      const peaks = computePeaksFromPcm16(pcmBuffer, barsParam);
      res.json({
        videoId,
        startSec,
        endSec: startSec + windowDuration,
        peaks,
      });
    } catch (error) {
      console.warn('Waveform warning:', error instanceof Error ? error.message : String(error));
      res.status(500).json({ error: 'Impossibile generare la forma d’onda.' });
    }
  });

  app.post('/api/youtube/extract', async (req: Request, res: Response) => {
    if (!isAllowedRequestOrigin(req.headers.origin, req)) {
      res.status(403).json({ error: 'Origine non autorizzata.' });
      return;
    }
    try {
      const videoId = parseYouTubeVideoId(req.body?.videoId || req.body?.url);
      if (!videoId) {
        res.status(400).json({ error: 'ID o link YouTube non valido.' });
        return;
      }

      const startSec = Number(req.body?.startSec);
      const endSec = Number(req.body?.endSec);
      const fadeIn = Boolean(req.body?.fadeIn);
      const fadeOut = Boolean(req.body?.fadeOut);

      if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || startSec < 0 || endSec <= startSec) {
        res.status(400).json({ error: 'Intervallo temporale non valido.' });
        return;
      }

      const entry = await getCachedVideoEntry(videoId);
      const clampedEnd = Math.min(endSec, entry.durationSec);
      const durationSec = Number((clampedEnd - startSec).toFixed(3));

      if (durationSec < MIN_CLIP_DURATION_SEC) {
        res.status(400).json({ error: 'La selezione deve durare almeno 0.2 secondi.' });
        return;
      }

      if (durationSec > MAX_CLIP_DURATION_SEC) {
        res.status(400).json({
          error: `La durata massima per ogni pad è di ${MAX_CLIP_DURATION_SEC} secondi (selezionati ${durationSec.toFixed(1)}s).`,
        });
        return;
      }

      const bitrate = durationSec <= 20 ? '96k' : durationSec <= 35 ? '64k' : '48k';
      const channels = durationSec <= 20 ? '2' : '1';

      const filterParts: string[] = [];
      if (fadeIn && durationSec > 0.25) {
        filterParts.push('afade=t=in:st=0:d=0.06');
      }
      if (fadeOut && durationSec > 0.3) {
        const fadeStart = Math.max(0, durationSec - 0.1).toFixed(3);
        filterParts.push(`afade=t=out:st=${fadeStart}:d=0.1`);
      }

      const buildArgs = (inputSource: string, userAgent?: string) => {
        const args: string[] = ['-hide_banner', '-loglevel', 'error'];
        if (userAgent) {
          args.push('-user_agent', userAgent);
        }
        args.push(
          '-ss',
          startSec.toFixed(3),
          '-t',
          durationSec.toFixed(3),
          '-i',
          inputSource,
          '-vn',
        );
        if (filterParts.length > 0) {
          args.push('-af', filterParts.join(','));
        }
        args.push(
          '-acodec',
          'libmp3lame',
          '-b:a',
          bitrate,
          '-ac',
          channels,
          '-ar',
          '44100',
          '-f',
          'mp3',
          'pipe:1',
        );
        return args;
      };

      let mp3Buffer: Buffer;
      if (entry.sourceKind === 'notube-buffer' && entry.audioBuffer) {
        mp3Buffer = await withTempAudioFile(entry.audioBuffer, (tmpFile) =>
          runFfmpegToBuffer(buildArgs(tmpFile), undefined, 25_000),
        );
      } else {
        try {
          mp3Buffer = await runFfmpegToBuffer(
            buildArgs(entry.bestAudioUrl!, entry.streamUserAgent),
            undefined,
            25_000,
          );
        } catch {
          videoCache.delete(videoId);
          const refreshed = await getCachedVideoEntry(videoId);
          if (refreshed.sourceKind === 'notube-buffer' && refreshed.audioBuffer) {
            mp3Buffer = await withTempAudioFile(refreshed.audioBuffer, (tmpFile) =>
              runFfmpegToBuffer(buildArgs(tmpFile), undefined, 25_000),
            );
          } else {
            mp3Buffer = await runFfmpegToBuffer(
              buildArgs(refreshed.bestAudioUrl!, refreshed.streamUserAgent),
              undefined,
              25_000,
            );
          }
        }
      }

      if (mp3Buffer.length === 0) {
        res.status(422).json({ error: 'L’estrazione audio ha prodotto un file vuoto. Prova un altro intervallo.' });
        return;
      }

      if (mp3Buffer.length > MAX_AUDIO_BYTES) {
        res.status(413).json({
          error: 'La clip estratta supera la dimensione massima consentita per il salvataggio cloud. Riduci leggermente la durata.',
        });
        return;
      }

      const pcmPeaksBuf = await runFfmpegToBuffer(
        ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-ac', '1', '-ar', '2000', '-f', 's16le', 'pipe:1'],
        mp3Buffer,
        10_000,
      );
      const waveformPeaks = computePeaksFromPcm16(pcmPeaksBuf, 48);

      res.json({
        videoId: entry.videoId,
        title: entry.title,
        mimeType: 'audio/mpeg',
        byteSize: mp3Buffer.length,
        startSec: Number(startSec.toFixed(3)),
        endSec: Number(clampedEnd.toFixed(3)),
        durationSec,
        waveformPeaks,
        audioBase64: mp3Buffer.toString('base64'),
      });
    } catch (error) {
      console.warn('YouTube extract warning:', error instanceof Error ? error.message : String(error));
      res.status(500).json({
        error: error instanceof Error ? error.message : 'Errore durante l’estrazione della traccia audio.',
      });
    }
  });

  // Trim locally uploaded audio/video buffer into a compact cloud-ready MP3
  app.post('/api/audio/trim', async (req: Request, res: Response) => {
    if (!isAllowedRequestOrigin(req.headers.origin, req)) {
      res.status(403).json({ error: 'Origine non autorizzata.' });
      return;
    }
    try {
      const audioBase64 = typeof req.body?.audioBase64 === 'string' ? req.body.audioBase64 : '';
      const startSec = Number(req.body?.startSec);
      const endSec = Number(req.body?.endSec);
      const fadeIn = Boolean(req.body?.fadeIn);
      const fadeOut = Boolean(req.body?.fadeOut);
      const title = typeof req.body?.title === 'string' ? req.body.title.slice(0, 180) : 'Clip audio';
      const videoId =
        typeof req.body?.videoId === 'string' && VIDEO_ID_REGEX.test(req.body.videoId)
          ? req.body.videoId
          : '';

      if (!audioBase64 || audioBase64.length > MAX_BASE64_AUDIO_CHARS) {
        res.status(400).json({ error: 'Dati audio mancanti o troppo grandi.' });
        return;
      }

      if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || startSec < 0 || endSec <= startSec) {
        res.status(400).json({ error: 'Intervallo temporale non valido.' });
        return;
      }

      const durationSec = Number((endSec - startSec).toFixed(3));
      if (durationSec < MIN_CLIP_DURATION_SEC) {
        res.status(400).json({ error: 'La selezione deve durare almeno 0.2 secondi.' });
        return;
      }
      if (durationSec > MAX_CLIP_DURATION_SEC) {
        res.status(400).json({
          error: `La durata massima per ogni pad è di ${MAX_CLIP_DURATION_SEC} secondi.`,
        });
        return;
      }

      const inputBuf = Buffer.from(audioBase64, 'base64');
      if (inputBuf.length === 0 || inputBuf.length > 20 * 1024 * 1024) {
        res.status(413).json({ error: 'File audio troppo grande (massimo 20 MB).' });
        return;
      }

      const bitrate = durationSec <= 20 ? '96k' : durationSec <= 35 ? '64k' : '48k';
      const channels = durationSec <= 20 ? '2' : '1';
      const filterParts: string[] = [];
      if (fadeIn && durationSec > 0.25) {
        filterParts.push('afade=t=in:st=0:d=0.06');
      }
      if (fadeOut && durationSec > 0.3) {
        const fadeStart = Math.max(0, durationSec - 0.1).toFixed(3);
        filterParts.push(`afade=t=out:st=${fadeStart}:d=0.1`);
      }

      const mp3Buffer = await withTempAudioFile(inputBuf, (tmpFile) => {
        const ffArgs: string[] = [
          '-hide_banner',
          '-loglevel',
          'error',
          '-ss',
          startSec.toFixed(3),
          '-t',
          durationSec.toFixed(3),
          '-i',
          tmpFile,
          '-vn',
        ];
        if (filterParts.length > 0) {
          ffArgs.push('-af', filterParts.join(','));
        }
        ffArgs.push(
          '-acodec',
          'libmp3lame',
          '-b:a',
          bitrate,
          '-ac',
          channels,
          '-ar',
          '44100',
          '-f',
          'mp3',
          'pipe:1',
        );
        return runFfmpegToBuffer(ffArgs, undefined, 25_000);
      });

      if (mp3Buffer.length === 0) {
        res.status(422).json({ error: 'Impossibile convertire la traccia audio selezionata.' });
        return;
      }
      if (mp3Buffer.length > MAX_AUDIO_BYTES) {
        res.status(413).json({
          error: 'La clip supera il limite di dimensione per il salvataggio cloud. Riduci la durata.',
        });
        return;
      }

      const pcmPeaksBuf = await runFfmpegToBuffer(
        ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-ac', '1', '-ar', '2000', '-f', 's16le', 'pipe:1'],
        mp3Buffer,
        10_000,
      );
      const waveformPeaks = computePeaksFromPcm16(pcmPeaksBuf, 48);

      res.json({
        videoId,
        title,
        mimeType: 'audio/mpeg',
        byteSize: mp3Buffer.length,
        startSec: Number(startSec.toFixed(3)),
        endSec: Number(endSec.toFixed(3)),
        durationSec,
        waveformPeaks,
        audioBase64: mp3Buffer.toString('base64'),
      });
    } catch (error) {
      console.warn('Audio trim warning:', error instanceof Error ? error.message : String(error));
      res.status(500).json({
        error: error instanceof Error ? error.message : 'Errore durante l’elaborazione audio.',
      });
    }
  });

  // Transcode any pad audio into Discord Soundboard-compliant MP3 (<= 5s, <= 500 KB)
  app.post('/api/audio/discord-ready', async (req: Request, res: Response) => {
    if (!isAllowedRequestOrigin(req.headers.origin, req)) {
      res.status(403).json({ error: 'Origine non autorizzata.' });
      return;
    }
    const verifiedUser = FIREBASE_PROJECT_ID
      ? await verifyFirebaseIdToken(req.headers.authorization, FIREBASE_PROJECT_ID).catch(() => null)
      : null;
    if (!verifiedUser) {
      res.status(401).json({ error: 'Accedi con il tuo account Google per esportare per Discord.' });
      return;
    }

    try {
      const audioBase64 = typeof req.body?.audioBase64 === 'string' ? req.body.audioBase64 : '';
      if (!audioBase64 || audioBase64.length > MAX_BASE64_AUDIO_CHARS) {
        res.status(400).json({ error: 'Dati audio mancanti o troppo grandi.' });
        return;
      }
      const inputBuf = Buffer.from(audioBase64, 'base64');
      if (inputBuf.length === 0 || inputBuf.length > 20 * 1024 * 1024) {
        res.status(413).json({ error: 'File audio non valido o troppo grande.' });
        return;
      }
      const mp3Buf = await transcodeToDiscordMp3(inputBuf);
      res.json({
        mimeType: 'audio/mpeg',
        byteSize: mp3Buf.length,
        audioBase64: mp3Buf.toString('base64'),
      });
    } catch (error) {
      res.status(422).json({
        error: error instanceof Error ? error.message : 'Impossibile ottimizzare il file per Discord.',
      });
    }
  });

  // Safe proxy for YouTube thumbnails so client canvas can crop pad cover art without CORS issues
  app.get('/api/youtube/thumbnail/:videoId', async (req: Request, res: Response) => {
    try {
      const videoId = String(req.params.videoId || '');
      if (!VIDEO_ID_REGEX.test(videoId)) {
        res.status(400).json({ error: 'ID video non valido.' });
        return;
      }

      const urls = [
        `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
      ];
      for (const targetUrl of urls) {
        const upstream = await fetch(targetUrl, { signal: AbortSignal.timeout(6000) });
        if (upstream.ok) {
          const arr = new Uint8Array(await upstream.arrayBuffer());
          if (arr.byteLength > 0 && arr.byteLength <= 5 * 1024 * 1024) {
            res.setHeader('Content-Type', 'image/jpeg');
            res.setHeader('Cache-Control', 'public, max-age=3600');
            res.status(200).end(Buffer.from(arr));
            return;
          }
        }
      }
      res.status(404).json({ error: 'Miniatura non disponibile.' });
    } catch {
      res.status(500).json({ error: 'Errore caricamento miniatura.' });
    }
  });

  // --- Discord OAuth2 + Native Soundboard & Webhook Endpoints ---
  app.get('/api/discord/url', async (req: Request, res: Response) => {
    const verifiedUser = FIREBASE_PROJECT_ID
      ? await verifyFirebaseIdToken(req.headers.authorization, FIREBASE_PROJECT_ID).catch(() => null)
      : null;
    if (!verifiedUser) {
      res.status(401).json({ error: 'Accedi prima con Google per collegare Discord.' });
      return;
    }

    const clientId = process.env.DISCORD_CLIENT_ID?.trim();
    const clientSecret = process.env.DISCORD_CLIENT_SECRET?.trim();
    if (!clientId || !clientSecret) {
      res.status(400).json({
        error:
          'Discord OAuth non configurato sul server (aggiungi DISCORD_CLIENT_ID e DISCORD_CLIENT_SECRET nei Secrets).',
      });
      return;
    }

    const { state, nonce } = issueOAuthState(verifiedUser.uid);
    const redirectUri = getRedirectUri('/auth/callback', req);
    res.cookie(STATE_COOKIE_NAME, nonce, {
      ...OAUTH_COOKIE_BASE,
      path: '/auth/callback',
      maxAge: 10 * 60 * 1000,
    });

    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'identify guilds',
      state,
      prompt: 'consent',
    });

    res.json({
      url: `https://discord.com/oauth2/authorize?${params.toString()}`,
    });
  });

  app.get(['/auth/callback', '/auth/callback/'], async (req: Request, res: Response) => {
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const oauthErr = typeof req.query.error === 'string' ? req.query.error : '';
    const nonceCookie =
      typeof req.cookies?.[STATE_COOKIE_NAME] === 'string' ? req.cookies[STATE_COOKIE_NAME] : undefined;

    res.clearCookie(STATE_COOKIE_NAME, { ...OAUTH_COOKIE_BASE, path: '/auth/callback' });

    if (oauthErr) {
      res.status(400).send(renderOAuthCallbackHtml(false, `Autorizzazione negata: ${oauthErr}`));
      return;
    }

    const stateCheck = code && state ? verifyAndConsumeOAuthState(state, nonceCookie) : { valid: false as const };
    if (!stateCheck.valid) {
      res.status(401).send(renderOAuthCallbackHtml(false, 'Sessione OAuth scaduta o non valida. Riprova.'));
      return;
    }

    const clientId = process.env.DISCORD_CLIENT_ID?.trim();
    const clientSecret = process.env.DISCORD_CLIENT_SECRET?.trim();
    if (!clientId || !clientSecret) {
      res.status(400).send(renderOAuthCallbackHtml(false, 'Credenziali Discord mancanti sul server.'));
      return;
    }

    try {
      const redirectUri = getRedirectUri('/auth/callback', req);
      const tokenRes = await fetch('https://discord.com/api/oauth2/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
        }),
        signal: AbortSignal.timeout(10_000),
      });

      if (!tokenRes.ok) {
        res.status(401).send(renderOAuthCallbackHtml(false, 'Scambio token Discord non riuscito.'));
        return;
      }

      const tokenJson = (await tokenRes.json()) as {
        access_token?: string;
        expires_in?: number;
      };
      if (!tokenJson.access_token) {
        res.status(401).send(renderOAuthCallbackHtml(false, 'Token Discord non ricevuto.'));
        return;
      }

      const meRes = await fetch('https://discord.com/api/v10/users/@me', {
        headers: { Authorization: `Bearer ${tokenJson.access_token}` },
        signal: AbortSignal.timeout(8_000),
      });
      if (!meRes.ok) {
        res.status(401).send(renderOAuthCallbackHtml(false, 'Impossibile verificare l’utente Discord.'));
        return;
      }
      const me = (await meRes.json()) as { id?: string };
      if (!me.id || !DISCORD_SNOWFLAKE_REGEX.test(me.id)) {
        res.status(401).send(renderOAuthCallbackHtml(false, 'Profilo Discord non valido.'));
        return;
      }

      const sessionId = createDiscordSession(
        stateCheck.firebaseUid,
        me.id,
        tokenJson.access_token,
        tokenJson.expires_in,
      );
      res.cookie(SESSION_COOKIE_NAME, sessionId, {
        ...OAUTH_COOKIE_BASE,
        maxAge: 24 * 60 * 60 * 1000,
      });

      res.status(200).send(renderOAuthCallbackHtml(true));
    } catch {
      res.status(500).send(renderOAuthCallbackHtml(false, 'Errore di rete durante il collegamento Discord.'));
    }
  });

  app.get('/api/discord/status', async (req: Request, res: Response) => {
    const clientId = process.env.DISCORD_CLIENT_ID?.trim();
    const clientSecret = process.env.DISCORD_CLIENT_SECRET?.trim();
    const botToken = process.env.DISCORD_BOT_TOKEN?.trim();
    const oauthConfigured = Boolean(clientId && clientSecret);
    const botConfigured = Boolean(botToken);
    const redirectUri = getRedirectUri('/auth/callback', req);
    const botInviteUrl = clientId
      ? `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(clientId)}&scope=bot&permissions=17592189190144`
      : null;

    const verifiedUser = FIREBASE_PROJECT_ID
      ? await verifyFirebaseIdToken(req.headers.authorization, FIREBASE_PROJECT_ID).catch(() => null)
      : null;

    const sessionId =
      typeof req.cookies?.[SESSION_COOKIE_NAME] === 'string'
        ? req.cookies[SESSION_COOKIE_NAME]
        : undefined;
    const session = getDiscordSession(sessionId);

    // Require matching verified Firebase account so another Google account or guest never inherits a Discord session
    if (!verifiedUser || !session || session.firebaseUid !== verifiedUser.uid) {
      res.json({
        oauthConfigured,
        botConfigured,
        botInviteUrl,
        redirectUri,
        connected: false,
        user: null,
        guilds: [],
      });
      return;
    }

    try {
      const [meRes, guildsRes] = await Promise.all([
        fetch('https://discord.com/api/v10/users/@me', {
          headers: { Authorization: `Bearer ${session.accessToken}` },
          signal: AbortSignal.timeout(8_000),
        }),
        fetch('https://discord.com/api/v10/users/@me/guilds', {
          headers: { Authorization: `Bearer ${session.accessToken}` },
          signal: AbortSignal.timeout(8_000),
        }),
      ]);

      if (!meRes.ok) {
        deleteDiscordSession(sessionId);
        res.clearCookie(SESSION_COOKIE_NAME, OAUTH_COOKIE_BASE);
        res.json({
          oauthConfigured,
          botConfigured,
          botInviteUrl,
          redirectUri,
          connected: false,
          user: null,
          guilds: [],
        });
        return;
      }

      const me = (await meRes.json()) as {
        id: string;
        username: string;
        global_name?: string | null;
        avatar?: string | null;
      };
      if (!me.id || !DISCORD_SNOWFLAKE_REGEX.test(me.id)) {
        res.json({
          oauthConfigured,
          botConfigured,
          botInviteUrl,
          redirectUri,
          connected: false,
          user: null,
          guilds: [],
        });
        return;
      }

      const rawGuilds = guildsRes.ok
        ? ((await guildsRes.json()) as {
            id: string;
            name: string;
            icon?: string | null;
            permissions?: string;
            owner?: boolean;
          }[])
        : [];

      const guilds = rawGuilds
        .filter((g) => DISCORD_SNOWFLAKE_REGEX.test(g.id))
        .map((g) => {
          let perms = 0n;
          try {
            perms = BigInt(g.permissions || '0');
          } catch {
            perms = 0n;
          }
          const canManage = Boolean(
            g.owner || (perms & (0x20n | 0x80000000000n | 0x8n)) !== 0n,
          );
          const safeIcon = g.icon && DISCORD_ASSET_HASH_REGEX.test(g.icon) ? g.icon : null;
          return {
            id: g.id,
            name: String(g.name || 'Server Discord').slice(0, 100),
            iconUrl: safeIcon
              ? `https://cdn.discordapp.com/icons/${g.id}/${safeIcon}.png?size=64`
              : undefined,
            canManageExpressions: canManage,
          };
        });

      const safeAvatar = me.avatar && DISCORD_ASSET_HASH_REGEX.test(me.avatar) ? me.avatar : null;
      res.json({
        oauthConfigured,
        botConfigured,
        botInviteUrl,
        redirectUri,
        connected: true,
        user: {
          id: me.id,
          username: String(me.username || 'discord').slice(0, 64),
          globalName: me.global_name ? String(me.global_name).slice(0, 64) : undefined,
          avatarUrl: safeAvatar
            ? `https://cdn.discordapp.com/avatars/${me.id}/${safeAvatar}.png?size=128`
            : undefined,
        },
        guilds,
      });
    } catch {
      res.json({
        oauthConfigured,
        botConfigured,
        botInviteUrl,
        redirectUri,
        connected: false,
        user: null,
        guilds: [],
      });
    }
  });

  app.post('/api/discord/logout', (req: Request, res: Response) => {
    if (!isAllowedRequestOrigin(req.headers.origin, req)) {
      res.status(403).json({ error: 'Origine non autorizzata.' });
      return;
    }
    const sessionId =
      typeof req.cookies?.[SESSION_COOKIE_NAME] === 'string'
        ? req.cookies[SESSION_COOKIE_NAME]
        : undefined;
    deleteDiscordSession(sessionId);
    res.clearCookie(SESSION_COOKIE_NAME, OAUTH_COOKIE_BASE);
    res.json({ ok: true });
  });

  app.post('/api/discord/guilds/:guildId/soundboard', async (req: Request, res: Response) => {
    if (!isAllowedRequestOrigin(req.headers.origin, req)) {
      res.status(403).json({ error: 'Origine non autorizzata.' });
      return;
    }

    const verifiedUser = FIREBASE_PROJECT_ID
      ? await verifyFirebaseIdToken(req.headers.authorization, FIREBASE_PROJECT_ID).catch(() => null)
      : null;
    if (!verifiedUser) {
      res.status(401).json({ error: 'Accedi con Google per caricare su Discord.' });
      return;
    }

    const sessionId =
      typeof req.cookies?.[SESSION_COOKIE_NAME] === 'string'
        ? req.cookies[SESSION_COOKIE_NAME]
        : undefined;
    const session = getDiscordSession(sessionId);
    if (!session || session.firebaseUid !== verifiedUser.uid) {
      res.status(401).json({ error: 'Collega prima il tuo account Discord a questo profilo.' });
      return;
    }

    const botToken = process.env.DISCORD_BOT_TOKEN?.trim();
    if (!botToken) {
      res.status(400).json({
        error:
          'DISCORD_BOT_TOKEN non configurato sul server. Scarica la clip ottimizzata per Discord o configura il Bot Token.',
      });
      return;
    }

    const guildId = String(req.params.guildId || '');
    if (!GUILD_ID_REGEX.test(guildId)) {
      res.status(400).json({ error: 'ID server Discord non valido.' });
      return;
    }

    try {
      // Verify on Discord API that this user belongs to the target guild and has permission to manage expressions
      const guildsRes = await fetch('https://discord.com/api/v10/users/@me/guilds', {
        headers: { Authorization: `Bearer ${session.accessToken}` },
        signal: AbortSignal.timeout(8_000),
      });
      if (!guildsRes.ok) {
        res.status(401).json({ error: 'Sessione Discord scaduta. Ricollega Discord.' });
        return;
      }
      const userGuilds = (await guildsRes.json()) as {
        id: string;
        permissions?: string;
        owner?: boolean;
      }[];
      const targetGuild = userGuilds.find((g) => g.id === guildId);
      let perms = 0n;
      try {
        perms = BigInt(targetGuild?.permissions || '0');
      } catch {
        perms = 0n;
      }
      const userCanManage = Boolean(
        targetGuild && (targetGuild.owner || (perms & (0x20n | 0x80000000000n | 0x8n)) !== 0n),
      );
      if (!userCanManage) {
        res.status(403).json({
          error: 'Non hai i permessi di gestione Soundboard/Espressioni su questo server Discord.',
        });
        return;
      }

      const audioBase64 = typeof req.body?.audioBase64 === 'string' ? req.body.audioBase64 : '';
      const rawName = typeof req.body?.name === 'string' ? req.body.name.trim() : 'HikaSound';
      const volume = Math.max(0, Math.min(1, Number(req.body?.volume ?? 1) || 1));
      const emojiName =
        typeof req.body?.emojiName === 'string' && req.body.emojiName.trim()
          ? req.body.emojiName.trim().slice(0, 16)
          : undefined;

      if (!audioBase64 || audioBase64.length > MAX_BASE64_AUDIO_CHARS || rawName.length < 2) {
        res.status(400).json({ error: 'Audio o nome del suono non valido (minimo 2 caratteri).' });
        return;
      }

      const inputBuf = Buffer.from(audioBase64, 'base64');
      if (inputBuf.length === 0 || inputBuf.length > 20 * 1024 * 1024) {
        res.status(413).json({ error: 'File audio non valido o troppo grande.' });
        return;
      }
      const mp3Buf = await transcodeToDiscordMp3(inputBuf);

      const discordPayload: Record<string, unknown> = {
        name: rawName.slice(0, 32),
        sound: `data:audio/mpeg;base64,${mp3Buf.toString('base64')}`,
        volume,
      };
      if (emojiName) {
        discordPayload.emoji_name = emojiName;
      }

      const uploadRes = await fetch(
        `https://discord.com/api/v10/guilds/${guildId}/soundboard-sounds`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bot ${botToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(discordPayload),
          signal: AbortSignal.timeout(15_000),
        },
      );

      if (!uploadRes.ok) {
        const errJson = (await uploadRes.json().catch(() => ({}))) as { message?: string };
        res.status(uploadRes.status === 403 || uploadRes.status === 404 ? 403 : 422).json({
          error:
            errJson.message ||
            'Il bot non è presente in questo server oppure non ha il permesso Crea Espressioni.',
        });
        return;
      }

      const created = (await uploadRes.json()) as { sound_id?: string; name?: string };
      res.json({ ok: true, soundId: created.sound_id, name: created.name });
    } catch (error) {
      res.status(500).json({
        error:
          error instanceof Error ? error.message : 'Errore caricamento sulla Soundboard Discord.',
      });
    }
  });

  app.post('/api/discord/webhook', async (req: Request, res: Response) => {
    if (!isAllowedRequestOrigin(req.headers.origin, req)) {
      res.status(403).json({ error: 'Origine non autorizzata.' });
      return;
    }

    const verifiedUser = FIREBASE_PROJECT_ID
      ? await verifyFirebaseIdToken(req.headers.authorization, FIREBASE_PROJECT_ID).catch(() => null)
      : null;
    if (!verifiedUser) {
      res.status(401).json({ error: 'Accedi con il tuo account Google per inviare su Discord.' });
      return;
    }

    const webhookUrl = typeof req.body?.webhookUrl === 'string' ? req.body.webhookUrl.trim() : '';
    const audioBase64 = typeof req.body?.audioBase64 === 'string' ? req.body.audioBase64 : '';
    const title = typeof req.body?.title === 'string' ? req.body.title.trim().slice(0, 80) : 'Clip audio';

    if (!DISCORD_WEBHOOK_REGEX.test(webhookUrl)) {
      res.status(400).json({
        error: 'Inserisci un URL Webhook Discord valido (https://discord.com/api/webhooks/...).',
      });
      return;
    }
    if (!audioBase64 || audioBase64.length > MAX_BASE64_AUDIO_CHARS) {
      res.status(400).json({ error: 'Audio mancante o troppo grande.' });
      return;
    }

    try {
      const rawBuf = Buffer.from(audioBase64, 'base64');
      if (rawBuf.length === 0 || rawBuf.length > 8 * 1024 * 1024) {
        res.status(413).json({ error: 'File audio non valido o troppo grande per Discord.' });
        return;
      }

      const safeFile =
        title
          .replace(/[^a-zA-Z0-9_\- ]+/g, '')
          .trim()
          .replace(/\s+/g, '_') || 'hikasound_clip';

      const form = new FormData();
      form.append(
        'payload_json',
        JSON.stringify({
          username: 'HikaSound',
          content: `**${title}**`,
        }),
      );
      form.append('files[0]', new Blob([new Uint8Array(rawBuf)], { type: 'audio/mpeg' }), `${safeFile}.mp3`);

      const whRes = await fetch(webhookUrl, {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(12_000),
      });

      if (!whRes.ok) {
        res.status(422).json({ error: `Discord ha rifiutato l’invio (HTTP ${whRes.status}).` });
        return;
      }

      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Errore invio al canale Discord.' });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true',
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`HikaSound server running on http://0.0.0.0:${PORT}`);
  });
}

async function pipeUpstreamResponse(upstream: globalThis.Response, res: Response, fallbackMime: string) {
  res.status(upstream.status);
  const contentType = upstream.headers.get('content-type') || fallbackMime;
  res.setHeader('Content-Type', contentType);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'private, max-age=300');

  const contentLength = upstream.headers.get('content-length');
  if (contentLength) res.setHeader('Content-Length', contentLength);

  const contentRange = upstream.headers.get('content-range');
  if (contentRange) res.setHeader('Content-Range', contentRange);

  if (!upstream.body) {
    res.end();
    return;
  }

  const reader = upstream.body.getReader();
  let closed = false;
  res.on('close', () => {
    closed = true;
    reader.cancel().catch(() => {});
  });

  try {
    while (!closed) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        const ok = res.write(Buffer.from(value));
        if (!ok) {
          await new Promise<void>((resolve) => res.once('drain', resolve));
        }
      }
    }
  } finally {
    if (!res.writableEnded) {
      res.end();
    }
  }
}

createApp().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
