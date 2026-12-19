import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  BookmarkPlus,
  Check,
  Flame,
  Globe,
  Heart,
  Layers,
  Loader2,
  LogIn,
  Play,
  RefreshCw,
  Search,
  Square,
  Star,
  TrendingUp,
  UserCheck,
  UserMinus,
  UserPlus,
  Users,
} from 'lucide-react';
import { audioEngine } from '../lib/audioEngine';
import {
  clonePublicPadToBoard,
  fetchCommunityFeed,
  fetchCreatorPublicContent,
  fetchPublicBoardPads,
  fetchUserCreatorFollows,
  fetchUserLikedBoardIds,
  toggleBoardLike,
  toggleFollowCreator,
  toMillis,
} from '../lib/soundboardService';
import {
  getCategoryLabel,
  PAD_COLOR_STYLES,
  SOUND_CATEGORIES,
  type CreatorFollow,
  type PublicProfile,
  type Soundboard,
  type SoundCategory,
  type SoundPad,
} from '../types/soundboard';
import { PadIconSvg } from './PadIconSvg';
import { tr, useI18n } from '../lib/i18n';

type FeedTab = 'trending' | 'top' | 'following' | 'favorites' | 'boards';
type CreatorTab = 'pads' | 'boards';

const AUTO_REFRESH_MS = 45_000;

interface CommunityFeedViewProps {
  isSignedIn: boolean;
  currentUserUid: string | null;
  userBoards: Soundboard[];
  userPadsCount: number;
  activeBoardId: string;
  publicProfile: PublicProfile | null;
  loadingPadIds: Set<string>;
  favoritePadIds: Set<string>;
  onRequireSignIn: () => Promise<{ uid: string; defaultBoardId: string } | null>;
  onTriggerPad: (pad: SoundPad) => Promise<void> | void;
  onStopPad: (pad: SoundPad) => void;
  onToggleFavoritePad: (pad: SoundPad) => Promise<void>;
  onRequestNickname: () => void;
  onOpenBoardPublisher: () => void;
}

function formatDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0.0s';
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(0).padStart(2, '0');
  return `${m}:${s}`;
}

function computeTrendingScore(pad: SoundPad, nowMs: number): number {
  const activityMs =
    toMillis(pad.lastPlayedAt) || toMillis(pad.updatedAt) || toMillis(pad.createdAt) || nowMs;
  const hoursAgo = Math.max(0, (nowMs - activityMs) / 3_600_000);
  return (pad.playCount + 1) / Math.pow(hoursAgo + 2, 1.15);
}

function creatorInitials(nickname?: string): string {
  const clean = (nickname || 'C').trim();
  if (!clean) return 'C';
  const parts = clean.split(/[\s._-]+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return clean.slice(0, 2).toUpperCase();
}

function PadArtworkThumb({
  imageDataUrl,
  alt,
}: {
  imageDataUrl?: string;
  alt: string;
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [imageDataUrl]);

  if (!imageDataUrl || failed) return null;
  return (
    <img
      src={imageDataUrl}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="absolute inset-0 w-full h-full object-cover"
    />
  );
}

export function CommunityFeedView({
  isSignedIn,
  currentUserUid,
  userBoards,
  userPadsCount,
  activeBoardId,
  publicProfile,
  loadingPadIds,
  favoritePadIds,
  onRequireSignIn,
  onTriggerPad,
  onStopPad,
  onToggleFavoritePad,
  onRequestNickname,
  onOpenBoardPublisher,
}: CommunityFeedViewProps) {
  const { isEn, t } = useI18n();
  const [activeTab, setActiveTab] = useState<FeedTab>('trending');
  const [selectedCategory, setSelectedCategory] = useState<SoundCategory | 'all'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [publicBoards, setPublicBoards] = useState<Soundboard[]>([]);
  const [publicPads, setPublicPads] = useState<SoundPad[]>([]);
  const [likedBoardIds, setLikedBoardIds] = useState<Set<string>>(() => new Set());
  const [follows, setFollows] = useState<CreatorFollow[]>([]);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [lastUpdatedAt, setLastUpdatedAt] = useState<Date | null>(null);

  const [selectedBoard, setSelectedBoard] = useState<Soundboard | null>(null);
  const [selectedBoardPads, setSelectedBoardPads] = useState<SoundPad[]>([]);
  const [loadingBoardPads, setLoadingBoardPads] = useState(false);

  const [selectedCreatorId, setSelectedCreatorId] = useState<string | null>(null);
  const [creatorProfile, setCreatorProfile] = useState<PublicProfile | null>(null);
  const [creatorBoards, setCreatorBoards] = useState<Soundboard[]>([]);
  const [creatorPads, setCreatorPads] = useState<SoundPad[]>([]);
  const [creatorTab, setCreatorTab] = useState<CreatorTab>('pads');
  const [loadingCreator, setLoadingCreator] = useState(false);
  const [togglingFollowIds, setTogglingFollowIds] = useState<Set<string>>(() => new Set());

  const [targetSaveBoardId, setTargetSaveBoardId] = useState(activeBoardId);
  const [cloningPadIds, setCloningPadIds] = useState<Set<string>>(() => new Set());
  const [clonedPadIds, setClonedPadIds] = useState<Set<string>>(() => new Set());
  const [likingBoardIds, setLikingBoardIds] = useState<Set<string>>(() => new Set());
  const [signingIn, setSigningIn] = useState(false);

  useEffect(() => {
    if (activeBoardId && userBoards.some((b) => b.id === activeBoardId)) {
      setTargetSaveBoardId(activeBoardId);
    } else if (userBoards[0]) {
      setTargetSaveBoardId(userBoards[0].id);
    }
  }, [activeBoardId, userBoards]);

  const followedCreatorIds = useMemo(
    () => new Set(follows.map((f) => f.creatorId)),
    [follows],
  );

  const loadFeed = useCallback(
    async (silent = false) => {
      if (!isSignedIn || !currentUserUid) return;
      if (silent) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setError('');
      try {
        const [{ publicBoards: boardsData, publicPads: padsData }, likedIds, userFollows] =
          await Promise.all([
            fetchCommunityFeed(),
            fetchUserLikedBoardIds(currentUserUid),
            fetchUserCreatorFollows(currentUserUid),
          ]);
        setPublicBoards(boardsData);
        setPublicPads(padsData);
        setLikedBoardIds(likedIds);
        setFollows(userFollows);
        setLastUpdatedAt(new Date());

        setSelectedBoard((prev) => {
          if (!prev) return null;
          return boardsData.find((b) => b.id === prev.id) || prev;
        });
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : tr('Impossibile caricare il feed della Community.', 'Unable to load the Community feed.'),
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [isSignedIn, currentUserUid],
  );

  // Initial load + periodic auto-refresh every 45 seconds
  useEffect(() => {
    if (!isSignedIn || !currentUserUid) return;
    void loadFeed(false);
    const interval = window.setInterval(() => {
      void loadFeed(true);
    }, AUTO_REFRESH_MS);
    return () => window.clearInterval(interval);
  }, [isSignedIn, currentUserUid, loadFeed]);

  const openPublicBoard = async (board: Soundboard) => {
    setSelectedCreatorId(null);
    setSelectedBoard(board);
    setLoadingBoardPads(true);
    const preloaded = publicPads
      .filter((p) => p.boardId === board.id)
      .sort((a, b) => a.order - b.order);
    setSelectedBoardPads(preloaded);
    try {
      const freshPads = await fetchPublicBoardPads(board.id);
      setSelectedBoardPads(freshPads);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : tr(
              'Impossibile aggiornare i suoni di questa board.',
              'Unable to refresh sounds for this board.',
            ),
      );
    } finally {
      setLoadingBoardPads(false);
    }
  };

  const openCreatorProfile = async (creatorId: string, fallbackNickname?: string) => {
    if (!creatorId) return;
    setSelectedBoard(null);
    setSelectedCreatorId(creatorId);
    setCreatorTab('pads');
    setLoadingCreator(true);
    setCreatorProfile(
      fallbackNickname
        ? { uid: creatorId, nickname: fallbackNickname, followersCount: 0 }
        : null,
    );
    setCreatorBoards(publicBoards.filter((b) => b.ownerId === creatorId));
    setCreatorPads(
      publicPads
        .filter((p) => p.ownerId === creatorId)
        .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt)),
    );

    try {
      const result = await fetchCreatorPublicContent(creatorId);
      setCreatorProfile(
        result.profile ||
          (fallbackNickname
            ? { uid: creatorId, nickname: fallbackNickname, followersCount: 0 }
            : null),
      );
      setCreatorBoards(result.boards);
      setCreatorPads(result.pads);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : tr('Impossibile caricare il profilo del creator.', 'Unable to load creator profile.'),
      );
    } finally {
      setLoadingCreator(false);
    }
  };

  const handleToggleFollow = async (creatorId: string, nickname?: string) => {
    if (!currentUserUid || creatorId === currentUserUid || togglingFollowIds.has(creatorId)) return;
    const currentlyFollowing = followedCreatorIds.has(creatorId);
    const delta = currentlyFollowing ? -1 : 1;

    setTogglingFollowIds((prev) => new Set(prev).add(creatorId));
    setError('');
    setFollows((prev) => {
      if (currentlyFollowing) return prev.filter((f) => f.creatorId !== creatorId);
      return [
        {
          id: `${currentUserUid}_${creatorId}`,
          ownerId: currentUserUid,
          creatorId,
          creatorNickname: nickname,
        },
        ...prev,
      ];
    });
    setCreatorProfile((prev) =>
      prev && prev.uid === creatorId
        ? { ...prev, followersCount: Math.max(0, (prev.followersCount ?? 0) + delta) }
        : prev,
    );

    try {
      await toggleFollowCreator(currentUserUid, creatorId, nickname, currentlyFollowing);
    } catch (err) {
      // Revert optimistic update
      setFollows((prev) => {
        if (!currentlyFollowing) return prev.filter((f) => f.creatorId !== creatorId);
        return [
          {
            id: `${currentUserUid}_${creatorId}`,
            ownerId: currentUserUid,
            creatorId,
            creatorNickname: nickname,
          },
          ...prev,
        ];
      });
      setCreatorProfile((prev) =>
        prev && prev.uid === creatorId
          ? { ...prev, followersCount: Math.max(0, (prev.followersCount ?? 0) - delta) }
          : prev,
      );
      setError(
        err instanceof Error
          ? err.message
          : tr('Impossibile aggiornare il segui.', 'Unable to update follow status.'),
      );
    } finally {
      setTogglingFollowIds((prev) => {
        const next = new Set(prev);
        next.delete(creatorId);
        return next;
      });
    }
  };

  const handlePlayPublicPad = async (pad: SoundPad) => {
    const bump = (p: SoundPad) =>
      p.id === pad.id
        ? { ...p, playCount: p.playCount + 1, lastPlayedAt: { toMillis: () => Date.now() } }
        : p;
    setPublicPads((prev) => prev.map(bump));
    setSelectedBoardPads((prev) => prev.map(bump));
    setCreatorPads((prev) => prev.map(bump));
    await onTriggerPad(pad);
  };

  const handleSaveToMyBoard = async (pad: SoundPad) => {
    if (!currentUserUid) return;
    const targetBoard =
      userBoards.find((b) => b.id === targetSaveBoardId) || userBoards[0];
    if (!targetBoard) return;

    setCloningPadIds((prev) => new Set(prev).add(pad.id));
    try {
      await clonePublicPadToBoard(
        currentUserUid,
        pad,
        targetBoard,
        userPadsCount + 1,
        publicProfile?.nickname,
      );
      setClonedPadIds((prev) => new Set(prev).add(pad.id));
      window.setTimeout(() => {
        setClonedPadIds((prev) => {
          const next = new Set(prev);
          next.delete(pad.id);
          return next;
        });
      }, 2400);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : tr('Impossibile salvare il suono nella tua board.', 'Unable to save this sound to your board.'),
      );
    } finally {
      setCloningPadIds((prev) => {
        const next = new Set(prev);
        next.delete(pad.id);
        return next;
      });
    }
  };

  const handleToggleLike = async (board: Soundboard) => {
    if (!currentUserUid || likingBoardIds.has(board.id)) return;
    const currentlyLiked = likedBoardIds.has(board.id);

    setLikingBoardIds((prev) => new Set(prev).add(board.id));
    setLikedBoardIds((prev) => {
      const next = new Set(prev);
      if (currentlyLiked) next.delete(board.id);
      else next.add(board.id);
      return next;
    });
    const delta = currentlyLiked ? -1 : 1;
    const patchBoard = (b: Soundboard) =>
      b.id === board.id ? { ...b, likesCount: Math.max(0, (b.likesCount ?? 0) + delta) } : b;
    setPublicBoards((prev) => prev.map(patchBoard));
    setCreatorBoards((prev) => prev.map(patchBoard));
    setSelectedBoard((prev) => (prev && prev.id === board.id ? patchBoard(prev) : prev));

    try {
      await toggleBoardLike(currentUserUid, board.id, currentlyLiked);
    } catch (err) {
      setLikedBoardIds((prev) => {
        const next = new Set(prev);
        if (currentlyLiked) next.add(board.id);
        else next.delete(board.id);
        return next;
      });
      const revertBoard = (b: Soundboard) =>
        b.id === board.id ? { ...b, likesCount: Math.max(0, (b.likesCount ?? 0) - delta) } : b;
      setPublicBoards((prev) => prev.map(revertBoard));
      setCreatorBoards((prev) => prev.map(revertBoard));
      setSelectedBoard((prev) => (prev && prev.id === board.id ? revertBoard(prev) : prev));
      setError(
        err instanceof Error
          ? err.message
          : tr('Impossibile aggiornare il Mi piace.', 'Unable to update like.'),
      );
    } finally {
      setLikingBoardIds((prev) => {
        const next = new Set(prev);
        next.delete(board.id);
        return next;
      });
    }
  };

  const boardLookup = useMemo(() => {
    const map = new Map<string, Soundboard>();
    for (const b of publicBoards) {
      map.set(b.id, b);
    }
    return map;
  }, [publicBoards]);

  const padCountByBoard = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of publicPads) {
      counts.set(p.boardId, (counts.get(p.boardId) || 0) + 1);
    }
    return counts;
  }, [publicPads]);

  const normalizedQuery = searchQuery.trim().toLowerCase().replace(/^#/, '');

  const matchesCategory = useCallback(
    (itemCategory: SoundCategory | undefined, parentCategory?: SoundCategory) => {
      if (selectedCategory === 'all') return true;
      const effective = itemCategory || parentCategory || 'other';
      return effective === selectedCategory;
    },
    [selectedCategory],
  );

  const filteredPads = useMemo(() => {
    return publicPads.filter((p) => {
      const originBoard = boardLookup.get(p.boardId);
      if (!matchesCategory(p.category, originBoard?.category)) return false;
      if (!normalizedQuery) return true;
      const boardName = originBoard?.name.toLowerCase() || '';
      const tagMatch = (p.tags || []).some((tg) => tg.toLowerCase().includes(normalizedQuery));
      const catMatch = getCategoryLabel(p.category || originBoard?.category, isEn)
        .toLowerCase()
        .includes(normalizedQuery);
      return (
        p.label.toLowerCase().includes(normalizedQuery) ||
        p.sourceTitle.toLowerCase().includes(normalizedQuery) ||
        (p.authorNickname || '').toLowerCase().includes(normalizedQuery) ||
        boardName.includes(normalizedQuery) ||
        tagMatch ||
        catMatch
      );
    });
  }, [publicPads, normalizedQuery, boardLookup, matchesCategory, isEn]);

  const trendingPads = useMemo(() => {
    const nowMs = Date.now();
    return [...filteredPads].sort(
      (a, b) => computeTrendingScore(b, nowMs) - computeTrendingScore(a, nowMs),
    );
  }, [filteredPads]);

  const topUsedPads = useMemo(() => {
    return [...filteredPads].sort((a, b) => {
      if (b.playCount !== a.playCount) return b.playCount - a.playCount;
      return toMillis(b.lastPlayedAt || b.updatedAt) - toMillis(a.lastPlayedAt || a.updatedAt);
    });
  }, [filteredPads]);

  const followingPads = useMemo(() => {
    return [...filteredPads]
      .filter((p) => followedCreatorIds.has(p.ownerId))
      .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));
  }, [filteredPads, followedCreatorIds]);

  const favoritePublicPads = useMemo(() => {
    return [...filteredPads]
      .filter((p) => favoritePadIds.has(p.id))
      .sort((a, b) => toMillis(b.lastPlayedAt || b.createdAt) - toMillis(a.lastPlayedAt || a.createdAt));
  }, [filteredPads, favoritePadIds]);

  const filteredBoards = useMemo(() => {
    const base = publicBoards.filter((b) => {
      if (!matchesCategory(b.category)) return false;
      if (!normalizedQuery) return true;
      const tagMatch = (b.tags || []).some((tg) => tg.toLowerCase().includes(normalizedQuery));
      const catMatch = getCategoryLabel(b.category, isEn).toLowerCase().includes(normalizedQuery);
      return (
        b.name.toLowerCase().includes(normalizedQuery) ||
        (b.description || '').toLowerCase().includes(normalizedQuery) ||
        (b.authorNickname || '').toLowerCase().includes(normalizedQuery) ||
        tagMatch ||
        catMatch
      );
    });

    return [...base].sort((a, b) => {
      const likesDiff = (b.likesCount ?? 0) - (a.likesCount ?? 0);
      if (likesDiff !== 0) return likesDiff;
      return toMillis(b.updatedAt) - toMillis(a.updatedAt);
    });
  }, [publicBoards, normalizedQuery, matchesCategory, isEn]);

  const renderCategoryStrip = () => (
    <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
      <button
        type="button"
        onClick={() => setSelectedCategory('all')}
        className={`h-8 px-3 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 border cursor-pointer transition-colors ${
          selectedCategory === 'all'
            ? 'border-[#FF6B2C]/60 bg-[#FF6B2C]/15 text-[#FF996B]'
            : 'border-[#222734] bg-[#101218] text-zinc-400 hover:text-zinc-100'
        }`}
      >
        {t('Tutte', 'All')}
      </button>
      {SOUND_CATEGORIES.map((cat) => {
        const active = selectedCategory === cat.id;
        return (
          <button
            key={cat.id}
            type="button"
            onClick={() => setSelectedCategory(cat.id)}
            className={`h-8 px-3 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 border cursor-pointer transition-colors ${
              active
                ? 'border-[#FF6B2C]/60 bg-[#FF6B2C]/15 text-[#FF996B]'
                : 'border-[#222734] bg-[#101218] text-zinc-400 hover:text-zinc-100'
            }`}
          >
            {isEn ? cat.labelEn : cat.labelIt}
          </button>
        );
      })}
    </div>
  );

  const renderPadRowCard = (pad: SoundPad, idx?: number) => {
    const palette = PAD_COLOR_STYLES[pad.color] || PAD_COLOR_STYLES.amber;
    const state = audioEngine.getPadPlaybackState(pad.id);
    const isLoadingAudio = loadingPadIds.has(pad.id);
    const isCloning = cloningPadIds.has(pad.id);
    const isCloned = clonedPadIds.has(pad.id);
    const isFav = favoritePadIds.has(pad.id);
    const originBoard = boardLookup.get(pad.boardId);
    const displayCategory = pad.category || originBoard?.category;
    const peaks = pad.waveformPeaks?.length ? pad.waveformPeaks : [0.3, 0.6, 0.8, 0.4];
    const bars = Array.from({ length: 20 }, (_, i) => {
      const srcIdx = Math.min(peaks.length - 1, Math.floor((i / 20) * peaks.length));
      return Math.max(0.15, Math.min(1, peaks[srcIdx] ?? 0.3));
    });

    return (
      <div
        key={pad.id}
        className={`rounded-xl border overflow-hidden transition-colors ${
          state.isPlaying ? palette.activeBorderClass : 'bg-[#13151B] border-[#262934]'
        }`}
      >
        <div className={`h-[3px] w-full ${palette.topRailClass}`} />
        <div className="p-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            {idx !== undefined && (
              <span className="font-mono-tabular text-xs font-bold text-zinc-500 w-6 text-right shrink-0">
                #{idx + 1}
              </span>
            )}

            <button
              type="button"
              onClick={() =>
                state.isPlaying ? onStopPad(pad) : void handlePlayPublicPad(pad)
              }
              aria-label={
                state.isPlaying
                  ? t(`Ferma ${pad.label}`, `Stop ${pad.label}`)
                  : t(`Riproduci ${pad.label}`, `Play ${pad.label}`)
              }
              className={`relative w-11 h-11 rounded-xl bg-[#0A0C10] border border-[#242834] hover:border-zinc-400 overflow-hidden inline-flex items-center justify-center shrink-0 cursor-pointer transition-colors ${palette.iconAccentClass}`}
            >
              <PadArtworkThumb imageDataUrl={pad.imageDataUrl} alt="" />
              {pad.imageDataUrl && (
                <span aria-hidden="true" className="absolute inset-0 bg-black/40" />
              )}
              <span className="relative z-10 inline-flex items-center justify-center">
                {isLoadingAudio ? (
                  <Loader2 className="w-4 h-4 animate-spin text-white" />
                ) : state.isPlaying ? (
                  <Square className="w-4 h-4 fill-current text-white" />
                ) : (
                  <Play className="w-4 h-4 fill-current text-white" />
                )}
              </span>
            </button>

            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex items-center gap-2 min-w-0">
                {pad.emoji ? (
                  <span className="text-sm leading-none shrink-0">{pad.emoji}</span>
                ) : (
                  <PadIconSvg
                    icon={pad.icon}
                    className={`w-3.5 h-3.5 shrink-0 ${palette.iconAccentClass}`}
                  />
                )}
                <h3 className="font-display text-sm font-bold text-zinc-100 truncate">
                  {pad.label}
                </h3>
                {displayCategory && (
                  <span className="hidden sm:inline text-[10px] font-medium text-zinc-400 shrink-0">
                    {getCategoryLabel(displayCategory, isEn)}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-zinc-400">
                <button
                  type="button"
                  onClick={() =>
                    void openCreatorProfile(
                      pad.ownerId,
                      pad.authorNickname || originBoard?.authorNickname,
                    )
                  }
                  className="text-[#FF8752] hover:text-[#FFA47B] font-medium truncate cursor-pointer"
                >
                  @{pad.authorNickname || originBoard?.authorNickname || 'Creator'}
                </button>
                {originBoard && (
                  <>
                    <span className="text-zinc-600" aria-hidden="true">·</span>
                    <button
                      type="button"
                      onClick={() => void openPublicBoard(originBoard)}
                      className="hover:text-zinc-200 truncate cursor-pointer"
                    >
                      {originBoard.name}
                    </button>
                  </>
                )}
                <span className="text-zinc-600" aria-hidden="true">·</span>
                <span className="font-mono-tabular">
                  {formatDuration(pad.durationSec)} · {pad.playCount}×
                </span>
                {(pad.tags || []).slice(0, 3).map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => setSearchQuery(tag)}
                    className="text-[10px] text-zinc-500 hover:text-[#FF996B] cursor-pointer"
                  >
                    #{tag}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div className="hidden xl:flex w-14 h-6 items-end gap-[2px]" aria-hidden="true">
              {bars.map((amp, i) => {
                const filled = state.isPlaying && i / 20 <= state.progress;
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

            <button
              type="button"
              onClick={() => void onToggleFavoritePad(pad)}
              title={
                isFav
                  ? t('Rimuovi dai preferiti', 'Remove from favorites')
                  : t('Aggiungi ai preferiti', 'Add to favorites')
              }
              aria-label={
                isFav
                  ? t(`Rimuovi ${pad.label} dai preferiti`, `Remove ${pad.label} from favorites`)
                  : t(`Aggiungi ${pad.label} ai preferiti`, `Add ${pad.label} to favorites`)
              }
              className={`w-9 h-9 rounded-lg border inline-flex items-center justify-center cursor-pointer transition-colors ${
                isFav
                  ? 'border-amber-500/50 bg-amber-500/15 text-amber-300'
                  : 'border-[#262B38] bg-[#0B0D11] text-zinc-400 hover:text-amber-300 hover:border-amber-500/40'
              }`}
            >
              <Star className={`w-3.5 h-3.5 ${isFav ? 'fill-current' : ''}`} />
            </button>

            <button
              type="button"
              onClick={() => void handleSaveToMyBoard(pad)}
              disabled={isCloning}
              title={t('Salva nella tua soundboard', 'Save to your soundboard')}
              className={`h-9 px-3 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                isCloned
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                  : 'border-[#262B38] bg-[#0B0D11] text-zinc-200 hover:border-[#FF6B2C]/60'
              }`}
            >
              {isCloning ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : isCloned ? (
                <Check className="w-3.5 h-3.5" />
              ) : (
                <BookmarkPlus className="w-3.5 h-3.5 text-[#FF6B2C]" />
              )}
              <span className="hidden sm:inline">
                {isCloned ? t('Salvato', 'Saved') : t('Salva', 'Save')}
              </span>
            </button>
          </div>
        </div>
      </div>
    );
  };

  const renderBoardCard = (board: Soundboard) => {
    const isLiked = likedBoardIds.has(board.id);
    const computedPadCount = Math.max(board.padCount ?? 0, padCountByBoard.get(board.id) ?? 0);
    return (
      <div
        key={board.id}
        className="rounded-xl border border-[#242834] bg-[#13151B] hover:border-[#343A4B] p-5 flex flex-col justify-between gap-4 transition-colors"
      >
        <div className="space-y-2">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <button
                type="button"
                onClick={() => void openPublicBoard(board)}
                className="text-left group cursor-pointer block w-full"
              >
                <h3 className="font-display text-lg font-bold text-zinc-100 group-hover:text-[#FF8752] transition-colors truncate">
                  {board.name}
                </h3>
              </button>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => void openCreatorProfile(board.ownerId, board.authorNickname)}
                  className="text-[#FF8752] hover:text-[#FFA47B] font-medium cursor-pointer"
                >
                  @{board.authorNickname || 'Creator'}
                </button>
                {board.category && (
                  <>
                    <span className="text-zinc-600" aria-hidden="true">·</span>
                    <span className="text-zinc-400">
                      {getCategoryLabel(board.category, isEn)}
                    </span>
                  </>
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={() => void handleToggleLike(board)}
              disabled={likingBoardIds.has(board.id)}
              aria-label={t(`Mi piace a ${board.name}`, `Like ${board.name}`)}
              className={`h-9 px-2.5 rounded-lg border text-xs font-mono-tabular inline-flex items-center gap-1.5 shrink-0 cursor-pointer transition-colors ${
                isLiked
                  ? 'border-rose-500/45 bg-rose-500/15 text-rose-300'
                  : 'border-[#262B38] bg-[#0B0D11] text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Heart className={`w-3.5 h-3.5 ${isLiked ? 'fill-current' : ''}`} />
              <span>{board.likesCount ?? 0}</span>
            </button>
          </div>

          {board.description && (
            <p className="text-xs text-zinc-400 line-clamp-2 leading-relaxed">
              {board.description}
            </p>
          )}

          {board.tags && board.tags.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-0.5">
              {board.tags.slice(0, 4).map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => setSearchQuery(tag)}
                  className="text-[11px] text-zinc-500 hover:text-[#FF996B] cursor-pointer"
                >
                  #{tag}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="pt-3 border-t border-[#1D212C] flex items-center justify-between gap-3">
          <span className="text-xs font-mono-tabular text-zinc-400">
            {computedPadCount}{' '}
            {computedPadCount === 1 ? t('suono', 'sound') : t('suoni', 'sounds')}
          </span>

          <button
            type="button"
            onClick={() => void openPublicBoard(board)}
            className="h-9 px-3.5 rounded-lg bg-[#1A1E29] hover:bg-[#232837] text-xs font-semibold text-zinc-100 cursor-pointer transition-colors"
          >
            {t('Apri board', 'Open board')}
          </button>
        </div>
      </div>
    );
  };

  if (!isSignedIn) {
    return (
      <section className="rounded-2xl border border-[#222734] bg-[#111319] px-6 py-14 text-center space-y-5">
        <div className="w-14 h-14 rounded-2xl bg-[#1C1412] border border-[#FF6B2C]/35 text-[#FF6B2C] inline-flex items-center justify-center mx-auto">
          <Globe className="w-7 h-7" />
        </div>
        <div className="space-y-2 max-w-lg mx-auto">
          <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-zinc-100">
            {t('Community & Suoni di Tendenza', 'Community & Trending Sounds')}
          </h1>
          <p className="text-sm text-zinc-400 leading-relaxed">
            {t(
              'Accedi con Google per ascoltare le soundboard pubbliche, seguire i tuoi creator preferiti, salvare i suoni tra i preferiti e filtrare per categoria.',
              'Sign in with Google to listen to public soundboards, follow your favorite creators, star favorite sounds, and filter by category.',
            )}
          </p>
        </div>
        <button
          type="button"
          disabled={signingIn}
          onClick={async () => {
            setSigningIn(true);
            try {
              await onRequireSignIn();
            } finally {
              setSigningIn(false);
            }
          }}
          className="h-12 px-6 rounded-xl bg-[#FF6B2C] hover:bg-[#FF7E47] text-zinc-950 text-sm font-bold inline-flex items-center gap-2.5 cursor-pointer transition-colors disabled:opacity-60"
        >
          {signingIn ? <Loader2 className="w-4 h-4 animate-spin" /> : <LogIn className="w-4 h-4" />}
          {t('Accedi con Google per esplorare', 'Sign in with Google to explore')}
        </button>
      </section>
    );
  }

  // Public Creator Profile View
  if (selectedCreatorId) {
    const isOwnProfile = selectedCreatorId === currentUserUid;
    const isFollowing = followedCreatorIds.has(selectedCreatorId);
    const totalPlays = creatorPads.reduce((sum, p) => sum + (p.playCount || 0), 0);
    const visibleCreatorPads = creatorPads.filter((p) => {
      if (!matchesCategory(p.category, boardLookup.get(p.boardId)?.category)) return false;
      if (!normalizedQuery) return true;
      const tagMatch = (p.tags || []).some((tg) => tg.toLowerCase().includes(normalizedQuery));
      return (
        p.label.toLowerCase().includes(normalizedQuery) ||
        p.sourceTitle.toLowerCase().includes(normalizedQuery) ||
        tagMatch
      );
    });
    const visibleCreatorBoards = creatorBoards.filter((b) => {
      if (!matchesCategory(b.category)) return false;
      if (!normalizedQuery) return true;
      return (
        b.name.toLowerCase().includes(normalizedQuery) ||
        (b.description || '').toLowerCase().includes(normalizedQuery)
      );
    });
    const displayNick =
      creatorProfile?.nickname ||
      (isOwnProfile ? publicProfile?.nickname : undefined) ||
      'Creator';

    return (
      <section className="space-y-6">
        <div className="space-y-4 pb-5 border-b border-[#1D202A]">
          <button
            type="button"
            onClick={() => setSelectedCreatorId(null)}
            className="text-xs font-medium text-zinc-400 hover:text-zinc-100 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            {t('Torna alla Community', 'Back to Community')}
          </button>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-4 min-w-0">
              <div className="w-16 h-16 rounded-2xl bg-[#1C1412] border border-[#FF6B2C]/40 text-[#FF8752] font-display text-xl font-extrabold inline-flex items-center justify-center shrink-0">
                {creatorInitials(displayNick)}
              </div>
              <div className="min-w-0 space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-zinc-100 tracking-tight truncate">
                    @{displayNick}
                  </h1>
                  {isOwnProfile && (
                    <span className="text-[11px] font-medium text-zinc-400">
                      ({t('Il tuo profilo', 'Your profile')})
                    </span>
                  )}
                </div>
                {creatorProfile?.bio && (
                  <p className="text-sm text-zinc-400 max-w-xl leading-relaxed">
                    {creatorProfile.bio}
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-mono-tabular text-zinc-400 pt-0.5">
                  <span>
                    <strong className="text-zinc-100">{creatorProfile?.followersCount ?? 0}</strong>{' '}
                    {t('follower', (creatorProfile?.followersCount ?? 0) === 1 ? 'follower' : 'followers')}
                  </span>
                  <span className="text-zinc-600" aria-hidden="true">·</span>
                  <span>
                    <strong className="text-zinc-100">{creatorPads.length}</strong>{' '}
                    {t('clip', creatorPads.length === 1 ? 'clip' : 'clips')}
                  </span>
                  <span className="text-zinc-600" aria-hidden="true">·</span>
                  <span>
                    <strong className="text-zinc-100">{creatorBoards.length}</strong>{' '}
                    {creatorBoards.length === 1 ? 'board' : 'boards'}
                  </span>
                  <span className="text-zinc-600" aria-hidden="true">·</span>
                  <span>
                    <strong className="text-zinc-100">{totalPlays}</strong>{' '}
                    {t('riproduzioni', 'plays')}
                  </span>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              {userBoards.length > 1 && (
                <select
                  aria-label={t('Salva i suoni nella board', 'Save sounds to board')}
                  value={targetSaveBoardId}
                  onChange={(e) => setTargetSaveBoardId(e.target.value)}
                  className="h-10 px-3 rounded-xl bg-[#13151B] border border-[#242834] text-xs text-zinc-200 focus:outline-none focus:border-[#FF6B2C]"
                >
                  {userBoards.map((b) => (
                    <option key={b.id} value={b.id}>
                      {t('Salva in:', 'Save to:')} {b.name}
                    </option>
                  ))}
                </select>
              )}

              {isOwnProfile ? (
                <button
                  type="button"
                  onClick={onRequestNickname}
                  className="h-10 px-4 rounded-xl border border-[#262B38] bg-[#13161F] hover:bg-[#1A1E29] text-xs font-semibold text-zinc-100 inline-flex items-center gap-2 cursor-pointer"
                >
                  <UserCheck className="w-4 h-4 text-[#FF6B2C]" />
                  {t('Modifica profilo', 'Edit profile')}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={togglingFollowIds.has(selectedCreatorId)}
                  onClick={() => void handleToggleFollow(selectedCreatorId, displayNick)}
                  className={`h-10 px-4 rounded-xl border text-xs font-bold inline-flex items-center gap-2 cursor-pointer transition-colors disabled:opacity-60 ${
                    isFollowing
                      ? 'border-[#2E3446] bg-[#151822] text-zinc-200 hover:border-rose-500/40 hover:text-rose-200'
                      : 'border-[#FF6B2C] bg-[#FF6B2C] hover:bg-[#FF7E47] text-zinc-950'
                  }`}
                >
                  {togglingFollowIds.has(selectedCreatorId) ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : isFollowing ? (
                    <UserMinus className="w-4 h-4" />
                  ) : (
                    <UserPlus className="w-4 h-4" />
                  )}
                  {isFollowing ? t('Seguito', 'Following') : t('Segui creator', 'Follow creator')}
                </button>
              )}
            </div>
          </div>
        </div>

        {error && (
          <div className="px-4 py-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs">
            {error}
          </div>
        )}

        <div className="space-y-3">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="inline-flex items-center gap-1.5 p-1 rounded-xl bg-[#101218] border border-[#222734]">
              <button
                type="button"
                onClick={() => setCreatorTab('pads')}
                className={`h-9 px-3.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                  creatorTab === 'pads' ? 'bg-[#FF6B2C] text-zinc-950' : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                {t('Suoni pubblici', 'Public sounds')} ({visibleCreatorPads.length})
              </button>
              <button
                type="button"
                onClick={() => setCreatorTab('boards')}
                className={`h-9 px-3.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                  creatorTab === 'boards' ? 'bg-[#FF6B2C] text-zinc-950' : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                {t('Soundboard', 'Soundboards')} ({visibleCreatorBoards.length})
              </button>
            </div>

            <div className="relative w-full md:w-64">
              <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t('Filtra clip o #tag...', 'Filter clips or #tag...')}
                className="w-full h-10 pl-9 pr-3 rounded-lg bg-[#13161F] border border-[#222734] text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-[#FF6B2C]"
              />
            </div>
          </div>

          {renderCategoryStrip()}
        </div>

        {loadingCreator ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="h-24 rounded-xl bg-[#13161F] border border-[#222734] animate-pulse" />
            ))}
          </div>
        ) : creatorTab === 'boards' ? (
          visibleCreatorBoards.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[#262B38] bg-[#10131B] px-6 py-12 text-center text-sm text-zinc-400">
              {t('Nessuna soundboard pubblica trovata per questo creator.', 'No public soundboards found for this creator.')}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {visibleCreatorBoards.map((board) => renderBoardCard(board))}
            </div>
          )
        ) : visibleCreatorPads.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[#262B38] bg-[#10131B] px-6 py-12 text-center text-sm text-zinc-400">
            {t('Nessuna clip pubblica trovata con questi filtri.', 'No public clips found matching these filters.')}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {visibleCreatorPads.map((pad) => renderPadRowCard(pad))}
          </div>
        )}
      </section>
    );
  }

  // Board detail drilldown view
  if (selectedBoard) {
    const isLiked = likedBoardIds.has(selectedBoard.id);
    const displayPads = selectedBoardPads.filter((p) => {
      if (!matchesCategory(p.category, selectedBoard.category)) return false;
      if (!normalizedQuery) return true;
      const tagMatch = (p.tags || []).some((tg) => tg.toLowerCase().includes(normalizedQuery));
      return (
        p.label.toLowerCase().includes(normalizedQuery) ||
        p.sourceTitle.toLowerCase().includes(normalizedQuery) ||
        tagMatch
      );
    });

    return (
      <section className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-[#1D202A]">
          <div className="space-y-2">
            <button
              type="button"
              onClick={() => setSelectedBoard(null)}
              className="text-xs font-medium text-zinc-400 hover:text-zinc-100 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              {t('Torna alla Community', 'Back to Community')}
            </button>
            <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-zinc-100 tracking-tight">
              {selectedBoard.name}
            </h1>
            <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-400">
              <button
                type="button"
                onClick={() =>
                  void openCreatorProfile(selectedBoard.ownerId, selectedBoard.authorNickname)
                }
                className="text-[#FF8752] hover:text-[#FFA47B] font-semibold cursor-pointer"
              >
                @{selectedBoard.authorNickname || 'Creator'}
              </button>
              {selectedBoard.category && (
                <>
                  <span className="text-zinc-600" aria-hidden="true">·</span>
                  <span>{getCategoryLabel(selectedBoard.category, isEn)}</span>
                </>
              )}
              <span className="text-zinc-600" aria-hidden="true">·</span>
              <span className="font-mono-tabular">
                {selectedBoardPads.length} {selectedBoardPads.length === 1 ? 'pad' : t('pad', 'pads')}
              </span>
              <span className="text-zinc-600" aria-hidden="true">·</span>
              <span className="font-mono-tabular">
                {selectedBoard.likesCount ?? 0} {t('mi piace', (selectedBoard.likesCount ?? 0) === 1 ? 'like' : 'likes')}
              </span>
            </div>
            {selectedBoard.description && (
              <p className="text-sm text-zinc-400 max-w-2xl">{selectedBoard.description}</p>
            )}
            {selectedBoard.tags && selectedBoard.tags.length > 0 && (
              <div className="flex flex-wrap gap-2 text-xs text-zinc-500">
                {selectedBoard.tags.map((tg) => (
                  <span key={tg}>#{tg}</span>
                ))}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {userBoards.length > 1 && (
              <select
                aria-label={t('Board di destinazione per i suoni salvati', 'Destination board for saved sounds')}
                value={targetSaveBoardId}
                onChange={(e) => setTargetSaveBoardId(e.target.value)}
                className="h-10 px-3 rounded-lg bg-[#13161F] border border-[#242834] text-xs text-zinc-200 focus:outline-none focus:border-[#FF6B2C]"
              >
                {userBoards.map((b) => (
                  <option key={b.id} value={b.id}>
                    {t('Salva in:', 'Save to:')} {b.name}
                  </option>
                ))}
              </select>
            )}

            <button
              type="button"
              onClick={() => void handleToggleLike(selectedBoard)}
              disabled={likingBoardIds.has(selectedBoard.id)}
              className={`h-10 px-4 rounded-xl border text-xs font-semibold inline-flex items-center gap-2 cursor-pointer transition-colors ${
                isLiked
                  ? 'border-rose-500/45 bg-rose-500/15 text-rose-300'
                  : 'border-[#262B38] bg-[#13161F] text-zinc-200 hover:border-zinc-500'
              }`}
            >
              <Heart className={`w-4 h-4 ${isLiked ? 'fill-current' : ''}`} />
              <span>{isLiked ? t('Ti piace', 'Liked') : t('Mi piace', 'Like')}</span>
              <span className="font-mono-tabular">{selectedBoard.likesCount ?? 0}</span>
            </button>
          </div>
        </div>

        {loadingBoardPads ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="h-24 rounded-xl bg-[#13161F] border border-[#222734] animate-pulse" />
            ))}
          </div>
        ) : displayPads.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[#262B38] bg-[#10131B] px-6 py-12 text-center text-sm text-zinc-400">
            {t('Nessun pad pubblico trovato in questa soundboard.', 'No public pads found in this soundboard.')}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {displayPads.map((pad) => renderPadRowCard(pad))}
          </div>
        )}
      </section>
    );
  }

  const activeList =
    activeTab === 'trending'
      ? trendingPads
      : activeTab === 'top'
        ? topUsedPads
        : activeTab === 'following'
          ? followingPads
          : favoritePublicPads;

  return (
    <section className="space-y-6">
      {/* Community Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-5 border-b border-[#1D202A]">
        <div className="space-y-1">
          <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-zinc-100 tracking-tight">
            {t('Feed & Tendenze', 'Feed & Trending')}
          </h1>
          <p className="text-xs text-zinc-400 font-mono-tabular">
            {publicPads.length}{' '}
            {publicPads.length === 1
              ? t('suono pubblico', 'public sound')
              : t('suoni pubblici', 'public sounds')}
            <span className="mx-2 text-zinc-600" aria-hidden="true">·</span>
            {publicBoards.length} {publicBoards.length === 1 ? 'soundboard' : t('soundboard', 'soundboards')}
            {follows.length > 0 && (
              <>
                <span className="mx-2 text-zinc-600" aria-hidden="true">·</span>
                {follows.length} {t('seguiti', 'following')}
              </>
            )}
            {lastUpdatedAt && (
              <>
                <span className="mx-2 text-zinc-600" aria-hidden="true">·</span>
                <span className="font-sans">
                  {t('Aggiornato alle', 'Updated at')}{' '}
                  {lastUpdatedAt.toLocaleTimeString(isEn ? 'en-US' : 'it-IT', {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
              </>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {userBoards.length > 1 && (
            <select
              aria-label={t('Salva i suoni nella board', 'Save sounds to board')}
              value={targetSaveBoardId}
              onChange={(e) => setTargetSaveBoardId(e.target.value)}
              className="h-10 px-3 rounded-xl bg-[#13151B] border border-[#242834] text-xs text-zinc-200 focus:outline-none focus:border-[#FF6B2C]"
            >
              {userBoards.map((b) => (
                <option key={b.id} value={b.id}>
                  {t('Salva in:', 'Save to:')} {b.name}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            onClick={() => void loadFeed(true)}
            disabled={refreshing || loading}
            className="h-10 px-3.5 rounded-xl border border-[#262934] bg-[#13151B] hover:bg-[#191C24] text-xs font-medium text-zinc-200 inline-flex items-center gap-2 cursor-pointer transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-[#FF6B2C] ${refreshing ? 'animate-spin' : ''}`} />
            {t('Aggiorna', 'Refresh')}
          </button>

          <button
            type="button"
            onClick={onOpenBoardPublisher}
            className="h-10 px-4 rounded-xl bg-[#FF6B2C] hover:bg-[#FF7E47] text-zinc-950 text-xs font-bold inline-flex items-center gap-2 cursor-pointer transition-colors"
          >
            <Globe className="w-3.5 h-3.5" />
            {t('Pubblica una Soundboard', 'Publish a Soundboard')}
          </button>
        </div>
      </div>

      {/* Anonymous Nickname Callout or Public Profile Shortcut */}
      {!publicProfile ? (
        <div className="rounded-xl border border-[#2A2522] bg-[#151210] px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <UserCheck className="w-4 h-4 text-[#FF6B2C] shrink-0" />
            <p className="text-xs text-zinc-300">
              {t(
                'Vuoi pubblicare una tua soundboard e avere una pagina creator pubblica senza mostrare email Google? Scegli un nickname.',
                'Want to publish your soundboard and have a public creator page without showing your Google email? Pick a nickname.',
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={onRequestNickname}
            className="h-9 px-3.5 rounded-lg border border-[#FF6B2C]/45 bg-[#FF6B2C]/15 hover:bg-[#FF6B2C]/25 text-xs font-semibold text-[#FF996B] shrink-0 cursor-pointer transition-colors"
          >
            {t('Imposta Nickname', 'Set Nickname')}
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-zinc-400">
          <span>
            {t('Profilo pubblico attivo:', 'Active public profile:')}{' '}
            <button
              type="button"
              onClick={() =>
                currentUserUid && void openCreatorProfile(currentUserUid, publicProfile.nickname)
              }
              className="font-semibold text-zinc-100 hover:text-[#FF8752] cursor-pointer"
            >
              @{publicProfile.nickname}
            </button>
            {publicProfile.bio ? ` · ${publicProfile.bio}` : ''}
          </span>
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() =>
                currentUserUid && void openCreatorProfile(currentUserUid, publicProfile.nickname)
              }
              className="text-xs font-medium text-zinc-300 hover:text-white cursor-pointer shrink-0"
            >
              {t('Vedi pagina creator', 'View creator page')}
            </button>
            <button
              type="button"
              onClick={onRequestNickname}
              className="text-xs font-medium text-[#FF8752] hover:text-[#FFA47B] cursor-pointer shrink-0"
            >
              {t('Modifica nickname', 'Edit nickname')}
            </button>
          </div>
        </div>
      )}

      {error && (
        <div className="px-4 py-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs">
          {error}
        </div>
      )}

      {/* Segmented Tabs + Search + Category Filter Bar */}
      <div className="space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-[#101218] border border-[#222734] overflow-x-auto">
            <button
              type="button"
              onClick={() => setActiveTab('trending')}
              className={`h-9 px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
                activeTab === 'trending'
                  ? 'bg-[#FF6B2C] text-zinc-950'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              <TrendingUp className="w-3.5 h-3.5" />
              {t('In Tendenza', 'Trending')}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('top')}
              className={`h-9 px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
                activeTab === 'top'
                  ? 'bg-[#FF6B2C] text-zinc-950'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              <Flame className="w-3.5 h-3.5" />
              {t('Più Utilizzati', 'Most Used')}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('following')}
              className={`h-9 px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
                activeTab === 'following'
                  ? 'bg-[#FF6B2C] text-zinc-950'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              {t('Seguiti', 'Following')} ({followingPads.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('favorites')}
              className={`h-9 px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
                activeTab === 'favorites'
                  ? 'bg-[#FF6B2C] text-zinc-950'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              <Star className="w-3.5 h-3.5" />
              {t('Preferiti', 'Favorites')} ({favoritePublicPads.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('boards')}
              className={`h-9 px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
                activeTab === 'boards'
                  ? 'bg-[#FF6B2C] text-zinc-950'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              {t('Soundboard', 'Soundboards')} ({filteredBoards.length})
            </button>
          </div>

          <div className="relative w-full lg:w-72 shrink-0">
            <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t(
                'Cerca suono, #tag, board o @nickname...',
                'Search sound, #tag, board, or @nickname...',
              )}
              className="w-full h-10 pl-9 pr-3 rounded-lg bg-[#13161F] border border-[#222734] text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-[#FF6B2C]"
            />
          </div>
        </div>

        {renderCategoryStrip()}
      </div>

      {/* Followed Creators Quick Strip */}
      {activeTab === 'following' && follows.length > 0 && (
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          <span className="text-[11px] font-medium text-zinc-500 shrink-0 mr-1">
            {t('Creator seguiti:', 'Following:')}
          </span>
          {follows.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => void openCreatorProfile(f.creatorId, f.creatorNickname)}
              className="h-8 px-3 rounded-lg border border-[#262B38] bg-[#13161F] hover:border-[#FF6B2C]/50 text-xs font-medium text-[#FF996B] whitespace-nowrap shrink-0 cursor-pointer transition-colors"
            >
              @{f.creatorNickname || 'Creator'}
            </button>
          ))}
        </div>
      )}

      {/* Content Area */}
      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="h-24 rounded-xl bg-[#13161F] border border-[#222734] animate-pulse" />
          ))}
        </div>
      ) : activeTab === 'boards' ? (
        filteredBoards.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[#262B38] bg-[#10131B] px-6 py-14 text-center space-y-3">
            <p className="font-display text-base font-semibold text-zinc-200">
              {normalizedQuery || selectedCategory !== 'all'
                ? t('Nessuna soundboard pubblica trovata', 'No public soundboards found')
                : t('Nessuna soundboard pubblica ancora presente', 'No public soundboards yet')}
            </p>
            <p className="text-xs text-zinc-400 max-w-md mx-auto">
              {normalizedQuery || selectedCategory !== 'all'
                ? t(
                    'Prova a cambiare categoria o parola chiave.',
                    'Try changing the category or search term.',
                  )
                : t(
                    'Sii il primo a rendere pubblica una tua soundboard con un nickname!',
                    'Be the first to publish a soundboard with a nickname!',
                  )}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredBoards.map((board) => renderBoardCard(board))}
          </div>
        )
      ) : activeList.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[#262B38] bg-[#10131B] px-6 py-14 text-center space-y-3">
          <p className="font-display text-base font-semibold text-zinc-200">
            {activeTab === 'following'
              ? follows.length === 0
                ? t('Non stai ancora seguendo nessun creator', 'You are not following any creators yet')
                : t('Nessuna nuova clip dai creator seguiti', 'No clips from followed creators match your filters')
              : activeTab === 'favorites'
                ? t('Nessun suono nei preferiti', 'No favorite sounds yet')
                : normalizedQuery || selectedCategory !== 'all'
                  ? t('Nessun suono corrisponde ai filtri', 'No sounds match your filters')
                  : t('Nessun suono pubblico disponibile al momento', 'No public sounds available right now')}
          </p>
          <p className="text-xs text-zinc-400 max-w-md mx-auto">
            {activeTab === 'following'
              ? t(
                  'Clicca su qualsiasi @nickname nel feed per aprire il profilo del creator e premere Segui.',
                  'Click any @nickname in the feed to open a creator profile and click Follow.',
                )
              : activeTab === 'favorites'
                ? t(
                    'Premi la stellina accanto ai suoni che ti piacciono per ritrovarli subito qui su ogni dispositivo.',
                    'Click the star icon on sounds you love to find them here across all your devices.',
                  )
                : normalizedQuery || selectedCategory !== 'all'
                  ? t(
                      'Prova a cambiare categoria o parola chiave oppure esplora le board.',
                      'Try another category or keyword, or browse public boards.',
                    )
                  : t(
                      'Rendi pubblica una tua soundboard per inaugurare la classifica dei suoni più utilizzati!',
                      'Make one of your soundboards public to kick off the most-played sounds chart!',
                    )}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          {activeList.map((pad, idx) =>
            renderPadRowCard(pad, activeTab === 'trending' || activeTab === 'top' ? idx : undefined),
          )}
        </div>
      )}
    </section>
  );
}
