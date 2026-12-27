import { useEffect, useState } from 'react';
import { CheckCircle2, Loader2, Power, Sparkles, TriangleAlert } from 'lucide-react';
import { audioEngine } from '../lib/audioEngine';
import {
  disableDiscordAutoMode,
  getDiscordModeStatus,
  measureCableSignal,
  runDiscordAutoSetup,
  type DiscordModeStatus,
  type SetupStep,
} from '../lib/discordAutoSetup';
import { useI18n } from '../lib/i18n';

const STEP_ORDER: SetupStep[] = ['permission', 'install', 'routing', 'verify', 'windows', 'done'];

/** Desktop-only card: one button configures everything needed for Discord. */
export function DiscordAutoSetupCard() {
  const { t } = useI18n();
  const [status, setStatus] = useState<DiscordModeStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState<SetupStep | null>(null);
  const [error, setError] = useState('');
  const [didInstall, setDidInstall] = useState(false);
  const [checkResult, setCheckResult] = useState<'ok' | 'silent' | null>(null);

  const checkSignal = async () => {
    setBusy(true);
    setCheckResult(null);
    const peak = await measureCableSignal();
    setCheckResult(peak === null || peak > 0.003 ? 'ok' : 'silent');
    setBusy(false);
  };

  useEffect(() => {
    void getDiscordModeStatus().then(setStatus);
  }, []);

  const stepLabel: Record<SetupStep, string> = {
    permission: t('Permesso microfono', 'Microphone permission'),
    install: t('Installazione cavo virtuale', 'Installing virtual cable'),
    routing: t('Collegamento audio e microfono', 'Connecting audio and microphone'),
    verify: t('Verifica che il suono arrivi nel cavo', 'Checking that sound reaches the cable'),
    windows: t('Impostazione microfono di Windows', 'Setting Windows microphone'),
    done: t('Fatto', 'Done'),
  };

  const run = async () => {
    setBusy(true);
    setError('');
    try {
      const next = await runDiscordAutoSetup((s) => {
        if (s === 'install') setDidInstall(true);
        setStep(s);
      });
      setStatus(next);
      await audioEngine.playTestChime().catch(() => {});
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const turnOff = async () => {
    setBusy(true);
    setError('');
    try {
      await disableDiscordAutoMode();
      setStatus(await getDiscordModeStatus());
      setStep(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  if (status && !status.supported) return null;
  const active = Boolean(status?.active);

  return (
    <div className="rounded-xl border border-[#5865F2]/50 bg-[#5865F2]/10 p-5 space-y-4">
      <div className="space-y-1">
        <span className="text-[11px] font-semibold text-[#C3C8FF] uppercase tracking-wider block">
          {t('Consigliato · Configurazione automatica', 'Recommended · Automatic setup')}
        </span>
        <h3 className="font-display text-base font-bold text-zinc-100">
          {active
            ? t('Discord è collegato: i tuoi amici sentono voce e suoni', 'Discord is connected: friends hear your voice and sounds')
            : t('Fai sentire i suoni su Discord con un clic', 'Play sounds on Discord with one click')}
        </h3>
        <p className="text-xs text-zinc-300">
          {active
            ? t(
                `Microfono reale: ${status?.physicalMicName || '—'}. Quando chiudi HikaSound il microfono di Windows torna com’era.`,
                `Real microphone: ${status?.physicalMicName || '—'}. When you close HikaSound, the Windows microphone goes back to normal.`,
              )
            : t(
                'HikaSound installa il cavo audio virtuale (se manca), collega il tuo microfono e imposta Windows. Ti verrà chiesto un permesso di amministratore: clicca "Sì".',
                'HikaSound installs the virtual audio cable (if missing), connects your microphone and configures Windows. You will be asked for administrator permission: click "Yes".',
              )}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        {!active ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => void run()}
            className="h-11 px-5 rounded-xl bg-[#5865F2] text-white text-sm font-semibold hover:bg-[#4752C4] inline-flex items-center gap-2 cursor-pointer disabled:opacity-60"
          >
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
            {busy && step ? stepLabel[step] + '…' : t('Configura Discord automaticamente', 'Set up Discord automatically')}
          </button>
        ) : (
          <>
            <span className="inline-flex items-center gap-2 text-sm font-semibold text-emerald-300">
              <CheckCircle2 className="w-4 h-4" />
              {t('Attivo', 'Active')}
            </span>
            <button
              type="button"
              disabled={busy}
              onClick={() => void checkSignal()}
              className="h-9 px-3 rounded-lg border border-[#2A3040] text-zinc-200 text-xs font-semibold hover:bg-[#191C24] cursor-pointer"
            >
              {t('Verifica il collegamento', 'Check connection')}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void turnOff()}
              className="h-9 px-3 rounded-lg border border-[#2A3040] text-zinc-300 text-xs font-semibold hover:bg-[#191C24] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Power className="w-3.5 h-3.5" />
              {t('Disattiva', 'Turn off')}
            </button>
          </>
        )}
      </div>

      {busy && step && (
        <ol className="text-xs text-zinc-300 space-y-1">
          {STEP_ORDER.filter((s) => s !== 'done' && (s !== 'install' || didInstall)).map((s) => {
            const done = STEP_ORDER.indexOf(s) < STEP_ORDER.indexOf(step);
            const current = s === step;
            return (
              <li key={s} className="flex items-center gap-2">
                {done ? (
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                ) : current ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[#C3C8FF]" />
                ) : (
                  <span className="w-3.5 h-3.5 rounded-full border border-zinc-600 inline-block" />
                )}
                {stepLabel[s]}
                {current && s === 'install' && (
                  <span className="text-zinc-400">
                    {t(
                      ' — se Windows chiede "Installare questo software?", clicca Installa.',
                      ' — if Windows asks "Install this device software?", click Install.',
                    )}
                  </span>
                )}
              </li>
            );
          })}
        </ol>
      )}

      {error && (
        <div className="px-3 py-2 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex gap-2">
          <TriangleAlert className="w-4 h-4 shrink-0" />
          {error}
        </div>
      )}

      {checkResult === 'ok' && (
        <p className="text-xs text-emerald-300">
          {t('✓ Il suono arriva nel cavo: Discord lo riceve.', '✓ Sound reaches the cable: Discord receives it.')}
        </p>
      )}
      {checkResult === 'silent' && (
        <p className="text-xs text-rose-300">
          {t(
            'Il suono non arriva nel cavo. Premi "Disattiva" e poi di nuovo "Configura Discord automaticamente".',
            'Sound does not reach the cable. Click "Turn off" and then "Set up Discord automatically" again.',
          )}
        </p>
      )}

      {active && (
        <div className="rounded-lg bg-[#0D1017] border border-[#232734] p-3 text-xs text-zinc-300 space-y-1">
          <p className="font-semibold text-zinc-100">
            {t('Ultimo controllo in Discord (una volta sola):', 'Last check in Discord (one time only):')}
          </p>
          <p>
            {t(
              '⚙️ Impostazioni utente → Voce e video → Dispositivo di ingresso: "Default". Soppressione del rumore: "Nessuno" (altrimenti Discord taglia i suoni). Lascia attivi "Cancellazione dell’eco" e "Determina automaticamente la sensibilità di ingresso".',
              '⚙️ User Settings → Voice & Video → Input Device: "Default". Noise Suppression: "None" (otherwise Discord cuts the sounds). Keep "Echo Cancellation" and "Automatically determine input sensitivity" on.',
            )}
          </p>
        </div>
      )}
    </div>
  );
}
