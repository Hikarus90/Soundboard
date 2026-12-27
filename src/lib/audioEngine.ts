import type { PlaybackMode } from '../types/soundboard';
import { tr } from './i18n';
import {
  isTauriApp,
  loadDesktopConfig,
  readDesktopPreferences,
  saveDesktopConfig,
  type DesktopAudioConfig,
} from './tauriBridge';

interface CachedAudioEntry {
  blobId: string;
  mimeType: string;
  bytes: Uint8Array;
}

interface ActiveInstance {
  padId: string;
  source: AudioBufferSourceNode;
  gainNode: GainNode;
  startedAt: number;
  startOffsetSec: number;
  durationSec: number;
  loop: boolean;
}

interface PausedState {
  offsetSec: number;
  durationSec: number;
}

const DB_NAME = 'clipdeck-audio-cache';
const STORE_NAME = 'blobs';
const SINK_STORAGE_KEY = 'hikasound_discord_sink_id';
const SINK_LABEL_STORAGE_KEY = 'hikasound_discord_sink_label';
const MONITOR_STORAGE_KEY = 'hikasound_local_monitor';
const MIC_DEVICE_STORAGE_KEY = 'hikasound_discord_mic_id';
const MIC_VOLUME_STORAGE_KEY = 'hikasound_discord_mic_volume';
const MIC_GATE_ENABLED_KEY = 'hikasound_mic_gate_enabled';
const MIC_GATE_THRESHOLD_KEY = 'hikasound_mic_gate_threshold_db';
const SOUND_NORMALIZE_ENABLED_KEY = 'hikasound_sound_normalize_enabled';
const SOUND_BOOST_KEY = 'hikasound_sound_boost';

const MIC_GATE_HYSTERESIS_DB = 4;
const MIC_GATE_HOLD_MS = 240;

export const VIRTUAL_CABLE_REGEX = /vb-?audio|vb-?cable|cable\s*(input|output|in\s*\d+ch)|blackhole|voicemeeter/i;
export const VIRTUAL_OUTPUT_REGEX = /vb-?audio|vb-?cable|cable\s*in(put|\s*\d+ch)?|blackhole|voicemeeter/i;

export function isVirtualOutputLabel(label?: string): boolean {
  if (!label) return false;
  return VIRTUAL_OUTPUT_REGEX.test(label) && !/cable\s*out/i.test(label);
}

export type SinkStatus = 'default' | 'connecting' | 'connected' | 'error';

export interface RoutingConfig {
  outputDeviceId: string;
  outputDeviceLabel: string;
  localMonitor: boolean;
  sinkStatus: SinkStatus;
  sinkError: string;
  isVirtualSinkConnected: boolean;
  micEnabled: boolean;
  micDeviceId: string;
  micVolume: number;
  micMuted: boolean;
  micError: string;
  micGateEnabled: boolean;
  micGateThresholdDb: number;
  micGateOpen: boolean;
  soundNormalizeEnabled: boolean;
  soundBoost: number;
}

/**
 * How the Discord bus reaches the virtual cable:
 * - "direct": the main AudioContext itself plays into the cable (setSinkId on
 *   the context). Voice and sounds reach Discord without any bridge, so no
 *   extra buffering, drift or crackles; local monitoring goes through a bridge
 *   instead, where a few milliseconds don't matter (Chromium 110+);
 * - "context": a second AudioContext with setSinkId, fed through a MediaStream;
 * - "element": an <audio> element with setSinkId (older browsers).
 */
export type RoutingStrategy = 'direct' | 'context' | 'element';
const ROUTING_STRATEGY_KEY = 'hikasound_routing_strategy';
/** One-time switch of existing installs to the low-latency voice settings. */
const VOICE_QUALITY_MIGRATION_KEY = 'hikasound_voice_quality_v2';

function contextSinkSupported(): boolean {
  return typeof AudioContext !== 'undefined' && 'setSinkId' in AudioContext.prototype;
}

function readRoutingStrategy(): RoutingStrategy {
  try {
    const raw = localStorage.getItem(ROUTING_STRATEGY_KEY);
    if (raw === 'element' || ((raw === 'context' || raw === 'direct') && contextSinkSupported())) return raw;
  } catch {
    // ignore
  }
  return contextSinkSupported() ? 'direct' : 'element';
}

type SinkAudioElement = HTMLAudioElement & {
  setSinkId?: (sinkId: string) => Promise<void>;
};

export function isOutputSelectionSupported(): boolean {
  return (
    typeof HTMLMediaElement !== 'undefined' &&
    'setSinkId' in HTMLMediaElement.prototype
  );
}

class SoundboardAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private soundCompressor: DynamicsCompressorNode | null = null;
  private soundMakeupGain: GainNode | null = null;
  private soundLimiter: DynamicsCompressorNode | null = null;
  private monitorGain: GainNode | null = null;
  private discordBus: GainNode | null = null;
  private mixAnalyser: AnalyserNode | null = null;
  private mixSamples = new Uint8Array(256);
  private streamDest: MediaStreamAudioDestinationNode | null = null;
  private sinkAudioEl: SinkAudioElement | null = null;
  /** "direct" strategy: the context plays into the cable, this carries monitoring. */
  private directActive = false;
  private gateMigratedNow = false;
  private monitorDest: MediaStreamAudioDestinationNode | null = null;
  private monitorEl: HTMLAudioElement | null = null;
  /** Second AudioContext whose output device is the virtual cable ("context" strategy). */
  private sinkCtx: AudioContext | null = null;
  private sinkBridge: MediaStreamAudioSourceNode | null = null;
  private routingStrategy: RoutingStrategy = readRoutingStrategy();
  private sinkAttachPromise: Promise<void> | null = null;
  private sinkStatus: SinkStatus = 'default';
  private sinkError = '';
  private outputDeviceId = '';
  private outputDeviceLabel = '';
  private localMonitor = true;

  // Soundboard normalization / boost (applies ONLY to soundboard pads, never to mic)
  private soundNormalizeEnabled = true;
  private soundBoost = 1.35;
  private bufferNormGainCache = new Map<string, number>();

  // Live microphone passthrough + studio Noise Gate (never routed to local headphones)
  private micStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private micHighpass: BiquadFilterNode | null = null;
  private micPreAnalyser: AnalyserNode | null = null;
  private micPreSamples = new Uint8Array(256);
  private micGateGain: GainNode | null = null;
  private micGain: GainNode | null = null;
  private micAnalyser: AnalyserNode | null = null;
  private micSamples = new Uint8Array(256);
  private micGateTimer: number | null = null;
  private micGateEnabled = true;
  private micGateThresholdDb = -42;
  private micGateOpen = false;
  private micGateHoldUntil = 0;
  private micRawDb = -75;
  private micEnabled = false;
  private micDeviceId = '';
  private micVolume = 1;
  private micMuted = false;
  private micError = '';

  private decodedBuffers = new Map<string, AudioBuffer>();
  private rawCache = new Map<string, CachedAudioEntry>();
  private activeInstances = new Map<string, ActiveInstance[]>();
  private pausedStates = new Map<string, PausedState>();
  private masterVolume = 1;
  private sneakyMuted = false;
  private listeners = new Set<() => void>();
  private rafId: number | null = null;

  constructor() {
    try {
      this.outputDeviceId = localStorage.getItem(SINK_STORAGE_KEY) || '';
      this.outputDeviceLabel = localStorage.getItem(SINK_LABEL_STORAGE_KEY) || '';
      const rawMonitor = localStorage.getItem(MONITOR_STORAGE_KEY);
      if (rawMonitor !== null) {
        this.localMonitor = rawMonitor !== 'false';
      }
      this.micDeviceId = localStorage.getItem(MIC_DEVICE_STORAGE_KEY) || '';
      const rawMicVol = localStorage.getItem(MIC_VOLUME_STORAGE_KEY);
      if (rawMicVol !== null) {
        const parsed = Number(rawMicVol);
        if (Number.isFinite(parsed)) {
          this.micVolume = Math.max(0, Math.min(1.5, parsed));
        }
      }
      if (!localStorage.getItem(VOICE_QUALITY_MIGRATION_KEY)) {
        // Older versions sent the voice through a second audio context (it can
        // drift and lag) and chopped it with a gate; Discord does its own gating.
        localStorage.setItem(VOICE_QUALITY_MIGRATION_KEY, '1');
        localStorage.setItem(MIC_GATE_ENABLED_KEY, 'false');
        this.gateMigratedNow = true;
        if (localStorage.getItem(ROUTING_STRATEGY_KEY) === 'context' && contextSinkSupported()) {
          localStorage.setItem(ROUTING_STRATEGY_KEY, 'direct');
          this.routingStrategy = 'direct';
        }
      }
      const rawGateEnabled = localStorage.getItem(MIC_GATE_ENABLED_KEY);
      if (rawGateEnabled !== null) {
        this.micGateEnabled = rawGateEnabled !== 'false';
      }
      const rawGateThresh = localStorage.getItem(MIC_GATE_THRESHOLD_KEY);
      if (rawGateThresh !== null) {
        const parsed = Number(rawGateThresh);
        if (Number.isFinite(parsed)) {
          this.micGateThresholdDb = Math.max(-65, Math.min(-20, parsed));
        }
      }
      const rawNorm = localStorage.getItem(SOUND_NORMALIZE_ENABLED_KEY);
      if (rawNorm !== null) {
        this.soundNormalizeEnabled = rawNorm !== 'false';
      }
      const rawBoost = localStorage.getItem(SOUND_BOOST_KEY);
      if (rawBoost !== null) {
        const parsed = Number(rawBoost);
        if (Number.isFinite(parsed)) {
          this.soundBoost = Math.max(1, Math.min(2.5, parsed));
        }
      }
    } catch {
      // Ignore private mode storage errors
    }
  }

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.sneakyMuted ? 0 : this.masterVolume;

      // Broadcast leveling + boost + safety limiter ONLY for soundboard pads
      this.soundCompressor = this.ctx.createDynamicsCompressor();
      this.soundMakeupGain = this.ctx.createGain();
      this.soundLimiter = this.ctx.createDynamicsCompressor();
      this.soundLimiter.threshold.value = -2;
      this.soundLimiter.knee.value = 0;
      this.soundLimiter.ratio.value = 20;
      this.soundLimiter.attack.value = 0.001;
      this.soundLimiter.release.value = 0.08;
      this.applySoundDynamics();

      this.monitorGain = this.ctx.createGain();
      this.monitorGain.gain.value = !this.outputDeviceId || this.localMonitor ? 1 : 0;

      this.discordBus = this.ctx.createGain();
      this.discordBus.gain.value = 1;

      this.mixAnalyser = this.ctx.createAnalyser();
      this.mixAnalyser.fftSize = 256;
      this.mixSamples = new Uint8Array(this.mixAnalyser.fftSize);

      this.masterGain.connect(this.soundCompressor);
      this.soundCompressor.connect(this.soundMakeupGain);
      this.soundMakeupGain.connect(this.soundLimiter);

      this.soundLimiter.connect(this.monitorGain);
      this.monitorGain.connect(this.ctx.destination);

      this.soundLimiter.connect(this.discordBus);
      this.discordBus.connect(this.mixAnalyser);

      if (this.outputDeviceId) {
        this.sinkAttachPromise = this.attachSinkElement(this.outputDeviceId);
      }
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private async ensureContextReady(): Promise<AudioContext> {
    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') {
      await ctx.resume().catch(() => {});
    }
    if (this.sinkAttachPromise) {
      await this.sinkAttachPromise.catch(() => {});
    } else if (this.outputDeviceId && this.sinkStatus !== 'connected') {
      this.sinkAttachPromise = this.attachSinkElement(this.outputDeviceId);
      await this.sinkAttachPromise.catch(() => {});
    }
    return ctx;
  }

  private getOrCreateSinkElement(): SinkAudioElement {
    if (!this.sinkAudioEl) {
      const el = document.createElement('audio') as SinkAudioElement;
      el.autoplay = true;
      el.setAttribute('playsinline', '');
      el.setAttribute('aria-hidden', 'true');
      el.setAttribute('data-hikasound-sink', 'true');
      el.style.display = 'none';
      el.volume = 1;
      if (typeof document !== 'undefined' && document.body) {
        document.body.appendChild(el);
      }
      this.sinkAudioEl = el;
    }
    return this.sinkAudioEl;
  }

  private updateMonitorGain() {
    if (!this.monitorGain || !this.ctx) return;
    const usingVirtualSink = Boolean(this.outputDeviceId) && this.sinkStatus === 'connected';
    const shouldMonitor = !usingVirtualSink || this.localMonitor;
    this.monitorGain.gain.setTargetAtTime(shouldMonitor ? 1 : 0, this.ctx.currentTime, 0.01);
  }

  private updateMicGain() {
    if (!this.micGain || !this.ctx) return;
    const target = this.sneakyMuted || this.micMuted ? 0 : this.micVolume;
    this.micGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.015);
  }

  private async attachSinkElement(deviceId: string): Promise<void> {
    if (!this.ctx || !this.discordBus) return;

    if (!deviceId) {
      this.sinkStatus = 'default';
      this.sinkError = '';
      this.detachSinkOutputs();
      this.updateMonitorGain();
      this.notify();
      return;
    }

    if (!isOutputSelectionSupported()) {
      this.sinkStatus = 'error';
      this.sinkError = tr(
        'Questo browser non supporta la selezione dell’uscita audio (usa Chrome o Edge desktop).',
        'This browser does not support audio output selection (use desktop Chrome or Edge).'
      );
      this.updateMonitorGain();
      this.notify();
      return;
    }

    this.sinkStatus = 'connecting';
    this.sinkError = '';
    this.notify();

    try {
      if (this.ctx.state === 'suspended') {
        await this.ctx.resume().catch(() => {});
      }

      if (this.routingStrategy === 'direct' && contextSinkSupported()) {
        await this.attachDirect(deviceId);
      } else {
        await this.undoDirect();
        if (!this.streamDest) {
          this.streamDest = this.ctx.createMediaStreamDestination();
          this.discordBus.connect(this.streamDest);
        }
        if (this.routingStrategy === 'context' && contextSinkSupported()) {
          await this.attachViaContext(deviceId);
        } else {
          await this.attachViaElement(deviceId);
        }
      }

      if (!this.outputDeviceLabel) {
        this.outputDeviceLabel = await this.resolveOutputLabel(deviceId);
      }
      this.sinkStatus = 'connected';
      this.sinkError = '';
    } catch (err) {
      const errName = err instanceof Error ? err.name : '';
      this.sinkStatus = 'error';
      if (errName === 'NotFoundError') {
        this.sinkError = tr(
          'Dispositivo virtuale non più trovato. Premi Aggiorna o seleziona CABLE Input.',
          'Virtual device no longer found. Click Refresh or select CABLE Input.'
        );
      } else if (errName === 'NotAllowedError') {
        this.sinkError = tr(
          'Il browser ha bloccato il routing audio: premi Test Audio per riattivarlo.',
          'The browser blocked audio routing: click Test Audio to re-enable it.'
        );
      } else {
        this.sinkError = tr(
          'Impossibile inviare l’audio al cavo virtuale. Verifica che non sia disattivato in Windows.',
          'Unable to send audio to the virtual cable. Check that it is enabled in your OS sound settings.'
        );
      }
    } finally {
      this.updateMonitorGain();
      this.notify();
    }
  }

  /** Plays the whole Discord mix from the main context straight into the cable. */
  private async attachDirect(deviceId: string): Promise<void> {
    const ctx = this.ctx!;
    // Stop the bridged outputs of the other strategies.
    if (this.sinkAudioEl) {
      this.sinkAudioEl.pause();
      this.sinkAudioEl.srcObject = null;
    }
    if (this.sinkBridge) {
      this.sinkBridge.disconnect();
      this.sinkBridge = null;
    }
    if (this.sinkCtx) {
      void this.sinkCtx.close().catch(() => {});
      this.sinkCtx = null;
    }
    if (this.streamDest && this.discordBus) {
      try {
        this.discordBus.disconnect(this.streamDest);
      } catch {
        // not connected
      }
      this.streamDest = null;
    }

    await (ctx as AudioContext & { setSinkId: (id: string) => Promise<void> }).setSinkId(deviceId);

    if (!this.directActive) {
      // Local monitoring (sounds only, never the mic) moves to a bridge on the default output.
      this.monitorDest = ctx.createMediaStreamDestination();
      try {
        this.monitorGain!.disconnect(ctx.destination);
      } catch {
        // not connected
      }
      this.monitorGain!.connect(this.monitorDest);
      this.discordBus!.connect(ctx.destination);
      this.directActive = true;
    }
    if (!this.monitorEl) {
      const el = document.createElement('audio');
      el.autoplay = true;
      el.setAttribute('playsinline', '');
      el.setAttribute('aria-hidden', 'true');
      el.style.display = 'none';
      document.body?.appendChild(el);
      this.monitorEl = el;
    }
    if (this.monitorEl.srcObject !== this.monitorDest!.stream) {
      this.monitorEl.srcObject = this.monitorDest!.stream;
    }
    await this.monitorEl.play().catch(() => {});
    await ctx.resume().catch(() => {});
  }

  /** Puts the main context back on the default output (leaving "direct"). */
  private async undoDirect(): Promise<void> {
    if (!this.directActive || !this.ctx) return;
    const ctx = this.ctx;
    this.directActive = false;
    try {
      this.discordBus?.disconnect(ctx.destination);
    } catch {
      // not connected
    }
    if (this.monitorDest) {
      try {
        this.monitorGain?.disconnect(this.monitorDest);
      } catch {
        // not connected
      }
      this.monitorDest = null;
    }
    this.monitorGain?.connect(ctx.destination);
    if (this.monitorEl) {
      this.monitorEl.pause();
      this.monitorEl.srcObject = null;
    }
    await (ctx as AudioContext & { setSinkId?: (id: string) => Promise<void> }).setSinkId?.('').catch(() => {});
  }

  private async attachViaElement(deviceId: string): Promise<void> {
    if (this.sinkBridge) {
      this.sinkBridge.disconnect();
      this.sinkBridge = null;
    }
    if (this.sinkCtx) {
      void this.sinkCtx.close().catch(() => {});
      this.sinkCtx = null;
    }
    const el = this.getOrCreateSinkElement();
    if (el.srcObject !== this.streamDest!.stream) {
      el.srcObject = this.streamDest!.stream;
    }
    el.volume = 1;
    el.muted = this.sneakyMuted;
    if (typeof el.setSinkId === 'function') {
      await el.setSinkId(deviceId);
    }
    await el.play();
  }

  private async attachViaContext(deviceId: string): Promise<void> {
    if (this.sinkAudioEl) {
      this.sinkAudioEl.pause();
      this.sinkAudioEl.srcObject = null;
    }
    if (!this.sinkCtx || this.sinkCtx.state === 'closed') {
      this.sinkCtx = new AudioContext({ latencyHint: 'interactive' });
      this.sinkBridge = null;
    }
    const ctxWithSink = this.sinkCtx as AudioContext & { setSinkId: (id: string) => Promise<void> };
    await ctxWithSink.setSinkId(deviceId);
    if (!this.sinkBridge) {
      this.sinkBridge = this.sinkCtx.createMediaStreamSource(this.streamDest!.stream);
      this.sinkBridge.connect(this.sinkCtx.destination);
    }
    await this.sinkCtx.resume();
  }

  private detachSinkOutputs(): void {
    void this.undoDirect();
    if (this.sinkAudioEl) {
      this.sinkAudioEl.pause();
      this.sinkAudioEl.srcObject = null;
    }
    if (this.sinkBridge) {
      this.sinkBridge.disconnect();
      this.sinkBridge = null;
    }
    if (this.sinkCtx) {
      void this.sinkCtx.close().catch(() => {});
      this.sinkCtx = null;
    }
  }

  getRoutingStrategy(): RoutingStrategy {
    return this.routingStrategy;
  }

  /** Strategies worth trying on this browser, preferred first. */
  getAvailableRoutingStrategies(): RoutingStrategy[] {
    return contextSinkSupported() ? ['direct', 'context', 'element'] : ['element'];
  }

  /** Switches strategy and re-attaches the current output device. */
  async setRoutingStrategy(strategy: RoutingStrategy): Promise<void> {
    this.routingStrategy = strategy !== 'element' && !contextSinkSupported() ? 'element' : strategy;
    try {
      localStorage.setItem(ROUTING_STRATEGY_KEY, this.routingStrategy);
    } catch {
      // ignore
    }
    if (this.outputDeviceId) {
      this.ensureContext();
      await this.attachSinkElement(this.outputDeviceId);
    }
  }

  private async resolveOutputLabel(deviceId: string): Promise<string> {
    if (!deviceId || !navigator.mediaDevices?.enumerateDevices) return '';
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      const match = list.find((d) => d.kind === 'audiooutput' && d.deviceId === deviceId);
      return match?.label || '';
    } catch {
      return '';
    }
  }

  private applySoundDynamics() {
    if (!this.soundCompressor || !this.soundMakeupGain || !this.ctx) return;
    const now = this.ctx.currentTime;
    if (this.soundNormalizeEnabled) {
      this.soundCompressor.threshold.setTargetAtTime(-24, now, 0.015);
      this.soundCompressor.knee.setTargetAtTime(12, now, 0.015);
      this.soundCompressor.ratio.setTargetAtTime(3.5, now, 0.015);
      this.soundCompressor.attack.setTargetAtTime(0.004, now, 0.005);
      this.soundCompressor.release.setTargetAtTime(0.14, now, 0.015);
      this.soundMakeupGain.gain.setTargetAtTime(this.soundBoost, now, 0.02);
    } else {
      this.soundCompressor.threshold.setTargetAtTime(0, now, 0.015);
      this.soundCompressor.knee.setTargetAtTime(0, now, 0.015);
      this.soundCompressor.ratio.setTargetAtTime(1, now, 0.015);
      this.soundMakeupGain.gain.setTargetAtTime(1, now, 0.02);
    }
  }

  private getBufferNormalizationGain(blobId: string, buffer: AudioBuffer): number {
    const cached = this.bufferNormGainCache.get(blobId);
    if (cached !== undefined) return cached;

    const channels = buffer.numberOfChannels;
    const totalFrames = buffer.length;
    const step = Math.max(1, Math.floor(totalFrames / 8000));
    let sumSq = 0;
    let activeCount = 0;
    let peak = 0;

    for (let ch = 0; ch < channels; ch++) {
      const data = buffer.getChannelData(ch);
      for (let i = 0; i < totalFrames; i += step) {
        const abs = Math.abs(data[i]);
        if (abs > peak) peak = abs;
        if (abs > 0.005) {
          sumSq += abs * abs;
          activeCount++;
        }
      }
    }

    let gain = 1;
    if (activeCount > 0 && peak > 0.005) {
      const activeRms = Math.sqrt(sumSq / activeCount);
      // Bring quiet clips up toward -15 dBFS (~0.18 RMS) without clipping peaks
      const desiredGain = Math.min(4.0, Math.max(1.0, 0.18 / activeRms));
      const peakCeiling = Math.max(1.0, 0.96 / peak);
      gain = Math.min(desiredGain, peakCeiling);
    }

    this.bufferNormGainCache.set(blobId, gain);
    return gain;
  }

  getRoutingConfig(): RoutingConfig {
    const isVirtualSinkConnected = Boolean(
      this.outputDeviceId &&
        this.sinkStatus === 'connected' &&
        isVirtualOutputLabel(this.outputDeviceLabel),
    );
    return {
      outputDeviceId: this.outputDeviceId,
      outputDeviceLabel: this.outputDeviceLabel,
      localMonitor: this.localMonitor,
      sinkStatus: this.sinkStatus,
      sinkError: this.sinkError,
      isVirtualSinkConnected,
      micEnabled: this.micEnabled,
      micDeviceId: this.micDeviceId,
      micVolume: this.micVolume,
      micMuted: this.micMuted,
      micError: this.micError,
      micGateEnabled: this.micGateEnabled,
      micGateThresholdDb: this.micGateThresholdDb,
      micGateOpen: this.micGateOpen,
      soundNormalizeEnabled: this.soundNormalizeEnabled,
      soundBoost: this.soundBoost,
    };
  }

  async setOutputDevice(deviceId: string, knownLabel?: string): Promise<void> {
    this.outputDeviceId = deviceId;
    this.outputDeviceLabel = deviceId
      ? knownLabel !== undefined
        ? knownLabel
        : await this.resolveOutputLabel(deviceId)
      : '';
    try {
      localStorage.setItem(SINK_STORAGE_KEY, deviceId);
      localStorage.setItem(SINK_LABEL_STORAGE_KEY, this.outputDeviceLabel);
    } catch {
      // ignore
    }
    this.syncDesktopConfig();

    // Never leave live microphone passthrough running into real headphones (prevents self-echo)
    if (this.micEnabled && (!deviceId || !isVirtualOutputLabel(this.outputDeviceLabel))) {
      this.micEnabled = false;
      this.teardownMicStream();
      this.micError = tr(
        'Microfono disattivato perché l’uscita attuale non è un cavo virtuale (es. VB-Cable).',
        'Microphone turned off because the current output is not a virtual cable (e.g. VB-Cable).'
      );
    }

    this.ensureContext();
    const promise = this.attachSinkElement(deviceId);
    this.sinkAttachPromise = promise;
    await promise;
    this.sinkAttachPromise = null;
    if (this.sinkStatus === 'error' && this.sinkError) {
      throw new Error(this.sinkError);
    }
  }

  private syncDesktopConfig(): void {
    if (!isTauriApp()) return;
    const prefs = readDesktopPreferences();
    const config: DesktopAudioConfig = {
      outputDeviceId: this.outputDeviceId,
      outputDeviceLabel: this.outputDeviceLabel,
      micDeviceId: this.micDeviceId,
      micVolume: this.micVolume,
      micGateEnabled: this.micGateEnabled,
      micGateThresholdDb: this.micGateThresholdDb,
      soundNormalizeEnabled: this.soundNormalizeEnabled,
      soundBoost: this.soundBoost,
      localMonitor: this.localMonitor,
      autoReconnectRouting: prefs.autoReconnectRouting,
      globalHotkeysEnabled: prefs.globalHotkeysEnabled,
      globalHotkeyModifier: prefs.globalHotkeyModifier,
    };
    void saveDesktopConfig(config);
  }

  async restoreRememberedRouting(preferVirtualCable = true): Promise<string | null> {
    if (isTauriApp()) {
      const saved = await loadDesktopConfig();
      if (saved) {
        if (typeof saved.outputDeviceId === 'string') this.outputDeviceId = saved.outputDeviceId;
        if (typeof saved.outputDeviceLabel === 'string') this.outputDeviceLabel = saved.outputDeviceLabel;
        if (typeof saved.micDeviceId === 'string') this.micDeviceId = saved.micDeviceId;
        if (typeof saved.micVolume === 'number' && Number.isFinite(saved.micVolume)) {
          this.micVolume = Math.max(0, Math.min(1.5, saved.micVolume));
        }
        if (typeof saved.micGateEnabled === 'boolean' && !this.gateMigratedNow) {
          this.micGateEnabled = saved.micGateEnabled;
        }
        if (typeof saved.micGateThresholdDb === 'number' && Number.isFinite(saved.micGateThresholdDb)) {
          this.micGateThresholdDb = Math.max(-65, Math.min(-20, saved.micGateThresholdDb));
        }
        if (typeof saved.soundNormalizeEnabled === 'boolean') {
          this.soundNormalizeEnabled = saved.soundNormalizeEnabled;
        }
        if (typeof saved.soundBoost === 'number' && Number.isFinite(saved.soundBoost)) {
          this.soundBoost = Math.max(1, Math.min(2.5, saved.soundBoost));
        }
        if (typeof saved.localMonitor === 'boolean') {
          this.localMonitor = saved.localMonitor;
          this.updateMonitorGain();
        }
        this.notify();
      }
    }

    if (!isOutputSelectionSupported() || !navigator.mediaDevices?.enumerateDevices) {
      return null;
    }

    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const outputs = devices.filter((d) => d.kind === 'audiooutput' && d.deviceId);
      if (outputs.length === 0) return null;

      let matched = this.outputDeviceId
        ? outputs.find((d) => d.deviceId === this.outputDeviceId)
        : undefined;

      // Windows may reassign device IDs after updates/replugs: fall back to exact label match
      if (!matched && this.outputDeviceLabel) {
        const lowerSaved = this.outputDeviceLabel.trim().toLowerCase();
        matched = outputs.find((d) => d.label.trim().toLowerCase() === lowerSaved);
      }

      // If requested and no saved device matched, auto-connect to VB-Cable / virtual output
      if (!matched && preferVirtualCable) {
        matched = outputs.find((d) => isVirtualOutputLabel(d.label));
      }

      if (matched) {
        await this.setOutputDevice(matched.deviceId, matched.label);
        return matched.label || matched.deviceId;
      }
      return null;
    } catch {
      return null;
    }
  }

  setLocalMonitor(enabled: boolean): void {
    this.localMonitor = enabled;
    try {
      localStorage.setItem(MONITOR_STORAGE_KEY, String(enabled));
    } catch {
      // ignore
    }
    this.syncDesktopConfig();
    this.updateMonitorGain();
    this.notify();
  }

  private teardownMicStream() {
    if (this.micGateTimer !== null) {
      window.clearInterval(this.micGateTimer);
      this.micGateTimer = null;
    }
    this.micGateOpen = false;
    this.micRawDb = -75;
    if (this.micSource) {
      try {
        this.micSource.disconnect();
      } catch {
        // ignore
      }
      this.micSource = null;
    }
    if (this.micHighpass) {
      try {
        this.micHighpass.disconnect();
      } catch {
        // ignore
      }
      this.micHighpass = null;
    }
    if (this.micPreAnalyser) {
      try {
        this.micPreAnalyser.disconnect();
      } catch {
        // ignore
      }
      this.micPreAnalyser = null;
    }
    if (this.micGateGain) {
      try {
        this.micGateGain.disconnect();
      } catch {
        // ignore
      }
      this.micGateGain = null;
    }
    if (this.micGain) {
      try {
        this.micGain.disconnect();
      } catch {
        // ignore
      }
      this.micGain = null;
    }
    if (this.micAnalyser) {
      try {
        this.micAnalyser.disconnect();
      } catch {
        // ignore
      }
      this.micAnalyser = null;
    }
    if (this.micStream) {
      for (const track of this.micStream.getTracks()) {
        track.onended = null;
        track.stop();
      }
      this.micStream = null;
    }
  }

  private startMicGateLoop() {
    if (this.micGateTimer !== null) {
      window.clearInterval(this.micGateTimer);
    }
    this.micGateTimer = window.setInterval(() => {
      if (!this.micEnabled || !this.micPreAnalyser || !this.micGateGain || !this.ctx) {
        return;
      }

      this.micPreAnalyser.getByteTimeDomainData(this.micPreSamples as Uint8Array<ArrayBuffer>);
      let sumSq = 0;
      for (let i = 0; i < this.micPreSamples.length; i++) {
        const n = (this.micPreSamples[i] - 128) / 128;
        sumSq += n * n;
      }
      const rms = Math.sqrt(sumSq / this.micPreSamples.length);
      const db = Math.max(-75, Math.min(0, 20 * Math.log10(Math.max(rms, 1e-4))));
      this.micRawDb = db;

      const nowMs = performance.now();
      let shouldBeOpen = true;
      if (this.micGateEnabled) {
        const openAt = this.micGateThresholdDb;
        const closeAt = this.micGateThresholdDb - MIC_GATE_HYSTERESIS_DB;
        if (db >= openAt) {
          this.micGateHoldUntil = nowMs + MIC_GATE_HOLD_MS;
          shouldBeOpen = true;
        } else if (this.micGateOpen && (db >= closeAt || nowMs < this.micGateHoldUntil)) {
          shouldBeOpen = true;
        } else {
          shouldBeOpen = false;
        }
      }

      if (shouldBeOpen !== this.micGateOpen) {
        this.micGateOpen = shouldBeOpen;
        const now = this.ctx.currentTime;
        // Fast attack (12ms) preserves word starts; smooth release (90ms) prevents clicks
        this.micGateGain.gain.setTargetAtTime(shouldBeOpen ? 1 : 0, now, shouldBeOpen ? 0.012 : 0.09);
        this.notify();
      } else if (!this.micGateEnabled && this.micGateGain.gain.value < 0.99) {
        this.micGateGain.gain.setTargetAtTime(1, this.ctx.currentTime, 0.012);
      }
    }, 25);
  }

  async setMicPassthrough(enabled: boolean, preferredDeviceId?: string): Promise<void> {
    const nextDeviceId = preferredDeviceId !== undefined ? preferredDeviceId : this.micDeviceId;
    this.micError = '';

    if (!enabled) {
      this.micEnabled = false;
      this.teardownMicStream();
      this.notify();
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      this.micEnabled = false;
      this.micError = tr(
        'Acquisizione microfono non supportata su questo browser.',
        'Microphone capture is not supported in this browser.'
      );
      this.notify();
      throw new Error(this.micError);
    }

    // Refuse enabling mic passthrough unless the output sink is actually a virtual cable
    if (!this.outputDeviceId || this.sinkStatus !== 'connected') {
      this.micEnabled = false;
      this.micError = tr(
        'Collega prima VB-Cable (CABLE Input) o BlackHole come uscita audio prima di attivare il microfono.',
        'Connect VB-Cable (CABLE Input) or BlackHole as your audio output before enabling the microphone.'
      );
      this.notify();
      throw new Error(this.micError);
    }
    if (!this.outputDeviceLabel) {
      this.outputDeviceLabel = await this.resolveOutputLabel(this.outputDeviceId);
    }
    if (!isVirtualOutputLabel(this.outputDeviceLabel)) {
      this.micEnabled = false;
      const devName = this.outputDeviceLabel || tr('questo dispositivo', 'this device');
      this.micError = tr(
        `Impossibile inviare il microfono a "${devName}": sentiresti solo la tua voce in cuffia. Seleziona prima CABLE Input (VB-Cable).`,
        `Cannot route microphone to "${devName}": you would only hear yourself in your headphones. Select CABLE Input (VB-Cable) first.`
      );
      this.notify();
      throw new Error(this.micError);
    }

    // Refuse selecting a virtual cable input as the physical microphone to prevent feedback loops
    if (nextDeviceId && navigator.mediaDevices.enumerateDevices) {
      try {
        const list = await navigator.mediaDevices.enumerateDevices();
        const match = list.find((d) => d.kind === 'audioinput' && d.deviceId === nextDeviceId);
        if (match?.label && VIRTUAL_CABLE_REGEX.test(match.label)) {
          this.micError = tr(
            'Non selezionare VB-Cable come microfono fisico: scegli il tuo microfono reale per evitare eco infinito.',
            'Do not select VB-Cable as your physical microphone: choose your real mic to prevent infinite feedback.'
          );
          this.notify();
          throw new Error(this.micError);
        }
      } catch (err) {
        if (err instanceof Error && this.micError) {
          throw err;
        }
      }
    }

    this.teardownMicStream();

    try {
      const ctx = await this.ensureContextReady();
      // The voice goes to Discord, which runs its own echo cancellation, noise
      // suppression and gain control. Doing them here too (with the browser's
      // echo canceller watching the wrong output device) makes the voice
      // warble, drop syllables and pump. Send it clean instead.
      const audioConstraints: MediaTrackConstraints = {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 1,
      };
      if (nextDeviceId) {
        audioConstraints.deviceId = { exact: nextDeviceId };
      }

      const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
      const activeTrack = stream.getAudioTracks()[0];
      const activeLabel = activeTrack?.label || '';
      if (activeLabel && VIRTUAL_CABLE_REGEX.test(activeLabel)) {
        for (const t of stream.getTracks()) t.stop();
        this.micEnabled = false;
        this.micError = tr(
          'Il sistema ha scelto il cavo virtuale come microfono. Seleziona manualmente il tuo microfono fisico.',
          'The system selected the virtual cable as your microphone. Please pick your physical mic manually.'
        );
        this.notify();
        throw new Error(this.micError);
      }

      const resolvedDeviceId = activeTrack?.getSettings?.().deviceId || nextDeviceId || '';
      this.micStream = stream;
      this.micDeviceId = resolvedDeviceId;
      this.micEnabled = true;
      try {
        localStorage.setItem(MIC_DEVICE_STORAGE_KEY, resolvedDeviceId);
      } catch {
        // ignore
      }

      this.micSource = ctx.createMediaStreamSource(stream);
      // 85Hz high-pass cuts desk rumble, AC hum, and breath plosives before the Noise Gate
      this.micHighpass = ctx.createBiquadFilter();
      this.micHighpass.type = 'highpass';
      this.micHighpass.frequency.value = 85;
      this.micHighpass.Q.value = 0.7;

      this.micPreAnalyser = ctx.createAnalyser();
      this.micPreAnalyser.fftSize = 256;
      this.micPreSamples = new Uint8Array(this.micPreAnalyser.fftSize);

      this.micGateGain = ctx.createGain();
      this.micGateGain.gain.value = this.micGateEnabled ? 0 : 1;
      this.micGateOpen = !this.micGateEnabled;

      this.micGain = ctx.createGain();
      this.micAnalyser = ctx.createAnalyser();
      this.micAnalyser.fftSize = 256;
      this.micSamples = new Uint8Array(this.micAnalyser.fftSize);

      // Route mic ONLY to Discord bus (never to monitorGain / local headphones)
      this.micSource.connect(this.micHighpass);
      this.micHighpass.connect(this.micPreAnalyser);
      this.micHighpass.connect(this.micGateGain);
      this.micGateGain.connect(this.micGain);
      this.micGain.connect(this.micAnalyser);
      this.micGain.connect(this.discordBus!);
      this.updateMicGain();
      this.startMicGateLoop();

      if (activeTrack) {
        activeTrack.onended = () => {
          this.micEnabled = false;
          this.teardownMicStream();
          this.notify();
        };
      }
    } catch (err) {
      if (!this.micError) {
        this.micError = tr(
          'Impossibile accedere al microfono fisico. Verifica i permessi del browser.',
          'Unable to access your physical microphone. Check your browser permissions.'
        );
      }
      this.micEnabled = false;
      this.teardownMicStream();
      this.notify();
      throw err instanceof Error ? err : new Error(this.micError);
    }

    this.notify();
  }

  setMicVolume(vol: number) {
    this.micVolume = Math.max(0, Math.min(1.5, vol));
    try {
      localStorage.setItem(MIC_VOLUME_STORAGE_KEY, String(this.micVolume));
    } catch {
      // ignore
    }
    this.syncDesktopConfig();
    this.updateMicGain();
    this.notify();
  }

  setMicMuted(muted: boolean) {
    this.micMuted = muted;
    this.updateMicGain();
    this.notify();
  }

  setMicGateEnabled(enabled: boolean) {
    this.micGateEnabled = enabled;
    try {
      localStorage.setItem(MIC_GATE_ENABLED_KEY, String(enabled));
    } catch {
      // ignore
    }
    this.syncDesktopConfig();
    if (!enabled && this.micGateGain && this.ctx) {
      this.micGateOpen = true;
      this.micGateGain.gain.setTargetAtTime(1, this.ctx.currentTime, 0.015);
    }
    this.notify();
  }

  setMicGateThresholdDb(db: number) {
    this.micGateThresholdDb = Math.max(-65, Math.min(-20, db));
    try {
      localStorage.setItem(MIC_GATE_THRESHOLD_KEY, String(this.micGateThresholdDb));
    } catch {
      // ignore
    }
    this.syncDesktopConfig();
    this.notify();
  }

  setSoundNormalizeEnabled(enabled: boolean) {
    this.soundNormalizeEnabled = enabled;
    try {
      localStorage.setItem(SOUND_NORMALIZE_ENABLED_KEY, String(enabled));
    } catch {
      // ignore
    }
    this.syncDesktopConfig();
    this.applySoundDynamics();
    this.notify();
  }

  setSoundBoost(boost: number) {
    this.soundBoost = Math.max(1, Math.min(2.5, boost));
    try {
      localStorage.setItem(SOUND_BOOST_KEY, String(this.soundBoost));
    } catch {
      // ignore
    }
    this.syncDesktopConfig();
    this.applySoundDynamics();
    this.notify();
  }

  private readRmsLevel(analyser: AnalyserNode | null, buffer: Uint8Array): number {
    if (!analyser) return 0;
    analyser.getByteTimeDomainData(buffer as Uint8Array<ArrayBuffer>);
    let sumSq = 0;
    for (let i = 0; i < buffer.length; i++) {
      const normalized = (buffer[i] - 128) / 128;
      sumSq += normalized * normalized;
    }
    const rms = Math.sqrt(sumSq / buffer.length);
    return Math.min(1, rms * 3.2);
  }

  getAudioLevels(): { mixLevel: number; micLevel: number; micRawDb: number; micGateOpen: boolean } {
    return {
      mixLevel: this.readRmsLevel(this.mixAnalyser, this.mixSamples),
      micLevel: this.micEnabled && !this.micMuted ? this.readRmsLevel(this.micAnalyser, this.micSamples) : 0,
      micRawDb: this.micEnabled ? this.micRawDb : -75,
      micGateOpen: this.micGateOpen,
    };
  }

  async playTestChime(): Promise<void> {
    if (this.sneakyMuted) return;
    const ctx = await this.ensureContextReady();

    const now = ctx.currentTime;
    const freqs = [587.33, 880];
    freqs.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now + idx * 0.11);
      gain.gain.setValueAtTime(0.001, now + idx * 0.11);
      gain.gain.exponentialRampToValueAtTime(0.24, now + idx * 0.11 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.11 + 0.28);
      osc.connect(gain);
      gain.connect(this.masterGain!);
      osc.start(now + idx * 0.11);
      osc.stop(now + idx * 0.11 + 0.3);
    });
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify() {
    for (const listener of this.listeners) {
      listener();
    }
  }

  private startTicker() {
    if (this.rafId !== null) return;
    const tick = () => {
      if (this.activeInstances.size === 0) {
        this.rafId = null;
        this.notify();
        return;
      }
      this.notify();
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  setMasterVolume(vol: number) {
    this.masterVolume = Math.max(0, Math.min(1.5, vol));
    if (this.masterGain && this.ctx && !this.sneakyMuted) {
      this.masterGain.gain.setTargetAtTime(this.masterVolume, this.ctx.currentTime, 0.015);
    }
  }

  setSneakyMuted(muted: boolean) {
    this.sneakyMuted = muted;
    if (muted) {
      this.stopAll();
    }
    if (this.sinkAudioEl) {
      this.sinkAudioEl.muted = muted;
      if (!muted && this.outputDeviceId && this.sinkStatus === 'connected') {
        void this.sinkAudioEl.play().catch(() => {});
      }
    }
    if (this.masterGain && this.ctx) {
      const target = muted ? 0 : this.masterVolume;
      this.masterGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.005);
    }
    this.updateMicGain();
  }

  async getFromIndexedDb(blobId: string): Promise<CachedAudioEntry | null> {
    const inMem = this.rawCache.get(blobId);
    if (inMem) return inMem;

    try {
      const db = await this.openDb();
      return await new Promise<CachedAudioEntry | null>((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.get(blobId);
        req.onsuccess = () => {
          const result = req.result as CachedAudioEntry | undefined;
          if (result) {
            this.rawCache.set(blobId, result);
            resolve(result);
          } else {
            resolve(null);
          }
        };
        req.onerror = () => resolve(null);
      });
    } catch {
      return null;
    }
  }

  async saveToCache(blobId: string, bytes: Uint8Array, mimeType: string): Promise<void> {
    const entry: CachedAudioEntry = { blobId, bytes, mimeType };
    this.rawCache.set(blobId, entry);
    try {
      const db = await this.openDb();
      await new Promise<void>((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(entry);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch {
      // Ignore IndexedDB quota/private-mode errors
    }
  }

  async removeFromCache(blobId: string): Promise<void> {
    this.rawCache.delete(blobId);
    this.decodedBuffers.delete(blobId);
    this.bufferNormGainCache.delete(blobId);
    try {
      const db = await this.openDb();
      await new Promise<void>((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).delete(blobId);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch {
      // Ignore
    }
  }

  async decodeAudioBytes(blobId: string, bytes: Uint8Array): Promise<AudioBuffer> {
    const existing = this.decodedBuffers.get(blobId);
    if (existing) return existing;

    const ctx = this.ensureContext();
    const copy = bytes.slice().buffer;
    const decoded = await ctx.decodeAudioData(copy);
    this.decodedBuffers.set(blobId, decoded);
    return decoded;
  }

  isPadCached(blobId: string): boolean {
    return this.decodedBuffers.has(blobId) || this.rawCache.has(blobId);
  }

  async triggerPad(options: {
    padId: string;
    blobId: string;
    volume: number;
    playbackMode: PlaybackMode;
    loop: boolean;
    loadBytes: () => Promise<{ bytes: Uint8Array; mimeType: string }>;
  }): Promise<boolean> {
    if (this.sneakyMuted) {
      return false;
    }

    const { padId, blobId, volume, playbackMode, loop, loadBytes } = options;

    const currentInstances = this.activeInstances.get(padId) || [];
    if (playbackMode === 'pause' && currentInstances.length > 0) {
      this.pausePad(padId);
      return false;
    }

    if (playbackMode === 'toggle' && currentInstances.length > 0) {
      this.stopPad(padId);
      return false;
    }

    if (playbackMode === 'restart' && currentInstances.length > 0) {
      this.stopPad(padId);
    }

    let resumeOffset = 0;
    if (playbackMode === 'pause') {
      const paused = this.pausedStates.get(padId);
      if (paused) {
        resumeOffset = paused.offsetSec;
        this.pausedStates.delete(padId);
      }
    } else {
      this.pausedStates.delete(padId);
    }

    let buffer = this.decodedBuffers.get(blobId);
    if (!buffer) {
      let cached = await this.getFromIndexedDb(blobId);
      if (!cached) {
        const loaded = await loadBytes();
        await this.saveToCache(blobId, loaded.bytes, loaded.mimeType);
        cached = { blobId, bytes: loaded.bytes, mimeType: loaded.mimeType };
      }
      buffer = await this.decodeAudioBytes(blobId, cached.bytes);
    }

    const safeOffset =
      resumeOffset > 0 && resumeOffset < Math.max(0.01, buffer.duration - 0.02)
        ? resumeOffset
        : 0;

    const ctx = await this.ensureContextReady();
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = loop;

    const gainNode = ctx.createGain();
    const normFactor = this.soundNormalizeEnabled
      ? this.getBufferNormalizationGain(blobId, buffer)
      : 1;
    gainNode.gain.value = Math.max(0, Math.min(4.0, volume * normFactor));

    source.connect(gainNode);
    gainNode.connect(this.masterGain!);

    const instance: ActiveInstance = {
      padId,
      source,
      gainNode,
      startedAt: ctx.currentTime,
      startOffsetSec: safeOffset,
      durationSec: buffer.duration,
      loop,
    };

    const list = this.activeInstances.get(padId) || [];
    list.push(instance);
    this.activeInstances.set(padId, list);

    source.onended = () => {
      const instances = this.activeInstances.get(padId);
      if (!instances) return;
      const filtered = instances.filter((item) => item !== instance);
      if (filtered.length === 0) {
        this.activeInstances.delete(padId);
      } else {
        this.activeInstances.set(padId, filtered);
      }
      this.notify();
    };

    source.start(0, safeOffset);
    this.startTicker();
    this.notify();
    return safeOffset === 0;
  }

  pausePad(padId: string) {
    const instances = this.activeInstances.get(padId);
    if (!instances || instances.length === 0 || !this.ctx) return;

    const latest = instances[instances.length - 1];
    const dur = Math.max(0.01, latest.durationSec);
    const rawElapsed = Math.max(0, this.ctx.currentTime - latest.startedAt) + latest.startOffsetSec;
    const positionSec = latest.loop ? rawElapsed % dur : Math.min(dur, rawElapsed);

    for (const inst of instances) {
      try {
        inst.source.onended = null;
        inst.source.stop();
        inst.source.disconnect();
        inst.gainNode.disconnect();
      } catch {
        // Ignore already-stopped source
      }
    }
    this.activeInstances.delete(padId);

    if (positionSec > 0.02 && (latest.loop || positionSec < dur - 0.03)) {
      this.pausedStates.set(padId, {
        offsetSec: positionSec,
        durationSec: dur,
      });
    } else {
      this.pausedStates.delete(padId);
    }

    this.notify();
  }

  stopPad(padId: string) {
    const instances = this.activeInstances.get(padId);
    const hadPause = this.pausedStates.delete(padId);
    if (!instances && !hadPause) return;
    if (instances) {
      for (const inst of instances) {
        try {
          inst.source.onended = null;
          inst.source.stop();
          inst.source.disconnect();
          inst.gainNode.disconnect();
        } catch {
          // Ignore already-stopped source
        }
      }
      this.activeInstances.delete(padId);
    }
    this.notify();
  }

  stopAll() {
    this.pausedStates.clear();
    for (const padId of Array.from(this.activeInstances.keys())) {
      this.stopPad(padId);
    }
    this.notify();
  }

  getPadPlaybackState(padId: string): {
    isPlaying: boolean;
    isPaused: boolean;
    progress: number;
    elapsedSec: number;
  } {
    const instances = this.activeInstances.get(padId);
    if (instances && instances.length > 0 && this.ctx) {
      const latest = instances[instances.length - 1];
      const dur = Math.max(0.01, latest.durationSec);
      const rawElapsed = Math.max(0, this.ctx.currentTime - latest.startedAt) + latest.startOffsetSec;
      const elapsedSec = latest.loop ? rawElapsed % dur : Math.min(dur, rawElapsed);
      return {
        isPlaying: true,
        isPaused: false,
        progress: Math.min(1, elapsedSec / dur),
        elapsedSec,
      };
    }

    const paused = this.pausedStates.get(padId);
    if (paused) {
      const dur = Math.max(0.01, paused.durationSec);
      return {
        isPlaying: false,
        isPaused: true,
        progress: Math.min(1, paused.offsetSec / dur),
        elapsedSec: paused.offsetSec,
      };
    }

    return { isPlaying: false, isPaused: false, progress: 0, elapsedSec: 0 };
  }

  getActiveCount(): number {
    return this.activeInstances.size + this.pausedStates.size;
  }

  private openDb(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'blobId' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
}

export const audioEngine = new SoundboardAudioEngine();

export function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function triggerFileDownload(bytes: Uint8Array, mimeType: string, fileName: string) {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
