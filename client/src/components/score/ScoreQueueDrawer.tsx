import { useMemo, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import {
  JIANPU_KEY_OPTIONS,
  JIANPU_TIME_SIGNATURE_OPTIONS,
  SAMPLE_JIANPU_TEXT,
  updateJianpuHeader,
  validateJianpuText,
  type OmrHealthStatus,
  type PdfOmrMode,
  type RoomScoreItem,
} from '@muse-sync/shared';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  FileMusic,
  Loader2,
  PencilLine,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { m } from 'motion/react';
import { AnimatedModal } from '../motion/AnimatedModal.js';
import { TabIndicator } from '../motion/TabIndicator.js';
import { tabPanelVariants } from '../../motion/presets.js';

interface ScoreQueueDrawerProps {
  open: boolean;
  roomCode: string;
  selfId: string;
  isHost: boolean;
  canControl: boolean;
  allowAllControl: boolean;
  queue: RoomScoreItem[];
  activeScoreId: string | null;
  omrStatus: OmrHealthStatus | null;
  onClose: () => void;
  onSelectScore: (scoreId: string) => void;
  onRemoveScore: (scoreId: string) => void;
  onToggleAllowAllControl: (allow: boolean) => void;
  onEditJianpu?: (scoreId: string) => void;
}

function formatMs(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatSourceLabel(format: RoomScoreItem['sourceFormat']): string {
  if (format === 'jianpu_text') return '簡譜文字';
  if (format === 'image') return '簡譜圖片';
  return format.toUpperCase();
}

export function ScoreQueueDrawer(props: ScoreQueueDrawerProps) {
  const {
    open,
    roomCode,
    selfId,
    isHost,
    canControl,
    allowAllControl,
    queue,
    activeScoreId,
    omrStatus,
    onClose,
    onSelectScore,
    onRemoveScore,
    onToggleAllowAllControl,
    onEditJianpu,
  } = props;

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [intakeTab, setIntakeTab] = useState<'file' | 'jianpu_text'>('file');
  const [pdfOmrMode, setPdfOmrMode] = useState<PdfOmrMode>('auto');
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  // Plain-text Jianpu intake state
  const [jianpuDraft, setJianpuDraft] = useState(
    'title: 新簡譜\nkey: 1=C\ntime: 4/4\ntempo: 100\n\n| 1 2 3 5 | 6 5 - - |\n'
  );
  const [submittingText, setSubmittingText] = useState(false);

  const staffAvailable = omrStatus?.staff?.available ?? omrStatus?.available ?? true;
  const jianpuAvailable = omrStatus?.jianpu?.available ?? false;

  const effectiveOmrMode: PdfOmrMode =
    pdfOmrMode === 'staff' && !staffAvailable
      ? jianpuAvailable
        ? 'jianpu'
        : 'auto'
      : pdfOmrMode === 'jianpu' && !jianpuAvailable
        ? staffAvailable
          ? 'staff'
          : 'auto'
        : pdfOmrMode;

  const draftValidation = useMemo(
    () => validateJianpuText(jianpuDraft, '純文字簡譜'),
    [jianpuDraft]
  );

  const uploadFile = async (file: File) => {
    setUploadError(null);
    setUploading(true);
    try {
      const form = new FormData();
      form.append('file', file);
      form.append('originalName', file.name);
      form.append('memberId', selfId);
      form.append('omrMode', effectiveOmrMode);

      const resp = await fetch(`/api/rooms/${encodeURIComponent(roomCode)}/scores`, {
        method: 'POST',
        headers: { 'x-member-id': selfId },
        body: form,
      });

      const data = (await resp.json().catch(() => ({}))) as { message?: string };
      if (!resp.ok) {
        throw new Error(data.message || `上傳失敗 (HTTP ${resp.status})`);
      }
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : '上傳失敗，請稍後再試');
    } finally {
      setUploading(false);
    }
  };

  const handleImportJianpuText = async () => {
    if (!canControl || !draftValidation.valid || submittingText) return;
    setUploadError(null);
    setSubmittingText(true);
    try {
      const resp = await fetch(`/api/rooms/${encodeURIComponent(roomCode)}/scores/jianpu-text`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-member-id': selfId,
        },
        body: JSON.stringify({
          title: draftValidation.title,
          text: jianpuDraft,
          memberId: selfId,
        }),
      });
      const data = (await resp.json().catch(() => ({}))) as { message?: string };
      if (!resp.ok) {
        throw new Error(data.message || `匯入失敗 (HTTP ${resp.status})`);
      }
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : '匯入簡譜失敗，請稍後再試');
    } finally {
      setSubmittingText(false);
    }
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) void uploadFile(file);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    if (!canControl || uploading) return;
    const file = e.dataTransfer.files?.[0];
    if (file) void uploadFile(file);
  };

  const keySelectValue = JIANPU_KEY_OPTIONS.includes(
    draftValidation.keyLabel as (typeof JIANPU_KEY_OPTIONS)[number]
  )
    ? draftValidation.keyLabel
    : '1=C';
  const timeSigValue = `${draftValidation.numerator}/${draftValidation.denominator}`;
  const timeSelectValue = JIANPU_TIME_SIGNATURE_OPTIONS.includes(
    timeSigValue as (typeof JIANPU_TIME_SIGNATURE_OPTIONS)[number]
  )
    ? timeSigValue
    : '4/4';

  return (
    <AnimatedModal
      open={open}
      onBackdropClick={onClose}
      backdropClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs"
      ariaLabel="房間樂譜曲單"
      panelClassName="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-lg border border-eorzea-border bg-eorzea-surface shadow-2xl"
    >
      {/* Header */}
        <div className="flex items-center justify-between border-b border-eorzea-border px-5 py-3.5">
          <div className="flex items-center gap-2">
            <FileMusic className="h-4 w-4 text-eorzea-goldBright" />
            <h2 className="font-display text-base font-bold text-eorzea-ivory">
              房間樂譜曲單
            </h2>
            <span className="text-[13px] tabular-nums text-eorzea-muted">
              ({queue.length} / 12)
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="關閉樂譜曲單"
            className="rounded p-1 text-eorzea-muted transition-colors duration-150 hover:bg-eorzea-elevated hover:text-eorzea-ivory"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Intake Panel */}
        <div className="border-b border-eorzea-border/80 px-5 py-4">
          {/* Underline Mode Switcher: File Upload vs Plain-Text Jianpu */}
          <div
            role="tablist"
            aria-label="樂譜匯入方式"
            className="mb-3.5 flex items-center justify-between border-b border-eorzea-border/70"
          >
            <div className="flex items-center gap-5">
              <button
                type="button"
                role="tab"
                aria-selected={intakeTab === 'file'}
                onClick={() => {
                  setUploadError(null);
                  setIntakeTab('file');
                }}
                className={`relative pb-2 text-sm font-medium transition-colors duration-150 ${
                  intakeTab === 'file'
                    ? 'text-eorzea-goldBright'
                    : 'text-eorzea-muted hover:text-eorzea-ivory'
                }`}
              >
                檔案上傳
                {intakeTab === 'file' && (
                  <TabIndicator layoutId="score-queue-tab" className="bg-eorzea-goldBright" />
                )}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={intakeTab === 'jianpu_text'}
                onClick={() => {
                  setUploadError(null);
                  setIntakeTab('jianpu_text');
                }}
                className={`relative pb-2 text-sm font-medium transition-colors duration-150 ${
                  intakeTab === 'jianpu_text'
                    ? 'text-eorzea-goldBright'
                    : 'text-eorzea-muted hover:text-eorzea-ivory'
                }`}
              >
                純文字簡譜
                {intakeTab === 'jianpu_text' && (
                  <TabIndicator layoutId="score-queue-tab" className="bg-eorzea-goldBright" />
                )}
              </button>
            </div>

            {intakeTab === 'file' && (
              <div className="mb-1.5 flex items-center gap-2">
                <span className="hidden text-[13px] text-eorzea-muted sm:inline">PDF 辨識</span>
                <div
                  role="radiogroup"
                  aria-label="PDF 辨識模式"
                  className="inline-flex rounded border border-eorzea-border bg-eorzea-bg/85 p-0.5 text-[13px]"
                >
                  {(
                    [
                      { id: 'auto', label: '自動偵測', enabled: staffAvailable || jianpuAvailable },
                      { id: 'staff', label: '五線譜', enabled: staffAvailable },
                      { id: 'jianpu', label: '簡譜', enabled: jianpuAvailable },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      disabled={!opt.enabled}
                      aria-checked={effectiveOmrMode === opt.id}
                      title={
                        opt.enabled
                          ? undefined
                          : opt.id === 'staff'
                            ? omrStatus?.staff?.reason || '未安裝五線譜 Audiveris 引擎'
                            : omrStatus?.jianpu?.reason || '未安裝簡譜離線辨識環境'
                      }
                      onClick={() => setPdfOmrMode(opt.id)}
                      className={`rounded px-2.5 py-0.5 font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-35 ${
                        effectiveOmrMode === opt.id
                          ? 'bg-eorzea-gold text-eorzea-bg'
                          : 'text-eorzea-muted hover:text-eorzea-ivory'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <m.div
            key={intakeTab}
            variants={tabPanelVariants}
            initial="hidden"
            animate="visible"
          >
          {intakeTab === 'file' ? (
            <>
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  if (canControl) setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={handleDrop}
                className={`flex flex-col items-center justify-center rounded-md border border-dashed px-4 py-5 text-center transition-colors duration-150 ${
                  !canControl
                    ? 'border-eorzea-border/50 bg-eorzea-bg/40 opacity-65'
                    : dragging
                      ? 'border-eorzea-goldBright bg-eorzea-gold/10'
                      : 'border-eorzea-border bg-eorzea-bg/60 hover:border-eorzea-gold/70'
                }`}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".mid,.midi,.pdf,.musicxml,.mxl,.xml,.png,.jpg,.jpeg,.webp"
                  onChange={handleFileChange}
                  className="hidden"
                />

                {uploading ? (
                  <div className="flex items-center gap-2 text-sm text-eorzea-goldBright">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    正在上傳並解析樂譜...
                  </div>
                ) : (
                  <>
                    <Upload className="h-5 w-5 text-eorzea-gold" />
                    <p className="mt-2 text-sm font-medium text-eorzea-ivory">
                      {canControl
                        ? '拖曳樂譜檔案至此，或點擊選擇檔案'
                        : '目前僅限房主上傳樂譜'}
                    </p>
                    <p className="mt-1 text-[13px] text-eorzea-muted">
                      支援 MIDI、MusicXML（≤ 2MB）、PDF 五線譜／簡譜與簡譜圖片 PNG / JPG / WebP（≤ 15MB）
                    </p>
                    {canControl && (
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="mt-3 rounded bg-eorzea-gold px-4 py-1.5 text-[13px] font-semibold text-eorzea-bg transition-colors duration-150 hover:bg-eorzea-goldBright"
                      >
                        選擇樂譜檔案
                      </button>
                    )}
                  </>
                )}
              </div>

              {/* Per-engine OMR status hint */}
              {omrStatus && (!staffAvailable || !jianpuAvailable) && (
                <p className="mt-2.5 flex items-start gap-1.5 text-[13px] text-amber-300/90">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>
                    {!staffAvailable && !jianpuAvailable
                      ? omrStatus.reason || '本主機未啟用 PDF／圖片離線辨識，MIDI、MusicXML 與純文字簡譜仍可正常使用。'
                      : !staffAvailable
                        ? '本主機已啟用簡譜 PDF／圖片辨識；五線譜 Audiveris 尚未安裝。'
                        : '本主機已啟用五線譜 PDF 辨識；簡譜離線辨識尚未安裝（可使用「純文字簡譜」分頁直接匯入）。'}
                  </span>
                </p>
              )}
            </>
          ) : (
            <div className="space-y-2.5">
              {/* Compact Header Row */}
              <div className="flex flex-wrap items-center gap-2 text-[13px]">
                <input
                  type="text"
                  disabled={!canControl}
                  value={draftValidation.title}
                  onChange={(e) =>
                    setJianpuDraft((prev) => updateJianpuHeader(prev, { title: e.target.value }))
                  }
                  placeholder="樂譜名稱"
                  className="min-w-[140px] flex-1 rounded border border-eorzea-border bg-eorzea-bg px-2.5 py-1 text-[13px] text-eorzea-ivory focus:border-eorzea-gold focus:outline-none disabled:opacity-50"
                />
                <select
                  disabled={!canControl}
                  value={keySelectValue}
                  onChange={(e) =>
                    setJianpuDraft((prev) => updateJianpuHeader(prev, { key: e.target.value }))
                  }
                  className="rounded border border-eorzea-border bg-eorzea-bg px-2 py-1 text-[13px] tabular-nums text-eorzea-ivory focus:border-eorzea-gold focus:outline-none disabled:opacity-50"
                >
                  {JIANPU_KEY_OPTIONS.map((k) => (
                    <option key={k} value={k}>
                      {k}
                    </option>
                  ))}
                </select>
                <select
                  disabled={!canControl}
                  value={timeSelectValue}
                  onChange={(e) =>
                    setJianpuDraft((prev) => updateJianpuHeader(prev, { time: e.target.value }))
                  }
                  className="rounded border border-eorzea-border bg-eorzea-bg px-2 py-1 text-[13px] tabular-nums text-eorzea-ivory focus:border-eorzea-gold focus:outline-none disabled:opacity-50"
                >
                  {JIANPU_TIME_SIGNATURE_OPTIONS.map((ts) => (
                    <option key={ts} value={ts}>
                      {ts}
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  min={20}
                  max={360}
                  disabled={!canControl}
                  value={draftValidation.bpm}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v) && v >= 20 && v <= 360) {
                      setJianpuDraft((prev) => updateJianpuHeader(prev, { tempo: v }));
                    }
                  }}
                  aria-label="BPM 速度"
                  className="w-16 rounded border border-eorzea-border bg-eorzea-bg px-2 py-1 text-[13px] tabular-nums text-eorzea-ivory focus:border-eorzea-gold focus:outline-none disabled:opacity-50"
                />
                {canControl && (
                  <button
                    type="button"
                    onClick={() => setJianpuDraft(SAMPLE_JIANPU_TEXT)}
                    className="text-[13px] text-eorzea-gold transition-colors duration-150 hover:text-eorzea-goldBright"
                  >
                    填入雙手範例
                  </button>
                )}
              </div>

              <textarea
                disabled={!canControl}
                value={jianpuDraft}
                onChange={(e) => {
                  setUploadError(null);
                  setJianpuDraft(e.target.value);
                }}
                rows={5}
                spellCheck={false}
                placeholder="RH: | 3 5 6 5_ 3_ | 2 1 2 - |"
                className="w-full resize-y rounded border border-eorzea-border bg-eorzea-bg/85 p-2.5 text-sm leading-6 tabular-nums text-eorzea-ivory focus:border-eorzea-gold focus:outline-none disabled:opacity-55"
              />

              <div className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
                {draftValidation.errors.length > 0 ? (
                  <span className="text-red-300">{draftValidation.errors[0].message}</span>
                ) : (
                  <span className="tabular-nums text-eorzea-muted">
                    {draftValidation.expandedMeasureCount} 小節 ·{' '}
                    {draftValidation.trackCount === 2 ? '雙手（右手／左手）' : '單旋律'} ·{' '}
                    {formatMs(draftValidation.estimatedDurationMs)}
                    {draftValidation.warnings.length > 0 && (
                      <span className="ml-2 text-amber-300/90">
                        （{draftValidation.warnings.length} 處拍數提醒）
                      </span>
                    )}
                  </span>
                )}

                {canControl && (
                  <button
                    type="button"
                    disabled={!draftValidation.valid || submittingText}
                    onClick={() => void handleImportJianpuText()}
                    className="flex items-center gap-1.5 rounded bg-eorzea-gold px-4 py-1.5 text-[13px] font-semibold text-eorzea-bg transition-colors duration-150 hover:bg-eorzea-goldBright disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {submittingText && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    加入房間曲單
                  </button>
                )}
              </div>
            </div>
          )}
          </m.div>

          {uploadError && (
            <p className="mt-2.5 flex items-start gap-1.5 text-[13px] text-red-300">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{uploadError}</span>
            </p>
          )}

          {/* Host Permission Toggle */}
          {isHost && (
            <label className="mt-3 flex cursor-pointer items-center justify-between border-t border-eorzea-border/60 pt-3 text-[13px] text-eorzea-ivory">
              <span>允許房間內所有成員上傳樂譜與控制播放</span>
              <input
                type="checkbox"
                checked={allowAllControl}
                onChange={(e) => onToggleAllowAllControl(e.target.checked)}
                className="h-4 w-4 accent-[#c9a85c]"
              />
            </label>
          )}
        </div>

        {/* Ephemeral Queue List */}
        <div className="flex-1 overflow-y-auto px-5 py-3">
          {queue.length === 0 ? (
            <p className="py-8 text-center text-[13px] text-eorzea-muted">
              房間曲單目前為空。上傳樂譜或匯入純文字簡譜後全員皆可即時跟彈，全員離開房間後暫存樂譜會自動清除。
            </p>
          ) : (
            <ul className="divide-y divide-eorzea-border/60">
              {queue.map((item) => {
                const isActive = item.id === activeScoreId;
                const warningCount = item.jianpuSummary?.warnings?.length ?? 0;
                return (
                  <li
                    key={item.id}
                    className={`flex items-center justify-between gap-3 py-2.5 ${
                      isActive ? 'text-eorzea-goldBright' : 'text-eorzea-ivory'
                    }`}
                  >
                    <button
                      type="button"
                      disabled={!canControl || item.status !== 'ready'}
                      onClick={() => {
                        onSelectScore(item.id);
                        onClose();
                      }}
                      className="flex min-w-0 flex-1 flex-col text-left disabled:cursor-default"
                    >
                      <div className="flex items-center gap-2">
                        {item.status === 'parsing' && (
                          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-eorzea-aether" />
                        )}
                        {item.status === 'ready' && (
                          <CheckCircle2
                            className={`h-3.5 w-3.5 shrink-0 ${
                              isActive ? 'text-eorzea-goldBright' : 'text-emerald-400/80'
                            }`}
                          />
                        )}
                        {item.status === 'error' && (
                          <AlertCircle className="h-3.5 w-3.5 shrink-0 text-red-400" />
                        )}
                        <span className="truncate text-sm font-medium">{item.title}</span>
                        <span className="shrink-0 text-[12px] text-eorzea-muted">
                          {formatSourceLabel(item.sourceFormat)}
                        </span>
                      </div>

                      <div className="mt-0.5 pl-5 text-[13px] tabular-nums text-eorzea-muted">
                        {item.status === 'parsing' && (
                          <span className="text-eorzea-aether">
                            {item.progressText || '正在進行 OMR 解析...'}
                          </span>
                        )}
                        {item.status === 'error' && (
                          <span className="text-red-300">{item.errorMessage || '解析失敗'}</span>
                        )}
                        {item.status === 'ready' && (
                          <span className="inline-flex flex-wrap items-center gap-x-1.5">
                            {item.jianpuSummary && (
                              <span className="text-eorzea-ivory/80">
                                {item.jianpuSummary.keyLabel} · {item.jianpuSummary.timeSignature} · ♩=
                                {item.jianpuSummary.bpm} ·
                              </span>
                            )}
                            <span>
                              {item.trackCount} 音軌 · {item.totalMeasures} 小節 ·{' '}
                              {formatMs(item.durationMs)} · 上傳者：{item.uploadedByName}
                            </span>
                            {warningCount > 0 && (
                              <span
                                title={item.jianpuSummary?.warnings.join('\n')}
                                className="inline-flex items-center gap-0.5 text-amber-300/90"
                              >
                                <AlertTriangle className="h-3 w-3" />
                                {warningCount} 提醒
                              </span>
                            )}
                          </span>
                        )}
                      </div>
                    </button>

                    {canControl && (
                      <div className="flex shrink-0 items-center gap-1">
                        {item.hasJianpuSource && item.status === 'ready' && onEditJianpu && (
                          <button
                            type="button"
                            title="開啟簡譜快速校正與原譜對照"
                            onClick={() => onEditJianpu(item.id)}
                            className="flex items-center gap-1 rounded px-2 py-1 text-[13px] text-eorzea-gold transition-colors duration-150 hover:bg-eorzea-gold/15 hover:text-eorzea-goldBright"
                          >
                            <PencilLine className="h-3.5 w-3.5" />
                            <span>校正</span>
                          </button>
                        )}
                        <button
                          type="button"
                          title="從曲單移除"
                          onClick={() => onRemoveScore(item.id)}
                          className="rounded p-1.5 text-eorzea-muted transition-colors duration-150 hover:bg-red-500/15 hover:text-red-300"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
    </AnimatedModal>
  );
}
