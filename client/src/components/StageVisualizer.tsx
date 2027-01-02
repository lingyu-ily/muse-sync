import {
  getInstrument,
  type CountInState,
  type MemberState,
  type ReadyCheckState,
} from '@muse-sync/shared';
import { Check, Loader2, Sparkles, X } from 'lucide-react';
import { AnimatePresence, m } from 'motion/react';
import { floatingBarVariants } from '../motion/presets.js';

export interface ActiveNoteVisual {
  id: string;
  memberId: string;
  color: string;
  note: number;
  velocity: number;
  createdAt: number;
}

interface StageVisualizerProps {
  members: MemberState[];
  selfId: string;
  activityLevels: Record<string, number>;
  recentNotes: ActiveNoteVisual[];
  readyCheck: ReadyCheckState | null;
  countIn: CountInState | null;
  countInDisplay: string | null;
  metronomeBeat: number | null;
  metronomeEnabled: boolean;
  onRespondReady: (ready: boolean) => void;
}

export function StageVisualizer(props: StageVisualizerProps) {
  const {
    members,
    selfId,
    activityLevels,
    recentNotes,
    readyCheck,
    countInDisplay,
    metronomeBeat,
    metronomeEnabled,
    onRespondReady,
  } = props;

  const performers = members.filter((m) => m.role === 'performer');
  const listeners = members.filter((m) => m.role === 'listener');
  const selfMember = members.find((m) => m.id === selfId);
  const myReadyResponse = readyCheck?.responses[selfId];

  return (
    <div className="relative flex flex-1 flex-col overflow-hidden bg-gradient-to-b from-[#0D1324] via-[#0B101D] to-[#090D16]">
      {/* Subtle golden stage arc */}
      <svg
        className="pointer-events-none absolute inset-0 h-full w-full opacity-35"
        viewBox="0 0 800 420"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <defs>
          <radialGradient id="stageGlow" cx="50%" cy="62%" r="55%">
            <stop offset="0%" stopColor="#C9A85C" stopOpacity="0.18" />
            <stop offset="60%" stopColor="#5DD9E8" stopOpacity="0.05" />
            <stop offset="100%" stopColor="#090D16" stopOpacity="0" />
          </radialGradient>
        </defs>
        <rect width="800" height="420" fill="url(#stageGlow)" />
        <ellipse
          cx="400"
          cy="345"
          rx="340"
          ry="95"
          fill="none"
          stroke="#C9A85C"
          strokeWidth="1"
          strokeOpacity="0.32"
        />
        <ellipse
          cx="400"
          cy="345"
          rx="220"
          ry="58"
          fill="none"
          stroke="#C9A85C"
          strokeWidth="0.75"
          strokeDasharray="4 6"
          strokeOpacity="0.25"
        />
      </svg>

      {/* Live note aurora stream along the top of the stage */}
      <div className="pointer-events-none relative h-24 w-full overflow-hidden">
        {recentNotes.map((n) => {
          const leftPct = Math.max(2, Math.min(98, ((n.note - 21) / 87) * 100));
          const heightPx = Math.max(14, Math.round((n.velocity / 127) * 56));
          return (
            <span
              key={n.id}
              style={{
                left: `${leftPct}%`,
                height: `${heightPx}px`,
                backgroundColor: n.color,
                boxShadow: `0 0 14px ${n.color}`,
              }}
              className="absolute bottom-0 w-1.5 -translate-x-1/2 rounded-t-full opacity-80 transition-opacity duration-300"
            />
          );
        })}
      </div>

      {/* Stage Header Info */}
      <div className="relative z-10 flex items-center justify-between px-5 pt-1">
        <div className="flex items-center gap-2 text-xs text-eorzea-muted">
          <Sparkles className="h-3.5 w-3.5 text-eorzea-gold" />
          <span>演奏舞台</span>
          <span className="tabular-nums text-eorzea-ivory">
            {performers.length} 位演奏者
            {listeners.length > 0 ? ` · ${listeners.length} 位聽眾` : ''}
          </span>
        </div>

        {metronomeEnabled && metronomeBeat !== null && (
          <div className="flex items-center gap-1.5 text-xs text-eorzea-goldBright">
            <span
              className={`h-2.5 w-2.5 rounded-full transition-transform duration-100 ${
                metronomeBeat === 1
                  ? 'scale-125 bg-eorzea-goldBright shadow-[0_0_10px_#E7CB82]'
                  : 'bg-eorzea-aether'
              }`}
            />
            <span className="tabular-nums font-medium">拍點 {metronomeBeat}</span>
          </div>
        )}
      </div>

      {/* Performers Arc */}
      <div className="relative z-10 flex flex-1 flex-wrap items-center justify-center gap-5 px-6 py-4">
        {performers.length === 0 ? (
          <div className="text-center">
            <p className="font-display text-lg text-eorzea-goldBright">舞台靜候第一位演奏者</p>
            <p className="mt-1 text-xs text-eorzea-muted">
              在右側成員清單切換為「演奏者」，即可拿起樂器開始合奏
            </p>
          </div>
        ) : (
          performers.map((member) => {
            const level = activityLevels[member.id] ?? 0;
            const inst = getInstrument(member.instrument);
            const readyStatus = readyCheck?.responses[member.id];
            const isSelf = member.id === selfId;
            const isReconnecting = member.connectionStatus === 'reconnecting';

            return (
              <div
                key={member.id}
                className={`relative flex w-36 flex-col items-center rounded-lg border px-3 py-3 text-center backdrop-blur-sm transition-all duration-150 ${
                  isReconnecting
                    ? 'border-amber-500/45 bg-eorzea-surface/55 opacity-65'
                    : 'border-eorzea-border/70 bg-eorzea-surface/75'
                }`}
                style={{
                  borderColor: !isReconnecting && level > 0.06 ? member.color : undefined,
                  boxShadow:
                    !isReconnecting && level > 0.06
                      ? `0 0 ${Math.round(level * 24)}px ${member.color}44`
                      : undefined,
                }}
              >
                {/* Avatar circle with acoustic pulse ring */}
                <div
                  className="relative flex h-12 w-12 items-center justify-center rounded-full border-2 text-sm font-bold text-eorzea-bg transition-transform duration-100"
                  style={{
                    borderColor: isReconnecting ? '#F59E0B' : member.color,
                    backgroundColor: `${member.color}DD`,
                    transform: `scale(${1 + (isReconnecting ? 0 : level) * 0.14})`,
                  }}
                >
                  {member.nickname.slice(0, 2)}
                  {readyCheck?.active && readyStatus && (
                    <span
                      className={`absolute -right-1 -bottom-1 flex h-5 w-5 items-center justify-center rounded-full border border-eorzea-bg ${
                        readyStatus === 'ready' ? 'bg-emerald-500 text-eorzea-bg' : 'bg-red-500 text-white'
                      }`}
                    >
                      {readyStatus === 'ready' ? (
                        <Check className="h-3 w-3 stroke-[3]" />
                      ) : (
                        <X className="h-3 w-3 stroke-[3]" />
                      )}
                    </span>
                  )}
                </div>

                <p className="mt-2 w-full truncate text-xs font-semibold text-eorzea-ivory">
                  {member.nickname}
                  {isSelf ? ' (你)' : ''}
                </p>
                <p className="w-full truncate text-[11px] text-eorzea-goldBright">{inst.nameZh}</p>

                {isReconnecting && (
                  <span className="mt-1 inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-200">
                    <Loader2 className="h-2.5 w-2.5 animate-spin" aria-hidden="true" />
                    暫離／重連中
                  </span>
                )}

                {/* Live level bar */}
                <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-eorzea-bg">
                  <div
                    className="h-full rounded-full transition-[width] duration-75"
                    style={{
                      width: `${Math.min(100, Math.round(level * 100))}%`,
                      backgroundColor: member.color,
                    }}
                  />
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Ready Check Floating Bar */}
      <AnimatePresence>
        {readyCheck?.active && (
          <m.div
            key="ready-check-bar"
            variants={floatingBarVariants}
            initial="hidden"
            animate="visible"
            exit="exit"
            className="relative z-20 mx-4 mb-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-eorzea-gold/70 bg-eorzea-surface/95 px-4 py-2.5 shadow-lg"
          >
            <div>
              <p className="text-xs font-semibold text-eorzea-goldBright">合奏準備確認 (Ready Check)</p>
              <p className="text-[11px] text-eorzea-muted">
                已就緒：
                <span className="tabular-nums text-eorzea-ivory">
                  {Object.values(readyCheck.responses).filter((r) => r === 'ready').length} / {performers.length}
                </span>
              </p>
            </div>
            {selfMember?.role === 'performer' && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onRespondReady(true)}
                  className={`flex items-center gap-1 rounded px-3 py-1.5 text-xs font-semibold transition-colors duration-150 ${
                    myReadyResponse === 'ready'
                      ? 'bg-emerald-500 text-eorzea-bg'
                      : 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/50 hover:bg-emerald-500/30'
                  }`}
                >
                  <Check className="h-3.5 w-3.5" />
                  準備好了
                </button>
                <button
                  type="button"
                  onClick={() => onRespondReady(false)}
                  className={`flex items-center gap-1 rounded px-3 py-1.5 text-xs font-semibold transition-colors duration-150 ${
                    myReadyResponse === 'not_ready'
                      ? 'bg-red-500 text-white'
                      : 'bg-red-500/15 text-red-300 ring-1 ring-red-500/40 hover:bg-red-500/25'
                  }`}
                >
                  <X className="h-3.5 w-3.5" />
                  稍等一下
                </button>
              </div>
            )}
          </m.div>
        )}
      </AnimatePresence>

      {/* Giant Count-in Overlay */}
      {countInDisplay && (
        <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-eorzea-bg/40 backdrop-blur-[2px]">
          <div className="flex flex-col items-center">
            <span className="font-display text-7xl font-bold tracking-wider text-eorzea-goldBright drop-shadow-[0_0_24px_rgba(231,203,130,0.65)]">
              {countInDisplay}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
