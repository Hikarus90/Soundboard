import React, { useState } from 'react';
import {
  Check,
  Keyboard,
  Languages,
  Laptop,
  Loader2,
  Play,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  UserCheck,
  X,
} from 'lucide-react';
import { VALIDATION_LIMITS, type PublicProfile } from '../types/soundboard';
import { useI18n } from '../lib/i18n';
import {
  isTauriApp,
  openWindowsSoundSettings,
  type DesktopPreferences,
  type GlobalHotkeyModifier,
} from '../lib/tauriBridge';
import { DevilIcon } from './DevilIcon';

interface SettingsModalProps {
  introEnabled: boolean;
  onToggleIntroEnabled: (enabled: boolean) => void;
  onReplayIntro: () => void;
  desktopPrefs: DesktopPreferences;
  onChangeDesktopPrefs: (next: DesktopPreferences) => void;
  isSignedIn?: boolean;
  publicProfile?: PublicProfile | null;
  onSavePublicProfile?: (nickname: string, bio?: string) => Promise<void>;
  onClose: () => void;
}

export function SettingsModal({
  introEnabled,
  onToggleIntroEnabled,
  onReplayIntro,
  desktopPrefs,
  onChangeDesktopPrefs,
  isSignedIn = false,
  publicProfile,
  onSavePublicProfile,
  onClose,
}: SettingsModalProps) {
  const { lang, setLang, t } = useI18n();
  const inDesktop = isTauriApp();
  const [nickname, setNickname] = useState(publicProfile?.nickname || '');
  const [bio, setBio] = useState(publicProfile?.bio || '');
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileSaved, setProfileSaved] = useState(false);
  const [profileError, setProfileError] = useState('');

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onSavePublicProfile) return;
    const clean = nickname.trim();
    if (clean.length < VALIDATION_LIMITS.NICKNAME_MIN) {
      setProfileError(
        t(
          `Inserisci almeno ${VALIDATION_LIMITS.NICKNAME_MIN} caratteri.`,
          `Enter at least ${VALIDATION_LIMITS.NICKNAME_MIN} characters.`,
        ),
      );
      return;
    }
    if (!VALIDATION_LIMITS.NICKNAME_REGEX.test(clean)) {
      setProfileError(
        t(
          'Usa solo lettere, numeri, spazi o . _ -',
          'Use only letters, numbers, spaces, or . _ -',
        ),
      );
      return;
    }

    setSavingProfile(true);
    setProfileError('');
    setProfileSaved(false);
    try {
      await onSavePublicProfile(clean.slice(0, VALIDATION_LIMITS.NICKNAME_MAX), bio.trim());
      setProfileSaved(true);
    } catch (err) {
      setProfileError(
        err instanceof Error ? err.message : t('Errore salvataggio profilo.', 'Error saving profile.'),
      );
    } finally {
      setSavingProfile(false);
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
        aria-labelledby="settings-modal-title"
        className="w-full max-w-lg bg-[#101217] border border-[#242834] rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-6 py-4 border-b border-[#1D202A] flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3">
            <span className="w-9 h-9 rounded-lg bg-[#171A22] border border-[#262A36] text-[#FF6B2C] inline-flex items-center justify-center shrink-0">
              <Settings className="w-4 h-4" />
            </span>
            <div>
              <h2 id="settings-modal-title" className="font-display text-lg font-bold text-zinc-100">
                {t('Impostazioni', 'Settings')}
              </h2>
              <p className="text-xs text-zinc-400">
                {t(
                  'Lingua, profilo pubblico, desktop Windows e avvio di HikaSound',
                  'Language, public profile, Windows desktop, and startup behavior',
                )}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('Chiudi impostazioni', 'Close settings')}
            className="w-10 h-10 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-[#191C24] inline-flex items-center justify-center cursor-pointer transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5 overflow-y-auto">
          {/* Language Selector */}
          <div className="rounded-xl border border-[#232733] bg-[#14161D] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span className="w-8 h-8 rounded-lg bg-[#171A22] border border-[#262A36] text-[#FF6B2C] inline-flex items-center justify-center shrink-0">
                <Languages className="w-4 h-4" />
              </span>
              <div>
                <span className="font-display text-sm font-semibold text-zinc-100 block">
                  {t('Lingua / Language', 'Language / Lingua')}
                </span>
                <p className="text-xs text-zinc-400">
                  {t('Scegli la lingua dell’interfaccia', 'Choose your interface language')}
                </p>
              </div>
            </div>

            <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-[#0B0D11] border border-[#262B38] shrink-0">
              <button
                type="button"
                onClick={() => setLang('it')}
                className={`h-8 px-3 rounded-md text-xs font-semibold cursor-pointer transition-colors ${
                  lang === 'it'
                    ? 'bg-[#FF6B2C] text-zinc-950'
                    : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                Italiano
              </button>
              <button
                type="button"
                onClick={() => setLang('en')}
                className={`h-8 px-3 rounded-md text-xs font-semibold cursor-pointer transition-colors ${
                  lang === 'en'
                    ? 'bg-[#FF6B2C] text-zinc-950'
                    : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                English
              </button>
            </div>
          </div>

          {/* Windows Desktop (Tauri) Controls */}
          <div className="rounded-xl border border-[#232733] bg-[#14161D] p-4 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span className="w-8 h-8 rounded-lg bg-[#171A22] border border-[#262A36] text-[#5865F2] inline-flex items-center justify-center shrink-0">
                  <Laptop className="w-4 h-4" />
                </span>
                <div>
                  <span className="font-display text-sm font-semibold text-zinc-100 block">
                    {t('App Desktop Windows (Tauri)', 'Windows Desktop App (Tauri)')}
                  </span>
                  <p className="text-xs text-zinc-400">
                    {inDesktop
                      ? t(
                          'In esecuzione come app desktop nativa',
                          'Running as a native desktop app',
                        )
                      : t(
                          'Scorciatoie globali in gioco e routing audio memorizzato',
                          'Global in-game hotkeys and remembered audio routing',
                        )}
                  </p>
                </div>
              </div>
            </div>

            <div className="flex items-start justify-between gap-4 pt-1 border-t border-[#1E222D]">
              <div className="space-y-0.5">
                <span className="text-xs font-semibold text-zinc-200 block">
                  {t(
                    'Ricorda e ricollega uscita audio automaticamente',
                    'Remember and auto-reconnect audio output',
                  )}
                </span>
                <p className="text-[11px] text-zinc-400">
                  {t(
                    'All’avvio ripristina l’ultimo dispositivo salvato (es. VB-Cable) anche se Windows cambia ID.',
                    'Restores your last saved device (e.g. VB-Cable) on launch even if Windows changes its ID.',
                  )}
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={desktopPrefs.autoReconnectRouting}
                aria-label={t(
                  'Ricorda uscita audio automaticamente',
                  'Auto-reconnect saved audio output',
                )}
                onClick={() =>
                  onChangeDesktopPrefs({
                    ...desktopPrefs,
                    autoReconnectRouting: !desktopPrefs.autoReconnectRouting,
                  })
                }
                className={`relative w-11 h-6 rounded-full transition-colors cursor-pointer shrink-0 ${
                  desktopPrefs.autoReconnectRouting ? 'bg-[#FF6B2C]' : 'bg-[#262A36]'
                }`}
              >
                <span
                  className={`block w-4 h-4 rounded-full bg-white shadow transition-transform ${
                    desktopPrefs.autoReconnectRouting ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            <div className="space-y-2.5 pt-2 border-t border-[#1E222D]">
              <div className="flex items-start justify-between gap-4">
                <div className="space-y-0.5">
                  <span className="text-xs font-semibold text-zinc-200 inline-flex items-center gap-1.5">
                    <Keyboard className="w-3.5 h-3.5 text-[#FF6B2C]" />
                    {t(
                      'Scorciatoie globali anche mentre giochi',
                      'Global hotkeys while gaming',
                    )}
                  </span>
                  <p className="text-[11px] text-zinc-400">
                    {t(
                      'Attive nell’app desktop Windows anche quando Discord o un gioco è in primo piano.',
                      'Active in the Windows desktop app even when Discord or a game is focused.',
                    )}
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={desktopPrefs.globalHotkeysEnabled}
                  aria-label={t('Scorciatoie globali', 'Global hotkeys')}
                  onClick={() =>
                    onChangeDesktopPrefs({
                      ...desktopPrefs,
                      globalHotkeysEnabled: !desktopPrefs.globalHotkeysEnabled,
                    })
                  }
                  className={`relative w-11 h-6 rounded-full transition-colors cursor-pointer shrink-0 ${
                    desktopPrefs.globalHotkeysEnabled ? 'bg-[#FF6B2C]' : 'bg-[#262A36]'
                  }`}
                >
                  <span
                    className={`block w-4 h-4 rounded-full bg-white shadow transition-transform ${
                      desktopPrefs.globalHotkeysEnabled ? 'translate-x-6' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>

              {desktopPrefs.globalHotkeysEnabled && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      { id: 'ctrl_shift', labelIt: 'Ctrl+Shift + tasto', labelEn: 'Ctrl+Shift + key' },
                      { id: 'alt', labelIt: 'Alt + tasto', labelEn: 'Alt + key' },
                      { id: 'fn_only', labelIt: 'Solo F1–F12', labelEn: 'F1–F12 only' },
                    ] as { id: GlobalHotkeyModifier; labelIt: string; labelEn: string }[]
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() =>
                        onChangeDesktopPrefs({
                          ...desktopPrefs,
                          globalHotkeyModifier: opt.id,
                        })
                      }
                      className={`h-8 px-2.5 rounded-lg border text-[11px] font-medium cursor-pointer transition-colors ${
                        desktopPrefs.globalHotkeyModifier === opt.id
                          ? 'border-[#FF6B2C]/60 bg-[#FF6B2C]/15 text-[#FF996B]'
                          : 'border-[#262B38] bg-[#0B0D11] text-zinc-400 hover:text-zinc-100'
                      }`}
                    >
                      {t(opt.labelIt, opt.labelEn)}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="pt-2 border-t border-[#1E222D]">
              {inDesktop ? (
                <button
                  type="button"
                  onClick={() => void openWindowsSoundSettings()}
                  className="h-9 px-3.5 rounded-lg border border-[#293042] bg-[#0B0D11] hover:bg-[#191D28] text-xs font-medium text-zinc-200 inline-flex items-center gap-2 cursor-pointer transition-colors"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5 text-[#5865F2]" />
                  {t('Apri impostazioni audio di Windows', 'Open Windows Sound settings')}
                </button>
              ) : (
                <p className="text-[11px] text-zinc-400 leading-relaxed">
                  {t(
                    'L’installer Windows (.exe / .msi) si genera automaticamente con GitHub Actions dopo il push del progetto oppure in locale su Windows con Tauri.',
                    'The Windows installer (.exe / .msi) builds automatically via GitHub Actions after pushing this project, or locally on Windows with Tauri.',
                  )}
                </p>
              )}
            </div>
          </div>

          {/* Public Profile & Nickname Section */}
          {isSignedIn && onSavePublicProfile && (
            <form
              onSubmit={handleSaveProfile}
              className="rounded-xl border border-[#232733] bg-[#14161D] p-4 space-y-3.5"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <span className="w-8 h-8 rounded-lg bg-[#1D1512] border border-[#FF6B2C]/30 text-[#FF6B2C] inline-flex items-center justify-center shrink-0">
                    <UserCheck className="w-4 h-4" />
                  </span>
                  <div>
                    <span className="font-display text-sm font-semibold text-zinc-100 block">
                      {t('Nickname Pubblico', 'Public Nickname')}
                    </span>
                    <p className="text-xs text-zinc-400">
                      {t(
                        'Mostrato nella Community al posto di email e nome Google',
                        'Shown in the Community instead of your email and Google name',
                      )}
                    </p>
                  </div>
                </div>
              </div>

              <div className="rounded-lg border border-emerald-500/20 bg-emerald-500/8 px-3 py-2 flex items-center gap-2 text-[11px] text-emerald-200/90">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span>
                  {t(
                    'Nome reale ed email restano privati e mai condivisi pubblicamente.',
                    'Your real name and email stay private and are never shared publicly.',
                  )}
                </span>
              </div>

              {profileError && (
                <p className="text-xs text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2">
                  {profileError}
                </p>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label htmlFor="settings-nickname" className="text-[11px] font-medium text-zinc-400 block">
                    Nickname (@)
                  </label>
                  <input
                    id="settings-nickname"
                    type="text"
                    maxLength={VALIDATION_LIMITS.NICKNAME_MAX}
                    value={nickname}
                    onChange={(e) => {
                      setNickname(e.target.value);
                      setProfileSaved(false);
                    }}
                    placeholder={t('Es. SoundMaker_99', 'e.g. SoundMaker_99')}
                    className="w-full h-10 px-3 rounded-lg bg-[#0B0D11] border border-[#262B38] text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-[#FF6B2C]"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="settings-bio" className="text-[11px] font-medium text-zinc-400 block">
                    {t('Bio (opzionale)', 'Bio (optional)')}
                  </label>
                  <input
                    id="settings-bio"
                    type="text"
                    maxLength={VALIDATION_LIMITS.BIO_MAX}
                    value={bio}
                    onChange={(e) => {
                      setBio(e.target.value);
                      setProfileSaved(false);
                    }}
                    placeholder={t('Breve descrizione...', 'Short description...')}
                    className="w-full h-10 px-3 rounded-lg bg-[#0B0D11] border border-[#262B38] text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-[#FF6B2C]"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between gap-3 pt-1">
                <span className="text-[11px] text-zinc-500">
                  {publicProfile
                    ? `${t('Attuale', 'Current')}: @${publicProfile.nickname}`
                    : t('Non ancora impostato', 'Not set yet')}
                </span>
                <button
                  type="submit"
                  disabled={savingProfile}
                  className="h-9 px-3.5 rounded-lg bg-[#FF6B2C] hover:bg-[#FF7E47] text-zinc-950 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  {savingProfile ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : profileSaved ? (
                    <Check className="w-3.5 h-3.5" />
                  ) : null}
                  {profileSaved ? t('Salvato', 'Saved') : t('Aggiorna Nickname', 'Update Nickname')}
                </button>
              </div>
            </form>
          )}

          {/* Intro Toggle */}
          <div className="rounded-xl border border-[#232733] bg-[#14161D] p-4 space-y-3">
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-1">
                <span className="font-display text-sm font-semibold text-zinc-100 block">
                  {t('Animazione intro all’avvio', 'Startup intro animation')}
                </span>
                <p className="text-xs text-zinc-400 leading-relaxed">
                  {t(
                    'Mostra la sequenza iniziale di 3 secondi con il logo HikaSound all’apertura dell’app.',
                    'Show the 3-second HikaSound logo sequence when opening the app.',
                  )}
                </p>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={introEnabled}
                aria-label={t('Attiva animazione intro all’avvio', 'Enable startup intro animation')}
                onClick={() => onToggleIntroEnabled(!introEnabled)}
                className={`relative w-12 h-7 rounded-full transition-colors cursor-pointer shrink-0 ${
                  introEnabled ? 'bg-[#FF6B2C]' : 'bg-[#262A36]'
                }`}
              >
                <span
                  className={`block w-5 h-5 rounded-full bg-white shadow transition-transform ${
                    introEnabled ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            <div className="pt-2 border-t border-[#1E222D] flex items-center justify-between gap-3">
              <span className="text-[11px] font-mono-tabular text-zinc-500">
                {t('Stato', 'Status')}: {introEnabled ? t('Attiva', 'Enabled') : t('Disattivata', 'Disabled')}
              </span>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onReplayIntro();
                }}
                className="h-9 px-3 rounded-lg border border-[#292E3C] bg-[#101217] hover:bg-[#191D28] text-xs font-medium text-zinc-200 inline-flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <Play className="w-3.5 h-3.5 text-[#FF6B2C] fill-current" />
                {t('Rivedi intro ora', 'Replay intro now')}
              </button>
            </div>
          </div>

          {/* Quick Reference Card for Naughty Mode */}
          <div className="rounded-xl border border-[#202430] bg-[#111319] p-4 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <span className="w-9 h-9 rounded-lg bg-[#1A1318] border border-rose-500/25 text-rose-400 inline-flex items-center justify-center shrink-0">
                <DevilIcon className="w-4 h-4" />
              </span>
              <div className="min-w-0">
                <p className="font-display text-sm font-semibold text-zinc-100">
                  Naughty Mode
                </p>
                <p className="text-xs text-zinc-400">
                  {t(
                    'Silenzia tutti gli audio e nasconde la schermata istantaneamente',
                    'Instantly mutes all audio and hides the screen',
                  )}
                </p>
              </div>
            </div>
            <span className="font-mono-tabular text-xs text-zinc-300 shrink-0">
              {t('Shift Sx + Dx', 'L/R Shift')}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
