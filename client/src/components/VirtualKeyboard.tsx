import { useMemo, useRef, useState } from 'react';
import {
  FFXIV_MAX_NOTE,
  FFXIV_MIN_NOTE,
  midiNoteToName,
  resolveVelocity,
  type VelocityConfig,
} from '@muse-sync/shared';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { getKeyHintForMidiNote, type KeyboardLayoutMode } from '../input/keyboardMap.js';

interface VirtualKeyboardProps {
  /** Map of midiNote -> array of player colors currently holding that note */
  activeNotes: Map<number, string[]>;
  ffxivRangeMode: boolean;
  velocityConfig: VelocityConfig;
  keyboardLayout: KeyboardLayoutMode;
  baseOctave: number;
  transpose: number;
  disabled?: boolean;
  onNoteOn: (note: number, velocity: number) => void;
  onNoteOff: (note: number) => void;
}

const BLACK_NOTE_CLASSES = new Set([1, 3, 6, 8, 10]);

export function VirtualKeyboard(props: VirtualKeyboardProps) {
  const {
    activeNotes,
    ffxivRangeMode,
    velocityConfig,
    keyboardLayout,
    baseOctave,
    transpose,
    disabled,
    onNoteOn,
    onNoteOff,
  } = props;

  const [collapsed, setCollapsed] = useState(false);
  const [full88, setFull88] = useState(false);
  const pointerDownNoteRef = useRef<number | null>(null);

  const minNote = full88 ? 21 : 36; // A0-C8 or C2-C7
  const maxNote = full88 ? 108 : 96;

  const { whiteKeys, blackKeys } = useMemo(() => {
    const whites: number[] = [];
    const blacks: { note: number; whiteIndex: number }[] = [];
    let whiteCount = 0;

    for (let n = minNote; n <= maxNote; n++) {
      if (BLACK_NOTE_CLASSES.has(n % 12)) {
        blacks.push({ note: n, whiteIndex: whiteCount - 1 });
      } else {
        whites.push(n);
        whiteCount++;
      }
    }
    return { whiteKeys: whites, blackKeys: blacks };
  }, [minNote, maxNote]);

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

  const whiteWidthPct = 100 / whiteKeys.length;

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
            {collapsed ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
            虛擬鋼琴鍵盤
          </button>
          <span className="hidden text-[11px] text-eorzea-muted sm:inline">
            金色標記區為 FFXIV 原版 3 八度音域 (C3–C6)
          </span>
        </div>

        {!collapsed && (
          <div className="flex items-center gap-2">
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
          </div>
        )}
      </div>

      {!collapsed && (
        <div className="overflow-x-auto px-2 pb-2">
          <div
            className="relative mx-auto h-36 select-none"
            style={{ minWidth: full88 ? '1180px' : '780px' }}
          >
            {/* White Keys */}
            <div className="flex h-full w-full">
              {whiteKeys.map((note) => {
                const colors = activeNotes.get(note);
                const activeColor = colors && colors.length > 0 ? colors[colors.length - 1] : null;
                const inFfxiv = note >= FFXIV_MIN_NOTE && note <= FFXIV_MAX_NOTE;
                const outOfLimit = ffxivRangeMode && !inFfxiv;
                const hint = getKeyHintForMidiNote(note, keyboardLayout, baseOctave, transpose);
                const isC = note % 12 === 0;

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
                      backgroundColor: activeColor ?? undefined,
                    }}
                    className={`relative flex h-full flex-col items-center justify-end rounded-b border-x border-b border-eorzea-bg/90 pb-1.5 transition-colors duration-75 ${
                      activeColor
                        ? 'text-eorzea-bg'
                        : outOfLimit
                          ? 'cursor-not-allowed bg-[#1A1F2E] text-eorzea-muted/30'
                          : 'bg-[#E9E4D8] text-[#353C4E] hover:bg-[#F5F0E3]'
                    }`}
                  >
                    {inFfxiv && (
                      <span className="pointer-events-none absolute top-0 left-0 right-0 h-1 bg-eorzea-gold/80" />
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
            {blackKeys.map(({ note, whiteIndex }) => {
              const colors = activeNotes.get(note);
              const activeColor = colors && colors.length > 0 ? colors[colors.length - 1] : null;
              const inFfxiv = note >= FFXIV_MIN_NOTE && note <= FFXIV_MAX_NOTE;
              const outOfLimit = ffxivRangeMode && !inFfxiv;
              const hint = getKeyHintForMidiNote(note, keyboardLayout, baseOctave, transpose);
              const leftPct = (whiteIndex + 1) * whiteWidthPct - whiteWidthPct * 0.34;
              const widthPct = whiteWidthPct * 0.68;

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
                    backgroundColor: activeColor ?? undefined,
                  }}
                  className={`absolute top-0 z-10 flex h-[60%] flex-col items-center justify-end rounded-b border border-eorzea-bg pb-1.5 shadow-md transition-colors duration-75 ${
                    activeColor
                      ? 'text-eorzea-bg'
                      : outOfLimit
                        ? 'cursor-not-allowed bg-[#111520] text-eorzea-muted/20'
                        : 'bg-[#171E30] text-eorzea-muted hover:bg-[#242F49]'
                  }`}
                >
                  {hint && !outOfLimit && (
                    <span className="text-[9px] font-semibold text-eorzea-ivory/80">{hint}</span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
