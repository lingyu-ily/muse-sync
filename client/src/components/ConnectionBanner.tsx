import { LogOut, RefreshCw, WifiOff } from 'lucide-react';
import { AnimatePresence, m } from 'motion/react';
import type { WsConnectionState } from '../net/wsClient.js';
import { bannerVariants } from '../motion/presets.js';

interface ConnectionBannerProps {
  connectionState: WsConnectionState;
  context: 'room' | 'lobby';
  httpUnavailable?: boolean;
  onReconnectNow: () => void;
  onLeaveRoom?: () => void;
}

export function ConnectionBanner({
  connectionState,
  context,
  httpUnavailable = false,
  onReconnectNow,
  onLeaveRoom,
}: ConnectionBannerProps) {
  const { status, hasConnectedOnce, reason, reasonMessage, reconnectAttempt } = connectionState;

  const isWsDown =
    status === 'reconnecting' ||
    status === 'disconnected' ||
    (status === 'connecting' && (hasConnectedOnce || reconnectAttempt > 0));

  const visible = reason !== 'manual' && (isWsDown || httpUnavailable);

  const isServerRestart = reason === 'server_restarting';
  const isOffline = reason === 'network_offline';

  let headline: string;
  if (isServerRestart) {
    headline =
      reasonMessage ||
      '伺服器正在重新啟動，連線已中斷，正在等待伺服器恢復...';
  } else if (isOffline) {
    headline =
      reasonMessage ||
      '偵測到裝置網路已中斷，等待網路恢復後自動重新連線...';
  } else if (reason === 'heartbeat_timeout') {
    headline =
      context === 'room'
        ? '伺服器長時間未回應，連線已中斷（本地演奏暫不會同步給團員），正在嘗試重新連線...'
        : '伺服器長時間未回應，連線已中斷，正在嘗試重新連線...';
  } else if (!hasConnectedOnce) {
    headline = '無法連線至伺服器，請確認後端服務狀態，正在嘗試重新連線...';
  } else {
    headline =
      context === 'room'
        ? '與伺服器連線中斷（本地演奏暫不會同步給團員），正在嘗試重新連線...'
        : '與伺服器連線中斷，正在嘗試重新連線...';
  }

  const containerStyle = isServerRestart
    ? 'border-amber-500/50 bg-amber-500/15 text-amber-100'
    : 'border-red-500/50 bg-red-500/15 text-red-100';

  const buttonStyle = isServerRestart
    ? 'border-amber-400/60 bg-amber-500/20 text-amber-100 hover:bg-amber-500/30'
    : 'border-red-400/60 bg-red-500/20 text-red-100 hover:bg-red-500/30';

  return (
    <AnimatePresence initial={false}>
      {visible && (
        <m.div
          key="connection-banner"
          role="alert"
          aria-live="assertive"
          variants={bannerVariants}
          initial="hidden"
          animate="visible"
          exit="exit"
          className={`overflow-hidden border-b text-xs shadow-sm ${containerStyle}`}
        >
          <div
            className={`flex flex-wrap items-center justify-between gap-2.5 px-4 py-2 ${
              context === 'lobby' ? 'mx-auto max-w-6xl' : ''
            }`}
          >
            <div className="flex min-w-0 items-center gap-2">
              {isServerRestart ? (
                <RefreshCw className="h-4 w-4 shrink-0 animate-spin text-amber-300" />
              ) : (
                <WifiOff className="h-4 w-4 shrink-0 text-red-300" />
              )}
              <span className="font-medium leading-snug">{headline}</span>
              {reconnectAttempt > 0 && !isOffline && (
                <span className="shrink-0 rounded bg-black/25 px-1.5 py-0.5 text-[11px] tabular-nums opacity-90">
                  第 {reconnectAttempt} 次重試
                </span>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={onReconnectNow}
                className={`flex items-center gap-1 rounded border px-2.5 py-1 text-[11px] font-semibold transition-colors duration-150 ${buttonStyle}`}
              >
                <RefreshCw className="h-3 w-3" />
                立即重連
              </button>

              {context === 'room' && onLeaveRoom && (
                <button
                  type="button"
                  onClick={onLeaveRoom}
                  className="flex items-center gap-1 rounded border border-white/20 bg-black/20 px-2.5 py-1 text-[11px] font-medium text-eorzea-ivory/90 transition-colors duration-150 hover:bg-black/35"
                >
                  <LogOut className="h-3 w-3" />
                  返回大廳
                </button>
              )}
            </div>
          </div>
        </m.div>
      )}
    </AnimatePresence>
  );
}
