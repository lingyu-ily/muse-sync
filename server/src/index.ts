import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import multer from 'multer';
import { WebSocketServer } from 'ws';
import type { RoomScoreItem, ScoreSourceFormat, ServerMessage } from '@muse-sync/shared';
import { RoomManager } from './roomManager.js';
import { parseMidiBuffer } from './score/midiParser.js';
import { parseMusicXmlBuffer } from './score/musicXmlParser.js';
import { omrService } from './score/omrService.js';
import {
  cleanScoreLabel,
  decodeOriginalFilename,
  truncateGraphemeSafe,
} from './score/textEncoding.js';
import { SoundFontManager } from './soundfontManager.js';
import { attachWebSocketHandler } from './wsHandler.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.SERVER_PORT || process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const MAX_ROOMS = Number(process.env.MAX_ROOMS || 100);
const DEFAULT_MAX_PLAYERS = Number(process.env.DEFAULT_MAX_PLAYERS || 8);
const DISCONNECT_GRACE_MS = Number(process.env.DISCONNECT_GRACE_MS || 180_000);
const WS_HEARTBEAT_TIMEOUT_MS = Number(process.env.WS_HEARTBEAT_TIMEOUT_MS || 30_000);
const SERVER_INSTANCE_ID = crypto.randomUUID();

const soundfontsDir = path.resolve(__dirname, '../public/soundfonts');
const bundledSoundfontsDir = path.resolve(__dirname, '../assets/soundfonts');
const clientDistDir = path.resolve(__dirname, '../../client/dist');
const SOUNDFONT_ON_DEMAND = (process.env.SOUNDFONT_ON_DEMAND ?? 'true').toLowerCase() !== 'false';

const soundFontManager = new SoundFontManager({
  soundfontsDir,
  bundledSoundfontsDir,
  onDemandEnabled: SOUNDFONT_ON_DEMAND,
});

const app = express();
app.use(express.json({ limit: '64kb' }));

let broadcastRef: ((code: string, msg: ServerMessage) => void) | null = null;

const roomManager = new RoomManager({
  maxRooms: MAX_ROOMS,
  defaultMaxPlayers: DEFAULT_MAX_PLAYERS,
  disconnectGraceMs: Number.isFinite(DISCONNECT_GRACE_MS) ? DISCONNECT_GRACE_MS : 180_000,
  onReadyCheckExpired: (code, readyCheck, sysMsg) => {
    broadcastRef?.(code, { type: 'ensemble:ready_check', readyCheck });
    broadcastRef?.(code, { type: 'chat:message', message: sysMsg });
  },
});
roomManager.startCleanupLoop();

// ---------- REST API ----------

app.get('/api/health', (_req, res) => {
  const stats = roomManager.getStats();
  const soundfonts = soundFontManager.getHealthSummary();
  const hasDefaultSoundfont = soundfonts.readyCount > 0;
  res.json({
    status: 'ok',
    name: 'Muse-Sync',
    serverInstanceId: SERVER_INSTANCE_ID,
    uptimeSec: Math.round(process.uptime()),
    hasDefaultSoundfont,
    soundfonts,
    omr: omrService.getStatus(),
    ...stats,
  });
});

// ---------- SoundFont Catalog & On-Demand Download ----------

app.get('/api/soundfonts', (_req, res) => {
  res.json(soundFontManager.getCatalog());
});

app.post('/api/soundfonts/:id/download', (req, res) => {
  const id = String(req.params.id || '').trim();
  const result = soundFontManager.ensureDownload(id);
  if (!result.ok) {
    res.status(result.statusCode).json({ code: result.code, message: result.message });
    return;
  }
  res.status(result.status === 'ready' ? 200 : 202).json({
    status: result.status,
    item: result.item,
  });
});

app.get('/api/soundfonts/:id/status', (req, res) => {
  const id = String(req.params.id || '').trim();
  const item = soundFontManager.getItemStatus(id);
  if (!item) {
    res.status(404).json({ code: 'NOT_FOUND', message: '找不到指定的 SoundFont 項目' });
    return;
  }
  res.json({ item });
});

app.get('/api/rooms', (_req, res) => {
  res.json({ rooms: roomManager.listPublicRooms(), serverInstanceId: SERVER_INSTANCE_ID });
});

app.post('/api/rooms', (req, res) => {
  const body = (req.body ?? {}) as {
    name?: string;
    isPublic?: boolean;
    password?: string;
    maxPlayers?: number;
  };
  const result = roomManager.createRoom({
    name: typeof body.name === 'string' ? body.name : '艾奧傑亞合奏室',
    isPublic: typeof body.isPublic === 'boolean' ? body.isPublic : true,
    password: typeof body.password === 'string' ? body.password : undefined,
    maxPlayers: typeof body.maxPlayers === 'number' ? body.maxPlayers : DEFAULT_MAX_PLAYERS,
  });

  if (!result.ok) {
    res.status(400).json({ code: result.code, message: result.message });
    return;
  }

  res.status(201).json({ room: result.room });
});

app.get('/api/rooms/:code', (req, res) => {
  const summary = roomManager.getRoomSummary(req.params.code);
  if (!summary) {
    res.status(404).json({ code: 'ROOM_NOT_FOUND', message: '找不到此房間' });
    return;
  }
  res.json({ room: summary });
});

// ---------- Room Ephemeral Score Upload & Fetch ----------

const scoreUpload = multer({
  storage: multer.memoryStorage(),
  defParamCharset: 'utf8',
  limits: { fileSize: 15 * 1024 * 1024 }, // 15 MB max (PDFs); MIDI/MusicXML checked below
});

function detectScoreFormat(filename: string): ScoreSourceFormat | null {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.mid') || lower.endsWith('.midi')) return 'midi';
  if (lower.endsWith('.pdf')) return 'pdf';
  if (lower.endsWith('.mxl')) return 'mxl';
  if (lower.endsWith('.musicxml') || lower.endsWith('.xml')) return 'musicxml';
  return null;
}

function resolveUploadedFilename(reqBodyOriginalName: unknown, multerOriginalName?: string): string {
  if (typeof reqBodyOriginalName === 'string' && reqBodyOriginalName.trim().length > 0) {
    const candidate = path.basename(decodeOriginalFilename(reqBodyOriginalName.trim()));
    if (candidate && detectScoreFormat(candidate)) {
      return candidate;
    }
  }
  return path.basename(decodeOriginalFilename(multerOriginalName || 'untitled'));
}

app.post('/api/rooms/:code/scores', (req, res) => {
  scoreUpload.single('file')(req, res, (uploadErr) => {
    if (uploadErr) {
      const msg =
        uploadErr instanceof multer.MulterError && uploadErr.code === 'LIMIT_FILE_SIZE'
          ? '檔案過大（單檔上限 15MB）'
          : uploadErr.message || '檔案上傳失敗';
      res.status(400).json({ code: 'UPLOAD_ERROR', message: msg });
      return;
    }

    const code = String(req.params.code || '').trim().toUpperCase();
    const memberId = String(req.header('x-member-id') || req.body?.memberId || '').trim();
    const member = roomManager.getMember(code, memberId);
    if (!member) {
      res.status(403).json({ code: 'NOT_IN_ROOM', message: '請先加入房間後再上傳樂譜' });
      return;
    }
    if (!roomManager.canControlScore(code, memberId)) {
      res.status(403).json({ code: 'FORBIDDEN', message: '目前僅限房主上傳樂譜' });
      return;
    }

    const file = req.file;
    if (!file || !file.buffer || file.buffer.length === 0) {
      res.status(400).json({ code: 'NO_FILE', message: '請選擇要上傳的樂譜檔案' });
      return;
    }

    const decodedName = resolveUploadedFilename(req.body?.originalName, file.originalname);
    const format = detectScoreFormat(decodedName);
    if (!format) {
      res.status(400).json({
        code: 'UNSUPPORTED_FORMAT',
        message: '不支援的格式，請上傳 .mid / .midi / .pdf / .musicxml / .mxl',
      });
      return;
    }

    if (format !== 'pdf' && file.buffer.length > 2 * 1024 * 1024) {
      res.status(400).json({ code: 'FILE_TOO_LARGE', message: 'MIDI / MusicXML 單檔上限為 2MB' });
      return;
    }

    const scoreId = crypto.randomUUID();
    const rawBaseTitle = cleanScoreLabel(path.basename(decodedName, path.extname(decodedName)));
    const baseTitle = truncateGraphemeSafe(rawBaseTitle, 60) || '未命名樂譜';

    if (format === 'pdf') {
      const omrStatus = omrService.getStatus();
      if (!omrStatus.available) {
        res.status(503).json({
          code: 'OMR_UNAVAILABLE',
          message: omrStatus.reason || '伺服器未啟用 PDF OMR 辨識引擎，請改上傳 .mid 或 .musicxml',
        });
        return;
      }

      const pendingItem: RoomScoreItem = {
        id: scoreId,
        title: baseTitle,
        sourceFormat: 'pdf',
        status: 'parsing',
        progressText: '正在準備 PDF OMR 辨識...',
        uploadedById: member.id,
        uploadedByName: member.nickname,
        uploadedAt: Date.now(),
        durationMs: 0,
        totalMeasures: 0,
        trackCount: 0,
      };

      const added = roomManager.addScoreItem(code, member.id, pendingItem, null);
      if (!added.ok) {
        res.status(400).json({ code: added.code, message: added.message });
        return;
      }

      broadcastRef?.(code, { type: 'score:state', score: added.scoreState });
      broadcastRef?.(code, { type: 'chat:message', message: added.systemMessage });
      res.status(202).json({ item: pendingItem });

      // Run Audiveris OMR asynchronously and push live updates to the room
      const pdfBuf = Buffer.from(file.buffer);
      void omrService
        .convertPdfToScore(pdfBuf, baseTitle, scoreId, (progressText) => {
          const updated = roomManager.updateScoreItemStatus(code, scoreId, { progressText });
          if (updated) {
            broadcastRef?.(code, { type: 'score:item_updated', item: updated.item });
          }
        })
        .then((parsedScore) => {
          const updated = roomManager.updateScoreItemStatus(
            code,
            scoreId,
            { status: 'ready', progressText: undefined, errorMessage: undefined },
            parsedScore
          );
          if (updated) {
            broadcastRef?.(code, { type: 'score:state', score: updated.scoreState });
            if (updated.systemMessage) {
              broadcastRef?.(code, { type: 'chat:message', message: updated.systemMessage });
            }
          }
        })
        .catch((err) => {
          const msg = err instanceof Error ? err.message : 'PDF 辨識失敗';
          const updated = roomManager.updateScoreItemStatus(code, scoreId, {
            status: 'error',
            progressText: undefined,
            errorMessage: msg,
          });
          if (updated) {
            broadcastRef?.(code, { type: 'score:item_updated', item: updated.item });
            if (updated.systemMessage) {
              broadcastRef?.(code, { type: 'chat:message', message: updated.systemMessage });
            }
          }
        });
      return;
    }

    // Synchronous parse for MIDI / MusicXML / MXL
    try {
      const parsed =
        format === 'midi'
          ? parseMidiBuffer(file.buffer, baseTitle, scoreId)
          : parseMusicXmlBuffer(file.buffer, format === 'mxl', baseTitle, scoreId, format);

      const readyItem: RoomScoreItem = {
        id: scoreId,
        title: parsed.title,
        sourceFormat: format,
        status: 'ready',
        uploadedById: member.id,
        uploadedByName: member.nickname,
        uploadedAt: Date.now(),
        durationMs: parsed.durationMs,
        totalMeasures: parsed.totalMeasures,
        trackCount: parsed.tracks.length,
      };

      const added = roomManager.addScoreItem(code, member.id, readyItem, parsed);
      if (!added.ok) {
        res.status(400).json({ code: added.code, message: added.message });
        return;
      }

      broadcastRef?.(code, { type: 'score:state', score: added.scoreState });
      broadcastRef?.(code, { type: 'chat:message', message: added.systemMessage });
      res.status(201).json({ item: readyItem });
    } catch (err) {
      res.status(400).json({
        code: 'PARSE_ERROR',
        message: err instanceof Error ? err.message : '無法解析此樂譜檔案',
      });
    }
  });
});

app.get('/api/rooms/:code/scores/:scoreId', (req, res) => {
  const code = String(req.params.code || '').trim().toUpperCase();
  const scoreId = String(req.params.scoreId || '').trim();
  const parsed = roomManager.getParsedScore(code, scoreId);
  if (!parsed) {
    res.status(404).json({ code: 'SCORE_NOT_FOUND', message: '找不到此樂譜或尚未解析完成' });
    return;
  }
  res.json({ score: parsed });
});

// ---------- Static SoundFonts ----------

const soundfontStaticOptions = {
  maxAge: '30d',
  setHeaders: (res: express.Response, filePath: string) => {
    if (filePath.endsWith('.sf2') || filePath.endsWith('.sf3')) {
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Accept-Ranges', 'bytes');
    }
  },
};

app.use('/soundfonts', express.static(soundfontsDir, soundfontStaticOptions));
if (fs.existsSync(bundledSoundfontsDir)) {
  app.use('/soundfonts', express.static(bundledSoundfontsDir, soundfontStaticOptions));
}

// ---------- Static Frontend SPA ----------

if (fs.existsSync(clientDistDir)) {
  app.use(
    express.static(clientDistDir, {
      maxAge: '1h',
      index: false,
    })
  );

  app.get('/{*splat}', (req, res, next) => {
    if (req.path.startsWith('/api/') || req.path.startsWith('/ws') || req.path.startsWith('/soundfonts/')) {
      next();
      return;
    }
    res.sendFile(path.join(clientDistDir, 'index.html'));
  });
}

// ---------- HTTP & WebSocket Server ----------

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

const wsHandle = attachWebSocketHandler(wss, roomManager, soundFontManager, {
  serverInstanceId: SERVER_INSTANCE_ID,
  heartbeatTimeoutMs: Number.isFinite(WS_HEARTBEAT_TIMEOUT_MS) ? WS_HEARTBEAT_TIMEOUT_MS : 30_000,
});
broadcastRef = (code, msg) => {
  wsHandle.broadcastToRoom(code, msg);
};

server.listen(PORT, HOST, () => {
  console.log(`Muse-Sync server listening on http://${HOST}:${PORT} (WS: /ws)`);
});

let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[Muse-Sync] Received ${signal}, shutting down...`);
  roomManager.stopCleanupLoop();
  wsHandle.shutdown('restarting', '伺服器正在重新啟動，連線即將中斷...');

  const forceExitTimer = setTimeout(() => {
    server.closeAllConnections?.();
    process.exit(0);
  }, 1500);
  forceExitTimer.unref();

  // Allow WebSocket shutdown notification and close frame 1012 to flush to clients
  setTimeout(() => {
    wss.close();
    server.close(() => {
      clearTimeout(forceExitTimer);
      process.exit(0);
    });
    server.closeIdleConnections?.();
  }, 120);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
