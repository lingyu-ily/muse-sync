import { createRequire } from 'node:module';
import type { Midi as MidiClass } from '@tonejs/midi';
import { zipSync, strToU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  ScorePlaybackWindowTracker,
  buildScoreSteps,
  computeRoomWaitState,
  computeSyncedScorePositionMs,
  computeWaitFlowState,
  createDefaultPlaybackState,
  fifthsToKeyLabel,
  gmProgramToFfxivInstrument,
  isSyncedScorePlaybackActive,
  midiToJianpu,
} from '@muse-sync/shared';
import { FollowEngine } from '../../../client/src/score/followEngine.js';
import { RoomManager } from '../roomManager.js';
import { parseMidiBuffer } from '../score/midiParser.js';
import { parseMusicXmlBuffer } from '../score/musicXmlParser.js';
import { decodeOriginalFilename } from '../score/textEncoding.js';

const require = createRequire(import.meta.url);
const { Midi } = require('@tonejs/midi') as { Midi: typeof MidiClass };
const { writeMidi } = require('midi-file') as {
  writeMidi: (data: {
    header: { format: number; numTracks: number; ticksPerBeat: number };
    tracks: Array<Array<Record<string, unknown>>>;
  }) => number[];
};

function bytesToRawMidiString(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('latin1');
}

function makeRawEncodedMidiBuffer(
  titleBytes: Uint8Array | null,
  trackSpecs: Array<{ nameBytes: Uint8Array; program?: number; note?: number }>
): Buffer {
  const metaTrack: Array<Record<string, unknown>> = [];
  if (titleBytes) {
    metaTrack.push({
      deltaTime: 0,
      meta: true,
      type: 'trackName',
      text: bytesToRawMidiString(titleBytes),
    });
  }
  metaTrack.push(
    { deltaTime: 0, meta: true, type: 'setTempo', microsecondsPerBeat: 500_000 },
    { deltaTime: 0, meta: true, type: 'endOfTrack' }
  );

  const noteTracks = trackSpecs.map((spec, idx) => [
    {
      deltaTime: 0,
      meta: true,
      type: 'trackName',
      text: bytesToRawMidiString(spec.nameBytes),
    },
    {
      deltaTime: 0,
      channel: idx % 9,
      type: 'programChange',
      programNumber: spec.program ?? 0,
    },
    {
      deltaTime: 0,
      channel: idx % 9,
      type: 'noteOn',
      noteNumber: spec.note ?? 60 + idx * 2,
      velocity: 96,
    },
    {
      deltaTime: 480,
      channel: idx % 9,
      type: 'noteOff',
      noteNumber: spec.note ?? 60 + idx * 2,
      velocity: 0,
    },
    { deltaTime: 0, meta: true, type: 'endOfTrack' },
  ]);

  const rawBytes = writeMidi({
    header: { format: 1, numTracks: 1 + noteTracks.length, ticksPerBeat: 480 },
    tracks: [metaTrack, ...noteTracks],
  });
  return Buffer.from(rawBytes);
}

function makeEncodedMusicXml(
  encodingDecl: string,
  titleBytes: Uint8Array,
  partNameBytes: Uint8Array
): Buffer {
  const head = Buffer.from(
    `<?xml version="1.0" encoding="${encodingDecl}"?>\n<score-partwise version="4.0"><work><work-title>`,
    'ascii'
  );
  const mid = Buffer.from(
    `</work-title></work><part-list><score-part id="P1"><part-name>`,
    'ascii'
  );
  const tail = Buffer.from(
    `</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration></note></measure></part></score-partwise>`,
    'ascii'
  );
  return Buffer.concat([head, Buffer.from(titleBytes), mid, Buffer.from(partNameBytes), tail]);
}

function makeSampleMidiBuffer(): Buffer {
  const midi = new Midi();
  midi.header.name = 'Eorzea Prelude';
  midi.header.setTempo(120);
  midi.header.timeSignatures.push({ ticks: 0, timeSignature: [4, 4] });
  midi.header.keySignatures.push({ ticks: 0, key: 'G', scale: 'major' });

  // Track 0: Piano with wide range across C4 -> triggers Grand Staff
  const piano = midi.addTrack();
  piano.name = 'Grand Piano';
  piano.instrument.number = 0;
  piano.addNote({ midi: 60, time: 0, duration: 0.5, velocity: 0.8 });
  piano.addNote({ midi: 64, time: 0, duration: 0.5, velocity: 0.8 });
  piano.addNote({ midi: 43, time: 0, duration: 1.0, velocity: 0.7 }); // G2 (< C3 -> folded in FFXIV mode)
  piano.addNote({ midi: 72, time: 0.5, duration: 0.5, velocity: 0.8 });

  // Track 1: Flute melody
  const flute = midi.addTrack();
  flute.name = 'Lead Flute';
  flute.instrument.number = 73;
  flute.addNote({ midi: 79, time: 0, duration: 0.5, velocity: 0.85 });
  flute.addNote({ midi: 81, time: 0.5, duration: 0.5, velocity: 0.85 });

  const bytes = Buffer.from(midi.toArray());
  // Workaround for @tonejs/midi's known encoder bug (writes keyIndex+7 instead of keyIndex-7 in FF 59 02)
  const ksIdx = bytes.indexOf(Buffer.from([0xff, 0x59, 0x02]));
  if (ksIdx >= 0) {
    bytes[ksIdx + 3] = 1; // Standard SMF: +1 sharp (G major)
    bytes[ksIdx + 4] = 0; // major
  }
  return bytes;
}

const SAMPLE_MUSICXML = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <work><work-title>Crystal Theme</work-title></work>
  <part-list>
    <score-part id="P1">
      <part-name>Harp</part-name>
      <midi-instrument id="P1-I1">
        <midi-channel>1</midi-channel>
        <midi-program>47</midi-program>
      </midi-instrument>
    </score-part>
  </part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>2</divisions>
        <key><fifths>1</fifths><mode>major</mode></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <staves>2</staves>
      </attributes>
      <direction><sound tempo="100"/></direction>
      <note>
        <pitch><step>G</step><octave>4</octave></pitch>
        <duration>2</duration><voice>1</voice><staff>1</staff>
      </note>
      <note>
        <chord/>
        <pitch><step>B</step><octave>4</octave></pitch>
        <duration>2</duration><voice>1</voice><staff>1</staff>
      </note>
      <note>
        <pitch><step>D</step><octave>5</octave></pitch>
        <duration>2</duration><voice>1</voice><staff>1</staff>
      </note>
      <backup><duration>4</duration></backup>
      <note>
        <pitch><step>G</step><octave>3</octave></pitch>
        <duration>4</duration><voice>2</voice><staff>2</staff>
      </note>
    </measure>
  </part>
</score-partwise>`;

describe('Score Parsers (MIDI & MusicXML/MXL)', () => {
  it('parses multi-track MIDI with measures, key signature, grand staff detection, and FFXIV instrument mapping', () => {
    const buf = makeSampleMidiBuffer();
    const score = parseMidiBuffer(buf, 'Fallback', 'score-1');

    expect(score.title).toBe('Eorzea Prelude');
    expect(score.defaultBpm).toBe(120);
    expect(score.tracks).toHaveLength(2);
    expect(score.tracks[0].hasGrandStaff).toBe(true);
    expect(score.tracks[0].suggestedInstrument).toBe('piano');
    expect(score.tracks[1].suggestedInstrument).toBe('flute');
    expect(score.measures.length).toBeGreaterThanOrEqual(1);
    expect(score.measures[0].fifths).toBe(1); // G major
  });

  it('parses uncompressed MusicXML and compressed MXL with chords, backup, and grand staff', () => {
    const rawScore = parseMusicXmlBuffer(Buffer.from(SAMPLE_MUSICXML, 'utf8'), false, 'Fallback', 'xml-1');
    expect(rawScore.title).toBe('Crystal Theme');
    expect(rawScore.defaultBpm).toBe(100);
    expect(rawScore.tracks).toHaveLength(1);
    expect(rawScore.tracks[0].suggestedInstrument).toBe('harp'); // GM 47 (1-indexed) -> 46 (0-indexed) Harp
    expect(rawScore.tracks[0].hasGrandStaff).toBe(true);
    expect(rawScore.tracks[0].notes).toHaveLength(4);

    // Verify chord notes share startMs = 0 on staff 1 and bass note shares startMs = 0 on staff 2
    const atZero = rawScore.tracks[0].notes.filter((n) => n.startMs === 0);
    expect(atZero).toHaveLength(3);
    expect(atZero.some((n) => n.staff === 2 && n.midi === 55)).toBe(true);

    // Test compressed .mxl round-trip
    const mxlBytes = zipSync({
      'META-INF/container.xml': strToU8(
        '<container><rootfiles><rootfile full-path="score.musicxml"/></rootfiles></container>'
      ),
      'score.musicxml': strToU8(SAMPLE_MUSICXML),
    });
    const mxlScore = parseMusicXmlBuffer(Buffer.from(mxlBytes), true, 'Fallback', 'mxl-1');
    expect(mxlScore.title).toBe('Crystal Theme');
    expect(mxlScore.tracks[0].notes).toHaveLength(4);
  });

  it('decodes uploaded Chinese filenames safely without truncating already-decoded Unicode', () => {
    // Classic Multer latin1-decoded UTF-8 bytes
    const latin1Wrapped = Buffer.from('夢中的婚禮.mid', 'utf8').toString('latin1');
    expect(decodeOriginalFilename(latin1Wrapped)).toBe('夢中的婚禮.mid');

    // Already valid Unicode (e.g. RFC 5987 filename* or defParamCharset: 'utf8') — must NOT truncate "中國"
    expect(decodeOriginalFilename('中國.mid')).toBe('中國.mid');
    expect(decodeOriginalFilename('中文測試樂譜.musicxml')).toBe('中文測試樂譜.musicxml');

    // macOS NFD decomposed filename normalizes to NFC
    expect(decodeOriginalFilename('ヒ\u309aアノ_e\u0301tude.mid')).toBe('ピアノ_étude.mid');
  });

  it('decodes UTF-8 Chinese MIDI titles and track names including trailing 0xA0 UTF-8 bytes', () => {
    // Note: UTF-8 for "你" is E4 BD A0 and "綠" is E7 B6 A0 — trimming before decoding would corrupt them
    const buf = makeRawEncodedMidiBuffer(Buffer.from('夢中的婚禮 給你的綠', 'utf8'), [
      { nameBytes: Buffer.from('鋼琴主旋律 給你', 'utf8'), program: 0 },
      { nameBytes: Buffer.from('長笛副旋律 綠', 'utf8'), program: 73 },
      { nameBytes: Buffer.from('豎琴伴奏', 'utf8'), program: 46 },
    ]);

    const score = parseMidiBuffer(buf, '預設名稱', 'midi-utf8');
    expect(score.title).toBe('夢中的婚禮 給你的綠');
    expect(score.tracks.map((t) => t.name)).toEqual(['鋼琴主旋律 給你', '長笛副旋律 綠', '豎琴伴奏']);
  });

  it('decodes Big5 Traditional Chinese MIDI titles and multi-track names accurately', () => {
    const buf = makeRawEncodedMidiBuffer(
      Uint8Array.from([0xb9, 0xda, 0xa4, 0xa4, 0xaa, 0xba, 0xb1, 0x42, 0xc2, 0xa7]), // 夢中的婚禮
      [
        { nameBytes: Uint8Array.from([0xbf, 0xfb, 0xb5, 0x5e]), program: 0 }, // 鋼琴
        { nameBytes: Uint8Array.from([0xaa, 0xf8, 0xb2, 0xc3]), program: 73 }, // 長笛
        { nameBytes: Uint8Array.from([0xa5, 0x44, 0xb1, 0xdb, 0xab, 0xdf]), program: 40 }, // 主旋律
      ]
    );

    const score = parseMidiBuffer(buf, '預設名稱', 'midi-big5');
    expect(score.title).toBe('夢中的婚禮');
    expect(score.tracks.map((t) => t.name)).toEqual(['鋼琴', '長笛', '主旋律']);
  });

  it('decodes GBK/GB18030 Simplified Chinese MIDI titles and track names (including 2-byte UTF-8 collision bytes)', () => {
    const buf = makeRawEncodedMidiBuffer(
      Uint8Array.from([0xc3, 0xce, 0xd6, 0xd0, 0xb5, 0xc4, 0xbb, 0xe9, 0xc0, 0xf1]), // 梦中的婚礼
      [
        { nameBytes: Uint8Array.from([0xb8, 0xd6, 0xc7, 0xd9]), program: 0 }, // 钢琴
        { nameBytes: Uint8Array.from([0xd3, 0xd2, 0xca, 0xd6]), program: 0 }, // 右手
        { nameBytes: Uint8Array.from([0xd7, 0xf3, 0xca, 0xd6]), program: 0 }, // 左手
        { nameBytes: Uint8Array.from([0xd1, 0xa9, 0xd2, 0xb9]), program: 46 }, // 雪夜 (D1 A9 D2 B9 collides with UTF-8 Cyrillic!)
      ]
    );

    const score = parseMidiBuffer(buf, '預設名稱', 'midi-gbk');
    expect(score.title).toBe('梦中的婚礼');
    expect(score.tracks.map((t) => t.name)).toEqual(['钢琴', '右手', '左手', '雪夜']);
  });

  it('decodes Shift_JIS Japanese and Windows-1252 Western MIDI metadata and preserves Chinese fallbackTitle', () => {
    const sjisBuf = makeRawEncodedMidiBuffer(
      Uint8Array.from([0x90, 0xe7, 0x96, 0x7b, 0x8d, 0xf7]), // 千本桜
      [
        { nameBytes: Uint8Array.from([0x83, 0x73, 0x83, 0x41, 0x83, 0x6d]), program: 0 }, // ピアノ
        { nameBytes: Uint8Array.from([0x83, 0x74, 0x83, 0x8b, 0x81, 0x5b, 0x83, 0x67]), program: 73 }, // フルート
      ]
    );
    const sjisScore = parseMidiBuffer(sjisBuf, '預設名稱', 'midi-sjis');
    expect(sjisScore.title).toBe('千本桜');
    expect(sjisScore.tracks.map((t) => t.name)).toEqual(['ピアノ', 'フルート']);

    const win1252Buf = makeRawEncodedMidiBuffer(
      Uint8Array.from([0x46, 0xfc, 0x72, 0x20, 0x45, 0x6c, 0x69, 0x73, 0x65]), // Für Elise
      [{ nameBytes: Uint8Array.from([0x43, 0x61, 0x66, 0xe9]), program: 0 }] // Café
    );
    const winScore = parseMidiBuffer(win1252Buf, 'Fallback', 'midi-win1252');
    expect(winScore.title).toBe('Für Elise');
    expect(winScore.tracks[0].name).toBe('Café');

    // Empty header name falls back to Chinese uploaded filename
    const noTitleBuf = makeRawEncodedMidiBuffer(null, [
      { nameBytes: Buffer.from('主旋律', 'utf8'), program: 0 },
    ]);
    const fallbackScore = parseMidiBuffer(noTitleBuf, '晴天', 'midi-fallback');
    expect(fallbackScore.title).toBe('晴天');
    expect(fallbackScore.tracks[0].name).toBe('主旋律');
  });

  it('decodes Chinese MusicXML/MXL across UTF-16LE, Big5, GBK, XML numeric entities, and PDF OMR fallback title', () => {
    // 1. UTF-16LE with BOM inside .mxl with URL-encoded Chinese full-path
    const utf16XmlStr = SAMPLE_MUSICXML.replace('Crystal Theme', '夢中的婚禮').replace('Harp', '豎琴主奏');
    const utf16LeBuf = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(utf16XmlStr, 'utf16le')]);
    const mxlUtf16 = zipSync({
      'META-INF/container.xml': strToU8(
        '<container><rootfiles><rootfile full-path="%E5%A4%A2%E4%B8%AD%E7%9A%84%E5%A9%9A%E7%A6%AE.musicxml"/></rootfiles></container>'
      ),
      '夢中的婚禮.musicxml': new Uint8Array(utf16LeBuf),
    });
    const mxlScore = parseMusicXmlBuffer(Buffer.from(mxlUtf16), true, '預設', 'mxl-utf16');
    expect(mxlScore.title).toBe('夢中的婚禮');
    expect(mxlScore.tracks[0].name).toBe('豎琴主奏');

    // 2. Declared Big5 XML
    const big5Xml = makeEncodedMusicXml(
      'Big5',
      Uint8Array.from([0xb9, 0xda, 0xa4, 0xa4, 0xaa, 0xba, 0xb1, 0x42, 0xc2, 0xa7]), // 夢中的婚禮
      Uint8Array.from([0xbf, 0xfb, 0xb5, 0x5e]) // 鋼琴
    );
    const big5Score = parseMusicXmlBuffer(big5Xml, false, '預設', 'xml-big5');
    expect(big5Score.title).toBe('夢中的婚禮');
    expect(big5Score.tracks[0].name).toBe('鋼琴');

    // 3. Declared GBK XML
    const gbkXml = makeEncodedMusicXml(
      'GBK',
      Uint8Array.from([0xc3, 0xce, 0xd6, 0xd0, 0xb5, 0xc4, 0xbb, 0xe9, 0xc0, 0xf1]), // 梦中的婚礼
      Uint8Array.from([0xb8, 0xd6, 0xc7, 0xd9]) // 钢琴
    );
    const gbkScore = parseMusicXmlBuffer(gbkXml, false, '預設', 'xml-gbk');
    expect(gbkScore.title).toBe('梦中的婚礼');
    expect(gbkScore.tracks[0].name).toBe('钢琴');

    // 4. XML numeric character references (&#x5922; / &#20013;)
    const entityXml = SAMPLE_MUSICXML.replace(
      'Crystal Theme',
      '&#x5922;&#20013;&#30340;&#23130;&#31150;'
    ).replace('Harp', '&#x92FC;&#x7434;');
    const entityScore = parseMusicXmlBuffer(Buffer.from(entityXml, 'utf8'), false, '預設', 'xml-ent');
    expect(entityScore.title).toBe('夢中的婚禮');
    expect(entityScore.tracks[0].name).toBe('鋼琴');

    // 5. PDF OMR exported <movement-title>input</movement-title> preserves Chinese uploaded filename
    const omrXml = SAMPLE_MUSICXML.replace(
      '<work><work-title>Crystal Theme</work-title></work>',
      '<movement-title>input</movement-title>'
    );
    const omrScore = parseMusicXmlBuffer(Buffer.from(omrXml, 'utf8'), false, '夜曲中文譜', 'pdf-omr', 'pdf');
    expect(omrScore.title).toBe('夜曲中文譜');
  });
});

describe('Score Helpers (Steps, FFXIV Folding, Jianpu, Sync Timeline)', () => {
  it('groups simultaneous chord notes and folds out-of-range notes into FFXIV C3-C6', () => {
    const score = parseMidiBuffer(makeSampleMidiBuffer(), 'Fallback', 's-fold');
    const stepsFull = buildScoreSteps(score, [score.tracks[0].id], false);
    expect(stepsFull).toHaveLength(2);
    expect(stepsFull[0].notes.map((n) => n.targetMidi)).toEqual([43, 60, 64]);

    const stepsFfxiv = buildScoreSteps(score, [score.tracks[0].id], true);
    expect(stepsFfxiv).toHaveLength(2);
    // MIDI 43 (G2) folds up +12 -> 55 (G3)
    const foldedNote = stepsFfxiv[0].notes.find((n) => n.rawMidi === 43);
    expect(foldedNote?.targetMidi).toBe(55);
    expect(foldedNote?.folded).toBe(true);
  });

  it('converts MIDI pitches accurately to Fixed-Do and Movable-Do Jianpu', () => {
    expect(fifthsToKeyLabel(0)).toBe('C');
    expect(fifthsToKeyLabel(1)).toBe('G');
    expect(fifthsToKeyLabel(-2)).toBe('bB');

    // Fixed-Do: C4 = 1, C5 = 1 (+1 octave), C#4 = #1, B3 = 7 (-1 octave)
    expect(midiToJianpu(60, 1, 'fixed')).toEqual({ degree: 1, accidental: '', octaveOffset: 0 });
    expect(midiToJianpu(72, 1, 'fixed')).toEqual({ degree: 1, accidental: '', octaveOffset: 1 });
    expect(midiToJianpu(61, 0, 'fixed')).toEqual({ degree: 1, accidental: '#', octaveOffset: 0 });
    expect(midiToJianpu(59, 0, 'fixed')).toEqual({ degree: 7, accidental: '', octaveOffset: -1 });

    // Movable-Do in G major (fifths=+1): G4 (67) = 1, F#4 (66) = 7 (-1 octave), A4 (69) = 2
    expect(midiToJianpu(67, 1, 'movable')).toEqual({ degree: 1, accidental: '', octaveOffset: 0 });
    expect(midiToJianpu(69, 1, 'movable')).toEqual({ degree: 2, accidental: '', octaveOffset: 0 });
    expect(midiToJianpu(66, 1, 'movable')).toEqual({ degree: 7, accidental: '', octaveOffset: -1 });

    // Movable-Do in F major (fifths=-1): F4 (65) = 1, Bb4 (70) = 4
    expect(midiToJianpu(65, -1, 'movable')).toEqual({ degree: 1, accidental: '', octaveOffset: 0 });
    expect(midiToJianpu(70, -1, 'movable')).toEqual({ degree: 4, accidental: '', octaveOffset: 0 });
  });

  it('computes synchronized playback position with speed scaling and A-B measure loop', () => {
    const score = parseMidiBuffer(makeSampleMidiBuffer(), 'Fallback', 's-sync');
    const pb = {
      ...createDefaultPlaybackState(),
      isPlaying: true,
      speed: 0.5,
      positionMs: 0,
      anchorServerTime: 10_000,
      loopEnabled: false,
    };
    // 1000ms real time at 0.5x = 500ms score time
    expect(computeSyncedScorePositionMs(pb, score, 11_000)).toBe(500);
    // Before anchor (during count-in) stays at start position
    expect(computeSyncedScorePositionMs(pb, score, 9_500)).toBe(0);
    expect(isSyncedScorePlaybackActive(pb, 9_500)).toBe(false);
    expect(isSyncedScorePlaybackActive(pb, 9_999)).toBe(false);
    expect(isSyncedScorePlaybackActive(pb, 10_000)).toBe(true);
    expect(isSyncedScorePlaybackActive({ ...pb, isPlaying: false }, 10_500)).toBe(false);
    expect(isSyncedScorePlaybackActive({ ...pb, mode: 'room_wait' }, 10_500)).toBe(false);
    // GM mapping sanity
    expect(gmProgramToFfxivInstrument(46, false)).toBe('harp');
    expect(gmProgramToFfxivInstrument(0, true)).toBe('snare_drum');
  });

  it('triggers beat-1 notes (startMs=0) exactly once without rapid retriggering or missing on start/loop/jitter', () => {
    const noteStarts = [0, 0, 500, 1000, 2000];
    const collectMatches = (
      step: ReturnType<ScorePlaybackWindowTracker['step']>
    ): number[] => {
      if (step.kind !== 'advance') return [];
      return noteStarts.filter((t) =>
        step.includeStart
          ? t >= step.winStart && t <= step.winEnd
          : t > step.winStart && t <= step.winEnd
      );
    };

    const tracker = new ScorePlaybackWindowTracker();

    // 1. Sync lead-in / count-in: gated inactive -> zero triggers even though posMs is 0
    for (let i = 0; i < 10; i++) {
      expect(collectMatches(tracker.step(0, false, { anchorPosMs: 0 }))).toEqual([]);
    }

    // 2. Anchor reached at posMs = 0 -> triggers beat-1 chord once
    const first = tracker.step(0, true, { anchorPosMs: 0 });
    expect(first).toEqual({
      kind: 'advance',
      winStart: 0,
      winEnd: 0,
      includeStart: true,
      jumped: true,
    });
    expect(collectMatches(first)).toEqual([0, 0]);

    // 3. Same-ms stall or next 20ms tick -> beat-1 chord must NOT retrigger
    expect(tracker.step(0, true, { anchorPosMs: 0 })).toEqual({ kind: 'noop' });
    const second = tracker.step(20, true, { anchorPosMs: 0 });
    expect(second).toEqual({
      kind: 'advance',
      winStart: 0,
      winEnd: 20,
      includeStart: false,
      jumped: false,
    });
    expect(collectMatches(second)).toEqual([]);

    // 4. Mid-song note landing on exact tick boundary (1000ms) triggers once, never twice
    tracker.reset();
    expect(collectMatches(tracker.step(980, true, { anchorPosMs: 980 }))).toEqual([]);
    expect(collectMatches(tracker.step(1000, true, { anchorPosMs: 980 }))).toEqual([1000]);
    expect(collectMatches(tracker.step(1020, true, { anchorPosMs: 980 }))).toEqual([]);

    // 5. Small NTP backward jitter (-15ms) is a noop (does not cut or retrigger note at 1000ms)
    expect(tracker.step(1005, true, { anchorPosMs: 980 })).toEqual({ kind: 'noop' });
    expect(collectMatches(tracker.step(1030, true, { anchorPosMs: 980 }))).toEqual([]);

    // 6. Fast playback (e.g. 1.5x) where first active tick lands at 30ms still captures startMs = 0
    tracker.reset();
    const fastStart = tracker.step(30, true, { anchorPosMs: 0 });
    expect(collectMatches(fastStart)).toEqual([0, 0]);
    expect(collectMatches(tracker.step(60, true, { anchorPosMs: 0 }))).toEqual([]);

    // 7. A-B loop wraparound from 7990ms -> 18ms captures loop start (0ms) cleanly once
    tracker.reset();
    tracker.step(7990, true, { anchorPosMs: 7990, loopBounds: { startMs: 0, endMs: 8000 } });
    const wrapped = tracker.step(18, true, {
      anchorPosMs: 0,
      loopBounds: { startMs: 0, endMs: 8000 },
    });
    expect(wrapped).toEqual({
      kind: 'advance',
      winStart: 0,
      winEnd: 18,
      includeStart: true,
      jumped: true,
    });
    expect(collectMatches(wrapped)).toEqual([0, 0]);
    expect(
      collectMatches(
        tracker.step(38, true, { anchorPosMs: 0, loopBounds: { startMs: 0, endMs: 8000 } })
      )
    ).toEqual([]);
  });
});

describe('RoomManager Score Queue, Permissions & Collaborative Wait Mode', () => {
  it('enforces upload/control permissions and advances room_wait only when all required performers are ready', () => {
    const rm = new RoomManager();
    const created = rm.createRoom({ name: '合奏團練房' });
    if (!created.ok) throw new Error('expected room');
    const code = created.room.code;

    rm.joinRoom('host1', { code, nickname: '團長', role: 'performer' });
    rm.joinRoom('p2', { code, nickname: '長笛手', role: 'performer' });

    const parsed = parseMidiBuffer(makeSampleMidiBuffer(), 'Eorzea Prelude', 'score-a');
    const item = {
      id: 'score-a',
      title: parsed.title,
      sourceFormat: 'midi' as const,
      status: 'ready' as const,
      uploadedById: 'host1',
      uploadedByName: '團長',
      uploadedAt: Date.now(),
      durationMs: parsed.durationMs,
      totalMeasures: parsed.totalMeasures,
      trackCount: parsed.tracks.length,
    };

    // Non-host blocked by default
    const denied = rm.addScoreItem(code, 'p2', item, parsed);
    expect(denied.ok).toBe(false);

    // Host uploads -> auto-activated
    const added = rm.addScoreItem(code, 'host1', item, parsed);
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    expect(added.scoreState.activeScoreId).toBe('score-a');

    // Host enables allowAllControl -> p2 can now control transport
    const perm = rm.setScorePermissions(code, 'host1', true);
    expect(perm.ok).toBe(true);
    expect(rm.canControlScore(code, 'p2')).toBe(true);

    // Claim distinct tracks: host1 -> track-0 (Piano), p2 -> track-1 (Flute)
    rm.setMemberTracks(code, 'host1', [parsed.tracks[0].id]);
    rm.setMemberTracks(code, 'p2', [parsed.tracks[1].id]);

    // Switch to collaborative room_wait mode
    const modeRes = rm.applyScoreTransport(code, 'host1', { action: 'set_mode', mode: 'room_wait' });
    expect(modeRes.ok).toBe(true);
    if (!modeRes.ok) return;
    expect(modeRes.playback.mode).toBe('room_wait');
    expect(modeRes.playback.stepIndex).toBe(0);

    // host1 finishes step 0 -> still waiting on p2
    const afterHost = rm.reportStepReady(code, 'host1', 0, true);
    expect(afterHost?.stepIndex).toBe(0);
    expect(afterHost?.stepReadyMembers['host1']).toBe(true);

    // p2 finishes step 0 -> advances together to step 1!
    const afterP2 = rm.reportStepReady(code, 'p2', 0, true);
    expect(afterP2?.stepIndex).toBe(1);
    expect(afterP2?.stepReadyMembers).toEqual({});

    // On step 1, host1 finishes and p2 leaves mid-song -> room does not deadlock, flows out final tail!
    rm.reportStepReady(code, 'host1', 1, true);
    rm.leaveRoom(code, 'p2');
    const stateAfterLeave = rm.getScoreState(code);
    expect(stateAfterLeave?.playback.stepIndex).toBe(2); // past final step 1, flowing out tail to durationMs
    expect(stateAfterLeave?.playback.stepTimeMs).toBeGreaterThanOrEqual(parsed.durationMs);
  });

  it('supports continuous wait-flow segments, pause/resume, loop wraparound, and 220ms pre-hit window', () => {
    const score = parseMidiBuffer(makeSampleMidiBuffer(), 'Eorzea Prelude', 'score-flow');
    // Sample MIDI has 2 steps on Piano track: step 0 at 0ms [43, 60, 64] (dur up to 1000ms), step 1 at 500ms [72] (dur 500ms), durationMs = 1000ms

    // 1. Pure math: computeWaitFlowState flowing, arriving, manual pause, and loop wraparound
    const midFlow = computeWaitFlowState(
      {
        isPlaying: true,
        positionMs: 0,
        anchorTimeMs: 10_000,
        speed: 0.5,
        stepIndex: 1,
        stepTimeMs: 500,
        loopEnabled: false,
        loopStartMeasure: 1,
        loopEndMeasure: 1,
      },
      score,
      10_400, // 400ms real * 0.5x = 200ms score
      2
    );
    expect(midFlow.positionMs).toBe(200);
    expect(midFlow.isFlowing).toBe(true);
    expect(midFlow.isWaitingAtTarget).toBe(false);
    expect(midFlow.remainingScoreMsToTarget).toBe(300);

    const arrived = computeWaitFlowState(
      {
        isPlaying: true,
        positionMs: 0,
        anchorTimeMs: 10_000,
        speed: 0.5,
        stepIndex: 1,
        stepTimeMs: 500,
        loopEnabled: false,
        loopStartMeasure: 1,
        loopEndMeasure: 1,
      },
      score,
      11_200, // past arrival (1000ms real)
      2
    );
    expect(arrived.positionMs).toBe(500);
    expect(arrived.isFlowing).toBe(false);
    expect(arrived.isWaitingAtTarget).toBe(true);

    // Loop wraparound: flowing from 500ms -> loop end (2000ms) -> loop start (0ms) -> step 0 (0ms)
    const beforeWrap = computeWaitFlowState(
      {
        isPlaying: true,
        positionMs: 500,
        anchorTimeMs: 20_000,
        speed: 1,
        stepIndex: 0,
        stepTimeMs: 0,
        loopEnabled: true,
        loopStartMeasure: 1,
        loopEndMeasure: 1,
        waitLoopWrap: true,
      },
      score,
      20_500,
      2
    );
    expect(beforeWrap.positionMs).toBe(1000);
    expect(beforeWrap.isFlowing).toBe(true);
    expect(beforeWrap.hasWrapped).toBe(false);

    const afterWrap = computeWaitFlowState(
      {
        isPlaying: true,
        positionMs: 500,
        anchorTimeMs: 20_000,
        speed: 1,
        stepIndex: 0,
        stepTimeMs: 0,
        loopEnabled: true,
        loopStartMeasure: 1,
        loopEndMeasure: 1,
        waitLoopWrap: true,
      },
      score,
      22_000,
      2
    );
    expect(afterWrap.positionMs).toBe(0);
    expect(afterWrap.isFlowing).toBe(false);
    expect(afterWrap.isWaitingAtTarget).toBe(true);
    expect(afterWrap.hasWrapped).toBe(true);

    // 2. FollowEngine personal_wait: waiting guideNotes, flowing clears guideNotes, pre-hit window, pause/resume, final tail
    const engine = new FollowEngine();
    engine.configure({
      score,
      selectedTrackIds: [score.tracks[0].id],
      roomUnionTrackIds: [score.tracks[0].id],
      ffxivRangeMode: false,
      practiceMode: 'personal_wait',
      loopEnabled: false,
      loopStartMeasure: 1,
      loopEndMeasure: 1,
      localWaitSpeed: 1,
    });
    engine.setLocalStepIndex(0, 1_000);

    // Initial waiting state: guideNotes shows step 0 chord [43, 60, 64]
    const snapWait0 = engine.getSnapshot(0, false, undefined, undefined, 1_000);
    expect(snapWait0.waitFlowPhase).toBe('waiting');
    expect(Array.from(snapWait0.guideNotes.keys()).sort((a, b) => a - b)).toEqual([43, 60, 64]);

    // Hit step 0 chord at t=1000 -> starts flowing from 0ms toward 500ms (not jumping!)
    engine.onLocalNoteOn(43, 0, false, undefined, undefined, 1_000);
    engine.onLocalNoteOn(60, 0, false, undefined, undefined, 1_000);
    const adv0 = engine.onLocalNoteOn(64, 0, false, undefined, undefined, 1_000);
    expect(adv0.advancedPersonalStep?.stepIndex).toBe(1);
    expect(engine.getLocalPlayheadMs(1_000)).toBe(0);
    expect(engine.getLocalPlayheadMs(1_200)).toBe(200);

    // While flowing, guideNotes stays empty (minimalist mode)
    const snapFlow = engine.getSnapshot(200, false, undefined, undefined, 1_200);
    expect(snapFlow.waitFlowPhase).toBe('flowing');
    expect(snapFlow.guideNotes.size).toBe(0);

    // Pressing step 1 note (72) TOO EARLY (300ms remaining > 220ms window) counts wrong & does not advance
    engine.onLocalNoteOn(72, 200, false, undefined, undefined, 1_200);
    expect(engine.getLocalStepIndex()).toBe(1);
    expect(engine.getSnapshot(200, false, undefined, undefined, 1_200).missOrWrongCount).toBe(1);

    // Pause & resume mid-flow preserves exact position
    engine.pauseLocalWait(1_250);
    expect(engine.getLocalPlayheadMs(1_500)).toBe(250);
    expect(engine.getSnapshot(250, false, undefined, undefined, 1_500).waitFlowPhase).toBe('paused');
    engine.resumeLocalWait(1_500);
    expect(engine.getLocalPlayheadMs(1_600)).toBe(350);

    // Inside 220ms pre-hit window (150ms remaining at t=1600, pos=350ms): hitting 72 advances smoothly without jumping!
    const adv1 = engine.onLocalNoteOn(72, 350, false, undefined, undefined, 1_600);
    expect(adv1.advancedPersonalStep?.stepIndex).toBe(2); // flowing out final tail to 1000ms
    expect(engine.getLocalPlayheadMs(1_600)).toBe(350); // no teleport!
    expect(engine.getLocalPlayheadMs(1_850)).toBe(600); // glides seamlessly past 500ms
    const endCheckTime = 1_600 + Math.ceil(score.durationMs) + 200;
    expect(engine.getLocalPlayheadMs(endCheckTime)).toBe(score.durationMs); // stops cleanly at song end
    expect(engine.getSnapshot(score.durationMs, false, undefined, undefined, endCheckTime).waitFlowPhase).toBe('finished');

    // Resume from finished restarts waiting at step 0
    engine.resumeLocalWait(endCheckTime + 100);
    expect(engine.getLocalStepIndex()).toBe(0);
    expect(engine.getSnapshot(0, false, undefined, undefined, endCheckTime + 100).waitFlowPhase).toBe('waiting');

    // 3. RoomManager room_wait pause/resume stays in room_wait & loop wraps with waitLoopWrap
    const rm = new RoomManager();
    const created = rm.createRoom({ name: '步進測試房' });
    if (!created.ok) throw new Error('expected room');
    const code = created.room.code;
    rm.joinRoom('h1', { code, nickname: '房主', role: 'performer' });
    rm.addScoreItem(
      code,
      'h1',
      {
        id: 'score-flow',
        title: score.title,
        sourceFormat: 'midi',
        status: 'ready',
        uploadedById: 'h1',
        uploadedByName: '房主',
        uploadedAt: Date.now(),
        durationMs: score.durationMs,
        totalMeasures: score.totalMeasures,
        trackCount: score.tracks.length,
      },
      score
    );
    rm.setMemberTracks(code, 'h1', [score.tracks[0].id]);
    rm.applyScoreTransport(code, 'h1', { action: 'set_mode', mode: 'room_wait' });
    rm.applyScoreTransport(code, 'h1', {
      action: 'set_loop',
      loopEnabled: true,
      loopStartMeasure: 1,
      loopEndMeasure: 1,
    });

    const afterStep0 = rm.reportStepReady(code, 'h1', 0, true);
    expect(afterStep0?.mode).toBe('room_wait');
    expect(afterStep0?.isPlaying).toBe(true);
    expect(afterStep0?.stepIndex).toBe(1);
    expect(afterStep0?.positionMs).toBe(0);
    expect(afterStep0?.stepTimeMs).toBe(500);

    // Pause & play in room_wait stays in room_wait (never reverts to sync)
    const paused = rm.applyScoreTransport(code, 'h1', { action: 'pause' });
    expect(paused.ok).toBe(true);
    if (paused.ok) {
      expect(paused.playback.mode).toBe('room_wait');
      expect(paused.playback.isPlaying).toBe(false);
    }
    const resumed = rm.applyScoreTransport(code, 'h1', { action: 'play' });
    expect(resumed.ok).toBe(true);
    if (resumed.ok) {
      expect(resumed.playback.mode).toBe('room_wait');
      expect(resumed.playback.isPlaying).toBe(true);
      const rs = computeRoomWaitState(resumed.playback, score, resumed.playback.anchorServerTime + 1000, 2);
      expect(rs.positionMs).toBe(500);
      expect(rs.isWaitingAtTarget).toBe(true);
    }

    // Complete final step 1 in loop -> wraps with waitLoopWrap = true back to step 0
    const afterLoopStep1 = rm.reportStepReady(code, 'h1', 1, true);
    expect(afterLoopStep1?.stepIndex).toBe(0);
    expect(afterLoopStep1?.waitLoopWrap).toBe(true);
    expect(afterLoopStep1?.isPlaying).toBe(true);
  });
});
