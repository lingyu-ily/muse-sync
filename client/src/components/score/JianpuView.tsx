import { memo, useEffect, useMemo, useRef } from 'react';
import {
  fifthsToKeyLabel,
  findMeasureAtMs,
  midiToJianpu,
  type JianpuKeyMode,
  type ParsedScore,
  type ScoreMeasure,
} from '@muse-sync/shared';
import { getKeyHintForMidiNote, type KeybindingConfig } from '../../input/keyboardMap.js';
import {
  indexNotesByMeasure,
  quantizeMeasure,
  resolveStaffMode,
  type IndexedMeasureNote,
  type QuantizedSlotEvent,
} from '../../score/notationQuantizer.js';

interface JianpuViewProps {
  score: ParsedScore;
  selectedTrackIds: string[];
  playheadMs: number;
  ffxivRangeMode: boolean;
  jianpuKeyMode: JianpuKeyMode;
  manualKeyFifths: number | null;
  showKeyHints: boolean;
  keybindings: KeybindingConfig;
  baseOctave: number;
  transpose: number;
  paperTheme: 'dark' | 'parchment';
  loopEnabled: boolean;
  loopStartMeasure: number;
  loopEndMeasure: number;
  onSeekMeasure: (measureNumber: number) => void;
}

function renderOctaveDots(count: number, position: 'above' | 'below', colorClass: string) {
  if (count <= 0) return null;
  const clamped = Math.min(3, count);
  return (
    <span
      className={`flex flex-col items-center leading-none ${
        position === 'above' ? 'mb-0.5' : 'mt-0.5'
      }`}
    >
      {Array.from({ length: clamped }).map((_, i) => (
        <span key={i} className={`my-[1px] block h-[3px] w-[3px] rounded-full ${colorClass}`} />
      ))}
    </span>
  );
}

interface JianpuEventTokenProps {
  ev: QuantizedSlotEvent;
  effectiveFifths: number;
  keyMode: JianpuKeyMode;
  isActive: boolean;
  showKeyHints: boolean;
  keybindings: KeybindingConfig;
  baseOctave: number;
  transpose: number;
  paperTheme: 'dark' | 'parchment';
}

function JianpuEventToken(props: JianpuEventTokenProps) {
  const {
    ev,
    effectiveFifths,
    keyMode,
    isActive,
    showKeyHints,
    keybindings,
    baseOctave,
    transpose,
    paperTheme,
  } = props;

  // Rhythm markings:
  // 16th = 2 underlines, 8th = 1 underline, quarter = 0 underlines
  // dotted = trailing dot, half = 1 dash, dotted half = 2 dashes, whole = 3 dashes
  const underlines = ev.durationSixteenths <= 1 ? 2 : ev.durationSixteenths <= 3 ? 1 : 0;
  const dashCount =
    ev.durationSixteenths >= 16
      ? 3
      : ev.durationSixteenths >= 12
        ? 2
        : ev.durationSixteenths >= 8
          ? 1
          : 0;
  const hasAugDot = ev.dots > 0 && dashCount === 0;

  const dotColor = isActive
    ? paperTheme === 'parchment'
      ? 'bg-amber-700'
      : 'bg-eorzea-goldBright'
    : paperTheme === 'parchment'
      ? 'bg-stone-800'
      : 'bg-eorzea-ivory';

  const underlineColor = isActive
    ? paperTheme === 'parchment'
      ? 'bg-amber-700'
      : 'bg-eorzea-goldBright'
    : paperTheme === 'parchment'
      ? 'bg-stone-700'
      : 'bg-eorzea-ivory/80';

  if (ev.isRest) {
    return (
      <div
        className={`flex flex-col items-center justify-center rounded px-1 py-0.5 transition-colors duration-100 ${
          isActive
            ? paperTheme === 'parchment'
              ? 'bg-amber-200/75 text-amber-900'
              : 'bg-eorzea-gold/20 text-eorzea-goldBright'
            : paperTheme === 'parchment'
              ? 'text-stone-400'
              : 'text-eorzea-muted/60'
        }`}
      >
        <div className="flex items-center gap-1 text-base font-semibold leading-none tabular-nums">
          <span>0</span>
          {hasAugDot && <span className="text-xs font-bold">.</span>}
          {Array.from({ length: dashCount }).map((_, i) => (
            <span key={i} className="opacity-70">
              –
            </span>
          ))}
        </div>
        {underlines > 0 && (
          <div className="mt-0.5 flex w-full flex-col gap-[2px]">
            {Array.from({ length: underlines }).map((_, i) => (
              <span key={i} className={`block h-[1.5px] w-full ${underlineColor} opacity-50`} />
            ))}
          </div>
        )}
      </div>
    );
  }

  // Sort chord notes highest pitch on top (standard Jianpu chord reading)
  const chordSorted = [...ev.notes].sort((a, b) => b.targetMidi - a.targetMidi);
  const topNote = chordSorted[0];
  const keyHint =
    showKeyHints && topNote
      ? getKeyHintForMidiNote(topNote.targetMidi, keybindings, baseOctave, transpose)
      : null;

  return (
    <div
      className={`flex flex-col items-center justify-center rounded px-1 py-0.5 transition-colors duration-100 ${
        isActive
          ? paperTheme === 'parchment'
            ? 'bg-amber-200/90 text-amber-950 ring-1 ring-amber-500/60'
            : 'bg-eorzea-gold/25 text-eorzea-goldBright ring-1 ring-eorzea-gold/60'
          : ''
      }`}
    >
      <div className="flex items-center gap-0.5">
        {/* Stacked chord degrees */}
        <div className="flex flex-col items-center gap-0.5">
          {chordSorted.map((item) => {
            const jp = midiToJianpu(item.targetMidi, effectiveFifths, keyMode);
            return (
              <div key={item.noteId} className="flex flex-col items-center leading-none">
                {jp.octaveOffset > 0 && renderOctaveDots(jp.octaveOffset, 'above', dotColor)}
                <span className="relative inline-flex items-start font-sans text-base font-bold leading-none tabular-nums">
                  {jp.accidental && (
                    <sup className="mr-[1px] text-[10px] font-bold leading-none">
                      {jp.accidental === '#' ? '♯' : '♭'}
                    </sup>
                  )}
                  <span>{jp.degree}</span>
                </span>
                {jp.octaveOffset < 0 && renderOctaveDots(Math.abs(jp.octaveOffset), 'below', dotColor)}
              </div>
            );
          })}
        </div>

        {/* Augmentation dot or prolongation dashes */}
        {hasAugDot && <span className="ml-0.5 text-sm font-bold leading-none">.</span>}
        {Array.from({ length: dashCount }).map((_, i) => (
          <span key={i} className="ml-1 text-base font-semibold leading-none opacity-80">
            –
          </span>
        ))}
      </div>

      {/* Eighth / Sixteenth rhythm underlines */}
      {underlines > 0 && (
        <div className="mt-1 flex w-full min-w-[14px] flex-col gap-[2px]">
          {Array.from({ length: underlines }).map((_, i) => (
            <span key={i} className={`block h-[1.5px] w-full ${underlineColor}`} />
          ))}
        </div>
      )}

      {/* Optional keyboard key hint */}
      {showKeyHints && (
        <span
          className={`mt-1 h-3 text-[10px] font-semibold leading-none ${
            paperTheme === 'parchment' ? 'text-amber-800/80' : 'text-eorzea-aether/85'
          }`}
        >
          {keyHint ?? ''}
        </span>
      )}
    </div>
  );
}

interface JianpuMeasureBoxProps {
  score: ParsedScore;
  measure: ScoreMeasure;
  measureNotes: ReadonlyArray<IndexedMeasureNote> | undefined;
  selectedTrackIds: string[];
  isGrand: boolean;
  effectiveFifths: number;
  jianpuKeyMode: JianpuKeyMode;
  ffxivRangeMode: boolean;
  showKeyHints: boolean;
  keybindings: KeybindingConfig;
  baseOctave: number;
  transpose: number;
  paperTheme: 'dark' | 'parchment';
  isActiveMeasure: boolean;
  activePlayheadMs: number;
  inLoopRange: boolean;
  onSeekMeasure: (measureNumber: number) => void;
}

const JianpuMeasureBox = memo(function JianpuMeasureBox(props: JianpuMeasureBoxProps) {
  const {
    score,
    measure,
    measureNotes,
    selectedTrackIds,
    isGrand,
    effectiveFifths,
    jianpuKeyMode,
    ffxivRangeMode,
    showKeyHints,
    keybindings,
    baseOctave,
    transpose,
    paperTheme,
    isActiveMeasure,
    activePlayheadMs,
    inLoopRange,
    onSeekMeasure,
  } = props;

  const upperEvents = useMemo(
    () =>
      quantizeMeasure(
        score,
        measure,
        selectedTrackIds,
        isGrand ? 1 : 'all',
        ffxivRangeMode,
        measureNotes ?? []
      ),
    [score, measure, selectedTrackIds, isGrand, ffxivRangeMode, measureNotes]
  );

  const lowerEvents = useMemo(
    () =>
      isGrand
        ? quantizeMeasure(
            score,
            measure,
            selectedTrackIds,
            2,
            ffxivRangeMode,
            measureNotes ?? []
          )
        : [],
    [score, measure, selectedTrackIds, isGrand, ffxivRangeMode, measureNotes]
  );

  return (
    <button
      type="button"
      onClick={() => onSeekMeasure(measure.number)}
      data-measure={measure.number}
      className={`relative flex flex-col justify-between border-r px-2.5 py-2 text-left transition-colors duration-150 ${
        paperTheme === 'parchment'
          ? isActiveMeasure
            ? 'border-amber-500/70 bg-amber-100/75 ring-1 ring-amber-500/60'
            : inLoopRange
              ? 'border-stone-300 bg-amber-50/70 hover:bg-amber-100/40'
              : 'border-stone-300 hover:bg-stone-200/40'
          : isActiveMeasure
            ? 'border-eorzea-gold/60 bg-eorzea-gold/10 ring-1 ring-eorzea-gold/55'
            : inLoopRange
              ? 'border-eorzea-border/80 bg-eorzea-aether/5 hover:bg-eorzea-elevated/60'
              : 'border-eorzea-border/70 hover:bg-eorzea-surface/70'
      }`}
    >
      <span
        className={`mb-1 text-[10px] font-semibold tabular-nums ${
          paperTheme === 'parchment' ? 'text-stone-500' : 'text-eorzea-muted'
        }`}
      >
        {measure.number}
      </span>

      {/* Primary / Right-hand row */}
      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
        {upperEvents.map((ev, idx) => {
          const isNow =
            isActiveMeasure &&
            activePlayheadMs >= ev.startMs - 40 &&
            activePlayheadMs <= ev.endMs + 40;
          return (
            <JianpuEventToken
              key={`u-${idx}`}
              ev={ev}
              effectiveFifths={effectiveFifths}
              keyMode={jianpuKeyMode}
              isActive={isNow}
              showKeyHints={showKeyHints}
              keybindings={keybindings}
              baseOctave={baseOctave}
              transpose={transpose}
              paperTheme={paperTheme}
            />
          );
        })}
      </div>

      {/* Lower / Left-hand row for Grand Staff */}
      {isGrand && (
        <div
          className={`mt-2 flex flex-wrap items-center gap-x-1.5 gap-y-1 border-t pt-1.5 ${
            paperTheme === 'parchment' ? 'border-stone-300/80' : 'border-eorzea-border/50'
          }`}
        >
          {lowerEvents.map((ev, idx) => {
            const isNow =
              isActiveMeasure &&
              activePlayheadMs >= ev.startMs - 40 &&
              activePlayheadMs <= ev.endMs + 40;
            return (
              <JianpuEventToken
                key={`l-${idx}`}
                ev={ev}
                effectiveFifths={effectiveFifths}
                keyMode={jianpuKeyMode}
                isActive={isNow}
                showKeyHints={showKeyHints}
                keybindings={keybindings}
                baseOctave={baseOctave}
                transpose={transpose}
                paperTheme={paperTheme}
              />
            );
          })}
        </div>
      )}
    </button>
  );
});

export function JianpuView(props: JianpuViewProps) {
  const {
    score,
    selectedTrackIds,
    playheadMs,
    ffxivRangeMode,
    jianpuKeyMode,
    manualKeyFifths,
    showKeyHints,
    keybindings,
    baseOctave,
    transpose,
    paperTheme,
    loopEnabled,
    loopStartMeasure,
    loopEndMeasure,
    onSeekMeasure,
  } = props;

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const lastScrolledMeasureRef = useRef<number>(-1);

  const isGrand = useMemo(
    () => resolveStaffMode(score, selectedTrackIds).mode === 'grand',
    [score, selectedTrackIds]
  );

  const notesByMeasure = useMemo(
    () => indexNotesByMeasure(score, selectedTrackIds),
    [score, selectedTrackIds]
  );

  const activeMeasure = useMemo(() => findMeasureAtMs(score, playheadMs), [score, playheadMs]);
  const initialFifths =
    jianpuKeyMode === 'fixed'
      ? 0
      : manualKeyFifths !== null
        ? manualKeyFifths
        : (score.measures[0]?.fifths ?? 0);

  useEffect(() => {
    if (activeMeasure === lastScrolledMeasureRef.current) return;
    lastScrolledMeasureRef.current = activeMeasure;
    const el = scrollRef.current?.querySelector(`[data-measure="${activeMeasure}"]`);
    if (el instanceof HTMLElement) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [activeMeasure]);

  return (
    <div
      ref={scrollRef}
      className={`h-full w-full overflow-y-auto px-4 py-4 ${
        paperTheme === 'parchment' ? 'bg-[#F7F3EA] text-[#1B2233]' : 'bg-[#0C1221] text-eorzea-ivory'
      }`}
    >
      {/* Jianpu Traditional Notation Header */}
      <div
        className={`mb-4 flex flex-wrap items-baseline justify-between gap-2 border-b pb-2.5 ${
          paperTheme === 'parchment' ? 'border-stone-300' : 'border-eorzea-border/60'
        }`}
      >
        <div className="flex flex-wrap items-baseline gap-4">
          <h3 className="font-display text-base font-bold tracking-tight">{score.title}</h3>
          <span
            className={`text-sm font-bold tabular-nums ${
              paperTheme === 'parchment' ? 'text-amber-800' : 'text-eorzea-goldBright'
            }`}
          >
            1 = {fifthsToKeyLabel(initialFifths)}{' '}
            <span className="text-xs font-normal opacity-75">
              ({jianpuKeyMode === 'fixed' ? '固定調' : '首調'})
            </span>
          </span>
          <span className="text-xs font-semibold tabular-nums opacity-80">
            {score.measures[0]?.numerator ?? 4}/{score.measures[0]?.denominator ?? 4}
          </span>
          <span className="text-xs tabular-nums opacity-80">♩ = {score.defaultBpm}</span>
        </div>
        <span
          className={`text-xs ${
            paperTheme === 'parchment' ? 'text-stone-500' : 'text-eorzea-muted'
          }`}
        >
          點擊小節可跳轉
        </span>
      </div>

      {/* Container-aware Measure Bar Grid */}
      <div
        className={`grid border-t border-l ${
          paperTheme === 'parchment' ? 'border-stone-300' : 'border-eorzea-border/70'
        }`}
        style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(195px, 1fr))' }}
      >
        {score.measures.map((m) => {
          const effectiveFifths =
            jianpuKeyMode === 'fixed'
              ? 0
              : manualKeyFifths !== null
                ? manualKeyFifths
                : m.fifths;
          const inLoopRange =
            loopEnabled && m.number >= loopStartMeasure && m.number <= loopEndMeasure;

          const isActiveMeasure = m.number === activeMeasure;

          return (
            <JianpuMeasureBox
              key={m.number}
              score={score}
              measure={m}
              measureNotes={notesByMeasure.get(m.number)}
              selectedTrackIds={selectedTrackIds}
              isGrand={isGrand}
              effectiveFifths={effectiveFifths}
              jianpuKeyMode={jianpuKeyMode}
              ffxivRangeMode={ffxivRangeMode}
              showKeyHints={showKeyHints}
              keybindings={keybindings}
              baseOctave={baseOctave}
              transpose={transpose}
              paperTheme={paperTheme}
              isActiveMeasure={isActiveMeasure}
              activePlayheadMs={isActiveMeasure ? playheadMs : -1}
              inLoopRange={inLoopRange}
              onSeekMeasure={onSeekMeasure}
            />
          );
        })}
      </div>
    </div>
  );
}
