import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_VELOCITY_CONFIG,
  applyRangeLimit,
  createDefaultPlaybackState,
  normalizeSustainRelease,
  resolveVelocity,
  type ChatMessage,
  type CountInState,
  type FfxivInstrumentId,
  type MemberRole,
  type MemberSoundFontSource,
  type MemberState,
  type MetronomeState,
  type OmrHealthStatus,
  type ParsedScore,
  type ReadyCheckState,
  type RoomScoreState,
  type RoomSettings,
  type RoomSoundFontState,
  type SustainReleaseInput,
  type SustainReleaseLevel,
  type VelocityConfig,
} from '@muse-sync/shared';
import {
  AlertTriangle,
  Check,
  CheckSquare,
  ChevronDown,
  Circle,
  Copy,
  FileAudio,
  FileMusic,
  Loader2,
  Lock,
  LogOut,
  MessageSquare,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Sparkles,
  Square,
  Timer,
  Users,
  Volume2,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import {
  MAX_MASTER_VOLUME_PERCENT,
  audioEngine,
  type MemberMixerState,
  type SoundFontInfo,
} from '../audio/audioEngine.js';
import {
  loadChatSoundConfig,
  saveChatSoundConfig,
  shouldPlayChatSound,
  type ChatSoundConfig,
  type ChatSoundPresetId,
} from '../audio/chatNotificationSound.js';
import { triggerDownload, type RecordingFormat } from '../audio/recorder.js';
import { BrandLogo } from '../components/BrandLogo.js';
import { ChatPanel } from '../components/ChatPanel.js';
import { ConnectionBanner } from '../components/ConnectionBanner.js';
import { InputControls } from '../components/InputControls.js';
import { InstrumentPicker } from '../components/InstrumentPicker.js';
import { KeybindingModal } from '../components/KeybindingModal.js';
import { MemberMixer } from '../components/MemberMixer.js';
import { SoundFontModal } from '../components/SoundFontModal.js';
import { StageVisualizer, type ActiveNoteVisual } from '../components/StageVisualizer.js';
import { VirtualKeyboard } from '../components/VirtualKeyboard.js';
import { ScoreWorkspace } from '../components/score/ScoreWorkspace.js';
import { AnimatedModal } from '../components/motion/AnimatedModal.js';
import { TabIndicator } from '../components/motion/TabIndicator.js';
import { AnimatePresence, m } from 'motion/react';
import {
  COLLAPSE_ENTER,
  COLLAPSE_EXIT,
  SPRING_SNAPPY,
  modalPanelVariants,
  tabPanelVariants,
  toastVariants,
} from '../motion/presets.js';
import {
  cloneKeybindingConfig,
  findActionForKeyCode,
  loadKeybindingConfig,
  mapKeyToMidiNote,
  saveKeybindingConfig,
  type KeybindingConfig,
  type KeyboardLayoutMode,
} from '../input/keyboardMap.js';
import { WebMidiManager, type MidiDeviceInfo } from '../input/midiManager.js';
import {
  MuseWsClient,
  type WsConnectionState,
  type WsConnectionStatus,
} from '../net/wsClient.js';
import type { FollowVisualSnapshot, KeyGuideInfo } from '../score/followEngine.js';

interface RoomPageProps {
  roomCode: string;
  nickname: string;
  initialPassword?: string;
  onLeave: () => void;
  onEnterRoom: (code: string, password?: string) => void;
}

interface RoomClosedNotice {
  reason: 'server_restarted' | 'room_not_found' | 'room_locked' | 'room_full';
  message: string;
}

interface RoomToastNotice {
  message: string;
  variant: 'gold' | 'emerald' | 'amber';
}

const PREFS_KEY = 'muse-sync-prefs-v1';
const RESUME_TOKEN_PREFIX = 'muse-sync-resume-v1:';

function getResumeTokenKey(roomCode: string): string {
  return `${RESUME_TOKEN_PREFIX}${roomCode.trim().toUpperCase()}`;
}

function loadResumeToken(roomCode: string): string | null {
  try {
    const raw = sessionStorage.getItem(getResumeTokenKey(roomCode));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { token?: unknown };
    return typeof parsed.token === 'string' && parsed.token.trim().length > 0 ? parsed.token.trim() : null;
  } catch {
    return null;
  }
}

function saveResumeToken(roomCode: string, token: string): void {
  try {
    sessionStorage.setItem(getResumeTokenKey(roomCode), JSON.stringify({ token, savedAt: Date.now() }));
  } catch {
    // ignore storage quota errors
  }
}

function clearResumeToken(roomCode: string): void {
  try {
    sessionStorage.removeItem(getResumeTokenKey(roomCode));
  } catch {
    // ignore
  }
}

interface StoredPrefs {
  instrument?: FfxivInstrumentId;
  velocityConfig?: VelocityConfig;
  ffxivRangeMode?: boolean;
  sustainRelease?: SustainReleaseInput;
  keyboardLayout?: KeyboardLayoutMode;
  baseOctave?: number;
}

function loadPrefs(): StoredPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    return raw ? (JSON.parse(raw) as StoredPrefs) : {};
  } catch {
    return {};
  }
}

function formatDuration(ms: number): string {
  const sec = Math.floor(ms / 1000);
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function extractMemberSoundFont(info: SoundFontInfo): {
  soundfontId: string | null;
  soundfontName: string | null;
  soundfontSource: MemberSoundFontSource | null;
} {
  if (
    info.status === 'sf2' &&
    (info.source === 'catalog' || info.source === 'server-local' || info.source === 'user-custom')
  ) {
    return {
      soundfontId: info.activeId,
      soundfontName: info.name,
      soundfontSource: info.source,
    };
  }
  if (info.status === 'fallback') {
    return {
      soundfontId: null,
      soundfontName: info.name,
      soundfontSource: 'fallback',
    };
  }
  return {
    soundfontId: null,
    soundfontName: null,
    soundfontSource: null,
  };
}

export function RoomPage({ roomCode, nickname, initialPassword, onLeave, onEnterRoom }: RoomPageProps) {
  const prefs = useRef<StoredPrefs>(loadPrefs()).current;

  // Connection & Room state
  const wsRef = useRef<MuseWsClient | null>(null);
  const midiRef = useRef<WebMidiManager | null>(null);
  const [wsStatus, setWsStatus] = useState<WsConnectionStatus>('connecting');
  const [connState, setConnState] = useState<WsConnectionState>({
    status: 'connecting',
    hasConnectedOnce: false,
    reason: 'none',
    reasonMessage: null,
    reconnectAttempt: 0,
    nextRetryAt: null,
    serverInstanceId: null,
    serverRestarted: false,
    disconnectedAt: null,
  });
  const [roomClosedNotice, setRoomClosedNotice] = useState<RoomClosedNotice | null>(null);
  const lastRoomClosedNoticeRef = useRef<RoomClosedNotice | null>(null);
  if (roomClosedNotice) {
    lastRoomClosedNoticeRef.current = roomClosedNotice;
  }
  const displayRoomClosedNotice = roomClosedNotice ?? lastRoomClosedNoticeRef.current;
  const [isDesktop, setIsDesktop] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 1024px)').matches : true
  );
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)');
    const onChange = (e: MediaQueryListEvent) => setIsDesktop(e.matches);
    setIsDesktop(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  const [recreatingRoom, setRecreatingRoom] = useState(false);
  const [recreateError, setRecreateError] = useState<string | null>(null);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [needPassword, setNeedPassword] = useState(false);
  const [passwordDraft, setPasswordDraft] = useState(initialPassword ?? '');

  const [selfId, setSelfId] = useState<string>('');
  const [settings, setSettings] = useState<RoomSettings | null>(null);
  const [members, setMembers] = useState<MemberState[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [metronome, setMetronome] = useState<MetronomeState>({
    enabled: false,
    bpm: 120,
    beatsPerBar: 4,
    anchorServerTime: Date.now(),
  });
  const [readyCheck, setReadyCheck] = useState<ReadyCheckState | null>(null);
  const [countIn, setCountIn] = useState<CountInState | null>(null);
  const [countInDisplay, setCountInDisplay] = useState<string | null>(null);
  const [metronomeBeat, setMetronomeBeat] = useState<number | null>(null);

  // Local performance state
  const [instrument, setInstrument] = useState<FfxivInstrumentId>(prefs.instrument ?? 'harp');
  const [velocityConfig, setVelocityConfig] = useState<VelocityConfig>(
    prefs.velocityConfig ?? DEFAULT_VELOCITY_CONFIG
  );
  const [ffxivRangeMode, setFfxivRangeMode] = useState<boolean>(prefs.ffxivRangeMode ?? false);
  const [sustainRelease, setSustainRelease] = useState<SustainReleaseLevel>(() =>
    normalizeSustainRelease(prefs.sustainRelease)
  );
  const [keybindings, setKeybindings] = useState<KeybindingConfig>(() =>
    loadKeybindingConfig(prefs.keyboardLayout)
  );
  const keyboardLayout = keybindings.layout;
  const [baseOctave, setBaseOctave] = useState<number>(prefs.baseOctave ?? 3);
  const [transpose, setTranspose] = useState<number>(0);
  const [sustainActive, setSustainActive] = useState<boolean>(false);

  // MIDI state
  const [midiSupported, setMidiSupported] = useState(false);
  const [midiGranted, setMidiGranted] = useState(false);
  const [midiDevices, setMidiDevices] = useState<MidiDeviceInfo[]>([]);
  const [selectedMidiDevice, setSelectedMidiDevice] = useState('all');
  const [midiChannelFilter, setMidiChannelFilter] = useState(0);
  const [lastMidiVelocity, setLastMidiVelocity] = useState<number | null>(null);

  // Audio / SF2 / Mixer / Recording state
  const [sfInfo, setSfInfo] = useState<SoundFontInfo>(audioEngine.getStatus());
  const [roomSoundFont, setRoomSoundFont] = useState<RoomSoundFontState | null>(null);
  const [syncingToHost, setSyncingToHost] = useState(false);
  const [syncToast, setSyncToast] = useState<RoomToastNotice | null>(null);
  const [headerForcePushed, setHeaderForcePushed] = useState(false);
  const [audioUnlocked, setAudioUnlocked] = useState(false);
  const [masterVolume, setMasterVolume] = useState(() =>
    Math.round(audioEngine.getMasterVolume() * 100)
  );
  const [mixerMap, setMixerMap] = useState<Record<string, MemberMixerState>>({});
  const [activityLevels, setActivityLevels] = useState<Record<string, number>>({});
  const [activeNotes, setActiveNotes] = useState<Map<number, string[]>>(() => new Map());
  const [recentNotes, setRecentNotes] = useState<ActiveNoteVisual[]>([]);
  const [recording, setRecording] = useState(false);
  const [recordingFormat, setRecordingFormat] = useState<RecordingFormat>('wav');
  const [recordingMs, setRecordingMs] = useState(0);

  // UI helpers
  const [copiedLink, setCopiedLink] = useState(false);
  const [rightTab, setRightTab] = useState<'chat' | 'mixer'>('chat');
  const [unreadChatCount, setUnreadChatCount] = useState(0);
  const [chatSoundConfig, setChatSoundConfig] = useState<ChatSoundConfig>(() =>
    loadChatSoundConfig()
  );
  const [centerTab, setCenterTab] = useState<'stage' | 'score'>('stage');
  const [focusMode, setFocusMode] = useState(false);
  const [full88, setFull88] = useState(false);
  const [keyboardScrollLeft, setKeyboardScrollLeft] = useState(0);
  const [sfModalOpen, setSfModalOpen] = useState(false);
  const [keybindingModalOpen, setKeybindingModalOpen] = useState(false);

  // Room score & follow-along state
  const [scoreState, setScoreState] = useState<RoomScoreState>(() => ({
    queue: [],
    activeScoreId: null,
    playback: createDefaultPlaybackState(),
    trackAssignments: {},
  }));
  const [activeScore, setActiveScore] = useState<ParsedScore | null>(null);
  const [loadingScore, setLoadingScore] = useState(false);
  const [omrStatus, setOmrStatus] = useState<OmrHealthStatus | null>(null);
  const [guideNotes, setGuideNotes] = useState<Map<number, KeyGuideInfo>>(() => new Map());
  const [feedbackNotes, setFeedbackNotes] = useState<Map<number, 'hit' | 'wrong'>>(() => new Map());
  const scoreCacheRef = useRef<Map<string, ParsedScore>>(new Map());
  const scoreNoteInputRef = useRef<((midiNote: number) => void) | null>(null);

  // Mutable refs for real-time audio/MIDI callbacks (zero stale closures)
  const selfIdRef = useRef(selfId);
  const membersRef = useRef(members);
  const instrumentRef = useRef(instrument);
  const ffxivRangeRef = useRef(ffxivRangeMode);
  const sustainReleaseRef = useRef(sustainRelease);
  const velocityRef = useRef(velocityConfig);
  const keybindingsRef = useRef(keybindings);
  const keybindingModalOpenRef = useRef(keybindingModalOpen);
  const metronomeRef = useRef(metronome);
  const centerTabRef = useRef(centerTab);
  const baseOctaveRef = useRef(baseOctave);
  const transposeRef = useRef(transpose);
  const rightTabRef = useRef(rightTab);
  const chatSoundConfigRef = useRef(chatSoundConfig);
  const heldKeyToNoteRef = useRef<Map<string, number>>(new Map());
  const activeNotesByMemberRef = useRef<Map<string, Set<number>>>(new Map());
  const isHostRef = useRef(false);
  const settingsRef = useRef<RoomSettings | null>(null);
  const verifiedPasswordRef = useRef<string | undefined>(initialPassword);
  const resumeTokenRef = useRef<string | null>(loadResumeToken(roomCode));
  const roleRef = useRef<MemberRole>('performer');
  const prevWsStatusRef = useRef<WsConnectionStatus>('connecting');
  const hadDisconnectedInRoomRef = useRef(false);
  const sawServerRestartInRoomRef = useRef(false);
  const syncToastTimerRef = useRef<number | null>(null);
  const headerForceTimerRef = useRef<number | null>(null);
  const sustainSyncTimerRef = useRef<number | null>(null);
  const lastReportedSfRef = useRef<{
    id: string | null;
    source: string | null;
    reverb: number;
  } | null>(null);
  const lastReportedMemberSfRef = useRef<{
    id: string | null;
    name: string | null;
    source: MemberSoundFontSource | null;
  } | null>(null);

  const selfMember = members.find((m) => m.id === selfId);
  const isHost = Boolean(selfMember?.isHost);
  const isListener = selfMember?.role === 'listener';

  selfIdRef.current = selfId;
  membersRef.current = members;
  isHostRef.current = isHost;
  settingsRef.current = settings;
  if (selfMember) {
    roleRef.current = selfMember.role;
  }
  instrumentRef.current = instrument;
  ffxivRangeRef.current = ffxivRangeMode;
  sustainReleaseRef.current = sustainRelease;
  velocityRef.current = velocityConfig;
  keybindingsRef.current = keybindings;
  keybindingModalOpenRef.current = keybindingModalOpen;
  metronomeRef.current = metronome;
  centerTabRef.current = centerTab;
  baseOctaveRef.current = baseOctave;
  transposeRef.current = transpose;
  rightTabRef.current = rightTab;
  chatSoundConfigRef.current = chatSoundConfig;

  // Persist chat notification sound preferences
  useEffect(() => {
    saveChatSoundConfig(chatSoundConfig);
  }, [chatSoundConfig]);

  // Clear unread chat badge when viewing the chat tab
  useEffect(() => {
    if (rightTab === 'chat') {
      setUnreadChatCount(0);
    }
  }, [rightTab]);

  // Persist keybindings
  useEffect(() => {
    saveKeybindingConfig(keybindings);
  }, [keybindings]);

  // Persist user prefs
  useEffect(() => {
    try {
      const next: StoredPrefs = {
        instrument,
        velocityConfig,
        ffxivRangeMode,
        sustainRelease,
        keyboardLayout,
        baseOctave,
      };
      localStorage.setItem(PREFS_KEY, JSON.stringify(next));
    } catch {
      // ignore storage quota errors
    }
  }, [instrument, velocityConfig, ffxivRangeMode, sustainRelease, keyboardLayout, baseOctave]);

  // Keep local audio engine & private audition synced with sustain release preference
  useEffect(() => {
    audioEngine.setMemberSustainRelease(selfId || 'local', sustainRelease);
    audioEngine.setLocalPreviewSustainRelease(sustainRelease);
  }, [selfId, sustainRelease]);

  const rebuildActiveNotesVisual = useCallback(() => {
    const colorMap = new Map<string, string>();
    for (const m of membersRef.current) colorMap.set(m.id, m.color);

    const next = new Map<number, string[]>();
    for (const [memberId, notes] of activeNotesByMemberRef.current.entries()) {
      const color = colorMap.get(memberId) ?? '#E7CB82';
      for (const note of notes) {
        const list = next.get(note) ?? [];
        list.push(color);
        next.set(note, list);
      }
    }
    setActiveNotes(next);
  }, []);

  const pushRecentNoteVisual = useCallback((memberId: string, note: number, velocity: number) => {
    const member = membersRef.current.find((m) => m.id === memberId);
    const color = member?.color ?? '#E7CB82';
    const item: ActiveNoteVisual = {
      id: `${Date.now()}-${Math.random()}`,
      memberId,
      color,
      note,
      velocity,
      createdAt: Date.now(),
    };
    setRecentNotes((prev) => [...prev.slice(-36), item]);
  }, []);

  const unlockAudio = useCallback(async () => {
    await audioEngine.ensureInitialized();
    setAudioUnlocked(true);
  }, []);

  const handleLeaveRoom = useCallback(() => {
    clearResumeToken(roomCode);
    resumeTokenRef.current = null;
    onLeave();
  }, [onLeave, roomCode]);

  // Hold a per-tab Web Lock while inside a room to signal Chromium Page Freezing not to freeze this tab.
  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.locks?.request) return;
    let releaseLock: (() => void) | null = null;
    let cancelled = false;
    const lockName = `muse-sync-room-${roomCode}-${Math.random().toString(36).slice(2, 10)}`;

    void navigator.locks
      .request(lockName, { mode: 'exclusive' }, () => {
        if (cancelled) return;
        return new Promise<void>((resolve) => {
          releaseLock = resolve;
        });
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
      releaseLock?.();
      releaseLock = null;
    };
  }, [roomCode]);

  // Automatically resume AudioContext if browser suspended it while in background.
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void audioEngine.resumeIfSuspended().then((running) => {
          if (running) setAudioUnlocked(true);
        });
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, []);

  const showSyncToast = useCallback(
    (message: string, variant: RoomToastNotice['variant'] = 'gold') => {
      setSyncToast({ message, variant });
      if (syncToastTimerRef.current !== null) {
        window.clearTimeout(syncToastTimerRef.current);
      }
      syncToastTimerRef.current = window.setTimeout(() => {
        setSyncToast(null);
        syncToastTimerRef.current = null;
      }, 4200);
    },
    []
  );

  const applyHostSoundFontLocally = useCallback(
    async (target: RoomSoundFontState, noticePrefix?: string) => {
      if (
        !target.soundfontId ||
        (target.source !== 'catalog' && target.source !== 'server-local')
      ) {
        return;
      }

      const prevStatus = audioEngine.getStatus();
      const sameBank = prevStatus.status === 'sf2' && prevStatus.activeId === target.soundfontId;

      setSyncingToHost(true);
      try {
        await audioEngine.syncToServerSoundFont(target.soundfontId, target.reverbLevel, {
          persistPreference: false,
        });
        if (audioEngine.isAudioRunning()) {
          setAudioUnlocked(true);
        }
        if (noticePrefix) {
          const reverbPct = Math.round(target.reverbLevel * 100);
          const sfLabel = target.soundfontName ?? target.soundfontId;
          showSyncToast(
            sameBank
              ? `${noticePrefix}殘響 ${reverbPct}%`
              : `${noticePrefix}「${sfLabel}」（殘響 ${reverbPct}%）`
          );
        }
      } catch (err) {
        showSyncToast(err instanceof Error ? `同步房主音色失敗：${err.message}` : '同步房主音色失敗');
        throw err;
      } finally {
        setSyncingToHost(false);
      }
    },
    [showSyncToast]
  );

  useEffect(() => {
    return () => {
      if (syncToastTimerRef.current !== null) {
        window.clearTimeout(syncToastTimerRef.current);
      }
      if (headerForceTimerRef.current !== null) {
        window.clearTimeout(headerForceTimerRef.current);
      }
      if (sustainSyncTimerRef.current !== null) {
        window.clearTimeout(sustainSyncTimerRef.current);
      }
    };
  }, []);

  // Trigger a local note (plays immediately with zero latency + broadcasts over WS)
  const triggerLocalNoteOn = useCallback(
    (rawNote: number, velocity: number) => {
      const self = membersRef.current.find((m) => m.id === selfIdRef.current);
      if (self && self.role === 'listener') return;

      const note = applyRangeLimit(rawNote, ffxivRangeRef.current, 'ignore');
      if (note === null) return;

      if (!audioUnlocked) {
        void unlockAudio();
      }

      const id = selfIdRef.current || 'local';
      const inst = instrumentRef.current;
      audioEngine.noteOn(id, inst, note, velocity);
      wsRef.current?.send({ type: 'note:on', note, velocity, instrument: inst });

      let set = activeNotesByMemberRef.current.get(id);
      if (!set) {
        set = new Set();
        activeNotesByMemberRef.current.set(id, set);
      }
      set.add(note);
      rebuildActiveNotesVisual();
      pushRecentNoteVisual(id, note, velocity);
      scoreNoteInputRef.current?.(note);
    },
    [audioUnlocked, pushRecentNoteVisual, rebuildActiveNotesVisual, unlockAudio]
  );

  const triggerLocalNoteOff = useCallback(
    (rawNote: number) => {
      const note = Math.max(0, Math.min(127, Math.round(rawNote)));
      const id = selfIdRef.current || 'local';
      audioEngine.noteOff(id, note);
      wsRef.current?.send({ type: 'note:off', note });

      const set = activeNotesByMemberRef.current.get(id);
      if (set) {
        set.delete(note);
        rebuildActiveNotesVisual();
      }
    },
    [rebuildActiveNotesVisual]
  );

  const triggerLocalCC = useCallback((controller: number, value: number) => {
    const id = selfIdRef.current || 'local';
    if (controller === 64) {
      setSustainActive(value >= 64);
    }
    audioEngine.controlChange(id, controller, value);
    wsRef.current?.send({ type: 'midi:cc', controller, value });
  }, []);

  const triggerLocalPitchBend = useCallback((normalized: number) => {
    const id = selfIdRef.current || 'local';
    audioEngine.pitchBend(id, normalized);
    wsRef.current?.send({ type: 'midi:pitch_bend', value: normalized });
  }, []);

  // Subscribe to audio engine status & decay activity meters
  useEffect(() => {
    const unsub = audioEngine.onStatusChange(setSfInfo);
    const meterTimer = setInterval(() => {
      const levels = audioEngine.sampleActivityLevels();
      setActivityLevels(levels);
      const now = Date.now();
      setRecentNotes((prev) => (prev.length > 0 ? prev.filter((n) => now - n.createdAt < 750) : prev));
    }, 65);
    return () => {
      unsub();
      clearInterval(meterTimer);
    };
  }, []);

  // Check server OMR health status once
  useEffect(() => {
    void fetch('/api/health')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { omr?: OmrHealthStatus } | null) => {
        if (data?.omr) setOmrStatus(data.omr);
      })
      .catch(() => undefined);
  }, []);

  // Track active score revision so quick-corrections automatically refresh all clients
  const activeScoreRevision = useMemo(() => {
    const scoreId = scoreState.activeScoreId;
    if (!scoreId) return 1;
    return scoreState.queue.find((q) => q.id === scoreId)?.revision ?? 1;
  }, [scoreState.activeScoreId, scoreState.queue]);

  // Fetch full ParsedScore JSON over HTTP whenever activeScoreId or revision changes
  useEffect(() => {
    const scoreId = scoreState.activeScoreId;
    if (!scoreId) {
      setActiveScore(null);
      setGuideNotes(new Map());
      setFeedbackNotes(new Map());
      return;
    }

    const cacheKey = `${scoreId}:${activeScoreRevision}`;
    const cached = scoreCacheRef.current.get(cacheKey);
    if (cached) {
      setActiveScore(cached);
      return;
    }

    let cancelled = false;
    setLoadingScore(true);
    void fetch(
      `/api/rooms/${encodeURIComponent(roomCode)}/scores/${encodeURIComponent(scoreId)}?v=${activeScoreRevision}`
    )
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { score?: ParsedScore } | null) => {
        if (cancelled) return;
        if (data?.score) {
          scoreCacheRef.current.set(cacheKey, data.score);
          setActiveScore(data.score);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setLoadingScore(false);
      });

    return () => {
      cancelled = true;
    };
  }, [roomCode, scoreState.activeScoreId, activeScoreRevision]);

  const handleFollowVisualChange = useCallback((snapshot: FollowVisualSnapshot) => {
    setGuideNotes(snapshot.guideNotes);
    setFeedbackNotes(snapshot.feedbackNotes);
  }, []);

  const registerScoreNoteInput = useCallback((handler: ((midiNote: number) => void) | null) => {
    scoreNoteInputRef.current = handler;
  }, []);

  const getServerNow = useCallback(() => wsRef.current?.getServerNow() ?? Date.now(), []);

  // Recording elapsed timer
  useEffect(() => {
    if (!recording) return;
    const start = Date.now();
    const timer = setInterval(() => setRecordingMs(Date.now() - start), 250);
    return () => clearInterval(timer);
  }, [recording]);

  // Connect WebSocket and join room
  const joinWithPassword = useCallback(
    (pw?: string) => {
      verifiedPasswordRef.current = pw;
      setJoinError(null);
      setNeedPassword(false);
      const initialSf = extractMemberSoundFont(audioEngine.getStatus());
      const resumeToken = resumeTokenRef.current ?? loadResumeToken(roomCode) ?? undefined;
      wsRef.current?.send({
        type: 'room:join',
        code: roomCode,
        nickname,
        password: pw,
        resumeToken,
        instrument: instrumentRef.current,
        sustainRelease: sustainReleaseRef.current,
        soundfontId: initialSf.soundfontId,
        soundfontName: initialSf.soundfontName,
        soundfontSource: initialSf.soundfontSource,
        role: roleRef.current,
      });
    },
    [nickname, roomCode]
  );

  useEffect(() => {
    const client = new MuseWsClient();
    wsRef.current = client;
    prevWsStatusRef.current = 'connecting';
    hadDisconnectedInRoomRef.current = false;
    sawServerRestartInRoomRef.current = false;

    const unsubConnState = client.onConnectionStateChange((next) => {
      const prevStatus = prevWsStatusRef.current;
      prevWsStatusRef.current = next.status;

      setConnState(next);
      setWsStatus(next.status);

      if (next.reason === 'server_restarting' || next.serverRestarted) {
        sawServerRestartInRoomRef.current = true;
      }

      if (prevStatus === 'connected' && next.status !== 'connected' && next.reason !== 'manual') {
        if (settingsRef.current) {
          hadDisconnectedInRoomRef.current = true;
        }
        // Silence remote members so no sustained notes drone while disconnected
        let clearedRemote = false;
        for (const m of membersRef.current) {
          if (m.id !== selfIdRef.current) {
            audioEngine.allNotesOff(m.id);
            if (activeNotesByMemberRef.current.delete(m.id)) {
              clearedRemote = true;
            }
          }
        }
        if (clearedRemote) {
          rebuildActiveNotesVisual();
        }
      }
    });

    const unsubMsg = client.onMessage((msg) => {
      switch (msg.type) {
        case 'room:state': {
          const wasDisconnected = hadDisconnectedInRoomRef.current;
          hadDisconnectedInRoomRef.current = false;
          sawServerRestartInRoomRef.current = false;
          client.clearServerRestarted();

          setRoomClosedNotice(null);
          setRecreateError(null);
          setJoinError(null);
          setNeedPassword(false);
          if (msg.state.resumeToken) {
            resumeTokenRef.current = msg.state.resumeToken;
            saveResumeToken(roomCode, msg.state.resumeToken);
          }
          setSelfId(msg.state.selfId);
          setSettings(msg.state.settings);
          setMembers(msg.state.members);
          for (const m of msg.state.members) {
            audioEngine.setMemberSustainRelease(m.id, normalizeSustainRelease(m.sustainRelease));
          }
          setMessages(msg.state.chatHistory);
          setMetronome(msg.state.metronome);
          setReadyCheck(msg.state.readyCheck);
          if (msg.state.score) {
            setScoreState(msg.state.score);
          }
          if (msg.state.soundfont) {
            setRoomSoundFont(msg.state.soundfont);
            const joinedAsHost = Boolean(
              msg.state.members.find((m) => m.id === msg.state.selfId)?.isHost
            );
            isHostRef.current = joinedAsHost;
            if (
              !joinedAsHost &&
              msg.state.soundfont.forceSyncLocked &&
              msg.state.soundfont.soundfontId &&
              (msg.state.soundfont.source === 'catalog' ||
                msg.state.soundfont.source === 'server-local')
            ) {
              void applyHostSoundFontLocally(msg.state.soundfont, '已自動跟隨房主音色：').catch(
                () => undefined
              );
            }
          }
          if (wasDisconnected) {
            showSyncToast('已重新連線至合奏房間', 'emerald');
          }
          break;
        }
        case 'room:settings_updated': {
          setSettings(msg.settings);
          break;
        }
        case 'room:error': {
          if (msg.code === 'INVALID_PASSWORD') {
            setNeedPassword(true);
            setJoinError(msg.message);
          } else if (msg.code === 'SOUNDFONT_ERROR') {
            showSyncToast(msg.message, 'amber');
          } else if (
            settingsRef.current &&
            (msg.code === 'ROOM_NOT_FOUND' || msg.code === 'ROOM_LOCKED' || msg.code === 'ROOM_FULL')
          ) {
            const isServerRestart =
              client.getConnectionState().serverRestarted || sawServerRestartInRoomRef.current;
            hadDisconnectedInRoomRef.current = false;
            client.clearServerRestarted();
            if (msg.code === 'ROOM_NOT_FOUND') {
              clearResumeToken(roomCode);
              resumeTokenRef.current = null;
            }
            audioEngine.allNotesOff();
            activeNotesByMemberRef.current.clear();
            rebuildActiveNotesVisual();
            setRoomClosedNotice({
              reason:
                msg.code === 'ROOM_NOT_FOUND'
                  ? isServerRestart
                    ? 'server_restarted'
                    : 'room_not_found'
                  : msg.code === 'ROOM_LOCKED'
                    ? 'room_locked'
                    : 'room_full',
              message: msg.message,
            });
          } else {
            setJoinError(msg.message);
          }
          break;
        }
        case 'room:kicked': {
          audioEngine.allNotesOff();
          alert(msg.reason);
          handleLeaveRoom();
          break;
        }
        case 'member:joined': {
          audioEngine.setMemberSustainRelease(
            msg.member.id,
            normalizeSustainRelease(msg.member.sustainRelease)
          );
          setMembers((prev) => [...prev.filter((m) => m.id !== msg.member.id), msg.member]);
          break;
        }
        case 'member:left': {
          audioEngine.removeMember(msg.memberId);
          activeNotesByMemberRef.current.delete(msg.memberId);
          rebuildActiveNotesVisual();
          setMembers((prev) =>
            prev
              .filter((m) => m.id !== msg.memberId)
              .map((m) => (msg.newHostId && m.id === msg.newHostId ? { ...m, isHost: true } : m))
          );
          break;
        }
        case 'member:updated': {
          audioEngine.setMemberSustainRelease(
            msg.member.id,
            normalizeSustainRelease(msg.member.sustainRelease)
          );
          setMembers((prev) => prev.map((m) => (m.id === msg.member.id ? msg.member : m)));
          break;
        }
        case 'member:pings': {
          setMembers((prev) =>
            prev.map((m) => (msg.pings[m.id] !== undefined ? { ...m, pingMs: msg.pings[m.id] } : m))
          );
          break;
        }
        case 'note:on': {
          audioEngine.noteOn(msg.senderId, msg.instrument, msg.note, msg.velocity);
          let set = activeNotesByMemberRef.current.get(msg.senderId);
          if (!set) {
            set = new Set();
            activeNotesByMemberRef.current.set(msg.senderId, set);
          }
          set.add(msg.note);
          rebuildActiveNotesVisual();
          pushRecentNoteVisual(msg.senderId, msg.note, msg.velocity);
          break;
        }
        case 'note:off': {
          audioEngine.noteOff(msg.senderId, msg.note);
          const set = activeNotesByMemberRef.current.get(msg.senderId);
          if (set) {
            set.delete(msg.note);
            rebuildActiveNotesVisual();
          }
          break;
        }
        case 'midi:cc': {
          audioEngine.controlChange(msg.senderId, msg.controller, msg.value);
          break;
        }
        case 'midi:pitch_bend': {
          audioEngine.pitchBend(msg.senderId, msg.value);
          break;
        }
        case 'midi:all_notes_off': {
          audioEngine.allNotesOff(msg.senderId);
          activeNotesByMemberRef.current.delete(msg.senderId);
          rebuildActiveNotesVisual();
          break;
        }
        case 'chat:message': {
          setMessages((prev) => [...prev.slice(-149), msg.message]);
          if (
            rightTabRef.current !== 'chat' &&
            msg.message.kind !== 'system' &&
            msg.message.senderId !== selfIdRef.current
          ) {
            setUnreadChatCount((c) => Math.min(99, c + 1));
          }
          if (shouldPlayChatSound(msg.message, selfIdRef.current, chatSoundConfigRef.current)) {
            void audioEngine.playChatNotification(
              chatSoundConfigRef.current.preset,
              chatSoundConfigRef.current.volume
            );
          }
          break;
        }
        case 'ensemble:ready_check': {
          setReadyCheck(msg.readyCheck);
          break;
        }
        case 'ensemble:count_in': {
          setCountIn(msg.countIn);
          break;
        }
        case 'metronome:state': {
          setMetronome(msg.metronome);
          break;
        }
        case 'score:state': {
          setScoreState(msg.score);
          if (msg.score.activeScoreId) {
            setCenterTab('score');
          }
          break;
        }
        case 'score:item_updated': {
          setScoreState((prev) => ({
            ...prev,
            queue: prev.queue.map((q) => (q.id === msg.item.id ? msg.item : q)),
          }));
          break;
        }
        case 'score:playback_updated': {
          setScoreState((prev) => ({
            ...prev,
            playback: msg.playback,
          }));
          break;
        }
        case 'score:tracks_updated': {
          setScoreState((prev) => ({
            ...prev,
            trackAssignments: msg.trackAssignments,
          }));
          break;
        }
        case 'soundfont:state': {
          setRoomSoundFont(msg.soundfont);
          break;
        }
        case 'soundfont:force_push': {
          setRoomSoundFont(msg.soundfont);
          if (!isHostRef.current) {
            const prefix =
              msg.reason === 'manual_push'
                ? `房主 ${msg.triggeredBy} 強制同步音色：`
                : msg.reason === 'lock_enabled'
                  ? '房主已開啟強制跟隨音色：'
                  : '已跟隨房主更新音色：';
            void applyHostSoundFontLocally(msg.soundfont, prefix).catch(() => undefined);
          }
          break;
        }
      }
    });

    client.connect(() => {
      const initialSf = extractMemberSoundFont(audioEngine.getStatus());
      const resumeToken = resumeTokenRef.current ?? loadResumeToken(roomCode) ?? undefined;
      client.send({
        type: 'room:join',
        code: roomCode,
        nickname,
        password: verifiedPasswordRef.current,
        resumeToken,
        instrument: instrumentRef.current,
        sustainRelease: sustainReleaseRef.current,
        soundfontId: initialSf.soundfontId,
        soundfontName: initialSf.soundfontName,
        soundfontSource: initialSf.soundfontSource,
        role: roleRef.current,
      });
    });

    return () => {
      unsubConnState();
      unsubMsg();
      client.send({ type: 'room:leave' });
      client.disconnect();
      audioEngine.allNotesOff();
    };
  }, [
    applyHostSoundFontLocally,
    handleLeaveRoom,
    initialPassword,
    nickname,
    pushRecentNoteVisual,
    rebuildActiveNotesVisual,
    roomCode,
    showSyncToast,
  ]);

  // Host automatically reports active SoundFont & reverb state to the room
  useEffect(() => {
    if (!isHost || wsStatus !== 'connected' || !selfId) {
      lastReportedSfRef.current = null;
      return;
    }
    if (sfInfo.status === 'loading' || sfInfo.status === 'idle') {
      return;
    }

    const payload =
      sfInfo.status === 'sf2' &&
      sfInfo.activeId &&
      (sfInfo.source === 'catalog' ||
        sfInfo.source === 'server-local' ||
        sfInfo.source === 'user-custom')
        ? {
            soundfontId: sfInfo.activeId,
            soundfontName: sfInfo.name,
            source: sfInfo.source as 'catalog' | 'server-local' | 'user-custom',
            reverbLevel: sfInfo.reverbLevel,
          }
        : {
            soundfontId: null,
            soundfontName: null,
            source: null,
            reverbLevel: sfInfo.reverbLevel,
          };

    const prev = lastReportedSfRef.current;
    if (
      prev &&
      prev.id === payload.soundfontId &&
      prev.source === payload.source &&
      Math.abs(prev.reverb - payload.reverbLevel) < 0.01
    ) {
      return;
    }

    const onlyReverbChanged =
      prev !== null && prev.id === payload.soundfontId && prev.source === payload.source;

    const sendReport = () => {
      lastReportedSfRef.current = {
        id: payload.soundfontId,
        source: payload.source,
        reverb: payload.reverbLevel,
      };
      wsRef.current?.send({
        type: 'soundfont:report_host',
        soundfontId: payload.soundfontId,
        soundfontName: payload.soundfontName,
        source: payload.source,
        reverbLevel: payload.reverbLevel,
      });
    };

    if (!onlyReverbChanged) {
      sendReport();
      return;
    }

    const timer = window.setTimeout(sendReport, 200);
    return () => window.clearTimeout(timer);
  }, [
    isHost,
    wsStatus,
    selfId,
    sfInfo.status,
    sfInfo.activeId,
    sfInfo.name,
    sfInfo.source,
    sfInfo.reverbLevel,
  ]);

  // Every member reports settled SoundFont state so the member list displays each member's timbre
  useEffect(() => {
    if (wsStatus !== 'connected' || !selfId) {
      lastReportedMemberSfRef.current = null;
      return;
    }
    if (sfInfo.status === 'loading' || sfInfo.status === 'idle') {
      return;
    }

    const payload = extractMemberSoundFont(sfInfo);
    const prev = lastReportedMemberSfRef.current;
    if (
      prev &&
      prev.id === payload.soundfontId &&
      prev.name === payload.soundfontName &&
      prev.source === payload.soundfontSource
    ) {
      return;
    }

    lastReportedMemberSfRef.current = {
      id: payload.soundfontId,
      name: payload.soundfontName,
      source: payload.soundfontSource,
    };
    wsRef.current?.send({
      type: 'member:set_soundfont',
      soundfontId: payload.soundfontId,
      soundfontName: payload.soundfontName,
      soundfontSource: payload.soundfontSource,
    });
  }, [wsStatus, selfId, sfInfo.status, sfInfo.activeId, sfInfo.name, sfInfo.source]);

  // Web MIDI initialization
  useEffect(() => {
    const manager = new WebMidiManager();
    midiRef.current = manager;
    manager.setVelocityConfig(velocityRef.current);

    void manager
      .init({
        onNoteOn: (note, velocity, rawVelocity) => {
          setLastMidiVelocity(rawVelocity);
          triggerLocalNoteOn(note, velocity);
        },
        onNoteOff: (note) => {
          triggerLocalNoteOff(note);
        },
        onControlChange: (controller, value) => {
          triggerLocalCC(controller, value);
        },
        onPitchBend: (normalized) => {
          triggerLocalPitchBend(normalized);
        },
        onDevicesChanged: (devices) => {
          setMidiDevices(devices);
        },
      })
      .then((res) => {
        setMidiSupported(res.supported);
        setMidiGranted(res.granted);
        setMidiDevices(res.devices);
      });

    return () => {
      manager.dispose();
      midiRef.current = null;
    };
  }, [triggerLocalCC, triggerLocalNoteOff, triggerLocalNoteOn, triggerLocalPitchBend]);

  // Sync MIDI manager config changes
  useEffect(() => {
    midiRef.current?.setVelocityConfig(velocityConfig);
  }, [velocityConfig]);

  useEffect(() => {
    midiRef.current?.setSelectedDevice(selectedMidiDevice);
  }, [selectedMidiDevice]);

  useEffect(() => {
    midiRef.current?.setChannelFilter(midiChannelFilter);
  }, [midiChannelFilter]);

  // Release held keys when opening KeybindingModal so no notes stick during configuration
  useEffect(() => {
    if (!keybindingModalOpen) return;
    for (const note of heldKeyToNoteRef.current.values()) {
      triggerLocalNoteOff(note);
    }
    heldKeyToNoteRef.current.clear();
    triggerLocalCC(64, 0);
  }, [keybindingModalOpen, triggerLocalCC, triggerLocalNoteOff]);

  // Computer keyboard input listener
  useEffect(() => {
    const isTypingTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (keybindingModalOpenRef.current) return;
      if (e.repeat || e.metaKey || e.ctrlKey || isTypingTarget(e.target)) return;

      const kb = keybindingsRef.current;
      const keyboardActive = kb.layout !== 'off';
      const action = findActionForKeyCode(e.code, kb, keyboardActive);

      if (action) {
        e.preventDefault();
        switch (action) {
          case 'sustain':
            triggerLocalCC(64, 127);
            break;
          case 'octaveDown':
            setBaseOctave((o) => Math.max(1, o - 1));
            break;
          case 'octaveUp':
            setBaseOctave((o) => Math.min(6, o + 1));
            break;
          case 'transposeDown':
            setTranspose((t) => Math.max(-12, t - 1));
            break;
          case 'transposeUp':
            setTranspose((t) => Math.min(12, t + 1));
            break;
          case 'panic':
            audioEngine.allNotesOff();
            wsRef.current?.send({ type: 'midi:all_notes_off' });
            activeNotesByMemberRef.current.clear();
            rebuildActiveNotesVisual();
            setSustainActive(false);
            break;
          case 'toggleMetronome':
            void unlockAudio();
            wsRef.current?.send({
              type: 'metronome:update',
              enabled: !metronomeRef.current.enabled,
            });
            break;
          case 'toggleFocusMode':
            if (centerTabRef.current === 'score') {
              setFocusMode((f) => !f);
            }
            break;
        }
        return;
      }

      const midiNote = mapKeyToMidiNote(
        e.code,
        kb,
        baseOctaveRef.current,
        transposeRef.current,
        { shiftKey: e.shiftKey, altKey: e.altKey }
      );
      if (midiNote === null) return;
      e.preventDefault();

      heldKeyToNoteRef.current.set(e.code, midiNote);
      const vel = resolveVelocity(100, velocityRef.current);
      triggerLocalNoteOn(midiNote, vel);
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (keybindingModalOpenRef.current) return;
      const kb = keybindingsRef.current;
      if (kb.layout !== 'off' && kb.actions.sustain === e.code) {
        triggerLocalCC(64, 0);
        return;
      }
      const note = heldKeyToNoteRef.current.get(e.code);
      if (note !== undefined) {
        heldKeyToNoteRef.current.delete(e.code);
        triggerLocalNoteOff(note);
      }
    };

    const onBlur = () => {
      for (const note of heldKeyToNoteRef.current.values()) {
        triggerLocalNoteOff(note);
      }
      heldKeyToNoteRef.current.clear();
      triggerLocalCC(64, 0);
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [rebuildActiveNotesVisual, triggerLocalCC, triggerLocalNoteOff, triggerLocalNoteOn, unlockAudio]);

  // Synchronized Shared Metronome scheduler
  useEffect(() => {
    if (!metronome.enabled) {
      setMetronomeBeat(null);
      return;
    }

    const beatMs = 60_000 / metronome.bpm;
    let lastBeatIdx = -1;

    const tick = () => {
      const serverNow = wsRef.current?.getServerNow() ?? Date.now();
      const elapsed = serverNow - metronome.anchorServerTime;
      if (elapsed < 0) return;
      const beatIdx = Math.floor(elapsed / beatMs);
      if (beatIdx !== lastBeatIdx) {
        lastBeatIdx = beatIdx;
        const beatInBar = (beatIdx % metronome.beatsPerBar) + 1;
        setMetronomeBeat(beatInBar);
        audioEngine.playClick(beatInBar === 1, 0.35);
      }
    };

    const interval = setInterval(tick, 18);
    return () => clearInterval(interval);
  }, [metronome]);

  // Synchronized FFXIV Ensemble Count-in scheduler
  useEffect(() => {
    if (!countIn || !countIn.active) return;

    const beatMs = 60_000 / countIn.bpm;
    let lastBeat = -1;
    let finished = false;

    const tick = () => {
      if (finished) return;
      const serverNow = wsRef.current?.getServerNow() ?? Date.now();
      const elapsed = serverNow - countIn.startAtServerTime;
      if (elapsed < 0) return;

      const idx = Math.floor(elapsed / beatMs);
      if (idx < countIn.beats && idx !== lastBeat) {
        lastBeat = idx;
        const remaining = countIn.beats - idx;
        setCountInDisplay(String(remaining));
        audioEngine.playClick(idx === 0, 0.55);
      } else if (idx >= countIn.beats && lastBeat !== countIn.beats) {
        lastBeat = countIn.beats;
        setCountInDisplay('開始！');
        audioEngine.playClick(true, 0.65);
        finished = true;
        setTimeout(() => {
          setCountInDisplay(null);
          setCountIn(null);
        }, 650);
      }
    };

    const interval = setInterval(tick, 16);
    return () => clearInterval(interval);
  }, [countIn]);

  // Handlers
  const handleSelectInstrument = (next: FfxivInstrumentId) => {
    setInstrument(next);
    wsRef.current?.send({ type: 'member:set_instrument', instrument: next });
  };

  const handleChangeSustainRelease = (next: SustainReleaseLevel) => {
    const normalized = normalizeSustainRelease(next);
    setSustainRelease(normalized);
    audioEngine.setMemberSustainRelease(selfIdRef.current || 'local', normalized);
    audioEngine.setLocalPreviewSustainRelease(normalized);
    if (sustainSyncTimerRef.current !== null) {
      window.clearTimeout(sustainSyncTimerRef.current);
    }
    sustainSyncTimerRef.current = window.setTimeout(() => {
      sustainSyncTimerRef.current = null;
      wsRef.current?.send({
        type: 'member:set_sustain_release',
        sustainRelease: sustainReleaseRef.current,
      });
    }, 100);
  };

  const handleCopyInvite = async () => {
    const url = `${window.location.origin}/room/${roomCode}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      window.prompt('複製邀請連結：', url);
    }
  };

  const handleToggleRecording = async () => {
    if (!recording) {
      await audioEngine.startRecording(recordingFormat);
      setAudioUnlocked(true);
      setRecordingMs(0);
      setRecording(true);
    } else {
      setRecording(false);
      const result = await audioEngine.stopRecording();
      if (result) {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const safeRoom = (settings?.name ?? roomCode).replace(/[^a-zA-Z0-9\u4e00-\u9fff_-]/g, '_');
        triggerDownload(result.blob, `MuseSync_${safeRoom}_${stamp}.${result.ext}`);
      }
    }
  };

  const handleChangeMixer = (memberId: string, patch: Partial<MemberMixerState>) => {
    audioEngine.setMemberMixer(memberId, patch);
    setMixerMap((prev) => ({
      ...prev,
      [memberId]: {
        ...(prev[memberId] ?? { volume: 1, muted: false, solo: false }),
        ...patch,
      },
    }));
  };

  const handleChangeChatSoundConfig = useCallback((patch: Partial<ChatSoundConfig>) => {
    setChatSoundConfig((prev) => ({ ...prev, ...patch }));
  }, []);

  const handlePreviewChatSound = useCallback(
    (preset?: ChatSoundPresetId, volume?: number) => {
      const cfg = chatSoundConfigRef.current;
      void audioEngine.playChatNotification(preset ?? cfg.preset, volume ?? cfg.volume, {
        isPreview: true,
      });
    },
    []
  );

  const handleChangeKeyboardLayout = useCallback((mode: KeyboardLayoutMode) => {
    setKeybindings((prev) => {
      const next = cloneKeybindingConfig(prev);
      next.layout = mode;
      return next;
    });
  }, []);

  const handlePanic = () => {
    audioEngine.allNotesOff();
    wsRef.current?.send({ type: 'midi:all_notes_off' });
    activeNotesByMemberRef.current.clear();
    rebuildActiveNotesVisual();
    setSustainActive(false);
  };

  const ensureHostSyncableSnapshot = useCallback(async () => {
    if (audioEngine.getStatus().status === 'idle') {
      await audioEngine.ensureInitialized();
      if (audioEngine.isAudioRunning()) {
        setAudioUnlocked(true);
      }
    }
    const latest = audioEngine.getStatus();
    if (
      latest.status !== 'sf2' ||
      !latest.activeId ||
      (latest.source !== 'catalog' && latest.source !== 'server-local')
    ) {
      throw new Error('目前音色無法同步給全房（僅支援精選、旗艦與伺服器本地音色庫）');
    }
    return {
      soundfontId: latest.activeId,
      soundfontName: latest.name,
      source: latest.source as 'catalog' | 'server-local',
      reverbLevel: latest.reverbLevel,
    };
  }, []);

  const handleForceSyncAll = useCallback(async () => {
    const snap = await ensureHostSyncableSnapshot();
    wsRef.current?.send({
      type: 'soundfont:force_sync',
      soundfontId: snap.soundfontId,
      soundfontName: snap.soundfontName,
      source: snap.source,
      reverbLevel: snap.reverbLevel,
    });
    setHeaderForcePushed(true);
    if (headerForceTimerRef.current !== null) {
      window.clearTimeout(headerForceTimerRef.current);
    }
    headerForceTimerRef.current = window.setTimeout(() => {
      setHeaderForcePushed(false);
      headerForceTimerRef.current = null;
    }, 2200);
    showSyncToast(
      `已強制同步全房音色：「${snap.soundfontName}」（殘響 ${Math.round(snap.reverbLevel * 100)}%）`
    );
  }, [ensureHostSyncableSnapshot, showSyncToast]);

  const handleToggleForceLock = useCallback(
    async (locked: boolean) => {
      if (locked) {
        const snap = await ensureHostSyncableSnapshot();
        wsRef.current?.send({
          type: 'soundfont:set_force_lock',
          locked: true,
          soundfontId: snap.soundfontId,
          soundfontName: snap.soundfontName,
          source: snap.source,
          reverbLevel: snap.reverbLevel,
        });
      } else {
        wsRef.current?.send({
          type: 'soundfont:set_force_lock',
          locked: false,
        });
      }
    },
    [ensureHostSyncableSnapshot]
  );

  const handleSyncToHost = useCallback(async () => {
    if (
      !roomSoundFont?.soundfontId ||
      (roomSoundFont.source !== 'catalog' && roomSoundFont.source !== 'server-local')
    ) {
      return;
    }
    await applyHostSoundFontLocally(roomSoundFont, '已同步房主音色：');
  }, [applyHostSoundFontLocally, roomSoundFont]);

  const handleRecreateRoom = useCallback(async () => {
    if (!settings || recreatingRoom) return;
    setRecreatingRoom(true);
    setRecreateError(null);
    try {
      const pw = verifiedPasswordRef.current?.trim() || undefined;
      const res = await fetch('/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: settings.name,
          isPublic: settings.isPublic,
          password: pw,
          maxPlayers: settings.maxPlayers,
        }),
      });
      const data = (await res.json()) as { room?: { code: string }; message?: string };
      if (!res.ok || !data.room) {
        setRecreateError(data.message ?? '建立新房間失敗，請返回合奏大廳重試。');
        return;
      }
      onEnterRoom(data.room.code, pw);
    } catch {
      setRecreateError('無法連線至伺服器，請稍後再試或返回大廳。');
    } finally {
      setRecreatingRoom(false);
    }
  }, [onEnterRoom, recreatingRoom, settings]);

  const hostHasSyncableSf = Boolean(
    roomSoundFont?.soundfontId &&
      (roomSoundFont.source === 'catalog' || roomSoundFont.source === 'server-local')
  );
  const selfHasSyncableSf =
    sfInfo.status === 'sf2' &&
    Boolean(sfInfo.activeId) &&
    (sfInfo.source === 'catalog' || sfInfo.source === 'server-local');
  const canHostQuickSync = selfHasSyncableSf || sfInfo.status === 'idle';
  const isSyncedWithHost = Boolean(
    hostHasSyncableSf &&
      sfInfo.status === 'sf2' &&
      sfInfo.activeId === roomSoundFont?.soundfontId &&
      Math.abs(sfInfo.reverbLevel - (roomSoundFont?.reverbLevel ?? 1)) < 0.02
  );

  // Password or Join Error Gate
  if (needPassword || (joinError && !settings)) {
    return (
      <div className="flex min-h-screen items-center justify-center p-4 text-eorzea-ivory">
        <m.div
          variants={modalPanelVariants}
          initial="hidden"
          animate="visible"
          className="w-full max-w-sm rounded-lg border border-eorzea-gold/50 bg-eorzea-surface p-6 shadow-2xl"
        >
          <h1 className="font-display text-xl font-bold text-eorzea-goldBright">
            {needPassword ? '此合奏房間需要密碼' : '無法加入房間'}
          </h1>
          <p className="mt-2 text-sm text-red-300">{joinError}</p>
          {needPassword && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                joinWithPassword(passwordDraft);
              }}
              className="mt-4 space-y-3"
            >
              <input
                type="password"
                autoFocus
                value={passwordDraft}
                onChange={(e) => setPasswordDraft(e.target.value)}
                placeholder="輸入房間密碼"
                className="w-full rounded border border-eorzea-border bg-eorzea-bg px-3 py-2 text-sm text-eorzea-ivory focus:border-eorzea-gold focus:outline-none"
              />
              <button
                type="submit"
                className="w-full rounded bg-eorzea-gold py-2 text-sm font-semibold text-eorzea-bg hover:bg-eorzea-goldBright"
              >
                重新驗證並進入
              </button>
            </form>
          )}
          <button
            type="button"
            onClick={handleLeaveRoom}
            className="mt-4 w-full rounded border border-eorzea-border py-2 text-sm text-eorzea-muted hover:text-eorzea-ivory"
          >
            返回合奏大廳
          </button>
        </m.div>
      </div>
    );
  }

  const isFocusCollapsed = focusMode && centerTab === 'score';

  return (
    <div className="flex min-h-screen flex-col bg-eorzea-bg text-eorzea-ivory lg:h-screen lg:overflow-hidden">
      {/* Top Compact Room Header */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-eorzea-border bg-eorzea-surface/95 px-4 py-2">
        <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
          <div className="flex shrink-0 items-center gap-2">
            <BrandLogo size="sm" />
            <span className="whitespace-nowrap font-display text-base font-bold tracking-wide text-eorzea-goldBright">
              Muse-Sync
            </span>
          </div>
          <span className="text-eorzea-border">|</span>
          <h1 className="truncate text-sm font-semibold text-eorzea-ivory">
            {settings?.name ?? `房間 ${roomCode}`}
          </h1>
          <button
            type="button"
            onClick={() => void handleCopyInvite()}
            title="複製房間邀請連結"
            className="flex shrink-0 items-center gap-1 rounded border border-eorzea-border bg-eorzea-bg/70 px-2 py-1 text-xs tabular-nums text-eorzea-goldBright transition-colors duration-150 hover:border-eorzea-gold"
          >
            {copiedLink ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
            {copiedLink ? '已複製連結' : roomCode}
          </button>
          <span
            className={`flex shrink-0 items-center gap-1 text-xs tabular-nums ${
              wsStatus === 'connected'
                ? 'text-emerald-400'
                : connState.reason === 'server_restarting'
                  ? 'text-amber-300'
                  : wsStatus === 'connecting' && !connState.hasConnectedOnce && connState.reconnectAttempt === 0
                    ? 'text-amber-400'
                    : 'text-red-400'
            }`}
          >
            {wsStatus === 'connected' ? (
              <>
                <Wifi className="h-3.5 w-3.5" />
                <span>{selfMember?.pingMs ?? 0} ms</span>
              </>
            ) : connState.reason === 'server_restarting' ? (
              <>
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                <span>伺服器重啟中</span>
              </>
            ) : wsStatus === 'connecting' && !connState.hasConnectedOnce && connState.reconnectAttempt === 0 ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>連線中...</span>
              </>
            ) : (
              <>
                <WifiOff className="h-3.5 w-3.5" />
                <span>{connState.reason === 'network_offline' ? '網路離線' : '已斷線'}</span>
              </>
            )}
          </span>
        </div>

        {/* Audio, SoundFont, Recording, Leave controls */}
        <div className="flex flex-wrap items-center gap-2.5 text-xs">
          {!audioUnlocked && (
            <button
              type="button"
              onClick={() => void unlockAudio()}
              className="rounded bg-eorzea-gold px-3 py-1 font-semibold text-eorzea-bg hover:bg-eorzea-goldBright"
            >
              啟動音訊引擎
            </button>
          )}

          {/* SoundFont selector & manager modal trigger + quick room sync controls */}
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setSfModalOpen(true)}
              title={
                sfInfo.status === 'loading' && sfInfo.activePlaybackName
                  ? `${sfInfo.name}（目前以「${sfInfo.activePlaybackName}」持續發聲）`
                  : !isHost && isSyncedWithHost
                    ? '切換高品質 SoundFont 音色庫（目前已與房主音色同步）'
                    : '切換高品質 SoundFont 音色庫、試聽樂器、調整空間殘響或管理全房同步'
              }
              className={`flex items-center gap-1.5 rounded border px-2.5 py-1 transition-colors duration-150 ${
                sfInfo.status === 'loading'
                  ? 'border-eorzea-aether/60 bg-eorzea-aether/10 text-eorzea-aether'
                  : roomSoundFont?.forceSyncLocked
                    ? 'border-amber-400/60 bg-amber-500/10 text-eorzea-ivory hover:border-amber-300'
                    : 'border-eorzea-border bg-eorzea-bg/60 text-eorzea-ivory hover:border-eorzea-gold'
              }`}
            >
              {sfInfo.status === 'loading' ? (
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-eorzea-aether" />
              ) : roomSoundFont?.forceSyncLocked ? (
                <Lock className="h-3.5 w-3.5 shrink-0 text-amber-300" />
              ) : (
                <FileAudio className="h-3.5 w-3.5 shrink-0 text-eorzea-gold" />
              )}
              <span className="max-w-[155px] truncate text-[11px] font-medium" title={sfInfo.name}>
                {sfInfo.name}
              </span>
              {!isHost && isSyncedWithHost && !roomSoundFont?.forceSyncLocked && (
                <span
                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400"
                  title="已與房主音色同步"
                />
              )}
              {sfInfo.status === 'loading' && sfInfo.progress && (
                <span className="tabular-nums text-[10px] font-semibold">
                  {sfInfo.progress.percent}%
                </span>
              )}
              <ChevronDown className="h-3 w-3 shrink-0 text-eorzea-muted" />
            </button>

            {isHost ? (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={!canHostQuickSync || sfInfo.status === 'loading'}
                  onClick={() => {
                    void handleForceSyncAll().catch((err) => {
                      showSyncToast(err instanceof Error ? err.message : '強制同步失敗');
                    });
                  }}
                  title={
                    canHostQuickSync
                      ? '立即強制全房同步房主目前的音色庫與殘響強度'
                      : '目前使用個人本機自訂音色或備援音色，無法跨裝置同步'
                  }
                  className={`flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-semibold transition-colors duration-150 ${
                    headerForcePushed
                      ? 'border-emerald-500/50 bg-emerald-500/20 text-emerald-300'
                      : !canHostQuickSync || sfInfo.status === 'loading'
                        ? 'cursor-not-allowed border-eorzea-border bg-eorzea-bg/40 text-eorzea-muted opacity-50'
                        : 'border-eorzea-gold/60 bg-eorzea-gold/15 text-eorzea-goldBright hover:bg-eorzea-gold/25'
                  }`}
                >
                  {headerForcePushed ? (
                    <Check className="h-3 w-3 shrink-0" />
                  ) : (
                    <Radio className="h-3 w-3 shrink-0" />
                  )}
                  <span className="hidden sm:inline">
                    {headerForcePushed ? '已推送' : '全房同步'}
                  </span>
                </button>

                {roomSoundFont?.forceSyncLocked && (
                  <button
                    type="button"
                    onClick={() => setSfModalOpen(true)}
                    title="已開啟「強制跟隨房主音色」模式，點擊管理或關閉"
                    className="flex items-center gap-1 rounded border border-amber-400/60 bg-amber-500/15 px-2 py-1 text-[11px] font-semibold text-amber-200 transition-colors hover:bg-amber-500/25"
                  >
                    <Lock className="h-3 w-3 shrink-0 text-amber-300" />
                    <span className="hidden md:inline">強制跟隨中</span>
                  </button>
                )}
              </div>
            ) : roomSoundFont?.forceSyncLocked ? (
              hostHasSyncableSf && !isSyncedWithHost ? (
                <button
                  type="button"
                  disabled={syncingToHost || sfInfo.status === 'loading'}
                  onClick={() => void handleSyncToHost().catch(() => undefined)}
                  title={`房主已開啟強制跟隨：${roomSoundFont.soundfontName}（殘響 ${Math.round(roomSoundFont.reverbLevel * 100)}%），點擊立即重新同步`}
                  className="flex items-center gap-1 rounded border border-amber-400/70 bg-amber-500/20 px-2 py-1 text-[11px] font-semibold text-amber-200 transition-colors hover:bg-amber-500/30 disabled:opacity-50"
                >
                  {syncingToHost || sfInfo.status === 'loading' ? (
                    <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3 w-3 shrink-0" />
                  )}
                  <span>重新同步</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setSfModalOpen(true)}
                  title={`房主已開啟強制跟隨模式：${roomSoundFont.soundfontName ?? ''}（殘響 ${Math.round(roomSoundFont.reverbLevel * 100)}%）`}
                  className="flex items-center gap-1 rounded border border-amber-400/60 bg-amber-500/15 px-2 py-1 text-[11px] font-semibold text-amber-200 transition-colors hover:bg-amber-500/25"
                >
                  <Lock className="h-3 w-3 shrink-0 text-amber-300" />
                  <span className="hidden sm:inline">跟隨房主</span>
                </button>
              )
            ) : hostHasSyncableSf && !isSyncedWithHost ? (
              <button
                type="button"
                disabled={syncingToHost || sfInfo.status === 'loading'}
                onClick={() => void handleSyncToHost().catch(() => undefined)}
                title={`一鍵同步房主音色：${roomSoundFont?.soundfontName ?? ''}（殘響 ${Math.round((roomSoundFont?.reverbLevel ?? 1) * 100)}%）`}
                className="flex items-center gap-1 rounded border border-eorzea-aether/60 bg-eorzea-aether/15 px-2 py-1 text-[11px] font-semibold text-eorzea-aether transition-colors hover:bg-eorzea-aether/25 disabled:opacity-50"
              >
                {syncingToHost || sfInfo.status === 'loading' ? (
                  <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                ) : (
                  <RefreshCw className="h-3 w-3 shrink-0" />
                )}
                <span>同步房主</span>
              </button>
            ) : null}
          </div>

          {/* Local Ensemble Recording */}
          <div className="flex items-center gap-1 rounded border border-eorzea-border bg-eorzea-bg/60 px-1.5 py-0.5">
            <select
              aria-label="錄音格式"
              disabled={recording}
              value={recordingFormat}
              onChange={(e) => setRecordingFormat(e.target.value as RecordingFormat)}
              className="bg-transparent px-1 py-0.5 text-[11px] text-eorzea-muted focus:outline-none disabled:opacity-50"
            >
              <option value="wav" className="bg-eorzea-surface">
                WAV
              </option>
              <option value="webm" className="bg-eorzea-surface">
                WebM
              </option>
            </select>
            <button
              type="button"
              onClick={() => void handleToggleRecording()}
              className={`flex items-center gap-1 rounded px-2 py-0.5 font-medium transition-colors duration-150 ${
                recording
                  ? 'bg-red-500/25 text-red-300 ring-1 ring-red-500/60'
                  : 'text-eorzea-ivory hover:bg-eorzea-elevated'
              }`}
            >
              {recording ? (
                <>
                  <Square className="h-3 w-3 fill-current" />
                  <span className="tabular-nums">{formatDuration(recordingMs)}</span>
                </>
              ) : (
                <>
                  <Circle className="h-3 w-3 fill-red-400 text-red-400" />
                  錄音
                </>
              )}
            </button>
          </div>

          {/* Master Volume */}
          <div
            className="hidden items-center gap-1.5 sm:flex"
            title={`主音量 ${masterVolume}%`}
          >
            <Volume2 className="h-3.5 w-3.5 text-eorzea-muted" />
            <input
              type="range"
              aria-label="主音量"
              min={0}
              max={MAX_MASTER_VOLUME_PERCENT}
              value={masterVolume}
              onChange={(e) => {
                const v = Number(e.target.value);
                setMasterVolume(v);
                audioEngine.setMasterVolume(v / 100);
              }}
              className="w-20"
            />
            <span
              className={`w-9 text-right tabular-nums text-[11px] ${
                masterVolume > 100 ? 'font-medium text-eorzea-gold' : 'text-eorzea-muted'
              }`}
            >
              {masterVolume}%
            </span>
          </div>

          <button
            type="button"
            onClick={handleLeaveRoom}
            className="flex items-center gap-1 rounded border border-eorzea-border px-2.5 py-1 text-eorzea-muted transition-colors duration-150 hover:border-red-500/50 hover:text-red-300"
          >
            <LogOut className="h-3.5 w-3.5" />
            離開
          </button>
        </div>
      </header>

      {/* Live Disconnect / Server Restarting Alert Banner */}
      {!roomClosedNotice && (
        <ConnectionBanner
          connectionState={connState}
          context="room"
          onReconnectNow={() => wsRef.current?.reconnectNow()}
          onLeaveRoom={handleLeaveRoom}
        />
      )}

      {/* Ensemble Sync Command Bar (Ready Check / Count-in / Shared Metronome) */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-eorzea-border/70 bg-eorzea-bg/90 px-4 py-1.5 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              void unlockAudio();
              wsRef.current?.send({ type: 'ensemble:ready_check_start' });
            }}
            className="flex items-center gap-1.5 rounded border border-eorzea-gold/50 bg-eorzea-gold/10 px-2.5 py-1 font-medium text-eorzea-goldBright transition-colors duration-150 hover:bg-eorzea-gold/20"
          >
            <CheckSquare className="h-3.5 w-3.5" />
            準備確認
          </button>

          <button
            type="button"
            onClick={() => {
              void unlockAudio();
              wsRef.current?.send({
                type: 'ensemble:count_in_start',
                bpm: metronome.bpm,
                beats: metronome.beatsPerBar,
              });
            }}
            className="flex items-center gap-1.5 rounded border border-eorzea-aether/50 bg-eorzea-aether/10 px-2.5 py-1 font-medium text-eorzea-aether transition-colors duration-150 hover:bg-eorzea-aether/20"
          >
            <Play className="h-3.5 w-3.5" />
            倒數預備拍 ({metronome.beatsPerBar} 拍)
          </button>
        </div>

        {/* Shared Metronome Controls */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              void unlockAudio();
              wsRef.current?.send({ type: 'metronome:update', enabled: !metronome.enabled });
            }}
            className={`flex items-center gap-1.5 rounded border px-2.5 py-1 font-medium transition-colors duration-150 ${
              metronome.enabled
                ? 'border-eorzea-gold bg-eorzea-gold text-eorzea-bg'
                : 'border-eorzea-border bg-eorzea-surface text-eorzea-ivory hover:border-eorzea-goldDim'
            }`}
          >
            <Timer className="h-3.5 w-3.5" />
            共用節拍器：{metronome.enabled ? '開啟' : '關閉'}
          </button>

          <div className="flex items-center gap-1 rounded border border-eorzea-border bg-eorzea-surface px-2 py-0.5">
            <span className="text-[11px] text-eorzea-muted">BPM</span>
            <input
              type="number"
              aria-label="節拍器 BPM"
              min={40}
              max={240}
              value={metronome.bpm}
              onChange={(e) => {
                const bpm = Math.max(40, Math.min(240, Number(e.target.value) || 120));
                setMetronome((prev) => ({ ...prev, bpm }));
                wsRef.current?.send({ type: 'metronome:update', bpm });
              }}
              className="w-12 bg-transparent text-center tabular-nums font-semibold text-eorzea-ivory focus:outline-none"
            />
          </div>

          <select
            aria-label="拍號"
            value={metronome.beatsPerBar}
            onChange={(e) => {
              const beatsPerBar = Number(e.target.value);
              wsRef.current?.send({ type: 'metronome:update', beatsPerBar });
            }}
            className="rounded border border-eorzea-border bg-eorzea-surface px-2 py-1 text-xs tabular-nums text-eorzea-ivory focus:border-eorzea-gold focus:outline-none"
          >
            <option value={3}>3/4 拍</option>
            <option value={4}>4/4 拍</option>
            <option value={6}>6/8 拍</option>
          </select>
        </div>
      </div>

      {/* Main 3-Column Workspace */}
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row lg:overflow-hidden">
        {/* Left Sidebar: Instruments & Input/Velocity Controls */}
        <m.div
          initial={false}
          animate={
            isDesktop
              ? {
                  width: isFocusCollapsed ? 0 : 'auto',
                  opacity: isFocusCollapsed ? 0 : 1,
                }
              : {
                  height: isFocusCollapsed ? 0 : 'auto',
                  opacity: isFocusCollapsed ? 0 : 1,
                }
          }
          transition={isFocusCollapsed ? COLLAPSE_EXIT : COLLAPSE_ENTER}
          aria-hidden={isFocusCollapsed}
          className={`flex min-h-0 shrink-0 overflow-hidden ${
            isFocusCollapsed ? 'pointer-events-none' : ''
          }`}
        >
          <aside className="flex w-full shrink-0 flex-col border-b border-eorzea-border bg-eorzea-surface/75 lg:h-full lg:w-72 lg:overflow-y-auto lg:border-r lg:border-b-0 xl:w-80">
            <InstrumentPicker
              selected={instrument}
              disabled={isListener}
              onSelect={handleSelectInstrument}
            />
            <InputControls
              midiSupported={midiSupported}
              midiGranted={midiGranted}
              midiDevices={midiDevices}
              selectedMidiDevice={selectedMidiDevice}
              midiChannelFilter={midiChannelFilter}
              lastMidiVelocity={lastMidiVelocity}
              velocityConfig={velocityConfig}
              ffxivRangeMode={ffxivRangeMode}
              keybindings={keybindings}
              baseOctave={baseOctave}
              transpose={transpose}
              sustainRelease={sustainRelease}
              sustainActive={sustainActive}
              onSelectMidiDevice={setSelectedMidiDevice}
              onSelectMidiChannel={setMidiChannelFilter}
              onChangeVelocity={(patch) => setVelocityConfig((prev) => ({ ...prev, ...patch }))}
              onToggleFfxivRange={setFfxivRangeMode}
              onChangeSustainRelease={handleChangeSustainRelease}
              onChangeKeyboardLayout={handleChangeKeyboardLayout}
              onOpenKeybindingModal={() => setKeybindingModalOpen(true)}
              onChangeOctave={setBaseOctave}
              onChangeTranspose={setTranspose}
              onPanic={handlePanic}
            />
          </aside>
        </m.div>

        {/* Center Stage / Score Follow-Along Workspace */}
        <main
          className={`order-first relative flex min-w-0 flex-1 flex-col overflow-hidden lg:order-none ${
            centerTab === 'score' ? 'min-h-[540px] lg:min-h-0' : 'min-h-[280px] lg:min-h-0'
          }`}
        >
          {/* Center Workspace Mode Switcher */}
          <div className="flex items-center justify-between border-b border-eorzea-border bg-eorzea-surface/95 px-3 text-xs">
            <div className="flex items-center">
              <button
                type="button"
                onClick={() => {
                  setCenterTab('stage');
                  setFocusMode(false);
                }}
                className={`relative flex items-center gap-1.5 px-3 py-2 font-semibold transition-colors duration-150 ${
                  centerTab === 'stage'
                    ? 'text-eorzea-goldBright'
                    : 'text-eorzea-muted hover:text-eorzea-ivory'
                }`}
              >
                <Sparkles className="h-3.5 w-3.5" />
                演奏舞台
                {centerTab === 'stage' && <TabIndicator layoutId="room-center-tab" />}
              </button>
              <button
                type="button"
                onClick={() => setCenterTab('score')}
                className={`relative flex items-center gap-1.5 px-3 py-2 font-semibold transition-colors duration-150 ${
                  centerTab === 'score'
                    ? 'text-eorzea-goldBright'
                    : 'text-eorzea-muted hover:text-eorzea-ivory'
                }`}
              >
                <FileMusic className="h-3.5 w-3.5" />
                樂譜跟彈
                {scoreState.queue.length > 0 && (
                  <span className="text-[11px] tabular-nums opacity-75">
                    ({scoreState.queue.length})
                  </span>
                )}
                {centerTab === 'score' && <TabIndicator layoutId="room-center-tab" />}
              </button>
            </div>

            {centerTab === 'score' && countInDisplay && (
              <span className="font-display text-sm font-bold text-eorzea-goldBright">
                預備拍：{countInDisplay}
              </span>
            )}
          </div>

          <AnimatePresence mode="wait" initial={false}>
            {centerTab === 'stage' ? (
              <m.div
                key="center-stage"
                variants={tabPanelVariants}
                initial="hidden"
                animate="visible"
                exit="exit"
                className="flex min-h-0 flex-1 flex-col"
              >
                <StageVisualizer
                  members={members}
                  selfId={selfId}
                  activityLevels={activityLevels}
                  recentNotes={recentNotes}
                  readyCheck={readyCheck}
                  countIn={countIn}
                  countInDisplay={countInDisplay}
                  metronomeBeat={metronomeBeat}
                  metronomeEnabled={metronome.enabled}
                  onRespondReady={(ready) => wsRef.current?.send({ type: 'ensemble:ready_response', ready })}
                />
              </m.div>
            ) : (
              <m.div
                key="center-score"
                variants={tabPanelVariants}
                initial="hidden"
                animate="visible"
                exit="exit"
                className="flex min-h-0 flex-1 flex-col"
              >
                <ScoreWorkspace
                  roomCode={roomCode}
                  selfId={selfId}
                  selfInstrument={instrument}
                  members={members}
                  scoreState={scoreState}
                  activeScore={activeScore}
                  loadingScore={loadingScore}
                  omrStatus={omrStatus}
                  full88={full88}
                  focusMode={focusMode}
                  ffxivRangeMode={ffxivRangeMode}
                  keybindings={keybindings}
                  baseOctave={baseOctave}
                  transpose={transpose}
                  activeNotes={activeNotes}
                  getServerNow={getServerNow}
                  scrollLeftSync={focusMode ? keyboardScrollLeft : undefined}
                  onScrollHorizontal={focusMode ? setKeyboardScrollLeft : undefined}
                  onToggleFocusMode={() => setFocusMode((f) => !f)}
                  onSelectScore={(scoreId) => wsRef.current?.send({ type: 'score:select', scoreId })}
                  onRemoveScore={(scoreId) => wsRef.current?.send({ type: 'score:remove', scoreId })}
                  onToggleAllowAllControl={(allowAllControl) =>
                    wsRef.current?.send({ type: 'score:set_permissions', allowAllControl })
                  }
                  onSelectTracks={(trackIds) => wsRef.current?.send({ type: 'score:select_tracks', trackIds })}
                  onTransport={(command) => wsRef.current?.send({ type: 'score:transport', command })}
                  onReportStepReady={(stepIndex, ready) =>
                    wsRef.current?.send({ type: 'score:step_ready', stepIndex, ready })
                  }
                  onUnlockAudio={unlockAudio}
                  onFollowVisualChange={handleFollowVisualChange}
                  registerNoteInputHandler={registerScoreNoteInput}
                />
              </m.div>
            )}
          </AnimatePresence>

          {/* Count-in overlay also visible over ScoreWorkspace */}
          {centerTab === 'score' && countInDisplay && (
            <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-eorzea-bg/45 backdrop-blur-[2px]">
              <span className="font-display text-7xl font-bold tracking-wider text-eorzea-goldBright drop-shadow-[0_0_24px_rgba(231,203,130,0.65)]">
                {countInDisplay}
              </span>
            </div>
          )}
        </main>

        {/* Right Sidebar: Chat Room & Per-Member Mixer */}
        <m.div
          initial={false}
          animate={
            isDesktop
              ? {
                  width: isFocusCollapsed ? 0 : 'auto',
                  opacity: isFocusCollapsed ? 0 : 1,
                }
              : {
                  height: isFocusCollapsed ? 0 : 'auto',
                  opacity: isFocusCollapsed ? 0 : 1,
                }
          }
          transition={isFocusCollapsed ? COLLAPSE_EXIT : COLLAPSE_ENTER}
          aria-hidden={isFocusCollapsed}
          className={`flex min-h-0 shrink-0 overflow-hidden ${
            isFocusCollapsed ? 'pointer-events-none' : ''
          }`}
        >
          <aside className="flex h-72 w-full shrink-0 flex-col border-t border-eorzea-border bg-eorzea-surface/80 lg:h-full lg:w-80 lg:border-t-0 lg:border-l xl:w-88">
            <div className="grid grid-cols-2 border-b border-eorzea-border text-xs font-semibold">
              <button
                type="button"
                onClick={() => setRightTab('chat')}
                className={`relative flex items-center justify-center gap-1.5 py-2.5 transition-colors duration-150 ${
                  rightTab === 'chat'
                    ? 'text-eorzea-goldBright'
                    : 'text-eorzea-muted hover:text-eorzea-ivory'
                }`}
              >
                <MessageSquare className="h-3.5 w-3.5" />
                合奏聊天室
                <AnimatePresence>
                  {unreadChatCount > 0 && rightTab !== 'chat' && (
                    <m.span
                      key={unreadChatCount}
                      initial={{ scale: 0.5, opacity: 0 }}
                      animate={{ scale: [1.32, 0.94, 1], opacity: 1 }}
                      exit={{ scale: 0.5, opacity: 0 }}
                      transition={SPRING_SNAPPY}
                      className="rounded-full bg-eorzea-gold px-1.5 text-[10px] font-bold tabular-nums leading-4 text-eorzea-bg"
                    >
                      {unreadChatCount > 99 ? '99+' : unreadChatCount}
                    </m.span>
                  )}
                </AnimatePresence>
                {rightTab === 'chat' && <TabIndicator layoutId="room-right-tab" />}
              </button>
              <button
                type="button"
                onClick={() => setRightTab('mixer')}
                className={`relative flex items-center justify-center gap-1.5 py-2.5 transition-colors duration-150 ${
                  rightTab === 'mixer'
                    ? 'text-eorzea-goldBright'
                    : 'text-eorzea-muted hover:text-eorzea-ivory'
                }`}
              >
                <Users className="h-3.5 w-3.5" />
                成員與混音 ({members.length})
                {rightTab === 'mixer' && <TabIndicator layoutId="room-right-tab" />}
              </button>
            </div>

            <AnimatePresence mode="wait" initial={false}>
              {rightTab === 'chat' ? (
                <m.div
                  key="right-chat"
                  variants={tabPanelVariants}
                  initial="hidden"
                  animate="visible"
                  exit="exit"
                  className="flex min-h-0 flex-1 flex-col overflow-hidden"
                >
                  <ChatPanel
                    messages={messages}
                    soundConfig={chatSoundConfig}
                    onChangeSoundConfig={handleChangeChatSoundConfig}
                    onPreviewSound={handlePreviewChatSound}
                    onSend={(text, kind) => wsRef.current?.send({ type: 'chat:send', text, kind })}
                  />
                </m.div>
              ) : (
                <m.div
                  key="right-mixer"
                  variants={tabPanelVariants}
                  initial="hidden"
                  animate="visible"
                  exit="exit"
                  className="flex min-h-0 flex-1 flex-col overflow-hidden"
                >
                  <MemberMixer
                    members={members}
                    selfId={selfId}
                    isRoomLocked={Boolean(settings?.isLocked)}
                    sfInfo={sfInfo}
                    roomSoundFont={roomSoundFont}
                    activityLevels={activityLevels}
                    mixerMap={mixerMap}
                    onChangeMixer={handleChangeMixer}
                    onChangeMyRole={(role: MemberRole) => wsRef.current?.send({ type: 'member:set_role', role })}
                    onKick={(targetId) => wsRef.current?.send({ type: 'host:kick', targetId })}
                    onTransferHost={(targetId) => wsRef.current?.send({ type: 'host:transfer', targetId })}
                    onToggleLock={() =>
                      wsRef.current?.send({
                        type: 'room:update_settings',
                        isLocked: !settings?.isLocked,
                      })
                    }
                  />
                </m.div>
              )}
            </AnimatePresence>
          </aside>
        </m.div>
      </div>

      {/* Bottom Collapsible Virtual Keyboard */}
      <VirtualKeyboard
        activeNotes={activeNotes}
        guideNotes={centerTab === 'score' ? guideNotes : undefined}
        feedbackNotes={centerTab === 'score' ? feedbackNotes : undefined}
        full88={full88}
        onChangeFull88={setFull88}
        scrollLeftSync={focusMode && centerTab === 'score' ? keyboardScrollLeft : undefined}
        onScrollHorizontal={focusMode && centerTab === 'score' ? setKeyboardScrollLeft : undefined}
        ffxivRangeMode={ffxivRangeMode}
        velocityConfig={velocityConfig}
        keybindings={keybindings}
        baseOctave={baseOctave}
        transpose={transpose}
        disabled={isListener}
        onOpenKeybindingModal={() => setKeybindingModalOpen(true)}
        onNoteOn={triggerLocalNoteOn}
        onNoteOff={triggerLocalNoteOff}
      />

      {/* Keybinding Settings & Export/Import Modal */}
      <KeybindingModal
        open={keybindingModalOpen}
        onClose={() => setKeybindingModalOpen(false)}
        config={keybindings}
        onChangeConfig={setKeybindings}
        baseOctave={baseOctave}
        transpose={transpose}
        currentInstrument={instrument}
        onAudioUnlocked={() => setAudioUnlocked(true)}
      />

      {/* High-Quality SoundFont Manager Modal */}
      <SoundFontModal
        open={sfModalOpen}
        onClose={() => setSfModalOpen(false)}
        sfInfo={sfInfo}
        currentInstrument={instrument}
        onAudioUnlocked={() => setAudioUnlocked(true)}
        isHost={isHost}
        roomSoundFont={roomSoundFont}
        syncingToHost={syncingToHost}
        onForceSyncAll={handleForceSyncAll}
        onToggleForceLock={handleToggleForceLock}
        onSyncToHost={handleSyncToHost}
      />

      {/* Blocking Modal when Server Restarted or Room Closed after Reconnect */}
      <AnimatedModal
        open={Boolean(roomClosedNotice)}
        backdropClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
        ariaLabel="房間連線狀態通知"
        panelClassName="w-full max-w-md rounded-lg border border-eorzea-gold/60 bg-eorzea-surface p-6 shadow-2xl"
      >
        {displayRoomClosedNotice && (
          <>
            <div className="flex items-start gap-3">
              <div
                className={`mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-md border ${
                  displayRoomClosedNotice.reason === 'server_restarted'
                    ? 'border-amber-400/50 bg-amber-500/15 text-amber-300'
                    : 'border-red-500/50 bg-red-500/15 text-red-300'
                }`}
              >
                {displayRoomClosedNotice.reason === 'server_restarted' ? (
                  <RefreshCw className="h-5 w-5" />
                ) : (
                  <AlertTriangle className="h-5 w-5" />
                )}
              </div>
              <div className="min-w-0">
                <h2 className="font-display text-lg font-bold text-eorzea-goldBright">
                  {displayRoomClosedNotice.reason === 'server_restarted'
                    ? '伺服器已重新啟動'
                    : displayRoomClosedNotice.reason === 'room_not_found'
                      ? '合奏房間已關閉'
                      : '無法重新加入房間'}
                </h2>
                <p className="mt-1.5 text-sm leading-relaxed text-eorzea-ivory/90">
                  {displayRoomClosedNotice.reason === 'server_restarted'
                    ? `伺服器已完成重新啟動，原本的合奏房間「${settings?.name ?? roomCode}」（#${roomCode}）因重啟已關閉。`
                    : displayRoomClosedNotice.reason === 'room_not_found'
                      ? `已重新連上伺服器，但原本的合奏房間「${settings?.name ?? roomCode}」（#${roomCode}）已不存在或已關閉。`
                      : displayRoomClosedNotice.message}
                </p>
                <p className="mt-2 text-xs leading-relaxed text-eorzea-muted">
                  {displayRoomClosedNotice.reason === 'server_restarted' && isHost
                    ? '你是原房間的房主，可以直接以原本的設定建立新房間（將產生新的房間代碼），或先返回合奏大廳。'
                    : '請返回合奏大廳，等待房主重新開設房間或加入其他合奏房間。'}
                </p>
              </div>
            </div>

            {recreateError && (
              <div className="mt-4 rounded border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                {recreateError}
              </div>
            )}

            <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button
                type="button"
                onClick={handleLeaveRoom}
                className={`flex items-center justify-center gap-1.5 rounded px-4 py-2 text-sm font-semibold transition-colors duration-150 ${
                  displayRoomClosedNotice.reason === 'server_restarted' && isHost
                    ? 'border border-eorzea-border bg-eorzea-bg/60 text-eorzea-ivory hover:border-eorzea-gold/60'
                    : 'bg-eorzea-gold text-eorzea-bg hover:bg-eorzea-goldBright'
                }`}
              >
                <LogOut className="h-4 w-4" />
                返回合奏大廳
              </button>

              {displayRoomClosedNotice.reason === 'server_restarted' && isHost && (
                <button
                  type="button"
                  disabled={recreatingRoom}
                  onClick={() => void handleRecreateRoom()}
                  className="flex items-center justify-center gap-1.5 rounded bg-eorzea-gold px-4 py-2 text-sm font-semibold text-eorzea-bg transition-colors duration-150 hover:bg-eorzea-goldBright disabled:opacity-50"
                >
                  {recreatingRoom ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Plus className="h-4 w-4 stroke-[2.5]" />
                  )}
                  {recreatingRoom ? '建立中...' : '以原設定建立新房間'}
                </button>
              )}
            </div>
          </>
        )}
      </AnimatedModal>

      {/* Non-intrusive Status & SoundFont Sync Toast */}
      <AnimatePresence>
        {syncToast && (
          <m.div
            key={`${syncToast.variant}-${syncToast.message}`}
            role="status"
            variants={toastVariants}
            initial="hidden"
            animate="visible"
            exit="exit"
            className={`fixed right-4 bottom-4 z-40 flex max-w-md items-center gap-2 rounded-lg border px-3.5 py-2.5 text-xs text-eorzea-ivory shadow-xl backdrop-blur-sm ${
              syncToast.variant === 'emerald'
                ? 'border-emerald-500/60 bg-eorzea-surface/95'
                : syncToast.variant === 'amber'
                  ? 'border-amber-500/60 bg-eorzea-surface/95'
                  : 'border-eorzea-gold/60 bg-eorzea-surface/95'
            }`}
          >
            {syncToast.variant === 'emerald' ? (
              <Wifi className="h-4 w-4 shrink-0 text-emerald-400" />
            ) : (
              <Radio
                className={`h-4 w-4 shrink-0 ${
                  syncToast.variant === 'amber' ? 'text-amber-300' : 'text-eorzea-goldBright'
                }`}
              />
            )}
            <span className="leading-snug">{syncToast.message}</span>
            <button
              type="button"
              aria-label="關閉通知"
              onClick={() => setSyncToast(null)}
              className="ml-1 shrink-0 rounded p-0.5 text-eorzea-muted hover:text-eorzea-ivory"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </m.div>
        )}
      </AnimatePresence>
    </div>
  );
}
