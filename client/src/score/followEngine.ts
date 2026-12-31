import {
  applyRangeLimit,
  buildScoreSteps,
  getLoopBoundsMs,
  type ParsedScore,
  type ScoreStep,
} from '@muse-sync/shared';

export type PracticeMode = 'sync' | 'local_preview' | 'personal_wait' | 'room_wait';

export interface KeyGuideInfo {
  color: string;
  folded: boolean;
  hit: boolean;
}

export interface FollowVisualSnapshot {
  guideNotes: Map<number, KeyGuideInfo>;
  feedbackNotes: Map<number, 'hit' | 'wrong'>;
  currentStep: ScoreStep | null;
  currentStepIndex: number;
  totalSteps: number;
  accuracyPct: number | null;
  hitCount: number;
  missOrWrongCount: number;
  /** In room_wait mode, true when local player already finished their notes on this step */
  localStepCompleted: boolean;
}

const SYNC_HIT_WINDOW_MS = 230;
const FEEDBACK_FLASH_MS = 320;

export class FollowEngine {
  private score: ParsedScore | null = null;
  private selectedTrackIds: string[] = [];
  private ffxivRangeMode = false;
  private practiceMode: PracticeMode = 'sync';

  // Steps built for local player's selected tracks (used in personal_wait & sync)
  private localSteps: ScoreStep[] = [];
  // Collaborative steps built across union of room tracks (used in room_wait)
  private roomSteps: ScoreStep[] = [];

  private localStepIndex = 0;
  private roomStepIndex = 0;
  private loopEnabled = false;
  private loopStartMeasure = 1;
  private loopEndMeasure = 4;

  // Currently satisfied MIDI notes in the active wait step
  private hitMidisInStep = new Set<number>();
  private localRoomStepReported = false;

  // Sync mode hit tracking
  private syncHitNoteIds = new Set<string>();
  private syncCountedNoteIds = new Set<string>();
  private syncEvaluatedCount = 0;
  private hitCount = 0;
  private wrongCount = 0;

  // Short-lived key feedback flashes: midi -> { kind, expiresAt }
  private feedbackFlash = new Map<number, { kind: 'hit' | 'wrong'; expiresAt: number }>();

  configure(params: {
    score: ParsedScore | null;
    selectedTrackIds: string[];
    roomUnionTrackIds: string[];
    ffxivRangeMode: boolean;
    practiceMode: PracticeMode;
    loopEnabled: boolean;
    loopStartMeasure: number;
    loopEndMeasure: number;
  }): void {
    const scoreChanged = this.score?.id !== params.score?.id;
    const tracksChanged =
      this.selectedTrackIds.join(',') !== params.selectedTrackIds.join(',') ||
      this.ffxivRangeMode !== params.ffxivRangeMode;

    this.score = params.score;
    this.selectedTrackIds = [...params.selectedTrackIds];
    this.ffxivRangeMode = params.ffxivRangeMode;
    this.practiceMode = params.practiceMode;
    this.loopEnabled = params.loopEnabled;
    this.loopStartMeasure = params.loopStartMeasure;
    this.loopEndMeasure = params.loopEndMeasure;

    if (this.score) {
      if (scoreChanged || tracksChanged) {
        const prevTimeMs = this.localSteps[this.localStepIndex]?.timeMs ?? 0;
        this.localSteps = buildScoreSteps(this.score, this.selectedTrackIds, this.ffxivRangeMode);
        if (scoreChanged) {
          this.localStepIndex = 0;
          this.resetStats();
        } else {
          const idx = this.localSteps.findIndex((s) => s.timeMs >= prevTimeMs - 10);
          this.localStepIndex = idx >= 0 ? idx : 0;
        }
        this.hitMidisInStep.clear();
      }
      this.roomSteps = buildScoreSteps(this.score, params.roomUnionTrackIds, this.ffxivRangeMode);
    } else {
      this.localSteps = [];
      this.roomSteps = [];
      this.localStepIndex = 0;
      this.roomStepIndex = 0;
      this.hitMidisInStep.clear();
      this.resetStats();
    }
  }

  resetStats(): void {
    this.syncHitNoteIds.clear();
    this.syncCountedNoteIds.clear();
    this.syncEvaluatedCount = 0;
    this.hitCount = 0;
    this.wrongCount = 0;
    this.feedbackFlash.clear();
  }

  /**
   * Clears sync hit markers for notes at or after `posMs` so seeking backward or A-B looping
   * in sync / local_preview mode lets the player re-hit those notes cleanly.
   */
  clearSyncHitsFrom(posMs: number): void {
    if (!this.score) return;
    const cutoff = Math.max(0, posMs - 40);
    for (const track of this.score.tracks) {
      for (const n of track.notes) {
        if (n.startMs >= cutoff) {
          this.syncHitNoteIds.delete(n.id);
          this.syncCountedNoteIds.delete(n.id);
        }
      }
    }
  }

  setLocalPositionMs(posMs: number): void {
    if (this.localSteps.length === 0) {
      this.localStepIndex = 0;
      return;
    }
    const idx = this.localSteps.findIndex((s) => s.timeMs >= posMs - 15);
    this.localStepIndex = idx >= 0 ? idx : this.localSteps.length - 1;
    this.hitMidisInStep.clear();
  }

  setLocalStepIndex(stepIndex: number): void {
    if (this.localSteps.length === 0) {
      this.localStepIndex = 0;
      return;
    }
    this.localStepIndex = Math.max(0, Math.min(this.localSteps.length - 1, stepIndex));
    this.hitMidisInStep.clear();
  }

  /**
   * Syncs room_wait step index from server playback state.
   * Returns true if the local performer has NO notes on this step and should immediately report ready.
   */
  syncRoomStepIndex(stepIndex: number): { autoReady: boolean } {
    if (stepIndex !== this.roomStepIndex) {
      this.roomStepIndex = stepIndex;
      this.hitMidisInStep.clear();
      this.localRoomStepReported = false;
    }
    if (this.practiceMode !== 'room_wait' || !this.score) {
      return { autoReady: false };
    }
    const req = this.getMyRequiredNotesForRoomStep();
    if (req.length === 0 && !this.localRoomStepReported) {
      this.localRoomStepReported = true;
      return { autoReady: true };
    }
    return { autoReady: false };
  }

  getLocalStepTimeMs(): number {
    return this.localSteps[this.localStepIndex]?.timeMs ?? 0;
  }

  getLocalStepIndex(): number {
    return this.localStepIndex;
  }

  private getMyRequiredNotesForRoomStep() {
    const step = this.roomSteps[this.roomStepIndex];
    if (!step) return [];
    const myTracks = new Set(this.selectedTrackIds);
    if (myTracks.size === 0) return [];
    return step.notes.filter((n) => myTracks.has(n.trackId));
  }

  /**
   * Processes a local Note-On event from MIDI, computer keyboard, or virtual piano.
   */
  onLocalNoteOn(
    midiNote: number,
    currentPlayheadMs: number,
    isSyncPlaying: boolean
  ): {
    advancedPersonalStep?: { stepIndex: number; timeMs: number };
    completedRoomStep?: number;
  } {
    const now = Date.now();
    if (!this.score) return {};

    // 1. Personal Wait Mode
    if (this.practiceMode === 'personal_wait') {
      const step = this.localSteps[this.localStepIndex];
      if (!step) return {};

      const match = step.notes.find((n) => n.targetMidi === midiNote);
      if (match) {
        if (!this.hitMidisInStep.has(midiNote)) {
          this.hitMidisInStep.add(midiNote);
          this.hitCount++;
        }
        this.feedbackFlash.set(midiNote, { kind: 'hit', expiresAt: now + FEEDBACK_FLASH_MS });

        const allHit = step.notes.every((n) => this.hitMidisInStep.has(n.targetMidi));
        if (allHit) {
          this.hitMidisInStep.clear();
          let nextIdx = this.localStepIndex + 1;
          if (this.loopEnabled && this.score.measures.length > 0) {
            const bounds = getLoopBoundsMs(this.score, this.loopStartMeasure, this.loopEndMeasure);
            if (nextIdx >= this.localSteps.length || this.localSteps[nextIdx].timeMs >= bounds.endMs) {
              const loopIdx = this.localSteps.findIndex((s) => s.timeMs >= bounds.startMs);
              nextIdx = loopIdx >= 0 ? loopIdx : 0;
            }
          } else if (nextIdx >= this.localSteps.length) {
            nextIdx = 0;
          }
          this.localStepIndex = nextIdx;
          return {
            advancedPersonalStep: {
              stepIndex: nextIdx,
              timeMs: this.localSteps[nextIdx]?.timeMs ?? 0,
            },
          };
        }
      } else {
        this.wrongCount++;
        this.feedbackFlash.set(midiNote, { kind: 'wrong', expiresAt: now + FEEDBACK_FLASH_MS });
      }
      return {};
    }

    // 2. Room Collaborative Wait Mode
    if (this.practiceMode === 'room_wait') {
      const reqNotes = this.getMyRequiredNotesForRoomStep();
      if (reqNotes.length === 0 || this.localRoomStepReported) return {};

      const match = reqNotes.find((n) => n.targetMidi === midiNote);
      if (match) {
        if (!this.hitMidisInStep.has(midiNote)) {
          this.hitMidisInStep.add(midiNote);
          this.hitCount++;
        }
        this.feedbackFlash.set(midiNote, { kind: 'hit', expiresAt: now + FEEDBACK_FLASH_MS });

        const allHit = reqNotes.every((n) => this.hitMidisInStep.has(n.targetMidi));
        if (allHit) {
          this.localRoomStepReported = true;
          return { completedRoomStep: this.roomStepIndex };
        }
      } else {
        this.wrongCount++;
        this.feedbackFlash.set(midiNote, { kind: 'wrong', expiresAt: now + FEEDBACK_FLASH_MS });
      }
      return {};
    }

    // 3. Normal Sync Follow-Along Mode
    if (!isSyncPlaying) return {};
    const myTracks = new Set(this.selectedTrackIds);
    let matchedAny = false;

    for (const track of this.score.tracks) {
      if (myTracks.size > 0 && !myTracks.has(track.id)) continue;
      for (const n of track.notes) {
        if (n.tieEnd && !n.tieStart) continue;
        const delta = Math.abs(n.startMs - currentPlayheadMs);
        if (delta > SYNC_HIT_WINDOW_MS) continue;
        const target = applyRangeLimit(n.midi, this.ffxivRangeMode, 'fold') ?? n.midi;
        if (target === midiNote && !this.syncHitNoteIds.has(n.id)) {
          this.syncHitNoteIds.add(n.id);
          if (!this.syncCountedNoteIds.has(n.id)) {
            this.syncCountedNoteIds.add(n.id);
            this.syncEvaluatedCount++;
          }
          this.hitCount++;
          matchedAny = true;
          break;
        }
      }
      if (matchedAny) break;
    }

    if (matchedAny) {
      this.feedbackFlash.set(midiNote, { kind: 'hit', expiresAt: now + FEEDBACK_FLASH_MS });
    } else {
      this.wrongCount++;
      this.feedbackFlash.set(midiNote, { kind: 'wrong', expiresAt: now + FEEDBACK_FLASH_MS });
    }

    return {};
  }

  /**
   * Produces current guide highlights, feedback flashes, and lightweight accuracy stats.
   */
  getSnapshot(currentPlayheadMs: number, isSyncPlaying: boolean): FollowVisualSnapshot {
    const now = Date.now();
    const feedbackNotes = new Map<number, 'hit' | 'wrong'>();
    for (const [midi, item] of this.feedbackFlash.entries()) {
      if (now >= item.expiresAt) {
        this.feedbackFlash.delete(midi);
      } else {
        feedbackNotes.set(midi, item.kind);
      }
    }

    const guideNotes = new Map<number, KeyGuideInfo>();

    if (this.practiceMode === 'personal_wait') {
      const step = this.localSteps[this.localStepIndex] ?? null;
      if (step) {
        for (const n of step.notes) {
          guideNotes.set(n.targetMidi, {
            color: n.color,
            folded: n.folded,
            hit: this.hitMidisInStep.has(n.targetMidi),
          });
        }
      }
      const totalAttempts = this.hitCount + this.wrongCount;
      return {
        guideNotes,
        feedbackNotes,
        currentStep: step,
        currentStepIndex: this.localStepIndex,
        totalSteps: this.localSteps.length,
        accuracyPct: totalAttempts > 0 ? Math.round((this.hitCount / totalAttempts) * 100) : null,
        hitCount: this.hitCount,
        missOrWrongCount: this.wrongCount,
        localStepCompleted: false,
      };
    }

    if (this.practiceMode === 'room_wait') {
      const step = this.roomSteps[this.roomStepIndex] ?? null;
      const req = this.getMyRequiredNotesForRoomStep();
      for (const n of req) {
        guideNotes.set(n.targetMidi, {
          color: n.color,
          folded: n.folded,
          hit: this.hitMidisInStep.has(n.targetMidi),
        });
      }
      const totalAttempts = this.hitCount + this.wrongCount;
      return {
        guideNotes,
        feedbackNotes,
        currentStep: step,
        currentStepIndex: this.roomStepIndex,
        totalSteps: this.roomSteps.length,
        accuracyPct: totalAttempts > 0 ? Math.round((this.hitCount / totalAttempts) * 100) : null,
        hitCount: this.hitCount,
        missOrWrongCount: this.wrongCount,
        localStepCompleted: this.localRoomStepReported,
      };
    }

    // Sync mode: highlight notes approaching hitline (-90ms .. +240ms) and count missed passed notes
    if (this.score) {
      const myTracks = new Set(this.selectedTrackIds);
      for (const track of this.score.tracks) {
        if (myTracks.size > 0 && !myTracks.has(track.id)) continue;
        for (const n of track.notes) {
          if (n.tieEnd && !n.tieStart) continue;
          const target = applyRangeLimit(n.midi, this.ffxivRangeMode, 'fold') ?? n.midi;
          const folded = target !== n.midi;

          if (n.startMs >= currentPlayheadMs - 90 && n.startMs <= currentPlayheadMs + 240) {
            guideNotes.set(target, {
              color: track.color,
              folded,
              hit: this.syncHitNoteIds.has(n.id),
            });
          } else if (
            isSyncPlaying &&
            n.startMs < currentPlayheadMs - SYNC_HIT_WINDOW_MS &&
            n.startMs > currentPlayheadMs - 1500 &&
            !this.syncCountedNoteIds.has(n.id)
          ) {
            this.syncCountedNoteIds.add(n.id);
            this.syncEvaluatedCount++;
          }
        }
      }
    }

    const total = this.syncEvaluatedCount + this.wrongCount;
    const accuracyPct = total > 0 ? Math.min(100, Math.round((this.hitCount / total) * 100)) : null;

    return {
      guideNotes,
      feedbackNotes,
      currentStep: null,
      currentStepIndex: 0,
      totalSteps: this.localSteps.length,
      accuracyPct,
      hitCount: this.hitCount,
      missOrWrongCount: Math.max(0, this.syncEvaluatedCount - this.hitCount) + this.wrongCount,
      localStepCompleted: false,
    };
  }
}
