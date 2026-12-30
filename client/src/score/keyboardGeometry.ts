export const BLACK_NOTE_CLASSES = new Set([1, 3, 6, 8, 10]);

export interface KeySlot {
  note: number;
  isBlack: boolean;
  /** Left position in percentage (0..100) */
  leftPct: number;
  /** Width in percentage (0..100) */
  widthPct: number;
  whiteIndex: number;
}

export interface KeyboardLayoutGeometry {
  minNote: number;
  maxNote: number;
  whiteKeys: number[];
  blackKeys: Array<{ note: number; whiteIndex: number; leftPct: number; widthPct: number }>;
  whiteWidthPct: number;
  byNote: Map<number, KeySlot>;
  minWidthPx: number;
}

/**
 * Computes exact horizontal percentage layout for 61-key (C2..C7) or 88-key (A0..C8) keyboards.
 * Shared verbatim by VirtualKeyboard and WaterfallCanvas so falling notes align pixel-for-pixel.
 */
export function computeKeyLayout(full88: boolean): KeyboardLayoutGeometry {
  const minNote = full88 ? 21 : 36;
  const maxNote = full88 ? 108 : 96;
  const whiteKeys: number[] = [];
  const rawBlacks: Array<{ note: number; whiteIndex: number }> = [];

  let whiteCount = 0;
  for (let n = minNote; n <= maxNote; n++) {
    if (BLACK_NOTE_CLASSES.has(n % 12)) {
      rawBlacks.push({ note: n, whiteIndex: Math.max(0, whiteCount - 1) });
    } else {
      whiteKeys.push(n);
      whiteCount++;
    }
  }

  const whiteWidthPct = 100 / whiteKeys.length;
  const byNote = new Map<number, KeySlot>();

  whiteKeys.forEach((note, idx) => {
    byNote.set(note, {
      note,
      isBlack: false,
      leftPct: idx * whiteWidthPct,
      widthPct: whiteWidthPct,
      whiteIndex: idx,
    });
  });

  const blackKeys = rawBlacks.map(({ note, whiteIndex }) => {
    const leftPct = (whiteIndex + 1) * whiteWidthPct - whiteWidthPct * 0.34;
    const widthPct = whiteWidthPct * 0.68;
    byNote.set(note, {
      note,
      isBlack: true,
      leftPct,
      widthPct,
      whiteIndex,
    });
    return { note, whiteIndex, leftPct, widthPct };
  });

  return {
    minNote,
    maxNote,
    whiteKeys,
    blackKeys,
    whiteWidthPct,
    byNote,
    minWidthPx: full88 ? 1180 : 780,
  };
}
