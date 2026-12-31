import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import type { ServerMessage, SoundFontCatalogEntry } from '@muse-sync/shared';
import { RoomManager } from '../roomManager.js';
import type { SoundFontManager } from '../soundfontManager.js';
import { attachWebSocketHandler, type WsHandlerHandle } from '../wsHandler.js';

interface TestServer {
  server: http.Server;
  wss: WebSocketServer;
  roomManager: RoomManager;
  wsHandle: WsHandlerHandle;
  url: string;
}

const activeServers: TestServer[] = [];

async function startTestServer(
  serverInstanceId?: string,
  soundFontManager?: SoundFontManager,
  config?: {
    disconnectGraceMs?: number;
    heartbeatIntervalMs?: number;
    heartbeatTimeoutMs?: number;
  }
): Promise<TestServer> {
  const server = http.createServer();
  const wss = new WebSocketServer({ server, path: '/ws' });
  const roomManager = new RoomManager({
    maxRooms: 10,
    defaultMaxPlayers: 8,
    disconnectGraceMs: config?.disconnectGraceMs,
  });
  const wsHandle = attachWebSocketHandler(wss, roomManager, soundFontManager, {
    serverInstanceId,
    heartbeatIntervalMs: config?.heartbeatIntervalMs,
    heartbeatTimeoutMs: config?.heartbeatTimeoutMs,
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as AddressInfo;
  const instance: TestServer = {
    server,
    wss,
    roomManager,
    wsHandle,
    url: `ws://127.0.0.1:${addr.port}/ws`,
  };
  activeServers.push(instance);
  return instance;
}

async function closeTestServer(instance: TestServer): Promise<void> {
  instance.wsHandle.stop();
  instance.roomManager.stopCleanupLoop();
  for (const client of instance.wss.clients) {
    client.terminate();
  }
  await new Promise<void>((resolve) => instance.wss.close(() => resolve()));
  await new Promise<void>((resolve) => instance.server.close(() => resolve()));
}

function connectClient(url: string): {
  ws: WebSocket;
  messages: ServerMessage[];
  waitForMessage: (predicate: (msg: ServerMessage) => boolean, timeoutMs?: number) => Promise<ServerMessage>;
  waitForClose: (timeoutMs?: number) => Promise<{ code: number; reason: string }>;
} {
  const ws = new WebSocket(url);
  const messages: ServerMessage[] = [];
  const waiters: Array<{
    predicate: (msg: ServerMessage) => boolean;
    resolve: (msg: ServerMessage) => void;
  }> = [];

  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString()) as ServerMessage;
    messages.push(msg);
    for (let i = waiters.length - 1; i >= 0; i--) {
      if (waiters[i].predicate(msg)) {
        const [matched] = waiters.splice(i, 1);
        matched.resolve(msg);
      }
    }
  });

  const closePromise = new Promise<{ code: number; reason: string }>((resolve) => {
    ws.once('close', (code, reasonBuf) => {
      resolve({ code, reason: reasonBuf.toString('utf8') });
    });
  });

  const waitForMessage = (
    predicate: (msg: ServerMessage) => boolean,
    timeoutMs = 3000
  ): Promise<ServerMessage> => {
    const existing = messages.find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('Timed out waiting for WebSocket message'));
      }, timeoutMs);
      waiters.push({
        predicate,
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
      });
    });
  };

  const waitForClose = (timeoutMs = 3000): Promise<{ code: number; reason: string }> =>
    Promise.race([
      closePromise,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Timed out waiting for WebSocket close')), timeoutMs)
      ),
    ]);

  return { ws, messages, waitForMessage, waitForClose };
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const instance = activeServers.pop()!;
    await closeTestServer(instance);
  }
});

describe('WebSocket Disconnect & Server Restart Signaling', () => {
  it('sends server:hello with consistent serverInstanceId immediately on connection', async () => {
    const srv = await startTestServer('boot-instance-alpha');
    const c1 = connectClient(srv.url);
    const c2 = connectClient(srv.url);

    const hello1 = await c1.waitForMessage((m) => m.type === 'server:hello');
    const hello2 = await c2.waitForMessage((m) => m.type === 'server:hello');

    expect(hello1.type).toBe('server:hello');
    expect(hello2.type).toBe('server:hello');
    if (hello1.type === 'server:hello' && hello2.type === 'server:hello') {
      expect(hello1.serverInstanceId).toBe('boot-instance-alpha');
      expect(hello2.serverInstanceId).toBe('boot-instance-alpha');
      expect(typeof hello1.serverTime).toBe('number');
    }

    c1.ws.close();
    c2.ws.close();
  });

  it('notifies both in-room and passive lobby clients with server:shutdown and close code 1012 on restart', async () => {
    const srv = await startTestServer('boot-before-restart');
    const created = srv.roomManager.createRoom({ name: '海都廣場', isPublic: true });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const roomClient = connectClient(srv.url);
    const lobbyClient = connectClient(srv.url);

    await Promise.all([
      roomClient.waitForMessage((m) => m.type === 'server:hello'),
      lobbyClient.waitForMessage((m) => m.type === 'server:hello'),
    ]);

    roomClient.ws.send(
      JSON.stringify({
        type: 'room:join',
        code: created.room.code,
        nickname: '吟遊詩人',
      })
    );
    await roomClient.waitForMessage((m) => m.type === 'room:state');

    // Trigger graceful server restart shutdown
    srv.wsHandle.shutdown('restarting', '伺服器正在重新啟動，連線即將中斷...');

    const [roomShutdown, lobbyShutdown, roomClose, lobbyClose] = await Promise.all([
      roomClient.waitForMessage((m) => m.type === 'server:shutdown'),
      lobbyClient.waitForMessage((m) => m.type === 'server:shutdown'),
      roomClient.waitForClose(),
      lobbyClient.waitForClose(),
    ]);

    expect(roomShutdown).toEqual({
      type: 'server:shutdown',
      reason: 'restarting',
      message: '伺服器正在重新啟動，連線即將中斷...',
    });
    expect(lobbyShutdown).toEqual({
      type: 'server:shutdown',
      reason: 'restarting',
      message: '伺服器正在重新啟動，連線即將中斷...',
    });
    expect(roomClose.code).toBe(1012);
    expect(lobbyClose.code).toBe(1012);

    // Connections attempted while shutting down are immediately closed with 1012
    const lateClient = connectClient(srv.url);
    const lateClose = await lateClient.waitForClose();
    expect(lateClose.code).toBe(1012);
  });

  it('produces a new serverInstanceId after restart and reports ROOM_NOT_FOUND for old rooms', async () => {
    const srv1 = await startTestServer('boot-1');
    const created = srv1.roomManager.createRoom({ name: '森都夜曲', isPublic: true });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const oldCode = created.room.code;

    const c1 = connectClient(srv1.url);
    const hello1 = await c1.waitForMessage((m) => m.type === 'server:hello');
    expect(hello1.type === 'server:hello' && hello1.serverInstanceId).toBe('boot-1');
    c1.ws.close();
    await c1.waitForClose();

    // Simulate server restart with a brand new server instance
    const srv2 = await startTestServer('boot-2');
    const c2 = connectClient(srv2.url);
    const hello2 = await c2.waitForMessage((m) => m.type === 'server:hello');
    expect(hello2.type === 'server:hello' && hello2.serverInstanceId).toBe('boot-2');

    // Client reconnects and attempts to rejoin pre-restart room
    c2.ws.send(
      JSON.stringify({
        type: 'room:join',
        code: oldCode,
        nickname: '吟遊詩人',
      })
    );
    const errMsg = await c2.waitForMessage((m) => m.type === 'room:error');
    expect(errMsg.type).toBe('room:error');
    if (errMsg.type === 'room:error') {
      expect(errMsg.code).toBe('ROOM_NOT_FOUND');
    }

    c2.ws.close();
  });

  it('broadcasts member SoundFont names on join and member:set_soundfont with catalog canonicalization', async () => {
    const fakeCatalogItem: SoundFontCatalogEntry = {
      id: 'musescore-general',
      name: 'MuseScore General',
      fileName: 'MuseScore_General.sf3',
      format: 'sf3',
      tier: 'core',
      sizeBytes: 39_898_000,
      license: 'MIT',
      description: 'Official',
      tags: ['預設推薦'],
      url: '/api/soundfonts/musescore-general/file',
      availability: 'ready',
    };
    const stubSfManager = {
      getItemStatus: (id: string) => (id === 'musescore-general' ? fakeCatalogItem : undefined),
    } as unknown as SoundFontManager;

    const srv = await startTestServer('boot-sf-members', stubSfManager);
    const created = srv.roomManager.createRoom({ name: '音色列表測試房', isPublic: true });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const host = connectClient(srv.url);
    const member = connectClient(srv.url);

    await Promise.all([
      host.waitForMessage((m) => m.type === 'server:hello'),
      member.waitForMessage((m) => m.type === 'server:hello'),
    ]);

    // Host joins with canonicalizable catalog SoundFont (client sends spoofed/stale name)
    host.ws.send(
      JSON.stringify({
        type: 'room:join',
        code: created.room.code,
        nickname: '房主',
        soundfontId: 'musescore-general',
        soundfontName: 'stale-local-label',
        soundfontSource: 'catalog',
      })
    );
    const hostState = await host.waitForMessage((m) => m.type === 'room:state');
    expect(hostState.type).toBe('room:state');
    if (hostState.type === 'room:state') {
      expect(hostState.state.members[0]?.soundfontName).toBe('MuseScore General');
      expect(hostState.state.members[0]?.soundfontSource).toBe('catalog');
    }

    // Second member joins without audio initialized yet, then switches to custom and fallback
    member.ws.send(
      JSON.stringify({
        type: 'room:join',
        code: created.room.code,
        nickname: '團員乙',
      })
    );
    const [memberState, joinedOnHost] = await Promise.all([
      member.waitForMessage((m) => m.type === 'room:state'),
      host.waitForMessage((m) => m.type === 'member:joined'),
    ]);
    if (memberState.type === 'room:state') {
      const hostView = memberState.state.members.find((m) => m.nickname === '房主');
      expect(hostView?.soundfontName).toBe('MuseScore General');
    }
    if (joinedOnHost.type === 'member:joined') {
      expect(joinedOnHost.member.soundfontName).toBeNull();
    }

    // Member reports custom SoundFont -> broadcast via member:updated
    member.ws.send(
      JSON.stringify({
        type: 'member:set_soundfont',
        soundfontId: 'custom-1',
        soundfontName: 'MyChoir.sf2',
        soundfontSource: 'user-custom',
      })
    );
    const customUpdateOnHost = await host.waitForMessage(
      (m) => m.type === 'member:updated' && m.member.nickname === '團員乙' && m.member.soundfontName === 'MyChoir.sf2'
    );
    expect(customUpdateOnHost.type).toBe('member:updated');
    if (customUpdateOnHost.type === 'member:updated') {
      expect(customUpdateOnHost.member.soundfontSource).toBe('user-custom');
    }

    // Member switches to fallback synth
    member.ws.send(
      JSON.stringify({
        type: 'member:set_soundfont',
        soundfontId: null,
        soundfontName: '內建 Web Audio 備援合成器',
        soundfontSource: 'fallback',
      })
    );
    const fallbackUpdateOnHost = await host.waitForMessage(
      (m) =>
        m.type === 'member:updated' &&
        m.member.nickname === '團員乙' &&
        m.member.soundfontSource === 'fallback'
    );
    expect(fallbackUpdateOnHost.type).toBe('member:updated');
    if (fallbackUpdateOnHost.type === 'member:updated') {
      expect(fallbackUpdateOnHost.member.soundfontName).toBe('內建 Web Audio 備援合成器');
    }

    host.ws.close();
    member.ws.close();
  });

  it('holds seat on unexpected disconnect and seamlessly resumes via resumeToken without chat spam', async () => {
    const srv = await startTestServer('boot-grace-resume', undefined, {
      disconnectGraceMs: 10_000,
    });
    const created = srv.roomManager.createRoom({
      name: '防休眠合奏房',
      isPublic: false,
      password: 'ffxiv',
      maxPlayers: 2,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const code = created.room.code;

    const host = connectClient(srv.url);
    const guest = connectClient(srv.url);
    await Promise.all([
      host.waitForMessage((m) => m.type === 'server:hello'),
      guest.waitForMessage((m) => m.type === 'server:hello'),
    ]);

    host.ws.send(JSON.stringify({ type: 'room:join', code, nickname: '房主甲', password: 'ffxiv' }));
    const hostState = await host.waitForMessage((m) => m.type === 'room:state');
    expect(hostState.type).toBe('room:state');
    if (hostState.type !== 'room:state') return;
    const hostId = hostState.state.selfId;
    const resumeToken = hostState.state.resumeToken;
    expect(resumeToken).toBeTruthy();

    guest.ws.send(JSON.stringify({ type: 'room:join', code, nickname: '團員乙', password: 'ffxiv' }));
    await Promise.all([
      guest.waitForMessage((m) => m.type === 'room:state'),
      host.waitForMessage((m) => m.type === 'member:joined'),
    ]);

    // Lock room while full (2/2)
    host.ws.send(JSON.stringify({ type: 'room:update_settings', isLocked: true }));
    await guest.waitForMessage((m) => m.type === 'room:settings_updated');

    const chatCountBeforeDrop = guest.messages.filter((m) => m.type === 'chat:message').length;

    // Simulate unexpected browser tab freeze / socket drop (no room:leave sent)
    host.ws.terminate();

    const [allNotesOff, reconnectingUpdate] = await Promise.all([
      guest.waitForMessage((m) => m.type === 'midi:all_notes_off' && m.senderId === hostId),
      guest.waitForMessage(
        (m) =>
          m.type === 'member:updated' &&
          m.member.id === hostId &&
          m.member.connectionStatus === 'reconnecting'
      ),
    ]);
    expect(allNotesOff.type).toBe('midi:all_notes_off');
    expect(reconnectingUpdate.type).toBe('member:updated');
    expect(guest.messages.some((m) => m.type === 'member:left')).toBe(false);

    // Reconnect from reloaded/unfrozen tab using resumeToken (no password, room locked & full)
    const hostResumed = connectClient(srv.url);
    await hostResumed.waitForMessage((m) => m.type === 'server:hello');
    hostResumed.ws.send(
      JSON.stringify({
        type: 'room:join',
        code,
        nickname: '房主甲',
        resumeToken,
      })
    );

    const [resumedState, onlineUpdate] = await Promise.all([
      hostResumed.waitForMessage((m) => m.type === 'room:state'),
      guest.waitForMessage(
        (m) =>
          m.type === 'member:updated' &&
          m.member.id === hostId &&
          m.member.connectionStatus === 'online'
      ),
    ]);
    expect(resumedState.type).toBe('room:state');
    if (resumedState.type === 'room:state') {
      expect(resumedState.state.selfId).toBe(hostId);
      expect(resumedState.state.members.find((m) => m.id === hostId)?.isHost).toBe(true);
    }
    expect(onlineUpdate.type).toBe('member:updated');
    // Zero extra chat messages emitted during brief disconnect + resume
    expect(guest.messages.filter((m) => m.type === 'chat:message').length).toBe(chatCountBeforeDrop);

    // Explicit room:leave bypasses grace period and immediately notifies the room
    hostResumed.ws.send(JSON.stringify({ type: 'room:leave' }));
    const leftMsg = await guest.waitForMessage((m) => m.type === 'member:left' && m.memberId === hostId);
    expect(leftMsg.type).toBe('member:left');

    hostResumed.ws.close();
    guest.ws.close();
  });

  it('broadcasts member:left and host transfer after grace period expires', async () => {
    const srv = await startTestServer('boot-grace-expire', undefined, {
      disconnectGraceMs: 80,
    });
    const created = srv.roomManager.createRoom({ name: '逾時移交房', isPublic: true });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const code = created.room.code;

    const host = connectClient(srv.url);
    const guest = connectClient(srv.url);
    await Promise.all([
      host.waitForMessage((m) => m.type === 'server:hello'),
      guest.waitForMessage((m) => m.type === 'server:hello'),
    ]);

    host.ws.send(JSON.stringify({ type: 'room:join', code, nickname: '房主' }));
    const hostState = await host.waitForMessage((m) => m.type === 'room:state');
    const hostId = hostState.type === 'room:state' ? hostState.state.selfId : '';

    guest.ws.send(JSON.stringify({ type: 'room:join', code, nickname: '團員' }));
    const guestState = await guest.waitForMessage((m) => m.type === 'room:state');
    const guestId = guestState.type === 'room:state' ? guestState.state.selfId : '';

    host.ws.terminate();
    await guest.waitForMessage(
      (m) => m.type === 'member:updated' && m.member.id === hostId && m.member.connectionStatus === 'reconnecting'
    );

    const leftAfterGrace = await guest.waitForMessage(
      (m) => m.type === 'member:left' && m.memberId === hostId
    );
    expect(leftAfterGrace.type).toBe('member:left');
    if (leftAfterGrace.type === 'member:left') {
      expect(leftAfterGrace.newHostId).toBe(guestId);
    }

    guest.ws.close();
  });

  it('keeps connection alive across heartbeat ticks via client messages and respects heartbeatTimeoutMs', async () => {
    const srv = await startTestServer('boot-heartbeat', undefined, {
      disconnectGraceMs: 5_000,
      heartbeatIntervalMs: 250,
      heartbeatTimeoutMs: 700,
    });
    const created = srv.roomManager.createRoom({ name: '心跳容錯測試', isPublic: true });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const code = created.room.code;

    const c1 = connectClient(srv.url);
    await c1.waitForMessage((m) => m.type === 'server:hello');
    c1.ws.send(JSON.stringify({ type: 'room:join', code, nickname: '心跳測試員' }));
    await c1.waitForMessage((m) => m.type === 'room:state');

    // Sending sync:ping keeps connection alive cleanly beyond heartbeatTimeoutMs
    for (let i = 0; i < 4; i++) {
      await new Promise((r) => setTimeout(r, 200));
      c1.ws.send(JSON.stringify({ type: 'sync:ping', clientTime: Date.now() }));
    }
    expect(c1.ws.readyState).toBe(WebSocket.OPEN);

    c1.ws.close();
  });
});
