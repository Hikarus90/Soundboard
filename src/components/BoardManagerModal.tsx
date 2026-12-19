import React, { useState } from 'react';
import { Globe, Loader2, Lock, Trash2, UserCheck, X } from 'lucide-react';
import {
  normalizeTags,
  SOUND_CATEGORIES,
  VALIDATION_LIMITS,
  type Soundboard,
  type SoundCategory,
} from '../types/soundboard';
import { useI18n } from '../lib/i18n';

export interface BoardFormResult {
  name: string;
  isPublic: boolean;
  description: string;
  category?: SoundCategory | null;
  tags: string[];
}

interface BoardManagerModalProps {
  mode: 'create' | 'rename';
  board?: Soundboard;
  padCount?: number;
  canDelete?: boolean;
  hasPublicProfile?: boolean;
  publicNickname?: string;
  onClose: () => void;
  onSubmit: (data: BoardFormResult) => Promise<void>;
  onDelete?: () => Promise<void>;
}

export function BoardManagerModal({
  mode,
  board,
  padCount = 0,
  canDelete = false,
  hasPublicProfile = false,
  publicNickname,
  onClose,
  onSubmit,
  onDelete,
}: BoardManagerModalProps) {
  const { isEn, t } = useI18n();
  const [name, setName] = useState(board?.name || '');
  const [isPublic, setIsPublic] = useState(Boolean(board?.isPublic));
  const [description, setDescription] = useState(board?.description || '');
  const [category, setCategory] = useState<SoundCategory | ''>(board?.category || '');
  const [tagsInput, setTagsInput] = useState((board?.tags || []).join(', '));
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError(t('Inserisci un nome per la soundboard.', 'Enter a name for the soundboard.'));
      return;
    }
    setSaving(true);
    setError('');
    try {
      await onSubmit({
        name: trimmed.slice(0, VALIDATION_LIMITS.BOARD_NAME_MAX),
        isPublic,
        description: description.trim().slice(0, VALIDATION_LIMITS.BOARD_DESC_MAX),
        category: category || null,
        tags: normalizeTags(tagsInput),
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Operazione non riuscita.', 'Operation failed.'));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!onDelete) return;
    setDeleting(true);
    setError('');
    try {
      await onDelete();
      onClose();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('Impossibile eliminare la board.', 'Unable to delete the board.'),
      );
      setDeleting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="board-modal-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md bg-[#13161F] border border-[#262B38] rounded-2xl overflow-hidden shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-[#222734]">
          <h2 id="board-modal-title" className="font-display text-base font-semibold text-zinc-100">
            {mode === 'create'
              ? t('Nuova Soundboard', 'New Soundboard')
              : t('Impostazioni Soundboard', 'Soundboard Settings')}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('Chiudi', 'Close')}
            className="min-w-[40px] min-h-[40px] inline-flex items-center justify-center rounded-lg text-zinc-400 hover:text-zinc-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {error && (
            <div className="px-3 py-2 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs">
              {error}
            </div>
          )}

          <div className="space-y-1.5">
            <label htmlFor="board-name-input" className="block text-xs font-medium text-zinc-300">
              {t('Nome della board', 'Board name')}
            </label>
            <input
              id="board-name-input"
              type="text"
              maxLength={VALIDATION_LIMITS.BOARD_NAME_MAX}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('Es. Effetti Stream, Meme, Podcast', 'e.g. Stream FX, Memes, Podcast')}
              autoFocus
              className="w-full h-10 px-3 rounded-lg bg-[#0B0D11] border border-[#262B38] text-sm text-zinc-100 focus:outline-none focus:border-[#FF6B2C]"
            />
          </div>

          {/* Category + Tags */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label htmlFor="board-category-input" className="block text-xs font-medium text-zinc-300">
                {t('Categoria', 'Category')}
              </label>
              <select
                id="board-category-input"
                value={category}
                onChange={(e) => setCategory(e.target.value as SoundCategory | '')}
                className="w-full h-10 px-3 rounded-lg bg-[#0B0D11] border border-[#262B38] text-xs text-zinc-100 focus:outline-none focus:border-[#FF6B2C]"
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
              <label htmlFor="board-tags-input" className="block text-xs font-medium text-zinc-300">
                {t('Tag (max 5)', 'Tags (max 5)')}
              </label>
              <input
                id="board-tags-input"
                type="text"
                value={tagsInput}
                onChange={(e) => setTagsInput(e.target.value)}
                placeholder={t('meme, discord, gaming', 'meme, discord, gaming')}
                className="w-full h-10 px-3 rounded-lg bg-[#0B0D11] border border-[#262B38] text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-[#FF6B2C]"
              />
            </div>
          </div>

          {/* Public Visibility Switch */}
          <div className="rounded-xl border border-[#232836] bg-[#0E1017] p-3.5 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-2.5 min-w-0">
                <span
                  className={`w-8 h-8 rounded-lg border inline-flex items-center justify-center shrink-0 mt-0.5 ${
                    isPublic
                      ? 'bg-[#FF6B2C]/15 border-[#FF6B2C]/40 text-[#FF6B2C]'
                      : 'bg-[#171B24] border-[#262B38] text-zinc-400'
                  }`}
                >
                  {isPublic ? <Globe className="w-4 h-4" /> : <Lock className="w-4 h-4" />}
                </span>
                <div>
                  <span className="text-xs font-semibold text-zinc-100 block">
                    {isPublic
                      ? t('Pubblica nella Community', 'Public in Community')
                      : t('Soundboard Privata', 'Private Soundboard')}
                  </span>
                  <p className="text-[11px] text-zinc-400 leading-relaxed mt-0.5">
                    {isPublic
                      ? t(
                          'Gli utenti registrati possono cercarla, riprodurre i suoni e salvarli.',
                          'Signed-in users can search for it, play sounds, and save them.',
                        )
                      : t(
                          'Visibile solo ai tuoi dispositivi collegati.',
                          'Visible only on your connected devices.',
                        )}
                  </p>
                </div>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={isPublic}
                aria-label={t('Rendi pubblica nella Community', 'Make public in Community')}
                onClick={() => setIsPublic((v) => !v)}
                className={`relative w-11 h-6 rounded-full transition-colors cursor-pointer shrink-0 ${
                  isPublic ? 'bg-[#FF6B2C]' : 'bg-[#262A36]'
                }`}
              >
                <span
                  className={`block w-4 h-4 rounded-full bg-white shadow transition-transform ${
                    isPublic ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            {isPublic && (
              <div className="space-y-3 pt-2 border-t border-[#1D212E]">
                <div className="flex items-center gap-2 text-[11px]">
                  <UserCheck className="w-3.5 h-3.5 text-[#FF6B2C] shrink-0" />
                  {hasPublicProfile && publicNickname ? (
                    <span className="text-zinc-300">
                      {t('Autore pubblico', 'Public author')}:{' '}
                      <strong className="text-zinc-100">@{publicNickname}</strong>
                    </span>
                  ) : (
                    <span className="text-amber-300">
                      {t(
                        'Prima di pubblicare ti chiederemo di scegliere un nickname (email e nome restano privati).',
                        'Before publishing, you will be asked to choose a nickname (your email and name stay private).',
                      )}
                    </span>
                  )}
                </div>

                <div className="space-y-1">
                  <label htmlFor="board-desc-input" className="block text-[11px] font-medium text-zinc-400">
                    {t('Descrizione per la Community (opzionale)', 'Community description (optional)')}
                  </label>
                  <textarea
                    id="board-desc-input"
                    rows={2}
                    maxLength={VALIDATION_LIMITS.BOARD_DESC_MAX}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder={t(
                      'Descrivi il tema dei suoni in questa board...',
                      'Describe the theme of sounds on this board...',
                    )}
                    className="w-full px-3 py-2 rounded-lg bg-[#090A0D] border border-[#262B38] text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-[#FF6B2C] resize-none"
                  />
                </div>
              </div>
            )}
          </div>

          <div className="flex items-center justify-between gap-2 pt-2">
            {mode === 'rename' && canDelete && onDelete ? (
              !confirmDelete ? (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  className="h-10 px-3 rounded-lg border border-[#262B38] text-xs font-medium text-rose-400 hover:bg-rose-500/10 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  {t('Elimina board', 'Delete board')}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleDelete}
                  disabled={deleting}
                  className="h-10 px-3 rounded-lg bg-rose-600 text-white text-xs font-semibold hover:bg-rose-500 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {deleting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  {t(`Elimina (${padCount} bottoni)`, `Delete (${padCount} pads)`)}
                </button>
              )
            ) : (
              <span />
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="h-10 px-3.5 rounded-lg text-sm text-zinc-400 hover:text-zinc-100 cursor-pointer"
              >
                {t('Annulla', 'Cancel')}
              </button>
              <button
                type="submit"
                disabled={saving}
                className="h-10 px-4 rounded-lg bg-[#FF6B2C] hover:bg-[#FF7E47] text-zinc-950 text-sm font-bold inline-flex items-center gap-2 cursor-pointer disabled:opacity-60"
              >
                {saving && <Loader2 className="w-4 h-4 animate-spin" />}
                {mode === 'create' ? t('Crea', 'Create') : t('Salva', 'Save')}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
