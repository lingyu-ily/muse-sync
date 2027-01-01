import crypto from 'node:crypto';
import {
  buildScoreSteps,
  computeRoomWaitState,
  computeSyncedScorePositionMs,
  createDefaultPlaybackState,
  getInstrument,
  getLoopBoundsMs,
  isValidInstrumentId,
  isValidSustainRelease,
  normalizeSustainRelease,
  type ChatMessage,
  type CountInState,
  type FfxivInstrumentId,
  type JianpuMetadataSummary,
  type MemberRole,
  type MemberSoundFontSource,
  type MemberState,
  type MetronomeState,
  type ParsedScore,
  type ReadyCheckState,
  type RoomFullState,
  type RoomScoreItem,
  type RoomScorePlaybackState,
  type RoomScoreState,
  type RoomSettings,
  type RoomSoundFontSource,
  type RoomSoundFontState,
  type RoomSummary,
  type ScoreTransportCommand,
  type SustainReleaseInput,
  type SustainReleaseLevel,
} from '@muse-sync/shared';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MEMBER_COLORS = [
  '#E5C77B', // Eorzean Gold
  '#67E8F9', // Aether Cyan
  '#F472B6', // Rose Blossom
  '#A78BFA', // Crystal Violet
  '#34D399', // Gridania Emerald
  '#FB923C', // Ul'dah Amber
  '#60A5FA', // Limsa Azure
  '#F87171', // Crimson Bard
  '#FACC15', // Sunbeam
  '#2DD4BF', // Teal
  '#C084FC', // Amethyst
  '#4ADE80', // Spring
];

const MAX_CHAT_HISTORY = 100;
const MAX_SCORES_PER_ROOM = 12;
const READY_CHECK_DURATION_MS = 20_000;
const EMPTY_ROOM_TTL_MS = 60_000;
export const DEFAULT_DISCONNECT_GRACE_MS = 180_000;

export interface MemberGraceExpiredEvent {
  code: string;
  memberId: string;
  member: MemberState;
  newHost?: MemberState;
  soundfontState?: RoomSoundFontState;
  systemMessage: ChatMessage;
  scoreState: RoomScoreState | null;
  roomEmpty: boolean;
}

export interface CreateRoomInput {
  name: string;
  isPublic?: boolean;
  password?: string;
  maxPlayers?: number;
}

export interface JoinRoomInput {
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

interface InternalRoom {
  code: string;
  settings: RoomSettings;
  passwordSalt: string | null;
  passwordHash: string | null;
  members: Map<string, MemberState>;
  memberResumeTokens: Map<string, string>;
  resumeTokenToMemberId: Map<string, string>;
  graceTimers: Map<string, ReturnType<typeof setTimeout>>;
  metronome: MetronomeState;
  readyCheck: ReadyCheckState | null;
  readyCheckTimer: ReturnType<typeof setTimeout> | null;
  chatHistory: ChatMessage[];
  scoreQueue: RoomScoreItem[];
  scoreData: Map<string, ParsedScore>;
  scoreJianpuText: Map<string, string>;
  scorePlayback: RoomScorePlaybackState;
  scoreTrackAssignments: Map<string, string[]>;
  soundfont: RoomSoundFontState;
  createdAt: number;
  emptySince: number | null;
  nextColorIndex: number;
}

export interface RoomManagerOptions {
  maxRooms?: number;
  defaultMaxPlayers?: number;
  disconnectGraceMs?: number;
  onReadyCheckExpired?: (code: string, readyCheck: ReadyCheckState | null, sysMsg: ChatMessage) => void;
  onMemberGraceExpired?: (event: MemberGraceExpiredEvent) => void;
  onScoreRemoved?: (code: string, scoreId: string) => void;
  onRoomRemoved?: (code: string) => void;
}

function hashPassword(password: string, salt?: string): { salt: string; hash: string } {
  const actualSalt = salt ?? crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, actualSalt, 32).toString('hex');
  return { salt: actualSalt, hash };
}

function verifyPassword(password: string, salt: string, expectedHash: string): boolean {
  const { hash } = hashPassword(password, salt);
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(expectedHash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function sanitizeNickname(raw: string): string {
  const trimmed = raw.trim().replace(/\s+/g, ' ').slice(0, 24);
  return trimmed.length > 0 ? trimmed : '冒險者';
}

function sanitizeRoomName(raw: string): string {
  const trimmed = raw.trim().replace(/\s+/g, ' ').slice(0, 40);
  return trimmed.length > 0 ? trimmed : '艾奧傑亞合奏室';
}

function createDefaultRoomSoundFontState(hostName = '', forceSyncSeq = 0): RoomSoundFontState {
  return {
    soundfontId: null,
    soundfontName: null,
    source: null,
    reverbLevel: 1.0,
    forceSyncLocked: false,
    forceSyncSeq,
    updatedAt: Date.now(),
    hostName,
  };
}

function clampReverbLevel(raw: unknown, fallback: number): number {
  const num = typeof raw === 'number' && Number.isFinite(raw) ? raw : fallback;
  return Math.max(0, Math.min(2.0, Math.round(num * 100) / 100));
}

function sanitizeSoundFontId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().slice(0, 128);
  return trimmed.length > 0 ? trimmed : null;
}

function sanitizeSoundFontName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/\s+/g, ' ').slice(0, 80);
  return trimmed.length > 0 ? trimmed : null;
}

const DEFAULT_FALLBACK_SOUNDFONT_NAME = '內建 Web Audio 備援合成器';

function sanitizeSoundFontSource(raw: unknown): RoomSoundFontSource | null {
  if (raw === 'catalog' || raw === 'server-local' || raw === 'user-custom') return raw;
  return null;
}

function sanitizeMemberSoundFontSource(raw: unknown): MemberSoundFontSource | null {
  if (raw === 'catalog' || raw === 'server-local' || raw === 'user-custom' || raw === 'fallback') {
    return raw;
  }
  return null;
}

function normalizeMemberSoundFont(input?: {
  soundfontId?: string | null;
  soundfontName?: string | null;
  soundfontSource?: MemberSoundFontSource | null;
}): {
  soundfontId: string | null;
  soundfontName: string | null;
  soundfontSource: MemberSoundFontSource | null;
} {
  if (!input) {
    return { soundfontId: null, soundfontName: null, soundfontSource: null };
  }
  const source = sanitizeMemberSoundFontSource(input.soundfontSource);
  if (!source) {
    return { soundfontId: null, soundfontName: null, soundfontSource: null };
  }
  if (source === 'fallback') {
    return {
      soundfontId: null,
      soundfontName: sanitizeSoundFontName(input.soundfontName) ?? DEFAULT_FALLBACK_SOUNDFONT_NAME,
      soundfontSource: 'fallback',
    };
  }
  const id = sanitizeSoundFontId(input.soundfontId);
  const name = sanitizeSoundFontName(input.soundfontName);
  if (!id && !name) {
    return { soundfontId: null, soundfontName: null, soundfontSource: null };
  }
  return {
    soundfontId: id,
    soundfontName: name ?? id,
    soundfontSource: source,
  };
}

function isSyncableSoundFontSource(
  source: RoomSoundFontSource | null
): source is 'catalog' | 'server-local' {
  return source === 'catalog' || source === 'server-local';
}

export class RoomManager {
  private readonly rooms = new Map<string, InternalRoom>();
  private readonly maxRooms: number;
  private readonly defaultMaxPlayers: number;
  private readonly disconnectGraceMs: number;
  private readonly onReadyCheckExpired?: RoomManagerOptions['onReadyCheckExpired'];
  private onMemberGraceExpired?: RoomManagerOptions['onMemberGraceExpired'];
  private readonly onScoreRemoved?: RoomManagerOptions['onScoreRemoved'];
  private readonly onRoomRemoved?: RoomManagerOptions['onRoomRemoved'];
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: RoomManagerOptions = {}) {
    this.maxRooms = Math.max(1, options.maxRooms ?? 100);
    this.defaultMaxPlayers = Math.max(2, Math.min(16, options.defaultMaxPlayers ?? 8));
    this.disconnectGraceMs = Math.max(0, options.disconnectGraceMs ?? DEFAULT_DISCONNECT_GRACE_MS);
    this.onReadyCheckExpired = options.onReadyCheckExpired;
    this.onMemberGraceExpired = options.onMemberGraceExpired;
    this.onScoreRemoved = options.onScoreRemoved;
    this.onRoomRemoved = options.onRoomRemoved;
  }

  setOnMemberGraceExpired(callback?: (event: MemberGraceExpiredEvent) => void): void {
    this.onMemberGraceExpired = callback;
  }

  private clearRoomTimers(room: InternalRoom): void {
    if (room.readyCheckTimer) {
      clearTimeout(room.readyCheckTimer);
      room.readyCheckTimer = null;
    }
    for (const timer of room.graceTimers.values()) {
      clearTimeout(timer);
    }
    room.graceTimers.clear();
  }

  private clearMemberSessionArtifacts(room: InternalRoom, memberId: string): void {
    const graceTimer = room.graceTimers.get(memberId);
    if (graceTimer) {
      clearTimeout(graceTimer);
      room.graceTimers.delete(memberId);
    }
    const token = room.memberResumeTokens.get(memberId);
    if (token) {
      room.memberResumeTokens.delete(memberId);
      room.resumeTokenToMemberId.delete(token);
    }
  }

  startCleanupLoop(): void {
    if (this.cleanupTimer) return;
    this.cleanupTimer = setInterval(() => {
      this.cleanupEmptyRooms();
    }, 15_000);
    this.cleanupTimer.unref();
  }

  stopCleanupLoop(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    for (const room of this.rooms.values()) {
      this.clearRoomTimers(room);
    }
  }

  cleanupEmptyRooms(now = Date.now()): number {
    let removed = 0;
    for (const [code, room] of this.rooms.entries()) {
      if (room.members.size === 0 && room.emptySince !== null && now - room.emptySince >= EMPTY_ROOM_TTL_MS) {
        this.clearRoomTimers(room);
        this.rooms.delete(code);
        this.onRoomRemoved?.(code);
        removed++;
      }
    }
    return removed;
  }

  private generateCode(): string {
    for (let attempt = 0; attempt < 50; attempt++) {
      let code = '';
      const bytes = crypto.randomBytes(6);
      for (let i = 0; i < 6; i++) {
        code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
      }
      if (!this.rooms.has(code)) return code;
    }
    return crypto.randomBytes(4).toString('hex').toUpperCase();
  }

  private makeSystemMessage(text: string): ChatMessage {
    return {
      id: crypto.randomUUID(),
      kind: 'system',
      text,
      timestamp: Date.now(),
    };
  }

  private pushChat(room: InternalRoom, message: ChatMessage): void {
    room.chatHistory.push(message);
    if (room.chatHistory.length > MAX_CHAT_HISTORY) {
      room.chatHistory.splice(0, room.chatHistory.length - MAX_CHAT_HISTORY);
    }
  }

  getStats(): { roomCount: number; memberCount: number } {
    let memberCount = 0;
    for (const room of this.rooms.values()) {
      memberCount += room.members.size;
    }
    return { roomCount: this.rooms.size, memberCount };
  }

  createRoom(input: CreateRoomInput): { ok: true; room: RoomSummary } | { ok: false; code: string; message: string } {
    this.cleanupEmptyRooms();
    if (this.rooms.size >= this.maxRooms) {
      return { ok: false, code: 'MAX_ROOMS_REACHED', message: '伺服器房間數已達上限，請稍後再試。' };
    }

    const code = this.generateCode();
    const trimmedPassword = input.password?.trim() ?? '';
    const hasPassword = trimmedPassword.length > 0;
    const hashed = hasPassword ? hashPassword(trimmedPassword) : null;
    const maxPlayers = Math.max(2, Math.min(16, Math.round(input.maxPlayers ?? this.defaultMaxPlayers)));

    const room: InternalRoom = {
      code,
      settings: {
        name: sanitizeRoomName(input.name),
        isPublic: input.isPublic ?? true,
        hasPassword,
        maxPlayers,
        isLocked: false,
      },
      passwordSalt: hashed?.salt ?? null,
      passwordHash: hashed?.hash ?? null,
      members: new Map(),
      memberResumeTokens: new Map(),
      resumeTokenToMemberId: new Map(),
      graceTimers: new Map(),
      metronome: {
        enabled: false,
        bpm: 120,
        beatsPerBar: 4,
        anchorServerTime: Date.now(),
      },
      readyCheck: null,
      readyCheckTimer: null,
      chatHistory: [],
      scoreQueue: [],
      scoreData: new Map(),
      scoreJianpuText: new Map(),
      scorePlayback: createDefaultPlaybackState(),
      scoreTrackAssignments: new Map(),
      soundfont: createDefaultRoomSoundFontState(),
      createdAt: Date.now(),
      emptySince: Date.now(),
      nextColorIndex: 0,
    };

    this.rooms.set(code, room);
    return { ok: true, room: this.toSummary(room) };
  }

  listPublicRooms(): RoomSummary[] {
    this.cleanupEmptyRooms();
    const list: RoomSummary[] = [];
    for (const room of this.rooms.values()) {
      if (room.settings.isPublic && room.members.size > 0) {
        list.push(this.toSummary(room));
      }
    }
    return list.sort((a, b) => b.memberCount - a.memberCount || b.createdAt - a.createdAt);
  }

  getRoomSummary(codeRaw: string): RoomSummary | null {
    const code = codeRaw.trim().toUpperCase();
    const room = this.rooms.get(code);
    return room ? this.toSummary(room) : null;
  }

  joinRoom(
    memberId: string,
    input: JoinRoomInput
  ):
    | {
        ok: true;
        resumed: boolean;
        memberId: string;
        state: RoomFullState;
        member: MemberState;
        systemMessage?: ChatMessage;
      }
    | { ok: false; code: string; message: string } {
    const code = input.code.trim().toUpperCase();
    const room = this.rooms.get(code);
    if (!room) {
      return { ok: false, code: 'ROOM_NOT_FOUND', message: '找不到此房間，請確認房間代碼是否正確。' };
    }

    // Attempt seamless seat resumption when a valid resumeToken targets a member currently in grace period.
    // Bypasses lock, capacity, and password checks because the seat was already admitted.
    // Deliberately refuses to hijack an actively 'online' seat (e.g. duplicated browser tab).
    const trimmedResumeToken = typeof input.resumeToken === 'string' ? input.resumeToken.trim() : '';
    if (trimmedResumeToken) {
      const existingMemberId = room.resumeTokenToMemberId.get(trimmedResumeToken);
      const existingMember = existingMemberId ? room.members.get(existingMemberId) : undefined;
      if (existingMemberId && existingMember && existingMember.connectionStatus === 'reconnecting') {
        const graceTimer = room.graceTimers.get(existingMemberId);
        if (graceTimer) {
          clearTimeout(graceTimer);
          room.graceTimers.delete(existingMemberId);
        }

        existingMember.connectionStatus = 'online';
        if (input.instrument && isValidInstrumentId(input.instrument)) {
          existingMember.instrument = input.instrument;
        }
        if (input.sustainRelease !== undefined && isValidSustainRelease(input.sustainRelease)) {
          existingMember.sustainRelease = normalizeSustainRelease(input.sustainRelease);
        }
        if (input.soundfontSource !== undefined) {
          const sf = normalizeMemberSoundFont(input);
          existingMember.soundfontId = sf.soundfontId;
          existingMember.soundfontName = sf.soundfontName;
          existingMember.soundfontSource = sf.soundfontSource;
        }
        if (input.nickname && input.nickname.trim().length > 0) {
          existingMember.nickname = sanitizeNickname(input.nickname);
          if (existingMember.isHost) {
            room.soundfont.hostName = existingMember.nickname;
          }
        }
        room.emptySince = null;

        return {
          ok: true,
          resumed: true,
          memberId: existingMemberId,
          state: this.toFullState(room, existingMemberId),
          member: { ...existingMember },
        };
      }
    }

    if (room.settings.isLocked) {
      return { ok: false, code: 'ROOM_LOCKED', message: '此房間已被房主鎖定，目前無法加入。' };
    }

    if (room.members.size >= room.settings.maxPlayers) {
      return { ok: false, code: 'ROOM_FULL', message: '房間人數已滿。' };
    }

    if (room.settings.hasPassword && room.passwordSalt && room.passwordHash) {
      const provided = input.password?.trim() ?? '';
      if (!provided || !verifyPassword(provided, room.passwordSalt, room.passwordHash)) {
        return { ok: false, code: 'INVALID_PASSWORD', message: '房間密碼錯誤，請重新輸入。' };
      }
    }

    const isHost = room.members.size === 0;
    const instrument: FfxivInstrumentId =
      input.instrument && isValidInstrumentId(input.instrument) ? input.instrument : 'harp';
    const sustainRelease: SustainReleaseLevel = normalizeSustainRelease(input.sustainRelease);
    const soundfont = normalizeMemberSoundFont(input);
    const role: MemberRole = input.role === 'listener' ? 'listener' : 'performer';
    const color = MEMBER_COLORS[room.nextColorIndex % MEMBER_COLORS.length];
    room.nextColorIndex++;

    const member: MemberState = {
      id: memberId,
      nickname: sanitizeNickname(input.nickname),
      instrument,
      sustainRelease,
      soundfontId: soundfont.soundfontId,
      soundfontName: soundfont.soundfontName,
      soundfontSource: soundfont.soundfontSource,
      role,
      isHost,
      color,
      pingMs: 0,
      connectionStatus: 'online',
    };

    const resumeToken = crypto.randomBytes(24).toString('base64url');
    room.members.set(memberId, member);
    room.memberResumeTokens.set(memberId, resumeToken);
    room.resumeTokenToMemberId.set(resumeToken, memberId);
    room.emptySince = null;
    if (isHost) {
      room.soundfont.hostName = member.nickname;
    }

    const inst = getInstrument(instrument);
    const sysMsg = this.makeSystemMessage(
      `${member.nickname} 加入了房間（${role === 'listener' ? '聽眾' : inst.nameZh}）`
    );
    this.pushChat(room, sysMsg);

    return {
      ok: true,
      resumed: false,
      memberId,
      state: this.toFullState(room, memberId),
      member: { ...member },
      systemMessage: sysMsg,
    };
  }

  markMemberDisconnected(
    codeRaw: string,
    memberId: string
  ):
    | { mode: 'noop' }
    | {
        mode: 'grace';
        member: MemberState;
        playback?: RoomScorePlaybackState;
      }
    | {
        mode: 'left';
        leaveResult: ReturnType<RoomManager['leaveRoom']>;
      } {
    const code = codeRaw.trim().toUpperCase();
    const room = this.rooms.get(code);
    if (!room) return { mode: 'noop' };

    const member = room.members.get(memberId);
    if (!member) return { mode: 'noop' };

    if (this.disconnectGraceMs <= 0) {
      return { mode: 'left', leaveResult: this.leaveRoom(code, memberId) };
    }

    if (member.connectionStatus === 'reconnecting') {
      return { mode: 'noop' };
    }

    member.connectionStatus = 'reconnecting';

    const existingTimer = room.graceTimers.get(memberId);
    if (existingTimer) {
      clearTimeout(existingTimer);
    }

    const timer = setTimeout(() => {
      room.graceTimers.delete(memberId);
      const currentRoom = this.rooms.get(code);
      const currentMember = currentRoom?.members.get(memberId);
      if (!currentRoom || !currentMember || currentMember.connectionStatus !== 'reconnecting') {
        return;
      }
      const leaveRes = this.leaveRoom(code, memberId);
      if (leaveRes.member && leaveRes.systemMessage) {
        this.onMemberGraceExpired?.({
          code,
          memberId,
          member: leaveRes.member,
          newHost: leaveRes.newHost,
          soundfontState: leaveRes.soundfontState,
          systemMessage: leaveRes.systemMessage,
          scoreState: this.getScoreState(code),
          roomEmpty: leaveRes.roomEmpty,
        });
      }
    }, this.disconnectGraceMs);
    timer.unref();
    room.graceTimers.set(memberId, timer);

    let playback: RoomScorePlaybackState | undefined;
    if (room.scorePlayback.mode === 'room_wait') {
      this.maybeAdvanceRoomWaitStep(room);
      playback = this.clonePlayback(room.scorePlayback);
    }

    return {
      mode: 'grace',
      member: { ...member },
      playback,
    };
  }

  leaveRoom(
    codeRaw: string,
    memberId: string
  ): {
    member?: MemberState;
    newHost?: MemberState;
    soundfontState?: RoomSoundFontState;
    systemMessage?: ChatMessage;
    roomEmpty: boolean;
  } {
    const code = codeRaw.trim().toUpperCase();
    const room = this.rooms.get(code);
    if (!room) return { roomEmpty: true };

    const member = room.members.get(memberId);
    if (!member) return { roomEmpty: room.members.size === 0 };

    this.clearMemberSessionArtifacts(room, memberId);
    room.members.delete(memberId);
    room.scoreTrackAssignments.delete(memberId);
    delete room.scorePlayback.stepReadyMembers[memberId];

    if (room.readyCheck && room.readyCheck.active) {
      delete room.readyCheck.responses[memberId];
    }

    let newHost: MemberState | undefined;
    let soundfontState: RoomSoundFontState | undefined;
    if (member.isHost && room.members.size > 0) {
      // Prefer handing host to an actively online member; fall back to first member if all are reconnecting.
      const next =
        Array.from(room.members.values()).find((m) => m.connectionStatus !== 'reconnecting') ??
        room.members.values().next().value;
      if (next) {
        next.isHost = true;
        newHost = next;
        room.soundfont = createDefaultRoomSoundFontState(next.nickname, room.soundfont.forceSyncSeq);
        soundfontState = { ...room.soundfont };
      }
    }

    if (room.members.size === 0) {
      room.emptySince = Date.now();
      room.metronome.enabled = false;
      room.scorePlayback.isPlaying = false;
      room.scorePlayback.stepReadyMembers = {};
      room.soundfont = createDefaultRoomSoundFontState();
      if (room.readyCheckTimer) {
        clearTimeout(room.readyCheckTimer);
        room.readyCheckTimer = null;
      }
      room.readyCheck = null;
    } else if (room.scorePlayback.mode === 'room_wait') {
      this.maybeAdvanceRoomWaitStep(room);
    }

    const sysText = newHost
      ? `${member.nickname} 離開了房間，房主已移交給 ${newHost.nickname}`
      : `${member.nickname} 離開了房間`;
    const systemMessage = this.makeSystemMessage(sysText);
    this.pushChat(room, systemMessage);

    return {
      member,
      newHost,
      soundfontState,
      systemMessage,
      roomEmpty: room.members.size === 0,
    };
  }

  getMember(codeRaw: string, memberId: string): MemberState | null {
    const room = this.rooms.get(codeRaw.trim().toUpperCase());
    return room?.members.get(memberId) ?? null;
  }

  getRoomMemberIds(codeRaw: string): string[] {
    const room = this.rooms.get(codeRaw.trim().toUpperCase());
    return room ? Array.from(room.members.keys()) : [];
  }

  setInstrument(
    codeRaw: string,
    memberId: string,
    instrument: FfxivInstrumentId
  ): { member: MemberState; systemMessage: ChatMessage } | null {
    if (!isValidInstrumentId(instrument)) return null;
    const room = this.rooms.get(codeRaw.trim().toUpperCase());
    const member = room?.members.get(memberId);
    if (!room || !member) return null;

    if (member.instrument === instrument) {
      return { member, systemMessage: this.makeSystemMessage('') };
    }

    member.instrument = instrument;
    const inst = getInstrument(instrument);
    const systemMessage = this.makeSystemMessage(`${member.nickname} 切換樂器為「${inst.nameZh} (${inst.nameEn})」`);
    this.pushChat(room, systemMessage);
    return { member, systemMessage };
  }

  setSustainRelease(
    codeRaw: string,
    memberId: string,
    sustainRelease: SustainReleaseInput
  ): MemberState | null {
    if (!isValidSustainRelease(sustainRelease)) return null;
    const normalized = normalizeSustainRelease(sustainRelease);
    const room = this.rooms.get(codeRaw.trim().toUpperCase());
    const member = room?.members.get(memberId);
    if (!room || !member) return null;

    if (member.sustainRelease === normalized) {
      return null;
    }

    member.sustainRelease = normalized;
    return member;
  }

  setSoundFont(
    codeRaw: string,
    memberId: string,
    input: {
      soundfontId?: string | null;
      soundfontName?: string | null;
      soundfontSource?: MemberSoundFontSource | null;
    }
  ): MemberState | null {
    const room = this.rooms.get(codeRaw.trim().toUpperCase());
    const member = room?.members.get(memberId);
    if (!room || !member) return null;

    const next = normalizeMemberSoundFont(input);
    if (
      member.soundfontId === next.soundfontId &&
      member.soundfontName === next.soundfontName &&
      member.soundfontSource === next.soundfontSource
    ) {
      return null;
    }

    member.soundfontId = next.soundfontId;
    member.soundfontName = next.soundfontName;
    member.soundfontSource = next.soundfontSource;
    return { ...member };
  }

  setRole(
    codeRaw: string,
    memberId: string,
    role: MemberRole
  ): { member: MemberState; systemMessage: ChatMessage } | null {
    const room = this.rooms.get(codeRaw.trim().toUpperCase());
    const member = room?.members.get(memberId);
    if (!room || !member) return null;

    if (member.role === role) return null;
    member.role = role;
    if (role === 'listener') {
      room.scoreTrackAssignments.delete(memberId);
      delete room.scorePlayback.stepReadyMembers[memberId];
      if (room.scorePlayback.mode === 'room_wait') {
        this.maybeAdvanceRoomWaitStep(room);
      }
    }
    const systemMessage = this.makeSystemMessage(
      `${member.nickname} 切換身分為${role === 'listener' ? '「聽眾」' : '「演奏者」'}`
    );
    this.pushChat(room, systemMessage);
    return { member, systemMessage };
  }

  setNickname(
    codeRaw: string,
    memberId: string,
    nicknameRaw: string
  ): { member: MemberState; systemMessage: ChatMessage } | null {
    const room = this.rooms.get(codeRaw.trim().toUpperCase());
    const member = room?.members.get(memberId);
    if (!room || !member) return null;

    const nextName = sanitizeNickname(nicknameRaw);
    if (nextName === member.nickname) return null;
    const prevName = member.nickname;
    member.nickname = nextName;
    if (member.isHost) {
      room.soundfont.hostName = nextName;
    }
    const systemMessage = this.makeSystemMessage(`${prevName} 已更名為 ${nextName}`);
    this.pushChat(room, systemMessage);
    return { member, systemMessage };
  }

  updatePing(codeRaw: string, memberId: string, pingMs: number): void {
    const room = this.rooms.get(codeRaw.trim().toUpperCase());
    const member = room?.members.get(memberId);
    if (!member) return;
    member.pingMs = Math.max(0, Math.min(9999, Math.round(pingMs)));
  }

  getRoomPings(codeRaw: string): Record<string, number> {
    const room = this.rooms.get(codeRaw.trim().toUpperCase());
    if (!room) return {};
    const pings: Record<string, number> = {};
    for (const m of room.members.values()) {
      pings[m.id] = m.pingMs;
    }
    return pings;
  }

  updateSettings(
    codeRaw: string,
    actorId: string,
    patch: { name?: string; isPublic?: boolean; isLocked?: boolean; maxPlayers?: number }
  ): { ok: true; settings: RoomSettings; systemMessage: ChatMessage } | { ok: false; message: string } {
    const room = this.rooms.get(codeRaw.trim().toUpperCase());
    const actor = room?.members.get(actorId);
    if (!room || !actor) return { ok: false, message: '房間或成員不存在' };
    if (!actor.isHost) return { ok: false, message: '僅有房主可以修改房間設定' };

    const changes: string[] = [];
    if (typeof patch.name === 'string') {
      room.settings.name = sanitizeRoomName(patch.name);
      changes.push(`房間名稱改為「${room.settings.name}」`);
    }
    if (typeof patch.isPublic === 'boolean') {
      room.settings.isPublic = patch.isPublic;
      changes.push(patch.isPublic ? '已設為公開房間' : '已設為私密房間');
    }
    if (typeof patch.isLocked === 'boolean') {
      room.settings.isLocked = patch.isLocked;
      changes.push(patch.isLocked ? '已鎖定房間' : '已解除鎖定');
    }
    if (typeof patch.maxPlayers === 'number') {
      const clamped = Math.max(Math.max(2, room.members.size), Math.min(16, Math.round(patch.maxPlayers)));
      room.settings.maxPlayers = clamped;
      changes.push(`人數上限調整為 ${clamped} 人`);
    }

    const systemMessage = this.makeSystemMessage(
      changes.length > 0 ? `房主更新設定：${changes.join('、')}` : '房主更新了房間設定'
    );
    this.pushChat(room, systemMessage);
    return { ok: true, settings: { ...room.settings }, systemMessage };
  }

  kickMember(
    codeRaw: string,
    actorId: string,
    targetId: string
  ): { ok: true; kicked: MemberState; systemMessage: ChatMessage } | { ok: false; message: string } {
    const room = this.rooms.get(codeRaw.trim().toUpperCase());
    const actor = room?.members.get(actorId);
    if (!room || !actor) return { ok: false, message: '房間或成員不存在' };
    if (!actor.isHost) return { ok: false, message: '僅有房主可以踢除成員' };
    if (actorId === targetId) return { ok: false, message: '無法踢除自己' };

    const target = room.members.get(targetId);
    if (!target) return { ok: false, message: '找不到目標成員' };

    this.clearMemberSessionArtifacts(room, targetId);
    room.members.delete(targetId);
    room.scoreTrackAssignments.delete(targetId);
    delete room.scorePlayback.stepReadyMembers[targetId];
    if (room.readyCheck && room.readyCheck.active) {
      delete room.readyCheck.responses[targetId];
    }
    if (room.scorePlayback.mode === 'room_wait') {
      this.maybeAdvanceRoomWaitStep(room);
    }
    const systemMessage = this.makeSystemMessage(`${target.nickname} 已被房主移出房間`);
    this.pushChat(room, systemMessage);
    return { ok: true, kicked: target, systemMessage };
  }

  transferHost(
    codeRaw: string,
    actorId: string,
    targetId: string
  ):
    | {
        ok: true;
        oldHost: MemberState;
        newHost: MemberState;
        soundfont: RoomSoundFontState;
        systemMessage: ChatMessage;
      }
    | { ok: false; message: string } {
    const room = this.rooms.get(codeRaw.trim().toUpperCase());
    const actor = room?.members.get(actorId);
    const target = room?.members.get(targetId);
    if (!room || !actor || !target) return { ok: false, message: '找不到成員' };
    if (!actor.isHost) return { ok: false, message: '僅有房主可以轉移房主權限' };
    if (actorId === targetId) return { ok: false, message: '你已經是房主' };
    if (target.connectionStatus === 'reconnecting') {
      return { ok: false, message: '該成員目前暫離重連中，無法移交房主權限' };
    }

    actor.isHost = false;
    target.isHost = true;
    room.soundfont = createDefaultRoomSoundFontState(target.nickname, room.soundfont.forceSyncSeq);
    const systemMessage = this.makeSystemMessage(`${actor.nickname} 將房主權限移交給 ${target.nickname}`);
    this.pushChat(room, systemMessage);
    return {
      ok: true,
      oldHost: actor,
      newHost: target,
      soundfont: { ...room.soundfont },
      systemMessage,
    };
  }

  // ---------- Room SoundFont & Reverb Synchronization ----------

  private applySyncableSoundFontSnapshot(
    room: InternalRoom,
    hostName: string,
    snapshot?: {
      soundfontId?: string;
      soundfontName?: string;
      source?: 'catalog' | 'server-local';
      reverbLevel?: number;
    }
  ): void {
    if (!snapshot) return;
    const nextId = sanitizeSoundFontId(snapshot.soundfontId);
    const nextSource = sanitizeSoundFontSource(snapshot.source);
    if (nextId && isSyncableSoundFontSource(nextSource)) {
      room.soundfont.soundfontId = nextId;
      room.soundfont.soundfontName = sanitizeSoundFontName(snapshot.soundfontName) ?? nextId;
      room.soundfont.source = nextSource;
    }
    if (typeof snapshot.reverbLevel === 'number') {
      room.soundfont.reverbLevel = clampReverbLevel(snapshot.reverbLevel, room.soundfont.reverbLevel);
    }
    room.soundfont.hostName = hostName;
  }

  reportHostSoundFont(
    codeRaw: string,
    actorId: string,
    input: {
      soundfontId: string | null;
      soundfontName: string | null;
      source: RoomSoundFontSource | null;
      reverbLevel: number;
    }
  ):
    | {
        ok: true;
        changed: boolean;
        soundfont: RoomSoundFontState;
        shouldForcePush: boolean;
        triggeredBy: string;
        systemMessage?: ChatMessage;
      }
    | { ok: false; message: string } {
    const room = this.rooms.get(codeRaw.trim().toUpperCase());
    const actor = room?.members.get(actorId);
    if (!room || !actor) return { ok: false, message: '房間或成員不存在' };
    if (!actor.isHost) return { ok: false, message: '僅有房主可以更新房間音色狀態' };

    const rawId = sanitizeSoundFontId(input.soundfontId);
    const rawSource = sanitizeSoundFontSource(input.source);
    const nextId = rawId && rawSource ? rawId : null;
    const nextSource = nextId ? rawSource : null;
    const nextName = nextId ? (sanitizeSoundFontName(input.soundfontName) ?? nextId) : null;
    const nextReverb = clampReverbLevel(input.reverbLevel, room.soundfont.reverbLevel);

    const prev = room.soundfont;
    const sfChanged = prev.soundfontId !== nextId || prev.source !== nextSource;
    const reverbChanged = Math.abs(prev.reverbLevel - nextReverb) >= 0.01;
    const metaChanged = prev.soundfontName !== nextName || prev.hostName !== actor.nickname;

    if (!sfChanged && !reverbChanged && !metaChanged) {
      return {
        ok: true,
        changed: false,
        soundfont: { ...room.soundfont },
        shouldForcePush: false,
        triggeredBy: actor.nickname,
      };
    }

    room.soundfont.soundfontId = nextId;
    room.soundfont.soundfontName = nextName;
    room.soundfont.source = nextSource;
    room.soundfont.reverbLevel = nextReverb;
    room.soundfont.hostName = actor.nickname;
    room.soundfont.updatedAt = Date.now();

    let shouldForcePush = false;
    let systemMessage: ChatMessage | undefined;

    if (room.soundfont.forceSyncLocked) {
      if (!nextId || !isSyncableSoundFontSource(nextSource)) {
        room.soundfont.forceSyncLocked = false;
        const desc =
          nextSource === 'user-custom'
            ? `本機自訂音色「${nextName ?? '自訂音色'}」`
            : '非伺服器音色';
        systemMessage = this.makeSystemMessage(
          `房主切換為${desc}，已自動解除「強制跟隨房主音色」模式（本機自訂音色無法同步至其他成員）`
        );
        this.pushChat(room, systemMessage);
      } else if (sfChanged || reverbChanged) {
        shouldForcePush = true;
        if (sfChanged) {
          systemMessage = this.makeSystemMessage(
            `房主已切換音色為「${nextName ?? nextId}」（殘響 ${Math.round(nextReverb * 100)}%），全房已自動同步`
          );
          this.pushChat(room, systemMessage);
        }
      }
    }

    return {
      ok: true,
      changed: true,
      soundfont: { ...room.soundfont },
      shouldForcePush,
      triggeredBy: actor.nickname,
      systemMessage,
    };
  }

  triggerForceSoundFontSync(
    codeRaw: string,
    actorId: string,
    snapshot?: {
      soundfontId?: string;
      soundfontName?: string;
      source?: 'catalog' | 'server-local';
      reverbLevel?: number;
    }
  ):
    | {
        ok: true;
        soundfont: RoomSoundFontState;
        triggeredBy: string;
        systemMessage: ChatMessage;
      }
    | { ok: false; message: string } {
    const room = this.rooms.get(codeRaw.trim().toUpperCase());
    const actor = room?.members.get(actorId);
    if (!room || !actor) return { ok: false, message: '房間或成員不存在' };
    if (!actor.isHost) return { ok: false, message: '僅有房主可以強制同步全房音色' };

    this.applySyncableSoundFontSnapshot(room, actor.nickname, snapshot);

    if (!room.soundfont.soundfontId || !isSyncableSoundFontSource(room.soundfont.source)) {
      return {
        ok: false,
        message: '目前音色無法同步給全房（僅支援精選、旗艦與伺服器本地音色庫）',
      };
    }

    room.soundfont.forceSyncSeq += 1;
    room.soundfont.updatedAt = Date.now();
    room.soundfont.hostName = actor.nickname;

    const label = room.soundfont.soundfontName ?? room.soundfont.soundfontId;
    const reverbPct = Math.round(room.soundfont.reverbLevel * 100);
    const systemMessage = this.makeSystemMessage(
      `房主 ${actor.nickname} 強制全房同步音色：「${label}」（殘響 ${reverbPct}%）`
    );
    this.pushChat(room, systemMessage);

    return {
      ok: true,
      soundfont: { ...room.soundfont },
      triggeredBy: actor.nickname,
      systemMessage,
    };
  }

  setForceSoundFontLock(
    codeRaw: string,
    actorId: string,
    locked: boolean,
    snapshot?: {
      soundfontId?: string;
      soundfontName?: string;
      source?: 'catalog' | 'server-local';
      reverbLevel?: number;
    }
  ):
    | {
        ok: true;
        soundfont: RoomSoundFontState;
        shouldForcePush: boolean;
        triggeredBy: string;
        systemMessage?: ChatMessage;
      }
    | { ok: false; message: string } {
    const room = this.rooms.get(codeRaw.trim().toUpperCase());
    const actor = room?.members.get(actorId);
    if (!room || !actor) return { ok: false, message: '房間或成員不存在' };
    if (!actor.isHost) return { ok: false, message: '僅有房主可以切換強制跟隨音色模式' };

    if (locked) {
      this.applySyncableSoundFontSnapshot(room, actor.nickname, snapshot);

      if (!room.soundfont.soundfontId || !isSyncableSoundFontSource(room.soundfont.source)) {
        return {
          ok: false,
          message: '目前音色無法開啟強制跟隨（僅支援精選、旗艦與伺服器本地音色庫）',
        };
      }

      room.soundfont.forceSyncLocked = true;
      room.soundfont.forceSyncSeq += 1;
      room.soundfont.updatedAt = Date.now();
      room.soundfont.hostName = actor.nickname;

      const label = room.soundfont.soundfontName ?? room.soundfont.soundfontId;
      const reverbPct = Math.round(room.soundfont.reverbLevel * 100);
      const systemMessage = this.makeSystemMessage(
        `房主 ${actor.nickname} 已開啟「強制跟隨房主音色」模式（${label}，殘響 ${reverbPct}%）`
      );
      this.pushChat(room, systemMessage);

      return {
        ok: true,
        soundfont: { ...room.soundfont },
        shouldForcePush: true,
        triggeredBy: actor.nickname,
        systemMessage,
      };
    }

    if (!room.soundfont.forceSyncLocked) {
      return {
        ok: true,
        soundfont: { ...room.soundfont },
        shouldForcePush: false,
        triggeredBy: actor.nickname,
      };
    }

    room.soundfont.forceSyncLocked = false;
    room.soundfont.updatedAt = Date.now();
    room.soundfont.hostName = actor.nickname;

    const systemMessage = this.makeSystemMessage(
      `房主 ${actor.nickname} 已關閉「強制跟隨房主音色」模式，成員現可自由切換或一鍵同步`
    );
    this.pushChat(room, systemMessage);

    return {
      ok: true,
      soundfont: { ...room.soundfont },
      shouldForcePush: false,
      triggeredBy: actor.nickname,
      systemMessage,
    };
  }

  addChatMessage(
    codeRaw: string,
    senderId: string,
    textRaw: string,
    kind: 'user' | 'callout' = 'user'
  ): ChatMessage | null {
    const room = this.rooms.get(codeRaw.trim().toUpperCase());
    const member = room?.members.get(senderId);
    if (!room || !member) return null;

    const text = textRaw.trim().slice(0, 300);
    if (!text) return null;

    const message: ChatMessage = {
      id: crypto.randomUUID(),
      kind,
      senderId: member.id,
      senderName: member.nickname,
      senderColor: member.color,
      text,
      timestamp: Date.now(),
    };
    this.pushChat(room, message);
    return message;
  }

  startReadyCheck(
    codeRaw: string,
    actorId: string
  ): { ok: true; readyCheck: ReadyCheckState; systemMessage: ChatMessage } | { ok: false; message: string } {
    const room = this.rooms.get(codeRaw.trim().toUpperCase());
    const actor = room?.members.get(actorId);
    if (!room || !actor) return { ok: false, message: '房間或成員不存在' };

    if (room.readyCheckTimer) {
      clearTimeout(room.readyCheckTimer);
      room.readyCheckTimer = null;
    }

    const now = Date.now();
    const readyCheck: ReadyCheckState = {
      active: true,
      initiatedBy: actor.id,
      startedAt: now,
      expiresAt: now + READY_CHECK_DURATION_MS,
      responses: { [actor.id]: 'ready' },
    };
    room.readyCheck = readyCheck;

    const systemMessage = this.makeSystemMessage(`${actor.nickname} 發起了合奏準備確認 (Ready Check)`);
    this.pushChat(room, systemMessage);

    room.readyCheckTimer = setTimeout(() => {
      if (!room.readyCheck || !room.readyCheck.active) return;
      room.readyCheck = null;
      room.readyCheckTimer = null;
      const expireMsg = this.makeSystemMessage('合奏準備確認已逾時結束');
      this.pushChat(room, expireMsg);
      this.onReadyCheckExpired?.(room.code, null, expireMsg);
    }, READY_CHECK_DURATION_MS);
    room.readyCheckTimer.unref();

    return { ok: true, readyCheck: { ...readyCheck, responses: { ...readyCheck.responses } }, systemMessage };
  }

  respondReadyCheck(
    codeRaw: string,
    memberId: string,
    ready: boolean
  ): { readyCheck: ReadyCheckState | null; allReady: boolean; systemMessage?: ChatMessage } | null {
    const room = this.rooms.get(codeRaw.trim().toUpperCase());
    const member = room?.members.get(memberId);
    if (!room || !member || !room.readyCheck || !room.readyCheck.active) return null;

    room.readyCheck.responses[memberId] = ready ? 'ready' : 'not_ready';

    const performers = Array.from(room.members.values()).filter((m) => m.role === 'performer');
    const allResponded = performers.length > 0 && performers.every((p) => room.readyCheck!.responses[p.id] !== undefined);
    const allReady = allResponded && performers.every((p) => room.readyCheck!.responses[p.id] === 'ready');

    if (allResponded) {
      const snapshot: ReadyCheckState = {
        ...room.readyCheck,
        active: false,
        responses: { ...room.readyCheck.responses },
      };
      if (room.readyCheckTimer) {
        clearTimeout(room.readyCheckTimer);
        room.readyCheckTimer = null;
      }
      room.readyCheck = null;
      const sysMsg = this.makeSystemMessage(
        allReady ? '全員準備就緒！可以開始倒數合奏♪' : '合奏準備確認結束（有成員尚未就緒）'
      );
      this.pushChat(room, sysMsg);
      return { readyCheck: snapshot, allReady, systemMessage: sysMsg };
    }

    return {
      readyCheck: { ...room.readyCheck, responses: { ...room.readyCheck.responses } },
      allReady: false,
    };
  }

  startCountIn(
    codeRaw: string,
    actorId: string,
    bpm: number,
    beats: number
  ): { countIn: CountInState; systemMessage: ChatMessage } | null {
    const room = this.rooms.get(codeRaw.trim().toUpperCase());
    const actor = room?.members.get(actorId);
    if (!room || !actor) return null;

    const clampedBpm = Math.max(40, Math.min(240, Math.round(bpm)));
    const clampedBeats = Math.max(2, Math.min(8, Math.round(beats)));
    // Give 350ms lead time so every client receives the start timestamp before beat 1
    const countIn: CountInState = {
      active: true,
      bpm: clampedBpm,
      beats: clampedBeats,
      startAtServerTime: Date.now() + 350,
      initiatedBy: actor.nickname,
    };

    const systemMessage = this.makeSystemMessage(
      `${actor.nickname} 啟動了合奏預備拍（${clampedBeats} 拍 / ${clampedBpm} BPM）`
    );
    this.pushChat(room, systemMessage);
    return { countIn, systemMessage };
  }

  updateMetronome(
    codeRaw: string,
    actorId: string,
    patch: { enabled?: boolean; bpm?: number; beatsPerBar?: number }
  ): MetronomeState | null {
    const room = this.rooms.get(codeRaw.trim().toUpperCase());
    const actor = room?.members.get(actorId);
    if (!room || !actor) return null;

    if (typeof patch.bpm === 'number') {
      room.metronome.bpm = Math.max(40, Math.min(240, Math.round(patch.bpm)));
    }
    if (typeof patch.beatsPerBar === 'number') {
      room.metronome.beatsPerBar = Math.max(2, Math.min(8, Math.round(patch.beatsPerBar)));
    }
    if (typeof patch.enabled === 'boolean') {
      room.metronome.enabled = patch.enabled;
    }
    room.metronome.anchorServerTime = Date.now() + 200;
    return { ...room.metronome };
  }

  canPerform(codeRaw: string, memberId: string): MemberState | null {
    const member = this.getMember(codeRaw, memberId);
    if (!member || member.role !== 'performer') return null;
    return member;
  }

  // ---------- Room Ephemeral Score Queue, Track Assignment & Sync ----------

  canControlScore(codeRaw: string, memberId: string): boolean {
    const room = this.rooms.get(codeRaw.trim().toUpperCase());
    const member = room?.members.get(memberId);
    if (!room || !member) return false;
    return member.isHost || room.scorePlayback.allowAllControl;
  }

  getScoreState(codeRaw: string): RoomScoreState | null {
    const room = this.rooms.get(codeRaw.trim().toUpperCase());
    return room ? this.toScoreState(room) : null;
  }

  getParsedScore(codeRaw: string, scoreId: string): ParsedScore | null {
    const room = this.rooms.get(codeRaw.trim().toUpperCase());
    return room?.scoreData.get(scoreId) ?? null;
  }

  getScoreJianpuSource(
    codeRaw: string,
    scoreId: string
  ): { item: RoomScoreItem; jianpuText: string } | null {
    const room = this.rooms.get(codeRaw.trim().toUpperCase());
    if (!room) return null;
    const item = room.scoreQueue.find((s) => s.id === scoreId);
    const jianpuText = room.scoreJianpuText.get(scoreId);
    if (!item || jianpuText === undefined) return null;
    return { item: { ...item }, jianpuText };
  }

  addScoreItem(
    codeRaw: string,
    memberId: string,
    item: RoomScoreItem,
    parsed: ParsedScore | null,
    jianpuText?: string | null
  ):
    | { ok: true; scoreState: RoomScoreState; systemMessage: ChatMessage }
    | { ok: false; code: string; message: string } {
    const room = this.rooms.get(codeRaw.trim().toUpperCase());
    const member = room?.members.get(memberId);
    if (!room || !member) {
      return { ok: false, code: 'ROOM_NOT_FOUND', message: '找不到房間或成員資訊' };
    }
    if (!member.isHost && !room.scorePlayback.allowAllControl) {
      return { ok: false, code: 'FORBIDDEN', message: '目前僅限房主上傳樂譜（房主可在曲單設定開放全員上傳）' };
    }
    if (room.scoreQueue.length >= MAX_SCORES_PER_ROOM) {
      return {
        ok: false,
        code: 'QUEUE_FULL',
        message: `單一房間最多可暫存 ${MAX_SCORES_PER_ROOM} 首樂譜，請先移除舊曲目`,
      };
    }

    const storedItem: RoomScoreItem = {
      ...item,
      revision: item.revision ?? 1,
      hasJianpuSource: item.hasJianpuSource ?? Boolean(jianpuText),
    };
    room.scoreQueue.push(storedItem);
    if (parsed) {
      room.scoreData.set(storedItem.id, parsed);
    }
    if (typeof jianpuText === 'string' && jianpuText.length > 0) {
      room.scoreJianpuText.set(storedItem.id, jianpuText);
    }

    // Auto-activate if no score is currently active and this score is ready
    if (storedItem.status === 'ready' && !room.scorePlayback.activeScoreId) {
      this.activateScoreInternal(room, storedItem.id);
    }

    const actionText =
      storedItem.status === 'parsing'
        ? storedItem.sourceFormat === 'image'
          ? '上傳了簡譜圖片（正在辨識中）'
          : '上傳了 PDF 樂譜（正在 OMR 辨識中）'
        : storedItem.sourceFormat === 'jianpu_text'
          ? '匯入了純文字簡譜'
          : '上傳了樂譜';
    const systemMessage = this.makeSystemMessage(`${member.nickname} ${actionText}：「${storedItem.title}」`);
    this.pushChat(room, systemMessage);

    return { ok: true, scoreState: this.toScoreState(room), systemMessage };
  }

  updateScoreItemStatus(
    codeRaw: string,
    scoreId: string,
    patch: Partial<RoomScoreItem>,
    parsed?: ParsedScore | null,
    jianpuText?: string | null
  ): { item: RoomScoreItem; scoreState: RoomScoreState; systemMessage?: ChatMessage } | null {
    const room = this.rooms.get(codeRaw.trim().toUpperCase());
    if (!room) return null;
    const item = room.scoreQueue.find((s) => s.id === scoreId);
    if (!item) return null;

    Object.assign(item, patch);
    if (parsed) {
      room.scoreData.set(scoreId, parsed);
      item.durationMs = parsed.durationMs;
      item.totalMeasures = parsed.totalMeasures;
      item.trackCount = parsed.tracks.length;
      if (parsed.title) item.title = parsed.title;
      item.revision = item.revision ?? 1;
    }
    if (typeof jianpuText === 'string' && jianpuText.length > 0) {
      room.scoreJianpuText.set(scoreId, jianpuText);
      item.hasJianpuSource = true;
    }

    let systemMessage: ChatMessage | undefined;
    if (patch.status === 'ready') {
      if (!room.scorePlayback.activeScoreId) {
        this.activateScoreInternal(room, scoreId);
      }
      const kindLabel = item.hasJianpuSource ? '簡譜' : 'PDF 樂譜';
      const summarySuffix = item.jianpuSummary
        ? `（${item.jianpuSummary.keyLabel} · ${item.jianpuSummary.timeSignature} · ♩=${item.jianpuSummary.bpm}，共 ${item.totalMeasures} 小節、${item.trackCount} 條音軌）`
        : `（共 ${item.totalMeasures} 小節、${item.trackCount} 條音軌）`;
      systemMessage = this.makeSystemMessage(`${kindLabel}「${item.title}」辨識完成${summarySuffix}`);
      this.pushChat(room, systemMessage);
    } else if (patch.status === 'error') {
      systemMessage = this.makeSystemMessage(
        `樂譜「${item.title}」解析失敗：${item.errorMessage ?? '無法辨識'}`
      );
      this.pushChat(room, systemMessage);
    }

    return { item: { ...item }, scoreState: this.toScoreState(room), systemMessage };
  }

  updateScoreFromJianpu(
    codeRaw: string,
    memberId: string,
    scoreId: string,
    jianpuText: string,
    parsed: ParsedScore,
    summary: JianpuMetadataSummary
  ):
    | { ok: true; item: RoomScoreItem; scoreState: RoomScoreState; systemMessage: ChatMessage }
    | { ok: false; code: string; message: string } {
    const room = this.rooms.get(codeRaw.trim().toUpperCase());
    const member = room?.members.get(memberId);
    if (!room || !member) {
      return { ok: false, code: 'ROOM_NOT_FOUND', message: '找不到房間或成員資訊' };
    }
    if (!member.isHost && !room.scorePlayback.allowAllControl) {
      return { ok: false, code: 'FORBIDDEN', message: '目前僅限房主校正樂譜' };
    }
    const item = room.scoreQueue.find((s) => s.id === scoreId);
    if (!item || item.status !== 'ready') {
      return { ok: false, code: 'SCORE_NOT_FOUND', message: '找不到可校正的樂譜' };
    }

    room.scoreData.set(scoreId, parsed);
    room.scoreJianpuText.set(scoreId, jianpuText);

    item.title = parsed.title;
    item.durationMs = parsed.durationMs;
    item.totalMeasures = parsed.totalMeasures;
    item.trackCount = parsed.tracks.length;
    item.hasJianpuSource = true;
    item.jianpuSummary = summary;
    item.revision = (item.revision ?? 1) + 1;

    // Keep active playback & track assignments valid after measure/track changes
    if (room.scorePlayback.activeScoreId === scoreId) {
      const validTrackIds = new Set(parsed.tracks.map((t) => t.id));
      for (const [mid, tids] of room.scoreTrackAssignments.entries()) {
        const filtered = tids.filter((tid) => validTrackIds.has(tid));
        if (filtered.length > 0) {
          room.scoreTrackAssignments.set(mid, filtered);
        } else {
          room.scoreTrackAssignments.delete(mid);
        }
      }
      room.scorePlayback.isPlaying = false;
      room.scorePlayback.positionMs = 0;
      room.scorePlayback.anchorServerTime = Date.now();
      room.scorePlayback.loopStartMeasure = Math.max(
        1,
        Math.min(room.scorePlayback.loopStartMeasure, parsed.totalMeasures)
      );
      room.scorePlayback.loopEndMeasure = Math.max(
        room.scorePlayback.loopStartMeasure,
        Math.min(room.scorePlayback.loopEndMeasure, parsed.totalMeasures)
      );
      room.scorePlayback.stepIndex = 0;
      room.scorePlayback.stepTimeMs = 0;
      room.scorePlayback.waitLoopWrap = false;
      room.scorePlayback.stepReadyMembers = {};
    }

    const systemMessage = this.makeSystemMessage(
      `${member.nickname} 校正了簡譜「${item.title}」（${summary.keyLabel} · ${summary.timeSignature} · ♩=${summary.bpm}）`
    );
    this.pushChat(room, systemMessage);

    return {
      ok: true,
      item: { ...item },
      scoreState: this.toScoreState(room),
      systemMessage,
    };
  }

  selectScore(
    codeRaw: string,
    memberId: string,
    scoreId: string
  ): { ok: true; scoreState: RoomScoreState; systemMessage: ChatMessage } | { ok: false; message: string } {
    const room = this.rooms.get(codeRaw.trim().toUpperCase());
    const member = room?.members.get(memberId);
    if (!room || !member) return { ok: false, message: '房間或成員不存在' };
    if (!member.isHost && !room.scorePlayback.allowAllControl) {
      return { ok: false, message: '目前僅限房主切換樂譜' };
    }
    const item = room.scoreQueue.find((s) => s.id === scoreId);
    if (!item || item.status !== 'ready' || !room.scoreData.has(scoreId)) {
      return { ok: false, message: '找不到該樂譜或樂譜尚未解析完成' };
    }

    this.activateScoreInternal(room, scoreId);
    const systemMessage = this.makeSystemMessage(`${member.nickname} 切換當前樂譜為「${item.title}」`);
    this.pushChat(room, systemMessage);
    return { ok: true, scoreState: this.toScoreState(room), systemMessage };
  }

  removeScore(
    codeRaw: string,
    memberId: string,
    scoreId: string
  ): { ok: true; scoreState: RoomScoreState; systemMessage: ChatMessage } | { ok: false; message: string } {
    const room = this.rooms.get(codeRaw.trim().toUpperCase());
    const member = room?.members.get(memberId);
    if (!room || !member) return { ok: false, message: '房間或成員不存在' };
    if (!member.isHost && !room.scorePlayback.allowAllControl) {
      return { ok: false, message: '目前僅限房主移除樂譜' };
    }
    const idx = room.scoreQueue.findIndex((s) => s.id === scoreId);
    if (idx === -1) return { ok: false, message: '找不到此樂譜' };

    const [removed] = room.scoreQueue.splice(idx, 1);
    room.scoreData.delete(scoreId);
    room.scoreJianpuText.delete(scoreId);
    this.onScoreRemoved?.(room.code, scoreId);

    if (room.scorePlayback.activeScoreId === scoreId) {
      const nextReady = room.scoreQueue.find((s) => s.status === 'ready');
      if (nextReady) {
        this.activateScoreInternal(room, nextReady.id);
      } else {
        const allowAllControl = room.scorePlayback.allowAllControl;
        room.scorePlayback = { ...createDefaultPlaybackState(), allowAllControl };
        room.scoreTrackAssignments.clear();
      }
    }

    const systemMessage = this.makeSystemMessage(`${member.nickname} 從曲單移除了「${removed.title}」`);
    this.pushChat(room, systemMessage);
    return { ok: true, scoreState: this.toScoreState(room), systemMessage };
  }

  setScorePermissions(
    codeRaw: string,
    actorId: string,
    allowAllControl: boolean
  ): { ok: true; playback: RoomScorePlaybackState; systemMessage: ChatMessage } | { ok: false; message: string } {
    const room = this.rooms.get(codeRaw.trim().toUpperCase());
    const actor = room?.members.get(actorId);
    if (!room || !actor) return { ok: false, message: '房間或成員不存在' };
    if (!actor.isHost) return { ok: false, message: '僅有房主可以變更樂譜權限設定' };

    room.scorePlayback.allowAllControl = Boolean(allowAllControl);
    const systemMessage = this.makeSystemMessage(
      allowAllControl ? '房主已開放「全員可上傳樂譜與控制播放」' : '房主已改回「僅房主上傳與控制樂譜」'
    );
    this.pushChat(room, systemMessage);
    return { ok: true, playback: this.clonePlayback(room.scorePlayback), systemMessage };
  }

  setMemberTracks(
    codeRaw: string,
    memberId: string,
    trackIds: string[]
  ): { trackAssignments: Record<string, string[]>; playback: RoomScorePlaybackState } | null {
    const room = this.rooms.get(codeRaw.trim().toUpperCase());
    const member = room?.members.get(memberId);
    if (!room || !member) return null;

    const activeScore = room.scorePlayback.activeScoreId
      ? room.scoreData.get(room.scorePlayback.activeScoreId) ?? null
      : null;
    const validIds = new Set(activeScore?.tracks.map((t) => t.id) ?? []);
    const filtered = Array.from(new Set(trackIds.filter((id) => validIds.has(id))));
    room.scoreTrackAssignments.set(memberId, filtered);

    if (room.scorePlayback.mode === 'room_wait') {
      this.maybeAdvanceRoomWaitStep(room);
    }

    return {
      trackAssignments: this.toTrackAssignmentsRecord(room),
      playback: this.clonePlayback(room.scorePlayback),
    };
  }

  applyScoreTransport(
    codeRaw: string,
    memberId: string,
    cmd: ScoreTransportCommand
  ):
    | {
        ok: true;
        playback: RoomScorePlaybackState;
        countIn?: CountInState;
        systemMessage?: ChatMessage;
      }
    | { ok: false; message: string } {
    const room = this.rooms.get(codeRaw.trim().toUpperCase());
    const member = room?.members.get(memberId);
    if (!room || !member) return { ok: false, message: '房間或成員不存在' };

    // Room-wide collaborative wait mode switch is host-only (or allowAllControl for transport)
    if (cmd.action === 'set_mode' && cmd.mode === 'room_wait' && !member.isHost && !room.scorePlayback.allowAllControl) {
      return { ok: false, message: '僅限房主開啟全房共等模式' };
    }
    if (!member.isHost && !room.scorePlayback.allowAllControl) {
      return { ok: false, message: '目前僅限房主控制房間樂譜播放' };
    }

    const pb = room.scorePlayback;
    const score = pb.activeScoreId ? room.scoreData.get(pb.activeScoreId) ?? null : null;
    if (!score) {
      return { ok: false, message: '目前尚未載入樂譜' };
    }

    const now = Date.now();
    let countIn: CountInState | undefined;
    let systemMessage: ChatMessage | undefined;

    switch (cmd.action) {
      case 'play': {
        if (pb.mode === 'room_wait') {
          const steps = this.getCollaborativeSteps(room, score);
          const waitState = computeRoomWaitState(pb, score, now, steps.length);
          if (waitState.isFinished || (steps.length > 0 && pb.stepIndex >= steps.length)) {
            let startIdx = 0;
            if (pb.loopEnabled && score.measures.length > 0) {
              const bounds = getLoopBoundsMs(score, pb.loopStartMeasure, pb.loopEndMeasure);
              const loopIdx = steps.findIndex(
                (s) => s.timeMs >= bounds.startMs && s.timeMs < bounds.endMs
              );
              if (loopIdx >= 0) startIdx = loopIdx;
            }
            pb.stepIndex = startIdx;
            pb.stepTimeMs = steps[startIdx]?.timeMs ?? 0;
            pb.positionMs = pb.stepTimeMs;
            pb.waitLoopWrap = false;
            pb.isPlaying = false;
            pb.anchorServerTime = now;
            pb.stepReadyMembers = {};
          } else if (waitState.isManuallyPaused) {
            pb.isPlaying = true;
            pb.anchorServerTime = now;
          }
          break;
        }

        pb.mode = 'sync';
        const curPos = pb.isPlaying ? computeSyncedScorePositionMs(pb, score, now) : pb.positionMs;
        let startPos = curPos >= score.durationMs - 50 ? 0 : curPos;
        if (pb.loopEnabled) {
          const bounds = getLoopBoundsMs(score, pb.loopStartMeasure, pb.loopEndMeasure);
          if (startPos < bounds.startMs || startPos >= bounds.endMs) {
            startPos = bounds.startMs;
          }
        }
        pb.positionMs = startPos;
        pb.isPlaying = true;
        pb.waitLoopWrap = false;
        pb.stepReadyMembers = {};

        if (pb.countInBeforePlay) {
          const bpm = Math.max(40, Math.min(240, Math.round(score.defaultBpm * pb.speed)));
          const beats = score.measures[0]?.numerator ?? 4;
          const leadMs = 350;
          const countInDurationMs = Math.round((60_000 / bpm) * beats);
          pb.anchorServerTime = now + leadMs + countInDurationMs;
          countIn = {
            active: true,
            bpm,
            beats,
            startAtServerTime: now + leadMs,
            initiatedBy: member.nickname,
          };
          systemMessage = this.makeSystemMessage(
            `${member.nickname} 啟動樂譜跟彈預備拍（${beats} 拍 / ${bpm} BPM）`
          );
          this.pushChat(room, systemMessage);
        } else {
          pb.anchorServerTime = now + 220;
        }
        break;
      }

      case 'pause': {
        if (pb.mode === 'room_wait') {
          const steps = this.getCollaborativeSteps(room, score);
          const waitState = computeRoomWaitState(pb, score, now, steps.length);
          pb.positionMs = waitState.positionMs;
          pb.waitLoopWrap = Boolean(pb.waitLoopWrap && !waitState.hasWrapped);
          pb.isPlaying = false;
          pb.anchorServerTime = now;
        } else if (pb.isPlaying) {
          pb.positionMs = computeSyncedScorePositionMs(pb, score, now);
          pb.isPlaying = false;
          pb.anchorServerTime = now;
        }
        break;
      }

      case 'stop': {
        pb.isPlaying = false;
        pb.waitLoopWrap = false;
        pb.anchorServerTime = now;
        pb.stepIndex = 0;
        const steps = this.getCollaborativeSteps(room, score);
        pb.stepTimeMs = steps[0]?.timeMs ?? 0;
        pb.positionMs = pb.mode === 'room_wait' ? pb.stepTimeMs : 0;
        pb.stepReadyMembers = {};
        break;
      }

      case 'seek': {
        const clamped = Math.max(0, Math.min(score.durationMs, Number(cmd.positionMs) || 0));
        if (pb.mode === 'room_wait') {
          const steps = this.getCollaborativeSteps(room, score);
          const nextIdx = steps.findIndex((s) => s.timeMs >= clamped - 10);
          pb.stepIndex = nextIdx >= 0 ? nextIdx : Math.max(0, steps.length - 1);
          pb.stepTimeMs = steps[pb.stepIndex]?.timeMs ?? clamped;
          pb.positionMs = pb.stepTimeMs;
          pb.isPlaying = false;
          pb.waitLoopWrap = false;
          pb.anchorServerTime = now;
          pb.stepReadyMembers = {};
        } else {
          pb.positionMs = clamped;
          pb.anchorServerTime = pb.isPlaying ? now + 150 : now;
        }
        break;
      }

      case 'set_speed': {
        if (pb.mode === 'room_wait') {
          const steps = this.getCollaborativeSteps(room, score);
          const waitState = computeRoomWaitState(pb, score, now, steps.length);
          pb.positionMs = waitState.positionMs;
          pb.waitLoopWrap = Boolean(pb.waitLoopWrap && !waitState.hasWrapped);
          pb.isPlaying = waitState.isFlowing;
          pb.anchorServerTime = now;
        } else if (pb.isPlaying) {
          pb.positionMs = computeSyncedScorePositionMs(pb, score, now);
          pb.anchorServerTime = now + 120;
        }
        pb.speed = Math.max(0.25, Math.min(1.5, Math.round(cmd.speed * 100) / 100));
        break;
      }

      case 'set_loop': {
        const steps = pb.mode === 'room_wait' ? this.getCollaborativeSteps(room, score) : null;
        if (pb.mode === 'room_wait' && steps) {
          const waitState = computeRoomWaitState(pb, score, now, steps.length);
          pb.positionMs = waitState.positionMs;
          pb.waitLoopWrap = Boolean(pb.waitLoopWrap && !waitState.hasWrapped);
          pb.isPlaying = waitState.isFlowing;
          pb.anchorServerTime = now;
        } else if (pb.isPlaying) {
          pb.positionMs = computeSyncedScorePositionMs(pb, score, now);
          pb.anchorServerTime = now + 100;
        }
        pb.loopEnabled = Boolean(cmd.loopEnabled);
        if (typeof cmd.loopStartMeasure === 'number') {
          pb.loopStartMeasure = Math.max(1, Math.min(score.totalMeasures, Math.round(cmd.loopStartMeasure)));
        }
        if (typeof cmd.loopEndMeasure === 'number') {
          pb.loopEndMeasure = Math.max(
            pb.loopStartMeasure,
            Math.min(score.totalMeasures, Math.round(cmd.loopEndMeasure))
          );
        }
        if (pb.mode === 'room_wait' && steps && !pb.loopEnabled && pb.waitLoopWrap) {
          pb.waitLoopWrap = false;
          pb.stepTimeMs = Math.max(pb.positionMs, steps[pb.stepIndex]?.timeMs ?? score.durationMs);
        }
        break;
      }

      case 'set_count_in': {
        pb.countInBeforePlay = Boolean(cmd.countInBeforePlay);
        break;
      }

      case 'set_mode': {
        if (pb.isPlaying) {
          pb.positionMs = computeSyncedScorePositionMs(pb, score, now);
          pb.isPlaying = false;
        }
        pb.mode = cmd.mode === 'room_wait' ? 'room_wait' : 'sync';
        pb.waitLoopWrap = false;
        pb.anchorServerTime = now;
        pb.stepReadyMembers = {};
        if (pb.mode === 'room_wait') {
          const steps = this.getCollaborativeSteps(room, score);
          const idx = steps.findIndex((s) => s.timeMs >= pb.positionMs - 10);
          pb.stepIndex = idx >= 0 ? idx : 0;
          pb.stepTimeMs = steps[pb.stepIndex]?.timeMs ?? 0;
          pb.positionMs = pb.stepTimeMs;
          systemMessage = this.makeSystemMessage(`${member.nickname} 啟用了「全房共等（流暢下落步進）」合奏模式`);
          this.pushChat(room, systemMessage);
        } else {
          systemMessage = this.makeSystemMessage(`${member.nickname} 切換回「一般同步跟彈」模式`);
          this.pushChat(room, systemMessage);
        }
        break;
      }

      case 'set_step': {
        const steps = this.getCollaborativeSteps(room, score);
        const clampedIdx = Math.max(0, Math.min(Math.max(0, steps.length - 1), Math.round(cmd.stepIndex)));
        pb.stepIndex = clampedIdx;
        pb.stepTimeMs = steps[clampedIdx]?.timeMs ?? 0;
        pb.positionMs = pb.stepTimeMs;
        pb.isPlaying = false;
        pb.waitLoopWrap = false;
        pb.anchorServerTime = now;
        pb.stepReadyMembers = {};
        break;
      }
    }

    return { ok: true, playback: this.clonePlayback(pb), countIn, systemMessage };
  }

  reportStepReady(
    codeRaw: string,
    memberId: string,
    stepIndex: number,
    ready: boolean
  ): RoomScorePlaybackState | null {
    const room = this.rooms.get(codeRaw.trim().toUpperCase());
    const member = room?.members.get(memberId);
    if (!room || !member || member.role !== 'performer') return null;

    const pb = room.scorePlayback;
    if (pb.mode !== 'room_wait' || pb.stepIndex !== stepIndex) return null;

    const score = pb.activeScoreId ? room.scoreData.get(pb.activeScoreId) ?? null : null;
    if (score) {
      const steps = this.getCollaborativeSteps(room, score);
      const waitState = computeRoomWaitState(pb, score, Date.now(), steps.length);
      if (waitState.isManuallyPaused) return null;
    }

    pb.stepReadyMembers[memberId] = Boolean(ready);
    this.maybeAdvanceRoomWaitStep(room);
    return this.clonePlayback(pb);
  }

  private activateScoreInternal(room: InternalRoom, scoreId: string): void {
    const score = room.scoreData.get(scoreId);
    const allowAllControl = room.scorePlayback.allowAllControl;
    const countInBeforePlay = room.scorePlayback.countInBeforePlay;

    room.scoreTrackAssignments.clear();
    room.scorePlayback = {
      ...createDefaultPlaybackState(),
      activeScoreId: scoreId,
      loopStartMeasure: 1,
      loopEndMeasure: Math.min(4, score?.totalMeasures ?? 1),
      allowAllControl,
      countInBeforePlay,
      anchorServerTime: Date.now(),
    };

    if (score && score.tracks.length > 0) {
      const steps = buildScoreSteps(score, [], false);
      room.scorePlayback.stepTimeMs = steps[0]?.timeMs ?? 0;
    }
  }

  private getCollaborativeSteps(room: InternalRoom, score: ParsedScore) {
    const unionTracks = new Set<string>();
    for (const [mId, tIds] of room.scoreTrackAssignments.entries()) {
      const m = room.members.get(mId);
      if (m && m.role === 'performer') {
        for (const tid of tIds) unionTracks.add(tid);
      }
    }
    return buildScoreSteps(score, Array.from(unionTracks), false);
  }

  private maybeAdvanceRoomWaitStep(room: InternalRoom): void {
    const pb = room.scorePlayback;
    if (pb.mode !== 'room_wait' || !pb.activeScoreId) return;
    const score = room.scoreData.get(pb.activeScoreId);
    if (!score) return;

    const steps = this.getCollaborativeSteps(room, score);
    if (steps.length === 0) return;

    const currentStep = steps[pb.stepIndex];
    if (!currentStep) return;

    const stepTrackIds = new Set(currentStep.notes.map((n) => n.trackId));
    // Exclude temporarily reconnecting performers so a hibernated tab does not block online players
    const performers = Array.from(room.members.values()).filter(
      (m) => m.role === 'performer' && m.connectionStatus !== 'reconnecting'
    );
    if (performers.length === 0) return;

    // Required performers = performers whose claimed tracks have notes at this step.
    // If nobody claimed tracks yet, all performers participate.
    let requiredPerformers = performers.filter((p) => {
      const assigned = room.scoreTrackAssignments.get(p.id);
      return assigned && assigned.some((tid) => stepTrackIds.has(tid));
    });
    if (requiredPerformers.length === 0) {
      requiredPerformers = performers;
    }

    const allReady = requiredPerformers.every((p) => pb.stepReadyMembers[p.id] === true);
    if (!allReady) return;

    const now = Date.now();
    const waitState = computeRoomWaitState(pb, score, now, steps.length);
    const curPos = waitState.positionMs;
    const stillBeforeWrap = Boolean(pb.waitLoopWrap && !waitState.hasWrapped);

    // Advance step by starting a smooth flow segment to the next target (respecting loop & song tail)
    const nextIdx = pb.stepIndex + 1;
    if (pb.loopEnabled && score.measures.length > 0) {
      const bounds = getLoopBoundsMs(score, pb.loopStartMeasure, pb.loopEndMeasure);
      if (nextIdx >= steps.length || steps[nextIdx].timeMs >= bounds.endMs) {
        const loopStartStep = steps.findIndex(
          (s) => s.timeMs >= bounds.startMs && s.timeMs < bounds.endMs
        );
        if (loopStartStep >= 0) {
          pb.positionMs = curPos;
          pb.anchorServerTime = now;
          pb.stepIndex = loopStartStep;
          pb.stepTimeMs = steps[loopStartStep].timeMs;
          pb.waitLoopWrap = true;
          pb.isPlaying = true;
          pb.stepReadyMembers = {};
          return;
        }
        // Loop window contains no notes: sit cleanly at loop start
        pb.positionMs = bounds.startMs;
        pb.anchorServerTime = now;
        pb.stepIndex = steps.length;
        pb.stepTimeMs = bounds.startMs;
        pb.waitLoopWrap = false;
        pb.isPlaying = false;
        pb.stepReadyMembers = {};
        return;
      }

      pb.positionMs = curPos;
      pb.anchorServerTime = now;
      pb.stepIndex = nextIdx;
      pb.stepTimeMs = steps[nextIdx].timeMs;
      pb.waitLoopWrap = stillBeforeWrap;
      pb.isPlaying = true;
      pb.stepReadyMembers = {};
      return;
    }

    if (nextIdx >= steps.length) {
      // Flow out the final long note tail to score.durationMs, then stop cleanly at end
      const endMs = Math.max(curPos, score.durationMs);
      pb.positionMs = curPos;
      pb.anchorServerTime = now;
      pb.stepIndex = steps.length;
      pb.stepTimeMs = endMs;
      pb.waitLoopWrap = false;
      pb.isPlaying = endMs > curPos + 1;
      pb.stepReadyMembers = {};
      return;
    }

    pb.positionMs = curPos;
    pb.anchorServerTime = now;
    pb.stepIndex = nextIdx;
    pb.stepTimeMs = steps[nextIdx].timeMs;
    pb.waitLoopWrap = false;
    pb.isPlaying = true;
    pb.stepReadyMembers = {};
  }

  private clonePlayback(pb: RoomScorePlaybackState): RoomScorePlaybackState {
    return {
      ...pb,
      stepReadyMembers: { ...pb.stepReadyMembers },
    };
  }

  private toTrackAssignmentsRecord(room: InternalRoom): Record<string, string[]> {
    const out: Record<string, string[]> = {};
    for (const [mId, tracks] of room.scoreTrackAssignments.entries()) {
      out[mId] = [...tracks];
    }
    return out;
  }

  private toScoreState(room: InternalRoom): RoomScoreState {
    return {
      queue: room.scoreQueue.map((item) => ({ ...item })),
      activeScoreId: room.scorePlayback.activeScoreId,
      playback: this.clonePlayback(room.scorePlayback),
      trackAssignments: this.toTrackAssignmentsRecord(room),
    };
  }

  private toSummary(room: InternalRoom): RoomSummary {
    const members = Array.from(room.members.values());
    const performers = members.filter((m) => m.role === 'performer');
    return {
      code: room.code,
      name: room.settings.name,
      isPublic: room.settings.isPublic,
      hasPassword: room.settings.hasPassword,
      isLocked: room.settings.isLocked,
      memberCount: members.length,
      performerCount: performers.length,
      maxPlayers: room.settings.maxPlayers,
      instruments: performers.map((p) => p.instrument),
      createdAt: room.createdAt,
    };
  }

  private toFullState(room: InternalRoom, selfId: string): RoomFullState {
    return {
      code: room.code,
      settings: { ...room.settings },
      selfId,
      resumeToken: room.memberResumeTokens.get(selfId),
      members: Array.from(room.members.values()).map((m) => ({ ...m })),
      metronome: { ...room.metronome },
      readyCheck: room.readyCheck
        ? { ...room.readyCheck, responses: { ...room.readyCheck.responses } }
        : null,
      chatHistory: [...room.chatHistory],
      score: this.toScoreState(room),
      soundfont: { ...room.soundfont },
      serverTime: Date.now(),
    };
  }
}
