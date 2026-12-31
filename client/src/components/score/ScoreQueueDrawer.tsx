import { useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import type { OmrHealthStatus, RoomScoreItem } from '@muse-sync/shared';
import {
  AlertCircle,
  CheckCircle2,
  FileMusic,
  Loader2,
  Trash2,
  Upload,
  X,
} from 'lucide-react';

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
}

function formatMs(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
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
  } = props;

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  if (!open) return null;

  const uploadFile = async (file: File) => {
    setUploadError(null);
    setUploading(true);
    try {
      const form = new FormData();
      form.append('file', file);
      form.append('originalName', file.name);
      form.append('memberId', selfId);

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

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs">
      <div className="flex max-h-[85vh] w-full max-w-xl flex-col overflow-hidden rounded-lg border border-eorzea-border bg-eorzea-surface shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-eorzea-border px-5 py-3.5">
          <div className="flex items-center gap-2">
            <FileMusic className="h-4 w-4 text-eorzea-goldBright" />
            <h2 className="font-display text-base font-bold text-eorzea-ivory">
              房間樂譜曲單
            </h2>
            <span className="text-xs tabular-nums text-eorzea-muted">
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

        {/* Upload Dropzone */}
        <div className="border-b border-eorzea-border/80 px-5 py-4">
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
              accept=".mid,.midi,.pdf,.musicxml,.mxl,.xml"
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
                <p className="mt-1 text-xs text-eorzea-muted">
                  支援 .mid / .midi / .musicxml / .mxl（≤ 2MB）與 .pdf（≤ 15MB，內建 Audiveris 自動辨識）
                </p>
                {canControl && (
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="mt-3 rounded bg-eorzea-gold px-4 py-1.5 text-xs font-semibold text-eorzea-bg transition-colors duration-150 hover:bg-eorzea-goldBright"
                  >
                    選擇樂譜檔案
                  </button>
                )}
              </>
            )}
          </div>

          {/* OMR Engine Status Hint */}
          {omrStatus && !omrStatus.available && (
            <p className="mt-2.5 flex items-start gap-1.5 text-xs text-amber-300/90">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                PDF 辨識未啟用：{omrStatus.reason || '本主機未安裝 Audiveris'}。MIDI 與 MusicXML 仍可正常使用。
              </span>
            </p>
          )}

          {uploadError && (
            <p className="mt-2.5 flex items-start gap-1.5 text-xs text-red-300">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{uploadError}</span>
            </p>
          )}

          {/* Host Permission Toggle */}
          {isHost && (
            <label className="mt-3 flex cursor-pointer items-center justify-between border-t border-eorzea-border/60 pt-3 text-xs text-eorzea-ivory">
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
            <p className="py-8 text-center text-xs text-eorzea-muted">
              房間曲單目前為空。上傳樂譜後全員皆可即時跟彈，全員離開房間後暫存樂譜會自動清除。
            </p>
          ) : (
            <ul className="divide-y divide-eorzea-border/60">
              {queue.map((item) => {
                const isActive = item.id === activeScoreId;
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
                        <span className="shrink-0 text-[11px] uppercase text-eorzea-muted">
                          {item.sourceFormat}
                        </span>
                      </div>

                      <div className="mt-0.5 pl-5 text-xs text-eorzea-muted tabular-nums">
                        {item.status === 'parsing' && (
                          <span className="text-eorzea-aether">
                            {item.progressText || '正在進行 OMR 解析...'}
                          </span>
                        )}
                        {item.status === 'error' && (
                          <span className="text-red-300">{item.errorMessage || '解析失敗'}</span>
                        )}
                        {item.status === 'ready' && (
                          <span>
                            {item.trackCount} 音軌 · {item.totalMeasures} 小節 · {formatMs(item.durationMs)} · 上傳者：{item.uploadedByName}
                          </span>
                        )}
                      </div>
                    </button>

                    {canControl && (
                      <button
                        type="button"
                        title="從曲單移除"
                        onClick={() => onRemoveScore(item.id)}
                        className="shrink-0 rounded p-1.5 text-eorzea-muted transition-colors duration-150 hover:bg-red-500/15 hover:text-red-300"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
