import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { getInstrument, type FfxivInstrumentId, type RoomSummary } from '@muse-sync/shared';
import { ArrowRight, Keyboard, Lock, Music, Plus, RefreshCw, Users, Wifi, WifiOff, X } from 'lucide-react';
import { AnimatePresence, m } from 'motion/react';
import { BrandLogo } from '../components/BrandLogo.js';
import { ConnectionBanner } from '../components/ConnectionBanner.js';
import { KeybindingModal } from '../components/KeybindingModal.js';
import { AnimatedModal } from '../components/motion/AnimatedModal.js';
import {
  EXIT_FAST,
  SPRING_SNAPPY,
  bannerVariants,
  staggerContainerVariants,
  staggerItemVariants,
  tabPanelVariants,
  toastVariants,
} from '../motion/presets.js';
import {
  loadKeybindingConfig,
  saveKeybindingConfig,
  type KeybindingConfig,
} from '../input/keyboardMap.js';
import { MuseWsClient, type WsConnectionState } from '../net/wsClient.js';

interface LobbyPageProps {
  nickname: string;
  onChangeNickname: (name: string) => void;
  onEnterRoom: (code: string, password?: string) => void;
}

export function LobbyPage({ nickname, onChangeNickname, onEnterRoom }: LobbyPageProps) {
  const [rooms, setRooms] = useState<RoomSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [joinCode, setJoinCode] = useState('');
  const [error, setError] = useState<string | null>(null);

  // Create room modal state
  const [createOpen, setCreateOpen] = useState(false);
  const [roomName, setRoomName] = useState('');
  const [isPublic, setIsPublic] = useState(true);
  const [password, setPassword] = useState('');
  const [maxPlayers, setMaxPlayers] = useState(8);
  const [creating, setCreating] = useState(false);

  // Password prompt for locked/password-protected room from list
  const [pwPromptRoom, setPwPromptRoom] = useState<RoomSummary | null>(null);
  const lastPwPromptRoomRef = useRef<RoomSummary | null>(null);
  if (pwPromptRoom) {
    lastPwPromptRoomRef.current = pwPromptRoom;
  }
  const displayPwPromptRoom = pwPromptRoom ?? lastPwPromptRoomRef.current;
  const [pwInput, setPwInput] = useState('');

  // Local keybinding settings accessible directly from the lobby
  const [keybindings, setKeybindings] = useState<KeybindingConfig>(() => loadKeybindingConfig());
  const [keybindingModalOpen, setKeybindingModalOpen] = useState(false);

  const handleChangeKeybindings = useCallback((next: KeybindingConfig) => {
    setKeybindings(next);
    saveKeybindingConfig(next);
  }, []);

  // Passive server connection monitor (detects disconnects & server restarts in real time)
  const wsRef = useRef<MuseWsClient | null>(null);
  const prevStatusRef = useRef<WsConnectionState['status']>('connecting');
  const hadDisconnectedRef = useRef(false);
  const lastHttpInstanceIdRef = useRef<string | null>(null);
  const recoveryToastTimerRef = useRef<number | null>(null);
  const [connState, setConnState] = useState<WsConnectionState>({
    status: 'connecting',
    hasConnectedOnce: false,
    reason: 'none',
    reasonMessage: null,
    reconnectAttempt: 0,
    nextRetryAt: null,
    serverInstanceId: null,
    serverRestarted: false,
    disconnectedAt: null,
  });
  const [httpUnavailable, setHttpUnavailable] = useState(false);
  const [recoveryToast, setRecoveryToast] = useState<string | null>(null);

  const showRecoveryToast = useCallback((message: string) => {
    setRecoveryToast(message);
    if (recoveryToastTimerRef.current !== null) {
      window.clearTimeout(recoveryToastTimerRef.current);
    }
    recoveryToastTimerRef.current = window.setTimeout(() => {
      setRecoveryToast(null);
      recoveryToastTimerRef.current = null;
    }, 6000);
  }, []);

  const fetchRooms = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/rooms');
      if (res.ok) {
        const data = (await res.json()) as { rooms: RoomSummary[]; serverInstanceId?: string };
        setRooms(data.rooms ?? []);
        setHttpUnavailable(false);
        if (data.serverInstanceId) {
          if (
            lastHttpInstanceIdRef.current &&
            lastHttpInstanceIdRef.current !== data.serverInstanceId
          ) {
            showRecoveryToast('伺服器已重新啟動並恢復連線，房間列表已更新');
          }
          lastHttpInstanceIdRef.current = data.serverInstanceId;
        }
      } else {
        setHttpUnavailable(true);
      }
    } catch {
      setHttpUnavailable(true);
    } finally {
      setLoading(false);
    }
  }, [showRecoveryToast]);

  useEffect(() => {
    const client = new MuseWsClient();
    wsRef.current = client;
    prevStatusRef.current = 'connecting';
    hadDisconnectedRef.current = false;

    const unsubState = client.onConnectionStateChange((next) => {
      const prevStatus = prevStatusRef.current;
      prevStatusRef.current = next.status;
      setConnState(next);

      if (prevStatus === 'connected' && next.status !== 'connected' && next.reason !== 'manual') {
        hadDisconnectedRef.current = true;
      }
    });

    const unsubMsg = client.onMessage((msg) => {
      if (msg.type !== 'server:hello') return;
      const latest = client.getConnectionState();
      if (latest.serverRestarted) {
        hadDisconnectedRef.current = false;
        lastHttpInstanceIdRef.current = msg.serverInstanceId;
        client.clearServerRestarted();
        showRecoveryToast('伺服器已重新啟動並恢復連線，房間列表已更新');
        void fetchRooms();
      } else if (hadDisconnectedRef.current) {
        hadDisconnectedRef.current = false;
        showRecoveryToast('已重新連線至伺服器');
        void fetchRooms();
      }
    });

    client.connect();

    return () => {
      unsubState();
      unsubMsg();
      client.disconnect();
      wsRef.current = null;
      if (recoveryToastTimerRef.current !== null) {
        window.clearTimeout(recoveryToastTimerRef.current);
        recoveryToastTimerRef.current = null;
      }
    };
  }, [fetchRooms, showRecoveryToast]);

  useEffect(() => {
    void fetchRooms();
    const timer = setInterval(() => void fetchRooms(), 8000);
    return () => clearInterval(timer);
  }, [fetchRooms]);

  const handleJoinByCode = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const code = joinCode.trim().toUpperCase();
    if (!code) {
      setError('請輸入 6 碼房間代碼');
      return;
    }
    try {
      const res = await fetch(`/api/rooms/${encodeURIComponent(code)}`);
      if (!res.ok) {
        setError('找不到此房間，請確認代碼是否正確。');
        return;
      }
      const { room } = (await res.json()) as { room: RoomSummary };
      if (room.hasPassword) {
        setPwPromptRoom(room);
        setPwInput('');
        return;
      }
      onEnterRoom(room.code);
    } catch {
      onEnterRoom(code);
    }
  };

  const handleCreateRoom = async (e: FormEvent) => {
    e.preventDefault();
    setCreating(true);
    setError(null);
    try {
      const res = await fetch('/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: roomName.trim() || `${nickname.trim() || '冒險者'} 的合奏廳`,
          isPublic,
          password: password.trim() || undefined,
          maxPlayers,
        }),
      });
      const data = (await res.json()) as { room?: RoomSummary; message?: string };
      if (!res.ok || !data.room) {
        setError(data.message ?? '建立房間失敗');
        return;
      }
      setCreateOpen(false);
      onEnterRoom(data.room.code, password.trim() || undefined);
    } catch {
      setError('無法連線至伺服器，請確認後端服務運作中。');
    } finally {
      setCreating(false);
    }
  };

  const handleJoinWithPassword = (e: FormEvent) => {
    e.preventDefault();
    if (!pwPromptRoom) return;
    const code = pwPromptRoom.code;
    const pw = pwInput;
    setPwPromptRoom(null);
    setPwInput('');
    onEnterRoom(code, pw);
  };

  return (
    <div className="min-h-screen text-eorzea-ivory">
      {/* Compact single-line masthead */}
      <header className="border-b border-eorzea-border/70 bg-eorzea-bg/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-5 py-2.5">
          <div className="flex shrink-0 items-center gap-2.5 sm:gap-3">
            <BrandLogo size="md" />
            <div>
              <span className="whitespace-nowrap font-display text-lg font-bold tracking-wide text-eorzea-goldBright sm:text-xl">
                Muse-Sync
              </span>
              <span className="ml-2.5 hidden text-sm text-eorzea-muted sm:inline">
                FFXIV 多人即時合奏廳
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <span
              className={`hidden items-center gap-1 text-xs sm:flex ${
                connState.status === 'connected' && !httpUnavailable
                  ? 'text-emerald-400'
                  : connState.reason === 'server_restarting'
                    ? 'text-amber-300'
                    : connState.status === 'connecting' &&
                        !connState.hasConnectedOnce &&
                        connState.reconnectAttempt === 0 &&
                        !httpUnavailable
                      ? 'text-amber-400'
                      : 'text-red-400'
              }`}
            >
              {connState.status === 'connected' && !httpUnavailable ? (
                <>
                  <Wifi className="h-3.5 w-3.5" />
                  <span>伺服器已連線</span>
                </>
              ) : connState.reason === 'server_restarting' ? (
                <>
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                  <span>伺服器重啟中</span>
                </>
              ) : connState.status === 'connecting' &&
                !connState.hasConnectedOnce &&
                connState.reconnectAttempt === 0 &&
                !httpUnavailable ? (
                <>
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                  <span>連線中...</span>
                </>
              ) : (
                <>
                  <WifiOff className="h-3.5 w-3.5" />
                  <span>{connState.reason === 'network_offline' ? '網路離線' : '連線中斷'}</span>
                </>
              )}
            </span>

            <button
              type="button"
              onClick={() => setKeybindingModalOpen(true)}
              title="設定電腦鍵盤音符鍵位、功能快捷鍵，或匯出／匯入設定"
              className="flex items-center gap-1.5 rounded border border-eorzea-border bg-eorzea-surface px-3 py-1.5 text-sm font-medium text-eorzea-ivory transition-colors duration-150 hover:border-eorzea-gold hover:text-eorzea-goldBright"
            >
              <Keyboard className="h-4 w-4 shrink-0 text-eorzea-gold" />
              <span className="hidden sm:inline">按鍵設定</span>
            </button>

            <label className="hidden text-sm text-eorzea-muted md:inline" htmlFor="lobby-nickname">
              演奏者暱稱
            </label>
            <input
              id="lobby-nickname"
              type="text"
              maxLength={24}
              value={nickname}
              onChange={(e) => onChangeNickname(e.target.value)}
              placeholder="輸入你的暱稱"
              className="w-32 rounded border border-eorzea-border bg-eorzea-surface px-2.5 py-1.5 text-sm text-eorzea-ivory placeholder:text-eorzea-muted/70 focus:border-eorzea-gold focus:outline-none sm:w-48 sm:px-3"
            />
          </div>
        </div>
      </header>

      <ConnectionBanner
        connectionState={connState}
        context="lobby"
        httpUnavailable={httpUnavailable}
        onReconnectNow={() => {
          wsRef.current?.reconnectNow();
          void fetchRooms();
        }}
      />

      <m.main
        variants={staggerContainerVariants}
        initial="hidden"
        animate="visible"
        className="mx-auto max-w-6xl px-5 py-8"
      >
        {/* Direct action strip: Join by code + Create room */}
        <m.section
          variants={staggerItemVariants}
          className="flex flex-col justify-between gap-6 border-b border-eorzea-border/70 pb-8 lg:flex-row lg:items-end"
        >
          <div className="max-w-xl">
            <h1 className="font-display text-3xl font-bold tracking-tight text-eorzea-ivory sm:text-4xl">
              即時線上合奏大廳
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-eorzea-muted">
              收錄 FFXIV 全套 28 種演奏樂器，支援 Web MIDI 與可開關力度感應、自訂 SoundFont 音色包、合奏準備確認與無損本地錄音。免註冊，輸入代碼或開設房間即可開演。
            </p>
          </div>

          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <form onSubmit={handleJoinByCode} className="flex items-center gap-2">
              <input
                type="text"
                value={joinCode}
                onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                maxLength={8}
                placeholder="輸入房間代碼"
                className="w-36 rounded border border-eorzea-border bg-eorzea-surface px-3 py-2 text-sm tracking-widest text-eorzea-ivory placeholder:tracking-normal placeholder:text-eorzea-muted/70 focus:border-eorzea-gold focus:outline-none"
              />
              <button
                type="submit"
                className="flex items-center gap-1.5 rounded border border-eorzea-gold/60 bg-eorzea-surface px-4 py-2 text-sm font-medium text-eorzea-goldBright transition-colors duration-150 hover:bg-eorzea-elevated"
              >
                加入
                <ArrowRight className="h-4 w-4" />
              </button>
            </form>

            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="flex items-center justify-center gap-2 rounded bg-eorzea-gold px-5 py-2 text-sm font-semibold text-eorzea-bg transition-colors duration-150 hover:bg-eorzea-goldBright"
            >
              <Plus className="h-4 w-4 stroke-[2.5]" />
              建立合奏房間
            </button>
          </div>
        </m.section>

        <AnimatePresence initial={false}>
          {error && (
            <m.div
              key="lobby-error"
              variants={bannerVariants}
              initial="hidden"
              animate="visible"
              exit="exit"
              className="overflow-hidden"
            >
              <div className="mt-4 rounded border border-red-500/40 bg-red-500/10 px-4 py-2.5 text-sm text-red-300">
                {error}
              </div>
            </m.div>
          )}
        </AnimatePresence>

        {/* Public Room Directory */}
        <m.section variants={staggerItemVariants} className="mt-8">
          <div className="flex items-center justify-between pb-4">
            <h2 className="text-lg font-semibold text-eorzea-ivory">公開演奏房間</h2>
            <button
              type="button"
              onClick={() => void fetchRooms()}
              className="flex items-center gap-1.5 text-sm text-eorzea-muted transition-colors duration-150 hover:text-eorzea-goldBright"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              重新整理
            </button>
          </div>

          <AnimatePresence mode="wait" initial={false}>
            {rooms.length === 0 ? (
              <m.div
                key="empty-rooms"
                variants={tabPanelVariants}
                initial="hidden"
                animate="visible"
                exit="exit"
                className="flex flex-col items-center justify-center rounded-lg border border-dashed border-eorzea-border bg-eorzea-surface/40 px-6 py-16 text-center"
              >
                <Music className="h-8 w-8 text-eorzea-goldDim" />
                <p className="mt-3 text-base font-medium text-eorzea-ivory">目前尚未有公開演奏中的房間</p>
                <p className="mt-1 text-sm text-eorzea-muted">
                  點擊右上角「建立合奏房間」，邀請夥伴一起合奏吧。
                </p>
              </m.div>
            ) : (
              <m.div
                key="room-list"
                variants={tabPanelVariants}
                initial="hidden"
                animate="visible"
                exit="exit"
                className="divide-y divide-eorzea-border/70 border-y border-eorzea-border/70"
              >
                <AnimatePresence initial={false}>
                  {rooms.map((room) => {
                    const uniqueInsts = Array.from(new Set(room.instruments)).slice(0, 5);
                    const full = room.memberCount >= room.maxPlayers;

                    return (
                      <m.div
                        key={room.code}
                        initial={{ opacity: 0, y: 10 }}
                        animate={{ opacity: 1, y: 0, transition: SPRING_SNAPPY }}
                        exit={{ opacity: 0, y: -6, transition: EXIT_FAST }}
                        whileHover={{ x: 3, transition: SPRING_SNAPPY }}
                        className="flex flex-col justify-between gap-4 py-4 transition-colors duration-150 hover:bg-eorzea-surface/45 sm:flex-row sm:items-center sm:px-3"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center gap-2.5">
                            <span className="truncate text-base font-semibold text-eorzea-ivory">
                              {room.name}
                            </span>
                            <span className="tabular-nums text-xs text-eorzea-goldDim">#{room.code}</span>
                            {(room.hasPassword || room.isLocked) && (
                              <Lock className="h-3.5 w-3.5 text-amber-400" aria-label="需要密碼或已鎖定" />
                            )}
                          </div>
                          <p className="truncate text-sm text-eorzea-muted">
                            {uniqueInsts.length > 0
                              ? `演奏中樂器：${uniqueInsts
                                  .map((id) => getInstrument(id as FfxivInstrumentId).nameZh)
                                  .join('、')}`
                              : '目前為聽眾或準備階段'}
                          </p>
                        </div>

                        <div className="flex shrink-0 items-center gap-5">
                          <div className="flex items-center gap-1.5 text-sm text-eorzea-muted">
                            <Users className="h-4 w-4 text-eorzea-gold" />
                            <span className="tabular-nums font-medium text-eorzea-ivory">
                              {room.memberCount} / {room.maxPlayers}
                            </span>
                          </div>

                          <button
                            type="button"
                            disabled={full || room.isLocked}
                            onClick={() => {
                              if (room.hasPassword) {
                                setPwPromptRoom(room);
                                setPwInput('');
                              } else {
                                onEnterRoom(room.code);
                              }
                            }}
                            className="rounded border border-eorzea-gold/60 bg-eorzea-gold/10 px-4 py-1.5 text-sm font-medium text-eorzea-goldBright transition-colors duration-150 hover:bg-eorzea-gold hover:text-eorzea-bg disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            {room.isLocked ? '已鎖定' : full ? '已滿員' : '加入合奏'}
                          </button>
                        </div>
                      </m.div>
                    );
                  })}
                </AnimatePresence>
              </m.div>
            )}
          </AnimatePresence>
        </m.section>

        {/* Feature Overview Strip (clean typographic grid, zero card cages) */}
        <m.section
          variants={staggerItemVariants}
          className="mt-12 grid gap-8 border-t border-eorzea-border/60 pt-8 md:grid-cols-3"
        >
          <div>
            <h3 className="text-base font-semibold text-eorzea-goldBright">完整 28 種 FFXIV 樂器</h3>
            <p className="mt-1.5 text-sm leading-relaxed text-eorzea-muted">
              涵蓋彈撥、木管、打擊、銅管、弓弦與 5 種電吉他音色；支援自動五和弦與自訂 .sf2 SoundFont 匯入。
            </p>
          </div>
          <div>
            <h3 className="text-base font-semibold text-eorzea-goldBright">Web MIDI 與可開關力度</h3>
            <p className="mt-1.5 text-sm leading-relaxed text-eorzea-muted">
              即插即用 MIDI 鍵盤、延音踏板與滑音輪，可自由切換動態力度曲線或固定力度輸出，亦可切換 FFXIV 原版 3 八度音域。
            </p>
          </div>
          <div>
            <h3 className="text-base font-semibold text-eorzea-goldBright">合奏指揮、獨立混音與錄音</h3>
            <p className="mt-1.5 text-sm leading-relaxed text-eorzea-muted">
              內建 FFXIV 風格準備確認、倒數預備拍與共用節拍器，並可獨立調整每位團員音量、獨奏監聽及匯出 WAV/WebM 錄音。
            </p>
          </div>
        </m.section>
      </m.main>

      {/* Create Room Modal */}
      <AnimatedModal
        open={createOpen}
        onBackdropClick={() => setCreateOpen(false)}
        ariaLabelledBy="create-room-modal-title"
        panelClassName="w-full max-w-md rounded-lg border border-eorzea-gold/50 bg-eorzea-surface p-6 shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-eorzea-border pb-3">
          <h2 id="create-room-modal-title" className="font-display text-lg font-bold text-eorzea-goldBright">
            建立合奏房間
          </h2>
          <button
            type="button"
            onClick={() => setCreateOpen(false)}
            className="rounded p-1 text-eorzea-muted hover:bg-eorzea-elevated hover:text-eorzea-ivory"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleCreateRoom} className="mt-4 space-y-4 text-sm">
          <div>
            <label className="block text-eorzea-muted" htmlFor="room-name-input">
              房間名稱
            </label>
            <input
              id="room-name-input"
              type="text"
              maxLength={40}
              value={roomName}
              onChange={(e) => setRoomName(e.target.value)}
              placeholder="例如：海都廣場晚間合奏"
              className="mt-1 w-full rounded border border-eorzea-border bg-eorzea-bg px-3 py-2 text-eorzea-ivory focus:border-eorzea-gold focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-eorzea-muted">房間可見度</label>
              <div className="mt-1 grid grid-cols-2 rounded border border-eorzea-border bg-eorzea-bg p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setIsPublic(true)}
                  className={`rounded py-1.5 font-medium ${
                    isPublic ? 'bg-eorzea-gold/25 text-eorzea-goldBright' : 'text-eorzea-muted'
                  }`}
                >
                  公開大廳
                </button>
                <button
                  type="button"
                  onClick={() => setIsPublic(false)}
                  className={`rounded py-1.5 font-medium ${
                    !isPublic ? 'bg-eorzea-gold/25 text-eorzea-goldBright' : 'text-eorzea-muted'
                  }`}
                >
                  私密代碼
                </button>
              </div>
            </div>

            <div>
              <label className="block text-eorzea-muted" htmlFor="max-players-input">
                人數上限（2–16）
              </label>
              <input
                id="max-players-input"
                type="number"
                min={2}
                max={16}
                value={maxPlayers}
                onChange={(e) => setMaxPlayers(Number(e.target.value))}
                className="mt-1 w-full rounded border border-eorzea-border bg-eorzea-bg px-3 py-1.5 tabular-nums text-eorzea-ivory focus:border-eorzea-gold focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block text-eorzea-muted" htmlFor="room-password-input">
              房間密碼（選填，留空則免密碼）
            </label>
            <input
              id="room-password-input"
              type="password"
              maxLength={32}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="輸入密碼保護此房間"
              className="mt-1 w-full rounded border border-eorzea-border bg-eorzea-bg px-3 py-2 text-eorzea-ivory focus:border-eorzea-gold focus:outline-none"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setCreateOpen(false)}
              className="rounded border border-eorzea-border px-4 py-2 text-eorzea-muted hover:text-eorzea-ivory"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={creating}
              className="rounded bg-eorzea-gold px-5 py-2 font-semibold text-eorzea-bg hover:bg-eorzea-goldBright disabled:opacity-50"
            >
              {creating ? '建立中...' : '建立並進入'}
            </button>
          </div>
        </form>
      </AnimatedModal>

      {/* Password Prompt Modal */}
      <AnimatedModal
        open={Boolean(pwPromptRoom)}
        onBackdropClick={() => setPwPromptRoom(null)}
        ariaLabelledBy="pw-prompt-modal-title"
        panelClassName="w-full max-w-sm rounded-lg border border-eorzea-gold/50 bg-eorzea-surface p-6 shadow-2xl"
      >
        {displayPwPromptRoom && (
          <>
            <h2 id="pw-prompt-modal-title" className="font-display text-lg font-bold text-eorzea-goldBright">
              輸入房間密碼
            </h2>
            <p className="mt-1 text-sm text-eorzea-muted">
              房間「{displayPwPromptRoom.name}」(#{displayPwPromptRoom.code}) 設有密碼保護。
            </p>
            <form onSubmit={handleJoinWithPassword} className="mt-4 space-y-4">
              <input
                type="password"
                autoFocus
                value={pwInput}
                onChange={(e) => setPwInput(e.target.value)}
                placeholder="請輸入密碼"
                className="w-full rounded border border-eorzea-border bg-eorzea-bg px-3 py-2 text-sm text-eorzea-ivory focus:border-eorzea-gold focus:outline-none"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setPwPromptRoom(null)}
                  className="rounded border border-eorzea-border px-4 py-1.5 text-sm text-eorzea-muted"
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="rounded bg-eorzea-gold px-4 py-1.5 text-sm font-semibold text-eorzea-bg hover:bg-eorzea-goldBright"
                >
                  確認加入
                </button>
              </div>
            </form>
          </>
        )}
      </AnimatedModal>
      <KeybindingModal
        open={keybindingModalOpen}
        onClose={() => setKeybindingModalOpen(false)}
        config={keybindings}
        onChangeConfig={handleChangeKeybindings}
      />

      {/* Server Restarted / Reconnected Toast */}
      <AnimatePresence>
        {recoveryToast && (
          <m.div
            key="lobby-recovery-toast"
            role="status"
            variants={toastVariants}
            initial="hidden"
            animate="visible"
            exit="exit"
            className="fixed right-4 bottom-4 z-40 flex max-w-md items-center gap-2 rounded-lg border border-emerald-500/60 bg-eorzea-surface/95 px-3.5 py-2.5 text-xs text-eorzea-ivory shadow-xl backdrop-blur-sm"
          >
            <Wifi className="h-4 w-4 shrink-0 text-emerald-400" />
            <span className="leading-snug">{recoveryToast}</span>
            <button
              type="button"
              aria-label="關閉連線通知"
              onClick={() => setRecoveryToast(null)}
              className="ml-1 shrink-0 rounded p-0.5 text-eorzea-muted hover:text-eorzea-ivory"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </m.div>
        )}
      </AnimatePresence>
    </div>
  );
}
