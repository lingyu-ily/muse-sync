export type VelocityCurve = 'linear' | 'soft' | 'hard';

export interface VelocityConfig {
  /** Whether velocity sensitivity is enabled. When false, fixedVelocity is always used. */
  enabled: boolean;
  /** Velocity used when sensitivity is disabled (1-127). */
  fixedVelocity: number;
  /** Curve applied when sensitivity is enabled. */
  curve: VelocityCurve;
}

export const DEFAULT_VELOCITY_CONFIG: VelocityConfig = {
  enabled: true,
  fixedVelocity: 100,
  curve: 'linear',
};

/**
 * Resolves the final MIDI velocity (1-127) given a raw input velocity (0-127)
 * and the user's toggleable velocity configuration.
 * Note: rawVelocity === 0 is treated as Note Off and returns 0.
 */
export function resolveVelocity(rawVelocity: number, config: VelocityConfig): number {
  const clampedRaw = Math.max(0, Math.min(127, Math.round(rawVelocity)));
  if (clampedRaw === 0) {
    return 0;
  }

  if (!config.enabled) {
    return Math.max(1, Math.min(127, Math.round(config.fixedVelocity)));
  }

  const normalized = clampedRaw / 127;
  let shaped: number;
  switch (config.curve) {
    case 'soft':
      // Easier to reach louder velocities (concave)
      shaped = Math.pow(normalized, 0.65);
      break;
    case 'hard':
      // Requires stronger press to reach loud velocities (convex)
      shaped = Math.pow(normalized, 1.55);
      break;
    case 'linear':
    default:
      shaped = normalized;
      break;
  }

  return Math.max(1, Math.min(127, Math.round(shaped * 127)));
}
