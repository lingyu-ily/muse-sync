import { describe, expect, it } from 'vitest';
import {
  SAMPLE_JIANPU_TEXT,
  parseJianpuText,
  updateJianpuHeader,
  validateJianpuText,
} from '@muse-sync/shared';
import { RoomManager } from '../roomManager.js';
import { JianpuPreviewCache } from '../score/jianpuPreviewCache.js';

describe('Jianpu Text IR Parser & Validator', () => {
  it('parses core pitches, accidentals, octaves, underlines, dots, dashes, and rests', () => {
    const text = `
title: 基本語法測試
key: 1=G
time: 4/4
tempo: 80

| 1 2 3 5 | #4 b7 1' 5, | 1_ 2_ 3__ 4__ 5_ 6. 0_ | 1 - - - |
`;
    const result = parseJianpuText(text, {
      id: 'jp-1',
      fallbackTitle: 'fallback',
      sourceFormat: 'jianpu_text',
    });

    expect(result.score.title).toBe('基本語法測試');
    expect(result.score.defaultBpm).toBe(80);
    expect(result.score.totalMeasures).toBe(4);
    expect(result.score.keySignatures[0].fifths).toBe(1); // 1=G -> +1 fifth
    expect(result.score.tracks).toHaveLength(1);

    const notes = result.score.tracks[0].notes;
    // In 1=G, anchor is G4 (MIDI 67): 1=67, 2=69, 3=71, 5=74
    expect(notes.slice(0, 4).map((n) => n.midi)).toEqual([67, 69, 71, 74]);
    // #4 = C#5 (73), b7 = F5 (77), 1' = G5 (79), 5, = D4 (62)
    expect(notes.slice(4, 8).map((n) => n.midi)).toEqual([73, 77, 79, 62]);
    // Last note "1 - - -" is 4 quarter notes = 1920 ticks
    expect(notes[notes.length - 1].durationTicks).toBe(1920);
  });

  it('splits paired RH / LH lines into two tracks with staff 1 & 2 and parses stacked chords', () => {
    const result = parseJianpuText(SAMPLE_JIANPU_TEXT, {
      id: 'jp-two-hand',
      fallbackTitle: 'fallback',
      sourceFormat: 'jianpu_text',
    });

    expect(result.score.tracks).toHaveLength(2);
    expect(result.score.tracks[0].name).toContain('右手');
    expect(result.score.tracks[0].notes.every((n) => n.staff === 1)).toBe(true);
    expect(result.score.tracks[1].name).toContain('左手');
    expect(result.score.tracks[1].notes.every((n) => n.staff === 2)).toBe(true);

    // Last bar in LH has stacked chord (1, 5,) - - 0 -> two simultaneous notes at same startTick
    const lhNotes = result.score.tracks[1].notes;
    const lastTwo = lhNotes.slice(-2);
    expect(lastTwo[0].startTick).toBe(lastTwo[1].startTick);
    expect(lastTwo[0].durationTicks).toBe(1440); // 3 beats
  });

  it('merges cross-bar ties, expands basic repeats, and handles mid-song modulation & triplets/grace notes', () => {
    const text = `
key: 1=C
time: 4/4
tempo: 120

| ||: 1 2 3 5 ~ | 5 3[1_ 2_ 3_] {6__}5 - :||
[key: 1=D]
[time: 3/4]
| 1 2 3 |
`;
    const result = parseJianpuText(text, {
      id: 'jp-adv',
      fallbackTitle: 'adv',
      sourceFormat: 'pdf',
    });

    // 2 bars repeated twice (4 bars) + 1 modulated 3/4 bar = 5 measures total
    expect(result.score.totalMeasures).toBe(5);
    expect(result.score.keySignatures).toHaveLength(2);
    expect(result.score.keySignatures[1]).toMatchObject({ measure: 5, fifths: 2 });
    expect(result.score.timeSignatures).toHaveLength(2);
    expect(result.score.timeSignatures[1]).toMatchObject({ measure: 5, numerator: 3, denominator: 4 });

    // First bar beat 4 "5 ~" merged with bar 2 beat 1 "5" -> durationTicks = 960
    const notes = result.score.tracks[0].notes;
    const tiedG4 = notes.find((n) => n.measure === 1 && n.midi === 67);
    expect(tiedG4?.durationTicks).toBe(960);

    // Last bar in 1=D: 1=D4(62), 2=E4(64), 3=F#4(66)
    expect(notes.slice(-3).map((n) => n.midi)).toEqual([62, 64, 66]);
  });

  it('reports non-fatal beat mismatch warnings and updates header directives cleanly', () => {
    const text = `title: 測試\nkey: 1=C\ntime: 4/4\ntempo: 100\n\n| 1 2 3 |\n`;
    const val = validateJianpuText(text);
    expect(val.valid).toBe(true);
    expect(val.warnings.length).toBeGreaterThan(0);
    expect(val.warnings[0].message).toContain('3 / 4 拍');

    const updated = updateJianpuHeader(text, { key: '1=bB', tempo: 72 });
    expect(updated).toContain('key: 1=bB');
    expect(updated).toContain('tempo: 72');
    const val2 = validateJianpuText(updated);
    expect(val2.keyLabel).toBe('1=bB');
    expect(val2.bpm).toBe(72);
  });
});

describe('JianpuPreviewCache & RoomManager Revision Sync', () => {
  it('enforces per-score cap, global LRU eviction, and room cleanup', () => {
    const cache = new JianpuPreviewCache({
      maxPerScoreBytes: 1000,
      maxTotalBytes: 1500,
    });

    const p1 = cache.set('ROOM1', 's1', [
      { data: Buffer.alloc(600, 1), mimeType: 'image/jpeg' },
      { data: Buffer.alloc(600, 2), mimeType: 'image/jpeg' },
    ]);
    // Second page exceeds maxPerScoreBytes (1000), only 1 page stored
    expect(p1).toBe(1);
    expect(cache.getPageCount('ROOM1', 's1')).toBe(1);

    cache.set('ROOM1', 's2', [{ data: Buffer.alloc(700, 3), mimeType: 'image/jpeg' }]);
    // Touch s1 so s2 becomes LRU
    expect(cache.getPage('ROOM1', 's1', 0)).not.toBeNull();

    // Adding s3 (700) requires evicting s2 (600 + 700 + 700 > 1500)
    cache.set('ROOM2', 's3', [{ data: Buffer.alloc(700, 4), mimeType: 'image/jpeg' }]);
    expect(cache.getPageCount('ROOM1', 's1')).toBe(1);
    expect(cache.getPageCount('ROOM1', 's2')).toBe(0);
    expect(cache.getPageCount('ROOM2', 's3')).toBe(1);

    cache.evictRoom('ROOM1');
    expect(cache.getPageCount('ROOM1', 's1')).toBe(0);
    expect(cache.getStats().totalBytes).toBe(700);
  });

  it('increments score revision on quick correction and enforces host permission', () => {
    const evictedScores: string[] = [];
    const rm = new RoomManager({
      onScoreRemoved: (_code, scoreId) => evictedScores.push(scoreId),
    });

    const created = rm.createRoom({ name: 'Jianpu Test Room' });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const code = created.room.code;

    const host = rm.joinRoom('host-1', { code, nickname: 'Host' });
    const guest = rm.joinRoom('guest-1', { code, nickname: 'Guest' });
    expect(host.ok && guest.ok).toBe(true);
    if (!host.ok || !guest.ok) return;

    const initialText = 'title: 初版\nkey: 1=C\ntime: 4/4\ntempo: 90\n\n| 1 2 3 4 |\n';
    const initialParsed = parseJianpuText(initialText, {
      id: 'score-jp',
      fallbackTitle: '初版',
      sourceFormat: 'jianpu_text',
    });

    const added = rm.addScoreItem(
      code,
      host.member.id,
      {
        id: 'score-jp',
        title: initialParsed.score.title,
        sourceFormat: 'jianpu_text',
        status: 'ready',
        uploadedById: host.member.id,
        uploadedByName: host.member.nickname,
        uploadedAt: Date.now(),
        durationMs: initialParsed.score.durationMs,
        totalMeasures: initialParsed.score.totalMeasures,
        trackCount: initialParsed.score.tracks.length,
        hasJianpuSource: true,
        jianpuSummary: initialParsed.summary,
      },
      initialParsed.score,
      initialParsed.normalizedText
    );
    expect(added.ok).toBe(true);

    const correctedText = 'title: 修正版\nkey: 1=G\ntime: 4/4\ntempo: 110\n\n| 1 2 3 5 | 6 5 - - |\n';
    const correctedParsed = parseJianpuText(correctedText, {
      id: 'score-jp',
      fallbackTitle: '修正版',
      sourceFormat: 'jianpu_text',
    });

    // Guest forbidden when allowAllControl is false
    const denied = rm.updateScoreFromJianpu(
      code,
      guest.member.id,
      'score-jp',
      correctedParsed.normalizedText,
      correctedParsed.score,
      correctedParsed.summary
    );
    expect(denied.ok).toBe(false);

    // Host allowed -> revision increments from 1 to 2
    const updated = rm.updateScoreFromJianpu(
      code,
      host.member.id,
      'score-jp',
      correctedParsed.normalizedText,
      correctedParsed.score,
      correctedParsed.summary
    );
    expect(updated.ok).toBe(true);
    if (updated.ok) {
      expect(updated.item.revision).toBe(2);
      expect(updated.item.title).toBe('修正版');
      expect(updated.item.totalMeasures).toBe(2);
      expect(updated.item.jianpuSummary?.keyLabel).toBe('1=G');
    }

    // Remove score triggers preview eviction callback
    const removed = rm.removeScore(code, host.member.id, 'score-jp');
    expect(removed.ok).toBe(true);
    expect(evictedScores).toContain('score-jp');
  });
});
