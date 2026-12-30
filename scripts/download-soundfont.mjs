import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const targetDir = path.resolve(__dirname, '../server/public/soundfonts');

const TIMGM_LEGACY_SIZE = 5_994_284;

const CURATED_PACKS = [
  // Core pack (~125 MB total)
  {
    id: 'musescore-general',
    name: 'MuseScore General (SF3)',
    fileName: 'MuseScore_General.sf3',
    tier: 'core',
    lite: true,
    urls: [
      'https://ftp.osuosl.org/pub/musescore/soundfont/MuseScore_General/MuseScore_General.sf3',
      'https://huggingface.co/MuScriptor/assets/resolve/main/MuseScore_General.sf3',
    ],
  },
  {
    id: 'generaluser-gs',
    name: 'GeneralUser GS v2.0',
    fileName: 'GeneralUser-GS.sf2',
    tier: 'core',
    lite: false,
    urls: [
      'https://raw.githubusercontent.com/mrbumpy409/GeneralUser-GS/main/GeneralUser-GS.sf2',
      'https://raw.githubusercontent.com/ROCKNIX/generaluser-gs/main/GeneralUser%20GS%20v1.471.sf2',
    ],
  },
  {
    id: 'fluidr3-gm',
    name: 'FluidR3 GM (SF3)',
    fileName: 'FluidR3Mono_GM.sf3',
    tier: 'core',
    lite: false,
    urls: [
      'https://raw.githubusercontent.com/musescore/MuseScore/3.x/share/sound/FluidR3Mono_GM.sf3',
    ],
  },
  {
    id: 'chorium-reva',
    name: 'ChoriumRevA',
    fileName: 'ChoriumRevA.sf2',
    tier: 'core',
    lite: false,
    urls: [
      'https://archive.org/download/free-soundfonts-sf2-2019-04/ChoriumRevA.SF2',
      'https://archive.org/download/soundfonts_201910/ChoriumRevA.SF2',
    ],
  },
  {
    id: 'timgm6mb',
    name: 'TimGM6mb (輕量)',
    fileName: 'TimGM6mb.sf2',
    tier: 'core',
    lite: true,
    urls: [
      'https://raw.githubusercontent.com/craffel/pretty-midi/main/pretty_midi/TimGM6mb.sf2',
      'https://raw.githubusercontent.com/arbruijn/TimGM6mb/master/TimGM6mb.sf2',
    ],
  },

  // Flagship pack (140-236 MB each)
  {
    id: 'arachno',
    name: 'Arachno SoundFont 1.0',
    fileName: 'Arachno_SoundFont_Version_1.0.sf2',
    tier: 'flagship',
    lite: false,
    urls: [
      'https://archive.org/download/free-soundfonts-sf2-2019-04/Arachno_SoundFont_Version_1.0.sf2',
      'https://archive.org/download/musical-artifacts-artifact-9664/Arachno_SoundFont_Version_1.0.sf2',
    ],
  },
  {
    id: 'sgm-v201',
    name: 'SGM-V2.01',
    fileName: 'SGM-V2.01.sf2',
    tier: 'flagship',
    lite: false,
    urls: [
      'https://archive.org/download/SGM-V2.01/SGM-V2.01.sf2',
      'https://archive.org/download/free-soundfonts-sf2-2019-04/SGM-V2.01.sf2',
    ],
  },
  {
    id: 'fluidr3-gm-hq',
    name: 'FluidR3 GM (無壓縮立體聲)',
    fileName: 'FluidR3_GM.sf2',
    tier: 'flagship',
    lite: false,
    urls: [
      'https://github.com/pianobooster/fluid-soundfont/releases/download/v3.1/FluidR3_GM.sf2',
    ],
  },
];

function parsePackProfile() {
  const args = process.argv.slice(2);
  if (args.includes('--all') || args.includes('--full')) return 'full';
  if (args.includes('--lite')) return 'lite';
  const packArg = args.find((a) => a.startsWith('--pack='));
  const raw = (packArg ? packArg.slice('--pack='.length) : process.env.SOUNDFONT_PACK || 'core')
    .trim()
    .toLowerCase();
  if (raw === 'full' || raw === 'all') return 'full';
  if (raw === 'lite') return 'lite';
  return 'core';
}

function isValidSoundFontFile(filePath) {
  if (!fs.existsSync(filePath)) return false;
  const stat = fs.statSync(filePath);
  if (stat.size < 100_000) return false;
  const fd = fs.openSync(filePath, 'r');
  try {
    const header = Buffer.alloc(12);
    const bytesRead = fs.readSync(fd, header, 0, 12, 0);
    return (
      bytesRead === 12 &&
      header.toString('ascii', 0, 4) === 'RIFF' &&
      header.toString('ascii', 8, 12) === 'sfbk'
    );
  } finally {
    fs.closeSync(fd);
  }
}

async function downloadToFile(url, dest, label) {
  const partPath = `${dest}.part`;
  console.log(`[Muse-Sync] 正在下載 ${label}: ${url}`);

  const response = await fetch(url, {
    redirect: 'follow',
    headers: { 'User-Agent': 'Muse-Sync-Setup/2.0' },
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status} ${response.statusText}`);
  }
  if (!response.body) {
    throw new Error('回應缺少檔案串流內容');
  }

  const totalBytes = Number(response.headers.get('content-length') || 0);
  fs.mkdirSync(path.dirname(dest), { recursive: true });

  const reader = response.body.getReader();
  let writer = null;
  let streamError = null;
  const headerChunks = [];
  let headerBytes = 0;
  let headerValidated = false;
  let downloadedBytes = 0;
  let lastLoggedPct = -1;

  const ensureWriter = () => {
    if (!writer) {
      writer = fs.createWriteStream(partPath);
      writer.on('error', (err) => {
        streamError = err;
      });
    }
    return writer;
  };

  try {
    while (true) {
      if (streamError) throw streamError;
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);

      if (!headerValidated) {
        headerChunks.push(chunk);
        headerBytes += chunk.length;
        if (headerBytes < 12) continue;
        const combined = Buffer.concat(headerChunks);
        if (combined.toString('ascii', 0, 4) !== 'RIFF' || combined.toString('ascii', 8, 12) !== 'sfbk') {
          throw new Error('下載內容不是有效的 SF2/SF3 (RIFF/sfbk) 格式');
        }
        headerValidated = true;
        const w = ensureWriter();
        downloadedBytes += combined.length;
        if (!w.write(combined)) {
          await new Promise((resolve) => w.once('drain', resolve));
        }
      } else {
        const w = ensureWriter();
        downloadedBytes += chunk.length;
        if (!w.write(chunk)) {
          await new Promise((resolve) => w.once('drain', resolve));
        }
      }

      if (totalBytes > 0) {
        const pct = Math.floor((downloadedBytes / totalBytes) * 100);
        if (pct >= lastLoggedPct + 25 || pct === 100) {
          lastLoggedPct = pct;
          const dlMB = (downloadedBytes / (1024 * 1024)).toFixed(1);
          const totMB = (totalBytes / (1024 * 1024)).toFixed(1);
          console.log(`[Muse-Sync]   ${label}: ${pct}% (${dlMB} / ${totMB} MB)`);
        }
      }
    }

    if (!headerValidated || !writer || downloadedBytes < 100_000) {
      throw new Error('下載的 SoundFont 檔案不完整或過小');
    }

    const activeWriter = writer;
    await new Promise((resolve, reject) => {
      if (streamError) {
        reject(streamError);
        return;
      }
      activeWriter.end((err) => (err ? reject(err) : resolve()));
    });

    fs.renameSync(partPath, dest);
    const sizeMB = (downloadedBytes / (1024 * 1024)).toFixed(2);
    console.log(`[Muse-Sync] 完成: ${path.basename(dest)} (${sizeMB} MB)`);
  } catch (err) {
    if (writer) {
      const w = writer;
      await new Promise((resolve) => {
        if (w.closed || w.destroyed) {
          resolve();
          return;
        }
        w.once('close', () => resolve());
        w.destroy();
      });
    }
    try {
      if (fs.existsSync(partPath)) fs.unlinkSync(partPath);
    } catch {
      // ignore
    }
    throw err;
  }
}

async function downloadWithMirrors(item) {
  const dest = path.join(targetDir, item.fileName);

  // Reuse legacy default.sf2 if it is TimGM6mb to avoid an extra download
  if (item.id === 'timgm6mb' && !isValidSoundFontFile(dest)) {
    const legacyPath = path.join(targetDir, 'default.sf2');
    if (isValidSoundFontFile(legacyPath) && fs.statSync(legacyPath).size === TIMGM_LEGACY_SIZE) {
      fs.copyFileSync(legacyPath, dest);
      console.log(`[Muse-Sync] 已沿用既有 TimGM6mb 檔案至 ${item.fileName}`);
      return true;
    }
  }

  if (isValidSoundFontFile(dest)) {
    const sizeMB = (fs.statSync(dest).size / (1024 * 1024)).toFixed(2);
    console.log(`[Muse-Sync] ${item.name} (${item.fileName}, ${sizeMB} MB) 已存在，略過下載。`);
    return true;
  }

  for (const url of item.urls) {
    try {
      await downloadToFile(url, dest, item.name);
      return true;
    } catch (err) {
      console.warn(`[Muse-Sync] 從 ${url} 下載 ${item.name} 失敗: ${err.message}`);
    }
  }

  console.warn(`[Muse-Sync] 警告：無法下載 ${item.name}，將於後續可再試或透過按需下載取得。`);
  return false;
}

async function main() {
  fs.mkdirSync(targetDir, { recursive: true });

  // Clean up any stale .part files
  for (const entry of fs.readdirSync(targetDir)) {
    if (entry.endsWith('.part')) {
      try {
        fs.unlinkSync(path.join(targetDir, entry));
      } catch {
        // ignore
      }
    }
  }

  // Optional custom default SoundFont URL (backward-compatible env var)
  const customUrl = (process.env.SOUNDFONT_URL || '').trim();
  if (customUrl) {
    const ext = customUrl.toLowerCase().includes('.sf3') ? '.sf3' : '.sf2';
    const customDest = path.join(targetDir, `custom-default${ext}`);
    if (!isValidSoundFontFile(customDest)) {
      try {
        await downloadToFile(customUrl, customDest, '自訂預設 SoundFont (SOUNDFONT_URL)');
      } catch (err) {
        console.warn(`[Muse-Sync] 自訂 SOUNDFONT_URL 下載失敗: ${err.message}`);
      }
    } else {
      console.log(`[Muse-Sync] 自訂預設 SoundFont (${path.basename(customDest)}) 已存在，略過下載。`);
    }
  }

  const profile = parsePackProfile();
  const selected = CURATED_PACKS.filter((item) => {
    if (profile === 'full') return true;
    if (profile === 'lite') return item.lite;
    return item.tier === 'core';
  });

  console.log(
    `[Muse-Sync] 準備設定高品質 SoundFont 套件 (模式: ${profile}，共 ${selected.length} 套音色庫)...`
  );

  let okCount = 0;
  for (const item of selected) {
    const ok = await downloadWithMirrors(item);
    if (ok) okCount++;
  }

  console.log(`[Muse-Sync] SoundFont 安裝作業結束：${okCount}/${selected.length} 套就緒。`);
  if (okCount === 0) {
    console.warn(
      '[Muse-Sync] 警告：沒有可用的預載 SoundFont。系統仍可啟動，前端會自動使用內建 Web Audio 備援合成器，使用者亦可自行匯入 .sf2 / .sf3 音色包。'
    );
  }
}

main().catch((err) => {
  console.error('[Muse-Sync] SoundFont 安裝腳本發生錯誤:', err);
  process.exit(0);
});
