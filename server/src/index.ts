import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocketServer } from 'ws';
import type { ServerMessage } from '@muse-sync/shared';
import { RoomManager } from './roomManager.js';
import { attachWebSocketHandler } from './wsHandler.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.SERVER_PORT || process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const MAX_ROOMS = Number(process.env.MAX_ROOMS || 100);
const DEFAULT_MAX_PLAYERS = Number(process.env.DEFAULT_MAX_PLAYERS || 8);

const soundfontsDir = path.resolve(__dirname, '../public/soundfonts');
const clientDistDir = path.resolve(__dirname, '../../client/dist');

const app = express();
app.use(express.json({ limit: '64kb' }));

let broadcastRef: ((code: string, msg: ServerMessage) => void) | null = null;

const roomManager = new RoomManager({
  maxRooms: MAX_ROOMS,
  defaultMaxPlayers: DEFAULT_MAX_PLAYERS,
  onReadyCheckExpired: (code, readyCheck, sysMsg) => {
    broadcastRef?.(code, { type: 'ensemble:ready_check', readyCheck });
    broadcastRef?.(code, { type: 'chat:message', message: sysMsg });
  },
});
roomManager.startCleanupLoop();

// ---------- REST API ----------

app.get('/api/health', (_req, res) => {
  const stats = roomManager.getStats();
  const hasDefaultSoundfont = fs.existsSync(path.join(soundfontsDir, 'default.sf2'));
  res.json({
    status: 'ok',
    name: 'Muse-Sync',
    uptimeSec: Math.round(process.uptime()),
    hasDefaultSoundfont,
    ...stats,
  });
});

app.get('/api/rooms', (_req, res) => {
  res.json({ rooms: roomManager.listPublicRooms() });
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

// ---------- Static SoundFonts ----------

app.use(
  '/soundfonts',
  express.static(soundfontsDir, {
    maxAge: '7d',
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('.sf2') || filePath.endsWith('.sf3')) {
        res.setHeader('Content-Type', 'application/octet-stream');
      }
    },
  })
);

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

const wsHandle = attachWebSocketHandler(wss, roomManager);
broadcastRef = (code, msg) => {
  wsHandle.broadcastToRoom(code, msg);
};

server.listen(PORT, HOST, () => {
  console.log(`Muse-Sync server listening on http://${HOST}:${PORT} (WS: /ws)`);
});

function shutdown(signal: string): void {
  console.log(`[Muse-Sync] Received ${signal}, shutting down...`);
  wsHandle.stop();
  roomManager.stopCleanupLoop();
  wss.close();
  server.close(() => {
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
