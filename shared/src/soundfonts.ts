export type SoundFontTier = 'core' | 'flagship' | 'server-local' | 'user-custom';

export type SoundFontFormat = 'sf2' | 'sf3';

export type SoundFontAvailability = 'ready' | 'downloading' | 'remote' | 'error';

export type SoundFontPackProfile = 'lite' | 'core' | 'full';

export interface SoundFontDownloadProgress {
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
}

export interface SoundFontCatalogDefinition {
  id: string;
  name: string;
  fileName: string;
  format: SoundFontFormat;
  tier: 'core' | 'flagship';
  /** Built-in transitional/fallback base SoundFont (e.g. FFXIV native pack) */
  isBase?: boolean;
  /** Bundled directly inside the repository (no external download required) */
  bundled?: boolean;
  /** Uses native FFXIV program/key-zone mapping instead of GM drum/power-chord expansion */
  nativeFfxivMapping?: boolean;
  /** Expected file size in bytes (used before file exists on disk) */
  sizeBytes: number;
  /** Equivalent uncompressed SF2 size in MB for SF3 banks */
  uncompressedHintMB?: number;
  license: string;
  description: string;
  tags: readonly string[];
  recommended?: boolean;
  /** Ordered list of verified direct download URLs (primary + mirrors) */
  urls: readonly string[];
}

export interface SoundFontCatalogEntry {
  id: string;
  name: string;
  fileName: string;
  format: SoundFontFormat;
  tier: 'core' | 'flagship' | 'server-local';
  isBase?: boolean;
  bundled?: boolean;
  nativeFfxivMapping?: boolean;
  sizeBytes: number;
  actualSizeBytes?: number;
  uncompressedHintMB?: number;
  license: string;
  description: string;
  tags: string[];
  recommended?: boolean;
  url: string;
  availability: SoundFontAvailability;
  downloadProgress?: SoundFontDownloadProgress;
  errorMessage?: string;
}

export interface SoundFontCatalogResponse {
  defaultId: string;
  baseId: string;
  onDemandEnabled: boolean;
  items: SoundFontCatalogEntry[];
}

export interface SoundFontHealthSummary {
  readyCount: number;
  totalCatalog: number;
  defaultId: string;
  baseId: string;
  onDemandEnabled: boolean;
}

export const DEFAULT_SOUNDFONT_ID = 'musescore-general';
export const BASE_SOUNDFONT_ID = 'ffxiv-base';

export const CURATED_SOUNDFONTS: readonly SoundFontCatalogDefinition[] = [
  // ---------- Core Pack (~125 MB total, preloaded by default) ----------
  {
    id: 'musescore-general',
    name: 'MuseScore General',
    fileName: 'MuseScore_General.sf3',
    format: 'sf3',
    tier: 'core',
    sizeBytes: 39_898_000,
    uncompressedHintMB: 206,
    license: 'MIT',
    description:
      'MuseScore 官方旗艦音色庫（SF3 壓縮），鋼琴、弦樂、木管與銅管細膩自然，為預設推薦高品質音色。',
    tags: ['預設推薦', '管弦樂', '鋼琴', '古典'],
    recommended: true,
    urls: [
      'https://ftp.osuosl.org/pub/musescore/soundfont/MuseScore_General/MuseScore_General.sf3',
      'https://huggingface.co/MuScriptor/assets/resolve/main/MuseScore_General.sf3',
    ],
  },
  {
    id: 'generaluser-gs',
    name: 'GeneralUser GS v2.0',
    fileName: 'GeneralUser-GS.sf2',
    format: 'sf2',
    tier: 'core',
    sizeBytes: 32_320_000,
    license: 'GeneralUser GS v2.0',
    description:
      'S. Christian Collins 經典作品，全 28 種 FFXIV 樂器表現均衡，電吉他、弦樂與打擊樂動態極佳。',
    tags: ['均衡全能', '電吉他', '弦樂'],
    recommended: true,
    urls: [
      'https://raw.githubusercontent.com/mrbumpy409/GeneralUser-GS/main/GeneralUser-GS.sf2',
      'https://raw.githubusercontent.com/ROCKNIX/generaluser-gs/main/GeneralUser%20GS%20v1.471.sf2',
    ],
  },
  {
    id: 'fluidr3-gm',
    name: 'FluidR3 GM (SF3)',
    fileName: 'FluidR3Mono_GM.sf3',
    format: 'sf3',
    tier: 'core',
    sizeBytes: 23_710_000,
    uncompressedHintMB: 142,
    license: 'MIT',
    description: '經典 FluidR3 錄音室 GM 音色庫（SF3 壓縮版），鋼琴與銅管厚實、鼓組力道十足。',
    tags: ['錄音室', '銅管', '打擊樂'],
    urls: [
      'https://raw.githubusercontent.com/musescore/MuseScore/3.x/share/sound/FluidR3Mono_GM.sf3',
    ],
  },
  {
    id: 'chorium-reva',
    name: 'ChoriumRevA',
    fileName: 'ChoriumRevA.sf2',
    format: 'sf2',
    tier: 'core',
    sizeBytes: 28_930_000,
    license: 'Freeware',
    description: '明亮清澈且溫暖，豎琴、長笛與鋼琴極具日系 RPG／動漫合奏氛圍。',
    tags: ['日系 RPG', '動漫', '明亮溫暖'],
    urls: [
      'https://archive.org/download/free-soundfonts-sf2-2019-04/ChoriumRevA.SF2',
      'https://archive.org/download/soundfonts_201910/ChoriumRevA.SF2',
    ],
  },
  {
    id: 'ffxiv-base',
    name: 'FFXIV 原生音色 (基底)',
    fileName: 'FFXIV_Bard_Performance.sf3',
    format: 'sf3',
    tier: 'core',
    isBase: true,
    bundled: true,
    nativeFfxivMapping: true,
    sizeBytes: 3_420_452,
    uncompressedHintMB: 22,
    license: 'Square Enix / FFXIV Bard Performance',
    description:
      '內建 FFXIV 吟遊詩人全套 28 種原生採樣（含電吉他與打擊鍵區分層），僅 3.3 MB；下載其他音色期間自動作為過渡基底發聲，也可隨時手動選用。',
    tags: ['基底音色', 'FFXIV 原生', '秒載入'],
    urls: [],
  },

  // ---------- Flagship Pack (140-236 MB each, on-demand server download or SOUNDFONT_PACK=full) ----------
  {
    id: 'arachno',
    name: 'Arachno SoundFont 1.0',
    fileName: 'Arachno_SoundFont_Version_1.0.sf2',
    format: 'sf2',
    tier: 'flagship',
    sizeBytes: 155_410_000,
    license: 'Freeware',
    description: '發燒級 148 MB 立體聲採樣，樂器空間定位寬廣、細節豐富，適合大編制交響合奏。',
    tags: ['發燒級', '立體聲', '交響細節'],
    recommended: true,
    urls: [
      'https://archive.org/download/free-soundfonts-sf2-2019-04/Arachno_SoundFont_Version_1.0.sf2',
      'https://archive.org/download/musical-artifacts-artifact-9664/Arachno_SoundFont_Version_1.0.sf2',
    ],
  },
  {
    id: 'sgm-v201',
    name: 'SGM-V2.01 (旗艦巨無霸)',
    fileName: 'SGM-V2.01.sf2',
    format: 'sf2',
    tier: 'flagship',
    sizeBytes: 247_410_000,
    license: 'Freeware',
    description: '經典 236 MB 超大容量旗艦 GM 音色庫，鋼琴、吉他與交響弦樂飽滿厚重。',
    tags: ['旗艦大容量', '飽滿', '全能'],
    urls: [
      'https://archive.org/download/SGM-V2.01/SGM-V2.01.sf2',
      'https://archive.org/download/free-soundfonts-sf2-2019-04/SGM-V2.01.sf2',
    ],
  },
  {
    id: 'fluidr3-gm-hq',
    name: 'FluidR3 GM (無壓縮立體聲)',
    fileName: 'FluidR3_GM.sf2',
    format: 'sf2',
    tier: 'flagship',
    sizeBytes: 148_398_000,
    license: 'MIT',
    description: 'FluidR3 完整無壓縮立體聲原始版，保留最高取樣精度與立體聲場。',
    tags: ['無壓縮', '立體聲', '錄音室'],
    urls: [
      'https://github.com/pianobooster/fluid-soundfont/releases/download/v3.1/FluidR3_GM.sf2',
    ],
  },
] as const;

export const CURATED_SOUNDFONT_MAP: ReadonlyMap<string, SoundFontCatalogDefinition> = new Map(
  CURATED_SOUNDFONTS.map((sf) => [sf.id, sf])
);

export function getCuratedSoundFont(id: string): SoundFontCatalogDefinition | undefined {
  return CURATED_SOUNDFONT_MAP.get(id);
}

export function isNativeFfxivSoundFont(id: string | null | undefined): boolean {
  if (!id) return false;
  return Boolean(CURATED_SOUNDFONT_MAP.get(id)?.nativeFfxivMapping);
}

export function normalizeSavedSoundFontId(id: string | null | undefined): string | null {
  if (!id) return null;
  if (id === 'timgm6mb') return BASE_SOUNDFONT_ID;
  return id;
}

export function getSoundFontsForPack(pack: SoundFontPackProfile): readonly SoundFontCatalogDefinition[] {
  if (pack === 'lite') {
    return CURATED_SOUNDFONTS.filter((sf) => sf.id === 'musescore-general' || sf.id === BASE_SOUNDFONT_ID);
  }
  if (pack === 'full') {
    return CURATED_SOUNDFONTS;
  }
  return CURATED_SOUNDFONTS.filter((sf) => sf.tier === 'core');
}

export function formatSoundFontSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb >= 100) return `${Math.round(mb)} MB`;
  if (mb >= 10) return `${mb.toFixed(1)} MB`;
  return `${mb.toFixed(2)} MB`;
}
