import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  fifthsToKeyLabel,
  findMeasureAtMs,
  midiNoteToName,
  type ParsedScore,
  type ScoreMeasure,
} from '@muse-sync/shared';
import {
  Accidental,
  Annotation,
  BarlineType,
  Beam,
  Dot,
  Formatter,
  Renderer,
  Stave,
  StaveConnector,
  StaveNote,
  Voice,
} from 'vexflow';
import { getKeyHintForMidiNote, type KeybindingConfig } from '../../input/keyboardMap.js';
import {
  fifthsToVexKeySpec,
  indexNotesByMeasure,
  midiToVexKey,
  quantizeMeasure,
  resolveStaffMode,
  type IndexedMeasureNote,
  type QuantizedSlotEvent,
} from '../../score/notationQuantizer.js';

export interface StaffViewProps {
  score: ParsedScore;
  selectedTrackIds: string[];
  getPlayheadMs: () => number;
  ffxivRangeMode: boolean;
  showNoteNames: boolean;
  showKeyHints: boolean;
  keybindings: KeybindingConfig;
  baseOctave: number;
  transpose: number;
  paperTheme: 'dark' | 'parchment';
  loopEnabled: boolean;
  loopStartMeasure: number;
  loopEndMeasure: number;
  onSeekMeasure: (measureNumber: number) => void;
}

interface SystemDef {
  index: number;
  measures: ScoreMeasure[];
  startMs: number;
  endMs: number;
}

interface MeasureSlotLayout {
  measure: ScoreMeasure;
  x: number;
  width: number;
  showClef: boolean;
  showKeySig: boolean;
  showTimeSig: boolean;
  isFirstInSystem: boolean;
  isLastInScore: boolean;
}

interface PlayheadAnchor {
  timeMs: number;
  x: number;
}

interface NoteHighlightHandle {
  startMs: number;
  endMs: number;
  el: SVGElement;
}

interface MeasureHitBox {
  measureNumber: number;
  x: number;
  width: number;
  startMs: number;
  endMs: number;
}

interface RenderedSystemMeta {
  systemIndex: number;
  anchors: PlayheadAnchor[];
  noteHandles: NoteHighlightHandle[];
  measures: MeasureHitBox[];
  playheadEl: HTMLDivElement | null;
  activeMeasureEl: HTMLDivElement | null;
  rowEl: HTMLDivElement | null;
}

interface BuiltVoiceNotes {
  notes: StaveNote[];
  events: QuantizedSlotEvent[];
  beams: Beam[];
}

const GRAND_SYSTEM_HEIGHT = 252;
const SINGLE_SYSTEM_HEIGHT = 148;
const GRAND_TREBLE_Y = 38;
const GRAND_BASS_Y = 138;
const SINGLE_STAVE_Y = 38;

const MANUAL_SCROLL_PAUSE_MS = 3800;

function computeMeasuresPerSystem(sheetWidth: number): number {
  if (sheetWidth < 460) return 1;
  if (sheetWidth < 740) return 2;
  if (sheetWidth < 1020) return 3;
  return 4;
}

function estimatePrefixWidth(
  showClef: boolean,
  showKeySig: boolean,
  showTimeSig: boolean,
  fifths: number
): number {
  let extra = 0;
  if (showClef) extra += 34;
  if (showKeySig && fifths !== 0) extra += Math.min(7, Math.abs(fifths)) * 9 + 10;
  if (showTimeSig) extra += 26;
  return extra;
}

function computeSystemMeasureLayouts(
  measures: ScoreMeasure[],
  allMeasures: ScoreMeasure[],
  sheetWidth: number,
  measuresPerSystem: number,
  staffMode: 'grand' | 'treble' | 'bass'
): { layouts: MeasureSlotLayout[]; totalWidth: number } {
  const leftPad = staffMode === 'grand' ? 18 : 8;
  const rightPad = 8;
  const usableWidth = Math.max(260, sheetWidth - leftPad - rightPad);

  const rawItems = measures.map((m, idx) => {
    const prev = m.index > 0 ? allMeasures[m.index - 1] : null;
    const isFirstInSystem = idx === 0;
    const isFirstInScore = m.index === 0;
    const isLastInScore = m.index === allMeasures.length - 1;
    const showClef = isFirstInSystem;
    const showKeySig = isFirstInSystem || (prev !== null && prev.fifths !== m.fifths);
    const showTimeSig =
      isFirstInScore ||
      (prev !== null && (prev.numerator !== m.numerator || prev.denominator !== m.denominator));
    const prefix = estimatePrefixWidth(showClef, showKeySig, showTimeSig, m.fifths);
    return {
      measure: m,
      showClef,
      showKeySig,
      showTimeSig,
      isFirstInSystem,
      isLastInScore,
      prefix,
    };
  });

  // For the final partial system (fewer measures than a full row), avoid over-stretching single bars
  const isPartialTail = measures.length < measuresPerSystem;
  const totalPrefix = rawItems.reduce((acc, item) => acc + item.prefix, 0);
  const fullRowNoteSlotW = Math.max(
    110,
    (usableWidth - Math.max(totalPrefix, 60)) / Math.max(1, measuresPerSystem)
  );
  const noteSlotW = isPartialTail
    ? Math.min(fullRowNoteSlotW, (usableWidth - totalPrefix) / Math.max(1, measures.length))
    : Math.max(96, (usableWidth - totalPrefix) / Math.max(1, measures.length));

  let cursorX = leftPad;
  const layouts: MeasureSlotLayout[] = rawItems.map((item, idx) => {
    const isLastInFullRow = !isPartialTail && idx === rawItems.length - 1;
    const rawW = item.prefix + noteSlotW;
    const width = isLastInFullRow
      ? Math.max(96, leftPad + usableWidth - cursorX)
      : Math.round(rawW);
    const layout: MeasureSlotLayout = {
      measure: item.measure,
      x: cursorX,
      width,
      showClef: item.showClef,
      showKeySig: item.showKeySig,
      showTimeSig: item.showTimeSig,
      isFirstInSystem: item.isFirstInSystem,
      isLastInScore: item.isLastInScore,
    };
    cursorX += width;
    return layout;
  });

  return {
    layouts,
    totalWidth: isPartialTail ? Math.min(sheetWidth, cursorX + rightPad) : sheetWidth,
  };
}

function buildStaticVexNotes(
  events: QuantizedSlotEvent[],
  clef: 'treble' | 'bass',
  fifths: number,
  inkColor: string,
  restColor: string,
  annotationColor: string,
  showNoteNames: boolean,
  showKeyHints: boolean,
  keybindings: KeybindingConfig,
  baseOctave: number,
  transpose: number
): BuiltVoiceNotes {
  const preferFlat = fifths < 0;
  const vexNotes: StaveNote[] = [];
  const beamableGroups: StaveNote[][] = [];
  let curBeamGroup: StaveNote[] = [];

  const flushBeam = () => {
    if (curBeamGroup.length >= 2) {
      beamableGroups.push(curBeamGroup);
    }
    curBeamGroup = [];
  };

  for (const ev of events) {
    if (ev.isRest) {
      flushBeam();
      const restKey = clef === 'bass' ? 'd/3' : 'b/4';
      const sn = new StaveNote({
        clef,
        keys: [restKey],
        duration: ev.vexDuration,
      });
      if (ev.dots > 0) {
        Dot.buildAndAttach([sn], { all: true });
      }
      sn.setStyle({ fillStyle: restColor, strokeStyle: restColor });
      vexNotes.push(sn);
      continue;
    }

    const keys: string[] = [];
    for (const item of ev.notes) {
      const k = midiToVexKey(item.targetMidi, preferFlat, fifths);
      keys.push(k.key);
    }

    const sn = new StaveNote({
      clef,
      keys,
      duration: ev.vexDuration,
      autoStem: true,
    });

    if (ev.dots > 0) {
      Dot.buildAndAttach([sn], { all: true });
    }

    sn.setStyle({ fillStyle: inkColor, strokeStyle: inkColor });

    if (showNoteNames || showKeyHints) {
      const topNote = ev.notes[ev.notes.length - 1];
      if (topNote) {
        const hint = showKeyHints
          ? getKeyHintForMidiNote(topNote.targetMidi, keybindings, baseOctave, transpose)
          : null;
        const text =
          showKeyHints && hint
            ? showNoteNames
              ? `${midiNoteToName(topNote.targetMidi)}(${hint})`
              : hint
            : showNoteNames
              ? midiNoteToName(topNote.targetMidi)
              : '';
        if (text) {
          const ann = new Annotation(text)
            .setFont('Noto Sans TC', 9, '600')
            .setVerticalJustification(
              clef === 'bass' ? Annotation.VerticalJustify.BOTTOM : Annotation.VerticalJustify.TOP
            );
          ann.setStyle({ fillStyle: annotationColor });
          sn.addModifier(ann, 0);
        }
      }
    }

    vexNotes.push(sn);

    // Beam only eighth & sixteenth notes (avoid beaming dotted eighths awkwardly with quarters)
    if (ev.durationSixteenths <= 2) {
      curBeamGroup.push(sn);
    } else {
      flushBeam();
    }
  }
  flushBeam();

  const beams: Beam[] = [];
  for (const grp of beamableGroups) {
    try {
      const beam = new Beam(grp);
      beam.setStyle({ fillStyle: inkColor, strokeStyle: inkColor });
      beams.push(beam);
    } catch {
      // Fallback to individual flags if beaming fails
    }
  }

  return { notes: vexNotes, events, beams };
}

function getStaveNoteCenterX(sn: StaveNote, minX: number, maxX: number): number {
  const beginX = sn.getNoteHeadBeginX();
  const endX = sn.getNoteHeadEndX();
  let x: number;
  if (Number.isFinite(beginX) && Number.isFinite(endX) && endX > beginX) {
    x = (beginX + endX) / 2;
  } else {
    const absX = sn.getAbsoluteX();
    const glyphW = sn.getGlyphWidth();
    x = Number.isFinite(absX) ? absX + (Number.isFinite(glyphW) && glyphW > 0 ? glyphW / 2 : 5) : minX;
  }
  return Math.max(minX, Math.min(maxX, x));
}

function interpolateAnchorX(anchors: PlayheadAnchor[], timeMs: number): number {
  if (anchors.length === 0) return 0;
  if (timeMs <= anchors[0].timeMs) return anchors[0].x;
  const last = anchors[anchors.length - 1];
  if (timeMs >= last.timeMs) return last.x;

  // Binary search greatest anchor with anchor.timeMs <= timeMs
  let lo = 0;
  let hi = anchors.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (anchors[mid].timeMs <= timeMs) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const a = anchors[lo];
  const b = anchors[hi];
  const span = b.timeMs - a.timeMs;
  if (span <= 0.001) return b.x;
  const t = Math.max(0, Math.min(1, (timeMs - a.timeMs) / span));
  return a.x + (b.x - a.x) * t;
}

interface StaffSystemRowProps {
  system: SystemDef;
  score: ParsedScore;
  selectedTrackIds: string[];
  notesByMeasure: Map<number, IndexedMeasureNote[]>;
  staffMode: 'grand' | 'treble' | 'bass';
  sheetWidth: number;
  measuresPerSystem: number;
  ffxivRangeMode: boolean;
  showNoteNames: boolean;
  showKeyHints: boolean;
  keybindings: KeybindingConfig;
  baseOctave: number;
  transpose: number;
  paperTheme: 'dark' | 'parchment';
  loopEnabled: boolean;
  loopStartMeasure: number;
  loopEndMeasure: number;
  forceRender: boolean;
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  onRegisterMeta: (systemIndex: number, meta: RenderedSystemMeta | null) => void;
  onSeekMeasure: (measureNumber: number) => void;
}

const StaffSystemRow = memo(function StaffSystemRow(props: StaffSystemRowProps) {
  const {
    system,
    score,
    selectedTrackIds,
    notesByMeasure,
    staffMode,
    sheetWidth,
    measuresPerSystem,
    ffxivRangeMode,
    showNoteNames,
    showKeyHints,
    keybindings,
    baseOctave,
    transpose,
    paperTheme,
    loopEnabled,
    loopStartMeasure,
    loopEndMeasure,
    forceRender,
    scrollContainerRef,
    onRegisterMeta,
    onSeekMeasure,
  } = props;

  const rowRef = useRef<HTMLDivElement | null>(null);
  const svgHostRef = useRef<HTMLDivElement | null>(null);
  const playheadRef = useRef<HTMLDivElement | null>(null);
  const activeMeasureRef = useRef<HTMLDivElement | null>(null);

  const [hasEnteredViewport, setHasEnteredViewport] = useState(
    () => forceRender || system.index < 5
  );
  const shouldRender = hasEnteredViewport || forceRender;

  const systemHeight = staffMode === 'grand' ? GRAND_SYSTEM_HEIGHT : SINGLE_SYSTEM_HEIGHT;
  const defaultPlayheadTop = staffMode === 'grand' ? GRAND_TREBLE_Y + 26 : SINGLE_STAVE_Y + 24;
  const defaultPlayheadHeight = staffMode === 'grand' ? 168 : 68;

  // Lazy viewport trigger (pre-renders 2-3 systems ahead/behind for instant scrolling)
  useEffect(() => {
    if (hasEnteredViewport) return;
    const node = rowRef.current;
    if (!node) return;
    if (typeof IntersectionObserver === 'undefined') {
      setHasEnteredViewport(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setHasEnteredViewport(true);
          observer.disconnect();
        }
      },
      {
        root: scrollContainerRef.current,
        rootMargin: '560px 0px',
      }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasEnteredViewport, scrollContainerRef]);

  const { layouts, totalWidth } = useMemo(
    () =>
      computeSystemMeasureLayouts(
        system.measures,
        score.measures,
        sheetWidth,
        measuresPerSystem,
        staffMode
      ),
    [system.measures, score.measures, sheetWidth, measuresPerSystem, staffMode]
  );

  // Quantize each measure in this system once per static config change
  const quantizedSystem = useMemo(() => {
    if (!shouldRender) return null;
    return layouts.map((layout) => {
      const mNotes = notesByMeasure.get(layout.measure.number) ?? [];
      const trebleEvents =
        staffMode === 'bass'
          ? []
          : quantizeMeasure(
              score,
              layout.measure,
              selectedTrackIds,
              staffMode === 'grand' ? 1 : 'all',
              ffxivRangeMode,
              mNotes
            );
      const bassEvents =
        staffMode === 'treble'
          ? []
          : quantizeMeasure(
              score,
              layout.measure,
              selectedTrackIds,
              staffMode === 'grand' ? 2 : 'all',
              ffxivRangeMode,
              mNotes
            );
      return { layout, trebleEvents, bassEvents };
    });
  }, [shouldRender, layouts, notesByMeasure, score, selectedTrackIds, staffMode, ffxivRangeMode]);

  // Render static VexFlow SVG for the entire System row and extract exact notehead X anchors
  useEffect(() => {
    if (!shouldRender || !quantizedSystem) return;
    const host = svgHostRef.current;
    if (!host) return;

    host.innerHTML = '';

    const inkColor = paperTheme === 'parchment' ? '#1B2233' : '#EAE4D7';
    const restColor = paperTheme === 'parchment' ? '#64748B' : '#7C8BA8';
    const staffLineColor = paperTheme === 'parchment' ? '#7B8494' : '#43506B';
    const annotationColor = paperTheme === 'parchment' ? '#475569' : '#9EB1D1';

    const anchors: PlayheadAnchor[] = [];
    const noteHandles: NoteHighlightHandle[] = [];
    const measureBoxes: MeasureHitBox[] = [];
    let staffTopY = defaultPlayheadTop;
    let staffBottomY = defaultPlayheadTop + defaultPlayheadHeight;

    try {
      const renderer = new Renderer(host, Renderer.Backends.SVG);
      renderer.resize(totalWidth, systemHeight);
      const context = renderer.getContext();
      context.setFillStyle(inkColor);
      context.setStrokeStyle(inkColor);

      const perMeasureAnchors: PlayheadAnchor[][] = [];

      for (let mi = 0; mi < quantizedSystem.length; mi++) {
        const { layout, trebleEvents, bassEvents } = quantizedSystem[mi];
        const m = layout.measure;
        const keySpec = fifthsToVexKeySpec(m.fifths);
        const timeSpec = `${m.numerator}/${m.denominator}`;
        const slotBuckets = new Map<number, { timeMs: number; xs: number[] }>();

        const pushSlotX = (slot: number, timeMs: number, x: number) => {
          const entry = slotBuckets.get(slot);
          if (entry) {
            entry.xs.push(x);
          } else {
            slotBuckets.set(slot, { timeMs, xs: [x] });
          }
        };

        let effectiveNoteStartX = layout.x + 12;

        if (staffMode === 'grand') {
          const trebleStave = new Stave(layout.x, GRAND_TREBLE_Y, layout.width);
          const bassStave = new Stave(layout.x, GRAND_BASS_Y, layout.width);

          trebleStave.setStyle({ strokeStyle: staffLineColor, fillStyle: inkColor });
          bassStave.setStyle({ strokeStyle: staffLineColor, fillStyle: inkColor });

          if (!layout.isFirstInSystem) {
            trebleStave.setBegBarType(BarlineType.NONE);
            bassStave.setBegBarType(BarlineType.NONE);
          }
          if (layout.isLastInScore) {
            trebleStave.setEndBarType(BarlineType.END);
            bassStave.setEndBarType(BarlineType.END);
          }

          if (layout.showClef) {
            trebleStave.addClef('treble');
            bassStave.addClef('bass');
          }
          if (layout.showKeySig) {
            trebleStave.addKeySignature(keySpec);
            bassStave.addKeySignature(keySpec);
          }
          if (layout.showTimeSig) {
            trebleStave.addTimeSignature(timeSpec);
            bassStave.addTimeSignature(timeSpec);
          }

          // Align treble & bass note start X so beat 1 aligns vertically across both hands
          trebleStave.setContext(context);
          bassStave.setContext(context);
          trebleStave.format();
          bassStave.format();
          const alignedStartX = Math.max(
            trebleStave.getNoteStartX(),
            bassStave.getNoteStartX()
          );
          trebleStave.setNoteStartX(alignedStartX);
          bassStave.setNoteStartX(alignedStartX);
          effectiveNoteStartX = alignedStartX;

          trebleStave.draw();
          bassStave.draw();

          if (mi === 0) {
            const topLine = trebleStave.getYForLine(0);
            const bottomLine = bassStave.getYForLine(4);
            if (Number.isFinite(topLine) && Number.isFinite(bottomLine) && bottomLine > topLine) {
              staffTopY = topLine - 14;
              staffBottomY = bottomLine + 14;
            }
          }

          if (layout.isFirstInSystem) {
            const brace = new StaveConnector(trebleStave, bassStave).setType(
              StaveConnector.type.BRACE
            );
            brace.setStyle({ strokeStyle: inkColor, fillStyle: inkColor });
            brace.setContext(context).draw();

            const leftBar = new StaveConnector(trebleStave, bassStave).setType(
              StaveConnector.type.SINGLE_LEFT
            );
            leftBar.setStyle({ strokeStyle: staffLineColor, fillStyle: staffLineColor });
            leftBar.setContext(context).draw();
          }

          const rightConn = new StaveConnector(trebleStave, bassStave).setType(
            layout.isLastInScore
              ? StaveConnector.type.BOLD_DOUBLE_RIGHT
              : StaveConnector.type.SINGLE_RIGHT
          );
          rightConn.setStyle({ strokeStyle: staffLineColor, fillStyle: staffLineColor });
          rightConn.setContext(context).draw();

          const trebleBuilt = buildStaticVexNotes(
            trebleEvents,
            'treble',
            m.fifths,
            inkColor,
            restColor,
            annotationColor,
            showNoteNames,
            showKeyHints,
            keybindings,
            baseOctave,
            transpose
          );
          const bassBuilt = buildStaticVexNotes(
            bassEvents,
            'bass',
            m.fifths,
            inkColor,
            restColor,
            annotationColor,
            showNoteNames,
            showKeyHints,
            keybindings,
            baseOctave,
            transpose
          );

          const v1 = new Voice({ numBeats: m.numerator, beatValue: m.denominator }).setStrict(false);
          v1.addTickables(trebleBuilt.notes);
          const v2 = new Voice({ numBeats: m.numerator, beatValue: m.denominator }).setStrict(false);
          v2.addTickables(bassBuilt.notes);

          try {
            Accidental.applyAccidentals([v1], keySpec);
            Accidental.applyAccidentals([v2], keySpec);
          } catch {
            // Keep unadjusted accidentals if keySpec application fails
          }

          const formatW = Math.max(54, trebleStave.getNoteEndX() - alignedStartX - 18);
          new Formatter().joinVoices([v1]).joinVoices([v2]).format([v1, v2], formatW);

          v1.draw(context, trebleStave);
          v2.draw(context, bassStave);
          trebleBuilt.beams.forEach((b) => b.setContext(context).draw());
          bassBuilt.beams.forEach((b) => b.setContext(context).draw());

          const barMaxX = layout.x + layout.width - 4;
          for (let i = 0; i < trebleBuilt.notes.length; i++) {
            const sn = trebleBuilt.notes[i];
            const ev = trebleBuilt.events[i];
            const cx = getStaveNoteCenterX(sn, alignedStartX, barMaxX);
            pushSlotX(ev.startSixteenth, ev.startMs, cx);
            if (!ev.isRest) {
              const svgEl = sn.getSVGElement();
              if (svgEl) {
                noteHandles.push({ startMs: ev.startMs, endMs: ev.endMs, el: svgEl });
              }
            }
          }
          for (let i = 0; i < bassBuilt.notes.length; i++) {
            const sn = bassBuilt.notes[i];
            const ev = bassBuilt.events[i];
            const cx = getStaveNoteCenterX(sn, alignedStartX, barMaxX);
            pushSlotX(ev.startSixteenth, ev.startMs, cx);
            if (!ev.isRest) {
              const svgEl = sn.getSVGElement();
              if (svgEl) {
                noteHandles.push({ startMs: ev.startMs, endMs: ev.endMs, el: svgEl });
              }
            }
          }
        } else {
          const clef = staffMode === 'bass' ? 'bass' : 'treble';
          const stave = new Stave(layout.x, SINGLE_STAVE_Y, layout.width);
          stave.setStyle({ strokeStyle: staffLineColor, fillStyle: inkColor });

          if (!layout.isFirstInSystem) {
            stave.setBegBarType(BarlineType.NONE);
          }
          if (layout.isLastInScore) {
            stave.setEndBarType(BarlineType.END);
          }
          if (layout.showClef) {
            stave.addClef(clef);
          }
          if (layout.showKeySig) {
            stave.addKeySignature(keySpec);
          }
          if (layout.showTimeSig) {
            stave.addTimeSignature(timeSpec);
          }

          stave.setContext(context);
          stave.format();
          effectiveNoteStartX = stave.getNoteStartX();
          stave.draw();

          if (mi === 0) {
            const topLine = stave.getYForLine(0);
            const bottomLine = stave.getYForLine(4);
            if (Number.isFinite(topLine) && Number.isFinite(bottomLine) && bottomLine > topLine) {
              staffTopY = topLine - 14;
              staffBottomY = bottomLine + 14;
            }
          }

          const built = buildStaticVexNotes(
            clef === 'bass' ? bassEvents : trebleEvents,
            clef,
            m.fifths,
            inkColor,
            restColor,
            annotationColor,
            showNoteNames,
            showKeyHints,
            keybindings,
            baseOctave,
            transpose
          );
          const voice = new Voice({ numBeats: m.numerator, beatValue: m.denominator }).setStrict(
            false
          );
          voice.addTickables(built.notes);

          try {
            Accidental.applyAccidentals([voice], keySpec);
          } catch {
            // Keep unadjusted accidentals if keySpec application fails
          }

          const formatW = Math.max(54, stave.getNoteEndX() - effectiveNoteStartX - 18);
          new Formatter().joinVoices([voice]).format([voice], formatW);
          voice.draw(context, stave);
          built.beams.forEach((b) => b.setContext(context).draw());

          const barMaxX = layout.x + layout.width - 4;
          for (let i = 0; i < built.notes.length; i++) {
            const sn = built.notes[i];
            const ev = built.events[i];
            const cx = getStaveNoteCenterX(sn, effectiveNoteStartX, barMaxX);
            pushSlotX(ev.startSixteenth, ev.startMs, cx);
            if (!ev.isRest) {
              const svgEl = sn.getSVGElement();
              if (svgEl) {
                noteHandles.push({ startMs: ev.startMs, endMs: ev.endMs, el: svgEl });
              }
            }
          }
        }

        // Convert this measure's slot buckets into monotonically increasing anchors
        const sortedSlots = Array.from(slotBuckets.entries()).sort((a, b) => a[0] - b[0]);
        const mAnchors: PlayheadAnchor[] = [];
        let prevX = effectiveNoteStartX;

        for (const [, bucket] of sortedSlots) {
          const avgX = bucket.xs.reduce((s, v) => s + v, 0) / bucket.xs.length;
          const monotonicX = Math.max(prevX, avgX);
          mAnchors.push({ timeMs: bucket.timeMs, x: monotonicX });
          prevX = monotonicX;
        }

        if (mAnchors.length === 0) {
          mAnchors.push({ timeMs: m.startMs, x: effectiveNoteStartX });
        }

        perMeasureAnchors.push(mAnchors);
        measureBoxes.push({
          measureNumber: m.number,
          x: layout.x,
          width: layout.width,
          startMs: m.startMs,
          endMs: m.endMs,
        });
      }

      // Stitch continuous system-wide anchors (last note of bar k smoothly glides into bar k+1 beat 1)
      for (let mi = 0; mi < perMeasureAnchors.length; mi++) {
        for (const anchor of perMeasureAnchors[mi]) {
          if (anchors.length > 0) {
            const prev = anchors[anchors.length - 1];
            if (anchor.timeMs <= prev.timeMs + 0.5) continue;
          }
          anchors.push(anchor);
        }
      }

      const lastLayout = layouts[layouts.length - 1];
      if (lastLayout) {
        const endX = lastLayout.x + lastLayout.width - 4;
        const prev = anchors[anchors.length - 1];
        if (!prev || lastLayout.measure.endMs > prev.timeMs + 0.5) {
          anchors.push({
            timeMs: lastLayout.measure.endMs,
            x: prev ? Math.max(prev.x, endX) : endX,
          });
        }
      }

      const svg = host.querySelector('svg');
      if (svg) {
        svg.setAttribute('width', String(totalWidth));
        svg.setAttribute('height', String(systemHeight));
        svg.style.display = 'block';
      }

      if (playheadRef.current) {
        playheadRef.current.style.top = `${Math.round(staffTopY)}px`;
        playheadRef.current.style.height = `${Math.round(Math.max(48, staffBottomY - staffTopY))}px`;
      }
    } catch (err) {
      console.warn('[StaffView] VexFlow system render error on row', system.index, err);
    }

    onRegisterMeta(system.index, {
      systemIndex: system.index,
      anchors,
      noteHandles,
      measures: measureBoxes,
      playheadEl: playheadRef.current,
      activeMeasureEl: activeMeasureRef.current,
      rowEl: rowRef.current,
    });

    return () => {
      onRegisterMeta(system.index, null);
    };
  }, [
    shouldRender,
    quantizedSystem,
    layouts,
    totalWidth,
    systemHeight,
    defaultPlayheadTop,
    defaultPlayheadHeight,
    staffMode,
    paperTheme,
    showNoteNames,
    showKeyHints,
    keybindings,
    baseOctave,
    transpose,
    system.index,
    onRegisterMeta,
  ]);

  const isParchment = paperTheme === 'parchment';

  return (
    <div
      ref={rowRef}
      data-system-index={system.index}
      className="relative select-none"
      style={{ width: totalWidth, height: systemHeight }}
    >
      {/* Background Loop & Clickable Measure Hit Zones */}
      <div className="absolute inset-0 z-0">
        {layouts.map((layout) => {
          const mNum = layout.measure.number;
          const inLoop = loopEnabled && mNum >= loopStartMeasure && mNum <= loopEndMeasure;
          return (
            <button
              key={mNum}
              type="button"
              data-measure={mNum}
              onClick={() => onSeekMeasure(mNum)}
              title={`跳至第 ${mNum} 小節`}
              className={`group absolute top-1 bottom-1 rounded-sm text-left transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 ${
                isParchment
                  ? inLoop
                    ? 'bg-amber-200/35 hover:bg-amber-200/55 focus-visible:ring-amber-600'
                    : 'hover:bg-stone-300/30 focus-visible:ring-amber-600'
                  : inLoop
                    ? 'bg-eorzea-aether/10 hover:bg-eorzea-aether/15 focus-visible:ring-eorzea-gold'
                    : 'hover:bg-eorzea-surface/55 focus-visible:ring-eorzea-gold'
              }`}
              style={{ left: layout.x, width: layout.width }}
            >
              <span
                className={`pointer-events-none absolute top-1.5 left-1.5 text-[11px] font-medium tabular-nums transition-colors duration-150 ${
                  isParchment
                    ? 'text-stone-500 group-hover:text-stone-800'
                    : 'text-eorzea-muted/80 group-hover:text-eorzea-goldBright'
                }`}
              >
                {mNum}
              </span>
            </button>
          );
        })}
      </div>

      {/* Active Measure Luminous Highlight Overlay (GPU-moved via rAF, zero React re-render) */}
      <div
        ref={activeMeasureRef}
        aria-hidden="true"
        className={`pointer-events-none absolute top-1 bottom-1 left-0 z-[1] rounded-sm border-t-2 will-change-transform ${
          isParchment
            ? 'border-amber-600/80 bg-amber-300/20'
            : 'border-eorzea-gold/80 bg-eorzea-gold/[0.08]'
        }`}
        style={{ opacity: 0, width: 0, transform: 'translate3d(0px, 0, 0)' }}
      />

      {/* Static Engraved VexFlow SVG Layer */}
      <div ref={svgHostRef} className="pointer-events-none relative z-[2]" />

      {/* Placeholder hairline while offscreen system awaits lazy render */}
      {!shouldRender && (
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute inset-x-4 top-1/2 h-px -translate-y-1/2 ${
            isParchment ? 'bg-stone-300/70' : 'bg-eorzea-border/40'
          }`}
        />
      )}

      {/* 60fps Smooth Playhead Cursor (GPU translate3d, zero layout reflow) */}
      <div
        ref={playheadRef}
        aria-hidden="true"
        className="pointer-events-none absolute left-0 z-[3] -ml-[1px] w-[2px] will-change-transform"
        style={{
          top: defaultPlayheadTop,
          height: defaultPlayheadHeight,
          opacity: 0,
          transform: 'translate3d(0px, 0, 0)',
        }}
      >
        <div
          className={`h-full w-full rounded-full ${
            isParchment
              ? 'bg-[#C2410C] shadow-[0_0_8px_rgba(194,65,12,0.45)]'
              : 'bg-eorzea-aether shadow-[0_0_10px_rgba(93,217,232,0.85)]'
          }`}
        />
        <span
          className={`absolute -top-1.5 left-1/2 h-2 w-2 -translate-x-1/2 rotate-45 ${
            isParchment ? 'bg-[#C2410C]' : 'bg-eorzea-aether'
          }`}
        />
      </div>
    </div>
  );
});

export function StaffView(props: StaffViewProps) {
  const {
    score,
    selectedTrackIds,
    getPlayheadMs,
    ffxivRangeMode,
    showNoteNames,
    showKeyHints,
    keybindings,
    baseOctave,
    transpose,
    paperTheme,
    loopEnabled,
    loopStartMeasure,
    loopEndMeasure,
    onSeekMeasure,
  } = props;

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const sheetStageRef = useRef<HTMLDivElement | null>(null);
  const [sheetWidth, setSheetWidth] = useState<number>(0);
  const [forcedSystemIdx, setForcedSystemIdx] = useState<number>(0);
  const [manualScrollNotice, setManualScrollNotice] = useState(false);

  const getPlayheadMsRef = useRef(getPlayheadMs);
  getPlayheadMsRef.current = getPlayheadMs;

  const systemMetaMapRef = useRef<Map<number, RenderedSystemMeta>>(new Map());
  const userManualScrollUntilRef = useRef<number>(0);
  const activeSystemIdxRef = useRef<number>(-1);
  const activeMeasureNumRef = useRef<number>(-1);
  const lastScrolledSystemIdxRef = useRef<number>(-1);
  const highlightedElsRef = useRef<Set<SVGElement>>(new Set());

  // Measure sheet container width responsively (tracks sidebar toggle & Focus Mode)
  useEffect(() => {
    const el = sheetStageRef.current;
    if (!el) return;

    const updateWidth = () => {
      const w = Math.floor(el.clientWidth);
      if (w >= 260) {
        setSheetWidth((prev) => (Math.abs(prev - w) >= 4 ? w : prev));
      }
    };
    updateWidth();

    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(updateWidth);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const staffMode = useMemo(
    () => resolveStaffMode(score, selectedTrackIds).mode,
    [score, selectedTrackIds]
  );

  const notesByMeasure = useMemo(
    () => indexNotesByMeasure(score, selectedTrackIds),
    [score, selectedTrackIds]
  );

  const measuresPerSystem = useMemo(
    () => computeMeasuresPerSystem(sheetWidth || 840),
    [sheetWidth]
  );

  const systems = useMemo<SystemDef[]>(() => {
    const out: SystemDef[] = [];
    for (let i = 0; i < score.measures.length; i += measuresPerSystem) {
      const slice = score.measures.slice(i, i + measuresPerSystem);
      if (slice.length === 0) continue;
      out.push({
        index: out.length,
        measures: slice,
        startMs: slice[0].startMs,
        endMs: slice[slice.length - 1].endMs,
      });
    }
    return out;
  }, [score.measures, measuresPerSystem]);

  // Fast O(1) lookup: measureNumber -> systemIndex
  const measureToSystemIndex = useMemo(() => {
    const map = new Map<number, number>();
    for (const sys of systems) {
      for (const m of sys.measures) {
        map.set(m.number, sys.index);
      }
    }
    return map;
  }, [systems]);

  const handleRegisterMeta = useCallback(
    (systemIndex: number, meta: RenderedSystemMeta | null) => {
      if (meta) {
        systemMetaMapRef.current.set(systemIndex, meta);
      } else {
        systemMetaMapRef.current.delete(systemIndex);
      }
    },
    []
  );

  const scrollToSystem = useCallback((systemIndex: number, instant = false) => {
    const container = scrollRef.current;
    const meta = systemMetaMapRef.current.get(systemIndex);
    const rowEl =
      meta?.rowEl ??
      (container?.querySelector(`[data-system-index="${systemIndex}"]`) as HTMLElement | null);
    if (!container || !rowEl) return;

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    // Position the active system comfortably near the upper ~28% of the viewport for lookahead
    const containerRect = container.getBoundingClientRect();
    const rowRect = rowEl.getBoundingClientRect();
    const targetTop =
      container.scrollTop + (rowRect.top - containerRect.top) - container.clientHeight * 0.26;
    const clampedTop = Math.max(0, targetTop);

    if (Math.abs(container.scrollTop - clampedTop) < 12) return;

    container.scrollTo({
      top: clampedTop,
      behavior: instant || prefersReducedMotion ? 'auto' : 'smooth',
    });
  }, []);

  // Detect manual user scroll so auto-scroll pauses cleanly without fighting the user
  useEffect(() => {
    const container = scrollRef.current;
    if (!container) return;

    const pauseAutoScroll = () => {
      userManualScrollUntilRef.current = Date.now() + MANUAL_SCROLL_PAUSE_MS;
      setManualScrollNotice(true);
    };

    const handlePointerDown = (e: PointerEvent) => {
      // Clicking the vertical scrollbar track counts as manual scroll
      if (e.offsetX >= container.clientWidth - 14) {
        pauseAutoScroll();
      }
    };

    container.addEventListener('wheel', pauseAutoScroll, { passive: true });
    container.addEventListener('touchmove', pauseAutoScroll, { passive: true });
    container.addEventListener('pointerdown', handlePointerDown, { passive: true });

    return () => {
      container.removeEventListener('wheel', pauseAutoScroll);
      container.removeEventListener('touchmove', pauseAutoScroll);
      container.removeEventListener('pointerdown', handlePointerDown);
    };
  }, []);

  // Auto-hide the "回到演奏位置" button once the manual-scroll pause expires
  useEffect(() => {
    if (!manualScrollNotice) return;
    const id = window.setInterval(() => {
      if (Date.now() >= userManualScrollUntilRef.current) {
        setManualScrollNotice(false);
      }
    }, 400);
    return () => window.clearInterval(id);
  }, [manualScrollNotice]);

  // Reset active tracking cleanly whenever the score or system layout rebuilds
  useEffect(() => {
    for (const el of highlightedElsRef.current) {
      el.classList.remove('staff-note-active');
    }
    highlightedElsRef.current.clear();
    activeSystemIdxRef.current = -1;
    activeMeasureNumRef.current = -1;
    lastScrolledSystemIdxRef.current = -1;
  }, [score.id, measuresPerSystem, sheetWidth, staffMode]);

  // Single 60fps requestAnimationFrame loop driving playhead + active note SVG class + system auto-scroll
  useEffect(() => {
    let rafId = 0;

    const clearHighlights = () => {
      if (highlightedElsRef.current.size === 0) return;
      for (const el of highlightedElsRef.current) {
        el.classList.remove('staff-note-active');
      }
      highlightedElsRef.current.clear();
    };

    const hideSystemOverlays = (sysIdx: number) => {
      const prevMeta = systemMetaMapRef.current.get(sysIdx);
      if (!prevMeta) return;
      if (prevMeta.playheadEl) prevMeta.playheadEl.style.opacity = '0';
      if (prevMeta.activeMeasureEl) prevMeta.activeMeasureEl.style.opacity = '0';
    };

    const tick = () => {
      const posMs = getPlayheadMsRef.current();
      const activeMeasureNum = findMeasureAtMs(score, posMs);
      const sysIdx = measureToSystemIndex.get(activeMeasureNum) ?? 0;

      // Handle system change
      if (sysIdx !== activeSystemIdxRef.current) {
        if (activeSystemIdxRef.current >= 0) {
          hideSystemOverlays(activeSystemIdxRef.current);
          clearHighlights();
        }
        activeSystemIdxRef.current = sysIdx;
        activeMeasureNumRef.current = -1;

        // Force render the target system immediately if user jumped far via scrubber/seek
        if (!systemMetaMapRef.current.has(sysIdx)) {
          setForcedSystemIdx(sysIdx);
        }

        // Smoothly scroll on line change unless the user recently scrolled manually
        if (sysIdx !== lastScrolledSystemIdxRef.current) {
          lastScrolledSystemIdxRef.current = sysIdx;
          if (Date.now() >= userManualScrollUntilRef.current) {
            scrollToSystem(sysIdx);
          }
        }
      }

      const meta = systemMetaMapRef.current.get(sysIdx);
      if (meta) {
        // 1. Update smooth 60fps playhead via GPU translate3d
        if (meta.playheadEl) {
          const x = interpolateAnchorX(meta.anchors, posMs);
          meta.playheadEl.style.opacity = '1';
          meta.playheadEl.style.transform = `translate3d(${x.toFixed(2)}px, 0, 0)`;
        }

        // 2. Update active measure highlight overlay only when measure changes
        if (activeMeasureNum !== activeMeasureNumRef.current && meta.activeMeasureEl) {
          activeMeasureNumRef.current = activeMeasureNum;
          const mBox = meta.measures.find((m) => m.measureNumber === activeMeasureNum);
          if (mBox) {
            meta.activeMeasureEl.style.opacity = '1';
            meta.activeMeasureEl.style.width = `${mBox.width}px`;
            meta.activeMeasureEl.style.transform = `translate3d(${mBox.x}px, 0, 0)`;
          } else {
            meta.activeMeasureEl.style.opacity = '0';
          }
        }

        // 3. Diff active SVG note highlights (zero React re-renders, zero VexFlow redraws)
        const nextActive = new Set<SVGElement>();
        for (let i = 0; i < meta.noteHandles.length; i++) {
          const h = meta.noteHandles[i];
          const effectiveEnd = Math.max(h.startMs + 45, h.endMs - 14);
          if (posMs >= h.startMs - 18 && posMs <= effectiveEnd) {
            nextActive.add(h.el);
          }
        }

        for (const el of highlightedElsRef.current) {
          if (!nextActive.has(el)) {
            el.classList.remove('staff-note-active');
            highlightedElsRef.current.delete(el);
          }
        }
        for (const el of nextActive) {
          if (!highlightedElsRef.current.has(el)) {
            el.classList.add('staff-note-active');
            highlightedElsRef.current.add(el);
          }
        }
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafId);
      clearHighlights();
    };
  }, [score, measureToSystemIndex, scrollToSystem]);

  const handleReturnToPlayhead = () => {
    userManualScrollUntilRef.current = 0;
    setManualScrollNotice(false);
    if (activeSystemIdxRef.current >= 0) {
      scrollToSystem(activeSystemIdxRef.current);
    }
  };

  const isParchment = paperTheme === 'parchment';
  const initialMeasure = score.measures[0];
  const keyLabel = fifthsToKeyLabel(initialMeasure?.fifths ?? 0);

  return (
    <div className="relative h-full w-full overflow-hidden">
      <div
        ref={scrollRef}
        className={`h-full w-full overflow-y-auto px-4 py-4 sm:px-6 ${
          isParchment
            ? 'staff-sheet-parchment bg-[#F7F3EA] text-[#1B2233]'
            : 'staff-sheet-dark bg-[#0C1221] text-eorzea-ivory'
        }`}
      >
        <div ref={sheetStageRef} className="mx-auto w-full max-w-[1280px]">
          {/* Editorial Score Sheet Masthead */}
          <header
            className={`mb-4 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b pb-2.5 ${
              isParchment ? 'border-stone-300/90' : 'border-eorzea-border/70'
            }`}
          >
            <h3 className="font-display text-lg font-bold tracking-tight">{score.title}</h3>
            <div
              className={`flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] tabular-nums ${
                isParchment ? 'text-stone-600' : 'text-eorzea-muted'
              }`}
            >
              <span>調號 {keyLabel}</span>
              <span>♩ = {score.defaultBpm}</span>
              <span>
                {initialMeasure?.numerator ?? 4}/{initialMeasure?.denominator ?? 4}
              </span>
              <span>共 {score.totalMeasures} 小節</span>
              <span className="hidden md:inline">點擊小節可跳轉</span>
            </div>
          </header>

          {/* Continuous System Rows (render once real container width is measured to avoid double VexFlow pass) */}
          <div className="flex flex-col gap-y-2 pb-20">
            {sheetWidth > 0 &&
              systems.map((sys) => (
                <StaffSystemRow
                  key={`${score.id}-${sys.index}-${measuresPerSystem}`}
                  system={sys}
                  score={score}
                  selectedTrackIds={selectedTrackIds}
                  notesByMeasure={notesByMeasure}
                  staffMode={staffMode}
                  sheetWidth={sheetWidth}
                  measuresPerSystem={measuresPerSystem}
                  ffxivRangeMode={ffxivRangeMode}
                  showNoteNames={showNoteNames}
                  showKeyHints={showKeyHints}
                  keybindings={keybindings}
                  baseOctave={baseOctave}
                  transpose={transpose}
                  paperTheme={paperTheme}
                  loopEnabled={loopEnabled}
                  loopStartMeasure={loopStartMeasure}
                  loopEndMeasure={loopEndMeasure}
                  forceRender={Math.abs(sys.index - forcedSystemIdx) <= 1}
                  scrollContainerRef={scrollRef}
                  onRegisterMeta={handleRegisterMeta}
                  onSeekMeasure={onSeekMeasure}
                />
              ))}
          </div>
        </div>
      </div>

      {/* Subtle return-to-playhead control shown only while user manually scrolled away */}
      {manualScrollNotice && (
        <button
          type="button"
          onClick={handleReturnToPlayhead}
          className={`absolute right-5 bottom-4 z-20 rounded border px-3 py-1.5 text-xs font-medium shadow-md transition-colors duration-150 ${
            isParchment
              ? 'border-amber-600/50 bg-[#FBF8F1]/95 text-amber-900 hover:bg-amber-100'
              : 'border-eorzea-gold/60 bg-eorzea-surface/95 text-eorzea-goldBright hover:bg-eorzea-elevated'
          }`}
        >
          回到目前演奏行
        </button>
      )}
    </div>
  );
}
