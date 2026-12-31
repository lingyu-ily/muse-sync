import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SUSTAIN_RELEASE_LEVEL,
  DEFAULT_SUSTAIN_RELEASE_PRESET,
  FFXIV_INSTRUMENTS,
  INSTRUMENT_CATEGORIES,
  SUSTAIN_RELEASE_OPTIONS,
  applyRangeLimit,
  cc72ToFallbackReleaseMultiplier,
  expandInstrumentNotes,
  formatSustainReleaseStatus,
  getMatchingSustainPreset,
  getSustainReleaseCc72,
  getSustainReleaseFallbackMultiplier,
  getSustainReleaseParams,
  isValidSustainRelease,
  isValidSustainReleasePreset,
  normalizeSustainRelease,
  normalizeSustainReleasePreset,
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

  it('maps continuous sustain release (0-100) and legacy presets with instrument-aware hybrid profiles', () => {
    expect(DEFAULT_SUSTAIN_RELEASE_PRESET).toBe('medium');
    expect(DEFAULT_SUSTAIN_RELEASE_LEVEL).toBe(55);
    expect(SUSTAIN_RELEASE_OPTIONS.map((o) => [o.id, o.level])).toEqual([
      ['short', 20],
      ['medium', 55],
      ['long', 85],
    ]);

    // Legacy preset & numeric validation/migration
    expect(isValidSustainReleasePreset('short')).toBe(true);
    expect(isValidSustainReleasePreset('invalid')).toBe(false);
    expect(normalizeSustainReleasePreset('unknown')).toBe('medium');

    expect(isValidSustainRelease('short')).toBe(true);
    expect(isValidSustainRelease('medium')).toBe(true);
    expect(isValidSustainRelease('long')).toBe(true);
    expect(isValidSustainRelease(0)).toBe(true);
    expect(isValidSustainRelease(55)).toBe(true);
    expect(isValidSustainRelease(100)).toBe(true);
    expect(isValidSustainRelease(-1)).toBe(false);
    expect(isValidSustainRelease(101)).toBe(false);
    expect(isValidSustainRelease(Number.NaN)).toBe(false);
    expect(isValidSustainRelease('invalid')).toBe(false);

    expect(normalizeSustainRelease('short')).toBe(20);
    expect(normalizeSustainRelease('medium')).toBe(55);
    expect(normalizeSustainRelease('long')).toBe(85);
    expect(normalizeSustainRelease(72.6)).toBe(73);
    expect(normalizeSustainRelease(140)).toBe(100);
    expect(normalizeSustainRelease(-10)).toBe(0);
    expect(normalizeSustainRelease('unknown')).toBe(55);

    expect(getMatchingSustainPreset(20)).toBe('short');
    expect(getMatchingSustainPreset(55)).toBe('medium');
    expect(getMatchingSustainPreset(85)).toBe('long');
    expect(getMatchingSustainPreset(60)).toBeNull();
    expect(formatSustainReleaseStatus(55)).toBe('中 · 55%');
    expect(formatSustainReleaseStatus(72)).toBe('偏長 · 72%');

    // Decaying instruments (e.g. piano) receive monotonic holdDelayMs + CC72 + fallback multipliers
    const p0 = getSustainReleaseParams(0, 'piano');
    const pShort = getSustainReleaseParams(20, 'piano');
    const pMed = getSustainReleaseParams(55, 'piano');
    const pLong = getSustainReleaseParams(85, 'piano');
    const pMax = getSustainReleaseParams(100, 'piano');
    expect(pMed.profile).toBe('decaying');
    expect(p0.holdDelayMs).toBe(0);
    expect(pShort.holdDelayMs).toBeGreaterThan(p0.holdDelayMs);
    expect(pMed.holdDelayMs).toBeGreaterThan(pShort.holdDelayMs);
    expect(pLong.holdDelayMs).toBeGreaterThan(pMed.holdDelayMs);
    expect(pMax.holdDelayMs).toBeGreaterThan(pLong.holdDelayMs);
    expect(pShort.cc72Value).toBeLessThan(pMed.cc72Value);
    expect(pMed.cc72Value).toBeLessThanOrEqual(pLong.cc72Value);
    expect(pLong.cc72Value).toBeLessThanOrEqual(pMax.cc72Value);
    expect(pShort.fallbackMultiplier).toBeLessThan(pMed.fallbackMultiplier);
    expect(pMed.fallbackMultiplier).toBeLessThan(pLong.fallbackMultiplier);

    // Sustained instruments (e.g. flute, violin, electric guitar) never delay noteOff
    const fShort = getSustainReleaseParams(20, 'flute');
    const fMed = getSustainReleaseParams(55, 'flute');
    const fLong = getSustainReleaseParams(85, 'flute');
    expect(fMed.profile).toBe('sustained');
    expect(fShort.holdDelayMs).toBe(0);
    expect(fMed.holdDelayMs).toBe(0);
    expect(fLong.holdDelayMs).toBe(0);
    expect(fShort.cc72Value).toBeLessThan(fMed.cc72Value);
    expect(fMed.cc72Value).toBeLessThan(fLong.cc72Value);

    // Harp avoids runaway release boost
    const hMed = getSustainReleaseParams(55, 'harp');
    const hMax = getSustainReleaseParams(100, 'harp');
    expect(hMed.profile).toBe('harp');
    expect(hMed.cc72Value).toBe(64);
    expect(hMax.cc72Value).toBeLessThanOrEqual(124);
    expect(hMax.holdDelayMs).toBeLessThan(pMax.holdDelayMs);

    // Unpitched percussion stays neutral
    const dMax = getSustainReleaseParams(100, 'snare_drum');
    expect(dMax.profile).toBe('percussion');
    expect(dMax.holdDelayMs).toBe(0);
    expect(dMax.cc72Value).toBe(64);

    // Convenience wrappers & external MIDI CC72 helper
    expect(getSustainReleaseCc72('short', 'piano')).toBe(pShort.cc72Value);
    expect(getSustainReleaseFallbackMultiplier('long', 'piano')).toBe(pLong.fallbackMultiplier);
    expect(cc72ToFallbackReleaseMultiplier(64)).toBe(1.0);
    expect(cc72ToFallbackReleaseMultiplier(0)).toBeLessThan(1.0);
    expect(cc72ToFallbackReleaseMultiplier(127)).toBeGreaterThan(1.0);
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

  it('tracks host SoundFont & reverb, enforces host permissions, and supports one-shot force push', () => {
    const rm = new RoomManager();
    const created = rm.createRoom({ name: '音色同步測試室' });
    if (!created.ok) throw new Error('expected room');
    const code = created.room.code;

    const hostJoin = rm.joinRoom('h1', { code, nickname: '房主團長' });
    const memberJoin = rm.joinRoom('m1', { code, nickname: '隊員小明' });
    expect(hostJoin.ok && memberJoin.ok).toBe(true);

    // Non-host cannot report, force-sync, or lock
    expect(
      rm.reportHostSoundFont(code, 'm1', {
        soundfontId: 'chorium-reva',
        soundfontName: 'ChoriumRevA',
        source: 'catalog',
        reverbLevel: 1.2,
      }).ok
    ).toBe(false);
    expect(rm.triggerForceSoundFontSync(code, 'm1').ok).toBe(false);
    expect(rm.setForceSoundFontLock(code, 'm1', true).ok).toBe(false);

    // Host reports active server SoundFont + reverb
    const reported = rm.reportHostSoundFont(code, 'h1', {
      soundfontId: 'chorium-reva',
      soundfontName: 'ChoriumRevA',
      source: 'catalog',
      reverbLevel: 1.6,
    });
    expect(reported.ok).toBe(true);
    if (!reported.ok) return;
    expect(reported.changed).toBe(true);
    expect(reported.shouldForcePush).toBe(false);
    expect(reported.soundfont.soundfontId).toBe('chorium-reva');
    expect(reported.soundfont.reverbLevel).toBe(1.6);

    // New joiner receives host SoundFont state in RoomFullState
    const lateJoin = rm.joinRoom('m2', { code, nickname: '新進隊員' });
    expect(lateJoin.ok).toBe(true);
    if (lateJoin.ok) {
      expect(lateJoin.state.soundfont.soundfontId).toBe('chorium-reva');
      expect(lateJoin.state.soundfont.reverbLevel).toBe(1.6);
      expect(lateJoin.state.soundfont.forceSyncLocked).toBe(false);
    }

    // Host triggers one-shot force push
    const pushed = rm.triggerForceSoundFontSync(code, 'h1');
    expect(pushed.ok).toBe(true);
    if (pushed.ok) {
      expect(pushed.soundfont.forceSyncSeq).toBe(1);
      expect(pushed.systemMessage.text).toContain('ChoriumRevA');
      expect(pushed.systemMessage.text).toContain('160%');
    }

    // Host switching to local custom bank cannot force-sync
    rm.reportHostSoundFont(code, 'h1', {
      soundfontId: 'custom-123',
      soundfontName: '我的私藏鋼琴.sf2',
      source: 'user-custom',
      reverbLevel: 1.0,
    });
    const customPush = rm.triggerForceSoundFontSync(code, 'h1');
    expect(customPush.ok).toBe(false);
  });

  it('supports force-follow lock mode, glitch-free reverb updates, custom-bank auto-unlock, and host transfer reset', () => {
    const rm = new RoomManager();
    const created = rm.createRoom({ name: '強制跟隨測試室' });
    if (!created.ok) throw new Error('expected room');
    const code = created.room.code;

    rm.joinRoom('h1', { code, nickname: '原房主' });
    rm.joinRoom('m1', { code, nickname: '新房主候選' });

    // Enable force-follow lock with snapshot
    const locked = rm.setForceSoundFontLock(code, 'h1', true, {
      soundfontId: 'generaluser-gs',
      soundfontName: 'GeneralUser GS v2.0',
      source: 'catalog',
      reverbLevel: 0.8,
    });
    expect(locked.ok).toBe(true);
    if (!locked.ok) return;
    expect(locked.soundfont.forceSyncLocked).toBe(true);
    expect(locked.shouldForcePush).toBe(true);
    expect(locked.systemMessage?.text).toContain('強制跟隨房主音色');

    // Reverb-only update pushes to members without spamming system chat
    const reverbUpdate = rm.reportHostSoundFont(code, 'h1', {
      soundfontId: 'generaluser-gs',
      soundfontName: 'GeneralUser GS v2.0',
      source: 'catalog',
      reverbLevel: 1.4,
    });
    expect(reverbUpdate.ok).toBe(true);
    if (reverbUpdate.ok) {
      expect(reverbUpdate.shouldForcePush).toBe(true);
      expect(reverbUpdate.systemMessage).toBeUndefined();
      expect(reverbUpdate.soundfont.reverbLevel).toBe(1.4);
    }

    // Switching SoundFont while locked pushes AND posts system chat
    const sfSwitch = rm.reportHostSoundFont(code, 'h1', {
      soundfontId: 'fluidr3-gm',
      soundfontName: 'FluidR3 GM (SF3)',
      source: 'catalog',
      reverbLevel: 1.4,
    });
    expect(sfSwitch.ok).toBe(true);
    if (sfSwitch.ok) {
      expect(sfSwitch.shouldForcePush).toBe(true);
      expect(sfSwitch.systemMessage?.text).toContain('FluidR3 GM (SF3)');
    }

    // Switching to local custom bank auto-unlocks force-follow mode
    const customSwitch = rm.reportHostSoundFont(code, 'h1', {
      soundfontId: 'custom-999',
      soundfontName: 'LocalPiano.sf2',
      source: 'user-custom',
      reverbLevel: 1.0,
    });
    expect(customSwitch.ok).toBe(true);
    if (customSwitch.ok) {
      expect(customSwitch.soundfont.forceSyncLocked).toBe(false);
      expect(customSwitch.shouldForcePush).toBe(false);
      expect(customSwitch.systemMessage?.text).toContain('自動解除');
    }

    // Re-lock and then transfer host -> lock resets cleanly
    rm.setForceSoundFontLock(code, 'h1', true, {
      soundfontId: 'musescore-general',
      soundfontName: 'MuseScore General',
      source: 'catalog',
      reverbLevel: 1.0,
    });
    const transferred = rm.transferHost(code, 'h1', 'm1');
    expect(transferred.ok).toBe(true);
    if (transferred.ok) {
      expect(transferred.soundfont.forceSyncLocked).toBe(false);
      expect(transferred.soundfont.soundfontId).toBeNull();
      expect(transferred.soundfont.hostName).toBe('新房主候選');
    }
  });

  it('tracks per-member continuous sustainRelease level on join, migrates legacy presets, and shares with late joiners', () => {
    const rm = new RoomManager();
    const created = rm.createRoom({ name: '延音同步測試室' });
    if (!created.ok) throw new Error('expected room');
    const code = created.room.code;

    // Default when omitted -> 55 (medium)
    const p1 = rm.joinRoom('p1', { code, nickname: '鋼琴手' });
    expect(p1.ok).toBe(true);
    if (!p1.ok) return;
    expect(p1.member.sustainRelease).toBe(55);

    // Legacy preset on join -> normalized to 85
    const p2 = rm.joinRoom('p2', { code, nickname: '豎琴手', sustainRelease: 'long' });
    expect(p2.ok).toBe(true);
    if (!p2.ok) return;
    expect(p2.member.sustainRelease).toBe(85);

    // Redundant update returns null (no broadcast spam)
    expect(rm.setSustainRelease(code, 'p1', 55)).toBeNull();
    expect(rm.setSustainRelease(code, 'p1', 'medium')).toBeNull();

    // Valid continuous update returns updated MemberState
    const updated = rm.setSustainRelease(code, 'p1', 72);
    expect(updated).not.toBeNull();
    expect(updated?.sustainRelease).toBe(72);

    // Legacy preset update also works seamlessly
    const updatedPreset = rm.setSustainRelease(code, 'p1', 'short');
    expect(updatedPreset?.sustainRelease).toBe(20);

    // Invalid values ignored
    expect(rm.setSustainRelease(code, 'p1', 'invalid' as 'short')).toBeNull();
    expect(rm.setSustainRelease(code, 'p1', -5)).toBeNull();
    expect(rm.setSustainRelease(code, 'p1', 120)).toBeNull();

    // Late joiner receives current numeric levels for all existing members
    const p3 = rm.joinRoom('p3', { code, nickname: '新聽眾', role: 'listener' });
    expect(p3.ok).toBe(true);
    if (!p3.ok) return;
    const byId = new Map(p3.state.members.map((m) => [m.id, m]));
    expect(byId.get('p1')?.sustainRelease).toBe(20);
    expect(byId.get('p2')?.sustainRelease).toBe(85);
    expect(byId.get('p3')?.sustainRelease).toBe(55);
  });

  it('tracks per-member active SoundFont name on join, updates silently with deduplication, and shares with late joiners', () => {
    const rm = new RoomManager();
    const created = rm.createRoom({ name: '成員音色顯示測試室' });
    if (!created.ok) throw new Error('expected room');
    const code = created.room.code;

    // Default when omitted -> null fields
    const m1 = rm.joinRoom('m1', { code, nickname: '房主' });
    expect(m1.ok).toBe(true);
    if (!m1.ok) return;
    expect(m1.member.soundfontId).toBeNull();
    expect(m1.member.soundfontName).toBeNull();
    expect(m1.member.soundfontSource).toBeNull();

    // Joining with a catalog SoundFont pre-populates MemberState
    const m2 = rm.joinRoom('m2', {
      code,
      nickname: '長笛手',
      soundfontId: 'musescore-general',
      soundfontName: '  MuseScore   General ',
      soundfontSource: 'catalog',
    });
    expect(m2.ok).toBe(true);
    if (!m2.ok) return;
    expect(m2.member.soundfontId).toBe('musescore-general');
    expect(m2.member.soundfontName).toBe('MuseScore General');
    expect(m2.member.soundfontSource).toBe('catalog');

    // Joining with fallback synth normalizes soundfontId to null and applies default fallback name if omitted
    const m3 = rm.joinRoom('m3', {
      code,
      nickname: '聽眾甲',
      role: 'listener',
      soundfontSource: 'fallback',
    });
    expect(m3.ok).toBe(true);
    if (!m3.ok) return;
    expect(m3.member.soundfontId).toBeNull();
    expect(m3.member.soundfontName).toBe('內建 Web Audio 備援合成器');
    expect(m3.member.soundfontSource).toBe('fallback');

    const chatCountBefore = m3.state.chatHistory.length;

    // Updating m1 to a custom SoundFont returns updated MemberState without adding chat spam
    const updated1 = rm.setSoundFont(code, 'm1', {
      soundfontId: 'custom-piano',
      soundfontName: 'GrandPiano.sf2',
      soundfontSource: 'user-custom',
    });
    expect(updated1).not.toBeNull();
    expect(updated1?.soundfontId).toBe('custom-piano');
    expect(updated1?.soundfontName).toBe('GrandPiano.sf2');
    expect(updated1?.soundfontSource).toBe('user-custom');

    // Redundant update returns null (deduplication)
    expect(
      rm.setSoundFont(code, 'm1', {
        soundfontId: 'custom-piano',
        soundfontName: 'GrandPiano.sf2',
        soundfontSource: 'user-custom',
      })
    ).toBeNull();

    // Switching to another catalog SoundFont works
    const updated2 = rm.setSoundFont(code, 'm2', {
      soundfontId: 'generaluser-gs',
      soundfontName: 'GeneralUser GS v2.0',
      soundfontSource: 'catalog',
    });
    expect(updated2?.soundfontName).toBe('GeneralUser GS v2.0');

    // Late joiner sees all members' active SoundFont names and no extra system chat messages were emitted
    const m4 = rm.joinRoom('m4', { code, nickname: '晚到的團員' });
    expect(m4.ok).toBe(true);
    if (!m4.ok) return;
    // Only m4's own join message should be added beyond chatCountBefore
    expect(m4.state.chatHistory.length).toBe(chatCountBefore + 1);

    const byId = new Map(m4.state.members.map((m) => [m.id, m]));
    expect(byId.get('m1')?.soundfontName).toBe('GrandPiano.sf2');
    expect(byId.get('m1')?.soundfontSource).toBe('user-custom');
    expect(byId.get('m2')?.soundfontName).toBe('GeneralUser GS v2.0');
    expect(byId.get('m3')?.soundfontName).toBe('內建 Web Audio 備援合成器');
    expect(byId.get('m3')?.soundfontSource).toBe('fallback');
    expect(byId.get('m4')?.soundfontName).toBeNull();
  });

  it('preserves seat, host role, and bypasses password/lock/full during grace period without chat spam', () => {
    const rm = new RoomManager({ disconnectGraceMs: 180_000 });
    const created = rm.createRoom({
      name: '掛房保活測試',
      isPublic: false,
      password: 'secret',
      maxPlayers: 2,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const code = created.room.code;

    const host = rm.joinRoom('h1', {
      code,
      nickname: '房主',
      password: 'secret',
      instrument: 'piano',
      role: 'performer',
    });
    const guest = rm.joinRoom('g1', {
      code,
      nickname: '團員',
      password: 'secret',
      role: 'listener',
    });
    expect(host.ok && guest.ok).toBe(true);
    if (!host.ok || !guest.ok) return;

    const hostToken = host.state.resumeToken;
    expect(typeof hostToken).toBe('string');
    expect(hostToken!.length).toBeGreaterThan(10);

    // Host locks room (now locked AND at maxPlayers=2 AND password-protected)
    rm.updateSettings(code, 'h1', { isLocked: true });
    const chatCountBeforeDisconnect = rm.joinRoom('dup-check', {
      code,
      nickname: '複製分頁',
      resumeToken: hostToken,
    });
    // Duplicated tab presenting an actively-online seat's token MUST NOT hijack it
    expect(chatCountBeforeDisconnect.ok).toBe(false);
    if (!chatCountBeforeDisconnect.ok) {
      expect(chatCountBeforeDisconnect.code).toBe('ROOM_LOCKED');
    }

    // Host's tab is frozen/disconnected -> enters grace period, keeps host crown
    const grace = rm.markMemberDisconnected(code, 'h1');
    expect(grace.mode).toBe('grace');
    if (grace.mode === 'grace') {
      expect(grace.member.isHost).toBe(true);
      expect(grace.member.connectionStatus).toBe('reconnecting');
    }
    expect(rm.getMember(code, 'h1')?.isHost).toBe(true);
    expect(rm.getMember(code, 'g1')?.isHost).toBe(false);

    // Host cannot be manually transferred to a reconnecting member
    // (First test in reverse by putting g1 in grace too, or verify h1 resumes cleanly)
    const resumed = rm.joinRoom('new-socket-id', {
      code,
      nickname: '房主',
      resumeToken: hostToken,
      // Intentionally omit password to simulate hard tab discard/reload
    });
    expect(resumed.ok).toBe(true);
    if (!resumed.ok) return;

    expect(resumed.resumed).toBe(true);
    expect(resumed.memberId).toBe('h1');
    expect(resumed.state.selfId).toBe('h1');
    expect(resumed.member.isHost).toBe(true);
    expect(resumed.member.connectionStatus).toBe('online');
    expect(resumed.systemMessage).toBeUndefined();
    // No extra leave/join chat messages were emitted during disconnect & resume
    const joinLeaveMsgs = resumed.state.chatHistory.filter(
      (m) => m.text.includes('離開了房間') || m.text.includes('加入了房間')
    );
    expect(joinLeaveMsgs).toHaveLength(2); // only initial host + guest joins

    rm.stopCleanupLoop();
  });

  it('expires grace period, transfers host preferentially to online members, and allows kicking reconnecting members', async () => {
    const expiredEvents: string[] = [];
    const rm = new RoomManager({
      disconnectGraceMs: 40,
      onMemberGraceExpired: (evt) => {
        expiredEvents.push(`${evt.memberId}->${evt.newHost?.id ?? 'none'}`);
      },
    });
    const created = rm.createRoom({ name: '逾時與踢人測試', maxPlayers: 4 });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const code = created.room.code;

    const h1 = rm.joinRoom('h1', { code, nickname: '原房主' });
    const m2 = rm.joinRoom('m2', { code, nickname: '休眠二號' });
    const m3 = rm.joinRoom('m3', { code, nickname: '在線三號' });
    expect(h1.ok && m2.ok && m3.ok).toBe(true);
    if (!h1.ok || !m2.ok || !m3.ok) return;

    // Put m2 into grace period -> host cannot transfer to reconnecting m2, but can kick m2
    rm.markMemberDisconnected(code, 'm2');
    const badTransfer = rm.transferHost(code, 'h1', 'm2');
    expect(badTransfer.ok).toBe(false);

    // Kick m2 while in grace period -> m2 is removed and its token is invalidated
    const kicked = rm.kickMember(code, 'h1', 'm2');
    expect(kicked.ok).toBe(true);
    expect(rm.getMember(code, 'm2')).toBeNull();

    // Re-add m4 in grace period before m3 (order: h1, m3 online, m4 reconnecting -> test m4 before m3)
    const m4 = rm.joinRoom('m4', { code, nickname: '在線四號' });
    expect(m4.ok).toBe(true);

    // Put h1 into grace period and let it expire -> host transfers to online m3
    rm.markMemberDisconnected(code, 'h1');
    await new Promise((r) => setTimeout(r, 90));

    expect(rm.getMember(code, 'h1')).toBeNull();
    expect(rm.getMember(code, 'm3')?.isHost).toBe(true);
    expect(expiredEvents).toEqual(['h1->m3']);

    rm.stopCleanupLoop();
  });
});
