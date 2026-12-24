import React, { useRef, useState } from 'react';
import { Download, ImagePlus, Loader2, Sticker, Trash2, X } from 'lucide-react';
import { WhatsAppStickerModal } from './WhatsAppStickerModal';
import {
  normalizeTags,
  PAD_COLOR_STYLES,
  PAD_ICONS_LIST,
  SOUND_CATEGORIES,
  VALIDATION_LIMITS,
  type PadColor,
  type PadIcon,
  type PlaybackMode,
  type Soundboard,
  type SoundCategory,
  type SoundPad,
} from '../types/soundboard';
import { compressImageFileToDataUrl, QUICK_PAD_EMOJIS } from '../lib/imageUtils';
import { useI18n } from '../lib/i18n';
import { PadIconSvg } from './PadIconSvg';

interface PadEditModalProps {
  pad: SoundPad;
  boards: Soundboard[];
  onClose: () => void;
  onSave: (
    padId: string,
    updates: {
      boardId: string;
      label: string;
      color: PadColor;
      icon: PadIcon;
      emoji?: string | null;
      imageDataUrl?: string | null;
      hotkey: string;
      volume: number;
      playbackMode: PlaybackMode;
      loop: boolean;
      order: number;
      category?: SoundCategory | null;
      tags?: string[];
    },
  ) => Promise<void>;
  onDelete: (pad: SoundPad) => Promise<void>;
  onDownload: (pad: SoundPad) => Promise<void>;
}

const COLOR_KEYS = Object.keys(PAD_COLOR_STYLES) as PadColor[];

export function PadEditModal({
  pad,
  boards,
  onClose,
  onSave,
  onDelete,
  onDownload,
}: PadEditModalProps) {
  const { isEn, t } = useI18n();
  const [label, setLabel] = useState(pad.label);
  const [boardId, setBoardId] = useState(pad.boardId);
  const [color, setColor] = useState<PadColor>(pad.color);
  const [icon, setIcon] = useState<PadIcon>(pad.icon);
  const [emoji, setEmoji] = useState(pad.emoji || '');
  const [imageDataUrl, setImageDataUrl] = useState(pad.imageDataUrl || '');
  const [imageLoading, setImageLoading] = useState(false);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const [hotkey, setHotkey] = useState(pad.hotkey);
  const [capturingKey, setCapturingKey] = useState(false);
  const [volume, setVolume] = useState(pad.volume);
  const [playbackMode, setPlaybackMode] = useState<PlaybackMode>(pad.playbackMode);
  const [loop, setLoop] = useState(pad.loop);
  const [category, setCategory] = useState<SoundCategory | ''>(pad.category || '');
  const [tagsInput, setTagsInput] = useState((pad.tags || []).join(', '));
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [stickerOpen, setStickerOpen] = useState(false);
  const [error, setError] = useState('');

  const handleImageSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setImageLoading(true);
    setError('');
    try {
      const compressed = await compressImageFileToDataUrl(file);
      setImageDataUrl(compressed);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('Impossibile caricare immagine.', 'Unable to load image.'),
      );
    } finally {
      setImageLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = label.trim();
    if (!trimmed) {
      setError(t('Inserisci un nome per il bottone.', 'Enter a name for the pad.'));
      return;
    }
    setSaving(true);
    setError('');
    try {
      await onSave(pad.id, {
        boardId,
        label: trimmed.slice(0, VALIDATION_LIMITS.LABEL_MAX),
        color,
        icon,
        emoji: emoji.trim().slice(0, VALIDATION_LIMITS.PAD_EMOJI_MAX) || null,
        imageDataUrl: imageDataUrl || null,
        hotkey: hotkey.trim().slice(0, VALIDATION_LIMITS.HOTKEY_MAX),
        volume,
        playbackMode,
        loop,
        order: pad.order,
        category: category || null,
        tags: normalizeTags(tagsInput),
      });
      onClose();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('Errore durante il salvataggio.', 'Error while saving.'),
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    setDeleting(true);
    setError('');
    try {
      await onDelete(pad);
      onClose();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('Impossibile eliminare il bottone.', 'Unable to delete pad.'),
      );
      setDeleting(false);
    }
  };

  const handleDownload = async () => {
    setDownloading(true);
    try {
      await onDownload(pad);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('Errore durante il download.', 'Error while downloading.'),
      );
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="edit-pad-title"
    >
      <div className="w-full max-w-lg bg-[#13161F] border border-[#262B38] rounded-2xl overflow-hidden shadow-2xl">
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#222734]">
          <div>
            <h2 id="edit-pad-title" className="font-display text-lg font-semibold text-zinc-100">
              {t('Personalizza Bottone', 'Customize Pad')}
            </h2>
            <p className="text-xs text-zinc-400 truncate max-w-[320px] mt-0.5">
              {pad.sourceTitle || t('Clip audio', 'Audio clip')} · {pad.durationSec.toFixed(1)}s
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('Chiudi finestra', 'Close dialog')}
            className="min-w-[40px] min-h-[40px] inline-flex items-center justify-center rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-[#1C202B] transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-5 max-h-[80vh] overflow-y-auto">
          {error && (
            <div className="px-3.5 py-2.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-300 text-sm">
              {error}
            </div>
          )}

          {/* Label + Board */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label htmlFor="pad-label" className="block text-xs font-medium text-zinc-300">
                {t('Etichetta bottone', 'Pad label')}
              </label>
              <input
                id="pad-label"
                type="text"
                maxLength={VALIDATION_LIMITS.LABEL_MAX}
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                className="w-full h-10 px-3 rounded-lg bg-[#0B0D11] border border-[#262B38] text-sm text-zinc-100 focus:outline-none focus:border-amber-500"
                placeholder={t('Es. Applauso Epico', 'e.g. Epic Applause')}
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="pad-board" className="block text-xs font-medium text-zinc-300">
                Soundboard
              </label>
              <select
                id="pad-board"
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
          </div>

          {/* Category + Tags */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label htmlFor="pad-category" className="block text-xs font-medium text-zinc-300">
                {t('Categoria', 'Category')}
              </label>
              <select
                id="pad-category"
                value={category}
                onChange={(e) => setCategory(e.target.value as SoundCategory | '')}
                className="w-full h-10 px-3 rounded-lg bg-[#0B0D11] border border-[#262B38] text-xs text-zinc-100 focus:outline-none focus:border-amber-500"
              >
                <option value="">{t('Nessuna (usa categoria board)', 'None (use board category)')}</option>
                {SOUND_CATEGORIES.map((c) => (
                  <option key={c.id} value={c.id}>
                    {isEn ? c.labelEn : c.labelIt}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="pad-tags" className="block text-xs font-medium text-zinc-300">
                {t('Tag (separati da virgola, max 5)', 'Tags (comma-separated, max 5)')}
              </label>
              <input
                id="pad-tags"
                type="text"
                value={tagsInput}
                onChange={(e) => setTagsInput(e.target.value)}
                placeholder={t('meme, risata, discord', 'meme, laugh, discord')}
                className="w-full h-10 px-3 rounded-lg bg-[#0B0D11] border border-[#262B38] text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-amber-500"
              />
            </div>
          </div>

          {/* Color Swatches */}
          <div className="space-y-2">
            <span className="block text-xs font-medium text-zinc-300">
              {t('Colore pad', 'Pad color')}
            </span>
            <div className="grid grid-cols-4 sm:grid-cols-8 gap-2">
              {COLOR_KEYS.map((key) => {
                const c = PAD_COLOR_STYLES[key];
                const colorName = isEn ? c.labelEn : c.label;
                const selected = color === key;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setColor(key)}
                    title={colorName}
                    aria-label={colorName}
                    className={`h-10 rounded-lg border flex items-center justify-center cursor-pointer transition-all ${
                      selected
                        ? 'border-white bg-[#1D2230] scale-[1.03]'
                        : 'border-[#262B38] bg-[#0B0D11] hover:border-zinc-500'
                    }`}
                  >
                    <span className={`w-4 h-4 rounded-full ${c.swatchClass}`} />
                  </button>
                );
              })}
            </div>
          </div>

          {/* Discord-style Pad Image & Emoji */}
          <div className="rounded-xl border border-[#222734] bg-[#0B0D11] p-3.5 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="relative w-12 h-12 rounded-xl border border-[#282E3E] bg-[#13161F] overflow-hidden flex items-center justify-center shrink-0">
                  {imageDataUrl ? (
                    <img src={imageDataUrl} alt="" className="w-full h-full object-cover" />
                  ) : emoji ? (
                    <span className="text-2xl leading-none">{emoji}</span>
                  ) : (
                    <PadIconSvg
                      icon={icon}
                      className={`w-5 h-5 ${PAD_COLOR_STYLES[color].iconAccentClass}`}
                    />
                  )}
                </div>
                <div className="min-w-0">
                  <span className="block text-xs font-medium text-zinc-200">
                    {t('Immagine o Emoji (stile Discord)', 'Image or Emoji (Discord style)')}
                  </span>
                  <span className="block text-[11px] text-zinc-500">
                    {t(
                      'Copertina mostrata direttamente sul tasto della soundboard',
                      'Cover displayed directly on the soundboard pad',
                    )}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <input
                  ref={imageInputRef}
                  type="file"
                  accept="image/*"
                  onChange={handleImageSelected}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={imageLoading}
                  onClick={() => imageInputRef.current?.click()}
                  className="h-9 px-3 rounded-lg border border-[#282E3E] bg-[#141824] hover:border-zinc-500 text-xs font-medium text-zinc-200 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {imageLoading ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <ImagePlus className="w-3.5 h-3.5 text-[#FF6B2C]" />
                  )}
                  {imageDataUrl
                    ? t('Cambia foto', 'Change image')
                    : t('Carica foto', 'Upload image')}
                </button>
                {imageDataUrl && (
                  <button
                    type="button"
                    onClick={() => setImageDataUrl('')}
                    className="h-9 px-2.5 rounded-lg border border-[#282E3E] text-xs text-zinc-400 hover:text-rose-300 cursor-pointer"
                  >
                    {t('Rimuovi', 'Remove')}
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <button
                type="button"
                onClick={() => setEmoji('')}
                className={`h-8 px-2.5 rounded-lg border text-[11px] cursor-pointer ${
                  !emoji
                    ? 'border-[#FF6B2C] bg-[#FF6B2C]/15 text-[#FF996B]'
                    : 'border-[#222734] bg-[#12151E] text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {t('Nessuna', 'None')}
              </button>
              {QUICK_PAD_EMOJIS.map((em) => (
                <button
                  key={em}
                  type="button"
                  onClick={() => setEmoji(em)}
                  className={`w-8 h-8 rounded-lg border text-base flex items-center justify-center cursor-pointer transition-colors ${
                    emoji === em
                      ? 'border-[#FF6B2C] bg-[#FF6B2C]/15'
                      : 'border-[#222734] bg-[#12151E] hover:border-zinc-500'
                  }`}
                >
                  {em}
                </button>
              ))}
              <input
                type="text"
                aria-label={t('Emoji personalizzata', 'Custom emoji')}
                maxLength={6}
                value={emoji}
                onChange={(e) => setEmoji(e.target.value)}
                placeholder={t('Altra...', 'Other...')}
                className="w-16 h-8 px-2 rounded-lg bg-[#12151E] border border-[#222734] text-center text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-[#FF6B2C]"
              />
            </div>
          </div>

          {/* Icon Picker */}
          <div className="space-y-2">
            <span className="block text-xs font-medium text-zinc-300">
              {t('Icona base', 'Base icon')}
            </span>
            <div className="grid grid-cols-5 gap-2">
              {PAD_ICONS_LIST.map((item) => {
                const selected = icon === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setIcon(item.id)}
                    title={isEn ? item.labelEn : item.label}
                    className={`h-10 rounded-lg border flex items-center justify-center gap-1.5 text-xs cursor-pointer transition-colors ${
                      selected
                        ? 'border-amber-500 bg-amber-500/15 text-amber-300'
                        : 'border-[#262B38] bg-[#0B0D11] text-zinc-400 hover:text-zinc-200 hover:border-zinc-600'
                    }`}
                  >
                    <PadIconSvg icon={item.id} className="w-4 h-4" />
                  </button>
                );
              })}
            </div>
          </div>

          {/* Hotkey + Volume */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <span className="block text-xs font-medium text-zinc-300">
                {t('Scorciatoia tastiera (opzionale)', 'Keyboard shortcut (optional)')}
              </span>
              <div className="flex items-center gap-2">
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
                  className={`flex-1 h-10 px-3 rounded-lg border text-left font-mono-tabular text-xs transition-colors cursor-pointer ${
                    capturingKey
                      ? 'border-amber-500 bg-amber-500/10 text-amber-300'
                      : 'border-[#262B38] bg-[#0B0D11] text-zinc-200 hover:border-zinc-500'
                  }`}
                >
                  {capturingKey
                    ? t('Premi un tasto...', 'Press a key...')
                    : hotkey
                      ? `${t('Tasto', 'Key')}: ${hotkey}`
                      : t('Assegna tasto', 'Assign key')}
                </button>
                {hotkey && (
                  <button
                    type="button"
                    onClick={() => setHotkey('')}
                    className="h-10 px-3 rounded-lg border border-[#262B38] bg-[#0B0D11] text-xs text-zinc-400 hover:text-zinc-100 cursor-pointer"
                  >
                    {t('Rimuovi', 'Remove')}
                  </button>
                )}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-zinc-300">{t('Volume pad', 'Pad volume')}</span>
                <span className="font-mono-tabular text-zinc-400">
                  {Math.round(volume * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={1.5}
                step={0.05}
                value={volume}
                onChange={(e) => setVolume(Number(e.target.value))}
                className="w-full h-10 accent-amber-500 cursor-pointer"
              />
            </div>
          </div>

          {/* Playback Mode + Loop */}
          <div className="space-y-2">
            <span className="block text-xs font-medium text-zinc-300">
              {t('Comportamento al clic', 'Click behavior')}
            </span>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { id: 'pause', label: t('Pausa / Play', 'Pause / Play') },
                  { id: 'restart', label: t('Riavvia', 'Restart') },
                  { id: 'toggle', label: 'Play / Stop' },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setPlaybackMode(m.id)}
                  className={`h-10 px-3 rounded-lg border text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    playbackMode === m.id
                      ? 'border-amber-500 bg-amber-500/15 text-amber-300'
                      : 'border-[#262B38] bg-[#0B0D11] text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>

            <label className="flex items-center gap-2.5 pt-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={loop}
                onChange={(e) => setLoop(e.target.checked)}
                className="w-4 h-4 rounded accent-amber-500"
              />
              <span className="text-sm text-zinc-300">
                {t('Ripeti in loop continuo', 'Repeat in continuous loop')}
              </span>
            </label>
          </div>

          {/* Footer actions */}
          <div className="pt-3 border-t border-[#222734] flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleDownload}
                disabled={downloading}
                className="h-10 px-3 rounded-lg border border-[#262B38] bg-[#0B0D11] text-xs font-medium text-zinc-300 hover:text-white hover:border-zinc-500 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {downloading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                {t('Scarica MP3', 'Download MP3')}
              </button>

              <button
                type="button"
                onClick={() => setStickerOpen(true)}
                className="h-10 px-3 rounded-lg border border-emerald-500/40 bg-emerald-500/10 text-xs font-medium text-emerald-200 hover:text-white hover:border-emerald-400 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Sticker className="w-3.5 h-3.5" />
                {t('Sticker WhatsApp', 'WhatsApp sticker')}
              </button>

              {!confirmDelete ? (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  className="h-10 px-3 rounded-lg border border-[#262B38] bg-[#0B0D11] text-xs font-medium text-rose-400 hover:border-rose-500/50 hover:bg-rose-500/10 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  {t('Elimina', 'Delete')}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleDelete}
                  disabled={deleting}
                  className="h-10 px-3 rounded-lg bg-rose-600 text-white text-xs font-semibold hover:bg-rose-500 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {deleting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                  {t('Conferma eliminazione', 'Confirm delete')}
                </button>
              )}
            </div>

            <div className="flex items-center gap-2 ml-auto">
              <button
                type="button"
                onClick={onClose}
                className="h-10 px-4 rounded-lg text-sm font-medium text-zinc-400 hover:text-zinc-100 cursor-pointer"
              >
                {t('Annulla', 'Cancel')}
              </button>
              <button
                type="submit"
                disabled={saving}
                className="h-10 px-5 rounded-lg bg-amber-500 text-zinc-950 text-sm font-semibold hover:bg-amber-400 transition-colors inline-flex items-center gap-2 cursor-pointer disabled:opacity-60"
              >
                {saving && <Loader2 className="w-4 h-4 animate-spin" />}
                {t('Salva modifiche', 'Save changes')}
              </button>
            </div>
          </div>
        </form>
      </div>
      {stickerOpen && <WhatsAppStickerModal pad={pad} onClose={() => setStickerOpen(false)} />}
    </div>
  );
}
