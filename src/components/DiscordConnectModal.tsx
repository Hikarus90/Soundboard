import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  Headphones,
  Loader2,
  LogOut,
  Mic,
  MicOff,
  Radio,
  RefreshCw,
  Send,
  SlidersHorizontal,
  Sparkles,
  Upload,
  Volume2,
  X,
} from 'lucide-react';
import {
  audioEngine,
  isOutputSelectionSupported,
  isVirtualOutputLabel,
  triggerFileDownload,
  VIRTUAL_CABLE_REGEX,
} from '../lib/audioEngine';
import { auth } from '../lib/firebase';
import { fetchAudioBlobBytes } from '../lib/soundboardService';
import type { DiscordStatusResponse, SoundPad } from '../types/soundboard';
import { tr, useI18n } from '../lib/i18n';
import { isTauriApp, openWindowsSoundSettings } from '../lib/tauriBridge';
import { DiscordAutoSetupCard } from './DiscordAutoSetupCard';

const LEGACY_WEBHOOK_STORAGE_KEY = 'hikasound_discord_webhook_url';

type DiscordTab = 'routing' | 'account' | 'webhook';
type ClientPlatform = 'windows' | 'mac' | 'other';

interface DiscordConnectModalProps {
  pads: SoundPad[];
  isSignedIn: boolean;
  onRequireSignIn: () => Promise<unknown>;
  onClose: () => void;
}

function detectClientPlatform(): ClientPlatform {
  if (typeof navigator === 'undefined') return 'other';
  const ua = `${navigator.userAgent} ${(navigator as { platform?: string }).platform || ''}`.toLowerCase();
  if (ua.includes('win')) return 'windows';
  if (ua.includes('mac')) return 'mac';
  return 'other';
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function isTrustedOAuthOrigin(origin: string): boolean {
  return origin === window.location.origin;
}

async function getFirebaseAuthHeaders(): Promise<Record<string, string>> {
  const currentUser = auth.currentUser;
  if (!currentUser) return {};
  try {
    const token = await currentUser.getIdToken();
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch {
    return {};
  }
}

export function DiscordLogoMark({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
      <path d="M20.317 4.37a19.79 19.79 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.74 19.74 0 0 0 3.677 4.37a.07.07 0 0 0-.032.028C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994a.076.076 0 0 0-.041-.106 13.11 13.11 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.3 12.3 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.84 19.84 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.029zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z" />
    </svg>
  );
}

export function DiscordConnectModal({
  pads,
  isSignedIn,
  onRequireSignIn,
  onClose,
}: DiscordConnectModalProps) {
  const { t } = useI18n();
  const desktop = isTauriApp();
  const [activeTab, setActiveTab] = useState<DiscordTab>('routing');
  const platform = useMemo(() => detectClientPlatform(), []);

  // Audio Output Routing + Live Mic Mixer + Auto-detect Wizard state
  const sinkSupported = isOutputSelectionSupported();
  const [routingConfig, setRoutingConfig] = useState(() => audioEngine.getRoutingConfig());
  const [audioOutputs, setAudioOutputs] = useState<MediaDeviceInfo[]>([]);
  const [audioInputs, setAudioInputs] = useState<MediaDeviceInfo[]>([]);
  const [loadingDevices, setLoadingDevices] = useState(false);
  const [unlockingLabels, setUnlockingLabels] = useState(false);
  const [togglingMic, setTogglingMic] = useState(false);
  const [autoMatchedLabel, setAutoMatchedLabel] = useState('');
  const [showManualSelector, setShowManualSelector] = useState(false);
  const [testingChime, setTestingChime] = useState(false);
  const [routingError, setRoutingError] = useState('');
  const mixMeterRef = useRef<HTMLDivElement | null>(null);
  const micMeterRef = useRef<HTMLDivElement | null>(null);
  const micRawMeterRef = useRef<HTMLDivElement | null>(null);
  const micDbLabelRef = useRef<HTMLSpanElement | null>(null);

  const outputDeviceId = routingConfig.outputDeviceId;
  const localMonitor = routingConfig.localMonitor;

  // Pad selection for Discord Export / Upload / Webhook
  const [selectedPadId, setSelectedPadId] = useState(pads[0]?.id || '');
  const [exportingDiscordMp3, setExportingDiscordMp3] = useState(false);

  // Discord OAuth2 state
  const [status, setStatus] = useState<DiscordStatusResponse | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [connectingOAuth, setConnectingOAuth] = useState(false);
  const [oauthError, setOAuthError] = useState('');
  const [selectedGuildId, setSelectedGuildId] = useState('');
  const [uploadingGuildPad, setUploadingGuildPad] = useState(false);
  const [uploadFeedback, setUploadFeedback] = useState('');
  const [copiedCallback, setCopiedCallback] = useState(false);
  const popupRef = useRef<Window | null>(null);

  // Discord Webhook state (kept in memory only so secret webhook tokens never persist in localStorage)
  const [webhookUrl, setWebhookUrl] = useState('');
  const [sendingWebhook, setSendingWebhook] = useState(false);
  const [webhookFeedback, setWebhookFeedback] = useState('');
  const [webhookError, setWebhookError] = useState('');

  useEffect(() => {
    try {
      localStorage.removeItem(LEGACY_WEBHOOK_STORAGE_KEY);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    return audioEngine.subscribe(() => {
      setRoutingConfig(audioEngine.getRoutingConfig());
    });
  }, []);

  // Animate live RMS level bars via DOM refs while Setup Rapido is open
  useEffect(() => {
    if (activeTab !== 'routing') return;
    let raf = 0;
    const renderLevels = () => {
      const { mixLevel, micLevel, micRawDb } = audioEngine.getAudioLevels();
      if (mixMeterRef.current) {
        mixMeterRef.current.style.width = `${Math.round(mixLevel * 100)}%`;
      }
      if (micMeterRef.current) {
        micMeterRef.current.style.width = `${Math.round(micLevel * 100)}%`;
      }
      if (micRawMeterRef.current) {
        const pct = Math.max(0, Math.min(100, ((micRawDb + 65) / 45) * 100));
        micRawMeterRef.current.style.width = `${Math.round(pct)}%`;
      }
      if (micDbLabelRef.current) {
        micDbLabelRef.current.textContent = `${Math.round(micRawDb)} dB`;
      }
      raf = requestAnimationFrame(renderLevels);
    };
    raf = requestAnimationFrame(renderLevels);
    return () => cancelAnimationFrame(raf);
  }, [activeTab]);

  useEffect(() => {
    if (!selectedPadId && pads[0]) {
      setSelectedPadId(pads[0].id);
    }
  }, [pads, selectedPadId]);

  const findBestVirtualOutput = useCallback((outs: MediaDeviceInfo[]) => {
    const candidates = outs.filter((dev) => isVirtualOutputLabel(dev.label || ''));
    return (
      candidates.find((d) => d.deviceId !== 'default' && d.deviceId !== 'communications') ||
      candidates[0]
    );
  }, []);

  const detectedVirtualCable = useMemo(
    () => findBestVirtualOutput(audioOutputs),
    [audioOutputs, findBestVirtualOutput],
  );

  // Exclude virtual cables from physical mic choices to avoid feedback/echo loops
  const physicalMicrophones = useMemo(
    () => audioInputs.filter((dev) => !VIRTUAL_CABLE_REGEX.test(dev.label || '')),
    [audioInputs],
  );

  const selectedOutputDevice = useMemo(
    () => audioOutputs.find((d) => d.deviceId === outputDeviceId),
    [audioOutputs, outputDeviceId],
  );

  const refreshOutputDevices = useCallback(
    async (autoConnectVirtual = true, silent = false) => {
      if (!navigator.mediaDevices?.enumerateDevices) return;
      if (!silent) setLoadingDevices(true);
      try {
        const list = await navigator.mediaDevices.enumerateDevices();
        const outs = list.filter((d) => d.kind === 'audiooutput');
        const ins = list.filter((d) => d.kind === 'audioinput');
        setAudioOutputs(outs);
        setAudioInputs(ins);

        if (autoConnectVirtual && isOutputSelectionSupported()) {
          const cable = findBestVirtualOutput(outs);
          const cfg = audioEngine.getRoutingConfig();
          const currentDev = outs.find((d) => d.deviceId === cfg.outputDeviceId);
          const currentIsVirtual = Boolean(currentDev && isVirtualOutputLabel(currentDev.label));

          if (cable) {
            if (!currentIsVirtual || cfg.sinkStatus !== 'connected' || cfg.outputDeviceId !== cable.deviceId) {
              setAutoMatchedLabel(cable.label || tr('Cavo virtuale rilevato', 'Virtual cable detected'));
              await audioEngine.setOutputDevice(cable.deviceId, cable.label).catch(() => {});
            }
          } else if (cfg.outputDeviceId && !currentIsVirtual && outs.some((d) => Boolean(d.label))) {
            // Clear stale/headset sink so live mic can never accidentally route into the user's headphones
            await audioEngine.setOutputDevice('').catch(() => {});
          }
        }
      } catch {
        if (!silent) {
          setRoutingError(
            tr(
              'Impossibile leggere i dispositivi audio del browser.',
              'Unable to read browser audio devices.',
            ),
          );
        }
      } finally {
        if (!silent) setLoadingDevices(false);
      }
    },
    [findBestVirtualOutput],
  );

  const unlockDeviceLabels = async () => {
    if (!navigator.mediaDevices?.getUserMedia) return;
    setUnlockingLabels(true);
    setRoutingError('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      for (const t of stream.getTracks()) t.stop();
      await refreshOutputDevices(true);
    } catch {
      setRoutingError(
        tr(
          'Consenti l’accesso temporaneo al microfono per rilevare il cavo audio virtuale.',
          'Allow temporary microphone access to detect the virtual audio cable.',
        ),
      );
    } finally {
      setUnlockingLabels(false);
    }
  };

  const fetchDiscordStatus = useCallback(async () => {
    setLoadingStatus(true);
    try {
      const authHeaders = await getFirebaseAuthHeaders();
      const res = await fetch('/api/discord/status', {
        credentials: 'include',
        headers: authHeaders,
      });
      if (!res.ok) throw new Error('Errore stato Discord');
      const data = (await res.json()) as DiscordStatusResponse;
      setStatus(data);
      if (data.guilds.length > 0) {
        const manageable = data.guilds.find((g) => g.canManageExpressions) || data.guilds[0];
        setSelectedGuildId((prev) =>
          prev && data.guilds.some((g) => g.id === prev) ? prev : manageable.id,
        );
      }
    } catch {
      // ignore initial status fetch errors
    } finally {
      setLoadingStatus(false);
    }
  }, []);

  useEffect(() => {
    void refreshOutputDevices(true);
    void fetchDiscordStatus();

    const mediaDevices = navigator.mediaDevices;
    const handleDeviceChange = () => {
      void refreshOutputDevices(true, true);
    };
    mediaDevices?.addEventListener?.('devicechange', handleDeviceChange);
    return () => {
      mediaDevices?.removeEventListener?.('devicechange', handleDeviceChange);
    };
  }, [refreshOutputDevices, fetchDiscordStatus, isSignedIn]);

  // Silent fallback polling while Setup Rapido is open and virtual cable isn't connected yet
  useEffect(() => {
    if (activeTab !== 'routing' || routingConfig.isVirtualSinkConnected) return;
    const poll = window.setInterval(() => {
      void refreshOutputDevices(true, true);
    }, 2500);
    return () => window.clearInterval(poll);
  }, [activeTab, routingConfig.isVirtualSinkConnected, refreshOutputDevices]);

  // Listen for Discord OAuth popup completion
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!isTrustedOAuthOrigin(event.origin)) return;
      if (popupRef.current && event.source !== popupRef.current) return;
      const data = event.data as { type?: string; error?: string } | null;
      if (!data?.type) return;
      if (data.type === 'OAUTH_AUTH_SUCCESS') {
        setConnectingOAuth(false);
        setOAuthError('');
        void fetchDiscordStatus();
      } else if (data.type === 'OAUTH_AUTH_ERROR') {
        setConnectingOAuth(false);
        setOAuthError(data.error || tr('Connessione a Discord non riuscita.', 'Failed to connect to Discord.'));
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [fetchDiscordStatus]);

  // Poll popup close status as fallback in case postMessage wasn't received
  useEffect(() => {
    if (!connectingOAuth) return;
    const timer = window.setInterval(() => {
      if (popupRef.current && popupRef.current.closed) {
        popupRef.current = null;
        setConnectingOAuth(false);
        void fetchDiscordStatus();
      }
    }, 500);
    return () => window.clearInterval(timer);
  }, [connectingOAuth, fetchDiscordStatus]);

  const handleSelectOutput = async (deviceId: string) => {
    setRoutingError('');
    setAutoMatchedLabel('');
    try {
      await audioEngine.setOutputDevice(deviceId);
    } catch (err) {
      setRoutingError(
        err instanceof Error
          ? err.message
          : tr(
              'Il browser non ha permesso il cambio di uscita audio su questo dispositivo.',
              'The browser did not allow switching audio output to this device.',
            ),
      );
    }
  };

  const handleToggleMonitor = (enabled: boolean) => {
    audioEngine.setLocalMonitor(enabled);
  };

  const handleToggleMicPassthrough = async (enabled: boolean, preferredId?: string) => {
    setTogglingMic(true);
    setRoutingError('');
    try {
      let targetId = preferredId;
      if (enabled && !targetId) {
        const currentId = routingConfig.micDeviceId;
        const currentValid = physicalMicrophones.some((m) => m.deviceId === currentId);
        targetId = currentValid ? currentId : physicalMicrophones[0]?.deviceId || '';
      }
      await audioEngine.setMicPassthrough(enabled, targetId);
      if (enabled) {
        await refreshOutputDevices(false);
      }
    } catch (err) {
      setRoutingError(
        err instanceof Error
          ? err.message
          : tr(
              'Impossibile attivare il microfono fisico verso Discord.',
              'Unable to enable your physical microphone for Discord.',
            ),
      );
    } finally {
      setTogglingMic(false);
    }
  };

  const handleTestChime = async () => {
    setTestingChime(true);
    setRoutingError('');
    try {
      if (outputDeviceId && routingConfig.sinkStatus !== 'connected') {
        await audioEngine.setOutputDevice(outputDeviceId).catch(() => {});
      }
      await audioEngine.playTestChime();
    } finally {
      window.setTimeout(() => setTestingChime(false), 350);
    }
  };

  const handleStartDiscordOAuth = async () => {
    if (!isSignedIn || !auth.currentUser) {
      setOAuthError(tr('Accedi prima con il tuo account Google.', 'Sign in with your Google account first.'));
      return;
    }
    setOAuthError('');
    setConnectingOAuth(true);
    try {
      const authHeaders = await getFirebaseAuthHeaders();
      const res = await fetch('/api/discord/url', {
        credentials: 'include',
        headers: authHeaders,
      });
      const data = (await res.json()) as { url?: string; error?: string };
      if (!res.ok || !data.url) {
        throw new Error(data.error || tr('Impossibile avviare il login Discord.', 'Unable to start Discord sign-in.'));
      }
      const popup = window.open(
        data.url,
        'hikasound_discord_oauth',
        'width=520,height=720,menubar=no,toolbar=no,status=no',
      );
      if (!popup) {
        setConnectingOAuth(false);
        setOAuthError(
          tr(
            'Popup bloccato dal browser. Consenti i popup per questo sito e riprova.',
            'Popup blocked by the browser. Allow popups for this site and try again.',
          ),
        );
        return;
      }
      popupRef.current = popup;
    } catch (err) {
      setConnectingOAuth(false);
      setOAuthError(err instanceof Error ? err.message : tr('Errore connessione Discord.', 'Discord connection error.'));
    }
  };

  const handleDiscordLogout = async () => {
    await fetch('/api/discord/logout', { method: 'POST', credentials: 'include' });
    setUploadFeedback('');
    await fetchDiscordStatus();
  };

  const getPadAudioBytes = async (pad: SoundPad) => {
    const cached = await audioEngine.getFromIndexedDb(pad.audioBlobId);
    const data = cached || (await fetchAudioBlobBytes(pad.audioBlobId));
    if (!cached) {
      await audioEngine.saveToCache(pad.audioBlobId, data.bytes, data.mimeType);
    }
    return data.bytes;
  };

  const handleDownloadDiscordReadyMp3 = async () => {
    if (!isSignedIn || !auth.currentUser) {
      await onRequireSignIn();
      return;
    }
    const pad = pads.find((p) => p.id === selectedPadId);
    if (!pad) return;
    setExportingDiscordMp3(true);
    setRoutingError('');
    try {
      const authHeaders = await getFirebaseAuthHeaders();
      const rawBytes = await getPadAudioBytes(pad);
      const res = await fetch('/api/audio/discord-ready', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({ audioBase64: uint8ArrayToBase64(rawBytes) }),
      });
      const data = (await res.json()) as { audioBase64?: string; mimeType?: string; error?: string };
      if (!res.ok || !data.audioBase64) {
        throw new Error(data.error || tr('Errore conversione file Discord.', 'Discord file conversion error.'));
      }
      const cleanName = pad.label.replace(/[^a-zA-Z0-9_\- ]+/g, '').trim() || 'sound';
      triggerFileDownload(base64ToBytes(data.audioBase64), 'audio/mpeg', `${cleanName}_discord_5s.mp3`);
    } catch (err) {
      setRoutingError(
        err instanceof Error ? err.message : tr('Errore esportazione Discord MP3.', 'Discord MP3 export error.'),
      );
    } finally {
      setExportingDiscordMp3(false);
    }
  };

  const handleUploadPadToDiscordGuild = async () => {
    const pad = pads.find((p) => p.id === selectedPadId);
    if (!pad || !selectedGuildId) return;
    setUploadingGuildPad(true);
    setOAuthError('');
    setUploadFeedback('');
    try {
      const authHeaders = await getFirebaseAuthHeaders();
      const rawBytes = await getPadAudioBytes(pad);
      const res = await fetch(
        `/api/discord/guilds/${encodeURIComponent(selectedGuildId)}/soundboard`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders },
          credentials: 'include',
          body: JSON.stringify({
            audioBase64: uint8ArrayToBase64(rawBytes),
            name: pad.label,
            volume: Math.min(1, Math.max(0, pad.volume)),
            emojiName: pad.emoji || undefined,
          }),
        },
      );
      const data = (await res.json()) as { ok?: boolean; name?: string; error?: string };
      if (!res.ok) {
        throw new Error(
          data.error ||
            tr(
              'Impossibile caricare il suono sul server Discord.',
              'Unable to upload sound to the Discord server.',
            ),
        );
      }
      setUploadFeedback(
        tr(
          `"${data.name || pad.label}" aggiunto alla Soundboard nativa del server!`,
          `"${data.name || pad.label}" added to the server’s native Soundboard!`,
        ),
      );
    } catch (err) {
      setOAuthError(err instanceof Error ? err.message : tr('Errore upload su Discord.', 'Discord upload error.'));
    } finally {
      setUploadingGuildPad(false);
    }
  };

  const handleSendWebhook = async () => {
    const pad = pads.find((p) => p.id === selectedPadId);
    if (!pad) return;
    setWebhookError('');
    setWebhookFeedback('');

    setSendingWebhook(true);
    try {
      const authHeaders = await getFirebaseAuthHeaders();
      const rawBytes = await getPadAudioBytes(pad);
      const res = await fetch('/api/discord/webhook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({
          webhookUrl: webhookUrl.trim(),
          audioBase64: uint8ArrayToBase64(rawBytes),
          title: pad.label,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok) {
        throw new Error(data.error || tr('Invio al canale Discord non riuscito.', 'Failed to send to Discord channel.'));
      }
      setWebhookFeedback(
        tr(
          `Clip "${pad.label}" inviata nel canale Discord!`,
          `Clip "${pad.label}" sent to the Discord channel!`,
        ),
      );
    } catch (err) {
      setWebhookError(err instanceof Error ? err.message : tr('Errore invio webhook.', 'Webhook send error.'));
    } finally {
      setSendingWebhook(false);
    }
  };

  const callbackUrl = status?.redirectUri || `${window.location.origin}/auth/callback`;
  const hasUnnamedOutputs = audioOutputs.some((d) => !d.label);

  const driverMeta =
    platform === 'mac'
      ? {
          name: 'BlackHole 2ch',
          downloadUrl: 'https://existential.audio/blackhole/',
          discordMicLabel: 'BlackHole 2ch',
          helperText: t(
            'Gratuito per macOS. Apri il pacchetto .pkg e fai clic su Continua.',
            'Free for macOS. Open the .pkg installer and click Continue.',
          ),
        }
      : {
          name: 'VB-Cable',
          downloadUrl: 'https://vb-audio.com/Cable/',
          discordMicLabel: 'CABLE Output (VB-Audio Virtual Cable)',
          helperText: t(
            'Gratuito per Windows. Estrai lo zip, tasto destro su VBCABLE_Setup → Esegui come amministratore.',
            'Free for Windows. Extract the zip, right-click VBCABLE_Setup → Run as administrator.',
          ),
        };

  const isVirtualCableConnected = Boolean(
    detectedVirtualCable &&
      outputDeviceId === detectedVirtualCable.deviceId &&
      routingConfig.sinkStatus === 'connected',
  );
  const nonVirtualSelectedLabel =
    selectedOutputDevice?.label && !isVirtualOutputLabel(selectedOutputDevice.label)
      ? selectedOutputDevice.label
      : '';

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="discord-modal-title"
        className="w-full max-w-2xl bg-[#101217] border border-[#242834] rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-[#1D202A] flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3">
            <span className="w-10 h-10 rounded-xl bg-[#5865F2]/15 border border-[#5865F2]/35 text-[#7984F8] inline-flex items-center justify-center shrink-0">
              <DiscordLogoMark className="w-5 h-5" />
            </span>
            <div>
              <h2 id="discord-modal-title" className="font-display text-lg font-bold text-zinc-100">
                {t('Collega Discord', 'Connect Discord')}
              </h2>
              <p className="text-xs text-zinc-400">
                {desktop
                  ? t('Fai sentire voce e suoni ai tuoi amici in chiamata', 'Let friends hear your voice and sounds in calls')
                  : t(
                      'Usa i tuoi suoni senza driver in 1 clic oppure collegali in chiamata vocale',
                      'Use your sounds driver-free in 1 click or route them live into voice chat',
                    )}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label={t('Chiudi finestra Discord', 'Close Discord dialog')}
            className="w-10 h-10 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-[#191C24] inline-flex items-center justify-center cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Navigation Tabs (desktop: only the automatic setup, no tabs) */}
        <div className={`px-6 pt-4 shrink-0 ${desktop ? 'hidden' : ''}`}>
          <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-[#090A0D] border border-[#222633]">
            <button
              type="button"
              onClick={() => setActiveTab('routing')}
              className={`h-9 px-3.5 rounded-lg text-xs font-semibold inline-flex items-center gap-2 cursor-pointer transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'routing'
                  ? 'bg-[#5865F2] text-white'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              {t('Setup Rapido', 'Quick Setup')}
            </button>
            {/* Bot upload and webhooks need the HikaSound web server: web version only. */}
            {!isTauriApp() && (
              <>
                <button
                  type="button"
                  onClick={() => setActiveTab('account')}
                  className={`h-9 px-3.5 rounded-lg text-xs font-semibold inline-flex items-center gap-2 cursor-pointer transition-colors whitespace-nowrap shrink-0 ${
                    activeTab === 'account'
                      ? 'bg-[#5865F2] text-white'
                      : 'text-zinc-400 hover:text-zinc-100'
                  }`}
                >
                  <Upload className="w-3.5 h-3.5" />
                  {t('Server Discord (Bot)', 'Discord Server (Bot)')}
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('webhook')}
                  className={`h-9 px-3.5 rounded-lg text-xs font-semibold inline-flex items-center gap-2 cursor-pointer transition-colors whitespace-nowrap shrink-0 ${
                    activeTab === 'webhook'
                      ? 'bg-[#5865F2] text-white'
                      : 'text-zinc-400 hover:text-zinc-100'
                  }`}
                >
                  <Send className="w-3.5 h-3.5" />
                  {t('Invia in Canale', 'Send to Channel')}
                </button>
              </>
            )}
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="p-6 space-y-6 overflow-y-auto">
          {activeTab === 'routing' && (
            <div className="space-y-6">
              {isTauriApp() && <DiscordAutoSetupCard />}
              {routingError && (
                <div className="px-3.5 py-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs">
                  {routingError}
                </div>
              )}

              {!desktop && (
                <>
              {/* PATH 1: ZERO-DRIVER QUICK PATH */}
              <div className="rounded-xl border border-[#282D3B] bg-[#13151C] p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <span className="text-[11px] font-semibold text-[#FF8752] uppercase tracking-wider block">
                      {t('Opzione 1 · Zero Driver da installare', 'Option 1 · No Drivers Needed')}
                    </span>
                    <h3 className="font-display text-base font-bold text-zinc-100">
                      {t('Usa subito nella Soundboard nativa di Discord', 'Use right away in Discord’s native Soundboard')}
                    </h3>
                    <p className="text-xs text-zinc-400 leading-relaxed">
                      {t(
                        'Nessun programma esterno: scarica la clip già pronta (max 5s · < 512 KB) oppure inviala nei tuoi server o canali in un clic.',
                        'No external software: download a ready-to-upload clip (max 5s · < 512 KB) or send it to your servers and channels in one click.',
                      )}
                    </p>
                  </div>
                </div>

                {pads.length === 0 ? (
                  <p className="text-xs text-zinc-500">
                    {t(
                      'Crea almeno un pad nella tua Soundboard per esportarlo o inviarlo su Discord.',
                      'Create at least one pad on your Soundboard to export or send it to Discord.',
                    )}
                  </p>
                ) : (
                  <div className="flex flex-col sm:flex-row gap-2.5">
                    <select
                      aria-label={t('Scegli pad da esportare', 'Choose pad to export')}
                      value={selectedPadId}
                      onChange={(e) => setSelectedPadId(e.target.value)}
                      className="flex-1 h-10 px-3 rounded-lg bg-[#090A0D] border border-[#262B38] text-xs text-zinc-100 focus:outline-none focus:border-[#FF6B2C]"
                    >
                      {pads.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.emoji ? `${p.emoji} ` : ''}{p.label} ({p.durationSec.toFixed(1)}s)
                        </option>
                      ))}
                    </select>

                    <button
                      type="button"
                      disabled={exportingDiscordMp3 || !selectedPadId}
                      onClick={() => void handleDownloadDiscordReadyMp3()}
                      className="h-10 px-4 rounded-lg bg-[#FF6B2C] hover:bg-[#FF7E47] text-zinc-950 text-xs font-bold inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 shrink-0 whitespace-nowrap"
                    >
                      {exportingDiscordMp3 ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Download className="w-3.5 h-3.5" />
                      )}
                      {t('Scarica MP3 Discord (5s)', 'Download Discord MP3 (5s)')}
                    </button>
                  </div>
                )}

                <div className={`pt-2 border-t border-[#1E222E] flex-wrap items-center gap-3 text-xs ${isTauriApp() ? 'hidden' : 'flex'}`}>
                  <span className="text-zinc-400">
                    {t('Oppure invia direttamente online:', 'Or send directly online:')}
                  </span>
                  <button
                    type="button"
                    onClick={() => setActiveTab('account')}
                    className="font-semibold text-[#9CA4FB] hover:text-white inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    {t('Carica sul Server', 'Upload to Server')}
                  </button>
                  <span className="text-zinc-600" aria-hidden="true">·</span>
                  <button
                    type="button"
                    onClick={() => setActiveTab('webhook')}
                    className="font-semibold text-[#9CA4FB] hover:text-white inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                  >
                    <Send className="w-3.5 h-3.5" />
                    {t('Invia in Canale (Webhook)', 'Send to Channel (Webhook)')}
                  </button>
                </div>
              </div>

                </>
              )}
              {/* PATH 2: GUIDED LIVE AUDIO WIZARD */}
              <div className="rounded-xl border border-[#232734] bg-[#13151C] p-5 space-y-4">
                {desktop && (
                  <h3 className="font-display text-base font-bold text-zinc-100">
                    {t('Regolazioni audio (facoltative)', 'Audio adjustments (optional)')}
                  </h3>
                )}
                {!desktop && (
                  <>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <span className="text-[11px] font-semibold text-[#9CA4FB] uppercase tracking-wider block">
                      {t('Opzione 2 · Chiamata Vocale Live', 'Option 2 · Live Voice Chat')} ({platform === 'mac' ? 'macOS' : platform === 'windows' ? 'Windows' : 'Desktop'})
                    </span>
                    <h3 className="font-display text-base font-bold text-zinc-100">
                      {t(
                        'Wizard automatico per far sentire i suoni mentre parli',
                        'Auto-detected wizard to play sounds while you talk',
                      )}
                    </h3>
                    <p className="text-xs text-zinc-400">
                      {t(
                        `Per sicurezza il browser non può installare driver da solo, ma appena installi ${driverMeta.name} lo rileviamo e lo colleghiamo noi automaticamente.`,
                        `For security, browsers can’t install drivers automatically, but as soon as you install ${driverMeta.name} we detect and connect it for you.`,
                      )}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {isTauriApp() && (
                      <button
                        type="button"
                        onClick={() => void openWindowsSoundSettings()}
                        className="h-9 px-3 rounded-lg border border-[#282D3B] bg-[#0B0D11] text-xs text-zinc-200 hover:text-white inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                      >
                        <SlidersHorizontal className="w-3.5 h-3.5 text-[#5865F2]" />
                        {t('Audio Windows', 'Windows Sound')}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void refreshOutputDevices(true)}
                      disabled={loadingDevices}
                      className="h-9 px-3 rounded-lg border border-[#282D3B] bg-[#0B0D11] text-xs text-zinc-300 hover:text-white inline-flex items-center gap-1.5 cursor-pointer shrink-0 whitespace-nowrap"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${loadingDevices ? 'animate-spin' : ''}`} />
                      {t('Aggiorna', 'Refresh')}
                    </button>
                  </div>
                </div>

                  </>
                )}
                {!sinkSupported ? (
                  !desktop && <p className="text-xs text-amber-300 bg-amber-500/10 border border-amber-500/25 rounded-lg px-3.5 py-3">
                    {t(
                      'Il routing diretto verso cavo virtuale funziona su Chrome, Edge e browser Chromium desktop. Su questo dispositivo usa l’Opzione 1 sopra per scaricare i suoni pronti per Discord!',
                      'Direct virtual-cable routing works on desktop Chrome, Edge, and Chromium browsers. On this device, use Option 1 above to download Discord-ready sounds!',
                    )}
                  </p>
                ) : (
                  <div className="space-y-4">
                    {!desktop && (
                      <>
                    {/* Live Status Banner */}
                    {isVirtualCableConnected ? (
                      <div className="rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-4 py-3 space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
                            <div className="min-w-0">
                              <p className="text-xs font-bold text-emerald-200 truncate">
                                {t('Cavo virtuale collegato e attivo', 'Virtual cable connected and active')}
                              </p>
                              <p className="text-[11px] text-emerald-300/80 truncate">
                                {t('Uscita:', 'Output:')} {autoMatchedLabel || detectedVirtualCable?.label}
                              </p>
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => void handleTestChime()}
                            className="h-9 px-3.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer shrink-0 whitespace-nowrap"
                          >
                            <Volume2 className={`w-3.5 h-3.5 ${testingChime ? 'scale-110' : ''}`} />
                            {t('Test Audio su Discord', 'Test Audio on Discord')}
                          </button>
                        </div>

                        {/* Live Signal Meter to VB-Cable */}
                        <div className="space-y-1">
                          <div className="flex items-center justify-between text-[10px] text-emerald-200/80">
                            <span>
                              {t(
                                `Segnale inviato a ${driverMeta.name} (Suoni + Voce)`,
                                `Signal sent to ${driverMeta.name} (Sounds + Voice)`,
                              )}
                            </span>
                            <span className="font-mono-tabular">LIVE</span>
                          </div>
                          <div className="h-1.5 w-full rounded-full bg-black/40 overflow-hidden">
                            <div
                              ref={mixMeterRef}
                              className="h-full rounded-full bg-emerald-400 transition-[width] duration-75"
                              style={{ width: '0%' }}
                            />
                          </div>
                        </div>
                      </div>
                    ) : routingConfig.sinkStatus === 'error' ? (
                      <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-start gap-2.5 min-w-0">
                          <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                          <div className="min-w-0">
                            <p className="text-xs font-bold text-rose-200">
                              {t('Audio non collegato al cavo virtuale', 'Audio not connected to virtual cable')}
                            </p>
                            <p className="text-[11px] text-rose-300/90">
                              {routingConfig.sinkError ||
                                t(
                                  'Riprova a selezionare CABLE Input qui sotto.',
                                  'Try selecting CABLE Input again below.',
                                )}
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleTestChime()}
                          className="h-9 px-3.5 rounded-lg bg-rose-500 hover:bg-rose-400 text-zinc-950 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer shrink-0 whitespace-nowrap"
                        >
                          <Volume2 className="w-3.5 h-3.5" />
                          {t('Riattiva e Testa', 'Reconnect & Test')}
                        </button>
                      </div>
                    ) : (
                      <div className="space-y-3 pt-1">
                        {/* Alert when virtual cable IS detected but not yet bound */}
                        {detectedVirtualCable && !isVirtualCableConnected && (
                          <div className="rounded-lg border border-[#5865F2]/40 bg-[#5865F2]/12 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                            <div className="min-w-0">
                              <p className="text-xs font-bold text-zinc-100">
                                {t('Trovato:', 'Found:')} {detectedVirtualCable.label}
                              </p>
                              <p className="text-[11px] text-zinc-300">
                                {t(
                                  'Clicca per collegare subito la soundboard a Discord.',
                                  'Click to connect your soundboard to Discord right away.',
                                )}
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() => void handleSelectOutput(detectedVirtualCable.deviceId)}
                              className="h-9 px-3.5 rounded-lg bg-[#5865F2] hover:bg-[#4752C4] text-white text-xs font-bold cursor-pointer shrink-0 whitespace-nowrap"
                            >
                              {t('Collega subito', 'Connect now')}
                            </button>
                          </div>
                        )}

                        {/* Alert when a regular headset is selected instead of VB-Cable */}
                        {nonVirtualSelectedLabel && !detectedVirtualCable && (
                          <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 flex items-start gap-2.5 text-[11px] text-amber-200">
                            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                            <span>
                              {t('Uscita attuale:', 'Current output:')} <strong>{nonVirtualSelectedLabel}</strong>.{' '}
                              {t(
                                `Finché non viene rilevato ${driverMeta.name}, i suoni restano nelle tue cuffie e non arrivano su Discord.`,
                                `Until ${driverMeta.name} is detected, sounds stay in your headphones and won’t reach Discord.`,
                              )}
                            </span>
                          </div>
                        )}

                        {/* Step 1: Download Driver */}
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-[#1E222E]">
                          <div className="space-y-0.5">
                            <p className="text-xs font-semibold text-zinc-100">
                              {t(
                                `1. Scarica e installa ${driverMeta.name} (1 minuto, gratuito)`,
                                `1. Download and install ${driverMeta.name} (1 min, free)`,
                              )}
                            </p>
                            <p className="text-[11px] text-zinc-400">
                              {driverMeta.helperText}
                            </p>
                          </div>
                          <a
                            href={driverMeta.downloadUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="h-9 px-3.5 rounded-lg bg-[#5865F2] hover:bg-[#4752C4] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 shrink-0 whitespace-nowrap"
                          >
                            {t(`Scarica ${driverMeta.name}`, `Download ${driverMeta.name}`)}
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                        </div>

                        {/* Step 2: Live Auto-Detect + Honest Browser Diagnostics */}
                        <div className="space-y-2.5 pb-3 border-b border-[#1E222E]">
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                            <div className="space-y-0.5">
                              <p className="text-xs font-semibold text-zinc-100">
                                {t('2. Rilevamento automatico su HikaSound', '2. Automatic detection on HikaSound')}
                              </p>
                              <p className="text-[11px] text-zinc-400">
                                {hasUnnamedOutputs
                                  ? t(
                                      'Consenti una volta la lettura dei nomi audio per agganciare automaticamente il cavo appena installato.',
                                      'Grant audio device permission once so we can automatically hook up the cable after install.',
                                    )
                                  : t(
                                      `In ascolto ogni 2s. Al momento il browser non vede ancora ${driverMeta.name} tra le uscite audio.`,
                                      `Checking every 2s. Your browser does not see ${driverMeta.name} in audio outputs yet.`,
                                    )}
                              </p>
                            </div>

                            {hasUnnamedOutputs ? (
                              <button
                                type="button"
                                onClick={() => void unlockDeviceLabels()}
                                disabled={unlockingLabels}
                                className="h-9 px-3.5 rounded-lg border border-[#5865F2]/45 bg-[#5865F2]/15 hover:bg-[#5865F2]/25 text-xs font-semibold text-[#A3ACFF] inline-flex items-center gap-1.5 cursor-pointer shrink-0 whitespace-nowrap"
                              >
                                {unlockingLabels ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <Headphones className="w-3.5 h-3.5" />
                                )}
                                {unlockingLabels
                                  ? t('Rilevamento...', 'Detecting...')
                                  : t('Rileva dispositivi audio', 'Detect audio devices')}
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => void refreshOutputDevices(true)}
                                disabled={loadingDevices}
                                className="h-9 px-3 rounded-lg border border-[#282D3B] bg-[#0B0D11] hover:border-[#5865F2] text-xs font-semibold text-zinc-200 inline-flex items-center gap-1.5 cursor-pointer shrink-0 whitespace-nowrap"
                              >
                                <RefreshCw className={`w-3.5 h-3.5 ${loadingDevices ? 'animate-spin' : ''}`} />
                                {t('Riprova ora', 'Retry now')}
                              </button>
                            )}
                          </div>

                          {!hasUnnamedOutputs && !detectedVirtualCable && audioOutputs.length > 0 && (
                            <div className="rounded-lg bg-[#0B0D11] border border-[#222633] px-3 py-2.5 text-[11px] text-zinc-400 space-y-1">
                              <p className="text-zinc-200 font-medium">
                                {t(
                                  `Hai già installato ${driverMeta.name} ma non compare?`,
                                  `Already installed ${driverMeta.name} and it doesn’t show up?`,
                                )}
                              </p>
                              <p>
                                {t(
                                  'Su Windows i driver audio richiedono spesso di chiudere e riaprire completamente Chrome/Edge (o riavviare il PC). Controlla anche in Windows → Audio → Riproduzione che CABLE Input sia abilitato.',
                                  'On Windows, audio drivers often require fully restarting Chrome/Edge (or rebooting your PC). Also verify in Windows → Sound → Playback that CABLE Input is enabled.',
                                )}
                              </p>
                              <p className="text-[10px] text-zinc-500 pt-0.5 truncate">
                                {t('Uscite viste ora dal browser', 'Outputs currently seen by browser')} ({audioOutputs.length}):{' '}
                                {audioOutputs
                                  .map((d) => d.label)
                                  .filter(Boolean)
                                  .join(' · ')}
                              </p>
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                      </>
                    )}
                    {/* LIVE MIC PASSTHROUGH MIXER (Fix: talk AND play sounds at the same time) */}
                    <div className="rounded-lg border border-[#252A38] bg-[#0B0D12] p-3.5 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2.5">
                        <div className="space-y-0.5">
                          <p className="text-xs font-semibold text-zinc-100 flex items-center gap-1.5">
                            <Mic className="w-3.5 h-3.5 text-[#7984F8]" />
                            {t('Parla su Discord mentre usi i suoni', 'Talk on Discord while playing sounds')}
                          </p>
                          <p className="text-[11px] text-zinc-400">
                            {t(
                              `Quando imposti ${driverMeta.name} su Discord, attiva qui il tuo microfono reale: voce e suoni usciranno insieme senza eco in cuffia.`,
                              `When Discord uses ${driverMeta.name}, turn on your real mic here so your voice and sounds mix together with no headphone echo.`,
                            )}
                          </p>
                        </div>

                        <button
                          type="button"
                          disabled={togglingMic || (!isVirtualCableConnected && !routingConfig.micEnabled)}
                          onClick={() => void handleToggleMicPassthrough(!routingConfig.micEnabled)}
                          className={`h-9 px-3 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shrink-0 whitespace-nowrap transition-colors ${
                            routingConfig.micEnabled
                              ? 'bg-emerald-500/20 border border-emerald-500/45 text-emerald-200 hover:bg-emerald-500/30'
                              : 'bg-[#5865F2] hover:bg-[#4752C4] text-white'
                          }`}
                        >
                          {togglingMic ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : routingConfig.micEnabled ? (
                            <Mic className="w-3.5 h-3.5" />
                          ) : (
                            <MicOff className="w-3.5 h-3.5" />
                          )}
                          {routingConfig.micEnabled
                            ? t('Microfono attivo', 'Mic active')
                            : t('Attiva microfono', 'Enable mic')}
                        </button>
                      </div>

                      {routingConfig.micError && (
                        <p className="text-[11px] text-rose-300 bg-rose-500/10 border border-rose-500/25 rounded-md px-2.5 py-1.5">
                          {routingConfig.micError}
                        </p>
                      )}

                      <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
                        <select
                          aria-label={t('Scegli microfono fisico', 'Choose physical microphone')}
                          disabled={togglingMic || (!isVirtualCableConnected && !routingConfig.micEnabled)}
                          value={
                            physicalMicrophones.some((m) => m.deviceId === routingConfig.micDeviceId)
                              ? routingConfig.micDeviceId
                              : ''
                          }
                          onChange={(e) => {
                            const nextId = e.target.value;
                            if (!nextId) {
                              void handleToggleMicPassthrough(false);
                              return;
                            }
                            void handleToggleMicPassthrough(true, nextId);
                          }}
                          className="flex-1 h-9 px-2.5 rounded-lg bg-[#13151C] border border-[#262B38] text-xs text-zinc-100 focus:outline-none focus:border-[#5865F2] disabled:opacity-50"
                        >
                          <option value="">{t('Scegli il tuo microfono reale...', 'Choose your real microphone...')}</option>
                          {physicalMicrophones.map((dev, i) => (
                            <option key={dev.deviceId || i} value={dev.deviceId}>
                              {dev.label || `${t('Microfono', 'Microphone')} #${i + 1}`}
                            </option>
                          ))}
                        </select>

                        {routingConfig.micEnabled && (
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => audioEngine.setMicMuted(!routingConfig.micMuted)}
                              aria-label={routingConfig.micMuted ? t('Riattiva microfono', 'Unmute microphone') : t('Silenzia microfono', 'Mute microphone')}
                              className={`h-9 w-9 rounded-lg border inline-flex items-center justify-center cursor-pointer ${
                                routingConfig.micMuted
                                  ? 'border-rose-500/45 bg-rose-500/15 text-rose-300'
                                  : 'border-[#262B38] bg-[#13151C] text-zinc-200 hover:border-[#5865F2]'
                              }`}
                            >
                              {routingConfig.micMuted ? (
                                <MicOff className="w-3.5 h-3.5" />
                              ) : (
                                <Mic className="w-3.5 h-3.5" />
                              )}
                            </button>
                            <input
                              type="range"
                              min={0}
                              max={1.5}
                              step={0.05}
                              aria-label={t('Volume microfono verso Discord', 'Microphone volume to Discord')}
                              value={routingConfig.micMuted ? 0 : routingConfig.micVolume}
                              onChange={(e) => {
                                audioEngine.setMicMuted(false);
                                audioEngine.setMicVolume(Number(e.target.value));
                              }}
                              className="w-20 accent-[#5865F2]"
                            />
                          </div>
                        )}
                      </div>

                      {routingConfig.micEnabled && (
                        <div className="space-y-3 pt-1">
                          {/* Studio Noise Gate (cuts breathing & keyboard noise, keeps voice crisp) */}
                          <div className="rounded-lg border border-[#222736] bg-[#101219] p-3 space-y-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <label className="inline-flex items-center gap-2 text-xs font-semibold text-zinc-100 cursor-pointer select-none">
                                <input
                                  type="checkbox"
                                  checked={routingConfig.micGateEnabled}
                                  onChange={(e) => audioEngine.setMicGateEnabled(e.target.checked)}
                                  className="w-3.5 h-3.5 rounded accent-[#5865F2]"
                                />
                                {t('Noise Gate taglia-respiro (solo microfono)', 'Breath-cutting Noise Gate (mic only)')}
                              </label>
                              <span
                                className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${
                                  routingConfig.micMuted
                                    ? 'bg-rose-500/15 text-rose-300'
                                    : !routingConfig.micGateEnabled || routingConfig.micGateOpen
                                      ? 'bg-emerald-500/15 text-emerald-300'
                                      : 'bg-zinc-800 text-zinc-400'
                                }`}
                              >
                                {routingConfig.micMuted
                                  ? t('Mic muto', 'Mic muted')
                                  : !routingConfig.micGateEnabled
                                    ? t('Gate spento', 'Gate off')
                                    : routingConfig.micGateOpen
                                      ? t('Voce aperta', 'Voice open')
                                      : t('Silenzio (tagliato)', 'Silence (gated)')}
                              </span>
                            </div>

                            {routingConfig.micGateEnabled && (
                              <div className="space-y-1.5">
                                <div className="flex items-center justify-between text-[10px] text-zinc-400">
                                  <span>
                                    {t('Soglia apertura voce:', 'Voice open threshold:')}{' '}
                                    <strong className="text-zinc-200 font-mono-tabular">
                                      {routingConfig.micGateThresholdDb} dB
                                    </strong>
                                  </span>
                                  <span ref={micDbLabelRef} className="font-mono-tabular text-zinc-300">
                                    -75 dB
                                  </span>
                                </div>

                                <div className="relative h-2.5 w-full rounded-full bg-black/60 overflow-hidden">
                                  <div
                                    ref={micRawMeterRef}
                                    className="h-full rounded-full bg-gradient-to-r from-zinc-600 via-[#7984F8] to-emerald-400 transition-[width] duration-75"
                                    style={{ width: '0%' }}
                                  />
                                  <div
                                    className="absolute top-0 bottom-0 w-0.5 bg-amber-300 shadow-[0_0_6px_rgba(252,211,77,0.8)] pointer-events-none"
                                    style={{
                                      left: `${Math.max(0, Math.min(100, ((routingConfig.micGateThresholdDb + 65) / 45) * 100))}%`,
                                    }}
                                  />
                                </div>

                                <input
                                  type="range"
                                  min={-65}
                                  max={-20}
                                  step={1}
                                  aria-label={t('Soglia Noise Gate microfono in dB', 'Microphone Noise Gate threshold in dB')}
                                  value={routingConfig.micGateThresholdDb}
                                  onChange={(e) => audioEngine.setMicGateThresholdDb(Number(e.target.value))}
                                  className="w-full accent-amber-400 cursor-pointer"
                                />
                                <p className="text-[10px] text-zinc-500 leading-relaxed">
                                  {t(
                                    'Respira normalmente e sposta la linea gialla appena a destra della barra: il respiro viene tagliato prima di arrivare su Discord. Filtro antirumore 85 Hz già attivo.',
                                    'Breathe normally and slide the yellow marker just past the bar: breathing is cut before reaching Discord. 85 Hz rumble filter is already active.',
                                  )}
                                </p>
                              </div>
                            )}
                          </div>

                          {/* Post-gate Voice Level Meter */}
                          <div className="space-y-1">
                            <div className="flex items-center justify-between text-[10px] text-zinc-400">
                              <span>
                                {routingConfig.micMuted
                                  ? t(
                                      'Microfono silenziato (solo i suoni vanno su Discord)',
                                      'Mic muted (only sounds go to Discord)',
                                    )
                                  : t('Voce effettiva inviata a Discord', 'Actual voice sent to Discord')}
                              </span>
                              <span className="font-mono-tabular">
                                {Math.round((routingConfig.micMuted ? 0 : routingConfig.micVolume) * 100)}%
                              </span>
                            </div>
                            <div className="h-1.5 w-full rounded-full bg-black/50 overflow-hidden">
                              <div
                                ref={micMeterRef}
                                className="h-full rounded-full bg-[#7984F8] transition-[width] duration-75"
                                style={{ width: '0%' }}
                              />
                            </div>
                          </div>
                        </div>
                      )}

                      {!isVirtualCableConnected && (
                        <p className="text-[11px] text-zinc-500">
                          {t(
                            `Bloccato per sicurezza finché non è collegato ${driverMeta.name} (evita di sentire la tua stessa voce in cuffia).`,
                            `Locked for safety until ${driverMeta.name} is connected (prevents hearing your own voice in your headphones).`,
                          )}
                        </p>
                      )}
                    </div>

                    {/* SOUNDBOARD NORMALIZATION & BOOST (separate from microphone!) */}
                    <div className="rounded-lg border border-[#252A38] bg-[#0B0D12] p-3.5 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="space-y-0.5">
                          <label className="inline-flex items-center gap-2 text-xs font-semibold text-zinc-100 cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={routingConfig.soundNormalizeEnabled}
                              onChange={(e) => audioEngine.setSoundNormalizeEnabled(e.target.checked)}
                              className="w-3.5 h-3.5 rounded accent-[#FF6B2C]"
                            />
                            {t(
                              'Normalizza & potenzia suoni bassi (solo Soundboard)',
                              'Normalize & boost quiet sounds (Soundboard only)',
                            )}
                          </label>
                          <p className="text-[11px] text-zinc-400">
                            {t(
                              'Alza automaticamente i pad silenziosi con compressore e limiter anti-distorsione, senza toccare il microfono.',
                              'Automatically lifts quiet pads with a compressor and anti-clipping limiter, without touching your mic.',
                            )}
                          </p>
                        </div>
                        <span className="text-[11px] font-mono-tabular text-[#FF8752] shrink-0">
                          {routingConfig.soundNormalizeEnabled
                            ? `${Math.round(routingConfig.soundBoost * 100)}%`
                            : 'OFF'}
                        </span>
                      </div>

                      {routingConfig.soundNormalizeEnabled && (
                        <div className="flex items-center gap-3 pt-0.5">
                          <span className="text-[10px] text-zinc-400 shrink-0">
                            {t('Boost uscita suoni', 'Sound output boost')}
                          </span>
                          <input
                            type="range"
                            min={1}
                            max={2.5}
                            step={0.05}
                            aria-label={t('Boost uscita soundboard', 'Soundboard output boost')}
                            value={routingConfig.soundBoost}
                            onChange={(e) => audioEngine.setSoundBoost(Number(e.target.value))}
                            className="flex-1 accent-[#FF6B2C] cursor-pointer"
                          />
                          <span className="text-[10px] font-mono-tabular text-zinc-300 w-9 text-right shrink-0">
                            {routingConfig.soundBoost.toFixed(2)}x
                          </span>
                        </div>
                      )}
                    </div>

                    {!desktop && (
                      <>
                    {/* Step 3: Crucial Discord Settings Checklist (Krisp fix!) */}
                    <div className="rounded-lg border border-[#232734] bg-[#0B0D11] p-3.5 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-xs font-semibold text-zinc-100 flex items-center gap-1.5">
                          <Radio className="w-3.5 h-3.5 text-[#7984F8]" />
                          {t(
                            '3 impostazioni obbligatorie su Discord (Voce e Video)',
                            '3 required Discord settings (Voice & Video)',
                          )}
                        </p>
                        <label className="inline-flex items-center gap-2 text-[11px] text-zinc-300 cursor-pointer select-none shrink-0">
                          <input
                            type="checkbox"
                            checked={localMonitor}
                            onChange={(e) => handleToggleMonitor(e.target.checked)}
                            className="w-3.5 h-3.5 rounded accent-[#5865F2]"
                          />
                          {t('Senti suoni anche in cuffia', 'Monitor sounds in headphones')}
                        </label>
                      </div>

                      <ul className="space-y-1.5 text-[11px] text-zinc-300 leading-relaxed">
                        <li className="flex items-start gap-2">
                          <span className="text-[#7984F8] font-bold shrink-0">1.</span>
                          <span>
                            <strong className="text-zinc-100">{t('Dispositivo di ingresso:', 'Input Device:')}</strong>{' '}
                            <span className="text-zinc-200">{driverMeta.discordMicLabel}</span>
                          </span>
                        </li>
                        <li className="flex items-start gap-2">
                          <span className="text-amber-400 font-bold shrink-0">2.</span>
                          <span>
                            <strong className="text-zinc-100">{t('Soppressione del rumore:', 'Noise Suppression:')}</strong>{' '}
                            {t('imposta', 'set to')}{' '}
                            <strong className="text-amber-300">{t('Nessuno', 'None')}</strong> {t('o', 'or')}{' '}
                            <strong className="text-amber-300">Standard</strong> ({t('disattiva', 'disable')}{' '}
                            <strong className="text-zinc-100">Krisp</strong>
                            {t(
                              ', altrimenti blocca i suoni e li taglia come rumore).',
                              ', otherwise it blocks sound effects as background noise).',
                            )}
                          </span>
                        </li>
                        <li className="flex items-start gap-2">
                          <span className="text-[#7984F8] font-bold shrink-0">3.</span>
                          <span>
                            <strong className="text-zinc-100">{t('Sensibilità di ingresso:', 'Input Sensitivity:')}</strong>{' '}
                            {t(
                              'ora che hai il Noise Gate qui sopra, puoi tenere la soglia di Discord bassa (a sinistra) senza far passare il respiro.',
                              'now that the Noise Gate above is active, you can keep Discord’s threshold low (to the left) without letting breathing through.',
                            )}
                          </span>
                        </li>
                      </ul>
                    </div>

                    {/* Advanced / Manual Selector Toggle */}
                    <div className="pt-2 border-t border-[#1E222E]">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => setShowManualSelector((prev) => !prev)}
                          className="text-[11px] font-medium text-zinc-400 hover:text-zinc-200 inline-flex items-center gap-1 cursor-pointer"
                        >
                          {showManualSelector ? (
                            <ChevronUp className="w-3.5 h-3.5" />
                          ) : (
                            <ChevronDown className="w-3.5 h-3.5" />
                          )}
                          {t('Scegli uscita audio manualmente', 'Choose audio output manually')} ({selectedOutputDevice?.label || t('Predefinita di sistema', 'System default')})
                        </button>

                        {!isVirtualCableConnected && (
                          <button
                            type="button"
                            onClick={() => void handleTestChime()}
                            className="h-8 px-3 rounded-lg border border-[#282D3B] bg-[#0B0D11] hover:border-[#5865F2] text-[11px] font-semibold text-zinc-200 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                          >
                            <Volume2 className={`w-3.5 h-3.5 text-[#7984F8] ${testingChime ? 'scale-110' : ''}`} />
                            {t('Test Audio', 'Test Audio')}
                          </button>
                        )}
                      </div>

                      {showManualSelector && (
                        <div className="mt-3">
                          <select
                            aria-label={t('Dispositivo di uscita audio', 'Audio output device')}
                            value={outputDeviceId}
                            onChange={(e) => void handleSelectOutput(e.target.value)}
                            className="w-full h-10 px-3 rounded-lg bg-[#090A0D] border border-[#262B38] text-xs text-zinc-100 focus:outline-none focus:border-[#5865F2]"
                          >
                            <option value="">{t('Uscita predefinita di sistema (Cuffie / Speaker)', 'System default output (Headphones / Speakers)')}</option>
                            {audioOutputs.map((dev, i) => (
                              <option key={dev.deviceId || i} value={dev.deviceId}>
                                {dev.label || `${t('Dispositivo uscita', 'Output device')} #${i + 1}`}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                    </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {activeTab === 'account' && (
            <div className="space-y-4">
              {oauthError && (
                <div className="px-3.5 py-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs">
                  {oauthError}
                </div>
              )}
              {uploadFeedback && (
                <div className="px-3.5 py-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs">
                  {uploadFeedback}
                </div>
              )}

              {!isSignedIn ? (
                <div className="rounded-xl border border-[#232734] bg-[#13151C] p-6 text-center space-y-4">
                  <div className="w-12 h-12 rounded-2xl bg-[#5865F2]/15 border border-[#5865F2]/35 text-[#7984F8] inline-flex items-center justify-center mx-auto">
                    <DiscordLogoMark className="w-6 h-6" />
                  </div>
                  <div className="space-y-1.5 max-w-md mx-auto">
                    <h3 className="font-display text-base font-bold text-zinc-100">
                      {t(
                        'Accedi prima con Google per collegare Discord',
                        'Sign in with Google first to connect Discord',
                      )}
                    </h3>
                    <p className="text-xs text-zinc-400 leading-relaxed">
                      {t(
                        'Per proteggere la tua privacy, l’account Discord viene collegato in modo esclusivo al tuo profilo Google HikaSound.',
                        'To protect your privacy, your Discord account is linked exclusively to your HikaSound Google profile.',
                      )}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void onRequireSignIn()}
                    className="h-11 px-5 rounded-xl bg-[#FF6B2C] hover:bg-[#FF7E47] text-zinc-950 text-xs font-bold inline-flex items-center gap-2 cursor-pointer"
                  >
                    {t('Accedi con Google', 'Sign in with Google')}
                  </button>
                </div>
              ) : loadingStatus ? (
                <div className="py-10 text-center text-xs text-zinc-400 space-y-2">
                  <Loader2 className="w-5 h-5 animate-spin text-[#7984F8] mx-auto" />
                  <p>{t('Verifica connessione Discord...', 'Checking Discord connection...')}</p>
                </div>
              ) : !status?.oauthConfigured ? (
                <div className="rounded-xl border border-amber-500/30 bg-amber-500/8 p-4 space-y-3 text-xs text-zinc-300">
                  <p className="font-display text-sm font-semibold text-amber-200">
                    {t('Configurazione Discord Developer richiesta', 'Discord Developer setup required')}
                  </p>
                  <p className="leading-relaxed text-zinc-300">
                    {t(
                      'Per collegare il tuo account Discord e caricare i suoni direttamente sui server con un clic, aggiungi DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET e (opzionale per l’upload su server) DISCORD_BOT_TOKEN nelle variabili d’ambiente del progetto.',
                      'To link your Discord account and upload sounds directly to servers in one click, add DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET, and (optional for server uploads) DISCORD_BOT_TOKEN to your project environment variables.',
                    )}
                  </p>
                  <div className="space-y-1.5">
                    <span className="text-[11px] font-medium text-zinc-400 block">
                      {t(
                        'Redirect URI da incollare nel Discord Developer Portal → OAuth2:',
                        'Redirect URI to paste in the Discord Developer Portal → OAuth2:',
                      )}
                    </span>
                    <div className="flex items-center gap-2">
                      <code className="flex-1 px-3 py-2 rounded-lg bg-[#090A0D] border border-[#242834] text-[11px] text-zinc-100 truncate font-mono-tabular">
                        {callbackUrl}
                      </code>
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard?.writeText(callbackUrl);
                          setCopiedCallback(true);
                          window.setTimeout(() => setCopiedCallback(false), 1800);
                        }}
                        className="h-9 px-3 rounded-lg border border-[#262B38] bg-[#13151C] text-xs text-zinc-200 inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                      >
                        {copiedCallback ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                        {copiedCallback ? t('Copiato', 'Copied') : t('Copia', 'Copy')}
                      </button>
                    </div>
                  </div>
                </div>
              ) : !status.connected ? (
                <div className="rounded-xl border border-[#232734] bg-[#13151C] p-6 text-center space-y-4">
                  <div className="w-12 h-12 rounded-2xl bg-[#5865F2]/15 border border-[#5865F2]/35 text-[#7984F8] inline-flex items-center justify-center mx-auto">
                    <DiscordLogoMark className="w-6 h-6" />
                  </div>
                  <div className="space-y-1.5 max-w-md mx-auto">
                    <h3 className="font-display text-base font-bold text-zinc-100">
                      {t('Accedi con il tuo account Discord', 'Sign in with your Discord account')}
                    </h3>
                    <p className="text-xs text-zinc-400 leading-relaxed">
                      {t(
                        'Collega Discord per vedere i tuoi server e inviare i tuoi pad HikaSound direttamente nella Soundboard nativa del server.',
                        'Connect Discord to browse your servers and upload your HikaSound pads straight to the server’s native Soundboard.',
                      )}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleStartDiscordOAuth()}
                    disabled={connectingOAuth}
                    className="h-11 px-5 rounded-xl bg-[#5865F2] hover:bg-[#4752C4] text-white text-xs font-bold inline-flex items-center gap-2 cursor-pointer disabled:opacity-60"
                  >
                    {connectingOAuth ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <DiscordLogoMark className="w-4 h-4" />
                    )}
                    {t('Collega Account Discord', 'Connect Discord Account')}
                  </button>
                </div>
              ) : (
                <div className="space-y-4">
                  {/* Connected Account Strip */}
                  <div className="rounded-xl border border-[#262A38] bg-[#13151C] p-4 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      {status.user?.avatarUrl ? (
                        <img
                          src={status.user.avatarUrl}
                          alt={status.user.username}
                          referrerPolicy="no-referrer"
                          className="w-10 h-10 rounded-full object-cover border border-[#32384B] shrink-0"
                        />
                      ) : (
                        <span className="w-10 h-10 rounded-full bg-[#5865F2] text-white inline-flex items-center justify-center shrink-0">
                          <DiscordLogoMark className="w-5 h-5" />
                        </span>
                      )}
                      <div className="min-w-0">
                        <p className="font-display text-sm font-bold text-zinc-100 truncate">
                          {status.user?.globalName || status.user?.username}
                        </p>
                        <p className="text-xs text-zinc-400 font-mono-tabular truncate">
                          @{status.user?.username} · {status.guilds.length}{' '}
                          {status.guilds.length === 1 ? 'server' : t('server', 'servers')}
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => void handleDiscordLogout()}
                      className="h-9 px-3 rounded-lg border border-[#282D3B] bg-[#0B0D11] hover:border-rose-500/40 text-xs text-zinc-300 hover:text-rose-300 inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      {t('Scollega', 'Disconnect')}
                    </button>
                  </div>

                  {/* Guild Soundboard Direct Upload */}
                  <div className="rounded-xl border border-[#232734] bg-[#13151C] p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="font-display text-sm font-semibold text-zinc-100">
                          {t(
                            'Carica pad nella Soundboard del Server Discord',
                            'Upload pad to Discord Server Soundboard',
                          )}
                        </h3>
                        <p className="text-xs text-zinc-400 mt-0.5">
                          {t(
                            'La clip verrà ottimizzata automaticamente (max 5s) e aggiunta tra i suoni del server.',
                            'The clip will be optimized automatically (max 5s) and added to the server’s sounds.',
                          )}
                        </p>
                      </div>
                      {status.botInviteUrl && (
                        <a
                          href={status.botInviteUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="h-8 px-3 rounded-lg border border-[#5865F2]/40 bg-[#5865F2]/12 text-[11px] font-semibold text-[#9CA4FB] hover:bg-[#5865F2]/20 inline-flex items-center gap-1.5 shrink-0"
                        >
                          {t('Invita Bot nel Server', 'Invite Bot to Server')}
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>

                    {!status.botConfigured ? (
                      <p className="text-xs text-amber-300 bg-amber-500/10 border border-amber-500/25 rounded-lg px-3 py-2.5">
                        {t(
                          'Aggiungi DISCORD_BOT_TOKEN nei Secrets del server e invita il bot nel tuo server Discord per abilitare il caricamento diretto.',
                          'Add DISCORD_BOT_TOKEN to your server secrets and invite the bot to your Discord server to enable direct uploads.',
                        )}
                      </p>
                    ) : pads.length === 0 ? (
                      <p className="text-xs text-zinc-500">
                        {t('Crea prima almeno un pad nella tua Soundboard.', 'Create at least one pad on your Soundboard first.')}
                      </p>
                    ) : status.guilds.length === 0 ? (
                      <p className="text-xs text-zinc-500">
                        {t('Nessun server Discord trovato per questo account.', 'No Discord servers found for this account.')}
                      </p>
                    ) : (
                      <div className="space-y-2.5">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          <select
                            aria-label={t('Server Discord di destinazione', 'Destination Discord server')}
                            value={selectedGuildId}
                            onChange={(e) => setSelectedGuildId(e.target.value)}
                            className="h-10 px-3 rounded-lg bg-[#090A0D] border border-[#262B38] text-xs text-zinc-100 focus:outline-none focus:border-[#5865F2]"
                          >
                            {status.guilds.map((g) => (
                              <option key={g.id} value={g.id}>
                                {g.name} {g.canManageExpressions ? '' : t('(Solo lettura)', '(Read-only)')}
                              </option>
                            ))}
                          </select>

                          <select
                            aria-label={t('Pad da caricare su Discord', 'Pad to upload to Discord')}
                            value={selectedPadId}
                            onChange={(e) => setSelectedPadId(e.target.value)}
                            className="h-10 px-3 rounded-lg bg-[#090A0D] border border-[#262B38] text-xs text-zinc-100 focus:outline-none focus:border-[#5865F2]"
                          >
                            {pads.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.emoji ? `${p.emoji} ` : ''}{p.label} ({p.durationSec.toFixed(1)}s)
                              </option>
                            ))}
                          </select>
                        </div>

                        <button
                          type="button"
                          disabled={uploadingGuildPad || !selectedGuildId || !selectedPadId}
                          onClick={() => void handleUploadPadToDiscordGuild()}
                          className="w-full h-10 px-4 rounded-xl bg-[#5865F2] hover:bg-[#4752C4] text-white text-xs font-bold inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                        >
                          {uploadingGuildPad ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : (
                            <Upload className="w-4 h-4" />
                          )}
                          {t('Carica sulla Soundboard del Server Discord', 'Upload to Discord Server Soundboard')}
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {activeTab === 'webhook' && (
            <div className="space-y-4">
              {webhookError && (
                <div className="px-3.5 py-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs">
                  {webhookError}
                </div>
              )}
              {webhookFeedback && (
                <div className="px-3.5 py-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs">
                  {webhookFeedback}
                </div>
              )}

              {!isSignedIn ? (
                <div className="rounded-xl border border-[#232734] bg-[#13151C] p-6 text-center space-y-4">
                  <div className="space-y-1.5 max-w-md mx-auto">
                    <h3 className="font-display text-base font-bold text-zinc-100">
                      {t('Accedi prima con Google', 'Sign in with Google first')}
                    </h3>
                    <p className="text-xs text-zinc-400 leading-relaxed">
                      {t(
                        'L’invio diretto ai canali Discord tramite Webhook è riservato agli utenti autenticati. L’URL inserito non viene salvato in memoria locale.',
                        'Direct posting to Discord channels via Webhook is available to signed-in users. Your webhook URL is never stored locally.',
                      )}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void onRequireSignIn()}
                    className="h-11 px-5 rounded-xl bg-[#FF6B2C] hover:bg-[#FF7E47] text-zinc-950 text-xs font-bold inline-flex items-center gap-2 cursor-pointer"
                  >
                    {t('Accedi con Google', 'Sign in with Google')}
                  </button>
                </div>
              ) : (
                <div className="rounded-xl border border-[#232734] bg-[#13151C] p-4 space-y-4">
                  <div>
                    <h3 className="font-display text-sm font-semibold text-zinc-100">
                      {t(
                        'Condividi audio in un canale Discord tramite Webhook',
                        'Share audio to a Discord channel via Webhook',
                      )}
                    </h3>
                    <p className="text-xs text-zinc-400 mt-0.5">
                      {t(
                        'Su Discord: Impostazioni Canale → Integrazioni → Webhook → Nuovo Webhook → Copia URL. Funziona senza alcun bot e l’URL resta solo in questa sessione!',
                        'In Discord: Channel Settings → Integrations → Webhooks → New Webhook → Copy URL. Works with no bot and stays in memory for this session only!',
                      )}
                    </p>
                  </div>

                  <div className="space-y-3">
                    <div className="space-y-1">
                      <label htmlFor="discord-webhook-url" className="text-[11px] font-medium text-zinc-400 block">
                        {t('URL Webhook Discord', 'Discord Webhook URL')}
                      </label>
                      <input
                        id="discord-webhook-url"
                        type="url"
                        value={webhookUrl}
                        onChange={(e) => setWebhookUrl(e.target.value)}
                        placeholder="https://discord.com/api/webhooks/..."
                        className="w-full h-10 px-3 rounded-lg bg-[#090A0D] border border-[#262B38] text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-[#5865F2]"
                      />
                    </div>

                    {pads.length === 0 ? (
                      <p className="text-xs text-zinc-500">
                        {t('Crea prima almeno un pad nella tua Soundboard.', 'Create at least one pad on your Soundboard first.')}
                      </p>
                    ) : (
                      <div className="flex flex-col sm:flex-row gap-2.5">
                        <select
                          aria-label={t('Scegli pad da inviare', 'Choose pad to send')}
                          value={selectedPadId}
                          onChange={(e) => setSelectedPadId(e.target.value)}
                          className="flex-1 h-10 px-3 rounded-lg bg-[#090A0D] border border-[#262B38] text-xs text-zinc-100 focus:outline-none focus:border-[#5865F2]"
                        >
                          {pads.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.emoji ? `${p.emoji} ` : ''}{p.label} ({p.durationSec.toFixed(1)}s)
                            </option>
                          ))}
                        </select>

                        <button
                          type="button"
                          disabled={sendingWebhook || !webhookUrl.trim() || !selectedPadId}
                          onClick={() => void handleSendWebhook()}
                          className="h-10 px-4 rounded-lg bg-[#5865F2] hover:bg-[#4752C4] text-white text-xs font-bold inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 shrink-0"
                        >
                          {sendingWebhook ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Send className="w-3.5 h-3.5" />
                          )}
                          {t('Invia MP3 nel Canale', 'Send MP3 to Channel')}
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
