export type KeyboardLayoutMode = 'piano' | 'ffxiv' | 'off';

/**
 * Standard DAW / Web Piano keyboard layout (2+ octaves):
 * Lower row: Z S X D C V G B H N J M , L . ; / -> C0 .. E1 (relative to base octave)
 * Upper row: Q 2 W 3 E R 5 T 6 Y 7 U I 9 O 0 P -> C1 .. E2 (relative to base octave)
 */
const PIANO_LAYOUT_OFFSETS: Record<string, number> = {
  // Lower octave (C -> B)
  KeyZ: 0,
  KeyS: 1,
  KeyX: 2,
  KeyD: 3,
  KeyC: 4,
  KeyV: 5,
  KeyG: 6,
  KeyB: 7,
  KeyH: 8,
  KeyN: 9,
  KeyJ: 10,
  KeyM: 11,
  Comma: 12,
  KeyL: 13,
  Period: 14,
  Semicolon: 15,
  Slash: 16,
  // Upper octave (C+12 -> E+28)
  KeyQ: 12,
  Digit2: 13,
  KeyW: 14,
  Digit3: 15,
  KeyE: 16,
  KeyR: 17,
  Digit5: 18,
  KeyT: 19,
  Digit6: 20,
  KeyY: 21,
  Digit7: 22,
  KeyU: 23,
  KeyI: 24,
  Digit9: 25,
  KeyO: 26,
  Digit0: 27,
  KeyP: 28,
};

/**
 * FFXIV Bard Performance keyboard layout (3 octaves on QWERTY):
 * Bottom row Z..M -> Low octave white keys (C3..B3)
 * Middle row A..K -> Mid octave white keys (C4..C5)
 * Top row Q..I -> High octave white keys (C5..C6)
 * Hold Shift = +1 semitone (Sharp), Hold Ctrl/Alt = -1 semitone (Flat)
 */
const FFXIV_BASE_OFFSETS: Record<string, number> = {
  // Low octave (C3 - B3)
  KeyZ: 0,
  KeyX: 2,
  KeyC: 4,
  KeyV: 5,
  KeyB: 7,
  KeyN: 9,
  KeyM: 11,
  // Middle octave (C4 - C5)
  KeyA: 12,
  KeyS: 14,
  KeyD: 16,
  KeyF: 17,
  KeyG: 19,
  KeyH: 21,
  KeyJ: 23,
  KeyK: 24,
  // High octave (C5 - C6)
  KeyQ: 24,
  KeyW: 26,
  KeyE: 28,
  KeyR: 29,
  KeyT: 31,
  KeyY: 33,
  KeyU: 35,
  KeyI: 36,
};

export function mapKeyToMidiNote(
  code: string,
  layout: KeyboardLayoutMode,
  baseOctave: number,
  transpose: number,
  modifiers: { shiftKey: boolean; altKey: boolean }
): number | null {
  if (layout === 'off') return null;

  if (layout === 'piano') {
    const offset = PIANO_LAYOUT_OFFSETS[code];
    if (offset === undefined) return null;
    const baseMidi = (baseOctave + 1) * 12; // e.g. octave 3 -> C3 (48)
    const note = baseMidi + offset + transpose;
    return note >= 0 && note <= 127 ? note : null;
  }

  // FFXIV 3-octave layout anchored at baseOctave (default C3 = 48 -> C3..C6)
  const offset = FFXIV_BASE_OFFSETS[code];
  if (offset === undefined) return null;
  const accidental = modifiers.shiftKey ? 1 : modifiers.altKey ? -1 : 0;
  const baseMidi = (baseOctave + 1) * 12;
  const note = baseMidi + offset + accidental + transpose;
  return note >= 0 && note <= 127 ? note : null;
}

export function getKeyHintForMidiNote(
  midiNote: number,
  layout: KeyboardLayoutMode,
  baseOctave: number,
  transpose: number
): string | null {
  if (layout === 'off') return null;
  const baseMidi = (baseOctave + 1) * 12;
  const rel = midiNote - baseMidi - transpose;
  const table = layout === 'piano' ? PIANO_LAYOUT_OFFSETS : FFXIV_BASE_OFFSETS;

  for (const [code, offset] of Object.entries(table)) {
    if (offset === rel) {
      if (code.startsWith('Key')) return code.slice(3);
      if (code.startsWith('Digit')) return code.slice(5);
      if (code === 'Comma') return ',';
      if (code === 'Period') return '.';
      if (code === 'Semicolon') return ';';
      if (code === 'Slash') return '/';
    }
  }
  return null;
}
