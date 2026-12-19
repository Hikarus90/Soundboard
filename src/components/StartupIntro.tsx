import { useEffect, useState } from 'react';
import { useI18n } from '../lib/i18n';

export const HIKASOUND_LOGO_SRC =
  '/assets/aistudio/Gemini_Generated_Image_b82e9020b5046b6b_e375d0fc.jpeg';

interface StartupIntroProps {
  onComplete: () => void;
}

const EQ_BARS = [
  { height: 28, color: 'bg-cyan-400', delayMs: 420 },
  { height: 48, color: 'bg-[#FF6B2C]', delayMs: 490 },
  { height: 64, color: 'bg-pink-500', delayMs: 560 },
  { height: 40, color: 'bg-amber-400', delayMs: 630 },
  { height: 58, color: 'bg-cyan-400', delayMs: 700 },
  { height: 34, color: 'bg-violet-400', delayMs: 770 },
  { height: 46, color: 'bg-pink-500', delayMs: 840 },
];

export function StartupIntro({ onComplete }: StartupIntroProps) {
  const { t } = useI18n();
  const [exiting, setExiting] = useState(false);

  useEffect(() => {
    const fadeTimer = window.setTimeout(() => {
      setExiting(true);
    }, 2400);

    const doneTimer = window.setTimeout(() => {
      onComplete();
    }, 2850);

    return () => {
      window.clearTimeout(fadeTimer);
      window.clearTimeout(doneTimer);
    };
  }, [onComplete]);

  return (
    <div
      className={`fixed inset-0 z-[90] bg-[#07080B] flex flex-col items-center justify-center p-6 transition-all duration-400 ${
        exiting ? 'opacity-0 scale-[1.02] pointer-events-none' : 'opacity-100 scale-100'
      }`}
      aria-label={t('Avvio HikaSound', 'Starting HikaSound')}
    >
      {/* Ambient studio radial glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            'radial-gradient(circle at 50% 45%, rgba(255, 107, 44, 0.14), rgba(236, 72, 153, 0.08) 38%, transparent 72%)',
        }}
      />

      <div className="relative flex flex-col items-center text-center max-w-md w-full">
        {/* Top staggered hairline */}
        <div
          className="animate-intro-line w-36 h-[2px] bg-gradient-to-r from-cyan-400 via-[#FF6B2C] to-pink-500 mb-6 rounded-full"
          style={{ animationDelay: '60ms' }}
        />

        {/* Staggered Logo Card */}
        <div
          className="animate-intro-pop relative w-44 h-44 sm:w-52 sm:h-52 rounded-2xl bg-white p-2 shadow-2xl border border-white/20 overflow-hidden"
          style={{ animationDelay: '180ms' }}
        >
          <img
            src={HIKASOUND_LOGO_SRC}
            alt="HikaSound Logo"
            className="w-full h-full object-contain rounded-xl"
          />
        </div>

        {/* Staggered Equalizer Bars */}
        <div
          className="flex items-end justify-center gap-2 h-10 mt-6"
          aria-hidden="true"
        >
          {EQ_BARS.map((bar, idx) => (
            <span
              key={idx}
              className={`animate-intro-eq w-2 rounded-sm ${bar.color}`}
              style={{
                height: `${bar.height}%`,
                animationDelay: `${bar.delayMs}ms`,
              }}
            />
          ))}
        </div>

        {/* Staggered Display Wordmark */}
        <h2
          className="animate-intro-slide font-display text-3xl sm:text-4xl font-extrabold tracking-tight text-zinc-100 mt-4"
          style={{ animationDelay: '780ms' }}
        >
          Hika<span className="text-[#FF6B2C]">Sound</span>
        </h2>

        {/* Staggered Subtitle with framing lines */}
        <div
          className="animate-intro-slide mt-2 flex items-center gap-3 text-xs font-mono-tabular tracking-[0.22em] text-zinc-400 uppercase"
          style={{ animationDelay: '1040ms' }}
        >
          <span className="w-6 h-[1px] bg-pink-500/80" aria-hidden="true" />
          <span>Pure Audio Chaos</span>
          <span className="w-6 h-[1px] bg-cyan-400/80" aria-hidden="true" />
        </div>
      </div>

      {/* Skip control */}
      <button
        type="button"
        onClick={onComplete}
        className="absolute bottom-6 right-6 h-10 px-4 rounded-lg border border-[#262934] bg-[#12141A]/90 hover:bg-[#1A1D26] text-xs font-medium text-zinc-300 hover:text-white cursor-pointer transition-colors"
      >
        {t('Salta', 'Skip')}
      </button>
    </div>
  );
}
