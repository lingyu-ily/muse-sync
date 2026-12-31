import { applyRangeLimit, type ParsedScore, type ScoreMeasure, type ScoreNote } from '@muse-sync/shared';

export interface QuantizedNoteItem {
  noteId: string;
  rawMidi: number;
  targetMidi: number;
  folded: boolean;
  trackId: string;
  color: string;
  startMs: number;
  endMs: number;
}

export interface QuantizedSlotEvent {
  /** Start position in 16th-note units within the measure (0-based) */
  startSixteenth: number;
  /** Duration in 16th-note units (1, 2, 3, 4, 6, 8, 12, 16) */
  durationSixteenths: number;
  /** VexFlow duration string ('16', '8', '8d', 'q', 'qd', 'h', 'hd', 'w') */
  vexDuration: string;
  dots: number;
  isRest: boolean;
  notes: QuantizedNoteItem[];
  startMs: number;
  endMs: number;
}

const VALID_SIXTEENTH_SIZES: ReadonlyArray<{ len: number; vex: string; dots: number }> = [
  { len: 16, vex: 'w', dots: 0 },
  { len: 12, vex: 'hd', dots: 1 },
  { len: 8, vex: 'h', dots: 0 },
  { len: 6, vex: 'qd', dots: 1 },
  { len: 4, vex: 'q', dots: 0 },
  { len: 3, vex: '8d', dots: 1 },
  { len: 2, vex: '8', dots: 0 },
  { len: 1, vex: '16', dots: 0 },
];

export interface IndexedMeasureNote {
  note: ScoreNote;
  trackId: string;
  color: string;
}

/**
 * Pre-buckets selected tracks' notes by 1-based measure number in O(N),
 * avoiding O(measures * notes) scans when rendering large scores.
 */
export function indexNotesByMeasure(
  score: ParsedScore,
  selectedTrackIds: string[]
): Map<number, IndexedMeasureNote[]> {
  const trackSet = new Set(selectedTrackIds);
  const byMeasure = new Map<number, IndexedMeasureNote[]>();

  for (const track of score.tracks) {
    if (trackSet.size > 0 && !trackSet.has(track.id)) continue;
    for (const note of track.notes) {
      let bucket = byMeasure.get(note.measure);
      if (!bucket) {
        bucket = [];
        byMeasure.set(note.measure, bucket);
      }
      bucket.push({ note, trackId: track.id, color: track.color });
    }
  }

  return byMeasure;
}

export function decomposeSixteenths(total: number): Array<{ len: number; vex: string; dots: number }> {
  const out: Array<{ len: number; vex: string; dots: number }> = [];
  let remaining = Math.max(0, Math.round(total));
  while (remaining > 0) {
    const match = VALID_SIXTEENTH_SIZES.find((d) => d.len <= remaining) ?? VALID_SIXTEENTH_SIZES[VALID_SIXTEENTH_SIZES.length - 1];
    out.push(match);
    remaining -= match.len;
  }
  return out;
}

/**
 * Quantizes notes inside a single measure and staff onto a clean 16th-note grid
 * with exact measure-length rest filling for both VexFlow Staff and Jianpu views.
 */
export function quantizeMeasure(
  score: ParsedScore,
  measure: ScoreMeasure,
  selectedTrackIds: string[],
  staffFilter: 1 | 2 | 'all',
  ffxivRangeMode: boolean,
  indexedNotes?: ReadonlyArray<IndexedMeasureNote>
): QuantizedSlotEvent[] {
  const measureSixteenths = Math.max(4, Math.round(measure.numerator * (16 / measure.denominator)));
  const measureDurMs = Math.max(100, measure.endMs - measure.startMs);
  const measureTicks = Math.max(1, measure.endTick - measure.startTick);

  // Bucket notes by quantized 16th-note onset
  const buckets = new Map<number, { notes: QuantizedNoteItem[]; maxDurSixteenths: number }>();

  const ingest = (n: ScoreNote, trackId: string, color: string) => {
    if (staffFilter !== 'all' && n.staff !== staffFilter) return;

    const relTick = Math.max(0, n.startTick - measure.startTick);
    let slot = Math.round((relTick / measureTicks) * measureSixteenths);
    if (slot >= measureSixteenths) slot = measureSixteenths - 1;

    const rawDurSlots = Math.max(1, Math.round((n.durationTicks / measureTicks) * measureSixteenths));
    const targetMidi = applyRangeLimit(n.midi, ffxivRangeMode, 'fold') ?? n.midi;
    const item: QuantizedNoteItem = {
      noteId: n.id,
      rawMidi: n.midi,
      targetMidi,
      folded: targetMidi !== n.midi,
      trackId,
      color,
      startMs: n.startMs,
      endMs: n.startMs + n.durationMs,
    };

    const existing = buckets.get(slot);
    if (!existing) {
      buckets.set(slot, { notes: [item], maxDurSixteenths: rawDurSlots });
    } else {
      if (!existing.notes.some((x) => x.targetMidi === item.targetMidi)) {
        existing.notes.push(item);
      }
      existing.maxDurSixteenths = Math.max(existing.maxDurSixteenths, rawDurSlots);
    }
  };

  if (indexedNotes) {
    for (const entry of indexedNotes) {
      ingest(entry.note, entry.trackId, entry.color);
    }
  } else {
    const trackSet = new Set(selectedTrackIds);
    for (const track of score.tracks) {
      if (trackSet.size > 0 && !trackSet.has(track.id)) continue;
      for (const n of track.notes) {
        if (n.measure !== measure.number) continue;
        ingest(n, track.id, track.color);
      }
    }
  }

  const slotMs = measureDurMs / measureSixteenths;
  const events: QuantizedSlotEvent[] = [];

  if (buckets.size === 0) {
    // Full measure rest
    let cursor = 0;
    for (const part of decomposeSixteenths(measureSixteenths)) {
      events.push({
        startSixteenth: cursor,
        durationSixteenths: part.len,
        vexDuration: `${part.vex}r`,
        dots: part.dots,
        isRest: true,
        notes: [],
        startMs: measure.startMs + cursor * slotMs,
        endMs: measure.startMs + (cursor + part.len) * slotMs,
      });
      cursor += part.len;
    }
    return events;
  }

  const sortedSlots = Array.from(buckets.keys()).sort((a, b) => a - b);
  let cursor = 0;

  for (let i = 0; i < sortedSlots.length; i++) {
    const slot = sortedSlots[i];
    if (slot > cursor) {
      // Fill gap with rests
      let gapCursor = cursor;
      for (const part of decomposeSixteenths(slot - cursor)) {
        events.push({
          startSixteenth: gapCursor,
          durationSixteenths: part.len,
          vexDuration: `${part.vex}r`,
          dots: part.dots,
          isRest: true,
          notes: [],
          startMs: measure.startMs + gapCursor * slotMs,
          endMs: measure.startMs + (gapCursor + part.len) * slotMs,
        });
        gapCursor += part.len;
      }
      cursor = slot;
    }

    const nextSlot = i + 1 < sortedSlots.length ? sortedSlots[i + 1] : measureSixteenths;
    const maxAvail = Math.max(1, nextSlot - cursor);
    const bucket = buckets.get(slot)!;
    bucket.notes.sort((a, b) => a.targetMidi - b.targetMidi);

    // Clamp note duration to available space before next onset, snap to clean rhythmic figure
    const desired = Math.min(maxAvail, Math.max(1, bucket.maxDurSixteenths));
    const chosen = VALID_SIXTEENTH_SIZES.find((d) => d.len <= desired) ?? VALID_SIXTEENTH_SIZES[VALID_SIXTEENTH_SIZES.length - 1];

    events.push({
      startSixteenth: cursor,
      durationSixteenths: chosen.len,
      vexDuration: chosen.vex,
      dots: chosen.dots,
      isRest: false,
      notes: bucket.notes,
      startMs: measure.startMs + cursor * slotMs,
      endMs: measure.startMs + (cursor + chosen.len) * slotMs,
    });
    cursor += chosen.len;
  }

  if (cursor < measureSixteenths) {
    let tailCursor = cursor;
    for (const part of decomposeSixteenths(measureSixteenths - cursor)) {
      events.push({
        startSixteenth: tailCursor,
        durationSixteenths: part.len,
        vexDuration: `${part.vex}r`,
        dots: part.dots,
        isRest: true,
        notes: [],
        startMs: measure.startMs + tailCursor * slotMs,
        endMs: measure.startMs + (tailCursor + part.len) * slotMs,
      });
      tailCursor += part.len;
    }
  }

  return events;
}

const SHARP_VEX_NAMES = ['c', 'c#', 'd', 'd#', 'e', 'f', 'f#', 'g', 'g#', 'a', 'a#', 'b'] as const;
const FLAT_VEX_NAMES = ['c', 'db', 'd', 'eb', 'e', 'f', 'gb', 'g', 'ab', 'a', 'bb', 'b'] as const;

export function midiToVexKey(
  midi: number,
  preferFlat: boolean,
  fifths = 0
): { key: string; accidental: '#' | 'b' | null } {
  const clamped = Math.max(21, Math.min(108, Math.round(midi)));
  let octave = Math.floor(clamped / 12) - 1;
  const pc = clamped % 12;

  // Handle enharmonic spellings in extreme key signatures (F#, C#, Gb, Cb)
  if (fifths >= 6 && pc === 5) {
    return { key: `e#/${octave}`, accidental: '#' };
  }
  if (fifths >= 7 && pc === 0) {
    return { key: `b#/${octave - 1}`, accidental: '#' };
  }
  if (fifths <= -6 && pc === 11) {
    return { key: `cb/${octave + 1}`, accidental: 'b' };
  }
  if (fifths <= -7 && pc === 4) {
    return { key: `fb/${octave}`, accidental: 'b' };
  }

  const name = preferFlat ? FLAT_VEX_NAMES[pc] : SHARP_VEX_NAMES[pc];
  const accidental: '#' | 'b' | null = name.includes('#') ? '#' : name.includes('b') ? 'b' : null;
  return { key: `${name}/${octave}`, accidental };
}

const FIFTHS_TO_VEX_MAJOR: Record<number, string> = {
  [-7]: 'Cb',
  [-6]: 'Gb',
  [-5]: 'Db',
  [-4]: 'Ab',
  [-3]: 'Eb',
  [-2]: 'Bb',
  [-1]: 'F',
  0: 'C',
  1: 'G',
  2: 'D',
  3: 'A',
  4: 'E',
  5: 'B',
  6: 'F#',
  7: 'C#',
};

export function fifthsToVexKeySpec(fifths: number): string {
  const clamped = Math.max(-7, Math.min(7, Math.round(fifths)));
  return FIFTHS_TO_VEX_MAJOR[clamped] ?? 'C';
}

/**
 * Determines whether the currently selected tracks should render as a Grand Staff (treble + bass)
 * or a single staff (treble or bass).
 */
export function resolveStaffMode(
  score: ParsedScore,
  selectedTrackIds: string[]
): { mode: 'grand' | 'treble' | 'bass' } {
  const set = new Set(selectedTrackIds);
  const activeTracks = score.tracks.filter((t) => set.size === 0 || set.has(t.id));
  if (activeTracks.length === 0) return { mode: 'treble' };

  if (activeTracks.some((t) => t.hasGrandStaff)) {
    return { mode: 'grand' };
  }

  let hasStaff1 = false;
  let hasStaff2 = false;
  let minMidi = 127;
  let maxMidi = 0;

  for (const t of activeTracks) {
    if (t.minNote < minMidi) minMidi = t.minNote;
    if (t.maxNote > maxMidi) maxMidi = t.maxNote;
    for (const n of t.notes as ScoreNote[]) {
      if (n.staff === 2) hasStaff2 = true;
      else hasStaff1 = true;
    }
  }

  if (hasStaff1 && hasStaff2) return { mode: 'grand' };
  if (maxMidi < 58 || (hasStaff2 && !hasStaff1)) return { mode: 'bass' };
  if (maxMidi - minMidi > 22 && minMidi < 55 && maxMidi > 64) return { mode: 'grand' };
  return { mode: 'treble' };
}
