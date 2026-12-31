import {
  ScorePlaybackWindowTracker,
  applyRangeLimit,
  expandInstrumentNotes,
  getInstrument,
  type FfxivInstrumentId,
  type ParsedScore,
  type PlaybackWindowOptions,
  type ScoreNote,
} from '@muse-sync/shared';
import { audioEngine } from '../audio/audioEngine.js';

export type ScoreAudioMode = 'off' | 'unselected' | 'all';

interface ScheduledAccNote {
  trackId: string;
  gmProgram: number;
  isDrum: boolean;
  fallbackInstrument: FfxivInstrumentId;
  note: ScoreNote;
  soundingMidis: number[];
  velocityScale: number;
  endMs: number;
}

interface ActiveAccNote {
  trackId: string;
  midi: number;
  endMs: number;
}

export interface AccompanimentLoadParams {
  score: ParsedScore | null;
  playerSelectedTrackIds: string[];
  selfInstrument: FfxivInstrumentId;
  ffxivRangeMode: boolean;
}

/**
 * Plays score tracks locally through MuseAudioEngine's isolated accompaniment channels.
 * Strictly local-only (never broadcasts over WebSocket).
 *
 * Modes:
 * - 'off': silent
 * - 'unselected': plays only unselected tracks using original MIDI instruments & pitches
 * - 'all': plays all tracks in continuous playback; unselected tracks use original MIDI
 *          instruments & pitches, while selected tracks use the player's FFXIV instrument
 *          (with expansion and optional FFXIV 3-octave folding when ffxivRangeMode is active)
 *
 * Note: Wait-mode step audition (`auditionAt`) always previews unselected tracks only so it
 * never spoils or doubles the player's own melody input.
 */
export interface AccompanimentTickOptions extends PlaybackWindowOptions {
  /** Forces playback of unselected tracks only (used in wait modes even when UI audio mode is 'all'). */
  forceUnselected?: boolean;
}

export class AccompanimentPlayer {
  private score: ParsedScore | null = null;
  private unselectedNotes: ScheduledAccNote[] = [];
  private allNotes: ScheduledAccNote[] = [];
  private activeNotes = new Map<string, ActiveAccNote>();
  private auditionTimers: number[] = [];
  private readonly tracker = new ScorePlaybackWindowTracker();
  private mode: ScoreAudioMode = 'unselected';
  private volume = 0.65;

  setConfig(mode: ScoreAudioMode, volume: number): void {
    const modeChanged = this.mode !== mode;
    this.mode = mode;
    this.volume = volume;
    audioEngine.setAccompanimentVolume(volume);
    audioEngine.setAccompanimentMuted(mode === 'off');
    if (mode === 'off' || modeChanged) {
      this.stopVoices();
    }
  }

  load(params: AccompanimentLoadParams): void {
    const { score, playerSelectedTrackIds, selfInstrument, ffxivRangeMode } = params;
    this.stopAll();
    this.score = score;
    this.unselectedNotes = [];
    this.allNotes = [];

    if (!score) return;
    const playerSet = new Set(playerSelectedTrackIds);
    const selfInst = getInstrument(selfInstrument);
    const unselectedList: ScheduledAccNote[] = [];
    const allList: ScheduledAccNote[] = [];

    for (const track of score.tracks) {
      const isSelected = playerSet.has(track.id);
      for (const n of track.notes) {
        if (n.tieEnd && !n.tieStart) continue;

        if (!isSelected) {
          const item: ScheduledAccNote = {
            trackId: track.id,
            gmProgram: track.gmProgram,
            isDrum: track.isDrum,
            fallbackInstrument: track.suggestedInstrument,
            note: n,
            soundingMidis: [n.midi],
            velocityScale: 0.85,
            endMs: n.startMs + n.durationMs,
          };
          unselectedList.push(item);
          allList.push(item);
        } else {
          const effectiveMidi = applyRangeLimit(n.midi, ffxivRangeMode, 'fold') ?? n.midi;
          const soundingMidis = expandInstrumentNotes(selfInst.id, effectiveMidi);
          allList.push({
            trackId: track.id,
            gmProgram: selfInst.gmProgram,
            isDrum: selfInst.isDrum,
            fallbackInstrument: selfInst.id,
            note: n,
            soundingMidis,
            velocityScale: 0.92,
            endMs: n.startMs + n.durationMs,
          });
        }
      }
    }

    unselectedList.sort((a, b) => a.note.startMs - b.note.startMs);
    allList.sort((a, b) => a.note.startMs - b.note.startMs);
    this.unselectedNotes = unselectedList;
    this.allNotes = allList;
  }

  /**
   * Called regularly (e.g. from 20ms scheduler) while score is flowing in continuous or wait modes.
   */
  tick(posMs: number, isPlaying: boolean, options?: AccompanimentTickOptions): void {
    if (!this.score) {
      if (this.activeNotes.size > 0) this.stopVoices();
      this.tracker.reset();
      return;
    }

    const step = this.tracker.step(posMs, isPlaying, options);

    if (step.kind === 'inactive') {
      if (this.activeNotes.size > 0 || step.shouldStopVoices) {
        this.stopVoices();
      }
      return;
    }

    const notes = !options?.forceUnselected && this.mode === 'all' ? this.allNotes : this.unselectedNotes;
    if (this.mode === 'off' || notes.length === 0) {
      if (this.activeNotes.size > 0) this.stopVoices();
      return;
    }

    if (step.kind === 'noop') {
      return;
    }

    if (step.jumped) {
      this.stopVoices();
    }

    // Release expired notes
    for (const [key, active] of this.activeNotes.entries()) {
      if (posMs >= active.endMs) {
        audioEngine.noteOffAccompaniment(active.trackId, active.midi);
        this.activeNotes.delete(key);
      }
    }

    // Trigger notes entering [winStart, winEnd] on start/jump, or (winStart, winEnd] on steady advance
    const { winStart, winEnd, includeStart } = step;

    // Binary search first note matching lower bound
    let lo = 0;
    let hi = notes.length - 1;
    let startIdx = notes.length;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const inRange = includeStart
        ? notes[mid].note.startMs >= winStart
        : notes[mid].note.startMs > winStart;
      if (inRange) {
        startIdx = mid;
        hi = mid - 1;
      } else {
        lo = mid + 1;
      }
    }

    for (let i = startIdx; i < notes.length; i++) {
      const item = notes[i];
      if (item.note.startMs > winEnd) break;
      if (includeStart ? item.note.startMs < winStart : item.note.startMs <= winStart) continue;

      const vel = Math.max(20, Math.round(item.note.velocity * item.velocityScale));
      for (const midi of item.soundingMidis) {
        const key = `${item.trackId}:${midi}`;
        if (this.activeNotes.has(key)) {
          audioEngine.noteOffAccompaniment(item.trackId, midi);
        }

        audioEngine.noteOnAccompaniment(
          item.trackId,
          item.gmProgram,
          item.isDrum,
          item.fallbackInstrument,
          midi,
          vel
        );

        this.activeNotes.set(key, {
          trackId: item.trackId,
          midi,
          endMs: item.endMs,
        });
      }
    }
  }

  /**
   * Plays a brief accompaniment preview at a given timestamp when stepping forward in Wait Mode.
   * Always previews unselected tracks only, even if the user selected 'all' mode.
   */
  auditionAt(timeMs: number): void {
    if (this.mode === 'off' || !this.score || this.unselectedNotes.length === 0) return;
    this.stopAll();
    const tol = 35;
    for (const item of this.unselectedNotes) {
      if (item.note.startMs >= timeMs - tol && item.note.startMs <= timeMs + tol) {
        const vel = Math.max(20, Math.round(item.note.velocity * 0.78));
        for (const midi of item.soundingMidis) {
          audioEngine.noteOnAccompaniment(
            item.trackId,
            item.gmProgram,
            item.isDrum,
            item.fallbackInstrument,
            midi,
            vel
          );
        }
        const trackId = item.trackId;
        const midis = item.soundingMidis;
        const dur = Math.min(900, Math.max(180, item.note.durationMs));
        const timer = window.setTimeout(() => {
          for (const midi of midis) {
            audioEngine.noteOffAccompaniment(trackId, midi);
          }
        }, dur);
        this.auditionTimers.push(timer);
      }
    }
  }

  private stopVoices(): void {
    if (this.auditionTimers.length > 0) {
      for (const timer of this.auditionTimers) {
        window.clearTimeout(timer);
      }
      this.auditionTimers = [];
    }
    if (this.activeNotes.size > 0) {
      for (const active of this.activeNotes.values()) {
        audioEngine.noteOffAccompaniment(active.trackId, active.midi);
      }
      this.activeNotes.clear();
    }
    audioEngine.allAccompanimentNotesOff();
  }

  stopAll(): void {
    this.tracker.reset();
    this.stopVoices();
  }
}
