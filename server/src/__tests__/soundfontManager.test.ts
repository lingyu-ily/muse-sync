import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  BASE_SOUNDFONT_ID,
  CURATED_SOUNDFONTS,
  DEFAULT_SOUNDFONT_ID,
  expandInstrumentNotes,
  normalizeSavedSoundFontId,
  resolveInstrumentMidiTarget,
} from '@muse-sync/shared';
import { SoundFontManager } from '../soundfontManager.js';

function createValidSfBuffer(sizeBytes = 120_000): Buffer {
  const buf = Buffer.alloc(sizeBytes, 0);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(sizeBytes - 8, 4);
  buf.write('sfbk', 8, 'ascii');
  return buf;
}

function createStreamResponse(chunks: Buffer[], status = 200, totalBytes?: number): Response {
  const total = totalBytes ?? chunks.reduce((acc, c) => acc + c.length, 0);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) {
        controller.enqueue(new Uint8Array(c));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status,
    headers: { 'content-length': String(total) },
  });
}

describe('SoundFontManager', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-sync-sf-test-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('reports curated catalog with remote status for downloadable banks when directory is empty', () => {
    const manager = new SoundFontManager({ soundfontsDir: tmpDir });
    const catalog = manager.getCatalog();

    expect(catalog.onDemandEnabled).toBe(true);
    expect(catalog.baseId).toBe(BASE_SOUNDFONT_ID);
    expect(catalog.items.length).toBe(CURATED_SOUNDFONTS.length);
    const downloadable = catalog.items.filter((i) => !i.bundled);
    expect(downloadable.every((i) => i.availability === 'remote')).toBe(true);
    const base = catalog.items.find((i) => i.id === BASE_SOUNDFONT_ID);
    expect(base?.isBase).toBe(true);
    expect(base?.availability).toBe('error');
    expect(catalog.defaultId).toBe(DEFAULT_SOUNDFONT_ID);
    expect(manager.hasAnyReadySoundFont()).toBe(false);
  });

  it('serves bundled FFXIV base SF3 from bundledSoundfontsDir while keeping MuseScore General as default', () => {
    const bundledDir = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-sync-bundled-sf-'));
    try {
      fs.writeFileSync(path.join(bundledDir, 'FFXIV_Bard_Performance.sf3'), createValidSfBuffer(160_000));
      fs.writeFileSync(path.join(tmpDir, 'MuseScore_General.sf3'), createValidSfBuffer(180_000));
      // Legacy TimGM6mb.sf2 left on disk should be ignored rather than shown under server-local
      fs.writeFileSync(path.join(tmpDir, 'TimGM6mb.sf2'), createValidSfBuffer(150_000));

      const manager = new SoundFontManager({
        soundfontsDir: tmpDir,
        bundledSoundfontsDir: bundledDir,
      });
      const catalog = manager.getCatalog();

      const base = catalog.items.find((i) => i.id === BASE_SOUNDFONT_ID);
      expect(base?.availability).toBe('ready');
      expect(base?.actualSizeBytes).toBe(160_000);
      expect(base?.isBase).toBe(true);
      expect(base?.nativeFfxivMapping).toBe(true);
      expect(catalog.defaultId).toBe(DEFAULT_SOUNDFONT_ID);
      expect(catalog.items.some((i) => i.fileName === 'TimGM6mb.sf2')).toBe(false);
    } finally {
      fs.rmSync(bundledDir, { recursive: true, force: true });
    }
  });

  it('handles native FFXIV drum routing, power chord single-note playback, and legacy timgm6mb migration', () => {
    expect(normalizeSavedSoundFontId('timgm6mb')).toBe(BASE_SOUNDFONT_ID);
    expect(normalizeSavedSoundFontId('musescore-general')).toBe('musescore-general');

    // Standard GM mode
    expect(resolveInstrumentMidiTarget('bongo')).toEqual({ program: 0, isDrum: true });
    expect(expandInstrumentNotes('guitar_power_chords', 52)).toEqual([52, 59, 64]);

    // Native FFXIV mode
    expect(resolveInstrumentMidiTarget('bongo', { nativeFfxiv: true })).toEqual({
      program: 96,
      isDrum: false,
    });
    expect(resolveInstrumentMidiTarget('bass_drum', { nativeFfxiv: true })).toEqual({
      program: 97,
      isDrum: false,
    });
    expect(resolveInstrumentMidiTarget('snare_drum', { nativeFfxiv: true })).toEqual({
      program: 98,
      isDrum: false,
    });
    expect(resolveInstrumentMidiTarget('cymbal', { nativeFfxiv: true })).toEqual({
      program: 99,
      isDrum: false,
    });
    expect(expandInstrumentNotes('bongo', 64, { nativeFfxiv: true })).toEqual([64]);
    expect(expandInstrumentNotes('guitar_power_chords', 52, { nativeFfxiv: true })).toEqual([52]);
  });

  it('detects ready curated banks, ignores .part files, and discovers local custom sf2/sf3 files', () => {
    fs.writeFileSync(path.join(tmpDir, 'MuseScore_General.sf3'), createValidSfBuffer(150_000));
    fs.writeFileSync(path.join(tmpDir, 'My_Studio_Piano.sf2'), createValidSfBuffer(130_000));
    fs.writeFileSync(path.join(tmpDir, 'GeneralUser-GS.sf2.part'), createValidSfBuffer(120_000));
    fs.writeFileSync(path.join(tmpDir, 'corrupt.sf2'), Buffer.from('NOT_A_RIFF_FILE'));

    const manager = new SoundFontManager({ soundfontsDir: tmpDir });
    const catalog = manager.getCatalog();

    const ms = catalog.items.find((i) => i.id === 'musescore-general');
    expect(ms?.availability).toBe('ready');
    expect(ms?.actualSizeBytes).toBe(150_000);

    const local = catalog.items.find((i) => i.id === 'local:My_Studio_Piano.sf2');
    expect(local).toBeDefined();
    expect(local?.tier).toBe('server-local');
    expect(local?.name).toBe('My Studio Piano');
    expect(local?.availability).toBe('ready');

    // .part and corrupt files should not appear
    expect(catalog.items.some((i) => i.fileName.endsWith('.part'))).toBe(false);
    expect(catalog.items.some((i) => i.fileName === 'corrupt.sf2')).toBe(false);

    expect(catalog.defaultId).toBe('musescore-general');
    expect(manager.getHealthSummary().readyCount).toBe(2);
  });

  it('prioritizes custom-default over musescore-general for defaultId', () => {
    fs.writeFileSync(path.join(tmpDir, 'MuseScore_General.sf3'), createValidSfBuffer(150_000));
    fs.writeFileSync(path.join(tmpDir, 'custom-default.sf2'), createValidSfBuffer(140_000));

    const manager = new SoundFontManager({ soundfontsDir: tmpDir });
    const catalog = manager.getCatalog();
    expect(catalog.defaultId).toBe('custom-default');
  });

  it('rejects unknown IDs and path traversal attempts in ensureDownload', () => {
    const manager = new SoundFontManager({ soundfontsDir: tmpDir });

    const r1 = manager.ensureDownload('non-existent-id');
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.statusCode).toBe(404);

    const r2 = manager.ensureDownload('../etc/passwd');
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.statusCode).toBe(404);
  });

  it('blocks on-demand downloads when onDemandEnabled is false', () => {
    const manager = new SoundFontManager({ soundfontsDir: tmpDir, onDemandEnabled: false });
    const res = manager.ensureDownload('arachno');

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe('ON_DEMAND_DISABLED');
      expect(res.statusCode).toBe(403);
    }
  });

  it('deduplicates concurrent downloads (single-flight), validates RIFF/sfbk, and writes atomically', async () => {
    const payload = createValidSfBuffer(140_000);
    const half = Math.floor(payload.length / 2);
    let fetchCount = 0;

    const mockFetch = (async () => {
      fetchCount++;
      await new Promise((r) => setTimeout(r, 20));
      return createStreamResponse([payload.subarray(0, half), payload.subarray(half)]);
    }) as unknown as typeof fetch;

    const manager = new SoundFontManager({
      soundfontsDir: tmpDir,
      onDemandEnabled: true,
      fetchImpl: mockFetch,
    });

    const first = manager.ensureDownload('arachno');
    const second = manager.ensureDownload('arachno');

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (first.ok) expect(first.status).toBe('downloading');
    if (second.ok) expect(second.status).toBe('downloading');

    await manager.waitForDownload('arachno');

    expect(fetchCount).toBe(1);
    const status = manager.getItemStatus('arachno');
    expect(status?.availability).toBe('ready');
    expect(status?.actualSizeBytes).toBe(140_000);

    // Ensure .part file was cleaned up / renamed
    expect(fs.existsSync(path.join(tmpDir, 'Arachno_SoundFont_Version_1.0.sf2'))).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, 'Arachno_SoundFont_Version_1.0.sf2.part'))).toBe(false);
  });

  it('cleans up .part file and records error when upstream returns invalid non-SF2 data', async () => {
    const badBuf = Buffer.alloc(120_000, 0x41); // 'AAAA...' (invalid header)
    const mockFetch = (async () => createStreamResponse([badBuf])) as unknown as typeof fetch;

    const manager = new SoundFontManager({
      soundfontsDir: tmpDir,
      onDemandEnabled: true,
      fetchImpl: mockFetch,
    });

    const res = manager.ensureDownload('fluidr3-gm-hq');
    expect(res.ok).toBe(true);
    await manager.waitForDownload('fluidr3-gm-hq');

    const status = manager.getItemStatus('fluidr3-gm-hq');
    expect(status?.availability).toBe('error');
    expect(status?.errorMessage).toContain('RIFF/sfbk');
    expect(fs.existsSync(path.join(tmpDir, 'FluidR3_GM.sf2'))).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, 'FluidR3_GM.sf2.part'))).toBe(false);
  });
});
