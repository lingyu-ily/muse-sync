import type { ClientMessage, ServerMessage } from '@muse-sync/shared';

export type WsConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'reconnecting';

export type WsDisconnectReason =
  | 'none'
  | 'server_restarting'
  | 'network_offline'
  | 'heartbeat_timeout'
  | 'connection_lost'
  | 'manual';

export interface WsConnectionState {
  status: WsConnectionStatus;
  hasConnectedOnce: boolean;
  reason: WsDisconnectReason;
  reasonMessage: string | null;
  reconnectAttempt: number;
  nextRetryAt: number | null;
  serverInstanceId: string | null;
  serverRestarted: boolean;
  disconnectedAt: number | null;
}

type MessageHandler = (msg: ServerMessage) => void;
type StatusHandler = (status: WsConnectionStatus) => void;
type ConnectionStateHandler = (state: WsConnectionState) => void;

const PING_INTERVAL_MS = 5_000;
const MAX_MISSED_PINGS = 3;
const WAKE_PROBE_TIMEOUT_MS = 5_000;
const WAKE_PROBE_MIN_GAP_MS = 800;
const INITIAL_RETRY_DELAY_MS = 1_500;
const MAX_RETRY_DELAY_MS = 5_000;

/**
 * Runs a periodic callback using a lightweight inline Web Worker when available.
 * Web Worker timers are far less aggressively throttled than main-thread setInterval
 * when the browser tab is in the background. Falls back cleanly to window.setInterval
 * if Workers or Blob URLs are unavailable (e.g. strict CSP or test environments).
 */
function startHeartbeatInterval(onTick: () => void, intervalMs: number): () => void {
  if (
    typeof Worker !== 'undefined' &&
    typeof Blob !== 'undefined' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function'
  ) {
    let workerUrl: string | null = null;
    try {
      const source = `
        let timer = null;
        self.onmessage = (e) => {
          const msg = e.data;
          if (!msg) return;
          if (msg.type === 'start') {
            if (timer !== null) clearInterval(timer);
            timer = setInterval(() => self.postMessage('tick'), msg.intervalMs);
          } else if (msg.type === 'stop') {
            if (timer !== null) {
              clearInterval(timer);
              timer = null;
            }
          }
        };
      `;
      const blob = new Blob([source], { type: 'application/javascript' });
      workerUrl = URL.createObjectURL(blob);
      const worker = new Worker(workerUrl);
      let stopped = false;

      worker.onmessage = () => {
        if (!stopped) onTick();
      };
      worker.onerror = () => {
        // Ignore worker runtime errors; visibility wake probe still protects connectivity
      };
      worker.postMessage({ type: 'start', intervalMs });

      return () => {
        stopped = true;
        try {
          worker.postMessage({ type: 'stop' });
          worker.terminate();
        } catch {
          // ignore
        }
        if (workerUrl) {
          URL.revokeObjectURL(workerUrl);
          workerUrl = null;
        }
      };
    } catch {
      if (workerUrl) {
        try {
          URL.revokeObjectURL(workerUrl);
        } catch {
          // ignore
        }
      }
    }
  }

  const timer = setInterval(onTick, intervalMs);
  return () => clearInterval(timer);
}

export class MuseWsClient {
  private ws: WebSocket | null = null;
  private state: WsConnectionState = {
    status: 'disconnected',
    hasConnectedOnce: false,
    reason: 'none',
    reasonMessage: null,
    reconnectAttempt: 0,
    nextRetryAt: null,
    serverInstanceId: null,
    serverRestarted: false,
    disconnectedAt: null,
  };

  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private stopHeartbeatLoop: (() => void) | null = null;
  private wakeProbeTimer: ReturnType<typeof setTimeout> | null = null;
  private forceCloseTimer: ReturnType<typeof setTimeout> | null = null;
  private shouldReconnect = false;
  private clockOffsetMs = 0; // estimated (serverTime - clientTime)
  private lastPingMs = 0;
  private lastWakeProbeAt = 0;

  private missedPings = 0;
  private awaitingPong = false;
  private closingDueToTimeout = false;
  private pendingShutdown: { reason: 'restarting' | 'shutdown'; message: string } | null = null;
  private sawServerShutdown = false;
  private listenersAttached = false;

  private readonly messageHandlers = new Set<MessageHandler>();
  private readonly statusHandlers = new Set<StatusHandler>();
  private readonly stateHandlers = new Set<ConnectionStateHandler>();
  private onOpenCallback: (() => void) | null = null;

  onMessage(handler: MessageHandler): () => void {
    this.messageHandlers.add(handler);
    return () => this.messageHandlers.delete(handler);
  }

  onStatusChange(handler: StatusHandler): () => void {
    this.statusHandlers.add(handler);
    handler(this.state.status);
    return () => this.statusHandlers.delete(handler);
  }

  onConnectionStateChange(handler: ConnectionStateHandler): () => void {
    this.stateHandlers.add(handler);
    handler({ ...this.state });
    return () => this.stateHandlers.delete(handler);
  }

  getConnectionState(): WsConnectionState {
    return { ...this.state };
  }

  private updateState(patch: Partial<WsConnectionState>): void {
    const prevStatus = this.state.status;
    this.state = { ...this.state, ...patch };
    const snapshot = { ...this.state };
    if (snapshot.status !== prevStatus) {
      for (const h of this.statusHandlers) h(snapshot.status);
    }
    for (const h of this.stateHandlers) h(snapshot);
  }

  getServerNow(): number {
    return Date.now() + this.clockOffsetMs;
  }

  getLastPingMs(): number {
    return this.lastPingMs;
  }

  clearServerRestarted(): void {
    if (this.state.serverRestarted) {
      this.updateState({ serverRestarted: false });
    }
  }

  connect(onOpen?: () => void): void {
    this.onOpenCallback = onOpen ?? null;
    this.shouldReconnect = true;
    this.attachBrowserListeners();

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.updateState({
        status: 'reconnecting',
        reason: 'network_offline',
        reasonMessage: '偵測到裝置網路已中斷，等待網路恢復後自動重新連線...',
        disconnectedAt: this.state.disconnectedAt ?? Date.now(),
        nextRetryAt: null,
      });
      return;
    }

    this.openSocket();
  }

  reconnectNow(): void {
    if (!this.shouldReconnect) return;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    this.clearReconnectTimer();

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.updateState({
        status: 'reconnecting',
        reason: 'network_offline',
        reasonMessage: '偵測到裝置網路已中斷，請先檢查網路連線。',
        disconnectedAt: this.state.disconnectedAt ?? Date.now(),
        nextRetryAt: null,
      });
      return;
    }

    this.openSocket();
  }

  private openSocket(): void {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    this.clearReconnectTimer();
    this.clearForceCloseTimer();
    this.clearWakeProbeTimer();
    this.missedPings = 0;
    this.awaitingPong = false;
    this.closingDueToTimeout = false;

    const nextStatus: WsConnectionStatus =
      this.state.hasConnectedOnce || this.state.reconnectAttempt > 0 ? 'reconnecting' : 'connecting';
    this.updateState({
      status: nextStatus,
      nextRetryAt: null,
    });

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${protocol}//${window.location.host}/ws`;
    const ws = new WebSocket(url);
    this.ws = ws;

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.missedPings = 0;
      this.awaitingPong = false;
      this.closingDueToTimeout = false;
      this.pendingShutdown = null;

      this.updateState({
        status: 'connected',
        hasConnectedOnce: true,
        reason: 'none',
        reasonMessage: null,
        reconnectAttempt: 0,
        nextRetryAt: null,
        disconnectedAt: null,
      });

      this.awaitingPong = true;
      this.send({ type: 'sync:ping', clientTime: Date.now() });
      this.startPingLoop();
      this.onOpenCallback?.();
    };

    ws.onmessage = (event) => {
      if (this.ws !== ws) return;
      this.missedPings = 0;
      this.awaitingPong = false;
      this.clearWakeProbeTimer();

      let msg: ServerMessage;
      try {
        msg = JSON.parse(String(event.data)) as ServerMessage;
      } catch {
        return;
      }

      if (msg.type === 'sync:pong') {
        const now = Date.now();
        const rtt = Math.max(0, now - msg.clientTime);
        this.lastPingMs = Math.round(rtt / 2);
        const estimatedOffset = msg.serverTime - (msg.clientTime + rtt / 2);
        // Smooth NTP-like offset filter
        this.clockOffsetMs =
          this.clockOffsetMs === 0 ? estimatedOffset : this.clockOffsetMs * 0.7 + estimatedOffset * 0.3;
        return;
      }

      if (msg.type === 'server:hello') {
        const prevId = this.state.serverInstanceId;
        const restarted =
          (prevId !== null && prevId !== msg.serverInstanceId) || this.sawServerShutdown;
        this.sawServerShutdown = false;
        if (this.clockOffsetMs === 0) {
          this.clockOffsetMs = msg.serverTime - Date.now();
        }
        this.updateState({
          serverInstanceId: msg.serverInstanceId,
          serverRestarted: restarted || this.state.serverRestarted,
        });
        for (const h of this.messageHandlers) h(msg);
        return;
      }

      if (msg.type === 'server:shutdown') {
        this.pendingShutdown = { reason: msg.reason, message: msg.message };
        this.sawServerShutdown = true;
        this.updateState({
          status: this.shouldReconnect ? 'reconnecting' : 'disconnected',
          reason: 'server_restarting',
          reasonMessage: msg.message,
          disconnectedAt: this.state.disconnectedAt ?? Date.now(),
        });
        for (const h of this.messageHandlers) h(msg);
        return;
      }

      for (const h of this.messageHandlers) {
        h(msg);
      }
    };

    ws.onclose = (event) => {
      if (this.ws !== ws) return;
      this.handleSocketClosed(event.code);
    };

    ws.onerror = () => {
      if (this.ws !== ws) return;
      try {
        ws.close();
      } catch {
        // ignore
      }
    };
  }

  private handleSocketClosed(closeCode?: number): void {
    this.stopPingLoop();
    this.clearForceCloseTimer();
    this.clearWakeProbeTimer();
    this.ws = null;
    this.missedPings = 0;
    this.awaitingPong = false;

    if (!this.shouldReconnect) {
      this.pendingShutdown = null;
      this.closingDueToTimeout = false;
      this.updateState({
        status: 'disconnected',
        reason: 'manual',
        reasonMessage: null,
        nextRetryAt: null,
      });
      return;
    }

    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    const isServerRestart =
      this.pendingShutdown !== null ||
      closeCode === 1012 ||
      closeCode === 1001 ||
      this.state.reason === 'server_restarting';

    let reason: WsDisconnectReason;
    let reasonMessage: string | null;

    if (isServerRestart) {
      reason = 'server_restarting';
      reasonMessage =
        this.pendingShutdown?.message ??
        this.state.reasonMessage ??
        '伺服器正在重新啟動，連線已中斷，正在等待伺服器恢復...';
      this.sawServerShutdown = true;
    } else if (isOffline) {
      reason = 'network_offline';
      reasonMessage = '偵測到裝置網路已中斷，等待網路恢復後自動重新連線...';
    } else if (this.closingDueToTimeout) {
      reason = 'heartbeat_timeout';
      reasonMessage = '伺服器長時間未回應，連線已中斷，正在嘗試重新連線...';
    } else {
      reason = 'connection_lost';
      reasonMessage = null;
    }

    this.pendingShutdown = null;
    this.closingDueToTimeout = false;

    if (isOffline) {
      this.updateState({
        status: 'reconnecting',
        reason,
        reasonMessage,
        disconnectedAt: this.state.disconnectedAt ?? Date.now(),
        nextRetryAt: null,
      });
      return;
    }

    const nextAttempt = this.state.reconnectAttempt + 1;
    const delayMs = Math.min(
      MAX_RETRY_DELAY_MS,
      INITIAL_RETRY_DELAY_MS + Math.max(0, nextAttempt - 1) * 1_000
    );
    const nextRetryAt = Date.now() + delayMs;

    this.updateState({
      status: 'reconnecting',
      reason,
      reasonMessage,
      reconnectAttempt: nextAttempt,
      nextRetryAt,
      disconnectedAt: this.state.disconnectedAt ?? Date.now(),
    });

    this.clearReconnectTimer();
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.openSocket();
    }, delayMs);
  }

  private triggerHeartbeatTimeoutClose(): void {
    if (!this.ws) return;
    this.closingDueToTimeout = true;
    const staleWs = this.ws;
    try {
      staleWs.close(4000, 'Heartbeat timeout');
    } catch {
      // ignore
    }
    this.clearForceCloseTimer();
    this.forceCloseTimer = setTimeout(() => {
      if (this.ws === staleWs) {
        this.handleSocketClosed(4000);
      }
    }, 1_000);
  }

  private startPingLoop(): void {
    this.stopPingLoop();
    this.stopHeartbeatLoop = startHeartbeatInterval(() => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;

      const isHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';

      if (this.awaitingPong) {
        if (!isHidden) {
          this.missedPings += 1;
          if (this.missedPings >= MAX_MISSED_PINGS) {
            this.triggerHeartbeatTimeoutClose();
            return;
          }
        }
        // When hidden, do not self-terminate due to background timer throttling/freezing;
        // still emit sync:ping so any active Worker tick keeps server lastActivityAt fresh,
        // and verify health immediately upon returning to foreground via handleWakeProbe.
      }

      this.awaitingPong = true;
      this.send({ type: 'sync:ping', clientTime: Date.now() });
    }, PING_INTERVAL_MS);
  }

  private stopPingLoop(): void {
    if (this.stopHeartbeatLoop) {
      this.stopHeartbeatLoop();
      this.stopHeartbeatLoop = null;
    }
  }

  private clearWakeProbeTimer(): void {
    if (this.wakeProbeTimer) {
      clearTimeout(this.wakeProbeTimer);
      this.wakeProbeTimer = null;
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private clearForceCloseTimer(): void {
    if (this.forceCloseTimer) {
      clearTimeout(this.forceCloseTimer);
      this.forceCloseTimer = null;
    }
  }

  private readonly handleBrowserOffline = (): void => {
    if (!this.shouldReconnect) return;
    this.clearReconnectTimer();

    if (this.ws) {
      const activeWs = this.ws;
      this.ws = null;
      this.stopPingLoop();
      this.clearForceCloseTimer();
      this.clearWakeProbeTimer();
      try {
        activeWs.close();
      } catch {
        // ignore
      }
    }

    this.updateState({
      status: 'reconnecting',
      reason: 'network_offline',
      reasonMessage: '偵測到裝置網路已中斷，等待網路恢復後自動重新連線...',
      disconnectedAt: this.state.disconnectedAt ?? Date.now(),
      nextRetryAt: null,
    });
  };

  private readonly handleBrowserOnline = (): void => {
    if (!this.shouldReconnect) return;
    if (!this.ws || this.ws.readyState === WebSocket.CLOSED || this.ws.readyState === WebSocket.CLOSING) {
      this.reconnectNow();
    }
  };

  private readonly handleWakeProbe = (): void => {
    if (!this.shouldReconnect) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;

    const now = Date.now();
    if (now - this.lastWakeProbeAt < WAKE_PROBE_MIN_GAP_MS) return;
    this.lastWakeProbeAt = now;

    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      const activeWs = this.ws;
      this.missedPings = 0;
      this.awaitingPong = true;
      this.send({ type: 'sync:ping', clientTime: now });

      // Detect half-open / silently dropped TCP sockets immediately after tab unfreezes
      this.clearWakeProbeTimer();
      this.wakeProbeTimer = setTimeout(() => {
        this.wakeProbeTimer = null;
        if (this.ws === activeWs && this.awaitingPong) {
          this.triggerHeartbeatTimeoutClose();
        }
      }, WAKE_PROBE_TIMEOUT_MS);
    } else if (
      (!this.ws || this.ws.readyState === WebSocket.CLOSED) &&
      (typeof navigator === 'undefined' || navigator.onLine !== false)
    ) {
      this.reconnectNow();
    }
  };

  private readonly handleVisibilityChange = (): void => {
    if (typeof document === 'undefined' || document.visibilityState !== 'visible') return;
    this.handleWakeProbe();
  };

  private readonly handleWindowFocus = (): void => {
    this.handleWakeProbe();
  };

  private readonly handlePageResume = (): void => {
    this.handleWakeProbe();
  };

  private attachBrowserListeners(): void {
    if (this.listenersAttached || typeof window === 'undefined') return;
    this.listenersAttached = true;
    window.addEventListener('offline', this.handleBrowserOffline);
    window.addEventListener('online', this.handleBrowserOnline);
    window.addEventListener('focus', this.handleWindowFocus);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.handleVisibilityChange);
      document.addEventListener('resume', this.handlePageResume);
    }
  }

  private detachBrowserListeners(): void {
    if (!this.listenersAttached || typeof window === 'undefined') return;
    this.listenersAttached = false;
    window.removeEventListener('offline', this.handleBrowserOffline);
    window.removeEventListener('online', this.handleBrowserOnline);
    window.removeEventListener('focus', this.handleWindowFocus);
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.handleVisibilityChange);
      document.removeEventListener('resume', this.handlePageResume);
    }
  }

  send(msg: ClientMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  disconnect(): void {
    this.shouldReconnect = false;
    this.detachBrowserListeners();
    this.clearReconnectTimer();
    this.clearForceCloseTimer();
    this.clearWakeProbeTimer();
    this.stopPingLoop();
    this.pendingShutdown = null;
    this.closingDueToTimeout = false;
    this.missedPings = 0;
    this.awaitingPong = false;

    if (this.ws) {
      const activeWs = this.ws;
      this.ws = null;
      try {
        activeWs.close();
      } catch {
        // ignore
      }
    }

    this.updateState({
      status: 'disconnected',
      reason: 'manual',
      reasonMessage: null,
      nextRetryAt: null,
    });
  }
}
