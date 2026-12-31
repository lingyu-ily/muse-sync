import { midiNoteToName } from './instruments.js';

export type KeyboardLayoutMode = 'piano' | 'ffxiv' | 'custom' | 'off';

export type AccidentalModifier = 'Shift' | 'Alt' | 'none';

export type ActionBindingId =
  | 'sustain'
  | 'octaveDown'
  | 'octaveUp'
  | 'transposeDown'
  | 'transposeUp'
  | 'panic'
  | 'toggleMetronome'
  | 'toggleFocusMode';

export interface AccidentalModifierConfig {
  sharp: AccidentalModifier;
  flat: AccidentalModifier;
}

export interface KeybindingConfig {
  version: 1;
  layout: KeyboardLayoutMode;
  /**
   * Custom note key bindings: KeyboardEvent.code -> semitone offset relative to baseOctave (0..36).
   * Example: at baseOctave = 3 (C3 = MIDI 48), offset 0 is C3 and offset 36 is C6 (MIDI 84).
   */
  noteMap: Record<string, number>;
  /**
   * Optional accidental modifiers used when layout === 'custom'.
   * Built-in 'piano' uses none/none; built-in 'ffxiv' uses Shift/Alt.
   */
  accidentalModifiers: AccidentalModifierConfig;
  /**
   * Customizable keyboard shortcuts for performance and workspace actions.
   * null means unbound.
   */
  actions: Record<ActionBindingId, string | null>;
}

export interface ActionBindingMeta {
  id: ActionBindingId;
  labelZh: string;
  descriptionZh: string;
  category: 'performance' | 'workspace';
  /** If true, active only when computer keyboard layout is not 'off'. */
  requiresKeyboardActive: boolean;
  /** If true, triggers on keydown and releases on keyup (e.g., sustain pedal). */
  holdAction?: boolean;
}

export interface KeybindingExportPayload {
  schema: 'muse-sync.keybindings';
  version: 1;
  exportedAt: string;
  name?: string;
  config: KeybindingConfig;
}

export interface KeybindingSummary {
  layout: KeyboardLayoutMode;
  noteBindingCount: number;
  uniqueNoteCount: number;
  actionBindingCount: number;
  accidentalModifiers: AccidentalModifierConfig;
}

export type KeybindingImportResult =
  | {
      ok: true;
      source: 'share-code' | 'json';
      payload: KeybindingExportPayload;
      summary: KeybindingSummary;
      warnings: string[];
    }
  | {
      ok: false;
      error: string;
    };

export interface KeybindingMutationResult {
  config: KeybindingConfig;
  conflictMessage: string | null;
}

export const KEYBINDING_EXPORT_SCHEMA = 'muse-sync.keybindings' as const;
export const KEYBINDING_SHARE_PREFIX = 'MSKB1:' as const;
export const MAX_NOTE_OFFSET = 36; // 3 full octaves (C0..C3 relative to baseOctave, 37 semitones)
export const MAX_KEYS_PER_NOTE = 2;

/**
 * Standard DAW / Web Piano keyboard layout (2+ octaves):
 * Lower row: Z S X D C V G B H N J M , L . ; / -> C0 .. E1 (relative to base octave)
 * Upper row: Q 2 W 3 E R 5 T 6 Y 7 U I 9 O 0 P -> C1 .. E2 (relative to base octave)
 */
export const PIANO_PRESET_NOTE_MAP: Readonly<Record<string, number>> = {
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
 * FFXIV Bard Performance keyboard layout (3 octaves on QWERTY white keys):
 * Bottom row Z..M -> Low octave white keys (C3..B3)
 * Middle row A..K -> Mid octave white keys (C4..C5)
 * Top row Q..I -> High octave white keys (C5..C6)
 * Hold Shift = +1 semitone (Sharp), Hold Alt = -1 semitone (Flat)
 */
export const FFXIV_PRESET_NOTE_MAP: Readonly<Record<string, number>> = {
  KeyZ: 0,
  KeyX: 2,
  KeyC: 4,
  KeyV: 5,
  KeyB: 7,
  KeyN: 9,
  KeyM: 11,
  KeyA: 12,
  KeyS: 14,
  KeyD: 16,
  KeyF: 17,
  KeyG: 19,
  KeyH: 21,
  KeyJ: 23,
  KeyK: 24,
  KeyQ: 24,
  KeyW: 26,
  KeyE: 28,
  KeyR: 29,
  KeyT: 31,
  KeyY: 33,
  KeyU: 35,
  KeyI: 36,
};

export const DEFAULT_ACTION_BINDINGS: Readonly<Record<ActionBindingId, string | null>> = {
  sustain: 'Space',
  octaveDown: 'BracketLeft',
  octaveUp: 'BracketRight',
  transposeDown: 'Minus',
  transposeUp: 'Equal',
  panic: null,
  toggleMetronome: null,
  toggleFocusMode: null,
};

export const ACTION_BINDING_META: readonly ActionBindingMeta[] = [
  {
    id: 'sustain',
    labelZh: '延音踏板',
    descriptionZh: '按住時維持音符延音（CC64），放開後釋放',
    category: 'performance',
    requiresKeyboardActive: true,
    holdAction: true,
  },
  {
    id: 'octaveDown',
    labelZh: '降低八度 (-1)',
    descriptionZh: '將電腦鍵盤演奏的基準八度往下一階',
    category: 'performance',
    requiresKeyboardActive: true,
  },
  {
    id: 'octaveUp',
    labelZh: '升高八度 (+1)',
    descriptionZh: '將電腦鍵盤演奏的基準八度往上一階',
    category: 'performance',
    requiresKeyboardActive: true,
  },
  {
    id: 'transposeDown',
    labelZh: '降半音移調 (-1)',
    descriptionZh: '將電腦鍵盤演奏移調降低 1 個半音',
    category: 'performance',
    requiresKeyboardActive: true,
  },
  {
    id: 'transposeUp',
    labelZh: '升半音移調 (+1)',
    descriptionZh: '將電腦鍵盤演奏移調升高 1 個半音',
    category: 'performance',
    requiresKeyboardActive: true,
  },
  {
    id: 'panic',
    labelZh: '緊急全部止音 (Panic)',
    descriptionZh: '立即停止所有發聲並釋放延音狀態',
    category: 'workspace',
    requiresKeyboardActive: false,
  },
  {
    id: 'toggleMetronome',
    labelZh: '切換共用節拍器',
    descriptionZh: '開啟或關閉房間內同步共用節拍器',
    category: 'workspace',
    requiresKeyboardActive: false,
  },
  {
    id: 'toggleFocusMode',
    labelZh: '切換樂譜專注模式',
    descriptionZh: '在樂譜跟彈模式中收合或展開左右側欄',
    category: 'workspace',
    requiresKeyboardActive: false,
  },
] as const;

export const ACTION_BINDING_IDS: readonly ActionBindingId[] = ACTION_BINDING_META.map((m) => m.id);

export const DEFAULT_KEYBINDING_CONFIG: KeybindingConfig = {
  version: 1,
  layout: 'piano',
  noteMap: { ...PIANO_PRESET_NOTE_MAP },
  accidentalModifiers: { sharp: 'none', flat: 'none' },
  actions: { ...DEFAULT_ACTION_BINDINGS },
};

const VALID_LAYOUTS = new Set<string>(['piano', 'ffxiv', 'custom', 'off']);
const VALID_MODIFIERS = new Set<string>(['Shift', 'Alt', 'none']);

const DISALLOWED_KEY_CODES = new Set<string>([
  'Escape',
  'MetaLeft',
  'MetaRight',
  'OSLeft',
  'OSRight',
  'ContextMenu',
  'ControlLeft',
  'ControlRight',
  'Unidentified',
  'Dead',
]);

const MODIFIER_KEY_CODES = new Set<string>([
  'ShiftLeft',
  'ShiftRight',
  'AltLeft',
  'AltRight',
]);

const SPECIAL_KEY_LABELS: Readonly<Record<string, string>> = {
  Space: 'Space',
  Tab: 'Tab',
  CapsLock: 'Caps',
  Enter: 'Enter',
  NumpadEnter: 'Num Enter',
  Backspace: 'Backspace',
  Delete: 'Del',
  Insert: 'Ins',
  Home: 'Home',
  End: 'End',
  PageUp: 'PgUp',
  PageDown: 'PgDn',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  IntlBackslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Minus: '-',
  Equal: '=',
  Backquote: '`',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  ShiftLeft: 'L-Shift',
  ShiftRight: 'R-Shift',
  AltLeft: 'L-Alt',
  AltRight: 'R-Alt',
  NumpadAdd: 'Num +',
  NumpadSubtract: 'Num -',
  NumpadMultiply: 'Num *',
  NumpadDivide: 'Num /',
  NumpadDecimal: 'Num .',
};

export function createDefaultKeybindingConfig(): KeybindingConfig {
  return {
    version: 1,
    layout: 'piano',
    noteMap: { ...PIANO_PRESET_NOTE_MAP },
    accidentalModifiers: { sharp: 'none', flat: 'none' },
    actions: { ...DEFAULT_ACTION_BINDINGS },
  };
}

export function cloneKeybindingConfig(config: KeybindingConfig): KeybindingConfig {
  return {
    version: 1,
    layout: config.layout,
    noteMap: { ...config.noteMap },
    accidentalModifiers: { ...config.accidentalModifiers },
    actions: { ...config.actions },
  };
}

export function isValidKeyCodeSyntax(code: unknown): code is string {
  return (
    typeof code === 'string' &&
    code.length >= 1 &&
    code.length <= 32 &&
    /^[A-Za-z0-9]+$/.test(code)
  );
}

export function isBindableKeyCode(code: string, target: 'note' | 'action' = 'action'): boolean {
  if (!isValidKeyCodeSyntax(code)) return false;
  if (DISALLOWED_KEY_CODES.has(code)) return false;
  if (target === 'note' && MODIFIER_KEY_CODES.has(code)) return false;
  return true;
}

export function formatKeyCodeLabel(code: string | null | undefined): string {
  if (!code) return '未綁定';
  if (SPECIAL_KEY_LABELS[code]) return SPECIAL_KEY_LABELS[code];
  if (code.startsWith('Key') && code.length === 4) return code.slice(3);
  if (code.startsWith('Digit') && code.length === 6) return code.slice(5);
  if (code.startsWith('Numpad') && code.length === 7) return `Num ${code.slice(6)}`;
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  return code;
}

export function offsetToNoteName(offset: number, baseOctave: number): string {
  const midi = (baseOctave + 1) * 12 + offset;
  return midiNoteToName(Math.max(0, Math.min(127, midi)));
}

export function getActionMeta(actionId: ActionBindingId): ActionBindingMeta {
  return ACTION_BINDING_META.find((m) => m.id === actionId) ?? ACTION_BINDING_META[0];
}

export function getEffectiveNoteMap(config: KeybindingConfig): Readonly<Record<string, number>> {
  if (config.layout === 'piano') return PIANO_PRESET_NOTE_MAP;
  if (config.layout === 'ffxiv') return FFXIV_PRESET_NOTE_MAP;
  if (config.layout === 'custom') return config.noteMap;
  return {};
}

export function getEffectiveAccidentalModifiers(config: KeybindingConfig): AccidentalModifierConfig {
  if (config.layout === 'ffxiv') {
    return { sharp: 'Shift', flat: 'Alt' };
  }
  if (config.layout === 'custom') {
    return config.accidentalModifiers;
  }
  return { sharp: 'none', flat: 'none' };
}

export function getBoundCodesForOffset(
  noteMap: Readonly<Record<string, number>>,
  offset: number
): string[] {
  const codes: string[] = [];
  for (const [code, mappedOffset] of Object.entries(noteMap)) {
    if (mappedOffset === offset) {
      codes.push(code);
    }
  }
  return codes;
}

export function resolveKeyToMidiNote(
  code: string,
  config: KeybindingConfig,
  baseOctave: number,
  transpose: number,
  modifiers: { shiftKey: boolean; altKey: boolean }
): number | null {
  if (config.layout === 'off') return null;

  const table = getEffectiveNoteMap(config);
  const offset = table[code];
  if (offset === undefined) return null;

  const accConfig = getEffectiveAccidentalModifiers(config);
  let accidental = 0;
  if (
    (accConfig.sharp === 'Shift' && modifiers.shiftKey) ||
    (accConfig.sharp === 'Alt' && modifiers.altKey)
  ) {
    accidental = 1;
  } else if (
    (accConfig.flat === 'Shift' && modifiers.shiftKey) ||
    (accConfig.flat === 'Alt' && modifiers.altKey)
  ) {
    accidental = -1;
  }

  const baseMidi = (baseOctave + 1) * 12;
  const note = baseMidi + offset + accidental + transpose;
  return note >= 0 && note <= 127 ? note : null;
}

export function getKeyHintsForMidiNote(
  midiNote: number,
  config: KeybindingConfig,
  baseOctave: number,
  transpose: number
): string[] {
  if (config.layout === 'off') return [];
  const baseMidi = (baseOctave + 1) * 12;
  const rel = midiNote - baseMidi - transpose;
  if (rel < 0 || rel > MAX_NOTE_OFFSET) return [];

  const table = getEffectiveNoteMap(config);
  const labels: string[] = [];
  for (const [code, offset] of Object.entries(table)) {
    if (offset === rel) {
      labels.push(formatKeyCodeLabel(code));
    }
  }
  return labels;
}

export function getPrimaryKeyHintForMidiNote(
  midiNote: number,
  config: KeybindingConfig,
  baseOctave: number,
  transpose: number
): string | null {
  const hints = getKeyHintsForMidiNote(midiNote, config, baseOctave, transpose);
  return hints.length > 0 ? hints[0] : null;
}

export function findActionForKeyCode(
  code: string,
  config: KeybindingConfig,
  keyboardActive: boolean
): ActionBindingId | null {
  for (const meta of ACTION_BINDING_META) {
    if (meta.requiresKeyboardActive && !keyboardActive) continue;
    if (config.actions[meta.id] === code) {
      return meta.id;
    }
  }
  return null;
}

function ensureEditableCustomBase(config: KeybindingConfig): KeybindingConfig {
  const next = cloneKeybindingConfig(config);
  if (next.layout === 'piano') {
    next.noteMap = { ...PIANO_PRESET_NOTE_MAP };
    next.accidentalModifiers = { sharp: 'none', flat: 'none' };
    next.layout = 'custom';
  } else if (next.layout === 'ffxiv') {
    next.noteMap = { ...FFXIV_PRESET_NOTE_MAP };
    next.accidentalModifiers = { sharp: 'Shift', flat: 'Alt' };
    next.layout = 'custom';
  } else if (next.layout === 'off') {
    next.layout = 'custom';
  }
  return next;
}

export function applyNotePresetToCustom(
  config: KeybindingConfig,
  preset: 'piano' | 'ffxiv' | 'empty'
): KeybindingConfig {
  const next = cloneKeybindingConfig(config);
  next.layout = 'custom';
  if (preset === 'piano') {
    next.noteMap = { ...PIANO_PRESET_NOTE_MAP };
    next.accidentalModifiers = { sharp: 'none', flat: 'none' };
  } else if (preset === 'ffxiv') {
    next.noteMap = { ...FFXIV_PRESET_NOTE_MAP };
    next.accidentalModifiers = { sharp: 'Shift', flat: 'Alt' };
  } else {
    next.noteMap = {};
  }

  // Clear action bindings only if they directly collide with the newly loaded preset notes
  for (const actionId of ACTION_BINDING_IDS) {
    const bound = next.actions[actionId];
    if (bound && next.noteMap[bound] !== undefined) {
      next.actions[actionId] = null;
    }
  }

  return next;
}

export function bindNoteKey(
  config: KeybindingConfig,
  offset: number,
  code: string,
  options?: { baseOctave?: number; appendSecondary?: boolean }
): KeybindingMutationResult {
  const clampedOffset = Math.max(0, Math.min(MAX_NOTE_OFFSET, Math.round(offset)));
  if (!isBindableKeyCode(code, 'note')) {
    return { config, conflictMessage: '此系統按鍵無法作為音符演奏鍵使用' };
  }

  const baseOctave = options?.baseOctave ?? 3;
  const next = ensureEditableCustomBase(config);
  const conflicts: string[] = [];

  // 1. Check if this code was already bound to another note
  const prevOffset = next.noteMap[code];
  if (prevOffset !== undefined && prevOffset !== clampedOffset) {
    delete next.noteMap[code];
    conflicts.push(`音符 ${offsetToNoteName(prevOffset, baseOctave)}`);
  }

  // 2. Check if this code was bound to an action shortcut
  for (const actionId of ACTION_BINDING_IDS) {
    if (next.actions[actionId] === code) {
      next.actions[actionId] = null;
      conflicts.push(`快捷鍵「${getActionMeta(actionId).labelZh}」`);
    }
  }

  // 3. Handle existing keys on target offset (replace primary or append secondary up to MAX_KEYS_PER_NOTE)
  const existingForTarget = getBoundCodesForOffset(next.noteMap, clampedOffset).filter(
    (c) => c !== code
  );
  if (options?.appendSecondary) {
    while (existingForTarget.length >= MAX_KEYS_PER_NOTE) {
      const removed = existingForTarget.pop();
      if (removed) delete next.noteMap[removed];
    }
  } else {
    for (const oldCode of existingForTarget) {
      delete next.noteMap[oldCode];
    }
  }

  next.noteMap[code] = clampedOffset;

  const targetName = offsetToNoteName(clampedOffset, baseOctave);
  const keyLabel = formatKeyCodeLabel(code);
  const conflictMessage =
    conflicts.length > 0
      ? `已將 ${keyLabel} 從${conflicts.join('、')}改綁定至 ${targetName}`
      : null;

  return { config: next, conflictMessage };
}

export function unbindNoteKey(config: KeybindingConfig, code: string): KeybindingConfig {
  const next = ensureEditableCustomBase(config);
  delete next.noteMap[code];
  return next;
}

export function clearNoteOffsetBindings(config: KeybindingConfig, offset: number): KeybindingConfig {
  const next = ensureEditableCustomBase(config);
  for (const [code, mapped] of Object.entries(next.noteMap)) {
    if (mapped === offset) {
      delete next.noteMap[code];
    }
  }
  return next;
}

export function bindActionKey(
  config: KeybindingConfig,
  actionId: ActionBindingId,
  code: string | null,
  baseOctave = 3
): KeybindingMutationResult {
  const next = cloneKeybindingConfig(config);
  if (code === null) {
    next.actions[actionId] = null;
    return { config: next, conflictMessage: null };
  }

  if (!isBindableKeyCode(code, 'action')) {
    return { config, conflictMessage: '此系統按鍵無法作為快捷鍵使用' };
  }

  const conflicts: string[] = [];

  // 1. Check conflict with other actions
  for (const otherId of ACTION_BINDING_IDS) {
    if (otherId !== actionId && next.actions[otherId] === code) {
      next.actions[otherId] = null;
      conflicts.push(`快捷鍵「${getActionMeta(otherId).labelZh}」`);
    }
  }

  // 2. Check conflict with active note map (if active is preset and collides, switch to custom so conflict is resolved cleanly)
  const effectiveNotes = getEffectiveNoteMap(next);
  if (effectiveNotes[code] !== undefined) {
    const prevOffset = effectiveNotes[code];
    const editable = ensureEditableCustomBase(next);
    delete editable.noteMap[code];
    next.layout = editable.layout;
    next.noteMap = editable.noteMap;
    next.accidentalModifiers = editable.accidentalModifiers;
    conflicts.push(`音符 ${offsetToNoteName(prevOffset, baseOctave)}`);
  }

  // 3. Check conflict with accidental modifiers if user bound Shift* or Alt*
  const effMods = getEffectiveAccidentalModifiers(next);
  if ((code === 'ShiftLeft' || code === 'ShiftRight') && (effMods.sharp === 'Shift' || effMods.flat === 'Shift')) {
    if (next.layout === 'custom') {
      if (next.accidentalModifiers.sharp === 'Shift') next.accidentalModifiers.sharp = 'none';
      if (next.accidentalModifiers.flat === 'Shift') next.accidentalModifiers.flat = 'none';
      conflicts.push('升降半音修飾鍵 Shift');
    }
  }
  if ((code === 'AltLeft' || code === 'AltRight') && (effMods.sharp === 'Alt' || effMods.flat === 'Alt')) {
    if (next.layout === 'custom') {
      if (next.accidentalModifiers.sharp === 'Alt') next.accidentalModifiers.sharp = 'none';
      if (next.accidentalModifiers.flat === 'Alt') next.accidentalModifiers.flat = 'none';
      conflicts.push('升降半音修飾鍵 Alt');
    }
  }

  next.actions[actionId] = code;

  const keyLabel = formatKeyCodeLabel(code);
  const actionLabel = getActionMeta(actionId).labelZh;
  const conflictMessage =
    conflicts.length > 0
      ? `已將 ${keyLabel} 從${conflicts.join('、')}改綁定至「${actionLabel}」`
      : null;

  return { config: next, conflictMessage };
}

export function setAccidentalModifier(
  config: KeybindingConfig,
  kind: 'sharp' | 'flat',
  modifier: AccidentalModifier
): KeybindingConfig {
  const next = ensureEditableCustomBase(config);
  const otherKind = kind === 'sharp' ? 'flat' : 'sharp';
  next.accidentalModifiers[kind] = modifier;
  if (modifier !== 'none' && next.accidentalModifiers[otherKind] === modifier) {
    next.accidentalModifiers[otherKind] = 'none';
  }
  return next;
}

export function summarizeKeybindings(config: KeybindingConfig): KeybindingSummary {
  const noteMap = getEffectiveNoteMap(config);
  const entries = Object.entries(noteMap);
  const uniqueOffsets = new Set(entries.map(([, offset]) => offset));
  let actionBindingCount = 0;
  for (const id of ACTION_BINDING_IDS) {
    if (config.actions[id]) actionBindingCount += 1;
  }

  return {
    layout: config.layout,
    noteBindingCount: entries.length,
    uniqueNoteCount: uniqueOffsets.size,
    actionBindingCount,
    accidentalModifiers: getEffectiveAccidentalModifiers(config),
  };
}

export function normalizeKeybindingConfig(
  raw: unknown,
  warnings?: string[]
): KeybindingConfig {
  const fallback = createDefaultKeybindingConfig();
  if (!raw || typeof raw !== 'object') {
    return fallback;
  }

  const obj = raw as Record<string, unknown>;

  const layout: KeyboardLayoutMode =
    typeof obj.layout === 'string' && VALID_LAYOUTS.has(obj.layout)
      ? (obj.layout as KeyboardLayoutMode)
      : fallback.layout;

  // Normalize noteMap
  const noteMap: Record<string, number> = {};
  const perOffsetCount = new Map<number, number>();
  let droppedNotes = 0;

  if (obj.noteMap && typeof obj.noteMap === 'object' && !Array.isArray(obj.noteMap)) {
    for (const [code, rawOffset] of Object.entries(obj.noteMap as Record<string, unknown>)) {
      if (
        !isBindableKeyCode(code, 'note') ||
        typeof rawOffset !== 'number' ||
        !Number.isInteger(rawOffset) ||
        rawOffset < 0 ||
        rawOffset > MAX_NOTE_OFFSET
      ) {
        droppedNotes += 1;
        continue;
      }
      const existingCount = perOffsetCount.get(rawOffset) ?? 0;
      if (existingCount >= MAX_KEYS_PER_NOTE) {
        droppedNotes += 1;
        continue;
      }
      noteMap[code] = rawOffset;
      perOffsetCount.set(rawOffset, existingCount + 1);
    }
  } else {
    Object.assign(noteMap, fallback.noteMap);
  }

  if (droppedNotes > 0 && warnings) {
    warnings.push(`已略過 ${droppedNotes} 個無效或重複超額的音符按鍵項目`);
  }

  // Normalize accidentalModifiers
  const rawMods =
    obj.accidentalModifiers && typeof obj.accidentalModifiers === 'object'
      ? (obj.accidentalModifiers as Record<string, unknown>)
      : {};
  const sharp: AccidentalModifier =
    typeof rawMods.sharp === 'string' && VALID_MODIFIERS.has(rawMods.sharp)
      ? (rawMods.sharp as AccidentalModifier)
      : layout === 'ffxiv'
        ? 'Shift'
        : 'none';
  let flat: AccidentalModifier =
    typeof rawMods.flat === 'string' && VALID_MODIFIERS.has(rawMods.flat)
      ? (rawMods.flat as AccidentalModifier)
      : layout === 'ffxiv'
        ? 'Alt'
        : 'none';

  if (sharp !== 'none' && flat === sharp) {
    flat = 'none';
    warnings?.push('升半音與降半音修飾鍵重複，已自動清除降半音修飾鍵');
  }

  // Normalize actions (deduplicating conflicts with other actions or active notes)
  const actions: Record<ActionBindingId, string | null> = { ...DEFAULT_ACTION_BINDINGS };
  const usedActionCodes = new Set<string>();
  let droppedActions = 0;

  if (obj.actions && typeof obj.actions === 'object' && !Array.isArray(obj.actions)) {
    const rawActions = obj.actions as Record<string, unknown>;
    const effectiveNotes =
      layout === 'piano'
        ? PIANO_PRESET_NOTE_MAP
        : layout === 'ffxiv'
          ? FFXIV_PRESET_NOTE_MAP
          : layout === 'custom'
            ? noteMap
            : {};

    for (const id of ACTION_BINDING_IDS) {
      if (!(id in rawActions)) continue;
      const val = rawActions[id];
      if (val === null || val === '') {
        actions[id] = null;
        continue;
      }
      if (!isValidKeyCodeSyntax(val) || !isBindableKeyCode(val, 'action')) {
        actions[id] = null;
        droppedActions += 1;
        continue;
      }
      if (usedActionCodes.has(val) || effectiveNotes[val] !== undefined) {
        actions[id] = null;
        droppedActions += 1;
        continue;
      }
      usedActionCodes.add(val);
      actions[id] = val;
    }
  }

  if (droppedActions > 0 && warnings) {
    warnings.push(`已略過 ${droppedActions} 個衝突或無效的功能快捷鍵`);
  }

  return {
    version: 1,
    layout,
    noteMap,
    accidentalModifiers: { sharp, flat },
    actions,
  };
}

export function createKeybindingExportPayload(
  config: KeybindingConfig,
  name?: string
): KeybindingExportPayload {
  const trimmedName = name?.trim().slice(0, 48);
  const payload: KeybindingExportPayload = {
    schema: KEYBINDING_EXPORT_SCHEMA,
    version: 1,
    exportedAt: new Date().toISOString(),
    config: normalizeKeybindingConfig(config),
  };
  if (trimmedName) {
    payload.name = trimmedName;
  }
  return payload;
}

export function serializeKeybindingsToJson(config: KeybindingConfig, name?: string): string {
  return JSON.stringify(createKeybindingExportPayload(config, name), null, 2);
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(input: string): Uint8Array {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + '='.repeat(padLen);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function encodeKeybindingsShareCode(config: KeybindingConfig, name?: string): string {
  const payload = createKeybindingExportPayload(config, name);
  const compact = JSON.stringify({
    schema: payload.schema,
    version: payload.version,
    ...(payload.name ? { name: payload.name } : {}),
    config: payload.config,
  });
  const bytes = new TextEncoder().encode(compact);
  return `${KEYBINDING_SHARE_PREFIX}${bytesToBase64Url(bytes)}`;
}

export function parseKeybindingsImport(input: string): KeybindingImportResult {
  const trimmed = input.trim();
  if (!trimmed) {
    return { ok: false, error: '請選擇設定檔或貼上按鍵設定碼 / JSON 內容' };
  }

  let source: 'share-code' | 'json' = 'json';
  let jsonText = trimmed;

  if (trimmed.startsWith(KEYBINDING_SHARE_PREFIX)) {
    source = 'share-code';
    const body = trimmed.slice(KEYBINDING_SHARE_PREFIX.length).replace(/\s+/g, '');
    if (!body) {
      return { ok: false, error: '設定碼內容為空，請確認已完整複製' };
    }
    try {
      const bytes = base64UrlToBytes(body);
      jsonText = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      return { ok: false, error: '設定碼解碼失敗，請確認未遺漏或誤改字元' };
    }
  } else if (/^MSKB\d+:/.test(trimmed)) {
    return { ok: false, error: '不支援的設定碼版本，請確認雙方使用相容版本' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return {
      ok: false,
      error:
        source === 'share-code'
          ? '設定碼內容損壞，無法解析為有效的按鍵設定'
          : 'JSON 格式錯誤，請確認檔案或貼上內容完整無缺',
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: '設定內容必須為有效的物件格式' };
  }

  const obj = parsed as Record<string, unknown>;
  const warnings: string[] = [];

  // Accept either full KeybindingExportPayload or a direct KeybindingConfig object
  let rawConfig: unknown;
  let name: string | undefined;
  let exportedAt = new Date().toISOString();

  if ('schema' in obj) {
    if (obj.schema !== KEYBINDING_EXPORT_SCHEMA) {
      return { ok: false, error: '此檔案不是 Muse-Sync 按鍵綁定設定檔' };
    }
    if (obj.version !== 1) {
      return { ok: false, error: `不支援的按鍵設定版本（v${String(obj.version)}）` };
    }
    if (!obj.config || typeof obj.config !== 'object') {
      return { ok: false, error: '設定檔缺少按鍵配置內容 (config)' };
    }
    rawConfig = obj.config;
    if (typeof obj.name === 'string' && obj.name.trim()) {
      name = obj.name.trim().slice(0, 48);
    }
    if (typeof obj.exportedAt === 'string' && obj.exportedAt.trim()) {
      exportedAt = obj.exportedAt;
    }
  } else if ('layout' in obj || 'noteMap' in obj || 'actions' in obj) {
    if ('version' in obj && obj.version !== 1) {
      return { ok: false, error: `不支援的按鍵設定版本（v${String(obj.version)}）` };
    }
    rawConfig = obj;
    warnings.push('已以簡化設定格式匯入');
  } else {
    return { ok: false, error: '找不到有效的 Muse-Sync 按鍵綁定欄位' };
  }

  const config = normalizeKeybindingConfig(rawConfig, warnings);
  const payload: KeybindingExportPayload = {
    schema: KEYBINDING_EXPORT_SCHEMA,
    version: 1,
    exportedAt,
    ...(name ? { name } : {}),
    config,
  };

  return {
    ok: true,
    source,
    payload,
    summary: summarizeKeybindings(config),
    warnings,
  };
}
