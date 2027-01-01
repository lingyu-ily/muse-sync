export interface CachedPreviewPage {
  data: Buffer;
  mimeType: string;
}

interface CacheEntry {
  roomCode: string;
  scoreId: string;
  pages: CachedPreviewPage[];
  totalBytes: number;
}

export interface JianpuPreviewCacheOptions {
  maxPerScoreBytes?: number;
  maxTotalBytes?: number;
}

const DEFAULT_MAX_PER_SCORE_BYTES = Math.max(
  256 * 1024,
  Math.round(Number(process.env.OMR_PREVIEW_MAX_PER_SCORE_MB || 2) * 1024 * 1024)
);
const DEFAULT_MAX_TOTAL_BYTES = Math.max(
  4 * 1024 * 1024,
  Math.round(Number(process.env.OMR_PREVIEW_MAX_TOTAL_MB || 48) * 1024 * 1024)
);

/**
 * Bounded LRU in-memory cache for compressed Jianpu original sheet preview pages.
 * Automatically evicts least-recently-used scores when global memory cap is exceeded,
 * and frees entries immediately when a score is removed or a room is cleaned up.
 */
export class JianpuPreviewCache {
  private readonly maxPerScoreBytes: number;
  private readonly maxTotalBytes: number;
  /** Insertion-ordered Map used as LRU (oldest first, most recently used last). */
  private readonly entries = new Map<string, CacheEntry>();
  private readonly roomScores = new Map<string, Set<string>>();
  private totalBytes = 0;

  constructor(options: JianpuPreviewCacheOptions = {}) {
    this.maxPerScoreBytes = options.maxPerScoreBytes ?? DEFAULT_MAX_PER_SCORE_BYTES;
    this.maxTotalBytes = options.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;
  }

  set(roomCodeRaw: string, scoreId: string, rawPages: CachedPreviewPage[]): number {
    const roomCode = roomCodeRaw.trim().toUpperCase();
    this.evictScore(scoreId);

    const kept: CachedPreviewPage[] = [];
    let entryBytes = 0;
    for (const p of rawPages) {
      if (!p.data || p.data.length === 0) continue;
      if (entryBytes + p.data.length > this.maxPerScoreBytes) {
        if (kept.length === 0 && p.data.length <= this.maxTotalBytes) {
          // Always allow at least 1 page if it fits global cap
          kept.push(p);
          entryBytes += p.data.length;
        }
        break;
      }
      kept.push(p);
      entryBytes += p.data.length;
    }

    if (kept.length === 0 || entryBytes > this.maxTotalBytes) {
      return 0;
    }

    // Evict LRU entries until new entry fits within global cap
    while (this.totalBytes + entryBytes > this.maxTotalBytes && this.entries.size > 0) {
      const oldestKey = this.entries.keys().next().value;
      if (!oldestKey) break;
      this.evictScore(oldestKey);
    }

    const entry: CacheEntry = {
      roomCode,
      scoreId,
      pages: kept,
      totalBytes: entryBytes,
    };

    this.entries.set(scoreId, entry);
    this.totalBytes += entryBytes;

    let setForRoom = this.roomScores.get(roomCode);
    if (!setForRoom) {
      setForRoom = new Set();
      this.roomScores.set(roomCode, setForRoom);
    }
    setForRoom.add(scoreId);

    return kept.length;
  }

  getPage(roomCodeRaw: string, scoreId: string, pageIndex: number): CachedPreviewPage | null {
    const roomCode = roomCodeRaw.trim().toUpperCase();
    const entry = this.entries.get(scoreId);
    if (!entry || entry.roomCode !== roomCode) return null;
    if (pageIndex < 0 || pageIndex >= entry.pages.length) return null;

    // Refresh LRU order
    this.entries.delete(scoreId);
    this.entries.set(scoreId, entry);
    return entry.pages[pageIndex];
  }

  getPageCount(roomCodeRaw: string, scoreId: string): number {
    const roomCode = roomCodeRaw.trim().toUpperCase();
    const entry = this.entries.get(scoreId);
    if (!entry || entry.roomCode !== roomCode) return 0;
    return entry.pages.length;
  }

  evictScore(scoreId: string): void {
    const entry = this.entries.get(scoreId);
    if (!entry) return;
    this.entries.delete(scoreId);
    this.totalBytes = Math.max(0, this.totalBytes - entry.totalBytes);
    const setForRoom = this.roomScores.get(entry.roomCode);
    if (setForRoom) {
      setForRoom.delete(scoreId);
      if (setForRoom.size === 0) {
        this.roomScores.delete(entry.roomCode);
      }
    }
  }

  evictRoom(roomCodeRaw: string): void {
    const roomCode = roomCodeRaw.trim().toUpperCase();
    const setForRoom = this.roomScores.get(roomCode);
    if (!setForRoom) return;
    for (const scoreId of Array.from(setForRoom)) {
      this.evictScore(scoreId);
    }
    this.roomScores.delete(roomCode);
  }

  getStats(): { scoreCount: number; totalBytes: number; maxTotalBytes: number; maxPerScoreBytes: number } {
    return {
      scoreCount: this.entries.size,
      totalBytes: this.totalBytes,
      maxTotalBytes: this.maxTotalBytes,
      maxPerScoreBytes: this.maxPerScoreBytes,
    };
  }
}

export const jianpuPreviewCache = new JianpuPreviewCache();
