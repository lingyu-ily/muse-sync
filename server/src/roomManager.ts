import crypto from 'node:crypto';
import {
  getInstrument,
  isValidInstrumentId,
  type ChatMessage,
  type CountInState,
  type FfxivInstrumentId,
  type MemberRole,
  type MemberState,
  type MetronomeState,
  type ReadyCheckState,
  type RoomFullState,
  type RoomSettings,
  type RoomSummary,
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
const READY_CHECK_DURATION_MS = 20_000;
const EMPTY_ROOM_TTL_MS = 60_000;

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
  instrument?: FfxivInstrumentId;
  role?: MemberRole;
}

interface InternalRoom {
  code: string;
  settings: RoomSettings;
  passwordSalt: string | null;
  passwordHash: string | null;
  members: Map<string, MemberState>;
  metronome: MetronomeState;
  readyCheck: ReadyCheckState | null;
  readyCheckTimer: ReturnType<typeof setTimeout> | null;
  chatHistory: ChatMessage[];
  createdAt: number;
  emptySince: number | null;
  nextColorIndex: number;
}

export interface RoomManagerOptions {
  maxRooms?: number;
  defaultMaxPlayers?: number;
  onReadyCheckExpired?: (code: string, readyCheck: ReadyCheckState | null, sysMsg: ChatMessage) => void;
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

export class RoomManager {
  private readonly rooms = new Map<string, InternalRoom>();
  private readonly maxRooms: number;
  private readonly defaultMaxPlayers: number;
  private readonly onReadyCheckExpired?: RoomManagerOptions['onReadyCheckExpired'];
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: RoomManagerOptions = {}) {
    this.maxRooms = Math.max(1, options.maxRooms ?? 100);
    this.defaultMaxPlayers = Math.max(2, Math.min(16, options.defaultMaxPlayers ?? 8));
    this.onReadyCheckExpired = options.onReadyCheckExpired;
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
      if (room.readyCheckTimer) {
        clearTimeout(room.readyCheckTimer);
        room.readyCheckTimer = null;
      }
    }
  }

  cleanupEmptyRooms(now = Date.now()): number {
    let removed = 0;
    for (const [code, room] of this.rooms.entries()) {
      if (room.members.size === 0 && room.emptySince !== null && now - room.emptySince >= EMPTY_ROOM_TTL_MS) {
        if (room.readyCheckTimer) clearTimeout(room.readyCheckTimer);
        this.rooms.delete(code);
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
      metronome: {
        enabled: false,
        bpm: 120,
        beatsPerBar: 4,
        anchorServerTime: Date.now(),
      },
      readyCheck: null,
      readyCheckTimer: null,
      chatHistory: [],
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
    | { ok: true; state: RoomFullState; member: MemberState; systemMessage: ChatMessage }
    | { ok: false; code: string; message: string } {
    const code = input.code.trim().toUpperCase();
    const room = this.rooms.get(code);
    if (!room) {
      return { ok: false, code: 'ROOM_NOT_FOUND', message: '找不到此房間，請確認房間代碼是否正確。' };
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
    const role: MemberRole = input.role === 'listener' ? 'listener' : 'performer';
    const color = MEMBER_COLORS[room.nextColorIndex % MEMBER_COLORS.length];
    room.nextColorIndex++;

    const member: MemberState = {
      id: memberId,
      nickname: sanitizeNickname(input.nickname),
      instrument,
      role,
      isHost,
      color,
      pingMs: 0,
    };

    room.members.set(memberId, member);
    room.emptySince = null;

    const inst = getInstrument(instrument);
    const sysMsg = this.makeSystemMessage(
      `${member.nickname} 加入了房間（${role === 'listener' ? '聽眾' : inst.nameZh}）`
    );
    this.pushChat(room, sysMsg);

    return {
      ok: true,
      state: this.toFullState(room, memberId),
      member,
      systemMessage: sysMsg,
    };
  }

  leaveRoom(
    codeRaw: string,
    memberId: string
  ): {
    member?: MemberState;
    newHost?: MemberState;
    systemMessage?: ChatMessage;
    roomEmpty: boolean;
  } {
    const code = codeRaw.trim().toUpperCase();
    const room = this.rooms.get(code);
    if (!room) return { roomEmpty: true };

    const member = room.members.get(memberId);
    if (!member) return { roomEmpty: room.members.size === 0 };

    room.members.delete(memberId);

    if (room.readyCheck && room.readyCheck.active) {
      delete room.readyCheck.responses[memberId];
    }

    let newHost: MemberState | undefined;
    if (member.isHost && room.members.size > 0) {
      const next = room.members.values().next().value;
      if (next) {
        next.isHost = true;
        newHost = next;
      }
    }

    if (room.members.size === 0) {
      room.emptySince = Date.now();
      room.metronome.enabled = false;
      if (room.readyCheckTimer) {
        clearTimeout(room.readyCheckTimer);
        room.readyCheckTimer = null;
      }
      room.readyCheck = null;
    }

    const sysText = newHost
      ? `${member.nickname} 離開了房間，房主已移交給 ${newHost.nickname}`
      : `${member.nickname} 離開了房間`;
    const systemMessage = this.makeSystemMessage(sysText);
    this.pushChat(room, systemMessage);

    return {
      member,
      newHost,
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

    room.members.delete(targetId);
    const systemMessage = this.makeSystemMessage(`${target.nickname} 已被房主移出房間`);
    this.pushChat(room, systemMessage);
    return { ok: true, kicked: target, systemMessage };
  }

  transferHost(
    codeRaw: string,
    actorId: string,
    targetId: string
  ): { ok: true; oldHost: MemberState; newHost: MemberState; systemMessage: ChatMessage } | { ok: false; message: string } {
    const room = this.rooms.get(codeRaw.trim().toUpperCase());
    const actor = room?.members.get(actorId);
    const target = room?.members.get(targetId);
    if (!room || !actor || !target) return { ok: false, message: '找不到成員' };
    if (!actor.isHost) return { ok: false, message: '僅有房主可以轉移房主權限' };
    if (actorId === targetId) return { ok: false, message: '你已經是房主' };

    actor.isHost = false;
    target.isHost = true;
    const systemMessage = this.makeSystemMessage(`${actor.nickname} 將房主權限移交給 ${target.nickname}`);
    this.pushChat(room, systemMessage);
    return { ok: true, oldHost: actor, newHost: target, systemMessage };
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
      members: Array.from(room.members.values()).map((m) => ({ ...m })),
      metronome: { ...room.metronome },
      readyCheck: room.readyCheck
        ? { ...room.readyCheck, responses: { ...room.readyCheck.responses } }
        : null,
      chatHistory: [...room.chatHistory],
      serverTime: Date.now(),
    };
  }
}
