import { useEffect, useMemo, useState } from 'react';
import {
  JIANPU_KEY_OPTIONS,
  JIANPU_TIME_SIGNATURE_OPTIONS,
  updateJianpuHeader,
  validateJianpuText,
  type JianpuMetadataSummary,
} from '@muse-sync/shared';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  FileText,
  Loader2,
  X,
} from 'lucide-react';
import { AnimatedModal } from '../motion/AnimatedModal.js';

interface JianpuCorrectionModalProps {
  open: boolean;
  roomCode: string;
  selfId: string;
  scoreId: string | null;
  onClose: () => void;
}

interface JianpuSourceResponse {
  scoreId: string;
  title: string;
  revision: number;
  jianpuText: string;
  summary: JianpuMetadataSummary | null;
  previewPageCount: number;
}

type ZoomMode = 'fit' | '100' | '150';

function formatMs(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function JianpuCorrectionModal(props: JianpuCorrectionModalProps) {
  const { open, roomCode, selfId, scoreId, onClose } = props;

  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const [jianpuText, setJianpuText] = useState('');
  const [fallbackTitle, setFallbackTitle] = useState('簡譜');
  const [revision, setRevision] = useState(1);
  const [previewPageCount, setPreviewPageCount] = useState(0);
  const [serverWarnings, setServerWarnings] = useState<string[]>([]);

  const [pageIndex, setPageIndex] = useState(0);
  const [zoomMode, setZoomMode] = useState<ZoomMode>('fit');
  const [mobilePane, setMobilePane] = useState<'editor' | 'preview'>('editor');
  const [showSyntaxHelp, setShowSyntaxHelp] = useState(false);
  const [showWarningsDetail, setShowWarningsDetail] = useState(false);

  useEffect(() => {
    if (!open || !scoreId) return;
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    setSaveError(null);
    setPageIndex(0);
    setZoomMode('fit');
    setMobilePane('editor');

    void fetch(`/api/rooms/${encodeURIComponent(roomCode)}/scores/${encodeURIComponent(scoreId)}/jianpu`)
      .then(async (resp) => {
        const data = (await resp.json().catch(() => ({}))) as Partial<JianpuSourceResponse> & {
          message?: string;
        };
        if (!resp.ok) {
          throw new Error(data.message || `載入簡譜失敗 (HTTP ${resp.status})`);
        }
        return data as JianpuSourceResponse;
      })
      .then((data) => {
        if (cancelled) return;
        setJianpuText(data.jianpuText ?? '');
        setFallbackTitle(data.title || '簡譜');
        setRevision(data.revision ?? 1);
        setPreviewPageCount(data.previewPageCount ?? 0);
        setServerWarnings(data.summary?.warnings ?? []);
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(err instanceof Error ? err.message : '無法載入簡譜來源資料');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, roomCode, scoreId]);

  const validation = useMemo(
    () => validateJianpuText(jianpuText, fallbackTitle),
    [jianpuText, fallbackTitle]
  );

  const hasPreview = previewPageCount > 0;
  const previewUrl =
    hasPreview && scoreId
      ? `/api/rooms/${encodeURIComponent(roomCode)}/scores/${encodeURIComponent(scoreId)}/preview/${pageIndex}?v=${revision}`
      : null;

  const combinedWarnings = useMemo(() => {
    const parserWarnings = validation.warnings.map((w) => w.message);
    return Array.from(new Set([...parserWarnings, ...serverWarnings])).slice(0, 10);
  }, [validation.warnings, serverWarnings]);

  const handleHeaderChange = (patch: { title?: string; key?: string; time?: string; tempo?: number }) => {
    setSaveError(null);
    setJianpuText((prev) => updateJianpuHeader(prev, patch));
  };

  const handleSave = async () => {
    if (!validation.valid || saving || !scoreId) return;
    setSaving(true);
    setSaveError(null);
    try {
      const resp = await fetch(
        `/api/rooms/${encodeURIComponent(roomCode)}/scores/${encodeURIComponent(scoreId)}/jianpu`,
        {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            'x-member-id': selfId,
          },
          body: JSON.stringify({
            title: validation.title,
            text: jianpuText,
            memberId: selfId,
          }),
        }
      );
      const data = (await resp.json().catch(() => ({}))) as { message?: string };
      if (!resp.ok) {
        throw new Error(data.message || `套用失敗 (HTTP ${resp.status})`);
      }
      onClose();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : '套用校正失敗，請稍後再試');
    } finally {
      setSaving(false);
    }
  };

  const keySelectValue = JIANPU_KEY_OPTIONS.includes(validation.keyLabel as (typeof JIANPU_KEY_OPTIONS)[number])
    ? validation.keyLabel
    : '1=C';
  const timeSigValue = `${validation.numerator}/${validation.denominator}`;
  const timeSelectValue = JIANPU_TIME_SIGNATURE_OPTIONS.includes(
    timeSigValue as (typeof JIANPU_TIME_SIGNATURE_OPTIONS)[number]
  )
    ? timeSigValue
    : '4/4';

  return (
    <AnimatedModal
      open={Boolean(open && scoreId)}
      onBackdropClick={onClose}
      backdropClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-2 backdrop-blur-xs sm:p-4"
      ariaLabel="簡譜快速校正"
      panelClassName={`flex h-[90vh] w-full flex-col overflow-hidden rounded-lg border border-eorzea-border bg-eorzea-surface shadow-2xl ${
        hasPreview ? 'max-w-6xl' : 'max-w-3xl'
      }`}
    >
      {/* Top Bar */}
        <div className="flex items-center justify-between border-b border-eorzea-border px-4 py-3 sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <FileText className="h-4 w-4 shrink-0 text-eorzea-goldBright" />
            <h2 className="truncate font-display text-base font-bold text-eorzea-ivory">
              簡譜快速校正
            </h2>
            <span className="hidden truncate text-[13px] text-eorzea-muted sm:inline">
              {validation.title}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="關閉校正視窗"
            className="rounded p-1.5 text-eorzea-muted transition-colors duration-150 ease-out hover:bg-eorzea-elevated hover:text-eorzea-ivory"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {loading ? (
          <div className="flex flex-1 items-center justify-center gap-2 text-sm text-eorzea-muted">
            <Loader2 className="h-4 w-4 animate-spin text-eorzea-goldBright" />
            正在載入簡譜與原譜預覽...
          </div>
        ) : loadError ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
            <AlertCircle className="h-7 w-7 text-red-400" />
            <p className="text-sm text-red-300">{loadError}</p>
            <button
              type="button"
              onClick={onClose}
              className="rounded border border-eorzea-border px-4 py-1.5 text-[13px] text-eorzea-ivory transition-colors duration-150 hover:bg-eorzea-elevated"
            >
              返回曲單
            </button>
          </div>
        ) : (
          <>
            {/* Flat Header Parameter Strip */}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-eorzea-border/80 bg-eorzea-bg/65 px-4 py-2.5 text-[13px] sm:px-5">
              <label className="flex min-w-[160px] flex-1 items-center gap-2">
                <span className="shrink-0 text-eorzea-muted">曲名</span>
                <input
                  type="text"
                  value={validation.title}
                  onChange={(e) => handleHeaderChange({ title: e.target.value })}
                  className="w-full rounded border border-eorzea-border bg-eorzea-surface px-2.5 py-1 text-[13px] text-eorzea-ivory transition-colors duration-150 focus:border-eorzea-gold focus:outline-none"
                />
              </label>

              <label className="flex items-center gap-2">
                <span className="shrink-0 text-eorzea-muted">調號</span>
                <select
                  value={keySelectValue}
                  onChange={(e) => handleHeaderChange({ key: e.target.value })}
                  className="rounded border border-eorzea-border bg-eorzea-surface px-2 py-1 text-[13px] tabular-nums text-eorzea-ivory transition-colors duration-150 focus:border-eorzea-gold focus:outline-none"
                >
                  {JIANPU_KEY_OPTIONS.map((k) => (
                    <option key={k} value={k}>
                      {k}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex items-center gap-2">
                <span className="shrink-0 text-eorzea-muted">拍號</span>
                <select
                  value={timeSelectValue}
                  onChange={(e) => handleHeaderChange({ time: e.target.value })}
                  className="rounded border border-eorzea-border bg-eorzea-surface px-2 py-1 text-[13px] tabular-nums text-eorzea-ivory transition-colors duration-150 focus:border-eorzea-gold focus:outline-none"
                >
                  {JIANPU_TIME_SIGNATURE_OPTIONS.map((ts) => (
                    <option key={ts} value={ts}>
                      {ts}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex items-center gap-2">
                <span className="shrink-0 text-eorzea-muted">速度</span>
                <input
                  type="number"
                  min={20}
                  max={360}
                  value={validation.bpm}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v) && v >= 20 && v <= 360) {
                      handleHeaderChange({ tempo: v });
                    }
                  }}
                  className="w-20 rounded border border-eorzea-border bg-eorzea-surface px-2 py-1 text-[13px] tabular-nums text-eorzea-ivory transition-colors duration-150 focus:border-eorzea-gold focus:outline-none"
                />
                <span className="text-eorzea-muted">BPM</span>
              </label>

              {/* Mobile Pane Switcher */}
              {hasPreview && (
                <div
                  role="tablist"
                  aria-label="檢視切換"
                  className="ml-auto inline-flex rounded border border-eorzea-border bg-eorzea-surface p-0.5 lg:hidden"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={mobilePane === 'editor'}
                    onClick={() => setMobilePane('editor')}
                    className={`rounded px-2.5 py-1 text-[13px] font-medium transition-colors duration-150 ${
                      mobilePane === 'editor'
                        ? 'bg-eorzea-gold text-eorzea-bg'
                        : 'text-eorzea-muted hover:text-eorzea-ivory'
                    }`}
                  >
                    編輯簡譜
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={mobilePane === 'preview'}
                    onClick={() => setMobilePane('preview')}
                    className={`rounded px-2.5 py-1 text-[13px] font-medium transition-colors duration-150 ${
                      mobilePane === 'preview'
                        ? 'bg-eorzea-gold text-eorzea-bg'
                        : 'text-eorzea-muted hover:text-eorzea-ivory'
                    }`}
                  >
                    原譜對照
                  </button>
                </div>
              )}
            </div>

            {/* Split Workbench Body */}
            <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
              {/* Left Pane: Original Reference Preview */}
              {hasPreview && (
                <div
                  className={`min-h-0 flex-col border-eorzea-border bg-[#0B0F19] lg:flex lg:w-[48%] lg:border-r ${
                    mobilePane === 'preview' ? 'flex flex-1' : 'hidden'
                  }`}
                >
                  <div className="min-h-0 flex-1 overflow-auto p-3">
                    {previewUrl && (
                      <div className="flex min-h-full items-start justify-center">
                        <img
                          src={previewUrl}
                          alt={`原譜第 ${pageIndex + 1} 頁`}
                          className={`rounded border border-eorzea-border/60 bg-white shadow-md transition-transform duration-150 ease-out ${
                            zoomMode === 'fit'
                              ? 'max-w-full'
                              : zoomMode === '100'
                                ? 'w-auto max-w-none'
                                : 'w-[150%] max-w-none'
                          }`}
                        />
                      </div>
                    )}
                  </div>

                  {/* Preview Controls Footer */}
                  <div className="flex items-center justify-between border-t border-eorzea-border/80 bg-eorzea-surface/90 px-3.5 py-2 text-[13px]">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={pageIndex <= 0}
                        onClick={() => setPageIndex((p) => Math.max(0, p - 1))}
                        aria-label="上一頁"
                        className="rounded p-1 text-eorzea-ivory transition-colors duration-150 hover:bg-eorzea-elevated disabled:opacity-35"
                      >
                        <ChevronLeft className="h-4 w-4" />
                      </button>
                      <span className="min-w-[4.5rem] text-center tabular-nums text-eorzea-muted">
                        第 {pageIndex + 1} / {previewPageCount} 頁
                      </span>
                      <button
                        type="button"
                        disabled={pageIndex >= previewPageCount - 1}
                        onClick={() => setPageIndex((p) => Math.min(previewPageCount - 1, p + 1))}
                        aria-label="下一頁"
                        className="rounded p-1 text-eorzea-ivory transition-colors duration-150 hover:bg-eorzea-elevated disabled:opacity-35"
                      >
                        <ChevronRight className="h-4 w-4" />
                      </button>
                    </div>

                    <div
                      role="radiogroup"
                      aria-label="縮放比例"
                      className="inline-flex rounded border border-eorzea-border bg-eorzea-bg/80 p-0.5"
                    >
                      {(
                        [
                          { id: 'fit', label: '適應' },
                          { id: '100', label: '100%' },
                          { id: '150', label: '150%' },
                        ] as const
                      ).map((z) => (
                        <button
                          key={z.id}
                          type="button"
                          role="radio"
                          aria-checked={zoomMode === z.id}
                          onClick={() => setZoomMode(z.id)}
                          className={`rounded px-2 py-0.5 text-[13px] tabular-nums transition-colors duration-150 ${
                            zoomMode === z.id
                              ? 'bg-eorzea-gold text-eorzea-bg font-medium'
                              : 'text-eorzea-muted hover:text-eorzea-ivory'
                          }`}
                        >
                          {z.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {/* Right Pane: Editable Jianpu IR + Live Validation */}
              <div
                className={`min-h-0 flex-1 flex-col bg-eorzea-surface lg:flex ${
                  mobilePane === 'editor' || !hasPreview ? 'flex' : 'hidden'
                }`}
              >
                {/* Collapsible Syntax Strip */}
                <div className="border-b border-eorzea-border/70 px-4 py-2 text-[13px]">
                  <button
                    type="button"
                    onClick={() => setShowSyntaxHelp((v) => !v)}
                    className="flex w-full items-center justify-between text-left text-eorzea-muted transition-colors duration-150 hover:text-eorzea-ivory"
                  >
                    <span>簡譜文字語法速查</span>
                    {showSyntaxHelp ? (
                      <ChevronUp className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5" />
                    )}
                  </button>
                  {showSyntaxHelp && (
                    <div className="mt-2 space-y-1 border-t border-eorzea-border/50 pt-2 text-[13px] leading-relaxed text-eorzea-muted">
                      <p>
                        音符 <span className="text-eorzea-ivory">1–7</span>、休止{' '}
                        <span className="text-eorzea-ivory">0</span>、升降{' '}
                        <span className="text-eorzea-ivory">#4 / b7</span>、高八度{' '}
                        <span className="text-eorzea-ivory">1' / 1''</span>、低八度{' '}
                        <span className="text-eorzea-ivory">5, / 5,,</span>
                      </p>
                      <p>
                        時值：減時底線 <span className="text-eorzea-ivory">5_ / 5__</span>、附點{' '}
                        <span className="text-eorzea-ivory">5.</span>、增時線{' '}
                        <span className="text-eorzea-ivory">5 -</span>、疊音{' '}
                        <span className="text-eorzea-ivory">(1 3 5)</span>、延音{' '}
                        <span className="text-eorzea-ivory">5 ~ 5_</span>、三連音{' '}
                        <span className="text-eorzea-ivory">3[1_ 2_ 3_]</span>、倚音{' '}
                        <span className="text-eorzea-ivory">{'{6__}'}5</span>
                      </p>
                      <p>
                        結構：小節線 <span className="text-eorzea-ivory">|</span>、反覆{' '}
                        <span className="text-eorzea-ivory">||: ... :||</span>、雙手{' '}
                        <span className="text-eorzea-ivory">RH: / LH:</span>、曲中轉調{' '}
                        <span className="text-eorzea-ivory">[key: 1=A] [time: 3/4]</span>
                      </p>
                    </div>
                  )}
                </div>

                {/* Editor Textarea */}
                <div className="min-h-0 flex-1 p-4">
                  <textarea
                    value={jianpuText}
                    onChange={(e) => {
                      setSaveError(null);
                      setJianpuText(e.target.value);
                    }}
                    spellCheck={false}
                    aria-label="簡譜文字內容"
                    className="h-full w-full resize-none rounded border border-eorzea-border bg-eorzea-bg/85 p-3.5 text-sm leading-7 tabular-nums text-eorzea-ivory transition-colors duration-150 focus:border-eorzea-gold focus:outline-none"
                    placeholder="RH: | 1 2 3 5 | 6 5 - - |"
                  />
                </div>

                {/* Live Validation & Warnings Bar */}
                <div className="border-t border-eorzea-border/75 bg-eorzea-bg/55 px-4 py-2.5 text-[13px]">
                  {validation.errors.length > 0 ? (
                    <p className="flex items-start gap-2 text-red-300">
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>{validation.errors[0].message}</span>
                    </p>
                  ) : (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-emerald-300/95">
                        <CheckCircle2 className="h-4 w-4 shrink-0" />
                        <span className="tabular-nums">
                          {validation.keyLabel} · {validation.numerator}/{validation.denominator} · ♩=
                          {validation.bpm} · {validation.trackCount === 2 ? '雙手（右手／左手）' : '單旋律'} ·{' '}
                          {validation.expandedMeasureCount} 小節 · {formatMs(validation.estimatedDurationMs)}
                        </span>
                      </div>

                      {combinedWarnings.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setShowWarningsDetail((v) => !v)}
                          className="flex items-center gap-1 text-amber-300/95 transition-colors duration-150 hover:text-amber-200"
                        >
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                          <span>{combinedWarnings.length} 項提醒</span>
                          {showWarningsDetail ? (
                            <ChevronUp className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronDown className="h-3.5 w-3.5" />
                          )}
                        </button>
                      )}
                    </div>
                  )}

                  {showWarningsDetail && combinedWarnings.length > 0 && validation.errors.length === 0 && (
                    <ul className="mt-2 max-h-24 space-y-1 overflow-y-auto border-t border-eorzea-border/50 pt-2 text-[13px] text-amber-200/90">
                      {combinedWarnings.map((w, i) => (
                        <li key={i} className="tabular-nums">
                          {w}
                        </li>
                      ))}
                    </ul>
                  )}

                  {saveError && (
                    <p className="mt-2 flex items-start gap-2 text-red-300">
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>{saveError}</span>
                    </p>
                  )}
                </div>

                {/* Action Footer */}
                <div className="flex items-center justify-end gap-3 border-t border-eorzea-border px-4 py-3">
                  <button
                    type="button"
                    onClick={onClose}
                    disabled={saving}
                    className="rounded px-3.5 py-1.5 text-sm text-eorzea-muted transition-colors duration-150 hover:bg-eorzea-elevated hover:text-eorzea-ivory disabled:opacity-45"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={!validation.valid || saving}
                    onClick={() => void handleSave()}
                    className="flex items-center gap-2 rounded bg-eorzea-gold px-4 py-1.5 text-sm font-semibold text-eorzea-bg transition-colors duration-150 ease-out hover:bg-eorzea-goldBright disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {saving && <Loader2 className="h-4 w-4 animate-spin" />}
                    套用並同步全房間
                  </button>
                </div>
              </div>
            </div>
          </>
        )}
    </AnimatedModal>
  );
}
