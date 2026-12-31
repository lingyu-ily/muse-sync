import {
  getInstrument,
  type MemberRole,
  type MemberSoundFontSource,
  type MemberState,
  type RoomSoundFontState,
} from '@muse-sync/shared';
import {
  Check,
  Crown,
  FileAudio,
  Headphones,
  Loader2,
  Lock,
  Music2,
  Unlock,
  UserX,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { MemberMixerState, SoundFontInfo } from '../audio/audioEngine.js';

interface MemberMixerProps {
  members: MemberState[];
  selfId: string;
  isRoomLocked: boolean;
  sfInfo?: SoundFontInfo;
  roomSoundFont?: RoomSoundFontState | null;
  activityLevels: Record<string, number>;
  mixerMap: Record<string, MemberMixerState>;
  onChangeMixer: (memberId: string, patch: Partial<MemberMixerState>) => void;
  onChangeMyRole: (role: MemberRole) => void;
  onKick: (memberId: string) => void;
  onTransferHost: (memberId: string) => void;
  onToggleLock: () => void;
}

interface MemberSoundFontDisplay {
  isLoading: boolean;
  name: string;
  source: MemberSoundFontSource | null;
  isSyncedWithHost: boolean;
  tooltip: string;
}

function resolveMemberSoundFontDisplay(
  member: MemberState,
  isSelf: boolean,
  sfInfo?: SoundFontInfo,
  roomSoundFont?: RoomSoundFontState | null
): MemberSoundFontDisplay {
  if (isSelf && sfInfo?.status === 'loading') {
    return {
      isLoading: true,
      name: sfInfo.name,
      source: null,
      isSyncedWithHost: false,
      tooltip: sfInfo.activePlaybackName
        ? `${sfInfo.name}（目前以「${sfInfo.activePlaybackName}」持續發聲）`
        : sfInfo.name,
    };
  }

  let soundfontId = member.soundfontId;
  let soundfontName = member.soundfontName;
  let source = member.soundfontSource;

  if (isSelf && !soundfontName && sfInfo) {
    if (
      sfInfo.status === 'sf2' &&
      (sfInfo.source === 'catalog' || sfInfo.source === 'server-local' || sfInfo.source === 'user-custom')
    ) {
      soundfontId = sfInfo.activeId;
      soundfontName = sfInfo.name;
      source = sfInfo.source;
    } else if (sfInfo.status === 'fallback') {
      soundfontId = null;
      soundfontName = sfInfo.name;
      source = 'fallback';
    }
  }

  const hostSyncableId =
    roomSoundFont?.soundfontId &&
    (roomSoundFont.source === 'catalog' || roomSoundFont.source === 'server-local')
      ? roomSoundFont.soundfontId
      : null;

  const isSyncedWithHost = Boolean(
    !member.isHost &&
      hostSyncableId &&
      soundfontId === hostSyncableId &&
      (source === 'catalog' || source === 'server-local')
  );

  if (!source || !soundfontName) {
    return {
      isLoading: false,
      name: '尚未啟動音訊',
      source: null,
      isSyncedWithHost: false,
      tooltip: '尚未啟動音訊引擎',
    };
  }

  const tooltip =
    source === 'user-custom'
      ? `音色：${soundfontName}（本機自訂）`
      : isSyncedWithHost
        ? `音色：${soundfontName}（已與房主音色同步）`
        : `音色：${soundfontName}`;

  return {
    isLoading: false,
    name: soundfontName,
    source,
    isSyncedWithHost,
    tooltip,
  };
}

export function MemberMixer(props: MemberMixerProps) {
  const {
    members,
    selfId,
    isRoomLocked,
    sfInfo,
    roomSoundFont,
    activityLevels,
    mixerMap,
    onChangeMixer,
    onChangeMyRole,
    onKick,
    onTransferHost,
    onToggleLock,
  } = props;

  const self = members.find((m) => m.id === selfId);
  const amHost = Boolean(self?.isHost);

  return (
    <div className="flex flex-col gap-2 overflow-y-auto p-3">
      {/* Role & Host quick bar */}
      <div className="flex items-center justify-between gap-2 border-b border-eorzea-border/60 pb-2">
        <div className="grid flex-1 grid-cols-2 rounded border border-eorzea-border bg-eorzea-bg/60 p-0.5 text-xs">
          <button
            type="button"
            onClick={() => onChangeMyRole('performer')}
            className={`flex items-center justify-center gap-1 rounded py-1 font-medium transition-colors duration-150 ${
              self?.role === 'performer'
                ? 'bg-eorzea-gold/25 text-eorzea-goldBright'
                : 'text-eorzea-muted hover:text-eorzea-ivory'
            }`}
          >
            <Music2 className="h-3.5 w-3.5" />
            演奏者
          </button>
          <button
            type="button"
            onClick={() => onChangeMyRole('listener')}
            className={`flex items-center justify-center gap-1 rounded py-1 font-medium transition-colors duration-150 ${
              self?.role === 'listener'
                ? 'bg-eorzea-gold/25 text-eorzea-goldBright'
                : 'text-eorzea-muted hover:text-eorzea-ivory'
            }`}
          >
            <Headphones className="h-3.5 w-3.5" />
            聽眾
          </button>
        </div>

        {amHost && (
          <button
            type="button"
            onClick={onToggleLock}
            title={isRoomLocked ? '解除鎖定房間' : '鎖定房間（禁止新成員加入）'}
            className={`flex items-center gap-1 rounded border px-2 py-1.5 text-xs font-medium transition-colors duration-150 ${
              isRoomLocked
                ? 'border-amber-400/60 bg-amber-500/15 text-amber-300'
                : 'border-eorzea-border bg-eorzea-bg/60 text-eorzea-muted hover:text-eorzea-ivory'
            }`}
          >
            {isRoomLocked ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}
          </button>
        )}
      </div>

      {/* Member mixer rows */}
      <div className="space-y-2">
        {members.map((member) => {
          const mixer = mixerMap[member.id] ?? { volume: 1, muted: false, solo: false };
          const inst = getInstrument(member.instrument);
          const level = activityLevels[member.id] ?? 0;
          const isSelf = member.id === selfId;
          const isReconnecting = member.connectionStatus === 'reconnecting';
          const sfDisplay = resolveMemberSoundFontDisplay(member, isSelf, sfInfo, roomSoundFont);

          return (
            <div
              key={member.id}
              className={`rounded border px-2.5 py-2 transition-opacity duration-150 ${
                isReconnecting
                  ? 'border-amber-500/40 bg-eorzea-bg/35 opacity-70'
                  : 'border-eorzea-border/60 bg-eorzea-bg/50'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-full"
                    style={{
                      backgroundColor: isReconnecting ? '#F59E0B' : member.color,
                      boxShadow: !isReconnecting && level > 0.06 ? `0 0 8px ${member.color}` : undefined,
                    }}
                  />
                  <div className="min-w-0">
                    <div className="flex items-center gap-1">
                      <span className="truncate text-xs font-semibold text-eorzea-ivory">
                        {member.nickname}
                        {isSelf ? ' (你)' : ''}
                      </span>
                      {member.isHost && (
                        <Crown className="h-3 w-3 shrink-0 text-eorzea-goldBright" aria-label="房主" />
                      )}
                    </div>
                    <p className="truncate text-[11px] text-eorzea-muted">
                      {member.role === 'listener' ? '聽眾席' : inst.nameZh}
                    </p>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  {isReconnecting ? (
                    <span
                      title="成員分頁休眠或連線暫時中斷，系統正保留席位等待重連"
                      className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-200"
                    >
                      <Loader2 className="h-2.5 w-2.5 animate-spin" aria-hidden="true" />
                      暫離／重連中
                    </span>
                  ) : (
                    <span className="tabular-nums text-[11px] text-eorzea-muted">{member.pingMs} ms</span>
                  )}
                  {amHost && !isSelf && (
                    <>
                      <button
                        type="button"
                        disabled={isReconnecting}
                        title={isReconnecting ? '該成員暫離重連中，無法移交房主' : '移交房主權限'}
                        onClick={() => onTransferHost(member.id)}
                        className="rounded p-1 text-eorzea-muted hover:bg-eorzea-elevated hover:text-eorzea-goldBright disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        <Crown className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        title="移出房間"
                        onClick={() => onKick(member.id)}
                        className="rounded p-1 text-eorzea-muted hover:bg-red-500/20 hover:text-red-300"
                      >
                        <UserX className="h-3.5 w-3.5" />
                      </button>
                    </>
                  )}
                </div>
              </div>

              {/* Member active SoundFont timbre row */}
              <div
                title={sfDisplay.tooltip}
                className="mt-1.5 flex items-center gap-1.5 border-t border-eorzea-border/40 pt-1.5 text-[11px] leading-tight"
              >
                {sfDisplay.isLoading ? (
                  <Loader2
                    className="h-3 w-3 shrink-0 animate-spin text-eorzea-aether"
                    aria-hidden="true"
                  />
                ) : (
                  <FileAudio
                    aria-hidden="true"
                    className={`h-3 w-3 shrink-0 ${
                      sfDisplay.source === 'catalog' || sfDisplay.source === 'server-local'
                        ? 'text-eorzea-gold'
                        : sfDisplay.source === 'user-custom'
                          ? 'text-eorzea-aether'
                          : sfDisplay.source === 'fallback'
                            ? 'text-amber-300/80'
                            : 'text-eorzea-muted/55'
                    }`}
                  />
                )}
                <span
                  className={`min-w-0 flex-1 truncate ${
                    sfDisplay.isLoading
                      ? 'text-eorzea-aether'
                      : sfDisplay.source === 'catalog' ||
                          sfDisplay.source === 'server-local' ||
                          sfDisplay.source === 'user-custom'
                        ? 'font-medium text-eorzea-ivory/85'
                        : sfDisplay.source === 'fallback'
                          ? 'text-amber-200/85'
                          : 'text-eorzea-muted/70'
                  }`}
                >
                  {sfDisplay.name}
                </span>
                {sfDisplay.source === 'user-custom' && (
                  <span className="shrink-0 text-[11px] text-eorzea-aether/80">本機自訂</span>
                )}
                {sfDisplay.isSyncedWithHost && (
                  <Check
                    className="h-3 w-3 shrink-0 text-emerald-400"
                    aria-label="已與房主音色同步"
                  />
                )}
              </div>

              {/* Independent mixer fader + Mute / Solo */}
              {member.role === 'performer' && (
                <div className="mt-2 flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => onChangeMixer(member.id, { muted: !mixer.muted })}
                    title="靜音"
                    className={`rounded px-1.5 py-0.5 text-[11px] font-semibold transition-colors duration-150 ${
                      mixer.muted
                        ? 'bg-red-500/25 text-red-300 ring-1 ring-red-400/50'
                        : 'bg-eorzea-elevated text-eorzea-muted hover:text-eorzea-ivory'
                    }`}
                  >
                    {mixer.muted ? <VolumeX className="h-3 w-3" /> : <Volume2 className="h-3 w-3" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => onChangeMixer(member.id, { solo: !mixer.solo })}
                    title="獨奏監聽 (Solo)"
                    className={`rounded px-1.5 py-0.5 text-[11px] font-bold transition-colors duration-150 ${
                      mixer.solo
                        ? 'bg-eorzea-gold text-eorzea-bg'
                        : 'bg-eorzea-elevated text-eorzea-muted hover:text-eorzea-ivory'
                    }`}
                  >
                    S
                  </button>
                  <input
                    type="range"
                    aria-label={`${member.nickname} 音量`}
                    min={0}
                    max={125}
                    value={Math.round(mixer.volume * 100)}
                    onChange={(e) => onChangeMixer(member.id, { volume: Number(e.target.value) / 100 })}
                    className="h-1 flex-1"
                  />
                  <span className="w-8 text-right tabular-nums text-[11px] text-eorzea-muted">
                    {Math.round(mixer.volume * 100)}%
                  </span>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
