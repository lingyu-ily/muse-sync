import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { OmrHealthStatus, ParsedScore } from '@muse-sync/shared';
import { parseMusicXmlBuffer } from './musicXmlParser.js';

interface OmrJob {
  id: string;
  pdfBuffer: Buffer;
  title: string;
  onProgress: (text: string) => void;
  resolve: (score: ParsedScore) => void;
  reject: (err: Error) => void;
}

const DEFAULT_TIMEOUT_MS = Number(process.env.OMR_TIMEOUT_MS || 180_000);
const DEFAULT_MAX_PAGES = Number(process.env.OMR_MAX_PAGES || 20);
const DEFAULT_CONCURRENCY = Math.max(1, Math.min(4, Number(process.env.OMR_CONCURRENCY || 1)));

function detectAudiverisCommand(): { cmd: string | null; reason?: string } {
  const flag = (process.env.OMR_ENABLED ?? '').trim().toLowerCase();
  if (flag === '0' || flag === 'false' || flag === 'off') {
    return { cmd: null, reason: '伺服器環境變數 OMR_ENABLED 已停用 PDF 辨識' };
  }

  const candidates: string[] = [];
  if (process.env.AUDIVERIS_CMD) {
    candidates.push(process.env.AUDIVERIS_CMD);
  }
  candidates.push('/opt/audiveris/bin/Audiveris', '/usr/local/bin/audiveris', 'Audiveris', 'audiveris');

  for (const candidate of candidates) {
    if (path.isAbsolute(candidate)) {
      if (fs.existsSync(candidate)) {
        return { cmd: candidate };
      }
      continue;
    }
    const probe = spawnSync(process.platform === 'win32' ? 'where' : 'which', [candidate], {
      stdio: 'ignore',
    });
    if (probe.status === 0) {
      return { cmd: candidate };
    }
  }

  return {
    cmd: null,
    reason: '此主機未安裝 Audiveris OMR 引擎（請使用包含 Audiveris 的單一 Docker 映像或設定 AUDIVERIS_CMD）',
  };
}

/**
 * Lightweight heuristic PDF page counter without external dependencies.
 */
function estimatePdfPageCount(buffer: Buffer): number {
  const text = buffer.toString('latin1');
  const matches = text.match(/\/Type\s*\/Page\b(?!s)/g);
  return matches ? matches.length : 1;
}

function findGeneratedMusicXmlFiles(dir: string): string[] {
  const results: string[] = [];
  const walk = (cur: string) => {
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else {
        const lower = entry.name.toLowerCase();
        if (lower.endsWith('.mxl') || lower.endsWith('.musicxml') || lower.endsWith('.xml')) {
          results.push(full);
        }
      }
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  // Prefer .mxl first, then deterministic sort
  return results.sort((a, b) => {
    const aMxl = a.toLowerCase().endsWith('.mxl') ? 0 : 1;
    const bMxl = b.toLowerCase().endsWith('.mxl') ? 0 : 1;
    return aMxl - bMxl || a.localeCompare(b);
  });
}

export class OmrService {
  private readonly audiverisCmd: string | null;
  private readonly unavailableReason?: string;
  private readonly queue: OmrJob[] = [];
  private activeCount = 0;

  constructor() {
    const detected = detectAudiverisCommand();
    this.audiverisCmd = detected.cmd;
    this.unavailableReason = detected.reason;
  }

  getStatus(): OmrHealthStatus {
    return {
      available: Boolean(this.audiverisCmd),
      engine: 'Audiveris',
      reason: this.unavailableReason,
    };
  }

  convertPdfToScore(
    pdfBuffer: Buffer,
    title: string,
    scoreId: string,
    onProgress: (text: string) => void
  ): Promise<ParsedScore> {
    if (!this.audiverisCmd) {
      return Promise.reject(
        new Error(this.unavailableReason ?? '目前伺服器未啟用 PDF OMR 引擎，請改上傳 .mid 或 .musicxml')
      );
    }

    if (pdfBuffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
      return Promise.reject(new Error('上傳的檔案不是有效的 PDF 文件'));
    }

    const pages = estimatePdfPageCount(pdfBuffer);
    if (pages > DEFAULT_MAX_PAGES) {
      return Promise.reject(new Error(`PDF 頁數過多（偵測約 ${pages} 頁，單次上限 ${DEFAULT_MAX_PAGES} 頁）`));
    }

    return new Promise<ParsedScore>((resolve, reject) => {
      this.queue.push({ id: scoreId, pdfBuffer, title, onProgress, resolve, reject });
      if (this.activeCount >= DEFAULT_CONCURRENCY) {
        onProgress(`排隊等待 OMR 解析中（佇列第 ${this.queue.length} 位）...`);
      }
      this.drainQueue();
    });
  }

  private drainQueue(): void {
    while (this.activeCount < DEFAULT_CONCURRENCY && this.queue.length > 0) {
      const job = this.queue.shift()!;
      this.activeCount++;
      void this.runJob(job)
        .then(job.resolve, job.reject)
        .finally(() => {
          this.activeCount--;
          this.drainQueue();
        });
    }
  }

  private async runJob(job: OmrJob): Promise<ParsedScore> {
    const tmpBase = path.join(os.tmpdir(), 'muse-sync-omr', job.id);
    const outDir = path.join(tmpBase, 'out');
    const inputPath = path.join(tmpBase, 'input.pdf');

    try {
      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(inputPath, job.pdfBuffer);
      job.onProgress('正在啟動 Audiveris 樂譜光學辨識...');

      await this.execAudiveris(inputPath, outDir, job.onProgress);

      const xmlFiles = findGeneratedMusicXmlFiles(outDir);
      if (xmlFiles.length === 0) {
        throw new Error('Audiveris 未能從此 PDF 辨識出有效樂譜（建議使用清晰數位排版五線譜 PDF 或改用 MIDI/MusicXML）');
      }

      job.onProgress('辨識完成，正在建構互動樂譜資料...');
      const primaryFile = xmlFiles[0];
      const fileBuf = fs.readFileSync(primaryFile);
      const isMxl = primaryFile.toLowerCase().endsWith('.mxl');

      return parseMusicXmlBuffer(fileBuf, isMxl, job.title, job.id, 'pdf');
    } finally {
      try {
        fs.rmSync(tmpBase, { recursive: true, force: true });
      } catch {
        // ignore temp cleanup failure
      }
    }
  }

  private execAudiveris(
    inputPdfPath: string,
    outDir: string,
    onProgress: (text: string) => void
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const cmd = this.audiverisCmd!;
      const child = spawn(cmd, ['-batch', '-export', '-output', outDir, inputPdfPath], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          JAVA_TOOL_OPTIONS: process.env.JAVA_TOOL_OPTIONS || '-Djava.awt.headless=true -Xmx1200m',
        },
      });

      let stderrTail = '';
      let settled = false;

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        child.kill('SIGKILL');
        reject(new Error(`PDF 樂譜辨識逾時（超過 ${Math.round(DEFAULT_TIMEOUT_MS / 1000)} 秒）`));
      }, DEFAULT_TIMEOUT_MS);

      const handleOutput = (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        stderrTail = (stderrTail + text).slice(-1200);
        if (/LOAD|BINARY|SCALE|GRID/i.test(text)) {
          onProgress('正在偵測五線譜與小節線...');
        } else if (/SYMBOLS|RHYTHM|PAGE/i.test(text)) {
          onProgress('正在辨識音符、拍號與調號...');
        } else if (/EXPORT|Book exported/i.test(text)) {
          onProgress('正在匯出 MusicXML...');
        }
      };

      child.stdout?.on('data', handleOutput);
      child.stderr?.on('data', handleOutput);

      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error(`無法執行 Audiveris：${err.message}`));
      });

      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (code === 0) {
          resolve();
        } else {
          const hint = stderrTail.trim().split('\n').slice(-2).join(' ').slice(0, 180);
          reject(new Error(`PDF 樂譜辨識失敗（代碼 ${code}）${hint ? `：${hint}` : ''}`));
        }
      });
    });
  }
}

export const omrService = new OmrService();
