import crypto from 'node:crypto';
import type { WebSocket, WebSocketServer } from 'ws';
import {
  isValidInstrumentId,
  type ClientMessage,
  type MemberSoundFontSource,
  type ServerMessage,
} from '@muse-sync/shared';
import type { RoomManager } from './roomManager.js';
import type { SoundFontManager } from './soundfontManager.js';

interface ClientContext {
  id: string;
  ws: WebSocket;
  roomCode: string | null;
  lastChatAt: number;
  lastPingRtt: number;
  lastActivityAt: number;
  lastPingSentAt: number | null;
}

export const DEFAULT_HEARTBEAT_INTERVAL_MS = 5_000;
export const DEFAULT_HEARTBEAT_TIMEOUT_MS = 30_000;

export interface WsHandlerOptions {
  serverInstanceId?: string;
  heartbeatIntervalMs?: number;
  heartbeatTimeoutMs?: number;
}

export interface WsHandlerHandle {
  stop: () => void;
  shutdown: (reason?: 'restarting' | 'shutdown', message?: string) => void;
  broadcastToRoom: (code: string, msg: ServerMessage, excludeId?: string) => void;
}

export function attachWebSocketHandler(
  wss: WebSocketServer,
  roomManager: RoomManager,
  soundFontManager?: SoundFontManager,
  options?: WsHandlerOptions
): WsHandlerHandle {
  const clients = new Map<string, ClientContext>();
  const serverInstanceId = options?.serverInstanceId ?? crypto.randomUUID();
  const heartbeatIntervalMs = Math.max(250, options?.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS);
  const heartbeatTimeoutMs = Math.max(
    heartbeatIntervalMs,
    options?.heartbeatTimeoutMs ?? DEFAULT_HEARTBEAT_TIMEOUT_MS
  );
  let isShuttingDown = false;

  const normalizeServerSoundFont = (
    soundfontId: string | null | undefined,
    soundfontName: string | null | undefined,
    source: 'catalog' | 'server-local' | 'user-custom' | null | undefined
  ):
    | {
        ok: true;
        soundfontId: string | null;
        soundfontName: string | null;
        source: 'catalog' | 'server-local' | 'user-custom' | null;
      }
    | { ok: false; message: string } => {
    if (!soundfontId || !source) {
      return { ok: true, soundfontId: null, soundfontName: null, source: null };
    }
    if (source === 'user-custom') {
      return {
        ok: true,
        soundfontId,
        soundfontName: soundfontName ?? soundfontId,
        source: 'user-custom',
      };
    }
    if (!soundFontManager) {
      return {
        ok: true,
        soundfontId,
        soundfontName: soundfontName ?? soundfontId,
        source,
      };
    }
    const item = soundFontManager.getItemStatus(soundfontId);
    if (!item) {
      return { ok: false, message: '找不到指定的伺服器 SoundFont 音色庫，無法同步' };
    }
    return {
      ok: true,
      soundfontId: item.id,
      soundfontName: item.name,
      source: item.tier === 'server-local' ? 'server-local' : 'catalog',
    };
  };

  const normalizeMemberSoundFontPayload = (
    soundfontId: string | null | undefined,
    soundfontName: string | null | undefined,
    source: MemberSoundFontSource | null | undefined
  ): {
    soundfontId: string | null;
    soundfontName: string | null;
    soundfontSource: MemberSoundFontSource | null;
  } => {
    if (!source) {
      return { soundfontId: null, soundfontName: null, soundfontSource: null };
    }
    if (source === 'fallback') {
      return {
        soundfontId: null,
        soundfontName: soundfontName ?? '內建 Web Audio 備援合成器',
        soundfontSource: 'fallback',
      };
    }
    if (source === 'user-custom') {
      return {
        soundfontId: soundfontId ?? null,
        soundfontName: soundfontName ?? soundfontId ?? null,
        soundfontSource: 'user-custom',
      };
    }
    if (soundFontManager && soundfontId) {
      const item = soundFontManager.getItemStatus(soundfontId);
      if (item) {
        return {
          soundfontId: item.id,
          soundfontName: item.name,
          soundfontSource: item.tier === 'server-local' ? 'server-local' : 'catalog',
        };
      }
    }
    return {
      soundfontId: soundfontId ?? null,
      soundfontName: soundfontName ?? soundfontId ?? null,
      soundfontSource: source,
    };
  };

  const send = (ws: WebSocket, msg: ServerMessage): void => {
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  };

  const broadcastToRoom = (code: string, msg: ServerMessage, excludeId?: string): void => {
    const payload = JSON.stringify(msg);
    const memberIds = roomManager.getRoomMemberIds(code);
    for (const id of memberIds) {
      if (excludeId && id === excludeId) continue;
      const ctx = clients.get(id);
      if (ctx && ctx.ws.readyState === ctx.ws.OPEN) {
        ctx.ws.send(payload);
      }
    }
  };

  const broadcastMemberLeaveResult = (
    code: string,
    memberId: string,
    result: {
      member?: { id: string };
      newHost?: { id: string };
      soundfontState?: import('@muse-sync/shared').RoomSoundFontState;
      systemMessage?: import('@muse-sync/shared').ChatMessage;
    },
    scoreState?: import('@muse-sync/shared').RoomScoreState | null
  ): void => {
    if (!result.member) return;
    broadcastToRoom(code, {
      type: 'member:left',
      memberId,
      newHostId: result.newHost?.id,
    });
    const resolvedScoreState = scoreState !== undefined ? scoreState : roomManager.getScoreState(code);
    if (resolvedScoreState) {
      broadcastToRoom(code, {
        type: 'score:tracks_updated',
        trackAssignments: resolvedScoreState.trackAssignments,
      });
      broadcastToRoom(code, {
        type: 'score:playback_updated',
        playback: resolvedScoreState.playback,
      });
    }
    if (result.soundfontState) {
      broadcastToRoom(code, { type: 'soundfont:state', soundfont: result.soundfontState });
    }
    if (result.systemMessage) {
      broadcastToRoom(code, { type: 'chat:message', message: result.systemMessage });
    }
  };

  roomManager.setOnMemberGraceExpired((event) => {
    if (isShuttingDown) return;
    broadcastMemberLeaveResult(
      event.code,
      event.memberId,
      {
        member: event.member,
        newHost: event.newHost,
        soundfontState: event.soundfontState,
        systemMessage: event.systemMessage,
      },
      event.scoreState
    );
  });

  const leaveCurrentRoom = (ctx: ClientContext): void => {
    if (!ctx.roomCode) return;
    const code = ctx.roomCode;
    ctx.roomCode = null;
    const result = roomManager.leaveRoom(code, ctx.id);
    broadcastMemberLeaveResult(code, ctx.id, result);
  };

  const handleUnexpectedDisconnect = (ctx: ClientContext): void => {
    if (!ctx.roomCode) return;
    const code = ctx.roomCode;
    ctx.roomCode = null;

    // Immediately silence any sustained notes from this member so nothing drones during grace period
    broadcastToRoom(code, { type: 'midi:all_notes_off', senderId: ctx.id }, ctx.id);

    const graceRes = roomManager.markMemberDisconnected(code, ctx.id);
    if (graceRes.mode === 'grace') {
      broadcastToRoom(code, { type: 'member:updated', member: graceRes.member }, ctx.id);
      if (graceRes.playback) {
        broadcastToRoom(code, { type: 'score:playback_updated', playback: graceRes.playback });
      }
    } else if (graceRes.mode === 'left') {
      broadcastMemberLeaveResult(code, ctx.id, graceRes.leaveResult);
    }
  };

  const cleanupClientConnection = (ctx: ClientContext): void => {
    if (clients.get(ctx.id) === ctx) {
      clients.delete(ctx.id);
    }
    if (!isShuttingDown) {
      handleUnexpectedDisconnect(ctx);
    }
  };

  wss.on('connection', (ws) => {
    if (isShuttingDown) {
      try {
        ws.close(1012, 'Server restarting');
      } catch {
        ws.terminate();
      }
      return;
    }

    const nowOnConnect = Date.now();
    const ctx: ClientContext = {
      id: crypto.randomUUID(),
      ws,
      roomCode: null,
      lastChatAt: 0,
      lastPingRtt: 0,
      lastActivityAt: nowOnConnect,
      lastPingSentAt: null,
    };
    clients.set(ctx.id, ctx);

    send(ws, {
      type: 'server:hello',
      serverInstanceId,
      serverTime: nowOnConnect,
    });

    ws.on('pong', () => {
      const now = Date.now();
      ctx.lastActivityAt = now;
      if (ctx.lastPingSentAt !== null) {
        const rtt = Math.max(1, now - ctx.lastPingSentAt);
        ctx.lastPingSentAt = null;
        ctx.lastPingRtt = rtt;
        if (ctx.roomCode) {
          roomManager.updatePing(ctx.roomCode, ctx.id, Math.round(rtt / 2));
        }
      }
    });

    ws.on('message', (raw) => {
      ctx.lastActivityAt = Date.now();
      let msg: ClientMessage;
      try {
        msg = JSON.parse(raw.toString()) as ClientMessage;
      } catch {
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;

      switch (msg.type) {
        case 'sync:ping': {
          const now = Date.now();
          send(ws, { type: 'sync:pong', clientTime: msg.clientTime, serverTime: now });
          break;
        }

        case 'room:join': {
          if (ctx.roomCode) {
            leaveCurrentRoom(ctx);
          }
          const joinSoundFont = normalizeMemberSoundFontPayload(
            msg.soundfontId,
            msg.soundfontName,
            msg.soundfontSource
          );
          const res = roomManager.joinRoom(ctx.id, {
            code: msg.code,
            nickname: msg.nickname,
            password: msg.password,
            resumeToken: msg.resumeToken,
            instrument: msg.instrument,
            sustainRelease: msg.sustainRelease,
            soundfontId: joinSoundFont.soundfontId,
            soundfontName: joinSoundFont.soundfontName,
            soundfontSource: joinSoundFont.soundfontSource,
            role: msg.role,
          });
          if (!res.ok) {
            send(ws, { type: 'room:error', code: res.code, message: res.message });
            return;
          }
          if (res.memberId !== ctx.id) {
            if (clients.get(ctx.id) === ctx) {
              clients.delete(ctx.id);
            }
            ctx.id = res.memberId;
            clients.set(ctx.id, ctx);
          }
          ctx.roomCode = res.state.code;
          send(ws, { type: 'room:state', state: res.state });
          if (res.resumed) {
            broadcastToRoom(res.state.code, { type: 'member:updated', member: res.member }, ctx.id);
          } else {
            broadcastToRoom(res.state.code, { type: 'member:joined', member: res.member }, ctx.id);
            if (res.systemMessage) {
              broadcastToRoom(res.state.code, { type: 'chat:message', message: res.systemMessage }, ctx.id);
            }
          }
          break;
        }

        case 'room:leave': {
          leaveCurrentRoom(ctx);
          break;
        }

        case 'room:update_settings': {
          if (!ctx.roomCode) return;
          const res = roomManager.updateSettings(ctx.roomCode, ctx.id, {
            name: msg.name,
            isPublic: msg.isPublic,
            isLocked: msg.isLocked,
            maxPlayers: msg.maxPlayers,
          });
          if (!res.ok) {
            send(ws, { type: 'room:error', code: 'FORBIDDEN', message: res.message });
            return;
          }
          broadcastToRoom(ctx.roomCode, { type: 'room:settings_updated', settings: res.settings });
          broadcastToRoom(ctx.roomCode, { type: 'chat:message', message: res.systemMessage });
          break;
        }

        case 'member:set_instrument': {
          if (!ctx.roomCode) return;
          const res = roomManager.setInstrument(ctx.roomCode, ctx.id, msg.instrument);
          if (!res) return;
          broadcastToRoom(ctx.roomCode, { type: 'member:updated', member: res.member });
          if (res.systemMessage.text) {
            broadcastToRoom(ctx.roomCode, { type: 'chat:message', message: res.systemMessage });
          }
          break;
        }

        case 'member:set_sustain_release': {
          if (!ctx.roomCode) return;
          const member = roomManager.setSustainRelease(ctx.roomCode, ctx.id, msg.sustainRelease);
          if (!member) return;
          broadcastToRoom(ctx.roomCode, { type: 'member:updated', member });
          break;
        }

        case 'member:set_soundfont': {
          if (!ctx.roomCode) return;
          const normalized = normalizeMemberSoundFontPayload(
            msg.soundfontId,
            msg.soundfontName,
            msg.soundfontSource
          );
          const member = roomManager.setSoundFont(ctx.roomCode, ctx.id, normalized);
          if (!member) return;
          broadcastToRoom(ctx.roomCode, { type: 'member:updated', member });
          break;
        }

        case 'member:set_role': {
          if (!ctx.roomCode) return;
          const res = roomManager.setRole(ctx.roomCode, ctx.id, msg.role);
          if (!res) return;
          broadcastToRoom(ctx.roomCode, { type: 'member:updated', member: res.member });
          broadcastToRoom(ctx.roomCode, { type: 'chat:message', message: res.systemMessage });
          if (msg.role === 'listener') {
            broadcastToRoom(ctx.roomCode, { type: 'midi:all_notes_off', senderId: ctx.id }, ctx.id);
            const scoreState = roomManager.getScoreState(ctx.roomCode);
            if (scoreState) {
              broadcastToRoom(ctx.roomCode, {
                type: 'score:tracks_updated',
                trackAssignments: scoreState.trackAssignments,
              });
              broadcastToRoom(ctx.roomCode, {
                type: 'score:playback_updated',
                playback: scoreState.playback,
              });
            }
          }
          break;
        }

        case 'member:set_nickname': {
          if (!ctx.roomCode) return;
          const res = roomManager.setNickname(ctx.roomCode, ctx.id, msg.nickname);
          if (!res) return;
          broadcastToRoom(ctx.roomCode, { type: 'member:updated', member: res.member });
          broadcastToRoom(ctx.roomCode, { type: 'chat:message', message: res.systemMessage });
          break;
        }

        case 'host:kick': {
          if (!ctx.roomCode) return;
          const res = roomManager.kickMember(ctx.roomCode, ctx.id, msg.targetId);
          if (!res.ok) {
            send(ws, { type: 'room:error', code: 'FORBIDDEN', message: res.message });
            return;
          }
          const targetCtx = clients.get(msg.targetId);
          if (targetCtx) {
            targetCtx.roomCode = null;
            send(targetCtx.ws, { type: 'room:kicked', reason: '你已被房主移出房間。' });
          }
          broadcastToRoom(ctx.roomCode, { type: 'member:left', memberId: msg.targetId });
          const scoreStateAfterKick = roomManager.getScoreState(ctx.roomCode);
          if (scoreStateAfterKick) {
            broadcastToRoom(ctx.roomCode, {
              type: 'score:tracks_updated',
              trackAssignments: scoreStateAfterKick.trackAssignments,
            });
            broadcastToRoom(ctx.roomCode, {
              type: 'score:playback_updated',
              playback: scoreStateAfterKick.playback,
            });
          }
          broadcastToRoom(ctx.roomCode, { type: 'chat:message', message: res.systemMessage });
          break;
        }

        case 'host:transfer': {
          if (!ctx.roomCode) return;
          const res = roomManager.transferHost(ctx.roomCode, ctx.id, msg.targetId);
          if (!res.ok) {
            send(ws, { type: 'room:error', code: 'FORBIDDEN', message: res.message });
            return;
          }
          broadcastToRoom(ctx.roomCode, { type: 'member:updated', member: res.oldHost });
          broadcastToRoom(ctx.roomCode, { type: 'member:updated', member: res.newHost });
          broadcastToRoom(ctx.roomCode, { type: 'soundfont:state', soundfont: res.soundfont });
          broadcastToRoom(ctx.roomCode, { type: 'chat:message', message: res.systemMessage });
          break;
        }

        case 'soundfont:report_host': {
          if (!ctx.roomCode) return;
          const normalized = normalizeServerSoundFont(msg.soundfontId, msg.soundfontName, msg.source);
          if (!normalized.ok) return;
          const res = roomManager.reportHostSoundFont(ctx.roomCode, ctx.id, {
            soundfontId: normalized.soundfontId,
            soundfontName: normalized.soundfontName,
            source: normalized.source,
            reverbLevel: msg.reverbLevel,
          });
          if (!res.ok || !res.changed) return;
          broadcastToRoom(ctx.roomCode, { type: 'soundfont:state', soundfont: res.soundfont });
          if (res.shouldForcePush) {
            broadcastToRoom(
              ctx.roomCode,
              {
                type: 'soundfont:force_push',
                soundfont: res.soundfont,
                triggeredBy: res.triggeredBy,
                reason: 'host_changed',
              },
              ctx.id
            );
          }
          if (res.systemMessage) {
            broadcastToRoom(ctx.roomCode, { type: 'chat:message', message: res.systemMessage });
          }
          break;
        }

        case 'soundfont:force_sync': {
          if (!ctx.roomCode) return;
          let snapshot:
            | {
                soundfontId?: string;
                soundfontName?: string;
                source?: 'catalog' | 'server-local';
                reverbLevel?: number;
              }
            | undefined;
          if (msg.soundfontId !== undefined || msg.reverbLevel !== undefined) {
            if (msg.soundfontId !== undefined && msg.source !== undefined) {
              const normalized = normalizeServerSoundFont(msg.soundfontId, msg.soundfontName, msg.source);
              if (!normalized.ok) {
                send(ws, { type: 'room:error', code: 'SOUNDFONT_ERROR', message: normalized.message });
                return;
              }
              snapshot = {
                soundfontId: normalized.soundfontId ?? undefined,
                soundfontName: normalized.soundfontName ?? undefined,
                source:
                  normalized.source === 'catalog' || normalized.source === 'server-local'
                    ? normalized.source
                    : undefined,
                reverbLevel: msg.reverbLevel,
              };
            } else {
              snapshot = { reverbLevel: msg.reverbLevel };
            }
          }

          const res = roomManager.triggerForceSoundFontSync(ctx.roomCode, ctx.id, snapshot);
          if (!res.ok) {
            send(ws, { type: 'room:error', code: 'SOUNDFONT_ERROR', message: res.message });
            return;
          }
          broadcastToRoom(ctx.roomCode, { type: 'soundfont:state', soundfont: res.soundfont });
          broadcastToRoom(
            ctx.roomCode,
            {
              type: 'soundfont:force_push',
              soundfont: res.soundfont,
              triggeredBy: res.triggeredBy,
              reason: 'manual_push',
            },
            ctx.id
          );
          broadcastToRoom(ctx.roomCode, { type: 'chat:message', message: res.systemMessage });
          break;
        }

        case 'soundfont:set_force_lock': {
          if (!ctx.roomCode) return;
          let snapshot:
            | {
                soundfontId?: string;
                soundfontName?: string;
                source?: 'catalog' | 'server-local';
                reverbLevel?: number;
              }
            | undefined;
          if (msg.locked && (msg.soundfontId !== undefined || msg.reverbLevel !== undefined)) {
            if (msg.soundfontId !== undefined && msg.source !== undefined) {
              const normalized = normalizeServerSoundFont(msg.soundfontId, msg.soundfontName, msg.source);
              if (!normalized.ok) {
                send(ws, { type: 'room:error', code: 'SOUNDFONT_ERROR', message: normalized.message });
                return;
              }
              snapshot = {
                soundfontId: normalized.soundfontId ?? undefined,
                soundfontName: normalized.soundfontName ?? undefined,
                source:
                  normalized.source === 'catalog' || normalized.source === 'server-local'
                    ? normalized.source
                    : undefined,
                reverbLevel: msg.reverbLevel,
              };
            } else {
              snapshot = { reverbLevel: msg.reverbLevel };
            }
          }

          const res = roomManager.setForceSoundFontLock(ctx.roomCode, ctx.id, Boolean(msg.locked), snapshot);
          if (!res.ok) {
            send(ws, { type: 'room:error', code: 'SOUNDFONT_ERROR', message: res.message });
            return;
          }
          broadcastToRoom(ctx.roomCode, { type: 'soundfont:state', soundfont: res.soundfont });
          if (res.shouldForcePush) {
            broadcastToRoom(
              ctx.roomCode,
              {
                type: 'soundfont:force_push',
                soundfont: res.soundfont,
                triggeredBy: res.triggeredBy,
                reason: 'lock_enabled',
              },
              ctx.id
            );
          }
          if (res.systemMessage) {
            broadcastToRoom(ctx.roomCode, { type: 'chat:message', message: res.systemMessage });
          }
          break;
        }

        case 'note:on': {
          if (!ctx.roomCode) return;
          const member = roomManager.canPerform(ctx.roomCode, ctx.id);
          if (!member) return;
          const note = Math.max(0, Math.min(127, Math.round(msg.note)));
          const velocity = Math.max(1, Math.min(127, Math.round(msg.velocity)));
          const instrument =
            msg.instrument && isValidInstrumentId(msg.instrument) ? msg.instrument : member.instrument;
          broadcastToRoom(
            ctx.roomCode,
            { type: 'note:on', senderId: ctx.id, note, velocity, instrument },
            ctx.id
          );
          break;
        }

        case 'note:off': {
          if (!ctx.roomCode) return;
          const member = roomManager.canPerform(ctx.roomCode, ctx.id);
          if (!member) return;
          const note = Math.max(0, Math.min(127, Math.round(msg.note)));
          broadcastToRoom(ctx.roomCode, { type: 'note:off', senderId: ctx.id, note }, ctx.id);
          break;
        }

        case 'midi:cc': {
          if (!ctx.roomCode) return;
          const member = roomManager.canPerform(ctx.roomCode, ctx.id);
          if (!member) return;
          const controller = Math.max(0, Math.min(127, Math.round(msg.controller)));
          const value = Math.max(0, Math.min(127, Math.round(msg.value)));
          broadcastToRoom(ctx.roomCode, { type: 'midi:cc', senderId: ctx.id, controller, value }, ctx.id);
          break;
        }

        case 'midi:pitch_bend': {
          if (!ctx.roomCode) return;
          const member = roomManager.canPerform(ctx.roomCode, ctx.id);
          if (!member) return;
          const value = Math.max(-1, Math.min(1, Number(msg.value) || 0));
          broadcastToRoom(ctx.roomCode, { type: 'midi:pitch_bend', senderId: ctx.id, value }, ctx.id);
          break;
        }

        case 'midi:all_notes_off': {
          if (!ctx.roomCode) return;
          const member = roomManager.canPerform(ctx.roomCode, ctx.id);
          if (!member) return;
          broadcastToRoom(ctx.roomCode, { type: 'midi:all_notes_off', senderId: ctx.id }, ctx.id);
          break;
        }

        case 'chat:send': {
          if (!ctx.roomCode) return;
          const now = Date.now();
          if (now - ctx.lastChatAt < 350) return; // Anti-spam throttle
          ctx.lastChatAt = now;
          const message = roomManager.addChatMessage(
            ctx.roomCode,
            ctx.id,
            msg.text,
            msg.kind === 'callout' ? 'callout' : 'user'
          );
          if (message) {
            broadcastToRoom(ctx.roomCode, { type: 'chat:message', message });
          }
          break;
        }

        case 'ensemble:ready_check_start': {
          if (!ctx.roomCode) return;
          const res = roomManager.startReadyCheck(ctx.roomCode, ctx.id);
          if (!res.ok) return;
          broadcastToRoom(ctx.roomCode, { type: 'ensemble:ready_check', readyCheck: res.readyCheck });
          broadcastToRoom(ctx.roomCode, { type: 'chat:message', message: res.systemMessage });
          break;
        }

        case 'ensemble:ready_response': {
          if (!ctx.roomCode) return;
          const res = roomManager.respondReadyCheck(ctx.roomCode, ctx.id, Boolean(msg.ready));
          if (!res) return;
          broadcastToRoom(ctx.roomCode, { type: 'ensemble:ready_check', readyCheck: res.readyCheck });
          if (res.systemMessage) {
            broadcastToRoom(ctx.roomCode, { type: 'chat:message', message: res.systemMessage });
          }
          break;
        }

        case 'ensemble:count_in_start': {
          if (!ctx.roomCode) return;
          const res = roomManager.startCountIn(ctx.roomCode, ctx.id, msg.bpm, msg.beats);
          if (!res) return;
          broadcastToRoom(ctx.roomCode, { type: 'ensemble:count_in', countIn: res.countIn });
          broadcastToRoom(ctx.roomCode, { type: 'chat:message', message: res.systemMessage });
          break;
        }

        case 'metronome:update': {
          if (!ctx.roomCode) return;
          const state = roomManager.updateMetronome(ctx.roomCode, ctx.id, {
            enabled: msg.enabled,
            bpm: msg.bpm,
            beatsPerBar: msg.beatsPerBar,
          });
          if (!state) return;
          broadcastToRoom(ctx.roomCode, { type: 'metronome:state', metronome: state });
          break;
        }

        case 'score:select': {
          if (!ctx.roomCode) return;
          const res = roomManager.selectScore(ctx.roomCode, ctx.id, msg.scoreId);
          if (!res.ok) {
            send(ws, { type: 'room:error', code: 'SCORE_ERROR', message: res.message });
            return;
          }
          broadcastToRoom(ctx.roomCode, { type: 'score:state', score: res.scoreState });
          broadcastToRoom(ctx.roomCode, { type: 'chat:message', message: res.systemMessage });
          break;
        }

        case 'score:remove': {
          if (!ctx.roomCode) return;
          const res = roomManager.removeScore(ctx.roomCode, ctx.id, msg.scoreId);
          if (!res.ok) {
            send(ws, { type: 'room:error', code: 'SCORE_ERROR', message: res.message });
            return;
          }
          broadcastToRoom(ctx.roomCode, { type: 'score:state', score: res.scoreState });
          broadcastToRoom(ctx.roomCode, { type: 'chat:message', message: res.systemMessage });
          break;
        }

        case 'score:set_permissions': {
          if (!ctx.roomCode) return;
          const res = roomManager.setScorePermissions(ctx.roomCode, ctx.id, msg.allowAllControl);
          if (!res.ok) {
            send(ws, { type: 'room:error', code: 'FORBIDDEN', message: res.message });
            return;
          }
          broadcastToRoom(ctx.roomCode, { type: 'score:playback_updated', playback: res.playback });
          broadcastToRoom(ctx.roomCode, { type: 'chat:message', message: res.systemMessage });
          break;
        }

        case 'score:select_tracks': {
          if (!ctx.roomCode) return;
          const res = roomManager.setMemberTracks(ctx.roomCode, ctx.id, msg.trackIds ?? []);
          if (!res) return;
          broadcastToRoom(ctx.roomCode, {
            type: 'score:tracks_updated',
            trackAssignments: res.trackAssignments,
          });
          broadcastToRoom(ctx.roomCode, { type: 'score:playback_updated', playback: res.playback });
          break;
        }

        case 'score:transport': {
          if (!ctx.roomCode) return;
          const res = roomManager.applyScoreTransport(ctx.roomCode, ctx.id, msg.command);
          if (!res.ok) {
            send(ws, { type: 'room:error', code: 'SCORE_ERROR', message: res.message });
            return;
          }
          broadcastToRoom(ctx.roomCode, { type: 'score:playback_updated', playback: res.playback });
          if (res.countIn) {
            broadcastToRoom(ctx.roomCode, { type: 'ensemble:count_in', countIn: res.countIn });
          }
          if (res.systemMessage) {
            broadcastToRoom(ctx.roomCode, { type: 'chat:message', message: res.systemMessage });
          }
          break;
        }

        case 'score:step_ready': {
          if (!ctx.roomCode) return;
          const playback = roomManager.reportStepReady(ctx.roomCode, ctx.id, msg.stepIndex, msg.ready);
          if (!playback) return;
          broadcastToRoom(ctx.roomCode, { type: 'score:playback_updated', playback });
          break;
        }
      }
    });

    ws.on('close', () => {
      cleanupClientConnection(ctx);
    });

    ws.on('error', () => {
      cleanupClientConnection(ctx);
    });
  });

  // WebSocket protocol-level heartbeat & RTT latency measurement.
  // Tolerates background tab throttling / brief stalls up to heartbeatTimeoutMs (default 30s)
  // before terminating the socket and placing the member into the 3-minute seat grace period.
  const heartbeatInterval = setInterval(() => {
    const now = Date.now();
    const roomsToBroadcast = new Set<string>();

    for (const [id, ctx] of Array.from(clients.entries())) {
      if (now - ctx.lastActivityAt >= heartbeatTimeoutMs) {
        if (clients.get(id) === ctx) {
          clients.delete(id);
        }
        handleUnexpectedDisconnect(ctx);
        try {
          ctx.ws.terminate();
        } catch {
          // ignore
        }
        continue;
      }

      if (ctx.ws.readyState === ctx.ws.OPEN) {
        ctx.lastPingSentAt = now;
        try {
          ctx.ws.ping();
        } catch {
          // ignore
        }
        if (ctx.roomCode) {
          roomsToBroadcast.add(ctx.roomCode);
        }
      }
    }

    for (const code of roomsToBroadcast) {
      broadcastToRoom(code, { type: 'member:pings', pings: roomManager.getRoomPings(code) });
    }
  }, heartbeatIntervalMs);
  heartbeatInterval.unref();

  const shutdown = (
    reason: 'restarting' | 'shutdown' = 'restarting',
    message = '伺服器正在重新啟動，連線即將中斷...'
  ): void => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    clearInterval(heartbeatInterval);
    roomManager.setOnMemberGraceExpired(undefined);

    const closeReason = reason === 'restarting' ? 'Server restarting' : 'Server shutting down';
    for (const ctx of clients.values()) {
      if (ctx.ws.readyState === ctx.ws.OPEN) {
        try {
          send(ctx.ws, { type: 'server:shutdown', reason, message });
          ctx.ws.close(1012, closeReason);
        } catch {
          ctx.ws.terminate();
        }
      } else if (ctx.ws.readyState === ctx.ws.CONNECTING) {
        ctx.ws.terminate();
      }
    }
  };

  return {
    stop: () => {
      clearInterval(heartbeatInterval);
      roomManager.setOnMemberGraceExpired(undefined);
    },
    shutdown,
    broadcastToRoom,
  };
}
