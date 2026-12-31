import type { FfxivInstrumentId } from './instruments.js';
import type { SustainReleaseInput, SustainReleaseLevel } from './sustain.js';
import type {
  RoomScoreItem,
  RoomScorePlaybackState,
  RoomScoreState,
  ScoreTransportCommand,
} from './score.js';

export type MemberRole = 'performer' | 'listener';

export type MemberConnectionStatus = 'online' | 'reconnecting';

export type RoomSoundFontSource = 'catalog' | 'server-local' | 'user-custom';

export type MemberSoundFontSource = RoomSoundFontSource | 'fallback';

export interface MemberState {
  id: string;
  nickname: string;
  instrument: FfxivInstrumentId;
  sustainRelease: SustainReleaseLevel;
  soundfontId: string | null;
  soundfontName: string | null;
  soundfontSource: MemberSoundFontSource | null;
  role: MemberRole;
  isHost: boolean;
  color: string;
  pingMs: number;
  connectionStatus?: MemberConnectionStatus;
}

export interface MetronomeState {
  enabled: boolean;
  bpm: number;
  beatsPerBar: number;
  anchorServerTime: number;
}

export interface ReadyCheckState {
  active: boolean;
  initiatedBy: string;
  startedAt: number;
  expiresAt: number;
  responses: Record<string, 'ready' | 'not_ready'>;
}

export interface CountInState {
  active: boolean;
  bpm: number;
  beats: number;
  startAtServerTime: number;
  initiatedBy: string;
}

export interface ChatMessage {
  id: string;
  kind: 'user' | 'system' | 'callout';
  senderId?: string;
  senderName?: string;
  senderColor?: string;
  text: string;
  timestamp: number;
}

export interface RoomSettings {
  name: string;
  isPublic: boolean;
  hasPassword: boolean;
  maxPlayers: number;
  isLocked: boolean;
}

export type RoomSoundFontPushReason = 'manual_push' | 'lock_enabled' | 'host_changed';

export interface RoomSoundFontState {
  soundfontId: string | null;
  soundfontName: string | null;
  source: RoomSoundFontSource | null;
  reverbLevel: number;
  forceSyncLocked: boolean;
  forceSyncSeq: number;
  updatedAt: number;
  hostName: string;
}

export interface RoomSummary {
  code: string;
  name: string;
  isPublic: boolean;
  hasPassword: boolean;
  isLocked: boolean;
  memberCount: number;
  performerCount: number;
  maxPlayers: number;
  instruments: FfxivInstrumentId[];
  createdAt: number;
}

export interface RoomFullState {
  code: string;
  settings: RoomSettings;
  selfId: string;
  resumeToken?: string;
  members: MemberState[];
  metronome: MetronomeState;
  readyCheck: ReadyCheckState | null;
  chatHistory: ChatMessage[];
  score: RoomScoreState;
  soundfont: RoomSoundFontState;
  serverTime: number;
}

// ---------- Client -> Server Messages ----------

export type ClientMessage =
  | {
      type: 'room:join';
      code: string;
      nickname: string;
      password?: string;
      resumeToken?: string;
      instrument?: FfxivInstrumentId;
      sustainRelease?: SustainReleaseInput;
      soundfontId?: string | null;
      soundfontName?: string | null;
      soundfontSource?: MemberSoundFontSource | null;
      role?: MemberRole;
    }
  | { type: 'room:leave' }
  | {
      type: 'room:update_settings';
      name?: string;
      isPublic?: boolean;
      isLocked?: boolean;
      maxPlayers?: number;
    }
  | { type: 'member:set_instrument'; instrument: FfxivInstrumentId }
  | { type: 'member:set_sustain_release'; sustainRelease: SustainReleaseInput }
  | {
      type: 'member:set_soundfont';
      soundfontId: string | null;
      soundfontName: string | null;
      soundfontSource: MemberSoundFontSource | null;
    }
  | { type: 'member:set_role'; role: MemberRole }
  | { type: 'member:set_nickname'; nickname: string }
  | { type: 'host:kick'; targetId: string }
  | { type: 'host:transfer'; targetId: string }
  | { type: 'note:on'; note: number; velocity: number; instrument?: FfxivInstrumentId }
  | { type: 'note:off'; note: number }
  | { type: 'midi:cc'; controller: number; value: number }
  | { type: 'midi:pitch_bend'; value: number } // -1.0 to +1.0
  | { type: 'midi:all_notes_off' }
  | { type: 'chat:send'; text: string; kind?: 'user' | 'callout' }
  | { type: 'ensemble:ready_check_start' }
  | { type: 'ensemble:ready_response'; ready: boolean }
  | { type: 'ensemble:count_in_start'; bpm: number; beats: number }
  | { type: 'metronome:update'; enabled?: boolean; bpm?: number; beatsPerBar?: number }
  | { type: 'score:select'; scoreId: string }
  | { type: 'score:remove'; scoreId: string }
  | { type: 'score:set_permissions'; allowAllControl: boolean }
  | { type: 'score:select_tracks'; trackIds: string[] }
  | { type: 'score:transport'; command: ScoreTransportCommand }
  | { type: 'score:step_ready'; stepIndex: number; ready: boolean }
  | {
      type: 'soundfont:report_host';
      soundfontId: string | null;
      soundfontName: string | null;
      source: RoomSoundFontSource | null;
      reverbLevel: number;
    }
  | {
      type: 'soundfont:force_sync';
      soundfontId?: string;
      soundfontName?: string;
      source?: 'catalog' | 'server-local';
      reverbLevel?: number;
    }
  | {
      type: 'soundfont:set_force_lock';
      locked: boolean;
      soundfontId?: string;
      soundfontName?: string;
      source?: 'catalog' | 'server-local';
      reverbLevel?: number;
    }
  | { type: 'sync:ping'; clientTime: number };

// ---------- Server -> Client Messages ----------

export type ServerMessage =
  | { type: 'room:state'; state: RoomFullState }
  | { type: 'room:settings_updated'; settings: RoomSettings }
  | { type: 'room:error'; code: string; message: string }
  | { type: 'room:kicked'; reason: string }
  | { type: 'member:joined'; member: MemberState }
  | { type: 'member:left'; memberId: string; newHostId?: string }
  | { type: 'member:updated'; member: MemberState }
  | { type: 'member:pings'; pings: Record<string, number> }
  | {
      type: 'note:on';
      senderId: string;
      note: number;
      velocity: number;
      instrument: FfxivInstrumentId;
    }
  | { type: 'note:off'; senderId: string; note: number }
  | { type: 'midi:cc'; senderId: string; controller: number; value: number }
  | { type: 'midi:pitch_bend'; senderId: string; value: number }
  | { type: 'midi:all_notes_off'; senderId: string }
  | { type: 'chat:message'; message: ChatMessage }
  | { type: 'ensemble:ready_check'; readyCheck: ReadyCheckState | null }
  | { type: 'ensemble:count_in'; countIn: CountInState }
  | { type: 'metronome:state'; metronome: MetronomeState }
  | { type: 'score:state'; score: RoomScoreState }
  | { type: 'score:item_updated'; item: RoomScoreItem }
  | { type: 'score:playback_updated'; playback: RoomScorePlaybackState }
  | { type: 'score:tracks_updated'; trackAssignments: Record<string, string[]> }
  | { type: 'soundfont:state'; soundfont: RoomSoundFontState }
  | {
      type: 'soundfont:force_push';
      soundfont: RoomSoundFontState;
      triggeredBy: string;
      reason: RoomSoundFontPushReason;
    }
  | { type: 'sync:pong'; clientTime: number; serverTime: number }
  | { type: 'server:hello'; serverInstanceId: string; serverTime: number }
  | {
      type: 'server:shutdown';
      reason: 'restarting' | 'shutdown';
      message: string;
    };

export const ENSEMBLE_CALLOUTS = [
  '準備好了！',
  '再來一次♪',
  '請給拍子',
  '稍等一下，我換個樂器',
  '演奏超棒！辛苦了♪',
] as const;
