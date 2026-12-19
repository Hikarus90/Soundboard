export type GlobalHotkeyModifier = 'ctrl_shift' | 'alt' | 'fn_only';

export interface DesktopInfo {
  platform: string;
  arch: string;
  version: string;
  isWindows: boolean;
}

export interface DesktopAudioConfig {
  outputDeviceId?: string;
  outputDeviceLabel?: string;
  micDeviceId?: string;
  micVolume?: number;
  micGateEnabled?: boolean;
  micGateThresholdDb?: number;
  soundNormalizeEnabled?: boolean;
  soundBoost?: number;
  localMonitor?: boolean;
  autoReconnectRouting?: boolean;
  globalHotkeysEnabled?: boolean;
  globalHotkeyModifier?: GlobalHotkeyModifier;
}

export interface VBCableCheckResult {
  detected: boolean;
  details: string;
}

export interface GlobalShortcutBinding {
  padId: string;
  hotkey: string;
}

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
  }
}

export function isTauriApp(): boolean {
  return typeof window !== 'undefined' && Boolean(window.__TAURI_INTERNALS__);
}

export async function getDesktopInfo(): Promise<DesktopInfo | null> {
  if (!isTauriApp()) return null;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    return await invoke<DesktopInfo>('get_desktop_info');
  } catch {
    return null;
  }
}

export async function loadDesktopConfig(): Promise<DesktopAudioConfig | null> {
  if (!isTauriApp()) return null;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    return await invoke<DesktopAudioConfig | null>('load_desktop_config');
  } catch {
    return null;
  }
}

export async function saveDesktopConfig(config: DesktopAudioConfig): Promise<void> {
  if (!isTauriApp()) return;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('save_desktop_config', { config });
  } catch {
    // Non-fatal fallback: localStorage still holds the user's preferences
  }
}

export async function openWindowsSoundSettings(): Promise<boolean> {
  if (!isTauriApp()) return false;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('open_windows_sound_settings');
    return true;
  } catch {
    return false;
  }
}

export async function detectWindowsVBCable(): Promise<VBCableCheckResult | null> {
  if (!isTauriApp()) return null;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    return await invoke<VBCableCheckResult>('detect_windows_vbcable');
  } catch {
    return null;
  }
}

export async function openExternalUrl(url: string): Promise<void> {
  if (isTauriApp()) {
    try {
      const { open } = await import('@tauri-apps/plugin-shell');
      await open(url);
      return;
    } catch {
      // Fallback below
    }
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

const FUNCTION_KEY_REGEX = /^F([1-9]|1[0-2])$/i;
const SIMPLE_KEY_REGEX = /^[A-Z0-9]$/i;

export function toTauriAccelerator(
  rawHotkey: string,
  modifier: GlobalHotkeyModifier,
): string | null {
  const clean = rawHotkey.trim().toUpperCase();
  if (!clean) return null;

  let keyPart: string | null = null;
  if (FUNCTION_KEY_REGEX.test(clean)) {
    keyPart = clean;
  } else if (clean === 'SPACE') {
    keyPart = 'Space';
  } else if (SIMPLE_KEY_REGEX.test(clean)) {
    keyPart = clean;
  } else if (/^NUM[0-9]$/.test(clean)) {
    keyPart = clean.replace('NUM', 'Numpad');
  }

  if (!keyPart) return null;

  if (modifier === 'fn_only') {
    return FUNCTION_KEY_REGEX.test(clean) ? keyPart : null;
  }
  if (modifier === 'alt') {
    return `Alt+${keyPart}`;
  }
  return `CommandOrControl+Shift+${keyPart}`;
}

export function formatGlobalHotkeyPreview(
  rawHotkey: string,
  modifier: GlobalHotkeyModifier,
): string | null {
  const acc = toTauriAccelerator(rawHotkey, modifier);
  if (!acc) return null;
  return acc.replace('CommandOrControl+', 'Ctrl+');
}

let activeAccelerators: string[] = [];

export async function unregisterAllGlobalShortcuts(): Promise<void> {
  if (!isTauriApp() || activeAccelerators.length === 0) return;
  try {
    const { unregister } = await import('@tauri-apps/plugin-global-shortcut');
    const toRemove = [...activeAccelerators];
    activeAccelerators = [];
    for (const acc of toRemove) {
      await unregister(acc).catch(() => {});
    }
  } catch {
    activeAccelerators = [];
  }
}

export async function syncGlobalShortcuts(
  bindings: GlobalShortcutBinding[],
  modifier: GlobalHotkeyModifier,
  onTrigger: (padId: string) => void,
): Promise<number> {
  if (!isTauriApp()) return 0;
  try {
    const { register, unregister } = await import('@tauri-apps/plugin-global-shortcut');

    const prev = [...activeAccelerators];
    activeAccelerators = [];
    for (const acc of prev) {
      await unregister(acc).catch(() => {});
    }

    const seen = new Set<string>();
    const registered: string[] = [];
    for (const binding of bindings) {
      const acc = toTauriAccelerator(binding.hotkey, modifier);
      if (!acc || seen.has(acc)) continue;
      seen.add(acc);
      try {
        await register(acc, (event) => {
          if (event.state === 'Pressed') {
            onTrigger(binding.padId);
          }
        });
        registered.push(acc);
      } catch {
        // Shortcut may already be claimed by OS or another app; skip safely
      }
    }

    activeAccelerators = registered;
    return registered.length;
  } catch {
    return 0;
  }
}

const DESKTOP_SETTINGS_STORAGE_KEY = 'hikasound_desktop_prefs';

export interface DesktopPreferences {
  globalHotkeysEnabled: boolean;
  globalHotkeyModifier: GlobalHotkeyModifier;
  autoReconnectRouting: boolean;
}

export const DEFAULT_DESKTOP_PREFS: DesktopPreferences = {
  globalHotkeysEnabled: true,
  globalHotkeyModifier: 'ctrl_shift',
  autoReconnectRouting: true,
};

export function readDesktopPreferences(): DesktopPreferences {
  try {
    const raw = localStorage.getItem(DESKTOP_SETTINGS_STORAGE_KEY);
    if (!raw) return DEFAULT_DESKTOP_PREFS;
    const parsed = JSON.parse(raw) as Partial<DesktopPreferences>;
    const modifier: GlobalHotkeyModifier =
      parsed.globalHotkeyModifier === 'alt' ||
      parsed.globalHotkeyModifier === 'fn_only' ||
      parsed.globalHotkeyModifier === 'ctrl_shift'
        ? parsed.globalHotkeyModifier
        : 'ctrl_shift';
    return {
      globalHotkeysEnabled:
        typeof parsed.globalHotkeysEnabled === 'boolean'
          ? parsed.globalHotkeysEnabled
          : true,
      globalHotkeyModifier: modifier,
      autoReconnectRouting:
        typeof parsed.autoReconnectRouting === 'boolean'
          ? parsed.autoReconnectRouting
          : true,
    };
  } catch {
    return DEFAULT_DESKTOP_PREFS;
  }
}

export function writeDesktopPreferences(prefs: DesktopPreferences): void {
  try {
    localStorage.setItem(DESKTOP_SETTINGS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}
