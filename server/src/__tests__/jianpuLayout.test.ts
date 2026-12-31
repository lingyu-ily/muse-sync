import { describe, expect, it } from 'vitest';
import { createDefaultKeybindingConfig, type ParsedScore, type ScoreMeasure, type ScoreNote } from '@muse-sync/shared';
import {
  buildJianpuMeasureLayouts,
  expandEventsToJianpuCells,
  getMeasureBeatRanges,
  packMeasuresIntoSystems,
} from '../../../client/src/score/jianpuLayout.js';
import { indexNotesByMeasure, quantizeMeasure } from '../../../client/src/score/notationQuantizer.js';

function makeMeasure(number: number, numerator = 4, denominator = 4, fifths = 0): ScoreMeasure {
  const index = number - 1;
  const ticksPerQuarter = 480;
  const measureTicks = Math.round(numerator * (4 / denominator) * ticksPerQuarter);
  const measureMs = Math.round(numerator * (4 / denominator) * 500);
  return {
    index,
    number,
    startTick: index * measureTicks,
    endTick: (index + 1) * measureTicks,
    startMs: index * measureMs,
    endMs: (index + 1) * measureMs,
    numerator,
    denominator,
    fifths,
    mode: 'major',
  };
}

function makeNote(
  id: string,
  measure: ScoreMeasure,
  startSixteenth: number,
  durSixteenths: number,
  midi: number,
  staff: 1 | 2 = 1
): ScoreNote {
  const totalSixteenths = Math.round(measure.numerator * (16 / measure.denominator));
  const tickPer16 = (measure.endTick - measure.startTick) / totalSixteenths;
  const msPer16 = (measure.endMs - measure.startMs) / totalSixteenths;
  return {
    id,
    trackId: 't0',
    midi,
    velocity: 90,
    startTick: Math.round(measure.startTick + startSixteenth * tickPer16),
    durationTicks: Math.round(durSixteenths * tickPer16),
    startMs: measure.startMs + startSixteenth * msPer16,
    durationMs: durSixteenths * msPer16,
    measure: measure.number,
    beatInMeasure: startSixteenth / 4,
    staff,
    voice: staff,
  };
}

function makeScore(measures: ScoreMeasure[], notes: ScoreNote[], hasGrandStaff = false): ParsedScore {
  return {
    id: 'test-score',
    title: 'Test Jianpu',
    sourceFormat: 'midi',
    ppq: 480,
    durationMs: measures[measures.length - 1]?.endMs ?? 2000,
    totalMeasures: measures.length,
    defaultBpm: 120,
    tempos: [{ tick: 0, timeMs: 0, bpm: 120 }],
    timeSignatures: [{ tick: 0, measure: 1, numerator: measures[0]?.numerator ?? 4, denominator: measures[0]?.denominator ?? 4 }],
    keySignatures: [{ tick: 0, measure: 1, fifths: measures[0]?.fifths ?? 0, mode: 'major' }],
    measures,
    tracks: [
      {
        id: 't0',
        index: 0,
        name: 'Piano',
        gmProgram: 0,
        suggestedInstrument: 'piano',
        isDrum: false,
        channel: 0,
        color: '#E7CB82',
        minNote: 48,
        maxNote: 72,
        noteCount: notes.length,
        hasGrandStaff,
        notes,
      },
    ],
  };
}

describe('jianpuLayout', () => {
  it('groups beats properly for simple and compound meters', () => {
    expect(getMeasureBeatRanges(4, 4)).toEqual([
      { start: 0, end: 4 },
      { start: 4, end: 8 },
      { start: 8, end: 12 },
      { start: 12, end: 16 },
    ]);
    expect(getMeasureBeatRanges(3, 4)).toEqual([
      { start: 0, end: 4 },
      { start: 4, end: 8 },
      { start: 8, end: 12 },
    ]);
    expect(getMeasureBeatRanges(6, 8)).toEqual([
      { start: 0, end: 6 },
      { start: 6, end: 12 },
    ]);
    expect(getMeasureBeatRanges(12, 8)).toEqual([
      { start: 0, end: 6 },
      { start: 6, end: 12 },
      { start: 12, end: 18 },
      { start: 18, end: 24 },
    ]);
  });

  it('splits multi-beat notes into dashes and multi-beat rests into per-beat zeros', () => {
    const m1 = makeMeasure(1, 4, 4);
    const score = makeScore([m1], [makeNote('n1', m1, 0, 16, 60, 1)]);
    const noteEvents = quantizeMeasure(score, m1, ['t0'], 'all', false);
    const expandedNotes = expandEventsToJianpuCells(noteEvents, m1.startMs, m1.endMs, 16);

    expect(expandedNotes.map((c) => [c.startSixteenth, c.kind])).toEqual([
      [0, 'note'],
      [4, 'dash'],
      [8, 'dash'],
      [12, 'dash'],
    ]);

    const emptyScore = makeScore([m1], []);
    const restEvents = quantizeMeasure(emptyScore, m1, ['t0'], 'all', false);
    const expandedRests = expandEventsToJianpuCells(restEvents, m1.startMs, m1.endMs, 16);

    expect(expandedRests.map((c) => [c.startSixteenth, c.kind])).toEqual([
      [0, 'rest'],
      [4, 'rest'],
      [8, 'rest'],
      [12, 'rest'],
    ]);
  });

  it('vertically aligns Grand Staff hands by slot and carries underlines across held eighth notes', () => {
    const m1 = makeMeasure(1, 4, 4);
    const notes: ScoreNote[] = [
      // Upper hand: 8th at 0, 8th at 2, dotted-half (12 sixteenths -> note at 4, dash at 8, dash at 12)
      makeNote('u0', m1, 0, 2, 64, 1),
      makeNote('u2', m1, 2, 2, 67, 1),
      makeNote('u4', m1, 4, 12, 72, 1),
      // Lower hand: two 16ths at 0 & 1, 8th at 2, quarter at 4, half at 8
      makeNote('l0', m1, 0, 1, 48, 2),
      makeNote('l1', m1, 1, 1, 52, 2),
      makeNote('l2', m1, 2, 2, 55, 2),
      makeNote('l4', m1, 4, 4, 48, 2),
      makeNote('l8', m1, 8, 8, 55, 2),
    ];

    const score = makeScore([m1], notes, true);
    const layouts = buildJianpuMeasureLayouts({
      score,
      selectedTrackIds: ['t0'],
      notesByMeasure: indexNotesByMeasure(score, ['t0']),
      isGrand: true,
      ffxivRangeMode: false,
      jianpuKeyMode: 'fixed',
      manualKeyFifths: null,
      showKeyHints: true,
      keybindings: createDefaultKeybindingConfig(),
      baseOctave: 4,
      transpose: 0,
      density: 'comfortable',
    });

    expect(layouts).toHaveLength(1);
    const beat0 = layouts[0].beats[0];
    expect(beat0.columns.map((c) => c.slot)).toEqual([0, 1, 2]);
    // At slot 1, lower hand plays a 16th (2 underlines) while upper hand holds its 8th note (1 underline carried)
    expect(beat0.columns[1].lower?.kind).toBe('note');
    expect(beat0.columns[1].lower?.underlines).toBe(2);
    expect(beat0.columns[1].upper.kind).toBe('hold');
    expect(beat0.columns[1].upper.underlines).toBe(1);

    // Beat 2 (slot 8) aligns upper dash with lower half note; beat 3 (slot 12) aligns both dashes
    expect(layouts[0].beats[2].columns[0].upper.kind).toBe('dash');
    expect(layouts[0].beats[2].columns[0].lower?.kind).toBe('note');
    expect(layouts[0].beats[3].columns[0].upper.kind).toBe('dash');
    expect(layouts[0].beats[3].columns[0].lower?.kind).toBe('dash');
  });

  it('packs measures dynamically up to 4 per row and auto-scales ultra-dense single measures without overflow', () => {
    const measures = [1, 2, 3, 4, 5, 6].map((n) => makeMeasure(n, 4, 4));
    const notes: ScoreNote[] = [];
    // Measure 1-4: simple quarter notes (light)
    for (let m = 0; m < 4; m++) {
      for (let b = 0; b < 4; b++) {
        notes.push(makeNote(`m${m}-b${b}`, measures[m], b * 4, 4, 60 + b, 1));
      }
    }
    // Measure 5: ultra-dense 16 sixteenth notes with accidentals
    for (let s = 0; s < 16; s++) {
      notes.push(makeNote(`m5-s${s}`, measures[4], s, 1, 61 + (s % 12), 1));
    }
    // Measure 6: simple whole note
    notes.push(makeNote('m6-w', measures[5], 0, 16, 60, 1));

    const score = makeScore(measures, notes, false);
    const layouts = buildJianpuMeasureLayouts({
      score,
      selectedTrackIds: ['t0'],
      notesByMeasure: indexNotesByMeasure(score, ['t0']),
      isGrand: false,
      ffxivRangeMode: false,
      jianpuKeyMode: 'fixed',
      manualKeyFifths: null,
      showKeyHints: true,
      keybindings: createDefaultKeybindingConfig(),
      baseOctave: 4,
      transpose: 0,
      density: 'comfortable',
    });

    // At 900px: measures 1..4 fit cleanly on row 0 (capped at 4), measure 5+6 share row 1
    const wideSystems = packMeasuresIntoSystems(layouts, 900, 4, 0);
    expect(wideSystems[0].measures).toHaveLength(4);
    expect(wideSystems[0].totalWidth).toBe(900);

    // At narrow 340px: ultra-dense measure 5 gets its own row and scales down cleanly to fit 340px
    const narrowSystems = packMeasuresIntoSystems(layouts, 340, 4, 0);
    const m5Box = narrowSystems
      .flatMap((s) => s.measures)
      .find((b) => b.data.measure.number === 5);
    expect(m5Box).toBeDefined();
    expect(m5Box!.width).toBe(340);
    expect(m5Box!.useCompactSpacing).toBe(true);
    expect(m5Box!.scale).toBeLessThan(1);
    expect(m5Box!.scale).toBeGreaterThanOrEqual(0.5);
    expect(m5Box!.innerWidth * m5Box!.scale).toBeLessThanOrEqual(338.1);
  });

  it('flags mid-song key and time signature changes cleanly in movable-Do mode', () => {
    const m1 = makeMeasure(1, 4, 4, 0);
    const m2 = makeMeasure(2, 3, 4, 1);
    const score = makeScore([m1, m2], [makeNote('n1', m1, 0, 4, 60, 1), makeNote('n2', m2, 0, 4, 67, 1)]);

    const movable = buildJianpuMeasureLayouts({
      score,
      selectedTrackIds: ['t0'],
      notesByMeasure: indexNotesByMeasure(score, ['t0']),
      isGrand: false,
      ffxivRangeMode: false,
      jianpuKeyMode: 'movable',
      manualKeyFifths: null,
      showKeyHints: false,
      keybindings: createDefaultKeybindingConfig(),
      baseOctave: 4,
      transpose: 0,
      density: 'comfortable',
    });

    expect(movable[0].showKeyChange).toBe(false);
    expect(movable[0].showTimeChange).toBe(false);
    expect(movable[1].showKeyChange).toBe(true);
    expect(movable[1].showTimeChange).toBe(true);
    expect(movable[1].effectiveFifths).toBe(1);
  });
});
