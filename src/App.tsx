import { UpdateBanner } from './components/UpdateBanner';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import {
  Globe,
  Laptop,
  Loader2,
  Lock,
  LogIn,
  LogOut,
  Mic,
  MicOff,
  Pencil,
  Plus,
  Scissors,
  Search,
  Settings,
  Smartphone,
  Square,
  Star,
  TrendingUp,
  Volume2,
  Youtube,
} from 'lucide-react';
import { auth, googleProvider } from './lib/firebase';
import { cancelBrowserSignIn, signInWithGoogleInBrowser } from './lib/desktopAuth';
import { isDiscordAutoModeEnabled, resumeDiscordAutoMode } from './lib/discordAutoSetup';
import { audioEngine, triggerFileDownload } from './lib/audioEngine';
import {
  clearDeviceRegistrationFlag,
  createBoard,
  deleteBoardAndPads,
  deletePad,
  disconnectDevice,
  ensureUserBootstrap,
  fetchAudioBlobBytes,
  getDeviceIdForUser,
  getPublicProfile,
  incrementPadPlayCount,
  registerOrVerifyCurrentDevice,
  renameDevice,
  savePadWithAudio,
  savePublicProfile,
  subscribeUserBoards,
  subscribeUserDevices,
  subscribeUserFavoritePadIds,
  subscribeUserPads,
  togglePadFavorite,
  unregisterCurrentDevice,
  updateBoardDetails,
  updatePadSettings,
  watchCurrentDeviceRevocation,
} from './lib/soundboardService';
import {
  getCategoryLabel,
  SOUND_CATEGORIES,
  type DeviceSession,
  type ExtractedAudioResult,
  type PadColor,
  type PadIcon,
  type PlaybackMode,
  type PublicProfile,
  type Soundboard,
  type SoundCategory,
  type SoundPad,
} from './types/soundboard';
import { PadCard } from './components/PadCard';
import { PadEditModal } from './components/PadEditModal';
import { YouTubeClipperModal, type ClipperSourceTab } from './components/YouTubeClipperModal';
import { BoardManagerModal, type BoardFormResult } from './components/BoardManagerModal';
import { DevicesModal } from './components/DevicesModal';
import { NaughtyOverlay } from './components/SneakyOverlay';
import { DevilIcon } from './components/DevilIcon';
import { DemoSamplerHero } from './components/DemoSamplerHero';
import { HIKASOUND_LOGO_SRC, StartupIntro } from './components/StartupIntro';
import { SettingsModal } from './components/SettingsModal';
import { NicknamePromptModal } from './components/NicknamePromptModal';
import { CommunityFeedView } from './components/CommunityFeedView';
import { DiscordConnectModal, DiscordLogoMark } from './components/DiscordConnectModal';
import { tr, useI18n } from './lib/i18n';
import {
  isTauriApp,
  readDesktopPreferences,
  syncGlobalShortcuts,
  unregisterAllGlobalShortcuts,
  writeDesktopPreferences,
  type DesktopPreferences,
} from './lib/tauriBridge';

const INTRO_STORAGE_KEY = 'hikasound_intro_enabled';

function readIntroPreference(): boolean {
  try {
    return localStorage.getItem(INTRO_STORAGE_KEY) !== 'false';
  } catch {
    return true;
  }
}

export default function App() {
  const { lang, toggleLang, t } = useI18n();
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState('');
  const [browserSignInPending, setBrowserSignInPending] = useState(false);

  const [boards, setBoards] = useState<Soundboard[]>([]);
  const [pads, setPads] = useState<SoundPad[]>([]);
  const [devices, setDevices] = useState<DeviceSession[]>([]);
  const [publicProfile, setPublicProfile] = useState<PublicProfile | null>(null);
  const [activeBoardId, setActiveBoardId] = useState<string>('');
  const [workspaceView, setWorkspaceView] = useState<'mine' | 'discover'>('mine');
  const [loadingLibrary, setLoadingLibrary] = useState(false);

  // Audio playback reactivity tick
  const [, setPlaybackTick] = useState(0);
  const [loadingPadIds, setLoadingPadIds] = useState<Set<string>>(() => new Set());
  const [masterVolume, setMasterVolume] = useState(1);
  const [searchQuery, setSearchQuery] = useState('');
  const [favoritePadIds, setFavoritePadIds] = useState<Set<string>>(() => new Set());
  const [myFilterMode, setMyFilterMode] = useState<'all' | 'favorites'>('all');
  const [myCategoryFilter, setMyCategoryFilter] = useState<SoundCategory | 'all'>('all');

  // Modals & Naughty Mode
  const [clipperTab, setClipperTab] = useState<ClipperSourceTab | null>(null);
  const clipperOpen = clipperTab !== null;
  const hasMicApi =
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof MediaRecorder !== 'undefined';
  const [editingPad, setEditingPad] = useState<SoundPad | null>(null);
  const [boardModal, setBoardModal] = useState<{ mode: 'create' | 'rename'; board?: Soundboard } | null>(null);
  const [nicknameModal, setNicknameModal] = useState<{ open: boolean; reason?: string }>({ open: false });
  const [pendingBoardPublish, setPendingBoardPublish] = useState<{
    mode: 'create' | 'rename';
    board?: Soundboard;
    data: BoardFormResult;
  } | null>(null);
  const [devicesModalOpen, setDevicesModalOpen] = useState(false);
  const [discordModalOpen, setDiscordModalOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [introEnabled, setIntroEnabled] = useState<boolean>(() => readIntroPreference());
  const [showIntro, setShowIntro] = useState<boolean>(() => readIntroPreference());
  const [introRunId, setIntroRunId] = useState(0);
  const [sneakyMode, setSneakyMode] = useState(false);
  const [desktopPrefs, setDesktopPrefs] = useState<DesktopPreferences>(() =>
    readDesktopPreferences(),
  );

  const handleChangeDesktopPrefs = useCallback((next: DesktopPreferences) => {
    setDesktopPrefs(next);
    writeDesktopPreferences(next);
  }, []);

  const handleToggleIntroEnabled = useCallback((enabled: boolean) => {
    setIntroEnabled(enabled);
    try {
      localStorage.setItem(INTRO_STORAGE_KEY, String(enabled));
    } catch {
      // ignore storage errors
    }
    if (!enabled) {
      setShowIntro(false);
    }
  }, []);

  const handleReplayIntro = useCallback(() => {
    setIntroRunId((n) => n + 1);
    setShowIntro(true);
  }, []);

  const explicitSignInRef = useRef(false);
  const shiftKeysRef = useRef({ left: false, right: false, triggered: false });

  // Subscribe to Web Audio progress updates
  useEffect(() => {
    return audioEngine.subscribe(() => {
      setPlaybackTick((t) => (t + 1) % 1_000_000);
    });
  }, []);

  // Automatically restore remembered output routing (e.g., VB-Cable) on startup
  useEffect(() => {
    if (isDiscordAutoModeEnabled()) {
      // One-click Discord mode re-applies itself (cable output + real mic + Windows default).
      void resumeDiscordAutoMode();
      return;
    }
    if (!desktopPrefs.autoReconnectRouting) return;
    void audioEngine.restoreRememberedRouting(isTauriApp());
  }, [desktopPrefs.autoReconnectRouting]);

  // Sneaky Mode audio mute + title camouflage
  useEffect(() => {
    audioEngine.setSneakyMuted(sneakyMode);
    document.title = sneakyMode
      ? t('Appunti', 'Notes')
      : t(
          'HikaSound — Soundboard & Estrattore Audio YouTube',
          'HikaSound — Soundboard & YouTube Audio Clipper',
        );
    const mediaEls = document.querySelectorAll<HTMLMediaElement>('audio:not([data-hikasound-sink]), video');
    mediaEls.forEach((el) => {
      if (sneakyMode) {
        el.pause();
        el.muted = true;
      } else {
        el.muted = false;
      }
    });
  }, [sneakyMode, t]);

  // Global Left Shift + Right Shift listener for Sneaky Mode (works inside inputs too)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'ShiftLeft') {
        shiftKeysRef.current.left = true;
      } else if (e.code === 'ShiftRight') {
        shiftKeysRef.current.right = true;
      } else {
        return;
      }

      if (
        shiftKeysRef.current.left &&
        shiftKeysRef.current.right &&
        !shiftKeysRef.current.triggered
      ) {
        shiftKeysRef.current.triggered = true;
        e.preventDefault();
        setSneakyMode((prev) => !prev);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'ShiftLeft') {
        shiftKeysRef.current.left = false;
        shiftKeysRef.current.triggered = false;
      } else if (e.code === 'ShiftRight') {
        shiftKeysRef.current.right = false;
        shiftKeysRef.current.triggered = false;
      } else if (!e.shiftKey) {
        shiftKeysRef.current.left = false;
        shiftKeysRef.current.right = false;
        shiftKeysRef.current.triggered = false;
      }
    };

    const onBlur = () => {
      shiftKeysRef.current = { left: false, right: false, triggered: false };
    };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  // Auth readiness gate + current device registration / revocation check
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (nextUser) => {
      const forceFresh = explicitSignInRef.current;
      explicitSignInRef.current = false;

      if (nextUser) {
        setLoadingLibrary(true);
        try {
          const deviceStatus = await registerOrVerifyCurrentDevice(nextUser.uid, forceFresh);
          if (deviceStatus === 'revoked') {
            audioEngine.stopAll();
            setUser(null);
            setAuthReady(true);
            setLoadingLibrary(false);
            setAuthError(
              tr(
                'Questo dispositivo è stato scollegato da un altro dispositivo. Accedi di nuovo se desideri ricollegarlo.',
                'This device was disconnected from another device. Sign in again if you want to reconnect it.',
              ),
            );
            await signOut(auth);
            return;
          }

          setUser(nextUser);
          setAuthReady(true);
          setAuthError('');
          const [defaultBoardId, profile] = await Promise.all([
            ensureUserBootstrap(nextUser),
            getPublicProfile(nextUser.uid),
          ]);
          setPublicProfile(profile);
          setActiveBoardId((prev) => prev || defaultBoardId);
        } catch (err) {
          console.error('Bootstrap error:', err);
          setUser(nextUser);
          setAuthReady(true);
          setLoadingLibrary(false);
        }
      } else {
        setUser(null);
        setAuthReady(true);
        setBoards([]);
        setPads([]);
        setDevices([]);
        setFavoritePadIds(new Set());
        setPublicProfile(null);
        setActiveBoardId('');
        setLoadingLibrary(false);
        audioEngine.stopAll();
      }
    });
    return unsub;
  }, []);

  // Subscribe to user's boards, pads, connected devices, and remote revocation when authenticated
  useEffect(() => {
    if (!authReady || !user) return;

    const unsubBoards = subscribeUserBoards(user.uid, (nextBoards) => {
      setBoards(nextBoards);
      setActiveBoardId((prev) => {
        if (prev && nextBoards.some((b) => b.id === prev)) return prev;
        return nextBoards[0]?.id || '';
      });
      setLoadingLibrary(false);
    });

    const unsubPads = subscribeUserPads(user.uid, (nextPads) => {
      setPads(nextPads);
      setLoadingLibrary(false);
    });

    const unsubDevices = subscribeUserDevices(user.uid, (nextDevices) => {
      setDevices(nextDevices);
    });

    const unsubFavorites = subscribeUserFavoritePadIds(user.uid, (nextFavIds) => {
      setFavoritePadIds(nextFavIds);
    });

    const unsubRevocation = watchCurrentDeviceRevocation(user.uid, () => {
      audioEngine.stopAll();
      setDevicesModalOpen(false);
      setAuthError(
        tr(
          'Questo dispositivo è stato scollegato da remoto.',
          'This device was disconnected remotely.',
        ),
      );
      void fetch('/api/discord/logout', { method: 'POST', credentials: 'include' }).catch(() => {});
      void signOut(auth);
    });

    return () => {
      unsubBoards();
      unsubPads();
      unsubDevices();
      unsubFavorites();
      unsubRevocation();
    };
  }, [authReady, user]);

  const handleSignIn = useCallback(async (): Promise<{ uid: string; defaultBoardId: string } | null> => {
    setSigningIn(true);
    setAuthError('');
    explicitSignInRef.current = true;
    try {
      if (isTauriApp()) setBrowserSignInPending(true);
      const cred = isTauriApp()
        ? await signInWithGoogleInBrowser()
        : await signInWithPopup(auth, googleProvider);
      await registerOrVerifyCurrentDevice(cred.user.uid, true);
      const defaultBoardId = await ensureUserBootstrap(cred.user);
      setActiveBoardId((prev) => prev || defaultBoardId);
      setAuthError('');
      return { uid: cred.user.uid, defaultBoardId };
    } catch (err) {
      explicitSignInRef.current = false;
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code || '')
          : '';
      const msg = err instanceof Error ? err.message : '';

      const currentUser = auth.currentUser;
      if (currentUser) {
        try {
          const status = await registerOrVerifyCurrentDevice(currentUser.uid, true);
          if (status === 'active') {
            const defaultBoardId = await ensureUserBootstrap(currentUser);
            setActiveBoardId((prev) => prev || defaultBoardId);
            setAuthError('');
            return { uid: currentUser.uid, defaultBoardId };
          }
        } catch {
          // If still signed in cleanly via onAuthStateChanged, avoid false banner
        }
        setAuthError('');
        return null;
      }

      const isUserDismissed =
        code === 'auth/popup-closed-by-user' ||
        code === 'auth/cancelled-popup-request' ||
        code === 'auth/user-cancelled' ||
        msg.includes('popup-closed-by-user') ||
        msg.includes('cancelled-popup-request');

      if (isTauriApp() && msg && !msg.includes('annullato')) {
        setAuthError(msg);
      } else if (!isUserDismissed && !isTauriApp()) {
        setAuthError(
          tr(
            'Impossibile completare l’accesso con Google. Riprova.',
            'Unable to complete Google sign-in. Please try again.',
          ),
        );
      }
      return null;
    } finally {
      setSigningIn(false);
      setBrowserSignInPending(false);
    }
  }, []);

  const handleSignOut = async () => {
    audioEngine.stopAll();
    if (user) {
      await unregisterCurrentDevice(user.uid);
    }
    await fetch('/api/discord/logout', { method: 'POST', credentials: 'include' }).catch(() => {});
    await signOut(auth);
  };

  const currentDeviceId = user ? getDeviceIdForUser(user.uid) : '';

  const handleDisconnectDevice = async (deviceId: string) => {
    if (!user) return;
    if (deviceId === currentDeviceId) {
      await disconnectDevice(deviceId);
      clearDeviceRegistrationFlag(user.uid);
      audioEngine.stopAll();
      setDevicesModalOpen(false);
      await fetch('/api/discord/logout', { method: 'POST', credentials: 'include' }).catch(() => {});
      await signOut(auth);
      return;
    }
    await disconnectDevice(deviceId);
  };

  const handleDisconnectManyDevices = async (deviceIds: string[]) => {
    if (!user || deviceIds.length === 0) return;
    await Promise.all(deviceIds.map((id) => disconnectDevice(id)));
  };

  const handleTriggerPad = useCallback(async (pad: SoundPad) => {
    if (sneakyMode) return;
    try {
      if (!audioEngine.isPadCached(pad.audioBlobId)) {
        setLoadingPadIds((prev) => new Set(prev).add(pad.id));
      }

      const started = await audioEngine.triggerPad({
        padId: pad.id,
        blobId: pad.audioBlobId,
        volume: pad.volume,
        playbackMode: pad.playbackMode,
        loop: pad.loop,
        loadBytes: () => fetchAudioBlobBytes(pad.audioBlobId),
      });

      if (started) {
        void incrementPadPlayCount(pad.id);
      }
    } catch (err) {
      console.error('Pad playback error:', err);
    } finally {
      setLoadingPadIds((prev) => {
        if (!prev.has(pad.id)) return prev;
        const next = new Set(prev);
        next.delete(pad.id);
        return next;
      });
    }
  }, [sneakyMode]);

  const handleStopPad = useCallback((pad: SoundPad) => {
    audioEngine.stopPad(pad.id);
  }, []);

  const handleDownloadPad = useCallback(async (pad: SoundPad) => {
    const cached = await audioEngine.getFromIndexedDb(pad.audioBlobId);
    const data = cached || (await fetchAudioBlobBytes(pad.audioBlobId));
    if (!cached) {
      await audioEngine.saveToCache(pad.audioBlobId, data.bytes, data.mimeType);
    }
    const cleanName = pad.label.replace(/[^a-zA-Z0-9_\- ]+/g, '').trim() || 'sound';
    triggerFileDownload(data.bytes, data.mimeType, `${cleanName}.mp3`);
  }, []);

  const handleToggleFavoritePad = useCallback(
    async (pad: SoundPad) => {
      if (!user) return;
      const currentlyFav = favoritePadIds.has(pad.id);
      setFavoritePadIds((prev) => {
        const next = new Set(prev);
        if (currentlyFav) next.delete(pad.id);
        else next.add(pad.id);
        return next;
      });
      try {
        await togglePadFavorite(user.uid, pad.id, currentlyFav);
      } catch (err) {
        setFavoritePadIds((prev) => {
          const next = new Set(prev);
          if (currentlyFav) next.add(pad.id);
          else next.delete(pad.id);
          return next;
        });
        setAuthError(
          err instanceof Error
            ? err.message
            : tr(
                'Impossibile aggiornare i preferiti.',
                'Unable to update favorites.',
              ),
        );
      }
    },
    [user, favoritePadIds],
  );

  const activeBoard = useMemo(
    () => boards.find((b) => b.id === activeBoardId) || boards[0] || null,
    [boards, activeBoardId],
  );

  const visiblePads = useMemo(() => {
    let list =
      myFilterMode === 'favorites'
        ? pads.filter((p) => favoritePadIds.has(p.id))
        : activeBoard
          ? pads.filter((p) => p.boardId === activeBoard.id)
          : pads;

    if (myCategoryFilter !== 'all') {
      list = list.filter((p) => {
        const parentCat = boards.find((b) => b.id === p.boardId)?.category;
        return (p.category || parentCat || 'other') === myCategoryFilter;
      });
    }

    const q = searchQuery.trim().toLowerCase().replace(/^#/, '');
    if (!q) return list;
    return list.filter(
      (p) =>
        p.label.toLowerCase().includes(q) ||
        p.sourceTitle.toLowerCase().includes(q) ||
        p.hotkey.toLowerCase().includes(q) ||
        (p.tags || []).some((tg) => tg.toLowerCase().includes(q)) ||
        getCategoryLabel(p.category, lang === 'en').toLowerCase().includes(q),
    );
  }, [pads, boards, activeBoard, searchQuery, myFilterMode, favoritePadIds, myCategoryFilter, lang]);

  // Global keyboard shortcuts for instant soundboard triggering + Esc panic stop
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        sneakyMode ||
        showIntro ||
        clipperOpen ||
        editingPad ||
        boardModal ||
        devicesModalOpen ||
        discordModalOpen ||
        settingsOpen ||
        nicknameModal.open
      ) {
        return;
      }
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.key === 'Escape') {
        audioEngine.stopAll();
        return;
      }

      if (workspaceView !== 'mine') return;
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;

      const normalizedKey =
        e.key === ' ' ? 'SPACE' : e.key.length === 1 ? e.key.toUpperCase() : e.key.toUpperCase();

      const match = visiblePads.find(
        (p) => p.hotkey && p.hotkey.trim().toUpperCase() === normalizedKey,
      );
      if (match) {
        e.preventDefault();
        void handleTriggerPad(match);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    visiblePads,
    workspaceView,
    sneakyMode,
    showIntro,
    clipperOpen,
    editingPad,
    boardModal,
    devicesModalOpen,
    discordModalOpen,
    settingsOpen,
    nicknameModal.open,
    handleTriggerPad,
  ]);

  // System-wide global shortcuts while gaming (active only in the Tauri Windows desktop app)
  const padsRef = useRef(pads);
  padsRef.current = pads;
  useEffect(() => {
    if (!isTauriApp()) return;
    if (!desktopPrefs.globalHotkeysEnabled || sneakyMode) {
      void unregisterAllGlobalShortcuts();
      return;
    }
    const bindings = (activeBoard ? pads.filter((p) => p.boardId === activeBoard.id) : pads)
      .filter((p) => p.hotkey && p.hotkey.trim().length > 0)
      .map((p) => ({ padId: p.id, hotkey: p.hotkey }));
    if (bindings.length === 0) {
      void unregisterAllGlobalShortcuts();
      return;
    }
    void syncGlobalShortcuts(bindings, desktopPrefs.globalHotkeyModifier, (padId) => {
      const targetPad = padsRef.current.find((p) => p.id === padId);
      if (targetPad) {
        void handleTriggerPad(targetPad);
      }
    });
    return () => {
      void unregisterAllGlobalShortcuts();
    };
  }, [
    pads,
    activeBoard,
    desktopPrefs.globalHotkeysEnabled,
    desktopPrefs.globalHotkeyModifier,
    sneakyMode,
    handleTriggerPad,
  ]);

  const handleSavePublicProfile = async (nickname: string, bio?: string) => {
    if (!user) return;
    const saved = await savePublicProfile(user.uid, nickname, bio, boards, pads);
    setPublicProfile(saved);

    if (pendingBoardPublish) {
      const pending = pendingBoardPublish;
      setPendingBoardPublish(null);
      if (pending.mode === 'create') {
        const newId = await createBoard(user.uid, pending.data.name, boards.length, {
          isPublic: pending.data.isPublic,
          description: pending.data.description,
          authorNickname: saved.nickname,
          category: pending.data.category || undefined,
          tags: pending.data.tags,
        });
        setActiveBoardId(newId);
      } else if (pending.board) {
        const targetPads = pads.filter((p) => p.boardId === pending.board!.id);
        await updateBoardDetails(pending.board.id, {
          name: pending.data.name,
          isPublic: pending.data.isPublic,
          description: pending.data.description,
          authorNickname: saved.nickname,
          category: pending.data.category,
          tags: pending.data.tags,
          padsInBoard: targetPads,
        });
      }
    }
  };

  const handleSaveBoardForm = async (data: BoardFormResult) => {
    if (!user || !boardModal) return;
    if (data.isPublic && !publicProfile) {
      setPendingBoardPublish({
        mode: boardModal.mode,
        board: boardModal.board,
        data,
      });
      setNicknameModal({
        open: true,
        reason: tr(
          'Per rendere pubblica questa soundboard senza mostrare email o nome Google, scegli prima il tuo nickname pubblico.',
          'To make this soundboard public without showing your Google name or email, pick your public nickname first.',
        ),
      });
      return;
    }

    if (boardModal.mode === 'create') {
      const newId = await createBoard(user.uid, data.name, boards.length, {
        isPublic: data.isPublic,
        description: data.description,
        authorNickname: data.isPublic ? publicProfile?.nickname : undefined,
        category: data.category || undefined,
        tags: data.tags,
      });
      setActiveBoardId(newId);
    } else if (boardModal.board) {
      const targetPads = pads.filter((p) => p.boardId === boardModal.board!.id);
      await updateBoardDetails(boardModal.board.id, {
        name: data.name,
        isPublic: data.isPublic,
        description: data.description,
        authorNickname: publicProfile?.nickname || boardModal.board.authorNickname,
        category: data.category,
        tags: data.tags,
        padsInBoard: targetPads,
      });
    }
  };

  const handleSaveExtractedPad = async (payload: {
    uidOverride?: string;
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
    sourceType?: 'youtube' | 'upload';
    category?: SoundCategory;
    tags?: string[];
    extracted: ExtractedAudioResult;
    audioBytes: Uint8Array;
  }) => {
    const uid = payload.uidOverride || user?.uid;
    if (!uid) {
      throw new Error(
        tr('Devi accedere per salvare sulla soundboard.', 'You must sign in to save to your soundboard.'),
      );
    }

    const targetBoard = boards.find((b) => b.id === payload.boardId);
    const maxOrder = pads.reduce((acc, p) => Math.max(acc, p.order), -1);
    await savePadWithAudio({
      uid,
      boardId: payload.boardId,
      label: payload.label,
      color: payload.color,
      icon: payload.icon,
      emoji: payload.emoji,
      imageDataUrl: payload.imageDataUrl,
      hotkey: payload.hotkey,
      volume: payload.volume,
      playbackMode: payload.playbackMode,
      loop: payload.loop,
      order: maxOrder + 1,
      sourceType: payload.sourceType || 'youtube',
      youtubeVideoId: payload.extracted.videoId || undefined,
      sourceTitle: payload.extracted.title,
      startSec: payload.extracted.startSec,
      endSec: payload.extracted.endSec,
      durationSec: payload.extracted.durationSec,
      waveformPeaks: payload.extracted.waveformPeaks,
      mimeType: payload.extracted.mimeType,
      audioBytes: payload.audioBytes,
      isPublic: Boolean(targetBoard?.isPublic),
      authorNickname: targetBoard?.isPublic
        ? publicProfile?.nickname || targetBoard.authorNickname
        : undefined,
      category: payload.category,
      tags: payload.tags,
    });
    setActiveBoardId(payload.boardId);
    setMyFilterMode('all');
    setWorkspaceView('mine');
  };

  const handleUpdatePadSettings = async (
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
      category?: SoundCategory | null;
      tags?: string[];
    },
  ) => {
    const sourcePad = pads.find((p) => p.id === padId);
    const destBoard = boards.find((b) => b.id === updates.boardId);
    const destPublic = Boolean(destBoard?.isPublic);
    await updatePadSettings(padId, {
      ...updates,
      audioBlobId: sourcePad?.audioBlobId,
      isPublic: destPublic,
      authorNickname: destPublic ? publicProfile?.nickname || destBoard?.authorNickname : undefined,
    });
  };

  const activeSoundsCount = audioEngine.getActiveCount();

  return (
    <div className="min-h-screen text-zinc-100 flex flex-col">
      {showIntro && !sneakyMode && (
        <StartupIntro key={introRunId} onComplete={() => setShowIntro(false)} />
      )}
      {sneakyMode && <NaughtyOverlay onExit={() => setSneakyMode(false)} />}

      {/* Top Bar Contract: Zone 1 (Wordmark + Logo) — Zone 2 (Single-line Nav Links) — Zone 3 (Settings + Auth) */}
      <header className="sticky top-0 z-30 bg-[#090A0D]/90 backdrop-blur-md border-b border-[#1D202A]">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-8">
          <a
            href="#top"
            className="inline-flex items-center gap-2.5 font-display text-xl font-extrabold tracking-tight text-zinc-100 whitespace-nowrap shrink-0"
          >
            <img
              src={HIKASOUND_LOGO_SRC}
              alt={t('Logo HikaSound', 'HikaSound logo')}
              className="w-8 h-8 rounded-lg object-cover bg-white border border-white/15 shrink-0"
            />
            <span>
              Hika<span className="text-[#FF6B2C]">Sound</span>
            </span>
          </a>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-zinc-400">
            <button
              type="button"
              onClick={() => setWorkspaceView('mine')}
              className={`transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                workspaceView === 'mine' ? 'text-zinc-100 font-semibold' : 'hover:text-zinc-100'
              }`}
            >
              {t('La mia Soundboard', 'My Soundboard')}
            </button>
            <button
              type="button"
              onClick={() => setWorkspaceView('discover')}
              className={`inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                workspaceView === 'discover' ? 'text-[#FF8752] font-semibold' : 'hover:text-zinc-100'
              }`}
            >
              <TrendingUp className="w-3.5 h-3.5" />
              {t('Feed & Tendenze', 'Feed & Trending')}
            </button>
            <button
              type="button"
              onClick={() => setClipperTab('youtube')}
              className="hover:text-zinc-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {t('Estrattore YouTube', 'YouTube Clipper')}
            </button>
            <button
              type="button"
              onClick={() => setDevicesModalOpen(true)}
              className="hover:text-zinc-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {t('Multi-dispositivo', 'Multi-device')}
              {user && devices.length > 0 ? ` (${devices.length})` : ''}
            </button>
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            {!authReady ? (
              <span className="text-xs text-zinc-500 whitespace-nowrap">
                {t('Caricamento...', 'Loading...')}
              </span>
            ) : user ? (
              <button
                type="button"
                onClick={handleSignOut}
                className="h-10 px-4 rounded-lg border border-[#262B38] bg-[#13161F] hover:bg-[#1B1F2B] text-xs font-medium text-zinc-200 inline-flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
              >
                <LogOut className="w-3.5 h-3.5 text-zinc-400" />
                <span className="max-w-[140px] truncate">
                  {publicProfile ? `@${publicProfile.nickname}` : user.displayName?.split(' ')[0] || 'Account'} · {t('Esci', 'Sign out')}
                </span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleSignIn()}
                disabled={signingIn}
                className="h-10 px-4 rounded-lg bg-[#FF6B2C] hover:bg-[#FF7E47] text-zinc-950 text-xs font-bold inline-flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer transition-colors disabled:opacity-60"
              >
                {signingIn ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <LogIn className="w-3.5 h-3.5" />
                )}
                {t('Accedi con Google', 'Sign in with Google')}
              </button>
            )}

            <button
              type="button"
              onClick={toggleLang}
              aria-label={t('Cambia lingua in inglese', 'Switch language to Italian')}
              title={t('Lingua: Italiano (clicca per English)', 'Language: English (click for Italiano)')}
              className="h-10 px-2.5 rounded-lg border border-[#262934] bg-[#13151B] hover:bg-[#191C24] text-zinc-200 hover:text-white inline-flex items-center gap-1.5 text-xs font-semibold font-mono-tabular shrink-0 cursor-pointer transition-colors"
            >
              <Globe className="w-3.5 h-3.5 text-[#FF6B2C]" />
              <span>{lang.toUpperCase()}</span>
            </button>

            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              aria-label={t('Impostazioni', 'Settings')}
              title={t('Impostazioni', 'Settings')}
              className="w-10 h-10 rounded-lg border border-[#262934] bg-[#13151B] hover:bg-[#191C24] text-zinc-300 hover:text-white inline-flex items-center justify-center shrink-0 cursor-pointer transition-colors"
            >
              <Settings className="w-4 h-4" />
            </button>
          </div>
        </div>
      </header>

      <main id="top" className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-8 space-y-8">
        {/* Mobile Workspace Switcher */}
        <div className="md:hidden flex items-center gap-1.5 p-1 rounded-xl bg-[#101218] border border-[#222734]">
          <button
            type="button"
            onClick={() => setWorkspaceView('mine')}
            className={`flex-1 h-10 px-3 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
              workspaceView === 'mine'
                ? 'bg-zinc-100 text-zinc-950'
                : 'text-zinc-400 hover:text-zinc-100'
            }`}
          >
            {t('La mia Soundboard', 'My Soundboard')}
          </button>
          <button
            type="button"
            onClick={() => setWorkspaceView('discover')}
            className={`flex-1 h-10 px-3 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
              workspaceView === 'discover'
                ? 'bg-[#FF6B2C] text-zinc-950'
                : 'text-zinc-400 hover:text-zinc-100'
            }`}
          >
            <TrendingUp className="w-3.5 h-3.5" />
            {t('Feed & Tendenze', 'Feed & Trending')}
          </button>
        </div>

        <UpdateBanner />

        {browserSignInPending && (
          <div className="px-4 py-3 rounded-xl bg-sky-500/10 border border-sky-500/30 text-sky-200 text-sm flex flex-wrap items-center justify-between gap-3">
            <span>
              {t(
                'Si è aperto il tuo browser: scegli il tuo account Google lì, poi torna qui. L’accesso si completa da solo.',
                'Your browser has opened: pick your Google account there, then come back. Sign-in completes automatically.',
              )}
            </span>
            <button
              type="button"
              onClick={() => void cancelBrowserSignIn()}
              className="h-8 px-3 rounded-lg border border-sky-500/40 text-sky-100 hover:bg-sky-500/20 text-xs font-semibold cursor-pointer"
            >
              {t('Annulla', 'Cancel')}
            </button>
          </div>
        )}

        {authError && (
          <div className="px-4 py-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-sm">
            {authError}
          </div>
        )}

        {user && !user.emailVerified && (
          <div className="px-4 py-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-sm">
            {t(
              'La tua email Google non risulta ancora verificata: puoi esplorare in lettura, ma per creare, salvare o modificare contenuti devi prima verificarla.',
              'Your Google email is not verified yet: you can browse in read-only mode, but you must verify it before creating, saving, or editing content.',
            )}
          </div>
        )}

        {/* Community Feed & Trending Discovery */}
        {workspaceView === 'discover' && (
          <CommunityFeedView
            isSignedIn={Boolean(user)}
            currentUserUid={user?.uid || null}
            userBoards={boards}
            userPadsCount={pads.length}
            activeBoardId={activeBoard?.id || ''}
            publicProfile={publicProfile}
            loadingPadIds={loadingPadIds}
            favoritePadIds={favoritePadIds}
            onRequireSignIn={handleSignIn}
            onTriggerPad={handleTriggerPad}
            onStopPad={handleStopPad}
            onToggleFavoritePad={handleToggleFavoritePad}
            onRequestNickname={() => setNicknameModal({ open: true })}
            onOpenBoardPublisher={() => {
              if (activeBoard) {
                setBoardModal({ mode: 'rename', board: activeBoard });
              } else {
                setBoardModal({ mode: 'create' });
              }
            }}
          />
        )}

        {/* Signed-out Landing / Quick-Start Section */}
        {workspaceView === 'mine' && authReady && !user && (
          <section className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch py-4">
            <div className="lg:col-span-7 flex flex-col justify-center space-y-6">
              <div className="space-y-4">
                <h1
                  className="font-display font-extrabold tracking-tight text-zinc-100 leading-[1.06]"
                  style={{ fontSize: 'clamp(2.2rem, 4.2vw, 3.6rem)', textWrap: 'balance' }}
                >
                  {t(
                    'Cattura il suono giusto. Suonalo al volo, ovunque.',
                    'Capture the right sound. Play it instantly, anywhere.',
                  )}
                </h1>
                <p className="text-base text-zinc-400 leading-relaxed max-w-xl">
                  {t(
                    'Ritaglia al decimo di secondo l’audio di qualsiasi video YouTube o registra dal microfono, personalizza i tuoi pad hardware e condividi la tua soundboard con la Community.',
                    'Trim audio from any YouTube video down to a tenth of a second or record from your mic, customize your hardware-style pads, and share your soundboard with the Community.',
                  )}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => void handleSignIn()}
                  disabled={signingIn}
                  className="h-12 px-6 rounded-xl bg-[#FF6B2C] hover:bg-[#FF7E47] text-zinc-950 font-bold text-sm inline-flex items-center gap-2.5 cursor-pointer transition-colors disabled:opacity-60 whitespace-nowrap"
                >
                  {signingIn ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <LogIn className="w-4 h-4" />
                  )}
                  {t('Accedi e crea la tua Soundboard', 'Sign in & create your Soundboard')}
                </button>
                <button
                  type="button"
                  onClick={() => setClipperTab('youtube')}
                  className="h-12 px-5 rounded-xl border border-[#282C38] bg-[#13151B] hover:bg-[#191C24] text-zinc-100 font-semibold text-sm inline-flex items-center gap-2 cursor-pointer transition-colors whitespace-nowrap"
                >
                  <Scissors className="w-4 h-4 text-[#FF6B2C]" />
                  {t('Prova Estrattore YouTube', 'Try YouTube Clipper')}
                </button>
              </div>

              <div className="pt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-zinc-400">
                <span>{t('Taglio YouTube al decimo di secondo', 'Precision 0.1s YouTube trimming')}</span>
                <span className="text-zinc-600" aria-hidden="true">·</span>
                <span>{t('Feed & Tendenze Community', 'Community Feed & Trending')}</span>
                <span className="text-zinc-600" aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1.5 text-zinc-300">
                  <DevilIcon className="w-3.5 h-3.5 text-rose-400" />
                  {t('Naughty Mode (Shift Sx + Dx)', 'Naughty Mode (L Shift + R Shift)')}
                </span>
              </div>
            </div>

            <div className="lg:col-span-5">
              <DemoSamplerHero muted={sneakyMode} />
            </div>
          </section>
        )}

        {/* Signed-in Soundboard Console */}
        {workspaceView === 'mine' && authReady && user && (
          <section id="soundboard" className="space-y-6">
            {/* Console Toolbar */}
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-5 border-b border-[#1D202A]">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-3">
                  <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-zinc-100 tracking-tight">
                    {activeBoard?.name || t('La tua Soundboard', 'Your Soundboard')}
                  </h1>
                  {activeBoard && (
                    <button
                      type="button"
                      onClick={() => setBoardModal({ mode: 'rename', board: activeBoard })}
                      title={t('Modifica visibilità pubblica o privata', 'Change public or private visibility')}
                      className={`h-7 px-2.5 rounded-lg border text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                        activeBoard.isPublic
                          ? 'border-[#FF6B2C]/40 bg-[#FF6B2C]/12 text-[#FF9364] hover:bg-[#FF6B2C]/20'
                          : 'border-[#262B38] bg-[#13161F] text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      {activeBoard.isPublic ? (
                        <>
                          <Globe className="w-3 h-3" />
                          {t('Pubblica', 'Public')} · @{activeBoard.authorNickname || publicProfile?.nickname || 'Creator'}
                        </>
                      ) : (
                        <>
                          <Lock className="w-3 h-3" />
                          {t('Privata · Pubblica', 'Private · Publish')}
                        </>
                      )}
                    </button>
                  )}
                </div>
                <p className="text-xs text-zinc-400 font-mono-tabular">
                  {visiblePads.length} {visiblePads.length === 1 ? 'pad' : t('pad', 'pads')}
                  <span className="mx-2 text-zinc-600" aria-hidden="true">·</span>
                  <span className="font-sans">{t('Esc per fermare', 'Esc to stop')}</span>
                  <span className="mx-2 text-zinc-600" aria-hidden="true">·</span>
                  <span className="font-sans">
                    {t('Shift Sx + Shift Dx per Naughty Mode', 'Left Shift + Right Shift for Naughty Mode')}
                  </span>
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                {/* Master Volume */}
                <div className="h-11 px-3.5 rounded-xl bg-[#13151B] border border-[#242834] flex items-center gap-2.5">
                  <Volume2 className="w-4 h-4 text-zinc-400 shrink-0" />
                  <input
                    type="range"
                    aria-label={t('Volume master', 'Master volume')}
                    min={0}
                    max={1.5}
                    step={0.05}
                    value={masterVolume}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      setMasterVolume(val);
                      audioEngine.setMasterVolume(val);
                    }}
                    className="w-24 accent-[#FF6B2C] cursor-pointer"
                  />
                  <span className="font-mono-tabular text-xs text-zinc-300 w-10 text-right">
                    {Math.round(masterVolume * 100)}%
                  </span>
                </div>

                {/* Panic Stop All */}
                <button
                  type="button"
                  onClick={() => audioEngine.stopAll()}
                  disabled={activeSoundsCount === 0}
                  className="h-11 px-4 rounded-xl border border-[#262934] bg-[#13151B] hover:bg-[#191C24] text-xs font-medium text-zinc-200 inline-flex items-center gap-2 whitespace-nowrap cursor-pointer disabled:opacity-40 transition-colors"
                >
                  <Square className="w-3.5 h-3.5 fill-current text-rose-400" />
                  {t('Stop Tutto', 'Stop All')}
                </button>

                {/* Naughty Mode Trigger */}
                <button
                  type="button"
                  onClick={() => setSneakyMode(true)}
                  title={t(
                    'Attiva Naughty Mode: silenzia e nascondi l’app (Shift Sinistro + Shift Destro)',
                    'Enable Naughty Mode: mute and disguise the app (Left Shift + Right Shift)',
                  )}
                  className="h-11 px-3.5 rounded-xl border border-[#262934] bg-[#13151B] hover:bg-[#1D151B] hover:border-rose-500/40 text-xs font-semibold text-zinc-200 inline-flex items-center gap-2 whitespace-nowrap cursor-pointer transition-colors"
                >
                  <DevilIcon className="w-4 h-4 text-rose-400" />
                  Naughty Mode
                </button>

                {/* Live Discord Mic Quick Mute (visible only while mic passthrough is active) */}
                {audioEngine.getRoutingConfig().micEnabled && (
                  <button
                    type="button"
                    onClick={() => {
                      const cfg = audioEngine.getRoutingConfig();
                      audioEngine.setMicMuted(!cfg.micMuted);
                    }}
                    title={
                      audioEngine.getRoutingConfig().micMuted
                        ? t('Riattiva la tua voce su Discord', 'Unmute your voice on Discord')
                        : t(
                            'Silenzia la tua voce su Discord (i suoni restano attivi)',
                            'Mute your voice on Discord (sounds stay active)',
                          )
                    }
                    className={`h-11 px-3 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
                      audioEngine.getRoutingConfig().micMuted
                        ? 'border-rose-500/45 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25'
                        : 'border-emerald-500/40 bg-emerald-500/12 text-emerald-200 hover:bg-emerald-500/20'
                    }`}
                  >
                    {audioEngine.getRoutingConfig().micMuted ? (
                      <MicOff className="w-4 h-4 text-rose-300" />
                    ) : (
                      <Mic className="w-4 h-4 text-emerald-300" />
                    )}
                    {audioEngine.getRoutingConfig().micMuted ? 'Mic Off' : 'Mic Live'}
                  </button>
                )}

                {/* Discord Connect */}
                <button
                  type="button"
                  onClick={() => setDiscordModalOpen(true)}
                  title={t(
                    'Collega Discord: routing audio vocale, sync server e webhook',
                    'Connect Discord: voice audio routing, server sync, and webhooks',
                  )}
                  className="h-11 px-3.5 rounded-xl border border-[#5865F2]/40 bg-[#5865F2]/12 hover:bg-[#5865F2]/22 text-xs font-semibold text-[#A3ACFF] inline-flex items-center gap-2 whitespace-nowrap cursor-pointer transition-colors"
                >
                  <DiscordLogoMark className="w-4 h-4 text-[#7984F8]" />
                  Discord
                </button>

                {/* Record from device microphone */}
                {hasMicApi && (
                  <button
                    type="button"
                    onClick={() => setClipperTab('record')}
                    className="h-11 px-4 rounded-xl border border-rose-500/35 bg-rose-500/10 hover:bg-rose-500/20 text-xs font-semibold text-rose-200 inline-flex items-center gap-2 whitespace-nowrap cursor-pointer transition-colors"
                  >
                    <Mic className="w-4 h-4 text-rose-400" />
                    {t('Registra', 'Record')}
                  </button>
                )}

                {/* Primary CTA: Extract from YouTube */}
                <button
                  type="button"
                  onClick={() => setClipperTab('youtube')}
                  className="h-11 px-5 rounded-xl bg-[#FF6B2C] hover:bg-[#FF7E47] text-zinc-950 text-sm font-bold inline-flex items-center gap-2 whitespace-nowrap cursor-pointer transition-colors"
                >
                  <Plus className="w-4 h-4" />
                  {t('Estrai da YouTube', 'Clip from YouTube')}
                </button>
              </div>
            </div>

            {/* Boards Tabs + Favorites + Category & Search Filters */}
            <div className="space-y-3">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                  <button
                    type="button"
                    onClick={() => setMyFilterMode('favorites')}
                    className={`h-10 px-3.5 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 transition-colors cursor-pointer border ${
                      myFilterMode === 'favorites'
                        ? 'border-amber-500/50 bg-amber-500/15 text-amber-300 font-semibold'
                        : 'bg-[#13161F] text-zinc-400 hover:text-amber-300 border-[#222734]'
                    }`}
                  >
                    <Star className={`w-3.5 h-3.5 ${myFilterMode === 'favorites' ? 'fill-current' : ''}`} />
                    {t('Preferiti', 'Favorites')} ({pads.filter((p) => favoritePadIds.has(p.id)).length})
                  </button>

                  {boards.map((board) => {
                    const isActive = myFilterMode === 'all' && activeBoard?.id === board.id;
                    return (
                      <div key={board.id} className="inline-flex items-center shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setMyFilterMode('all');
                            setActiveBoardId(board.id);
                          }}
                          className={`h-10 px-3.5 rounded-lg text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
                            isActive
                              ? 'bg-zinc-100 text-zinc-950 font-semibold'
                              : 'bg-[#13161F] text-zinc-400 hover:text-zinc-100 border border-[#222734]'
                          }`}
                        >
                          {board.name}
                        </button>
                        {isActive && (
                          <button
                            type="button"
                            onClick={() => setBoardModal({ mode: 'rename', board })}
                            aria-label={t(`Gestisci ${board.name}`, `Manage ${board.name}`)}
                            title={t('Rinomina o elimina board', 'Rename or delete board')}
                            className="ml-1 h-10 w-10 inline-flex items-center justify-center rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-[#171B26] cursor-pointer"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    );
                  })}

                  <button
                    type="button"
                    onClick={() => setBoardModal({ mode: 'create' })}
                    className="h-10 px-3 rounded-lg border border-dashed border-[#2A3040] text-xs font-medium text-zinc-400 hover:text-zinc-100 hover:border-zinc-500 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    {t('Nuova Board', 'New Board')}
                  </button>
                </div>

                <div className="relative w-full md:w-64 shrink-0">
                  <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={t('Cerca bottone, #tag o tasto...', 'Search pad, #tag, or hotkey...')}
                    className="w-full h-10 pl-9 pr-3 rounded-lg bg-[#13161F] border border-[#222734] text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500"
                  />
                </div>
              </div>

              <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                <button
                  type="button"
                  onClick={() => setMyCategoryFilter('all')}
                  className={`h-8 px-3 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 border cursor-pointer transition-colors ${
                    myCategoryFilter === 'all'
                      ? 'border-[#FF6B2C]/60 bg-[#FF6B2C]/15 text-[#FF996B]'
                      : 'border-[#222734] bg-[#101218] text-zinc-400 hover:text-zinc-100'
                  }`}
                >
                  {t('Tutte', 'All')}
                </button>
                {SOUND_CATEGORIES.map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setMyCategoryFilter(cat.id)}
                    className={`h-8 px-3 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 border cursor-pointer transition-colors ${
                      myCategoryFilter === cat.id
                        ? 'border-[#FF6B2C]/60 bg-[#FF6B2C]/15 text-[#FF996B]'
                        : 'border-[#222734] bg-[#101218] text-zinc-400 hover:text-zinc-100'
                    }`}
                  >
                    {lang === 'en' ? cat.labelEn : cat.labelIt}
                  </button>
                ))}
              </div>
            </div>

            {/* Soundboard Pad Grid */}
            {loadingLibrary ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3.5">
                {Array.from({ length: 5 }).map((_, i) => (
                  <div
                    key={i}
                    className="h-[148px] rounded-xl bg-[#13161F] border border-[#222734] animate-pulse"
                  />
                ))}
              </div>
            ) : visiblePads.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-[#262B38] bg-[#10131B] px-6 py-14 text-center space-y-4">
                <div className="w-12 h-12 rounded-xl bg-[#181C26] border border-[#262B38] text-amber-400 inline-flex items-center justify-center mx-auto">
                  <Youtube className="w-6 h-6" />
                </div>
                <div className="space-y-1.5 max-w-md mx-auto">
                  <h2 className="font-display text-lg font-semibold text-zinc-100">
                    {searchQuery
                      ? t('Nessun bottone corrisponde alla ricerca', 'No pads match your search')
                      : t('Questa soundboard è ancora vuota', 'This soundboard is empty')}
                  </h2>
                  <p className="text-sm text-zinc-400">
                    {searchQuery
                      ? t(
                          'Prova a cercare con un’altra parola chiave o azzera il filtro.',
                          'Try a different keyword or clear the filter.',
                        )
                      : t(
                          'Incolla un link YouTube, seleziona i secondi esatti dell’effetto sonoro e salvalo qui.',
                          'Paste a YouTube link, select the exact seconds of the sound effect, and save it here.',
                        )}
                  </p>
                </div>
                {!searchQuery && (
                  <div className="flex flex-wrap items-center justify-center gap-3">
                    <button
                      type="button"
                      onClick={() => setClipperTab('youtube')}
                      className="h-11 px-5 rounded-xl bg-[#FF6B2C] hover:bg-[#FF7E47] text-zinc-950 text-sm font-bold inline-flex items-center gap-2 cursor-pointer transition-colors"
                    >
                      <Scissors className="w-4 h-4" />
                      {t('Estrai il primo audio da YouTube', 'Clip your first sound from YouTube')}
                    </button>
                    {hasMicApi && (
                      <button
                        type="button"
                        onClick={() => setClipperTab('record')}
                        className="h-11 px-4 rounded-xl border border-rose-500/35 bg-rose-500/10 hover:bg-rose-500/20 text-rose-200 text-sm font-semibold inline-flex items-center gap-2 cursor-pointer transition-colors"
                      >
                        <Mic className="w-4 h-4 text-rose-400" />
                        {t('Registra dal microfono', 'Record from microphone')}
                      </button>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3.5">
                {visiblePads.map((pad) => {
                  const state = audioEngine.getPadPlaybackState(pad.id);
                  return (
                    <PadCard
                      key={pad.id}
                      pad={pad}
                      isPlaying={state.isPlaying}
                      isPaused={state.isPaused}
                      isLoadingAudio={loadingPadIds.has(pad.id)}
                      isFavorite={favoritePadIds.has(pad.id)}
                      progress={state.progress}
                      elapsedSec={state.elapsedSec}
                      onTrigger={(p) => void handleTriggerPad(p)}
                      onStop={handleStopPad}
                      onEdit={setEditingPad}
                      onToggleFavorite={(p) => void handleToggleFavoritePad(p)}
                    />
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* Cross-Device Info & Device Manager Trigger */}
        <section
          id="sync"
          className="pt-6 border-t border-[#1C202B] flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-xs text-zinc-400"
        >
          <div className="flex flex-wrap items-center gap-4">
            <span className="inline-flex items-center gap-1.5 text-zinc-300">
              <Laptop className="w-4 h-4 text-zinc-400" />
              Desktop
            </span>
            <span className="text-zinc-600" aria-hidden="true">·</span>
            <span className="inline-flex items-center gap-1.5 text-zinc-300">
              <Smartphone className="w-4 h-4 text-zinc-400" />
              Smartphone &amp; Tablet
            </span>
            {user && (
              <>
                <span className="text-zinc-600" aria-hidden="true">·</span>
                <span className="font-mono-tabular text-zinc-300">
                  {devices.length}{' '}
                  {devices.length === 1
                    ? t('dispositivo collegato', 'connected device')
                    : t('dispositivi collegati', 'connected devices')}
                </span>
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => setDiscordModalOpen(true)}
              className="h-10 px-3.5 rounded-lg border border-[#5865F2]/35 bg-[#5865F2]/10 hover:bg-[#5865F2]/20 text-xs font-medium text-[#A3ACFF] inline-flex items-center gap-2 cursor-pointer transition-colors"
            >
              <DiscordLogoMark className="w-3.5 h-3.5 text-[#7984F8]" />
              {t('Collega Discord', 'Connect Discord')}
            </button>

            <button
              type="button"
              onClick={() => setDevicesModalOpen(true)}
              className="h-10 px-3.5 rounded-lg border border-[#252B3B] bg-[#13161F] hover:bg-[#1B202D] text-xs font-medium text-zinc-200 inline-flex items-center gap-2 cursor-pointer transition-colors"
            >
              {t('Gestisci dispositivi', 'Manage devices')}
            </button>
          </div>
        </section>
      </main>

      {/* YouTube / Microphone / Local Audio Clipper Modal */}
      {clipperTab && (
        <YouTubeClipperModal
          key={clipperTab}
          boards={boards}
          activeBoardId={activeBoard?.id || ''}
          isSignedIn={Boolean(user)}
          initialSourceTab={clipperTab}
          sneakyMode={sneakyMode}
          onRequireSignIn={handleSignIn}
          onClose={() => setClipperTab(null)}
          onSaveExtractedPad={handleSaveExtractedPad}
        />
      )}

      {/* Pad Customization Modal */}
      {editingPad && (
        <PadEditModal
          pad={editingPad}
          boards={boards}
          onClose={() => setEditingPad(null)}
          onSave={handleUpdatePadSettings}
          onDelete={deletePad}
          onDownload={handleDownloadPad}
        />
      )}

      {/* Connected Devices Modal */}
      {devicesModalOpen && (
        <DevicesModal
          devices={devices}
          currentDeviceId={currentDeviceId}
          isSignedIn={Boolean(user)}
          onRequireSignIn={handleSignIn}
          onClose={() => setDevicesModalOpen(false)}
          onRenameDevice={renameDevice}
          onDisconnectDevice={handleDisconnectDevice}
          onDisconnectMany={handleDisconnectManyDevices}
        />
      )}

      {/* App Settings Modal */}
      {settingsOpen && (
        <SettingsModal
          introEnabled={introEnabled}
          onToggleIntroEnabled={handleToggleIntroEnabled}
          onReplayIntro={handleReplayIntro}
          desktopPrefs={desktopPrefs}
          onChangeDesktopPrefs={handleChangeDesktopPrefs}
          isSignedIn={Boolean(user)}
          publicProfile={publicProfile}
          onSavePublicProfile={handleSavePublicProfile}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      {/* Board Create / Edit Modal */}
      {boardModal && user && (
        <BoardManagerModal
          mode={boardModal.mode}
          board={boardModal.board}
          padCount={
            boardModal.board
              ? pads.filter((p) => p.boardId === boardModal.board!.id).length
              : 0
          }
          canDelete={boards.length > 1}
          hasPublicProfile={Boolean(publicProfile)}
          publicNickname={publicProfile?.nickname}
          onClose={() => setBoardModal(null)}
          onSubmit={handleSaveBoardForm}
          onDelete={
            boardModal.mode === 'rename' && boardModal.board
              ? async () => {
                  const target = boardModal.board!;
                  const targetPads = pads.filter((p) => p.boardId === target.id);
                  await deleteBoardAndPads(user.uid, target.id, targetPads);
                }
              : undefined
          }
        />
      )}

      {/* Anonymous Nickname Prompt Modal */}
      {nicknameModal.open && user && (
        <NicknamePromptModal
          initialNickname={publicProfile?.nickname || ''}
          initialBio={publicProfile?.bio || ''}
          reasonText={nicknameModal.reason}
          onClose={() => {
            setNicknameModal({ open: false });
            setPendingBoardPublish(null);
          }}
          onSave={handleSavePublicProfile}
        />
      )}

      {/* Discord Integration Modal */}
      {discordModalOpen && (
        <DiscordConnectModal
          pads={pads}
          isSignedIn={Boolean(user)}
          onRequireSignIn={handleSignIn}
          onClose={() => setDiscordModalOpen(false)}
        />
      )}
    </div>
  );
}
