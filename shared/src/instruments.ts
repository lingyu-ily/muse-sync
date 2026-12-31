export type InstrumentCategoryId =
  | 'strings_plucked'
  | 'winds'
  | 'percussion'
  | 'brass'
  | 'strings_bowed'
  | 'electric_guitar';

export interface InstrumentCategory {
  id: InstrumentCategoryId;
  nameZh: string;
  nameEn: string;
}

export type FfxivInstrumentId =
  // 彈撥與鍵盤 (4)
  | 'harp'
  | 'piano'
  | 'lute'
  | 'fiddle'
  // 木管 (5)
  | 'flute'
  | 'oboe'
  | 'clarinet'
  | 'fife'
  | 'panpipes'
  // 打擊樂 (5)
  | 'timpani'
  | 'bongo'
  | 'bass_drum'
  | 'snare_drum'
  | 'cymbal'
  // 銅管 (5)
  | 'trumpet'
  | 'trombone'
  | 'tuba'
  | 'horn'
  | 'saxophone'
  // 弓弦 (4)
  | 'violin'
  | 'viola'
  | 'cello'
  | 'double_bass'
  // 電吉他 (5)
  | 'guitar_overdriven'
  | 'guitar_clean'
  | 'guitar_muted'
  | 'guitar_power_chords'
  | 'guitar_special';

export interface FfxivInstrument {
  id: FfxivInstrumentId;
  category: InstrumentCategoryId;
  nameZh: string;
  nameEn: string;
  gmProgram: number;
  /** Melodic Bank 0 program used when the native FFXIV Bard Performance bank is active */
  ffxivProgram?: number;
  isDrum: boolean;
  /** If isDrum is true, maps incoming pitch classes to GM drum MIDI keys */
  drumNotes?: number[];
  /** Transpose semitones applied internally when synthesizing */
  octaveOffset?: number;
  /** Whether the instrument triggers a power chord voicing (root, +7, +12) */
  isPowerChord?: boolean;
  /** Fallback synth timbre profile */
  fallbackType: 'plucked' | 'piano' | 'wind' | 'brass' | 'bowed' | 'guitar' | 'timpani' | 'drum' | 'cymbal';
}

export const FFXIV_MIN_NOTE = 48; // C3
export const FFXIV_MAX_NOTE = 84; // C6
export const FULL_MIN_NOTE = 21; // A0
export const FULL_MAX_NOTE = 108; // C8

export const INSTRUMENT_CATEGORIES: readonly InstrumentCategory[] = [
  { id: 'strings_plucked', nameZh: '彈撥與鍵盤', nameEn: 'Plucked & Keys' },
  { id: 'winds', nameZh: '木管', nameEn: 'Winds' },
  { id: 'percussion', nameZh: '打擊樂', nameEn: 'Percussion' },
  { id: 'brass', nameZh: '銅管', nameEn: 'Brass' },
  { id: 'strings_bowed', nameZh: '弓弦', nameEn: 'Bowed Strings' },
  { id: 'electric_guitar', nameZh: '電吉他', nameEn: 'Electric Guitar' },
] as const;

export const FFXIV_INSTRUMENTS: readonly FfxivInstrument[] = [
  // 1. 彈撥與鍵盤 (Strings / Plucked & Keyboards)
  {
    id: 'harp',
    category: 'strings_plucked',
    nameZh: '豎琴',
    nameEn: 'Harp',
    gmProgram: 46,
    isDrum: false,
    fallbackType: 'plucked',
  },
  {
    id: 'piano',
    category: 'strings_plucked',
    nameZh: '鋼琴',
    nameEn: 'Piano',
    gmProgram: 0,
    isDrum: false,
    fallbackType: 'piano',
  },
  {
    id: 'lute',
    category: 'strings_plucked',
    nameZh: '魯特琴',
    nameEn: 'Lute',
    gmProgram: 24,
    isDrum: false,
    fallbackType: 'plucked',
  },
  {
    id: 'fiddle',
    category: 'strings_plucked',
    nameZh: '撥弦提琴',
    nameEn: 'Fiddle',
    gmProgram: 45,
    isDrum: false,
    fallbackType: 'plucked',
  },

  // 2. 木管 (Winds)
  {
    id: 'flute',
    category: 'winds',
    nameZh: '長笛',
    nameEn: 'Flute',
    gmProgram: 73,
    isDrum: false,
    fallbackType: 'wind',
  },
  {
    id: 'oboe',
    category: 'winds',
    nameZh: '雙簧管',
    nameEn: 'Oboe',
    gmProgram: 68,
    isDrum: false,
    fallbackType: 'wind',
  },
  {
    id: 'clarinet',
    category: 'winds',
    nameZh: '單簧管',
    nameEn: 'Clarinet',
    gmProgram: 71,
    isDrum: false,
    fallbackType: 'wind',
  },
  {
    id: 'fife',
    category: 'winds',
    nameZh: '橫笛',
    nameEn: 'Fife',
    gmProgram: 72,
    isDrum: false,
    fallbackType: 'wind',
  },
  {
    id: 'panpipes',
    category: 'winds',
    nameZh: '排笛',
    nameEn: 'Panpipes',
    gmProgram: 75,
    isDrum: false,
    fallbackType: 'wind',
  },

  // 3. 打擊樂 (Percussion)
  {
    id: 'timpani',
    category: 'percussion',
    nameZh: '定音鼓',
    nameEn: 'Timpani',
    gmProgram: 47,
    isDrum: false,
    fallbackType: 'timpani',
  },
  {
    id: 'bongo',
    category: 'percussion',
    nameZh: '邦哥鼓',
    nameEn: 'Bongo',
    gmProgram: 0,
    ffxivProgram: 96,
    isDrum: true,
    drumNotes: [61, 60, 64, 63, 62], // Low Bongo, Hi Bongo, Low Conga, Open Hi Conga, Mute Hi Conga
    fallbackType: 'drum',
  },
  {
    id: 'bass_drum',
    category: 'percussion',
    nameZh: '大鼓',
    nameEn: 'Bass Drum',
    gmProgram: 0,
    ffxivProgram: 97,
    isDrum: true,
    drumNotes: [35, 36], // Acoustic Bass Drum, Bass Drum 1
    fallbackType: 'drum',
  },
  {
    id: 'snare_drum',
    category: 'percussion',
    nameZh: '小鼓',
    nameEn: 'Snare Drum',
    gmProgram: 0,
    ffxivProgram: 98,
    isDrum: true,
    drumNotes: [38, 37, 40], // Acoustic Snare, Side Stick, Electric Snare
    fallbackType: 'drum',
  },
  {
    id: 'cymbal',
    category: 'percussion',
    nameZh: '鈸',
    nameEn: 'Cymbal',
    gmProgram: 0,
    ffxivProgram: 99,
    isDrum: true,
    drumNotes: [49, 57, 51, 55, 46], // Crash 1, Crash 2, Ride 1, Splash, Open Hi-Hat
    fallbackType: 'cymbal',
  },

  // 4. 銅管 (Brass)
  {
    id: 'trumpet',
    category: 'brass',
    nameZh: '小號',
    nameEn: 'Trumpet',
    gmProgram: 56,
    isDrum: false,
    fallbackType: 'brass',
  },
  {
    id: 'trombone',
    category: 'brass',
    nameZh: '長號',
    nameEn: 'Trombone',
    gmProgram: 57,
    isDrum: false,
    fallbackType: 'brass',
  },
  {
    id: 'tuba',
    category: 'brass',
    nameZh: '低音號',
    nameEn: 'Tuba',
    gmProgram: 58,
    isDrum: false,
    fallbackType: 'brass',
  },
  {
    id: 'horn',
    category: 'brass',
    nameZh: '法國號',
    nameEn: 'Horn',
    gmProgram: 60,
    isDrum: false,
    fallbackType: 'brass',
  },
  {
    id: 'saxophone',
    category: 'brass',
    nameZh: '薩克斯風',
    nameEn: 'Saxophone',
    gmProgram: 65,
    isDrum: false,
    fallbackType: 'brass',
  },

  // 5. 弓弦 (Bowed Strings)
  {
    id: 'violin',
    category: 'strings_bowed',
    nameZh: '小提琴',
    nameEn: 'Violin',
    gmProgram: 40,
    isDrum: false,
    fallbackType: 'bowed',
  },
  {
    id: 'viola',
    category: 'strings_bowed',
    nameZh: '中提琴',
    nameEn: 'Viola',
    gmProgram: 41,
    isDrum: false,
    fallbackType: 'bowed',
  },
  {
    id: 'cello',
    category: 'strings_bowed',
    nameZh: '大提琴',
    nameEn: 'Cello',
    gmProgram: 42,
    isDrum: false,
    fallbackType: 'bowed',
  },
  {
    id: 'double_bass',
    category: 'strings_bowed',
    nameZh: '低音提琴',
    nameEn: 'Double Bass',
    gmProgram: 43,
    isDrum: false,
    fallbackType: 'bowed',
  },

  // 6. 電吉他 (Electric Guitars)
  {
    id: 'guitar_overdriven',
    category: 'electric_guitar',
    nameZh: '電吉他：破音',
    nameEn: 'Electric Guitar: Overdriven',
    gmProgram: 29,
    isDrum: false,
    fallbackType: 'guitar',
  },
  {
    id: 'guitar_clean',
    category: 'electric_guitar',
    nameZh: '電吉他：清音',
    nameEn: 'Electric Guitar: Clean',
    gmProgram: 27,
    isDrum: false,
    fallbackType: 'guitar',
  },
  {
    id: 'guitar_muted',
    category: 'electric_guitar',
    nameZh: '電吉他：悶音',
    nameEn: 'Electric Guitar: Muted',
    gmProgram: 28,
    isDrum: false,
    fallbackType: 'guitar',
  },
  {
    id: 'guitar_power_chords',
    category: 'electric_guitar',
    nameZh: '電吉他：強力五和弦',
    nameEn: 'Electric Guitar: Power Chords',
    gmProgram: 30,
    isDrum: false,
    isPowerChord: true,
    fallbackType: 'guitar',
  },
  {
    id: 'guitar_special',
    category: 'electric_guitar',
    nameZh: '電吉他：特殊音效',
    nameEn: 'Electric Guitar: Special',
    gmProgram: 31,
    isDrum: false,
    fallbackType: 'guitar',
  },
] as const;

export const INSTRUMENT_MAP: ReadonlyMap<FfxivInstrumentId, FfxivInstrument> = new Map(
  FFXIV_INSTRUMENTS.map((inst) => [inst.id, inst])
);

export function isValidInstrumentId(id: string): id is FfxivInstrumentId {
  return INSTRUMENT_MAP.has(id as FfxivInstrumentId);
}

export function getInstrument(id: FfxivInstrumentId): FfxivInstrument {
  return INSTRUMENT_MAP.get(id) ?? FFXIV_INSTRUMENTS[0];
}

/**
 * Clamps or filters a MIDI note when FFXIV Classic 3-Octave mode (C3-C6) is active.
 * Returns null if strict filtering drops the note, or folds it into C3-C6 range.
 */
export function applyRangeLimit(
  midiNote: number,
  ffxivRangeMode: boolean,
  strategy: 'ignore' | 'fold' = 'ignore'
): number | null {
  const clamped = Math.max(0, Math.min(127, Math.round(midiNote)));
  if (!ffxivRangeMode) {
    return clamped;
  }
  if (clamped >= FFXIV_MIN_NOTE && clamped <= FFXIV_MAX_NOTE) {
    return clamped;
  }
  if (strategy === 'ignore') {
    return null;
  }
  let folded = clamped;
  while (folded < FFXIV_MIN_NOTE) folded += 12;
  while (folded > FFXIV_MAX_NOTE) folded -= 12;
  return folded;
}

export interface InstrumentMidiTarget {
  program: number;
  isDrum: boolean;
}

/**
 * Resolves the MIDI Bank/Program target for an FFXIV instrument.
 * When the native FFXIV Bard Performance bank is active, unpitched percussion
 * routes to its native Bank 0 key-zoned presets (P96-P99) instead of GM Bank 128.
 */
export function resolveInstrumentMidiTarget(
  instrumentId: FfxivInstrumentId,
  options?: { nativeFfxiv?: boolean }
): InstrumentMidiTarget {
  const inst = getInstrument(instrumentId);
  if (options?.nativeFfxiv && inst.ffxivProgram !== undefined) {
    return { program: inst.ffxivProgram, isDrum: false };
  }
  return { program: inst.gmProgram, isDrum: inst.isDrum };
}

/**
 * Resolves the actual MIDI note(s) to send to the synth for a given FFXIV instrument.
 * - On standard GM SoundFonts: Power Chords expands root -> [root, root+7, root+12] and drums map to GM drum notes.
 * - On the native FFXIV SoundFont: Power Chords samples already contain full power chords and drums use native key zones.
 */
export function expandInstrumentNotes(
  instrumentId: FfxivInstrumentId,
  midiNote: number,
  options?: { nativeFfxiv?: boolean }
): number[] {
  const inst = getInstrument(instrumentId);
  const note = Math.max(0, Math.min(127, Math.round(midiNote)));

  if (options?.nativeFfxiv) {
    if ((inst.isDrum && inst.ffxivProgram !== undefined) || inst.isPowerChord) {
      return [note];
    }
  }

  if (inst.isDrum && inst.drumNotes && inst.drumNotes.length > 0) {
    // Map pitch across the available drum variations smoothly
    const idx = Math.abs(note) % inst.drumNotes.length;
    return [inst.drumNotes[idx]];
  }

  if (inst.isPowerChord) {
    const notes = [note];
    if (note + 7 <= 127) notes.push(note + 7);
    if (note + 12 <= 127) notes.push(note + 12);
    return notes;
  }

  return [note];
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

export function midiNoteToName(midiNote: number): string {
  const n = Math.max(0, Math.min(127, Math.round(midiNote)));
  const octave = Math.floor(n / 12) - 1;
  return `${NOTE_NAMES[n % 12]}${octave}`;
}
