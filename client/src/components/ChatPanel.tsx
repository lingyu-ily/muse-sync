import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ENSEMBLE_CALLOUTS, type ChatMessage } from '@muse-sync/shared';
import {
  Bell,
  BellOff,
  ChevronDown,
  Send,
  SlidersHorizontal,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { AnimatePresence, m } from 'motion/react';
import {
  CHAT_SOUND_PRESETS,
  getChatSoundPreset,
  type ChatSoundConfig,
  type ChatSoundPresetId,
} from '../audio/chatNotificationSound.js';
import {
  COLLAPSE_ENTER,
  COLLAPSE_EXIT,
  chatMessageVariants,
} from '../motion/presets.js';

interface ChatPanelProps {
  messages: ChatMessage[];
  soundConfig: ChatSoundConfig;
  onChangeSoundConfig: (patch: Partial<ChatSoundConfig>) => void;
  onPreviewSound: (preset?: ChatSoundPresetId, volume?: number) => void;
  onSend: (text: string, kind?: 'user' | 'callout') => void;
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function ChatPanel({
  messages,
  soundConfig,
  onChangeSoundConfig,
  onPreviewSound,
  onSend,
}: ChatPanelProps) {
  const [draft, setDraft] = useState('');
  const [soundMenuOpen, setSoundMenuOpen] = useState(false);
  const listRef = useRef<HTMLDivElement | null>(null);

  // Track historical messages so only newly arriving messages animate in
  const knownIdsRef = useRef<Set<string> | null>(null);
  const sawNonEmptyRef = useRef(false);
  if (knownIdsRef.current === null) {
    knownIdsRef.current = new Set(messages.map((m) => m.id));
    if (messages.length > 0) {
      sawNonEmptyRef.current = true;
    }
  } else if (!sawNonEmptyRef.current && messages.length > 1) {
    for (const msg of messages) {
      knownIdsRef.current.add(msg.id);
    }
    sawNonEmptyRef.current = true;
  }

  useEffect(() => {
    if (!knownIdsRef.current) return;
    if (messages.length > 0) {
      sawNonEmptyRef.current = true;
    }
    for (const msg of messages) {
      knownIdsRef.current.add(msg.id);
    }
  }, [messages]);

  const volumePct = Math.round(soundConfig.volume * 100);
  const activePreset = getChatSoundPreset(soundConfig.preset);
  const isAudible = soundConfig.enabled && volumePct > 0;

  useEffect(() => {
    const el = listRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages.length]);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text) return;
    onSend(text, 'user');
    setDraft('');
  };

  const handleToggleEnabled = () => {
    const nextEnabled = !soundConfig.enabled;
    onChangeSoundConfig({ enabled: nextEnabled });
    if (nextEnabled && soundConfig.volume > 0.001) {
      onPreviewSound(soundConfig.preset, soundConfig.volume);
    }
  };

  const handleSelectPreset = (presetId: ChatSoundPresetId) => {
    onChangeSoundConfig({ preset: presetId, enabled: true });
    if (soundConfig.volume > 0.001) {
      onPreviewSound(presetId, soundConfig.volume);
    }
  };

  const handleVolumeChange = (nextPct: number) => {
    const nextVol = Math.round(Math.max(0, Math.min(100, nextPct))) / 100;
    onChangeSoundConfig({
      volume: nextVol,
      ...(nextVol > 0 && !soundConfig.enabled ? { enabled: true } : {}),
    });
  };

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      {/* Compact Chat Notification Sound Toolbar */}
      <div className="border-b border-eorzea-border/60 bg-eorzea-bg/45 px-2.5 py-1.5">
        <div className="flex items-center justify-between gap-1.5 text-[11px]">
          <button
            type="button"
            onClick={handleToggleEnabled}
            aria-pressed={soundConfig.enabled}
            title={soundConfig.enabled ? '點擊關閉聊天室提示音' : '點擊開啟聊天室提示音'}
            className={`flex min-w-0 items-center gap-1.5 rounded px-1.5 py-0.5 transition-colors duration-150 ${
              isAudible
                ? 'text-eorzea-goldBright hover:bg-eorzea-gold/10'
                : 'text-eorzea-muted hover:bg-eorzea-elevated hover:text-eorzea-ivory'
            }`}
          >
            {isAudible ? (
              <Bell className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <BellOff className="h-3.5 w-3.5 shrink-0" />
            )}
            <span className="truncate font-medium">
              {soundConfig.enabled
                ? volumePct > 0
                  ? `${activePreset.nameZh} · ${volumePct}%`
                  : `${activePreset.nameZh} · 靜音`
                : '提示音已關閉'}
            </span>
          </button>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              disabled={volumePct === 0}
              onClick={() => onPreviewSound(soundConfig.preset, soundConfig.volume)}
              title={volumePct === 0 ? '音量為 0%，請調高音量後試聽' : '試聽目前提示音'}
              aria-label="試聽目前提示音"
              className="flex h-6 w-6 items-center justify-center rounded text-eorzea-muted transition-colors duration-150 hover:bg-eorzea-elevated hover:text-eorzea-goldBright disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Volume2 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setSoundMenuOpen((open) => !open)}
              aria-expanded={soundMenuOpen}
              aria-label="展開或收合提示音設定"
              className={`flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] transition-colors duration-150 ${
                soundMenuOpen
                  ? 'border-eorzea-gold/70 bg-eorzea-gold/15 text-eorzea-goldBright'
                  : 'border-eorzea-border/80 bg-eorzea-surface/70 text-eorzea-muted hover:border-eorzea-goldDim hover:text-eorzea-ivory'
              }`}
            >
              <SlidersHorizontal className="h-3 w-3" />
              <span>音效</span>
              <ChevronDown
                className={`h-3 w-3 transition-transform duration-150 ${
                  soundMenuOpen ? 'rotate-180' : ''
                }`}
              />
            </button>
          </div>
        </div>

        {/* Collapsible Notification Sound Settings Drawer */}
        <AnimatePresence initial={false}>
          {soundMenuOpen && (
            <m.div
              key="chat-sound-drawer"
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1, transition: COLLAPSE_ENTER }}
              exit={{ height: 0, opacity: 0, transition: COLLAPSE_EXIT }}
              className="overflow-hidden"
            >
              <div className="mt-2 space-y-2.5 border-t border-eorzea-border/50 pt-2 text-[11px]">
            {/* Preset Grid */}
            <div>
              <div className="mb-1 flex items-center justify-between text-[10px] text-eorzea-muted">
                <span>提示音效（點擊切換並試聽）</span>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {CHAT_SOUND_PRESETS.map((preset) => {
                  const selected = soundConfig.preset === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      title={preset.description}
                      onClick={() => handleSelectPreset(preset.id)}
                      className={`truncate rounded border px-2 py-1 text-left transition-colors duration-150 ${
                        selected
                          ? 'border-eorzea-gold/80 bg-eorzea-gold/15 font-semibold text-eorzea-goldBright'
                          : 'border-eorzea-border/70 bg-eorzea-surface/70 text-eorzea-ivory/85 hover:border-eorzea-goldDim hover:text-eorzea-ivory'
                      }`}
                    >
                      {preset.nameZh}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Volume Slider */}
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[10px] text-eorzea-muted">
                <span>提示音音量</span>
                <span className="tabular-nums font-medium text-eorzea-ivory">{volumePct}%</span>
              </div>
              <div className="flex items-center gap-2">
                {volumePct === 0 || !soundConfig.enabled ? (
                  <VolumeX className="h-3.5 w-3.5 shrink-0 text-eorzea-muted" />
                ) : (
                  <Volume2 className="h-3.5 w-3.5 shrink-0 text-eorzea-gold" />
                )}
                <input
                  type="range"
                  aria-label="聊天室提示音音量"
                  min={0}
                  max={100}
                  value={volumePct}
                  onChange={(e) => handleVolumeChange(Number(e.target.value))}
                  onPointerUp={(e) => {
                    const vol = Number(e.currentTarget.value) / 100;
                    if (vol > 0.001) {
                      onPreviewSound(soundConfig.preset, vol);
                    }
                  }}
                  onKeyUp={(e) => {
                    const vol = Number(e.currentTarget.value) / 100;
                    if (
                      vol > 0.001 &&
                      ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(
                        e.key
                      )
                    ) {
                      onPreviewSound(soundConfig.preset, vol);
                    }
                  }}
                  className="h-1 flex-1"
                />
                <button
                  type="button"
                  disabled={volumePct === 0}
                  onClick={() => onPreviewSound(soundConfig.preset, soundConfig.volume)}
                  className="shrink-0 rounded border border-eorzea-border/80 bg-eorzea-surface px-1.5 py-0.5 text-[10px] text-eorzea-ivory transition-colors duration-150 hover:border-eorzea-gold hover:text-eorzea-goldBright disabled:cursor-not-allowed disabled:opacity-40"
                >
                  試聽
                </button>
              </div>
            </div>

            {/* Callout Toggle + Hint */}
            <div className="flex flex-col gap-1 border-t border-eorzea-border/40 pt-1.5">
              <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-eorzea-ivory/90 select-none">
                <input
                  type="checkbox"
                  checked={soundConfig.includeCallouts}
                  onChange={(e) => onChangeSoundConfig({ includeCallouts: e.target.checked })}
                  className="h-3.5 w-3.5 accent-eorzea-gold"
                />
                <span>快捷喊話也播放提示音</span>
              </label>
              <p className="text-[10px] text-eorzea-muted/85">
                僅提示其他成員的新訊息，不會錄入合奏錄音
              </p>
            </div>
              </div>
            </m.div>
          )}
        </AnimatePresence>
      </div>

      {/* Message stream */}
      <div ref={listRef} className="flex-1 space-y-2 overflow-y-auto px-3 py-2.5 text-xs">
        {messages.length === 0 && (
          <p className="py-6 text-center text-eorzea-muted">歡迎來到合奏廳，在這裡與夥伴打聲招呼吧♪</p>
        )}
        {messages.map((msg) => {
          const isNew = !(knownIdsRef.current?.has(msg.id) ?? false);
          if (msg.kind === 'system') {
            return (
              <m.div
                key={msg.id}
                variants={chatMessageVariants}
                initial={isNew ? 'hidden' : false}
                animate="visible"
                className="flex items-start justify-between gap-2 text-[11px] text-eorzea-muted"
              >
                <span className="leading-relaxed">• {msg.text}</span>
                <span className="shrink-0 tabular-nums opacity-60">{formatTime(msg.timestamp)}</span>
              </m.div>
            );
          }

          return (
            <m.div
              key={msg.id}
              variants={chatMessageVariants}
              initial={isNew ? 'hidden' : false}
              animate="visible"
              className={`rounded px-2 py-1.5 ${
                msg.kind === 'callout'
                  ? 'border border-eorzea-gold/40 bg-eorzea-gold/10'
                  : 'bg-eorzea-bg/50'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold" style={{ color: msg.senderColor ?? '#E7CB82' }}>
                  {msg.senderName}
                </span>
                <span className="tabular-nums text-[10px] text-eorzea-muted">{formatTime(msg.timestamp)}</span>
              </div>
              <p className="mt-0.5 break-words text-eorzea-ivory">{msg.text}</p>
            </m.div>
          );
        })}
      </div>

      {/* Ensemble quick callout strip */}
      <div className="flex gap-1 overflow-x-auto border-t border-eorzea-border/60 px-2.5 py-1.5">
        {ENSEMBLE_CALLOUTS.map((callout) => (
          <button
            key={callout}
            type="button"
            onClick={() => onSend(callout, 'callout')}
            className="shrink-0 rounded border border-eorzea-border/80 bg-eorzea-bg/70 px-2 py-1 text-[11px] text-eorzea-ivory transition-colors duration-150 hover:border-eorzea-gold/60 hover:text-eorzea-goldBright"
          >
            {callout}
          </button>
        ))}
      </div>

      {/* Chat input */}
      <form onSubmit={handleSubmit} className="flex items-center gap-1.5 border-t border-eorzea-border p-2.5">
        <input
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          maxLength={300}
          placeholder="輸入聊天訊息..."
          className="flex-1 rounded border border-eorzea-border bg-eorzea-bg px-2.5 py-1.5 text-xs text-eorzea-ivory placeholder:text-eorzea-muted/70 focus:border-eorzea-gold focus:outline-none"
        />
        <button
          type="submit"
          aria-label="傳送訊息"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded bg-eorzea-gold text-eorzea-bg transition-colors duration-150 hover:bg-eorzea-goldBright"
        >
          <Send className="h-3.5 w-3.5" />
        </button>
      </form>
    </div>
  );
}
