import { useRef, useState } from 'react';
import { FileText } from 'lucide-react';
import { useI18n } from '../lib/i18n';

interface NaughtyOverlayProps {
  onExit: () => void;
}

export function NaughtyOverlay({ onExit }: NaughtyOverlayProps) {
  const { t } = useI18n();
  const [notes, setNotes] = useState(() =>
    t(
      'Note operative\n\n- Verificare avanzamento attività settimanali\n- Allineare scadenze e priorità del team\n- Aggiornare riepilogo documentazione interna\n',
      'Working notes\n\n- Review weekly task progress\n- Align team deadlines and priorities\n- Update internal documentation summary\n',
    ),
  );
  const tapCountRef = useRef(0);
  const tapTimerRef = useRef<number | null>(null);

  const handleHeaderTap = () => {
    tapCountRef.current += 1;
    if (tapTimerRef.current) {
      window.clearTimeout(tapTimerRef.current);
    }
    if (tapCountRef.current >= 3) {
      tapCountRef.current = 0;
      onExit();
      return;
    }
    tapTimerRef.current = window.setTimeout(() => {
      tapCountRef.current = 0;
    }, 650);
  };

  return (
    <div
      className="fixed inset-0 z-[100] bg-[#F7F8FA] text-zinc-800 flex flex-col select-text"
      role="region"
      aria-label={t('Appunti', 'Notes')}
    >
      <header className="h-14 border-b border-zinc-200 bg-white px-4 sm:px-8 flex items-center justify-between">
        <button
          type="button"
          onClick={handleHeaderTap}
          className="inline-flex items-center gap-2.5 text-sm font-semibold text-zinc-800 cursor-default"
        >
          <FileText className="w-4 h-4 text-zinc-500" />
          <span>{t('Appunti', 'Notes')}</span>
        </button>
        <span className="text-xs text-zinc-400">{t('Salvato in locale', 'Saved locally')}</span>
      </header>

      <main className="flex-1 w-full max-w-4xl mx-auto px-4 sm:px-8 py-8 flex flex-col">
        <textarea
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          aria-label={t('Area appunti', 'Notes area')}
          placeholder={t('Scrivi qui i tuoi appunti...', 'Write your notes here...')}
          className="flex-1 w-full resize-none bg-transparent text-sm leading-relaxed text-zinc-700 placeholder:text-zinc-400 focus:outline-none"
        />
        <div className="pt-4 border-t border-zinc-200/80 flex items-center justify-between text-[11px] text-zinc-400">
          <span>{t('Documento di testo', 'Text document')}</span>
          <span>{t('Shift Sx + Shift Dx', 'Left Shift + Right Shift')}</span>
        </div>
      </main>
    </div>
  );
}
