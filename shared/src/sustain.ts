import { getInstrument, type FfxivInstrumentId } from './instruments.js';

export type SustainReleasePreset = 'short' | 'medium' | 'long';

/** Continuous sustain release level from 0 (crisp/dry) to 100 (lush/long). */
export type SustainReleaseLevel = number;

/** Accepted input when migrating legacy presets or setting continuous levels. */
export type SustainReleaseInput = SustainReleaseLevel | SustainReleasePreset;

export type SustainBehaviorProfile = 'decaying' | 'harp' | 'sustained' | 'percussion';

export interface SustainReleaseOption {
  id: SustainReleasePreset;
  labelZh: string;
  descriptionZh: string;
  level: SustainReleaseLevel;
}

export interface SustainReleaseParams {
  profile: SustainBehaviorProfile;
  /** MIDI CC72 (Release Time, 0-127) calibrated for SpessaSynth DECAY_RELEASE_TIME_CURVE */
  cc72Value: number;
  /** Extra post-noteOff hold tail in ms for naturally decaying instruments (0 for sustained/drums) */
  holdDelayMs: number;
  /** Release duration multiplier for Web Audio FallbackSynth */
  fallbackMultiplier: number;
}

export const MIN_SUSTAIN_RELEASE_LEVEL = 0;
export const MAX_SUSTAIN_RELEASE_LEVEL = 100;
export const DEFAULT_SUSTAIN_RELEASE_PRESET: SustainReleasePreset = 'medium';
export const DEFAULT_SUSTAIN_RELEASE_LEVEL: SustainReleaseLevel = 55;

export const SUSTAIN_RELEASE_OPTIONS: readonly SustainReleaseOption[] = [
  {
    id: 'short',
    labelZh: '短',
    descriptionZh: '短（乾脆）',
    level: 20,
  },
  {
    id: 'medium',
    labelZh: '中',
    descriptionZh: '中（標準）',
    level: 55,
  },
  {
    id: 'long',
    labelZh: '長',
    descriptionZh: '長（悠長）',
    level: 85,
  },
] as const;

const OPTION_MAP: ReadonlyMap<SustainReleasePreset, SustainReleaseOption> = new Map(
  SUSTAIN_RELEASE_OPTIONS.map((opt) => [opt.id, opt])
);

const LEVEL_TO_PRESET_MAP: ReadonlyMap<number, SustainReleasePreset> = new Map(
  SUSTAIN_RELEASE_OPTIONS.map((opt) => [opt.level, opt.id])
);

const DECAYING_INSTRUMENTS: ReadonlySet<FfxivInstrumentId> = new Set([
  'piano',
  'lute',
  'fiddle',
  'timpani',
]);

export function isValidSustainReleasePreset(value: unknown): value is SustainReleasePreset {
  return value === 'short' || value === 'medium' || value === 'long';
}

export function isValidSustainRelease(value: unknown): value is SustainReleaseInput {
  if (isValidSustainReleasePreset(value)) return true;
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= MIN_SUSTAIN_RELEASE_LEVEL &&
    value <= MAX_SUSTAIN_RELEASE_LEVEL
  );
}

export function clampSustainReleaseLevel(level: number): SustainReleaseLevel {
  if (!Number.isFinite(level)) return DEFAULT_SUSTAIN_RELEASE_LEVEL;
  return Math.max(
    MIN_SUSTAIN_RELEASE_LEVEL,
    Math.min(MAX_SUSTAIN_RELEASE_LEVEL, Math.round(level))
  );
}

export function normalizeSustainRelease(value: unknown): SustainReleaseLevel {
  if (isValidSustainReleasePreset(value)) {
    return OPTION_MAP.get(value)?.level ?? DEFAULT_SUSTAIN_RELEASE_LEVEL;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return clampSustainReleaseLevel(value);
  }
  return DEFAULT_SUSTAIN_RELEASE_LEVEL;
}

/** Legacy alias preserved for callers referencing preset normalization. */
export function normalizeSustainReleasePreset(value: unknown): SustainReleasePreset {
  return isValidSustainReleasePreset(value) ? value : DEFAULT_SUSTAIN_RELEASE_PRESET;
}

export function getSustainReleaseOption(preset: SustainReleasePreset): SustainReleaseOption {
  return OPTION_MAP.get(preset) ?? SUSTAIN_RELEASE_OPTIONS[1];
}

export function getMatchingSustainPreset(level: SustainReleaseLevel): SustainReleasePreset | null {
  return LEVEL_TO_PRESET_MAP.get(clampSustainReleaseLevel(level)) ?? null;
}

export function formatSustainReleaseStatus(level: SustainReleaseLevel): string {
  const clamped = clampSustainReleaseLevel(level);
  const matched = LEVEL_TO_PRESET_MAP.get(clamped);
  if (matched) {
    const opt = getSustainReleaseOption(matched);
    return `${opt.labelZh} · ${clamped}%`;
  }
  if (clamped <= 10) return `極短 · ${clamped}%`;
  if (clamped < 40) return `偏短 · ${clamped}%`;
  if (clamped < 70) return `適中 · ${clamped}%`;
  if (clamped < 95) return `偏長 · ${clamped}%`;
  return `極長 · ${clamped}%`;
}

export function getInstrumentSustainProfile(instrumentId: FfxivInstrumentId): SustainBehaviorProfile {
  const inst = getInstrument(instrumentId);
  if (inst.isDrum) return 'percussion';
  if (inst.id === 'harp') return 'harp';
  if (DECAYING_INSTRUMENTS.has(inst.id)) return 'decaying';
  return 'sustained';
}

type CurveAnchor = readonly [level: number, value: number];

function interpolateCurve(level: number, anchors: readonly CurveAnchor[]): number {
  const clamped = Math.max(0, Math.min(100, level));
  if (clamped <= anchors[0][0]) return anchors[0][1];
  for (let i = 0; i < anchors.length - 1; i++) {
    const [x0, y0] = anchors[i];
    const [x1, y1] = anchors[i + 1];
    if (clamped <= x1) {
      const t = (clamped - x0) / (x1 - x0);
      return y0 + t * (y1 - y0);
    }
  }
  return anchors[anchors.length - 1][1];
}

// Piece-wise curves aligned to SpessaSynth's DECAY_RELEASE_TIME_CURVE responsive zones:
// - Below neutral (64): 32..64 scales smoothly from 0.06x to 1.0x
// - Above neutral (64): 64..110 is nearly flat (~1.0x..1.07x), while 112..127 rises smoothly 1.1x..7.69x
const DECAYING_CC72_CURVE: readonly CurveAnchor[] = [
  [0, 44],
  [20, 64],
  [35, 118],
  [55, 124],
  [85, 126],
  [100, 127],
];

const DECAYING_HOLD_MS_CURVE: readonly CurveAnchor[] = [
  [0, 0],
  [20, 120],
  [55, 680],
  [85, 1700],
  [100, 2350],
];

const DECAYING_FALLBACK_CURVE: readonly CurveAnchor[] = [
  [0, 0.25],
  [20, 0.65],
  [55, 1.7],
  [85, 2.8],
  [100, 3.8],
];

// Harp presets in common GM SoundFonts already carry 5-10s native release; keep upper range controlled.
const HARP_CC72_CURVE: readonly CurveAnchor[] = [
  [0, 36],
  [20, 50],
  [55, 64],
  [85, 120],
  [100, 123],
];

const HARP_HOLD_MS_CURVE: readonly CurveAnchor[] = [
  [0, 0],
  [55, 0],
  [85, 260],
  [100, 500],
];

const HARP_FALLBACK_CURVE: readonly CurveAnchor[] = [
  [0, 0.3],
  [20, 0.75],
  [55, 1.4],
  [85, 2.1],
  [100, 2.6],
];

// Sustained winds/brass/bowed strings/electric guitars start fading immediately on key-up (holdDelayMs = 0).
const SUSTAINED_CC72_CURVE: readonly CurveAnchor[] = [
  [0, 36],
  [20, 52],
  [35, 64],
  [55, 118],
  [85, 125],
  [100, 127],
];

const SUSTAINED_FALLBACK_CURVE: readonly CurveAnchor[] = [
  [0, 0.25],
  [20, 0.55],
  [55, 1.35],
  [85, 2.8],
  [100, 4.0],
];

/**
 * Computes instrument-aware sustain parameters for a continuous 0-100 level (or legacy preset).
 */
export function getSustainReleaseParams(
  value: SustainReleaseInput,
  instrumentId: FfxivInstrumentId = 'piano'
): SustainReleaseParams {
  const level = normalizeSustainRelease(value);
  const profile = getInstrumentSustainProfile(instrumentId);

  if (profile === 'percussion') {
    return {
      profile,
      cc72Value: 64,
      holdDelayMs: 0,
      fallbackMultiplier: 1.0,
    };
  }

  if (profile === 'harp') {
    return {
      profile,
      cc72Value: Math.round(interpolateCurve(level, HARP_CC72_CURVE)),
      holdDelayMs: Math.round(interpolateCurve(level, HARP_HOLD_MS_CURVE)),
      fallbackMultiplier: Math.round(interpolateCurve(level, HARP_FALLBACK_CURVE) * 100) / 100,
    };
  }

  if (profile === 'decaying') {
    return {
      profile,
      cc72Value: Math.round(interpolateCurve(level, DECAYING_CC72_CURVE)),
      holdDelayMs: Math.round(interpolateCurve(level, DECAYING_HOLD_MS_CURVE)),
      fallbackMultiplier: Math.round(interpolateCurve(level, DECAYING_FALLBACK_CURVE) * 100) / 100,
    };
  }

  return {
    profile,
    cc72Value: Math.round(interpolateCurve(level, SUSTAINED_CC72_CURVE)),
    holdDelayMs: 0,
    fallbackMultiplier: Math.round(interpolateCurve(level, SUSTAINED_FALLBACK_CURVE) * 100) / 100,
  };
}

export function getSustainReleaseCc72(
  value: SustainReleaseInput,
  instrumentId: FfxivInstrumentId = 'piano'
): number {
  return getSustainReleaseParams(value, instrumentId).cc72Value;
}

export function getSustainReleaseFallbackMultiplier(
  value: SustainReleaseInput,
  instrumentId: FfxivInstrumentId = 'piano'
): number {
  return getSustainReleaseParams(value, instrumentId).fallbackMultiplier;
}

/**
 * Converts a raw MIDI CC72 (0-127, neutral=64) value into a smooth release multiplier
 * for FallbackSynth so external MIDI CC72 controllers behave consistently.
 */
export function cc72ToFallbackReleaseMultiplier(ccValue: number): number {
  const clamped = Math.max(0, Math.min(127, Math.round(ccValue)));
  if (clamped === 64) return 1.0;
  if (clamped < 64) {
    // 0 -> 0.15x, 48 -> ~0.58x (exponentially approaches 1.0x at 64)
    const ratio = clamped / 64;
    return Math.round((0.15 + 0.85 * Math.pow(ratio, 1.5)) * 100) / 100;
  }
  // 64 -> 1.0x, 125 -> ~3.3x, 127 -> 3.5x
  const ratio = (clamped - 64) / 63;
  return Math.round((1.0 + 2.5 * Math.pow(ratio, 1.4)) * 100) / 100;
}
