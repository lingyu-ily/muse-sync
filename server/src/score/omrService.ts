import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseJianpuText,
  type JianpuMetadataSummary,
  type OmrEngineStatus,
  type OmrHealthStatus,
  type ParsedScore,
  type PdfOmrMode,
} from '@muse-sync/shared';
import type { CachedPreviewPage } from './jianpuPreviewCache.js';
import { parseMusicXmlBuffer } from './musicXmlParser.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface OmrConversionResult {
  score: ParsedScore;
  detectedEngine: 'staff' | 'jianpu';
  jianpuText?: string;
  jianpuSummary?: JianpuMetadataSummary;
  previewPages?: CachedPreviewPage[];
}

interface OmrJob {
  id: string;
  kind: 'pdf' | 'image';
  fileBuffer: Buffer;
  imageExt?: string;
  mode: PdfOmrMode;
  title: string;
  onProgress: (text: string) => void;
  resolve: (result: OmrConversionResult) => void;
  reject: (err: Error) => void;
}

interface PythonClassifyOutput {
  detectedMode: 'staff' | 'jianpu';
  confidence?: number;
  reason?: string;
}

interface PythonRecognizeOutput {
  title?: string;
  key?: string;
  timeSignature?: string;
  bpm?: number;
  trackCount?: number;
  jianpuText?: string;
  warnings?: string[];
  previewFiles?: Array<{ page: number; path: string; mimeType: string; bytes: number }>;
}

const DEFAULT_TIMEOUT_MS = Number(process.env.OMR_TIMEOUT_MS || 180_000);
const DEFAULT_MAX_PAGES = Number(process.env.OMR_MAX_PAGES || 20);
const DEFAULT_CONCURRENCY = Math.max(1, Math.min(4, Number(process.env.OMR_CONCURRENCY || 1)));
const DEFAULT_MAX_PREVIEW_BYTES = Math.max(
  256 * 1024,
  Math.round(Number(process.env.OMR_PREVIEW_MAX_PER_SCORE_MB || 2) * 1024 * 1024)
);

function isFlagDisabled(val: string | undefined): boolean {
  const flag = (val ?? '').trim().toLowerCase();
  return flag === '0' || flag === 'false' || flag === 'off';
}

function resolveJianpuWorkerScript(): string {
  // Works both from server/src/score (tsx dev) and server/dist/score (compiled prod)
  const candidates = [
    path.resolve(__dirname, '../../omr/jianpu_omr.py'),
    path.resolve(process.cwd(), 'server/omr/jianpu_omr.py'),
    path.resolve(process.cwd(), 'omr/jianpu_omr.py'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return candidates[0];
}

function detectAudiverisCommand(): { cmd: string | null; reason?: string } {
  if (isFlagDisabled(process.env.OMR_ENABLED)) {
    return { cmd: null, reason: '伺服器環境變數 OMR_ENABLED 已停用五線譜 PDF 辨識' };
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
    reason: '此主機未安裝 Audiveris 五線譜辨識引擎（請使用含 Audiveris 的 Docker 映像或設定 AUDIVERIS_CMD）',
  };
}

function detectJianpuPythonCommand(workerScript: string): { cmd: string | null; argsPrefix: string[]; reason?: string } {
  if (isFlagDisabled(process.env.OMR_ENABLED) || isFlagDisabled(process.env.JIANPU_OMR_ENABLED)) {
    return {
      cmd: null,
      argsPrefix: [],
      reason: '伺服器環境變數已停用簡譜 PDF／圖片辨識',
    };
  }

  if (!fs.existsSync(workerScript)) {
    return {
      cmd: null,
      argsPrefix: [],
      reason: `找不到簡譜辨識腳本：${workerScript}`,
    };
  }

  const candidates: Array<{ cmd: string; argsPrefix: string[] }> = [];
  if (process.env.JIANPU_PYTHON_CMD) {
    candidates.push({ cmd: process.env.JIANPU_PYTHON_CMD, argsPrefix: [] });
  }
  candidates.push(
    { cmd: '/opt/jianpu-omr-venv/bin/python3', argsPrefix: [] },
    { cmd: 'python3', argsPrefix: [] },
    { cmd: 'python', argsPrefix: [] }
  );
  if (process.platform === 'win32') {
    candidates.push({ cmd: 'py', argsPrefix: ['-3'] });
  }

  let lastMissingDetail = '';
  for (const cand of candidates) {
    if (path.isAbsolute(cand.cmd) && !fs.existsSync(cand.cmd)) {
      continue;
    }
    try {
      const probe = spawnSync(cand.cmd, [...cand.argsPrefix, workerScript, '--mode', 'check'], {
        encoding: 'utf8',
        timeout: 8000,
      });
      if (probe.status === 0) {
        return { cmd: cand.cmd, argsPrefix: cand.argsPrefix };
      }
      if (probe.stdout) {
        lastMissingDetail = probe.stdout.trim();
      }
    } catch {
      // try next candidate
    }
  }

  return {
    cmd: null,
    argsPrefix: [],
    reason: lastMissingDetail.includes('No module named')
      ? '本機 Python 尚未安裝簡譜辨識套件（需 pymupdf、opencv-python-headless、numpy）'
      : '此主機未安裝簡譜 OMR Python 環境（請使用含 OMR 的 Docker 映像或設定 JIANPU_PYTHON_CMD）',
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

function isValidImageMagic(buffer: Buffer): boolean {
  if (buffer.length < 12) return false;
  // PNG
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return true;
  // JPEG
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return true;
  // WebP (RIFF....WEBP)
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return true;
  }
  return false;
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
  return results.sort((a, b) => {
    const aMxl = a.toLowerCase().endsWith('.mxl') ? 0 : 1;
    const bMxl = b.toLowerCase().endsWith('.mxl') ? 0 : 1;
    return aMxl - bMxl || a.localeCompare(b);
  });
}

export class OmrService {
  private readonly audiverisCmd: string | null;
  private readonly audiverisUnavailableReason?: string;
  private readonly jianpuWorkerScript: string;
  private readonly jianpuPythonCmd: string | null;
  private readonly jianpuPythonArgsPrefix: string[];
  private readonly jianpuUnavailableReason?: string;
  private readonly queue: OmrJob[] = [];
  private activeCount = 0;

  constructor() {
    const detectedStaff = detectAudiverisCommand();
    this.audiverisCmd = detectedStaff.cmd;
    this.audiverisUnavailableReason = detectedStaff.reason;

    this.jianpuWorkerScript = resolveJianpuWorkerScript();
    const detectedJianpu = detectJianpuPythonCommand(this.jianpuWorkerScript);
    this.jianpuPythonCmd = detectedJianpu.cmd;
    this.jianpuPythonArgsPrefix = detectedJianpu.argsPrefix;
    this.jianpuUnavailableReason = detectedJianpu.reason;
  }

  getStatus(): OmrHealthStatus {
    const staff: OmrEngineStatus = {
      available: Boolean(this.audiverisCmd),
      engine: 'Audiveris',
      reason: this.audiverisUnavailableReason,
    };
    const jianpu: OmrEngineStatus = {
      available: Boolean(this.jianpuPythonCmd),
      engine: 'Python Jianpu OMR',
      reason: this.jianpuUnavailableReason,
    };

    const available = staff.available || jianpu.available;
    const engineNames = [
      staff.available ? 'Audiveris' : null,
      jianpu.available ? 'Jianpu OMR' : null,
    ].filter(Boolean);

    let reason: string | undefined;
    if (!available) {
      reason = '本主機未啟用五線譜（Audiveris）與簡譜（Python）辨識引擎；MIDI、MusicXML 與純文字簡譜仍可正常使用';
    } else if (!staff.available) {
      reason = `目前僅支援簡譜 PDF／圖片辨識（${staff.reason}）`;
    } else if (!jianpu.available) {
      reason = `目前僅支援五線譜 PDF 辨識（${jianpu.reason}）`;
    }

    return {
      available,
      engine: engineNames.length > 0 ? engineNames.join(' + ') : 'Audiveris + Jianpu OMR',
      reason,
      staff,
      jianpu,
    };
  }

  convertPdfToScore(
    pdfBuffer: Buffer,
    title: string,
    scoreId: string,
    mode: PdfOmrMode,
    onProgress: (text: string) => void
  ): Promise<OmrConversionResult> {
    if (mode === 'staff' && !this.audiverisCmd) {
      return Promise.reject(
        new Error(this.audiverisUnavailableReason ?? '目前伺服器未啟用五線譜 Audiveris OMR 引擎')
      );
    }
    if (mode === 'jianpu' && !this.jianpuPythonCmd) {
      return Promise.reject(
        new Error(this.jianpuUnavailableReason ?? '目前伺服器未啟用簡譜 OMR 引擎，可改用純文字簡譜匯入')
      );
    }
    if (mode === 'auto' && !this.audiverisCmd && !this.jianpuPythonCmd) {
      return Promise.reject(
        new Error(this.getStatus().reason ?? '目前伺服器未啟用任何 PDF OMR 引擎，請改上傳 .mid / .musicxml 或純文字簡譜')
      );
    }

    if (pdfBuffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
      return Promise.reject(new Error('上傳的檔案不是有效的 PDF 文件'));
    }

    const pages = estimatePdfPageCount(pdfBuffer);
    if (pages > DEFAULT_MAX_PAGES) {
      return Promise.reject(new Error(`PDF 頁數過多（偵測約 ${pages} 頁，單次上限 ${DEFAULT_MAX_PAGES} 頁）`));
    }

    return new Promise<OmrConversionResult>((resolve, reject) => {
      this.queue.push({
        id: scoreId,
        kind: 'pdf',
        fileBuffer: pdfBuffer,
        mode,
        title,
        onProgress,
        resolve,
        reject,
      });
      if (this.activeCount >= DEFAULT_CONCURRENCY) {
        onProgress(`排隊等待 OMR 解析中（佇列第 ${this.queue.length} 位）...`);
      }
      this.drainQueue();
    });
  }

  convertImageToScore(
    imageBuffer: Buffer,
    imageExt: string,
    title: string,
    scoreId: string,
    onProgress: (text: string) => void
  ): Promise<OmrConversionResult> {
    if (!this.jianpuPythonCmd) {
      return Promise.reject(
        new Error(this.jianpuUnavailableReason ?? '目前伺服器未啟用簡譜圖片辨識引擎，可改用純文字簡譜匯入')
      );
    }
    if (!isValidImageMagic(imageBuffer)) {
      return Promise.reject(new Error('上傳的檔案不是有效的 PNG / JPEG / WebP 圖片'));
    }

    return new Promise<OmrConversionResult>((resolve, reject) => {
      this.queue.push({
        id: scoreId,
        kind: 'image',
        fileBuffer: imageBuffer,
        imageExt: imageExt.startsWith('.') ? imageExt : `.${imageExt}`,
        mode: 'jianpu',
        title,
        onProgress,
        resolve,
        reject,
      });
      if (this.activeCount >= DEFAULT_CONCURRENCY) {
        onProgress(`排隊等待簡譜辨識中（佇列第 ${this.queue.length} 位）...`);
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

  private async runJob(job: OmrJob): Promise<OmrConversionResult> {
    const tmpBase = path.join(os.tmpdir(), 'muse-sync-omr', job.id);
    const outDir = path.join(tmpBase, 'out');
    const previewDir = path.join(tmpBase, 'previews');
    const ext = job.kind === 'pdf' ? '.pdf' : (job.imageExt || '.png');
    const inputPath = path.join(tmpBase, `input${ext}`);

    try {
      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(inputPath, job.fileBuffer);

      // Direct image upload always uses Python Jianpu OMR
      if (job.kind === 'image') {
        return await this.runJianpuJob(job, inputPath, outDir, previewDir, 'image');
      }

      // Resolve target engine for PDF
      let targetEngine: 'staff' | 'jianpu';
      if (job.mode === 'staff') {
        targetEngine = 'staff';
      } else if (job.mode === 'jianpu') {
        targetEngine = 'jianpu';
      } else {
        // mode === 'auto'
        if (this.audiverisCmd && this.jianpuPythonCmd) {
          job.onProgress('正在自動偵測 PDF 為五線譜或簡譜...');
          const classified = await this.execJianpuClassify(inputPath);
          targetEngine = classified.detectedMode === 'jianpu' ? 'jianpu' : 'staff';
          if (classified.reason) {
            job.onProgress(
              targetEngine === 'jianpu'
                ? `偵測為簡譜（${classified.reason}），啟動簡譜辨識...`
                : `偵測為五線譜（${classified.reason}），啟動 Audiveris...`
            );
          }
        } else if (this.jianpuPythonCmd) {
          targetEngine = 'jianpu';
        } else {
          targetEngine = 'staff';
        }
      }

      if (targetEngine === 'jianpu') {
        return await this.runJianpuJob(job, inputPath, outDir, previewDir, 'pdf');
      }

      return await this.runStaffAudiverisJob(job, inputPath, outDir);
    } finally {
      try {
        fs.rmSync(tmpBase, { recursive: true, force: true });
      } catch {
        // ignore temp cleanup failure
      }
    }
  }

  private async runStaffAudiverisJob(
    job: OmrJob,
    inputPath: string,
    outDir: string
  ): Promise<OmrConversionResult> {
    job.onProgress('正在啟動 Audiveris 五線譜光學辨識...');
    await this.execAudiveris(inputPath, outDir, job.onProgress);

    const xmlFiles = findGeneratedMusicXmlFiles(outDir);
    if (xmlFiles.length === 0) {
      throw new Error(
        'Audiveris 未能從此 PDF 辨識出有效五線譜（若此檔為簡譜，請手動切換為「簡譜」模式重新上傳）'
      );
    }

    job.onProgress('辨識完成，正在建構互動樂譜資料...');
    const primaryFile = xmlFiles[0];
    const fileBuf = fs.readFileSync(primaryFile);
    const isMxl = primaryFile.toLowerCase().endsWith('.mxl');

    const score = parseMusicXmlBuffer(fileBuf, isMxl, job.title, job.id, 'pdf');
    return {
      score,
      detectedEngine: 'staff',
    };
  }

  private async runJianpuJob(
    job: OmrJob,
    inputPath: string,
    outDir: string,
    previewDir: string,
    sourceFormat: 'pdf' | 'image'
  ): Promise<OmrConversionResult> {
    const outJsonPath = path.join(outDir, 'jianpu.json');
    job.onProgress(sourceFormat === 'pdf' ? '正在啟動離線簡譜 PDF 辨識...' : '正在啟動離線簡譜圖片辨識...');

    await this.execJianpuRecognize(inputPath, outJsonPath, previewDir, job.title, job.onProgress);

    if (!fs.existsSync(outJsonPath)) {
      throw new Error('簡譜辨識未產出有效結果');
    }

    const rawOutput = JSON.parse(fs.readFileSync(outJsonPath, 'utf8')) as PythonRecognizeOutput;
    const jianpuText = (rawOutput.jianpuText || '').trim();
    if (!jianpuText) {
      throw new Error('未能從檔案中擷取出有效簡譜音符，請確認檔案清晰度或改用純文字簡譜匯入');
    }

    job.onProgress('辨識完成，正在解析簡譜音符與節奏...');
    const parsed = parseJianpuText(jianpuText, {
      id: job.id,
      fallbackTitle: job.title,
      sourceFormat,
    });

    // Merge Python CV warnings and parser beat-validation warnings (deduplicated)
    const mergedWarnings = Array.from(
      new Set([...(rawOutput.warnings ?? []), ...parsed.summary.warnings])
    ).slice(0, 8);

    const previewPages: CachedPreviewPage[] = [];
    for (const pf of rawOutput.previewFiles ?? []) {
      if (pf.path && fs.existsSync(pf.path)) {
        previewPages.push({
          data: fs.readFileSync(pf.path),
          mimeType: pf.mimeType || 'image/jpeg',
        });
      }
    }

    return {
      score: parsed.score,
      detectedEngine: 'jianpu',
      jianpuText: parsed.normalizedText,
      jianpuSummary: {
        ...parsed.summary,
        warnings: mergedWarnings,
      },
      previewPages,
    };
  }

  private execJianpuClassify(inputPdfPath: string): Promise<PythonClassifyOutput> {
    return new Promise<PythonClassifyOutput>((resolve) => {
      if (!this.jianpuPythonCmd) {
        resolve({ detectedMode: 'staff' });
        return;
      }

      const child = spawn(
        this.jianpuPythonCmd,
        [...this.jianpuPythonArgsPrefix, this.jianpuWorkerScript, '--mode', 'classify', '--input', inputPdfPath],
        { stdio: ['ignore', 'pipe', 'pipe'] }
      );

      let stdout = '';
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        child.kill('SIGKILL');
        resolve({ detectedMode: 'staff' });
      }, 15_000);

      child.stdout?.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8');
      });

      child.on('error', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ detectedMode: 'staff' });
      });

      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (code !== 0) {
          resolve({ detectedMode: 'staff' });
          return;
        }
        try {
          const parsed = JSON.parse(stdout.trim()) as PythonClassifyOutput;
          resolve({
            detectedMode: parsed.detectedMode === 'jianpu' ? 'jianpu' : 'staff',
            confidence: parsed.confidence,
            reason: parsed.reason,
          });
        } catch {
          resolve({ detectedMode: 'staff' });
        }
      });
    });
  }

  private execJianpuRecognize(
    inputPath: string,
    outJsonPath: string,
    previewDir: string,
    title: string,
    onProgress: (text: string) => void
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const cmd = this.jianpuPythonCmd!;
      const args = [
        ...this.jianpuPythonArgsPrefix,
        this.jianpuWorkerScript,
        '--mode',
        'recognize',
        '--input',
        inputPath,
        '--output-json',
        outJsonPath,
        '--title',
        title,
        '--preview-dir',
        previewDir,
        '--max-pages',
        String(DEFAULT_MAX_PAGES),
        '--max-preview-bytes',
        String(DEFAULT_MAX_PREVIEW_BYTES),
      ];

      const child = spawn(cmd, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      let stderrTail = '';
      let settled = false;

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        child.kill('SIGKILL');
        reject(new Error(`簡譜辨識逾時（超過 ${Math.round(DEFAULT_TIMEOUT_MS / 1000)} 秒）`));
      }, DEFAULT_TIMEOUT_MS);

      const handleStderr = (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        stderrTail = (stderrTail + text).slice(-1400);
        for (const rawLine of text.split(/\r?\n/)) {
          const line = rawLine.trim();
          const m = line.match(/^\[JIANPU_OMR\]\s+(?:[A-Z]+\s+)?(.+)$/);
          if (m && m[1]) {
            onProgress(m[1].trim());
          }
        }
      };

      child.stderr?.on('data', handleStderr);

      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error(`無法執行簡譜辨識程序：${err.message}`));
      });

      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (code === 0) {
          resolve();
        } else {
          const errLine = stderrTail
            .split(/\r?\n/)
            .map((s) => s.trim())
            .filter((s) => s.startsWith('ERROR:'))
            .pop();
          const hint = errLine
            ? errLine.replace(/^ERROR:\s*/, '').slice(0, 200)
            : stderrTail.trim().split('\n').slice(-2).join(' ').slice(0, 180);
          reject(new Error(hint || `簡譜辨識失敗（代碼 ${code}）`));
        }
      });
    });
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
