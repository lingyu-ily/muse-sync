import { applyRangeLimit, type FfxivInstrumentId } from './instruments.js';
import type {
  JianpuKeyMode,
  JianpuPitch,
  ParsedScore,
  RoomScorePlaybackState,
  ScoreStep,
  ScoreStepNote,
} from './score.js';

export const SCORE_TRACK_COLORS = [
  '#E7CB82', // Eorzea Gold
  '#5DD9E8', // Aether Cyan
  '#34D399', // Gridania Emerald
  '#F472B6', // Rose Blossom
  '#A78BFA', // Crystal Violet
  '#FB923C', // Ul'dah Amber
  '#60A5FA', // Limsa Azure
  '#F87171', // Crimson Bard
] as const;

export function createDefaultPlaybackState(): RoomScorePlaybackState {
  return {
    activeScoreId: null,
    isPlaying: false,
    mode: 'sync',
    speed: 1,
    positionMs: 0,
    anchorServerTime: Date.now(),
    loopEnabled: false,
    loopStartMeasure: 1,
    loopEndMeasure: 4,
    countInBeforePlay: false,
    allowAllControl: false,
    stepIndex: 0,
    stepTimeMs: 0,
    stepReadyMembers: {},
  };
}

/**
 * Maps a General MIDI program (0-127) and drum flag to the closest FFXIV Bard Performance instrument.
 */
export function gmProgramToFfxivInstrument(gmProgram: number, isDrum: boolean): FfxivInstrumentId {
  if (isDrum) return 'snare_drum';
  const p = Math.max(0, Math.min(127, Math.round(gmProgram)));

  if (p <= 7) return 'piano';
  if (p <= 15) return 'harp'; // Chromatic percussion -> crisp plucked approximation
  if (p <= 23) return 'piano'; // Organ -> keyboard
  if (p <= 25) return 'lute'; // Acoustic guitars
  if (p === 26 || p === 27) return 'guitar_clean';
  if (p === 28) return 'guitar_muted';
  if (p === 29) return 'guitar_overdriven';
  if (p === 30) return 'guitar_power_chords';
  if (p === 31) return 'guitar_special';
  if (p <= 39) return 'double_bass'; // Basses
  if (p === 40) return 'violin';
  if (p === 41) return 'viola';
  if (p === 42) return 'cello';
  if (p === 43) return 'double_bass';
  if (p === 45) return 'fiddle'; // Pizzicato strings
  if (p === 46) return 'harp';
  if (p === 47) return 'timpani';
  if (p <= 55) return 'violin'; // String ensembles / voices
  if (p === 56 || p === 59) return 'trumpet';
  if (p === 57) return 'trombone';
  if (p === 58) return 'tuba';
  if (p === 60 || p <= 63) return 'horn';
  if (p <= 67) return 'saxophone';
  if (p === 68 || p === 69) return 'oboe';
  if (p === 70 || p === 71) return 'clarinet';
  if (p === 72) return 'fife';
  if (p === 73 || p === 74) return 'flute';
  if (p <= 79) return 'panpipes';
  if (p <= 103) return 'harp'; // Synth pads/leads -> harp
  if (p <= 111) return 'lute'; // Ethnic plucked
  if (p <= 119) return 'timpani'; // Melodic percussive
  return 'piano';
}

/**
 * Groups notes from the selected tracks into ordered wait-mode steps (chords within chordWindowMs).
 */
export function buildScoreSteps(
  score: ParsedScore,
  selectedTrackIds: string[],
  ffxivRangeMode: boolean,
  chordWindowMs = 28
): ScoreStep[] {
  const trackSet = new Set(selectedTrackIds);
  const flatNotes: Array<{
    noteId: string;
    trackId: string;
    rawMidi: number;
    startMs: number;
    measure: number;
    color: string;
    staff: 1 | 2;
  }> = [];

  for (const track of score.tracks) {
    if (trackSet.size > 0 && !trackSet.has(track.id)) continue;
    for (const n of track.notes) {
      // Skip tied continuations since the key is already struck at tieStart
      if (n.tieEnd && !n.tieStart) continue;
      flatNotes.push({
        noteId: n.id,
        trackId: track.id,
        rawMidi: n.midi,
        startMs: n.startMs,
        measure: n.measure,
        color: track.color,
        staff: n.staff,
      });
    }
  }

  flatNotes.sort((a, b) => a.startMs - b.startMs || a.rawMidi - b.rawMidi);
  if (flatNotes.length === 0) return [];

  const steps: ScoreStep[] = [];
  let currentNotes: ScoreStepNote[] = [];
  let currentTimeMs = flatNotes[0].startMs;
  let currentMeasure = flatNotes[0].measure;
  let seenTargetMidis = new Set<number>();

  const flush = () => {
    if (currentNotes.length === 0) return;
    steps.push({
      index: steps.length,
      timeMs: currentTimeMs,
      measure: currentMeasure,
      notes: currentNotes,
    });
  };

  for (const item of flatNotes) {
    const targetMidi = applyRangeLimit(item.rawMidi, ffxivRangeMode, 'fold') ?? item.rawMidi;
    const folded = targetMidi !== item.rawMidi;

    if (currentNotes.length > 0 && item.startMs - currentTimeMs > chordWindowMs) {
      flush();
      currentNotes = [];
      currentTimeMs = item.startMs;
      currentMeasure = item.measure;
      seenTargetMidis = new Set();
    }

    if (!seenTargetMidis.has(targetMidi)) {
      seenTargetMidis.add(targetMidi);
      currentNotes.push({
        noteId: item.noteId,
        trackId: item.trackId,
        rawMidi: item.rawMidi,
        targetMidi,
        folded,
        color: item.color,
        staff: item.staff,
      });
    }
  }
  flush();

  return steps;
}

/**
 * Computes the loop start and end range in ms from 1-based measure numbers.
 */
export function getLoopBoundsMs(
  score: ParsedScore,
  startMeasure: number,
  endMeasure: number
): { startMs: number; endMs: number } {
  if (score.measures.length === 0) {
    return { startMs: 0, endMs: score.durationMs };
  }
  const sIdx = Math.max(0, Math.min(score.measures.length - 1, Math.round(startMeasure) - 1));
  const eIdx = Math.max(sIdx, Math.min(score.measures.length - 1, Math.round(endMeasure) - 1));
  return {
    startMs: score.measures[sIdx].startMs,
    endMs: score.measures[eIdx].endMs,
  };
}

/**
 * Computes exact synchronized score playhead time (ms) from RoomScorePlaybackState & NTP serverNow.
 */
export function computeSyncedScorePositionMs(
  playback: RoomScorePlaybackState,
  score: ParsedScore | null,
  serverNow: number
): number {
  if (playback.mode === 'room_wait') {
    return Math.max(0, playback.stepTimeMs);
  }
  if (!playback.isPlaying) {
    return Math.max(0, playback.positionMs);
  }

  const elapsedRealMs = serverNow - playback.anchorServerTime;
  // During count-in lead time before playback anchor, hold at start position
  if (elapsedRealMs < 0) {
    return Math.max(0, playback.positionMs);
  }

  const speed = Math.max(0.25, Math.min(1.5, playback.speed || 1));
  let posMs = playback.positionMs + elapsedRealMs * speed;

  if (score) {
    if (playback.loopEnabled && score.measures.length > 0) {
      const { startMs, endMs } = getLoopBoundsMs(score, playback.loopStartMeasure, playback.loopEndMeasure);
      const loopLen = Math.max(250, endMs - startMs);
      if (posMs >= endMs) {
        posMs = startMs + ((posMs - startMs) % loopLen);
      }
    } else if (score.durationMs > 0 && posMs > score.durationMs) {
      posMs = score.durationMs;
    }
  }

  return Math.max(0, posMs);
}

/**
 * Finds the 1-based measure number corresponding to a timestamp in ms.
 */
export function findMeasureAtMs(score: ParsedScore, timeMs: number): number {
  if (score.measures.length === 0) return 1;
  let lo = 0;
  let hi = score.measures.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const m = score.measures[mid];
    if (timeMs < m.startMs) {
      hi = mid - 1;
    } else if (timeMs >= m.endMs) {
      lo = mid + 1;
    } else {
      return m.number;
    }
  }
  return score.measures[Math.max(0, Math.min(score.measures.length - 1, lo))].number;
}

// Major scale pitch-class offsets -> Jianpu degree (1..7)
const SHARP_SEMITONE_TO_JIANPU: ReadonlyArray<{ degree: 1 | 2 | 3 | 4 | 5 | 6 | 7; accidental: '' | '#' | 'b' }> = [
  { degree: 1, accidental: '' },
  { degree: 1, accidental: '#' },
  { degree: 2, accidental: '' },
  { degree: 2, accidental: '#' },
  { degree: 3, accidental: '' },
  { degree: 4, accidental: '' },
  { degree: 4, accidental: '#' },
  { degree: 5, accidental: '' },
  { degree: 5, accidental: '#' },
  { degree: 6, accidental: '' },
  { degree: 6, accidental: '#' },
  { degree: 7, accidental: '' },
];

const FLAT_SEMITONE_TO_JIANPU: ReadonlyArray<{ degree: 1 | 2 | 3 | 4 | 5 | 6 | 7; accidental: '' | '#' | 'b' }> = [
  { degree: 1, accidental: '' },
  { degree: 2, accidental: 'b' },
  { degree: 2, accidental: '' },
  { degree: 3, accidental: 'b' },
  { degree: 3, accidental: '' },
  { degree: 4, accidental: '' },
  { degree: 5, accidental: 'b' },
  { degree: 5, accidental: '' },
  { degree: 6, accidental: 'b' },
  { degree: 6, accidental: '' },
  { degree: 7, accidental: 'b' },
  { degree: 7, accidental: '' },
];

const FIFTHS_TO_MAJOR_KEY_LABEL: Record<number, string> = {
  [-7]: 'bC',
  [-6]: 'bG',
  [-5]: 'bD',
  [-4]: 'bA',
  [-3]: 'bE',
  [-2]: 'bB',
  [-1]: 'F',
  0: 'C',
  1: 'G',
  2: 'D',
  3: 'A',
  4: 'E',
  5: 'B',
  6: '#F',
  7: '#C',
};

export function fifthsToKeyLabel(fifths: number): string {
  const clamped = Math.max(-7, Math.min(7, Math.round(fifths)));
  return FIFTHS_TO_MAJOR_KEY_LABEL[clamped] ?? 'C';
}

/**
 * Converts a MIDI note number to Jianpu (Numbered Musical Notation) degree, accidental, and octave dots.
 * - Fixed-Do ('fixed'): always 1 = C4 (MIDI 60).
 * - Movable-Do ('movable'): tonic derived from keyFifths, anchored in [A3..G#4] (MIDI 57..68).
 */
export function midiToJianpu(midi: number, keyFifths: number, keyMode: JianpuKeyMode): JianpuPitch {
  const clampedFifths = Math.max(-7, Math.min(7, Math.round(keyFifths)));
  const tonicPc = keyMode === 'fixed' ? 0 : (((clampedFifths * 7) % 12) + 12) % 12;
  // Anchor tonic around middle register: A3(57)..G#4(68)
  const anchorMidi = keyMode === 'fixed' ? 60 : tonicPc >= 9 ? 48 + tonicPc : 60 + tonicPc;

  const diff = Math.round(midi) - anchorMidi;
  const octaveOffset = Math.floor(diff / 12);
  const semitone = ((diff % 12) + 12) % 12;

  const table = clampedFifths < 0 && keyMode === 'movable' ? FLAT_SEMITONE_TO_JIANPU : SHARP_SEMITONE_TO_JIANPU;
  const entry = table[semitone];
  return {
    degree: entry.degree,
    accidental: entry.accidental,
    octaveOffset,
  };
}
