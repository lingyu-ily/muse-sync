import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from 'react';
import {
  ACTION_BINDING_META,
  MAX_KEYS_PER_NOTE,
  MAX_NOTE_OFFSET,
  applyNotePresetToCustom,
  bindActionKey,
  bindNoteKey,
  cloneKeybindingConfig,
  createDefaultKeybindingConfig,
  encodeKeybindingsShareCode,
  formatKeyCodeLabel,
  getBoundCodesForOffset,
  getEffectiveAccidentalModifiers,
  getEffectiveNoteMap,
  isBindableKeyCode,
  offsetToNoteName,
  parseKeybindingsImport,
  resolveKeyToMidiNote,
  serializeKeybindingsToJson,
  setAccidentalModifier,
  summarizeKeybindings,
  unbindNoteKey,
  type AccidentalModifier,
  type ActionBindingId,
  type FfxivInstrumentId,
  type KeybindingConfig,
  type KeyboardLayoutMode,
} from '@muse-sync/shared';
import {
  AlertCircle,
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  Copy,
  Download,
  Keyboard,
  Plus,
  RotateCcw,
  Upload,
  Volume2,
  X,
} from 'lucide-react';
import { audioEngine } from '../audio/audioEngine.js';
import { AnimatePresence, m } from 'motion/react';
import { AnimatedModal } from './motion/AnimatedModal.js';
import { TabIndicator } from './motion/TabIndicator.js';
import { bannerVariants, tabPanelVariants } from '../motion/presets.js';

interface KeybindingModalProps {
  open: boolean;
  onClose: () => void;
  config: KeybindingConfig;
  onChangeConfig: (next: KeybindingConfig) => void;
  baseOctave?: number;
  transpose?: number;
  currentInstrument?: FfxivInstrumentId;
  onAudioUnlocked?: () => void;
}

type ModalTab = 'notes' | 'actions' | 'transfer';

type CaptureTarget =
  | { kind: 'note'; offset: number; appendSecondary: boolean }
  | { kind: 'action'; actionId: ActionBindingId };

type RapidStepMode = 'white' | 'chromatic';

const WHITE_SEMITONES_IN_OCTAVE = new Set([0, 2, 4, 5, 7, 9, 11]);

interface EditorWhiteKey {
  offset: number;
  index: number;
}

interface EditorBlackKey {
  offset: number;
  leftPct: number;
  widthPct: number;
}

function buildThreeOctaveGeometry(): {
  whiteKeys: EditorWhiteKey[];
  blackKeys: EditorBlackKey[];
  whiteWidthPct: number;
} {
  const whiteKeys: EditorWhiteKey[] = [];
  for (let offset = 0; offset <= MAX_NOTE_OFFSET; offset += 1) {
    if (WHITE_SEMITONES_IN_OCTAVE.has(offset % 12)) {
      whiteKeys.push({ offset, index: whiteKeys.length });
    }
  }
  const whiteWidthPct = 100 / whiteKeys.length;
  const blackKeys: EditorBlackKey[] = [];
  let lastWhiteIdx = -1;
  for (let offset = 0; offset <= MAX_NOTE_OFFSET; offset += 1) {
    if (WHITE_SEMITONES_IN_OCTAVE.has(offset % 12)) {
      lastWhiteIdx += 1;
    } else if (lastWhiteIdx >= 0) {
      blackKeys.push({
        offset,
        leftPct: (lastWhiteIdx + 0.65) * whiteWidthPct,
        widthPct: whiteWidthPct * 0.68,
      });
    }
  }
  return { whiteKeys, blackKeys, whiteWidthPct };
}

function formatLayoutName(mode: KeyboardLayoutMode): string {
  switch (mode) {
    case 'piano':
      return '鋼琴鍵位';
    case 'ffxiv':
      return 'FFXIV 鍵位';
    case 'custom':
      return '自訂鍵位';
    case 'off':
      return '關閉';
  }
}

function formatModifierSummary(mods: { sharp: AccidentalModifier; flat: AccidentalModifier }): string {
  const parts: string[] = [];
  if (mods.sharp !== 'none') parts.push(`升半音 ${mods.sharp}`);
  if (mods.flat !== 'none') parts.push(`降半音 ${mods.flat}`);
  return parts.length > 0 ? parts.join(' / ') : '未啟用';
}

function findNextOffset(current: number, stepMode: RapidStepMode): number | null {
  for (let next = current + 1; next <= MAX_NOTE_OFFSET; next += 1) {
    if (stepMode === 'chromatic' || WHITE_SEMITONES_IN_OCTAVE.has(next % 12)) {
      return next;
    }
  }
  return null;
}

export function KeybindingModal({
  open,
  onClose,
  config,
  onChangeConfig,
  baseOctave = 3,
  transpose = 0,
  currentInstrument = 'harp',
  onAudioUnlocked,
}: KeybindingModalProps) {
  const [tab, setTab] = useState<ModalTab>('notes');
  const [selectedOffset, setSelectedOffset] = useState<number>(12); // C4 by default
  const [captureTarget, setCaptureTarget] = useState<CaptureTarget | null>(null);
  const [rapidBind, setRapidBind] = useState<boolean>(false);
  const [rapidStepMode, setRapidStepMode] = useState<RapidStepMode>('white');
  const [auditionOnBind, setAuditionOnBind] = useState<boolean>(true);
  const [statusNotice, setStatusNotice] = useState<{
    message: string;
    tone: 'aether' | 'amber' | 'emerald';
  } | null>(null);
  const [livePressedOffsets, setLivePressedOffsets] = useState<Set<number>>(() => new Set());
  const [confirmReset, setConfirmReset] = useState<boolean>(false);

  // Export / Import state
  const [exportName, setExportName] = useState<string>('');
  const [copiedCode, setCopiedCode] = useState<boolean>(false);
  const [importText, setImportText] = useState<string>('');
  const [importFileName, setImportFileName] = useState<string | null>(null);
  const [importDragOver, setImportDragOver] = useState<boolean>(false);
  const [importAppliedMsg, setImportAppliedMsg] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const configRef = useRef(config);
  configRef.current = config;

  const geometry = useMemo(() => buildThreeOctaveGeometry(), []);
  const effectiveNoteMap = useMemo(() => getEffectiveNoteMap(config), [config]);
  const effectiveModifiers = useMemo(() => getEffectiveAccidentalModifiers(config), [config]);
  const summary = useMemo(() => summarizeKeybindings(config), [config]);

  const shareCode = useMemo(
    () => encodeKeybindingsShareCode(config, exportName),
    [config, exportName]
  );

  const parsedImport = useMemo(() => {
    if (!importText.trim()) return null;
    return parseKeybindingsImport(importText);
  }, [importText]);

  const playPreviewOffset = useCallback(
    (offset: number) => {
      if (!auditionOnBind) return;
      const midi = (baseOctave + 1) * 12 + offset + transpose;
      if (midi < 0 || midi > 127) return;
      void audioEngine
        .previewSingleNote(currentInstrument, midi, 240, 88)
        .then(() => {
          onAudioUnlocked?.();
        })
        .catch(() => undefined);
    },
    [auditionOnBind, baseOctave, currentInstrument, onAudioUnlocked, transpose]
  );

  // Reset transient UI state whenever modal opens/closes
  useEffect(() => {
    if (!open) {
      setCaptureTarget(null);
      setLivePressedOffsets(new Set());
      setConfirmReset(false);
      return;
    }
    setStatusNotice(null);
    setImportAppliedMsg(null);
    setConfirmReset(false);
  }, [open]);

  // Global keyboard listener inside modal: Escape closes / cancels capture, captures bindings, or live-tests note keys
  useEffect(() => {
    if (!open) return;

    const isInputFocused = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (captureTarget) {
          setCaptureTarget(null);
          setStatusNotice(null);
        } else {
          onClose();
        }
        return;
      }

      // Active capture mode
      if (captureTarget) {
        if (e.repeat) return;
        e.preventDefault();
        e.stopPropagation();

        if (captureTarget.kind === 'note') {
          if (!isBindableKeyCode(e.code, 'note')) {
            setStatusNotice({
              message: `按鍵「${formatKeyCodeLabel(e.code)}」為系統或修飾保留鍵，無法作為音符演奏鍵`,
              tone: 'amber',
            });
            return;
          }

          const wasPreset = configRef.current.layout !== 'custom';
          const result = bindNoteKey(configRef.current, captureTarget.offset, e.code, {
            baseOctave,
            appendSecondary: captureTarget.appendSecondary,
          });
          onChangeConfig(result.config);
          playPreviewOffset(captureTarget.offset);

          const noteName = offsetToNoteName(captureTarget.offset, baseOctave);
          if (result.conflictMessage) {
            setStatusNotice({ message: result.conflictMessage, tone: 'amber' });
          } else if (wasPreset) {
            setStatusNotice({
              message: `已自動切換至「自訂鍵位」，並將 ${noteName} 綁定為 ${formatKeyCodeLabel(e.code)}`,
              tone: 'aether',
            });
          } else {
            setStatusNotice({
              message: `已將 ${noteName} 綁定為 ${formatKeyCodeLabel(e.code)}`,
              tone: 'emerald',
            });
          }

          if (rapidBind && !captureTarget.appendSecondary) {
            const nextOffset = findNextOffset(captureTarget.offset, rapidStepMode);
            if (nextOffset !== null) {
              setSelectedOffset(nextOffset);
              setCaptureTarget({ kind: 'note', offset: nextOffset, appendSecondary: false });
            } else {
              setCaptureTarget(null);
            }
          } else {
            setCaptureTarget(null);
          }
          return;
        }

        // Action shortcut capture
        if (!isBindableKeyCode(e.code, 'action')) {
          setStatusNotice({
            message: `按鍵「${formatKeyCodeLabel(e.code)}」為系統保留鍵，無法作為快捷鍵`,
            tone: 'amber',
          });
          return;
        }

        const result = bindActionKey(configRef.current, captureTarget.actionId, e.code, baseOctave);
        onChangeConfig(result.config);
        setCaptureTarget(null);
        setStatusNotice({
          message:
            result.conflictMessage ??
            `已更新快捷鍵為 ${formatKeyCodeLabel(e.code)}`,
          tone: result.conflictMessage ? 'amber' : 'emerald',
        });
        return;
      }

      // Live key test on the Notes tab when not typing in inputs
      if (tab === 'notes' && !e.repeat && !e.metaKey && !e.ctrlKey && !isInputFocused(e.target)) {
        const midi = resolveKeyToMidiNote(e.code, configRef.current, baseOctave, 0, {
          shiftKey: e.shiftKey,
          altKey: e.altKey,
        });
        if (midi !== null) {
          const relOffset = midi - (baseOctave + 1) * 12;
          if (relOffset >= 0 && relOffset <= MAX_NOTE_OFFSET) {
            e.preventDefault();
            setLivePressedOffsets((prev) => {
              const next = new Set(prev);
              next.add(relOffset);
              return next;
            });
            playPreviewOffset(relOffset);
          }
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (tab !== 'notes' || captureTarget) return;
      const baseMidi = (baseOctave + 1) * 12;
      const table = getEffectiveNoteMap(configRef.current);
      const baseOffset = table[e.code];
      if (baseOffset !== undefined) {
        setLivePressedOffsets((prev) => {
          if (prev.size === 0) return prev;
          const next = new Set(prev);
          next.delete(baseOffset);
          next.delete(baseOffset + 1);
          next.delete(baseOffset - 1);
          return next;
        });
      } else if (baseMidi >= 0) {
        // Clear any shift/alt adjusted offset when modifier lifts
        if (e.key === 'Shift' || e.key === 'Alt') {
          setLivePressedOffsets(new Set());
        }
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
    };
  }, [
    baseOctave,
    captureTarget,
    onChangeConfig,
    onClose,
    open,
    playPreviewOffset,
    rapidBind,
    rapidStepMode,
    tab,
  ]);

  const selectedCodes = getBoundCodesForOffset(effectiveNoteMap, selectedOffset);
  const selectedNoteName = offsetToNoteName(selectedOffset, baseOctave);

  const handleLayoutChange = (mode: KeyboardLayoutMode) => {
    setCaptureTarget(null);
    const next = cloneKeybindingConfig(config);
    next.layout = mode;
    onChangeConfig(next);
    setStatusNotice({
      message: `已切換至「${formatLayoutName(mode)}」`,
      tone: 'aether',
    });
  };

  const handleTemplateSelect = (e: ChangeEvent<HTMLSelectElement>) => {
    const val = e.target.value;
    e.target.value = '';
    setCaptureTarget(null);
    if (val === 'piano') {
      onChangeConfig(applyNotePresetToCustom(config, 'piano'));
      setStatusNotice({ message: '已將「鋼琴鍵位範本」載入至自訂鍵位', tone: 'aether' });
    } else if (val === 'ffxiv') {
      onChangeConfig(applyNotePresetToCustom(config, 'ffxiv'));
      setStatusNotice({ message: '已將「FFXIV 演奏範本」載入至自訂鍵位', tone: 'aether' });
    } else if (val === 'empty') {
      onChangeConfig(applyNotePresetToCustom(config, 'empty'));
      setStatusNotice({ message: '已清空自訂音符鍵位，可點擊琴鍵重新錄入', tone: 'amber' });
    }
  };

  const handlePianoKeyClick = (offset: number) => {
    setSelectedOffset(offset);
    setCaptureTarget({ kind: 'note', offset, appendSecondary: false });
    setStatusNotice(null);
    playPreviewOffset(offset);
  };

  const handleRemoveNoteKey = (code: string) => {
    setCaptureTarget(null);
    onChangeConfig(unbindNoteKey(config, code));
    setStatusNotice({
      message: `已移除按鍵 ${formatKeyCodeLabel(code)} 的音符綁定`,
      tone: 'aether',
    });
  };

  const handleModifierChange = (kind: 'sharp' | 'flat', modifier: AccidentalModifier) => {
    setCaptureTarget(null);
    onChangeConfig(setAccidentalModifier(config, kind, modifier));
    setStatusNotice({
      message: `已更新自訂${kind === 'sharp' ? '升半音' : '降半音'}修飾鍵為「${
        modifier === 'none' ? '無' : modifier
      }」`,
      tone: 'aether',
    });
  };

  const handleDownloadJson = () => {
    const json = serializeKeybindingsToJson(config, exportName);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const dateStamp = new Date().toISOString().slice(0, 10);
    a.href = url;
    a.download = `muse-sync-keybindings-${dateStamp}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleCopyShareCode = async () => {
    try {
      await navigator.clipboard.writeText(shareCode);
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 2000);
    } catch {
      window.prompt('請複製以下按鍵設定碼：', shareCode);
    }
  };

  const handleReadImportFile = async (file: File) => {
    setImportAppliedMsg(null);
    try {
      const text = await file.text();
      setImportFileName(file.name);
      setImportText(text);
    } catch {
      setImportFileName(null);
      setImportText('');
    }
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      void handleReadImportFile(file);
    }
    e.target.value = '';
  };

  const handleFileDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setImportDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void handleReadImportFile(file);
    }
  };

  const handleApplyImport = () => {
    if (!parsedImport || !parsedImport.ok) return;
    onChangeConfig(parsedImport.payload.config);
    setImportAppliedMsg(
      parsedImport.payload.name
        ? `已套用按鍵設定「${parsedImport.payload.name}」並儲存至本機`
        : '已套用匯入的按鍵設定並儲存至本機'
    );
    setStatusNotice({
      message: '已套用匯入的按鍵設定',
      tone: 'emerald',
    });
  };

  const handleResetAll = () => {
    if (!confirmReset) {
      setConfirmReset(true);
      return;
    }
    setConfirmReset(false);
    setCaptureTarget(null);
    onChangeConfig(createDefaultKeybindingConfig());
    setStatusNotice({
      message: '已還原所有音符鍵位與功能快捷鍵為預設值',
      tone: 'aether',
    });
  };

  const performanceActions = ACTION_BINDING_META.filter((m) => m.category === 'performance');
  const workspaceActions = ACTION_BINDING_META.filter((m) => m.category === 'workspace');

  return (
    <AnimatedModal
      open={open}
      onBackdropClick={() => {
        setCaptureTarget(null);
        onClose();
      }}
      backdropClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 backdrop-blur-sm sm:p-6"
      ariaLabelledBy="keybinding-modal-title"
      panelClassName="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-eorzea-gold/40 bg-eorzea-surface text-eorzea-ivory shadow-2xl"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-3 border-b border-eorzea-border bg-eorzea-bg/70 px-5 py-3.5">
        <div className="flex items-center gap-2.5">
          <Keyboard className="h-5 w-5 shrink-0 text-eorzea-goldBright" />
          <div>
            <h2
              id="keybinding-modal-title"
              className="font-display text-base font-bold text-eorzea-goldBright"
            >
              按鍵綁定設定
            </h2>
            <p className="text-xs text-eorzea-muted">
              自訂三八度音符演奏鍵位、功能快捷鍵，並匯出或匯入設定檔與分享碼
            </p>
          </div>
        </div>

        <button
          type="button"
          aria-label="關閉按鍵綁定設定視窗"
          onClick={onClose}
          className="rounded-lg p-1.5 text-eorzea-muted transition-colors duration-150 hover:bg-eorzea-elevated hover:text-eorzea-ivory"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      {/* Connected Tab Navigation */}
      <div
        role="tablist"
        aria-label="按鍵綁定設定分頁"
        className="flex items-center border-b border-eorzea-border bg-eorzea-bg/40 px-5 text-sm font-medium"
      >
        {(
          [
            ['notes', '音符鍵位'],
            ['actions', '功能快捷鍵'],
            ['transfer', '匯出 / 匯入'],
          ] as const
        ).map(([id, label]) => {
          const active = tab === id;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => {
                setTab(id);
                setCaptureTarget(null);
                setImportAppliedMsg(null);
              }}
              className={`relative px-4 py-2.5 transition-colors duration-150 ${
                active
                  ? 'text-eorzea-goldBright'
                  : 'text-eorzea-muted hover:text-eorzea-ivory'
              }`}
            >
              {label}
              {active && <TabIndicator layoutId="keybinding-modal-tab" />}
            </button>
          );
        })}
      </div>

      {/* Tab Body */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <m.div
          key={tab}
          variants={tabPanelVariants}
          initial="hidden"
          animate="visible"
        >
          {tab === 'notes' && (
            <div className="flex flex-col">
              {/* Top Mode & Template Bar */}
              <div className="flex flex-col justify-between gap-3 border-b border-eorzea-border/70 bg-eorzea-bg/35 px-5 py-3.5 md:flex-row md:items-center">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="text-xs font-medium text-eorzea-muted">演奏模式</span>
                  <div
                    role="radiogroup"
                    aria-label="鍵盤演奏模式"
                    className="grid grid-cols-4 rounded-md border border-eorzea-border bg-eorzea-bg/80 p-0.5 text-xs"
                  >
                    {(
                      [
                        ['piano', '鋼琴鍵位'],
                        ['ffxiv', 'FFXIV 鍵位'],
                        ['custom', '自訂鍵位'],
                        ['off', '關閉'],
                      ] as const
                    ).map(([mode, label]) => (
                      <button
                        key={mode}
                        type="button"
                        role="radio"
                        aria-checked={config.layout === mode}
                        onClick={() => handleLayoutChange(mode)}
                        className={`rounded px-2.5 py-1 font-medium transition-colors duration-150 ${
                          config.layout === mode
                            ? 'bg-eorzea-gold/25 text-eorzea-goldBright'
                            : 'text-eorzea-muted hover:text-eorzea-ivory'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2.5 text-xs">
                  <select
                    aria-label="載入音符範本至自訂鍵位"
                    defaultValue=""
                    onChange={handleTemplateSelect}
                    className="rounded border border-eorzea-border bg-eorzea-bg px-2.5 py-1.5 text-xs text-eorzea-ivory focus:border-eorzea-gold focus:outline-none"
                  >
                    <option value="" disabled>
                      載入範本至自訂...
                    </option>
                    <option value="piano">套用標準鋼琴範本</option>
                    <option value="ffxiv">套用 FFXIV 演奏範本</option>
                    <option value="empty">清空所有音符鍵位</option>
                  </select>

                  <span className="tabular-nums text-eorzea-muted">
                    範圍 C{baseOctave} 至 C{baseOctave + 3}（已綁定 {summary.noteBindingCount} 鍵）
                  </span>
                </div>
              </div>

              {/* Capture Status & Rapid-Bind Controls */}
              <div
                className={`flex flex-wrap items-center justify-between gap-3 border-b border-eorzea-border/70 px-5 py-2.5 text-xs transition-colors duration-150 ${
                  captureTarget?.kind === 'note'
                    ? 'bg-eorzea-aether/10 text-eorzea-aether'
                    : 'bg-eorzea-surface text-eorzea-muted'
                }`}
              >
                {captureTarget?.kind === 'note' ? (
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className="font-semibold">
                      正在聆聽「{offsetToNoteName(captureTarget.offset, baseOctave)}」（基準 +
                      {captureTarget.offset} 半音）
                      {captureTarget.appendSecondary ? '的備用按鍵' : '的新按鍵'}
                      ：請直接按下鍵盤任意鍵，按 Esc 取消
                    </span>
                    <button
                      type="button"
                      onClick={() => setCaptureTarget(null)}
                      className="rounded border border-eorzea-aether/50 px-2 py-0.5 text-xs font-medium text-eorzea-aether transition-colors duration-150 hover:bg-eorzea-aether/15"
                    >
                      取消聆聽
                    </button>
                  </div>
                ) : (
                  <span>
                    點擊下方任一琴鍵即可指派按鍵；未聆聽時直接按鍵盤可即時高亮試彈
                  </span>
                )}

                <div className="flex flex-wrap items-center gap-4">
                  <div className="flex items-center gap-2">
                    <label
                      htmlFor="rapid-bind-toggle"
                      className="cursor-pointer font-medium text-eorzea-ivory"
                    >
                      連續錄入
                    </label>
                    <button
                      id="rapid-bind-toggle"
                      type="button"
                      role="switch"
                      aria-checked={rapidBind}
                      onClick={() => setRapidBind((v) => !v)}
                      className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors duration-150 ${
                        rapidBind ? 'bg-eorzea-gold' : 'bg-eorzea-border'
                      }`}
                    >
                      <span
                        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-eorzea-bg transition-transform duration-150 ${
                          rapidBind ? 'translate-x-4' : 'translate-x-1'
                        }`}
                      />
                    </button>
                    {rapidBind && (
                      <select
                        aria-label="連續錄入步進方式"
                        value={rapidStepMode}
                        onChange={(e) => setRapidStepMode(e.target.value as RapidStepMode)}
                        className="rounded border border-eorzea-border bg-eorzea-bg px-2 py-0.5 text-xs text-eorzea-ivory focus:border-eorzea-gold focus:outline-none"
                      >
                        <option value="white">僅白鍵跳進</option>
                        <option value="chromatic">全半音跳進</option>
                      </select>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <label
                      htmlFor="audition-bind-toggle"
                      className="cursor-pointer font-medium text-eorzea-ivory"
                    >
                      本地試聽
                    </label>
                    <button
                      id="audition-bind-toggle"
                      type="button"
                      role="switch"
                      aria-checked={auditionOnBind}
                      onClick={() => setAuditionOnBind((v) => !v)}
                      className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors duration-150 ${
                        auditionOnBind ? 'bg-eorzea-gold' : 'bg-eorzea-border'
                      }`}
                    >
                      <span
                        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-eorzea-bg transition-transform duration-150 ${
                          auditionOnBind ? 'translate-x-4' : 'translate-x-1'
                        }`}
                      />
                    </button>
                  </div>
                </div>
              </div>

              {/* 3-Octave Interactive Piano Mapper */}
              <div className="bg-eorzea-bg/50 px-5 py-5">
                <div className="overflow-x-auto pb-2">
                  <div className="relative mx-auto h-48 min-w-[680px] select-none">
                    {/* White Keys */}
                    <div className="flex h-full w-full">
                      {geometry.whiteKeys.map(({ offset }) => {
                        const codes = getBoundCodesForOffset(effectiveNoteMap, offset);
                        const primaryLabel = codes[0] ? formatKeyCodeLabel(codes[0]) : null;
                        const secondaryLabel = codes[1] ? formatKeyCodeLabel(codes[1]) : null;
                        const noteName = offsetToNoteName(offset, baseOctave);
                        const isC = offset % 12 === 0;
                        const isCapturing =
                          captureTarget?.kind === 'note' && captureTarget.offset === offset;
                        const isSelected = selectedOffset === offset;
                        const isLive = livePressedOffsets.has(offset);

                        return (
                          <button
                            key={offset}
                            type="button"
                            onClick={() => handlePianoKeyClick(offset)}
                            style={{ width: `${geometry.whiteWidthPct}%` }}
                            className={`relative flex h-full flex-col items-center justify-end rounded-b-md border-x border-b pb-2 transition-colors duration-150 ${
                              isLive
                                ? 'border-eorzea-gold bg-eorzea-gold text-eorzea-bg'
                                : isCapturing
                                  ? 'z-10 border-eorzea-aether bg-eorzea-aether/20 text-eorzea-ivory ring-2 ring-inset ring-eorzea-aether'
                                  : isSelected
                                    ? 'border-eorzea-gold/80 bg-[#232D46] text-eorzea-ivory'
                                    : 'border-eorzea-bg bg-[#1A2236] text-eorzea-ivory hover:bg-[#222D45]'
                            }`}
                          >
                            {isC && (
                              <span
                                className={`pointer-events-none absolute top-0 left-0 right-0 h-1 ${
                                  isLive ? 'bg-eorzea-bg/60' : 'bg-eorzea-gold/70'
                                }`}
                              />
                            )}

                            {primaryLabel ? (
                              <span
                                className={`mb-1 flex min-w-[22px] items-center justify-center rounded border border-b-2 px-1 py-0.5 text-xs font-semibold leading-none tabular-nums ${
                                  isLive
                                    ? 'border-eorzea-bg/40 bg-eorzea-bg/20 text-eorzea-bg'
                                    : isCapturing
                                      ? 'border-eorzea-aether bg-eorzea-bg text-eorzea-aether'
                                      : 'border-eorzea-gold/55 bg-eorzea-bg/90 text-eorzea-goldBright'
                                }`}
                              >
                                {primaryLabel}
                              </span>
                            ) : (
                              <span className="mb-1 text-xs text-eorzea-muted/40">·</span>
                            )}

                            {secondaryLabel && (
                              <span
                                className={`mb-0.5 text-[10px] font-medium leading-none tabular-nums ${
                                  isLive ? 'text-eorzea-bg/85' : 'text-eorzea-muted'
                                }`}
                              >
                                {secondaryLabel}
                              </span>
                            )}

                            <span
                              className={`text-[11px] font-medium tabular-nums ${
                                isLive
                                  ? 'text-eorzea-bg/80'
                                  : isC
                                    ? 'text-eorzea-goldBright/90'
                                    : 'text-eorzea-muted'
                              }`}
                            >
                              {noteName}
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    {/* Black Keys */}
                    {geometry.blackKeys.map(({ offset, leftPct, widthPct }) => {
                      const codes = getBoundCodesForOffset(effectiveNoteMap, offset);
                      const primaryLabel = codes[0] ? formatKeyCodeLabel(codes[0]) : null;
                      const noteName = offsetToNoteName(offset, baseOctave);
                      const isCapturing =
                        captureTarget?.kind === 'note' && captureTarget.offset === offset;
                      const isSelected = selectedOffset === offset;
                      const isLive = livePressedOffsets.has(offset);

                      return (
                        <button
                          key={offset}
                          type="button"
                          title={noteName}
                          onClick={(e) => {
                            e.stopPropagation();
                            handlePianoKeyClick(offset);
                          }}
                          style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                          className={`absolute top-0 z-20 flex h-[58%] flex-col items-center justify-end rounded-b-md border pb-1.5 shadow-md transition-colors duration-150 ${
                            isLive
                              ? 'border-eorzea-goldBright bg-eorzea-goldBright text-eorzea-bg'
                              : isCapturing
                                ? 'border-eorzea-aether bg-eorzea-aether text-eorzea-bg ring-2 ring-eorzea-aether/70'
                                : isSelected
                                  ? 'border-eorzea-gold bg-[#141D31] text-eorzea-goldBright'
                                  : 'border-eorzea-border/90 bg-[#0A0F1B] text-eorzea-ivory hover:bg-[#141C30]'
                          }`}
                        >
                          {primaryLabel ? (
                            <span
                              className={`flex min-w-[18px] items-center justify-center rounded px-1 py-0.5 text-[11px] font-semibold leading-none tabular-nums ${
                                isLive || isCapturing
                                  ? 'bg-eorzea-bg/20 text-eorzea-bg'
                                  : 'bg-eorzea-gold/20 text-eorzea-goldBright'
                              }`}
                            >
                              {primaryLabel}
                            </span>
                          ) : (
                            <span className="text-[10px] text-eorzea-muted/45">#</span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Selected Note Inspector */}
              <div className="flex flex-col justify-between gap-3 border-t border-eorzea-border/70 px-5 py-3.5 sm:flex-row sm:items-center">
                <div className="flex flex-wrap items-center gap-3">
                  <div>
                    <div className="text-sm font-semibold text-eorzea-ivory tabular-nums">
                      已選取音符：{selectedNoteName}（基準 +{selectedOffset} 半音）
                    </div>
                    <div className="mt-0.5 text-xs text-eorzea-muted">
                      升降修飾鍵：{formatModifierSummary(effectiveModifiers)}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {selectedCodes.length === 0 ? (
                      <span className="text-xs text-eorzea-muted">尚未綁定實體按鍵</span>
                    ) : (
                      selectedCodes.map((code) => (
                        <span
                          key={code}
                          className="inline-flex items-center gap-1 rounded border border-eorzea-gold/50 border-b-2 bg-eorzea-bg px-2 py-1 text-xs font-semibold text-eorzea-goldBright tabular-nums"
                        >
                          {formatKeyCodeLabel(code)}
                          <button
                            type="button"
                            aria-label={`移除 ${formatKeyCodeLabel(code)}`}
                            onClick={() => handleRemoveNoteKey(code)}
                            className="rounded p-0.5 text-eorzea-muted transition-colors duration-150 hover:text-red-300"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </span>
                      ))
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => playPreviewOffset(selectedOffset)}
                    className="flex items-center gap-1 rounded border border-eorzea-border bg-eorzea-bg/60 px-2.5 py-1.5 font-medium text-eorzea-ivory transition-colors duration-150 hover:border-eorzea-gold"
                  >
                    <Volume2 className="h-3.5 w-3.5 text-eorzea-gold" />
                    試聽
                  </button>

                  {selectedCodes.length > 0 && selectedCodes.length < MAX_KEYS_PER_NOTE && (
                    <button
                      type="button"
                      onClick={() =>
                        setCaptureTarget({
                          kind: 'note',
                          offset: selectedOffset,
                          appendSecondary: true,
                        })
                      }
                      className="flex items-center gap-1 rounded border border-eorzea-border bg-eorzea-bg/60 px-2.5 py-1.5 font-medium text-eorzea-ivory transition-colors duration-150 hover:border-eorzea-aether hover:text-eorzea-aether"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      新增備用鍵
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() =>
                      setCaptureTarget({
                        kind: 'note',
                        offset: selectedOffset,
                        appendSecondary: false,
                      })
                    }
                    className="rounded bg-eorzea-gold px-3 py-1.5 font-semibold text-eorzea-bg transition-colors duration-150 hover:bg-eorzea-goldBright"
                  >
                    {selectedCodes.length > 0 ? '重新綁定' : '綁定按鍵'}
                  </button>
                </div>
              </div>
            </div>
          )}

          {tab === 'actions' && (
            <div className="divide-y divide-eorzea-border/70">
              {/* Performance Controls */}
              <div className="px-5 py-4">
                <h3 className="text-sm font-semibold text-eorzea-goldBright">演奏控制快捷鍵</h3>
                <p className="mt-0.5 text-xs text-eorzea-muted">
                  於電腦鍵盤演奏啟用時生效，點擊右側鍵帽按鈕後按下新按鍵即可變更
                </p>

                <div className="mt-3 divide-y divide-eorzea-border/50 border-t border-eorzea-border/50">
                  {performanceActions.map((meta) => {
                    const bound = config.actions[meta.id];
                    const isListening =
                      captureTarget?.kind === 'action' && captureTarget.actionId === meta.id;

                    return (
                      <div
                        key={meta.id}
                        className="flex flex-col justify-between gap-2 py-2.5 sm:flex-row sm:items-center"
                      >
                        <div>
                          <div className="text-sm font-medium text-eorzea-ivory">{meta.labelZh}</div>
                          <div className="text-xs text-eorzea-muted">{meta.descriptionZh}</div>
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              setCaptureTarget(
                                isListening ? null : { kind: 'action', actionId: meta.id }
                              )
                            }
                            className={`min-w-[108px] rounded border border-b-2 px-3 py-1.5 text-center text-xs font-semibold tabular-nums transition-colors duration-150 ${
                              isListening
                                ? 'border-eorzea-aether bg-eorzea-aether/15 text-eorzea-aether'
                                : bound
                                  ? 'border-eorzea-gold/55 bg-eorzea-bg text-eorzea-goldBright hover:border-eorzea-gold'
                                  : 'border-eorzea-border bg-eorzea-bg/50 text-eorzea-muted hover:border-eorzea-gold/50 hover:text-eorzea-ivory'
                            }`}
                          >
                            {isListening ? '請按下按鍵...' : formatKeyCodeLabel(bound)}
                          </button>

                          <button
                            type="button"
                            disabled={!bound}
                            aria-label={`清除 ${meta.labelZh} 快捷鍵`}
                            onClick={() => {
                              setCaptureTarget(null);
                              onChangeConfig(bindActionKey(config, meta.id, null, baseOctave).config);
                            }}
                            className="rounded border border-eorzea-border p-1.5 text-eorzea-muted transition-colors duration-150 hover:border-red-500/50 hover:text-red-300 disabled:cursor-not-allowed disabled:opacity-30"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Workspace & Ensemble Utility Shortcuts */}
              <div className="px-5 py-4">
                <h3 className="text-sm font-semibold text-eorzea-goldBright">舞台與輔助快捷鍵</h3>
                <p className="mt-0.5 text-xs text-eorzea-muted">
                  即使關閉電腦鍵盤音符輸入，只要焦點不在文字輸入欄內皆可觸發
                </p>

                <div className="mt-3 divide-y divide-eorzea-border/50 border-t border-eorzea-border/50">
                  {workspaceActions.map((meta) => {
                    const bound = config.actions[meta.id];
                    const isListening =
                      captureTarget?.kind === 'action' && captureTarget.actionId === meta.id;

                    return (
                      <div
                        key={meta.id}
                        className="flex flex-col justify-between gap-2 py-2.5 sm:flex-row sm:items-center"
                      >
                        <div>
                          <div className="text-sm font-medium text-eorzea-ivory">{meta.labelZh}</div>
                          <div className="text-xs text-eorzea-muted">{meta.descriptionZh}</div>
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              setCaptureTarget(
                                isListening ? null : { kind: 'action', actionId: meta.id }
                              )
                            }
                            className={`min-w-[108px] rounded border border-b-2 px-3 py-1.5 text-center text-xs font-semibold tabular-nums transition-colors duration-150 ${
                              isListening
                                ? 'border-eorzea-aether bg-eorzea-aether/15 text-eorzea-aether'
                                : bound
                                  ? 'border-eorzea-gold/55 bg-eorzea-bg text-eorzea-goldBright hover:border-eorzea-gold'
                                  : 'border-eorzea-border bg-eorzea-bg/50 text-eorzea-muted hover:border-eorzea-gold/50 hover:text-eorzea-ivory'
                            }`}
                          >
                            {isListening ? '請按下按鍵...' : formatKeyCodeLabel(bound)}
                          </button>

                          <button
                            type="button"
                            disabled={!bound}
                            aria-label={`清除 ${meta.labelZh} 快捷鍵`}
                            onClick={() => {
                              setCaptureTarget(null);
                              onChangeConfig(bindActionKey(config, meta.id, null, baseOctave).config);
                            }}
                            className="rounded border border-eorzea-border p-1.5 text-eorzea-muted transition-colors duration-150 hover:border-red-500/50 hover:text-red-300 disabled:cursor-not-allowed disabled:opacity-30"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Accidental Modifiers */}
              <div className="px-5 py-4">
                <h3 className="text-sm font-semibold text-eorzea-goldBright">升降半音修飾鍵</h3>
                <p className="mt-0.5 text-xs text-eorzea-muted">
                  適合白鍵佈局使用：按住指定修飾鍵同時按下音符鍵即可即時升或降 1 個半音（調整後將自動切為自訂鍵位）
                </p>

                <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2">
                  {(
                    [
                      ['sharp', '升半音 (+1 半音)'],
                      ['flat', '降半音 (-1 半音)'],
                    ] as const
                  ).map(([kind, label]) => {
                    const currentVal = effectiveModifiers[kind];
                    return (
                      <div key={kind} className="flex items-center justify-between gap-3">
                        <span className="text-sm font-medium text-eorzea-ivory">{label}</span>
                        <div className="grid grid-cols-3 rounded border border-eorzea-border bg-eorzea-bg p-0.5 text-xs">
                          {(['none', 'Shift', 'Alt'] as const).map((mod) => (
                            <button
                              key={mod}
                              type="button"
                              onClick={() => handleModifierChange(kind, mod)}
                              className={`rounded px-2.5 py-1 font-medium transition-colors duration-150 ${
                                currentVal === mod
                                  ? 'bg-eorzea-gold/25 text-eorzea-goldBright'
                                  : 'text-eorzea-muted hover:text-eorzea-ivory'
                              }`}
                            >
                              {mod === 'none' ? '無' : mod}
                            </button>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {tab === 'transfer' && (
            <div className="grid grid-cols-1 divide-y divide-eorzea-border/70 md:grid-cols-2 md:divide-x md:divide-y-0">
              {/* Left Column: Export */}
              <div className="flex flex-col gap-4 px-5 py-5">
                <div>
                  <h3 className="flex items-center gap-1.5 text-sm font-semibold text-eorzea-goldBright">
                    <ArrowUpFromLine className="h-4 w-4" />
                    匯出按鍵綁定設定
                  </h3>
                  <p className="mt-1 text-xs leading-relaxed text-eorzea-muted">
                    僅匯出您的音符鍵位、功能快捷鍵與升降半音修飾鍵，方便備份或分享給合奏夥伴。
                  </p>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="export-preset-name"
                    className="block text-xs font-medium text-eorzea-muted"
                  >
                    配置名稱（選填，將寫入匯出檔案與設定碼）
                  </label>
                  <input
                    id="export-preset-name"
                    type="text"
                    maxLength={48}
                    value={exportName}
                    onChange={(e) => setExportName(e.target.value)}
                    placeholder="例如：我的三八度雙手配置"
                    className="w-full rounded border border-eorzea-border bg-eorzea-bg px-3 py-2 text-sm text-eorzea-ivory placeholder:text-eorzea-muted/60 focus:border-eorzea-gold focus:outline-none"
                  />
                </div>

                <div className="space-y-1 border-y border-eorzea-border/60 py-3 text-xs text-eorzea-muted tabular-nums">
                  <div className="flex items-center justify-between">
                    <span>演奏模式</span>
                    <span className="font-medium text-eorzea-ivory">
                      {formatLayoutName(summary.layout)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span>音符綁定數</span>
                    <span className="font-medium text-eorzea-ivory">
                      {summary.noteBindingCount} 鍵（涵蓋 {summary.uniqueNoteCount} 個音高）
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span>功能快捷鍵</span>
                    <span className="font-medium text-eorzea-ivory">
                      {summary.actionBindingCount} 項
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span>升降半音修飾鍵</span>
                    <span className="font-medium text-eorzea-ivory">
                      {formatModifierSummary(summary.accidentalModifiers)}
                    </span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleDownloadJson}
                  className="flex items-center justify-center gap-2 rounded bg-eorzea-gold px-4 py-2 text-sm font-semibold text-eorzea-bg transition-colors duration-150 hover:bg-eorzea-goldBright"
                >
                  <Download className="h-4 w-4" />
                  下載 .json 設定檔
                </button>

                <div className="space-y-2 border-t border-eorzea-border/60 pt-4">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-eorzea-ivory">
                      Discord 快速分享設定碼
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopyShareCode()}
                      className={`flex items-center gap-1 rounded border px-2.5 py-1 text-xs font-semibold transition-colors duration-150 ${
                        copiedCode
                          ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300'
                          : 'border-eorzea-gold/60 bg-eorzea-bg text-eorzea-goldBright hover:bg-eorzea-elevated'
                      }`}
                    >
                      {copiedCode ? (
                        <>
                          <Check className="h-3.5 w-3.5" />
                          已複製
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5" />
                          複製設定碼
                        </>
                      )}
                    </button>
                  </div>
                  <input
                    type="text"
                    readOnly
                    aria-label="按鍵綁定分享設定碼"
                    value={shareCode}
                    onFocus={(e) => e.currentTarget.select()}
                    className="w-full rounded border border-eorzea-border bg-eorzea-bg/80 px-2.5 py-1.5 text-xs text-eorzea-muted focus:border-eorzea-gold focus:text-eorzea-ivory focus:outline-none"
                  />
                </div>
              </div>

              {/* Right Column: Import */}
              <div className="flex flex-col gap-4 px-5 py-5">
                <div>
                  <h3 className="flex items-center gap-1.5 text-sm font-semibold text-eorzea-aether">
                    <ArrowDownToLine className="h-4 w-4" />
                    匯入按鍵綁定設定
                  </h3>
                  <p className="mt-1 text-xs leading-relaxed text-eorzea-muted">
                    上傳 .json 設定檔，或直接貼上 MSKB1: 設定碼與 JSON 內容，確認摘要後再套用。
                  </p>
                </div>

                {/* Drag & Drop File Picker */}
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setImportDragOver(true);
                  }}
                  onDragLeave={() => setImportDragOver(false)}
                  onDrop={handleFileDrop}
                  onClick={() => fileInputRef.current?.click()}
                  className={`flex cursor-pointer flex-col items-center justify-center rounded-lg border border-dashed px-4 py-4 text-center transition-colors duration-150 ${
                    importDragOver
                      ? 'border-eorzea-aether bg-eorzea-aether/10 text-eorzea-aether'
                      : 'border-eorzea-border bg-eorzea-bg/45 text-eorzea-muted hover:border-eorzea-gold/60 hover:text-eorzea-ivory'
                  }`}
                >
                  <Upload className="h-4 w-4 text-eorzea-gold" />
                  <span className="mt-1.5 text-xs font-medium text-eorzea-ivory">
                    {importFileName ? `已載入檔案：${importFileName}` : '點擊選擇或拖放 .json 設定檔'}
                  </span>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".json,application/json"
                    onChange={handleFileChange}
                    className="hidden"
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <label htmlFor="import-code-input" className="font-medium text-eorzea-muted">
                      或貼上設定碼 / JSON 文字
                    </label>
                    {importText && (
                      <button
                        type="button"
                        onClick={() => {
                          setImportText('');
                          setImportFileName(null);
                          setImportAppliedMsg(null);
                        }}
                        className="text-eorzea-muted transition-colors duration-150 hover:text-eorzea-ivory"
                      >
                        清除內容
                      </button>
                    )}
                  </div>
                  <textarea
                    id="import-code-input"
                    rows={4}
                    value={importText}
                    onChange={(e) => {
                      setImportText(e.target.value);
                      setImportFileName(null);
                      setImportAppliedMsg(null);
                    }}
                    placeholder="貼上 MSKB1:... 設定碼或 .json 內容"
                    className="w-full resize-none rounded border border-eorzea-border bg-eorzea-bg px-3 py-2 text-xs text-eorzea-ivory placeholder:text-eorzea-muted/60 focus:border-eorzea-aether focus:outline-none"
                  />
                </div>

                {/* Live Validation & Preview */}
                {parsedImport && !parsedImport.ok && (
                  <div className="flex items-start gap-2 rounded border border-red-500/40 bg-red-500/10 px-3 py-2.5 text-xs text-red-300">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{parsedImport.error}</span>
                  </div>
                )}

                {parsedImport && parsedImport.ok && (
                  <div className="space-y-3 border-t border-eorzea-border/60 pt-3">
                    <div className="space-y-1 text-xs tabular-nums">
                      <div className="font-semibold text-eorzea-ivory">
                        匯入預覽
                        {parsedImport.payload.name ? `：${parsedImport.payload.name}` : ''}
                      </div>
                      <div className="text-eorzea-muted">
                        來源：{parsedImport.source === 'share-code' ? '分享設定碼' : 'JSON 格式'} ·
                        模式：{formatLayoutName(parsedImport.summary.layout)}
                      </div>
                      <div className="text-eorzea-muted">
                        包含 {parsedImport.summary.noteBindingCount} 個音符綁定、
                        {parsedImport.summary.actionBindingCount} 個功能快捷鍵（修飾鍵：
                        {formatModifierSummary(parsedImport.summary.accidentalModifiers)}）
                      </div>
                      {parsedImport.warnings.map((w, idx) => (
                        <div key={idx} className="text-amber-300">
                          注意：{w}
                        </div>
                      ))}
                    </div>

                    <button
                      type="button"
                      onClick={handleApplyImport}
                      className="flex w-full items-center justify-center gap-1.5 rounded bg-eorzea-aether px-4 py-2 text-sm font-semibold text-eorzea-bg transition-colors duration-150 hover:bg-eorzea-aether/90"
                    >
                      <Check className="h-4 w-4" />
                      套用匯入設定
                    </button>
                  </div>
                )}

                {importAppliedMsg && (
                  <div className="flex items-center gap-2 rounded border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
                    <Check className="h-4 w-4 shrink-0" />
                    <span>{importAppliedMsg}</span>
                  </div>
                )}
              </div>
            </div>
          )}
        </m.div>
      </div>

      {/* Inline Status Notice (conflict reassignment / mode switch feedback) */}
      <AnimatePresence initial={false}>
        {statusNotice && (
          <m.div
            key="keybinding-status-notice"
            role="status"
            variants={bannerVariants}
            initial="hidden"
            animate="visible"
            exit="exit"
            className={`overflow-hidden border-t text-xs ${
              statusNotice.tone === 'amber'
                ? 'border-amber-500/30 bg-amber-500/10 text-amber-200'
                : statusNotice.tone === 'emerald'
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                  : 'border-eorzea-aether/30 bg-eorzea-aether/10 text-eorzea-aether'
            }`}
          >
            <div className="flex items-center justify-between gap-2 px-5 py-2">
              <span>{statusNotice.message}</span>
              <button
                type="button"
                aria-label="關閉提示"
                onClick={() => setStatusNotice(null)}
                className="rounded p-0.5 opacity-75 hover:opacity-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </m.div>
        )}
      </AnimatePresence>

      {/* Footer */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-eorzea-border bg-eorzea-bg/70 px-5 py-3 text-xs">
        <span className="text-eorzea-muted">變更會即時儲存於目前瀏覽器</span>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={handleResetAll}
            onBlur={() => setConfirmReset(false)}
            className={`flex items-center gap-1.5 rounded border px-3 py-1.5 font-medium transition-colors duration-150 ${
              confirmReset
                ? 'border-red-500/60 bg-red-500/15 text-red-300'
                : 'border-eorzea-border bg-eorzea-surface text-eorzea-muted hover:border-eorzea-gold/60 hover:text-eorzea-ivory'
            }`}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {confirmReset ? '再次點擊確認重設全部' : '還原預設'}
          </button>

          <button
            type="button"
            onClick={onClose}
            className="rounded bg-eorzea-gold px-4 py-1.5 font-semibold text-eorzea-bg transition-colors duration-150 hover:bg-eorzea-goldBright"
          >
            完成
          </button>
        </div>
      </div>
    </AnimatedModal>
  );
}
