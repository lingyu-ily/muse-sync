import type { ClientMessage, ServerMessage } from '@muse-sync/shared';

export type WsConnectionStatus = 'disconnected' | 'connecting' | 'connected';

type MessageHandler = (msg: ServerMessage) => void;
type StatusHandler = (status: WsConnectionStatus) => void;

export class MuseWsClient {
  private ws: WebSocket | null = null;
  private status: WsConnectionStatus = 'disconnected';
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private shouldReconnect = false;
  private clockOffsetMs = 0; // estimated (serverTime - clientTime)
  private lastPingMs = 0;

  private readonly messageHandlers = new Set<MessageHandler>();
  private readonly statusHandlers = new Set<StatusHandler>();
  private onOpenCallback: (() => void) | null = null;

  onMessage(handler: MessageHandler): () => void {
    this.messageHandlers.add(handler);
    return () => this.messageHandlers.delete(handler);
  }

  onStatusChange(handler: StatusHandler): () => void {
    this.statusHandlers.add(handler);
    handler(this.status);
    return () => this.statusHandlers.delete(handler);
  }

  private setStatus(next: WsConnectionStatus): void {
    this.status = next;
    for (const h of this.statusHandlers) h(next);
  }

  getServerNow(): number {
    return Date.now() + this.clockOffsetMs;
  }

  getLastPingMs(): number {
    return this.lastPingMs;
  }

  connect(onOpen?: () => void): void {
    this.onOpenCallback = onOpen ?? null;
    this.shouldReconnect = true;
    this.openSocket();
  }

  private openSocket(): void {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    this.setStatus('connecting');
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${protocol}//${window.location.host}/ws`;
    const ws = new WebSocket(url);
    this.ws = ws;

    ws.onopen = () => {
      this.setStatus('connected');
      this.send({ type: 'sync:ping', clientTime: Date.now() });
      this.startPingLoop();
      this.onOpenCallback?.();
    };

    ws.onmessage = (event) => {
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

      for (const h of this.messageHandlers) {
        h(msg);
      }
    };

    ws.onclose = () => {
      this.stopPingLoop();
      this.ws = null;
      this.setStatus('disconnected');
      if (this.shouldReconnect) {
        this.reconnectTimer = setTimeout(() => {
          this.openSocket();
        }, 2000);
      }
    };

    ws.onerror = () => {
      ws.close();
    };
  }

  private startPingLoop(): void {
    this.stopPingLoop();
    this.pingTimer = setInterval(() => {
      this.send({ type: 'sync:ping', clientTime: Date.now() });
    }, 5000);
  }

  private stopPingLoop(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  send(msg: ClientMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  disconnect(): void {
    this.shouldReconnect = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.stopPingLoop();
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.setStatus('disconnected');
  }
}
