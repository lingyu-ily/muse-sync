import type { ChatMessage } from '@muse-sync/shared';

export type ChatSoundPresetId =
  | 'aether_chime'
  | 'harp_pluck'
  | 'soft_pop'
  | 'wood_tap'
  | 'silver_bell'
  | 'tell_beep';

export interface ChatSoundPreset {
  id: ChatSoundPresetId;
  nameZh: string;
  description: string;
}

export interface ChatSoundConfig {
  enabled: boolean;
  preset: ChatSoundPresetId;
  volume: number; // 0.0 to 1.0
  includeCallouts: boolean;
}

export const CHAT_SOUND_PREF_KEY = 'muse-sync-chat-sound-v1';

export const CHAT_SOUND_PRESETS: readonly ChatSoundPreset[] = [
  {
    id: 'aether_chime',
    nameZh: '以太晶鈴',
    description: '輕柔上行雙音晶鈴，溫和不刺耳（預設）',
  },
  {
    id: 'harp_pluck',
    nameZh: '豎琴輕撥',
    description: '溫暖五度撥弦琶音，自然柔和',
  },
  {
    id: 'soft_pop',
    nameZh: '柔和氣泡',
    description: '現代通訊風格輕快氣泡音，低干擾',
  },
  {
    id: 'wood_tap',
    nameZh: '木魚輕叩',
    description: '溫潤木塊雙叩，合奏演奏時不易撞調',
  },
  {
    id: 'silver_bell',
    nameZh: '清脆銀鈴',
    description: '清亮單聲銀鈴與泛音尾韻，辨識度高',
  },
  {
    id: 'tell_beep',
    nameZh: '雙音密語',
    description: '經典 RPG 密語雙音，合奏中依然清晰',
  },
] as const;

export const DEFAULT_CHAT_SOUND_CONFIG: ChatSoundConfig = {
  enabled: true,
  preset: 'aether_chime',
  volume: 0.6,
  includeCallouts: true,
};

const VALID_PRESET_IDS = new Set<string>(CHAT_SOUND_PRESETS.map((p) => p.id));

export function isValidChatSoundPreset(value: unknown): value is ChatSoundPresetId {
  return typeof value === 'string' && VALID_PRESET_IDS.has(value);
}

export function getChatSoundPreset(id: ChatSoundPresetId): ChatSoundPreset {
  return CHAT_SOUND_PRESETS.find((p) => p.id === id) ?? CHAT_SOUND_PRESETS[0];
}

export function normalizeChatSoundConfig(raw: unknown): ChatSoundConfig {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_CHAT_SOUND_CONFIG };
  }
  const obj = raw as Record<string, unknown>;
  const enabled = typeof obj.enabled === 'boolean' ? obj.enabled : DEFAULT_CHAT_SOUND_CONFIG.enabled;
  const preset = isValidChatSoundPreset(obj.preset) ? obj.preset : DEFAULT_CHAT_SOUND_CONFIG.preset;
  const volumeRaw = typeof obj.volume === 'number' && Number.isFinite(obj.volume) ? obj.volume : DEFAULT_CHAT_SOUND_CONFIG.volume;
  const volume = Math.round(Math.max(0, Math.min(1, volumeRaw)) * 100) / 100;
  const includeCallouts =
    typeof obj.includeCallouts === 'boolean'
      ? obj.includeCallouts
      : DEFAULT_CHAT_SOUND_CONFIG.includeCallouts;

  return { enabled, preset, volume, includeCallouts };
}

export function loadChatSoundConfig(): ChatSoundConfig {
  try {
    const raw = localStorage.getItem(CHAT_SOUND_PREF_KEY);
    if (!raw) return { ...DEFAULT_CHAT_SOUND_CONFIG };
    return normalizeChatSoundConfig(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_CHAT_SOUND_CONFIG };
  }
}

export function saveChatSoundConfig(config: ChatSoundConfig): void {
  try {
    localStorage.setItem(CHAT_SOUND_PREF_KEY, JSON.stringify(normalizeChatSoundConfig(config)));
  } catch {
    // ignore storage errors
  }
}

/**
 * Determines whether an incoming live chat message should trigger a notification chime.
 * Excludes system notices, self-sent messages, disabled/zero-volume configs,
 * and optional ensemble callouts.
 */
export function shouldPlayChatSound(
  message: ChatMessage,
  selfId: string,
  config: ChatSoundConfig
): boolean {
  if (!config.enabled || config.volume <= 0.001) return false;
  if (message.kind === 'system') return false;
  if (message.kind === 'callout' && !config.includeCallouts) return false;
  if (message.senderId && selfId && message.senderId === selfId) return false;
  return true;
}

interface ToneOptions {
  type: OscillatorType;
  freqStart: number;
  freqEnd?: number;
  freqRampSec?: number;
  startOffset: number;
  attackSec?: number;
  durationSec: number;
  gain: number;
  filter?: {
    type: BiquadFilterType;
    frequency: number;
    q?: number;
  };
}

function scheduleTone(ctx: AudioContext, dest: AudioNode, baseTime: number, opts: ToneOptions): void {
  const start = baseTime + opts.startOffset;
  const attack = Math.max(0.002, opts.attackSec ?? 0.005);
  const end = start + Math.max(attack + 0.01, opts.durationSec);
  const peak = Math.max(0.0005, opts.gain);

  const osc = ctx.createOscillator();
  const env = ctx.createGain();

  osc.type = opts.type;
  osc.frequency.setValueAtTime(opts.freqStart, start);
  if (opts.freqEnd !== undefined && opts.freqEnd > 0) {
    const rampEnd = start + (opts.freqRampSec ?? opts.durationSec);
    osc.frequency.exponentialRampToValueAtTime(opts.freqEnd, rampEnd);
  }

  env.gain.setValueAtTime(0.0001, start);
  env.gain.linearRampToValueAtTime(peak, start + attack);
  env.gain.exponentialRampToValueAtTime(0.0001, end);

  if (opts.filter) {
    const filter = ctx.createBiquadFilter();
    filter.type = opts.filter.type;
    filter.frequency.setValueAtTime(opts.filter.frequency, start);
    if (opts.filter.q !== undefined) {
      filter.Q.setValueAtTime(opts.filter.q, start);
    }
    osc.connect(filter);
    filter.connect(env);
  } else {
    osc.connect(env);
  }

  env.connect(dest);
  osc.start(start);
  osc.stop(end + 0.02);
}

/**
 * Synthesizes a chat notification chime directly onto the provided AudioContext's destination
 * (bypassing masterGain & EnsembleRecorder so chimes are never recorded into ensemble takes).
 */
export function synthesizeChatSound(
  ctx: AudioContext,
  preset: ChatSoundPresetId,
  volume: number
): void {
  const clampedVol = Math.max(0, Math.min(1, Number.isFinite(volume) ? volume : 0));
  if (clampedVol <= 0.001) return;

  // Perceptual loudness curve so the 0-100% slider feels natural without clipping at max
  const masterLevel = Math.pow(clampedVol, 1.4) * 0.42;
  const bus = ctx.createGain();
  bus.gain.setValueAtTime(masterLevel, ctx.currentTime);
  bus.connect(ctx.destination);

  const now = ctx.currentTime + 0.004;

  switch (preset) {
    case 'aether_chime': {
      // Gentle ascending E5 -> B5 crystal bell with subtle upper shimmer
      scheduleTone(ctx, bus, now, {
        type: 'sine',
        freqStart: 659.25,
        startOffset: 0,
        attackSec: 0.006,
        durationSec: 0.28,
        gain: 0.65,
      });
      scheduleTone(ctx, bus, now, {
        type: 'sine',
        freqStart: 1318.5,
        startOffset: 0,
        attackSec: 0.006,
        durationSec: 0.18,
        gain: 0.16,
      });
      scheduleTone(ctx, bus, now, {
        type: 'sine',
        freqStart: 987.77,
        startOffset: 0.085,
        attackSec: 0.006,
        durationSec: 0.38,
        gain: 0.72,
      });
      scheduleTone(ctx, bus, now, {
        type: 'sine',
        freqStart: 2963.3,
        startOffset: 0.085,
        attackSec: 0.008,
        durationSec: 0.22,
        gain: 0.09,
      });
      break;
    }

    case 'harp_pluck': {
      // Warm plucked C5 -> G5 fifth arpeggio
      scheduleTone(ctx, bus, now, {
        type: 'triangle',
        freqStart: 523.25,
        startOffset: 0,
        attackSec: 0.004,
        durationSec: 0.34,
        gain: 0.68,
        filter: { type: 'lowpass', frequency: 2400, q: 0.8 },
      });
      scheduleTone(ctx, bus, now, {
        type: 'triangle',
        freqStart: 783.99,
        startOffset: 0.072,
        attackSec: 0.004,
        durationSec: 0.42,
        gain: 0.62,
        filter: { type: 'lowpass', frequency: 2800, q: 0.8 },
      });
      scheduleTone(ctx, bus, now, {
        type: 'sine',
        freqStart: 783.99,
        startOffset: 0.072,
        attackSec: 0.005,
        durationSec: 0.36,
        gain: 0.28,
      });
      break;
    }

    case 'soft_pop': {
      // Smooth pitch-swept chat bubble pop
      scheduleTone(ctx, bus, now, {
        type: 'sine',
        freqStart: 380,
        freqEnd: 740,
        freqRampSec: 0.07,
        startOffset: 0,
        attackSec: 0.005,
        durationSec: 0.115,
        gain: 0.88,
      });
      scheduleTone(ctx, bus, now, {
        type: 'sine',
        freqStart: 740,
        freqEnd: 880,
        freqRampSec: 0.06,
        startOffset: 0.045,
        attackSec: 0.004,
        durationSec: 0.095,
        gain: 0.26,
      });
      break;
    }

    case 'wood_tap': {
      // Warm pitch-neutral wooden double tap (bandpass filtered)
      scheduleTone(ctx, bus, now, {
        type: 'triangle',
        freqStart: 820,
        freqEnd: 740,
        freqRampSec: 0.04,
        startOffset: 0,
        attackSec: 0.003,
        durationSec: 0.06,
        gain: 1.0,
        filter: { type: 'bandpass', frequency: 820, q: 3.5 },
      });
      scheduleTone(ctx, bus, now, {
        type: 'sine',
        freqStart: 820,
        startOffset: 0,
        attackSec: 0.003,
        durationSec: 0.048,
        gain: 0.35,
      });
      scheduleTone(ctx, bus, now, {
        type: 'triangle',
        freqStart: 1080,
        freqEnd: 990,
        freqRampSec: 0.045,
        startOffset: 0.078,
        attackSec: 0.003,
        durationSec: 0.07,
        gain: 0.92,
        filter: { type: 'bandpass', frequency: 1080, q: 3.5 },
      });
      scheduleTone(ctx, bus, now, {
        type: 'sine',
        freqStart: 1080,
        startOffset: 0.078,
        attackSec: 0.003,
        durationSec: 0.055,
        gain: 0.32,
      });
      break;
    }

    case 'silver_bell': {
      // Crisp single silver bell ping with bell-like overtone partials
      scheduleTone(ctx, bus, now, {
        type: 'sine',
        freqStart: 880,
        startOffset: 0,
        attackSec: 0.003,
        durationSec: 0.5,
        gain: 0.65,
      });
      scheduleTone(ctx, bus, now, {
        type: 'sine',
        freqStart: 1760,
        startOffset: 0,
        attackSec: 0.003,
        durationSec: 0.3,
        gain: 0.25,
      });
      scheduleTone(ctx, bus, now, {
        type: 'sine',
        freqStart: 2425.28, // ~2.756x metallic bell partial
        startOffset: 0,
        attackSec: 0.003,
        durationSec: 0.17,
        gain: 0.14,
      });
      break;
    }

    case 'tell_beep': {
      // Snappy RPG whisper/tell double tone (G5 -> C6)
      scheduleTone(ctx, bus, now, {
        type: 'sine',
        freqStart: 783.99,
        startOffset: 0,
        attackSec: 0.004,
        durationSec: 0.095,
        gain: 0.62,
      });
      scheduleTone(ctx, bus, now, {
        type: 'triangle',
        freqStart: 783.99,
        startOffset: 0,
        attackSec: 0.004,
        durationSec: 0.085,
        gain: 0.22,
        filter: { type: 'lowpass', frequency: 2400 },
      });
      scheduleTone(ctx, bus, now, {
        type: 'sine',
        freqStart: 1046.5,
        startOffset: 0.105,
        attackSec: 0.004,
        durationSec: 0.17,
        gain: 0.72,
      });
      scheduleTone(ctx, bus, now, {
        type: 'triangle',
        freqStart: 1046.5,
        startOffset: 0.105,
        attackSec: 0.004,
        durationSec: 0.14,
        gain: 0.22,
        filter: { type: 'lowpass', frequency: 3000 },
      });
      break;
    }
  }
}
