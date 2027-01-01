import type { FfxivInstrumentId } from './instruments.js';

export type ScoreSourceFormat = 'midi' | 'pdf' | 'musicxml' | 'mxl' | 'image' | 'jianpu_text';
export type PdfOmrMode = 'auto' | 'staff' | 'jianpu';
export type ScoreStatus = 'parsing' | 'ready' | 'error';
export type ScorePlaybackMode = 'sync' | 'room_wait';
export type ScoreViewMode = 'waterfall' | 'staff' | 'jianpu';
export type JianpuKeyMode = 'fixed' | 'movable';

export interface ScoreTempoEvent {
  tick: number;
  timeMs: number;
  bpm: number;
}

export interface ScoreTimeSignatureEvent {
  tick: number;
  measure: number;
  numerator: number;
  denominator: number;
}

export interface ScoreKeySignatureEvent {
  tick: number;
  measure: number;
  /** Circle of fifths: -7 (Cb) .. 0 (C) .. +7 (C#) */
  fifths: number;
  mode: 'major' | 'minor';
}

export interface ScoreMeasure {
  index: number; // 0-based
  number: number; // 1-based display number
  startTick: number;
  endTick: number;
  startMs: number;
  endMs: number;
  numerator: number;
  denominator: number;
  fifths: number;
  mode: 'major' | 'minor';
}

export interface ScoreNote {
  id: string;
  trackId: string;
  midi: number;
  velocity: number;
  startTick: number;
  durationTicks: number;
  startMs: number;
  durationMs: number;
  /** 1-based measure number */
  measure: number;
  /** 0-based beat position inside the measure (in quarter notes) */
  beatInMeasure: number;
  /** 1 = upper/treble staff, 2 = lower/bass staff */
  staff: 1 | 2;
  voice: number;
  tieStart?: boolean;
  tieEnd?: boolean;
  isDrum?: boolean;
}

export interface ScoreTrack {
  id: string;
  index: number;
  name: string;
  gmProgram: number;
  suggestedInstrument: FfxivInstrumentId;
  isDrum: boolean;
  channel: number;
  color: string;
  minNote: number;
  maxNote: number;
  noteCount: number;
  hasGrandStaff: boolean;
  notes: ScoreNote[];
}

export interface ParsedScore {
  id: string;
  title: string;
  sourceFormat: ScoreSourceFormat;
  ppq: number;
  durationMs: number;
  totalMeasures: number;
  defaultBpm: number;
  tempos: ScoreTempoEvent[];
  timeSignatures: ScoreTimeSignatureEvent[];
  keySignatures: ScoreKeySignatureEvent[];
  measures: ScoreMeasure[];
  tracks: ScoreTrack[];
}

export interface JianpuMetadataSummary {
  keyLabel: string;
  timeSignature: string;
  bpm: number;
  trackCount: number;
  warnings: string[];
}

export interface RoomScoreItem {
  id: string;
  title: string;
  sourceFormat: ScoreSourceFormat;
  status: ScoreStatus;
  progressText?: string;
  errorMessage?: string;
  uploadedById: string;
  uploadedByName: string;
  uploadedAt: number;
  durationMs: number;
  totalMeasures: number;
  trackCount: number;
  /** Monotonic version incremented whenever a Jianpu quick-correction is saved */
  revision?: number;
  /** True when editable Jianpu IR text is available for this item */
  hasJianpuSource?: boolean;
  /** Number of server-cached compressed preview pages for side-by-side correction */
  previewPageCount?: number;
  /** Detected/configured Jianpu header summary for quick display */
  jianpuSummary?: JianpuMetadataSummary;
}

export interface RoomScorePlaybackState {
  activeScoreId: string | null;
  isPlaying: boolean;
  mode: ScorePlaybackMode;
  /** Playback speed multiplier (0.25 .. 1.5) */
  speed: number;
  /** Position in ms when paused or at anchorServerTime */
  positionMs: number;
  /** Server timestamp when playback at positionMs began */
  anchorServerTime: number;
  loopEnabled: boolean;
  /** 1-based measure numbers */
  loopStartMeasure: number;
  loopEndMeasure: number;
  countInBeforePlay: boolean;
  /** Host toggle allowing any room member to upload/control scores */
  allowAllControl: boolean;
  /** Current target step index in room_wait collaborative mode (=== steps.length when flowing tail) */
  stepIndex: number;
  /** Target stop timestamp in ms for current room_wait flow segment */
  stepTimeMs: number;
  /** True when room_wait is flowing past loop end before wrapping to loop start */
  waitLoopWrap?: boolean;
  /** Map of memberId -> ready for current stepIndex in room_wait mode */
  stepReadyMembers: Record<string, boolean>;
}

export interface RoomScoreState {
  queue: RoomScoreItem[];
  activeScoreId: string | null;
  playback: RoomScorePlaybackState;
  /** Map of memberId -> claimed trackId[] */
  trackAssignments: Record<string, string[]>;
}

export interface ScoreStepNote {
  noteId: string;
  trackId: string;
  rawMidi: number;
  targetMidi: number;
  folded: boolean;
  color: string;
  staff: 1 | 2;
}

export interface ScoreStep {
  index: number;
  timeMs: number;
  measure: number;
  notes: ScoreStepNote[];
}

export interface JianpuPitch {
  degree: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  accidental: '' | '#' | 'b';
  /** Positive = dots above, negative = dots below */
  octaveOffset: number;
}

export type ScoreTransportCommand =
  | { action: 'play' }
  | { action: 'pause' }
  | { action: 'stop' }
  | { action: 'seek'; positionMs: number }
  | { action: 'set_speed'; speed: number }
  | { action: 'set_loop'; loopEnabled: boolean; loopStartMeasure?: number; loopEndMeasure?: number }
  | { action: 'set_mode'; mode: ScorePlaybackMode }
  | { action: 'set_count_in'; countInBeforePlay: boolean }
  | { action: 'set_step'; stepIndex: number };

export interface OmrEngineStatus {
  available: boolean;
  engine: string;
  reason?: string;
}

export interface OmrHealthStatus {
  available: boolean;
  engine: string;
  reason?: string;
  staff?: OmrEngineStatus;
  jianpu?: OmrEngineStatus;
}
