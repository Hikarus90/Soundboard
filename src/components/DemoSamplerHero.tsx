import { useEffect, useRef, useState } from 'react';
import { Volume2 } from 'lucide-react';
import { PAD_COLOR_STYLES, type PadColor, type PadIcon } from '../types/soundboard';
import { useI18n } from '../lib/i18n';
import { PadIconSvg } from './PadIconSvg';

interface DemoPadSpec {
  id: string;
  label: string;
  keyHint: string;
  color: PadColor;
  icon: PadIcon;
  durationSec: number;
  peaks: number[];
  synth: (ctx: AudioContext) => void;
}

const DEMO_PADS: DemoPadSpec[] = [
  {
    id: 'zap',
    label: 'Laser Hit',
    keyHint: '1',
    color: 'coral',
    icon: 'zap',
    durationSec: 0.45,
    peaks: [0.95, 0.85, 0.72, 0.58, 0.45, 0.36, 0.25, 0.18, 0.14, 0.1],
    synth: (ctx) => {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(920, now);
      osc.frequency.exponentialRampToValueAtTime(110, now + 0.42);
      gain.gain.setValueAtTime(0.28, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.44);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.45);
    },
  },
  {
    id: 'drop',
    label: 'Bass Drop',
    keyHint: '2',
    color: 'amber',
    icon: 'flame',
    durationSec: 0.7,
    peaks: [0.92, 0.98, 0.88, 0.76, 0.64, 0.52, 0.4, 0.3, 0.2, 0.12],
    synth: (ctx) => {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(185, now);
      osc.frequency.exponentialRampToValueAtTime(38, now + 0.65);
      gain.gain.setValueAtTime(0.45, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.69);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.7);
    },
  },
  {
    id: 'bell',
    label: 'Studio Ding',
    keyHint: '3',
    color: 'cyan',
    icon: 'bell',
    durationSec: 0.65,
    peaks: [0.85, 0.78, 0.62, 0.52, 0.44, 0.35, 0.28, 0.22, 0.16, 0.12],
    synth: (ctx) => {
      const now = ctx.currentTime;
      [880, 1318.5].forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, now);
        gain.gain.setValueAtTime(i === 0 ? 0.26 : 0.14, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.62);
        osc.connect(gain).connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.65);
      });
    },
  },
  {
    id: 'chord',
    label: 'Power Chord',
    keyHint: '4',
    color: 'emerald',
    icon: 'music',
    durationSec: 0.6,
    peaks: [0.8, 0.9, 0.85, 0.74, 0.66, 0.55, 0.45, 0.34, 0.22, 0.14],
    synth: (ctx) => {
      const now = ctx.currentTime;
      [261.63, 329.63, 392.0].forEach((freq) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, now);
        gain.gain.setValueAtTime(0.14, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.58);
        osc.connect(gain).connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.6);
      });
    },
  },
  {
    id: 'clap',
    label: 'Snap Clap',
    keyHint: '5',
    color: 'violet',
    icon: 'clap',
    durationSec: 0.35,
    peaks: [1, 0.72, 0.86, 0.54, 0.4, 0.3, 0.22, 0.15, 0.12, 0.1],
    synth: (ctx) => {
      const now = ctx.currentTime;
      const sampleCount = Math.floor(ctx.sampleRate * 0.32);
      const buffer = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
      const ch = buffer.getChannelData(0);
      for (let i = 0; i < sampleCount; i++) {
        ch[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.065));
      }
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(1400, now);
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.45, now);
      src.connect(filter).connect(gain).connect(ctx.destination);
      src.start(now);
    },
  },
  {
    id: 'alarm',
    label: 'Airhorn Cut',
    keyHint: '6',
    color: 'rose',
    icon: 'radio',
    durationSec: 0.55,
    peaks: [0.92, 0.94, 0.9, 0.88, 0.84, 0.78, 0.65, 0.46, 0.28, 0.15],
    synth: (ctx) => {
      const now = ctx.currentTime;
      [392, 493.88].forEach((freq) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(freq, now);
        gain.gain.setValueAtTime(0.14, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.52);
        osc.connect(gain).connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.55);
      });
    },
  },
];

export function DemoSamplerHero({ muted }: { muted: boolean }) {
  const { t } = useI18n();
  const ctxRef = useRef<AudioContext | null>(null);
  const [activePad, setActivePad] = useState<{ id: string; progress: number } | null>(null);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      if (ctxRef.current) {
        void ctxRef.current.close().catch(() => {});
      }
    };
  }, []);

  const triggerDemo = (pad: DemoPadSpec) => {
    if (muted) return;
    try {
      if (!ctxRef.current) {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        ctxRef.current = new AudioCtx();
      }
      if (ctxRef.current.state === 'suspended') {
        void ctxRef.current.resume();
      }
      pad.synth(ctxRef.current);

      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      const start = performance.now();
      const durMs = pad.durationSec * 1000;
      const tick = () => {
        const p = Math.min(1, (performance.now() - start) / durMs);
        if (p >= 1) {
          setActivePad(null);
          return;
        }
        setActivePad({ id: pad.id, progress: p });
        rafRef.current = requestAnimationFrame(tick);
      };
      setActivePad({ id: pad.id, progress: 0 });
      rafRef.current = requestAnimationFrame(tick);
    } catch {
      // Ignore if audio context unavailable
    }
  };

  return (
    <div className="h-full bg-[#101217] border border-[#242834] rounded-2xl p-5 flex flex-col justify-between gap-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-sm font-bold text-zinc-100 tracking-tight">
            {t('Banco Pad Interattivo', 'Interactive Pad Bank')}
          </h2>
          <p className="text-xs text-zinc-400">
            {t(
              'Tocca un pad per provare la risposta immediata Web Audio',
              'Tap a pad to test instant Web Audio response',
            )}
          </p>
        </div>
        <Volume2 className="w-4 h-4 text-[#FF6B2C] shrink-0" />
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        {DEMO_PADS.map((pad) => {
          const palette = PAD_COLOR_STYLES[pad.color];
          const isPlaying = activePad?.id === pad.id;
          const progress = isPlaying ? activePad.progress : 0;

          return (
            <button
              key={pad.id}
              type="button"
              onClick={() => triggerDemo(pad)}
              className={`hardware-pad relative rounded-xl border text-left overflow-hidden cursor-pointer transition-colors min-h-[112px] flex flex-col justify-between ${
                isPlaying ? palette.activeBorderClass : palette.surfaceClass
              }`}
            >
              <div
                aria-hidden="true"
                className={`h-[3px] w-full ${palette.topRailClass} ${isPlaying ? 'opacity-100' : 'opacity-65'}`}
              />
              {isPlaying && (
                <div
                  aria-hidden="true"
                  className={`pointer-events-none absolute inset-y-0 left-0 ${palette.progressOverlayClass}`}
                  style={{ width: `${Math.round(progress * 100)}%` }}
                />
              )}
              <div className="relative p-3 flex-1 flex flex-col justify-between gap-2">
                <div className="flex items-center justify-between gap-2">
                  <span className={palette.iconAccentClass}>
                    <PadIconSvg icon={pad.icon} className="w-4 h-4" />
                  </span>
                  <span className="font-mono-tabular text-[11px] text-zinc-500">
                    [{pad.keyHint}]
                  </span>
                </div>
                <span className="font-display text-xs font-bold text-zinc-100 truncate">
                  {pad.label}
                </span>
                <div className="h-4 flex items-end gap-[2px]" aria-hidden="true">
                  {pad.peaks.map((amp, i) => {
                    const filled = isPlaying && i / pad.peaks.length <= progress;
                    return (
                      <span
                        key={i}
                        className={`flex-1 rounded-[1px] ${
                          filled ? palette.barActiveClass : palette.barIdleClass
                        }`}
                        style={{ height: `${Math.round(amp * 100)}%` }}
                      />
                    );
                  })}
                </div>
              </div>
            </button>
          );
        })}
      </div>

      <div className="pt-3 border-t border-[#1D202B] flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400">
        <span>{t('YouTube, Microfono & File MP3', 'YouTube, Microphone & MP3 Files')}</span>
        <span className="font-mono-tabular text-zinc-300">
          {t('Sincronizzato in Cloud', 'Cloud Synced')}
        </span>
      </div>
    </div>
  );
}
