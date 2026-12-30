import { describe, expect, it } from 'vitest';
import {
  FFXIV_INSTRUMENTS,
  INSTRUMENT_CATEGORIES,
  applyRangeLimit,
  expandInstrumentNotes,
  resolveVelocity,
} from '@muse-sync/shared';
import { RoomManager } from '../roomManager.js';

describe('FFXIV Instruments & Velocity Engine (shared)', () => {
  it('contains all 28 FFXIV Bard Performance instruments across 6 categories', () => {
    expect(FFXIV_INSTRUMENTS).toHaveLength(28);
    expect(INSTRUMENT_CATEGORIES).toHaveLength(6);

    const ids = new Set(FFXIV_INSTRUMENTS.map((i) => i.id));
    expect(ids.size).toBe(28);
    expect(ids.has('harp')).toBe(true);
    expect(ids.has('guitar_power_chords')).toBe(true);
    expect(ids.has('bongo')).toBe(true);
    expect(ids.has('double_bass')).toBe(true);
  });

  it('expands electric guitar power chords into root + fifth + octave', () => {
    expect(expandInstrumentNotes('guitar_power_chords', 48)).toEqual([48, 55, 60]);
    expect(expandInstrumentNotes('guitar_power_chords', 120)).toEqual([120, 127]);
    expect(expandInstrumentNotes('piano', 60)).toEqual([60]);
  });

  it('maps percussion instruments to authentic GM drum notes', () => {
    const snareNotes = expandInstrumentNotes('snare_drum', 60);
    expect(snareNotes).toHaveLength(1);
    expect([37, 38, 40]).toContain(snareNotes[0]);
  });

  it('enforces FFXIV 3-octave range limit (C3-C6 / 48-84) when enabled', () => {
    expect(applyRangeLimit(60, true)).toBe(60);
    expect(applyRangeLimit(48, true)).toBe(48);
    expect(applyRangeLimit(84, true)).toBe(84);
    expect(applyRangeLimit(47, true, 'ignore')).toBeNull();
    expect(applyRangeLimit(85, true, 'ignore')).toBeNull();
    expect(applyRangeLimit(36, true, 'fold')).toBe(48);
    expect(applyRangeLimit(36, false)).toBe(36);
  });

  it('respects toggleable velocity sensitivity and velocity curves', () => {
    // Velocity disabled -> always fixedVelocity
    expect(resolveVelocity(25, { enabled: false, fixedVelocity: 92, curve: 'linear' })).toBe(92);
    expect(resolveVelocity(127, { enabled: false, fixedVelocity: 92, curve: 'hard' })).toBe(92);
    // Note off (0) remains 0
    expect(resolveVelocity(0, { enabled: false, fixedVelocity: 92, curve: 'linear' })).toBe(0);

    // Velocity enabled -> linear, soft (louder), hard (quieter at mid range)
    const lin = resolveVelocity(64, { enabled: true, fixedVelocity: 100, curve: 'linear' });
    const soft = resolveVelocity(64, { enabled: true, fixedVelocity: 100, curve: 'soft' });
    const hard = resolveVelocity(64, { enabled: true, fixedVelocity: 100, curve: 'hard' });
    expect(lin).toBe(64);
    expect(soft).toBeGreaterThan(lin);
    expect(hard).toBeLessThan(lin);
  });
});

describe('RoomManager', () => {
  it('creates public rooms, validates passwords, and enforces capacity/locks', () => {
    const rm = new RoomManager({ maxRooms: 5, defaultMaxPlayers: 2 });
    const created = rm.createRoom({ name: '森都音樂會', isPublic: true, password: 'eorzea', maxPlayers: 2 });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const code = created.room.code;
    expect(created.room.hasPassword).toBe(true);

    // Wrong password rejected
    const badJoin = rm.joinRoom('u1', { code, nickname: '吟遊詩人A', password: 'wrong' });
    expect(badJoin.ok).toBe(false);

    // Correct password joins as host
    const u1 = rm.joinRoom('u1', { code, nickname: '吟遊詩人A', password: 'eorzea', instrument: 'harp' });
    expect(u1.ok).toBe(true);
    if (!u1.ok) return;
    expect(u1.member.isHost).toBe(true);

    // Room appears in public lobby once occupied
    const lobby = rm.listPublicRooms();
    expect(lobby).toHaveLength(1);
    expect(lobby[0].code).toBe(code);

    // Second player joins
    const u2 = rm.joinRoom('u2', { code, nickname: '騎士B', password: 'eorzea', instrument: 'piano' });
    expect(u2.ok).toBe(true);

    // Third player blocked by capacity
    const u3 = rm.joinRoom('u3', { code, nickname: '白魔C', password: 'eorzea' });
    expect(u3.ok).toBe(false);
    if (!u3.ok) expect(u3.code).toBe('ROOM_FULL');
  });

  it('prevents listeners from performing and transfers host automatically on leave', () => {
    const rm = new RoomManager();
    const created = rm.createRoom({ name: '利姆薩海邊合奏', isPublic: true });
    if (!created.ok) throw new Error('expected room');
    const code = created.room.code;

    rm.joinRoom('host1', { code, nickname: '團長', role: 'performer' });
    rm.joinRoom('guest2', { code, nickname: '聽眾小明', role: 'listener' });

    expect(rm.canPerform(code, 'host1')).not.toBeNull();
    expect(rm.canPerform(code, 'guest2')).toBeNull();

    // Non-host cannot lock room
    const forbidden = rm.updateSettings(code, 'guest2', { isLocked: true });
    expect(forbidden.ok).toBe(false);

    // Host leaves -> guest2 becomes host
    const leaveRes = rm.leaveRoom(code, 'host1');
    expect(leaveRes.newHost?.id).toBe('guest2');

    // Now guest2 can lock room
    const allowed = rm.updateSettings(code, 'guest2', { isLocked: true });
    expect(allowed.ok).toBe(true);
    expect(rm.joinRoom('latecomer', { code, nickname: '遲到者' }).ok).toBe(false);
  });

  it('completes Ready Check when all performers respond', () => {
    const rm = new RoomManager();
    const created = rm.createRoom({ name: '準備確認測試' });
    if (!created.ok) throw new Error('expected room');
    const code = created.room.code;

    rm.joinRoom('p1', { code, nickname: 'P1', role: 'performer' });
    rm.joinRoom('p2', { code, nickname: 'P2', role: 'performer' });
    rm.joinRoom('l1', { code, nickname: 'L1', role: 'listener' });

    const rc = rm.startReadyCheck(code, 'p1');
    expect(rc.ok).toBe(true);

    // Listener isn't required; once p2 responds ready, all performers are ready!
    const res = rm.respondReadyCheck(code, 'p2', true);
    expect(res).not.toBeNull();
    expect(res?.allReady).toBe(true);
  });
});
