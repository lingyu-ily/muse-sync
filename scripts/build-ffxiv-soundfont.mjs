import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AudioFiles,
  BasicInstrument,
  BasicPreset,
  BasicSoundBank,
  SoundBankCloner,
  SoundBankLoader,
} from 'spessasynth_core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

const DEFAULT_MAIN_SF2 = 'D:/FFXIVBardPerformanceV4.0.3-nospace.sf2';
const DEFAULT_GUITAR_SF2 = 'D:/FFXIV Bard Performance Guitar.sf2';
const DEFAULT_OUTPUT_SF3 = path.resolve(
  repoRoot,
  'server/assets/soundfonts/FFXIV_Bard_Performance.sf3'
);

const VORBIS_QUALITY = process.env.SF3_VORBIS_QUALITY || '4';

// Map Guitar SF2 program -> GM program number
const GUITAR_PROGRAM_MAP = new Map([
  [2, { gmProgram: 27, name: 'Ele_Clean' }],
  [1, { gmProgram: 28, name: 'Ele_Mute' }],
  [3, { gmProgram: 29, name: 'Ele_overdriven' }],
  [4, { gmProgram: 30, name: 'Ele_PowerChord' }],
  [0, { gmProgram: 31, name: 'Ele_Special' }],
]);

// Map non-FFXIV GM melodic programs (0..127) to the closest native FFXIV preset program
function resolveGmAliasSourceProgram(gmProgram) {
  if (gmProgram <= 7) return 0; // Pianos / Harpsichord / Clavinet -> Grand Piano
  if (gmProgram <= 15) return 46; // Chromatic Percussion -> Harp
  if (gmProgram <= 20) return 60; // Organs -> Horn (sustained)
  if (gmProgram <= 23) return 68; // Accordion / Harmonica -> Oboe
  if (gmProgram === 25) return 24; // Steel Guitar alias -> Lute (moved to 24)
  if (gmProgram === 26) return 27; // Jazz Guitar -> Ele_Clean
  if (gmProgram >= 32 && gmProgram <= 39) return 43; // Basses -> Contrabass
  if (gmProgram === 44) return 40; // Tremolo Strings -> Violin
  if (gmProgram >= 48 && gmProgram <= 51) return 40; // String Ensemble / Synth Strings -> Violin
  if (gmProgram >= 52 && gmProgram <= 54) return 41; // Choir / Voice -> Viola
  if (gmProgram === 55) return 47; // Orchestra Hit -> Timpani
  if (gmProgram === 59) return 56; // Muted Trumpet -> Trumpet
  if (gmProgram >= 61 && gmProgram <= 63) return 60; // Brass Section / Synth Brass -> Horn
  if (gmProgram === 64 || gmProgram === 66 || gmProgram === 67) return 65; // Saxophones -> Altosax
  if (gmProgram === 69) return 68; // English Horn -> Oboe
  if (gmProgram === 70) return 42; // Bassoon -> Cello
  if (gmProgram === 74) return 73; // Recorder -> Flute
  if (gmProgram >= 76 && gmProgram <= 79) return 75; // Bottle / Shakuhachi / Whistle / Ocarina -> Panflute
  if (gmProgram >= 80 && gmProgram <= 87) return 29; // Synth Leads -> Ele_overdriven
  if (gmProgram >= 88 && gmProgram <= 95) return 41; // Synth Pads -> Viola
  if (gmProgram >= 100 && gmProgram <= 103) return 46; // Synth Effects -> Harp
  if (gmProgram === 104 || gmProgram === 105 || gmProgram === 106) return 24; // Sitar / Banjo / Shamisen -> Lute
  if (gmProgram === 107 || gmProgram === 108) return 46; // Koto / Kalimba -> Harp
  if (gmProgram === 109 || gmProgram === 111) return 68; // Bagpipe / Shanai -> Oboe
  if (gmProgram === 110) return 40; // Fiddle (bowed) -> Violin
  if (gmProgram === 112 || gmProgram === 113 || gmProgram === 114) return 46; // Tinkle Bell / Agogo / Steel Drums -> Harp
  if (gmProgram === 115) return 96; // Woodblock -> Bongo
  if (gmProgram === 116 || gmProgram === 117) return 47; // Taiko / Melodic Tom -> Timpani
  if (gmProgram === 118) return 97; // Synth Drum -> bd
  if (gmProgram === 119) return 99; // Reverse Cymbal -> Cymbal
  if (gmProgram >= 120) return 31; // Sound Effects -> Ele_Special
  return 0;
}

function encodeVorbisWithFfmpeg(float32Data, sampleRate, quality) {
  return new Promise((resolve, reject) => {
    const ffmpeg = spawn(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'f32le',
        '-ar',
        String(sampleRate),
        '-ac',
        '1',
        '-i',
        'pipe:0',
        '-c:a',
        'libvorbis',
        '-q:a',
        String(quality),
        '-f',
        'ogg',
        'pipe:1',
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] }
    );

    const outChunks = [];
    const errChunks = [];

    ffmpeg.stdout.on('data', (chunk) => outChunks.push(chunk));
    ffmpeg.stderr.on('data', (chunk) => errChunks.push(chunk));
    ffmpeg.on('error', (err) => reject(err));
    ffmpeg.on('close', (code) => {
      if (code !== 0) {
        const stderr = Buffer.concat(errChunks).toString('utf8').trim();
        reject(new Error(`ffmpeg exited with code ${code}: ${stderr}`));
        return;
      }
      resolve(new Uint8Array(Buffer.concat(outChunks)));
    });

    const pcmBuf = Buffer.from(
      float32Data.buffer,
      float32Data.byteOffset,
      float32Data.byteLength
    );
    ffmpeg.stdin.end(pcmBuf);
  });
}

function cloneZoneParams(srcZone, dstZone) {
  dstZone.keyRange = { min: srcZone.keyRange.min, max: srcZone.keyRange.max };
  dstZone.velRange = { min: srcZone.velRange.min, max: srcZone.velRange.max };
  for (const gen of srcZone.generators) {
    // Skip instrument/sample/keyRange/velRange generators (handled structurally)
    if (
      gen.type === 41 ||
      gen.type === 43 ||
      gen.type === 44 ||
      gen.type === 53 ||
      gen.type === 90 ||
      gen.type === 91
    ) {
      continue;
    }
    dstZone.setGenerator(gen.type, gen.value);
  }
  for (const mod of srcZone.modulators) {
    dstZone.addModulators(typeof mod.copy === 'function' ? mod.copy() : mod);
  }
}

function createAliasPreset(bank, sourcePreset, targetProgram, aliasName) {
  const preset = new BasicPreset(bank);
  preset.name = aliasName.slice(0, 20);
  preset.bankMSB = 0;
  preset.bankLSB = 0;
  preset.program = targetProgram;
  preset.isGMGSDrum = false;

  cloneZoneParams(sourcePreset.globalZone, preset.globalZone);

  for (const srcZone of sourcePreset.zones) {
    if (!srcZone.instrument) continue;
    const dstZone = preset.createZone(srcZone.instrument, true);
    cloneZoneParams(srcZone, dstZone);
  }

  bank.addPresets(preset);
  return preset;
}

function addInstrumentZonesForKeyRange(dstInst, srcInst, pickMidiNote, targetMin, targetMax) {
  // Find all zones in srcInst that cover pickMidiNote (preserves stereo L/R pairs!)
  const matched = srcInst.zones.filter((z) => {
    const min = z.keyRange?.min ?? 0;
    const max = z.keyRange?.max ?? 127;
    return pickMidiNote >= min && pickMidiNote <= max;
  });

  // Merge srcInst globalZone generators with local zone generators so nothing is lost
  for (const srcZone of matched) {
    if (!srcZone.sample) continue;
    const dstZone = dstInst.createZone(srcZone.sample, true);
    cloneZoneParams(srcInst.globalZone, dstZone);
    cloneZoneParams(srcZone, dstZone);
    dstZone.keyRange = { min: targetMin, max: targetMax };
    dstZone.velRange = { min: 0, max: 127 };
    // Generator 58 = overridingRootKey, Generator 56 = scaleTuning (0 = fixed pitch per drum key)
    const rootGen = srcZone.generators.find((g) => g.type === 58);
    const sampleRoot = rootGen ? rootGen.value : srcZone.sample.originalKey;
    const pitchShift = sampleRoot + (targetMin - pickMidiNote);
    dstZone.setGenerator(58, Math.max(0, Math.min(127, pitchShift)));
    dstZone.setGenerator(56, 0);
  }
}

function buildGmDrumKitPreset(bank) {
  const bongoInst = bank.presets.find((p) => !p.isGMGSDrum && p.program === 96)?.zones[0]?.instrument;
  const bdInst = bank.presets.find((p) => !p.isGMGSDrum && p.program === 97)?.zones[0]?.instrument;
  const snareInst = bank.presets.find((p) => !p.isGMGSDrum && p.program === 98)?.zones[0]?.instrument;
  const cymbalInst = bank.presets.find((p) => !p.isGMGSDrum && p.program === 99)?.zones[0]?.instrument;
  const timpaniInst = bank.presets.find((p) => !p.isGMGSDrum && p.program === 47)?.zones[0]?.instrument;

  if (!bongoInst || !bdInst || !snareInst || !cymbalInst) {
    throw new Error('缺少 FFXIV 打擊樂器 (P96-P99)，無法建立 Bank 128 GM 鼓組別名');
  }

  const drumInst = new BasicInstrument();
  drumInst.name = 'FFXIV_GM_DrumKit';

  // Standard GM Drum Map mapped cleanly to native FFXIV percussion samples (zero extra audio bytes!)
  const mappings = [
    // Low fallback & Bass Drums (35 Acoustic Bass Drum, 36 Bass Drum 1)
    [bdInst, 55, 0, 34],
    [bdInst, 55, 35, 35],
    [bdInst, 62, 36, 36],
    // Side Stick / Snares / Hand Clap (37-40)
    [snareInst, 68, 37, 37],
    [snareInst, 62, 38, 38],
    [snareInst, 72, 39, 39],
    [snareInst, 55, 40, 40],
    // Low Floor Tom (41), High Floor Tom (43), Low Tom (45), Low-Mid Tom (47), Hi-Mid Tom (48), High Tom (50)
    [timpaniInst ?? bdInst, 45, 41, 41],
    [cymbalInst, 66, 42, 42], // Closed Hi-Hat
    [timpaniInst ?? bdInst, 48, 43, 43],
    [cymbalInst, 64, 44, 44], // Pedal Hi-Hat
    [timpaniInst ?? bdInst, 52, 45, 45],
    [cymbalInst, 60, 46, 46], // Open Hi-Hat
    [timpaniInst ?? bdInst, 55, 47, 48],
    [cymbalInst, 60, 49, 49], // Crash Cymbal 1
    [timpaniInst ?? bongoInst, 60, 50, 50],
    // Ride / Chinese / Ride Bell / Tambourine / Splash / Cowbell / Crash 2 / Vibraslap / Ride 2 (51-59)
    [cymbalInst, 62, 51, 53],
    [bongoInst, 75, 54, 54],
    [cymbalInst, 64, 55, 55],
    [bongoInst, 75, 56, 56],
    [cymbalInst, 58, 57, 57],
    [snareInst, 70, 58, 58],
    [cymbalInst, 62, 59, 59],
    // Bongos / Congas / Timbales / Latin Percussion (60-81)
    [bongoInst, 74, 60, 60], // Hi Bongo
    [bongoInst, 55, 61, 61], // Low Bongo
    [bongoInst, 66, 62, 63], // Hi Congas
    [bongoInst, 55, 64, 64], // Low Conga
    [bongoInst, 74, 65, 65], // High Timbale
    [bongoInst, 64, 66, 66], // Low Timbale
    [bongoInst, 74, 67, 81], // Agogo / Cabasa / Maracas / Woodblock / Triangle
    [cymbalInst, 60, 82, 127], // High fallback
  ];

  for (const [inst, pickNote, minKey, maxKey] of mappings) {
    addInstrumentZonesForKeyRange(drumInst, inst, pickNote, minKey, maxKey);
  }

  bank.addInstruments(drumInst);

  const drumPreset = new BasicPreset(bank);
  drumPreset.name = 'FFXIV GM Drums';
  drumPreset.bankMSB = 0;
  drumPreset.bankLSB = 0;
  drumPreset.program = 0;
  drumPreset.isGMGSDrum = true;
  drumPreset.createZone(drumInst, true);

  bank.addPresets(drumPreset);
}

async function compressAllSamplesToVorbis(bank, quality) {
  const samples = bank.samples;
  let compressed = 0;
  let skipped = 0;
  let rawPcmBytes = 0;
  let totalOggBytes = 0;

  // Compress with small concurrency for fast build
  const concurrency = 6;
  let cursor = 0;

  async function worker() {
    while (cursor < samples.length) {
      const idx = cursor++;
      const sample = samples[idx];
      const raw = sample.getRawData();
      if (AudioFiles.isCompressed(raw) || sample.sampleRate === 0 || sample.sampleLength < 2) {
        skipped++;
        continue;
      }
      rawPcmBytes += sample.sampleLength * 2;
      const floatData = sample.getAudioData();
      const oggBytes = await encodeVorbisWithFfmpeg(floatData, sample.sampleRate, quality);
      sample.setRawData(oggBytes, sample.sampleLength);
      totalOggBytes += oggBytes.byteLength;
      compressed++;
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return { compressed, skipped, rawPcmBytes, totalOggBytes };
}

async function main() {
  const mainPath = process.argv[2] || DEFAULT_MAIN_SF2;
  const guitarPath = process.argv[3] || DEFAULT_GUITAR_SF2;
  const outputPath = process.argv[4] || DEFAULT_OUTPUT_SF3;

  if (!fs.existsSync(mainPath)) {
    throw new Error(`找不到主音色檔: ${mainPath}`);
  }
  if (!fs.existsSync(guitarPath)) {
    throw new Error(`找不到電吉他音色檔: ${guitarPath}`);
  }

  console.log(`[build-ffxiv-sf3] 讀取主音色檔: ${mainPath}`);
  const mainBuf = fs.readFileSync(mainPath);
  const bank = SoundBankLoader.fromArrayBuffer(
    mainBuf.buffer.slice(mainBuf.byteOffset, mainBuf.byteOffset + mainBuf.byteLength)
  );

  console.log(`[build-ffxiv-sf3] 讀取電吉他音色檔: ${guitarPath}`);
  const guitarBuf = fs.readFileSync(guitarPath);
  const guitarBank = SoundBankLoader.fromArrayBuffer(
    guitarBuf.buffer.slice(guitarBuf.byteOffset, guitarBuf.byteOffset + guitarBuf.byteLength)
  );

  // 1. Move Steel Guitar (Lute) from P25 -> P24 so GM 24 works natively
  const lutePreset = bank.presets.find((p) => !p.isGMGSDrum && p.bankMSB === 0 && p.program === 25);
  if (!lutePreset) {
    throw new Error('主音色檔中找不到 P25 Steel Guitar (Lute)');
  }
  lutePreset.program = 24;
  lutePreset.name = 'Lute (Steel Guitar)';

  // 2. Clone all 5 Electric Guitar presets into main bank at GM programs 27-31
  const cloner = new SoundBankCloner(bank);
  for (const srcPreset of guitarBank.presets) {
    const mapping = GUITAR_PROGRAM_MAP.get(srcPreset.program);
    if (!mapping) continue;
    const cloned = cloner.clonePreset(srcPreset);
    cloned.bankMSB = 0;
    cloned.bankLSB = 0;
    cloned.isGMGSDrum = false;
    cloned.program = mapping.gmProgram;
    cloned.name = mapping.name;
  }

  // 3. Build GM alias presets for all remaining programs 0..127 (reusing existing instruments)
  const nativePresetByProgram = new Map();
  for (const p of bank.presets) {
    if (!p.isGMGSDrum && p.bankMSB === 0) {
      nativePresetByProgram.set(p.program, p);
    }
  }

  let aliasCount = 0;
  for (let prog = 0; prog <= 127; prog++) {
    if (nativePresetByProgram.has(prog)) continue;
    const srcProg = resolveGmAliasSourceProgram(prog);
    const srcPreset = nativePresetByProgram.get(srcProg) ?? nativePresetByProgram.get(0);
    if (!srcPreset) continue;
    createAliasPreset(bank, srcPreset, prog, `GM${String(prog).padStart(3, '0')} ${srcPreset.name}`);
    aliasCount++;
  }

  // 4. Add Bank 128 GM Drum kit preset reusing native FFXIV percussion samples
  buildGmDrumKitPreset(bank);

  bank.flush();

  // 5. Update metadata
  bank.soundBankInfo.name = 'FFXIV Bard Performance (Base)';
  bank.soundBankInfo.engineer = 'Shiro (shiro@ffxiv.cat) / Muse-Sync SF3 Pack';
  bank.soundBankInfo.copyright = 'Square Enix';
  bank.soundBankInfo.comment =
    'Merged FFXIVBardPerformanceV4.0.3 + Guitar into SF3 base soundfont with full 28 FFXIV native presets & GM accompaniment aliases.';

  console.log(
    `[build-ffxiv-sf3] 合併完成：${bank.presets.length} 個 Presets（含 ${aliasCount} 個 GM 別名與 1 組 Bank 128 鼓組）、${bank.instruments.length} 個 Instruments、${bank.samples.length} 個 Samples`
  );

  // 6. Compress all samples to Ogg Vorbis for SF3
  console.log(`[build-ffxiv-sf3] 開始 Ogg Vorbis 壓縮 (q=${VORBIS_QUALITY})...`);
  const stats = await compressAllSamplesToVorbis(bank, VORBIS_QUALITY);
  console.log(
    `[build-ffxiv-sf3] 壓縮完成：${stats.compressed} 個採樣（略過 ${stats.skipped}），PCM ${(stats.rawPcmBytes / 1048576).toFixed(2)} MB -> Vorbis ${(stats.totalOggBytes / 1048576).toFixed(2)} MB`
  );

  // 7. Write SF3 file
  const sf3Buffer = bank.writeSF3();
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, Buffer.from(sf3Buffer));
  const outSizeMB = (sf3Buffer.byteLength / 1048576).toFixed(2);
  console.log(`[build-ffxiv-sf3] 已寫入: ${outputPath} (${outSizeMB} MB)`);

  // 8. Round-trip verification with spessasynth_core
  console.log('[build-ffxiv-sf3] 驗證重新載入與解碼...');
  await BasicSoundBank.ready;
  const reloaded = SoundBankLoader.fromArrayBuffer(sf3Buffer);
  const melodicCount = reloaded.presets.filter((p) => !p.isGMGSDrum).length;
  const drumPresets = reloaded.presets.filter((p) => p.isGMGSDrum);

  const requiredNativePrograms = [
    0, 24, 27, 28, 29, 30, 31, 40, 41, 42, 43, 45, 46, 47, 56, 57, 58, 60, 65, 68, 71, 72, 73, 75,
    96, 97, 98, 99,
  ];
  for (const prog of requiredNativePrograms) {
    const found = reloaded.presets.find((p) => !p.isGMGSDrum && p.program === prog);
    if (!found) {
      throw new Error(`驗證失敗：缺少必要 Program ${prog}`);
    }
  }
  if (melodicCount !== 128) {
    throw new Error(`驗證失敗：預期 128 個旋律 Presets，實際為 ${melodicCount}`);
  }
  if (drumPresets.length !== 1) {
    throw new Error(`驗證失敗：預期 1 個 Bank 128 鼓組 Preset，實際為 ${drumPresets.length}`);
  }

  // Decode-test several compressed samples (piano, guitar, drum) via spessasynth_core
  let decodedOk = 0;
  for (const sample of reloaded.samples) {
    const pcm = sample.getAudioData();
    if (!pcm || pcm.length === 0) {
      throw new Error(`驗證失敗：Sample ${sample.name} 解碼為空`);
    }
    decodedOk++;
  }

  console.log(
    `[build-ffxiv-sf3] 驗證通過！128 旋律 Presets + 1 Bank 128 鼓組、全部 ${decodedOk} 個壓縮採樣解碼正常 (${outSizeMB} MB)。`
  );
}

main().catch((err) => {
  console.error('[build-ffxiv-sf3] 失敗:', err);
  process.exit(1);
});
