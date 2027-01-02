import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import {
  formatSoundFontSize,
  getInstrument,
  type FfxivInstrumentId,
  type RoomSoundFontState,
  type SoundFontCatalogEntry,
  type SoundFontCatalogResponse,
} from '@muse-sync/shared';
import {
  AlertCircle,
  Check,
  CloudDownload,
  Crown,
  Database,
  FileAudio,
  HardDrive,
  Loader2,
  Lock,
  Music,
  Radio,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Trash2,
  Unlock,
  Upload,
  Volume2,
  Waves,
  X,
} from 'lucide-react';
import { audioEngine, type SoundFontInfo } from '../audio/audioEngine.js';
import {
  clearAllCatalogCache,
  deleteCatalogCache,
  getSoundFontStorageSummary,
  type SoundFontStorageSummary,
} from '../audio/soundfontStorage.js';
import { AnimatePresence, m } from 'motion/react';
import { AnimatedModal } from './motion/AnimatedModal.js';
import { TabIndicator } from './motion/TabIndicator.js';
import { bannerVariants, tabPanelVariants } from '../motion/presets.js';

interface SoundFontModalProps {
  open: boolean;
  onClose: () => void;
  sfInfo: SoundFontInfo;
  currentInstrument: FfxivInstrumentId;
  onAudioUnlocked: () => void;
  isHost?: boolean;
  roomSoundFont?: RoomSoundFontState | null;
  syncingToHost?: boolean;
  onForceSyncAll?: () => Promise<void> | void;
  onToggleForceLock?: (locked: boolean) => Promise<void> | void;
  onSyncToHost?: () => Promise<void> | void;
}

const REVERB_PRESETS: readonly { label: string; value: number }[] = [
  { label: '乾聲', value: 0 },
  { label: '室內', value: 0.6 },
  { label: '音樂廳', value: 1.0 },
  { label: '大教堂', value: 1.6 },
];

export function SoundFontModal({
  open,
  onClose,
  sfInfo,
  currentInstrument,
  onAudioUnlocked,
  isHost = false,
  roomSoundFont = null,
  syncingToHost = false,
  onForceSyncAll,
  onToggleForceLock,
  onSyncToHost,
}: SoundFontModalProps) {
  const [tab, setTab] = useState<'catalog' | 'custom'>('catalog');
  const [catalog, setCatalog] = useState<SoundFontCatalogResponse | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [storage, setStorage] = useState<SoundFontStorageSummary>({
    cachedCatalog: [],
    customBanks: [],
    catalogCacheBytes: 0,
    customBanksBytes: 0,
    totalBytes: 0,
  });
  const [reverbLevel, setReverbLevel] = useState<number>(() => sfInfo.reverbLevel);
  const [actionError, setActionError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [auditioning, setAuditioning] = useState(false);
  const [pushingSync, setPushingSync] = useState(false);
  const [justPushed, setJustPushed] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const auditionTimerRef = useRef<number | null>(null);
  const pushFeedbackTimerRef = useRef<number | null>(null);

  const currentInst = getInstrument(currentInstrument);

  const isLockedByHost = Boolean(!isHost && roomSoundFont?.forceSyncLocked);
  const hostHasSyncableSf = Boolean(
    roomSoundFont?.soundfontId &&
      (roomSoundFont.source === 'catalog' || roomSoundFont.source === 'server-local')
  );
  const isHostUsingCustom = roomSoundFont?.source === 'user-custom';
  const selfHasSyncableSf =
    sfInfo.status === 'sf2' &&
    Boolean(sfInfo.activeId) &&
    (sfInfo.source === 'catalog' || sfInfo.source === 'server-local');
  const canHostTriggerSync = selfHasSyncableSf || sfInfo.status === 'idle';
  const isSyncedWithHost = Boolean(
    hostHasSyncableSf &&
      sfInfo.status === 'sf2' &&
      sfInfo.activeId === roomSoundFont?.soundfontId &&
      Math.abs(sfInfo.reverbLevel - (roomSoundFont?.reverbLevel ?? 1)) < 0.02
  );

  const refreshData = useCallback(async () => {
    setCatalogLoading(true);
    try {
      const [cat, summary] = await Promise.all([
        audioEngine.fetchServerCatalog(),
        getSoundFontStorageSummary(),
      ]);
      if (cat) setCatalog(cat);
      setStorage(summary);
    } finally {
      setCatalogLoading(false);
    }
  }, []);

  useEffect(() => {
    setReverbLevel(sfInfo.reverbLevel);
  }, [sfInfo.reverbLevel]);

  useEffect(() => {
    if (!open) return;
    setActionError(null);
    setReverbLevel(sfInfo.reverbLevel);
    void refreshData();
  }, [open, refreshData, sfInfo.reverbLevel]);

  // Refresh cache/catalog state whenever a SoundFont finishes switching
  useEffect(() => {
    if (!open) return;
    if (sfInfo.status === 'sf2') {
      void refreshData();
    }
  }, [open, sfInfo.status, sfInfo.activeId, refreshData]);

  // Close on Escape
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    return () => {
      if (auditionTimerRef.current !== null) {
        window.clearTimeout(auditionTimerRef.current);
      }
      if (pushFeedbackTimerRef.current !== null) {
        window.clearTimeout(pushFeedbackTimerRef.current);
      }
    };
  }, []);

  const cachedIdSet = useMemo(
    () => new Set(storage.cachedCatalog.map((c) => c.id)),
    [storage.cachedCatalog]
  );

  const groupedCatalog = useMemo(() => {
    const items = catalog?.items ?? [];
    return {
      core: items.filter((i) => i.tier === 'core'),
      flagship: items.filter((i) => i.tier === 'flagship'),
      local: items.filter((i) => i.tier === 'server-local'),
    };
  }, [catalog]);

  const handleSelectCatalog = async (entry: SoundFontCatalogEntry) => {
    if (isLockedByHost) return;
    setActionError(null);
    try {
      await audioEngine.selectServerSoundFont(entry);
      onAudioUnlocked();
      await refreshData();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '切換 SoundFont 失敗');
    }
  };

  const handleSelectCustom = async (id: string) => {
    if (isLockedByHost) return;
    setActionError(null);
    try {
      await audioEngine.selectCustomSoundFont(id);
      onAudioUnlocked();
      await refreshData();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '載入自訂 SoundFont 失敗');
    }
  };

  const handleImportFiles = async (fileList: FileList | File[]) => {
    if (isLockedByHost) {
      setActionError('房主目前已開啟「強制跟隨房主音色」模式，解除後才能匯入並套用自訂音色');
      return;
    }
    const files = Array.from(fileList).filter((f) => /\.(sf2|sf3)$/i.test(f.name));
    if (files.length === 0) {
      setActionError('請選擇副檔名為 .sf2 或 .sf3 的 SoundFont 檔案');
      return;
    }
    setActionError(null);
    setUploading(true);
    try {
      for (const file of files) {
        await audioEngine.importCustomSoundFont(file);
      }
      onAudioUnlocked();
      await refreshData();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '匯入自訂音色檔失敗');
    } finally {
      setUploading(false);
    }
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      void handleImportFiles(e.target.files);
    }
    e.target.value = '';
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      void handleImportFiles(e.dataTransfer.files);
    }
  };

  const handleDeleteCustom = async (id: string) => {
    setActionError(null);
    try {
      await audioEngine.deleteCustomSoundFont(id);
      await refreshData();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '刪除自訂音色失敗');
    }
  };

  const handleDeleteCatalogCache = async (id: string) => {
    await deleteCatalogCache(id);
    await refreshData();
  };

  const handleClearAllCache = async () => {
    await clearAllCatalogCache();
    await refreshData();
  };

  const handleResetDefault = async () => {
    if (isLockedByHost) return;
    setActionError(null);
    try {
      await audioEngine.resetToDefaultSoundFont();
      onAudioUnlocked();
      await refreshData();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '還原預設音色失敗');
    }
  };

  const handleForceSyncClick = async () => {
    if (!onForceSyncAll) return;
    setActionError(null);
    setPushingSync(true);
    try {
      await onForceSyncAll();
      setJustPushed(true);
      if (pushFeedbackTimerRef.current !== null) {
        window.clearTimeout(pushFeedbackTimerRef.current);
      }
      pushFeedbackTimerRef.current = window.setTimeout(() => {
        setJustPushed(false);
      }, 2200);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '強制同步全房失敗');
    } finally {
      setPushingSync(false);
    }
  };

  const handleToggleLockClick = async () => {
    if (!onToggleForceLock || !roomSoundFont) return;
    setActionError(null);
    setPushingSync(true);
    try {
      await onToggleForceLock(!roomSoundFont.forceSyncLocked);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '切換強制跟隨模式失敗');
    } finally {
      setPushingSync(false);
    }
  };

  const handleSyncToHostClick = async () => {
    if (!onSyncToHost) return;
    setActionError(null);
    try {
      await onSyncToHost();
      await refreshData();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '同步房主音色失敗');
    }
  };

  const handlePreview = async () => {
    setActionError(null);
    setAuditioning(true);
    try {
      await audioEngine.previewInstrument(currentInstrument);
      onAudioUnlocked();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '試聽失敗');
    }
    if (auditionTimerRef.current !== null) {
      window.clearTimeout(auditionTimerRef.current);
    }
    auditionTimerRef.current = window.setTimeout(() => {
      setAuditioning(false);
    }, 1250);
  };

  const handleReverbChange = (next: number) => {
    if (isLockedByHost) return;
    const clamped = Math.max(0, Math.min(2.0, Math.round(next * 100) / 100));
    setReverbLevel(clamped);
    audioEngine.setReverbLevel(clamped);
  };

  const formatProgressText = (info: SoundFontInfo): string => {
    if (!info.progress) return '處理中...';
    const { phase, percent, loadedBytes, totalBytes } = info.progress;
    if (phase === 'decoding') return '正在解碼音色庫至音訊引擎...';
    const label = phase === 'server-download' ? '伺服器從鏡像下載中' : '傳輸至瀏覽器';
    if (loadedBytes && totalBytes && totalBytes > 0) {
      return `${label} ${percent}% (${formatSoundFontSize(loadedBytes)} / ${formatSoundFontSize(totalBytes)})`;
    }
    return `${label} ${percent}%`;
  };

  const renderCatalogCard = (entry: SoundFontCatalogEntry) => {
    const isActive = sfInfo.status === 'sf2' && sfInfo.activeId === entry.id;
    const isLoadingThis = sfInfo.status === 'loading' && sfInfo.activeId === entry.id;
    const isPlayingAsTransition =
      sfInfo.status === 'loading' && sfInfo.activePlaybackId === entry.id && !isLoadingThis;
    const isCached = cachedIdSet.has(entry.id);
    const cannotDownload =
      !isCached && entry.availability === 'remote' && catalog?.onDemandEnabled === false;

    const progressPercent = isLoadingThis
      ? sfInfo.progress?.percent ?? 0
      : entry.availability === 'downloading'
        ? entry.downloadProgress?.percent ?? 0
        : null;

    return (
      <div
        key={entry.id}
        className={`flex flex-col justify-between rounded-lg border p-3.5 transition-colors duration-150 ${
          isActive
            ? 'border-eorzea-gold bg-eorzea-gold/10 shadow-[0_0_16px_rgba(205,169,92,0.12)]'
            : isLoadingThis
              ? 'border-eorzea-aether/70 bg-eorzea-aether/5'
              : isPlayingAsTransition
                ? 'border-emerald-400/55 bg-emerald-500/5'
                : entry.isBase
                  ? 'border-eorzea-goldDim/60 bg-eorzea-bg/75 hover:border-eorzea-gold'
                  : 'border-eorzea-border bg-eorzea-bg/65 hover:border-eorzea-goldDim/70'
        }`}
      >
        <div>
          {/* Title & status row */}
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <h4 className="truncate text-sm font-semibold text-eorzea-ivory">{entry.name}</h4>
                {entry.isBase && (
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-eorzea-goldBright">
                    <Sparkles className="h-3 w-3 shrink-0" />
                    內建基底
                  </span>
                )}
                {entry.recommended && !entry.isBase && (
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-eorzea-goldBright">
                    <Sparkles className="h-3 w-3 shrink-0" />
                    推薦
                  </span>
                )}
                {isActive && (
                  <span className="inline-flex items-center gap-0.5 text-xs font-semibold text-emerald-300">
                    <Check className="h-3 w-3 shrink-0" />
                    使用中
                  </span>
                )}
                {isPlayingAsTransition && (
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-300">
                    暫時發聲中
                  </span>
                )}
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-eorzea-muted">{entry.description}</p>
            </div>
          </div>

          {/* Plain typographic feature summary */}
          {entry.tags.length > 0 && (
            <p className="mt-2 text-[11px] font-medium text-eorzea-ivory/75">
              {entry.tags.join(' · ')}
            </p>
          )}
        </div>

        {/* Metadata & Actions */}
        <div className="mt-3 space-y-2 border-t border-eorzea-border/60 pt-2.5">
          <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-eorzea-muted">
            <span className="tabular-nums">
              <strong className="font-semibold uppercase text-eorzea-ivory/90">{entry.format}</strong>
              {' · '}
              {formatSoundFontSize(entry.actualSizeBytes ?? entry.sizeBytes)}
              {entry.uncompressedHintMB ? ` (約 ${entry.uncompressedHintMB} MB 採樣)` : ''}
            </span>
            <span className="text-[11px] opacity-80">{entry.license}</span>
          </div>

          {progressPercent !== null && (
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px] text-eorzea-aether">
                <span className="truncate">
                  {isLoadingThis ? formatProgressText(sfInfo) : `伺服器下載中 ${progressPercent}%`}
                </span>
                <span className="tabular-nums font-semibold">{progressPercent}%</span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-eorzea-surface">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-eorzea-gold to-eorzea-aether transition-[width] duration-200"
                  style={{ width: `${Math.max(4, progressPercent)}%` }}
                />
              </div>
            </div>
          )}

          <div className="flex items-center justify-between gap-2">
            {/* Availability status */}
            <div className="flex items-center gap-1 text-[11px]">
              {isCached ? (
                <span className="inline-flex items-center gap-1 text-emerald-300">
                  <Database className="h-3 w-3" />
                  瀏覽器已快取（秒切）
                </span>
              ) : entry.availability === 'ready' ? (
                <span className="inline-flex items-center gap-1 text-eorzea-aether">
                  <HardDrive className="h-3 w-3" />
                  {entry.bundled ? '內建隨附就緒' : '伺服器就緒'}
                </span>
              ) : cannotDownload ? (
                <span className="inline-flex items-center gap-1 text-amber-300/80">
                  <AlertCircle className="h-3 w-3" />
                  未開放按需下載
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-eorzea-muted">
                  <CloudDownload className="h-3 w-3" />
                  按需下載並快取
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              {isCached && (
                <button
                  type="button"
                  title="清除此音色庫的瀏覽器快取"
                  onClick={() => void handleDeleteCatalogCache(entry.id)}
                  className="rounded border border-eorzea-border/70 p-1 text-eorzea-muted transition-colors hover:border-red-500/50 hover:text-red-300"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}

              <button
                type="button"
                disabled={isActive || isLoadingThis || cannotDownload || isLockedByHost}
                title={
                  isLockedByHost
                    ? '房主已開啟強制跟隨房主音色模式'
                    : isPlayingAsTransition
                      ? '中止背景下載並改以此音色為目前使用音色'
                      : undefined
                }
                onClick={() => void handleSelectCatalog(entry)}
                className={`flex items-center gap-1 rounded px-2.5 py-1 text-xs font-semibold transition-colors duration-150 ${
                  isActive
                    ? 'cursor-default border border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                    : isLoadingThis
                      ? 'cursor-wait border border-eorzea-aether/40 bg-eorzea-aether/15 text-eorzea-aether'
                      : cannotDownload || isLockedByHost
                        ? 'cursor-not-allowed border border-eorzea-border bg-eorzea-surface text-eorzea-muted opacity-50'
                        : 'bg-eorzea-gold text-eorzea-bg hover:bg-eorzea-goldBright'
                }`}
              >
                {isLoadingThis ? (
                  <>
                    <Loader2 className="h-3 w-3 animate-spin" />
                    載入中
                  </>
                ) : isActive ? (
                  '使用中'
                ) : isLockedByHost ? (
                  <>
                    <Lock className="h-3 w-3" />
                    已鎖定
                  </>
                ) : isPlayingAsTransition ? (
                  '固定使用此音色'
                ) : isCached || entry.availability === 'ready' ? (
                  '套用音色'
                ) : (
                  '下載並套用'
                )}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  };

  return (
    <AnimatedModal
      open={open}
      onBackdropClick={onClose}
      backdropClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-3 backdrop-blur-sm sm:p-6"
      ariaLabelledBy="soundfont-modal-title"
      panelClassName="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-eorzea-gold/40 bg-eorzea-surface text-eorzea-ivory shadow-2xl"
    >
      {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-eorzea-border bg-eorzea-bg/70 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <FileAudio className="h-5 w-5 text-eorzea-goldBright" />
            <div>
              <h2 id="soundfont-modal-title" className="font-display text-base font-bold text-eorzea-goldBright">
                高品質 SoundFont 音色庫管理
              </h2>
              <p className="text-[11px] text-eorzea-muted">
                支援原生 SF2 / SF3 高品質採樣、瀏覽器快取秒切、本地私密試聽與空間殘響調整
              </p>
            </div>
          </div>

          <button
            type="button"
            aria-label="關閉音色庫管理視窗"
            onClick={onClose}
            className="rounded-lg p-1.5 text-eorzea-muted transition-colors hover:bg-eorzea-elevated hover:text-eorzea-ivory"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Active Status, Private Audition & Reverb Bar */}
        <div className="grid grid-cols-1 gap-3 border-b border-eorzea-border bg-eorzea-bg/40 px-5 py-3 md:grid-cols-2">
          {/* Active SoundFont & Audition */}
          <div className="flex flex-col justify-between gap-2 rounded-lg border border-eorzea-border/80 bg-eorzea-surface/70 p-3">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[10px] font-medium uppercase tracking-wider text-eorzea-muted">
                  目前啟用音色引擎
                </div>
                <div className="mt-0.5 flex items-center gap-1.5">
                  <span
                    className={`h-2 w-2 shrink-0 rounded-full ${
                      sfInfo.status === 'sf2'
                        ? 'bg-emerald-400'
                        : sfInfo.status === 'loading'
                          ? 'animate-pulse bg-eorzea-aether'
                          : 'bg-amber-400'
                    }`}
                  />
                  <span className="truncate text-sm font-semibold text-eorzea-ivory">{sfInfo.name}</span>
                </div>
              </div>

              <button
                type="button"
                disabled={sfInfo.status === 'loading' && !sfInfo.activePlaybackId}
                onClick={() => void handlePreview()}
                title="僅在您的裝置上私密試聽目前選擇的樂器，不會傳送給房間其他成員"
                className={`flex shrink-0 items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-semibold transition-colors duration-150 ${
                  auditioning
                    ? 'border-eorzea-aether bg-eorzea-aether/20 text-eorzea-aether'
                    : 'border-eorzea-gold/60 bg-eorzea-gold/15 text-eorzea-goldBright hover:bg-eorzea-gold/25'
                } disabled:opacity-50`}
              >
                <Volume2 className={`h-3.5 w-3.5 ${auditioning ? 'animate-pulse' : ''}`} />
                試聽：{currentInst.nameZh}
              </button>
            </div>

            {sfInfo.status === 'loading' && sfInfo.activePlaybackName && (
              <p className="text-[11px] text-emerald-300/90">
                背景下載期間持續以「{sfInfo.activePlaybackName}」發聲，可直接演奏
              </p>
            )}

            {sfInfo.status === 'loading' && sfInfo.progress && (
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px] text-eorzea-aether">
                  <span className="truncate">{formatProgressText(sfInfo)}</span>
                  <span className="tabular-nums font-semibold">{sfInfo.progress.percent}%</span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-eorzea-bg">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-eorzea-gold to-eorzea-aether transition-[width] duration-200"
                    style={{ width: `${Math.max(4, sfInfo.progress.percent)}%` }}
                  />
                </div>
              </div>
            )}
          </div>

          {/* Reverb Control */}
          <div className="flex flex-col justify-between gap-2 rounded-lg border border-eorzea-border/80 bg-eorzea-surface/70 p-3">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-xs font-semibold text-eorzea-ivory">
                <Waves className="h-3.5 w-3.5 text-eorzea-aether" />
                空間殘響 (Reverb)
              </span>
              <span className="tabular-nums text-xs font-semibold text-eorzea-goldBright">
                {Math.round(reverbLevel * 100)}%
              </span>
            </div>

            <div className="flex items-center gap-2">
              <input
                type="range"
                aria-label="空間殘響強度"
                disabled={isLockedByHost}
                min={0}
                max={200}
                step={5}
                value={Math.round(reverbLevel * 100)}
                onChange={(e) => handleReverbChange(Number(e.target.value) / 100)}
                className="flex-1 disabled:cursor-not-allowed disabled:opacity-50"
              />
            </div>

            <div className="grid grid-cols-4 gap-1">
              {REVERB_PRESETS.map((preset) => {
                const active = Math.abs(reverbLevel - preset.value) < 0.05;
                return (
                  <button
                    key={preset.label}
                    type="button"
                    disabled={isLockedByHost}
                    onClick={() => handleReverbChange(preset.value)}
                    className={`rounded py-1 text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                      active
                        ? 'bg-eorzea-aether/25 text-eorzea-aether ring-1 ring-eorzea-aether/50'
                        : 'bg-eorzea-bg/70 text-eorzea-muted hover:text-eorzea-ivory'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Room-Wide SoundFont & Reverb Sync Control Panel */}
        {roomSoundFont && (
          <div
            className={`border-b border-eorzea-border px-5 py-3 ${
              roomSoundFont.forceSyncLocked ? 'bg-amber-500/8' : 'bg-eorzea-bg/55'
            }`}
          >
            {isHost ? (
              <div className="flex flex-col gap-2.5 md:flex-row md:items-center md:justify-between">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-eorzea-goldBright">
                    <Crown className="h-3.5 w-3.5 shrink-0" />
                    <span>全房音色與殘響同步（房主控制）</span>
                    {roomSoundFont.forceSyncLocked && (
                      <span className="inline-flex items-center gap-1 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300 ring-1 ring-amber-400/40">
                        <Lock className="h-2.5 w-2.5" />
                        強制跟隨中
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-eorzea-muted">
                    {selfHasSyncableSf ? (
                      <>
                        目前可同步：
                        <span className="font-medium text-eorzea-ivory">{sfInfo.name}</span>
                        {' · 殘響 '}
                        <span className="tabular-nums font-medium text-eorzea-ivory">
                          {Math.round(sfInfo.reverbLevel * 100)}%
                        </span>
                        ；「立即強制同步」會推送一次，開啟「強制跟隨」則持續鎖定全房與新成員。
                      </>
                    ) : sfInfo.status === 'idle' ? (
                      '音訊引擎尚未啟動，點選同步時將自動載入預設伺服器音色並推送給全房成員。'
                    ) : sfInfo.source === 'user-custom' ? (
                      <span className="text-amber-300/90">
                        目前使用個人本機自訂音色（僅存於瀏覽器 IndexedDB），無法跨裝置同步給其他成員；請改選精選／旗艦／伺服器本地音色。
                      </span>
                    ) : (
                      <span className="text-amber-300/90">
                        目前為備援合成器或音色載入中，請待伺服器音色就緒後再同步。
                      </span>
                    )}
                  </p>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={!canHostTriggerSync || pushingSync || sfInfo.status === 'loading'}
                    onClick={() => void handleForceSyncClick()}
                    title="立刻強制讓房間內所有成員切換為房主目前的音色庫與殘響強度"
                    className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors duration-150 ${
                      justPushed
                        ? 'border border-emerald-500/50 bg-emerald-500/20 text-emerald-300'
                        : !canHostTriggerSync || pushingSync || sfInfo.status === 'loading'
                          ? 'cursor-not-allowed border border-eorzea-border bg-eorzea-surface text-eorzea-muted opacity-50'
                          : 'bg-eorzea-gold text-eorzea-bg hover:bg-eorzea-goldBright'
                    }`}
                  >
                    {pushingSync ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : justPushed ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      <Radio className="h-3.5 w-3.5" />
                    )}
                    {justPushed ? '已強制推送全房' : '立即強制全房同步'}
                  </button>

                  <button
                    type="button"
                    disabled={
                      pushingSync ||
                      sfInfo.status === 'loading' ||
                      (!roomSoundFont.forceSyncLocked && !canHostTriggerSync)
                    }
                    onClick={() => void handleToggleLockClick()}
                    title="開啟後，房主每次切換音色或調整殘響，全房與新加入成員將自動跟隨並鎖定"
                    className={`flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-semibold transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 ${
                      roomSoundFont.forceSyncLocked
                        ? 'border-amber-400/70 bg-amber-500/20 text-amber-200 hover:bg-amber-500/30'
                        : 'border-eorzea-border bg-eorzea-surface text-eorzea-ivory hover:border-eorzea-gold'
                    }`}
                  >
                    {roomSoundFont.forceSyncLocked ? (
                      <>
                        <Lock className="h-3.5 w-3.5 text-amber-300" />
                        強制跟隨：開啟
                      </>
                    ) : (
                      <>
                        <Unlock className="h-3.5 w-3.5 text-eorzea-muted" />
                        強制跟隨：關閉
                      </>
                    )}
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-2.5 md:flex-row md:items-center md:justify-between">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-eorzea-ivory">
                    {isLockedByHost ? (
                      <Lock className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                    ) : (
                      <Radio className="h-3.5 w-3.5 shrink-0 text-eorzea-aether" />
                    )}
                    <span>
                      房主音色同步（房主：{roomSoundFont.hostName || '房主'}）
                    </span>
                    {isLockedByHost ? (
                      <span className="inline-flex items-center gap-1 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300 ring-1 ring-amber-400/40">
                        房主強制跟隨中
                      </span>
                    ) : isSyncedWithHost ? (
                      <span className="inline-flex items-center gap-0.5 rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                        <Check className="h-2.5 w-2.5" />
                        已與房主同步
                      </span>
                    ) : hostHasSyncableSf ? (
                      <span className="inline-flex items-center gap-0.5 rounded bg-eorzea-aether/20 px-1.5 py-0.5 text-[10px] font-semibold text-eorzea-aether">
                        與房主不同
                      </span>
                    ) : null}
                  </div>
                  <p className="text-[11px] text-eorzea-muted">
                    {hostHasSyncableSf ? (
                      <>
                        房主目前設定：
                        <span className="font-medium text-eorzea-ivory">
                          {roomSoundFont.soundfontName}
                        </span>
                        {' · 殘響 '}
                        <span className="tabular-nums font-medium text-eorzea-ivory">
                          {Math.round(roomSoundFont.reverbLevel * 100)}%
                        </span>
                        {isLockedByHost
                          ? '（已鎖定跟隨房主設定，解除後可自由切換）'
                          : '（同步不會覆寫您本機儲存的個人預設音色）'}
                      </>
                    ) : isHostUsingCustom ? (
                      `房主目前使用本機自訂音色「${roomSoundFont.soundfontName ?? '自訂音色'}」，無法跨裝置同步。`
                    ) : (
                      '房主尚未載入伺服器音色庫，待房主選擇音色後即可一鍵同步。'
                    )}
                  </p>
                </div>

                {hostHasSyncableSf && (
                  <div className="flex shrink-0 items-center gap-2">
                    {isLockedByHost ? (
                      isSyncedWithHost ? (
                        <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-300">
                          <Check className="h-3.5 w-3.5" />
                          已鎖定同步
                        </span>
                      ) : (
                        <button
                          type="button"
                          disabled={syncingToHost || sfInfo.status === 'loading'}
                          onClick={() => void handleSyncToHostClick()}
                          className="flex items-center gap-1.5 rounded-md border border-amber-400/70 bg-amber-500/20 px-3 py-1.5 text-xs font-semibold text-amber-200 transition-colors hover:bg-amber-500/30 disabled:opacity-50"
                        >
                          {syncingToHost || sfInfo.status === 'loading' ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <RefreshCw className="h-3.5 w-3.5" />
                          )}
                          立即重新同步
                        </button>
                      )
                    ) : (
                      <button
                        type="button"
                        disabled={isSyncedWithHost || syncingToHost || sfInfo.status === 'loading'}
                        onClick={() => void handleSyncToHostClick()}
                        className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors duration-150 ${
                          isSyncedWithHost
                            ? 'cursor-default border border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                            : syncingToHost || sfInfo.status === 'loading'
                              ? 'cursor-wait border border-eorzea-aether/40 bg-eorzea-aether/15 text-eorzea-aether'
                              : 'bg-eorzea-aether text-eorzea-bg hover:bg-cyan-300'
                        }`}
                      >
                        {syncingToHost || sfInfo.status === 'loading' ? (
                          <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            同步中...
                          </>
                        ) : isSyncedWithHost ? (
                          <>
                            <Check className="h-3.5 w-3.5" />
                            已同步房主
                          </>
                        ) : (
                          <>
                            <RefreshCw className="h-3.5 w-3.5" />
                            一鍵同步房主音色
                          </>
                        )}
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Error Banner */}
        <AnimatePresence initial={false}>
          {(actionError || sfInfo.error) && (
            <m.div
              key="sf-error-banner"
              variants={bannerVariants}
              initial="hidden"
              animate="visible"
              exit="exit"
              className="overflow-hidden border-b border-red-500/30 bg-red-500/10 text-xs text-red-200"
            >
              <div className="flex items-center justify-between gap-2 px-5 py-2">
                <span className="flex items-center gap-1.5">
                  <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
                  {actionError || sfInfo.error}
                </span>
                <button
                  type="button"
                  onClick={() => setActionError(null)}
                  className="text-red-300 hover:text-red-100"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </m.div>
          )}
        </AnimatePresence>

        {/* Tabs */}
        <div className="flex items-center justify-between border-b border-eorzea-border px-5 text-xs">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setTab('catalog')}
              className={`relative flex items-center gap-1.5 px-3 py-2.5 font-semibold transition-colors ${
                tab === 'catalog'
                  ? 'text-eorzea-goldBright'
                  : 'text-eorzea-muted hover:text-eorzea-ivory'
              }`}
            >
              <Music className="h-3.5 w-3.5" />
              精選與旗艦音色庫
              {catalog && <span className="tabular-nums opacity-75">({catalog.items.length})</span>}
              {tab === 'catalog' && <TabIndicator layoutId="soundfont-modal-tab" />}
            </button>
            <button
              type="button"
              onClick={() => setTab('custom')}
              className={`relative flex items-center gap-1.5 px-3 py-2.5 font-semibold transition-colors ${
                tab === 'custom'
                  ? 'text-eorzea-goldBright'
                  : 'text-eorzea-muted hover:text-eorzea-ivory'
              }`}
            >
              <Upload className="h-3.5 w-3.5" />
              我的自訂音色包
              <span className="tabular-nums opacity-75">({storage.customBanks.length})</span>
              {tab === 'custom' && <TabIndicator layoutId="soundfont-modal-tab" />}
            </button>
          </div>

          <button
            type="button"
            disabled={catalogLoading}
            onClick={() => void refreshData()}
            className="flex items-center gap-1 rounded px-2 py-1 text-[11px] text-eorzea-muted hover:bg-eorzea-elevated hover:text-eorzea-ivory"
          >
            <RefreshCw className={`h-3 w-3 ${catalogLoading ? 'animate-spin' : ''}`} />
            重新整理
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4">
          <m.div
            key={tab}
            variants={tabPanelVariants}
            initial="hidden"
            animate="visible"
          >
          {tab === 'catalog' ? (
            <div className="space-y-6">
              {/* Core Pack */}
              <section className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-xs font-bold tracking-wide text-eorzea-goldBright">
                      精選高品質音色庫（開箱即用）
                    </h3>
                    <p className="text-[11px] text-eorzea-muted">
                      平衡音質與載入速度，涵蓋古典管弦、均衡全能、錄音室與日系動漫風格；首次切換後將快取於瀏覽器
                    </p>
                  </div>
                </div>
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {groupedCatalog.core.map(renderCatalogCard)}
                </div>
              </section>

              {/* Flagship Pack */}
              <section className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-bold tracking-wide text-eorzea-aether">
                      旗艦發燒級音色庫（140–236 MB 超大容量）
                    </h3>
                    <p className="text-[11px] text-eorzea-muted">
                      {catalog?.onDemandEnabled !== false
                        ? '首次點選將由伺服器於背景下載並保存，之後全體玩家皆可直接快速取得；建議於高速網路與桌面瀏覽器使用'
                        : '伺服器目前關閉按需下載；需由管理員預先以 SOUNDFONT_PACK=full 預載或手動放置檔案'}
                    </p>
                  </div>
                </div>
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {groupedCatalog.flagship.map(renderCatalogCard)}
                </div>
              </section>

              {/* Server Local Extra Banks */}
              {groupedCatalog.local.length > 0 && (
                <section className="space-y-2.5">
                  <div>
                    <h3 className="text-xs font-bold tracking-wide text-eorzea-ivory">
                      伺服器本地額外音色
                    </h3>
                    <p className="text-[11px] text-eorzea-muted">
                      自動偵測自伺服器 soundfonts 目錄的自訂 .sf2 / .sf3 音色檔
                    </p>
                  </div>
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    {groupedCatalog.local.map(renderCatalogCard)}
                  </div>
                </section>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              {/* Upload Dropzone */}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOver(true);
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={handleDrop}
                onClick={() => fileInputRef.current?.click()}
                className={`flex cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed p-6 text-center transition-colors ${
                  dragOver
                    ? 'border-eorzea-gold bg-eorzea-gold/10'
                    : 'border-eorzea-border bg-eorzea-bg/50 hover:border-eorzea-goldDim'
                }`}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".sf2,.sf3"
                  multiple
                  onChange={handleFileChange}
                  className="hidden"
                />
                {uploading ? (
                  <Loader2 className="h-7 w-7 animate-spin text-eorzea-goldBright" />
                ) : (
                  <Upload className="h-7 w-7 text-eorzea-gold" />
                )}
                <p className="mt-2 text-sm font-semibold text-eorzea-ivory">
                  {uploading ? '正在匯入並驗證 SoundFont...' : '點擊或拖放 .sf2 / .sf3 音色檔至此處'}
                </p>
                <p className="mt-1 text-[11px] text-eorzea-muted">
                  支援一次匯入並保存多套自訂音色包（僅儲存在您的本機瀏覽器 IndexedDB，不會上傳至伺服器）
                </p>
              </div>

              {/* Custom Banks List */}
              {storage.customBanks.length === 0 ? (
                <div className="rounded-lg border border-eorzea-border/60 bg-eorzea-bg/30 p-6 text-center text-xs text-eorzea-muted">
                  尚未匯入任何自訂 SoundFont。您可以匯入自己的鋼琴、交響樂或遊戲音色庫（支援 .sf2 與 .sf3）。
                </div>
              ) : (
                <div className="space-y-2">
                  {storage.customBanks.map((bank) => {
                    const isActive = sfInfo.status === 'sf2' && sfInfo.activeId === bank.id;
                    const isLoadingThis = sfInfo.status === 'loading' && sfInfo.activeId === bank.id;
                    return (
                      <div
                        key={bank.id}
                        className={`flex items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5 ${
                          isActive
                            ? 'border-eorzea-gold bg-eorzea-gold/10'
                            : 'border-eorzea-border bg-eorzea-bg/60'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <FileAudio className="h-4 w-4 shrink-0 text-eorzea-gold" />
                            <span className="truncate text-sm font-medium text-eorzea-ivory">
                              {bank.name}
                            </span>
                            {isActive && (
                              <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                                使用中
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 text-[11px] text-eorzea-muted tabular-nums">
                            {formatSoundFontSize(bank.size)} · 匯入於{' '}
                            {new Date(bank.updatedAt).toLocaleDateString()}
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          <button
                            type="button"
                            disabled={isActive || isLoadingThis || isLockedByHost}
                            title={isLockedByHost ? '房主已開啟強制跟隨房主音色模式' : undefined}
                            onClick={() => void handleSelectCustom(bank.id)}
                            className={`rounded px-2.5 py-1 text-xs font-semibold transition-colors ${
                              isActive
                                ? 'cursor-default border border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                                : isLockedByHost
                                  ? 'cursor-not-allowed border border-eorzea-border bg-eorzea-surface text-eorzea-muted opacity-50'
                                  : 'bg-eorzea-gold text-eorzea-bg hover:bg-eorzea-goldBright'
                            }`}
                          >
                            {isLoadingThis
                              ? '套用中...'
                              : isActive
                                ? '使用中'
                                : isLockedByHost
                                  ? '已鎖定'
                                  : '套用'}
                          </button>
                          <button
                            type="button"
                            title="刪除此自訂音色包"
                            onClick={() => void handleDeleteCustom(bank.id)}
                            className="rounded border border-eorzea-border/70 p-1.5 text-eorzea-muted hover:border-red-500/50 hover:text-red-300"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
          </m.div>
        </div>

        {/* Footer: Cache Stats & Quick Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-eorzea-border bg-eorzea-bg/70 px-5 py-2.5 text-[11px]">
          <div className="flex items-center gap-2 text-eorzea-muted tabular-nums">
            <Database className="h-3.5 w-3.5 text-eorzea-gold" />
            <span>
              本機瀏覽器快取：{formatSoundFontSize(storage.catalogCacheBytes)}（{storage.cachedCatalog.length} 套）
              {storage.customBanks.length > 0 &&
                ` · 自訂音色：${formatSoundFontSize(storage.customBanksBytes)}（${storage.customBanks.length} 套）`}
            </span>
          </div>

          <div className="flex items-center gap-2">
            {storage.cachedCatalog.length > 0 && (
              <button
                type="button"
                onClick={() => void handleClearAllCache()}
                className="flex items-center gap-1 rounded border border-eorzea-border px-2.5 py-1 text-eorzea-muted transition-colors hover:border-red-500/50 hover:text-red-300"
              >
                <Trash2 className="h-3 w-3" />
                清除音色快取
              </button>
            )}
            <button
              type="button"
              disabled={isLockedByHost}
              title={isLockedByHost ? '房主已開啟強制跟隨房主音色模式' : undefined}
              onClick={() => void handleResetDefault()}
              className="flex items-center gap-1 rounded border border-eorzea-border px-2.5 py-1 text-eorzea-muted transition-colors hover:border-eorzea-gold hover:text-eorzea-ivory disabled:cursor-not-allowed disabled:opacity-45"
            >
              <RotateCcw className="h-3 w-3" />
              還原預設音色
            </button>
          </div>
        </div>
    </AnimatedModal>
  );
}
