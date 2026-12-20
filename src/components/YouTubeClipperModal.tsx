import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  FileAudio,
  ImagePlus,
  Loader2,
  LogIn,
  Mic,
  Pause,
  Play,
  RotateCcw,
  Scissors,
  Square,
  Upload,
  Volume2,
  X,
  Youtube,
} from 'lucide-react';
import {
  normalizeTags,
  PAD_COLOR_STYLES,
  PAD_ICONS_LIST,
  SOUND_CATEGORIES,
  VALIDATION_LIMITS,
  type ExtractedAudioResult,
  type PadColor,
  type PadIcon,
  type PlaybackMode,
  type Soundboard,
  type SoundCategory,
  type YouTubeVideoInfo,
} from '../types/soundboard';
import {
  compressImageFileToDataUrl,
  compressImageUrlToDataUrl,
  QUICK_PAD_EMOJIS,
} from '../lib/imageUtils';
import { PadIconSvg } from './PadIconSvg';
import { base64ToUint8Array, triggerFileDownload } from '../lib/audioEngine';
import { tr, useI18n } from '../lib/i18n';
import {
  desktopClipFromBlob,
  desktopExtract,
  desktopPreviewUrl,
  desktopThumbnailDataUrl,
  desktopWaveform,
  desktopYouTubeInfo,
  isDesktopApp,
  onMediaToolsProgress,
} from '../lib/localMedia';

export type ClipperSourceTab = 'youtube' | 'record' | 'file';

interface YouTubeClipperModalProps {
  boards: Soundboard[];
  activeBoardId: string;
  isSignedIn: boolean;
  initialSourceTab?: ClipperSourceTab;
  sneakyMode?: boolean;
  onRequireSignIn: () => Promise<{ uid: string; defaultBoardId: string } | null>;
  onClose: () => void;
  onSaveExtractedPad: (payload: {
    uidOverride?: string;
    boardId: string;
    label: string;
    color: PadColor;
    icon: PadIcon;
    emoji?: string;
    imageDataUrl?: string;
    hotkey: string;
    volume: number;
    playbackMode: PlaybackMode;
    loop: boolean;
    sourceType?: 'youtube' | 'upload';
    category?: SoundCategory;
    tags?: string[];
    extracted: ExtractedAudioResult;
    audioBytes: Uint8Array;
  }) => Promise<void>;
}

const COLOR_KEYS = Object.keys(PAD_COLOR_STYLES) as PadColor[];

function formatTimecode(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '00:00.0';
  const mins = Math.floor(sec / 60);
  const secs = sec % 60;
  return `${String(mins).padStart(2, '0')}:${secs.toFixed(1).padStart(4, '0')}`;
}

function computePeaksFromAudioBuffer(
  decoded: AudioBuffer,
  barCount = 120,
): { durationSec: number; peaks: number[] } {
  const channel = decoded.getChannelData(0);
  const total = channel.length;
  const samplesPerBar = Math.max(1, Math.floor(total / barCount));
  const raw: number[] = [];
  let maxVal = 0.0001;

  for (let i = 0; i < barCount; i++) {
    const start = i * samplesPerBar;
    const end = i === barCount - 1 ? total : Math.min(total, (i + 1) * samplesPerBar);
    let sumSq = 0;
    let peak = 0;
    let count = 0;
    for (let j = start; j < end; j++) {
      const v = Math.abs(channel[j]);
      sumSq += v * v;
      if (v > peak) peak = v;
      count++;
    }
    const rms = count > 0 ? Math.sqrt(sumSq / count) : 0;
    const val = rms * 0.65 + peak * 0.35;
    if (val > maxVal) maxVal = val;
    raw.push(val);
  }

  return {
    durationSec: decoded.duration,
    peaks: raw.map((v) => Number(Math.max(0.08, Math.min(1, v / maxVal)).toFixed(3))),
  };
}

function encodeAudioBufferToWavBlob(buffer: AudioBuffer): Blob {
  const sampleRate = buffer.sampleRate;
  const channelData = buffer.getChannelData(0);
  const numSamples = channelData.length;
  const dataLength = numSamples * 2;
  const wavBuffer = new ArrayBuffer(44 + dataLength);
  const view = new DataView(wavBuffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataLength, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM
  view.setUint16(20, 1, true); // Linear PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataLength, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const clamped = Math.max(-1, Math.min(1, channelData[i]));
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    offset += 2;
  }

  return new Blob([wavBuffer], { type: 'audio/wav' });
}

async function decodeBlobToAudioBuffer(blob: Blob): Promise<AudioBuffer> {
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AudioCtx();
  try {
    const arr = await blob.arrayBuffer();
    return await ctx.decodeAudioData(arr.slice(0));
  } finally {
    void ctx.close().catch(() => {});
  }
}

function pickSupportedRecorderMimeType(): string {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return '';
  }
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4;codecs=mp4a.40.2',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  return candidates.find((mime) => MediaRecorder.isTypeSupported(mime)) || '';
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

const MAX_RECORD_SEC = 90;

export function YouTubeClipperModal({
  boards,
  activeBoardId,
  isSignedIn,
  initialSourceTab = 'youtube',
  sneakyMode = false,
  onRequireSignIn,
  onClose,
  onSaveExtractedPad,
}: YouTubeClipperModalProps) {
  const { isEn, t } = useI18n();
  const [sourceTab, setSourceTab] = useState<ClipperSourceTab>(initialSourceTab);
  const [urlInput, setUrlInput] = useState('');
  const [loadingInfo, setLoadingInfo] = useState(false);
  const [desktopStreamUrl, setDesktopStreamUrl] = useState('');
  const [toolsMessage, setToolsMessage] = useState('');

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void onMediaToolsProgress((msg) => setToolsMessage(msg)).then((fn) => {
      if (cancelled) fn();
      else unlisten = fn;
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);
  const [videoInfo, setVideoInfo] = useState<YouTubeVideoInfo | null>(null);
  const [loadError, setLoadError] = useState('');

  // Local uploaded or recorded audio source
  const [localAudioBlob, setLocalAudioBlob] = useState<Blob | null>(null);
  const [localAudioUrl, setLocalAudioUrl] = useState<string>('');
  const [localTitle, setLocalTitle] = useState<string>('');
  const [localDurationSec, setLocalDurationSec] = useState<number>(0);

  // Microphone recording state
  const hasMicSupport =
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof MediaRecorder !== 'undefined';
  const [isRecording, setIsRecording] = useState(false);
  const [processingRecording, setProcessingRecording] = useState(false);
  const [recordingElapsedSec, setRecordingElapsedSec] = useState(0);
  const [micLevels, setMicLevels] = useState<number[]>(() => Array.from({ length: 24 }, () => 0.1));

  // Waveform window state
  const [windowStart, setWindowStart] = useState(0);
  const [windowEnd, setWindowEnd] = useState(60);
  const [waveformPeaks, setWaveformPeaks] = useState<number[]>([]);
  const [loadingWaveform, setLoadingWaveform] = useState(false);
  const [waveformError, setWaveformError] = useState(false);

  // Selection range inside the track (absolute seconds)
  const [startSec, setStartSec] = useState(0);
  const [endSec, setEndSec] = useState(5);
  const [fadeIn, setFadeIn] = useState(true);
  const [fadeOut, setFadeOut] = useState(true);

  // Preview audio player state
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const pendingSeekRef = useRef<number | null>(null);
  const waveformTrackRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isPreviewPlaying, setIsPreviewPlaying] = useState(false);
  const [previewLoop, setPreviewLoop] = useState(true);
  const [playheadSec, setPlayheadSec] = useState(0);
  const [draggingHandle, setDraggingHandle] = useState<'start' | 'end' | 'move' | 'scrub' | null>(null);
  const dragSessionRef = useRef<{
    mode: 'start' | 'end' | 'move' | 'scrub';
    pointerId: number;
    anchorOffsetSec: number;
    clipDurSec: number;
  } | null>(null);
  const liveBoundsRef = useRef({
    windowStart: 0,
    windowEnd: 60,
    startSec: 0,
    endSec: 5,
  });
  liveBoundsRef.current = { windowStart, windowEnd, startSec, endSec };

  // Microphone recording refs
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const recordAudioCtxRef = useRef<AudioContext | null>(null);
  const recordTimerRef = useRef<number | null>(null);
  const recordRafRef = useRef<number | null>(null);
  const cancelRecordingRef = useRef(false);

  // Pad customization state
  const [label, setLabel] = useState('');
  const [boardId, setBoardId] = useState(activeBoardId || boards[0]?.id || '');
  const [color, setColor] = useState<PadColor>('amber');
  const [icon, setIcon] = useState<PadIcon>(initialSourceTab === 'record' ? 'mic' : 'zap');
  const [emoji, setEmoji] = useState('');
  const [imageDataUrl, setImageDataUrl] = useState('');
  const [imageBusy, setImageBusy] = useState(false);
  const padImageInputRef = useRef<HTMLInputElement | null>(null);
  const [hotkey, setHotkey] = useState('');
  const [capturingKey, setCapturingKey] = useState(false);
  const [volume, setVolume] = useState(1);
  const [playbackMode, setPlaybackMode] = useState<PlaybackMode>('pause');
  const [loopPad, setLoopPad] = useState(false);
  const [category, setCategory] = useState<SoundCategory | ''>('');
  const [tagsInput, setTagsInput] = useState('');

  const handlePadImageSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setImageBusy(true);
    setExtractError('');
    try {
      const compressed = await compressImageFileToDataUrl(file);
      setImageDataUrl(compressed);
    } catch (err) {
      setExtractError(
        err instanceof Error ? err.message : tr('Impossibile caricare immagine.', 'Unable to load image.'),
      );
    } finally {
      setImageBusy(false);
    }
  };

  const handleUseYouTubeThumb = async () => {
    if (!videoInfo?.videoId) return;
    setImageBusy(true);
    setExtractError('');
    try {
      const compressed = await compressImageUrlToDataUrl(
        isDesktopApp()
          ? await desktopThumbnailDataUrl(videoInfo.videoId)
          : `/api/youtube/thumbnail/${encodeURIComponent(videoInfo.videoId)}`,
      );
      setImageDataUrl(compressed);
    } catch (err) {
      setExtractError(
        err instanceof Error ? err.message : tr('Miniatura YouTube non disponibile.', 'YouTube thumbnail unavailable.'),
      );
    } finally {
      setImageBusy(false);
    }
  };

  // Extraction state
  const [extracting, setExtracting] = useState(false);
  const [extractError, setExtractError] = useState('');
  const [thumbFailed, setThumbFailed] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  useEffect(() => {
    if (!boardId && boards.length > 0) {
      setBoardId(boards[0].id);
    }
  }, [boards, boardId]);

  const stopMicResources = useCallback(() => {
    if (recordTimerRef.current) {
      window.clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    if (recordRafRef.current) {
      cancelAnimationFrame(recordRafRef.current);
      recordRafRef.current = null;
    }
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) {
        track.stop();
      }
      mediaStreamRef.current = null;
    }
    if (recordAudioCtxRef.current) {
      void recordAudioCtxRef.current.close().catch(() => {});
      recordAudioCtxRef.current = null;
    }
    setIsRecording(false);
    setMicLevels(Array.from({ length: 24 }, () => 0.1));
  }, []);

  useEffect(() => {
    return () => {
      cancelRecordingRef.current = true;
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // ignore
        }
      }
      stopMicResources();
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.src = '';
      }
      if (localAudioUrl) {
        URL.revokeObjectURL(localAudioUrl);
      }
    };
  }, [localAudioUrl, stopMicResources]);

  const clearLocalAudio = () => {
    if (localAudioUrl) URL.revokeObjectURL(localAudioUrl);
    setLocalAudioBlob(null);
    setLocalAudioUrl('');
    setLocalTitle('');
    setLocalDurationSec(0);
  };

  const loadDecodedBufferIntoEditor = (
    decoded: AudioBuffer,
    blobForTrimAndPlay: Blob,
    title: string,
    selectFullRange = false,
  ) => {
    const { durationSec, peaks } = computePeaksFromAudioBuffer(decoded, 120);
    if (localAudioUrl) URL.revokeObjectURL(localAudioUrl);
    const nextUrl = URL.createObjectURL(blobForTrimAndPlay);
    setLocalAudioBlob(blobForTrimAndPlay);
    setLocalAudioUrl(nextUrl);
    setLocalTitle(title);
    setLocalDurationSec(durationSec);
    setWindowStart(0);
    setWindowEnd(durationSec);
    setStartSec(0);
    const defaultEnd = selectFullRange
      ? Math.min(durationSec, VALIDATION_LIMITS.MAX_CLIP_DURATION_SEC)
      : Math.min(durationSec, Math.min(5, VALIDATION_LIMITS.MAX_CLIP_DURATION_SEC));
    setEndSec(Number(Math.max(Math.min(0.2, durationSec), defaultEnd).toFixed(1)));
    setPlayheadSec(0);
    setWaveformPeaks(peaks);
    setLabel(title.slice(0, VALIDATION_LIMITS.LABEL_MAX));
  };

  const loadLocalBlobIntoEditor = async (blob: Blob, title: string) => {
    setLoadingWaveform(true);
    setLoadError('');
    try {
      const decoded = await decodeBlobToAudioBuffer(blob);
      loadDecodedBufferIntoEditor(decoded, blob, title, false);
    } catch {
      setLoadError(
        tr(
          'Impossibile decodificare questo file audio. Prova un file MP3, WAV, M4A o WebM.',
          'Unable to decode this audio file. Try an MP3, WAV, M4A, or WebM file.',
        ),
      );
    } finally {
      setLoadingWaveform(false);
    }
  };

  const stopRecording = useCallback((cancel = false) => {
    cancelRecordingRef.current = cancel;
    const rec = mediaRecorderRef.current;
    if (rec && rec.state !== 'inactive') {
      try {
        rec.stop();
      } catch {
        stopMicResources();
      }
    } else {
      stopMicResources();
    }
  }, [stopMicResources]);

  // Immediately stop microphone capture if Sneaky Mode turns on
  useEffect(() => {
    if (sneakyMode && isRecording) {
      stopRecording(true);
    }
  }, [sneakyMode, isRecording, stopRecording]);

  const startRecording = async () => {
    if (!hasMicSupport || isRecording || processingRecording) return;

    if (audioRef.current) {
      audioRef.current.pause();
      setIsPreviewPlaying(false);
    }
    clearLocalAudio();
    setVideoInfo(null);
    setLoadError('');
    setExtractError('');
    cancelRecordingRef.current = false;
    recordedChunksRef.current = [];

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      mediaStreamRef.current = stream;

      const mimeType = pickSupportedRecorderMimeType();
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;

      // Setup live mic visualizer via Web Audio AnalyserNode
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        const ctx = new AudioCtx();
        recordAudioCtxRef.current = ctx;
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 64;
        source.connect(analyser);

        const data = new Uint8Array(analyser.frequencyBinCount);
        const pumpLevels = () => {
          analyser.getByteFrequencyData(data);
          const nextBars: number[] = [];
          for (let i = 0; i < 24; i++) {
            const idx = Math.min(data.length - 1, Math.floor((i / 24) * data.length));
            const norm = data[idx] / 255;
            nextBars.push(Math.max(0.1, Math.min(1, norm * 1.25)));
          }
          setMicLevels(nextBars);
          recordRafRef.current = requestAnimationFrame(pumpLevels);
        };
        recordRafRef.current = requestAnimationFrame(pumpLevels);
      } catch {
        // Visualizer optional
      }

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          recordedChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = async () => {
        stopMicResources();
        mediaRecorderRef.current = null;
        if (cancelRecordingRef.current) {
          recordedChunksRef.current = [];
          return;
        }

        const chunks = recordedChunksRef.current;
        recordedChunksRef.current = [];
        if (chunks.length === 0) {
          setLoadError(tr('Nessun audio catturato dal microfono.', 'No audio captured from microphone.'));
          return;
        }

        setProcessingRecording(true);
        try {
          const rawBlob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
          const decoded = await decodeBlobToAudioBuffer(rawBlob);
          if (decoded.duration < VALIDATION_LIMITS.MIN_CLIP_DURATION_SEC) {
            setLoadError(
              tr(
                'La registrazione è troppo breve (almeno 0.2 secondi).',
                'Recording is too short (at least 0.2 seconds).',
              ),
            );
            return;
          }
          const wavBlob = encodeAudioBufferToWavBlob(decoded);
          const now = new Date();
          const hh = String(now.getHours()).padStart(2, '0');
          const mm = String(now.getMinutes()).padStart(2, '0');
          loadDecodedBufferIntoEditor(
            decoded,
            wavBlob,
            `${tr('Registrazione', 'Recording')} ${hh}:${mm}`,
            true,
          );
          setIcon('mic');
        } catch {
          setLoadError(
            tr(
              'Impossibile elaborare la registrazione dal microfono. Riprova.',
              'Unable to process microphone recording. Please try again.',
            ),
          );
        } finally {
          setProcessingRecording(false);
        }
      };

      recorder.start(200);
      setIsRecording(true);
      setRecordingElapsedSec(0);
      const startedMs = Date.now();
      recordTimerRef.current = window.setInterval(() => {
        const elapsed = (Date.now() - startedMs) / 1000;
        setRecordingElapsedSec(elapsed);
        if (elapsed >= MAX_RECORD_SEC) {
          stopRecording(false);
        }
      }, 100);
    } catch (err) {
      stopMicResources();
      const name = err instanceof DOMException ? err.name : '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setLoadError(
          tr(
            'Permesso microfono negato. Consenti l’accesso al microfono nelle impostazioni del browser.',
            'Microphone permission denied. Allow microphone access in your browser settings.',
          ),
        );
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        setLoadError(tr('Nessun microfono rilevato su questo dispositivo.', 'No microphone detected on this device.'));
      } else if (name === 'NotReadableError' || name === 'TrackStartError') {
        setLoadError(tr('Il microfono è occupato da un’altra applicazione.', 'Microphone is in use by another app.'));
      } else {
        setLoadError(tr('Impossibile accedere al microfono del dispositivo.', 'Unable to access device microphone.'));
      }
    }
  };

  const fetchWaveformWindow = async (videoId: string, wStart: number, wEnd: number) => {
    setLoadingWaveform(true);
    setWaveformError(false);
    try {
      if (isDesktopApp()) {
        const peaks = await desktopWaveform(videoId, wStart, wEnd, 120);
        if (peaks.length > 0) {
          setWaveformPeaks(peaks);
        } else {
          setWaveformError(true);
        }
        return;
      }
      const res = await fetch(
        `/api/youtube/waveform/${encodeURIComponent(videoId)}?start=${wStart.toFixed(1)}&end=${wEnd.toFixed(1)}&bars=120`,
      );
      if (!res.ok) {
        setWaveformError(true);
        return;
      }
      const data = (await res.json()) as { peaks?: number[] };
      if (Array.isArray(data.peaks) && data.peaks.length > 0) {
        setWaveformPeaks(data.peaks);
      } else {
        setWaveformError(true);
      }
    } catch {
      setWaveformError(true);
    } finally {
      setLoadingWaveform(false);
    }
  };

  const handleLoadVideo = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const cleaned = urlInput.trim();
    if (!cleaned) {
      setLoadError(tr('Incolla un link YouTube per iniziare.', 'Paste a YouTube link to get started.'));
      return;
    }

    if (audioRef.current) {
      audioRef.current.pause();
      setIsPreviewPlaying(false);
    }
    clearLocalAudio();

    setLoadingInfo(true);
    setLoadError('');
    setExtractError('');
    setThumbFailed(false);

    try {
      let data: YouTubeVideoInfo;
      if (isDesktopApp()) {
        const desktopInfo = await desktopYouTubeInfo(cleaned);
        setDesktopStreamUrl(await desktopPreviewUrl(desktopInfo.localAudioPath));
        data = desktopInfo;
      } else {
        const res = await fetch('/api/youtube/info', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: cleaned }),
        });
        const json = (await res.json()) as YouTubeVideoInfo & { error?: string };
        if (!res.ok) {
          throw new Error(json.error || tr('Impossibile caricare questo video YouTube.', 'Unable to load this YouTube video.'));
        }
        data = json;
      }

      setVideoInfo(data);
      setLabel(data.title.slice(0, VALIDATION_LIMITS.LABEL_MAX));

      if (data.hasAudioStream && data.durationSec > 0) {
        const initialWinEnd = Math.min(data.durationSec, 240);
        setWindowStart(0);
        setWindowEnd(initialWinEnd);
        const defaultEnd = Math.min(data.durationSec, 5);
        setStartSec(0);
        setEndSec(Number(Math.max(0.5, defaultEnd).toFixed(1)));
        setPlayheadSec(0);
        setWaveformPeaks(Array.from({ length: 120 }, () => 0.25));
        void fetchWaveformWindow(data.videoId, 0, initialWinEnd);
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : tr('Errore nel caricamento del video.', 'Error loading video.'));
    } finally {
      setLoadingInfo(false);
    }
  };

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 20 * 1024 * 1024) {
      setLoadError(tr('Il file supera i 20 MB massimi supportati.', 'File exceeds the 20 MB maximum size.'));
      return;
    }
    setVideoInfo(null);
    const cleanTitle = file.name.replace(/\.[^/.]+$/, '').slice(0, VALIDATION_LIMITS.LABEL_MAX);
    await loadLocalBlobIntoEditor(file, cleanTitle);
  };

  const isLocalSource = sourceTab === 'file' || sourceTab === 'record';
  const activeStreamUrl = isLocalSource
    ? localAudioUrl
    : videoInfo && videoInfo.hasAudioStream
      ? isDesktopApp()
        ? desktopStreamUrl
        : `/api/youtube/stream/${encodeURIComponent(videoInfo.videoId)}`
      : '';
  const activeTotalDuration = isLocalSource
    ? localDurationSec
    : videoInfo
      ? videoInfo.durationSec
      : 0;
  const editorReady = Boolean(activeStreamUrl && activeTotalDuration > 0);

  const handleJumpWindow = (newStart: number) => {
    if (!videoInfo) return;
    const clampedStart = Math.max(0, Math.min(videoInfo.durationSec - 10, newStart));
    const newEnd = Math.min(videoInfo.durationSec, clampedStart + 240);
    setWindowStart(clampedStart);
    setWindowEnd(newEnd);

    const newSelStart = clampedStart;
    const newSelEnd = Math.min(newEnd, newSelStart + Math.min(10, Math.max(1, endSec - startSec)));
    setStartSec(Number(newSelStart.toFixed(1)));
    setEndSec(Number(newSelEnd.toFixed(1)));
    setPlayheadSec(newSelStart);

    if (audioRef.current) {
      audioRef.current.pause();
      setIsPreviewPlaying(false);
    }
    void fetchWaveformWindow(videoInfo.videoId, clampedStart, newEnd);
  };

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    let rafId = 0;
    const syncPlayhead = () => {
      if (!audio.paused) {
        const cur = audio.currentTime;
        setPlayheadSec(cur);
        if (cur >= endSec) {
          if (previewLoop) {
            audio.currentTime = startSec;
            setPlayheadSec(startSec);
          } else {
            audio.pause();
            audio.currentTime = startSec;
            setIsPreviewPlaying(false);
            setPlayheadSec(startSec);
            return;
          }
        }
        rafId = requestAnimationFrame(syncPlayhead);
      }
    };

    const onPlay = () => {
      setIsPreviewPlaying(true);
      rafId = requestAnimationFrame(syncPlayhead);
    };
    const onPause = () => {
      setIsPreviewPlaying(false);
      cancelAnimationFrame(rafId);
    };
    const onEnded = () => {
      setIsPreviewPlaying(false);
      cancelAnimationFrame(rafId);
    };

    audio.addEventListener('play', onPlay);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('ended', onEnded);

    return () => {
      cancelAnimationFrame(rafId);
      audio.removeEventListener('play', onPlay);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('ended', onEnded);
    };
  }, [startSec, endSec, previewLoop, activeStreamUrl]);

  const seekAudioTo = useCallback((timeSec: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.readyState >= 1) {
      try {
        audio.currentTime = timeSec;
        pendingSeekRef.current = null;
        return;
      } catch {
        // Fallback to pending seek when metadata is not ready yet
      }
    }
    pendingSeekRef.current = timeSec;
  }, []);

  const togglePreview = async () => {
    const audio = audioRef.current;
    if (!audio || !editorReady) return;

    if (isPreviewPlaying) {
      audio.pause();
      return;
    }

    try {
      if (audio.currentTime < startSec || audio.currentTime >= endSec - 0.05) {
        seekAudioTo(startSec);
        setPlayheadSec(startSec);
      }
      await audio.play();
    } catch {
      setLoadError(
        tr('Riproduzione anteprima non riuscita. Riprova tra un istante.', 'Preview playback failed. Try again in a moment.'),
      );
    }
  };

  const pointerToTimeSec = useCallback((clientX: number): number => {
    const rect = waveformTrackRef.current?.getBoundingClientRect();
    const { windowStart: wStart, windowEnd: wEnd } = liveBoundsRef.current;
    if (!rect || rect.width <= 0) return wStart;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return wStart + ratio * (wEnd - wStart);
  }, []);

  const applyDragAtClientX = useCallback(
    (clientX: number) => {
      const session = dragSessionRef.current;
      if (!session) return;
      const { windowStart: wStart, windowEnd: wEnd, startSec: sSec, endSec: eSec } =
        liveBoundsRef.current;
      const t = Number(pointerToTimeSec(clientX).toFixed(1));

      if (session.mode === 'start') {
        const minStart = Math.max(wStart, eSec - VALIDATION_LIMITS.MAX_CLIP_DURATION_SEC);
        const maxStart = eSec - VALIDATION_LIMITS.MIN_CLIP_DURATION_SEC;
        const next = Number(Math.max(minStart, Math.min(maxStart, t)).toFixed(1));
        setStartSec(next);
        setPlayheadSec(next);
        seekAudioTo(next);
      } else if (session.mode === 'end') {
        const minEnd = sSec + VALIDATION_LIMITS.MIN_CLIP_DURATION_SEC;
        const maxEnd = Math.min(wEnd, sSec + VALIDATION_LIMITS.MAX_CLIP_DURATION_SEC);
        const next = Number(Math.max(minEnd, Math.min(maxEnd, t)).toFixed(1));
        setEndSec(next);
      } else if (session.mode === 'move') {
        const dur = Math.max(VALIDATION_LIMITS.MIN_CLIP_DURATION_SEC, session.clipDurSec);
        const maxStart = Math.max(wStart, wEnd - dur);
        const nextStart = Number(
          Math.max(wStart, Math.min(maxStart, t - session.anchorOffsetSec)).toFixed(1),
        );
        const nextEnd = Number(Math.min(wEnd, nextStart + dur).toFixed(1));
        setStartSec(nextStart);
        setEndSec(nextEnd);
        setPlayheadSec(nextStart);
        seekAudioTo(nextStart);
      } else if (session.mode === 'scrub') {
        const clamped = Number(Math.max(sSec, Math.min(eSec, t)).toFixed(1));
        setPlayheadSec(clamped);
        seekAudioTo(clamped);
      }
    },
    [pointerToTimeSec, seekAudioTo],
  );

  const endDrag = useCallback((pointerId?: number) => {
    const session = dragSessionRef.current;
    if (!session) return;
    if (typeof pointerId === 'number' && session.pointerId !== pointerId) return;
    dragSessionRef.current = null;
    setDraggingHandle(null);
    if (waveformTrackRef.current && typeof pointerId === 'number') {
      try {
        if (waveformTrackRef.current.hasPointerCapture(pointerId)) {
          waveformTrackRef.current.releasePointerCapture(pointerId);
        }
      } catch {
        // ignore
      }
    }
  }, []);

  const beginDrag = useCallback(
    (
      e: React.PointerEvent,
      mode: 'start' | 'end' | 'move' | 'scrub',
      overrideAnchorOffsetSec?: number,
    ) => {
      e.preventDefault();
      const { startSec: sSec, endSec: eSec } = liveBoundsRef.current;
      const t = pointerToTimeSec(e.clientX);
      const clipDurSec = Math.max(VALIDATION_LIMITS.MIN_CLIP_DURATION_SEC, eSec - sSec);
      dragSessionRef.current = {
        mode,
        pointerId: e.pointerId,
        anchorOffsetSec:
          typeof overrideAnchorOffsetSec === 'number' ? overrideAnchorOffsetSec : t - sSec,
        clipDurSec,
      };
      setDraggingHandle(mode);
      try {
        waveformTrackRef.current?.setPointerCapture(e.pointerId);
      } catch {
        // Fallback window listeners remain active
      }
    },
    [pointerToTimeSec],
  );

  useEffect(() => {
    if (!draggingHandle) return;
    const onMove = (e: PointerEvent) => {
      if (dragSessionRef.current && e.pointerId !== dragSessionRef.current.pointerId) return;
      applyDragAtClientX(e.clientX);
    };
    const onUp = (e: PointerEvent) => endDrag(e.pointerId);
    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [draggingHandle, applyDragAtClientX, endDrag]);

  const adjustStart = (delta: number) => {
    const next = startSec + delta;
    const minStart = Math.max(windowStart, endSec - VALIDATION_LIMITS.MAX_CLIP_DURATION_SEC);
    const maxStart = endSec - VALIDATION_LIMITS.MIN_CLIP_DURATION_SEC;
    const clamped = Number(Math.max(minStart, Math.min(maxStart, next)).toFixed(1));
    setStartSec(clamped);
    setPlayheadSec(clamped);
    seekAudioTo(clamped);
  };

  const adjustEnd = (delta: number) => {
    const next = endSec + delta;
    const minEnd = startSec + VALIDATION_LIMITS.MIN_CLIP_DURATION_SEC;
    const maxEnd = Math.min(windowEnd, startSec + VALIDATION_LIMITS.MAX_CLIP_DURATION_SEC);
    const clamped = Number(Math.max(minEnd, Math.min(maxEnd, next)).toFixed(1));
    setEndSec(clamped);
  };

  const selectedDuration = Math.max(0, Number((endSec - startSec).toFixed(1)));
  const windowSpan = Math.max(0.2, windowEnd - windowStart);
  const startPct = Math.max(0, Math.min(100, ((startSec - windowStart) / windowSpan) * 100));
  const endPct = Math.max(startPct, Math.min(100, ((endSec - windowStart) / windowSpan) * 100));
  const playheadPct = Math.max(0, Math.min(100, ((playheadSec - windowStart) / windowSpan) * 100));

  const estimatedKb = useMemo(() => {
    const kbps = selectedDuration <= 20 ? 96 : selectedDuration <= 35 ? 64 : 48;
    return Math.max(4, Math.round((selectedDuration * kbps) / 8));
  }, [selectedDuration]);

  const handleExtract = async (downloadOnly: boolean) => {
    if (!editorReady) return;
    setExtractError('');

    let authOverride: { uid: string; defaultBoardId: string } | null = null;
    if (!downloadOnly && !isSignedIn) {
      authOverride = await onRequireSignIn();
      if (!authOverride) return;
    }

    if (!downloadOnly && !label.trim()) {
      setExtractError(tr('Inserisci un nome per il bottone della soundboard.', 'Enter a name for the soundboard pad.'));
      return;
    }

    setExtracting(true);
    if (audioRef.current) {
      audioRef.current.pause();
      setIsPreviewPlaying(false);
    }

    try {
      let data: ExtractedAudioResult & { error?: string };

      if (isDesktopApp() && isLocalSource && localAudioBlob) {
        data = await desktopClipFromBlob({
          blob: localAudioBlob,
          startSec,
          endSec,
          fadeIn,
          fadeOut,
          title: localTitle || label.trim(),
        });
      } else if (isDesktopApp() && videoInfo) {
        data = await desktopExtract({ videoId: videoInfo.videoId, startSec, endSec, fadeIn, fadeOut });
      } else if (isLocalSource && localAudioBlob) {
        const rawBuf = await localAudioBlob.arrayBuffer();
        const audioBase64 = arrayBufferToBase64(rawBuf);
        const res = await fetch('/api/audio/trim', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            audioBase64,
            startSec,
            endSec,
            fadeIn,
            fadeOut,
            title: localTitle || label.trim(),
            videoId: '',
          }),
        });
        data = (await res.json()) as ExtractedAudioResult & { error?: string };
        if (!res.ok) {
          throw new Error(data.error || tr('Taglio audio non riuscito.', 'Audio trim failed.'));
        }
      } else if (videoInfo) {
        const res = await fetch('/api/youtube/extract', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            videoId: videoInfo.videoId,
            startSec,
            endSec,
            fadeIn,
            fadeOut,
          }),
        });
        data = (await res.json()) as ExtractedAudioResult & { error?: string };
        if (!res.ok) {
          throw new Error(data.error || tr('Estrazione fallita.', 'Extraction failed.'));
        }
      } else {
        throw new Error(tr('Nessuna sorgente audio caricata.', 'No audio source loaded.'));
      }

      const audioBytes = base64ToUint8Array(data.audioBase64);

      if (downloadOnly) {
        const safeName = (label.trim() || data.title || 'clip')
          .replace(/[^a-zA-Z0-9_\- ]+/g, '')
          .trim()
          .slice(0, 48);
        triggerFileDownload(audioBytes, data.mimeType, `${safeName || 'clip'}.mp3`);
      } else {
        const targetBoard = boardId || boards[0]?.id || authOverride?.defaultBoardId;
        if (!targetBoard) {
          throw new Error(tr('Nessuna soundboard disponibile.', 'No soundboard available.'));
        }
        await onSaveExtractedPad({
          uidOverride: authOverride?.uid,
          boardId: targetBoard,
          label: label.trim().slice(0, VALIDATION_LIMITS.LABEL_MAX),
          color,
          icon,
          emoji: emoji.trim().slice(0, VALIDATION_LIMITS.PAD_EMOJI_MAX) || undefined,
          imageDataUrl: imageDataUrl || undefined,
          hotkey: hotkey.trim().slice(0, VALIDATION_LIMITS.HOTKEY_MAX),
          volume,
          playbackMode,
          loop: loopPad,
          sourceType: sourceTab === 'youtube' ? 'youtube' : 'upload',
          category: category || undefined,
          tags: normalizeTags(tagsInput),
          extracted: data,
          audioBytes,
        });
        onClose();
      }
    } catch (err) {
      setExtractError(err instanceof Error ? err.message : tr('Errore durante l’esportazione.', 'Error during export.'));
    } finally {
      setExtracting(false);
    }
  };

  const windowSegments = useMemo(() => {
    if (sourceTab !== 'youtube' || !videoInfo || videoInfo.durationSec <= 240) return [];
    const segs: { start: number; end: number; label: string }[] = [];
    for (let s = 0; s < videoInfo.durationSec; s += 240) {
      const e = Math.min(videoInfo.durationSec, s + 240);
      segs.push({
        start: s,
        end: e,
        label: `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}–${Math.floor(e / 60)}:${String(Math.floor(e % 60)).padStart(2, '0')}`,
      });
    }
    return segs;
  }, [videoInfo, sourceTab]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-black/80 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="yt-clipper-title"
    >
      <div className="w-full max-w-4xl bg-[#12151E] border border-[#262B38] rounded-2xl overflow-hidden shadow-2xl flex flex-col max-h-[92vh]">
        {/* Modal Header */}
        <div className="flex items-center justify-between px-5 sm:px-6 py-4 border-b border-[#222734] shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <span className="w-9 h-9 rounded-lg bg-amber-500/15 border border-amber-500/30 text-amber-400 inline-flex items-center justify-center shrink-0">
              <Scissors className="w-4 h-4" />
            </span>
            <div className="min-w-0">
              <h2 id="yt-clipper-title" className="font-display text-lg font-semibold text-zinc-100 truncate">
                {t('Estrai Audio e Crea Bottone', 'Clip Audio & Create Pad')}
              </h2>
              <p className="text-xs text-zinc-400 truncate">
                {t(
                  'Estrai da YouTube, registra dal microfono o carica un file audio e crea il tuo bottone',
                  'Clip from YouTube, record from your mic, or upload an audio file to create your pad',
                )}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('Chiudi estrattore', 'Close clipper')}
            className="min-w-[40px] min-h-[40px] inline-flex items-center justify-center rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-[#1C202B] transition-colors cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="p-5 sm:p-6 space-y-5 overflow-y-auto">
          {/* Source Mode Switcher */}
          <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-[#0B0D11] border border-[#222734]">
            <button
              type="button"
              onClick={() => {
                if (isRecording) stopRecording(true);
                clearLocalAudio();
                setSourceTab('youtube');
                setLoadError('');
              }}
              className={`h-9 px-3.5 rounded-lg text-xs font-medium inline-flex items-center gap-2 cursor-pointer transition-colors whitespace-nowrap ${
                sourceTab === 'youtube'
                  ? 'bg-[#1A1F2B] text-zinc-100'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Youtube className="w-3.5 h-3.5 text-amber-400" />
              {t('Da Link YouTube', 'From YouTube Link')}
            </button>
            <button
              type="button"
              onClick={() => {
                if (isRecording) stopRecording(true);
                if (sourceTab !== 'record') {
                  clearLocalAudio();
                  setVideoInfo(null);
                }
                setSourceTab('record');
                setLoadError('');
              }}
              className={`h-9 px-3.5 rounded-lg text-xs font-medium inline-flex items-center gap-2 cursor-pointer transition-colors whitespace-nowrap ${
                sourceTab === 'record'
                  ? 'bg-[#1A1F2B] text-zinc-100'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Mic className="w-3.5 h-3.5 text-rose-400" />
              {t('Registra Microfono', 'Record Mic')}
            </button>
            <button
              type="button"
              onClick={() => {
                if (isRecording) stopRecording(true);
                if (sourceTab !== 'file') {
                  clearLocalAudio();
                  setVideoInfo(null);
                }
                setSourceTab('file');
                setLoadError('');
              }}
              className={`h-9 px-3.5 rounded-lg text-xs font-medium inline-flex items-center gap-2 cursor-pointer transition-colors whitespace-nowrap ${
                sourceTab === 'file'
                  ? 'bg-[#1A1F2B] text-zinc-100'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <FileAudio className="w-3.5 h-3.5 text-emerald-400" />
              {t('Da File Audio / Video', 'From Audio / Video File')}
            </button>
          </div>

          {/* YouTube URL Form */}
          {sourceTab === 'youtube' && (
            <form onSubmit={handleLoadVideo} className="flex flex-col sm:flex-row gap-2.5">
              <div className="relative flex-1">
                <Youtube className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="url"
                  value={urlInput}
                  onChange={(e) => setUrlInput(e.target.value)}
                  placeholder={t(
                    'Incolla URL YouTube (es. https://www.youtube.com/watch?v=... o youtu.be/...)',
                    'Paste YouTube URL (e.g. https://www.youtube.com/watch?v=... or youtu.be/...)',
                  )}
                  className="w-full h-11 pl-10 pr-4 rounded-xl bg-[#0B0D11] border border-[#262B38] text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500"
                />
              </div>
              <button
                type="submit"
                disabled={loadingInfo}
                className="h-11 px-5 rounded-xl bg-amber-500 text-zinc-950 text-sm font-semibold hover:bg-amber-400 transition-colors inline-flex items-center justify-center gap-2 shrink-0 cursor-pointer disabled:opacity-60"
              >
                {loadingInfo ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    {toolsMessage || t('Estrazione traccia...', 'Loading track...')}
                  </>
                ) : (
                  t('Carica Traccia', 'Load Track')
                )}
              </button>
            </form>
          )}

          {/* Device Microphone Recorder */}
          {sourceTab === 'record' && (
            <div className="rounded-xl border border-dashed border-[#2A3040] bg-[#0D1017] p-6 space-y-4">
              {!hasMicSupport ? (
                <div className="text-center space-y-3 py-2">
                  <p className="text-sm font-medium text-zinc-200">
                    {t(
                      'Registrazione dal microfono non supportata in questo browser',
                      'Microphone recording is not supported in this browser',
                    )}
                  </p>
                  <p className="text-xs text-zinc-400 max-w-md mx-auto">
                    {t(
                      'Usa un browser moderno su smartphone o PC dotato di microfono, oppure carica direttamente un file audio registrato sul dispositivo.',
                      'Use a modern browser on a phone or PC with a microphone, or upload an audio file directly from your device.',
                    )}
                  </p>
                  <button
                    type="button"
                    onClick={() => setSourceTab('file')}
                    className="h-10 px-4 rounded-xl bg-[#1A1F2B] hover:bg-[#232938] border border-[#2E3546] text-xs font-semibold text-zinc-100 inline-flex items-center gap-2 cursor-pointer"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    {t('Carica File Audio', 'Upload Audio File')}
                  </button>
                </div>
              ) : isRecording ? (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 text-sm font-medium text-rose-300">
                      <span className="w-2.5 h-2.5 rounded-full bg-rose-500 animate-pulse" />
                      {t('Registrazione dal microfono in corso', 'Recording from microphone')}
                    </div>
                    <span className="font-mono-tabular text-sm font-semibold text-zinc-100">
                      {formatTimecode(recordingElapsedSec)} / {formatTimecode(MAX_RECORD_SEC)}
                    </span>
                  </div>

                  {/* Real-time Audio Level Meter */}
                  <div className="h-16 px-3 rounded-xl bg-[#090B0F] border border-[#222734] flex items-center gap-1">
                    {micLevels.map((lvl, idx) => (
                      <div
                        key={idx}
                        className="flex-1 rounded-sm bg-rose-500/80 transition-[height] duration-75"
                        style={{ height: `${Math.round(lvl * 88)}%` }}
                      />
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center justify-center gap-3">
                    <button
                      type="button"
                      onClick={() => stopRecording(false)}
                      className="h-11 px-5 rounded-xl bg-rose-500 hover:bg-rose-400 text-white text-sm font-semibold inline-flex items-center gap-2 cursor-pointer transition-colors"
                    >
                      <Square className="w-4 h-4 fill-current" />
                      {t('Ferma e modifica audio', 'Stop & edit audio')}
                    </button>
                    <button
                      type="button"
                      onClick={() => stopRecording(true)}
                      className="h-11 px-4 rounded-xl border border-[#282E3F] bg-[#141822] hover:bg-[#1C2230] text-xs font-medium text-zinc-300 cursor-pointer"
                    >
                      {t('Annulla', 'Cancel')}
                    </button>
                  </div>
                </div>
              ) : processingRecording ? (
                <div className="py-6 text-center space-y-2">
                  <Loader2 className="w-6 h-6 animate-spin text-amber-400 mx-auto" />
                  <p className="text-xs text-zinc-300">
                    {t(
                      'Elaborazione registrazione nell’editor audio...',
                      'Loading recording into audio editor...',
                    )}
                  </p>
                </div>
              ) : (
                <div className="text-center space-y-3">
                  <div className="w-11 h-11 rounded-xl bg-[#1A1419] border border-rose-500/30 text-rose-400 inline-flex items-center justify-center">
                    <Mic className="w-5 h-5" />
                  </div>
                  <div className="space-y-1">
                    <p className="text-sm font-medium text-zinc-100">
                      {editorReady && localTitle
                        ? t(
                            `${localTitle} caricata nell’editor qui sotto`,
                            `${localTitle} loaded in the editor below`,
                          )
                        : t(
                            'Registra direttamente dal microfono del tuo dispositivo',
                            'Record directly from your device microphone',
                          )}
                    </p>
                    <p className="text-xs text-zinc-400 max-w-md mx-auto leading-relaxed">
                      {t(
                        'Al termine della registrazione la traccia si aprirà automaticamente nell’editor per ritagliare i secondi desiderati, applicare dissolvenze e creare il bottone.',
                        'When you stop recording, the track opens automatically in the editor so you can trim it, add fades, and create your pad.',
                      )}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                    <button
                      type="button"
                      onClick={() => void startRecording()}
                      className="h-11 px-5 rounded-xl bg-rose-500 hover:bg-rose-400 text-white text-sm font-semibold inline-flex items-center gap-2 cursor-pointer transition-colors"
                    >
                      {editorReady ? (
                        <>
                          <RotateCcw className="w-4 h-4" />
                          {t('Registra di nuovo', 'Record again')}
                        </>
                      ) : (
                        <>
                          <Mic className="w-4 h-4" />
                          {t('Inizia Registrazione', 'Start Recording')}
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Local File Picker */}
          {sourceTab === 'file' && (
            <div className="rounded-xl border border-dashed border-[#2A3040] bg-[#0D1017] p-6 text-center space-y-3">
              <input
                ref={fileInputRef}
                type="file"
                accept="audio/*,video/mp4,video/webm"
                onChange={handleFileSelected}
                className="hidden"
              />
              <div className="w-10 h-10 rounded-lg bg-[#171B26] border border-[#262B38] text-emerald-400 inline-flex items-center justify-center">
                <Upload className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <p className="text-sm font-medium text-zinc-100">
                  {localTitle || t('Seleziona un file MP3, WAV, M4A, OGG o MP4', 'Choose an MP3, WAV, M4A, OGG, or MP4 file')}
                </p>
                <p className="text-xs text-zinc-400">
                  {t(
                    'Ritaglia l’intervallo esatto fino a 45 secondi e salvalo sulla tua soundboard',
                    'Trim the exact range up to 45 seconds and save it to your soundboard',
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="h-10 px-4 rounded-xl bg-[#1A1F2B] hover:bg-[#232938] border border-[#2E3546] text-xs font-semibold text-zinc-100 inline-flex items-center gap-2 cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                {t('Scegli file dal dispositivo', 'Choose file from device')}
              </button>
            </div>
          )}

          {loadError && (
            <div className="px-4 py-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-sm">
              {loadError}
            </div>
          )}

          {sourceTab === 'youtube' && !videoInfo && !loadingInfo && (
            <div className="rounded-xl border border-dashed border-[#262B38] bg-[#0D1017] p-8 text-center space-y-2">
              <p className="text-sm font-medium text-zinc-200">
                {t(
                  'Incolla il link di un video YouTube o YouTube Shorts qui sopra',
                  'Paste a YouTube or YouTube Shorts link above',
                )}
              </p>
              <p className="text-xs text-zinc-400 max-w-md mx-auto leading-relaxed">
                {t(
                  'Potrai ascoltare la traccia audio, ritagliare con precisione al decimo di secondo il punto di inizio e fine (fino a 45s) e assegnarlo a un bottone personalizzato.',
                  'Preview the audio track, trim the exact start and end down to 0.1s (up to 45s), and assign it to a custom pad.',
                )}
              </p>
            </div>
          )}

          {/* Video Metadata Bar */}
          {videoInfo && sourceTab === 'youtube' && (
            <div className="space-y-3">
              <div className="flex items-center gap-4 p-3.5 rounded-xl bg-[#0D1017] border border-[#222734]">
                <div className="w-20 h-12 rounded-lg overflow-hidden bg-[#181C26] shrink-0 flex items-center justify-center">
                  {!thumbFailed ? (
                    <img
                      src={videoInfo.thumbnailUrl}
                      alt={videoInfo.title}
                      referrerPolicy="no-referrer"
                      onError={() => setThumbFailed(true)}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <Youtube className="w-5 h-5 text-zinc-500" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <h3 className="font-display text-sm font-semibold text-zinc-100 truncate">
                    {videoInfo.title}
                  </h3>
                  <p className="text-xs text-zinc-400 mt-0.5 font-mono-tabular truncate">
                    {videoInfo.author}
                    {videoInfo.durationSec > 0
                      ? ` · ${t('Durata totale', 'Total length')} ${formatTimecode(videoInfo.durationSec)}`
                      : ''}
                  </p>
                </div>
              </div>

              {(videoInfo.botBlocked || !videoInfo.hasAudioStream) && (
                <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 space-y-3">
                  <div className="space-y-1">
                    <p className="text-sm font-semibold text-amber-200">
                      {t(
                        'Questo video richiede una verifica anti-bot nel browser',
                        'This video requires a browser anti-bot check',
                      )}
                    </p>
                    <p className="text-xs text-zinc-300 leading-relaxed">
                      {t(
                        'YouTube e i servizi esterni bloccano il prelievo automatico dal server per questo link (captcha Cloudflare). Puoi scaricare velocemente l’MP3 sul tuo dispositivo tramite Notube e caricarlo subito nell’editor qui sotto.',
                        'YouTube and external services are blocking automated server fetching for this link. You can quickly download the MP3 on your device via Notube and load it straight into the editor below.',
                      )}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={async () => {
                        const ytUrl = `https://www.youtube.com/watch?v=${videoInfo.videoId}`;
                        try {
                          await navigator.clipboard.writeText(ytUrl);
                          setCopiedLink(true);
                          window.setTimeout(() => setCopiedLink(false), 2000);
                        } catch {
                          // ignore clipboard error
                        }
                      }}
                      className="h-9 px-3.5 rounded-lg border border-[#2D3446] bg-[#141822] hover:bg-[#1C2230] text-xs font-medium text-zinc-100 inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      {copiedLink ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-400" />
                          {t('Link copiato', 'Link copied')}
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5 text-zinc-400" />
                          {t('Copia link video', 'Copy video link')}
                        </>
                      )}
                    </button>
                    <a
                      href={isEn ? 'https://notube.lol/en/youtube-app-284' : 'https://notube.lol/it/youtube-app-284'}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="h-9 px-3.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      {t('Scarica MP3 su Notube', 'Download MP3 on Notube')}
                    </a>
                    <button
                      type="button"
                      onClick={() => {
                        setSourceTab('file');
                        setLoadError('');
                        window.setTimeout(() => fileInputRef.current?.click(), 50);
                      }}
                      className="h-9 px-3.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 hover:bg-emerald-500/25 text-xs font-semibold text-emerald-200 inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      {t('Carica File Audio', 'Upload Audio File')}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSourceTab('record');
                        setLoadError('');
                      }}
                      className="h-9 px-3.5 rounded-lg border border-[#2D3446] bg-[#141822] hover:bg-[#1C2230] text-xs font-medium text-zinc-200 inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Mic className="w-3.5 h-3.5 text-rose-400" />
                      {t('Registra Microfono', 'Record Mic')}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Waveform Editor */}
          {editorReady && (
            <>
              <audio
                ref={audioRef}
                src={activeStreamUrl}
                preload="auto"
                onLoadedMetadata={() => {
                  const audio = audioRef.current;
                  if (!audio) return;
                  const target = pendingSeekRef.current ?? startSec;
                  try {
                    audio.currentTime = target;
                    pendingSeekRef.current = null;
                  } catch {
                    // ignore
                  }
                }}
              />

              {windowSegments.length > 1 && (
                <div className="space-y-1.5">
                  <span className="text-xs font-medium text-zinc-400">
                    {t(
                      'Video lungo — scegli la fascia di 4 minuti da visualizzare nella forma d’onda:',
                      'Long video — pick the 4-minute segment to view in the waveform:',
                    )}
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {windowSegments.map((seg) => {
                      const active = Math.abs(windowStart - seg.start) < 1;
                      return (
                        <button
                          key={seg.start}
                          type="button"
                          onClick={() => handleJumpWindow(seg.start)}
                          className={`px-2.5 py-1.5 rounded-lg font-mono-tabular text-xs border cursor-pointer transition-colors ${
                            active
                              ? 'border-amber-500 bg-amber-500/15 text-amber-300'
                              : 'border-[#262B38] bg-[#0B0D11] text-zinc-400 hover:text-zinc-200'
                          }`}
                        >
                          {seg.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="space-y-3 p-4 rounded-xl bg-[#0D1017] border border-[#222734]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={togglePreview}
                      className="h-10 px-4 rounded-lg bg-zinc-100 text-zinc-950 hover:bg-white text-xs font-semibold inline-flex items-center gap-2 cursor-pointer transition-colors"
                    >
                      {isPreviewPlaying ? (
                        <>
                          <Pause className="w-3.5 h-3.5 fill-current" />
                          {t('Pausa', 'Pause')}
                        </>
                      ) : (
                        <>
                          <Play className="w-3.5 h-3.5 fill-current" />
                          {t('Ascolta selezione', 'Preview selection')}
                        </>
                      )}
                    </button>

                    <label className="inline-flex items-center gap-2 text-xs text-zinc-300 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={previewLoop}
                        onChange={(e) => setPreviewLoop(e.target.checked)}
                        className="w-4 h-4 rounded accent-amber-500"
                      />
                      {t('Ripeti selezione', 'Loop selection')}
                    </label>
                  </div>

                  <div className="flex items-center gap-2 font-mono-tabular text-xs text-zinc-300">
                    <span className="text-amber-400 font-semibold">
                      {selectedDuration.toFixed(1)}s {t('selezionati', 'selected')}
                    </span>
                    <span className="text-zinc-600" aria-hidden="true">·</span>
                    <span className="text-zinc-400">~{estimatedKb} KB MP3</span>
                  </div>
                </div>

                {/* Responsive SVG Waveform Track with Touch + Mouse Pointer Capture */}
                <div
                  ref={waveformTrackRef}
                  onPointerDown={(e) => {
                    const rect = waveformTrackRef.current?.getBoundingClientRect();
                    if (!rect || rect.width <= 0) return;
                    const startX = rect.left + (startPct / 100) * rect.width;
                    const endX = rect.left + (endPct / 100) * rect.width;
                    const distStart = Math.abs(e.clientX - startX);
                    const distEnd = Math.abs(e.clientX - endX);
                    const grabRadiusPx = 18;

                    if (distStart <= grabRadiusPx && distStart <= distEnd) {
                      beginDrag(e, 'start');
                      return;
                    }
                    if (distEnd <= grabRadiusPx) {
                      beginDrag(e, 'end');
                      return;
                    }

                    const t = Number(pointerToTimeSec(e.clientX).toFixed(1));
                    if (t >= startSec && t <= endSec) {
                      setPlayheadSec(t);
                      seekAudioTo(t);
                      beginDrag(e, 'scrub');
                    } else {
                      const clipDur = Math.max(
                        VALIDATION_LIMITS.MIN_CLIP_DURATION_SEC,
                        endSec - startSec,
                      );
                      const maxStart = Math.max(windowStart, windowEnd - clipDur);
                      const nextStart = Number(
                        Math.max(windowStart, Math.min(maxStart, t - clipDur / 2)).toFixed(1),
                      );
                      const nextEnd = Number(Math.min(windowEnd, nextStart + clipDur).toFixed(1));
                      setStartSec(nextStart);
                      setEndSec(nextEnd);
                      setPlayheadSec(nextStart);
                      seekAudioTo(nextStart);
                      beginDrag(e, 'move', t - nextStart);
                    }
                  }}
                  onPointerMove={(e) => {
                    if (dragSessionRef.current && e.pointerId === dragSessionRef.current.pointerId) {
                      applyDragAtClientX(e.clientX);
                    }
                  }}
                  onPointerUp={(e) => endDrag(e.pointerId)}
                  onPointerCancel={(e) => endDrag(e.pointerId)}
                  className="relative h-28 sm:h-32 rounded-xl bg-[#090B0F] border border-[#222734] overflow-hidden select-none touch-none cursor-crosshair"
                >
                  {loadingWaveform && (
                    <div className="absolute top-2 right-2.5 z-20 inline-flex items-center gap-1.5 text-[11px] text-zinc-400 bg-[#090B0F]/85 px-2 py-0.5 rounded">
                      <Loader2 className="w-3 h-3 animate-spin" />
                      {t('Analisi onda...', 'Analyzing waveform...')}
                    </div>
                  )}

                  {!loadingWaveform && waveformError && videoInfo && sourceTab === 'youtube' && (
                    <button
                      type="button"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        void fetchWaveformWindow(videoInfo.videoId, windowStart, windowEnd);
                      }}
                      className="absolute top-2 right-2.5 z-20 inline-flex items-center gap-1 text-[11px] text-amber-300 bg-[#141821] border border-amber-500/30 px-2 py-0.5 rounded hover:bg-[#1C2230] cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" />
                      {t('Ricarica onda', 'Reload waveform')}
                    </button>
                  )}

                  <svg
                    viewBox="0 0 1200 100"
                    preserveAspectRatio="none"
                    className="w-full h-full block pointer-events-none select-none"
                    aria-hidden="true"
                  >
                    {(waveformPeaks.length > 0 ? waveformPeaks : Array.from({ length: 120 }, () => 0.25)).map(
                      (amp, idx, arr) => {
                        const step = 1200 / Math.max(1, arr.length);
                        const barW = Math.max(2, step * 0.62);
                        const x = idx * step + (step - barW) / 2;
                        const barH = Math.max(8, Math.round(amp * 82));
                        const y = (100 - barH) / 2;
                        const barPosPct = ((idx + 0.5) / Math.max(1, arr.length)) * 100;
                        const inSelection = barPosPct >= startPct && barPosPct <= endPct;
                        return (
                          <rect
                            key={idx}
                            x={x}
                            y={y}
                            width={barW}
                            height={barH}
                            rx={1.5}
                            fill={inSelection ? '#FF6B2C' : '#3F4554'}
                            fillOpacity={inSelection ? 0.95 : 0.72}
                          />
                        );
                      },
                    )}
                  </svg>

                  {/* Dimmed areas outside selection */}
                  <div
                    className="pointer-events-none absolute inset-y-0 left-0 bg-black/55"
                    style={{ width: `${startPct}%` }}
                  />
                  <div
                    className="pointer-events-none absolute inset-y-0 right-0 bg-black/55"
                    style={{ width: `${Math.max(0, 100 - endPct)}%` }}
                  />

                  {/* Selection highlight box */}
                  <div
                    className="pointer-events-none absolute inset-y-0 border-y-2 border-amber-500/90 bg-amber-500/10"
                    style={{
                      left: `${startPct}%`,
                      width: `${Math.max(0.8, endPct - startPct)}%`,
                    }}
                  />

                  {/* Playhead cursor */}
                  <div
                    className="pointer-events-none absolute inset-y-0 w-[2px] bg-white shadow-[0_0_8px_rgba(255,255,255,0.9)] z-10"
                    style={{ left: `${playheadPct}%` }}
                  />

                  {/* Start Handle (wide touch target) */}
                  <button
                    type="button"
                    aria-label={t('Maniglia inizio selezione', 'Selection start handle')}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      beginDrag(e, 'start');
                    }}
                    className="absolute inset-y-0 w-9 -ml-[18px] z-20 flex items-center justify-center cursor-ew-resize touch-none group"
                    style={{ left: `${startPct}%` }}
                  >
                    <span className="w-1.5 h-16 rounded-full bg-amber-400 group-hover:bg-amber-300 shadow-[0_0_8px_rgba(0,0,0,0.65)] ring-1 ring-black/40" />
                  </button>

                  {/* End Handle (wide touch target) */}
                  <button
                    type="button"
                    aria-label={t('Maniglia fine selezione', 'Selection end handle')}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      beginDrag(e, 'end');
                    }}
                    className="absolute inset-y-0 w-9 -ml-[18px] z-20 flex items-center justify-center cursor-ew-resize touch-none group"
                    style={{ left: `${endPct}%` }}
                  >
                    <span className="w-1.5 h-16 rounded-full bg-amber-400 group-hover:bg-amber-300 shadow-[0_0_8px_rgba(0,0,0,0.65)] ring-1 ring-black/40" />
                  </button>
                </div>

                {/* Precision Time Controls */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
                  <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#131722] border border-[#232836]">
                    <span className="text-xs font-medium text-zinc-400">{t('Inizio', 'Start')}</span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => adjustStart(-1)}
                        className="h-8 px-2 rounded bg-[#0B0D11] border border-[#262B38] font-mono-tabular text-[11px] text-zinc-300 hover:text-white cursor-pointer"
                      >
                        -1s
                      </button>
                      <button
                        type="button"
                        onClick={() => adjustStart(-0.1)}
                        className="h-8 px-2 rounded bg-[#0B0D11] border border-[#262B38] font-mono-tabular text-[11px] text-zinc-300 hover:text-white cursor-pointer"
                      >
                        -0.1
                      </button>
                      <span className="font-mono-tabular text-xs font-semibold text-zinc-100 px-2 min-w-[68px] text-center">
                        {formatTimecode(startSec)}
                      </span>
                      <button
                        type="button"
                        onClick={() => adjustStart(0.1)}
                        className="h-8 px-2 rounded bg-[#0B0D11] border border-[#262B38] font-mono-tabular text-[11px] text-zinc-300 hover:text-white cursor-pointer"
                      >
                        +0.1
                      </button>
                      <button
                        type="button"
                        onClick={() => adjustStart(1)}
                        className="h-8 px-2 rounded bg-[#0B0D11] border border-[#262B38] font-mono-tabular text-[11px] text-zinc-300 hover:text-white cursor-pointer"
                      >
                        +1s
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#131722] border border-[#232836]">
                    <span className="text-xs font-medium text-zinc-400">{t('Fine', 'End')}</span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => adjustEnd(-1)}
                        className="h-8 px-2 rounded bg-[#0B0D11] border border-[#262B38] font-mono-tabular text-[11px] text-zinc-300 hover:text-white cursor-pointer"
                      >
                        -1s
                      </button>
                      <button
                        type="button"
                        onClick={() => adjustEnd(-0.1)}
                        className="h-8 px-2 rounded bg-[#0B0D11] border border-[#262B38] font-mono-tabular text-[11px] text-zinc-300 hover:text-white cursor-pointer"
                      >
                        -0.1
                      </button>
                      <span className="font-mono-tabular text-xs font-semibold text-zinc-100 px-2 min-w-[68px] text-center">
                        {formatTimecode(endSec)}
                      </span>
                      <button
                        type="button"
                        onClick={() => adjustEnd(0.1)}
                        className="h-8 px-2 rounded bg-[#0B0D11] border border-[#262B38] font-mono-tabular text-[11px] text-zinc-300 hover:text-white cursor-pointer"
                      >
                        +0.1
                      </button>
                      <button
                        type="button"
                        onClick={() => adjustEnd(1)}
                        className="h-8 px-2 rounded bg-[#0B0D11] border border-[#262B38] font-mono-tabular text-[11px] text-zinc-300 hover:text-white cursor-pointer"
                      >
                        +1s
                      </button>
                    </div>
                  </div>
                </div>

                {/* Fade options */}
                <div className="flex flex-wrap items-center gap-5 pt-1 text-xs text-zinc-300">
                  <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={fadeIn}
                      onChange={(e) => setFadeIn(e.target.checked)}
                      className="w-4 h-4 rounded accent-amber-500"
                    />
                    {t('Dissolvenza in entrata (60ms)', 'Fade in (60ms)')}
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={fadeOut}
                      onChange={(e) => setFadeOut(e.target.checked)}
                      className="w-4 h-4 rounded accent-amber-500"
                    />
                    {t('Dissolvenza in uscita (100ms)', 'Fade out (100ms)')}
                  </label>
                </div>
              </div>

              {/* Pad Customization */}
              <div className="space-y-4 p-4 rounded-xl bg-[#0D1017] border border-[#222734]">
                <h4 className="font-display text-sm font-semibold text-zinc-100">
                  {t('Assegna e personalizza il bottone', 'Assign & customize pad')}
                </h4>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label htmlFor="new-pad-label" className="block text-xs font-medium text-zinc-300">
                      {t('Nome del bottone', 'Pad name')}
                    </label>
                    <input
                      id="new-pad-label"
                      type="text"
                      maxLength={VALIDATION_LIMITS.LABEL_MAX}
                      value={label}
                      onChange={(e) => setLabel(e.target.value)}
                      placeholder={t('Es. Risata Epica', 'e.g. Epic Laugh')}
                      className="w-full h-10 px-3 rounded-lg bg-[#0B0D11] border border-[#262B38] text-sm text-zinc-100 focus:outline-none focus:border-amber-500"
                    />
                  </div>

                  {boards.length > 0 && (
                    <div className="space-y-1.5">
                      <label htmlFor="new-pad-board" className="block text-xs font-medium text-zinc-300">
                        {t('Soundboard di destinazione', 'Target soundboard')}
                      </label>
                      <select
                        id="new-pad-board"
                        value={boardId}
                        onChange={(e) => setBoardId(e.target.value)}
                        className="w-full h-10 px-3 rounded-lg bg-[#0B0D11] border border-[#262B38] text-sm text-zinc-100 focus:outline-none focus:border-amber-500"
                      >
                        {boards.map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>

                {/* Category + Tags */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label htmlFor="new-pad-category" className="block text-xs font-medium text-zinc-300">
                      {t('Categoria', 'Category')}
                    </label>
                    <select
                      id="new-pad-category"
                      value={category}
                      onChange={(e) => setCategory(e.target.value as SoundCategory | '')}
                      className="w-full h-10 px-3 rounded-lg bg-[#0B0D11] border border-[#262B38] text-xs text-zinc-100 focus:outline-none focus:border-amber-500"
                    >
                      <option value="">{t('Nessuna', 'None')}</option>
                      {SOUND_CATEGORIES.map((c) => (
                        <option key={c.id} value={c.id}>
                          {isEn ? c.labelEn : c.labelIt}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="new-pad-tags" className="block text-xs font-medium text-zinc-300">
                      {t('Tag (separati da virgola, max 5)', 'Tags (comma-separated, max 5)')}
                    </label>
                    <input
                      id="new-pad-tags"
                      type="text"
                      value={tagsInput}
                      onChange={(e) => setTagsInput(e.target.value)}
                      placeholder={t('meme, gaming, discord', 'meme, gaming, discord')}
                      className="w-full h-10 px-3 rounded-lg bg-[#0B0D11] border border-[#262B38] text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-amber-500"
                    />
                  </div>
                </div>

                {/* Color + Icon */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <span className="block text-xs font-medium text-zinc-300">{t('Colore', 'Color')}</span>
                    <div className="grid grid-cols-8 gap-1.5">
                      {COLOR_KEYS.map((key) => {
                        const c = PAD_COLOR_STYLES[key];
                        const colorLabel = isEn ? c.labelEn : c.label;
                        const selected = color === key;
                        return (
                          <button
                            key={key}
                            type="button"
                            onClick={() => setColor(key)}
                            title={colorLabel}
                            aria-label={colorLabel}
                            className={`h-9 rounded-lg border flex items-center justify-center cursor-pointer ${
                              selected
                                ? 'border-white bg-[#1D2230]'
                                : 'border-[#262B38] bg-[#0B0D11] hover:border-zinc-500'
                            }`}
                          >
                            <span className={`w-3.5 h-3.5 rounded-full ${c.swatchClass}`} />
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <span className="block text-xs font-medium text-zinc-300">{t('Icona', 'Icon')}</span>
                    <div className="grid grid-cols-5 gap-1.5">
                      {PAD_ICONS_LIST.slice(0, 5).map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => setIcon(item.id)}
                          title={isEn ? item.labelEn : item.label}
                          className={`h-9 rounded-lg border flex items-center justify-center cursor-pointer ${
                            icon === item.id
                              ? 'border-amber-500 bg-amber-500/15 text-amber-300'
                              : 'border-[#262B38] bg-[#0B0D11] text-zinc-400 hover:text-zinc-200'
                          }`}
                        >
                          <PadIconSvg icon={item.id} className="w-4 h-4" />
                        </button>
                      ))}
                    </div>
                    <div className="grid grid-cols-5 gap-1.5">
                      {PAD_ICONS_LIST.slice(5).map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => setIcon(item.id)}
                          title={isEn ? item.labelEn : item.label}
                          className={`h-9 rounded-lg border flex items-center justify-center cursor-pointer ${
                            icon === item.id
                              ? 'border-amber-500 bg-amber-500/15 text-amber-300'
                              : 'border-[#262B38] bg-[#0B0D11] text-zinc-400 hover:text-zinc-200'
                          }`}
                        >
                          <PadIconSvg icon={item.id} className="w-4 h-4" />
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Discord-style Custom Pad Artwork & Emoji */}
                <div className="rounded-xl border border-[#222734] bg-[#0B0D11] p-3.5 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-11 h-11 rounded-xl border border-[#282E3E] bg-[#13161F] overflow-hidden flex items-center justify-center shrink-0">
                        {imageDataUrl ? (
                          <img src={imageDataUrl} alt="" className="w-full h-full object-cover" />
                        ) : emoji ? (
                          <span className="text-xl leading-none">{emoji}</span>
                        ) : (
                          <PadIconSvg
                            icon={icon}
                            className={`w-4 h-4 ${PAD_COLOR_STYLES[color].iconAccentClass}`}
                          />
                        )}
                      </div>
                      <div className="min-w-0">
                        <span className="block text-xs font-medium text-zinc-200">
                          {t('Immagine o Emoji bottone (stile Discord)', 'Pad Image or Emoji (Discord style)')}
                        </span>
                        <span className="block text-[11px] text-zinc-500">
                          {t('Opzionale · personalizza lo sfondo del pad', 'Optional · customize the pad background')}
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        ref={padImageInputRef}
                        type="file"
                        accept="image/*"
                        onChange={handlePadImageSelected}
                        className="hidden"
                      />
                      {sourceTab === 'youtube' && videoInfo?.videoId && (
                        <button
                          type="button"
                          disabled={imageBusy}
                          onClick={() => void handleUseYouTubeThumb()}
                          className="h-8 px-2.5 rounded-lg border border-[#282E3E] bg-[#141824] hover:border-amber-500/60 text-[11px] font-medium text-amber-300 inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Youtube className="w-3.5 h-3.5" />
                          {t('Usa miniatura video', 'Use video thumbnail')}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={imageBusy}
                        onClick={() => padImageInputRef.current?.click()}
                        className="h-8 px-2.5 rounded-lg border border-[#282E3E] bg-[#141824] hover:border-zinc-500 text-[11px] font-medium text-zinc-200 inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        {imageBusy ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <ImagePlus className="w-3.5 h-3.5 text-[#FF6B2C]" />
                        )}
                        {imageDataUrl ? t('Cambia foto', 'Change image') : t('Carica foto', 'Upload image')}
                      </button>
                      {imageDataUrl && (
                        <button
                          type="button"
                          onClick={() => setImageDataUrl('')}
                          className="h-8 px-2.5 rounded-lg border border-[#282E3E] text-[11px] text-zinc-400 hover:text-rose-300 cursor-pointer"
                        >
                          {t('Rimuovi', 'Remove')}
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setEmoji('')}
                      className={`h-7 px-2 rounded-md border text-[11px] cursor-pointer ${
                        !emoji
                          ? 'border-[#FF6B2C] bg-[#FF6B2C]/15 text-[#FF996B]'
                          : 'border-[#222734] bg-[#12151E] text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      {t('Nessuna', 'None')}
                    </button>
                    {QUICK_PAD_EMOJIS.slice(0, 8).map((em) => (
                      <button
                        key={em}
                        type="button"
                        onClick={() => setEmoji(em)}
                        className={`w-7 h-7 rounded-md border text-sm flex items-center justify-center cursor-pointer ${
                          emoji === em
                            ? 'border-[#FF6B2C] bg-[#FF6B2C]/15'
                            : 'border-[#222734] bg-[#12151E] hover:border-zinc-500'
                        }`}
                      >
                        {em}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Hotkey + Playback Mode + Volume */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className="space-y-1.5">
                    <span className="block text-xs font-medium text-zinc-300">{t('Tasto rapido', 'Hotkey')}</span>
                    <button
                      type="button"
                      onClick={() => setCapturingKey(true)}
                      onKeyDown={(e) => {
                        if (!capturingKey) return;
                        e.preventDefault();
                        e.stopPropagation();
                        if (e.key === 'Escape') {
                          setCapturingKey(false);
                          return;
                        }
                        const normalized =
                          e.key === ' ' ? 'Space' : e.key.length === 1 ? e.key.toUpperCase() : e.key;
                        setHotkey(normalized.slice(0, VALIDATION_LIMITS.HOTKEY_MAX));
                        setCapturingKey(false);
                      }}
                      onBlur={() => setCapturingKey(false)}
                      className={`w-full h-10 px-3 rounded-lg border text-left font-mono-tabular text-xs cursor-pointer ${
                        capturingKey
                          ? 'border-amber-500 bg-amber-500/10 text-amber-300'
                          : 'border-[#262B38] bg-[#0B0D11] text-zinc-200'
                      }`}
                    >
                      {capturingKey
                        ? t('Premi un tasto...', 'Press a key...')
                        : hotkey
                          ? `${t('Tasto', 'Key')}: ${hotkey}`
                          : t('Nessuno', 'None')}
                    </button>
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="new-pad-mode" className="block text-xs font-medium text-zinc-300">
                      {t('Modalità clic', 'Click behavior')}
                    </label>
                    <select
                      id="new-pad-mode"
                      value={playbackMode}
                      onChange={(e) => setPlaybackMode(e.target.value as PlaybackMode)}
                      className="w-full h-10 px-3 rounded-lg bg-[#0B0D11] border border-[#262B38] text-xs text-zinc-100 focus:outline-none focus:border-amber-500"
                    >
                      <option value="pause">{t('Pausa / Play', 'Pause / Play')}</option>
                      <option value="restart">{t('Riavvia dall’inizio', 'Restart from start')}</option>
                      <option value="toggle">Play / Stop</option>
                    </select>
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-zinc-300 flex items-center gap-1">
                        <Volume2 className="w-3.5 h-3.5 text-zinc-400" />
                        Volume
                      </span>
                      <span className="font-mono-tabular text-zinc-400">{Math.round(volume * 100)}%</span>
                    </div>
                    <input
                      type="range"
                      min={0.1}
                      max={1.5}
                      step={0.05}
                      value={volume}
                      onChange={(e) => setVolume(Number(e.target.value))}
                      className="w-full h-10 accent-amber-500 cursor-pointer"
                    />
                  </div>
                </div>

                <label className="inline-flex items-center gap-2 text-xs text-zinc-300 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={loopPad}
                    onChange={(e) => setLoopPad(e.target.checked)}
                    className="w-4 h-4 rounded accent-amber-500"
                  />
                  {t('Riproduci in loop continuo quando attivo', 'Loop continuously while active')}
                </label>
              </div>
            </>
          )}

          {extractError && (
            <div className="px-4 py-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-sm">
              {extractError}
            </div>
          )}
        </div>

        {/* Footer CTA */}
        <div className="px-5 sm:px-6 py-4 border-t border-[#222734] bg-[#0F1219] flex flex-wrap items-center justify-between gap-3 shrink-0">
          <button
            type="button"
            disabled={!editorReady || extracting}
            onClick={() => handleExtract(true)}
            className="h-10 px-4 rounded-xl border border-[#262B38] bg-[#141821] text-xs font-medium text-zinc-300 hover:text-white hover:border-zinc-500 inline-flex items-center gap-2 cursor-pointer disabled:opacity-40"
          >
            <Download className="w-4 h-4" />
            {t('Solo Scarica MP3', 'Download MP3 Only')}
          </button>

          <div className="flex items-center gap-2.5 ml-auto">
            <button
              type="button"
              onClick={onClose}
              className="h-10 px-4 rounded-xl text-sm font-medium text-zinc-400 hover:text-zinc-100 cursor-pointer"
            >
              {t('Chiudi', 'Close')}
            </button>
            <button
              type="button"
              disabled={!editorReady || extracting}
              onClick={() => handleExtract(false)}
              className="h-10 px-5 rounded-xl bg-amber-500 text-zinc-950 text-sm font-semibold hover:bg-amber-400 transition-colors inline-flex items-center gap-2 cursor-pointer disabled:opacity-50"
            >
              {extracting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  {t('Estrazione e salvataggio...', 'Clipping & saving...')}
                </>
              ) : isSignedIn ? (
                <>
                  <Check className="w-4 h-4" />
                  {t('Estrai e Salva sulla Soundboard', 'Clip & Save to Soundboard')}
                </>
              ) : (
                <>
                  <LogIn className="w-4 h-4" />
                  {t('Accedi e Salva sulla Soundboard', 'Sign in & Save to Soundboard')}
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
