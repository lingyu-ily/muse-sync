import {
  SCORE_TRACK_COLORS,
  fifthsToKeyLabel,
  gmProgramToFfxivInstrument,
} from './scoreHelpers.js';
import type {
  JianpuMetadataSummary,
  ParsedScore,
  ScoreKeySignatureEvent,
  ScoreMeasure,
  ScoreNote,
  ScoreSourceFormat,
  ScoreTempoEvent,
  ScoreTimeSignatureEvent,
  ScoreTrack,
} from './score.js';

const STANDARD_PPQ = 480;
const MAX_MEASURES = 2000;
const DEGREE_TO_SEMITONE = [0, 2, 4, 5, 7, 9, 11] as const;

export const JIANPU_KEY_OPTIONS = [
  '1=C',
  '1=G',
  '1=D',
  '1=A',
  '1=E',
  '1=B',
  '1=#F',
  '1=F',
  '1=bB',
  '1=bE',
  '1=bA',
  '1=bD',
  '1=bG',
] as const;

export const JIANPU_TIME_SIGNATURE_OPTIONS = [
  '4/4',
  '3/4',
  '2/4',
  '6/8',
  '3/8',
  '2/2',
  '5/4',
  '9/8',
  '12/8',
] as const;

export const SAMPLE_JIANPU_TEXT = `title: 星光小夜曲 (範例)
key: 1=G
time: 4/4
tempo: 88

RH: | 3 5 6 5_ 3_ | 2 1 2 - | 3 5 6 1'_ 6_ | 5 - - 0 |
LH: | 1, 5, 1 5, | 5,, 2, 5, 2, | 6,, 3, 6, 3, | 5,, 2, 5, 0 |

RH: | 6 1' 2' 1'_ 6_ | 5 3 5 - | 3 2_ 1_ 2 3_ 2_ | 1 - - 0 |
LH: | 4,, 1, 4, 1, | 1, 5, 1 5, | 5,, 2, 5, 2, | (1, 5,) - - 0 |
`;

interface KeySpec {
  fifths: number;
  mode: 'major' | 'minor';
  keyLabel: string;
}

const MAJOR_KEY_MAP: Record<string, number> = {
  C: 0,
  G: 1,
  D: 2,
  A: 3,
  E: 4,
  B: 5,
  '#F': 6,
  'F#': 6,
  '#C': 7,
  'C#': 7,
  F: -1,
  bB: -2,
  Bb: -2,
  BB: -2,
  bE: -3,
  Eb: -3,
  BE: -3,
  bA: -4,
  Ab: -4,
  BA: -4,
  bD: -5,
  Db: -5,
  BD: -5,
  bG: -6,
  Gb: -6,
  BG: -6,
  bC: -7,
  Cb: -7,
  BC: -7,
};

const MINOR_TO_MAJOR_FIFTHS: Record<string, number> = {
  A: 0,
  E: 1,
  B: 2,
  '#F': 3,
  'F#': 3,
  '#C': 4,
  'C#': 4,
  '#G': 5,
  'G#': 5,
  '#D': 6,
  'D#': 6,
  D: -1,
  G: -2,
  C: -3,
  F: -4,
  bB: -5,
  Bb: -5,
  bE: -6,
  Eb: -6,
};

export function parseJianpuKeySpec(raw: string): KeySpec | null {
  const cleaned = raw
    .trim()
    .replace(/♯/g, '#')
    .replace(/♭/g, 'b')
    .replace(/\s+/g, ' ');
  if (!cleaned) return null;

  // Match "6=A" (minor key notation)
  const minorEq = cleaned.match(/^6\s*=\s*([#b]?[A-Ga-g][#b]?)$/);
  if (minorEq) {
    const token = normalizeKeyToken(minorEq[1]);
    const fifths = MINOR_TO_MAJOR_FIFTHS[token];
    if (fifths !== undefined) {
      return { fifths, mode: 'minor', keyLabel: `1=${fifthsToKeyLabel(fifths)}` };
    }
  }

  // Match "1=G", "1=bB", "1=#F minor", or bare "G", "bB", "Am"
  const m = cleaned.match(/^(?:1\s*=\s*)?([#b]?[A-Ga-g][#b]?)(?:\s*(m|min|minor|maj|major))?$/i);
  if (!m) return null;

  const rawToken = m[1];
  const modeToken = (m[2] ?? '').toLowerCase();
  const token = normalizeKeyToken(rawToken);
  const isMinor = modeToken === 'm' || modeToken === 'min' || modeToken === 'minor';

  if (isMinor) {
    const fifths = MINOR_TO_MAJOR_FIFTHS[token];
    if (fifths === undefined) return null;
    return { fifths, mode: 'minor', keyLabel: `1=${fifthsToKeyLabel(fifths)}` };
  }

  const fifths = MAJOR_KEY_MAP[token];
  if (fifths === undefined) return null;
  return { fifths, mode: 'major', keyLabel: `1=${fifthsToKeyLabel(fifths)}` };
}

function normalizeKeyToken(token: string): string {
  const t = token.trim();
  if (t.length === 1) return t.toUpperCase();
  if (t[0] === '#' || t[0] === 'b' || t[0] === 'B') {
    const prefix = t[0] === '#' ? '#' : 'b';
    return `${prefix}${t[1].toUpperCase()}`;
  }
  if (t[1] === '#' || t[1] === 'b' || t[1] === 'B') {
    const prefix = t[1] === '#' ? '#' : 'b';
    return `${prefix}${t[0].toUpperCase()}`;
  }
  return t.toUpperCase();
}

export function parseTimeSignatureSpec(raw: string): { numerator: number; denominator: number } | null {
  const m = raw.trim().match(/^(\d{1,2})\s*\/\s*(\d{1,2})$/);
  if (!m) return null;
  const numerator = Number(m[1]);
  const denominator = Number(m[2]);
  if (!Number.isInteger(numerator) || numerator < 1 || numerator > 16) return null;
  if (![2, 4, 8, 16].includes(denominator)) return null;
  return { numerator, denominator };
}

function keyFifthsToAnchorMidi(fifths: number): number {
  const clamped = Math.max(-7, Math.min(7, Math.round(fifths)));
  const tonicPc = (((clamped * 7) % 12) + 12) % 12;
  // Matches midiToJianpu() anchor in [A3(57)..G#4(68)]
  return tonicPc >= 9 ? 48 + tonicPc : 60 + tonicPc;
}

function degreeToMidi(
  degree: number,
  accidental: '' | '#' | 'b' | '=',
  octaveOffset: number,
  keyFifths: number
): number {
  const anchor = keyFifthsToAnchorMidi(keyFifths);
  const baseSemi = DEGREE_TO_SEMITONE[degree - 1] ?? 0;
  const accShift = accidental === '#' ? 1 : accidental === 'b' ? -1 : 0;
  const midi = anchor + baseSemi + accShift + octaveOffset * 12;
  return Math.max(21, Math.min(108, midi));
}

interface ParsedPitch {
  degree: number; // 0 = rest, 1..7 = note
  accidental: '' | '#' | 'b' | '=';
  octaveOffset: number;
}

interface BarNoteEvent {
  pitches: ParsedPitch[]; // empty or degree 0 => rest
  durationTicks: number;
  offsetTick: number;
  tieOut: boolean;
  gracePitches?: ParsedPitch[];
}

interface ParsedBar {
  lineNumber: number;
  barIndexInScore: number;
  hand: 'single' | 'rh' | 'lh';
  events: BarNoteEvent[];
  totalTicks: number;
  repeatStart: boolean;
  repeatEnd: boolean;
  keyFifths: number;
  keyMode: 'major' | 'minor';
  numerator: number;
  denominator: number;
  bpm: number;
}

export interface JianpuValidationIssue {
  line?: number;
  measure?: number;
  hand?: 'single' | 'rh' | 'lh';
  message: string;
}

export interface JianpuValidationResult {
  valid: boolean;
  title: string;
  keyLabel: string;
  fifths: number;
  mode: 'major' | 'minor';
  numerator: number;
  denominator: number;
  bpm: number;
  sourceMeasureCount: number;
  expandedMeasureCount: number;
  trackCount: number;
  estimatedDurationMs: number;
  errors: JianpuValidationIssue[];
  warnings: JianpuValidationIssue[];
}

export interface ParseJianpuOptions {
  id: string;
  fallbackTitle: string;
  sourceFormat: ScoreSourceFormat;
}

export interface ParseJianpuOutput {
  score: ParsedScore;
  summary: JianpuMetadataSummary;
  validation: JianpuValidationResult;
  normalizedText: string;
}

function parseSinglePitchToken(raw: string): {
  pitch: ParsedPitch;
  underlines: number;
  dots: number;
} | null {
  const s = raw
    .trim()
    .replace(/♯/g, '#')
    .replace(/♭/g, 'b')
    .replace(/♮/g, '=')
    .replace(/[’′`]/g, "'");
  const m = s.match(/^([#b=])?([0-7])([']+|[,]+)?(_{1,3})?(\.{1,2})?$/);
  if (!m) return null;

  const accidental = (m[1] ?? '') as '' | '#' | 'b' | '=';
  const degree = Number(m[2]);
  const octStr = m[3] ?? '';
  const octaveOffset = octStr.startsWith("'")
    ? Math.min(3, octStr.length)
    : octStr.startsWith(',')
      ? -Math.min(3, octStr.length)
      : 0;
  const underlines = m[4]?.length ?? 0;
  const dots = m[5]?.length ?? 0;

  return {
    pitch: { degree, accidental, octaveOffset },
    underlines,
    dots,
  };
}

function computeBaseDurationTicks(underlines: number, dots: number): number {
  let ticks = STANDARD_PPQ;
  if (underlines === 1) ticks = STANDARD_PPQ / 2; // 240
  else if (underlines === 2) ticks = STANDARD_PPQ / 4; // 120
  else if (underlines >= 3) ticks = STANDARD_PPQ / 8; // 60

  if (dots === 1) ticks = Math.round(ticks * 1.5);
  else if (dots >= 2) ticks = Math.round(ticks * 1.75);
  return ticks;
}

/**
 * Tokenizes a single measure string into structured tokens:
 * - `-` prolongation
 * - `~` tie
 * - `3[...]` triplet group
 * - `{...}` grace prefix
 * - `(...)` chord group with optional duration suffix
 * - bare note/rest tokens
 */
function tokenizeBarContent(
  content: string,
  lineNumber: number,
  errors: JianpuValidationIssue[]
): string[] {
  const tokens: string[] = [];
  let i = 0;
  const n = content.length;

  while (i < n) {
    const ch = content[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    // Triplet 3[...]
    if (ch === '3' && content[i + 1] === '[') {
      const end = content.indexOf(']', i + 2);
      if (end === -1) {
        errors.push({ line: lineNumber, message: `第 ${lineNumber} 行：三連音 3[...] 缺少結尾 ]` });
        return tokens;
      }
      tokens.push(content.slice(i, end + 1));
      i = end + 1;
      continue;
    }

    // Grace note {...} optionally attached directly to following note/chord
    if (ch === '{') {
      const end = content.indexOf('}', i + 1);
      if (end === -1) {
        errors.push({ line: lineNumber, message: `第 ${lineNumber} 行：倚音 {...} 缺少結尾 }` });
        return tokens;
      }
      tokens.push(content.slice(i, end + 1));
      i = end + 1;
      continue;
    }

    // Stacked chord (...)[_...][....]
    if (ch === '(') {
      const end = content.indexOf(')', i + 1);
      if (end === -1) {
        errors.push({ line: lineNumber, message: `第 ${lineNumber} 行：和弦 (...) 缺少結尾 )` });
        return tokens;
      }
      let j = end + 1;
      while (j < n && (content[j] === '_' || content[j] === '.')) j++;
      tokens.push(content.slice(i, j));
      i = j;
      continue;
    }

    // Standalone tie or prolongation dash
    if (ch === '~' || ch === '-') {
      tokens.push(ch);
      i++;
      continue;
    }

    // Regular token up to whitespace or structural char
    let j = i;
    while (j < n && !/[\s~(){}[\]|]/.test(content[j])) {
      if (j > i && content[j] === '-') break;
      j++;
    }
    if (j > i) {
      tokens.push(content.slice(i, j));
      i = j;
    } else {
      i++;
    }
  }

  return tokens;
}

function parseBarEvents(
  rawContent: string,
  lineNumber: number,
  errors: JianpuValidationIssue[]
): { events: BarNoteEvent[]; totalTicks: number; trailingTie: boolean } {
  const tokens = tokenizeBarContent(rawContent, lineNumber, errors);
  const events: BarNoteEvent[] = [];
  let cursorTick = 0;
  let pendingGrace: ParsedPitch[] | undefined;
  let trailingTie = false;

  const pushNoteToken = (tok: string, scaleNum: number, scaleDen: number) => {
    // Grace prefix
    if (tok.startsWith('{') && tok.endsWith('}')) {
      const inner = tok.slice(1, -1).trim();
      const parts = inner.split(/\s+/).filter(Boolean);
      const pitches: ParsedPitch[] = [];
      for (const p of parts) {
        const parsed = parseSinglePitchToken(p);
        if (parsed && parsed.pitch.degree > 0) {
          pitches.push(parsed.pitch);
        }
      }
      if (pitches.length > 0) {
        pendingGrace = pitches;
      }
      return;
    }

    // Tie marker
    if (tok === '~') {
      if (events.length > 0) {
        events[events.length - 1].tieOut = true;
      } else {
        trailingTie = true;
      }
      return;
    }

    // Prolongation dash: adds 1 quarter note beat (scaled if inside triplet)
    if (tok === '-') {
      const addTicks = Math.round((STANDARD_PPQ * scaleNum) / scaleDen);
      if (events.length > 0) {
        events[events.length - 1].durationTicks += addTicks;
      } else {
        events.push({
          pitches: [],
          durationTicks: addTicks,
          offsetTick: cursorTick,
          tieOut: false,
        });
      }
      cursorTick += addTicks;
      return;
    }

    // Triplet 3[...]
    if (tok.startsWith('3[') && tok.endsWith(']')) {
      const inner = tok.slice(2, -1);
      const innerTokens = tokenizeBarContent(inner, lineNumber, errors);
      for (const innerTok of innerTokens) {
        pushNoteToken(innerTok, 2, 3);
      }
      return;
    }

    // Stacked chord (...)[suffix]
    if (tok.startsWith('(')) {
      const closeIdx = tok.indexOf(')');
      const inner = tok.slice(1, closeIdx).trim();
      const suffix = tok.slice(closeIdx + 1);
      const suffixMatch = suffix.match(/^(_{1,3})?(\.{1,2})?$/);
      const outerUnderlines = suffixMatch?.[1]?.length ?? 0;
      const outerDots = suffixMatch?.[2]?.length ?? 0;

      const parts = inner.split(/\s+/).filter(Boolean);
      const chordPitches: ParsedPitch[] = [];
      let inheritedUnderlines = outerUnderlines;
      let inheritedDots = outerDots;

      for (const p of parts) {
        const parsed = parseSinglePitchToken(p);
        if (!parsed) {
          errors.push({ line: lineNumber, message: `第 ${lineNumber} 行：無法辨識和弦音符 "${p}"` });
          continue;
        }
        if (parsed.pitch.degree > 0) {
          chordPitches.push(parsed.pitch);
        }
        if (inheritedUnderlines === 0 && parsed.underlines > 0) {
          inheritedUnderlines = parsed.underlines;
        }
        if (inheritedDots === 0 && parsed.dots > 0) {
          inheritedDots = parsed.dots;
        }
      }

      const rawTicks = computeBaseDurationTicks(inheritedUnderlines, inheritedDots);
      const durTicks = Math.max(30, Math.round((rawTicks * scaleNum) / scaleDen));
      events.push({
        pitches: chordPitches,
        durationTicks: durTicks,
        offsetTick: cursorTick,
        tieOut: false,
        gracePitches: pendingGrace,
      });
      pendingGrace = undefined;
      cursorTick += durTicks;
      return;
    }

    // Standard single pitch or rest
    const parsed = parseSinglePitchToken(tok);
    if (!parsed) {
      errors.push({ line: lineNumber, message: `第 ${lineNumber} 行：無法辨識的簡譜符號 "${tok}"` });
      return;
    }
    const rawTicks = computeBaseDurationTicks(parsed.underlines, parsed.dots);
    const durTicks = Math.max(30, Math.round((rawTicks * scaleNum) / scaleDen));
    events.push({
      pitches: parsed.pitch.degree === 0 ? [] : [parsed.pitch],
      durationTicks: durTicks,
      offsetTick: cursorTick,
      tieOut: false,
      gracePitches: pendingGrace,
    });
    pendingGrace = undefined;
    cursorTick += durTicks;
  };

  for (const tok of tokens) {
    pushNoteToken(tok, 1, 1);
  }

  return { events, totalTicks: cursorTick, trailingTie };
}

interface RawBarSegment {
  content: string;
  repeatStart: boolean;
  repeatEnd: boolean;
}

function splitLineIntoBarSegments(lineBody: string): RawBarSegment[] {
  const tokenRegex = /:\|\|:|\|\|:|:\|\||\|\||\|/g;
  const pieces: Array<{ kind: 'sep' | 'text'; value: string }> = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(lineBody)) !== null) {
    if (match.index > lastIndex) {
      pieces.push({ kind: 'text', value: lineBody.slice(lastIndex, match.index) });
    }
    pieces.push({ kind: 'sep', value: match[0] });
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < lineBody.length) {
    pieces.push({ kind: 'text', value: lineBody.slice(lastIndex) });
  }

  const segments: RawBarSegment[] = [];
  let nextRepeatStart = false;

  for (const piece of pieces) {
    if (piece.kind === 'sep') {
      if (piece.value === ':||:' || piece.value === ':||') {
        if (segments.length > 0) {
          segments[segments.length - 1].repeatEnd = true;
        }
      }
      if (piece.value === '||:' || piece.value === ':||:') {
        nextRepeatStart = true;
      }
    } else {
      const trimmed = piece.value.trim();
      if (trimmed.length > 0) {
        segments.push({
          content: trimmed,
          repeatStart: nextRepeatStart,
          repeatEnd: false,
        });
        nextRepeatStart = false;
      }
    }
  }

  return segments;
}

function buildTickToMsConverter(tempos: ScoreTempoEvent[], ppq: number): (tick: number) => number {
  const sorted = [...tempos].sort((a, b) => a.tick - b.tick);
  if (sorted.length === 0) {
    sorted.push({ tick: 0, timeMs: 0, bpm: 120 });
  }
  let accMs = 0;
  for (let i = 0; i < sorted.length; i++) {
    if (i === 0) {
      sorted[i].timeMs = 0;
    } else {
      const prev = sorted[i - 1];
      const deltaTicks = Math.max(0, sorted[i].tick - prev.tick);
      accMs += (deltaTicks / ppq) * (60_000 / prev.bpm);
      sorted[i].timeMs = accMs;
    }
  }

  return (tick: number): number => {
    if (tick <= 0) return 0;
    let idx = 0;
    while (idx + 1 < sorted.length && sorted[idx + 1].tick <= tick) {
      idx++;
    }
    const seg = sorted[idx];
    return seg.timeMs + ((tick - seg.tick) / ppq) * (60_000 / seg.bpm);
  };
}

interface InternalParseState {
  title: string;
  initialKey: KeySpec;
  initialTime: { numerator: number; denominator: number };
  initialBpm: number;
  hasTwoHands: boolean;
  systemMeasures: Array<{
    sourceMeasureNumber: number;
    keyFifths: number;
    keyMode: 'major' | 'minor';
    numerator: number;
    denominator: number;
    bpm: number;
    repeatStart: boolean;
    repeatEnd: boolean;
    rh?: ParsedBar;
    lh?: ParsedBar;
  }>;
  errors: JianpuValidationIssue[];
  warnings: JianpuValidationIssue[];
}

function parseJianpuDocumentInternal(rawText: string, fallbackTitle = '未命名簡譜'): InternalParseState {
  const lines = rawText.replace(/\r\n?/g, '\n').split('\n');
  const errors: JianpuValidationIssue[] = [];
  const warnings: JianpuValidationIssue[] = [];

  let title = '';
  let curKey: KeySpec = { fifths: 0, mode: 'major', keyLabel: '1=C' };
  let curTime = { numerator: 4, denominator: 4 };
  let curBpm = 120;
  let initialKeyCaptured = false;
  let initialTimeCaptured = false;
  let initialBpmCaptured = false;
  let initialKey: KeySpec = { ...curKey };
  let initialTime = { ...curTime };
  let initialBpm = curBpm;

  let seenAnyMusic = false;
  let hasTwoHands = false;

  interface SystemRow {
    hand: 'single' | 'rh' | 'lh';
    lineNumber: number;
    bars: ParsedBar[];
  }

  const pendingSystemRows: SystemRow[] = [];
  const systemMeasures: InternalParseState['systemMeasures'] = [];

  const flushSystemRows = () => {
    if (pendingSystemRows.length === 0) return;

    // Pair consecutive RH/LH rows, or treat single rows individually
    let i = 0;
    while (i < pendingSystemRows.length) {
      const cur = pendingSystemRows[i];
      const next = pendingSystemRows[i + 1];

      if (
        (cur.hand === 'rh' && next?.hand === 'lh') ||
        (cur.hand === 'lh' && next?.hand === 'rh')
      ) {
        hasTwoHands = true;
        const rhRow = cur.hand === 'rh' ? cur : next;
        const lhRow = cur.hand === 'lh' ? cur : next;
        const barCount = Math.max(rhRow.bars.length, lhRow.bars.length);
        for (let b = 0; b < barCount; b++) {
          const rhBar = rhRow.bars[b];
          const lhBar = lhRow.bars[b];
          const metaBar = rhBar ?? lhBar;
          if (!metaBar) continue;
          const mNum = systemMeasures.length + 1;
          systemMeasures.push({
            sourceMeasureNumber: mNum,
            keyFifths: metaBar.keyFifths,
            keyMode: metaBar.keyMode,
            numerator: metaBar.numerator,
            denominator: metaBar.denominator,
            bpm: metaBar.bpm,
            repeatStart: Boolean(rhBar?.repeatStart || lhBar?.repeatStart),
            repeatEnd: Boolean(rhBar?.repeatEnd || lhBar?.repeatEnd),
            rh: rhBar,
            lh: lhBar,
          });
        }
        i += 2;
      } else {
        if (cur.hand === 'lh') hasTwoHands = true;
        for (const bar of cur.bars) {
          const mNum = systemMeasures.length + 1;
          systemMeasures.push({
            sourceMeasureNumber: mNum,
            keyFifths: bar.keyFifths,
            keyMode: bar.keyMode,
            numerator: bar.numerator,
            denominator: bar.denominator,
            bpm: bar.bpm,
            repeatStart: bar.repeatStart,
            repeatEnd: bar.repeatEnd,
            rh: cur.hand === 'lh' ? undefined : bar,
            lh: cur.hand === 'lh' ? bar : undefined,
          });
        }
        i += 1;
      }
    }

    pendingSystemRows.length = 0;
  };

  const applyDirective = (keyRaw: string, valueRaw: string, lineNumber: number): boolean => {
    const k = keyRaw.trim().toLowerCase();
    const v = valueRaw.trim();
    if (k === 'title' || k === '標題') {
      if (v) title = v;
      return true;
    }
    if (k === 'key' || k === '調號' || k === '调号') {
      const parsed = parseJianpuKeySpec(v);
      if (!parsed) {
        errors.push({ line: lineNumber, message: `第 ${lineNumber} 行：無法辨識調號 "${v}"（範例：1=G 或 1=bB）` });
      } else {
        curKey = parsed;
        if (!seenAnyMusic && !initialKeyCaptured) {
          initialKey = { ...parsed };
          initialKeyCaptured = true;
        }
      }
      return true;
    }
    if (k === 'time' || k === '拍號' || k === '拍号') {
      const parsed = parseTimeSignatureSpec(v);
      if (!parsed) {
        errors.push({ line: lineNumber, message: `第 ${lineNumber} 行：無法辨識拍號 "${v}"（範例：4/4、3/4、6/8）` });
      } else {
        curTime = parsed;
        if (!seenAnyMusic && !initialTimeCaptured) {
          initialTime = { ...parsed };
          initialTimeCaptured = true;
        }
      }
      return true;
    }
    if (k === 'tempo' || k === 'bpm' || k === '速度') {
      const m = v.match(/(\d+(?:\.\d+)?)/);
      const bpm = m ? Math.round(Number(m[1])) : NaN;
      if (!Number.isFinite(bpm) || bpm < 20 || bpm > 360) {
        errors.push({ line: lineNumber, message: `第 ${lineNumber} 行：速度 BPM 須介於 20–360（收到 "${v}"）` });
      } else {
        curBpm = bpm;
        if (!seenAnyMusic && !initialBpmCaptured) {
          initialBpm = bpm;
          initialBpmCaptured = true;
        }
      }
      return true;
    }
    return false;
  };

  for (let idx = 0; idx < lines.length; idx++) {
    const lineNumber = idx + 1;
    // Strip // comments and # comments (only when # is followed by space, #, or EOL so #4 sharp is safe)
    let line = lines[idx].replace(/\/\/.*$/, '');
    if (/^\s*#(?:\s|#|$)/.test(line)) {
      line = '';
    }
    line = line.trim();

    if (!line) {
      flushSystemRows();
      continue;
    }

    // Inline bracketed directives: [key: 1=A] [time: 3/4] [tempo: 96]
    if (/^\[[^\]]+\](\s*\[[^\]]+\])*$/.test(line)) {
      flushSystemRows();
      const matches = line.matchAll(/\[([^:\]]+)\s*:\s*([^\]]+)\]/g);
      for (const dm of matches) {
        applyDirective(dm[1], dm[2], lineNumber);
      }
      continue;
    }

    // Standalone key: value directive
    const dirMatch = line.match(/^(title|key|time|tempo|bpm|標題|調號|调号|拍號|拍号|速度)\s*[:：]\s*(.+)$/i);
    if (dirMatch) {
      flushSystemRows();
      applyDirective(dirMatch[1], dirMatch[2], lineNumber);
      continue;
    }

    // Music line (optional RH: / LH: / M: prefix)
    let hand: 'single' | 'rh' | 'lh' = 'single';
    let body = line;
    const prefixMatch = line.match(/^(RH|R|右手|LH|L|左手|M|V|旋律)\s*[:：]\s*(.*)$/i);
    if (prefixMatch) {
      const tag = prefixMatch[1].toUpperCase();
      if (tag === 'RH' || tag === 'R' || tag === '右手') hand = 'rh';
      else if (tag === 'LH' || tag === 'L' || tag === '左手') hand = 'lh';
      else hand = 'single';
      body = prefixMatch[2].trim();
    }

    // Support inline directive tags at start of music line: [key: 1=D] | 1 2 3 4 |
    while (body.startsWith('[')) {
      const close = body.indexOf(']');
      if (close === -1) break;
      const tag = body.slice(1, close);
      const kv = tag.match(/^([^:]+)\s*:\s*(.+)$/);
      if (!kv || !applyDirective(kv[1], kv[2], lineNumber)) break;
      body = body.slice(close + 1).trim();
    }

    if (!body) continue;

    if (!seenAnyMusic) {
      seenAnyMusic = true;
      if (!initialKeyCaptured) initialKey = { ...curKey };
      if (!initialTimeCaptured) initialTime = { ...curTime };
      if (!initialBpmCaptured) initialBpm = curBpm;
    }

    const segments = splitLineIntoBarSegments(body);
    if (segments.length === 0) continue;

    const parsedBars: ParsedBar[] = [];
    for (const seg of segments) {
      const { events, totalTicks, trailingTie } = parseBarEvents(seg.content, lineNumber, errors);
      if (trailingTie && parsedBars.length > 0) {
        const prevBar = parsedBars[parsedBars.length - 1];
        if (prevBar.events.length > 0) {
          prevBar.events[prevBar.events.length - 1].tieOut = true;
        }
      }
      parsedBars.push({
        lineNumber,
        barIndexInScore: 0,
        hand,
        events,
        totalTicks,
        repeatStart: seg.repeatStart,
        repeatEnd: seg.repeatEnd,
        keyFifths: curKey.fifths,
        keyMode: curKey.mode,
        numerator: curTime.numerator,
        denominator: curTime.denominator,
        bpm: curBpm,
      });
    }

    pendingSystemRows.push({ hand, lineNumber, bars: parsedBars });
  }

  flushSystemRows();

  // Check beat count mismatches per source measure (non-fatal warnings)
  for (const sm of systemMeasures) {
    const expectedQuarterBeats = sm.numerator * (4 / sm.denominator);
    const expectedTicks = Math.round(expectedQuarterBeats * STANDARD_PPQ);

    const checkHand = (bar: ParsedBar | undefined, label: string, hand: 'single' | 'rh' | 'lh') => {
      if (!bar || bar.events.length === 0) return;
      const diffTicks = Math.abs(bar.totalTicks - expectedTicks);
      if (diffTicks > 12) {
        const actualBeats = Number((bar.totalTicks / STANDARD_PPQ).toFixed(2));
        const expBeats = Number(expectedQuarterBeats.toFixed(2));
        warnings.push({
          line: bar.lineNumber,
          measure: sm.sourceMeasureNumber,
          hand,
          message: `第 ${sm.sourceMeasureNumber} 小節${label}：${actualBeats} / ${expBeats} 拍`,
        });
      }
    };

    if (hasTwoHands) {
      checkHand(sm.rh, '（右手）', 'rh');
      checkHand(sm.lh, '（左手）', 'lh');
    } else {
      checkHand(sm.rh, '', 'single');
    }
  }

  if (systemMeasures.length === 0 && errors.length === 0) {
    errors.push({ message: '尚未輸入任何有效簡譜小節（範例：| 1 2 3 5 | 6 5 - - |）' });
  }

  return {
    title: title || fallbackTitle,
    initialKey,
    initialTime,
    initialBpm,
    hasTwoHands,
    systemMeasures,
    errors,
    warnings,
  };
}

function expandRepeats<T extends { repeatStart: boolean; repeatEnd: boolean }>(measures: T[]): T[] {
  const expanded: T[] = [];
  let repeatStartIdx = 0;

  for (let i = 0; i < measures.length && expanded.length < MAX_MEASURES; i++) {
    const m = measures[i];
    if (m.repeatStart) {
      repeatStartIdx = i;
    }
    expanded.push(m);
    if (m.repeatEnd) {
      for (let j = repeatStartIdx; j <= i && expanded.length < MAX_MEASURES; j++) {
        expanded.push(measures[j]);
      }
      repeatStartIdx = i + 1;
    }
  }

  return expanded;
}

export function validateJianpuText(rawText: string, fallbackTitle = '未命名簡譜'): JianpuValidationResult {
  const state = parseJianpuDocumentInternal(rawText, fallbackTitle);
  const expanded = expandRepeats(state.systemMeasures);

  // Estimate duration
  let estMs = 0;
  let noteCount = 0;
  for (const m of expanded) {
    const expectedTicks = Math.max(
      STANDARD_PPQ / 2,
      Math.round(m.numerator * (4 / m.denominator) * STANDARD_PPQ)
    );
    const barTicks = Math.max(
      expectedTicks,
      m.rh?.totalTicks ?? 0,
      m.lh?.totalTicks ?? 0
    );
    estMs += (barTicks / STANDARD_PPQ) * (60_000 / m.bpm);
    for (const ev of m.rh?.events ?? []) noteCount += ev.pitches.length;
    for (const ev of m.lh?.events ?? []) noteCount += ev.pitches.length;
  }

  if (state.errors.length === 0 && noteCount === 0) {
    state.errors.push({ message: '簡譜中沒有任何有效音符（1–7）' });
  }

  const trackCount = state.hasTwoHands
    ? (expanded.some((m) => (m.rh?.events.some((e) => e.pitches.length > 0) ?? false)) ? 1 : 0) +
      (expanded.some((m) => (m.lh?.events.some((e) => e.pitches.length > 0) ?? false)) ? 1 : 0)
    : noteCount > 0
      ? 1
      : 0;

  return {
    valid: state.errors.length === 0,
    title: state.title,
    keyLabel: state.initialKey.keyLabel,
    fifths: state.initialKey.fifths,
    mode: state.initialKey.mode,
    numerator: state.initialTime.numerator,
    denominator: state.initialTime.denominator,
    bpm: state.initialBpm,
    sourceMeasureCount: state.systemMeasures.length,
    expandedMeasureCount: expanded.length,
    trackCount: Math.max(1, trackCount),
    estimatedDurationMs: Math.round(estMs),
    errors: state.errors,
    warnings: state.warnings,
  };
}

export function parseJianpuText(rawText: string, options: ParseJianpuOptions): ParseJianpuOutput {
  const state = parseJianpuDocumentInternal(rawText, options.fallbackTitle);
  const validation = validateJianpuText(rawText, options.fallbackTitle);

  if (state.errors.length > 0) {
    throw new Error(state.errors[0].message);
  }

  const expanded = expandRepeats(state.systemMeasures);
  if (expanded.length === 0) {
    throw new Error('簡譜中沒有偵測到任何有效小節');
  }

  const timeSignatures: ScoreTimeSignatureEvent[] = [];
  const keySignatures: ScoreKeySignatureEvent[] = [];
  const tempos: ScoreTempoEvent[] = [];
  const measureStartTicks: number[] = [];
  const measureDurTicks: number[] = [];

  let runningTick = 0;
  let lastNum = -1;
  let lastDen = -1;
  let lastFifths = 999;
  let lastMode: 'major' | 'minor' = 'major';
  let lastBpm = -1;

  for (let i = 0; i < expanded.length; i++) {
    const m = expanded[i];
    measureStartTicks.push(runningTick);
    const expectedTicks = Math.max(
      STANDARD_PPQ / 2,
      Math.round(m.numerator * (4 / m.denominator) * STANDARD_PPQ)
    );
    const durTicks = Math.max(
      expectedTicks,
      m.rh?.totalTicks ?? 0,
      m.lh?.totalTicks ?? 0
    );
    measureDurTicks.push(durTicks);

    if (m.numerator !== lastNum || m.denominator !== lastDen) {
      timeSignatures.push({
        tick: runningTick,
        measure: i + 1,
        numerator: m.numerator,
        denominator: m.denominator,
      });
      lastNum = m.numerator;
      lastDen = m.denominator;
    }

    if (m.keyFifths !== lastFifths || m.keyMode !== lastMode) {
      keySignatures.push({
        tick: runningTick,
        measure: i + 1,
        fifths: m.keyFifths,
        mode: m.keyMode,
      });
      lastFifths = m.keyFifths;
      lastMode = m.keyMode;
    }

    if (m.bpm !== lastBpm) {
      tempos.push({ tick: runningTick, timeMs: 0, bpm: m.bpm });
      lastBpm = m.bpm;
    }

    runningTick += durTicks;
  }

  const tickToMs = buildTickToMsConverter(tempos, STANDARD_PPQ);

  const measures: ScoreMeasure[] = expanded.map((m, i) => {
    const startTick = measureStartTicks[i];
    const endTick = startTick + measureDurTicks[i];
    return {
      index: i,
      number: i + 1,
      startTick,
      endTick,
      startMs: tickToMs(startTick),
      endMs: tickToMs(endTick),
      numerator: m.numerator,
      denominator: m.denominator,
      fifths: m.keyFifths,
      mode: m.keyMode,
    };
  });

  interface RawTrackNote {
    midi: number;
    startTick: number;
    durationTicks: number;
    measure: number;
    beatInMeasure: number;
    staff: 1 | 2;
    tieOut: boolean;
    velocity: number;
  }

  const buildTrackNotes = (hand: 'rh' | 'lh'): RawTrackNote[] => {
    const rawNotes: RawTrackNote[] = [];
    for (let i = 0; i < expanded.length; i++) {
      const m = expanded[i];
      const bar = hand === 'rh' ? m.rh : m.lh;
      if (!bar) continue;
      const mStart = measureStartTicks[i];

      for (const ev of bar.events) {
        if (ev.pitches.length === 0) continue;

        let mainOffset = ev.offsetTick;
        let mainDuration = ev.durationTicks;

        // Emit leading grace notes cleanly stealing a tiny fraction from main onset
        if (ev.gracePitches && ev.gracePitches.length > 0) {
          const graceStep = Math.min(60, Math.max(30, Math.floor(ev.durationTicks / (ev.gracePitches.length * 4))));
          const totalGrace = graceStep * ev.gracePitches.length;
          if (totalGrace < ev.durationTicks - 30) {
            ev.gracePitches.forEach((gp, gIdx) => {
              const gStart = mStart + ev.offsetTick + gIdx * graceStep;
              rawNotes.push({
                midi: degreeToMidi(gp.degree, gp.accidental, gp.octaveOffset, m.keyFifths),
                startTick: gStart,
                durationTicks: graceStep,
                measure: i + 1,
                beatInMeasure: (ev.offsetTick + gIdx * graceStep) / STANDARD_PPQ,
                staff: hand === 'lh' ? 2 : 1,
                tieOut: false,
                velocity: 78,
              });
            });
            mainOffset += totalGrace;
            mainDuration -= totalGrace;
          }
        }

        for (const p of ev.pitches) {
          rawNotes.push({
            midi: degreeToMidi(p.degree, p.accidental, p.octaveOffset, m.keyFifths),
            startTick: mStart + mainOffset,
            durationTicks: Math.max(30, mainDuration),
            measure: i + 1,
            beatInMeasure: mainOffset / STANDARD_PPQ,
            staff: hand === 'lh' ? 2 : 1,
            tieOut: ev.tieOut,
            velocity: hand === 'lh' ? 84 : 96,
          });
        }
      }
    }

    // Merge tied consecutive notes of the same pitch into one sustained note
    rawNotes.sort((a, b) => a.startTick - b.startTick || a.midi - b.midi);
    const merged: RawTrackNote[] = [];
    const activeTiesByMidi = new Map<number, RawTrackNote>();

    for (const rn of rawNotes) {
      const prevTied = activeTiesByMidi.get(rn.midi);
      if (prevTied && Math.abs(prevTied.startTick + prevTied.durationTicks - rn.startTick) <= 15) {
        prevTied.durationTicks += rn.durationTicks;
        prevTied.tieOut = rn.tieOut;
        if (!rn.tieOut) {
          activeTiesByMidi.delete(rn.midi);
        }
        continue;
      }

      const copy = { ...rn };
      merged.push(copy);
      if (copy.tieOut) {
        activeTiesByMidi.set(copy.midi, copy);
      } else {
        activeTiesByMidi.delete(copy.midi);
      }
    }

    return merged;
  };

  const trackSpecs: Array<{ name: string; staff: 1 | 2; notes: RawTrackNote[] }> = state.hasTwoHands
    ? [
        { name: '右手 (主旋律)', staff: 1, notes: buildTrackNotes('rh') },
        { name: '左手 (伴奏)', staff: 2, notes: buildTrackNotes('lh') },
      ]
    : [{ name: '主旋律 (簡譜)', staff: 1, notes: buildTrackNotes('rh') }];

  const tracks: ScoreTrack[] = [];
  let noteCounter = 0;
  let maxEndMs = measures[measures.length - 1]?.endMs ?? 0;

  for (const spec of trackSpecs) {
    if (spec.notes.length === 0) continue;
    const trackId = `track-${tracks.length}`;
    let minNote = 127;
    let maxNote = 0;
    const notes: ScoreNote[] = [];

    for (const rn of spec.notes) {
      const startMs = tickToMs(rn.startTick);
      const endMs = tickToMs(rn.startTick + rn.durationTicks);
      const durationMs = Math.max(40, endMs - startMs);
      if (endMs > maxEndMs) maxEndMs = endMs;
      if (rn.midi < minNote) minNote = rn.midi;
      if (rn.midi > maxNote) maxNote = rn.midi;

      notes.push({
        id: `n-${++noteCounter}`,
        trackId,
        midi: rn.midi,
        velocity: rn.velocity,
        startTick: rn.startTick,
        durationTicks: rn.durationTicks,
        startMs,
        durationMs,
        measure: rn.measure,
        beatInMeasure: rn.beatInMeasure,
        staff: spec.staff,
        voice: 1,
      });
    }

    tracks.push({
      id: trackId,
      index: tracks.length,
      name: spec.name,
      gmProgram: 0,
      suggestedInstrument: gmProgramToFfxivInstrument(0, false),
      isDrum: false,
      channel: tracks.length,
      color: SCORE_TRACK_COLORS[tracks.length % SCORE_TRACK_COLORS.length],
      minNote,
      maxNote,
      noteCount: notes.length,
      hasGrandStaff: false,
      notes,
    });
  }

  if (tracks.length === 0) {
    throw new Error('簡譜中沒有偵測到任何有效音符');
  }

  const score: ParsedScore = {
    id: options.id,
    title: state.title.trim() || options.fallbackTitle,
    sourceFormat: options.sourceFormat,
    ppq: STANDARD_PPQ,
    durationMs: Math.max(1000, maxEndMs),
    totalMeasures: measures.length,
    defaultBpm: tempos[0]?.bpm ?? 120,
    tempos,
    timeSignatures,
    keySignatures,
    measures,
    tracks,
  };

  const summary: JianpuMetadataSummary = {
    keyLabel: state.initialKey.keyLabel,
    timeSignature: `${state.initialTime.numerator}/${state.initialTime.denominator}`,
    bpm: state.initialBpm,
    trackCount: tracks.length,
    warnings: state.warnings.slice(0, 8).map((w) => w.message),
  };

  return {
    score,
    summary,
    validation,
    normalizedText: rawText.replace(/\r\n?/g, '\n').trim() + '\n',
  };
}

/**
 * Updates or inserts header directives (title/key/time/tempo) at the top of a Jianpu text document
 * while preserving all music lines and comments below.
 */
export function updateJianpuHeader(
  rawText: string,
  header: { title?: string; key?: string; time?: string; tempo?: number }
): string {
  const lines = rawText.replace(/\r\n?/g, '\n').split('\n');
  const seen = { title: false, key: false, time: false, tempo: false };
  const result: string[] = [];
  let inHeaderBlock = true;

  for (const line of lines) {
    const trimmed = line.trim();
    if (inHeaderBlock) {
      const m = trimmed.match(/^(title|key|time|tempo|bpm|標題|調號|调号|拍號|拍号|速度)\s*[:：]\s*(.*)$/i);
      if (m) {
        const k = m[1].toLowerCase();
        if ((k === 'title' || k === '標題') && header.title !== undefined) {
          if (!seen.title) {
            result.push(`title: ${header.title.trim()}`);
            seen.title = true;
          }
          continue;
        }
        if ((k === 'key' || k === '調號' || k === '调号') && header.key !== undefined) {
          if (!seen.key) {
            result.push(`key: ${header.key.trim()}`);
            seen.key = true;
          }
          continue;
        }
        if ((k === 'time' || k === '拍號' || k === '拍号') && header.time !== undefined) {
          if (!seen.time) {
            result.push(`time: ${header.time.trim()}`);
            seen.time = true;
          }
          continue;
        }
        if ((k === 'tempo' || k === 'bpm' || k === '速度') && header.tempo !== undefined) {
          if (!seen.tempo) {
            result.push(`tempo: ${Math.round(header.tempo)}`);
            seen.tempo = true;
          }
          continue;
        }
        result.push(line);
        continue;
      }
      if (trimmed !== '' && !trimmed.startsWith('//') && !/^#(?:\s|#|$)/.test(trimmed)) {
        inHeaderBlock = false;
      }
    }
    result.push(line);
  }

  const prepend: string[] = [];
  if (header.title !== undefined && !seen.title && header.title.trim()) {
    prepend.push(`title: ${header.title.trim()}`);
  }
  if (header.key !== undefined && !seen.key && header.key.trim()) {
    prepend.push(`key: ${header.key.trim()}`);
  }
  if (header.time !== undefined && !seen.time && header.time.trim()) {
    prepend.push(`time: ${header.time.trim()}`);
  }
  if (header.tempo !== undefined && !seen.tempo && Number.isFinite(header.tempo)) {
    prepend.push(`tempo: ${Math.round(header.tempo)}`);
  }

  if (prepend.length > 0) {
    return [...prepend, '', ...result].join('\n').replace(/\n{3,}/g, '\n\n');
  }
  return result.join('\n');
}
