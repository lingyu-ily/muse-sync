import {
  createDefaultKeybindingConfig,
  getPrimaryKeyHintForMidiNote,
  normalizeKeybindingConfig,
  resolveKeyToMidiNote,
  type KeybindingConfig,
  type KeyboardLayoutMode,
} from '@muse-sync/shared';

export type {
  AccidentalModifier,
  AccidentalModifierConfig,
  ActionBindingId,
  ActionBindingMeta,
  KeybindingConfig,
  KeybindingExportPayload,
  KeybindingImportResult,
  KeybindingMutationResult,
  KeybindingSummary,
  KeyboardLayoutMode,
} from '@muse-sync/shared';

export {
  ACTION_BINDING_IDS,
  ACTION_BINDING_META,
  DEFAULT_ACTION_BINDINGS,
  DEFAULT_KEYBINDING_CONFIG,
  FFXIV_PRESET_NOTE_MAP,
  KEYBINDING_EXPORT_SCHEMA,
  KEYBINDING_SHARE_PREFIX,
  MAX_KEYS_PER_NOTE,
  MAX_NOTE_OFFSET,
  PIANO_PRESET_NOTE_MAP,
  applyNotePresetToCustom,
  bindActionKey,
  bindNoteKey,
  clearNoteOffsetBindings,
  cloneKeybindingConfig,
  createDefaultKeybindingConfig,
  encodeKeybindingsShareCode,
  findActionForKeyCode,
  formatKeyCodeLabel,
  getActionMeta,
  getBoundCodesForOffset,
  getEffectiveAccidentalModifiers,
  getEffectiveNoteMap,
  getKeyHintsForMidiNote,
  getPrimaryKeyHintForMidiNote,
  isBindableKeyCode,
  normalizeKeybindingConfig,
  offsetToNoteName,
  parseKeybindingsImport,
  resolveKeyToMidiNote,
  serializeKeybindingsToJson,
  setAccidentalModifier,
  summarizeKeybindings,
  unbindNoteKey,
} from '@muse-sync/shared';

export const KEYBINDINGS_STORAGE_KEY = 'muse-sync-keybindings-v1';
const LEGACY_PREFS_KEY = 'muse-sync-prefs-v1';

function readLegacyKeyboardLayout(): KeyboardLayoutMode | undefined {
  try {
    const raw = localStorage.getItem(LEGACY_PREFS_KEY);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as { keyboardLayout?: unknown };
    if (
      parsed?.keyboardLayout === 'piano' ||
      parsed?.keyboardLayout === 'ffxiv' ||
      parsed?.keyboardLayout === 'custom' ||
      parsed?.keyboardLayout === 'off'
    ) {
      return parsed.keyboardLayout;
    }
  } catch {
    // ignore storage errors
  }
  return undefined;
}

export function loadKeybindingConfig(legacyLayout?: KeyboardLayoutMode): KeybindingConfig {
  try {
    const raw = localStorage.getItem(KEYBINDINGS_STORAGE_KEY);
    if (raw) {
      return normalizeKeybindingConfig(JSON.parse(raw));
    }
  } catch {
    // fall back to default / migrated layout
  }

  const base = createDefaultKeybindingConfig();
  const migratedLayout = legacyLayout ?? readLegacyKeyboardLayout();
  if (migratedLayout) {
    base.layout = migratedLayout;
  }
  return base;
}

export function saveKeybindingConfig(config: KeybindingConfig): void {
  try {
    const normalized = normalizeKeybindingConfig(config);
    localStorage.setItem(KEYBINDINGS_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // ignore storage quota errors
  }
}

export function resetKeybindingConfig(): KeybindingConfig {
  const fresh = createDefaultKeybindingConfig();
  saveKeybindingConfig(fresh);
  return fresh;
}

export function mapKeyToMidiNote(
  code: string,
  layoutOrConfig: KeyboardLayoutMode | KeybindingConfig,
  baseOctave: number,
  transpose: number,
  modifiers: { shiftKey: boolean; altKey: boolean }
): number | null {
  const config =
    typeof layoutOrConfig === 'string'
      ? { ...createDefaultKeybindingConfig(), layout: layoutOrConfig }
      : layoutOrConfig;
  return resolveKeyToMidiNote(code, config, baseOctave, transpose, modifiers);
}

export function getKeyHintForMidiNote(
  midiNote: number,
  layoutOrConfig: KeyboardLayoutMode | KeybindingConfig,
  baseOctave: number,
  transpose: number
): string | null {
  const config =
    typeof layoutOrConfig === 'string'
      ? { ...createDefaultKeybindingConfig(), layout: layoutOrConfig }
      : layoutOrConfig;
  return getPrimaryKeyHintForMidiNote(midiNote, config, baseOctave, transpose);
}
