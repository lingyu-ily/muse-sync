import {
  BASE_SOUNDFONT_ID,
  DEFAULT_SOUNDFONT_ID,
  DEFAULT_SUSTAIN_RELEASE_LEVEL,
  cc72ToFallbackReleaseMultiplier,
  expandInstrumentNotes,
  getInstrument,
  getSustainReleaseParams,
  isNativeFfxivSoundFont,
  normalizeSavedSoundFontId,
  normalizeSustainRelease,
  resolveInstrumentMidiTarget,
  type FfxivInstrumentId,
  type SoundFontCatalogEntry,
  type SoundFontCatalogResponse,
  type SustainReleaseInput,
  type SustainReleaseLevel,
} from '@muse-sync/shared';
import { WorkletSynthesizer } from 'spessasynth_lib';
import type { MIDIController } from 'spessasynth_core';
import { synthesizeChatSound, type ChatSoundPresetId } from './chatNotificationSound.js';
import { FallbackSynth } from './fallbackSynth.js';
import { EnsembleRecorder, type RecordingFormat } from './recorder.js';
import {
  deleteCustomSoundFont as removeStoredCustomSoundFont,
  listCustomSoundFontMeta,
  loadCatalogCache,
  loadCustomSoundFont,
  saveCatalogCache,
  saveCustomSoundFont,
  type CustomSoundFontMeta,
} from './soundfontStorage.js';

const SELECTED_SF_PREF_KEY = 'muse-sync-soundfont-id-v1';
const REVERB_LEVEL_PREF_KEY = 'muse-sync-reverb-level-v1';
const MASTER_VOLUME_PREF_KEY = 'muse-sync-master-volume-v1';
const DEFAULT_CHANNEL_REVERB_SEND = 40;

export const DEFAULT_MASTER_VOLUME = 0.85;
export const MAX_MASTER_VOLUME = 2.0;
export const MAX_MASTER_VOLUME_PERCENT = Math.round(MAX_MASTER_VOLUME * 100);

export type SoundFontEngineStatus = 'idle' | 'loading' | 'sf2' | 'fallback';

export type SoundFontSource = 'catalog' | 'server-local' | 'user-custom' | 'fallback' | 'none';

export interface SoundFontLoadProgress {
  phase: 'server-download' | 'fetching' | 'decoding';
  percent: number;
  loadedBytes?: number;
  totalBytes?: number;
}

export interface SoundFontInfo {
  status: SoundFontEngineStatus;
  activeId: string | null;
  name: string;
  isCustom: boolean;
  source: SoundFontSource;
  reverbLevel: number;
  /** Currently mounted SoundFont continuing playback while another bank is downloading/loading */
  activePlaybackId?: string | null;
  activePlaybackName?: string | null;
  progress?: SoundFontLoadProgress;
  error?: string;
}

interface MountedSoundBank {
  id: string;
  name: string;
  isCustom: boolean;
  source: SoundFontSource;
  nativeFfxiv: boolean;
}

export interface MemberMixerState {
  volume: number; // 0 to 1.25
  muted: boolean;
  solo: boolean;
}

interface MemberChannelBinding {
  midiChannel: number;
  instrument: FfxivInstrumentId;
  activeNoteExpansions: Map<number, number[]>; // incomingNote -> synth notes
  pendingNoteOffTimers: Map<number, number>; // incomingNote -> delayed release timer
  pedalDown: boolean;
}

interface AccompanimentChannelBinding {
  midiChannel: number;
  gmProgram: number;
  isDrum: boolean;
  fallbackInstrument: FfxivInstrumentId;
}

type StatusListener = (info: SoundFontInfo) => void;

function readSavedSoundFontId(): string | null {
  try {
    return normalizeSavedSoundFontId(localStorage.getItem(SELECTED_SF_PREF_KEY));
  } catch {
    return null;
  }
}

function writeSavedSoundFontId(id: string | null): void {
  try {
    if (id) {
      localStorage.setItem(SELECTED_SF_PREF_KEY, id);
    } else {
      localStorage.removeItem(SELECTED_SF_PREF_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

function readSavedReverbLevel(): number {
  try {
    const raw = localStorage.getItem(REVERB_LEVEL_PREF_KEY);
    if (raw === null) return 1.0;
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) {
      return Math.max(0, Math.min(2.0, parsed));
    }
  } catch {
    // ignore
  }
  return 1.0;
}

function writeSavedReverbLevel(level: number): void {
  try {
    localStorage.setItem(REVERB_LEVEL_PREF_KEY, String(level));
  } catch {
    // ignore
  }
}

function readSavedMasterVolume(): number {
  try {
    const raw = localStorage.getItem(MASTER_VOLUME_PREF_KEY);
    if (raw === null) return DEFAULT_MASTER_VOLUME;
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) {
      return Math.round(Math.max(0, Math.min(MAX_MASTER_VOLUME, parsed)) * 100) / 100;
    }
  } catch {
    // ignore
  }
  return DEFAULT_MASTER_VOLUME;
}

function writeSavedMasterVolume(vol: number): void {
  try {
    localStorage.setItem(MASTER_VOLUME_PREF_KEY, String(vol));
  } catch {
    // ignore
  }
}

function isValidRiffSoundFont(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 1024) return false;
  const view = new Uint8Array(buffer, 0, 12);
  return (
    view[0] === 0x52 && // R
    view[1] === 0x49 && // I
    view[2] === 0x46 && // F
    view[3] === 0x46 && // F
    view[8] === 0x73 && // s
    view[9] === 0x66 && // f
    view[10] === 0x62 && // b
    view[11] === 0x6b // k
  );
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export class MuseAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private synth: WorkletSynthesizer | null = null;
  private workletModuleLoaded = false;
  private mountedBank: MountedSoundBank | null = null;
  private fallback: FallbackSynth | null = null;
  private recorder: EnsembleRecorder | null = null;

  private masterVolume = readSavedMasterVolume();
  private reverbLevel = readSavedReverbLevel();
  private sfInfo: SoundFontInfo = {
    status: 'idle',
    activeId: null,
    name: '尚未啟動音訊',
    isCustom: false,
    source: 'none',
    reverbLevel: this.reverbLevel,
  };
  private readonly statusListeners = new Set<StatusListener>();

  // Member -> MIDI channel binding & mixer state
  private readonly bindings = new Map<string, MemberChannelBinding>();
  private readonly accompanimentBindings = new Map<string, AccompanimentChannelBinding>();
  private accompanimentVolume = 0.65;
  private accompanimentMuted = false;
  private readonly mixer = new Map<string, MemberMixerState>();
  private readonly memberSustainReleases = new Map<string, SustainReleaseLevel>();
  private readonly memberPedalStates = new Map<string, boolean>();
  private readonly activityLevels = new Map<string, number>();
  private usedChannels = new Set<number>();
  private totalAllocatedChannels = 16;

  // Dedicated private audition channel & timers
  private previewChannel: number | null = null;
  private previewTimers: number[] = [];
  private localPreviewSustainRelease: SustainReleaseLevel = DEFAULT_SUSTAIN_RELEASE_LEVEL;

  // Concurrency control for SoundFont switching
  private loadToken = 0;
  private activeAbortController: AbortController | null = null;
  private contextPromise: Promise<void> | null = null;
  private initialLoadPromise: Promise<void> | null = null;
  private lastChatNotifyAt = 0;

  onStatusChange(listener: StatusListener): () => void {
    this.statusListeners.add(listener);
    listener(this.sfInfo);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  getStatus(): SoundFontInfo {
    return this.sfInfo;
  }

  isAudioRunning(): boolean {
    return this.ctx?.state === 'running';
  }

  async resumeIfSuspended(): Promise<boolean> {
    if (!this.ctx) return false;
    const state = this.ctx.state as AudioContextState | 'interrupted';
    if (state === 'suspended' || state === 'interrupted') {
      try {
        await this.ctx.resume();
      } catch {
        return false;
      }
    }
    return this.ctx.state === 'running';
  }

  getReverbLevel(): number {
    return this.reverbLevel;
  }

  setReverbLevel(level: number, options?: { persistPreference?: boolean }): void {
    const clamped = Math.max(0, Math.min(2.0, Number.isFinite(level) ? level : 1.0));
    const rounded = Math.round(clamped * 100) / 100;
    this.reverbLevel = rounded;
    if (options?.persistPreference !== false) {
      writeSavedReverbLevel(rounded);
    }
    this.applyReverbToSynth();
    this.setStatus(this.sfInfo);
  }

  private applyReverbToSynth(): void {
    if (!this.synth) return;
    try {
      this.synth.setSystemParameter('effectsEnabled', this.reverbLevel > 0.01);
      this.synth.setSystemParameter('reverbGain', this.reverbLevel);
    } catch {
      // ignore if synthesizer not yet ready
    }
  }

  private isSynthPlayable(): boolean {
    return Boolean(this.synth && this.mountedBank);
  }

  private isNativeFfxivActive(): boolean {
    return Boolean(this.mountedBank?.nativeFfxiv);
  }

  private setStatus(next: Omit<SoundFontInfo, 'reverbLevel'>): void {
    const merged: SoundFontInfo = {
      ...next,
      activePlaybackId:
        next.status === 'loading' ? (this.mountedBank?.id ?? null) : (next.activeId ?? null),
      activePlaybackName:
        next.status === 'loading' ? (this.mountedBank?.name ?? null) : next.name,
      reverbLevel: this.reverbLevel,
    };
    this.sfInfo = merged;
    for (const l of this.statusListeners) l(merged);
  }

  private async ensureContextReady(): Promise<void> {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        try {
          await this.ctx.resume();
        } catch {
          // Will resume on next user gesture
        }
      }
      return;
    }
    if (this.contextPromise) {
      await this.contextPromise;
      return;
    }

    this.contextPromise = this.initializeContextInternal();
    try {
      await this.contextPromise;
    } finally {
      this.contextPromise = null;
    }
  }

  async ensureInitialized(): Promise<void> {
    await this.ensureContextReady();
    if (this.sfInfo.status !== 'idle') return;
    if (!this.initialLoadPromise) {
      this.initialLoadPromise = this.loadInitialSoundFont().finally(() => {
        this.initialLoadPromise = null;
      });
    }
    await this.initialLoadPromise;
  }

  private async initializeContextInternal(): Promise<void> {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx({ latencyHint: 'interactive' });
    this.ctx = ctx;

    const masterGain = ctx.createGain();
    masterGain.gain.value = this.masterVolume;

    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -4;
    compressor.knee.value = 10;
    compressor.ratio.value = 10;
    compressor.attack.value = 0.003;
    compressor.release.value = 0.12;

    masterGain.connect(compressor);
    compressor.connect(ctx.destination);

    this.masterGain = masterGain;
    this.compressor = compressor;
    this.fallback = new FallbackSynth(ctx, masterGain);
    this.recorder = new EnsembleRecorder(ctx, compressor);

    // Sync any sustain release levels configured before AudioContext creation
    for (const [memberId, level] of this.memberSustainReleases.entries()) {
      const inst = this.bindings.get(memberId)?.instrument ?? 'piano';
      this.fallback.setReleaseMultiplier(
        memberId,
        getSustainReleaseParams(level, inst).fallbackMultiplier
      );
    }
    this.fallback.setReleaseMultiplier(
      '__preview',
      getSustainReleaseParams(this.localPreviewSustainRelease, 'piano').fallbackMultiplier
    );

    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        // Will resume on first user gesture
      }
    }
  }

  private async ensureSynthInstance(): Promise<WorkletSynthesizer> {
    if (this.synth) return this.synth;
    if (!this.ctx || !this.masterGain) {
      throw new Error('音訊引擎尚未初始化');
    }
    if (!this.workletModuleLoaded) {
      await this.ctx.audioWorklet.addModule('/spessasynth_processor.min.js');
      this.workletModuleLoaded = true;
    }
    const synth = new WorkletSynthesizer(this.ctx);
    synth.connect(this.masterGain);
    // Ensure allocated channels exist if bindings were created while in fallback mode
    while (synth.midiChannels.length < this.totalAllocatedChannels) {
      try {
        synth.addNewChannel();
      } catch {
        break;
      }
    }
    this.synth = synth;
    return synth;
  }

  private beginLoadOperation(): { token: number; signal: AbortSignal } {
    this.activeAbortController?.abort();
    const controller = new AbortController();
    this.activeAbortController = controller;
    const token = ++this.loadToken;
    return { token, signal: controller.signal };
  }

  private isLoadCurrent(token: number): boolean {
    return this.loadToken === token;
  }

  private async applyBufferToSynth(buffer: ArrayBuffer, meta: MountedSoundBank): Promise<void> {
    if (!isValidRiffSoundFont(buffer)) {
      throw new Error('音色檔格式無效（須為有效的 SF2 或 SF3 檔案）');
    }

    const synth = await this.ensureSynthInstance();
    this.allNotesOff();
    this.allAccompanimentNotesOff();
    this.stopPreview();

    await synth.soundBankManager.addSoundBank(buffer.slice(0), 'main');
    await synth.isReady;
    this.mountedBank = meta;
    this.applyReverbToSynth();
    this.resyncAllBindings();
  }

  /**
   * Quickly mounts the bundled FFXIV base SoundFont into the synthesizer when no SoundBank
   * is mounted yet so the musician hears authentic FFXIV instruments immediately while a
   * larger SoundFont (e.g. MuseScore General or a flagship bank) downloads in the background.
   */
  private async tryMountBaseSoundFontIfIdle(
    catalog: SoundFontCatalogResponse | null,
    signal?: AbortSignal
  ): Promise<boolean> {
    if (this.mountedBank) return true;
    const baseId = catalog?.baseId || BASE_SOUNDFONT_ID;
    const baseEntry = catalog?.items.find((i) => i.id === baseId && i.availability === 'ready');
    if (!baseEntry) return false;

    try {
      const cached = await loadCatalogCache(baseEntry.id);
      if (signal?.aborted || this.mountedBank) return Boolean(this.mountedBank);

      let buffer: ArrayBuffer;
      if (cached && isValidRiffSoundFont(cached.data)) {
        buffer = cached.data;
      } else {
        const resp = await fetch(baseEntry.url, { signal });
        if (!resp.ok) return false;
        buffer = await resp.arrayBuffer();
        if (signal?.aborted || this.mountedBank) return Boolean(this.mountedBank);
        if (!isValidRiffSoundFont(buffer)) return false;
        void saveCatalogCache(baseEntry.id, baseEntry.name, baseEntry.fileName, buffer.slice(0));
      }

      await this.applyBufferToSynth(buffer, {
        id: baseEntry.id,
        name: baseEntry.name,
        isCustom: false,
        source: 'catalog',
        nativeFfxiv: Boolean(baseEntry.nativeFfxivMapping ?? isNativeFfxivSoundFont(baseEntry.id)),
      });
      return true;
    } catch {
      return false;
    }
  }

  async fetchServerCatalog(): Promise<SoundFontCatalogResponse | null> {
    try {
      const resp = await fetch('/api/soundfonts', { cache: 'no-store' });
      if (!resp.ok) return null;
      return (await resp.json()) as SoundFontCatalogResponse;
    } catch {
      return null;
    }
  }

  private async fetchArrayBufferWithProgress(
    url: string,
    fallbackTotalBytes: number,
    signal: AbortSignal,
    onProgress: (loadedBytes: number, totalBytes: number, percent: number) => void
  ): Promise<ArrayBuffer> {
    const resp = await fetch(url, { signal });
    if (!resp.ok) {
      throw new Error(`音色檔下載失敗 (HTTP ${resp.status})`);
    }

    const contentLength = Number(resp.headers.get('content-length') || 0);
    const totalBytes = contentLength > 0 ? contentLength : fallbackTotalBytes;

    if (!resp.body) {
      const buf = await resp.arrayBuffer();
      onProgress(buf.byteLength, buf.byteLength, 100);
      return buf;
    }

    const reader = resp.body.getReader();
    const chunks: Uint8Array[] = [];
    let loadedBytes = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        loadedBytes += value.byteLength;
        const denom = totalBytes > 0 ? totalBytes : loadedBytes;
        const percent = denom > 0 ? Math.min(99, Math.round((loadedBytes / denom) * 100)) : 0;
        onProgress(loadedBytes, totalBytes || loadedBytes, percent);
      }
    }

    const merged = new Uint8Array(loadedBytes);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    onProgress(loadedBytes, loadedBytes, 100);
    return merged.buffer;
  }

  private async loadInitialSoundFont(): Promise<void> {
    const savedId = readSavedSoundFontId();

    // 1. Try saved custom SoundFont first
    if (savedId && savedId.startsWith('custom-')) {
      const custom = await loadCustomSoundFont(savedId);
      if (custom && custom.data.byteLength > 1024) {
        try {
          await this.selectCustomSoundFont(savedId);
          return;
        } catch {
          // Fall through to server catalog
        }
      }
    }

    // 2. Check legacy migrated custom soundfont when no preference was saved yet
    if (!savedId) {
      const customList = await listCustomSoundFontMeta();
      const migrated = customList.find((c) => c.id === 'custom-migrated');
      if (migrated) {
        try {
          await this.selectCustomSoundFont(migrated.id);
          return;
        } catch {
          // Fall through
        }
      }
    }

    // 3. Query server SoundFont catalog
    const catalog = await this.fetchServerCatalog();
    if (catalog && catalog.items.length > 0) {
      const baseId = catalog.baseId || BASE_SOUNDFONT_ID;
      const baseEntry = catalog.items.find((i) => i.id === baseId && i.availability === 'ready');
      const savedEntry = savedId ? catalog.items.find((i) => i.id === savedId) : undefined;
      const defaultEntry =
        catalog.items.find((i) => i.id === catalog.defaultId) ??
        catalog.items.find((i) => i.id === DEFAULT_SOUNDFONT_ID) ??
        catalog.items.find((i) => i.availability === 'ready') ??
        catalog.items[0];

      // Build ordered candidate list: saved preference -> default -> other ready entries -> base
      const candidates: SoundFontCatalogEntry[] = [];
      const pushUnique = (entry?: SoundFontCatalogEntry) => {
        if (entry && !candidates.some((c) => c.id === entry.id)) {
          candidates.push(entry);
        }
      };

      if (savedEntry && (savedEntry.availability === 'ready' || catalog.onDemandEnabled)) {
        pushUnique(savedEntry);
      }
      pushUnique(defaultEntry);
      for (const item of catalog.items) {
        if (item.availability === 'ready' && item.id !== baseId) pushUnique(item);
      }
      pushUnique(baseEntry);

      // Cold-start transitional base layer: if the first target is not yet cached locally
      // and is not already the base SoundFont, mount the lightweight FFXIV base SF3 first
      // so the player gets immediate FFXIV audio while the default/target bank downloads.
      const primaryTarget = candidates[0];
      if (!this.mountedBank && primaryTarget && baseEntry && primaryTarget.id !== baseEntry.id) {
        const cachedTarget = await loadCatalogCache(primaryTarget.id);
        if (!cachedTarget || !isValidRiffSoundFont(cachedTarget.data)) {
          this.setStatus({
            status: 'loading',
            activeId: baseEntry.id,
            name: `正在準備 ${baseEntry.name}...`,
            isCustom: false,
            source: 'catalog',
            progress: { phase: 'fetching', percent: 0 },
          });
          await this.tryMountBaseSoundFontIfIdle(catalog);
        }
      }

      for (const candidate of candidates) {
        try {
          await this.selectServerSoundFont(candidate, {
            persistPreference: Boolean(savedEntry?.id === candidate.id),
            catalogHint: catalog,
          });
          return;
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') return;
          console.warn(`[MuseAudioEngine] 載入 ${candidate.name} 失敗，嘗試下一個備援音色:`, err);
        }
      }

      // If all non-base candidates failed but base is already mounted, settle cleanly on base
      if (this.mountedBank) {
        this.setStatus({
          status: 'sf2',
          activeId: this.mountedBank.id,
          name: this.mountedBank.name,
          isCustom: this.mountedBank.isCustom,
          source: this.mountedBank.source,
        });
        return;
      }
    }

    // 4. Backward-compatible fallback to legacy /soundfonts/default.sf2
    const { token, signal } = this.beginLoadOperation();
    this.setStatus({
      status: 'loading',
      activeId: null,
      name: '正在載入預設 SoundFont...',
      isCustom: false,
      source: 'catalog',
      progress: { phase: 'fetching', percent: 0 },
    });

    try {
      const buf = await this.fetchArrayBufferWithProgress('/soundfonts/default.sf2', 6_000_000, signal, (loaded, total, percent) => {
        if (!this.isLoadCurrent(token)) return;
        this.setStatus({
          status: 'loading',
          activeId: 'legacy-default',
          name: '預設 GM SoundFont',
          isCustom: false,
          source: 'server-local',
          progress: { phase: 'fetching', percent, loadedBytes: loaded, totalBytes: total },
        });
      });
      if (!this.isLoadCurrent(token)) return;

      this.setStatus({
        status: 'loading',
        activeId: 'legacy-default',
        name: '正在解碼 SoundFont...',
        isCustom: false,
        source: 'server-local',
        progress: { phase: 'decoding', percent: 100 },
      });
      await this.applyBufferToSynth(buf, {
        id: 'legacy-default',
        name: '預設 GM SoundFont',
        isCustom: false,
        source: 'server-local',
        nativeFfxiv: false,
      });
      if (!this.isLoadCurrent(token)) return;

      this.setStatus({
        status: 'sf2',
        activeId: 'legacy-default',
        name: '預設 GM SoundFont',
        isCustom: false,
        source: 'server-local',
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      console.warn('[MuseAudioEngine] SF2/SF3 載入失敗，切換為內建 Web Audio 備援合成器:', err);
      this.synth = null;
      this.mountedBank = null;
      this.setStatus({
        status: 'fallback',
        activeId: null,
        name: '內建 Web Audio 備援合成器',
        isCustom: false,
        source: 'fallback',
        error: err instanceof Error ? err.message : '無法載入 SoundFont',
      });
    }
  }

  async selectServerSoundFont(
    entry: SoundFontCatalogEntry,
    options?: { persistPreference?: boolean; catalogHint?: SoundFontCatalogResponse | null }
  ): Promise<void> {
    await this.ensureContextReady();
    const { token, signal } = this.beginLoadOperation();
    const source: SoundFontSource = entry.tier === 'server-local' ? 'server-local' : 'catalog';

    // If this exact SoundFont is already mounted in the synthesizer (e.g. user clicked
    // FFXIV Base while MuseScore General was still downloading in the background),
    // immediately abort the background download and settle on the mounted bank with zero interruption!
    if (this.mountedBank && this.mountedBank.id === entry.id && this.synth) {
      if (options?.persistPreference !== false) {
        writeSavedSoundFontId(entry.id);
      }
      this.setStatus({
        status: 'sf2',
        activeId: this.mountedBank.id,
        name: this.mountedBank.name,
        isCustom: false,
        source: this.mountedBank.source,
      });
      return;
    }

    try {
      // 1. Check browser IndexedDB cache first (instant switching!)
      const cached = await loadCatalogCache(entry.id);
      if (!this.isLoadCurrent(token)) return;

      let buffer: ArrayBuffer;

      if (cached && isValidRiffSoundFont(cached.data)) {
        this.setStatus({
          status: 'loading',
          activeId: entry.id,
          name: `正在從快取載入 ${entry.name}...`,
          isCustom: false,
          source,
          progress: { phase: 'decoding', percent: 100, loadedBytes: cached.size, totalBytes: cached.size },
        });
        buffer = cached.data;
      } else {
        // If nothing is mounted yet and target is not the base bank itself, preload the lightweight
        // FFXIV base SF3 first so the user has instant FFXIV playback during the download.
        if (!this.mountedBank && entry.id !== BASE_SOUNDFONT_ID) {
          const cat = options?.catalogHint ?? (await this.fetchServerCatalog());
          if (!this.isLoadCurrent(token)) return;
          await this.tryMountBaseSoundFontIfIdle(cat, signal);
          if (!this.isLoadCurrent(token)) return;
        }

        // 2. If server needs to download this flagship/remote bank first, trigger & poll progress
        let latestEntry = entry;
        if (latestEntry.availability !== 'ready') {
          this.setStatus({
            status: 'loading',
            activeId: entry.id,
            name: `伺服器正在準備 ${entry.name}...`,
            isCustom: false,
            source,
            progress: {
              phase: 'server-download',
              percent: latestEntry.downloadProgress?.percent ?? 0,
              loadedBytes: latestEntry.downloadProgress?.downloadedBytes ?? 0,
              totalBytes: latestEntry.downloadProgress?.totalBytes ?? entry.sizeBytes,
            },
          });

          const startResp = await fetch(`/api/soundfonts/${encodeURIComponent(entry.id)}/download`, {
            method: 'POST',
            signal,
          });
          if (!startResp.ok) {
            const payload = (await startResp.json().catch(() => ({}))) as { message?: string };
            throw new Error(payload.message || `伺服器無法下載 ${entry.name} (HTTP ${startResp.status})`);
          }
          const startData = (await startResp.json()) as {
            status: 'ready' | 'downloading';
            item: SoundFontCatalogEntry;
          };
          latestEntry = startData.item;

          // Poll until ready or error
          while (latestEntry.availability !== 'ready') {
            if (!this.isLoadCurrent(token)) return;
            if (latestEntry.availability === 'error') {
              throw new Error(latestEntry.errorMessage || `伺服器下載 ${entry.name} 失敗`);
            }
            this.setStatus({
              status: 'loading',
              activeId: entry.id,
              name: `伺服器下載中：${entry.name}`,
              isCustom: false,
              source,
              progress: {
                phase: 'server-download',
                percent: latestEntry.downloadProgress?.percent ?? 0,
                loadedBytes: latestEntry.downloadProgress?.downloadedBytes ?? 0,
                totalBytes: latestEntry.downloadProgress?.totalBytes ?? entry.sizeBytes,
              },
            });

            await sleep(500, signal);
            if (!this.isLoadCurrent(token)) return;

            const statusResp = await fetch(`/api/soundfonts/${encodeURIComponent(entry.id)}/status`, {
              cache: 'no-store',
              signal,
            });
            if (!statusResp.ok) {
              throw new Error(`無法取得伺服器下載狀態 (HTTP ${statusResp.status})`);
            }
            const statusData = (await statusResp.json()) as { item: SoundFontCatalogEntry };
            latestEntry = statusData.item;
          }
        }

        // 3. Stream-fetch from our server /soundfonts/<file>
        this.setStatus({
          status: 'loading',
          activeId: entry.id,
          name: `下載中：${entry.name}`,
          isCustom: false,
          source,
          progress: { phase: 'fetching', percent: 0, loadedBytes: 0, totalBytes: latestEntry.sizeBytes },
        });

        buffer = await this.fetchArrayBufferWithProgress(
          latestEntry.url,
          latestEntry.sizeBytes,
          signal,
          (loadedBytes, totalBytes, percent) => {
            if (!this.isLoadCurrent(token)) return;
            this.setStatus({
              status: 'loading',
              activeId: entry.id,
              name: `下載中：${entry.name}`,
              isCustom: false,
              source,
              progress: { phase: 'fetching', percent, loadedBytes, totalBytes },
            });
          }
        );
        if (!this.isLoadCurrent(token)) return;

        // Cache into IndexedDB (clone before transferring to Worklet)
        void saveCatalogCache(entry.id, entry.name, entry.fileName, buffer.slice(0));
      }

      // 4. Decode & register inside WorkletSynthesizer
      this.setStatus({
        status: 'loading',
        activeId: entry.id,
        name: `正在解碼 ${entry.name}...`,
        isCustom: false,
        source,
        progress: { phase: 'decoding', percent: 100, loadedBytes: buffer.byteLength, totalBytes: buffer.byteLength },
      });

      await this.applyBufferToSynth(buffer, {
        id: entry.id,
        name: entry.name,
        isCustom: false,
        source,
        nativeFfxiv: Boolean(entry.nativeFfxivMapping ?? isNativeFfxivSoundFont(entry.id)),
      });
      if (!this.isLoadCurrent(token)) return;

      if (options?.persistPreference !== false) {
        writeSavedSoundFontId(entry.id);
      }

      this.setStatus({
        status: 'sf2',
        activeId: entry.id,
        name: entry.name,
        isCustom: false,
        source,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      if (!this.isLoadCurrent(token)) return;

      const errMsg = err instanceof Error ? err.message : '切換 SoundFont 失敗';

      // Restore currently mounted SoundBank (either previous bank or pre-mounted FFXIV base)
      if (this.mountedBank) {
        this.setStatus({
          status: 'sf2',
          activeId: this.mountedBank.id,
          name: this.mountedBank.name,
          isCustom: this.mountedBank.isCustom,
          source: this.mountedBank.source,
          error: errMsg,
        });
      } else {
        this.setStatus({
          status: 'fallback',
          activeId: null,
          name: '內建 Web Audio 備援合成器',
          isCustom: false,
          source: 'fallback',
          error: errMsg,
        });
      }
      throw err;
    }
  }

  async syncToServerSoundFont(
    soundfontId: string,
    reverbLevel: number,
    options?: { persistPreference?: boolean }
  ): Promise<void> {
    const persist = options?.persistPreference ?? false;
    this.setReverbLevel(reverbLevel, { persistPreference: persist });

    // Already on the exact target SoundFont — avoid reloading / interrupting active notes
    if (this.sfInfo.status === 'sf2' && this.sfInfo.activeId === soundfontId) {
      return;
    }

    await this.ensureContextReady();
    const catalog = await this.fetchServerCatalog();
    const entry = catalog?.items.find((item) => item.id === soundfontId);
    if (!entry) {
      throw new Error('伺服器音色目錄中找不到房主指定的音色庫');
    }

    await this.selectServerSoundFont(entry, { persistPreference: persist });
  }

  async importCustomSoundFont(file: File): Promise<CustomSoundFontMeta> {
    await this.ensureContextReady();
    const buffer = await file.arrayBuffer();
    if (!isValidRiffSoundFont(buffer)) {
      throw new Error('檔案格式無效，請確認為有效的 .sf2 或 .sf3 SoundFont 檔案');
    }

    const meta = await saveCustomSoundFont(file.name, buffer.slice(0));
    await this.applyCustomBuffer(meta.id, meta.name, buffer);
    return meta;
  }

  async selectCustomSoundFont(customId: string): Promise<void> {
    await this.ensureContextReady();
    const stored = await loadCustomSoundFont(customId);
    if (!stored || !isValidRiffSoundFont(stored.data)) {
      throw new Error('找不到此自訂音色包或檔案已損毀');
    }
    await this.applyCustomBuffer(stored.id, stored.name, stored.data);
  }

  private async applyCustomBuffer(id: string, name: string, buffer: ArrayBuffer): Promise<void> {
    const { token } = this.beginLoadOperation();

    this.setStatus({
      status: 'loading',
      activeId: id,
      name: `正在套用 ${name}...`,
      isCustom: true,
      source: 'user-custom',
      progress: { phase: 'decoding', percent: 100, loadedBytes: buffer.byteLength, totalBytes: buffer.byteLength },
    });

    try {
      await this.applyBufferToSynth(buffer, {
        id,
        name,
        isCustom: true,
        source: 'user-custom',
        nativeFfxiv: false,
      });
      if (!this.isLoadCurrent(token)) return;
      writeSavedSoundFontId(id);
      this.setStatus({
        status: 'sf2',
        activeId: id,
        name,
        isCustom: true,
        source: 'user-custom',
      });
    } catch (err) {
      if (!this.isLoadCurrent(token)) return;
      const errMsg = err instanceof Error ? err.message : '套用自訂音色失敗';
      if (this.mountedBank) {
        this.setStatus({
          status: 'sf2',
          activeId: this.mountedBank.id,
          name: this.mountedBank.name,
          isCustom: this.mountedBank.isCustom,
          source: this.mountedBank.source,
          error: errMsg,
        });
      } else {
        this.setStatus({
          status: 'fallback',
          activeId: null,
          name: '內建 Web Audio 備援合成器',
          isCustom: false,
          source: 'fallback',
          error: errMsg,
        });
      }
      throw err;
    }
  }

  async deleteCustomSoundFont(customId: string): Promise<void> {
    await removeStoredCustomSoundFont(customId);
    if (this.sfInfo.activeId === customId) {
      writeSavedSoundFontId(null);
      await this.resetToDefaultSoundFont();
    }
  }

  async resetToDefaultSoundFont(): Promise<void> {
    writeSavedSoundFontId(null);
    await this.loadInitialSoundFont();
  }

  // ---------- Private Local Instrument Audition ----------

  stopPreview(): void {
    for (const timer of this.previewTimers) {
      window.clearTimeout(timer);
    }
    this.previewTimers = [];

    if (this.previewChannel !== null && this.synth) {
      try {
        this.synth.controllerChange(this.previewChannel, 64, 0);
        this.synth.controllerChange(this.previewChannel, 123, 0);
      } catch {
        // ignore
      }
    }
    this.fallback?.allNotesOff('__preview');
  }

  async previewInstrument(instrumentId: FfxivInstrumentId): Promise<void> {
    await this.ensureInitialized();
    this.stopPreview();

    const inst = getInstrument(instrumentId);

    if (this.previewChannel === null) {
      this.previewChannel = this.allocateMidiChannel();
    }
    const ch = this.previewChannel;

    const sustainParams = getSustainReleaseParams(this.localPreviewSustainRelease, instrumentId);
    const nativeFfxiv = this.isNativeFfxivActive();

    if (this.isSynthPlayable() && this.synth) {
      try {
        const midiCh = this.synth.midiChannels[ch];
        const target = resolveInstrumentMidiTarget(instrumentId, { nativeFfxiv });
        midiCh?.setDrums(target.isDrum);
        if (!target.isDrum) {
          this.synth.programChange(ch, target.program);
        }
        this.synth.controllerChange(ch, 91 as MIDIController, DEFAULT_CHANNEL_REVERB_SEND);
        this.synth.controllerChange(ch, 72 as MIDIController, sustainParams.cc72Value);
        midiCh?.setSystemParameter('isMuted', false);
        midiCh?.setSystemParameter('gain', 0.92);
      } catch {
        // ignore
      }
    } else if (this.fallback) {
      this.fallback.setChannelVolume('__preview', 0.92);
      this.fallback.setReleaseMultiplier('__preview', sustainParams.fallbackMultiplier);
    }

    // Build musical audition sequence tailored to the selected FFXIV instrument
    interface PreviewStep {
      delayMs: number;
      durationMs: number;
      note: number;
      velocity: number;
    }

    let steps: PreviewStep[];
    if (inst.isDrum && inst.drumNotes && inst.drumNotes.length > 0) {
      steps = nativeFfxiv
        ? [
            { delayMs: 0, durationMs: 160, note: 54, velocity: 108 },
            { delayMs: 180, durationMs: 160, note: 62, velocity: 98 },
            { delayMs: 360, durationMs: 160, note: 69, velocity: 96 },
            { delayMs: 540, durationMs: 220, note: 75, velocity: 102 },
          ]
        : inst.drumNotes.map((_n, idx) => ({
            delayMs: idx * 170,
            durationMs: 140,
            note: 60 + idx,
            velocity: idx === 0 ? 108 : 94,
          }));
    } else if (inst.isPowerChord) {
      steps = [
        { delayMs: 0, durationMs: 260, note: 52, velocity: 105 }, // E3
        { delayMs: 280, durationMs: 260, note: 55, velocity: 102 }, // G3
        { delayMs: 560, durationMs: 260, note: 57, velocity: 108 }, // A3
        { delayMs: 840, durationMs: 420, note: 52, velocity: 104 }, // E3
      ];
    } else if (inst.id === 'double_bass' || inst.id === 'tuba') {
      steps = [
        { delayMs: 0, durationMs: 320, note: 36, velocity: 98 }, // C2
        { delayMs: 260, durationMs: 320, note: 43, velocity: 96 }, // G2
        { delayMs: 520, durationMs: 480, note: 48, velocity: 102 }, // C3
      ];
    } else if (inst.id === 'cello' || inst.id === 'trombone' || inst.id === 'timpani') {
      steps = [
        { delayMs: 0, durationMs: 300, note: 48, velocity: 96 }, // C3
        { delayMs: 240, durationMs: 300, note: 52, velocity: 94 }, // E3
        { delayMs: 480, durationMs: 300, note: 55, velocity: 98 }, // G3
        { delayMs: 720, durationMs: 460, note: 60, velocity: 104 }, // C4
      ];
    } else if (inst.category === 'winds' || inst.category === 'brass' || inst.category === 'strings_bowed') {
      steps = [
        { delayMs: 0, durationMs: 280, note: 60, velocity: 90 }, // C4
        { delayMs: 230, durationMs: 280, note: 64, velocity: 94 }, // E4
        { delayMs: 460, durationMs: 280, note: 67, velocity: 98 }, // G4
        { delayMs: 690, durationMs: 520, note: 72, velocity: 102 }, // C5
      ];
    } else {
      // Piano, Harp, Lute, Fiddle, Clean/Overdriven/Muted/Special Guitars
      steps = [
        { delayMs: 0, durationMs: 420, note: 60, velocity: 92 }, // C4
        { delayMs: 140, durationMs: 420, note: 64, velocity: 94 }, // E4
        { delayMs: 280, durationMs: 420, note: 67, velocity: 96 }, // G4
        { delayMs: 420, durationMs: 420, note: 71, velocity: 98 }, // B4
        { delayMs: 560, durationMs: 640, note: 72, velocity: 104 }, // C5
      ];
    }

    for (const step of steps) {
      const expanded = expandInstrumentNotes(instrumentId, step.note, { nativeFfxiv });

      const onTimer = window.setTimeout(() => {
        if (this.isSynthPlayable() && this.synth) {
          for (const n of expanded) {
            this.synth.noteOn(ch, n, step.velocity);
          }
        } else if (this.fallback) {
          for (const n of expanded) {
            this.fallback.noteOn('__preview', instrumentId, n, step.velocity);
          }
        }
      }, step.delayMs);

      const offTimer = window.setTimeout(() => {
        if (this.isSynthPlayable() && this.synth) {
          for (const n of expanded) {
            this.synth.noteOff(ch, n);
          }
        } else if (this.fallback) {
          for (const n of expanded) {
            this.fallback.noteOff('__preview', n);
          }
        }
      }, step.delayMs + step.durationMs + Math.min(sustainParams.holdDelayMs, 1400));

      this.previewTimers.push(onTimer, offTimer);
    }
  }

  /**
   * Plays a brief single-note private audition locally (never broadcast to room members).
   * Used by KeybindingModal so musicians can hear the pitch while configuring or testing keys.
   */
  async previewSingleNote(
    instrumentId: FfxivInstrumentId,
    midiNote: number,
    durationMs = 260,
    velocity = 92
  ): Promise<void> {
    const clampedNote = Math.max(0, Math.min(127, Math.round(midiNote)));
    await this.ensureInitialized();

    if (this.previewChannel === null) {
      this.previewChannel = this.allocateMidiChannel();
    }
    const ch = this.previewChannel;

    const sustainParams = getSustainReleaseParams(this.localPreviewSustainRelease, instrumentId);
    const nativeFfxiv = this.isNativeFfxivActive();

    if (this.isSynthPlayable() && this.synth) {
      try {
        const midiCh = this.synth.midiChannels[ch];
        const target = resolveInstrumentMidiTarget(instrumentId, { nativeFfxiv });
        midiCh?.setDrums(target.isDrum);
        if (!target.isDrum) {
          this.synth.programChange(ch, target.program);
        }
        this.synth.controllerChange(ch, 91 as MIDIController, DEFAULT_CHANNEL_REVERB_SEND);
        this.synth.controllerChange(ch, 72 as MIDIController, sustainParams.cc72Value);
        midiCh?.setSystemParameter('isMuted', false);
        midiCh?.setSystemParameter('gain', 0.85);
      } catch {
        // ignore
      }
    } else if (this.fallback) {
      this.fallback.setChannelVolume('__preview', 0.85);
      this.fallback.setReleaseMultiplier('__preview', sustainParams.fallbackMultiplier);
    }

    const expanded = expandInstrumentNotes(instrumentId, clampedNote, { nativeFfxiv });
    if (this.isSynthPlayable() && this.synth) {
      for (const n of expanded) {
        this.synth.noteOn(ch, n, velocity);
      }
    } else if (this.fallback) {
      for (const n of expanded) {
        this.fallback.noteOn('__preview', instrumentId, n, velocity);
      }
    }

    const offTimer = window.setTimeout(() => {
      if (this.isSynthPlayable() && this.synth) {
        for (const n of expanded) {
          this.synth.noteOff(ch, n);
        }
      } else if (this.fallback) {
        for (const n of expanded) {
          this.fallback.noteOff('__preview', n);
        }
      }
    }, Math.max(80, durationMs) + sustainParams.holdDelayMs);

    this.previewTimers.push(offTimer);
  }

  // ---------- Channel Allocation & Mixer ----------

  private allocateMidiChannel(): number {
    // Prefer non-9 channels first so standard GM melody channels never clash with default drum ch 9
    for (let ch = 0; ch < this.totalAllocatedChannels; ch++) {
      if (ch === 9) continue;
      if (!this.usedChannels.has(ch)) {
        this.usedChannels.add(ch);
        return ch;
      }
    }
    if (!this.usedChannels.has(9)) {
      this.usedChannels.add(9);
      return 9;
    }
    // Expand beyond 16 channels if room has > 16 distinct bindings
    const newCh = this.totalAllocatedChannels;
    this.totalAllocatedChannels++;
    if (this.synth) {
      try {
        this.synth.addNewChannel();
      } catch {
        // ignore if unsupported
      }
    }
    this.usedChannels.add(newCh);
    return newCh;
  }

  private ensureBinding(memberId: string, instrument: FfxivInstrumentId): MemberChannelBinding {
    let binding = this.bindings.get(memberId);
    if (!binding) {
      const midiChannel = this.allocateMidiChannel();
      binding = {
        midiChannel,
        instrument,
        activeNoteExpansions: new Map(),
        pendingNoteOffTimers: new Map(),
        pedalDown: this.memberPedalStates.get(memberId) ?? false,
      };
      this.bindings.set(memberId, binding);
      this.applyInstrumentToChannel(binding);
      this.applySustainReleaseToBinding(memberId, binding);
      if (binding.pedalDown && this.synth) {
        try {
          this.synth.controllerChange(binding.midiChannel, 64 as MIDIController, 127);
        } catch {
          // ignore
        }
      }
      this.applyMixerToMember(memberId);
    } else if (binding.instrument !== instrument) {
      this.allNotesOff(memberId);
      binding.instrument = instrument;
      this.applyInstrumentToChannel(binding);
      this.applySustainReleaseToBinding(memberId, binding);
    }
    return binding;
  }

  private applySustainReleaseToBinding(memberId: string, binding: MemberChannelBinding): void {
    const level = this.memberSustainReleases.get(memberId) ?? DEFAULT_SUSTAIN_RELEASE_LEVEL;
    const params = getSustainReleaseParams(level, binding.instrument);
    if (this.synth) {
      try {
        this.synth.controllerChange(binding.midiChannel, 72 as MIDIController, params.cc72Value);
      } catch {
        // ignore
      }
    }
    if (this.fallback) {
      this.fallback.setReleaseMultiplier(memberId, params.fallbackMultiplier);
    }
  }

  setMemberSustainRelease(memberId: string, value: SustainReleaseInput): void {
    const level = normalizeSustainRelease(value);
    this.memberSustainReleases.set(memberId, level);
    const binding = this.bindings.get(memberId);
    if (binding) {
      this.applySustainReleaseToBinding(memberId, binding);
    } else if (this.fallback) {
      this.fallback.setReleaseMultiplier(
        memberId,
        getSustainReleaseParams(level, 'piano').fallbackMultiplier
      );
    }
  }

  setLocalPreviewSustainRelease(value: SustainReleaseInput): void {
    const level = normalizeSustainRelease(value);
    this.localPreviewSustainRelease = level;
    const params = getSustainReleaseParams(level, 'piano');
    if (this.previewChannel !== null && this.synth) {
      try {
        this.synth.controllerChange(this.previewChannel, 72 as MIDIController, params.cc72Value);
      } catch {
        // ignore
      }
    }
    if (this.fallback) {
      this.fallback.setReleaseMultiplier('__preview', params.fallbackMultiplier);
    }
  }

  private sendImmediateNoteOff(
    memberId: string,
    binding: MemberChannelBinding,
    midiNote: number
  ): void {
    const pendingTimer = binding.pendingNoteOffTimers.get(midiNote);
    if (pendingTimer !== undefined) {
      window.clearTimeout(pendingTimer);
      binding.pendingNoteOffTimers.delete(midiNote);
    }

    const expanded = binding.activeNoteExpansions.get(midiNote) ?? [midiNote];
    binding.activeNoteExpansions.delete(midiNote);

    if (this.isSynthPlayable() && this.synth) {
      for (const n of expanded) {
        this.synth.noteOff(binding.midiChannel, n);
      }
    } else if (this.fallback) {
      for (const n of expanded) {
        this.fallback.noteOff(memberId, n);
      }
    }
  }

  private clearPendingNoteOffTimers(
    memberId: string,
    binding: MemberChannelBinding,
    flushToSynth: boolean
  ): void {
    if (binding.pendingNoteOffTimers.size === 0) return;
    const pendingNotes = Array.from(binding.pendingNoteOffTimers.keys());
    for (const note of pendingNotes) {
      const timerId = binding.pendingNoteOffTimers.get(note);
      if (timerId !== undefined) {
        window.clearTimeout(timerId);
      }
      binding.pendingNoteOffTimers.delete(note);
      if (flushToSynth) {
        this.sendImmediateNoteOff(memberId, binding, note);
      }
    }
  }

  private applyInstrumentToChannel(binding: MemberChannelBinding): void {
    if (!this.synth) return;
    const target = resolveInstrumentMidiTarget(binding.instrument, {
      nativeFfxiv: this.isNativeFfxivActive(),
    });
    try {
      this.synth.midiChannels[binding.midiChannel]?.setDrums(target.isDrum);
      if (!target.isDrum) {
        this.synth.programChange(binding.midiChannel, target.program);
      }
      this.synth.controllerChange(
        binding.midiChannel,
        91 as MIDIController,
        DEFAULT_CHANNEL_REVERB_SEND
      );
    } catch (err) {
      console.warn('[MuseAudioEngine] programChange error:', err);
    }
  }

  private resyncAllBindings(): void {
    for (const [memberId, binding] of this.bindings.entries()) {
      this.applyInstrumentToChannel(binding);
      this.applySustainReleaseToBinding(memberId, binding);
      this.applyMixerToMember(memberId);
    }
    for (const [trackKey, acc] of this.accompanimentBindings.entries()) {
      this.applyAccompanimentChannel(trackKey, acc);
    }
  }

  removeMember(memberId: string): void {
    this.allNotesOff(memberId);
    const binding = this.bindings.get(memberId);
    if (binding) {
      this.usedChannels.delete(binding.midiChannel);
      this.bindings.delete(memberId);
    }
    this.mixer.delete(memberId);
    this.memberSustainReleases.delete(memberId);
    this.memberPedalStates.delete(memberId);
    this.activityLevels.delete(memberId);
    this.fallback?.removeChannel(memberId);
  }

  getMasterVolume(): number {
    return this.masterVolume;
  }

  setMasterVolume(vol: number): void {
    const clamped = Math.max(
      0,
      Math.min(MAX_MASTER_VOLUME, Number.isFinite(vol) ? vol : DEFAULT_MASTER_VOLUME)
    );
    const rounded = Math.round(clamped * 100) / 100;
    this.masterVolume = rounded;
    writeSavedMasterVolume(rounded);
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.masterVolume, this.ctx.currentTime, 0.015);
    }
  }

  setMemberMixer(memberId: string, patch: Partial<MemberMixerState>): void {
    const prev = this.mixer.get(memberId) ?? { volume: 1, muted: false, solo: false };
    this.mixer.set(memberId, { ...prev, ...patch });
    // Recompute all members because Solo affects everyone
    for (const id of new Set([...this.bindings.keys(), ...this.mixer.keys()])) {
      this.applyMixerToMember(id);
    }
  }

  getMemberMixer(memberId: string): MemberMixerState {
    return this.mixer.get(memberId) ?? { volume: 1, muted: false, solo: false };
  }

  private computeEffectiveVolume(memberId: string): number {
    const state = this.mixer.get(memberId) ?? { volume: 1, muted: false, solo: false };
    let anySolo = false;
    for (const s of this.mixer.values()) {
      if (s.solo) {
        anySolo = true;
        break;
      }
    }
    if (state.muted) return 0;
    if (anySolo && !state.solo) return 0;
    return Math.max(0, Math.min(1.25, state.volume));
  }

  private applyMixerToMember(memberId: string): void {
    const eff = this.computeEffectiveVolume(memberId);
    const binding = this.bindings.get(memberId);
    if (this.synth && binding) {
      const ch = this.synth.midiChannels[binding.midiChannel];
      try {
        ch?.setSystemParameter('isMuted', eff === 0);
        ch?.setSystemParameter('gain', eff);
      } catch {
        // ignore
      }
    }
    if (this.fallback) {
      this.fallback.setChannelVolume(memberId, eff);
    }
  }

  noteOn(memberId: string, instrument: FfxivInstrumentId, midiNote: number, velocity: number): void {
    if (!this.ctx) {
      void this.ensureInitialized();
      return;
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }

    const binding = this.ensureBinding(memberId, instrument);
    // Cancel any lingering delayed-release timer for the same key so rapid retriggers stay crisp
    if (binding.pendingNoteOffTimers.has(midiNote)) {
      this.sendImmediateNoteOff(memberId, binding, midiNote);
    }
    const expanded = expandInstrumentNotes(instrument, midiNote, {
      nativeFfxiv: this.isNativeFfxivActive(),
    });

    // Track expanded notes for clean noteOff
    binding.activeNoteExpansions.set(midiNote, expanded);

    // Bump live visual activity level
    const currentLevel = this.activityLevels.get(memberId) ?? 0;
    this.activityLevels.set(memberId, Math.max(currentLevel, Math.min(1, velocity / 127)));

    if (this.isSynthPlayable() && this.synth) {
      for (const n of expanded) {
        this.synth.noteOn(binding.midiChannel, n, velocity);
      }
    } else if (this.fallback) {
      for (const n of expanded) {
        this.fallback.noteOn(memberId, instrument, n, velocity);
      }
    }
  }

  noteOff(memberId: string, midiNote: number): void {
    const binding = this.bindings.get(memberId);
    if (!binding) return;

    const existingTimer = binding.pendingNoteOffTimers.get(midiNote);
    if (existingTimer !== undefined) {
      window.clearTimeout(existingTimer);
      binding.pendingNoteOffTimers.delete(midiNote);
    }

    const level = this.memberSustainReleases.get(memberId) ?? DEFAULT_SUSTAIN_RELEASE_LEVEL;
    const params = getSustainReleaseParams(level, binding.instrument);

    // While sustain pedal (CC64) is held, pass noteOff immediately so releasing the pedal stops cleanly
    if (binding.pedalDown || params.holdDelayMs <= 0) {
      this.sendImmediateNoteOff(memberId, binding, midiNote);
      return;
    }

    const timer = window.setTimeout(() => {
      binding.pendingNoteOffTimers.delete(midiNote);
      this.sendImmediateNoteOff(memberId, binding, midiNote);
    }, params.holdDelayMs);
    binding.pendingNoteOffTimers.set(midiNote, timer);
  }

  controlChange(memberId: string, controller: number, value: number): void {
    const binding = this.bindings.get(memberId);
    if (controller === 64) {
      const nextPedalDown = value >= 64;
      this.memberPedalStates.set(memberId, nextPedalDown);
      if (binding) {
        binding.pedalDown = nextPedalDown;
        if (!nextPedalDown) {
          // Lifting the sustain pedal clears any lingering delayed tails so chord changes stay clean
          this.clearPendingNoteOffTimers(memberId, binding, true);
        }
      }
    }
    if (this.isSynthPlayable() && this.synth && binding) {
      this.synth.controllerChange(binding.midiChannel, controller as MIDIController, value);
    }
    if (this.fallback) {
      if (controller === 64) {
        this.fallback.setSustain(memberId, value >= 64);
      } else if (controller === 72) {
        this.fallback.setReleaseMultiplier(memberId, cc72ToFallbackReleaseMultiplier(value));
      }
    }
  }

  pitchBend(memberId: string, normalized: number): void {
    const clamped = Math.max(-1, Math.min(1, normalized));
    const binding = this.bindings.get(memberId);
    if (this.isSynthPlayable() && this.synth && binding) {
      const val14 = Math.max(0, Math.min(16383, Math.round((clamped + 1) * 8191.5)));
      try {
        this.synth.pitchWheel(binding.midiChannel, val14);
      } catch {
        // ignore
      }
    }
    if (this.fallback) {
      this.fallback.setPitchBend(memberId, clamped);
    }
  }

  allNotesOff(memberId?: string): void {
    if (memberId) {
      this.memberPedalStates.set(memberId, false);
      const binding = this.bindings.get(memberId);
      if (binding) {
        this.clearPendingNoteOffTimers(memberId, binding, false);
        binding.pedalDown = false;
        binding.activeNoteExpansions.clear();
        if (this.synth) {
          try {
            this.synth.controllerChange(binding.midiChannel, 64, 0);
            this.synth.controllerChange(binding.midiChannel, 123, 0);
          } catch {
            // ignore
          }
        }
      }
      this.fallback?.allNotesOff(memberId);
      return;
    }

    this.memberPedalStates.clear();
    for (const [id, b] of this.bindings.entries()) {
      this.clearPendingNoteOffTimers(id, b, false);
      b.pedalDown = false;
      b.activeNoteExpansions.clear();
    }
    if (this.synth) {
      try {
        this.synth.stopAll(true);
      } catch {
        // ignore
      }
    }
    this.fallback?.allNotesOff();
  }

  /**
   * Plays a crisp metronome or count-in click directly to speakers (excluded from master recording).
   */
  playClick(accent: boolean, volume = 0.5): void {
    if (!this.ctx) return;
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const env = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(accent ? 1320 : 880, now);
    osc.frequency.exponentialRampToValueAtTime(accent ? 660 : 440, now + 0.035);

    env.gain.setValueAtTime(Math.max(0.05, Math.min(0.8, volume)), now);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.05);

    osc.connect(env);
    env.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.06);
  }

  /**
   * Plays a chat notification chime directly to speakers (excluded from master recording).
   * Uses ensureContextReady() so it does NOT trigger heavy SoundFont downloads.
   */
  async playChatNotification(
    preset: ChatSoundPresetId,
    volume: number,
    options?: { isPreview?: boolean }
  ): Promise<void> {
    if (volume <= 0.001) return;

    const nowMs = performance.now();
    if (!options?.isPreview && nowMs - this.lastChatNotifyAt < 250) {
      return;
    }

    await this.ensureContextReady();
    if (!this.ctx || this.ctx.state !== 'running') {
      // Do not queue stale notifications if browser autoplay policy still suspends AudioContext
      return;
    }

    if (!options?.isPreview) {
      this.lastChatNotifyAt = nowMs;
    }
    synthesizeChatSound(this.ctx, preset, volume);
  }

  /**
   * Decays and returns live visual activity level (0..1) per member.
   */
  sampleActivityLevels(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [id, level] of this.activityLevels.entries()) {
      const next = level * 0.86;
      if (next < 0.01) {
        this.activityLevels.delete(id);
      } else {
        this.activityLevels.set(id, next);
        out[id] = next;
      }
    }
    return out;
  }

  // ---------- Isolated Local Score Accompaniment Channels ----------

  private ensureAccompanimentBinding(
    trackKey: string,
    gmProgram: number,
    isDrum: boolean,
    fallbackInstrument: FfxivInstrumentId
  ): AccompanimentChannelBinding {
    let binding = this.accompanimentBindings.get(trackKey);
    if (!binding) {
      const midiChannel = this.allocateMidiChannel();
      binding = { midiChannel, gmProgram, isDrum, fallbackInstrument };
      this.accompanimentBindings.set(trackKey, binding);
      this.applyAccompanimentChannel(trackKey, binding);
    } else if (
      binding.gmProgram !== gmProgram ||
      binding.isDrum !== isDrum ||
      binding.fallbackInstrument !== fallbackInstrument
    ) {
      // Release any ringing notes before switching program/drum mode on this channel
      if (this.synth) {
        try {
          this.synth.controllerChange(binding.midiChannel, 64, 0);
          this.synth.controllerChange(binding.midiChannel, 123, 0);
        } catch {
          // ignore
        }
      }
      this.fallback?.allNotesOff(`__acc_${trackKey}`);
      binding.gmProgram = gmProgram;
      binding.isDrum = isDrum;
      binding.fallbackInstrument = fallbackInstrument;
      this.applyAccompanimentChannel(trackKey, binding);
    }
    return binding;
  }

  private applyAccompanimentChannel(trackKey: string, binding: AccompanimentChannelBinding): void {
    const eff = this.accompanimentMuted ? 0 : this.accompanimentVolume;
    if (this.synth) {
      const ch = this.synth.midiChannels[binding.midiChannel];
      try {
        ch?.setDrums(binding.isDrum);
        if (!binding.isDrum) {
          this.synth.programChange(binding.midiChannel, Math.max(0, Math.min(127, binding.gmProgram)));
        }
        this.synth.controllerChange(
          binding.midiChannel,
          91 as MIDIController,
          DEFAULT_CHANNEL_REVERB_SEND
        );
        ch?.setSystemParameter('isMuted', eff === 0);
        ch?.setSystemParameter('gain', eff);
      } catch {
        // ignore
      }
    }
    if (this.fallback) {
      this.fallback.setChannelVolume(`__acc_${trackKey}`, eff);
    }
  }

  setAccompanimentVolume(vol: number): void {
    this.accompanimentVolume = Math.max(0, Math.min(1.25, vol));
    for (const [trackKey, binding] of this.accompanimentBindings.entries()) {
      this.applyAccompanimentChannel(trackKey, binding);
    }
  }

  setAccompanimentMuted(muted: boolean): void {
    this.accompanimentMuted = muted;
    for (const [trackKey, binding] of this.accompanimentBindings.entries()) {
      this.applyAccompanimentChannel(trackKey, binding);
    }
    if (muted) {
      this.allAccompanimentNotesOff();
    }
  }

  noteOnAccompaniment(
    trackKey: string,
    gmProgram: number,
    isDrum: boolean,
    fallbackInstrument: FfxivInstrumentId,
    midiNote: number,
    velocity: number
  ): void {
    if (this.accompanimentMuted || this.accompanimentVolume <= 0.001) return;
    if (!this.ctx) {
      void this.ensureInitialized();
      return;
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    const binding = this.ensureAccompanimentBinding(trackKey, gmProgram, isDrum, fallbackInstrument);
    const note = Math.max(0, Math.min(127, Math.round(midiNote)));
    const vel = Math.max(1, Math.min(127, Math.round(velocity)));

    if (this.isSynthPlayable() && this.synth) {
      this.synth.noteOn(binding.midiChannel, note, vel);
    } else if (this.fallback) {
      this.fallback.noteOn(`__acc_${trackKey}`, fallbackInstrument, note, vel);
    }
  }

  noteOffAccompaniment(trackKey: string, midiNote: number): void {
    const binding = this.accompanimentBindings.get(trackKey);
    if (!binding) return;
    const note = Math.max(0, Math.min(127, Math.round(midiNote)));
    if (this.isSynthPlayable() && this.synth) {
      this.synth.noteOff(binding.midiChannel, note);
    } else if (this.fallback) {
      this.fallback.noteOff(`__acc_${trackKey}`, note);
    }
  }

  allAccompanimentNotesOff(): void {
    for (const [trackKey, binding] of this.accompanimentBindings.entries()) {
      if (this.synth) {
        try {
          this.synth.controllerChange(binding.midiChannel, 64, 0);
          this.synth.controllerChange(binding.midiChannel, 123, 0);
        } catch {
          // ignore
        }
      }
      this.fallback?.allNotesOff(`__acc_${trackKey}`);
    }
  }

  // ---------- Recording ----------

  async startRecording(format: RecordingFormat): Promise<void> {
    await this.ensureInitialized();
    this.recorder?.start(format);
  }

  async stopRecording(): Promise<{ blob: Blob; ext: RecordingFormat } | null> {
    if (!this.recorder) return null;
    return this.recorder.stop();
  }

  isRecording(): boolean {
    return this.recorder?.isRecording() ?? false;
  }
}

export const audioEngine = new MuseAudioEngine();
