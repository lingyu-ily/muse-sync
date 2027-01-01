import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  computeSyncedScorePositionMs,
  fifthsToKeyLabel,
  findMeasureAtMs,
  getInstrument,
  getLoopBoundsMs,
  isSyncedScorePlaybackActive,
  type FfxivInstrumentId,
  type JianpuKeyMode,
  type MemberState,
  type OmrHealthStatus,
  type ParsedScore,
  type RoomScoreState,
  type ScoreTransportCommand,
  type ScoreViewMode,
} from '@muse-sync/shared';
import {
  ChevronLeft,
  ChevronRight,
  FolderOpen,
  Headphones,
  Maximize2,
  Minimize2,
  Moon,
  Pause,
  PencilLine,
  Play,
  RefreshCw,
  Repeat,
  RotateCcw,
  Square,
  Sun,
  Upload,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { KeybindingConfig } from '../../input/keyboardMap.js';
import { AccompanimentPlayer, type ScoreAudioMode } from '../../score/accompanimentPlayer.js';
import {
  FollowEngine,
  type FollowVisualSnapshot,
  type PracticeMode,
} from '../../score/followEngine.js';
import { JIANPU_DENSITY_SPECS, type JianpuDensity } from '../../score/jianpuLayout.js';
import { JianpuCorrectionModal } from './JianpuCorrectionModal.js';
import { JianpuView } from './JianpuView.js';
import { ScoreQueueDrawer } from './ScoreQueueDrawer.js';
import { StaffView } from './StaffView.js';
import { WaterfallCanvas } from './WaterfallCanvas.js';

interface ScoreWorkspaceProps {
  roomCode: string;
  selfId: string;
  selfInstrument: FfxivInstrumentId;
  members: MemberState[];
  scoreState: RoomScoreState;
  activeScore: ParsedScore | null;
  loadingScore: boolean;
  omrStatus: OmrHealthStatus | null;
  full88: boolean;
  focusMode: boolean;
  ffxivRangeMode: boolean;
  keybindings: KeybindingConfig;
  baseOctave: number;
  transpose: number;
  activeNotes: Map<number, string[]>;
  getServerNow: () => number;
  scrollLeftSync?: number;
  onScrollHorizontal?: (scrollLeft: number) => void;
  onToggleFocusMode: () => void;
  onSelectScore: (scoreId: string) => void;
  onRemoveScore: (scoreId: string) => void;
  onToggleAllowAllControl: (allow: boolean) => void;
  onSelectTracks: (trackIds: string[]) => void;
  onTransport: (command: ScoreTransportCommand) => void;
  onReportStepReady: (stepIndex: number, ready: boolean) => void;
  onUnlockAudio: () => Promise<void>;
  onFollowVisualChange: (snapshot: FollowVisualSnapshot) => void;
  registerNoteInputHandler: (handler: ((midiNote: number) => void) | null) => void;
}

interface LocalPreviewPlaybackState {
  isPlaying: boolean;
  positionMs: number;
  anchorLocalTime: number;
  speed: number;
  loopEnabled: boolean;
  loopStartMeasure: number;
  loopEndMeasure: number;
  seekSeq: number;
}

interface LocalWaitConfigState {
  speed: number;
  loopEnabled: boolean;
  loopStartMeasure: number;
  loopEndMeasure: number;
}

function createDefaultLocalPreviewState(totalMeasures = 4): LocalPreviewPlaybackState {
  return {
    isPlaying: false,
    positionMs: 0,
    anchorLocalTime: Date.now(),
    speed: 1,
    loopEnabled: false,
    loopStartMeasure: 1,
    loopEndMeasure: Math.max(1, Math.min(4, totalMeasures)),
    seekSeq: 0,
  };
}

function createDefaultLocalWaitConfig(totalMeasures = 4): LocalWaitConfigState {
  return {
    speed: 1,
    loopEnabled: false,
    loopStartMeasure: 1,
    loopEndMeasure: Math.max(1, Math.min(4, totalMeasures)),
  };
}

function computeLocalPreviewPositionMs(
  local: LocalPreviewPlaybackState,
  score: ParsedScore | null,
  nowMs: number
): number {
  if (!local.isPlaying) {
    return Math.max(0, local.positionMs);
  }
  const elapsedMs = Math.max(0, nowMs - local.anchorLocalTime);
  const speed = Math.max(0.25, Math.min(1.5, local.speed || 1));
  let posMs = local.positionMs + elapsedMs * speed;

  if (score) {
    if (local.loopEnabled && score.measures.length > 0) {
      const { startMs, endMs } = getLoopBoundsMs(score, local.loopStartMeasure, local.loopEndMeasure);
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

const KEY_FIFTHS_CHOICES = [-5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5, 6] as const;

function formatTimeMs(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function ScoreWorkspace(props: ScoreWorkspaceProps) {
  const {
    roomCode,
    selfId,
    selfInstrument,
    members,
    scoreState,
    activeScore,
    loadingScore,
    omrStatus,
    full88,
    focusMode,
    ffxivRangeMode,
    keybindings,
    baseOctave,
    transpose,
    activeNotes,
    getServerNow,
    scrollLeftSync,
    onScrollHorizontal,
    onToggleFocusMode,
    onSelectScore,
    onRemoveScore,
    onToggleAllowAllControl,
    onSelectTracks,
    onTransport,
    onReportStepReady,
    onUnlockAudio,
    onFollowVisualChange,
    registerNoteInputHandler,
  } = props;

  const selfMember = members.find((m) => m.id === selfId);
  const isHost = Boolean(selfMember?.isHost);
  const canControl = isHost || scoreState.playback.allowAllControl;

  // UI view preferences
  const [viewMode, setViewMode] = useState<ScoreViewMode>('waterfall');
  const [localOverrideMode, setLocalOverrideMode] = useState<'none' | 'local_preview' | 'personal_wait'>('none');
  const [localPreview, setLocalPreview] = useState<LocalPreviewPlaybackState>(() =>
    createDefaultLocalPreviewState()
  );
  const [localWaitConfig, setLocalWaitConfig] = useState<LocalWaitConfigState>(() =>
    createDefaultLocalWaitConfig()
  );
  const [showNoteNames, setShowNoteNames] = useState(true);
  const [showKeyHints, setShowKeyHints] = useState(true);
  const [jianpuKeyMode, setJianpuKeyMode] = useState<JianpuKeyMode>('fixed');
  const [manualKeyFifths, setManualKeyFifths] = useState<number | null>(null);
  const [jianpuDensity, setJianpuDensity] = useState<JianpuDensity>('comfortable');
  const [paperTheme, setPaperTheme] = useState<'dark' | 'parchment'>('dark');
  const [queueOpen, setQueueOpen] = useState(false);
  const [editingJianpuScoreId, setEditingJianpuScoreId] = useState<string | null>(null);
  const [tracksExpanded, setTracksExpanded] = useState(true);

  const activeQueueItem = useMemo(
    () => scoreState.queue.find((q) => q.id === scoreState.activeScoreId) ?? null,
    [scoreState.queue, scoreState.activeScoreId]
  );

  // Local score audio preferences (remembered independently for ensemble/wait vs local preview)
  const [ensembleAudioMode, setEnsembleAudioMode] = useState<ScoreAudioMode>('unselected');
  const [previewAudioMode, setPreviewAudioMode] = useState<ScoreAudioMode>('all');
  const [accVolume, setAccVolume] = useState(65);

  // Live UI readout updated at ~15fps (canvas runs at 60fps directly via refs)
  const [displayPosMs, setDisplayPosMs] = useState(0);
  const [followSnap, setFollowSnap] = useState<FollowVisualSnapshot>(() => ({
    guideNotes: new Map(),
    feedbackNotes: new Map(),
    currentStep: null,
    currentStepIndex: 0,
    totalSteps: 0,
    accuracyPct: null,
    hitCount: 0,
    missOrWrongCount: 0,
    localStepCompleted: false,
    waitFlowPhase: 'idle',
  }));

  const followEngineRef = useRef<FollowEngine>(new FollowEngine());
  const accPlayerRef = useRef<AccompanimentPlayer>(new AccompanimentPlayer());
  const lastAutoAssignedScoreRef = useRef<string | null>(null);

  // Selected tracks for self
  const mySelectedTracks = useMemo(() => {
    const assigned = scoreState.trackAssignments[selfId];
    if (assigned && assigned.length > 0) return assigned;
    return activeScore?.tracks.map((t) => t.id) ?? [];
  }, [scoreState.trackAssignments, selfId, activeScore]);

  // Union of tracks claimed across room performers (for collaborative room_wait)
  const roomUnionTrackIds = useMemo(() => {
    const set = new Set<string>();
    for (const m of members) {
      if (m.role !== 'performer') continue;
      for (const tid of scoreState.trackAssignments[m.id] ?? []) {
        set.add(tid);
      }
    }
    return Array.from(set);
  }, [members, scoreState.trackAssignments]);

  // Effective practice mode: local overrides ('local_preview' / 'personal_wait') take priority over room mode
  const practiceMode: PracticeMode = useMemo(() => {
    if (localOverrideMode === 'local_preview') return 'local_preview';
    if (localOverrideMode === 'personal_wait') return 'personal_wait';
    return scoreState.playback.mode === 'room_wait' ? 'room_wait' : 'sync';
  }, [localOverrideMode, scoreState.playback.mode]);

  const isLocalPreview = practiceMode === 'local_preview';
  const isPersonalWait = practiceMode === 'personal_wait';
  const isContinuousMode = practiceMode === 'sync' || isLocalPreview;
  const isLocalDetached = localOverrideMode !== 'none';
  const activeAudioMode: ScoreAudioMode = isLocalPreview ? previewAudioMode : ensembleAudioMode;

  const activeLoopEnabled = isLocalPreview
    ? localPreview.loopEnabled
    : isPersonalWait
      ? localWaitConfig.loopEnabled
      : scoreState.playback.loopEnabled;
  const activeLoopStartMeasure = isLocalPreview
    ? localPreview.loopStartMeasure
    : isPersonalWait
      ? localWaitConfig.loopStartMeasure
      : scoreState.playback.loopStartMeasure;
  const activeLoopEndMeasure = isLocalPreview
    ? localPreview.loopEndMeasure
    : isPersonalWait
      ? localWaitConfig.loopEndMeasure
      : scoreState.playback.loopEndMeasure;
  const activeSpeed = isLocalPreview
    ? localPreview.speed
    : isPersonalWait
      ? localWaitConfig.speed
      : scoreState.playback.speed;
  const isTransportPlaying = isLocalPreview ? localPreview.isPlaying : scoreState.playback.isPlaying;
  const canUseTransport = isLocalPreview || canControl;
  const canEditSpeedAndLoop = isLocalDetached || canControl;
  const canControlWait = isPersonalWait || canControl;
  const selfInstrumentName = getInstrument(selfInstrument).nameZh;

  // Auto-claim first track (or all tracks if <= 2) when a brand new score loads and member hasn't selected yet
  useEffect(() => {
    if (!activeScore || !selfMember || selfMember.role !== 'performer') return;
    if (lastAutoAssignedScoreRef.current === activeScore.id) return;
    lastAutoAssignedScoreRef.current = activeScore.id;
    const existing = scoreState.trackAssignments[selfId];
    if (!existing || existing.length === 0) {
      const defaults =
        activeScore.tracks.length <= 2
          ? activeScore.tracks.map((t) => t.id)
          : [activeScore.tracks[0].id];
      onSelectTracks(defaults);
    }
  }, [activeScore, onSelectTracks, scoreState.trackAssignments, selfId, selfMember]);

  // Reset local preview & local wait state cleanly whenever active score changes
  useEffect(() => {
    accPlayerRef.current.stopAll();
    setLocalPreview(createDefaultLocalPreviewState(activeScore?.totalMeasures ?? 4));
    setLocalWaitConfig(createDefaultLocalWaitConfig(activeScore?.totalMeasures ?? 4));
    setDisplayPosMs(0);
  }, [activeScore?.id, activeScore?.totalMeasures]);

  // Reconfigure FollowEngine whenever score / tracks / range / mode / speed / loop change
  useEffect(() => {
    followEngineRef.current.configure({
      score: activeScore,
      selectedTrackIds: mySelectedTracks,
      roomUnionTrackIds,
      ffxivRangeMode,
      practiceMode,
      loopEnabled: activeLoopEnabled,
      loopStartMeasure: activeLoopStartMeasure,
      loopEndMeasure: activeLoopEndMeasure,
      localWaitSpeed: localWaitConfig.speed,
    });
  }, [
    activeScore,
    mySelectedTracks,
    roomUnionTrackIds,
    ffxivRangeMode,
    practiceMode,
    activeLoopEnabled,
    activeLoopStartMeasure,
    activeLoopEndMeasure,
    localWaitConfig.speed,
  ]);

  // Sync room_wait step index from server
  useEffect(() => {
    if (practiceMode !== 'room_wait') return;
    const { autoReady } = followEngineRef.current.syncRoomStepIndex(scoreState.playback.stepIndex);
    if (autoReady && selfMember?.role === 'performer') {
      onReportStepReady(scoreState.playback.stepIndex, true);
    }
  }, [practiceMode, scoreState.playback.stepIndex, onReportStepReady, selfMember?.role]);

  // Configure local accompaniment & melody preview player
  useEffect(() => {
    accPlayerRef.current.setConfig(activeAudioMode, accVolume / 100);
  }, [activeAudioMode, accVolume]);

  useEffect(() => {
    accPlayerRef.current.load({
      score: activeScore,
      playerSelectedTrackIds: mySelectedTracks,
      selfInstrument,
      ffxivRangeMode,
    });
  }, [activeScore, mySelectedTracks, selfInstrument, ffxivRangeMode]);

  // Stop accompaniment cleanly on unmount
  useEffect(() => {
    const player = accPlayerRef.current;
    return () => player.stopAll();
  }, []);

  // Fast real-time playhead getter (used by 60fps WaterfallCanvas & note matching)
  const playbackRef = useRef(scoreState.playback);
  const localPreviewRef = useRef(localPreview);
  const localWaitConfigRef = useRef(localWaitConfig);
  const scoreRef = useRef(activeScore);
  const practiceModeRef = useRef(practiceMode);
  playbackRef.current = scoreState.playback;
  localPreviewRef.current = localPreview;
  localWaitConfigRef.current = localWaitConfig;
  scoreRef.current = activeScore;
  practiceModeRef.current = practiceMode;

  const getPlayheadMs = useCallback((): number => {
    if (practiceModeRef.current === 'personal_wait') {
      return followEngineRef.current.getLocalPlayheadMs();
    }
    if (practiceModeRef.current === 'local_preview') {
      return computeLocalPreviewPositionMs(localPreviewRef.current, scoreRef.current, Date.now());
    }
    if (practiceModeRef.current === 'room_wait') {
      return followEngineRef.current.getRoomWaitState(playbackRef.current, getServerNow()).positionMs;
    }
    return computeSyncedScorePositionMs(playbackRef.current, scoreRef.current, getServerNow());
  }, [getServerNow]);

  const getFollowSnapshot = useCallback((): FollowVisualSnapshot => {
    const serverNow = getServerNow();
    const pos = getPlayheadMs();
    const isContinuousPlaying =
      (practiceModeRef.current === 'sync' && playbackRef.current.isPlaying) ||
      (practiceModeRef.current === 'local_preview' && localPreviewRef.current.isPlaying);
    return followEngineRef.current.getSnapshot(
      pos,
      isContinuousPlaying,
      playbackRef.current,
      serverNow
    );
  }, [getPlayheadMs, getServerNow]);

  // Scheduler loop: 20ms accompaniment tick + 60ms UI/keyboard highlight snapshot (only commits React state when values actually change)
  useEffect(() => {
    let tickCount = 0;
    let lastPosMs = -1;
    let prevTickPosMs = -1;
    let lastSnapSig = '';
    let startedSyncAnchor: number | null = null;
    let lastLocalSeekSeq = localPreviewRef.current.seekSeq;

    const buildSnapSignature = (snap: FollowVisualSnapshot): string => {
      let guidePart = '';
      snap.guideNotes.forEach((v, k) => {
        guidePart += `${k}:${v.hit ? 1 : 0}:${v.folded ? 1 : 0},`;
      });
      let fbPart = '';
      snap.feedbackNotes.forEach((v, k) => {
        fbPart += `${k}:${v},`;
      });
      return `${snap.currentStepIndex}|${snap.totalSteps}|${snap.hitCount}|${snap.missOrWrongCount}|${snap.localStepCompleted ? 1 : 0}|${snap.waitFlowPhase}|${guidePart}|${fbPart}`;
    };

    const timer = setInterval(() => {
      const mode = practiceModeRef.current;
      const score = scoreRef.current;
      const now = Date.now();
      const serverNow = getServerNow();

      const localWaitState =
        mode === 'personal_wait' ? followEngineRef.current.getLocalWaitState(now) : null;
      const roomWaitState =
        mode === 'room_wait'
          ? followEngineRef.current.getRoomWaitState(playbackRef.current, serverNow)
          : null;

      const pos =
        mode === 'personal_wait'
          ? localWaitState!.positionMs
          : mode === 'room_wait'
            ? roomWaitState!.positionMs
            : mode === 'local_preview'
              ? computeLocalPreviewPositionMs(localPreviewRef.current, score, now)
              : computeSyncedScorePositionMs(playbackRef.current, score, serverNow);

      let isContinuousPlaying =
        (mode === 'sync' && playbackRef.current.isPlaying) ||
        (mode === 'local_preview' && localPreviewRef.current.isPlaying);

      if (mode === 'local_preview' && localPreviewRef.current.seekSeq !== lastLocalSeekSeq) {
        lastLocalSeekSeq = localPreviewRef.current.seekSeq;
        accPlayerRef.current.stopAll();
      }

      // Auto-pause local preview cleanly when reaching the end of the score without loop
      if (
        mode === 'local_preview' &&
        localPreviewRef.current.isPlaying &&
        !localPreviewRef.current.loopEnabled &&
        score &&
        score.durationMs > 0 &&
        pos >= score.durationMs
      ) {
        isContinuousPlaying = false;
        const endPos = score.durationMs;
        accPlayerRef.current.stopAll();
        setLocalPreview((prev) =>
          prev.isPlaying ? { ...prev, isPlaying: false, positionMs: endPos, anchorLocalTime: now } : prev
        );
      }

      // Reset loop-window hits cleanly whenever an A-B loop wraps around
      const loopActive =
        mode === 'local_preview'
          ? localPreviewRef.current.loopEnabled
          : mode === 'personal_wait'
            ? localWaitConfigRef.current.loopEnabled
            : playbackRef.current.loopEnabled;
      if (isContinuousPlaying && loopActive && prevTickPosMs >= 0 && pos < prevTickPosMs - 50) {
        followEngineRef.current.clearSyncHitsFrom(pos);
      }
      prevTickPosMs = pos;

      // Gate synced accompaniment on anchorServerTime with monotonic latch against small NTP jitter
      let isAccompanimentPlaying = false;
      let forceUnselected = false;
      if (mode === 'sync') {
        const pb = playbackRef.current;
        if (!pb.isPlaying) {
          startedSyncAnchor = null;
        } else {
          if (startedSyncAnchor !== null && startedSyncAnchor !== pb.anchorServerTime) {
            startedSyncAnchor = null;
          }
          if (startedSyncAnchor === null && isSyncedScorePlaybackActive(pb, serverNow)) {
            startedSyncAnchor = pb.anchorServerTime;
          }
          isAccompanimentPlaying = startedSyncAnchor === pb.anchorServerTime;
        }
      } else if (mode === 'local_preview') {
        startedSyncAnchor = null;
        isAccompanimentPlaying = isContinuousPlaying;
      } else if (mode === 'personal_wait') {
        startedSyncAnchor = null;
        isAccompanimentPlaying = Boolean(localWaitState?.isFlowing);
        forceUnselected = true;
      } else if (mode === 'room_wait') {
        startedSyncAnchor = null;
        isAccompanimentPlaying = Boolean(roomWaitState?.isFlowing);
        forceUnselected = true;
      }

      const loopBounds =
        loopActive && score && score.measures.length > 0
          ? getLoopBoundsMs(
              score,
              mode === 'local_preview'
                ? localPreviewRef.current.loopStartMeasure
                : mode === 'personal_wait'
                  ? localWaitConfigRef.current.loopStartMeasure
                  : playbackRef.current.loopStartMeasure,
              mode === 'local_preview'
                ? localPreviewRef.current.loopEndMeasure
                : mode === 'personal_wait'
                  ? localWaitConfigRef.current.loopEndMeasure
                  : playbackRef.current.loopEndMeasure
            )
          : null;
      const anchorPosMs =
        mode === 'local_preview'
          ? localPreviewRef.current.positionMs
          : mode === 'personal_wait'
            ? followEngineRef.current.getLocalWaitAnchorPosMs()
            : playbackRef.current.positionMs;

      accPlayerRef.current.tick(pos, isAccompanimentPlaying, {
        anchorPosMs,
        loopBounds,
        forceUnselected,
      });

      tickCount++;
      if (tickCount % 3 === 0) {
        if (Math.abs(pos - lastPosMs) >= 1) {
          lastPosMs = pos;
          setDisplayPosMs(pos);
        }

        const snap = followEngineRef.current.getSnapshot(
          pos,
          isContinuousPlaying,
          playbackRef.current,
          serverNow,
          now
        );
        const sig = buildSnapSignature(snap);
        if (sig !== lastSnapSig) {
          lastSnapSig = sig;
          setFollowSnap(snap);
          onFollowVisualChange(snap);
        }
      }
    }, 20);
    return () => clearInterval(timer);
  }, [getServerNow, onFollowVisualChange]);

  // Register Note-On callback from RoomPage (MIDI, keyboard, VirtualKeyboard)
  useEffect(() => {
    const handler = (midiNote: number) => {
      const serverNow = getServerNow();
      const pos = getPlayheadMs();
      const isContinuousPlaying =
        (practiceModeRef.current === 'sync' && playbackRef.current.isPlaying) ||
        (practiceModeRef.current === 'local_preview' && localPreviewRef.current.isPlaying);
      const res = followEngineRef.current.onLocalNoteOn(
        midiNote,
        pos,
        isContinuousPlaying,
        playbackRef.current,
        serverNow
      );

      if (res.advancedPersonalStep) {
        setDisplayPosMs(res.advancedPersonalStep.timeMs);
      }
      if (res.completedRoomStep !== undefined) {
        onReportStepReady(res.completedRoomStep, true);
      }

      const snap = followEngineRef.current.getSnapshot(
        res.advancedPersonalStep?.timeMs ?? pos,
        isContinuousPlaying,
        playbackRef.current,
        serverNow
      );
      setFollowSnap(snap);
      onFollowVisualChange(snap);
    };

    registerNoteInputHandler(handler);
    return () => registerNoteInputHandler(null);
  }, [getPlayheadMs, getServerNow, onFollowVisualChange, onReportStepReady, registerNoteInputHandler]);

  const handleSeekMs = useCallback(
    (ms: number) => {
      if (practiceMode === 'personal_wait') {
        accPlayerRef.current.stopAll();
        followEngineRef.current.setLocalPositionMs(ms);
        const nextPos = followEngineRef.current.getLocalPlayheadMs();
        setDisplayPosMs(nextPos);
        const snap = followEngineRef.current.getSnapshot(nextPos, false);
        setFollowSnap(snap);
        onFollowVisualChange(snap);
      } else if (practiceMode === 'local_preview') {
        const maxMs = activeScore?.durationMs ?? 0;
        const clamped = Math.max(0, maxMs > 0 ? Math.min(maxMs, ms) : ms);
        setLocalPreview((prev) => ({
          ...prev,
          positionMs: clamped,
          anchorLocalTime: Date.now(),
          seekSeq: prev.seekSeq + 1,
        }));
        followEngineRef.current.clearSyncHitsFrom(clamped);
        setDisplayPosMs(clamped);
      } else if (canControl) {
        onTransport({ action: 'seek', positionMs: ms });
      }
    },
    [activeScore?.durationMs, canControl, onFollowVisualChange, onTransport, practiceMode]
  );

  const handleSeekMeasure = useCallback(
    (measureNumber: number) => {
      if (!activeScore) return;
      const m = activeScore.measures.find((x) => x.number === measureNumber);
      if (m) handleSeekMs(m.startMs);
    },
    [activeScore, handleSeekMs]
  );

  const handlePlayPause = useCallback(() => {
    void onUnlockAudio();
    if (practiceMode === 'local_preview') {
      const now = Date.now();
      setLocalPreview((prev) => {
        if (prev.isPlaying) {
          const pausedPos = computeLocalPreviewPositionMs(prev, activeScore, now);
          accPlayerRef.current.stopAll();
          return {
            ...prev,
            isPlaying: false,
            positionMs: pausedPos,
            anchorLocalTime: now,
          };
        }

        let startPos = prev.positionMs;
        if (activeScore) {
          if (prev.loopEnabled && activeScore.measures.length > 0) {
            const bounds = getLoopBoundsMs(activeScore, prev.loopStartMeasure, prev.loopEndMeasure);
            if (startPos < bounds.startMs || startPos >= bounds.endMs - 20) {
              startPos = bounds.startMs;
            }
          } else if (activeScore.durationMs > 0 && startPos >= activeScore.durationMs - 50) {
            startPos = 0;
            followEngineRef.current.resetStats();
          }
        }
        return {
          ...prev,
          isPlaying: true,
          positionMs: startPos,
          anchorLocalTime: now,
        };
      });
      return;
    }

    if (canControl) {
      onTransport({
        action: scoreState.playback.isPlaying ? 'pause' : 'play',
      });
    }
  }, [activeScore, canControl, onTransport, onUnlockAudio, practiceMode, scoreState.playback.isPlaying]);

  const handleWaitPauseResume = useCallback(() => {
    void onUnlockAudio();
    if (practiceMode === 'personal_wait') {
      const waitState = followEngineRef.current.getLocalWaitState();
      if (waitState.isFlowing) {
        followEngineRef.current.pauseLocalWait();
        accPlayerRef.current.stopAll();
      } else {
        followEngineRef.current.resumeLocalWait();
      }
      const nextPos = followEngineRef.current.getLocalPlayheadMs();
      setDisplayPosMs(nextPos);
      const snap = followEngineRef.current.getSnapshot(nextPos, false);
      setFollowSnap(snap);
      onFollowVisualChange(snap);
      return;
    }

    if (practiceMode === 'room_wait' && canControl) {
      const waitState = followEngineRef.current.getRoomWaitState(
        playbackRef.current,
        getServerNow()
      );
      if (waitState.isFlowing) {
        onTransport({ action: 'pause' });
      } else {
        onTransport({ action: 'play' });
      }
    }
  }, [canControl, getServerNow, onFollowVisualChange, onTransport, onUnlockAudio, practiceMode]);

  const handleStop = useCallback(() => {
    accPlayerRef.current.stopAll();
    followEngineRef.current.resetStats();
    if (practiceMode === 'local_preview') {
      setLocalPreview((prev) => ({
        ...prev,
        isPlaying: false,
        positionMs: 0,
        anchorLocalTime: Date.now(),
      }));
      setDisplayPosMs(0);
      return;
    }
    if (canControl) {
      onTransport({ action: 'stop' });
    }
  }, [canControl, onTransport, practiceMode]);

  const handleSetSpeed = useCallback(
    (speed: number) => {
      if (practiceMode === 'local_preview') {
        const now = Date.now();
        setLocalPreview((prev) => {
          const currentPos = computeLocalPreviewPositionMs(prev, activeScore, now);
          return {
            ...prev,
            positionMs: currentPos,
            anchorLocalTime: now,
            speed,
          };
        });
        return;
      }
      if (practiceMode === 'personal_wait') {
        setLocalWaitConfig((prev) => ({ ...prev, speed }));
        return;
      }
      if (canControl) {
        onTransport({ action: 'set_speed', speed });
      }
    },
    [activeScore, canControl, onTransport, practiceMode]
  );

  const handleSetLoop = useCallback(
    (patch: { loopEnabled: boolean; loopStartMeasure?: number; loopEndMeasure?: number }) => {
      if (practiceMode === 'local_preview') {
        const now = Date.now();
        const totalMeasures = Math.max(1, activeScore?.totalMeasures ?? 1);
        setLocalPreview((prev) => {
          const currentPos = computeLocalPreviewPositionMs(prev, activeScore, now);
          const nextStart = Math.max(
            1,
            Math.min(totalMeasures, Math.round(patch.loopStartMeasure ?? prev.loopStartMeasure))
          );
          const nextEnd = Math.max(
            nextStart,
            Math.min(totalMeasures, Math.round(patch.loopEndMeasure ?? prev.loopEndMeasure))
          );
          return {
            ...prev,
            positionMs: currentPos,
            anchorLocalTime: now,
            loopEnabled: patch.loopEnabled,
            loopStartMeasure: nextStart,
            loopEndMeasure: nextEnd,
          };
        });
        return;
      }
      if (practiceMode === 'personal_wait') {
        const totalMeasures = Math.max(1, activeScore?.totalMeasures ?? 1);
        setLocalWaitConfig((prev) => {
          const nextStart = Math.max(
            1,
            Math.min(totalMeasures, Math.round(patch.loopStartMeasure ?? prev.loopStartMeasure))
          );
          const nextEnd = Math.max(
            nextStart,
            Math.min(totalMeasures, Math.round(patch.loopEndMeasure ?? prev.loopEndMeasure))
          );
          return {
            ...prev,
            loopEnabled: patch.loopEnabled,
            loopStartMeasure: nextStart,
            loopEndMeasure: nextEnd,
          };
        });
        return;
      }
      if (canControl) {
        onTransport({
          action: 'set_loop',
          loopEnabled: patch.loopEnabled,
          loopStartMeasure: patch.loopStartMeasure,
          loopEndMeasure: patch.loopEndMeasure,
        });
      }
    },
    [activeScore, canControl, onTransport, practiceMode]
  );

  const handleSelectAudioMode = useCallback(
    (nextMode: ScoreAudioMode) => {
      if (nextMode !== 'off') {
        void onUnlockAudio();
      }
      if (isLocalPreview) {
        setPreviewAudioMode(nextMode);
      } else {
        setEnsembleAudioMode(nextMode);
      }
    },
    [isLocalPreview, onUnlockAudio]
  );

  const handleToggleTrack = (trackId: string) => {
    const current = new Set(scoreState.trackAssignments[selfId] ?? mySelectedTracks);
    if (current.has(trackId)) {
      current.delete(trackId);
    } else {
      current.add(trackId);
    }
    onSelectTracks(Array.from(current));
  };

  const handleSwitchPracticeMode = (next: PracticeMode) => {
    if (next === practiceMode) return;

    if (next === 'local_preview') {
      const syncedNow = computeSyncedScorePositionMs(scoreState.playback, activeScore, getServerNow());
      const startPos =
        activeScore && activeScore.durationMs > 0 && syncedNow >= activeScore.durationMs - 50
          ? 0
          : syncedNow;
      const totalMeasures = Math.max(1, activeScore?.totalMeasures ?? 1);
      const startM = Math.max(1, Math.min(totalMeasures, scoreState.playback.loopStartMeasure));
      const endM = Math.max(startM, Math.min(totalMeasures, scoreState.playback.loopEndMeasure));

      accPlayerRef.current.stopAll();
      followEngineRef.current.resetStats();
      setLocalPreview({
        isPlaying: false,
        positionMs: startPos,
        anchorLocalTime: Date.now(),
        speed: scoreState.playback.speed,
        loopEnabled: scoreState.playback.loopEnabled,
        loopStartMeasure: startM,
        loopEndMeasure: endM,
        seekSeq: 0,
      });
      setLocalOverrideMode('local_preview');
      setDisplayPosMs(startPos);
    } else if (next === 'personal_wait') {
      const basePos =
        practiceMode === 'local_preview'
          ? computeLocalPreviewPositionMs(localPreview, activeScore, Date.now())
          : computeSyncedScorePositionMs(scoreState.playback, activeScore, getServerNow());
      const totalMeasures = Math.max(1, activeScore?.totalMeasures ?? 1);
      const srcSpeed = practiceMode === 'local_preview' ? localPreview.speed : scoreState.playback.speed;
      const srcLoopEnabled =
        practiceMode === 'local_preview' ? localPreview.loopEnabled : scoreState.playback.loopEnabled;
      const srcLoopStart =
        practiceMode === 'local_preview'
          ? localPreview.loopStartMeasure
          : scoreState.playback.loopStartMeasure;
      const srcLoopEnd =
        practiceMode === 'local_preview'
          ? localPreview.loopEndMeasure
          : scoreState.playback.loopEndMeasure;
      const startM = Math.max(1, Math.min(totalMeasures, srcLoopStart));
      const endM = Math.max(startM, Math.min(totalMeasures, srcLoopEnd));

      setLocalPreview((prev) => (prev.isPlaying ? { ...prev, isPlaying: false } : prev));
      setLocalWaitConfig({
        speed: srcSpeed,
        loopEnabled: srcLoopEnabled,
        loopStartMeasure: startM,
        loopEndMeasure: endM,
      });
      followEngineRef.current.setLocalPositionMs(basePos);
      setLocalOverrideMode('personal_wait');
      setDisplayPosMs(followEngineRef.current.getLocalPlayheadMs());
      accPlayerRef.current.stopAll();
    } else if (next === 'sync') {
      setLocalPreview((prev) => (prev.isPlaying ? { ...prev, isPlaying: false } : prev));
      accPlayerRef.current.stopAll();
      setLocalOverrideMode('none');
      if (scoreState.playback.mode === 'room_wait' && canControl) {
        onTransport({ action: 'set_mode', mode: 'sync' });
      }
    } else if (next === 'room_wait') {
      setLocalPreview((prev) => (prev.isPlaying ? { ...prev, isPlaying: false } : prev));
      accPlayerRef.current.stopAll();
      setLocalOverrideMode('none');
      if (canControl && scoreState.playback.mode !== 'room_wait') {
        onTransport({ action: 'set_mode', mode: 'room_wait' });
      }
    }
  };

  // Waiting members list in room_wait mode
  const waitingMemberNames = useMemo(() => {
    if (practiceMode !== 'room_wait' || !activeScore) return [];
    const currentStep = followSnap.currentStep;
    const stepTracks = new Set(currentStep?.notes.map((n) => n.trackId) ?? []);
    const performers = members.filter((m) => m.role === 'performer');
    let required = performers.filter((p) => {
      const assigned = scoreState.trackAssignments[p.id];
      return assigned && assigned.some((tid) => stepTracks.has(tid));
    });
    if (required.length === 0) required = performers;
    return required
      .filter((p) => !scoreState.playback.stepReadyMembers[p.id])
      .map((p) => p.nickname);
  }, [practiceMode, activeScore, followSnap.currentStep, members, scoreState.trackAssignments, scoreState.playback.stepReadyMembers]);

  const currentMeasure = activeScore ? findMeasureAtMs(activeScore, displayPosMs) : 1;
  const parsingItems = scoreState.queue.filter((q) => q.status === 'parsing');

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-[#090D16]">
      {/* Row 1: Compact Score & Mode Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-eorzea-border/80 bg-eorzea-surface/90 px-3 py-1.5 text-xs">
        {/* Left: Score Picker + Queue/Upload */}
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={() => setQueueOpen(true)}
            className="flex items-center gap-1.5 rounded border border-eorzea-gold/60 bg-eorzea-gold/15 px-2.5 py-1 font-semibold text-eorzea-goldBright transition-colors duration-150 hover:bg-eorzea-gold/25"
          >
            <Upload className="h-3.5 w-3.5" />
            <span>樂譜曲單 ({scoreState.queue.length})</span>
          </button>

          {activeScore && (
            <span
              className="hidden max-w-[180px] truncate font-medium text-eorzea-ivory md:inline"
              title={activeScore.title}
            >
              {activeScore.title}
            </span>
          )}

          {activeQueueItem?.hasJianpuSource && canControl && (
            <button
              type="button"
              onClick={() => setEditingJianpuScoreId(activeQueueItem.id)}
              title="快速校正此簡譜的調號、拍號、BPM 或音符文字"
              className="flex items-center gap-1 rounded border border-eorzea-goldDim/70 bg-eorzea-gold/10 px-2 py-0.5 text-[11px] font-medium text-eorzea-goldBright transition-colors duration-150 hover:border-eorzea-gold hover:bg-eorzea-gold/20"
            >
              <PencilLine className="h-3 w-3" />
              <span className="hidden sm:inline">校正簡譜</span>
            </button>
          )}

          {parsingItems.length > 0 && (
            <span className="truncate text-[11px] text-eorzea-aether">
              辨識中：{parsingItems[0].progressText || parsingItems[0].title}
            </span>
          )}
        </div>

        {/* Center: Connected Segmented Notation Switch */}
        <div
          role="tablist"
          aria-label="樂譜顯示樣式"
          className="inline-flex rounded border border-eorzea-border bg-eorzea-bg/80 p-0.5 text-[11px]"
        >
          {(
            [
              { id: 'waterfall', label: '瀑布式' },
              { id: 'staff', label: '五線譜' },
              { id: 'jianpu', label: '簡譜' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={viewMode === tab.id}
              onClick={() => setViewMode(tab.id)}
              className={`rounded px-2.5 py-0.5 font-medium transition-colors duration-150 ${
                viewMode === tab.id
                  ? 'bg-eorzea-gold text-eorzea-bg'
                  : 'text-eorzea-muted hover:text-eorzea-ivory'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Right: Practice Mode Switch + Focus Mode */}
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="radiogroup"
            aria-label="跟彈與試聽模式"
            className="inline-flex rounded border border-eorzea-border bg-eorzea-bg/80 p-0.5 text-[11px]"
          >
            <button
              type="button"
              role="radio"
              aria-checked={practiceMode === 'sync'}
              onClick={() => handleSwitchPracticeMode('sync')}
              className={`rounded px-2 py-0.5 font-medium transition-colors duration-150 ${
                practiceMode === 'sync'
                  ? 'bg-eorzea-aether/25 text-eorzea-aether'
                  : 'text-eorzea-muted hover:text-eorzea-ivory'
              }`}
            >
              同步合奏
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={practiceMode === 'local_preview'}
              title="純本機試聽與邊聽邊練：不影響房間同步進度，全員皆可自由播放、調速與循環"
              onClick={() => handleSwitchPracticeMode('local_preview')}
              className={`flex items-center gap-1 rounded px-2 py-0.5 font-medium transition-colors duration-150 ${
                practiceMode === 'local_preview'
                  ? 'bg-eorzea-gold/25 text-eorzea-goldBright'
                  : 'text-eorzea-muted hover:text-eorzea-ivory'
              }`}
            >
              <Headphones className="h-3 w-3" />
              本機試聽
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={practiceMode === 'personal_wait'}
              onClick={() => handleSwitchPracticeMode('personal_wait')}
              className={`rounded px-2 py-0.5 font-medium transition-colors duration-150 ${
                practiceMode === 'personal_wait'
                  ? 'bg-amber-500/20 text-amber-200'
                  : 'text-eorzea-muted hover:text-eorzea-ivory'
              }`}
            >
              個人步進
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={practiceMode === 'room_wait'}
              disabled={!canControl && scoreState.playback.mode !== 'room_wait'}
              title={canControl ? '全房成員按完當前音符一起推進' : '由房主啟用全房共等模式'}
              onClick={() => handleSwitchPracticeMode('room_wait')}
              className={`rounded px-2 py-0.5 font-medium transition-colors duration-150 disabled:opacity-40 ${
                practiceMode === 'room_wait'
                  ? 'bg-emerald-500/25 text-emerald-300'
                  : 'text-eorzea-muted hover:text-eorzea-ivory'
              }`}
            >
              全房共等
            </button>
          </div>

          {isLocalDetached && (
            <button
              type="button"
              onClick={() => {
                setLocalPreview((prev) => (prev.isPlaying ? { ...prev, isPlaying: false } : prev));
                accPlayerRef.current.stopAll();
                setLocalOverrideMode('none');
              }}
              title="結束本機模式並回到房間同步進度"
              className="flex items-center gap-1 rounded border border-eorzea-aether/60 bg-eorzea-aether/10 px-2 py-1 text-[11px] font-medium text-eorzea-aether transition-colors duration-150 hover:bg-eorzea-aether/20"
            >
              <RefreshCw className="h-3 w-3" />
              對齊房間
            </button>
          )}

          <button
            type="button"
            onClick={onToggleFocusMode}
            title={focusMode ? '恢復左右側欄' : '專注模式：收合兩側欄，瀑布全寬對齊虛擬鋼琴'}
            className={`flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-medium transition-colors duration-150 ${
              focusMode
                ? 'border-eorzea-gold bg-eorzea-gold/20 text-eorzea-goldBright'
                : 'border-eorzea-border bg-eorzea-bg/60 text-eorzea-muted hover:border-eorzea-goldDim hover:text-eorzea-ivory'
            }`}
          >
            {focusMode ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
            <span className="hidden sm:inline">{focusMode ? '退出專注' : '專注模式'}</span>
          </button>
        </div>
      </div>

      {/* Empty State when no score loaded yet */}
      {!activeScore ? (
        <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
          <FolderOpen className="h-10 w-10 text-eorzea-gold/70" />
          <h2 className="mt-3 font-display text-lg font-bold text-eorzea-ivory">
            {loadingScore ? '正在載入房間樂譜...' : '上傳樂譜開始房間跟彈'}
          </h2>
          <p className="mt-1.5 max-w-md text-xs leading-relaxed text-eorzea-muted">
            支援標準 MIDI、MusicXML、PDF 五線譜／簡譜、簡譜圖片（PNG / JPG / WebP）與純文字簡譜匯入。載入後可即時切換瀑布式、五線譜、簡譜與彈一步走一步模式。
          </p>
          <button
            type="button"
            onClick={() => setQueueOpen(true)}
            className="mt-4 flex items-center gap-1.5 rounded bg-eorzea-gold px-4 py-2 text-xs font-semibold text-eorzea-bg transition-colors duration-150 hover:bg-eorzea-goldBright"
          >
            <Upload className="h-3.5 w-3.5" />
            開啟樂譜曲單與上傳
          </button>

          <ScoreQueueDrawer
            open={queueOpen}
            roomCode={roomCode}
            selfId={selfId}
            isHost={isHost}
            canControl={canControl}
            allowAllControl={scoreState.playback.allowAllControl}
            queue={scoreState.queue}
            activeScoreId={scoreState.activeScoreId}
            omrStatus={omrStatus}
            onClose={() => setQueueOpen(false)}
            onSelectScore={onSelectScore}
            onRemoveScore={onRemoveScore}
            onToggleAllowAllControl={onToggleAllowAllControl}
            onEditJianpu={(id) => {
              setQueueOpen(false);
              setEditingJianpuScoreId(id);
            }}
          />

          <JianpuCorrectionModal
            open={Boolean(editingJianpuScoreId)}
            roomCode={roomCode}
            selfId={selfId}
            scoreId={editingJianpuScoreId}
            onClose={() => setEditingJianpuScoreId(null)}
          />
        </div>
      ) : (
        <>
          {/* Row 2: Transport, Speed, A-B Loop, Notation Settings */}
          <div
            className={`flex flex-wrap items-center justify-between gap-2 border-b px-3 py-1.5 text-xs transition-colors duration-150 ${
              isLocalPreview
                ? 'border-eorzea-gold/35 bg-[#121622]'
                : 'border-eorzea-border/70 bg-eorzea-bg/95'
            }`}
          >
            {/* Play / Pause / Stop / Step Controls */}
            <div className="flex items-center gap-1.5">
              {isContinuousMode ? (
                <>
                  <button
                    type="button"
                    disabled={!canUseTransport}
                    title={
                      isLocalPreview
                        ? '本機獨立播放／暫停（不影響房間其他成員）'
                        : canControl
                          ? '全房同步播放／暫停'
                          : '目前僅限房主控制房間播放（可切至「本機試聽」自行播放）'
                    }
                    onClick={handlePlayPause}
                    className="flex items-center gap-1 rounded bg-eorzea-gold px-2.5 py-1 font-semibold text-eorzea-bg transition-colors duration-150 hover:bg-eorzea-goldBright disabled:opacity-45"
                  >
                    {isTransportPlaying ? (
                      <>
                        <Pause className="h-3.5 w-3.5" /> 暫停
                      </>
                    ) : (
                      <>
                        <Play className="h-3.5 w-3.5" /> {isLocalPreview ? '試聽' : '播放'}
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    disabled={!canUseTransport}
                    title="停止並回到開頭"
                    onClick={handleStop}
                    className="rounded border border-eorzea-border bg-eorzea-surface p-1 text-eorzea-muted transition-colors duration-150 hover:text-eorzea-ivory disabled:opacity-45"
                  >
                    <Square className="h-3.5 w-3.5" />
                  </button>
                  {isLocalPreview && (
                    <span className="hidden items-center gap-1 pl-0.5 text-[11px] font-medium text-eorzea-goldBright xl:inline-flex">
                      <Headphones className="h-3 w-3" />
                      本機
                    </span>
                  )}
                </>
              ) : (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={!canControlWait || followSnap.waitFlowPhase === 'waiting'}
                    title={
                      followSnap.waitFlowPhase === 'flowing'
                        ? '暫停音符下落'
                        : followSnap.waitFlowPhase === 'paused'
                          ? '繼續音符下落'
                          : followSnap.waitFlowPhase === 'finished'
                            ? '回到開頭重新跟彈'
                            : '請彈奏當前亮起按鍵以繼續下落'
                    }
                    onClick={handleWaitPauseResume}
                    className={`flex min-w-[58px] items-center justify-center gap-1 rounded px-2 py-1 font-semibold transition-colors duration-150 disabled:opacity-45 ${
                      followSnap.waitFlowPhase === 'paused' || followSnap.waitFlowPhase === 'finished'
                        ? 'bg-eorzea-gold text-eorzea-bg hover:bg-eorzea-goldBright'
                        : 'border border-eorzea-border bg-eorzea-surface text-eorzea-ivory hover:border-eorzea-goldDim'
                    }`}
                  >
                    {followSnap.waitFlowPhase === 'flowing' ? (
                      <>
                        <Pause className="h-3.5 w-3.5" /> 暫停
                      </>
                    ) : followSnap.waitFlowPhase === 'finished' ? (
                      <>
                        <Play className="h-3.5 w-3.5" /> 重播
                      </>
                    ) : (
                      <>
                        <Play className="h-3.5 w-3.5" /> 繼續
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    disabled={!canControlWait}
                    title="上一步"
                    onClick={() => {
                      accPlayerRef.current.stopAll();
                      if (practiceMode === 'personal_wait') {
                        followEngineRef.current.setLocalStepIndex(followSnap.currentStepIndex - 1);
                        const nextPos = followEngineRef.current.getLocalPlayheadMs();
                        setDisplayPosMs(nextPos);
                        const snap = followEngineRef.current.getSnapshot(nextPos, false);
                        setFollowSnap(snap);
                        onFollowVisualChange(snap);
                      } else {
                        onTransport({ action: 'set_step', stepIndex: scoreState.playback.stepIndex - 1 });
                      }
                    }}
                    className="rounded border border-eorzea-border bg-eorzea-surface p-1 text-eorzea-ivory transition-colors duration-150 hover:border-eorzea-goldDim disabled:opacity-40"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </button>
                  <span className="px-1.5 text-[11px] font-semibold tabular-nums text-eorzea-goldBright">
                    步驟{' '}
                    {followSnap.totalSteps === 0
                      ? 0
                      : Math.min(followSnap.totalSteps, followSnap.currentStepIndex + 1)}{' '}
                    / {followSnap.totalSteps}
                  </span>
                  <button
                    type="button"
                    disabled={!canControlWait}
                    title="跳過此步"
                    onClick={() => {
                      accPlayerRef.current.stopAll();
                      if (practiceMode === 'personal_wait') {
                        followEngineRef.current.setLocalStepIndex(followSnap.currentStepIndex + 1);
                        const nextPos = followEngineRef.current.getLocalPlayheadMs();
                        setDisplayPosMs(nextPos);
                        const snap = followEngineRef.current.getSnapshot(nextPos, false);
                        setFollowSnap(snap);
                        onFollowVisualChange(snap);
                      } else {
                        onTransport({ action: 'set_step', stepIndex: scoreState.playback.stepIndex + 1 });
                      }
                    }}
                    className="rounded border border-eorzea-border bg-eorzea-surface p-1 text-eorzea-ivory transition-colors duration-150 hover:border-eorzea-goldDim disabled:opacity-40"
                  >
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={!canControlWait}
                    title="從頭開始"
                    onClick={() => {
                      accPlayerRef.current.stopAll();
                      followEngineRef.current.resetStats();
                      if (practiceMode === 'personal_wait') {
                        followEngineRef.current.setLocalStepIndex(0);
                        const nextPos = followEngineRef.current.getLocalPlayheadMs();
                        setDisplayPosMs(nextPos);
                        const snap = followEngineRef.current.getSnapshot(nextPos, false);
                        setFollowSnap(snap);
                        onFollowVisualChange(snap);
                      } else {
                        onTransport({ action: 'set_step', stepIndex: 0 });
                      }
                    }}
                    className="rounded border border-eorzea-border bg-eorzea-surface p-1 text-eorzea-muted transition-colors duration-150 hover:text-eorzea-ivory disabled:opacity-40"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}

              {/* Timeline Scrubber */}
              <div className="flex items-center gap-2 pl-1">
                <span className="text-[11px] tabular-nums text-eorzea-goldBright">
                  M{currentMeasure}/{activeScore.totalMeasures}
                </span>
                <input
                  type="range"
                  aria-label="樂譜進度條"
                  min={0}
                  max={Math.max(1000, Math.round(activeScore.durationMs))}
                  value={Math.round(displayPosMs)}
                  disabled={!isLocalDetached && !canControl}
                  onChange={(e) => handleSeekMs(Number(e.target.value))}
                  className="w-24 sm:w-32"
                />
                <span className="hidden text-[11px] tabular-nums text-eorzea-muted sm:inline">
                  {formatTimeMs(displayPosMs)} / {formatTimeMs(activeScore.durationMs)}
                </span>
              </div>
            </div>

            {/* Speed, Loop, Count-in & Notation Quick Options */}
            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              {/* Speed */}
              <select
                aria-label="播放速度"
                disabled={!canEditSpeedAndLoop}
                value={activeSpeed}
                onChange={(e) => handleSetSpeed(Number(e.target.value))}
                className="rounded border border-eorzea-border bg-eorzea-surface px-1.5 py-0.5 tabular-nums text-eorzea-ivory focus:border-eorzea-gold focus:outline-none disabled:opacity-50"
              >
                {[0.25, 0.5, 0.75, 0.85, 1, 1.15, 1.25, 1.5].map((sp) => (
                  <option key={sp} value={sp}>
                    {Math.round(sp * 100)}%
                  </option>
                ))}
              </select>

              {/* A-B Measure Loop */}
              <div className="flex items-center gap-1 rounded border border-eorzea-border bg-eorzea-surface px-1.5 py-0.5">
                <button
                  type="button"
                  disabled={!canEditSpeedAndLoop}
                  onClick={() => handleSetLoop({ loopEnabled: !activeLoopEnabled })}
                  className={`flex items-center gap-0.5 font-medium transition-colors duration-150 disabled:opacity-45 ${
                    activeLoopEnabled ? 'text-eorzea-aether' : 'text-eorzea-muted'
                  }`}
                >
                  <Repeat className="h-3 w-3" />
                  循環
                </button>
                <input
                  type="number"
                  aria-label="循環起始小節"
                  disabled={!canEditSpeedAndLoop}
                  min={1}
                  max={activeScore.totalMeasures}
                  value={activeLoopStartMeasure}
                  onChange={(e) =>
                    handleSetLoop({
                      loopEnabled: true,
                      loopStartMeasure: Number(e.target.value) || 1,
                    })
                  }
                  className="w-9 bg-transparent text-center tabular-nums text-eorzea-ivory focus:outline-none"
                />
                <span className="text-eorzea-muted">~</span>
                <input
                  type="number"
                  aria-label="循環結束小節"
                  disabled={!canEditSpeedAndLoop}
                  min={activeLoopStartMeasure}
                  max={activeScore.totalMeasures}
                  value={activeLoopEndMeasure}
                  onChange={(e) =>
                    handleSetLoop({
                      loopEnabled: true,
                      loopEndMeasure: Number(e.target.value) || activeScore.totalMeasures,
                    })
                  }
                  className="w-9 bg-transparent text-center tabular-nums text-eorzea-ivory focus:outline-none"
                />
              </div>

              {/* Count-in before play */}
              {practiceMode === 'sync' && (
                <label className="flex cursor-pointer items-center gap-1 text-eorzea-muted hover:text-eorzea-ivory">
                  <input
                    type="checkbox"
                    disabled={!canControl}
                    checked={scoreState.playback.countInBeforePlay}
                    onChange={(e) =>
                      onTransport({ action: 'set_count_in', countInBeforePlay: e.target.checked })
                    }
                    className="accent-[#c9a85c]"
                  />
                  預備拍
                </label>
              )}

              {/* View-specific quick toggles */}
              {viewMode !== 'jianpu' && (
                <label className="flex cursor-pointer items-center gap-1 text-eorzea-muted hover:text-eorzea-ivory">
                  <input
                    type="checkbox"
                    checked={showNoteNames}
                    onChange={(e) => setShowNoteNames(e.target.checked)}
                    className="accent-[#c9a85c]"
                  />
                  音名
                </label>
              )}

              <label className="flex cursor-pointer items-center gap-1 text-eorzea-muted hover:text-eorzea-ivory">
                <input
                  type="checkbox"
                  checked={showKeyHints}
                  onChange={(e) => setShowKeyHints(e.target.checked)}
                  className="accent-[#c9a85c]"
                />
                鍵位
              </label>

              {viewMode === 'jianpu' && (
                <div className="inline-flex items-center gap-1">
                  <div className="inline-flex rounded border border-eorzea-border bg-eorzea-surface p-0.5">
                    <button
                      type="button"
                      onClick={() => setJianpuKeyMode('fixed')}
                      className={`rounded px-1.5 py-0.5 ${
                        jianpuKeyMode === 'fixed'
                          ? 'bg-eorzea-gold/25 text-eorzea-goldBright'
                          : 'text-eorzea-muted'
                      }`}
                    >
                      固定調 1=C
                    </button>
                    <button
                      type="button"
                      onClick={() => setJianpuKeyMode('movable')}
                      className={`rounded px-1.5 py-0.5 ${
                        jianpuKeyMode === 'movable'
                          ? 'bg-eorzea-gold/25 text-eorzea-goldBright'
                          : 'text-eorzea-muted'
                      }`}
                    >
                      首調
                    </button>
                  </div>
                  {jianpuKeyMode === 'movable' && (
                    <select
                      aria-label="手動移調"
                      value={manualKeyFifths === null ? 'auto' : String(manualKeyFifths)}
                      onChange={(e) =>
                        setManualKeyFifths(e.target.value === 'auto' ? null : Number(e.target.value))
                      }
                      className="rounded border border-eorzea-border bg-eorzea-surface px-1.5 py-0.5 text-eorzea-ivory focus:outline-none"
                    >
                      <option value="auto">自動調號</option>
                      {KEY_FIFTHS_CHOICES.map((f) => (
                        <option key={f} value={f}>
                          1={fifthsToKeyLabel(f)}
                        </option>
                      ))}
                    </select>
                  )}
                  <div
                    role="radiogroup"
                    aria-label="簡譜字級與密度"
                    title="調整簡譜字級與每行密度"
                    className="inline-flex rounded border border-eorzea-border bg-eorzea-surface p-0.5"
                  >
                    {(['compact', 'comfortable', 'large'] as const).map((level) => (
                      <button
                        key={level}
                        type="button"
                        role="radio"
                        aria-checked={jianpuDensity === level}
                        onClick={() => setJianpuDensity(level)}
                        className={`rounded px-1.5 py-0.5 transition-colors duration-150 ${
                          jianpuDensity === level
                            ? 'bg-eorzea-gold/25 text-eorzea-goldBright'
                            : 'text-eorzea-muted hover:text-eorzea-ivory'
                        }`}
                      >
                        {JIANPU_DENSITY_SPECS[level].label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {viewMode !== 'waterfall' && (
                <button
                  type="button"
                  onClick={() => setPaperTheme((t) => (t === 'dark' ? 'parchment' : 'dark'))}
                  title="切換護眼暗底 / 象牙譜紙"
                  className="flex items-center gap-1 rounded border border-eorzea-border bg-eorzea-surface px-1.5 py-0.5 text-eorzea-muted hover:text-eorzea-ivory"
                >
                  {paperTheme === 'dark' ? <Sun className="h-3 w-3" /> : <Moon className="h-3 w-3" />}
                  {paperTheme === 'dark' ? '譜紙' : '暗底'}
                </button>
              )}

              {followSnap.accuracyPct !== null && (
                <span className="font-semibold tabular-nums text-emerald-400">
                  命中率 {followSnap.accuracyPct}%
                </span>
              )}
            </div>
          </div>

          {/* Row 3: Track Selection & Local Accompaniment Strip */}
          <div className="border-b border-eorzea-border/70 bg-eorzea-surface/60 px-3 py-1.5 text-[11px]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setTracksExpanded((v) => !v)}
                  className="font-semibold text-eorzea-muted hover:text-eorzea-ivory"
                >
                  分軌選擇 ({mySelectedTracks.length}/{activeScore.tracks.length})
                </button>

                {tracksExpanded &&
                  activeScore.tracks.map((track) => {
                    const checked = mySelectedTracks.includes(track.id);
                    const claimers = members.filter((m) =>
                      (scoreState.trackAssignments[m.id] ?? []).includes(track.id)
                    );
                    const instName = getInstrument(track.suggestedInstrument).nameZh;

                    return (
                      <button
                        key={track.id}
                        type="button"
                        onClick={() => handleToggleTrack(track.id)}
                        title={`點擊切換是否由你跟彈「${track.name}」（建議樂器：${instName}，${track.noteCount} 音符）`}
                        className={`flex items-center gap-1.5 rounded border px-2 py-0.5 transition-colors duration-150 ${
                          checked
                            ? 'border-eorzea-gold/70 bg-eorzea-elevated text-eorzea-ivory'
                            : 'border-eorzea-border/60 bg-eorzea-bg/50 text-eorzea-muted hover:text-eorzea-ivory'
                        }`}
                      >
                        <span
                          className="h-2 w-2 rounded-full"
                          style={{ backgroundColor: track.color, opacity: checked ? 1 : 0.4 }}
                        />
                        <span className="max-w-[120px] truncate">{track.name}</span>
                        {claimers.length > 0 && (
                          <span className="flex items-center -space-x-1">
                            {claimers.slice(0, 3).map((c) => (
                              <span
                                key={c.id}
                                title={c.nickname}
                                className="inline-block h-2.5 w-2.5 rounded-full border border-eorzea-bg"
                                style={{ backgroundColor: c.color }}
                              />
                            ))}
                          </span>
                        )}
                      </button>
                    );
                  })}
              </div>

              {/* Local Score Audio Mode (3-way segmented control) & Shared Volume */}
              <div className="flex flex-wrap items-center gap-2">
                <div
                  role="radiogroup"
                  aria-label="本機音源模式"
                  className="inline-flex items-center rounded border border-eorzea-border bg-eorzea-bg/80 p-0.5"
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={activeAudioMode === 'off'}
                    title="關閉本機伴奏與示範音訊"
                    onClick={() => handleSelectAudioMode('off')}
                    className={`flex items-center gap-1 rounded px-2 py-0.5 font-medium transition-colors duration-150 ${
                      activeAudioMode === 'off'
                        ? 'bg-eorzea-elevated text-eorzea-ivory'
                        : 'text-eorzea-muted hover:text-eorzea-ivory'
                    }`}
                  >
                    <VolumeX className="h-3 w-3" />
                    關閉
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={activeAudioMode === 'unselected'}
                    title="僅播放未選軌伴奏（使用原譜 MIDI 音色與原音高）"
                    onClick={() => handleSelectAudioMode('unselected')}
                    className={`rounded px-2 py-0.5 font-medium transition-colors duration-150 ${
                      activeAudioMode === 'unselected'
                        ? 'bg-eorzea-elevated text-eorzea-ivory'
                        : 'text-eorzea-muted hover:text-eorzea-ivory'
                    }`}
                  >
                    未選軌伴奏
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={activeAudioMode === 'all'}
                    title={
                      isContinuousMode
                        ? `播放全部音軌：已選軌以「${selfInstrumentName}」${ffxivRangeMode ? '（依 FFXIV 3 八度折疊）' : ''}發聲，未選軌維持原譜音色`
                        : '步進模式流動時僅播放未選軌伴奏；切回同步合奏或本機試聽時會播放全部音軌'
                    }
                    onClick={() => handleSelectAudioMode('all')}
                    className={`rounded px-2 py-0.5 font-medium transition-colors duration-150 ${
                      activeAudioMode === 'all'
                        ? 'bg-eorzea-gold/25 text-eorzea-goldBright'
                        : 'text-eorzea-muted hover:text-eorzea-ivory'
                    }`}
                  >
                    全部音軌
                  </button>
                </div>

                {activeAudioMode !== 'off' && (
                  <div className="flex items-center gap-1.5">
                    <Volume2 className="h-3.5 w-3.5 shrink-0 text-eorzea-gold" />
                    <input
                      type="range"
                      aria-label="本機示範音量"
                      min={0}
                      max={120}
                      value={accVolume}
                      onChange={(e) => setAccVolume(Number(e.target.value))}
                      className="w-16"
                    />
                    <span className="w-7 text-right tabular-nums text-eorzea-muted">
                      {accVolume}%
                    </span>
                  </div>
                )}

                {!isContinuousMode && activeAudioMode === 'all' && (
                  <span className="text-[10px] text-eorzea-muted">
                    步進模式僅播放未選軌伴奏
                  </span>
                )}
              </div>
            </div>

            {/* Collaborative Wait Mode Live Waiting Banner */}
            {practiceMode === 'room_wait' && (
              <div className="mt-1.5 flex items-center justify-between border-t border-eorzea-border/50 pt-1 text-xs">
                <span className="text-emerald-300">
                  全房共等模式：
                  {followSnap.waitFlowPhase === 'finished'
                    ? '已彈奏至曲尾'
                    : followSnap.waitFlowPhase === 'paused'
                      ? '已暫停下落'
                      : followSnap.waitFlowPhase === 'flowing'
                        ? '音符下落推進中...'
                        : waitingMemberNames.length > 0
                          ? `等待 ${waitingMemberNames.join('、')} 彈奏當前步驟...`
                          : '全員就緒，正在推進下一步！'}
                </span>
                {followSnap.localStepCompleted && followSnap.waitFlowPhase === 'waiting' && (
                  <span className="text-eorzea-goldBright">你已完成此步</span>
                )}
              </div>
            )}
          </div>

          {/* Row 4: Main Notation Viewport */}
          <div className="min-h-0 flex-1 overflow-hidden">
            {viewMode === 'waterfall' && (
              <WaterfallCanvas
                score={activeScore}
                selectedTrackIds={mySelectedTracks}
                full88={full88}
                focusMode={focusMode}
                ffxivRangeMode={ffxivRangeMode}
                showNoteNames={showNoteNames}
                showKeyHints={showKeyHints}
                keybindings={keybindings}
                baseOctave={baseOctave}
                transpose={transpose}
                activeNotes={activeNotes}
                getPlayheadMs={getPlayheadMs}
                getFollowSnapshot={getFollowSnapshot}
                scrollLeftSync={scrollLeftSync}
                onScrollHorizontal={onScrollHorizontal}
              />
            )}

            {viewMode === 'staff' && (
              <StaffView
                score={activeScore}
                selectedTrackIds={mySelectedTracks}
                getPlayheadMs={getPlayheadMs}
                ffxivRangeMode={ffxivRangeMode}
                showNoteNames={showNoteNames}
                showKeyHints={showKeyHints}
                keybindings={keybindings}
                baseOctave={baseOctave}
                transpose={transpose}
                paperTheme={paperTheme}
                loopEnabled={activeLoopEnabled}
                loopStartMeasure={activeLoopStartMeasure}
                loopEndMeasure={activeLoopEndMeasure}
                onSeekMeasure={handleSeekMeasure}
              />
            )}

            {viewMode === 'jianpu' && (
              <JianpuView
                score={activeScore}
                selectedTrackIds={mySelectedTracks}
                getPlayheadMs={getPlayheadMs}
                ffxivRangeMode={ffxivRangeMode}
                jianpuKeyMode={jianpuKeyMode}
                manualKeyFifths={manualKeyFifths}
                density={jianpuDensity}
                showKeyHints={showKeyHints}
                keybindings={keybindings}
                baseOctave={baseOctave}
                transpose={transpose}
                paperTheme={paperTheme}
                loopEnabled={activeLoopEnabled}
                loopStartMeasure={activeLoopStartMeasure}
                loopEndMeasure={activeLoopEndMeasure}
                onSeekMeasure={handleSeekMeasure}
              />
            )}
          </div>

          <ScoreQueueDrawer
            open={queueOpen}
            roomCode={roomCode}
            selfId={selfId}
            isHost={isHost}
            canControl={canControl}
            allowAllControl={scoreState.playback.allowAllControl}
            queue={scoreState.queue}
            activeScoreId={scoreState.activeScoreId}
            omrStatus={omrStatus}
            onClose={() => setQueueOpen(false)}
            onSelectScore={onSelectScore}
            onRemoveScore={onRemoveScore}
            onToggleAllowAllControl={onToggleAllowAllControl}
            onEditJianpu={(id) => {
              setQueueOpen(false);
              setEditingJianpuScoreId(id);
            }}
          />

          <JianpuCorrectionModal
            open={Boolean(editingJianpuScoreId)}
            roomCode={roomCode}
            selfId={selfId}
            scoreId={editingJianpuScoreId}
            onClose={() => setEditingJianpuScoreId(null)}
          />
        </>
      )}
    </div>
  );
}
