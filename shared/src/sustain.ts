export type SustainReleasePreset = 'short' | 'medium' | 'long';

export interface SustainReleaseOption {
  id: SustainReleasePreset;
  labelZh: string;
  descriptionZh: string;
  /** MIDI CC72 (Release Time) value calibrated for SpessaSynth DECAY_RELEASE_TIME_CURVE */
  cc72Value: number;
  /** Release duration multiplier for the Web Audio FallbackSynth */
  fallbackMultiplier: number;
}

export const DEFAULT_SUSTAIN_RELEASE_PRESET: SustainReleasePreset = 'medium';

export const SUSTAIN_RELEASE_OPTIONS: readonly SustainReleaseOption[] = [
  {
    id: 'short',
    labelZh: '短',
    descriptionZh: '短（乾脆）',
    cc72Value: 48,
    fallbackMultiplier: 0.3,
  },
  {
    id: 'medium',
    labelZh: '中',
    descriptionZh: '中（標準）',
    cc72Value: 64,
    fallbackMultiplier: 1.0,
  },
  {
    id: 'long',
    labelZh: '長',
    descriptionZh: '長（悠長）',
    cc72Value: 125,
    fallbackMultiplier: 2.8,
  },
] as const;

const OPTION_MAP: ReadonlyMap<SustainReleasePreset, SustainReleaseOption> = new Map(
  SUSTAIN_RELEASE_OPTIONS.map((opt) => [opt.id, opt])
);

export function isValidSustainReleasePreset(value: unknown): value is SustainReleasePreset {
  return value === 'short' || value === 'medium' || value === 'long';
}

export function normalizeSustainReleasePreset(value: unknown): SustainReleasePreset {
  return isValidSustainReleasePreset(value) ? value : DEFAULT_SUSTAIN_RELEASE_PRESET;
}

export function getSustainReleaseOption(preset: SustainReleasePreset): SustainReleaseOption {
  return OPTION_MAP.get(preset) ?? SUSTAIN_RELEASE_OPTIONS[1];
}

export function getSustainReleaseCc72(preset: SustainReleasePreset): number {
  return getSustainReleaseOption(preset).cc72Value;
}

export function getSustainReleaseFallbackMultiplier(preset: SustainReleasePreset): number {
  return getSustainReleaseOption(preset).fallbackMultiplier;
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
