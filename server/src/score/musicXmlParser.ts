import { XMLParser } from 'fast-xml-parser';
import { unzipSync } from 'fflate';
import {
  SCORE_TRACK_COLORS,
  gmProgramToFfxivInstrument,
  type ParsedScore,
  type ScoreKeySignatureEvent,
  type ScoreMeasure,
  type ScoreNote,
  type ScoreTempoEvent,
  type ScoreTimeSignatureEvent,
  type ScoreTrack,
} from '@muse-sync/shared';
import {
  cleanScoreLabel,
  decodeOriginalFilename,
  decodeXmlBuffer,
  truncateGraphemeSafe,
} from './textEncoding.js';

const STANDARD_PPQ = 480;

const STEP_TO_SEMITONE: Record<string, number> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11,
};

type OrderedNode = Record<string, unknown> & { ':@'?: Record<string, string> };

function getTagName(node: OrderedNode): string | null {
  for (const key of Object.keys(node)) {
    if (key !== ':@' && key !== '#text') return key;
  }
  return null;
}

function getChildren(node: OrderedNode, tag?: string): OrderedNode[] {
  const name = tag ?? getTagName(node);
  if (!name) return [];
  const val = node[name];
  return Array.isArray(val) ? (val as OrderedNode[]) : [];
}

function findChild(children: OrderedNode[], tag: string): OrderedNode | undefined {
  return children.find((c) => Object.prototype.hasOwnProperty.call(c, tag));
}

function findAllChildren(children: OrderedNode[], tag: string): OrderedNode[] {
  return children.filter((c) => Object.prototype.hasOwnProperty.call(c, tag));
}

function getText(node: OrderedNode | undefined): string {
  if (!node) return '';
  const tag = getTagName(node);
  if (!tag) return '';
  const val = node[tag];
  if (typeof val === 'string' || typeof val === 'number') return String(val).trim();
  if (Array.isArray(val)) {
    for (const item of val as OrderedNode[]) {
      if (item && typeof item === 'object' && '#text' in item) {
        return String(item['#text']).trim();
      }
    }
  }
  return '';
}

function getAttr(node: OrderedNode | undefined, attr: string): string | undefined {
  return node?.[':@']?.[`@_${attr}`];
}

function decodeXmlAttributeEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const cp = parseInt(dec, 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    })
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function normalizeZipPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\.?\//, '').normalize('NFC');
}

function extractXmlFromMxl(buffer: Buffer): Uint8Array {
  const files = unzipSync(new Uint8Array(buffer));
  const containerBytes = files['META-INF/container.xml'];
  let rootPath: string | null = null;

  if (containerBytes) {
    const containerXml = decodeXmlBuffer(containerBytes);
    const match = containerXml.match(/full-path\s*=\s*["']([^"']+)["']/i);
    if (match && match[1]) {
      rootPath = decodeXmlAttributeEntities(match[1].trim());
    }
  }

  if (rootPath) {
    if (files[rootPath]) {
      return files[rootPath];
    }
    const candidates = new Set<string>([normalizeZipPath(rootPath)]);
    try {
      candidates.add(normalizeZipPath(decodeURIComponent(rootPath)));
    } catch {
      // ignore malformed percent-encoding
    }
    for (const [name, bytes] of Object.entries(files)) {
      if (
        candidates.has(normalizeZipPath(name)) ||
        candidates.has(normalizeZipPath(decodeOriginalFilename(name)))
      ) {
        return bytes;
      }
    }
  }

  // Fallback: pick first .musicxml or .xml outside META-INF
  for (const [name, bytes] of Object.entries(files)) {
    const lower = name.toLowerCase();
    if (!lower.startsWith('meta-inf/') && (lower.endsWith('.musicxml') || lower.endsWith('.xml'))) {
      return bytes;
    }
  }

  throw new Error('MXL 壓縮檔內找不到有效的 MusicXML 樂譜檔案');
}

function buildTickToMsConverter(tempos: ScoreTempoEvent[], ppq: number): (tick: number) => number {
  const sorted = [...tempos].sort((a, b) => a.tick - b.tick);
  if (sorted.length === 0 || sorted[0].tick > 0) {
    sorted.unshift({ tick: 0, timeMs: 0, bpm: sorted[0]?.bpm ?? 120 });
  }

  // Recompute exact cumulative timeMs at each tempo change
  let prevTick = 0;
  let prevMs = 0;
  let prevBpm = sorted[0].bpm;
  sorted[0].timeMs = 0;

  for (let i = 1; i < sorted.length; i++) {
    const deltaTicks = Math.max(0, sorted[i].tick - prevTick);
    const msPerTick = 60_000 / (prevBpm * ppq);
    prevMs += deltaTicks * msPerTick;
    sorted[i].timeMs = prevMs;
    prevTick = sorted[i].tick;
    prevBpm = sorted[i].bpm;
  }

  return (tick: number): number => {
    const clampedTick = Math.max(0, tick);
    let idx = 0;
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i].tick <= clampedTick) idx = i;
      else break;
    }
    const seg = sorted[idx];
    const msPerTick = 60_000 / (seg.bpm * ppq);
    return seg.timeMs + (clampedTick - seg.tick) * msPerTick;
  };
}

export function parseMusicXmlBuffer(
  buffer: Buffer,
  isMxl: boolean,
  fallbackTitle: string,
  id: string,
  sourceFormat: 'musicxml' | 'mxl' | 'pdf' = isMxl ? 'mxl' : 'musicxml'
): ParsedScore {
  const xmlBytes = isMxl
    ? extractXmlFromMxl(buffer)
    : new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const xmlText = decodeXmlBuffer(xmlBytes);

  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    preserveOrder: true,
    trimValues: true,
    parseTagValue: false,
    htmlEntities: true,
  });

  const parsed = parser.parse(xmlText) as OrderedNode[];
  const scorePartwise = parsed.find((n) => Object.prototype.hasOwnProperty.call(n, 'score-partwise'));
  if (!scorePartwise) {
    throw new Error('不支援的 MusicXML 格式（僅支援 score-partwise）');
  }

  const rootChildren = getChildren(scorePartwise, 'score-partwise');

  // Extract title from <work><work-title> or <movement-title>
  let title = fallbackTitle;
  const workNode = findChild(rootChildren, 'work');
  const workTitle = cleanScoreLabel(
    workNode ? getText(findChild(getChildren(workNode, 'work'), 'work-title')) : ''
  );
  const movementTitle = cleanScoreLabel(getText(findChild(rootChildren, 'movement-title')));
  const extractedTitle = workTitle || movementTitle;
  const isAudiverisTempName = sourceFormat === 'pdf' && extractedTitle.toLowerCase() === 'input';
  if (extractedTitle && !isAudiverisTempName && extractedTitle.toLowerCase() !== 'untitled') {
    title = truncateGraphemeSafe(extractedTitle, 80);
  }

  // Parse <part-list> metadata
  const partMeta = new Map<string, { name: string; gmProgram: number; channel: number; isDrum: boolean }>();
  const partListNode = findChild(rootChildren, 'part-list');
  if (partListNode) {
    for (const sp of findAllChildren(getChildren(partListNode, 'part-list'), 'score-part')) {
      const partId = getAttr(sp, 'id') ?? `P${partMeta.size + 1}`;
      const spChildren = getChildren(sp, 'score-part');
      const rawPartName = cleanScoreLabel(getText(findChild(spChildren, 'part-name')));
      const name = rawPartName
        ? truncateGraphemeSafe(rawPartName, 40)
        : `聲部 ${partMeta.size + 1}`;
      let gmProgram = 0;
      let channel = partMeta.size;
      let isDrum = false;

      const midiInst = findChild(spChildren, 'midi-instrument');
      if (midiInst) {
        const miChildren = getChildren(midiInst, 'midi-instrument');
        const progStr = getText(findChild(miChildren, 'midi-program'));
        const chStr = getText(findChild(miChildren, 'midi-channel'));
        if (progStr) gmProgram = Math.max(0, Math.min(127, Number(progStr) - 1));
        if (chStr) {
          channel = Math.max(0, Number(chStr) - 1);
          if (channel === 9) isDrum = true;
        }
      }

      partMeta.set(partId, { name, gmProgram, channel, isDrum });
    }
  }

  const partNodes = findAllChildren(rootChildren, 'part');
  if (partNodes.length === 0) {
    throw new Error('MusicXML 中沒有任何樂譜聲部');
  }

  // First pass: collect global measure timeline (time sig, key sig, tempo) across parts
  const measureTickMeta = new Map<
    number,
    { numerator: number; denominator: number; fifths: number; mode: 'major' | 'minor'; durationTicks: number }
  >();
  const rawTempos: Array<{ measureIdx: number; offsetTickInMeasure: number; bpm: number }> = [];

  const rawPartNotes: Array<{
    partId: string;
    hasGrandStaff: boolean;
    notes: Array<{
      midi: number;
      velocity: number;
      measureIdx: number;
      offsetTickInMeasure: number;
      durationTicks: number;
      staff: 1 | 2;
      voice: number;
      tieStart: boolean;
      tieEnd: boolean;
      isDrum: boolean;
    }>;
  }> = [];

  for (const partNode of partNodes) {
    const partId = getAttr(partNode, 'id') ?? `P${rawPartNotes.length + 1}`;
    const meta = partMeta.get(partId);
    const measures = findAllChildren(getChildren(partNode, 'part'), 'measure');

    let divisions = 1;
    let curNum = 4;
    let curDen = 4;
    let curFifths = 0;
    let curMode: 'major' | 'minor' = 'major';
    let hasGrandStaff = false;

    const notesForPart: (typeof rawPartNotes)[number]['notes'] = [];

    for (let mIdx = 0; mIdx < measures.length; mIdx++) {
      const mNode = measures[mIdx];
      const mChildren = getChildren(mNode, 'measure');

      let cursorDiv = 0;
      let lastNonChordStartDiv = 0;
      let maxCursorDiv = 0;

      for (const child of mChildren) {
        const tag = getTagName(child);
        if (!tag) continue;

        if (tag === 'attributes') {
          const aChildren = getChildren(child, 'attributes');
          const divStr = getText(findChild(aChildren, 'divisions'));
          if (divStr && Number(divStr) > 0) divisions = Number(divStr);

          const stavesStr = getText(findChild(aChildren, 'staves'));
          if (stavesStr && Number(stavesStr) >= 2) hasGrandStaff = true;

          const keyNode = findChild(aChildren, 'key');
          if (keyNode) {
            const kChildren = getChildren(keyNode, 'key');
            const fStr = getText(findChild(kChildren, 'fifths'));
            if (fStr !== '') curFifths = Math.max(-7, Math.min(7, Number(fStr) || 0));
            const modeStr = getText(findChild(kChildren, 'mode')).toLowerCase();
            curMode = modeStr === 'minor' ? 'minor' : 'major';
          }

          const timeNode = findChild(aChildren, 'time');
          if (timeNode) {
            const tChildren = getChildren(timeNode, 'time');
            const beatsStr = getText(findChild(tChildren, 'beats'));
            const beatTypeStr = getText(findChild(tChildren, 'beat-type'));
            if (beatsStr && beatTypeStr) {
              curNum = Math.max(1, Math.min(16, Number(beatsStr) || 4));
              curDen = Math.max(1, Math.min(16, Number(beatTypeStr) || 4));
            }
          }
        } else if (tag === 'direction') {
          const dChildren = getChildren(child, 'direction');
          const soundNode = findChild(dChildren, 'sound');
          const tempoAttr = getAttr(soundNode, 'tempo');
          let bpm = tempoAttr ? Number(tempoAttr) : 0;

          if (!bpm) {
            const dirType = findChild(dChildren, 'direction-type');
            if (dirType) {
              const metro = findChild(getChildren(dirType, 'direction-type'), 'metronome');
              if (metro) {
                const pm = Number(getText(findChild(getChildren(metro, 'metronome'), 'per-minute')));
                if (pm > 0) bpm = pm;
              }
            }
          }

          if (bpm >= 20 && bpm <= 360) {
            rawTempos.push({
              measureIdx: mIdx,
              offsetTickInMeasure: Math.round((cursorDiv * STANDARD_PPQ) / Math.max(1, divisions)),
              bpm: Math.round(bpm),
            });
          }
        } else if (tag === 'sound') {
          const tempoAttr = getAttr(child, 'tempo');
          const bpm = tempoAttr ? Number(tempoAttr) : 0;
          if (bpm >= 20 && bpm <= 360) {
            rawTempos.push({
              measureIdx: mIdx,
              offsetTickInMeasure: Math.round((cursorDiv * STANDARD_PPQ) / Math.max(1, divisions)),
              bpm: Math.round(bpm),
            });
          }
        } else if (tag === 'backup') {
          const dur = Number(getText(findChild(getChildren(child, 'backup'), 'duration'))) || 0;
          cursorDiv = Math.max(0, cursorDiv - dur);
        } else if (tag === 'forward') {
          const dur = Number(getText(findChild(getChildren(child, 'forward'), 'duration'))) || 0;
          cursorDiv += dur;
          if (cursorDiv > maxCursorDiv) maxCursorDiv = cursorDiv;
        } else if (tag === 'note') {
          const nChildren = getChildren(child, 'note');
          const isGrace = Boolean(findChild(nChildren, 'grace'));
          const isChord = Boolean(findChild(nChildren, 'chord'));
          const isRest = Boolean(findChild(nChildren, 'rest'));
          const durDiv = Number(getText(findChild(nChildren, 'duration'))) || 0;

          const noteStartDiv = isChord ? lastNonChordStartDiv : cursorDiv;
          if (!isChord && !isGrace) {
            lastNonChordStartDiv = cursorDiv;
            cursorDiv += durDiv;
            if (cursorDiv > maxCursorDiv) maxCursorDiv = cursorDiv;
          }

          if (isRest || isGrace) continue;

          const pitchNode = findChild(nChildren, 'pitch');
          const unpitchedNode = findChild(nChildren, 'unpitched');
          let midi: number | null = null;
          let isDrumNote = Boolean(meta?.isDrum);

          if (pitchNode) {
            const pChildren = getChildren(pitchNode, 'pitch');
            const step = getText(findChild(pChildren, 'step')).toUpperCase();
            const alter = Number(getText(findChild(pChildren, 'alter'))) || 0;
            const octave = Number(getText(findChild(pChildren, 'octave')));
            const baseSemi = STEP_TO_SEMITONE[step];
            if (baseSemi !== undefined && !Number.isNaN(octave)) {
              midi = Math.max(0, Math.min(127, (octave + 1) * 12 + baseSemi + alter));
            }
          } else if (unpitchedNode) {
            midi = 60;
            isDrumNote = true;
          }

          if (midi === null) continue;

          const staffNum = Number(getText(findChild(nChildren, 'staff'))) === 2 ? 2 : 1;
          if (staffNum === 2) hasGrandStaff = true;
          const voiceNum = Number(getText(findChild(nChildren, 'voice'))) || 1;

          const tieNodes = findAllChildren(nChildren, 'tie');
          let tieStart = false;
          let tieEnd = false;
          for (const t of tieNodes) {
            const typ = getAttr(t, 'type');
            if (typ === 'start') tieStart = true;
            if (typ === 'stop') tieEnd = true;
          }

          const startTickInM = Math.round((noteStartDiv * STANDARD_PPQ) / Math.max(1, divisions));
          const durTicks = Math.max(30, Math.round((Math.max(1, durDiv) * STANDARD_PPQ) / Math.max(1, divisions)));

          notesForPart.push({
            midi,
            velocity: 92,
            measureIdx: mIdx,
            offsetTickInMeasure: startTickInM,
            durationTicks: durTicks,
            staff: staffNum,
            voice: voiceNum,
            tieStart,
            tieEnd,
            isDrum: isDrumNote,
          });
        }
      }

      const nominalMeasureTicks = Math.round(curNum * (4 / curDen) * STANDARD_PPQ);
      const actualDivTicks = maxCursorDiv > 0 ? Math.round((maxCursorDiv * STANDARD_PPQ) / Math.max(1, divisions)) : nominalMeasureTicks;
      const measureDurTicks = Math.max(Math.min(actualDivTicks, nominalMeasureTicks * 2), Math.round(nominalMeasureTicks * 0.25));

      const existing = measureTickMeta.get(mIdx);
      if (!existing) {
        measureTickMeta.set(mIdx, {
          numerator: curNum,
          denominator: curDen,
          fifths: curFifths,
          mode: curMode,
          durationTicks: actualDivTicks > 0 && actualDivTicks <= nominalMeasureTicks ? actualDivTicks : nominalMeasureTicks,
        });
      } else {
        existing.durationTicks = Math.max(existing.durationTicks, measureDurTicks);
      }
    }

    rawPartNotes.push({ partId, hasGrandStaff, notes: notesForPart });
  }

  const totalMeasures = Math.max(1, measureTickMeta.size);
  const measureStartTicks: number[] = [];
  const timeSignatures: ScoreTimeSignatureEvent[] = [];
  const keySignatures: ScoreKeySignatureEvent[] = [];

  let runningTick = 0;
  let lastNum = -1;
  let lastDen = -1;
  let lastFifths = 99;
  let lastMode: 'major' | 'minor' = 'major';

  for (let mIdx = 0; mIdx < totalMeasures; mIdx++) {
    const mm = measureTickMeta.get(mIdx) ?? {
      numerator: 4,
      denominator: 4,
      fifths: 0,
      mode: 'major' as const,
      durationTicks: 4 * STANDARD_PPQ,
    };
    measureStartTicks.push(runningTick);
    if (mm.numerator !== lastNum || mm.denominator !== lastDen) {
      timeSignatures.push({
        tick: runningTick,
        measure: mIdx + 1,
        numerator: mm.numerator,
        denominator: mm.denominator,
      });
      lastNum = mm.numerator;
      lastDen = mm.denominator;
    }
    if (mm.fifths !== lastFifths || mm.mode !== lastMode) {
      keySignatures.push({
        tick: runningTick,
        measure: mIdx + 1,
        fifths: mm.fifths,
        mode: mm.mode,
      });
      lastFifths = mm.fifths;
      lastMode = mm.mode;
    }
    runningTick += mm.durationTicks;
  }

  // Deduplicate & build tempo map
  const tempoByTick = new Map<number, number>();
  for (const t of rawTempos) {
    const absTick = (measureStartTicks[t.measureIdx] ?? 0) + t.offsetTickInMeasure;
    tempoByTick.set(absTick, t.bpm);
  }
  if (!tempoByTick.has(0)) {
    const first = rawTempos[0]?.bpm ?? 120;
    tempoByTick.set(0, first);
  }
  const tempos: ScoreTempoEvent[] = Array.from(tempoByTick.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([tick, bpm]) => ({ tick, timeMs: 0, bpm }));

  const tickToMs = buildTickToMsConverter(tempos, STANDARD_PPQ);

  // Build final measures
  const measures: ScoreMeasure[] = [];
  for (let mIdx = 0; mIdx < totalMeasures; mIdx++) {
    const mm = measureTickMeta.get(mIdx)!;
    const startTick = measureStartTicks[mIdx];
    const endTick = startTick + mm.durationTicks;
    measures.push({
      index: mIdx,
      number: mIdx + 1,
      startTick,
      endTick,
      startMs: tickToMs(startTick),
      endMs: tickToMs(endTick),
      numerator: mm.numerator,
      denominator: mm.denominator,
      fifths: mm.fifths,
      mode: mm.mode,
    });
  }

  // Build final tracks
  const tracks: ScoreTrack[] = [];
  let noteCounter = 0;
  let maxEndMs = measures.length > 0 ? measures[measures.length - 1].endMs : 0;

  for (let i = 0; i < rawPartNotes.length; i++) {
    const part = rawPartNotes[i];
    if (part.notes.length === 0) continue;
    const meta = partMeta.get(part.partId) ?? {
      name: `聲部 ${i + 1}`,
      gmProgram: 0,
      channel: i,
      isDrum: false,
    };

    const trackId = `track-${tracks.length}`;
    let minNote = 127;
    let maxNote = 0;
    const finalNotes: ScoreNote[] = [];

    for (const rn of part.notes) {
      const mStartTick = measureStartTicks[rn.measureIdx] ?? 0;
      const absStartTick = mStartTick + rn.offsetTickInMeasure;
      const absEndTick = absStartTick + rn.durationTicks;
      const startMs = tickToMs(absStartTick);
      const endMs = tickToMs(absEndTick);
      const durationMs = Math.max(40, endMs - startMs);
      if (endMs > maxEndMs) maxEndMs = endMs;

      if (rn.midi < minNote) minNote = rn.midi;
      if (rn.midi > maxNote) maxNote = rn.midi;

      finalNotes.push({
        id: `n-${++noteCounter}`,
        trackId,
        midi: rn.midi,
        velocity: rn.velocity,
        startTick: absStartTick,
        durationTicks: rn.durationTicks,
        startMs,
        durationMs,
        measure: rn.measureIdx + 1,
        beatInMeasure: rn.offsetTickInMeasure / STANDARD_PPQ,
        staff: rn.staff,
        voice: rn.voice,
        tieStart: rn.tieStart || undefined,
        tieEnd: rn.tieEnd || undefined,
        isDrum: rn.isDrum || undefined,
      });
    }

    finalNotes.sort((a, b) => a.startMs - b.startMs || a.midi - b.midi);

    tracks.push({
      id: trackId,
      index: tracks.length,
      name: meta.name,
      gmProgram: meta.gmProgram,
      suggestedInstrument: gmProgramToFfxivInstrument(meta.gmProgram, meta.isDrum),
      isDrum: meta.isDrum,
      channel: meta.channel,
      color: SCORE_TRACK_COLORS[tracks.length % SCORE_TRACK_COLORS.length],
      minNote,
      maxNote,
      noteCount: finalNotes.length,
      hasGrandStaff: part.hasGrandStaff,
      notes: finalNotes,
    });
  }

  if (tracks.length === 0) {
    throw new Error('樂譜中沒有偵測到任何有效音符');
  }

  return {
    id,
    title: title.trim() || fallbackTitle,
    sourceFormat,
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
}
