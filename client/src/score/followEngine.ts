import {
  applyRangeLimit,
  buildScoreSteps,
  computeRoomWaitState,
  computeWaitFlowState,
  getLoopBoundsMs,
  type ParsedScore,
  type RoomScorePlaybackState,
  type ScoreStep,
  type WaitFlowComputedState,
} from '@muse-sync/shared';

export type PracticeMode = 'sync' | 'local_preview' | 'personal_wait' | 'room_wait';
export type WaitFlowPhase = 'idle' | 'waiting' | 'flowing' | 'paused' | 'finished';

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
  /** Active wait-mode flow phase ('idle' in continuous modes) */
  waitFlowPhase: WaitFlowPhase;
}

const SYNC_HIT_WINDOW_MS = 230;
const WAIT_PRE_HIT_WINDOW_REAL_MS = 220;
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

  // Continuous-flow state for personal_wait
  private localWaitSpeed = 1;
  private localFlowPlaying = false;
  private localFlowPositionMs = 0;
  private localFlowAnchorRealMs = 0;
  private localFlowStepTimeMs = 0;
  private localFlowLoopWrap = false;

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
    localWaitSpeed?: number;
  }): void {
    const now = Date.now();
    const scoreChanged = this.score?.id !== params.score?.id;
    const tracksChanged =
      this.selectedTrackIds.join(',') !== params.selectedTrackIds.join(',') ||
      this.ffxivRangeMode !== params.ffxivRangeMode;
    const nextSpeed = Math.max(0.25, Math.min(1.5, params.localWaitSpeed ?? this.localWaitSpeed));
    const speedChanged = Math.abs(nextSpeed - this.localWaitSpeed) > 0.0001;
    const loopChanged =
      this.loopEnabled !== params.loopEnabled ||
      this.loopStartMeasure !== params.loopStartMeasure ||
      this.loopEndMeasure !== params.loopEndMeasure;

    // Snapshot flowing personal_wait position before applying speed/loop changes
    if (
      !scoreChanged &&
      !tracksChanged &&
      this.score &&
      this.practiceMode === 'personal_wait' &&
      (speedChanged || loopChanged)
    ) {
      const prevState = this.getLocalWaitState(now);
      this.localFlowPositionMs = prevState.positionMs;
      this.localFlowLoopWrap = Boolean(this.localFlowLoopWrap && !prevState.hasWrapped);
      this.localFlowPlaying = prevState.isFlowing;
      this.localFlowAnchorRealMs = now;
    }

    const prevPlayheadMs = this.score ? this.getLocalWaitState(now).positionMs : 0;

    this.score = params.score;
    this.selectedTrackIds = [...params.selectedTrackIds];
    this.ffxivRangeMode = params.ffxivRangeMode;
    this.practiceMode = params.practiceMode;
    this.loopEnabled = params.loopEnabled;
    this.loopStartMeasure = params.loopStartMeasure;
    this.loopEndMeasure = params.loopEndMeasure;
    this.localWaitSpeed = nextSpeed;

    if (this.score) {
      if (scoreChanged || tracksChanged) {
        this.localSteps = buildScoreSteps(this.score, this.selectedTrackIds, this.ffxivRangeMode);
        if (scoreChanged) {
          this.snapLocalToStep(0, now);
          this.resetStats();
        } else {
          const idx = this.localSteps.findIndex((s) => s.timeMs >= prevPlayheadMs - 15);
          this.snapLocalToStep(idx >= 0 ? idx : Math.max(0, this.localSteps.length - 1), now);
        }
        this.hitMidisInStep.clear();
      } else if (!this.loopEnabled && this.localFlowLoopWrap) {
        this.localFlowLoopWrap = false;
        this.localFlowStepTimeMs = Math.max(
          this.localFlowPositionMs,
          this.localSteps[this.localStepIndex]?.timeMs ?? this.score.durationMs
        );
      }
      this.roomSteps = buildScoreSteps(this.score, params.roomUnionTrackIds, this.ffxivRangeMode);
    } else {
      this.localSteps = [];
      this.roomSteps = [];
      this.localStepIndex = 0;
      this.roomStepIndex = 0;
      this.localFlowPlaying = false;
      this.localFlowPositionMs = 0;
      this.localFlowStepTimeMs = 0;
      this.localFlowLoopWrap = false;
      this.hitMidisInStep.clear();
      this.resetStats();
    }
  }

  private snapLocalToStep(stepIndex: number, now = Date.now()): void {
    if (this.localSteps.length === 0) {
      this.localStepIndex = 0;
      this.localFlowPositionMs = 0;
      this.localFlowStepTimeMs = 0;
      this.localFlowPlaying = false;
      this.localFlowLoopWrap = false;
      this.localFlowAnchorRealMs = now;
      this.hitMidisInStep.clear();
      return;
    }
    const clamped = Math.max(0, Math.min(this.localSteps.length - 1, stepIndex));
    const stepMs = this.localSteps[clamped].timeMs;
    this.localStepIndex = clamped;
    this.localFlowPositionMs = stepMs;
    this.localFlowStepTimeMs = stepMs;
    this.localFlowPlaying = false;
    this.localFlowLoopWrap = false;
    this.localFlowAnchorRealMs = now;
    this.hitMidisInStep.clear();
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

  setLocalPositionMs(posMs: number, now = Date.now()): void {
    if (this.localSteps.length === 0) {
      this.snapLocalToStep(0, now);
      return;
    }
    const idx = this.localSteps.findIndex((s) => s.timeMs >= posMs - 15);
    this.snapLocalToStep(idx >= 0 ? idx : this.localSteps.length - 1, now);
  }

  setLocalStepIndex(stepIndex: number, now = Date.now()): void {
    this.snapLocalToStep(stepIndex, now);
  }

  pauseLocalWait(now = Date.now()): void {
    const waitState = this.getLocalWaitState(now);
    this.localFlowPositionMs = waitState.positionMs;
    this.localFlowLoopWrap = Boolean(this.localFlowLoopWrap && !waitState.hasWrapped);
    this.localFlowPlaying = false;
    this.localFlowAnchorRealMs = now;
  }

  resumeLocalWait(now = Date.now()): void {
    const waitState = this.getLocalWaitState(now);
    if (waitState.isFinished || (this.localSteps.length > 0 && this.localStepIndex >= this.localSteps.length)) {
      let startIdx = 0;
      if (this.loopEnabled && this.score && this.score.measures.length > 0) {
        const bounds = getLoopBoundsMs(this.score, this.loopStartMeasure, this.loopEndMeasure);
        const loopIdx = this.localSteps.findIndex(
          (s) => s.timeMs >= bounds.startMs && s.timeMs < bounds.endMs
        );
        if (loopIdx >= 0) startIdx = loopIdx;
      }
      this.snapLocalToStep(startIdx, now);
      return;
    }
    if (waitState.isManuallyPaused) {
      this.localFlowPlaying = true;
      this.localFlowAnchorRealMs = now;
    }
  }

  getLocalWaitState(now = Date.now()): WaitFlowComputedState {
    return computeWaitFlowState(
      {
        isPlaying: this.localFlowPlaying,
        positionMs: this.localFlowPositionMs,
        anchorTimeMs: this.localFlowAnchorRealMs,
        speed: this.localWaitSpeed,
        stepIndex: this.localStepIndex,
        stepTimeMs: this.localFlowStepTimeMs,
        loopEnabled: this.loopEnabled,
        loopStartMeasure: this.loopStartMeasure,
        loopEndMeasure: this.loopEndMeasure,
        waitLoopWrap: this.localFlowLoopWrap,
      },
      this.score,
      now,
      this.localSteps.length
    );
  }

  getRoomWaitState(playback: RoomScorePlaybackState, serverNow: number): WaitFlowComputedState {
    return computeRoomWaitState(playback, this.score, serverNow, this.roomSteps.length);
  }

  getLocalPlayheadMs(now = Date.now()): number {
    return this.getLocalWaitState(now).positionMs;
  }

  getLocalWaitAnchorPosMs(): number {
    return this.localFlowPositionMs;
  }

  getLocalStepTimeMs(): number {
    return this.localSteps[this.localStepIndex]?.timeMs ?? this.localFlowStepTimeMs;
  }

  getLocalStepIndex(): number {
    return this.localStepIndex;
  }

  getRoomStepCount(): number {
    return this.roomSteps.length;
  }

  /**
   * Syncs room_wait step index from server playback state.
   * Returns true if the local performer has NO notes on this valid step and should report ready.
   */
  syncRoomStepIndex(stepIndex: number): { autoReady: boolean } {
    if (stepIndex !== this.roomStepIndex) {
      this.roomStepIndex = stepIndex;
      this.hitMidisInStep.clear();
      this.localRoomStepReported = false;
    }
    if (
      this.practiceMode !== 'room_wait' ||
      !this.score ||
      stepIndex < 0 ||
      stepIndex >= this.roomSteps.length
    ) {
      return { autoReady: false };
    }
    const req = this.getMyRequiredNotesForRoomStep();
    if (req.length === 0 && !this.localRoomStepReported) {
      this.localRoomStepReported = true;
      return { autoReady: true };
    }
    return { autoReady: false };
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
    isSyncPlaying: boolean,
    roomPlayback?: RoomScorePlaybackState,
    serverNow?: number,
    nowOverride?: number
  ): {
    advancedPersonalStep?: { stepIndex: number; timeMs: number };
    completedRoomStep?: number;
  } {
    const now = nowOverride ?? Date.now();
    if (!this.score) return {};

    // 1. Personal Wait Mode (Continuous flow + pause at hitline + 220ms pre-hit window)
    if (this.practiceMode === 'personal_wait') {
      const waitState = this.getLocalWaitState(now);
      if (waitState.isFinished || waitState.isManuallyPaused) return {};

      const step = this.localSteps[this.localStepIndex];
      if (!step) return {};

      const realRemainingMs = waitState.remainingScoreMsToTarget / Math.max(0.25, this.localWaitSpeed);
      const inAcceptWindow =
        waitState.isWaitingAtTarget ||
        (waitState.isFlowing && realRemainingMs <= WAIT_PRE_HIT_WINDOW_REAL_MS);

      if (!inAcceptWindow) {
        this.wrongCount++;
        this.feedbackFlash.set(midiNote, { kind: 'wrong', expiresAt: now + FEEDBACK_FLASH_MS });
        return {};
      }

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
          const curPos = waitState.positionMs;
          const stillBeforeWrap = Boolean(this.localFlowLoopWrap && !waitState.hasWrapped);
          const nextIdx = this.localStepIndex + 1;

          if (this.loopEnabled && this.score.measures.length > 0) {
            const bounds = getLoopBoundsMs(this.score, this.loopStartMeasure, this.loopEndMeasure);
            if (nextIdx >= this.localSteps.length || this.localSteps[nextIdx].timeMs >= bounds.endMs) {
              const loopIdx = this.localSteps.findIndex(
                (s) => s.timeMs >= bounds.startMs && s.timeMs < bounds.endMs
              );
              if (loopIdx >= 0) {
                this.localStepIndex = loopIdx;
                this.localFlowPositionMs = curPos;
                this.localFlowAnchorRealMs = now;
                this.localFlowStepTimeMs = this.localSteps[loopIdx].timeMs;
                this.localFlowLoopWrap = true;
                this.localFlowPlaying = true;
              } else {
                this.localStepIndex = this.localSteps.length;
                this.localFlowPositionMs = bounds.startMs;
                this.localFlowAnchorRealMs = now;
                this.localFlowStepTimeMs = bounds.startMs;
                this.localFlowLoopWrap = false;
                this.localFlowPlaying = false;
              }
            } else {
              this.localStepIndex = nextIdx;
              this.localFlowPositionMs = curPos;
              this.localFlowAnchorRealMs = now;
              this.localFlowStepTimeMs = this.localSteps[nextIdx].timeMs;
              this.localFlowLoopWrap = stillBeforeWrap;
              this.localFlowPlaying = true;
            }
          } else if (nextIdx >= this.localSteps.length) {
            const endMs = Math.max(curPos, this.score.durationMs);
            this.localStepIndex = this.localSteps.length;
            this.localFlowPositionMs = curPos;
            this.localFlowAnchorRealMs = now;
            this.localFlowStepTimeMs = endMs;
            this.localFlowLoopWrap = false;
            this.localFlowPlaying = endMs > curPos + 1;
          } else {
            this.localStepIndex = nextIdx;
            this.localFlowPositionMs = curPos;
            this.localFlowAnchorRealMs = now;
            this.localFlowStepTimeMs = this.localSteps[nextIdx].timeMs;
            this.localFlowLoopWrap = false;
            this.localFlowPlaying = true;
          }

          return {
            advancedPersonalStep: {
              stepIndex: this.localStepIndex,
              timeMs: curPos,
            },
          };
        }
      } else {
        this.wrongCount++;
        this.feedbackFlash.set(midiNote, { kind: 'wrong', expiresAt: now + FEEDBACK_FLASH_MS });
      }
      return {};
    }

    // 2. Room Collaborative Wait Mode (Continuous flow + pause at hitline + 220ms pre-hit window)
    if (this.practiceMode === 'room_wait') {
      const waitState = roomPlayback
        ? this.getRoomWaitState(roomPlayback, serverNow ?? now)
        : null;
      if (waitState && (waitState.isFinished || waitState.isManuallyPaused)) return {};

      const reqNotes = this.getMyRequiredNotesForRoomStep();
      if (reqNotes.length === 0 || this.localRoomStepReported) return {};

      const speed = Math.max(0.25, roomPlayback?.speed || 1);
      const inAcceptWindow =
        !waitState ||
        waitState.isWaitingAtTarget ||
        (waitState.isFlowing &&
          waitState.remainingScoreMsToTarget / speed <= WAIT_PRE_HIT_WINDOW_REAL_MS);

      if (!inAcceptWindow) {
        this.wrongCount++;
        this.feedbackFlash.set(midiNote, { kind: 'wrong', expiresAt: now + FEEDBACK_FLASH_MS });
        return {};
      }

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
   * Produces current guide highlights, feedback flashes, wait flow phase, and accuracy stats.
   */
  getSnapshot(
    currentPlayheadMs: number,
    isSyncPlaying: boolean,
    roomPlayback?: RoomScorePlaybackState,
    serverNow?: number,
    nowOverride?: number
  ): FollowVisualSnapshot {
    const now = nowOverride ?? Date.now();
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
      const waitState = this.getLocalWaitState(now);
      const step = this.localSteps[this.localStepIndex] ?? null;
      const waitFlowPhase: WaitFlowPhase = waitState.isFinished
        ? 'finished'
        : waitState.isFlowing
          ? 'flowing'
          : waitState.isManuallyPaused
            ? 'paused'
            : 'waiting';

      // Light up target keys only when stopped and waiting at the hitline
      if (step && waitState.isWaitingAtTarget) {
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
        waitFlowPhase,
      };
    }

    if (this.practiceMode === 'room_wait') {
      const waitState = roomPlayback
        ? this.getRoomWaitState(roomPlayback, serverNow ?? now)
        : null;
      const step = this.roomSteps[this.roomStepIndex] ?? null;
      const waitFlowPhase: WaitFlowPhase = !waitState
        ? 'waiting'
        : waitState.isFinished
          ? 'finished'
          : waitState.isFlowing
            ? 'flowing'
            : waitState.isManuallyPaused
              ? 'paused'
              : 'waiting';

      if (!waitState || waitState.isWaitingAtTarget) {
        const req = this.getMyRequiredNotesForRoomStep();
        for (const n of req) {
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
        currentStepIndex: this.roomStepIndex,
        totalSteps: this.roomSteps.length,
        accuracyPct: totalAttempts > 0 ? Math.round((this.hitCount / totalAttempts) * 100) : null,
        hitCount: this.hitCount,
        missOrWrongCount: this.wrongCount,
        localStepCompleted: this.localRoomStepReported,
        waitFlowPhase,
      };
    }

    // Sync / local_preview mode: highlight notes approaching hitline (-90ms .. +240ms) and count missed passed notes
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
      waitFlowPhase: 'idle',
    };
  }
}
