import { useEffect, useMemo, useRef, useState } from 'react';
import {
  FFXIV_MAX_NOTE,
  FFXIV_MIN_NOTE,
  midiNoteToName,
  resolveVelocity,
  type VelocityConfig,
} from '@muse-sync/shared';
import { ChevronDown, Keyboard } from 'lucide-react';
import { AnimatePresence, m } from 'motion/react';
import { getKeyHintForMidiNote, type KeybindingConfig } from '../input/keyboardMap.js';
import type { KeyGuideInfo } from '../score/followEngine.js';
import { computeKeyLayout } from '../score/keyboardGeometry.js';
import { COLLAPSE_ENTER, COLLAPSE_EXIT } from '../motion/presets.js';

interface VirtualKeyboardProps {
  /** Map of midiNote -> array of player colors currently holding that note */
  activeNotes: Map<number, string[]>;
  /** Optional score follow-along target keys */
  guideNotes?: Map<number, KeyGuideInfo>;
  /** Optional brief hit/wrong feedback flashes */
  feedbackNotes?: Map<number, 'hit' | 'wrong'>;
  full88?: boolean;
  onChangeFull88?: (full88: boolean) => void;
  scrollLeftSync?: number;
  onScrollHorizontal?: (scrollLeft: number) => void;
  ffxivRangeMode: boolean;
  velocityConfig: VelocityConfig;
  keybindings: KeybindingConfig;
  baseOctave: number;
  transpose: number;
  disabled?: boolean;
  onOpenKeybindingModal?: () => void;
  onNoteOn: (note: number, velocity: number) => void;
  onNoteOff: (note: number) => void;
}

export function VirtualKeyboard(props: VirtualKeyboardProps) {
  const {
    activeNotes,
    guideNotes,
    feedbackNotes,
    full88: controlledFull88,
    onChangeFull88,
    scrollLeftSync,
    onScrollHorizontal,
    ffxivRangeMode,
    velocityConfig,
    keybindings,
    baseOctave,
    transpose,
    disabled,
    onOpenKeybindingModal,
    onNoteOn,
    onNoteOff,
  } = props;

  const [collapsed, setCollapsed] = useState(false);
  const [internalFull88, setInternalFull88] = useState(false);
  const full88 = controlledFull88 ?? internalFull88;
  const setFull88 = (next: boolean) => {
    setInternalFull88(next);
    onChangeFull88?.(next);
  };

  const pointerDownNoteRef = useRef<number | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const syncingScrollRef = useRef(false);

  const layout = useMemo(() => computeKeyLayout(full88), [full88]);
  const { whiteKeys, blackKeys, whiteWidthPct, minWidthPx } = layout;

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || scrollLeftSync === undefined) return;
    if (Math.abs(el.scrollLeft - scrollLeftSync) > 1) {
      syncingScrollRef.current = true;
      el.scrollLeft = scrollLeftSync;
      requestAnimationFrame(() => {
        syncingScrollRef.current = false;
      });
    }
  }, [scrollLeftSync]);

  const computeClickVelocity = (e: React.PointerEvent<HTMLButtonElement>): number => {
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0.15, Math.min(1, (e.clientY - rect.top) / rect.height));
    const raw = Math.round(35 + ratio * 92);
    return resolveVelocity(raw, velocityConfig);
  };

  const handlePointerDown = (note: number, e: React.PointerEvent<HTMLButtonElement>) => {
    if (disabled) return;
    e.preventDefault();
    pointerDownNoteRef.current = note;
    onNoteOn(note, computeClickVelocity(e));
  };

  const handlePointerUp = (note: number) => {
    if (pointerDownNoteRef.current === note) {
      pointerDownNoteRef.current = null;
    }
    onNoteOff(note);
  };

  const handlePointerEnter = (note: number, e: React.PointerEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (e.buttons === 1 && pointerDownNoteRef.current !== null && pointerDownNoteRef.current !== note) {
      onNoteOff(pointerDownNoteRef.current);
      pointerDownNoteRef.current = note;
      onNoteOn(note, computeClickVelocity(e));
    }
  };

  const handlePointerLeave = (note: number) => {
    if (pointerDownNoteRef.current === note) {
      onNoteOff(note);
      pointerDownNoteRef.current = null;
    }
  };

  return (
    <div className="border-t border-eorzea-border bg-eorzea-surface">
      {/* Keyboard Header Bar */}
      <div className="flex items-center justify-between px-4 py-1.5 text-xs">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setCollapsed((c) => !c)}
            className="flex items-center gap-1 font-medium text-eorzea-ivory hover:text-eorzea-goldBright"
          >
            <ChevronDown
              className={`h-4 w-4 transition-transform duration-200 ${collapsed ? 'rotate-180' : ''}`}
            />
            虛擬鋼琴鍵盤
          </button>
          <span className="hidden text-[11px] text-eorzea-muted sm:inline">
            金色標記區為 FFXIV 原版 3 八度音域 (C3–C6)
          </span>
        </div>

        <div className="flex items-center gap-2">
          {onOpenKeybindingModal && (
            <button
              type="button"
              onClick={onOpenKeybindingModal}
              title="自訂電腦鍵盤音符鍵位、功能快捷鍵與匯出／匯入設定"
              className="flex items-center gap-1.5 rounded border border-eorzea-gold/50 bg-eorzea-gold/10 px-2.5 py-1 text-[11px] font-medium text-eorzea-goldBright transition-colors duration-150 hover:border-eorzea-gold hover:bg-eorzea-gold/20"
            >
              <Keyboard className="h-3.5 w-3.5 shrink-0" />
              <span>按鍵設定</span>
            </button>
          )}

          {!collapsed && (
            <div className="grid grid-cols-2 rounded border border-eorzea-border bg-eorzea-bg/60 p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setFull88(false)}
                className={`rounded px-2 py-0.5 transition-colors duration-150 ${
                  !full88 ? 'bg-eorzea-gold/25 text-eorzea-goldBright' : 'text-eorzea-muted'
                }`}
              >
                61 鍵精簡
              </button>
              <button
                type="button"
                onClick={() => setFull88(true)}
                className={`rounded px-2 py-0.5 transition-colors duration-150 ${
                  full88 ? 'bg-eorzea-gold/25 text-eorzea-goldBright' : 'text-eorzea-muted'
                }`}
              >
                88 鍵全音域
              </button>
            </div>
          )}
        </div>
      </div>

      <AnimatePresence initial={false}>
        {!collapsed && (
          <m.div
            key="virtual-keyboard-body"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1, transition: COLLAPSE_ENTER }}
            exit={{ height: 0, opacity: 0, transition: COLLAPSE_EXIT }}
            className="overflow-hidden"
          >
            <div
              ref={scrollRef}
              onScroll={() => {
                if (syncingScrollRef.current || !scrollRef.current) return;
                onScrollHorizontal?.(scrollRef.current.scrollLeft);
              }}
              className="overflow-x-auto px-2 pb-2"
            >
          <div
            className="relative mx-auto h-36 select-none"
            style={{ minWidth: `${minWidthPx}px` }}
          >
            {/* White Keys */}
            <div className="flex h-full w-full">
              {whiteKeys.map((note) => {
                const colors = activeNotes.get(note);
                const activeColor = colors && colors.length > 0 ? colors[colors.length - 1] : null;
                const guide = guideNotes?.get(note);
                const fb = feedbackNotes?.get(note);
                const inFfxiv = note >= FFXIV_MIN_NOTE && note <= FFXIV_MAX_NOTE;
                const outOfLimit = ffxivRangeMode && !inFfxiv;
                const hint = getKeyHintForMidiNote(note, keybindings, baseOctave, transpose);
                const isC = note % 12 === 0;

                const resolvedBg =
                  fb === 'wrong'
                    ? '#F87171'
                    : fb === 'hit' || guide?.hit
                      ? '#34D399'
                      : activeColor
                        ? activeColor
                        : guide
                          ? `${guide.color}CC`
                          : undefined;

                return (
                  <button
                    key={note}
                    type="button"
                    aria-label={midiNoteToName(note)}
                    disabled={disabled || outOfLimit}
                    onPointerDown={(e) => handlePointerDown(note, e)}
                    onPointerUp={() => handlePointerUp(note)}
                    onPointerEnter={(e) => handlePointerEnter(note, e)}
                    onPointerLeave={() => handlePointerLeave(note)}
                    style={{
                      width: `${whiteWidthPct}%`,
                      backgroundColor: resolvedBg,
                      boxShadow: guide && !guide.hit ? `inset 0 0 0 2px ${guide.color}` : undefined,
                    }}
                    className={`relative flex h-full flex-col items-center justify-end rounded-b border-x border-b border-eorzea-bg/90 pb-1.5 transition-colors duration-75 ${
                      resolvedBg
                        ? 'text-eorzea-bg'
                        : outOfLimit
                          ? 'cursor-not-allowed bg-[#1A1F2E] text-eorzea-muted/30'
                          : 'bg-[#E9E4D8] text-[#353C4E] hover:bg-[#F5F0E3]'
                    }`}
                  >
                    {inFfxiv && (
                      <span className="pointer-events-none absolute top-0 left-0 right-0 h-1 bg-eorzea-gold/80" />
                    )}
                    {guide?.folded && (
                      <span className="pointer-events-none absolute top-1.5 text-[8px] font-bold text-eorzea-bg/90">
                        8v
                      </span>
                    )}
                    {hint && !outOfLimit && (
                      <span className="text-[10px] font-bold opacity-80">{hint}</span>
                    )}
                    {isC && (
                      <span className="text-[10px] font-semibold opacity-70">{midiNoteToName(note)}</span>
                    )}
                  </button>
                );
              })}
            </div>

            {/* Black Keys */}
            {blackKeys.map(({ note, leftPct, widthPct }) => {
              const colors = activeNotes.get(note);
              const activeColor = colors && colors.length > 0 ? colors[colors.length - 1] : null;
              const guide = guideNotes?.get(note);
              const fb = feedbackNotes?.get(note);
              const inFfxiv = note >= FFXIV_MIN_NOTE && note <= FFXIV_MAX_NOTE;
              const outOfLimit = ffxivRangeMode && !inFfxiv;
              const hint = getKeyHintForMidiNote(note, keybindings, baseOctave, transpose);

              const resolvedBg =
                fb === 'wrong'
                  ? '#EF4444'
                  : fb === 'hit' || guide?.hit
                    ? '#10B981'
                    : activeColor
                      ? activeColor
                      : guide
                        ? guide.color
                        : undefined;

              return (
                <button
                  key={note}
                  type="button"
                  aria-label={midiNoteToName(note)}
                  disabled={disabled || outOfLimit}
                  onPointerDown={(e) => handlePointerDown(note, e)}
                  onPointerUp={() => handlePointerUp(note)}
                  onPointerEnter={(e) => handlePointerEnter(note, e)}
                  onPointerLeave={() => handlePointerLeave(note)}
                  style={{
                    left: `${leftPct}%`,
                    width: `${widthPct}%`,
                    backgroundColor: resolvedBg,
                  }}
                  className={`absolute top-0 z-10 flex h-[60%] flex-col items-center justify-end rounded-b border border-eorzea-bg pb-1.5 shadow-md transition-colors duration-75 ${
                    resolvedBg
                      ? 'text-eorzea-bg'
                      : outOfLimit
                        ? 'cursor-not-allowed bg-[#111520] text-eorzea-muted/20'
                        : 'bg-[#171E30] text-eorzea-muted hover:bg-[#242F49]'
                  }`}
                >
                  {guide?.folded && (
                    <span className="pointer-events-none absolute top-1 text-[8px] font-bold text-eorzea-bg">
                      8v
                    </span>
                  )}
                  {hint && !outOfLimit && (
                    <span className="text-[9px] font-semibold text-eorzea-ivory/80">{hint}</span>
                  )}
                </button>
              );
            })}
          </div>
            </div>
          </m.div>
        )}
      </AnimatePresence>
    </div>
  );
}
