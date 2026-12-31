import { describe, expect, it } from 'vitest';
import {
  FFXIV_PRESET_NOTE_MAP,
  KEYBINDING_EXPORT_SCHEMA,
  KEYBINDING_SHARE_PREFIX,
  PIANO_PRESET_NOTE_MAP,
  applyNotePresetToCustom,
  bindActionKey,
  bindNoteKey,
  createDefaultKeybindingConfig,
  encodeKeybindingsShareCode,
  findActionForKeyCode,
  formatKeyCodeLabel,
  getBoundCodesForOffset,
  getKeyHintsForMidiNote,
  getPrimaryKeyHintForMidiNote,
  isBindableKeyCode,
  normalizeKeybindingConfig,
  parseKeybindingsImport,
  resolveKeyToMidiNote,
  serializeKeybindingsToJson,
  setAccidentalModifier,
  summarizeKeybindings,
  unbindNoteKey,
} from '@muse-sync/shared';

describe('keybindings domain & presets', () => {
  it('resolves standard piano preset notes including overlapping octave keys', () => {
    const config = createDefaultKeybindingConfig();
    expect(config.layout).toBe('piano');
    expect(resolveKeyToMidiNote('KeyZ', config, 3, 0, { shiftKey: false, altKey: false })).toBe(48); // C3
    expect(resolveKeyToMidiNote('KeyQ', config, 3, 0, { shiftKey: false, altKey: false })).toBe(60); // C4
    expect(resolveKeyToMidiNote('Comma', config, 3, 0, { shiftKey: false, altKey: false })).toBe(60); // C4 dual key
    expect(resolveKeyToMidiNote('KeyP', config, 3, 2, { shiftKey: false, altKey: false })).toBe(78); // E5 + 2 = F#5
    expect(getKeyHintsForMidiNote(60, config, 3, 0)).toEqual([',', 'Q']);
    expect(getPrimaryKeyHintForMidiNote(48, config, 3, 0)).toBe('Z');
  });

  it('resolves FFXIV preset notes with Shift sharp and Alt flat modifiers', () => {
    const config = { ...createDefaultKeybindingConfig(), layout: 'ffxiv' as const };
    expect(resolveKeyToMidiNote('KeyZ', config, 3, 0, { shiftKey: false, altKey: false })).toBe(48); // C3
    expect(resolveKeyToMidiNote('KeyZ', config, 3, 0, { shiftKey: true, altKey: false })).toBe(49); // C#3
    expect(resolveKeyToMidiNote('KeyA', config, 3, 0, { shiftKey: false, altKey: true })).toBe(59); // C4 - 1 = B3
    expect(resolveKeyToMidiNote('KeyI', config, 3, 0, { shiftKey: false, altKey: false })).toBe(84); // C6
  });

  it('returns null when layout is off', () => {
    const config = { ...createDefaultKeybindingConfig(), layout: 'off' as const };
    expect(resolveKeyToMidiNote('KeyZ', config, 3, 0, { shiftKey: false, altKey: false })).toBeNull();
    expect(getKeyHintsForMidiNote(48, config, 3, 0)).toEqual([]);
  });

  it('auto-switches to custom and resolves note/action conflicts cleanly on bindNoteKey', () => {
    const initial = createDefaultKeybindingConfig();
    // Bind Space (currently sustain action) to C3 (offset 0)
    const res1 = bindNoteKey(initial, 0, 'Space', { baseOctave: 3 });
    expect(res1.config.layout).toBe('custom');
    expect(res1.config.noteMap.Space).toBe(0);
    expect(res1.config.actions.sustain).toBeNull();
    expect(res1.conflictMessage).toContain('延音踏板');

    // Rebind KeyQ (currently C4 = offset 12) to D4 (offset 14)
    const res2 = bindNoteKey(res1.config, 14, 'KeyQ', { baseOctave: 3 });
    expect(res2.config.noteMap.KeyQ).toBe(14);
    expect(getBoundCodesForOffset(res2.config.noteMap, 12)).not.toContain('KeyQ');
    expect(res2.conflictMessage).toContain('C4');
    expect(res2.conflictMessage).toContain('D4');

    // Secondary key support up to 2 keys per note
    const res3 = bindNoteKey(res2.config, 14, 'Digit1', { baseOctave: 3, appendSecondary: true });
    expect(getBoundCodesForOffset(res3.config.noteMap, 14)).toEqual(['KeyQ', 'Digit1']);

    // Unbind single key
    const afterUnbind = unbindNoteKey(res3.config, 'KeyQ');
    expect(getBoundCodesForOffset(afterUnbind.noteMap, 14)).toEqual(['Digit1']);
  });

  it('handles action key rebinding, conflict transfer, and keyboard-active gating', () => {
    const base = createDefaultKeybindingConfig();
    // Workspace action works even when keyboardActive is false
    const withPanic = bindActionKey(base, 'panic', 'F12').config;
    expect(findActionForKeyCode('F12', withPanic, false)).toBe('panic');
    expect(findActionForKeyCode('Space', withPanic, false)).toBeNull();
    expect(findActionForKeyCode('Space', withPanic, true)).toBe('sustain');

    // Binding an action to a key currently used by a note switches to custom and removes note conflict
    const conflict = bindActionKey(withPanic, 'toggleMetronome', 'KeyA', 3);
    expect(conflict.config.actions.toggleMetronome).toBe('KeyA');
    expect(conflict.conflictMessage).toBeNull(); // KeyA is not used in piano preset

    const noteConflict = bindActionKey(withPanic, 'toggleMetronome', 'KeyQ', 3);
    expect(noteConflict.config.layout).toBe('custom');
    expect(noteConflict.config.actions.toggleMetronome).toBe('KeyQ');
    expect(noteConflict.config.noteMap.KeyQ).toBeUndefined();
    expect(noteConflict.conflictMessage).toContain('C4');
  });

  it('prevents duplicate sharp/flat accidental modifiers and validates bindable key codes', () => {
    const custom = applyNotePresetToCustom(createDefaultKeybindingConfig(), 'ffxiv');
    expect(custom.accidentalModifiers).toEqual({ sharp: 'Shift', flat: 'Alt' });

    const swapped = setAccidentalModifier(custom, 'flat', 'Shift');
    expect(swapped.accidentalModifiers).toEqual({ sharp: 'none', flat: 'Shift' });

    expect(isBindableKeyCode('Escape', 'action')).toBe(false);
    expect(isBindableKeyCode('MetaLeft', 'action')).toBe(false);
    expect(isBindableKeyCode('ShiftLeft', 'note')).toBe(false);
    expect(isBindableKeyCode('ShiftLeft', 'action')).toBe(true);
    expect(formatKeyCodeLabel('BracketLeft')).toBe('[');
    expect(formatKeyCodeLabel('Numpad7')).toBe('Num 7');
    expect(formatKeyCodeLabel(null)).toBe('未綁定');
  });

  it('normalizes malformed configs and drops invalid entries with warnings', () => {
    const warnings: string[] = [];
    const normalized = normalizeKeybindingConfig(
      {
        version: 1,
        layout: 'custom',
        noteMap: {
          KeyA: 0,
          KeyB: 999, // out of range
          Escape: 2, // disallowed
          KeyC: 0,
          KeyD: 0, // exceeds MAX_KEYS_PER_NOTE = 2
        },
        accidentalModifiers: { sharp: 'Shift', flat: 'Shift' },
        actions: {
          sustain: 'KeyA', // collides with active noteMap
          octaveDown: 'BracketLeft',
          octaveUp: 'BracketLeft', // duplicate action key
          panic: 'F9',
        },
      },
      warnings
    );

    expect(normalized.noteMap).toEqual({ KeyA: 0, KeyC: 0 });
    expect(normalized.accidentalModifiers).toEqual({ sharp: 'Shift', flat: 'none' });
    expect(normalized.actions.sustain).toBeNull();
    expect(normalized.actions.octaveDown).toBe('BracketLeft');
    expect(normalized.actions.octaveUp).toBeNull();
    expect(normalized.actions.panic).toBe('F9');
    expect(warnings.length).toBeGreaterThanOrEqual(2);
  });
});

describe('keybindings export & import (JSON and MSKB1 share code)', () => {
  it('round-trips JSON export and import losslessly', () => {
    let config = applyNotePresetToCustom(createDefaultKeybindingConfig(), 'ffxiv');
    config = bindNoteKey(config, 36, 'KeyO', { baseOctave: 3 }).config;
    config = bindActionKey(config, 'panic', 'Backquote', 3).config;
    config = bindActionKey(config, 'toggleMetronome', 'F8', 3).config;

    const json = serializeKeybindingsToJson(config, '光之吟遊詩人三八度配置');
    const parsed = parseKeybindingsImport(json);

    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.source).toBe('json');
    expect(parsed.payload.schema).toBe(KEYBINDING_EXPORT_SCHEMA);
    expect(parsed.payload.name).toBe('光之吟遊詩人三八度配置');
    expect(parsed.payload.config).toEqual(config);
    expect(parsed.warnings).toEqual([]);
    expect(parsed.summary).toEqual(summarizeKeybindings(config));
  });

  it('round-trips MSKB1 share code with Unicode preset name and whitespace tolerance', () => {
    let config = applyNotePresetToCustom(createDefaultKeybindingConfig(), 'piano');
    config = bindActionKey(config, 'toggleFocusMode', 'F10', 3).config;

    const code = encodeKeybindingsShareCode(config, '海都廣場雙手配置 🎵');
    expect(code.startsWith(KEYBINDING_SHARE_PREFIX)).toBe(true);
    expect(code).not.toMatch(/\s/);

    // Simulate Discord wrapping with spaces/newlines
    const wrapped = `  ${code.slice(0, 40)}\n${code.slice(40)}  `;
    const parsed = parseKeybindingsImport(wrapped);

    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.source).toBe('share-code');
    expect(parsed.payload.name).toBe('海都廣場雙手配置 🎵');
    expect(parsed.payload.config).toEqual(config);
    expect(Object.keys(parsed.payload.config.noteMap).length).toBe(
      Object.keys(PIANO_PRESET_NOTE_MAP).length
    );
  });

  it('rejects invalid JSON, wrong schema, unsupported versions, and corrupted share codes', () => {
    expect(parseKeybindingsImport('').ok).toBe(false);
    expect(parseKeybindingsImport('{not valid json').ok).toBe(false);
    expect(parseKeybindingsImport('{"schema":"other.app","version":1,"config":{}}').ok).toBe(false);
    expect(
      parseKeybindingsImport(
        JSON.stringify({ schema: KEYBINDING_EXPORT_SCHEMA, version: 2, config: {} })
      ).ok
    ).toBe(false);
    expect(parseKeybindingsImport('MSKB2:abc123').ok).toBe(false);
    expect(parseKeybindingsImport('MSKB1:!!!not-base64!!!').ok).toBe(false);

    // Presets remain untouched and immutable
    expect(Object.keys(FFXIV_PRESET_NOTE_MAP).length).toBe(23);
  });
});
