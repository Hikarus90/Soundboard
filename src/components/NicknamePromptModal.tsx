import React, { useState } from 'react';
import { Dices, Loader2, ShieldCheck, UserCheck, X } from 'lucide-react';
import { VALIDATION_LIMITS } from '../types/soundboard';
import { useI18n } from '../lib/i18n';

interface NicknamePromptModalProps {
  initialNickname?: string;
  initialBio?: string;
  reasonText?: string;
  onClose: () => void;
  onSave: (nickname: string, bio?: string) => Promise<void>;
}

const NICKNAME_PREFIXES = [
  'Synth',
  'Echo',
  'Bass',
  'Vibe',
  'Loop',
  'Neon',
  'Pulse',
  'Sonic',
  'Hika',
  'Drop',
];

const NICKNAME_SUFFIXES = [
  'Mixer',
  'Wave',
  'Rider',
  'Forge',
  'Vault',
  'Craft',
  'Deck',
  'Spark',
  'Lab',
  'Beat',
];

function generateSuggestedNickname(): string {
  const pre = NICKNAME_PREFIXES[Math.floor(Math.random() * NICKNAME_PREFIXES.length)];
  const suf = NICKNAME_SUFFIXES[Math.floor(Math.random() * NICKNAME_SUFFIXES.length)];
  const num = Math.floor(10 + Math.random() * 89);
  return `${pre}${suf}_${num}`;
}

export function NicknamePromptModal({
  initialNickname = '',
  initialBio = '',
  reasonText,
  onClose,
  onSave,
}: NicknamePromptModalProps) {
  const { t } = useI18n();
  const [nickname, setNickname] = useState(initialNickname);
  const [bio, setBio] = useState(initialBio);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = nickname.trim();
    if (clean.length < VALIDATION_LIMITS.NICKNAME_MIN) {
      setError(
        t(
          `Il nickname deve avere almeno ${VALIDATION_LIMITS.NICKNAME_MIN} caratteri.`,
          `Nickname must be at least ${VALIDATION_LIMITS.NICKNAME_MIN} characters.`,
        ),
      );
      return;
    }
    if (!VALIDATION_LIMITS.NICKNAME_REGEX.test(clean)) {
      setError(
        t(
          'Usa solo lettere, numeri, spazi o i simboli . _ -',
          'Use only letters, numbers, spaces, or . _ -',
        ),
      );
      return;
    }

    setSaving(true);
    setError('');
    try {
      await onSave(clean.slice(0, VALIDATION_LIMITS.NICKNAME_MAX), bio.trim());
      onClose();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('Impossibile salvare il nickname.', 'Unable to save nickname.'),
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="nickname-modal-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md bg-[#111319] border border-[#262B38] rounded-2xl overflow-hidden shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#1E222E]">
          <div className="flex items-center gap-3">
            <span className="w-9 h-9 rounded-lg bg-[#1A1412] border border-[#FF6B2C]/35 text-[#FF6B2C] inline-flex items-center justify-center shrink-0">
              <UserCheck className="w-4 h-4" />
            </span>
            <div>
              <h2 id="nickname-modal-title" className="font-display text-base font-bold text-zinc-100">
                {t('Scegli il tuo Nickname pubblico', 'Choose your public nickname')}
              </h2>
              <p className="text-xs text-zinc-400">
                {t(
                  'Identità visibile nella Community di HikaSound',
                  'Identity shown in the HikaSound Community',
                )}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('Chiudi', 'Close')}
            className="w-10 h-10 inline-flex items-center justify-center rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-[#191D28] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {reasonText && (
            <p className="text-xs text-zinc-300 leading-relaxed">{reasonText}</p>
          )}

          <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/8 px-3.5 py-2.5 flex items-start gap-2.5">
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            <p className="text-xs text-emerald-200/90 leading-relaxed">
              {t(
                'Il tuo nome Google e la tua email restano sempre privati. Nella Community e sulle soundboard pubbliche apparirà solo il tuo nickname.',
                'Your Google name and email always stay private. Only your nickname will appear in the Community and on public soundboards.',
              )}
            </p>
          </div>

          {error && (
            <div className="px-3.5 py-2.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs">
              {error}
            </div>
          )}

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label htmlFor="nickname-input" className="block text-xs font-medium text-zinc-300">
                Nickname
              </label>
              <button
                type="button"
                onClick={() => {
                  setNickname(generateSuggestedNickname());
                  setError('');
                }}
                className="text-[11px] font-medium text-[#FF8752] hover:text-[#FFA278] inline-flex items-center gap-1 cursor-pointer"
              >
                <Dices className="w-3.5 h-3.5" />
                {t('Suggerisci alias', 'Suggest alias')}
              </button>
            </div>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-zinc-500 font-mono-tabular">
                @
              </span>
              <input
                id="nickname-input"
                type="text"
                autoFocus
                maxLength={VALIDATION_LIMITS.NICKNAME_MAX}
                value={nickname}
                onChange={(e) => setNickname(e.target.value)}
                placeholder={t('Es. SoundMaker_99', 'e.g. SoundMaker_99')}
                className="w-full h-11 pl-7 pr-3 rounded-lg bg-[#090A0D] border border-[#262B38] text-sm text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-[#FF6B2C]"
              />
            </div>
            <p className="text-[11px] text-zinc-500">
              {t(
                'Da 2 a 32 caratteri · lettere, numeri, spazi, punti o trattini',
                '2 to 32 characters · letters, numbers, spaces, dots, or hyphens',
              )}
            </p>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="bio-input" className="block text-xs font-medium text-zinc-300">
              {t('Bio breve (opzionale)', 'Short bio (optional)')}
            </label>
            <input
              id="bio-input"
              type="text"
              maxLength={VALIDATION_LIMITS.BIO_MAX}
              value={bio}
              onChange={(e) => setBio(e.target.value)}
              placeholder={t('Es. Meme, jingle stream e effetti retro', 'e.g. Memes, stream jingles, and retro FX')}
              className="w-full h-10 px-3 rounded-lg bg-[#090A0D] border border-[#262B38] text-sm text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-[#FF6B2C]"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="h-10 px-4 rounded-lg text-sm text-zinc-400 hover:text-zinc-100 cursor-pointer"
            >
              {t('Annulla', 'Cancel')}
            </button>
            <button
              type="submit"
              disabled={saving}
              className="h-10 px-5 rounded-lg bg-[#FF6B2C] hover:bg-[#FF7E47] text-zinc-950 text-sm font-bold inline-flex items-center gap-2 cursor-pointer disabled:opacity-60"
            >
              {saving && <Loader2 className="w-4 h-4 animate-spin" />}
              {t('Salva Nickname', 'Save Nickname')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
