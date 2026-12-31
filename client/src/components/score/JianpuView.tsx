import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  fifthsToKeyLabel,
  findMeasureAtMs,
  type JianpuKeyMode,
  type ParsedScore,
} from '@muse-sync/shared';
import type { KeybindingConfig } from '../../input/keyboardMap.js';
import {
  buildJianpuMeasureLayouts,
  JIANPU_DENSITY_SPECS,
  packMeasuresIntoSystems,
  type JianpuBeatGroup,
  type JianpuDensity,
  type JianpuDensitySpec,
  type JianpuRenderedPitch,
  type JianpuSlotCell,
  type JianpuSystemMeasureBox,
  type JianpuSystemRow,
} from '../../score/jianpuLayout.js';
import { indexNotesByMeasure, resolveStaffMode } from '../../score/notationQuantizer.js';

export interface JianpuViewProps {
  score: ParsedScore;
  selectedTrackIds: string[];
  getPlayheadMs: () => number;
  ffxivRangeMode: boolean;
  jianpuKeyMode: JianpuKeyMode;
  manualKeyFifths: number | null;
  density: JianpuDensity;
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

interface PlayheadAnchor {
  timeMs: number;
  x: number;
}

interface CellHighlightHandle {
  startMs: number;
  endMs: number;
  el: HTMLElement;
}

interface MeasureHitBox {
  measureNumber: number;
  x: number;
  width: number;
}

interface RenderedSystemMeta {
  systemIndex: number;
  anchors: PlayheadAnchor[];
  cellHandles: CellHighlightHandle[];
  measures: MeasureHitBox[];
  playheadEl: HTMLDivElement | null;
  activeMeasureEl: HTMLDivElement | null;
  rowEl: HTMLDivElement | null;
}

const GRAND_LEFT_GUTTER = 16;
const MANUAL_SCROLL_PAUSE_MS = 3800;

function interpolateAnchorX(anchors: PlayheadAnchor[], timeMs: number): number {
  if (anchors.length === 0) return 0;
  if (timeMs <= anchors[0].timeMs) return anchors[0].x;
  const last = anchors[anchors.length - 1];
  if (timeMs >= last.timeMs) return last.x;

  let lo = 0;
  let hi = anchors.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (anchors[mid].timeMs <= timeMs) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const a = anchors[lo];
  const b = anchors[hi];
  const span = b.timeMs - a.timeMs;
  if (span <= 0.001) return b.x;
  const t = Math.max(0, Math.min(1, (timeMs - a.timeMs) / span));
  return a.x + (b.x - a.x) * t;
}

function renderOctaveDots(
  count: number,
  dotSizePx: number,
  dotColorClass: string,
  extraClass = ''
) {
  if (count <= 0) return null;
  const clamped = Math.min(3, count);
  return (
    <span className={`flex flex-col items-center justify-center gap-[1.5px] leading-none ${extraClass}`}>
      {Array.from({ length: clamped }).map((_, i) => (
        <span
          key={i}
          className={`jianpu-dot block rounded-full ${dotColorClass}`}
          style={{ width: dotSizePx, height: dotSizePx }}
        />
      ))}
    </span>
  );
}

interface PitchGlyphProps {
  pitch: JianpuRenderedPitch;
  fontSizePx: number;
  accidentalPx: number;
  showAboveDots: boolean;
  showBelowDots: boolean;
  dotSizePx: number;
  dotColorClass: string;
}

function PitchGlyph(props: PitchGlyphProps) {
  const {
    pitch,
    fontSizePx,
    accidentalPx,
    showAboveDots,
    showBelowDots,
    dotSizePx,
    dotColorClass,
  } = props;

  return (
    <span className="flex flex-col items-center leading-none">
      {showAboveDots &&
        pitch.octaveOffset > 0 &&
        renderOctaveDots(pitch.octaveOffset, dotSizePx, dotColorClass, 'mb-[2px]')}
      <span
        className="relative inline-flex items-start font-sans font-bold leading-none tabular-nums"
        style={{ fontSize: fontSizePx }}
      >
        {pitch.accidental && (
          <sup
            className="-mt-[1px] mr-[0.5px] font-bold leading-none"
            style={{ fontSize: accidentalPx }}
          >
            {pitch.accidental === '#' ? '♯' : '♭'}
          </sup>
        )}
        <span>{pitch.degree}</span>
      </span>
      {showBelowDots &&
        pitch.octaveOffset < 0 &&
        renderOctaveDots(Math.abs(pitch.octaveOffset), dotSizePx, dotColorClass, 'mt-[1.5px]')}
    </span>
  );
}

interface JianpuStaffCellProps {
  cell: JianpuSlotCell;
  spec: JianpuDensitySpec;
  showKeyHints: boolean;
  isParchment: boolean;
  connectLeft1: boolean;
  connectRight1: boolean;
  connectLeft2: boolean;
  connectRight2: boolean;
  isAnchorColumn: boolean;
  colTimeMs: number;
}

function JianpuStaffCell(props: JianpuStaffCellProps) {
  const {
    cell,
    spec,
    showKeyHints,
    isParchment,
    connectLeft1,
    connectRight1,
    connectLeft2,
    connectRight2,
    isAnchorColumn,
    colTimeMs,
  } = props;

  const dotColorClass = isParchment ? 'bg-[#1B2233]' : 'bg-[#EAE4D7]';
  const underlineColorClass = isParchment ? 'bg-[#334155]' : 'bg-[#D6CFC0]';
  const restTextClass = isParchment ? 'text-stone-400' : 'text-eorzea-muted/65';
  const dashTextClass = isParchment ? 'text-stone-500' : 'text-eorzea-muted/85';
  const keyHintColorClass = isParchment ? 'text-amber-800/85' : 'text-eorzea-aether/85';

  const isInteractiveCell = cell.kind !== 'hold';
  const hasLine1 = cell.underlines >= 1;
  const hasLine2 = cell.underlines >= 2;
  const isChord = cell.kind === 'note' && cell.pitches.length > 1;
  const bottomPitch = cell.kind === 'note' ? cell.pitches[cell.pitches.length - 1] : null;
  const lowerDotsCount = bottomPitch && bottomPitch.octaveOffset < 0 ? Math.abs(bottomPitch.octaveOffset) : 0;

  const upperBandMinH = spec.upperDotsHeightPx + spec.digitPx + 2;

  return (
    <div
      data-jp-col={isAnchorColumn ? String(colTimeMs) : undefined}
      data-jp-cell={isInteractiveCell ? cell.cellId : undefined}
      data-start-ms={isInteractiveCell ? String(cell.startMs) : undefined}
      data-end-ms={isInteractiveCell ? String(cell.endMs) : undefined}
      className="relative flex flex-col items-center rounded-[3px] px-[2px] py-[1px] transition-colors duration-100"
    >
      {/* Digit + High Octave Dots + Stacked Chord Band (baseline-aligned at bottom) */}
      <div
        className="flex items-end justify-center"
        style={{ minHeight: upperBandMinH }}
      >
        {cell.kind === 'hold' && (
          <span aria-hidden="true" className="inline-block" style={{ height: spec.digitPx }} />
        )}

        {cell.kind === 'rest' && (
          <span
            className={`inline-flex items-baseline font-sans font-semibold leading-none tabular-nums ${restTextClass}`}
            style={{ fontSize: spec.digitPx }}
          >
            <span>0</span>
            {cell.hasAugDot && (
              <span className="ml-[1px] font-bold" style={{ fontSize: Math.max(11, spec.digitPx - 4) }}>
                ·
              </span>
            )}
          </span>
        )}

        {cell.kind === 'dash' && (
          <span
            className={`inline-flex items-center justify-center font-sans font-semibold leading-none ${dashTextClass}`}
            style={{ fontSize: spec.digitPx, height: spec.digitPx }}
          >
            –
          </span>
        )}

        {cell.kind === 'note' && (
          <span className="inline-flex items-end">
            <span className="flex flex-col items-center gap-[2px]">
              {cell.pitches.map((pitch, idx) => {
                const isBottom = idx === cell.pitches.length - 1;
                const isTop = idx === 0;
                return (
                  <PitchGlyph
                    key={pitch.noteId}
                    pitch={pitch}
                    fontSizePx={isChord ? spec.chordDigitPx : spec.digitPx}
                    accidentalPx={spec.accidentalPx}
                    showAboveDots={isTop || !isBottom}
                    showBelowDots={!isBottom}
                    dotSizePx={spec.dotSizePx}
                    dotColorClass={dotColorClass}
                  />
                );
              })}
            </span>
            {cell.hasAugDot && (
              <span
                className="ml-[1px] self-end font-bold leading-none"
                style={{ fontSize: Math.max(12, spec.digitPx - 3), marginBottom: 1 }}
              >
                ·
              </span>
            )}
          </span>
        )}
      </div>

      {/* Connected Beat Underlines Band (directly below digits, above low-octave dots) */}
      <div
        className="relative w-full"
        style={{ height: spec.underlineBandHeightPx }}
        aria-hidden="true"
      >
        {hasLine1 && (
          <span
            className={`jianpu-underline absolute block ${underlineColorClass} ${
              cell.kind === 'rest' ? 'opacity-55' : ''
            }`}
            style={{
              top: 2,
              height: spec.underlineThicknessPx,
              left: connectLeft1 ? -2 : 3,
              right: connectRight1 ? -2 : 3,
            }}
          />
        )}
        {hasLine2 && (
          <span
            className={`jianpu-underline absolute block ${underlineColorClass} ${
              cell.kind === 'rest' ? 'opacity-55' : ''
            }`}
            style={{
              top: 2 + spec.underlineThicknessPx + 2,
              height: spec.underlineThicknessPx,
              left: connectLeft2 ? -2 : 3,
              right: connectRight2 ? -2 : 3,
            }}
          />
        )}
      </div>

      {/* Lower Octave Dots Band (strictly below underlines per Jianpu engraving rules) */}
      <div
        className="flex items-start justify-center"
        style={{ height: spec.lowerDotsHeightPx }}
      >
        {lowerDotsCount > 0 && renderOctaveDots(lowerDotsCount, spec.dotSizePx, dotColorClass)}
      </div>

      {/* Optional Keyboard Key Hint Band */}
      {showKeyHints && (
        <span
          className={`jianpu-keyhint flex items-center justify-center whitespace-nowrap font-medium leading-none tabular-nums ${keyHintColorClass}`}
          style={{ height: spec.keyHintHeightPx, fontSize: spec.keyHintPx }}
        >
          {cell.keyHint ?? ''}
        </span>
      )}
    </div>
  );
}

interface JianpuBeatGridProps {
  beat: JianpuBeatGroup;
  isGrand: boolean;
  spec: JianpuDensitySpec;
  showKeyHints: boolean;
  isParchment: boolean;
}

function JianpuBeatGrid(props: JianpuBeatGridProps) {
  const { beat, isGrand, spec, showKeyHints, isParchment } = props;
  const cols = beat.columns;

  const gridTemplateColumns = cols.map((c) => `minmax(${c.minWidth}px, 1fr)`).join(' ');

  return (
    <div
      className="grid items-end"
      style={{
        gridTemplateColumns,
        columnGap: 0,
        flexGrow: beat.weight,
        flexShrink: 1,
        flexBasis: 0,
      }}
    >
      {/* Upper / Primary Staff Row */}
      {cols.map((col, idx) => {
        const prevU = idx > 0 ? cols[idx - 1].upper.underlines : 0;
        const nextU = idx < cols.length - 1 ? cols[idx + 1].upper.underlines : 0;
        return (
          <JianpuStaffCell
            key={`u-${col.slot}`}
            cell={col.upper}
            spec={spec}
            showKeyHints={showKeyHints}
            isParchment={isParchment}
            connectLeft1={col.upper.underlines >= 1 && prevU >= 1}
            connectRight1={col.upper.underlines >= 1 && nextU >= 1}
            connectLeft2={col.upper.underlines >= 2 && prevU >= 2}
            connectRight2={col.upper.underlines >= 2 && nextU >= 2}
            isAnchorColumn={true}
            colTimeMs={col.timeMs}
          />
        );
      })}

      {/* Grand Staff Hand Separator + Lower Staff Row (sharing exact same column tracks!) */}
      {isGrand && (
        <>
          <div
            aria-hidden="true"
            className={`col-span-full my-1 h-px ${
              isParchment ? 'bg-stone-300/75' : 'bg-eorzea-border/55'
            }`}
          />
          {cols.map((col, idx) => {
            const cell = col.lower!;
            const prevL = idx > 0 ? (cols[idx - 1].lower?.underlines ?? 0) : 0;
            const nextL = idx < cols.length - 1 ? (cols[idx + 1].lower?.underlines ?? 0) : 0;
            return (
              <JianpuStaffCell
                key={`l-${col.slot}`}
                cell={cell}
                spec={spec}
                showKeyHints={showKeyHints}
                isParchment={isParchment}
                connectLeft1={cell.underlines >= 1 && prevL >= 1}
                connectRight1={cell.underlines >= 1 && nextL >= 1}
                connectLeft2={cell.underlines >= 2 && prevL >= 2}
                connectRight2={cell.underlines >= 2 && nextL >= 2}
                isAnchorColumn={false}
                colTimeMs={col.timeMs}
              />
            );
          })}
        </>
      )}
    </div>
  );
}

interface JianpuMeasureCellViewProps {
  box: JianpuSystemMeasureBox;
  isGrand: boolean;
  spec: JianpuDensitySpec;
  showKeyHints: boolean;
  isParchment: boolean;
  inLoop: boolean;
  onSeekMeasure: (measureNumber: number) => void;
}

function JianpuMeasureCellView(props: JianpuMeasureCellViewProps) {
  const { box, isGrand, spec, showKeyHints, isParchment, inLoop, onSeekMeasure } = props;
  const { data, width, scale, innerWidth, useCompactSpacing, isFirstInSystem } = box;
  const m = data.measure;

  const padX = useCompactSpacing ? spec.compactMeasurePadX : spec.measurePadX;
  const beatGap = useCompactSpacing ? spec.compactBeatGap : spec.beatGap;

  const barlineColor = isParchment ? 'border-stone-400/90' : 'border-eorzea-border/90';
  const finalBarBg = isParchment ? 'bg-[#1B2233]' : 'bg-[#EAE4D7]';

  return (
    <button
      type="button"
      data-jp-measure={m.number}
      data-measure={m.number}
      onClick={() => onSeekMeasure(m.number)}
      title={`跳至第 ${m.number} 小節`}
      style={{ width }}
      className={`group relative shrink-0 overflow-hidden pt-5 pb-2.5 text-left transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 ${
        isFirstInSystem ? `border-l ${barlineColor}` : ''
      } ${data.isLastInScore ? '' : `border-r ${barlineColor}`} ${
        isParchment
          ? inLoop
            ? 'bg-amber-200/35 hover:bg-amber-200/55 focus-visible:ring-amber-600'
            : 'hover:bg-stone-300/30 focus-visible:ring-amber-600'
          : inLoop
            ? 'bg-eorzea-aether/10 hover:bg-eorzea-aether/15 focus-visible:ring-eorzea-gold'
            : 'hover:bg-eorzea-surface/55 focus-visible:ring-eorzea-gold'
      }`}
    >
      {/* Measure Number */}
      <span
        className={`pointer-events-none absolute top-1 left-1.5 text-[11px] font-medium leading-none tabular-nums transition-colors duration-150 ${
          isParchment
            ? 'text-stone-500 group-hover:text-stone-800'
            : 'text-eorzea-muted/80 group-hover:text-eorzea-goldBright'
        }`}
      >
        {m.number}
      </span>

      {/* Final Double Barline (thin + thick) on the last measure of the score */}
      {data.isLastInScore && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-0 right-0 bottom-0 flex items-stretch gap-[2.5px]"
        >
          <span className={`w-[1px] ${finalBarBg} opacity-75`} />
          <span className={`w-[3px] ${finalBarBg}`} />
        </span>
      )}

      {/* Strictly Non-Wrapping Beat Row (auto-scales proportionally only when a single measure overflows) */}
      <div
        className="flex flex-nowrap items-center"
        style={{
          width: scale < 1 ? innerWidth : '100%',
          paddingLeft: padX,
          paddingRight: data.isLastInScore ? padX + 5 : padX,
          gap: beatGap,
          transform: scale < 1 ? `scale(${scale})` : undefined,
          transformOrigin: scale < 1 ? 'left center' : undefined,
        }}
      >
        {/* Inline Mid-Song Key / Time Signature Change Marker */}
        {(data.showKeyChange || data.showTimeChange) && (
          <div
            className={`flex shrink-0 flex-col items-center justify-center pr-1 text-[11px] font-bold leading-tight tabular-nums ${
              isParchment ? 'text-amber-800' : 'text-eorzea-goldBright'
            }`}
          >
            {data.showKeyChange && <span>1={fifthsToKeyLabel(data.effectiveFifths)}</span>}
            {data.showTimeChange && (
              <span>
                {m.numerator}/{m.denominator}
              </span>
            )}
          </div>
        )}

        {data.beats.map((beat) => (
          <JianpuBeatGrid
            key={beat.beatIndex}
            beat={beat}
            isGrand={isGrand}
            spec={spec}
            showKeyHints={showKeyHints}
            isParchment={isParchment}
          />
        ))}
      </div>
    </button>
  );
}

interface JianpuSystemRowViewProps {
  system: JianpuSystemRow;
  isGrand: boolean;
  spec: JianpuDensitySpec;
  showKeyHints: boolean;
  paperTheme: 'dark' | 'parchment';
  loopEnabled: boolean;
  loopStartMeasure: number;
  loopEndMeasure: number;
  forceRender: boolean;
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  onRegisterMeta: (systemIndex: number, meta: RenderedSystemMeta | null) => void;
  onSeekMeasure: (measureNumber: number) => void;
}

const JianpuSystemRowView = memo(function JianpuSystemRowView(props: JianpuSystemRowViewProps) {
  const {
    system,
    isGrand,
    spec,
    showKeyHints,
    paperTheme,
    loopEnabled,
    loopStartMeasure,
    loopEndMeasure,
    forceRender,
    scrollContainerRef,
    onRegisterMeta,
    onSeekMeasure,
  } = props;

  const rowRef = useRef<HTMLDivElement | null>(null);
  const playheadRef = useRef<HTMLDivElement | null>(null);
  const activeMeasureRef = useRef<HTMLDivElement | null>(null);

  const [hasEnteredViewport, setHasEnteredViewport] = useState(
    () => forceRender || system.index < 6
  );
  const shouldRender = hasEnteredViewport || forceRender;

  useEffect(() => {
    if (hasEnteredViewport) return;
    const node = rowRef.current;
    if (!node) return;
    if (typeof IntersectionObserver === 'undefined') {
      setHasEnteredViewport(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setHasEnteredViewport(true);
          observer.disconnect();
        }
      },
      {
        root: scrollContainerRef.current,
        rootMargin: '560px 0px',
      }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasEnteredViewport, scrollContainerRef]);

  // Measure exact rendered column centers & measure boxes for 60fps playhead interpolation
  useLayoutEffect(() => {
    if (!shouldRender) return;
    const rowEl = rowRef.current;
    if (!rowEl) return;

    const rowRect = rowEl.getBoundingClientRect();
    const anchors: PlayheadAnchor[] = [];
    const cellHandles: CellHighlightHandle[] = [];
    const measureBoxes: MeasureHitBox[] = [];

    const measureNodes = rowEl.querySelectorAll<HTMLElement>('[data-jp-measure]');
    measureNodes.forEach((mEl) => {
      const mNum = Number(mEl.dataset.jpMeasure);
      const mRect = mEl.getBoundingClientRect();
      const relX = mRect.left - rowRect.left;
      measureBoxes.push({
        measureNumber: mNum,
        x: relX,
        width: mRect.width,
      });

      const colNodes = mEl.querySelectorAll<HTMLElement>('[data-jp-col]');
      let prevX = relX + 4;
      colNodes.forEach((cEl) => {
        const timeMs = Number(cEl.dataset.jpCol);
        if (!Number.isFinite(timeMs)) return;
        const cRect = cEl.getBoundingClientRect();
        const cx = Math.max(prevX, cRect.left - rowRect.left + cRect.width / 2);
        prevX = cx;
        if (anchors.length === 0 || timeMs > anchors[anchors.length - 1].timeMs + 0.5) {
          anchors.push({ timeMs, x: cx });
        }
      });

      const cellNodes = mEl.querySelectorAll<HTMLElement>('[data-jp-cell]');
      cellNodes.forEach((cellEl) => {
        const sMs = Number(cellEl.dataset.startMs);
        const eMs = Number(cellEl.dataset.endMs);
        if (Number.isFinite(sMs) && Number.isFinite(eMs)) {
          cellHandles.push({ startMs: sMs, endMs: eMs, el: cellEl });
        }
      });
    });

    // Stitch end-of-row anchor so the playhead glides smoothly through the final beat to the barline
    const lastMeasureBox = measureBoxes[measureBoxes.length - 1];
    if (lastMeasureBox) {
      const endX = lastMeasureBox.x + lastMeasureBox.width - 4;
      const prev = anchors[anchors.length - 1];
      if (!prev || system.endMs > prev.timeMs + 0.5) {
        anchors.push({
          timeMs: system.endMs,
          x: prev ? Math.max(prev.x, endX) : endX,
        });
      }
    }

    onRegisterMeta(system.index, {
      systemIndex: system.index,
      anchors,
      cellHandles,
      measures: measureBoxes,
      playheadEl: playheadRef.current,
      activeMeasureEl: activeMeasureRef.current,
      rowEl,
    });

    return () => {
      onRegisterMeta(system.index, null);
    };
  }, [shouldRender, system, isGrand, spec, showKeyHints, paperTheme, onRegisterMeta]);

  const isParchment = paperTheme === 'parchment';
  const estimatedHeight = isGrand
    ? (spec.upperDotsHeightPx +
        spec.digitPx +
        spec.underlineBandHeightPx +
        spec.lowerDotsHeightPx +
        (showKeyHints ? spec.keyHintHeightPx : 0) +
        12) *
        2 +
      38
    : spec.upperDotsHeightPx +
      spec.digitPx +
      spec.underlineBandHeightPx +
      spec.lowerDotsHeightPx +
      (showKeyHints ? spec.keyHintHeightPx : 0) +
      36;

  return (
    <div
      ref={rowRef}
      data-system-index={system.index}
      className="relative select-none"
      style={{ width: system.totalWidth, minHeight: shouldRender ? undefined : estimatedHeight }}
    >
      {/* Active Measure Highlight Overlay (GPU-moved via rAF, zero React re-render) */}
      <div
        ref={activeMeasureRef}
        aria-hidden="true"
        className={`pointer-events-none absolute top-0 bottom-0 left-0 z-[1] rounded-sm border-t-2 will-change-transform ${
          isParchment
            ? 'border-amber-600/85 bg-amber-300/20'
            : 'border-eorzea-gold/85 bg-eorzea-gold/[0.08]'
        }`}
        style={{ opacity: 0, width: 0, transform: 'translate3d(0px, 0, 0)' }}
      />

      {shouldRender ? (
        <div className="relative z-[2] flex flex-nowrap items-stretch">
          {/* Grand Staff Left Brace Connector */}
          {isGrand && (
            <div
              aria-hidden="true"
              className="flex shrink-0 items-stretch py-3 pr-1"
              style={{ width: GRAND_LEFT_GUTTER }}
            >
              <svg
                viewBox="0 0 12 100"
                preserveAspectRatio="none"
                className={`h-full w-full ${isParchment ? 'text-[#1B2233]/75' : 'text-[#EAE4D7]/70'}`}
              >
                <path
                  d="M 10 2 C 4 2, 5 28, 5 42 C 5 47, 3 49.5, 1 50 C 3 50.5, 5 53, 5 58 C 5 72, 4 98, 10 98"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                />
              </svg>
            </div>
          )}

          {system.measures.map((box) => {
            const mNum = box.data.measure.number;
            const inLoop = loopEnabled && mNum >= loopStartMeasure && mNum <= loopEndMeasure;
            return (
              <JianpuMeasureCellView
                key={mNum}
                box={box}
                isGrand={isGrand}
                spec={spec}
                showKeyHints={showKeyHints}
                isParchment={isParchment}
                inLoop={inLoop}
                onSeekMeasure={onSeekMeasure}
              />
            );
          })}
        </div>
      ) : (
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute inset-x-4 top-1/2 h-px -translate-y-1/2 ${
            isParchment ? 'bg-stone-300/70' : 'bg-eorzea-border/40'
          }`}
        />
      )}

      {/* 60fps Smooth Vertical Playhead Cursor (GPU translate3d, zero reflow) */}
      <div
        ref={playheadRef}
        aria-hidden="true"
        className="pointer-events-none absolute top-2 bottom-1.5 left-0 z-[3] -ml-[1px] w-[2px] will-change-transform"
        style={{
          opacity: 0,
          transform: 'translate3d(0px, 0, 0)',
        }}
      >
        <div
          className={`h-full w-full rounded-full ${
            isParchment
              ? 'bg-[#C2410C] shadow-[0_0_8px_rgba(194,65,12,0.45)]'
              : 'bg-eorzea-aether shadow-[0_0_10px_rgba(93,217,232,0.85)]'
          }`}
        />
        <span
          className={`absolute -top-1 left-1/2 h-2 w-2 -translate-x-1/2 rotate-45 ${
            isParchment ? 'bg-[#C2410C]' : 'bg-eorzea-aether'
          }`}
        />
      </div>
    </div>
  );
});

export function JianpuView(props: JianpuViewProps) {
  const {
    score,
    selectedTrackIds,
    getPlayheadMs,
    ffxivRangeMode,
    jianpuKeyMode,
    manualKeyFifths,
    density,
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
  const sheetStageRef = useRef<HTMLDivElement | null>(null);
  const [sheetWidth, setSheetWidth] = useState<number>(0);
  const [forcedSystemIdx, setForcedSystemIdx] = useState<number>(0);
  const [manualScrollNotice, setManualScrollNotice] = useState(false);

  const getPlayheadMsRef = useRef(getPlayheadMs);
  getPlayheadMsRef.current = getPlayheadMs;

  const systemMetaMapRef = useRef<Map<number, RenderedSystemMeta>>(new Map());
  const userManualScrollUntilRef = useRef<number>(0);
  const activeSystemIdxRef = useRef<number>(-1);
  const activeMeasureNumRef = useRef<number>(-1);
  const lastScrolledSystemIdxRef = useRef<number>(-1);
  const highlightedElsRef = useRef<Set<HTMLElement>>(new Set());

  const spec = JIANPU_DENSITY_SPECS[density];

  // Track responsive sheet stage width (handles sidebar toggles, Focus Mode, window resize)
  useEffect(() => {
    const el = sheetStageRef.current;
    if (!el) return;

    const updateWidth = () => {
      const w = Math.floor(el.clientWidth);
      if (w >= 260) {
        setSheetWidth((prev) => (Math.abs(prev - w) >= 4 ? w : prev));
      }
    };
    updateWidth();

    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(updateWidth);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const isGrand = useMemo(
    () => resolveStaffMode(score, selectedTrackIds).mode === 'grand',
    [score, selectedTrackIds]
  );

  const notesByMeasure = useMemo(
    () => indexNotesByMeasure(score, selectedTrackIds),
    [score, selectedTrackIds]
  );

  const measureLayouts = useMemo(
    () =>
      buildJianpuMeasureLayouts({
        score,
        selectedTrackIds,
        notesByMeasure,
        isGrand,
        ffxivRangeMode,
        jianpuKeyMode,
        manualKeyFifths,
        showKeyHints,
        keybindings,
        baseOctave,
        transpose,
        density,
      }),
    [
      score,
      selectedTrackIds,
      notesByMeasure,
      isGrand,
      ffxivRangeMode,
      jianpuKeyMode,
      manualKeyFifths,
      showKeyHints,
      keybindings,
      baseOctave,
      transpose,
      density,
    ]
  );

  const systems = useMemo(
    () =>
      sheetWidth > 0
        ? packMeasuresIntoSystems(measureLayouts, sheetWidth, 4, isGrand ? GRAND_LEFT_GUTTER : 0)
        : [],
    [measureLayouts, sheetWidth, isGrand]
  );

  const measureToSystemIndex = useMemo(() => {
    const map = new Map<number, number>();
    for (const sys of systems) {
      for (const box of sys.measures) {
        map.set(box.data.measure.number, sys.index);
      }
    }
    return map;
  }, [systems]);

  const handleRegisterMeta = useCallback(
    (systemIndex: number, meta: RenderedSystemMeta | null) => {
      if (meta) {
        systemMetaMapRef.current.set(systemIndex, meta);
      } else {
        systemMetaMapRef.current.delete(systemIndex);
      }
    },
    []
  );

  const scrollToSystem = useCallback((systemIndex: number, instant = false) => {
    const container = scrollRef.current;
    const meta = systemMetaMapRef.current.get(systemIndex);
    const rowEl =
      meta?.rowEl ??
      (container?.querySelector(`[data-system-index="${systemIndex}"]`) as HTMLElement | null);
    if (!container || !rowEl) return;

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    const containerRect = container.getBoundingClientRect();
    const rowRect = rowEl.getBoundingClientRect();
    const targetTop =
      container.scrollTop + (rowRect.top - containerRect.top) - container.clientHeight * 0.26;
    const clampedTop = Math.max(0, targetTop);

    if (Math.abs(container.scrollTop - clampedTop) < 12) return;

    container.scrollTo({
      top: clampedTop,
      behavior: instant || prefersReducedMotion ? 'auto' : 'smooth',
    });
  }, []);

  // Pause auto-scroll cleanly while the user manually browses the score
  useEffect(() => {
    const container = scrollRef.current;
    if (!container) return;

    const pauseAutoScroll = () => {
      userManualScrollUntilRef.current = Date.now() + MANUAL_SCROLL_PAUSE_MS;
      setManualScrollNotice(true);
    };

    const handlePointerDown = (e: PointerEvent) => {
      if (e.offsetX >= container.clientWidth - 14) {
        pauseAutoScroll();
      }
    };

    container.addEventListener('wheel', pauseAutoScroll, { passive: true });
    container.addEventListener('touchmove', pauseAutoScroll, { passive: true });
    container.addEventListener('pointerdown', handlePointerDown, { passive: true });

    return () => {
      container.removeEventListener('wheel', pauseAutoScroll);
      container.removeEventListener('touchmove', pauseAutoScroll);
      container.removeEventListener('pointerdown', handlePointerDown);
    };
  }, []);

  useEffect(() => {
    if (!manualScrollNotice) return;
    const id = window.setInterval(() => {
      if (Date.now() >= userManualScrollUntilRef.current) {
        setManualScrollNotice(false);
      }
    }, 400);
    return () => window.clearInterval(id);
  }, [manualScrollNotice]);

  // Reset active DOM tracking when score or system packing changes
  useEffect(() => {
    for (const el of highlightedElsRef.current) {
      el.classList.remove('jianpu-cell-active');
    }
    highlightedElsRef.current.clear();
    activeSystemIdxRef.current = -1;
    activeMeasureNumRef.current = -1;
    lastScrolledSystemIdxRef.current = -1;
  }, [score.id, sheetWidth, density, isGrand, jianpuKeyMode, manualKeyFifths, showKeyHints]);

  // Single 60fps requestAnimationFrame loop driving playhead + active measure + active cell highlight + line-change scroll
  useEffect(() => {
    let rafId = 0;

    const clearHighlights = () => {
      if (highlightedElsRef.current.size === 0) return;
      for (const el of highlightedElsRef.current) {
        el.classList.remove('jianpu-cell-active');
      }
      highlightedElsRef.current.clear();
    };

    const hideSystemOverlays = (sysIdx: number) => {
      const prevMeta = systemMetaMapRef.current.get(sysIdx);
      if (!prevMeta) return;
      if (prevMeta.playheadEl) prevMeta.playheadEl.style.opacity = '0';
      if (prevMeta.activeMeasureEl) prevMeta.activeMeasureEl.style.opacity = '0';
    };

    const tick = () => {
      const posMs = getPlayheadMsRef.current();
      const activeMeasureNum = findMeasureAtMs(score, posMs);
      const sysIdx = measureToSystemIndex.get(activeMeasureNum) ?? 0;

      if (sysIdx !== activeSystemIdxRef.current) {
        if (activeSystemIdxRef.current >= 0) {
          hideSystemOverlays(activeSystemIdxRef.current);
          clearHighlights();
        }
        activeSystemIdxRef.current = sysIdx;
        activeMeasureNumRef.current = -1;

        if (!systemMetaMapRef.current.has(sysIdx)) {
          setForcedSystemIdx(sysIdx);
        }

        if (sysIdx !== lastScrolledSystemIdxRef.current) {
          lastScrolledSystemIdxRef.current = sysIdx;
          if (Date.now() >= userManualScrollUntilRef.current) {
            scrollToSystem(sysIdx);
          }
        }
      }

      const meta = systemMetaMapRef.current.get(sysIdx);
      if (meta) {
        // 1. Update smooth 60fps playhead via GPU translate3d
        if (meta.playheadEl && meta.anchors.length > 0) {
          const x = interpolateAnchorX(meta.anchors, posMs);
          meta.playheadEl.style.opacity = '1';
          meta.playheadEl.style.transform = `translate3d(${x.toFixed(2)}px, 0, 0)`;
        }

        // 2. Update active measure band only on measure change
        if (activeMeasureNum !== activeMeasureNumRef.current && meta.activeMeasureEl) {
          activeMeasureNumRef.current = activeMeasureNum;
          const mBox = meta.measures.find((m) => m.measureNumber === activeMeasureNum);
          if (mBox) {
            meta.activeMeasureEl.style.opacity = '1';
            meta.activeMeasureEl.style.width = `${mBox.width}px`;
            meta.activeMeasureEl.style.transform = `translate3d(${mBox.x}px, 0, 0)`;
          } else {
            meta.activeMeasureEl.style.opacity = '0';
          }
        }

        // 3. Diff active cells via direct DOM class toggle (zero React re-renders)
        const nextActive = new Set<HTMLElement>();
        for (let i = 0; i < meta.cellHandles.length; i++) {
          const h = meta.cellHandles[i];
          const effectiveEnd = Math.max(h.startMs + 45, h.endMs - 14);
          if (posMs >= h.startMs - 18 && posMs <= effectiveEnd) {
            nextActive.add(h.el);
          }
        }

        for (const el of highlightedElsRef.current) {
          if (!nextActive.has(el)) {
            el.classList.remove('jianpu-cell-active');
            highlightedElsRef.current.delete(el);
          }
        }
        for (const el of nextActive) {
          if (!highlightedElsRef.current.has(el)) {
            el.classList.add('jianpu-cell-active');
            highlightedElsRef.current.add(el);
          }
        }
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafId);
      clearHighlights();
    };
  }, [score, measureToSystemIndex, scrollToSystem]);

  const handleReturnToPlayhead = () => {
    userManualScrollUntilRef.current = 0;
    setManualScrollNotice(false);
    if (activeSystemIdxRef.current >= 0) {
      scrollToSystem(activeSystemIdxRef.current);
    }
  };

  const isParchment = paperTheme === 'parchment';
  const initialMeasure = score.measures[0];
  const initialFifths =
    jianpuKeyMode === 'fixed'
      ? 0
      : manualKeyFifths !== null
        ? manualKeyFifths
        : (initialMeasure?.fifths ?? 0);

  return (
    <div className="relative h-full w-full overflow-hidden">
      <div
        ref={scrollRef}
        className={`h-full w-full overflow-y-auto px-4 py-4 sm:px-6 ${
          isParchment
            ? 'jianpu-sheet-parchment bg-[#F7F3EA] text-[#1B2233]'
            : 'jianpu-sheet-dark bg-[#0C1221] text-eorzea-ivory'
        }`}
      >
        <div ref={sheetStageRef} className="mx-auto w-full max-w-[1280px]">
          {/* Editorial Traditional Jianpu Masthead */}
          <header
            className={`mb-5 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1.5 border-b pb-3 ${
              isParchment ? 'border-stone-300/90' : 'border-eorzea-border/70'
            }`}
          >
            <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
              <h3 className="font-display text-lg font-bold tracking-tight">{score.title}</h3>
              <span
                className={`text-sm font-bold tabular-nums ${
                  isParchment ? 'text-amber-800' : 'text-eorzea-goldBright'
                }`}
              >
                1 = {fifthsToKeyLabel(initialFifths)}{' '}
                <span className="text-[13px] font-normal opacity-80">
                  ({jianpuKeyMode === 'fixed' ? '固定調' : '首調'})
                </span>
              </span>
            </div>

            <div
              className={`flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] tabular-nums ${
                isParchment ? 'text-stone-600' : 'text-eorzea-muted'
              }`}
            >
              <span>
                {initialMeasure?.numerator ?? 4}/{initialMeasure?.denominator ?? 4}
              </span>
              <span>♩ = {score.defaultBpm}</span>
              <span>共 {score.totalMeasures} 小節</span>
              <span className="hidden md:inline">點擊小節可跳轉</span>
            </div>
          </header>

          {/* Engraved Jianpu System Rows */}
          <div className="flex flex-col gap-y-5 pb-20">
            {systems.map((sys) => (
              <JianpuSystemRowView
                key={`${score.id}-${sys.index}-${density}-${sheetWidth}`}
                system={sys}
                isGrand={isGrand}
                spec={spec}
                showKeyHints={showKeyHints}
                paperTheme={paperTheme}
                loopEnabled={loopEnabled}
                loopStartMeasure={loopStartMeasure}
                loopEndMeasure={loopEndMeasure}
                forceRender={Math.abs(sys.index - forcedSystemIdx) <= 1}
                scrollContainerRef={scrollRef}
                onRegisterMeta={handleRegisterMeta}
                onSeekMeasure={onSeekMeasure}
              />
            ))}
          </div>
        </div>
      </div>

      {/* Return-to-playhead button shown only while user manually scrolled away */}
      {manualScrollNotice && (
        <button
          type="button"
          onClick={handleReturnToPlayhead}
          className={`absolute right-5 bottom-4 z-20 rounded border px-3 py-1.5 text-xs font-medium shadow-md transition-colors duration-150 ${
            isParchment
              ? 'border-amber-600/50 bg-[#FBF8F1]/95 text-amber-900 hover:bg-amber-100'
              : 'border-eorzea-gold/60 bg-eorzea-surface/95 text-eorzea-goldBright hover:bg-eorzea-elevated'
          }`}
        >
          回到目前演奏行
        </button>
      )}
    </div>
  );
}
