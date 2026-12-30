import type { FfxivInstrumentId, ParsedScore, ScoreNote } from '@muse-sync/shared';
import { audioEngine } from '../audio/audioEngine.js';

interface ScheduledAccNote {
  trackId: string;
  gmProgram: number;
  isDrum: boolean;
  suggestedInstrument: FfxivInstrumentId;
  note: ScoreNote;
  endMs: number;
}

/**
 * Plays unselected score tracks locally through MuseAudioEngine's isolated accompaniment channels.
 * Strictly local-only (never broadcasts over WebSocket).
 */
export class AccompanimentPlayer {
  private score: ParsedScore | null = null;
  private notes: ScheduledAccNote[] = [];
  private activeNotes = new Map<string, { trackId: string; midi: number; endMs: number }>();
  private lastPosMs = -1;
  private enabled = true;
  private volume = 0.65;

  setConfig(enabled: boolean, volume: number): void {
    this.enabled = enabled;
    this.volume = volume;
    audioEngine.setAccompanimentVolume(volume);
    audioEngine.setAccompanimentMuted(!enabled);
    if (!enabled) {
      this.stopAll();
    }
  }

  load(score: ParsedScore | null, playerSelectedTrackIds: string[]): void {
    this.stopAll();
    this.score = score;
    this.lastPosMs = -1;
    this.notes = [];

    if (!score) return;
    const playerSet = new Set(playerSelectedTrackIds);
    const list: ScheduledAccNote[] = [];

    for (const track of score.tracks) {
      // Only play tracks the local user is NOT playing themselves
      if (playerSet.has(track.id)) continue;
      for (const n of track.notes) {
        if (n.tieEnd && !n.tieStart) continue;
        list.push({
          trackId: track.id,
          gmProgram: track.gmProgram,
          isDrum: track.isDrum,
          suggestedInstrument: track.suggestedInstrument,
          note: n,
          endMs: n.startMs + n.durationMs,
        });
      }
    }

    list.sort((a, b) => a.note.startMs - b.note.startMs);
    this.notes = list;
  }

  /**
   * Called regularly (e.g. from rAF or 20ms scheduler) while score is playing in sync mode.
   */
  tick(posMs: number, isPlaying: boolean): void {
    if (!this.enabled || !isPlaying || !this.score || this.notes.length === 0) {
      if (this.activeNotes.size > 0) this.stopAll();
      this.lastPosMs = posMs;
      return;
    }

    // Detect seek or loop jump (> 220ms forward jump or any backward jump)
    if (this.lastPosMs < 0 || posMs < this.lastPosMs - 5 || posMs - this.lastPosMs > 250) {
      this.stopAll();
      this.lastPosMs = Math.max(0, posMs - 12);
    }

    // Release expired notes
    for (const [key, active] of this.activeNotes.entries()) {
      if (posMs >= active.endMs) {
        audioEngine.noteOffAccompaniment(active.trackId, active.midi);
        this.activeNotes.delete(key);
      }
    }

    // Trigger notes entering (lastPosMs, posMs]
    const winStart = this.lastPosMs;
    const winEnd = posMs;

    // Binary search first note >= winStart
    let lo = 0;
    let hi = this.notes.length - 1;
    let startIdx = this.notes.length;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (this.notes[mid].note.startMs >= winStart) {
        startIdx = mid;
        hi = mid - 1;
      } else {
        lo = mid + 1;
      }
    }

    for (let i = startIdx; i < this.notes.length; i++) {
      const item = this.notes[i];
      if (item.note.startMs > winEnd) break;
      if (item.note.startMs < winStart) continue;

      const key = `${item.trackId}:${item.note.midi}`;
      if (this.activeNotes.has(key)) {
        audioEngine.noteOffAccompaniment(item.trackId, item.note.midi);
      }

      audioEngine.noteOnAccompaniment(
        item.trackId,
        item.gmProgram,
        item.isDrum,
        item.suggestedInstrument,
        item.note.midi,
        Math.max(20, Math.round(item.note.velocity * 0.85))
      );

      this.activeNotes.set(key, {
        trackId: item.trackId,
        midi: item.note.midi,
        endMs: item.endMs,
      });
    }

    this.lastPosMs = posMs;
  }

  /**
   * Plays a brief accompaniment preview at a given timestamp when stepping forward in Wait Mode.
   */
  auditionAt(timeMs: number): void {
    if (!this.enabled || !this.score || this.notes.length === 0) return;
    this.stopAll();
    const tol = 35;
    for (const item of this.notes) {
      if (item.note.startMs >= timeMs - tol && item.note.startMs <= timeMs + tol) {
        audioEngine.noteOnAccompaniment(
          item.trackId,
          item.gmProgram,
          item.isDrum,
          item.suggestedInstrument,
          item.note.midi,
          Math.max(20, Math.round(item.note.velocity * 0.78))
        );
        const trackId = item.trackId;
        const midi = item.note.midi;
        const dur = Math.min(900, Math.max(180, item.note.durationMs));
        setTimeout(() => {
          audioEngine.noteOffAccompaniment(trackId, midi);
        }, dur);
      }
    }
  }

  stopAll(): void {
    if (this.activeNotes.size > 0) {
      for (const active of this.activeNotes.values()) {
        audioEngine.noteOffAccompaniment(active.trackId, active.midi);
      }
      this.activeNotes.clear();
    }
    audioEngine.allAccompanimentNotesOff();
  }
}
