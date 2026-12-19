import { useEffect, useState } from 'react';
import { Loader2, Pause, Repeat, SlidersHorizontal, Square, Star } from 'lucide-react';
import { getCategoryLabel, PAD_COLOR_STYLES, type SoundPad } from '../types/soundboard';
import { useI18n } from '../lib/i18n';
import { PadIconSvg } from './PadIconSvg';

interface PadCardProps {
  pad: SoundPad;
  isPlaying: boolean;
  isPaused?: boolean;
  isLoadingAudio: boolean;
  isFavorite?: boolean;
  progress: number;
  elapsedSec: number;
  onTrigger: (pad: SoundPad) => void;
  onStop: (pad: SoundPad) => void;
  onEdit: (pad: SoundPad) => void;
  onToggleFavorite?: (pad: SoundPad) => void;
}

function formatDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0.0s';
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(0).padStart(2, '0');
  return `${m}:${s}`;
}

export function PadCard({
  pad,
  isPlaying,
  isPaused = false,
  isLoadingAudio,
  isFavorite = false,
  progress,
  elapsedSec,
  onTrigger,
  onStop,
  onEdit,
  onToggleFavorite,
}: PadCardProps) {
  const { isEn, t } = useI18n();
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [pad.imageDataUrl]);

  const hasCoverImage = Boolean(pad.imageDataUrl && !imgFailed);
  const palette = PAD_COLOR_STYLES[pad.color] || PAD_COLOR_STYLES.amber;
  const peaks = pad.waveformPeaks?.length ? pad.waveformPeaks : [0.3, 0.5, 0.8, 0.4, 0.6];
  const barCount = 28;
  const bars = Array.from({ length: barCount }, (_, idx) => {
    const srcIdx = Math.min(peaks.length - 1, Math.floor((idx / barCount) * peaks.length));
    return Math.max(0.14, Math.min(1, peaks[srcIdx] ?? 0.3));
  });

  const isActive = isPlaying || isPaused;
  const remainingSec = Math.max(0, pad.durationSec - elapsedSec);
  const modeLabel =
    pad.playbackMode === 'pause'
      ? t('Pausa / Play', 'Pause / Play')
      : pad.playbackMode === 'overlap'
        ? t('Sovrapponi', 'Overlap')
        : pad.playbackMode === 'toggle'
          ? 'Play / Stop'
          : t('Riavvia', 'Restart');

  return (
    <div
      className={`hardware-pad group relative rounded-xl border transition-all duration-150 select-none overflow-hidden ${
        isPlaying
          ? palette.activeBorderClass
          : isPaused
            ? 'border-amber-400/70 ring-1 ring-amber-400/30 bg-[#181611]'
            : palette.surfaceClass
      }`}
    >
      {/* Optional Discord-style custom pad artwork */}
      {hasCoverImage && (
        <>
          <img
            src={pad.imageDataUrl}
            alt=""
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="pointer-events-none absolute inset-0 w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#090A0D] via-[#090A0D]/75 to-[#090A0D]/45"
          />
        </>
      )}

      {/* Top Anodized Hardware LED Rail */}
      <div
        aria-hidden="true"
        className={`relative z-10 h-[3px] w-full transition-opacity duration-150 ${palette.topRailClass} ${
          isActive ? 'opacity-100' : 'opacity-65 group-hover:opacity-100'
        }`}
      />

      {/* Real-time progress fill sweep when playing or paused */}
      {isActive && (
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute inset-y-0 left-0 z-10 transition-none ${palette.progressOverlayClass}`}
          style={{ width: `${Math.min(100, Math.max(0, progress * 100))}%` }}
        />
      )}

      {/* Main clickable tactile trigger surface */}
      <button
        type="button"
        onClick={() => onTrigger(pad)}
        className="relative z-10 w-full h-full min-h-[154px] p-4 flex flex-col justify-between text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FF6B2C] rounded-b-xl"
      >
        {/* Top Row: Pad Emblem (Emoji or Icon) + Unboxed Hotkey */}
        <div className="flex items-start justify-between gap-2 pr-16">
          <div className="flex items-center gap-2.5 min-w-0">
            <span
              className={`inline-flex items-center justify-center w-9 h-9 rounded-lg border shrink-0 ${
                hasCoverImage
                  ? 'bg-[#0A0C10]/85 border-white/15 backdrop-blur-sm'
                  : 'bg-[#0A0C10] border-[#242834]'
              } ${palette.iconAccentClass}`}
            >
              {isLoadingAudio ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : isPaused ? (
                <Pause className="w-4 h-4 text-amber-300" />
              ) : pad.emoji ? (
                <span className="text-lg leading-none select-none">{pad.emoji}</span>
              ) : (
                <PadIconSvg icon={pad.icon} className="w-4 h-4" />
              )}
            </span>
            {pad.hotkey && (
              <span
                className={`font-mono-tabular text-[11px] font-semibold tracking-wider truncate ${
                  hasCoverImage ? 'text-zinc-200 drop-shadow-sm' : 'text-zinc-400'
                }`}
              >
                [{pad.hotkey}]
              </span>
            )}
          </div>
        </div>

        {/* Middle: Pad Name + Live Waveform */}
        <div className="my-3 space-y-2.5">
          <h3 className="font-display text-[15px] font-bold text-zinc-100 leading-snug line-clamp-2 tracking-tight drop-shadow-sm">
            {pad.label}
          </h3>

          <div className="h-7 flex items-end gap-[2px]" aria-hidden="true">
            {bars.map((amp, i) => {
              const barPct = i / barCount;
              const filled = isActive && barPct <= progress;
              return (
                <span
                  key={i}
                  className={`flex-1 rounded-[1px] transition-colors duration-75 ${
                    filled ? palette.barActiveClass : palette.barIdleClass
                  }`}
                  style={{ height: `${Math.round(amp * 100)}%` }}
                />
              );
            })}
          </div>
        </div>

        {/* Bottom Metadata: Clean unboxed text */}
        <div className="flex items-center justify-between gap-2 text-xs text-zinc-400">
          <div className="flex items-center gap-1.5 min-w-0 truncate font-mono-tabular">
            <span className={isActive ? 'text-zinc-100 font-semibold' : ''}>
              {isActive ? formatDuration(remainingSec) : formatDuration(pad.durationSec)}
            </span>
            <span aria-hidden="true">·</span>
            <span className={`font-sans truncate ${isPaused ? 'text-amber-300 font-medium' : ''}`}>
              {isPaused ? t('In pausa', 'Paused') : modeLabel}
            </span>
            {pad.category && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-sans text-zinc-400 truncate">
                  {getCategoryLabel(pad.category, isEn)}
                </span>
              </>
            )}
            {pad.loop && (
              <>
                <span aria-hidden="true">·</span>
                <Repeat
                  className="w-3 h-3 inline shrink-0 text-zinc-300"
                  aria-label={t('Loop attivo', 'Loop enabled')}
                />
              </>
            )}
          </div>
          <span className="font-mono-tabular text-[11px] text-zinc-500 shrink-0">
            {pad.playCount}×
          </span>
        </div>
      </button>

      {/* Top-right floating controls: Stop / Reset (when playing or paused) + Customize */}
      <div className="absolute top-3 right-2.5 flex items-center gap-1 z-10">
        {isActive && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onStop(pad);
            }}
            title={t('Ferma e riporta all’inizio', 'Stop and reset to start')}
            aria-label={`${t('Ferma', 'Stop')} ${pad.label}`}
            className="min-w-[36px] min-h-[36px] sm:min-w-[32px] sm:min-h-[32px] inline-flex items-center justify-center rounded-lg bg-[#0A0C10]/95 border border-[#2F3444] text-zinc-200 hover:text-white hover:border-zinc-400 transition-colors cursor-pointer"
          >
            <Square className="w-3.5 h-3.5 fill-current" />
          </button>
        )}
        {onToggleFavorite && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleFavorite(pad);
            }}
            title={
              isFavorite
                ? t('Rimuovi dai preferiti', 'Remove from favorites')
                : t('Aggiungi ai preferiti', 'Add to favorites')
            }
            aria-label={
              isFavorite
                ? t(`Rimuovi ${pad.label} dai preferiti`, `Remove ${pad.label} from favorites`)
                : t(`Aggiungi ${pad.label} ai preferiti`, `Add ${pad.label} to favorites`)
            }
            className={`min-w-[36px] min-h-[36px] sm:min-w-[32px] sm:min-h-[32px] inline-flex items-center justify-center rounded-lg bg-[#0A0C10]/85 border transition-all cursor-pointer ${
              isFavorite
                ? 'border-amber-500/50 text-amber-300 opacity-100'
                : 'border-transparent hover:border-[#2F3444] text-zinc-400 hover:text-amber-300 opacity-90 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100'
            }`}
          >
            <Star className={`w-3.5 h-3.5 ${isFavorite ? 'fill-current' : ''}`} />
          </button>
        )}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onEdit(pad);
          }}
          title={t('Personalizza bottone', 'Customize pad')}
          aria-label={`${t('Personalizza', 'Customize')} ${pad.label}`}
          className="min-w-[36px] min-h-[36px] sm:min-w-[32px] sm:min-h-[32px] inline-flex items-center justify-center rounded-lg bg-[#0A0C10]/85 border border-transparent hover:border-[#2F3444] text-zinc-400 hover:text-zinc-100 opacity-90 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100 transition-opacity cursor-pointer"
        >
          <SlidersHorizontal className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}
