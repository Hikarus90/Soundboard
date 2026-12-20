/**
 * One-click Discord setup for the Windows desktop app.
 *
 * 1. Ask for microphone permission (needed to see device names).
 * 2. Install VB-Cable if missing (one administrator prompt).
 * 3. Remember the user's real microphone.
 * 4. Send HikaSound's output to "CABLE Input" and mix the real mic into it.
 * 5. Make "CABLE Output" the Windows default microphone, so Discord (input set
 *    to "Default", as it is out of the box) hears voice + sounds. The Rust side
 *    restores the real microphone when HikaSound closes.
 */
import { audioEngine, isVirtualOutputLabel, VIRTUAL_CABLE_REGEX } from './audioEngine';
import { isTauriApp } from './tauriBridge';

export type SetupStep = 'permission' | 'install' | 'routing' | 'verify' | 'windows' | 'done';

export interface DiscordModeStatus {
  supported: boolean;
  active: boolean;
  cableInstalled: boolean;
  physicalMicName: string | null;
}

const AUTO_MODE_KEY = 'hikasound_discord_auto_mode';

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const core = await import('@tauri-apps/api/core');
  try {
    return await core.invoke<T>(cmd, args);
  } catch (err) {
    throw new Error(typeof err === 'string' ? err : err instanceof Error ? err.message : String(err));
  }
}

export function isDiscordAutoModeEnabled(): boolean {
  try {
    return localStorage.getItem(AUTO_MODE_KEY) === '1';
  } catch {
    return false;
  }
}

function setAutoMode(on: boolean) {
  try {
    if (on) localStorage.setItem(AUTO_MODE_KEY, '1');
    else localStorage.removeItem(AUTO_MODE_KEY);
  } catch {
    // ignore
  }
}

export async function getDiscordModeStatus(): Promise<DiscordModeStatus | null> {
  if (!isTauriApp()) return null;
  try {
    return await invoke<DiscordModeStatus>('discord_mode_status');
  } catch {
    return null;
  }
}

/** Chromium lists pseudo-devices "default" and "communications": skip them. */
function isRealDevice(d: MediaDeviceInfo) {
  return d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications';
}

async function ensureMicPermission(): Promise<void> {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((t) => t.stop());
  } catch {
    throw new Error(
      'Serve il permesso di usare il microfono: quando HikaSound lo chiede, clicca "Consenti".',
    );
  }
}

async function waitForCableOutput(timeoutMs: number): Promise<MediaDeviceInfo | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const cable = devices.find(
      (d) => d.kind === 'audiooutput' && isRealDevice(d) && isVirtualOutputLabel(d.label),
    );
    if (cable) return cable;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return null;
}

function normalise(label: string) {
  return label.toLowerCase().replace(/\s+/g, ' ').trim();
}

function pickPhysicalMic(devices: MediaDeviceInfo[], preferredName: string | null) {
  const inputs = devices.filter(
    (d) => d.kind === 'audioinput' && isRealDevice(d) && !VIRTUAL_CABLE_REGEX.test(d.label),
  );
  if (preferredName) {
    const want = normalise(preferredName);
    const exact = inputs.find((d) => normalise(d.label) === want);
    if (exact) return exact;
    const partial = inputs.find((d) => normalise(d.label).includes(want) || want.includes(normalise(d.label)));
    if (partial) return partial;
  }
  return inputs[0] ?? null;
}

export async function runDiscordAutoSetup(
  onStep: (step: SetupStep) => void,
  options: { allowInstall: boolean } = { allowInstall: true },
): Promise<DiscordModeStatus> {
  if (!isTauriApp()) throw new Error('Disponibile solo nell’app per PC.');

  onStep('permission');
  await ensureMicPermission();

  let status = await invoke<DiscordModeStatus>('discord_mode_status');
  if (!status.supported) throw new Error('La configurazione automatica è disponibile solo su Windows.');

  if (!status.cableInstalled) {
    if (!options.allowInstall) throw new Error('Cavo virtuale non installato.');
    onStep('install');
    await invoke('install_vbcable');
    status = await invoke<DiscordModeStatus>('discord_mode_status');
  }

  onStep('routing');
  const cableOut = await waitForCableOutput(20_000);
  if (!cableOut) {
    throw new Error('Il cavo virtuale non è ancora visibile. Riavvia il PC e premi di nuovo il pulsante.');
  }
  const devices = await navigator.mediaDevices.enumerateDevices();
  const mic = pickPhysicalMic(devices, status.physicalMicName);

  await audioEngine.setOutputDevice(cableOut.deviceId, cableOut.label);
  if (mic) {
    await audioEngine.setMicPassthrough(true, mic.deviceId);
  }
  // Let the user hear the sounds too, otherwise they'd only reach Discord.
  audioEngine.setLocalMonitor(true);

  onStep('verify');
  await invoke('cable_fix_levels').catch(() => {});
  if (!(await findWorkingRoute())) {
    throw new Error(
      'Il suono non arriva nel cavo virtuale. Riavvia il PC (serve dopo la prima installazione del cavo) e premi di nuovo il pulsante. Se continua, mandami uno screenshot di questo messaggio.',
    );
  }

  onStep('windows');
  const finalStatus = await invoke<DiscordModeStatus>('discord_mode_enable');
  setAutoMode(true);
  onStep('done');
  return finalStatus;
}

export async function disableDiscordAutoMode(): Promise<void> {
  setAutoMode(false);
  await audioEngine.setMicPassthrough(false).catch(() => {});
  await audioEngine.setOutputDevice('').catch(() => {});
  if (isTauriApp()) await invoke('discord_mode_disable');
}

/** At app start: silently re-apply Discord mode if the user turned it on. */
export async function resumeDiscordAutoMode(): Promise<void> {
  if (!isTauriApp() || !isDiscordAutoModeEnabled()) return;
  try {
    await runDiscordAutoSetup(() => {}, { allowInstall: false });
  } catch {
    // The setup card shows the problem when the user opens it.
  }
}

/**
 * Plays a test chime and asks Windows how loud "CABLE Input" got.
 * Returns the peak (0..1), or null when it cannot be measured.
 */
export async function measureCableSignal(): Promise<number | null> {
  if (!isTauriApp()) return null;
  try {
    const measuring = invoke<number>('cable_input_peak', { ms: 1500 });
    await new Promise((r) => setTimeout(r, 150));
    await audioEngine.playTestChime();
    return await measuring;
  } catch {
    return null;
  }
}

const AUDIBLE_PEAK = 0.003;

/** Tries each way of reaching the cable until Windows confirms audio arrives. */
async function findWorkingRoute(): Promise<boolean> {
  const current = audioEngine.getRoutingStrategy();
  const strategies = [current, ...audioEngine.getAvailableRoutingStrategies().filter((s) => s !== current)];
  for (const strategy of strategies) {
    if (strategy !== audioEngine.getRoutingStrategy()) {
      await audioEngine.setRoutingStrategy(strategy).catch(() => {});
    }
    const peak = await measureCableSignal();
    if (peak === null) return true; // cannot measure: don't block the user
    if (peak > AUDIBLE_PEAK) return true;
  }
  return false;
}
