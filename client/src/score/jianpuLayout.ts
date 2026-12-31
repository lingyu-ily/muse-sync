import {
  midiToJianpu,
  type JianpuKeyMode,
  type ParsedScore,
  type ScoreMeasure,
} from '@muse-sync/shared';
import { getKeyHintForMidiNote, type KeybindingConfig } from '../input/keyboardMap.js';
import {
  quantizeMeasure,
  type IndexedMeasureNote,
  type QuantizedNoteItem,
  type QuantizedSlotEvent,
} from './notationQuantizer.js';

export type JianpuDensity = 'compact' | 'comfortable' | 'large';

export interface JianpuDensitySpec {
  id: JianpuDensity;
  label: string;
  digitPx: number;
  chordDigitPx: number;
  accidentalPx: number;
  keyHintPx: number;
  baseColWidth: number;
  accidentalExtra: number;
  dotExtra: number;
  beatGap: number;
  compactBeatGap: number;
  measurePadX: number;
  compactMeasurePadX: number;
  minMeasureWidth: number;
  markerPrefixWidth: number;
  dotSizePx: number;
  underlineThicknessPx: number;
  upperDotsHeightPx: number;
  lowerDotsHeightPx: number;
  underlineBandHeightPx: number;
  keyHintHeightPx: number;
}

export const JIANPU_DENSITY_SPECS: Record<JianpuDensity, JianpuDensitySpec> = {
  compact: {
    id: 'compact',
    label: '小',
    digitPx: 15,
    chordDigitPx: 13,
    accidentalPx: 9,
    keyHintPx: 10,
    baseColWidth: 20,
    accidentalExtra: 6,
    dotExtra: 5,
    beatGap: 8,
    compactBeatGap: 4,
    measurePadX: 10,
    compactMeasurePadX: 6,
    minMeasureWidth: 112,
    markerPrefixWidth: 34,
    dotSizePx: 2.5,
    underlineThicknessPx: 1.5,
    upperDotsHeightPx: 10,
    lowerDotsHeightPx: 10,
    underlineBandHeightPx: 7,
    keyHintHeightPx: 14,
  },
  comfortable: {
    id: 'comfortable',
    label: '中',
    digitPx: 18,
    chordDigitPx: 15,
    accidentalPx: 10,
    keyHintPx: 11,
    baseColWidth: 24,
    accidentalExtra: 7,
    dotExtra: 6,
    beatGap: 11,
    compactBeatGap: 5,
    measurePadX: 14,
    compactMeasurePadX: 7,
    minMeasureWidth: 136,
    markerPrefixWidth: 38,
    dotSizePx: 3,
    underlineThicknessPx: 1.5,
    upperDotsHeightPx: 12,
    lowerDotsHeightPx: 11,
    underlineBandHeightPx: 8,
    keyHintHeightPx: 16,
  },
  large: {
    id: 'large',
    label: '大',
    digitPx: 22,
    chordDigitPx: 18,
    accidentalPx: 12,
    keyHintPx: 12,
    baseColWidth: 30,
    accidentalExtra: 9,
    dotExtra: 7,
    beatGap: 14,
    compactBeatGap: 6,
    measurePadX: 18,
    compactMeasurePadX: 8,
    minMeasureWidth: 164,
    markerPrefixWidth: 44,
    dotSizePx: 3.5,
    underlineThicknessPx: 2,
    upperDotsHeightPx: 14,
    lowerDotsHeightPx: 13,
    underlineBandHeightPx: 9,
    keyHintHeightPx: 18,
  },
};

export interface JianpuRenderedPitch {
  noteId: string;
  targetMidi: number;
  degree: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  accidental: '' | '#' | 'b';
  octaveOffset: number;
}

export interface JianpuSlotCell {
  kind: 'note' | 'rest' | 'dash' | 'hold';
  slot: number;
  /** Number of rhythm underlines (0 = quarter+, 1 = eighth, 2 = sixteenth) */
  underlines: 0 | 1 | 2;
  hasAugDot: boolean;
  pitches: JianpuRenderedPitch[];
  keyHint: string | null;
  /** Highlight timing window in ms */
  startMs: number;
  endMs: number;
  /** Stable unique ID for DOM lookup */
  cellId: string;
}

export interface JianpuColumn {
  slot: number;
  timeMs: number;
  upper: JianpuSlotCell;
  lower: JianpuSlotCell | null;
  minWidth: number;
}

export interface JianpuBeatGroup {
  beatIndex: number;
  startSixteenth: number;
  endSixteenth: number;
  columns: JianpuColumn[];
  naturalWidth: number;
  compactWidth: number;
  /** Relative flex weight for distributing extra space cleanly across beats */
  weight: number;
}

export interface JianpuMeasureLayoutData {
  measure: ScoreMeasure;
  effectiveFifths: number;
  showKeyChange: boolean;
  showTimeChange: boolean;
  beats: JianpuBeatGroup[];
  prefixWidth: number;
  naturalWidth: number;
  compactWidth: number;
  isLastInScore: boolean;
}

export interface JianpuSystemMeasureBox {
  data: JianpuMeasureLayoutData;
  x: number;
  width: number;
  /** True when beat gaps & measure padding should tighten before applying scale */
  useCompactSpacing: boolean;
  /** 1 normally; < 1 only when a single ultra-dense measure still exceeds available row width */
  scale: number;
  /** Inner unscaled width when scale < 1 */
  innerWidth: number;
  isFirstInSystem: boolean;
  isLastInSystem: boolean;
}

export interface JianpuSystemRow {
  index: number;
  measures: JianpuSystemMeasureBox[];
  totalWidth: number;
  isPartialLastRow: boolean;
  startMs: number;
  endMs: number;
}

export const MAX_MEASURES_PER_SYSTEM = 4;

/**
 * Returns the visual beat grouping boundaries (in 16th-note units) for a measure.
 */
export function getMeasureBeatRanges(
  numerator: number,
  denominator: number
): Array<{ start: number; end: number }> {
  const safeNum = Math.max(1, Math.round(numerator || 4));
  const safeDen = Math.max(1, Math.round(denominator || 4));
  const totalSixteenths = Math.max(4, Math.round(safeNum * (16 / safeDen)));

  let beatSize: number;
  if (safeDen === 8 && safeNum >= 6 && safeNum % 3 === 0) {
    // Compound meters: 6/8, 9/8, 12/8 -> 3 eighth notes per beat (6 sixteenths)
    beatSize = 6;
  } else if (safeDen === 8 && safeNum === 3) {
    beatSize = 6;
  } else if (safeDen === 8) {
    beatSize = 2;
  } else if (safeDen === 2) {
    // Half-note meters read cleanest in Jianpu with quarter-note beat slots
    beatSize = 4;
  } else {
    beatSize = Math.max(2, Math.min(6, Math.round(16 / safeDen)));
    if (totalSixteenths % 4 === 0 && beatSize !== 4 && safeDen === 4) {
      beatSize = 4;
    }
  }

  const ranges: Array<{ start: number; end: number }> = [];
  for (let start = 0; start < totalSixteenths; start += beatSize) {
    ranges.push({ start, end: Math.min(totalSixteenths, start + beatSize) });
  }
  return ranges;
}

interface ExpandedCell {
  kind: 'note' | 'rest' | 'dash';
  startSixteenth: number;
  endSixteenth: number;
  underlines: 0 | 1 | 2;
  hasAugDot: boolean;
  notes: QuantizedNoteItem[];
  startMs: number;
  endMs: number;
}

/**
 * Expands quantized measure events into slot-positioned Jianpu cells:
 * - Half / dotted-half / whole notes split prolongation dashes (`–`) onto their subsequent quarter beats.
 * - Half / dotted-half / whole rests split into per-beat `0` rests (authentic Jianpu notation).
 * - Eighth & sixteenth notes/rests retain their underline counts (`1` or `2`).
 */
export function expandEventsToJianpuCells(
  events: QuantizedSlotEvent[],
  measureStartMs: number,
  measureEndMs: number,
  measureSixteenths: number
): ExpandedCell[] {
  const slotMs = Math.max(1, measureEndMs - measureStartMs) / Math.max(1, measureSixteenths);
  const out: ExpandedCell[] = [];

  for (const ev of events) {
    const dur = ev.durationSixteenths;
    const start = ev.startSixteenth;

    // Split multi-beat durations (half = 8, dotted-half = 12, whole = 16) onto quarter-beat slots (step 4)
    if (dur >= 8 && dur % 4 === 0) {
      const quarterCount = dur / 4;
      for (let q = 0; q < quarterCount; q++) {
        const s = start + q * 4;
        const e = Math.min(measureSixteenths, s + 4);
        const segStartMs = measureStartMs + s * slotMs;
        const segEndMs = measureStartMs + e * slotMs;

        if (ev.isRest) {
          out.push({
            kind: 'rest',
            startSixteenth: s,
            endSixteenth: e,
            underlines: 0,
            hasAugDot: false,
            notes: [],
            startMs: segStartMs,
            endMs: segEndMs,
          });
        } else if (q === 0) {
          out.push({
            kind: 'note',
            startSixteenth: s,
            endSixteenth: e,
            underlines: 0,
            hasAugDot: false,
            notes: ev.notes,
            startMs: ev.startMs,
            endMs: segEndMs,
          });
        } else {
          out.push({
            kind: 'dash',
            startSixteenth: s,
            endSixteenth: e,
            underlines: 0,
            hasAugDot: false,
            notes: [],
            startMs: segStartMs,
            endMs: segEndMs,
          });
        }
      }
      continue;
    }

    const underlines: 0 | 1 | 2 = dur <= 1 ? 2 : dur <= 3 ? 1 : 0;
    const hasAugDot = ev.dots > 0;
    out.push({
      kind: ev.isRest ? 'rest' : 'note',
      startSixteenth: start,
      endSixteenth: Math.min(measureSixteenths, start + dur),
      underlines,
      hasAugDot,
      notes: ev.notes,
      startMs: ev.startMs,
      endMs: ev.endMs,
    });
  }

  return out;
}

function buildSlotCell(
  cellAtSlot: ExpandedCell | undefined,
  coveringCell: ExpandedCell | undefined,
  slot: number,
  slotTimeMs: number,
  slotMs: number,
  effectiveFifths: number,
  keyMode: JianpuKeyMode,
  showKeyHints: boolean,
  keybindings: KeybindingConfig,
  baseOctave: number,
  transpose: number,
  cellId: string
): JianpuSlotCell {
  if (!cellAtSlot) {
    // Another staff has a subdivision onset at this slot while this staff holds its previous event.
    // Carry through the underline level if the held event itself has underlines (e.g. an 8th note held across two 16ths).
    const carriedUnderlines: 0 | 1 | 2 =
      coveringCell && coveringCell.underlines > 0 ? coveringCell.underlines : 0;
    return {
      kind: 'hold',
      slot,
      underlines: carriedUnderlines,
      hasAugDot: false,
      pitches: [],
      keyHint: null,
      startMs: slotTimeMs,
      endMs: slotTimeMs + slotMs,
      cellId,
    };
  }

  if (cellAtSlot.kind === 'rest' || cellAtSlot.kind === 'dash') {
    return {
      kind: cellAtSlot.kind,
      slot,
      underlines: cellAtSlot.underlines,
      hasAugDot: cellAtSlot.hasAugDot,
      pitches: [],
      keyHint: null,
      startMs: cellAtSlot.startMs,
      endMs: cellAtSlot.endMs,
      cellId,
    };
  }

  // Sort chord highest pitch on top (standard Jianpu reading)
  const chordSorted = [...cellAtSlot.notes].sort((a, b) => b.targetMidi - a.targetMidi);
  const pitches: JianpuRenderedPitch[] = chordSorted.map((item) => {
    const jp = midiToJianpu(item.targetMidi, effectiveFifths, keyMode);
    return {
      noteId: item.noteId,
      targetMidi: item.targetMidi,
      degree: jp.degree,
      accidental: jp.accidental,
      octaveOffset: jp.octaveOffset,
    };
  });

  const topNote = chordSorted[0];
  const keyHint =
    showKeyHints && topNote
      ? getKeyHintForMidiNote(topNote.targetMidi, keybindings, baseOctave, transpose)
      : null;

  return {
    kind: 'note',
    slot,
    underlines: cellAtSlot.underlines,
    hasAugDot: cellAtSlot.hasAugDot,
    pitches,
    keyHint,
    startMs: cellAtSlot.startMs,
    endMs: cellAtSlot.endMs,
    cellId,
  };
}

function estimateCellWidth(cell: JianpuSlotCell | null, spec: JianpuDensitySpec): number {
  if (!cell || cell.kind === 'hold') {
    return Math.round(spec.baseColWidth * 0.72);
  }
  let w = spec.baseColWidth;
  if (cell.pitches.some((p) => p.accidental !== '')) {
    w += spec.accidentalExtra;
  }
  if (cell.hasAugDot) {
    w += spec.dotExtra;
  }
  if (cell.keyHint && cell.keyHint.length > 1) {
    const hintW = cell.keyHint.length * (spec.keyHintPx * 0.62) + 4;
    w = Math.max(w, Math.ceil(hintW));
  }
  return w;
}

export interface BuildJianpuMeasuresInput {
  score: ParsedScore;
  selectedTrackIds: string[];
  notesByMeasure: Map<number, IndexedMeasureNote[]>;
  isGrand: boolean;
  ffxivRangeMode: boolean;
  jianpuKeyMode: JianpuKeyMode;
  manualKeyFifths: number | null;
  showKeyHints: boolean;
  keybindings: KeybindingConfig;
  baseOctave: number;
  transpose: number;
  density: JianpuDensity;
}

/**
 * Builds beat-grouped, vertically aligned Jianpu layout data for every measure in the score.
 */
export function buildJianpuMeasureLayouts(
  input: BuildJianpuMeasuresInput
): JianpuMeasureLayoutData[] {
  const {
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
  } = input;

  const spec = JIANPU_DENSITY_SPECS[density];
  const results: JianpuMeasureLayoutData[] = [];

  for (let i = 0; i < score.measures.length; i++) {
    const measure = score.measures[i];
    const prev = i > 0 ? score.measures[i - 1] : null;
    const mNotes = notesByMeasure.get(measure.number) ?? [];
    const measureSixteenths = Math.max(
      4,
      Math.round(measure.numerator * (16 / measure.denominator))
    );
    const slotMs = Math.max(1, measure.endMs - measure.startMs) / measureSixteenths;

    const effectiveFifths =
      jianpuKeyMode === 'fixed'
        ? 0
        : manualKeyFifths !== null
          ? manualKeyFifths
          : measure.fifths;

    const prevEffectiveFifths =
      prev === null
        ? effectiveFifths
        : jianpuKeyMode === 'fixed'
          ? 0
          : manualKeyFifths !== null
            ? manualKeyFifths
            : prev.fifths;

    const showKeyChange = prev !== null && effectiveFifths !== prevEffectiveFifths;
    const showTimeChange =
      prev !== null &&
      (prev.numerator !== measure.numerator || prev.denominator !== measure.denominator);

    const upperEvents = quantizeMeasure(
      score,
      measure,
      selectedTrackIds,
      isGrand ? 1 : 'all',
      ffxivRangeMode,
      mNotes
    );
    const lowerEvents = isGrand
      ? quantizeMeasure(score, measure, selectedTrackIds, 2, ffxivRangeMode, mNotes)
      : [];

    const upperExpanded = expandEventsToJianpuCells(
      upperEvents,
      measure.startMs,
      measure.endMs,
      measureSixteenths
    );
    const lowerExpanded = isGrand
      ? expandEventsToJianpuCells(
          lowerEvents,
          measure.startMs,
          measure.endMs,
          measureSixteenths
        )
      : [];

    const upperByStart = new Map<number, ExpandedCell>();
    for (const c of upperExpanded) upperByStart.set(c.startSixteenth, c);

    const lowerByStart = new Map<number, ExpandedCell>();
    for (const c of lowerExpanded) lowerByStart.set(c.startSixteenth, c);

    const findCovering = (cells: ExpandedCell[], slot: number): ExpandedCell | undefined => {
      for (let k = 0; k < cells.length; k++) {
        const c = cells[k];
        if (slot >= c.startSixteenth && slot < c.endSixteenth) return c;
      }
      return undefined;
    };

    const beatRanges = getMeasureBeatRanges(measure.numerator, measure.denominator);
    const beats: JianpuBeatGroup[] = [];

    for (let bIdx = 0; bIdx < beatRanges.length; bIdx++) {
      const range = beatRanges[bIdx];
      const slotSet = new Set<number>();

      for (const c of upperExpanded) {
        if (c.startSixteenth >= range.start && c.startSixteenth < range.end) {
          slotSet.add(c.startSixteenth);
        }
      }
      for (const c of lowerExpanded) {
        if (c.startSixteenth >= range.start && c.startSixteenth < range.end) {
          slotSet.add(c.startSixteenth);
        }
      }

      // Ensure every beat has at least one column (e.g. when a syncopated note crosses the beat boundary)
      if (slotSet.size === 0) {
        slotSet.add(range.start);
      }

      const sortedSlots = Array.from(slotSet).sort((a, b) => a - b);
      const columns: JianpuColumn[] = [];
      let beatNaturalW = 0;

      for (const slot of sortedSlots) {
        const slotTimeMs = measure.startMs + slot * slotMs;
        const upperCell = buildSlotCell(
          upperByStart.get(slot),
          findCovering(upperExpanded, slot),
          slot,
          slotTimeMs,
          slotMs,
          effectiveFifths,
          jianpuKeyMode,
          showKeyHints,
          keybindings,
          baseOctave,
          transpose,
          `m${measure.number}-u-${slot}`
        );

        const lowerCell = isGrand
          ? buildSlotCell(
              lowerByStart.get(slot),
              findCovering(lowerExpanded, slot),
              slot,
              slotTimeMs,
              slotMs,
              effectiveFifths,
              jianpuKeyMode,
              showKeyHints,
              keybindings,
              baseOctave,
              transpose,
              `m${measure.number}-l-${slot}`
            )
          : null;

        const minWidth = Math.max(
          estimateCellWidth(upperCell, spec),
          estimateCellWidth(lowerCell, spec)
        );
        beatNaturalW += minWidth;

        columns.push({
          slot,
          timeMs: slotTimeMs,
          upper: upperCell,
          lower: lowerCell,
          minWidth,
        });
      }

      beats.push({
        beatIndex: bIdx,
        startSixteenth: range.start,
        endSixteenth: range.end,
        columns,
        naturalWidth: beatNaturalW,
        compactWidth: beatNaturalW,
        weight: Math.max(1, beatNaturalW),
      });
    }

    const isLastInScore = i === score.measures.length - 1;
    const prefixWidth =
      (showKeyChange ? spec.markerPrefixWidth : 0) + (showTimeChange ? spec.markerPrefixWidth : 0);
    const gapsNatural = Math.max(0, beats.length - 1) * spec.beatGap;
    const gapsCompact = Math.max(0, beats.length - 1) * spec.compactBeatGap;
    const beatsNaturalSum = beats.reduce((acc, b) => acc + b.naturalWidth, 0);
    const finalBarExtra = isLastInScore ? 6 : 0;

    const naturalWidth = Math.max(
      spec.minMeasureWidth,
      Math.ceil(prefixWidth + beatsNaturalSum + gapsNatural + spec.measurePadX * 2 + finalBarExtra + 4)
    );
    // Exact unclipped DOM minimum width with compact gaps & padding (matches CSS grid column mins)
    const compactWidth = Math.max(
      Math.round(spec.minMeasureWidth * 0.82),
      Math.ceil(
        prefixWidth + beatsNaturalSum + gapsCompact + spec.compactMeasurePadX * 2 + finalBarExtra + 4
      )
    );

    results.push({
      measure,
      effectiveFifths,
      showKeyChange,
      showTimeChange,
      beats,
      prefixWidth,
      naturalWidth,
      compactWidth,
      isLastInScore,
    });
  }

  return results;
}

/**
 * Dynamically packs measures into traditional Jianpu system rows:
 * - Never wraps inside a single measure.
 * - Caps each row at `maxPerRow` (default 4).
 * - Full-row justification across `availableWidth` (except the last partial row, which keeps natural width).
 * - If a single ultra-dense measure still exceeds `availableWidth`, tightens spacing first, then scales down
 *   proportionally so the entire measure fits cleanly without horizontal scrollbars.
 */
export function packMeasuresIntoSystems(
  measures: JianpuMeasureLayoutData[],
  availableWidth: number,
  maxPerRow = MAX_MEASURES_PER_SYSTEM,
  grandLeftGutter = 0
): JianpuSystemRow[] {
  if (measures.length === 0) return [];
  const usableWidth = Math.max(240, Math.floor(availableWidth - grandLeftGutter));

  // Greedy packing: add measures to current row while total naturalWidth <= usableWidth and count < maxPerRow
  const rawRows: JianpuMeasureLayoutData[][] = [];
  let current: JianpuMeasureLayoutData[] = [];
  let currentSum = 0;

  for (const m of measures) {
    if (current.length === 0) {
      current.push(m);
      currentSum = m.naturalWidth;
      continue;
    }

    if (current.length < maxPerRow && currentSum + m.naturalWidth <= usableWidth) {
      current.push(m);
      currentSum += m.naturalWidth;
    } else {
      rawRows.push(current);
      current = [m];
      currentSum = m.naturalWidth;
    }
  }
  if (current.length > 0) {
    rawRows.push(current);
  }

  const systems: JianpuSystemRow[] = [];

  for (let rowIdx = 0; rowIdx < rawRows.length; rowIdx++) {
    const row = rawRows[rowIdx];
    const isLastRow = rowIdx === rawRows.length - 1;
    const sumNatural = row.reduce((acc, m) => acc + m.naturalWidth, 0);

    // Avoid over-stretching a short final row (e.g., 1-2 measures left at the end of the piece)
    const isPartialLastRow =
      isLastRow &&
      rawRows.length > 1 &&
      row.length < maxPerRow &&
      sumNatural < usableWidth * 0.72;

    const boxes: JianpuSystemMeasureBox[] = [];
    let cursorX = grandLeftGutter;

    if (row.length === 1 && row[0].naturalWidth > usableWidth) {
      // Ultra-dense single measure: tighten spacing first, then scale against exact DOM minimum width
      const m = row[0];
      const useCompactSpacing = true;
      // Reserve 2px for left/right barline borders so scaled inner content never clips on box-border
      const innerContentBudget = Math.max(120, usableWidth - 2);
      const scale =
        m.compactWidth > innerContentBudget
          ? Math.max(0.5, innerContentBudget / m.compactWidth)
          : 1;

      boxes.push({
        data: m,
        x: cursorX,
        width: usableWidth,
        useCompactSpacing,
        scale,
        innerWidth: scale < 1 ? m.compactWidth : usableWidth,
        isFirstInSystem: true,
        isLastInSystem: true,
      });
      cursorX += usableWidth;
    } else if (isPartialLastRow) {
      // Natural width + slight breathing room (capped at 1.15x so it matches preceding rows' density)
      for (let i = 0; i < row.length; i++) {
        const m = row[i];
        const w = Math.min(Math.round(m.naturalWidth * 1.12), usableWidth - (cursorX - grandLeftGutter));
        boxes.push({
          data: m,
          x: cursorX,
          width: Math.max(80, w),
          useCompactSpacing: false,
          scale: 1,
          innerWidth: Math.max(80, w),
          isFirstInSystem: i === 0,
          isLastInSystem: i === row.length - 1,
        });
        cursorX += Math.max(80, w);
      }
    } else {
      // Full-row justification: distribute leftover width proportionally to each measure's naturalWidth
      const extra = Math.max(0, usableWidth - sumNatural);
      for (let i = 0; i < row.length; i++) {
        const m = row[i];
        const isLastInRow = i === row.length - 1;
        const share = sumNatural > 0 ? (m.naturalWidth / sumNatural) * extra : extra / row.length;
        const width = isLastInRow
          ? Math.max(80, grandLeftGutter + usableWidth - cursorX)
          : Math.round(m.naturalWidth + share);
        boxes.push({
          data: m,
          x: cursorX,
          width,
          useCompactSpacing: false,
          scale: 1,
          innerWidth: width,
          isFirstInSystem: i === 0,
          isLastInSystem: isLastInRow,
        });
        cursorX += width;
      }
    }

    systems.push({
      index: rowIdx,
      measures: boxes,
      totalWidth: isPartialLastRow ? Math.min(availableWidth, cursorX) : availableWidth,
      isPartialLastRow,
      startMs: row[0].measure.startMs,
      endMs: row[row.length - 1].measure.endMs,
    });
  }

  return systems;
}
