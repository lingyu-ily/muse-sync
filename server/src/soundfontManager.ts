import fs from 'node:fs';
import path from 'node:path';
import {
  BASE_SOUNDFONT_ID,
  CURATED_SOUNDFONTS,
  DEFAULT_SOUNDFONT_ID,
  getCuratedSoundFont,
  type SoundFontCatalogDefinition,
  type SoundFontCatalogEntry,
  type SoundFontCatalogResponse,
  type SoundFontDownloadProgress,
  type SoundFontFormat,
  type SoundFontHealthSummary,
} from '@muse-sync/shared';

const MIN_VALID_SF_BYTES = 100_000;
const TIMGM_LEGACY_SIZE = 5_994_284;
const LEGACY_IGNORED_FILENAMES = new Set(['timgm6mb.sf2']);

interface ActiveDownload {
  progress: SoundFontDownloadProgress;
  promise: Promise<void>;
}

export interface SoundFontManagerOptions {
  soundfontsDir: string;
  /** Optional tracked directory containing bundled built-in soundfonts (e.g. FFXIV base SF3) */
  bundledSoundfontsDir?: string;
  onDemandEnabled?: boolean;
  fetchImpl?: typeof fetch;
}

export type EnsureDownloadResult =
  | { ok: true; status: 'ready' | 'downloading'; item: SoundFontCatalogEntry }
  | { ok: false; code: 'NOT_FOUND' | 'ON_DEMAND_DISABLED'; statusCode: number; message: string };

function isValidSoundFontOnDisk(filePath: string): { valid: boolean; sizeBytes: number } {
  try {
    if (!fs.existsSync(filePath)) return { valid: false, sizeBytes: 0 };
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size < MIN_VALID_SF_BYTES) {
      return { valid: false, sizeBytes: stat.size };
    }
    const fd = fs.openSync(filePath, 'r');
    try {
      const header = Buffer.alloc(12);
      const bytesRead = fs.readSync(fd, header, 0, 12, 0);
      const valid =
        bytesRead === 12 &&
        header.toString('ascii', 0, 4) === 'RIFF' &&
        header.toString('ascii', 8, 12) === 'sfbk';
      return { valid, sizeBytes: stat.size };
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return { valid: false, sizeBytes: 0 };
  }
}

function detectFormat(fileName: string): SoundFontFormat | null {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.sf3')) return 'sf3';
  if (lower.endsWith('.sf2')) return 'sf2';
  return null;
}

function friendlyNameFromFile(fileName: string): string {
  const base = path.basename(fileName, path.extname(fileName));
  if (base === 'custom-default') return '伺服器自訂預設音色';
  if (base === 'default') return '伺服器自訂預設音色 (default.sf2)';
  return base.replace(/[_-]+/g, ' ').trim() || fileName;
}

export class SoundFontManager {
  private readonly soundfontsDir: string;
  private readonly bundledSoundfontsDir?: string;
  private readonly onDemandEnabled: boolean;
  private readonly fetchImpl: typeof fetch;
  private readonly activeDownloads = new Map<string, ActiveDownload>();
  private readonly lastErrors = new Map<string, string>();

  constructor(options: SoundFontManagerOptions) {
    this.soundfontsDir = options.soundfontsDir;
    this.bundledSoundfontsDir = options.bundledSoundfontsDir;
    this.onDemandEnabled = options.onDemandEnabled ?? true;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private checkCuratedFileOnDisk(def: SoundFontCatalogDefinition): { valid: boolean; sizeBytes: number } {
    const primary = isValidSoundFontOnDisk(path.join(this.soundfontsDir, def.fileName));
    if (primary.valid) return primary;
    if (def.bundled && this.bundledSoundfontsDir) {
      const bundled = isValidSoundFontOnDisk(path.join(this.bundledSoundfontsDir, def.fileName));
      if (bundled.valid) return bundled;
    }
    return primary;
  }

  private buildCuratedEntry(def: SoundFontCatalogDefinition): SoundFontCatalogEntry {
    const check = this.checkCuratedFileOnDisk(def);
    const active = this.activeDownloads.get(def.id);
    const errMsg = this.lastErrors.get(def.id);

    let availability: SoundFontCatalogEntry['availability'] = 'remote';
    if (check.valid) {
      availability = 'ready';
    } else if (active) {
      availability = 'downloading';
    } else if (errMsg) {
      availability = 'error';
    } else if (def.bundled && def.urls.length === 0) {
      availability = 'error';
    }

    return {
      id: def.id,
      name: def.name,
      fileName: def.fileName,
      format: def.format,
      tier: def.tier,
      isBase: def.isBase,
      bundled: def.bundled,
      nativeFfxivMapping: def.nativeFfxivMapping,
      sizeBytes: check.valid ? check.sizeBytes : def.sizeBytes,
      actualSizeBytes: check.valid ? check.sizeBytes : undefined,
      uncompressedHintMB: def.uncompressedHintMB,
      license: def.license,
      description: def.description,
      tags: [...def.tags],
      recommended: def.recommended,
      url: `/soundfonts/${encodeURIComponent(def.fileName)}`,
      availability,
      downloadProgress: active ? { ...active.progress } : undefined,
      errorMessage:
        availability === 'error'
          ? errMsg || (def.bundled ? '伺服器缺少內建基底音色檔' : undefined)
          : undefined,
    };
  }

  private discoverLocalEntries(): SoundFontCatalogEntry[] {
    if (!fs.existsSync(this.soundfontsDir)) return [];

    const curatedFileNames = new Set(CURATED_SOUNDFONTS.map((sf) => sf.fileName.toLowerCase()));

    const locals: SoundFontCatalogEntry[] = [];
    let dirEntries: string[];
    try {
      dirEntries = fs.readdirSync(this.soundfontsDir).sort((a, b) => a.localeCompare(b));
    } catch {
      return [];
    }

    for (const fileName of dirEntries) {
      const lower = fileName.toLowerCase();
      if (lower.endsWith('.part')) continue;
      if (LEGACY_IGNORED_FILENAMES.has(lower)) continue;
      const format = detectFormat(fileName);
      if (!format) continue;
      if (curatedFileNames.has(lower)) continue;

      const filePath = path.join(this.soundfontsDir, fileName);
      const check = isValidSoundFontOnDisk(filePath);
      if (!check.valid) continue;

      // Avoid showing legacy TimGM6mb default.sf2 left over from earlier versions
      if (lower === 'default.sf2' && check.sizeBytes === TIMGM_LEGACY_SIZE) {
        continue;
      }

      const isCustomDefault = lower === 'custom-default.sf2' || lower === 'custom-default.sf3';
      const isLegacyDefault = lower === 'default.sf2';

      locals.push({
        id: isCustomDefault ? 'custom-default' : isLegacyDefault ? 'legacy-default' : `local:${fileName}`,
        name: friendlyNameFromFile(fileName),
        fileName,
        format,
        tier: 'server-local',
        sizeBytes: check.sizeBytes,
        actualSizeBytes: check.sizeBytes,
        license: '伺服器本地託管',
        description: isCustomDefault
          ? '由伺服器環境變數 SOUNDFONT_URL 指定的預設音色庫。'
          : isLegacyDefault
            ? '伺服器目錄中的自訂 default.sf2 音色庫。'
            : '管理員放入伺服器 soundfonts 目錄的本地音色庫。',
        tags: ['伺服器本地', format.toUpperCase()],
        recommended: isCustomDefault || isLegacyDefault,
        url: `/soundfonts/${encodeURIComponent(fileName)}`,
        availability: 'ready',
      });
    }

    return locals;
  }

  private resolveDefaultId(items: SoundFontCatalogEntry[]): string {
    const customDefault = items.find((i) => i.id === 'custom-default' && i.availability === 'ready');
    if (customDefault) return customDefault.id;

    // If operator mounted a custom non-TimGM default.sf2, respect it as server default
    const legacyCustomDefault = items.find(
      (i) =>
        i.id === 'legacy-default' &&
        i.availability === 'ready' &&
        i.actualSizeBytes !== TIMGM_LEGACY_SIZE
    );
    if (legacyCustomDefault) return legacyCustomDefault.id;

    const preferredDefault = items.find((i) => i.id === DEFAULT_SOUNDFONT_ID && i.availability === 'ready');
    if (preferredDefault) return preferredDefault.id;

    const firstReadyNonBaseCore = items.find(
      (i) => i.tier === 'core' && !i.isBase && i.availability === 'ready'
    );
    if (firstReadyNonBaseCore) return firstReadyNonBaseCore.id;

    const baseReady = items.find((i) => i.id === BASE_SOUNDFONT_ID && i.availability === 'ready');
    if (baseReady) return baseReady.id;

    const anyReady = items.find((i) => i.availability === 'ready');
    if (anyReady) return anyReady.id;

    return DEFAULT_SOUNDFONT_ID;
  }

  getCatalog(): SoundFontCatalogResponse {
    const curatedItems = CURATED_SOUNDFONTS.map((def) => this.buildCuratedEntry(def));
    const localItems = this.discoverLocalEntries();
    const items = [...curatedItems, ...localItems];
    const defaultId = this.resolveDefaultId(items);

    return {
      defaultId,
      baseId: BASE_SOUNDFONT_ID,
      onDemandEnabled: this.onDemandEnabled,
      items,
    };
  }

  getItemStatus(id: string): SoundFontCatalogEntry | null {
    const catalog = this.getCatalog();
    return catalog.items.find((item) => item.id === id) ?? null;
  }

  getHealthSummary(): SoundFontHealthSummary {
    const catalog = this.getCatalog();
    const readyCount = catalog.items.filter((i) => i.availability === 'ready').length;
    return {
      readyCount,
      totalCatalog: CURATED_SOUNDFONTS.length,
      defaultId: catalog.defaultId,
      baseId: BASE_SOUNDFONT_ID,
      onDemandEnabled: this.onDemandEnabled,
    };
  }

  hasAnyReadySoundFont(): boolean {
    const catalog = this.getCatalog();
    return catalog.items.some((i) => i.availability === 'ready');
  }

  ensureDownload(id: string): EnsureDownloadResult {
    const def = getCuratedSoundFont(id);
    if (!def) {
      return {
        ok: false,
        code: 'NOT_FOUND',
        statusCode: 404,
        message: '找不到指定的官方 SoundFont 目錄項目',
      };
    }

    const current = this.buildCuratedEntry(def);
    if (current.availability === 'ready') {
      return { ok: true, status: 'ready', item: current };
    }

    if (def.urls.length === 0) {
      return {
        ok: false,
        code: 'NOT_FOUND',
        statusCode: 404,
        message: '此內建音色檔未安裝於伺服器資產目錄且不支援遠端下載',
      };
    }

    if (!this.onDemandEnabled) {
      return {
        ok: false,
        code: 'ON_DEMAND_DISABLED',
        statusCode: 403,
        message: '伺服器目前未開放按需下載額外 SoundFont，請聯絡管理員或自行匯入本機檔案',
      };
    }

    if (!this.activeDownloads.has(def.id)) {
      this.lastErrors.delete(def.id);
      const progress: SoundFontDownloadProgress = {
        downloadedBytes: 0,
        totalBytes: def.sizeBytes,
        percent: 0,
      };
      const promise = this.runDownloadTask(def, progress).finally(() => {
        this.activeDownloads.delete(def.id);
      });
      this.activeDownloads.set(def.id, { progress, promise });
    }

    return {
      ok: true,
      status: 'downloading',
      item: this.buildCuratedEntry(def),
    };
  }

  /** Exposed for tests to await active download completion cleanly */
  async waitForDownload(id: string): Promise<void> {
    const active = this.activeDownloads.get(id);
    if (active) {
      await active.promise;
    }
  }

  private async runDownloadTask(
    def: SoundFontCatalogDefinition,
    progress: SoundFontDownloadProgress
  ): Promise<void> {
    const dest = path.join(this.soundfontsDir, def.fileName);
    let lastError = '下載失敗';

    for (const url of def.urls) {
      try {
        await this.downloadFromUrl(url, dest, def.sizeBytes, progress);
        this.lastErrors.delete(def.id);
        console.log(`[Muse-Sync] 按需下載 SoundFont 完成: ${def.name} (${def.fileName})`);
        return;
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
        console.warn(`[Muse-Sync] 按需下載 ${def.id} (${url}) 失敗: ${lastError}`);
      }
    }

    this.lastErrors.set(def.id, `無法從鏡像下載：${lastError}`);
  }

  private async downloadFromUrl(
    url: string,
    dest: string,
    fallbackTotalBytes: number,
    progress: SoundFontDownloadProgress
  ): Promise<void> {
    const partPath = `${dest}.part`;
    const response = await this.fetchImpl(url, {
      redirect: 'follow',
      headers: { 'User-Agent': 'Muse-Sync-Server/2.0' },
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${response.statusText}`);
    }
    if (!response.body) {
      throw new Error('回應缺少串流資料');
    }

    const contentLength = Number(response.headers.get('content-length') || 0);
    progress.totalBytes = contentLength > 0 ? contentLength : fallbackTotalBytes;
    progress.downloadedBytes = 0;
    progress.percent = 0;

    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const reader = response.body.getReader();

    let writer: fs.WriteStream | null = null;
    let streamError: Error | null = null;
    const headerChunks: Buffer[] = [];
    let headerBytes = 0;
    let headerValidated = false;
    let downloadedBytes = 0;

    const createWriter = (): fs.WriteStream => {
      const w = fs.createWriteStream(partPath);
      w.on('error', (err) => {
        streamError = err;
      });
      return w;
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
          if (headerBytes < 12) {
            continue;
          }
          const combined = Buffer.concat(headerChunks);
          if (
            combined.toString('ascii', 0, 4) !== 'RIFF' ||
            combined.toString('ascii', 8, 12) !== 'sfbk'
          ) {
            throw new Error('檔案不是有效的 SF2/SF3 (RIFF/sfbk) 格式');
          }
          headerValidated = true;
          writer = createWriter();
          downloadedBytes += combined.length;
          if (!writer.write(combined)) {
            await new Promise<void>((resolve) => writer!.once('drain', resolve));
          }
        } else {
          if (!writer) writer = createWriter();
          downloadedBytes += chunk.length;
          if (!writer.write(chunk)) {
            await new Promise<void>((resolve) => writer!.once('drain', resolve));
          }
        }

        progress.downloadedBytes = downloadedBytes;
        const denom = progress.totalBytes > 0 ? progress.totalBytes : fallbackTotalBytes;
        progress.percent = denom > 0 ? Math.min(99, Math.round((downloadedBytes / denom) * 100)) : 0;
      }

      if (!headerValidated || !writer || downloadedBytes < MIN_VALID_SF_BYTES) {
        throw new Error('下載的 SoundFont 檔案不完整');
      }

      const activeWriter = writer;
      await new Promise<void>((resolve, reject) => {
        if (streamError) {
          reject(streamError);
          return;
        }
        activeWriter.end((err?: Error | null) => (err ? reject(err) : resolve()));
      });

      fs.renameSync(partPath, dest);
      progress.totalBytes = downloadedBytes;
      progress.percent = 100;
    } catch (err) {
      if (writer) {
        const w = writer;
        await new Promise<void>((resolve) => {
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
}
