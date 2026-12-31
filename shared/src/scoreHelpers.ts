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
    waitLoopWrap: false,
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
 * Returns true only when synchronized score playback is actively running AND server clock
 * has reached the playback anchor (i.e. past the sync lead-in / count-in window).
 */
export function isSyncedScorePlaybackActive(
  playback: RoomScorePlaybackState,
  serverNow: number
): boolean {
  return (
    playback.mode === 'sync' &&
    playback.isPlaying &&
    serverNow >= playback.anchorServerTime
  );
}

export interface PlaybackWindowOptions {
  /** Exact score start position (ms) of the current playback segment (e.g. playback.positionMs). */
  anchorPosMs?: number;
  /** Active A-B loop bounds when looping is enabled. */
  loopBounds?: { startMs: number; endMs: number } | null;
}

export type PlaybackWindowStep =
  | { kind: 'inactive'; shouldStopVoices: boolean }
  | { kind: 'noop' }
  | {
      kind: 'advance';
      winStart: number;
      winEnd: number;
      includeStart: boolean;
      jumped: boolean;
    };

const PLAYBACK_FORWARD_JUMP_THRESHOLD_MS = 250;
const PLAYBACK_BACKWARD_JUMP_THRESHOLD_MS = 80;
const PLAYBACK_FALLBACK_START_TOLERANCE_MS = 25;

/**
 * Stateful monotonic window tracker for continuous score audio playback.
 * Guarantees:
 * - First tick after start/seek/loop-wrap uses an inclusive window `[winStart, winEnd]`
 *   anchored at the segment/loop start so beat-1 notes (`startMs === 0` or loop start)
 *   are never missed even at 1.5x speed or timer jitter.
 * - Subsequent ticks use strictly half-open `(cursorMs, posMs]` windows so notes landing
 *   at exact tick boundaries or at `startMs === 0` are never double-triggered.
 * - Small backward clock corrections (<= 80ms, e.g. NTP offset smoothing) are ignored
 *   without cutting off active voices or retriggering notes.
 */
export class ScorePlaybackWindowTracker {
  private wasPlaying = false;
  private cursorMs = -1;

  reset(): void {
    this.wasPlaying = false;
    this.cursorMs = -1;
  }

  step(
    rawPosMs: number,
    isPlaying: boolean,
    options?: PlaybackWindowOptions
  ): PlaybackWindowStep {
    const posMs = Math.max(0, rawPosMs);

    if (!isPlaying) {
      const shouldStopVoices = this.wasPlaying;
      this.wasPlaying = false;
      this.cursorMs = -1;
      return { kind: 'inactive', shouldStopVoices };
    }

    const anchorPosMs = options?.anchorPosMs;
    const loopBounds = options?.loopBounds ?? null;

    const resolveAnchoredStart = (): number => {
      if (
        anchorPosMs !== undefined &&
        posMs >= anchorPosMs &&
        posMs - anchorPosMs <= PLAYBACK_FORWARD_JUMP_THRESHOLD_MS
      ) {
        return Math.max(0, anchorPosMs);
      }
      return Math.max(0, posMs - PLAYBACK_FALLBACK_START_TOLERANCE_MS);
    };

    // First active tick after pause, stop, seek, or pre-anchor lead-in
    if (!this.wasPlaying || this.cursorMs < 0) {
      const winStart = resolveAnchoredStart();
      this.wasPlaying = true;
      this.cursorMs = posMs;
      return {
        kind: 'advance',
        winStart,
        winEnd: posMs,
        includeStart: true,
        jumped: true,
      };
    }

    // Backward jump (A-B loop wraparound or backward seek beyond NTP jitter tolerance)
    if (posMs < this.cursorMs - PLAYBACK_BACKWARD_JUMP_THRESHOLD_MS) {
      let winStart: number;
      if (
        loopBounds &&
        posMs >= loopBounds.startMs &&
        posMs - loopBounds.startMs <= PLAYBACK_FORWARD_JUMP_THRESHOLD_MS
      ) {
        winStart = Math.max(0, loopBounds.startMs);
      } else {
        winStart = resolveAnchoredStart();
      }

      this.cursorMs = posMs;
      return {
        kind: 'advance',
        winStart,
        winEnd: posMs,
        includeStart: true,
        jumped: true,
      };
    }

    // Large forward jump (forward seek > 250ms)
    if (posMs - this.cursorMs > PLAYBACK_FORWARD_JUMP_THRESHOLD_MS) {
      const winStart = resolveAnchoredStart();
      this.cursorMs = posMs;
      return {
        kind: 'advance',
        winStart,
        winEnd: posMs,
        includeStart: true,
        jumped: true,
      };
    }

    // Stalled timestamp or minor NTP backward jitter (<= 80ms)
    if (posMs <= this.cursorMs) {
      return { kind: 'noop' };
    }

    // Normal continuous advance: strictly half-open (cursorMs, posMs]
    const winStart = this.cursorMs;
    this.cursorMs = posMs;
    return {
      kind: 'advance',
      winStart,
      winEnd: posMs,
      includeStart: false,
      jumped: false,
    };
  }
}

export interface WaitFlowInput {
  isPlaying: boolean;
  positionMs: number;
  anchorTimeMs: number;
  speed: number;
  stepIndex: number;
  stepTimeMs: number;
  loopEnabled: boolean;
  loopStartMeasure: number;
  loopEndMeasure: number;
  waitLoopWrap?: boolean;
}

export interface WaitFlowComputedState {
  positionMs: number;
  /** True while actively gliding along the timeline toward the target step or tail end. */
  isFlowing: boolean;
  /** True when arrived at and waiting on a valid target step. */
  isWaitingAtTarget: boolean;
  /** True when reached the end of the score after the final step (with loop disabled). */
  isFinished: boolean;
  /** True when manually paused mid-flow (not flowing, not waiting at target, not finished). */
  isManuallyPaused: boolean;
  /** Remaining score ms until reaching stepTimeMs (0 once arrived). */
  remainingScoreMsToTarget: number;
  /** True if a waitLoopWrap segment has already crossed loop endMs into loop startMs. */
  hasWrapped: boolean;
}

/**
 * Computes deterministic playhead position and state for continuous-flow wait modes
 * (shared by personal_wait and collaborative room_wait).
 */
export function computeWaitFlowState(
  state: WaitFlowInput,
  score: ParsedScore | null,
  nowMs: number,
  totalSteps: number
): WaitFlowComputedState {
  const speed = Math.max(0.25, Math.min(1.5, state.speed || 1));
  const basePos = Math.max(0, state.positionMs);
  const hasTargetStep = totalSteps > 0 && state.stepIndex >= 0 && state.stepIndex < totalSteps;
  const hasLoopBounds = Boolean(state.loopEnabled && score && score.measures.length > 0);
  const bounds = hasLoopBounds && score
    ? getLoopBoundsMs(score, state.loopStartMeasure, state.loopEndMeasure)
    : null;
  const useWrap = Boolean(state.waitLoopWrap && bounds);

  if (!state.isPlaying) {
    if (useWrap && bounds) {
      const targetAfterWrap = Math.max(bounds.startMs, state.stepTimeMs);
      const rem = Math.max(0, bounds.endMs - basePos) + Math.max(0, targetAfterWrap - bounds.startMs);
      return {
        positionMs: basePos,
        isFlowing: false,
        isWaitingAtTarget: false,
        isFinished: false,
        isManuallyPaused: rem > 1,
        remainingScoreMsToTarget: rem,
        hasWrapped: false,
      };
    }

    const targetMs = Math.max(basePos, state.stepTimeMs);
    const rem = Math.max(0, targetMs - basePos);
    const arrived = rem <= 1;
    const isFinished = !hasTargetStep && score !== null && arrived && (score.durationMs <= 0 || basePos >= score.durationMs - 1);
    const isWaitingAtTarget = hasTargetStep && arrived;
    return {
      positionMs: basePos,
      isFlowing: false,
      isWaitingAtTarget,
      isFinished,
      isManuallyPaused: !isWaitingAtTarget && !isFinished && rem > 1,
      remainingScoreMsToTarget: arrived ? 0 : rem,
      hasWrapped: false,
    };
  }

  const elapsedRealMs = Math.max(0, nowMs - state.anchorTimeMs);
  const elapsedScoreMs = elapsedRealMs * speed;

  if (useWrap && bounds) {
    const tailDist = Math.max(0, bounds.endMs - basePos);
    const targetAfterWrap = Math.max(bounds.startMs, state.stepTimeMs);
    const headDist = Math.max(0, targetAfterWrap - bounds.startMs);
    const totalDist = tailDist + headDist;

    if (elapsedScoreMs < tailDist) {
      return {
        positionMs: basePos + elapsedScoreMs,
        isFlowing: true,
        isWaitingAtTarget: false,
        isFinished: false,
        isManuallyPaused: false,
        remainingScoreMsToTarget: Math.max(0, totalDist - elapsedScoreMs),
        hasWrapped: false,
      };
    }

    const remAfterWrap = elapsedScoreMs - tailDist;
    const arrived = remAfterWrap >= headDist;
    const pos = arrived ? targetAfterWrap : bounds.startMs + remAfterWrap;
    return {
      positionMs: Math.max(0, pos),
      isFlowing: !arrived,
      isWaitingAtTarget: hasTargetStep && arrived,
      isFinished: false,
      isManuallyPaused: false,
      remainingScoreMsToTarget: arrived ? 0 : Math.max(0, headDist - remAfterWrap),
      hasWrapped: true,
    };
  }

  const targetMs = Math.max(basePos, state.stepTimeMs);
  const totalDist = targetMs - basePos;
  const arrived = elapsedScoreMs >= totalDist;
  const pos = arrived ? targetMs : basePos + elapsedScoreMs;

  return {
    positionMs: Math.max(0, pos),
    isFlowing: !arrived,
    isWaitingAtTarget: hasTargetStep && arrived,
    isFinished: !hasTargetStep && arrived,
    isManuallyPaused: false,
    remainingScoreMsToTarget: arrived ? 0 : Math.max(0, totalDist - elapsedScoreMs),
    hasWrapped: false,
  };
}

/**
 * Convenience wrapper for RoomScorePlaybackState in room_wait mode.
 */
export function computeRoomWaitState(
  playback: RoomScorePlaybackState,
  score: ParsedScore | null,
  serverNow: number,
  totalSteps: number
): WaitFlowComputedState {
  return computeWaitFlowState(
    {
      isPlaying: playback.isPlaying,
      positionMs: playback.positionMs,
      anchorTimeMs: playback.anchorServerTime,
      speed: playback.speed,
      stepIndex: playback.stepIndex,
      stepTimeMs: playback.stepTimeMs,
      loopEnabled: playback.loopEnabled,
      loopStartMeasure: playback.loopStartMeasure,
      loopEndMeasure: playback.loopEndMeasure,
      waitLoopWrap: playback.waitLoopWrap,
    },
    score,
    serverNow,
    totalSteps
  );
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
    return computeRoomWaitState(playback, score, serverNow, Math.max(1, playback.stepIndex + 1)).positionMs;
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
