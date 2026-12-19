import type { User } from 'firebase/auth';
import {
  Bytes,
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  increment,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import {
  auth,
  db,
  handleFirestoreError,
  isCurrentUserVerified,
  logFirestoreWarning,
  OperationType,
} from './firebase';
import { audioEngine } from './audioEngine';
import { tr } from './i18n';
import {
  normalizeTags,
  SOUND_CATEGORY_IDS,
  VALIDATION_LIMITS,
  type CreatorFollow,
  type DeviceSession,
  type DeviceType,
  type PadColor,
  type PadIcon,
  type PlaybackMode,
  type PublicProfile,
  type Soundboard,
  type SoundCategory,
  type SoundPad,
} from '../types/soundboard';

const ALLOWED_AUDIO_MIME_TYPES = new Set([
  'audio/mpeg',
  'audio/webm',
  'audio/ogg',
  'audio/mp4',
  'audio/wav',
]);

function normalizeAudioMimeType(raw: string): string {
  const clean = (raw || '').split(';')[0].trim().toLowerCase();
  if (!ALLOWED_AUDIO_MIME_TYPES.has(clean)) {
    throw new Error(
      tr(
        'Formato audio non supportato. Usa MP3, WebM, OGG, M4A o WAV.',
        'Unsupported audio format. Use MP3, WebM, OGG, M4A, or WAV.',
      ),
    );
  }
  return clean;
}

function isValidNicknameValue(nick: string): boolean {
  return (
    nick.length >= VALIDATION_LIMITS.NICKNAME_MIN &&
    nick.length <= VALIDATION_LIMITS.NICKNAME_MAX &&
    VALIDATION_LIMITS.NICKNAME_REGEX.test(nick)
  );
}

function assertVerifiedEmail(): void {
  if (!isCurrentUserVerified()) {
    throw new Error(
      tr(
        'Verifica la tua email Google prima di salvare o modificare dati su HikaSound.',
        'Verify your Google email before saving or editing data on HikaSound.',
      ),
    );
  }
}

function clampNumber(val: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, val));
}

function sanitizeCategory(raw?: SoundCategory | string | null): SoundCategory | undefined {
  if (!raw) return undefined;
  return SOUND_CATEGORY_IDS.includes(raw as SoundCategory) ? (raw as SoundCategory) : undefined;
}

function generateId(prefix: string): string {
  const raw =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID().replace(/-/g, '')
      : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}_${raw}`.slice(0, 64);
}

const DEVICE_TOKEN_KEY = 'hikasound_device_token';
const DEVICE_REGISTERED_PREFIX = 'hikasound_device_reg_';

export function getOrCreateDeviceToken(): string {
  try {
    const existing = localStorage.getItem(DEVICE_TOKEN_KEY);
    if (existing && /^[a-zA-Z0-9_-]{8,40}$/.test(existing)) {
      return existing;
    }
    const created =
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID().replace(/-/g, '').slice(0, 20)
        : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem(DEVICE_TOKEN_KEY, created);
    return created;
  } catch {
    return `ses_${Math.random().toString(36).slice(2, 12)}`;
  }
}

export function getDeviceIdForUser(uid: string): string {
  return `${uid}_${getOrCreateDeviceToken()}`.slice(0, 120);
}

export function detectClientDeviceInfo(): {
  deviceName: string;
  deviceType: DeviceType;
  browser: string;
  os: string;
} {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const uaLower = ua.toLowerCase();

  let os = 'Sconosciuto';
  if (uaLower.includes('iphone') || uaLower.includes('ipad')) os = uaLower.includes('ipad') ? 'iPadOS' : 'iOS';
  else if (uaLower.includes('android')) os = 'Android';
  else if (uaLower.includes('windows')) os = 'Windows';
  else if (uaLower.includes('mac os x') || uaLower.includes('macintosh')) os = 'macOS';
  else if (uaLower.includes('cros')) os = 'ChromeOS';
  else if (uaLower.includes('linux')) os = 'Linux';

  let browser = 'Browser';
  if (uaLower.includes('edg/')) browser = 'Edge';
  else if (uaLower.includes('opr/') || uaLower.includes('opera')) browser = 'Opera';
  else if (uaLower.includes('firefox/')) browser = 'Firefox';
  else if (uaLower.includes('chrome/') && !uaLower.includes('edg/')) browser = 'Chrome';
  else if (uaLower.includes('safari/') && !uaLower.includes('chrome/')) browser = 'Safari';

  let deviceType: DeviceType = 'desktop';
  if (uaLower.includes('ipad') || (uaLower.includes('android') && !uaLower.includes('mobile'))) {
    deviceType = 'tablet';
  } else if (uaLower.includes('mobile') || uaLower.includes('iphone') || uaLower.includes('android')) {
    deviceType = 'mobile';
  }

  return {
    deviceName: `${browser} su ${os}`.slice(0, 80),
    deviceType,
    browser: browser.slice(0, 40),
    os: os.slice(0, 40),
  };
}

const deviceRegInFlight = new Map<string, Promise<'active' | 'revoked'>>();

export async function registerOrVerifyCurrentDevice(
  uid: string,
  forceFresh = false,
): Promise<'active' | 'revoked'> {
  const existingPromise = deviceRegInFlight.get(uid);
  if (existingPromise) {
    return existingPromise;
  }

  const task = (async (): Promise<'active' | 'revoked'> => {
    const deviceId = getDeviceIdForUser(uid);
    const regKey = `${DEVICE_REGISTERED_PREFIX}${uid}`;
    const path = `devices/${deviceId}`;

    if (forceFresh) {
      try {
        localStorage.removeItem(regKey);
      } catch {
        // ignore
      }
    }

    let wasPreviouslyRegistered = false;
    try {
      wasPreviouslyRegistered = localStorage.getItem(regKey) === deviceId;
    } catch {
      wasPreviouslyRegistered = false;
    }

    try {
      const ref = doc(db, 'devices', deviceId);
      const snap = await getDoc(ref);

      if (!isCurrentUserVerified()) {
        return 'active';
      }

      if (!snap.exists()) {
        if (wasPreviouslyRegistered && !forceFresh) {
          try {
            localStorage.removeItem(regKey);
          } catch {
            // ignore
          }
          return 'revoked';
        }

        const info = detectClientDeviceInfo();
        await setDoc(ref, {
          ownerId: uid,
          deviceId,
          deviceName: info.deviceName,
          deviceType: info.deviceType,
          browser: info.browser,
          os: info.os,
          lastActiveAt: serverTimestamp(),
          createdAt: serverTimestamp(),
        });
        try {
          localStorage.setItem(regKey, deviceId);
        } catch {
          // ignore
        }
        return 'active';
      }

      const info = detectClientDeviceInfo();
      await updateDoc(ref, {
        deviceType: info.deviceType,
        browser: info.browser,
        os: info.os,
        lastActiveAt: serverTimestamp(),
      });
      try {
        localStorage.setItem(regKey, deviceId);
      } catch {
        // ignore
      }
      return 'active';
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  })().finally(() => {
    deviceRegInFlight.delete(uid);
  });

  deviceRegInFlight.set(uid, task);
  return task;
}

export function clearDeviceRegistrationFlag(uid: string) {
  try {
    localStorage.removeItem(`${DEVICE_REGISTERED_PREFIX}${uid}`);
  } catch {
    // ignore
  }
}

export async function unregisterCurrentDevice(uid: string): Promise<void> {
  const deviceId = getDeviceIdForUser(uid);
  const path = `devices/${deviceId}`;
  clearDeviceRegistrationFlag(uid);
  if (!isCurrentUserVerified()) return;
  try {
    await deleteDoc(doc(db, 'devices', deviceId));
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code?: unknown }).code || '')
        : '';
    if (code !== 'not-found') {
      logFirestoreWarning(error, OperationType.DELETE, path);
    }
  }
}

export function subscribeUserDevices(
  uid: string,
  onChange: (devices: DeviceSession[]) => void,
): Unsubscribe {
  const path = 'devices';
  const q = query(collection(db, path), where('ownerId', '==', uid), limit(50));
  return onSnapshot(
    q,
    (snapshot) => {
      const items: DeviceSession[] = snapshot.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<DeviceSession, 'id'>),
      }));
      items.sort((a, b) => toMillis(b.lastActiveAt) - toMillis(a.lastActiveAt));
      onChange(items);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    },
  );
}

export function watchCurrentDeviceRevocation(
  uid: string,
  onRevoked: () => void,
): Unsubscribe {
  const deviceId = getDeviceIdForUser(uid);
  const path = `devices/${deviceId}`;
  let sawExisting = false;
  return onSnapshot(
    doc(db, 'devices', deviceId),
    (snap) => {
      if (snap.exists()) {
        sawExisting = true;
      } else if (sawExisting) {
        clearDeviceRegistrationFlag(uid);
        onRevoked();
      }
    },
    (error) => {
      handleFirestoreError(error, OperationType.GET, path);
    },
  );
}

export async function renameDevice(deviceId: string, newName: string): Promise<void> {
  assertVerifiedEmail();
  const cleanName = newName.trim().slice(0, 80);
  if (!cleanName) throw new Error('Inserisci un nome valido per il dispositivo.');
  const path = `devices/${deviceId}`;
  try {
    await updateDoc(doc(db, 'devices', deviceId), {
      deviceName: cleanName,
      lastActiveAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function disconnectDevice(deviceId: string): Promise<void> {
  assertVerifiedEmail();
  const path = `devices/${deviceId}`;
  try {
    await deleteDoc(doc(db, 'devices', deviceId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export function toMillis(ts: unknown): number {
  if (!ts) return 0;
  if (ts instanceof Timestamp) return ts.toMillis();
  if (typeof ts === 'object' && ts !== null && 'toMillis' in ts && typeof (ts as { toMillis: () => number }).toMillis === 'function') {
    return (ts as { toMillis: () => number }).toMillis();
  }
  return 0;
}

const bootstrapInFlight = new Map<string, Promise<string>>();

export async function ensureUserBootstrap(user: User): Promise<string> {
  const existingPromise = bootstrapInFlight.get(user.uid);
  if (existingPromise) {
    return existingPromise;
  }

  const task = (async (): Promise<string> => {
    const userRef = doc(db, 'users', user.uid);
    let defaultBoardId = '';

    try {
      const snap = await getDoc(userRef);
      if (!snap.exists()) {
        if (!user.emailVerified) {
          return '';
        }
        defaultBoardId = generateId('board');
        await setDoc(userRef, {
          uid: user.uid,
          displayName: (user.displayName || 'Utente HikaSound').slice(0, 100),
          defaultBoardId,
          masterVolume: 1,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        const boardRef = doc(db, 'boards', defaultBoardId);
        await setDoc(boardRef, {
          ownerId: user.uid,
          name: 'Soundboard Principale',
          order: 0,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else {
        const data = snap.data();
        defaultBoardId = typeof data.defaultBoardId === 'string' ? data.defaultBoardId : '';
        const boardsSnap = await getDocs(
          query(collection(db, 'boards'), where('ownerId', '==', user.uid), limit(1)),
        );
        if (boardsSnap.empty) {
          if (!user.emailVerified) {
            return '';
          }
          defaultBoardId = generateId('board');
          await setDoc(doc(db, 'boards', defaultBoardId), {
            ownerId: user.uid,
            name: 'Soundboard Principale',
            order: 0,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          await updateDoc(userRef, {
            defaultBoardId,
            updatedAt: serverTimestamp(),
          });
        } else if (!defaultBoardId) {
          defaultBoardId = boardsSnap.docs[0].id;
        }
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `users/${user.uid}`);
    }

    return defaultBoardId;
  })().finally(() => {
    bootstrapInFlight.delete(user.uid);
  });

  bootstrapInFlight.set(user.uid, task);
  return task;
}

export function subscribeUserBoards(
  uid: string,
  onChange: (boards: Soundboard[]) => void,
): Unsubscribe {
  const path = 'boards';
  const q = query(collection(db, path), where('ownerId', '==', uid), limit(30));
  return onSnapshot(
    q,
    (snapshot) => {
      const items: Soundboard[] = snapshot.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<Soundboard, 'id'>),
      }));
      items.sort((a, b) => a.order - b.order);
      onChange(items);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    },
  );
}

export function subscribeUserPads(
  uid: string,
  onChange: (pads: SoundPad[]) => void,
): Unsubscribe {
  const path = 'pads';
  const q = query(collection(db, path), where('ownerId', '==', uid), limit(100));
  return onSnapshot(
    q,
    (snapshot) => {
      const items: SoundPad[] = snapshot.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<SoundPad, 'id'>),
      }));
      items.sort((a, b) => a.order - b.order);
      onChange(items);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    },
  );
}

export async function createBoard(
  uid: string,
  name: string,
  order: number,
  options?: {
    isPublic?: boolean;
    description?: string;
    authorNickname?: string;
    category?: SoundCategory;
    tags?: string[];
  },
): Promise<string> {
  assertVerifiedEmail();
  const cleanName = name.trim().slice(0, VALIDATION_LIMITS.BOARD_NAME_MAX);
  if (!cleanName) throw new Error('Inserisci un nome per la soundboard.');
  const boardId = generateId('board');
  const path = `boards/${boardId}`;
  const isPublic = Boolean(options?.isPublic);
  const cleanDesc = (options?.description || '').trim().slice(0, VALIDATION_LIMITS.BOARD_DESC_MAX);
  const cleanNick = (options?.authorNickname || '').trim().slice(0, VALIDATION_LIMITS.NICKNAME_MAX);
  const cleanCategory = sanitizeCategory(options?.category);
  const cleanTags = normalizeTags(options?.tags);

  if (isPublic && !isValidNicknameValue(cleanNick)) {
    throw new Error('Imposta un nickname valido prima di pubblicare una soundboard.');
  }

  const payload: Record<string, unknown> = {
    ownerId: uid,
    name: cleanName,
    order: clampNumber(order, 0, 10000, 0),
    isPublic,
    likesCount: 0,
    padCount: 0,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  if (cleanDesc) {
    payload.description = cleanDesc;
  }
  if (isPublic && isValidNicknameValue(cleanNick)) {
    payload.authorNickname = cleanNick;
  }
  if (cleanCategory) {
    payload.category = cleanCategory;
  }
  if (cleanTags.length > 0) {
    payload.tags = cleanTags;
  }

  try {
    await setDoc(doc(db, 'boards', boardId), payload);
    return boardId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function renameBoard(boardId: string, name: string): Promise<void> {
  assertVerifiedEmail();
  const cleanName = name.trim().slice(0, VALIDATION_LIMITS.BOARD_NAME_MAX);
  if (!cleanName) throw new Error('Nome non valido.');
  const path = `boards/${boardId}`;
  try {
    await updateDoc(doc(db, 'boards', boardId), {
      name: cleanName,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateBoardDetails(
  boardId: string,
  updates: {
    name: string;
    isPublic: boolean;
    description?: string;
    authorNickname?: string;
    category?: SoundCategory | null;
    tags?: string[];
    padsInBoard?: SoundPad[];
  },
): Promise<void> {
  assertVerifiedEmail();
  const cleanName = updates.name.trim().slice(0, VALIDATION_LIMITS.BOARD_NAME_MAX);
  if (!cleanName) throw new Error('Inserisci un nome valido per la soundboard.');
  const cleanDesc = (updates.description || '').trim().slice(0, VALIDATION_LIMITS.BOARD_DESC_MAX);
  const cleanNick = (updates.authorNickname || '').trim().slice(0, VALIDATION_LIMITS.NICKNAME_MAX);

  if (updates.isPublic && !isValidNicknameValue(cleanNick)) {
    throw new Error('Imposta un nickname pubblico valido prima di condividere la soundboard.');
  }

  const path = `boards/${boardId}`;
  try {
    const boardPayload: Record<string, unknown> = {
      name: cleanName,
      isPublic: updates.isPublic,
      description: cleanDesc,
      authorNickname: updates.isPublic && isValidNicknameValue(cleanNick) ? cleanNick : deleteField(),
      updatedAt: serverTimestamp(),
    };
    if (updates.padsInBoard) {
      boardPayload.padCount = clampNumber(updates.padsInBoard.length, 0, 1000, 0);
    }
    if (updates.category !== undefined) {
      const cleanCategory = sanitizeCategory(updates.category);
      boardPayload.category = cleanCategory || deleteField();
    }
    if (updates.tags !== undefined) {
      const cleanTags = normalizeTags(updates.tags);
      boardPayload.tags = cleanTags.length > 0 ? cleanTags : deleteField();
    }

    const batch = writeBatch(db);
    batch.update(doc(db, 'boards', boardId), boardPayload);

    const pads = updates.padsInBoard || [];
    // Keep batch safely under Firestore 500-op limit
    for (const pad of pads.slice(0, 200)) {
      const padUpdate: Record<string, unknown> = {
        isPublic: updates.isPublic,
        authorNickname: updates.isPublic && isValidNicknameValue(cleanNick) ? cleanNick : deleteField(),
        updatedAt: serverTimestamp(),
      };
      batch.update(doc(db, 'pads', pad.id), padUpdate);
      batch.update(doc(db, 'audioBlobs', pad.audioBlobId), {
        isPublic: updates.isPublic,
      });
    }

    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteBoardAndPads(_uid: string, boardId: string, boardPads: SoundPad[]): Promise<void> {
  assertVerifiedEmail();
  for (const pad of boardPads) {
    await deletePad(pad);
  }
  const path = `boards/${boardId}`;
  try {
    await deleteDoc(doc(db, 'boards', boardId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export interface SavePadInput {
  uid: string;
  boardId: string;
  label: string;
  color: PadColor;
  icon: PadIcon;
  emoji?: string;
  imageDataUrl?: string;
  hotkey: string;
  volume: number;
  playbackMode: PlaybackMode;
  loop: boolean;
  order: number;
  sourceType: 'youtube' | 'upload';
  youtubeVideoId?: string;
  sourceTitle: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  waveformPeaks: number[];
  mimeType: string;
  audioBytes: Uint8Array;
  isPublic?: boolean;
  authorNickname?: string;
  category?: SoundCategory;
  tags?: string[];
}

function sanitizePadEmoji(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim().slice(0, VALIDATION_LIMITS.PAD_EMOJI_MAX);
  return trimmed.length > 0 ? trimmed : undefined;
}

function sanitizePadImageDataUrl(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (
    trimmed.length > 0 &&
    trimmed.length <= VALIDATION_LIMITS.PAD_IMAGE_DATA_URL_MAX &&
    VALIDATION_LIMITS.PAD_IMAGE_DATA_URL_REGEX.test(trimmed)
  ) {
    return trimmed;
  }
  return undefined;
}

export async function savePadWithAudio(input: SavePadInput): Promise<SoundPad> {
  assertVerifiedEmail();
  const cleanLabel = input.label.trim().slice(0, VALIDATION_LIMITS.LABEL_MAX);
  if (!cleanLabel) throw new Error('Inserisci un’etichetta per il bottone.');
  if (input.audioBytes.byteLength === 0 || input.audioBytes.byteLength > VALIDATION_LIMITS.MAX_AUDIO_BYTES) {
    throw new Error('Dimensione audio non valida per il salvataggio cloud.');
  }

  const blobId = generateId('blob');
  const padId = generateId('pad');
  const cleanMimeType = normalizeAudioMimeType(input.mimeType);
  const cleanHotkey = input.hotkey.trim().slice(0, VALIDATION_LIMITS.HOTKEY_MAX);
  const cleanSourceTitle = input.sourceTitle.trim().slice(0, VALIDATION_LIMITS.SOURCE_TITLE_MAX);
  const safeDurationSec = clampNumber(input.durationSec, 0.05, 65, 1);
  const safeStartSec = clampNumber(input.startSec, 0, 86399.9, 0);
  const safeEndSec = Math.max(
    safeStartSec + 0.05,
    clampNumber(input.endSec, safeStartSec + 0.05, 86400, safeStartSec + safeDurationSec),
  );
  const safeOrder = clampNumber(input.order, 0, 100000, 0);
  const safeVolume = clampNumber(input.volume, 0, 1.5, 1);
  const safePeaks =
    input.waveformPeaks.length > 0
      ? input.waveformPeaks.slice(0, 64).map((n) => Number(Math.max(0.05, Math.min(1, n)).toFixed(3)))
      : [0.3, 0.6, 0.8, 0.4];
  const isPublic = Boolean(input.isPublic);
  const cleanNick = (input.authorNickname || '').trim().slice(0, VALIDATION_LIMITS.NICKNAME_MAX);
  const validPublicNick = isPublic && isValidNicknameValue(cleanNick) ? cleanNick : undefined;
  const cleanEmoji = sanitizePadEmoji(input.emoji);
  const cleanImageDataUrl = sanitizePadImageDataUrl(input.imageDataUrl);
  const cleanCategory = sanitizeCategory(input.category);
  const cleanTags = normalizeTags(input.tags);

  try {
    await setDoc(doc(db, 'audioBlobs', blobId), {
      ownerId: input.uid,
      mimeType: cleanMimeType,
      byteSize: input.audioBytes.byteLength,
      durationSec: safeDurationSec,
      audioBytes: Bytes.fromUint8Array(input.audioBytes),
      isPublic,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `audioBlobs/${blobId}`);
  }

  await audioEngine.saveToCache(blobId, input.audioBytes, cleanMimeType);

  const padPayload: Record<string, unknown> = {
    ownerId: input.uid,
    boardId: input.boardId,
    audioBlobId: blobId,
    label: cleanLabel,
    color: input.color,
    icon: input.icon,
    hotkey: cleanHotkey,
    volume: safeVolume,
    playbackMode: input.playbackMode,
    loop: input.loop,
    order: safeOrder,
    sourceType: input.sourceType,
    sourceTitle: cleanSourceTitle,
    startSec: safeStartSec,
    endSec: safeEndSec,
    durationSec: safeDurationSec,
    waveformPeaks: safePeaks,
    playCount: 0,
    isPublic,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  if (cleanEmoji) {
    padPayload.emoji = cleanEmoji;
  }
  if (cleanImageDataUrl) {
    padPayload.imageDataUrl = cleanImageDataUrl;
  }
  if (validPublicNick) {
    padPayload.authorNickname = validPublicNick;
  }
  if (cleanCategory) {
    padPayload.category = cleanCategory;
  }
  if (cleanTags.length > 0) {
    padPayload.tags = cleanTags;
  }

  if (input.youtubeVideoId) {
    padPayload.youtubeVideoId = input.youtubeVideoId.slice(0, 20);
  }

  try {
    await setDoc(doc(db, 'pads', padId), padPayload);
  } catch (error) {
    // Best-effort cleanup of orphaned audio blob if pad creation fails
    try {
      await deleteDoc(doc(db, 'audioBlobs', blobId));
      await audioEngine.removeFromCache(blobId);
    } catch (cleanupErr) {
      logFirestoreWarning(cleanupErr, OperationType.DELETE, `audioBlobs/${blobId}`);
    }
    handleFirestoreError(error, OperationType.CREATE, `pads/${padId}`);
  }

  return {
    id: padId,
    ownerId: input.uid,
    boardId: input.boardId,
    audioBlobId: blobId,
    label: cleanLabel,
    color: input.color,
    icon: input.icon,
    emoji: cleanEmoji,
    imageDataUrl: cleanImageDataUrl,
    hotkey: cleanHotkey,
    volume: safeVolume,
    playbackMode: input.playbackMode,
    loop: input.loop,
    order: safeOrder,
    sourceType: input.sourceType,
    youtubeVideoId: input.youtubeVideoId,
    sourceTitle: cleanSourceTitle,
    startSec: safeStartSec,
    endSec: safeEndSec,
    durationSec: safeDurationSec,
    waveformPeaks: safePeaks,
    playCount: 0,
    isPublic,
    authorNickname: validPublicNick,
    category: cleanCategory,
    tags: cleanTags.length > 0 ? cleanTags : undefined,
  };
}

export async function fetchAudioBlobBytes(blobId: string): Promise<{ bytes: Uint8Array; mimeType: string }> {
  const path = `audioBlobs/${blobId}`;
  try {
    const snap = await getDoc(doc(db, 'audioBlobs', blobId));
    if (!snap.exists()) {
      throw new Error('File audio non trovato nel cloud.');
    }
    const data = snap.data();
    const audioBytesField = data.audioBytes as Bytes;
    const bytes = audioBytesField.toUint8Array();
    const mimeType = typeof data.mimeType === 'string' ? data.mimeType : 'audio/mpeg';
    return { bytes, mimeType };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function updatePadSettings(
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
    audioBlobId?: string;
    isPublic?: boolean;
    authorNickname?: string;
    category?: SoundCategory | null;
    tags?: string[];
  },
): Promise<void> {
  assertVerifiedEmail();
  const cleanLabel = updates.label.trim().slice(0, VALIDATION_LIMITS.LABEL_MAX);
  if (!cleanLabel) throw new Error('Inserisci un nome valido per il bottone.');
  const path = `pads/${padId}`;
  try {
    const payload: Record<string, unknown> = {
      boardId: updates.boardId,
      label: cleanLabel,
      color: updates.color,
      icon: updates.icon,
      hotkey: updates.hotkey.trim().slice(0, VALIDATION_LIMITS.HOTKEY_MAX),
      volume: clampNumber(updates.volume, 0, 1.5, 1),
      playbackMode: updates.playbackMode,
      loop: updates.loop,
      order: clampNumber(updates.order, 0, 100000, 0),
      updatedAt: serverTimestamp(),
    };
    if (updates.emoji !== undefined) {
      const cleanEmoji = sanitizePadEmoji(updates.emoji);
      payload.emoji = cleanEmoji || deleteField();
    }
    if (updates.imageDataUrl !== undefined) {
      const cleanImg = sanitizePadImageDataUrl(updates.imageDataUrl);
      payload.imageDataUrl = cleanImg || deleteField();
    }
    if (typeof updates.isPublic === 'boolean') {
      payload.isPublic = updates.isPublic;
      if (!updates.isPublic) {
        payload.authorNickname = deleteField();
      } else if (updates.authorNickname) {
        const cleanNick = updates.authorNickname.trim().slice(0, VALIDATION_LIMITS.NICKNAME_MAX);
        if (isValidNicknameValue(cleanNick)) {
          payload.authorNickname = cleanNick;
        }
      }
    } else if (updates.authorNickname) {
      const cleanNick = updates.authorNickname.trim().slice(0, VALIDATION_LIMITS.NICKNAME_MAX);
      if (isValidNicknameValue(cleanNick)) {
        payload.authorNickname = cleanNick;
      }
    }
    if (updates.category !== undefined) {
      const cleanCategory = sanitizeCategory(updates.category);
      payload.category = cleanCategory || deleteField();
    }
    if (updates.tags !== undefined) {
      const cleanTags = normalizeTags(updates.tags);
      payload.tags = cleanTags.length > 0 ? cleanTags : deleteField();
    }

    const batch = writeBatch(db);
    batch.update(doc(db, 'pads', padId), payload);
    if (updates.audioBlobId && typeof updates.isPublic === 'boolean') {
      batch.update(doc(db, 'audioBlobs', updates.audioBlobId), {
        isPublic: updates.isPublic,
      });
    }
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function incrementPadPlayCount(padId: string): Promise<void> {
  if (!isCurrentUserVerified()) return;
  const path = `pads/${padId}`;
  try {
    await updateDoc(doc(db, 'pads', padId), {
      playCount: increment(1),
      lastPlayedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    logFirestoreWarning(error, OperationType.UPDATE, path);
  }
}

export async function deletePad(pad: SoundPad): Promise<void> {
  assertVerifiedEmail();
  audioEngine.stopPad(pad.id);
  const padPath = `pads/${pad.id}`;
  try {
    await deleteDoc(doc(db, 'pads', pad.id));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, padPath);
  }

  const blobPath = `audioBlobs/${pad.audioBlobId}`;
  try {
    await deleteDoc(doc(db, 'audioBlobs', pad.audioBlobId));
    await audioEngine.removeFromCache(pad.audioBlobId);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, blobPath);
  }

  // Best-effort cleanup of owner's own favorite marker if it exists
  if (auth.currentUser?.uid === pad.ownerId) {
    const favId = `${pad.id}_${pad.ownerId}`;
    const favPath = `padFavorites/${favId}`;
    try {
      const favRef = doc(db, 'padFavorites', favId);
      const favSnap = await getDoc(favRef);
      if (favSnap.exists()) {
        await deleteDoc(favRef);
      }
    } catch (error) {
      logFirestoreWarning(error, OperationType.DELETE, favPath);
    }
  }
}

export async function getPublicProfile(uid: string): Promise<PublicProfile | null> {
  const path = `publicProfiles/${uid}`;
  try {
    const snap = await getDoc(doc(db, 'publicProfiles', uid));
    if (!snap.exists()) return null;
    return snap.data() as PublicProfile;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function savePublicProfile(
  uid: string,
  nickname: string,
  bio?: string,
  userBoards?: Soundboard[],
  userPads?: SoundPad[],
): Promise<PublicProfile> {
  assertVerifiedEmail();
  const cleanNick = nickname.trim().slice(0, VALIDATION_LIMITS.NICKNAME_MAX);
  if (!isValidNicknameValue(cleanNick)) {
    throw new Error(
      'Il nickname deve avere tra 2 e 32 caratteri (solo lettere, numeri, spazi, . _ -).',
    );
  }
  const cleanBio = (bio || '').trim().slice(0, VALIDATION_LIMITS.BIO_MAX);
  const path = `publicProfiles/${uid}`;

  try {
    const ref = doc(db, 'publicProfiles', uid);
    const snap = await getDoc(ref);
    const existingFollowers = snap.exists()
      ? Number((snap.data() as PublicProfile).followersCount ?? 0)
      : 0;
    if (!snap.exists()) {
      await setDoc(ref, {
        uid,
        nickname: cleanNick,
        ...(cleanBio ? { bio: cleanBio } : {}),
        followersCount: 0,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        nickname: cleanNick,
        bio: cleanBio,
        updatedAt: serverTimestamp(),
      });
    }

    // Propagate updated nickname to user's existing public boards & pads
    const pubBoards = (userBoards || []).filter((b) => b.isPublic);
    const pubPads = (userPads || []).filter((p) => p.isPublic);
    if (pubBoards.length > 0 || pubPads.length > 0) {
      const batch = writeBatch(db);
      for (const b of pubBoards.slice(0, 50)) {
        batch.update(doc(db, 'boards', b.id), {
          authorNickname: cleanNick,
          updatedAt: serverTimestamp(),
        });
      }
      for (const p of pubPads.slice(0, 200)) {
        batch.update(doc(db, 'pads', p.id), {
          authorNickname: cleanNick,
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
    }

    return {
      uid,
      nickname: cleanNick,
      bio: cleanBio || undefined,
      followersCount: existingFollowers,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function fetchCommunityFeed(): Promise<{
  publicBoards: Soundboard[];
  publicPads: SoundPad[];
}> {
  try {
    const [boardsSnap, padsSnap] = await Promise.all([
      getDocs(query(collection(db, 'boards'), where('isPublic', '==', true), limit(60))),
      getDocs(query(collection(db, 'pads'), where('isPublic', '==', true), limit(120))),
    ]);

    const publicBoards: Soundboard[] = boardsSnap.docs.map((d) => ({
      id: d.id,
      ...(d.data() as Omit<Soundboard, 'id'>),
    }));

    const publicPads: SoundPad[] = padsSnap.docs.map((d) => ({
      id: d.id,
      ...(d.data() as Omit<SoundPad, 'id'>),
    }));

    return { publicBoards, publicPads };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'boards');
  }
}

export async function fetchPublicBoardPads(boardId: string): Promise<SoundPad[]> {
  try {
    const snap = await getDocs(
      query(
        collection(db, 'pads'),
        where('boardId', '==', boardId),
        where('isPublic', '==', true),
        limit(100),
      ),
    );
    const items: SoundPad[] = snap.docs.map((d) => ({
      id: d.id,
      ...(d.data() as Omit<SoundPad, 'id'>),
    }));
    items.sort((a, b) => a.order - b.order);
    return items;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'pads');
  }
}

export async function fetchUserLikedBoardIds(uid: string): Promise<Set<string>> {
  try {
    const snap = await getDocs(
      query(collection(db, 'boardLikes'), where('ownerId', '==', uid), limit(100)),
    );
    const ids = new Set<string>();
    for (const d of snap.docs) {
      const data = d.data() as { boardId?: string };
      if (data.boardId) ids.add(data.boardId);
    }
    return ids;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'boardLikes');
  }
}

export async function toggleBoardLike(
  uid: string,
  boardId: string,
  currentlyLiked: boolean,
): Promise<boolean> {
  assertVerifiedEmail();
  const likeId = `${boardId}_${uid}`;
  const path = `boardLikes/${likeId}`;
  try {
    const batch = writeBatch(db);
    const likeRef = doc(db, 'boardLikes', likeId);
    const boardRef = doc(db, 'boards', boardId);
    if (currentlyLiked) {
      batch.delete(likeRef);
      batch.update(boardRef, {
        likesCount: increment(-1),
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
      return false;
    }
    batch.set(likeRef, {
      ownerId: uid,
      boardId,
      createdAt: serverTimestamp(),
    });
    batch.update(boardRef, {
      likesCount: increment(1),
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function clonePublicPadToBoard(
  uid: string,
  pad: SoundPad,
  targetBoard: Soundboard,
  nextOrder: number,
  authorNickname?: string,
): Promise<SoundPad> {
  const cached = await audioEngine.getFromIndexedDb(pad.audioBlobId);
  const data = cached || (await fetchAudioBlobBytes(pad.audioBlobId));
  if (!cached) {
    await audioEngine.saveToCache(pad.audioBlobId, data.bytes, data.mimeType);
  }
  return savePadWithAudio({
    uid,
    boardId: targetBoard.id,
    label: pad.label,
    color: pad.color,
    icon: pad.icon,
    emoji: pad.emoji,
    imageDataUrl: pad.imageDataUrl,
    hotkey: '',
    volume: pad.volume,
    playbackMode: pad.playbackMode,
    loop: pad.loop,
    order: nextOrder,
    sourceType: pad.sourceType,
    youtubeVideoId: pad.youtubeVideoId,
    sourceTitle: pad.sourceTitle,
    startSec: pad.startSec,
    endSec: pad.endSec,
    durationSec: pad.durationSec,
    waveformPeaks: pad.waveformPeaks,
    mimeType: data.mimeType,
    audioBytes: data.bytes,
    isPublic: Boolean(targetBoard.isPublic),
    authorNickname: targetBoard.isPublic ? authorNickname || targetBoard.authorNickname : undefined,
    category: pad.category,
    tags: pad.tags,
  });
}

export async function fetchCreatorPublicContent(creatorId: string): Promise<{
  profile: PublicProfile | null;
  boards: Soundboard[];
  pads: SoundPad[];
}> {
  try {
    const [profileSnap, boardsSnap, padsSnap] = await Promise.all([
      getDoc(doc(db, 'publicProfiles', creatorId)),
      getDocs(
        query(
          collection(db, 'boards'),
          where('ownerId', '==', creatorId),
          where('isPublic', '==', true),
          limit(50),
        ),
      ),
      getDocs(
        query(
          collection(db, 'pads'),
          where('ownerId', '==', creatorId),
          where('isPublic', '==', true),
          limit(100),
        ),
      ),
    ]);

    const profile = profileSnap.exists() ? (profileSnap.data() as PublicProfile) : null;
    const boards: Soundboard[] = boardsSnap.docs.map((d) => ({
      id: d.id,
      ...(d.data() as Omit<Soundboard, 'id'>),
    }));
    boards.sort((a, b) => (b.likesCount ?? 0) - (a.likesCount ?? 0));

    const pads: SoundPad[] = padsSnap.docs.map((d) => ({
      id: d.id,
      ...(d.data() as Omit<SoundPad, 'id'>),
    }));
    pads.sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));

    return { profile, boards, pads };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `publicProfiles/${creatorId}`);
  }
}

export async function fetchUserCreatorFollows(uid: string): Promise<CreatorFollow[]> {
  try {
    const snap = await getDocs(
      query(collection(db, 'creatorFollows'), where('ownerId', '==', uid), limit(100)),
    );
    const items: CreatorFollow[] = snap.docs.map((d) => ({
      id: d.id,
      ...(d.data() as Omit<CreatorFollow, 'id'>),
    }));
    items.sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));
    return items;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'creatorFollows');
  }
}

export async function toggleFollowCreator(
  uid: string,
  creatorId: string,
  creatorNickname: string | undefined,
  currentlyFollowing: boolean,
): Promise<boolean> {
  assertVerifiedEmail();
  if (uid === creatorId) return false;
  const followId = `${uid}_${creatorId}`;
  const path = `creatorFollows/${followId}`;
  try {
    const batch = writeBatch(db);
    const followRef = doc(db, 'creatorFollows', followId);
    const profileRef = doc(db, 'publicProfiles', creatorId);

    if (currentlyFollowing) {
      batch.delete(followRef);
      batch.update(profileRef, {
        followersCount: increment(-1),
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
      return false;
    }

    const cleanNick = (creatorNickname || '').trim().slice(0, VALIDATION_LIMITS.NICKNAME_MAX);
    const payload: Record<string, unknown> = {
      ownerId: uid,
      creatorId,
      createdAt: serverTimestamp(),
    };
    if (cleanNick.length >= VALIDATION_LIMITS.NICKNAME_MIN && VALIDATION_LIMITS.NICKNAME_REGEX.test(cleanNick)) {
      payload.creatorNickname = cleanNick;
    }
    batch.set(followRef, payload);
    batch.update(profileRef, {
      followersCount: increment(1),
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export function subscribeUserFavoritePadIds(
  uid: string,
  onChange: (ids: Set<string>) => void,
): Unsubscribe {
  const path = 'padFavorites';
  const q = query(collection(db, path), where('ownerId', '==', uid), limit(200));
  return onSnapshot(
    q,
    (snapshot) => {
      const ids = new Set<string>();
      for (const d of snapshot.docs) {
        const data = d.data() as { padId?: string };
        if (data.padId) ids.add(data.padId);
      }
      onChange(ids);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    },
  );
}

export async function fetchUserFavoritePadIds(uid: string): Promise<Set<string>> {
  try {
    const snap = await getDocs(
      query(collection(db, 'padFavorites'), where('ownerId', '==', uid), limit(200)),
    );
    const ids = new Set<string>();
    for (const d of snap.docs) {
      const data = d.data() as { padId?: string };
      if (data.padId) ids.add(data.padId);
    }
    return ids;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'padFavorites');
  }
}

export async function togglePadFavorite(
  uid: string,
  padId: string,
  currentlyFavorited: boolean,
): Promise<boolean> {
  assertVerifiedEmail();
  const favId = `${padId}_${uid}`;
  const path = `padFavorites/${favId}`;
  try {
    const favRef = doc(db, 'padFavorites', favId);
    if (currentlyFavorited) {
      await deleteDoc(favRef);
      return false;
    }
    await setDoc(favRef, {
      ownerId: uid,
      padId,
      createdAt: serverTimestamp(),
    });
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}
