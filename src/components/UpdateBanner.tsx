import { useEffect, useState } from 'react';
import { Download, Loader2 } from 'lucide-react';
import { isTauriApp } from '../lib/tauriBridge';
import { useI18n } from '../lib/i18n';

type PendingUpdate = {
  version: string;
  downloadAndInstall: (onEvent?: (event: DownloadEvent) => void) => Promise<void>;
};

type DownloadEvent =
  | { event: 'Started'; data: { contentLength?: number } }
  | { event: 'Progress'; data: { chunkLength: number } }
  | { event: 'Finished' };

/**
 * Desktop only: checks GitHub for a newer HikaSound at startup and offers a
 * one-click update. The installer runs, then the app reopens by itself.
 */
export function UpdateBanner() {
  const { t } = useI18n();
  const [update, setUpdate] = useState<PendingUpdate | null>(null);
  const [installing, setInstalling] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    if (!isTauriApp()) return;
    let cancelled = false;
    const run = async () => {
      try {
        const { check } = await import('@tauri-apps/plugin-updater');
        const found = await check();
        if (!cancelled && found) setUpdate(found as unknown as PendingUpdate);
      } catch {
        // No network or no release published yet: nothing to show.
      }
    };
    const timer = window.setTimeout(() => void run(), 4000);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, []);

  if (!update || hidden) return null;

  const install = async () => {
    setInstalling(true);
    setError('');
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('prepare_for_update').catch(() => undefined);
      let total = 0;
      let done = 0;
      await update.downloadAndInstall((ev) => {
        if (ev.event === 'Started') total = ev.data.contentLength ?? 0;
        if (ev.event === 'Progress') {
          done += ev.data.chunkLength;
          if (total > 0) setProgress(Math.min(100, Math.round((done / total) * 100)));
        }
      });
      // On Windows the installer closes the app before this line; elsewhere restart.
      const { relaunch } = await import('@tauri-apps/plugin-process');
      await relaunch();
    } catch (err) {
      setInstalling(false);
      setProgress(null);
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="px-4 py-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-100 text-sm flex flex-wrap items-center justify-between gap-3">
      <span>
        {installing
          ? t(
              `Sto scaricando l’aggiornamento${progress !== null ? ` (${progress}%)` : ''}… L’app si chiuderà e riaprirà da sola.`,
              `Downloading the update${progress !== null ? ` (${progress}%)` : ''}… The app will close and reopen by itself.`,
            )
          : t(
              `È disponibile una nuova versione di HikaSound (${update.version}).`,
              `A new version of HikaSound is available (${update.version}).`,
            )}
        {error && (
          <span className="block text-rose-300 mt-1">
            {t('Aggiornamento non riuscito: ', 'Update failed: ')}
            {error}
          </span>
        )}
      </span>
      {!installing && (
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setHidden(true)}
            className="h-8 px-3 rounded-lg text-emerald-200/80 hover:text-emerald-100 text-xs font-semibold cursor-pointer"
          >
            {t('Più tardi', 'Later')}
          </button>
          <button
            type="button"
            onClick={() => void install()}
            className="h-8 px-3 rounded-lg bg-emerald-500 text-zinc-950 hover:bg-emerald-400 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            {t('Aggiorna ora', 'Update now')}
          </button>
        </div>
      )}
      {installing && <Loader2 className="w-4 h-4 animate-spin" />}
    </div>
  );
}
