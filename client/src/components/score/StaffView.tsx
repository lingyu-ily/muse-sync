import { useEffect, useMemo, useRef } from 'react';
import {
  findMeasureAtMs,
  midiNoteToName,
  type ParsedScore,
  type ScoreMeasure,
} from '@muse-sync/shared';
import {
  Accidental,
  Annotation,
  Beam,
  Dot,
  Formatter,
  Renderer,
  Stave,
  StaveConnector,
  StaveNote,
  Voice,
} from 'vexflow';
import { getKeyHintForMidiNote, type KeyboardLayoutMode } from '../../input/keyboardMap.js';
import {
  fifthsToVexKeySpec,
  midiToVexKey,
  quantizeMeasure,
  resolveStaffMode,
  type QuantizedSlotEvent,
} from '../../score/notationQuantizer.js';

interface StaffViewProps {
  score: ParsedScore;
  selectedTrackIds: string[];
  playheadMs: number;
  ffxivRangeMode: boolean;
  showNoteNames: boolean;
  showKeyHints: boolean;
  keyboardLayout: KeyboardLayoutMode;
  baseOctave: number;
  transpose: number;
  paperTheme: 'dark' | 'parchment';
  loopEnabled: boolean;
  loopStartMeasure: number;
  loopEndMeasure: number;
  onSeekMeasure: (measureNumber: number) => void;
}

interface MeasureStaffSvgProps {
  score: ParsedScore;
  measure: ScoreMeasure;
  selectedTrackIds: string[];
  staffMode: 'grand' | 'treble' | 'bass';
  showClefAndKey: boolean;
  showTimeSig: boolean;
  ffxivRangeMode: boolean;
  showNoteNames: boolean;
  showKeyHints: boolean;
  keyboardLayout: KeyboardLayoutMode;
  baseOctave: number;
  transpose: number;
  paperTheme: 'dark' | 'parchment';
  isActiveMeasure: boolean;
  playheadMs: number;
  inLoopRange: boolean;
  onSeek: () => void;
}

function buildVexNotes(
  events: QuantizedSlotEvent[],
  clef: 'treble' | 'bass',
  preferFlat: boolean,
  inkColor: string,
  activeColor: string,
  playheadMs: number,
  isActiveMeasure: boolean,
  showNoteNames: boolean,
  showKeyHints: boolean,
  keyboardLayout: KeyboardLayoutMode,
  baseOctave: number,
  transpose: number
): { notes: StaveNote[]; beams: Beam[] } {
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
    const isNow =
      isActiveMeasure && playheadMs >= ev.startMs - 45 && playheadMs <= ev.endMs + 45;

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
      sn.setStyle({ fillStyle: inkColor, strokeStyle: inkColor });
      vexNotes.push(sn);
      continue;
    }

    const keys: string[] = [];
    const accidentals: Array<'#' | 'b' | null> = [];
    for (const item of ev.notes) {
      const k = midiToVexKey(item.targetMidi, preferFlat);
      keys.push(k.key);
      accidentals.push(k.accidental);
    }

    const sn = new StaveNote({
      clef,
      keys,
      duration: ev.vexDuration,
      autoStem: true,
    });

    accidentals.forEach((acc, idx) => {
      if (acc) {
        sn.addModifier(new Accidental(acc), idx);
      }
    });

    if (ev.dots > 0) {
      Dot.buildAndAttach([sn], { all: true });
    }

    const color = isNow ? activeColor : inkColor;
    sn.setStyle({ fillStyle: color, strokeStyle: color });

    // Optional label annotation (top note name or key hint)
    if (showNoteNames || showKeyHints) {
      const topNote = ev.notes[ev.notes.length - 1];
      if (topNote) {
        const hint = showKeyHints
          ? getKeyHintForMidiNote(topNote.targetMidi, keyboardLayout, baseOctave, transpose)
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
          ann.setStyle({ fillStyle: isNow ? activeColor : inkColor });
          sn.addModifier(ann, 0);
        }
      }
    }

    vexNotes.push(sn);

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
      // fallback to individual flags if beaming fails
    }
  }

  return { notes: vexNotes, beams };
}

function MeasureStaffCard(props: MeasureStaffSvgProps) {
  const {
    score,
    measure,
    selectedTrackIds,
    staffMode,
    showClefAndKey,
    showTimeSig,
    ffxivRangeMode,
    showNoteNames,
    showKeyHints,
    keyboardLayout,
    baseOctave,
    transpose,
    paperTheme,
    isActiveMeasure,
    playheadMs,
    inLoopRange,
    onSeek,
  } = props;

  const containerRef = useRef<HTMLDivElement | null>(null);

  const inkColor = paperTheme === 'parchment' ? '#1B2233' : '#E8E2D4';
  const staffLineColor = paperTheme === 'parchment' ? '#6B7280' : '#4E5B78';
  const activeColor = paperTheme === 'parchment' ? '#B45309' : '#E7CB82';

  const trebleEvents = useMemo(() => {
    if (staffMode === 'bass') return [];
    return quantizeMeasure(
      score,
      measure,
      selectedTrackIds,
      staffMode === 'grand' ? 1 : 'all',
      ffxivRangeMode
    );
  }, [score, measure, selectedTrackIds, staffMode, ffxivRangeMode]);

  const bassEvents = useMemo(() => {
    if (staffMode === 'treble') return [];
    return quantizeMeasure(
      score,
      measure,
      selectedTrackIds,
      staffMode === 'grand' ? 2 : 'all',
      ffxivRangeMode
    );
  }, [score, measure, selectedTrackIds, staffMode, ffxivRangeMode]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    el.innerHTML = '';

    const width = showClefAndKey ? 300 : 250;
    const height = staffMode === 'grand' ? 248 : 146;

    try {
      const renderer = new Renderer(el, Renderer.Backends.SVG);
      renderer.resize(width, height);
      const context = renderer.getContext();
      context.setFillStyle(inkColor);
      context.setStrokeStyle(inkColor);

      const preferFlat = measure.fifths < 0;
      const keySpec = fifthsToVexKeySpec(measure.fifths);
      const timeSpec = `${measure.numerator}/${measure.denominator}`;
      const staveX = showClefAndKey ? 14 : 4;
      const staveW = width - staveX - 8;

      if (staffMode === 'grand') {
        const trebleStave = new Stave(staveX, 24, staveW);
        const bassStave = new Stave(staveX, 118, staveW);
        trebleStave.setStyle({ strokeStyle: staffLineColor, fillStyle: inkColor });
        bassStave.setStyle({ strokeStyle: staffLineColor, fillStyle: inkColor });

        if (showClefAndKey) {
          trebleStave.addClef('treble').addKeySignature(keySpec);
          bassStave.addClef('bass').addKeySignature(keySpec);
        }
        if (showTimeSig) {
          trebleStave.addTimeSignature(timeSpec);
          bassStave.addTimeSignature(timeSpec);
        }

        trebleStave.setContext(context).draw();
        bassStave.setContext(context).draw();

        if (showClefAndKey) {
          const brace = new StaveConnector(trebleStave, bassStave).setType(StaveConnector.type.BRACE);
          brace.setStyle({ strokeStyle: inkColor, fillStyle: inkColor });
          brace.setContext(context).draw();
        }
        const leftBar = new StaveConnector(trebleStave, bassStave).setType(StaveConnector.type.SINGLE_LEFT);
        leftBar.setStyle({ strokeStyle: staffLineColor, fillStyle: staffLineColor });
        leftBar.setContext(context).draw();

        const trebleBuilt = buildVexNotes(
          trebleEvents,
          'treble',
          preferFlat,
          inkColor,
          activeColor,
          playheadMs,
          isActiveMeasure,
          showNoteNames,
          showKeyHints,
          keyboardLayout,
          baseOctave,
          transpose
        );
        const bassBuilt = buildVexNotes(
          bassEvents,
          'bass',
          preferFlat,
          inkColor,
          activeColor,
          playheadMs,
          isActiveMeasure,
          showNoteNames,
          showKeyHints,
          keyboardLayout,
          baseOctave,
          transpose
        );

        const v1 = new Voice({ numBeats: measure.numerator, beatValue: measure.denominator }).setStrict(false);
        v1.addTickables(trebleBuilt.notes);
        const v2 = new Voice({ numBeats: measure.numerator, beatValue: measure.denominator }).setStrict(false);
        v2.addTickables(bassBuilt.notes);

        const formatW = Math.max(90, trebleStave.getNoteEndX() - trebleStave.getNoteStartX() - 10);
        new Formatter().joinVoices([v1]).joinVoices([v2]).format([v1, v2], formatW);

        v1.draw(context, trebleStave);
        v2.draw(context, bassStave);
        trebleBuilt.beams.forEach((b) => b.setContext(context).draw());
        bassBuilt.beams.forEach((b) => b.setContext(context).draw());
      } else {
        const clef = staffMode === 'bass' ? 'bass' : 'treble';
        const stave = new Stave(staveX, 18, staveW);
        stave.setStyle({ strokeStyle: staffLineColor, fillStyle: inkColor });
        if (showClefAndKey) {
          stave.addClef(clef).addKeySignature(keySpec);
        }
        if (showTimeSig) {
          stave.addTimeSignature(timeSpec);
        }
        stave.setContext(context).draw();

        const built = buildVexNotes(
          clef === 'bass' ? bassEvents : trebleEvents,
          clef,
          preferFlat,
          inkColor,
          activeColor,
          playheadMs,
          isActiveMeasure,
          showNoteNames,
          showKeyHints,
          keyboardLayout,
          baseOctave,
          transpose
        );
        const voice = new Voice({ numBeats: measure.numerator, beatValue: measure.denominator }).setStrict(false);
        voice.addTickables(built.notes);
        const formatW = Math.max(90, stave.getNoteEndX() - stave.getNoteStartX() - 10);
        new Formatter().joinVoices([voice]).format([voice], formatW);
        voice.draw(context, stave);
        built.beams.forEach((b) => b.setContext(context).draw());
      }

      const svg = el.querySelector('svg');
      if (svg) {
        svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
        svg.removeAttribute('width');
        svg.removeAttribute('height');
        svg.style.width = '100%';
        svg.style.height = 'auto';
        svg.style.display = 'block';
      }
    } catch (err) {
      console.warn('[StaffView] VexFlow render error on measure', measure.number, err);
    }
  }, [
    measure,
    staffMode,
    showClefAndKey,
    showTimeSig,
    trebleEvents,
    bassEvents,
    inkColor,
    staffLineColor,
    activeColor,
    isActiveMeasure,
    playheadMs,
    showNoteNames,
    showKeyHints,
    keyboardLayout,
    baseOctave,
    transpose,
  ]);

  const progressRatio = isActiveMeasure
    ? Math.max(0, Math.min(1, (playheadMs - measure.startMs) / Math.max(1, measure.endMs - measure.startMs)))
    : 0;

  return (
    <button
      type="button"
      onClick={onSeek}
      data-measure={measure.number}
      className={`group relative text-left transition-colors duration-150 ${
        paperTheme === 'parchment'
          ? isActiveMeasure
            ? 'bg-amber-100/80 ring-1 ring-amber-500/70'
            : inLoopRange
              ? 'bg-amber-50/70 hover:bg-amber-100/40'
              : 'hover:bg-stone-200/40'
          : isActiveMeasure
            ? 'bg-eorzea-gold/10 ring-1 ring-eorzea-gold/60'
            : inLoopRange
              ? 'bg-eorzea-aether/5 hover:bg-eorzea-elevated/60'
              : 'hover:bg-eorzea-surface/70'
      }`}
    >
      <span
        className={`absolute top-1 left-1.5 z-10 text-[10px] font-semibold tabular-nums ${
          paperTheme === 'parchment' ? 'text-stone-500' : 'text-eorzea-muted'
        }`}
      >
        {measure.number}
      </span>

      {/* Live playhead cursor bar across active measure */}
      {isActiveMeasure && (
        <span
          className="pointer-events-none absolute top-2 bottom-2 z-10 w-0.5 rounded-full bg-eorzea-aether shadow-[0_0_8px_#5DD9E8]"
          style={{ left: `${Math.round(12 + progressRatio * 84)}%` }}
        />
      )}

      <div ref={containerRef} className="w-full" />
    </button>
  );
}

export function StaffView(props: StaffViewProps) {
  const {
    score,
    selectedTrackIds,
    playheadMs,
    ffxivRangeMode,
    showNoteNames,
    showKeyHints,
    keyboardLayout,
    baseOctave,
    transpose,
    paperTheme,
    loopEnabled,
    loopStartMeasure,
    loopEndMeasure,
    onSeekMeasure,
  } = props;

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const lastScrolledMeasureRef = useRef<number>(-1);

  const staffMode = useMemo(
    () => resolveStaffMode(score, selectedTrackIds).mode,
    [score, selectedTrackIds]
  );

  const activeMeasure = useMemo(() => findMeasureAtMs(score, playheadMs), [score, playheadMs]);

  useEffect(() => {
    if (activeMeasure === lastScrolledMeasureRef.current) return;
    lastScrolledMeasureRef.current = activeMeasure;
    const el = scrollRef.current?.querySelector(`[data-measure="${activeMeasure}"]`);
    if (el instanceof HTMLElement) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [activeMeasure]);

  return (
    <div
      ref={scrollRef}
      className={`h-full w-full overflow-y-auto px-4 py-4 ${
        paperTheme === 'parchment' ? 'bg-[#F7F3EA] text-[#1B2233]' : 'bg-[#0C1221] text-eorzea-ivory'
      }`}
    >
      {/* Score Sheet Header */}
      <div
        className={`mb-3 flex flex-wrap items-baseline justify-between gap-2 border-b pb-2 ${
          paperTheme === 'parchment' ? 'border-stone-300' : 'border-eorzea-border/60'
        }`}
      >
        <h3 className="font-display text-base font-bold tracking-tight">{score.title}</h3>
        <div
          className={`flex items-center gap-3 text-xs tabular-nums ${
            paperTheme === 'parchment' ? 'text-stone-600' : 'text-eorzea-muted'
          }`}
        >
          <span>♩ = {score.defaultBpm}</span>
          <span>
            {score.measures[0]?.numerator ?? 4}/{score.measures[0]?.denominator ?? 4}
          </span>
          <span>共 {score.totalMeasures} 小節</span>
          <span className="hidden sm:inline">點擊小節可跳轉</span>
        </div>
      </div>

      {/* Container-aware Measures Grid (auto-fits 2 per row in 3-col, 4+ in focus mode) */}
      <div
        className="grid gap-y-3"
        style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))' }}
      >
        {score.measures.map((m, idx) => {
          const prev = idx > 0 ? score.measures[idx - 1] : null;
          const showClefAndKey = idx === 0 || (prev !== null && prev.fifths !== m.fifths);
          const showTimeSig =
            idx === 0 || (prev !== null && (prev.numerator !== m.numerator || prev.denominator !== m.denominator));
          const inLoopRange =
            loopEnabled && m.number >= loopStartMeasure && m.number <= loopEndMeasure;

          return (
            <MeasureStaffCard
              key={m.number}
              score={score}
              measure={m}
              selectedTrackIds={selectedTrackIds}
              staffMode={staffMode}
              showClefAndKey={showClefAndKey}
              showTimeSig={showTimeSig}
              ffxivRangeMode={ffxivRangeMode}
              showNoteNames={showNoteNames}
              showKeyHints={showKeyHints}
              keyboardLayout={keyboardLayout}
              baseOctave={baseOctave}
              transpose={transpose}
              paperTheme={paperTheme}
              isActiveMeasure={m.number === activeMeasure}
              playheadMs={playheadMs}
              inLoopRange={inLoopRange}
              onSeek={() => onSeekMeasure(m.number)}
            />
          );
        })}
      </div>
    </div>
  );
}
