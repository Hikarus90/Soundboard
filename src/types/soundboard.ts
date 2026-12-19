export type PadColor =
  | 'amber'
  | 'coral'
  | 'emerald'
  | 'cyan'
  | 'indigo'
  | 'violet'
  | 'rose'
  | 'slate';

export type PadIcon =
  | 'volume'
  | 'zap'
  | 'bell'
  | 'mic'
  | 'music'
  | 'flame'
  | 'laugh'
  | 'clap'
  | 'star'
  | 'radio';

export type PlaybackMode = 'pause' | 'restart' | 'toggle' | 'overlap';

export type SoundCategory =
  | 'meme'
  | 'gaming'
  | 'voice'
  | 'sfx'
  | 'music'
  | 'reaction'
  | 'anime'
  | 'other';

export interface SoundCategoryOption {
  id: SoundCategory;
  labelIt: string;
  labelEn: string;
}

export const SOUND_CATEGORIES: SoundCategoryOption[] = [
  { id: 'meme', labelIt: 'Meme', labelEn: 'Meme' },
  { id: 'gaming', labelIt: 'Gaming', labelEn: 'Gaming' },
  { id: 'voice', labelIt: 'Voice-line', labelEn: 'Voice-line' },
  { id: 'sfx', labelIt: 'Effetti', labelEn: 'SFX' },
  { id: 'music', labelIt: 'Musica', labelEn: 'Music' },
  { id: 'reaction', labelIt: 'Reazioni', labelEn: 'Reactions' },
  { id: 'anime', labelIt: 'Anime & TV', labelEn: 'Anime & TV' },
  { id: 'other', labelIt: 'Altro', labelEn: 'Other' },
];

export const SOUND_CATEGORY_IDS: SoundCategory[] = SOUND_CATEGORIES.map((c) => c.id);

export function getCategoryLabel(cat: SoundCategory | undefined, isEn: boolean): string {
  const found = SOUND_CATEGORIES.find((c) => c.id === cat);
  if (!found) return isEn ? 'Other' : 'Altro';
  return isEn ? found.labelEn : found.labelIt;
}

export function normalizeTags(raw: string | string[] | undefined | null): string[] {
  if (!raw) return [];
  const items = Array.isArray(raw) ? raw : raw.split(/[,;\n]+/);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const clean = item
      .trim()
      .replace(/^#+/, '')
      .toLowerCase()
      .replace(/\s+/g, '-')
      .slice(0, VALIDATION_LIMITS.TAG_MAX_LEN);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= VALIDATION_LIMITS.MAX_TAGS) break;
  }
  return out;
}

export interface PublicProfile {
  uid: string;
  nickname: string;
  bio?: string;
  followersCount?: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface CreatorFollow {
  id: string;
  ownerId: string;
  creatorId: string;
  creatorNickname?: string;
  createdAt?: unknown;
}

export interface PadFavorite {
  id: string;
  ownerId: string;
  padId: string;
  createdAt?: unknown;
}

export interface Soundboard {
  id: string;
  ownerId: string;
  name: string;
  order: number;
  isPublic?: boolean;
  description?: string;
  authorNickname?: string;
  likesCount?: number;
  padCount?: number;
  category?: SoundCategory;
  tags?: string[];
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface SoundPad {
  id: string;
  ownerId: string;
  boardId: string;
  audioBlobId: string;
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
  playCount: number;
  isPublic?: boolean;
  authorNickname?: string;
  category?: SoundCategory;
  tags?: string[];
  lastPlayedAt?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface DiscordUserInfo {
  id: string;
  username: string;
  globalName?: string;
  avatarUrl?: string;
}

export interface DiscordGuildInfo {
  id: string;
  name: string;
  iconUrl?: string;
  canManageExpressions: boolean;
}

export interface DiscordStatusResponse {
  oauthConfigured: boolean;
  botConfigured: boolean;
  botInviteUrl: string | null;
  redirectUri: string;
  connected: boolean;
  user: DiscordUserInfo | null;
  guilds: DiscordGuildInfo[];
}

export type DeviceType = 'desktop' | 'mobile' | 'tablet';

export interface DeviceSession {
  id: string;
  ownerId: string;
  deviceId: string;
  deviceName: string;
  deviceType: DeviceType;
  browser: string;
  os: string;
  lastActiveAt?: unknown;
  createdAt?: unknown;
}

export interface YouTubeVideoInfo {
  videoId: string;
  title: string;
  author: string;
  durationSec: number;
  thumbnailUrl: string;
  hasAudioStream: boolean;
  botBlocked?: boolean;
}

export interface ExtractedAudioResult {
  videoId: string;
  title: string;
  mimeType: 'audio/mpeg';
  byteSize: number;
  startSec: number;
  endSec: number;
  durationSec: number;
  waveformPeaks: number[];
  audioBase64: string;
}

export interface PadColorStyle {
  id: PadColor;
  label: string;
  labelEn: string;
  swatchClass: string;
  topRailClass: string;
  surfaceClass: string;
  activeBorderClass: string;
  barActiveClass: string;
  barIdleClass: string;
  progressOverlayClass: string;
  iconAccentClass: string;
}

export const VALIDATION_LIMITS = {
  LABEL_MIN: 1,
  LABEL_MAX: 60,
  BOARD_NAME_MIN: 1,
  BOARD_NAME_MAX: 60,
  BOARD_DESC_MAX: 180,
  NICKNAME_MIN: 2,
  NICKNAME_MAX: 32,
  NICKNAME_REGEX: /^[a-zA-Z0-9_.\- ]+$/,
  BIO_MAX: 140,
  HOTKEY_MAX: 12,
  PAD_EMOJI_MAX: 16,
  PAD_IMAGE_DATA_URL_MAX: 65_000,
  PAD_IMAGE_DATA_URL_REGEX: /^data:image\/(webp|jpeg|png|gif);base64,[A-Za-z0-9+/=]+$/,
  SOURCE_TITLE_MAX: 200,
  MAX_TAGS: 5,
  TAG_MAX_LEN: 24,
  MAX_CLIP_DURATION_SEC: 45,
  MIN_CLIP_DURATION_SEC: 0.2,
  MAX_AUDIO_BYTES: 750_000,
} as const;

export const PAD_COLOR_STYLES: Record<PadColor, PadColorStyle> = {
  amber: {
    id: 'amber',
    label: 'Ambra',
    labelEn: 'Amber',
    swatchClass: 'bg-amber-500',
    topRailClass: 'bg-amber-500/80',
    surfaceClass: 'bg-[#13151B] hover:bg-[#191B23] border-[#262934] hover:border-amber-500/50',
    activeBorderClass: 'border-amber-400 ring-1 ring-amber-400/50 bg-[#1D1912]',
    barActiveClass: 'bg-amber-400',
    barIdleClass: 'bg-amber-500/35',
    progressOverlayClass: 'bg-amber-500/12',
    iconAccentClass: 'text-amber-400',
  },
  coral: {
    id: 'coral',
    label: 'Corallo',
    labelEn: 'Coral',
    swatchClass: 'bg-[#FF6B2C]',
    topRailClass: 'bg-[#FF6B2C]/85',
    surfaceClass: 'bg-[#13151B] hover:bg-[#191B23] border-[#262934] hover:border-[#FF6B2C]/55',
    activeBorderClass: 'border-[#FF6B2C] ring-1 ring-[#FF6B2C]/50 bg-[#1F1512]',
    barActiveClass: 'bg-[#FF7E47]',
    barIdleClass: 'bg-[#FF6B2C]/35',
    progressOverlayClass: 'bg-[#FF6B2C]/12',
    iconAccentClass: 'text-[#FF7E47]',
  },
  emerald: {
    id: 'emerald',
    label: 'Smeraldo',
    labelEn: 'Emerald',
    swatchClass: 'bg-emerald-500',
    topRailClass: 'bg-emerald-500/80',
    surfaceClass: 'bg-[#13151B] hover:bg-[#191B23] border-[#262934] hover:border-emerald-500/50',
    activeBorderClass: 'border-emerald-400 ring-1 ring-emerald-400/50 bg-[#111D19]',
    barActiveClass: 'bg-emerald-400',
    barIdleClass: 'bg-emerald-500/35',
    progressOverlayClass: 'bg-emerald-500/12',
    iconAccentClass: 'text-emerald-400',
  },
  cyan: {
    id: 'cyan',
    label: 'Ciano',
    labelEn: 'Cyan',
    swatchClass: 'bg-cyan-500',
    topRailClass: 'bg-cyan-500/80',
    surfaceClass: 'bg-[#13151B] hover:bg-[#191B23] border-[#262934] hover:border-cyan-500/50',
    activeBorderClass: 'border-cyan-400 ring-1 ring-cyan-400/50 bg-[#111B20]',
    barActiveClass: 'bg-cyan-400',
    barIdleClass: 'bg-cyan-500/35',
    progressOverlayClass: 'bg-cyan-500/12',
    iconAccentClass: 'text-cyan-400',
  },
  indigo: {
    id: 'indigo',
    label: 'Cobalto',
    labelEn: 'Cobalt',
    swatchClass: 'bg-indigo-500',
    topRailClass: 'bg-indigo-500/80',
    surfaceClass: 'bg-[#13151B] hover:bg-[#191B23] border-[#262934] hover:border-indigo-500/50',
    activeBorderClass: 'border-indigo-400 ring-1 ring-indigo-400/50 bg-[#141624]',
    barActiveClass: 'bg-indigo-400',
    barIdleClass: 'bg-indigo-500/35',
    progressOverlayClass: 'bg-indigo-500/12',
    iconAccentClass: 'text-indigo-400',
  },
  violet: {
    id: 'violet',
    label: 'Viola',
    labelEn: 'Violet',
    swatchClass: 'bg-violet-500',
    topRailClass: 'bg-violet-500/80',
    surfaceClass: 'bg-[#13151B] hover:bg-[#191B23] border-[#262934] hover:border-violet-500/50',
    activeBorderClass: 'border-violet-400 ring-1 ring-violet-400/50 bg-[#191424]',
    barActiveClass: 'bg-violet-400',
    barIdleClass: 'bg-violet-500/35',
    progressOverlayClass: 'bg-violet-500/12',
    iconAccentClass: 'text-violet-400',
  },
  rose: {
    id: 'rose',
    label: 'Rosa',
    labelEn: 'Rose',
    swatchClass: 'bg-rose-500',
    topRailClass: 'bg-rose-500/85',
    surfaceClass: 'bg-[#13151B] hover:bg-[#191B23] border-[#262934] hover:border-rose-500/50',
    activeBorderClass: 'border-rose-400 ring-1 ring-rose-400/50 bg-[#211319]',
    barActiveClass: 'bg-rose-400',
    barIdleClass: 'bg-rose-500/35',
    progressOverlayClass: 'bg-rose-500/12',
    iconAccentClass: 'text-rose-400',
  },
  slate: {
    id: 'slate',
    label: 'Grafite',
    labelEn: 'Graphite',
    swatchClass: 'bg-zinc-300',
    topRailClass: 'bg-zinc-400/75',
    surfaceClass: 'bg-[#13151B] hover:bg-[#191B23] border-[#262934] hover:border-zinc-400/50',
    activeBorderClass: 'border-zinc-300 ring-1 ring-zinc-300/40 bg-[#1C1F27]',
    barActiveClass: 'bg-zinc-100',
    barIdleClass: 'bg-zinc-500/40',
    progressOverlayClass: 'bg-zinc-400/10',
    iconAccentClass: 'text-zinc-200',
  },
};

export const PAD_ICONS_LIST: { id: PadIcon; label: string; labelEn: string }[] = [
  { id: 'volume', label: 'Audio', labelEn: 'Audio' },
  { id: 'zap', label: 'Impatto', labelEn: 'Impact' },
  { id: 'bell', label: 'Campana', labelEn: 'Bell' },
  { id: 'mic', label: 'Voce', labelEn: 'Voice' },
  { id: 'music', label: 'Musica', labelEn: 'Music' },
  { id: 'flame', label: 'Energia', labelEn: 'Energy' },
  { id: 'laugh', label: 'Risata', labelEn: 'Laugh' },
  { id: 'clap', label: 'Applauso', labelEn: 'Applause' },
  { id: 'star', label: 'Speciale', labelEn: 'Special' },
  { id: 'radio', label: 'Broadcast', labelEn: 'Broadcast' },
];
