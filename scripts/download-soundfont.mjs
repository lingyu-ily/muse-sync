import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const targetDir = path.resolve(__dirname, '../server/public/soundfonts');
const targetFile = path.join(targetDir, 'default.sf2');

const DEFAULT_URLS = [
  process.env.SOUNDFONT_URL,
  'https://raw.githubusercontent.com/craffel/pretty-midi/main/pretty_midi/TimGM6mb.sf2',
  'https://raw.githubusercontent.com/arbruijn/TimGM6mb/master/TimGM6mb.sf2',
].filter(Boolean);

async function downloadFile(url, dest) {
  console.log(`[Muse-Sync] 正在下載預設 SoundFont: ${url}`);
  const response = await fetch(url, {
    redirect: 'follow',
    headers: { 'User-Agent': 'Muse-Sync-Setup/1.0' },
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status} ${response.statusText}`);
  }

  const arrayBuffer = await response.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);

  // Verify RIFF / sfbk header
  if (buffer.length < 12 || buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'sfbk') {
    throw new Error('下載的檔案不是有效的 SF2 (RIFF/sfbk) 格式');
  }

  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, buffer);
  const sizeMB = (buffer.length / (1024 * 1024)).toFixed(2);
  console.log(`[Muse-Sync] 預設 SoundFont 下載完成: ${dest} (${sizeMB} MB)`);
}

async function main() {
  if (fs.existsSync(targetFile) && fs.statSync(targetFile).size > 100_000) {
    const sizeMB = (fs.statSync(targetFile).size / (1024 * 1024)).toFixed(2);
    console.log(`[Muse-Sync] 預設 SoundFont 已存在 (${sizeMB} MB)，略過下載。`);
    return;
  }

  fs.mkdirSync(targetDir, { recursive: true });

  for (const url of DEFAULT_URLS) {
    try {
      await downloadFile(url, targetFile);
      return;
    } catch (err) {
      console.warn(`[Muse-Sync] 從 ${url} 下載失敗: ${err.message}`);
    }
  }

  console.warn(
    '[Muse-Sync] 警告：無法下載預設 SoundFont。系統仍可啟動，前端會自動使用內建 Web Audio 備援合成器，使用者亦可自行匯入 .sf2 音色包。'
  );
}

main().catch((err) => {
  console.error('[Muse-Sync] SoundFont 安裝腳本發生錯誤:', err);
  process.exit(0);
});
