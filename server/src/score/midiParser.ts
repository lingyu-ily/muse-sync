import { createRequire } from 'node:module';
import type { Midi as MidiClass } from '@tonejs/midi';
import {
  SCORE_TRACK_COLORS,
  getInstrument,
  gmProgramToFfxivInstrument,
  type ParsedScore,
  type ScoreKeySignatureEvent,
  type ScoreMeasure,
  type ScoreNote,
  type ScoreTempoEvent,
  type ScoreTimeSignatureEvent,
  type ScoreTrack,
} from '@muse-sync/shared';
import { decodeMidiTextBatch, truncateGraphemeSafe } from './textEncoding.js';

const require = createRequire(import.meta.url);
const { Midi } = require('@tonejs/midi') as { Midi: typeof MidiClass };

const KEY_NAME_TO_FIFTHS: Record<string, number> = {
  C: 0,
  G: 1,
  D: 2,
  A: 3,
  E: 4,
  B: 5,
  'F#': 6,
  'Gb': -6,
  'C#': 7,
  'Db': -5,
  F: -1,
  Bb: -2,
  Eb: -3,
  Ab: -4,
  Cb: -7,
};

function keySignatureToFifths(keyName: string, scale: string): { fifths: number; mode: 'major' | 'minor' } {
  const mode: 'major' | 'minor' = scale?.toLowerCase() === 'minor' ? 'minor' : 'major';
  let baseFifths = KEY_NAME_TO_FIFTHS[keyName] ?? 0;
  if (mode === 'minor') {
    // Relative major is +3 fifths from minor tonic's major fifths (e.g. A minor -> C major = 0; A is +3 -> 3 - 3 = 0)
    baseFifths -= 3;
    if (baseFifths < -7) baseFifths += 12;
    if (baseFifths > 7) baseFifths -= 12;
  }
  return { fifths: Math.max(-7, Math.min(7, baseFifths)), mode };
}

export function parseMidiBuffer(buffer: Buffer, fallbackTitle: string, id: string): ParsedScore {
  const midi = new Midi(buffer);
  const ppq = Math.max(24, midi.header.ppq || 480);

  // Decode header title & all track names jointly from raw Latin-1 bytes before any trimming
  const extraMetaSamples = (midi.header.meta ?? []).map((m) => m.text || '');
  const [decodedHeaderName, ...decodedTrackNames] = decodeMidiTextBatch(
    [midi.header.name || '', ...midi.tracks.map((t) => t.name || '')],
    extraMetaSamples
  );
  const title =
    decodedHeaderName && decodedHeaderName.toLowerCase() !== 'untitled'
      ? truncateGraphemeSafe(decodedHeaderName, 80)
      : fallbackTitle;

  // Tempo events
  const tempos: ScoreTempoEvent[] =
    midi.header.tempos.length > 0
      ? midi.header.tempos
          .map((t) => ({
            tick: Math.max(0, Math.round(t.ticks)),
            timeMs: Math.max(0, (t.time ?? midi.header.ticksToSeconds(t.ticks)) * 1000),
            bpm: Math.max(20, Math.min(360, Math.round(t.bpm))),
          }))
          .sort((a, b) => a.tick - b.tick)
      : [{ tick: 0, timeMs: 0, bpm: 120 }];

  // Time signatures
  const rawTimeSigs =
    midi.header.timeSignatures.length > 0
      ? [...midi.header.timeSignatures].sort((a, b) => a.ticks - b.ticks)
      : [{ ticks: 0, timeSignature: [4, 4] as number[] }];

  // Key signatures
  const rawKeySigs =
    midi.header.keySignatures.length > 0
      ? [...midi.header.keySignatures].sort((a, b) => a.ticks - b.ticks)
      : [];

  // Determine total ticks across all tracks
  let maxTick = midi.durationTicks || 0;
  for (const t of midi.tracks) {
    for (const n of t.notes) {
      const endTick = n.ticks + n.durationTicks;
      if (endTick > maxTick) maxTick = endTick;
    }
  }
  if (maxTick <= 0) {
    throw new Error('MIDI 檔案中沒有包含任何音符');
  }

  // Build measure map
  const measures: ScoreMeasure[] = [];
  const timeSignatures: ScoreTimeSignatureEvent[] = [];
  const keySignatures: ScoreKeySignatureEvent[] = [];

  let curTick = 0;
  let tsIdx = 0;
  let ksIdx = 0;
  let curNum = Math.max(1, rawTimeSigs[0]?.timeSignature?.[0] || 4);
  let curDen = Math.max(1, rawTimeSigs[0]?.timeSignature?.[1] || 4);
  let curKey =
    rawKeySigs.length > 0 && rawKeySigs[0].ticks === 0
      ? keySignatureToFifths(rawKeySigs[0].key, rawKeySigs[0].scale)
      : { fifths: 0, mode: 'major' as const };

  timeSignatures.push({ tick: 0, measure: 1, numerator: curNum, denominator: curDen });
  keySignatures.push({ tick: 0, measure: 1, fifths: curKey.fifths, mode: curKey.mode });

  const MAX_MEASURES = 2000;
  while (curTick < maxTick && measures.length < MAX_MEASURES) {
    const mNumber = measures.length + 1;

    while (tsIdx + 1 < rawTimeSigs.length && rawTimeSigs[tsIdx + 1].ticks <= curTick) {
      tsIdx++;
      const nextNum = Math.max(1, rawTimeSigs[tsIdx].timeSignature?.[0] || 4);
      const nextDen = Math.max(1, rawTimeSigs[tsIdx].timeSignature?.[1] || 4);
      if (nextNum !== curNum || nextDen !== curDen) {
        curNum = nextNum;
        curDen = nextDen;
        timeSignatures.push({ tick: curTick, measure: mNumber, numerator: curNum, denominator: curDen });
      }
    }

    while (ksIdx < rawKeySigs.length && rawKeySigs[ksIdx].ticks <= curTick) {
      const k = keySignatureToFifths(rawKeySigs[ksIdx].key, rawKeySigs[ksIdx].scale);
      if (k.fifths !== curKey.fifths || k.mode !== curKey.mode) {
        curKey = k;
        keySignatures.push({ tick: curTick, measure: mNumber, fifths: curKey.fifths, mode: curKey.mode });
      }
      ksIdx++;
    }

    const measureTicks = Math.max(ppq, Math.round(curNum * (4 / curDen) * ppq));
    const endTick = curTick + measureTicks;
    const startMs = midi.header.ticksToSeconds(curTick) * 1000;
    const endMs = midi.header.ticksToSeconds(endTick) * 1000;

    measures.push({
      index: measures.length,
      number: mNumber,
      startTick: curTick,
      endTick,
      startMs,
      endMs,
      numerator: curNum,
      denominator: curDen,
      fifths: curKey.fifths,
      mode: curKey.mode,
    });
    curTick = endTick;
  }

  const locateMeasure = (tick: number): ScoreMeasure => {
    let lo = 0;
    let hi = measures.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const m = measures[mid];
      if (tick < m.startTick) hi = mid - 1;
      else if (tick >= m.endTick) lo = mid + 1;
      else return m;
    }
    return measures[Math.max(0, Math.min(measures.length - 1, lo))];
  };

  // Build tracks
  const tracks: ScoreTrack[] = [];
  let noteSeq = 0;
  let maxEndMs = measures.length > 0 ? measures[measures.length - 1].endMs : 0;

  for (let i = 0; i < midi.tracks.length; i++) {
    const rawTrack = midi.tracks[i];
    if (!rawTrack.notes || rawTrack.notes.length === 0) continue;

    const isDrum = rawTrack.channel === 9 || Boolean(rawTrack.instrument?.percussion);
    const gmProgram = Math.max(0, Math.min(127, rawTrack.instrument?.number ?? 0));
    const suggestedInstrument = gmProgramToFfxivInstrument(gmProgram, isDrum);
    const instInfo = getInstrument(suggestedInstrument);

    let minNote = 127;
    let maxNote = 0;
    for (const n of rawTrack.notes) {
      if (n.midi < minNote) minNote = n.midi;
      if (n.midi > maxNote) maxNote = n.midi;
    }

    // Heuristic: wide-range keyboard/plucked track spanning across middle C uses Grand Staff
    const isKeyboardLike = !isDrum && (gmProgram <= 23 || gmProgram === 46);
    const hasGrandStaff = isKeyboardLike && maxNote - minNote > 18 && minNote < 58 && maxNote > 62;

    const trackId = `track-${tracks.length}`;
    const cleanedName = decodedTrackNames[i] ?? '';
    const displayName =
      cleanedName && cleanedName.toLowerCase() !== 'untitled'
        ? truncateGraphemeSafe(cleanedName, 40)
        : `${instInfo.nameZh} #${tracks.length + 1}`;

    const notes: ScoreNote[] = rawTrack.notes
      .map((n) => {
        const startTick = Math.max(0, Math.round(n.ticks));
        const durationTicks = Math.max(15, Math.round(n.durationTicks));
        const startMs = Math.max(0, n.time * 1000);
        const durationMs = Math.max(40, n.duration * 1000);
        if (startMs + durationMs > maxEndMs) maxEndMs = startMs + durationMs;

        const m = locateMeasure(startTick);
        const beatInMeasure = Math.max(0, (startTick - m.startTick) / ppq);
        const staff: 1 | 2 = hasGrandStaff ? (n.midi < 60 ? 2 : 1) : maxNote < 56 ? 2 : 1;

        return {
          id: `n-${++noteSeq}`,
          trackId,
          midi: Math.max(0, Math.min(127, Math.round(n.midi))),
          velocity: Math.max(1, Math.min(127, Math.round((n.velocity ?? 0.75) * 127))),
          startTick,
          durationTicks,
          startMs,
          durationMs,
          measure: m.number,
          beatInMeasure,
          staff,
          voice: staff,
          isDrum: isDrum || undefined,
        };
      })
      .sort((a, b) => a.startMs - b.startMs || a.midi - b.midi);

    tracks.push({
      id: trackId,
      index: tracks.length,
      name: displayName,
      gmProgram,
      suggestedInstrument,
      isDrum,
      channel: rawTrack.channel ?? tracks.length,
      color: SCORE_TRACK_COLORS[tracks.length % SCORE_TRACK_COLORS.length],
      minNote,
      maxNote,
      noteCount: notes.length,
      hasGrandStaff,
      notes,
    });
  }

  if (tracks.length === 0) {
    throw new Error('MIDI 檔案中沒有包含任何有效音軌');
  }

  return {
    id,
    title,
    sourceFormat: 'midi',
    ppq,
    durationMs: Math.max(1000, maxEndMs),
    totalMeasures: measures.length,
    defaultBpm: tempos[0]?.bpm ?? 120,
    tempos,
    timeSignatures,
    keySignatures,
    measures,
    tracks,
  };
}
