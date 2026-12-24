import { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, ImageDown, Loader2, Music2, X } from 'lucide-react';
import type { SoundPad } from '../types/soundboard';
import { useI18n } from '../lib/i18n';
import {
  detectStickerPlatform,
  prepareStickerAudio,
  renderStickerImage,
  saveStickerFile,
  STICKER_MAX_AUDIO_SEC,
  stickerFileBaseName,
  type StickerPlatform,
} from '../lib/whatsappSticker';

interface WhatsAppStickerModalProps {
  pad: SoundPad;
  onClose: () => void;
}

type SavedState = 'idle' | 'busy' | 'done';

/**
 * Prepares a pad's picture and sound as two files, with step-by-step
 * instructions to turn them into a WhatsApp sound sticker.
 */
export function WhatsAppStickerModal({ pad, onClose }: WhatsAppStickerModalProps) {
  const { t } = useI18n();
  const [platform, setPlatform] = useState<StickerPlatform>(() => detectStickerPlatform());
  const [showLabel, setShowLabel] = useState(true);
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [audioTrimmed, setAudioTrimmed] = useState(false);
  const [error, setError] = useState('');
  const [imageSaved, setImageSaved] = useState<SavedState>('idle');
  const [audioSaved, setAudioSaved] = useState<SavedState>('idle');

  const baseName = stickerFileBaseName(pad);

  useEffect(() => {
    let cancelled = false;
    setImageFile(null);
    renderStickerImage(pad, showLabel)
      .then((blob) => {
        if (!cancelled) setImageFile(new File([blob], `${baseName}-sticker.png`, { type: 'image/png' }));
      })
      .catch((err) => !cancelled && setError(err instanceof Error ? err.message : String(err)));
    return () => {
      cancelled = true;
    };
  }, [pad, showLabel, baseName]);

  useEffect(() => {
    let cancelled = false;
    prepareStickerAudio(pad)
      .then(({ blob, trimmed }) => {
        if (cancelled) return;
        setAudioTrimmed(trimmed);
        setAudioFile(new File([blob], `${baseName}-suono.mp3`, { type: 'audio/mpeg' }));
      })
      .catch((err) => !cancelled && setError(err instanceof Error ? err.message : String(err)));
    return () => {
      cancelled = true;
    };
  }, [pad, baseName]);

  const imageUrl = useMemo(() => (imageFile ? URL.createObjectURL(imageFile) : ''), [imageFile]);
  const audioUrl = useMemo(() => (audioFile ? URL.createObjectURL(audioFile) : ''), [audioFile]);
  useEffect(() => () => void (imageUrl && URL.revokeObjectURL(imageUrl)), [imageUrl]);
  useEffect(() => () => void (audioUrl && URL.revokeObjectURL(audioUrl)), [audioUrl]);

  // On iPhone the share sheet is the only way to put a picture in Photos.
  const preferShare = platform === 'ios';

  const save = async (file: File | null, setState: (s: SavedState) => void) => {
    if (!file) return;
    setError('');
    setState('busy');
    try {
      const result = await saveStickerFile(file, preferShare);
      setState(result === 'cancelled' ? 'idle' : 'done');
    } catch (err) {
      setState('idle');
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const tabs: { id: StickerPlatform; label: string }[] = [
    { id: 'android', label: 'Android' },
    { id: 'ios', label: 'iPhone' },
    { id: 'pc', label: 'PC' },
  ];

  const saveImageLabel = platform === 'pc' ? t('Scarica l’immagine', 'Download the picture') : t('Salva l’immagine', 'Save the picture');
  const saveAudioLabel = platform === 'pc' ? t('Scarica l’audio', 'Download the sound') : t('Salva l’audio', 'Save the sound');

  const editorSteps = (picturePlace: string, audioPlace: string, stickerButton: string) => [
    t('Apri WhatsApp e la chat in cui vuoi mandare lo sticker.', 'Open WhatsApp and the chat you want to send the sticker to.'),
    stickerButton,
    t(
      `Tocca «Crea» (oppure il «+») e scegli l’immagine di HikaSound ${picturePlace}.`,
      `Tap “Create” (or the “+”) and pick the HikaSound picture ${picturePlace}.`,
    ),
    t(
      'Nell’editor tocca il pulsante del suono (l’icona con l’altoparlante o le onde sonore, in alto).',
      'In the editor tap the sound button (the speaker or sound-wave icon at the top).',
    ),
    t(
      `Scegli «Importa» (o «File audio») e seleziona il file audio di HikaSound ${audioPlace}.`,
      `Choose “Import” (or “Audio file”) and select the HikaSound sound file ${audioPlace}.`,
    ),
    t(
      'Tocca Fine (✓) e poi Invia. Lo sticker resta salvato: lo ritrovi tra i tuoi sticker per riusarlo.',
      'Tap Done (✓) and then Send. The sticker stays saved: you will find it among your stickers to reuse it.',
    ),
  ];

  const steps: string[] =
    platform === 'android'
      ? [
          t(
            'Tocca «Salva l’immagine» e «Salva l’audio» qui sopra: i due file finiscono nella cartella Download del telefono (l’immagine la trovi anche nella Galleria, album «Download»).',
            'Tap “Save the picture” and “Save the sound” above: both files go to the phone’s Download folder (the picture also shows up in the Gallery, “Download” album).',
          ),
          ...editorSteps(
            t('dalla Galleria', 'from the Gallery'),
            t('dalla cartella Download', 'from the Download folder'),
            t(
              'Tocca la faccina 🙂 accanto al campo dove scrivi, poi la scheda Sticker in basso.',
              'Tap the smiley 🙂 next to the text field, then the Stickers tab at the bottom.',
            ),
          ),
        ]
      : platform === 'ios'
        ? [
            t(
              'Tocca «Salva l’immagine»: nel menu che si apre scegli «Salva immagine» (finisce in Foto).',
              'Tap “Save the picture”: in the menu that opens choose “Save Image” (it goes to Photos).',
            ),
            t(
              'Tocca «Salva l’audio»: nel menu scegli «Salva su File» e poi la cartella «Download» o «Sul mio iPhone».',
              'Tap “Save the sound”: in the menu choose “Save to Files”, then the “Downloads” or “On My iPhone” folder.',
            ),
            ...editorSteps(
              t('da Foto', 'from Photos'),
              t('dall’app File', 'from the Files app'),
              t(
                'Tocca l’icona degli sticker (il quadratino con la faccina) dentro il campo dove scrivi.',
                'Tap the sticker icon (the little square with a smiley) inside the text field.',
              ),
            ),
          ]
        : [
            t(
              'Clicca «Scarica l’immagine» e «Scarica l’audio» qui sopra: i file finiscono nella cartella Download del PC.',
              'Click “Download the picture” and “Download the sound” above: the files go to the PC’s Download folder.',
            ),
            t(
              'Lo sticker con il suono si crea dal telefono. Apri WhatsApp sul PC (l’app oppure web.whatsapp.com) e cerca il tuo nome: è la chat «Messaggio a te stesso».',
              'Sound stickers are made on the phone. Open WhatsApp on the PC (the app or web.whatsapp.com) and search for your own name: it is the “Message yourself” chat.',
            ),
            t(
              'Trascina i due file dalla cartella Download dentro quella chat e premi Invia.',
              'Drag the two files from the Download folder into that chat and press Send.',
            ),
            t(
              'Sul telefono apri la stessa chat e salva i due file: tocca l’immagine e salvala; tieni premuto l’audio, poi «Condividi» e salvalo nei file.',
              'On the phone open the same chat and save both files: tap the picture and save it; press and hold the sound, then “Share” and save it to files.',
            ),
            t(
              'Poi segui i passi della scheda Android o iPhone qui sopra, dal punto «Apri WhatsApp».',
              'Then follow the steps in the Android or iPhone tab above, from “Open WhatsApp”.',
            ),
          ];

  const ready = Boolean(imageFile && audioFile);

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="wa-sticker-title"
    >
      <div className="w-full max-w-lg bg-[#13161F] border border-[#262B38] rounded-2xl overflow-hidden shadow-2xl">
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#222734]">
          <div className="min-w-0">
            <h2 id="wa-sticker-title" className="font-display text-lg font-semibold text-zinc-100">
              {t('Sticker sonoro per WhatsApp', 'WhatsApp sound sticker')}
            </h2>
            <p className="text-xs text-zinc-400 truncate mt-0.5">{pad.label}</p>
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

        <div className="p-6 space-y-5 max-h-[80vh] overflow-y-auto">
          {error && (
            <div className="px-3.5 py-2.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-300 text-sm">
              {error}
            </div>
          )}

          <div className="flex gap-4 items-start">
            <div className="w-32 h-32 shrink-0 rounded-xl bg-[repeating-conic-gradient(#1b1f29_0_25%,#151821_0_50%)] bg-[length:16px_16px] flex items-center justify-center">
              {imageUrl ? (
                <img src={imageUrl} alt={t('Anteprima sticker', 'Sticker preview')} className="w-full h-full" />
              ) : (
                <Loader2 className="w-5 h-5 animate-spin text-zinc-400" />
              )}
            </div>
            <div className="space-y-3 min-w-0 flex-1">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showLabel}
                  onChange={(e) => setShowLabel(e.target.checked)}
                  className="w-4 h-4 rounded accent-emerald-500"
                />
                <span className="text-sm text-zinc-300">{t('Scrivi il nome sul disegno', 'Write the name on the picture')}</span>
              </label>
              {audioUrl ? (
                <audio controls src={audioUrl} className="w-full h-9" />
              ) : (
                <p className="text-xs text-zinc-400 inline-flex items-center gap-1.5">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  {t('Preparo l’audio…', 'Preparing the sound…')}
                </p>
              )}
              {audioTrimmed && (
                <p className="text-xs text-amber-300">
                  {t(
                    `Il suono dura ${pad.durationSec.toFixed(1)} s: per lo sticker uso i primi ${STICKER_MAX_AUDIO_SEC} secondi, il massimo di WhatsApp.`,
                    `The sound lasts ${pad.durationSec.toFixed(1)} s: the sticker uses the first ${STICKER_MAX_AUDIO_SEC} seconds, WhatsApp’s maximum.`,
                  )}
                </p>
              )}
            </div>
          </div>

          <div>
            <p className="text-xs font-semibold text-zinc-400 mb-2">
              {t('Dove crei lo sticker?', 'Where are you making the sticker?')}
            </p>
            <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-[#0B0D11] border border-[#222734]">
              {tabs.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setPlatform(tab.id);
                    setImageSaved('idle');
                    setAudioSaved('idle');
                  }}
                  className={`h-9 rounded-md text-xs font-semibold cursor-pointer transition-colors ${
                    platform === tab.id ? 'bg-emerald-500 text-zinc-950' : 'text-zinc-400 hover:text-zinc-100'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={!imageFile || imageSaved === 'busy'}
              onClick={() => void save(imageFile, setImageSaved)}
              className="h-11 px-3 rounded-lg bg-emerald-500 text-zinc-950 hover:bg-emerald-400 text-sm font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {imageSaved === 'done' ? <CheckCircle2 className="w-4 h-4" /> : <ImageDown className="w-4 h-4" />}
              {saveImageLabel}
            </button>
            <button
              type="button"
              disabled={!audioFile || audioSaved === 'busy'}
              onClick={() => void save(audioFile, setAudioSaved)}
              className="h-11 px-3 rounded-lg bg-emerald-500 text-zinc-950 hover:bg-emerald-400 text-sm font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {audioSaved === 'done' ? <CheckCircle2 className="w-4 h-4" /> : <Music2 className="w-4 h-4" />}
              {saveAudioLabel}
            </button>
          </div>
          {!ready && !error && (
            <p className="text-xs text-zinc-500 -mt-3">{t('Sto preparando i file…', 'Preparing the files…')}</p>
          )}

          <ol className="space-y-2.5 list-none">
            {steps.map((step, i) => (
              <li key={i} className="flex gap-3 text-sm text-zinc-300 leading-relaxed">
                <span className="w-6 h-6 shrink-0 rounded-full bg-[#1C202B] border border-[#2A2F3D] text-xs font-semibold text-zinc-200 inline-flex items-center justify-center">
                  {i + 1}
                </span>
                <span>{step}</span>
              </li>
            ))}
          </ol>

          <p className="text-xs text-zinc-500 leading-relaxed border-t border-[#222734] pt-4">
            {t(
              'Gli sticker con il suono sono nuovi e WhatsApp li sta attivando poco alla volta. Se non vedi il pulsante del suono, aggiorna WhatsApp dal Play Store o dall’App Store e riprova tra qualche giorno. I nomi dei pulsanti possono cambiare leggermente.',
              'Sound stickers are new and WhatsApp is turning them on gradually. If you don’t see the sound button, update WhatsApp from the Play Store or App Store and try again in a few days. Button names may differ slightly.',
            )}
          </p>
        </div>
      </div>
    </div>
  );
}
