import type { CSSProperties } from 'react';
import {
  MAX_SUSTAIN_RELEASE_LEVEL,
  MIN_SUSTAIN_RELEASE_LEVEL,
  SUSTAIN_RELEASE_OPTIONS,
  formatSustainReleaseStatus,
  getMatchingSustainPreset,
  type SustainReleaseLevel,
  type VelocityConfig,
  type VelocityCurve,
} from '@muse-sync/shared';
import { Keyboard, OctagonX, Piano, Sliders, SlidersHorizontal } from 'lucide-react';
import {
  formatKeyCodeLabel,
  getEffectiveAccidentalModifiers,
  type KeybindingConfig,
  type KeyboardLayoutMode,
} from '../input/keyboardMap.js';
import type { MidiDeviceInfo } from '../input/midiManager.js';

interface InputControlsProps {
  midiSupported: boolean;
  midiGranted: boolean;
  midiDevices: MidiDeviceInfo[];
  selectedMidiDevice: string;
  midiChannelFilter: number;
  lastMidiVelocity: number | null;
  velocityConfig: VelocityConfig;
  ffxivRangeMode: boolean;
  keybindings: KeybindingConfig;
  baseOctave: number;
  transpose: number;
  sustainRelease: SustainReleaseLevel;
  sustainActive: boolean;
  onSelectMidiDevice: (id: string) => void;
  onSelectMidiChannel: (ch: number) => void;
  onChangeVelocity: (patch: Partial<VelocityConfig>) => void;
  onToggleFfxivRange: (enabled: boolean) => void;
  onChangeSustainRelease: (level: SustainReleaseLevel) => void;
  onChangeKeyboardLayout: (mode: KeyboardLayoutMode) => void;
  onOpenKeybindingModal: () => void;
  onChangeOctave: (oct: number) => void;
  onChangeTranspose: (semi: number) => void;
  onPanic: () => void;
}

export function InputControls(props: InputControlsProps) {
  const {
    midiSupported,
    midiGranted,
    midiDevices,
    selectedMidiDevice,
    midiChannelFilter,
    lastMidiVelocity,
    velocityConfig,
    ffxivRangeMode,
    keybindings,
    baseOctave,
    transpose,
    sustainRelease,
    sustainActive,
    onSelectMidiDevice,
    onSelectMidiChannel,
    onChangeVelocity,
    onToggleFfxivRange,
    onChangeSustainRelease,
    onChangeKeyboardLayout,
    onOpenKeybindingModal,
    onChangeOctave,
    onChangeTranspose,
    onPanic,
  } = props;

  const keyboardLayout = keybindings.layout;
  const sustainKeyLabel = keybindings.actions.sustain
    ? formatKeyCodeLabel(keybindings.actions.sustain)
    : '未綁定';
  const octaveDownLabel = formatKeyCodeLabel(keybindings.actions.octaveDown);
  const octaveUpLabel = formatKeyCodeLabel(keybindings.actions.octaveUp);
  const transposeDownLabel = formatKeyCodeLabel(keybindings.actions.transposeDown);
  const transposeUpLabel = formatKeyCodeLabel(keybindings.actions.transposeUp);
  const effMods = getEffectiveAccidentalModifiers(keybindings);

  return (
    <section className="flex flex-col gap-3 overflow-y-auto p-3 text-xs">
      {/* MIDI Device */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="flex items-center gap-1.5 font-semibold text-eorzea-ivory">
            <Piano className="h-3.5 w-3.5 text-eorzea-gold" />
            MIDI 裝置輸入
          </h3>
          <span className="tabular-nums text-[11px] text-eorzea-muted">
            {!midiSupported
              ? '瀏覽器不支援 Web MIDI'
              : !midiGranted
                ? '尚未授權'
                : `${midiDevices.length} 台裝置`}
          </span>
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          <select
            aria-label="MIDI 輸入裝置"
            value={selectedMidiDevice}
            onChange={(e) => onSelectMidiDevice(e.target.value)}
            disabled={!midiSupported || !midiGranted}
            className="col-span-2 rounded border border-eorzea-border bg-eorzea-bg px-2 py-1.5 text-xs text-eorzea-ivory focus:border-eorzea-gold focus:outline-none disabled:opacity-50"
          >
            <option value="all">全部 MIDI 裝置</option>
            {midiDevices.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>

          <select
            aria-label="MIDI 頻道過濾"
            value={midiChannelFilter}
            onChange={(e) => onSelectMidiChannel(Number(e.target.value))}
            disabled={!midiSupported || !midiGranted}
            className="rounded border border-eorzea-border bg-eorzea-bg px-1.5 py-1.5 text-xs text-eorzea-ivory focus:border-eorzea-gold focus:outline-none disabled:opacity-50"
          >
            <option value={0}>全頻道</option>
            {Array.from({ length: 16 }, (_, i) => i + 1).map((ch) => (
              <option key={ch} value={ch}>
                Ch {ch}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Toggleable Velocity Sensitivity */}
      <div className="space-y-2 border-t border-eorzea-border/60 pt-2.5">
        <div className="flex items-center justify-between">
          <label htmlFor="velocity-toggle" className="flex cursor-pointer items-center gap-1.5 font-semibold text-eorzea-ivory">
            <Sliders className="h-3.5 w-3.5 text-eorzea-gold" />
            力度感應支援
          </label>
          <button
            id="velocity-toggle"
            type="button"
            role="switch"
            aria-checked={velocityConfig.enabled}
            onClick={() => onChangeVelocity({ enabled: !velocityConfig.enabled })}
            className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors duration-150 ${
              velocityConfig.enabled ? 'bg-eorzea-gold' : 'bg-eorzea-border'
            }`}
          >
            <span
              className={`inline-block h-3.5 w-3.5 transform rounded-full bg-eorzea-bg transition-transform duration-150 ${
                velocityConfig.enabled ? 'translate-x-4' : 'translate-x-1'
              }`}
            />
          </button>
        </div>

        {velocityConfig.enabled ? (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px] text-eorzea-muted">
              <span>力度曲線</span>
              <span className="tabular-nums text-eorzea-aether">
                {lastMidiVelocity !== null ? `最近輸入: ${lastMidiVelocity}` : '動態感應中'}
              </span>
            </div>
            <div className="grid grid-cols-3 rounded border border-eorzea-border bg-eorzea-bg/60 p-0.5">
              {(['soft', 'linear', 'hard'] as VelocityCurve[]).map((curve) => (
                <button
                  key={curve}
                  type="button"
                  onClick={() => onChangeVelocity({ curve })}
                  className={`rounded py-1 text-[11px] font-medium transition-colors duration-150 ${
                    velocityConfig.curve === curve
                      ? 'bg-eorzea-gold/25 text-eorzea-goldBright'
                      : 'text-eorzea-muted hover:text-eorzea-ivory'
                  }`}
                >
                  {curve === 'soft' ? '輕柔' : curve === 'linear' ? '線性' : '沉穩'}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px] text-eorzea-muted">
              <span>固定力度輸出（關閉動態力度）</span>
              <span className="tabular-nums font-medium text-eorzea-goldBright">{velocityConfig.fixedVelocity}</span>
            </div>
            <input
              type="range"
              min={1}
              max={127}
              value={velocityConfig.fixedVelocity}
              onChange={(e) => onChangeVelocity({ fixedVelocity: Number(e.target.value) })}
              className="w-full"
            />
          </div>
        )}
      </div>

      {/* FFXIV 3-Octave Range & Sustain */}
      <div className="space-y-2 border-t border-eorzea-border/60 pt-2.5">
        <div className="flex items-center justify-between">
          <label htmlFor="ffxiv-range-toggle" className="cursor-pointer font-medium text-eorzea-ivory">
            FFXIV 原版 3 八度限制 (C3–C6)
          </label>
          <button
            id="ffxiv-range-toggle"
            type="button"
            role="switch"
            aria-checked={ffxivRangeMode}
            onClick={() => onToggleFfxivRange(!ffxivRangeMode)}
            className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors duration-150 ${
              ffxivRangeMode ? 'bg-eorzea-gold' : 'bg-eorzea-border'
            }`}
          >
            <span
              className={`inline-block h-3.5 w-3.5 transform rounded-full bg-eorzea-bg transition-transform duration-150 ${
                ffxivRangeMode ? 'translate-x-4' : 'translate-x-1'
              }`}
            />
          </button>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between text-[11px] text-eorzea-muted">
            <label htmlFor="sustain-release-slider" className="cursor-pointer">
              延音設定 (Release)
            </label>
            <span className="tabular-nums font-medium text-eorzea-goldBright">
              {formatSustainReleaseStatus(sustainRelease)}
            </span>
          </div>

          <div
            role="radiogroup"
            aria-label="延音預設檔位"
            className="grid grid-cols-3 rounded border border-eorzea-border bg-eorzea-bg/60 p-0.5"
          >
            {SUSTAIN_RELEASE_OPTIONS.map((option) => {
              const isSelected = getMatchingSustainPreset(sustainRelease) === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  role="radio"
                  aria-checked={isSelected}
                  onClick={() => onChangeSustainRelease(option.level)}
                  className={`rounded py-1 text-[11px] font-medium transition-colors duration-150 ${
                    isSelected
                      ? 'bg-eorzea-gold/25 text-eorzea-goldBright'
                      : 'text-eorzea-muted hover:text-eorzea-ivory'
                  }`}
                >
                  {option.labelZh}
                </button>
              );
            })}
          </div>

          <div className="space-y-0.5 pt-0.5">
            <div className="relative flex items-center">
              <input
                id="sustain-release-slider"
                type="range"
                min={MIN_SUSTAIN_RELEASE_LEVEL}
                max={MAX_SUSTAIN_RELEASE_LEVEL}
                step={1}
                value={sustainRelease}
                aria-label="延音長度微調"
                aria-valuetext={formatSustainReleaseStatus(sustainRelease)}
                onChange={(e) => onChangeSustainRelease(Number(e.target.value))}
                style={{ '--slider-pct': `${sustainRelease}%` } as CSSProperties}
                className="sustain-slider"
              />
            </div>

            <div className="relative h-3.5 text-[10px] text-eorzea-muted/80 tabular-nums">
              <span className="absolute left-0 top-0">0%</span>
              {SUSTAIN_RELEASE_OPTIONS.map((opt) => {
                const isMatched = sustainRelease === opt.level;
                return (
                  <span
                    key={opt.id}
                    aria-hidden="true"
                    style={{ left: `calc(7px + (100% - 14px) * ${opt.level / 100})` }}
                    className={`pointer-events-none absolute top-0.5 h-1.5 w-px -translate-x-1/2 transition-colors duration-150 ${
                      isMatched ? 'bg-eorzea-goldBright' : 'bg-eorzea-goldDim/70'
                    }`}
                  />
                );
              })}
              <span className="absolute right-0 top-0">100%</span>
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between text-[11px] text-eorzea-muted">
          <span>延音踏板 (CC64 / {sustainKeyLabel})</span>
          <span className={sustainActive ? 'font-semibold text-eorzea-aether' : ''}>
            {sustainActive ? '踩下中' : '釋放'}
          </span>
        </div>
      </div>

      {/* Computer Keyboard Layout */}
      <div className="space-y-2 border-t border-eorzea-border/60 pt-2.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 font-semibold text-eorzea-ivory">
            <Keyboard className="h-3.5 w-3.5 text-eorzea-gold" />
            電腦鍵盤演奏
          </h3>
          <button
            type="button"
            onClick={onOpenKeybindingModal}
            className="flex items-center gap-1 rounded border border-eorzea-gold/50 bg-eorzea-gold/10 px-2 py-0.5 text-[11px] font-medium text-eorzea-goldBright transition-colors duration-150 hover:bg-eorzea-gold/20"
          >
            <SlidersHorizontal className="h-3 w-3" />
            按鍵設定
          </button>
        </div>

        <div className="grid grid-cols-4 rounded border border-eorzea-border bg-eorzea-bg/60 p-0.5">
          {(
            [
              ['piano', '鋼琴'],
              ['ffxiv', 'FFXIV'],
              ['custom', '自訂'],
              ['off', '關閉'],
            ] as const
          ).map(([mode, label]) => (
            <button
              key={mode}
              type="button"
              onClick={() => onChangeKeyboardLayout(mode)}
              className={`rounded py-1 text-[11px] font-medium transition-colors duration-150 ${
                keyboardLayout === mode
                  ? 'bg-eorzea-gold/25 text-eorzea-goldBright'
                  : 'text-eorzea-muted hover:text-eorzea-ivory'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div className="flex items-center justify-between rounded border border-eorzea-border/70 bg-eorzea-bg/50 px-2 py-1">
            <span className="text-[11px] text-eorzea-muted">八度</span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => onChangeOctave(Math.max(1, baseOctave - 1))}
                className="h-5 w-5 rounded bg-eorzea-elevated text-eorzea-ivory hover:bg-eorzea-border"
              >
                -
              </button>
              <span className="w-5 text-center tabular-nums font-medium text-eorzea-ivory">C{baseOctave}</span>
              <button
                type="button"
                onClick={() => onChangeOctave(Math.min(6, baseOctave + 1))}
                className="h-5 w-5 rounded bg-eorzea-elevated text-eorzea-ivory hover:bg-eorzea-border"
              >
                +
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between rounded border border-eorzea-border/70 bg-eorzea-bg/50 px-2 py-1">
            <span className="text-[11px] text-eorzea-muted">移調</span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => onChangeTranspose(Math.max(-12, transpose - 1))}
                className="h-5 w-5 rounded bg-eorzea-elevated text-eorzea-ivory hover:bg-eorzea-border"
              >
                -
              </button>
              <span className="w-6 text-center tabular-nums font-medium text-eorzea-ivory">
                {transpose > 0 ? `+${transpose}` : transpose}
              </span>
              <button
                type="button"
                onClick={() => onChangeTranspose(Math.min(12, transpose + 1))}
                className="h-5 w-5 rounded bg-eorzea-elevated text-eorzea-ivory hover:bg-eorzea-border"
              >
                +
              </button>
            </div>
          </div>
        </div>

        {keyboardLayout !== 'off' && (
          <p className="text-[11px] leading-relaxed text-eorzea-muted tabular-nums">
            {keyboardLayout === 'piano'
              ? `下排 Z–M / 上排 Q–P 演奏；八度 ${octaveDownLabel} / ${octaveUpLabel}，移調 ${transposeDownLabel} / ${transposeUpLabel}，延音 ${sustainKeyLabel}。`
              : keyboardLayout === 'ffxiv'
                ? `Z–M 低音 / A–K 中音 / Q–I 高音，按住 Shift 升半音、Alt 降半音；延音 ${sustainKeyLabel}。`
                : `自訂鍵位（八度 ${octaveDownLabel} / ${octaveUpLabel}，移調 ${transposeDownLabel} / ${transposeUpLabel}，延音 ${sustainKeyLabel}${
                    effMods.sharp !== 'none' || effMods.flat !== 'none'
                      ? `，修飾鍵 ${effMods.sharp !== 'none' ? `升 ${effMods.sharp}` : ''}${
                          effMods.sharp !== 'none' && effMods.flat !== 'none' ? ' / ' : ''
                        }${effMods.flat !== 'none' ? `降 ${effMods.flat}` : ''}`
                      : ''
                  }）。`}
          </p>
        )}
      </div>

      {/* Emergency All Notes Off */}
      <button
        type="button"
        onClick={onPanic}
        className="mt-1 flex items-center justify-center gap-1.5 rounded border border-red-500/40 bg-red-500/10 py-1.5 text-xs font-medium text-red-300 transition-colors duration-150 hover:bg-red-500/20"
      >
        <OctagonX className="h-3.5 w-3.5" />
        緊急全部止音 (Panic)
      </button>
    </section>
  );
}
