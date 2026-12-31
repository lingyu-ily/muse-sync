import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  computeSyncedScorePositionMs,
  fifthsToKeyLabel,
  findMeasureAtMs,
  getInstrument,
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
  Maximize2,
  Minimize2,
  Moon,
  Pause,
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
import { AccompanimentPlayer } from '../../score/accompanimentPlayer.js';
import {
  FollowEngine,
  type FollowVisualSnapshot,
  type PracticeMode,
} from '../../score/followEngine.js';
import { JianpuView } from './JianpuView.js';
import { ScoreQueueDrawer } from './ScoreQueueDrawer.js';
import { StaffView } from './StaffView.js';
import { WaterfallCanvas } from './WaterfallCanvas.js';

interface ScoreWorkspaceProps {
  roomCode: string;
  selfId: string;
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
  const [personalWait, setPersonalWait] = useState(false);
  const [showNoteNames, setShowNoteNames] = useState(true);
  const [showKeyHints, setShowKeyHints] = useState(true);
  const [jianpuKeyMode, setJianpuKeyMode] = useState<JianpuKeyMode>('fixed');
  const [manualKeyFifths, setManualKeyFifths] = useState<number | null>(null);
  const [paperTheme, setPaperTheme] = useState<'dark' | 'parchment'>('dark');
  const [queueOpen, setQueueOpen] = useState(false);
  const [tracksExpanded, setTracksExpanded] = useState(true);

  // Accompaniment preferences
  const [accEnabled, setAccEnabled] = useState(true);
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

  // Effective practice mode: room_wait takes priority when enabled by host unless user switches to personal_wait
  const practiceMode: PracticeMode = useMemo(() => {
    if (personalWait) return 'personal_wait';
    return scoreState.playback.mode === 'room_wait' ? 'room_wait' : 'sync';
  }, [personalWait, scoreState.playback.mode]);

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

  // Reconfigure FollowEngine whenever score / tracks / range / mode / loop change
  useEffect(() => {
    followEngineRef.current.configure({
      score: activeScore,
      selectedTrackIds: mySelectedTracks,
      roomUnionTrackIds,
      ffxivRangeMode,
      practiceMode,
      loopEnabled: scoreState.playback.loopEnabled,
      loopStartMeasure: scoreState.playback.loopStartMeasure,
      loopEndMeasure: scoreState.playback.loopEndMeasure,
    });
  }, [
    activeScore,
    mySelectedTracks,
    roomUnionTrackIds,
    ffxivRangeMode,
    practiceMode,
    scoreState.playback.loopEnabled,
    scoreState.playback.loopStartMeasure,
    scoreState.playback.loopEndMeasure,
  ]);

  // Sync room_wait step index from server
  useEffect(() => {
    if (practiceMode !== 'room_wait') return;
    const { autoReady } = followEngineRef.current.syncRoomStepIndex(scoreState.playback.stepIndex);
    if (autoReady && selfMember?.role === 'performer') {
      onReportStepReady(scoreState.playback.stepIndex, true);
    }
  }, [practiceMode, scoreState.playback.stepIndex, onReportStepReady, selfMember?.role]);

  // Configure local accompaniment player
  useEffect(() => {
    accPlayerRef.current.setConfig(accEnabled, accVolume / 100);
  }, [accEnabled, accVolume]);

  useEffect(() => {
    accPlayerRef.current.load(activeScore, mySelectedTracks);
  }, [activeScore, mySelectedTracks]);

  // Stop accompaniment cleanly on unmount
  useEffect(() => {
    const player = accPlayerRef.current;
    return () => player.stopAll();
  }, []);

  // Fast real-time playhead getter (used by 60fps WaterfallCanvas & note matching)
  const playbackRef = useRef(scoreState.playback);
  const scoreRef = useRef(activeScore);
  const practiceModeRef = useRef(practiceMode);
  playbackRef.current = scoreState.playback;
  scoreRef.current = activeScore;
  practiceModeRef.current = practiceMode;

  const getPlayheadMs = useCallback((): number => {
    if (practiceModeRef.current === 'personal_wait') {
      return followEngineRef.current.getLocalStepTimeMs();
    }
    return computeSyncedScorePositionMs(playbackRef.current, scoreRef.current, getServerNow());
  }, [getServerNow]);

  const getFollowSnapshot = useCallback((): FollowVisualSnapshot => {
    const pos = getPlayheadMs();
    const isSyncPlaying =
      practiceModeRef.current === 'sync' && playbackRef.current.isPlaying;
    return followEngineRef.current.getSnapshot(pos, isSyncPlaying);
  }, [getPlayheadMs]);

  // Scheduler loop: 20ms accompaniment tick + 60ms UI/keyboard highlight snapshot (only commits React state when values actually change)
  useEffect(() => {
    let tickCount = 0;
    let lastPosMs = -1;
    let lastSnapSig = '';

    const buildSnapSignature = (snap: FollowVisualSnapshot): string => {
      let guidePart = '';
      snap.guideNotes.forEach((v, k) => {
        guidePart += `${k}:${v.hit ? 1 : 0}:${v.folded ? 1 : 0},`;
      });
      let fbPart = '';
      snap.feedbackNotes.forEach((v, k) => {
        fbPart += `${k}:${v},`;
      });
      return `${snap.currentStepIndex}|${snap.totalSteps}|${snap.hitCount}|${snap.missOrWrongCount}|${snap.localStepCompleted ? 1 : 0}|${guidePart}|${fbPart}`;
    };

    const timer = setInterval(() => {
      const pos = getPlayheadMs();
      const isSyncPlaying =
        practiceModeRef.current === 'sync' && playbackRef.current.isPlaying;
      accPlayerRef.current.tick(pos, isSyncPlaying);

      tickCount++;
      if (tickCount % 3 === 0) {
        if (Math.abs(pos - lastPosMs) >= 1) {
          lastPosMs = pos;
          setDisplayPosMs(pos);
        }

        const snap = followEngineRef.current.getSnapshot(pos, isSyncPlaying);
        const sig = buildSnapSignature(snap);
        if (sig !== lastSnapSig) {
          lastSnapSig = sig;
          setFollowSnap(snap);
          onFollowVisualChange(snap);
        }
      }
    }, 20);
    return () => clearInterval(timer);
  }, [getPlayheadMs, onFollowVisualChange]);

  // Register Note-On callback from RoomPage (MIDI, keyboard, VirtualKeyboard)
  useEffect(() => {
    const handler = (midiNote: number) => {
      const pos = getPlayheadMs();
      const isSyncPlaying =
        practiceModeRef.current === 'sync' && playbackRef.current.isPlaying;
      const res = followEngineRef.current.onLocalNoteOn(midiNote, pos, isSyncPlaying);

      if (res.advancedPersonalStep) {
        accPlayerRef.current.auditionAt(res.advancedPersonalStep.timeMs);
        setDisplayPosMs(res.advancedPersonalStep.timeMs);
      }
      if (res.completedRoomStep !== undefined) {
        onReportStepReady(res.completedRoomStep, true);
      }

      const snap = followEngineRef.current.getSnapshot(
        res.advancedPersonalStep?.timeMs ?? pos,
        isSyncPlaying
      );
      setFollowSnap(snap);
      onFollowVisualChange(snap);
    };

    registerNoteInputHandler(handler);
    return () => registerNoteInputHandler(null);
  }, [getPlayheadMs, onFollowVisualChange, onReportStepReady, registerNoteInputHandler]);

  const handleSeekMs = useCallback(
    (ms: number) => {
      if (personalWait) {
        followEngineRef.current.setLocalPositionMs(ms);
        setDisplayPosMs(followEngineRef.current.getLocalStepTimeMs());
      } else if (canControl) {
        onTransport({ action: 'seek', positionMs: ms });
      }
    },
    [canControl, onTransport, personalWait]
  );

  const handleSeekMeasure = useCallback(
    (measureNumber: number) => {
      if (!activeScore) return;
      const m = activeScore.measures.find((x) => x.number === measureNumber);
      if (m) handleSeekMs(m.startMs);
    },
    [activeScore, handleSeekMs]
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
    if (next === 'personal_wait') {
      const syncedNow = computeSyncedScorePositionMs(scoreState.playback, activeScore, getServerNow());
      followEngineRef.current.setLocalPositionMs(syncedNow);
      setPersonalWait(true);
      setDisplayPosMs(followEngineRef.current.getLocalStepTimeMs());
      accPlayerRef.current.stopAll();
    } else if (next === 'sync') {
      setPersonalWait(false);
      if (scoreState.playback.mode === 'room_wait' && canControl) {
        onTransport({ action: 'set_mode', mode: 'sync' });
      }
    } else if (next === 'room_wait') {
      setPersonalWait(false);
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

          {parsingItems.length > 0 && (
            <span className="truncate text-[11px] text-eorzea-aether">
              PDF 辨識中：{parsingItems[0].progressText || parsingItems[0].title}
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
        <div className="flex items-center gap-2">
          <div
            role="radiogroup"
            aria-label="跟彈模式"
            className="inline-flex rounded border border-eorzea-border bg-eorzea-bg/80 p-0.5 text-[11px]"
          >
            <button
              type="button"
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
              onClick={() => handleSwitchPracticeMode('personal_wait')}
              className={`rounded px-2 py-0.5 font-medium transition-colors duration-150 ${
                practiceMode === 'personal_wait'
                  ? 'bg-eorzea-gold/30 text-eorzea-goldBright'
                  : 'text-eorzea-muted hover:text-eorzea-ivory'
              }`}
            >
              個人步進
            </button>
            <button
              type="button"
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

          {personalWait && (
            <button
              type="button"
              onClick={() => setPersonalWait(false)}
              title="回到房間同步進度"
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
            支援標準 MIDI（.mid / .midi）、MusicXML（.musicxml / .mxl）以及 PDF 樂譜（內建 Audiveris 自動辨識）。載入後可即時切換瀑布式、五線譜、簡譜與彈一步走一步模式。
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
          />
        </div>
      ) : (
        <>
          {/* Row 2: Transport, Speed, A-B Loop, Notation Settings */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-eorzea-border/70 bg-eorzea-bg/95 px-3 py-1.5 text-xs">
            {/* Play / Pause / Stop / Step Controls */}
            <div className="flex items-center gap-1.5">
              {practiceMode === 'sync' ? (
                <>
                  <button
                    type="button"
                    disabled={!canControl}
                    onClick={() => {
                      void onUnlockAudio();
                      onTransport({
                        action: scoreState.playback.isPlaying ? 'pause' : 'play',
                      });
                    }}
                    className="flex items-center gap-1 rounded bg-eorzea-gold px-2.5 py-1 font-semibold text-eorzea-bg transition-colors duration-150 hover:bg-eorzea-goldBright disabled:opacity-45"
                  >
                    {scoreState.playback.isPlaying ? (
                      <>
                        <Pause className="h-3.5 w-3.5" /> 暫停
                      </>
                    ) : (
                      <>
                        <Play className="h-3.5 w-3.5" /> 播放
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    disabled={!canControl}
                    title="停止並回到開頭"
                    onClick={() => {
                      accPlayerRef.current.stopAll();
                      followEngineRef.current.resetStats();
                      onTransport({ action: 'stop' });
                    }}
                    className="rounded border border-eorzea-border bg-eorzea-surface p-1 text-eorzea-muted transition-colors duration-150 hover:text-eorzea-ivory disabled:opacity-45"
                  >
                    <Square className="h-3.5 w-3.5" />
                  </button>
                </>
              ) : (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={practiceMode === 'room_wait' && !canControl}
                    title="上一步"
                    onClick={() => {
                      if (practiceMode === 'personal_wait') {
                        followEngineRef.current.setLocalStepIndex(followSnap.currentStepIndex - 1);
                        setDisplayPosMs(followEngineRef.current.getLocalStepTimeMs());
                      } else {
                        onTransport({ action: 'set_step', stepIndex: scoreState.playback.stepIndex - 1 });
                      }
                    }}
                    className="rounded border border-eorzea-border bg-eorzea-surface p-1 text-eorzea-ivory hover:border-eorzea-goldDim disabled:opacity-40"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </button>
                  <span className="px-1.5 text-[11px] font-semibold tabular-nums text-eorzea-goldBright">
                    步驟 {Math.min(followSnap.totalSteps, followSnap.currentStepIndex + 1)} / {followSnap.totalSteps}
                  </span>
                  <button
                    type="button"
                    disabled={practiceMode === 'room_wait' && !canControl}
                    title="跳過此步"
                    onClick={() => {
                      if (practiceMode === 'personal_wait') {
                        followEngineRef.current.setLocalStepIndex(followSnap.currentStepIndex + 1);
                        setDisplayPosMs(followEngineRef.current.getLocalStepTimeMs());
                      } else {
                        onTransport({ action: 'set_step', stepIndex: scoreState.playback.stepIndex + 1 });
                      }
                    }}
                    className="rounded border border-eorzea-border bg-eorzea-surface p-1 text-eorzea-ivory hover:border-eorzea-goldDim disabled:opacity-40"
                  >
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={practiceMode === 'room_wait' && !canControl}
                    title="從頭開始"
                    onClick={() => {
                      followEngineRef.current.resetStats();
                      if (practiceMode === 'personal_wait') {
                        followEngineRef.current.setLocalStepIndex(0);
                        setDisplayPosMs(followEngineRef.current.getLocalStepTimeMs());
                      } else {
                        onTransport({ action: 'set_step', stepIndex: 0 });
                      }
                    }}
                    className="rounded border border-eorzea-border bg-eorzea-surface p-1 text-eorzea-muted hover:text-eorzea-ivory disabled:opacity-40"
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
                  disabled={!personalWait && !canControl}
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
                disabled={!canControl}
                value={scoreState.playback.speed}
                onChange={(e) => onTransport({ action: 'set_speed', speed: Number(e.target.value) })}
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
                  disabled={!canControl}
                  onClick={() =>
                    onTransport({
                      action: 'set_loop',
                      loopEnabled: !scoreState.playback.loopEnabled,
                    })
                  }
                  className={`flex items-center gap-0.5 font-medium transition-colors duration-150 disabled:opacity-45 ${
                    scoreState.playback.loopEnabled ? 'text-eorzea-aether' : 'text-eorzea-muted'
                  }`}
                >
                  <Repeat className="h-3 w-3" />
                  循環
                </button>
                <input
                  type="number"
                  aria-label="循環起始小節"
                  disabled={!canControl}
                  min={1}
                  max={activeScore.totalMeasures}
                  value={scoreState.playback.loopStartMeasure}
                  onChange={(e) =>
                    onTransport({
                      action: 'set_loop',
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
                  disabled={!canControl}
                  min={scoreState.playback.loopStartMeasure}
                  max={activeScore.totalMeasures}
                  value={scoreState.playback.loopEndMeasure}
                  onChange={(e) =>
                    onTransport({
                      action: 'set_loop',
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

              {/* Local Accompaniment Control */}
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    void onUnlockAudio();
                    setAccEnabled((e) => !e);
                  }}
                  className={`flex items-center gap-1 rounded border px-2 py-0.5 font-medium transition-colors duration-150 ${
                    accEnabled
                      ? 'border-eorzea-border bg-eorzea-bg/80 text-eorzea-ivory'
                      : 'border-eorzea-border/50 bg-transparent text-eorzea-muted'
                  }`}
                >
                  {accEnabled ? <Volume2 className="h-3 w-3 text-eorzea-gold" /> : <VolumeX className="h-3 w-3" />}
                  未選軌伴奏
                </button>
                {accEnabled && (
                  <input
                    type="range"
                    aria-label="伴奏音量"
                    min={0}
                    max={120}
                    value={accVolume}
                    onChange={(e) => setAccVolume(Number(e.target.value))}
                    className="w-16"
                  />
                )}
              </div>
            </div>

            {/* Collaborative Wait Mode Live Waiting Banner */}
            {practiceMode === 'room_wait' && (
              <div className="mt-1.5 flex items-center justify-between border-t border-eorzea-border/50 pt-1 text-xs">
                <span className="text-emerald-300">
                  全房共等模式：
                  {waitingMemberNames.length > 0
                    ? `等待 ${waitingMemberNames.join('、')} 彈奏當前步驟...`
                    : '全員就緒，正在推進下一步！'}
                </span>
                {followSnap.localStepCompleted && (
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
                loopEnabled={scoreState.playback.loopEnabled}
                loopStartMeasure={scoreState.playback.loopStartMeasure}
                loopEndMeasure={scoreState.playback.loopEndMeasure}
                onSeekMeasure={handleSeekMeasure}
              />
            )}

            {viewMode === 'jianpu' && (
              <JianpuView
                score={activeScore}
                selectedTrackIds={mySelectedTracks}
                playheadMs={displayPosMs}
                ffxivRangeMode={ffxivRangeMode}
                jianpuKeyMode={jianpuKeyMode}
                manualKeyFifths={manualKeyFifths}
                showKeyHints={showKeyHints}
                keybindings={keybindings}
                baseOctave={baseOctave}
                transpose={transpose}
                paperTheme={paperTheme}
                loopEnabled={scoreState.playback.loopEnabled}
                loopStartMeasure={scoreState.playback.loopStartMeasure}
                loopEndMeasure={scoreState.playback.loopEndMeasure}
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
          />
        </>
      )}
    </div>
  );
}
