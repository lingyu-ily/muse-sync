import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ENSEMBLE_CALLOUTS, type ChatMessage } from '@muse-sync/shared';
import { Send } from 'lucide-react';

interface ChatPanelProps {
  messages: ChatMessage[];
  onSend: (text: string, kind?: 'user' | 'callout') => void;
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function ChatPanel({ messages, onSend }: ChatPanelProps) {
  const [draft, setDraft] = useState('');
  const listRef = useRef<HTMLDivElement | null>(null);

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

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      {/* Message stream */}
      <div ref={listRef} className="flex-1 space-y-2 overflow-y-auto px-3 py-2.5 text-xs">
        {messages.length === 0 && (
          <p className="py-6 text-center text-eorzea-muted">歡迎來到合奏廳，在這裡與夥伴打聲招呼吧♪</p>
        )}
        {messages.map((m) => {
          if (m.kind === 'system') {
            return (
              <div key={m.id} className="flex items-start justify-between gap-2 text-[11px] text-eorzea-muted">
                <span className="leading-relaxed">• {m.text}</span>
                <span className="shrink-0 tabular-nums opacity-60">{formatTime(m.timestamp)}</span>
              </div>
            );
          }

          return (
            <div
              key={m.id}
              className={`rounded px-2 py-1.5 ${
                m.kind === 'callout'
                  ? 'border border-eorzea-gold/40 bg-eorzea-gold/10'
                  : 'bg-eorzea-bg/50'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold" style={{ color: m.senderColor ?? '#E7CB82' }}>
                  {m.senderName}
                </span>
                <span className="tabular-nums text-[10px] text-eorzea-muted">{formatTime(m.timestamp)}</span>
              </div>
              <p className="mt-0.5 break-words text-eorzea-ivory">{m.text}</p>
            </div>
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
