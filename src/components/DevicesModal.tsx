import { useState } from 'react';
import {
  Check,
  Laptop,
  Loader2,
  LogIn,
  Pencil,
  Smartphone,
  Tablet,
  Trash2,
  Unplug,
  X,
} from 'lucide-react';
import type { DeviceSession, DeviceType } from '../types/soundboard';
import { toMillis } from '../lib/soundboardService';
import { useI18n, type Language } from '../lib/i18n';

interface DevicesModalProps {
  devices: DeviceSession[];
  currentDeviceId: string;
  isSignedIn: boolean;
  onRequireSignIn: () => Promise<unknown>;
  onClose: () => void;
  onRenameDevice: (deviceId: string, newName: string) => Promise<void>;
  onDisconnectDevice: (deviceId: string) => Promise<void>;
  onDisconnectMany: (deviceIds: string[]) => Promise<void>;
}

const OBSOLETE_THRESHOLD_MS = 14 * 24 * 60 * 60 * 1000;

function formatRelativeActivity(ms: number, lang: Language): string {
  const isEn = lang === 'en';
  if (!ms) return isEn ? 'Recently active' : 'Attivo di recente';
  const diff = Math.max(0, Date.now() - ms);
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 2) return isEn ? 'Active now' : 'Attivo ora';
  if (minutes < 60) return isEn ? `${minutes} min ago` : `${minutes} min fa`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return isEn
      ? hours === 1
        ? '1 hour ago'
        : `${hours} hours ago`
      : hours === 1
        ? '1 ora fa'
        : `${hours} ore fa`;
  }
  const days = Math.floor(hours / 24);
  return isEn
    ? days === 1
      ? '1 day ago'
      : `${days} days ago`
    : days === 1
      ? '1 giorno fa'
      : `${days} giorni fa`;
}

function DeviceGlyph({ type }: { type: DeviceType }) {
  if (type === 'mobile') return <Smartphone className="w-5 h-5" />;
  if (type === 'tablet') return <Tablet className="w-5 h-5" />;
  return <Laptop className="w-5 h-5" />;
}

export function DevicesModal({
  devices,
  currentDeviceId,
  isSignedIn,
  onRequireSignIn,
  onClose,
  onRenameDevice,
  onDisconnectDevice,
  onDisconnectMany,
}: DevicesModalProps) {
  const { lang, t } = useI18n();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [confirmSelfId, setConfirmSelfId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState('');

  const now = Date.now();
  const isDeviceObsolete = (d: DeviceSession) => {
    if (d.id === currentDeviceId) return false;
    const ms = toMillis(d.lastActiveAt);
    return ms > 0 && now - ms > OBSOLETE_THRESHOLD_MS;
  };

  const obsoleteIds = devices.filter(isDeviceObsolete).map((d) => d.id);
  const otherIds = devices.filter((d) => d.id !== currentDeviceId).map((d) => d.id);

  const startRename = (d: DeviceSession) => {
    setEditingId(d.id);
    setDraftName(d.deviceName);
    setErrorMsg('');
  };

  const handleSaveRename = async (deviceId: string) => {
    if (!draftName.trim()) return;
    setBusyId(deviceId);
    setErrorMsg('');
    try {
      await onRenameDevice(deviceId, draftName.trim());
      setEditingId(null);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : t('Errore durante la rinomina.', 'Error renaming device.'),
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleDisconnectSingle = async (device: DeviceSession) => {
    if (device.id === currentDeviceId && confirmSelfId !== device.id) {
      setConfirmSelfId(device.id);
      return;
    }
    setBusyId(device.id);
    setErrorMsg('');
    try {
      await onDisconnectDevice(device.id);
      if (device.id === currentDeviceId) {
        onClose();
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : t('Impossibile scollegare il dispositivo.', 'Unable to disconnect device.'),
      );
    } finally {
      setBusyId(null);
      setConfirmSelfId(null);
    }
  };

  const handleBulkDisconnect = async (ids: string[]) => {
    if (ids.length === 0) return;
    setBulkBusy(true);
    setErrorMsg('');
    try {
      await onDisconnectMany(ids);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : t('Errore durante la disconnessione multipla.', 'Error disconnecting devices.'),
      );
    } finally {
      setBulkBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="devices-modal-title"
        className="w-full max-w-2xl bg-[#10131B] border border-[#242938] rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[88vh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-6 py-4 border-b border-[#1E2331] flex items-center justify-between gap-4">
          <div>
            <h2 id="devices-modal-title" className="font-display text-lg font-semibold text-zinc-100">
              {t('Dispositivi collegati', 'Connected devices')}
            </h2>
            <p className="text-xs text-zinc-400 mt-0.5">
              {t(
                'Gestisci i browser autorizzati e scollega sessioni indesiderate o obsolete.',
                'Manage authorized browsers and disconnect unwanted or stale sessions.',
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('Chiudi finestra dispositivi', 'Close devices window')}
            className="w-10 h-10 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-[#1A1F2B] inline-flex items-center justify-center cursor-pointer transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-4">
          {errorMsg && (
            <div className="px-4 py-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs">
              {errorMsg}
            </div>
          )}

          {!isSignedIn ? (
            <div className="rounded-xl border border-dashed border-[#272D3D] bg-[#141822] px-6 py-10 text-center space-y-4">
              <div className="w-11 h-11 rounded-xl bg-[#1C212E] border border-[#2A3143] text-amber-400 inline-flex items-center justify-center mx-auto">
                <Laptop className="w-5 h-5" />
              </div>
              <div className="space-y-1 max-w-sm mx-auto">
                <h3 className="font-display text-base font-semibold text-zinc-100">
                  {t('Accedi per gestire i dispositivi', 'Sign in to manage devices')}
                </h3>
                <p className="text-xs text-zinc-400 leading-relaxed">
                  {t(
                    'Dopo l’accesso con Google potrai vedere tutti i computer, tablet e smartphone collegati al tuo account HikaSound e revocarli da remoto.',
                    'After signing in with Google, you can see every computer, tablet, and phone linked to your HikaSound account and revoke them remotely.',
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void onRequireSignIn()}
                className="h-10 px-5 rounded-xl bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold inline-flex items-center gap-2 cursor-pointer transition-colors"
              >
                <LogIn className="w-3.5 h-3.5" />
                {t('Accedi con Google', 'Sign in with Google')}
              </button>
            </div>
          ) : (
            <>
              {(obsoleteIds.length > 0 || otherIds.length > 0) && (
                <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#1D2230]">
                  <span className="text-xs text-zinc-400 font-mono-tabular">
                    {devices.length}{' '}
                    {devices.length === 1
                      ? t('dispositivo attivo', 'active device')
                      : t('dispositivi attivi', 'active devices')}
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    {obsoleteIds.length > 0 && (
                      <button
                        type="button"
                        disabled={bulkBusy}
                        onClick={() => void handleBulkDisconnect(obsoleteIds)}
                        className="h-10 px-3.5 rounded-lg border border-amber-500/30 bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition-colors"
                      >
                        {bulkBusy ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="w-3.5 h-3.5" />
                        )}
                        {t(
                          `Scollega obsoleti (${obsoleteIds.length})`,
                          `Disconnect stale (${obsoleteIds.length})`,
                        )}
                      </button>
                    )}
                    {otherIds.length > 0 && (
                      <button
                        type="button"
                        disabled={bulkBusy}
                        onClick={() => void handleBulkDisconnect(otherIds)}
                        className="h-10 px-3.5 rounded-lg border border-[#282E3F] bg-[#151923] hover:bg-rose-500/10 hover:border-rose-500/30 hover:text-rose-300 text-zinc-300 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition-colors"
                      >
                        <Unplug className="w-3.5 h-3.5" />
                        {t('Scollega tutti gli altri', 'Disconnect all others')}
                      </button>
                    )}
                  </div>
                </div>
              )}

              {devices.length === 0 ? (
                <div className="py-10 text-center text-xs text-zinc-400">
                  {t('Nessun dispositivo registrato al momento.', 'No devices registered yet.')}
                </div>
              ) : (
                <ul className="space-y-2.5">
                  {devices.map((device) => {
                    const isCurrent = device.id === currentDeviceId;
                    const obsolete = isDeviceObsolete(device);
                    const lastMs = toMillis(device.lastActiveAt);
                    const isEditing = editingId === device.id;
                    const isBusy = busyId === device.id;
                    const confirmingSelf = confirmSelfId === device.id;

                    return (
                      <li
                        key={device.id}
                        className={`rounded-xl border p-4 transition-colors ${
                          isCurrent
                            ? 'bg-[#151A25] border-amber-500/35'
                            : 'bg-[#131720] border-[#212636]'
                        }`}
                      >
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                          <div className="flex items-start gap-3.5 min-w-0 flex-1">
                            <span
                              className={`w-10 h-10 rounded-xl border inline-flex items-center justify-center shrink-0 ${
                                isCurrent
                                  ? 'bg-amber-500/15 border-amber-500/30 text-amber-400'
                                  : 'bg-[#1A1F2C] border-[#283044] text-zinc-400'
                              }`}
                            >
                              <DeviceGlyph type={device.deviceType} />
                            </span>

                            <div className="min-w-0 flex-1 space-y-1">
                              {isEditing ? (
                                <form
                                  className="flex items-center gap-2"
                                  onSubmit={(e) => {
                                    e.preventDefault();
                                    void handleSaveRename(device.id);
                                  }}
                                >
                                  <input
                                    type="text"
                                    value={draftName}
                                    onChange={(e) => setDraftName(e.target.value)}
                                    maxLength={80}
                                    autoFocus
                                    className="h-9 px-3 rounded-lg bg-[#0C0F16] border border-amber-500/60 text-xs text-zinc-100 focus:outline-none w-full max-w-[240px]"
                                  />
                                  <button
                                    type="submit"
                                    disabled={isBusy || !draftName.trim()}
                                    aria-label={t('Salva nome dispositivo', 'Save device name')}
                                    className="h-9 w-9 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 inline-flex items-center justify-center cursor-pointer disabled:opacity-50 shrink-0"
                                  >
                                    {isBusy ? (
                                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                    ) : (
                                      <Check className="w-3.5 h-3.5" />
                                    )}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setEditingId(null)}
                                    aria-label={t('Annulla modifica nome', 'Cancel rename')}
                                    className="h-9 w-9 rounded-lg bg-[#1A1F2C] text-zinc-400 hover:text-zinc-100 inline-flex items-center justify-center cursor-pointer shrink-0"
                                  >
                                    <X className="w-3.5 h-3.5" />
                                  </button>
                                </form>
                              ) : (
                                <div className="flex items-center gap-2 min-w-0">
                                  <span className="font-display text-sm font-semibold text-zinc-100 truncate">
                                    {device.deviceName}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => startRename(device)}
                                    aria-label={`${t('Rinomina', 'Rename')} ${device.deviceName}`}
                                    title={t('Rinomina dispositivo', 'Rename device')}
                                    className="w-7 h-7 rounded-md text-zinc-500 hover:text-zinc-200 hover:bg-[#1E2433] inline-flex items-center justify-center cursor-pointer shrink-0"
                                  >
                                    <Pencil className="w-3 h-3" />
                                  </button>
                                </div>
                              )}

                              <p className="text-xs text-zinc-400 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                                <span>{device.browser}</span>
                                <span className="text-zinc-600" aria-hidden="true">·</span>
                                <span>{device.os}</span>
                                <span className="text-zinc-600" aria-hidden="true">·</span>
                                <span className="font-mono-tabular">
                                  {formatRelativeActivity(lastMs, lang)}
                                </span>
                                {isCurrent && (
                                  <>
                                    <span className="text-zinc-600" aria-hidden="true">·</span>
                                    <span className="text-amber-400 font-medium">
                                      {t('Questo dispositivo', 'This device')}
                                    </span>
                                  </>
                                )}
                                {obsolete && (
                                  <>
                                    <span className="text-zinc-600" aria-hidden="true">·</span>
                                    <span className="text-rose-400 font-medium">
                                      {t('Obsoleto', 'Stale')}
                                    </span>
                                  </>
                                )}
                              </p>
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0 sm:self-center">
                            {confirmingSelf && (
                              <button
                                type="button"
                                onClick={() => setConfirmSelfId(null)}
                                className="h-10 px-3 rounded-lg border border-[#282E3F] text-xs text-zinc-400 hover:text-zinc-100 cursor-pointer"
                              >
                                {t('Annulla', 'Cancel')}
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={isBusy || bulkBusy}
                              onClick={() => void handleDisconnectSingle(device)}
                              className={`h-10 px-3.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition-colors ${
                                confirmingSelf
                                  ? 'bg-rose-500 border-rose-500 text-white hover:bg-rose-400'
                                  : 'bg-[#171C27] border-[#293042] text-zinc-200 hover:bg-rose-500/10 hover:border-rose-500/35 hover:text-rose-300'
                              }`}
                            >
                              {isBusy ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Unplug className="w-3.5 h-3.5" />
                              )}
                              {confirmingSelf
                                ? t('Conferma scollegamento', 'Confirm disconnect')
                                : t('Scollega', 'Disconnect')}
                            </button>
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
