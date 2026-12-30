import {
  expandInstrumentNotes,
  getInstrument,
  type FfxivInstrumentId,
} from '@muse-sync/shared';
import { WorkletSynthesizer } from 'spessasynth_lib';
import type { MIDIController } from 'spessasynth_core';
import { FallbackSynth } from './fallbackSynth.js';
import { EnsembleRecorder, type RecordingFormat } from './recorder.js';
import {
  clearCustomSoundFont,
  loadCustomSoundFont,
  saveCustomSoundFont,
} from './soundfontStorage.js';

export type SoundFontEngineStatus = 'idle' | 'loading' | 'sf2' | 'fallback';

export interface SoundFontInfo {
  status: SoundFontEngineStatus;
  name: string;
  isCustom: boolean;
  error?: string;
}

export interface MemberMixerState {
  volume: number; // 0 to 1.25
  muted: boolean;
  solo: boolean;
}

interface MemberChannelBinding {
  midiChannel: number;
  instrument: FfxivInstrumentId;
  activeNoteExpansions: Map<number, number[]>; // incomingNote -> synth notes
}

interface AccompanimentChannelBinding {
  midiChannel: number;
  gmProgram: number;
  isDrum: boolean;
  fallbackInstrument: FfxivInstrumentId;
}

type StatusListener = (info: SoundFontInfo) => void;

export class MuseAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private synth: WorkletSynthesizer | null = null;
  private fallback: FallbackSynth | null = null;
  private recorder: EnsembleRecorder | null = null;

  private masterVolume = 0.85;
  private sfInfo: SoundFontInfo = {
    status: 'idle',
    name: '尚未啟動音訊',
    isCustom: false,
  };
  private readonly statusListeners = new Set<StatusListener>();

  // Member -> MIDI channel binding & mixer state
  private readonly bindings = new Map<string, MemberChannelBinding>();
  private readonly accompanimentBindings = new Map<string, AccompanimentChannelBinding>();
  private accompanimentVolume = 0.65;
  private accompanimentMuted = false;
  private readonly mixer = new Map<string, MemberMixerState>();
  private readonly activityLevels = new Map<string, number>();
  private usedChannels = new Set<number>();
  private totalAllocatedChannels = 16;

  private initPromise: Promise<void> | null = null;

  onStatusChange(listener: StatusListener): () => void {
    this.statusListeners.add(listener);
    listener(this.sfInfo);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  getStatus(): SoundFontInfo {
    return this.sfInfo;
  }

  private setStatus(next: SoundFontInfo): void {
    this.sfInfo = next;
    for (const l of this.statusListeners) l(next);
  }

  async ensureInitialized(): Promise<void> {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }
      return;
    }
    if (this.initPromise) {
      await this.initPromise;
      return;
    }

    this.initPromise = this.initializeInternal();
    await this.initPromise;
  }

  private async initializeInternal(): Promise<void> {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx({ latencyHint: 'interactive' });
    this.ctx = ctx;

    const masterGain = ctx.createGain();
    masterGain.gain.value = this.masterVolume;

    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -10;
    compressor.knee.value = 18;
    compressor.ratio.value = 4;
    compressor.attack.value = 0.005;
    compressor.release.value = 0.15;

    masterGain.connect(compressor);
    compressor.connect(ctx.destination);

    this.masterGain = masterGain;
    this.compressor = compressor;
    this.fallback = new FallbackSynth(ctx, masterGain);
    this.recorder = new EnsembleRecorder(ctx, compressor);

    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        // Will resume on first user gesture
      }
    }

    await this.loadSoundFontPipeline();
  }

  private async loadSoundFontPipeline(): Promise<void> {
    if (!this.ctx || !this.masterGain) return;

    this.setStatus({ status: 'loading', name: '正在載入 SoundFont 音色庫...', isCustom: false });

    try {
      // Load SpessaSynth AudioWorklet processor
      await this.ctx.audioWorklet.addModule('/spessasynth_processor.min.js');
      const synth = new WorkletSynthesizer(this.ctx);
      synth.connect(this.masterGain);

      // Check custom IndexedDB SoundFont first, then server-hosted default.sf2
      const custom = await loadCustomSoundFont();
      if (custom && custom.data.byteLength > 1000) {
        await synth.soundBankManager.addSoundBank(custom.data.slice(0), 'main');
        await synth.isReady;
        this.synth = synth;
        this.setStatus({ status: 'sf2', name: custom.name, isCustom: true });
        this.resyncAllBindings();
        return;
      }

      const resp = await fetch('/soundfonts/default.sf2');
      if (!resp.ok) {
        throw new Error(`預設音色檔無法載入 (HTTP ${resp.status})`);
      }
      const buf = await resp.arrayBuffer();
      if (buf.byteLength < 10_000) {
        throw new Error('預設 SoundFont 檔案不完整');
      }

      await synth.soundBankManager.addSoundBank(buf, 'main');
      await synth.isReady;
      this.synth = synth;
      this.setStatus({ status: 'sf2', name: '預設 GM SoundFont (TimGM6mb)', isCustom: false });
      this.resyncAllBindings();
    } catch (err) {
      console.warn('[MuseAudioEngine] SF2 載入失敗，切換為內建 Web Audio 備援合成器:', err);
      this.synth = null;
      this.setStatus({
        status: 'fallback',
        name: '內建 Web Audio 備援合成器',
        isCustom: false,
        error: err instanceof Error ? err.message : '無法載入 SoundFont',
      });
    }
  }

  async importCustomSoundFont(file: File): Promise<void> {
    await this.ensureInitialized();
    const buffer = await file.arrayBuffer();
    if (buffer.byteLength < 1024) {
      throw new Error('檔案過小，請確認為有效的 .sf2 / .sf3 音色檔');
    }

    this.setStatus({ status: 'loading', name: `正在套用 ${file.name}...`, isCustom: true });

    try {
      if (!this.synth && this.ctx && this.masterGain) {
        await this.ctx.audioWorklet.addModule('/spessasynth_processor.min.js');
        const synth = new WorkletSynthesizer(this.ctx);
        synth.connect(this.masterGain);
        this.synth = synth;
      }
      if (!this.synth) {
        throw new Error('瀏覽器不支援 AudioWorklet SoundFont 引擎');
      }

      // Clear previous banks and load the custom soundfont
      await this.synth.soundBankManager.deleteSoundBank('main').catch(() => undefined);
      await this.synth.soundBankManager.addSoundBank(buffer.slice(0), 'main');
      await this.synth.isReady;
      await saveCustomSoundFont(file.name, buffer);

      this.setStatus({ status: 'sf2', name: file.name, isCustom: true });
      this.resyncAllBindings();
    } catch (err) {
      this.setStatus({
        status: this.synth ? 'sf2' : 'fallback',
        name: this.synth ? '預設 GM SoundFont (TimGM6mb)' : '內建 Web Audio 備援合成器',
        isCustom: false,
        error: err instanceof Error ? err.message : '匯入音色檔失敗',
      });
      throw err;
    }
  }

  async resetToDefaultSoundFont(): Promise<void> {
    await clearCustomSoundFont();
    if (this.synth) {
      try {
        await this.synth.soundBankManager.deleteSoundBank('main');
      } catch {
        // ignore
      }
    }
    await this.loadSoundFontPipeline();
  }

  private allocateMidiChannel(): number {
    // Prefer non-9 channels first so standard GM melody channels never clash with default drum ch 9
    for (let ch = 0; ch < this.totalAllocatedChannels; ch++) {
      if (ch === 9) continue;
      if (!this.usedChannels.has(ch)) {
        this.usedChannels.add(ch);
        return ch;
      }
    }
    if (!this.usedChannels.has(9)) {
      this.usedChannels.add(9);
      return 9;
    }
    // Expand beyond 16 channels if room has > 16 distinct bindings
    const newCh = this.totalAllocatedChannels;
    this.totalAllocatedChannels++;
    if (this.synth) {
      try {
        this.synth.addNewChannel();
      } catch {
        // ignore if unsupported
      }
    }
    this.usedChannels.add(newCh);
    return newCh;
  }

  private ensureBinding(memberId: string, instrument: FfxivInstrumentId): MemberChannelBinding {
    let binding = this.bindings.get(memberId);
    if (!binding) {
      const midiChannel = this.allocateMidiChannel();
      binding = {
        midiChannel,
        instrument,
        activeNoteExpansions: new Map(),
      };
      this.bindings.set(memberId, binding);
      this.applyInstrumentToChannel(binding);
      this.applyMixerToMember(memberId);
    } else if (binding.instrument !== instrument) {
      this.allNotesOff(memberId);
      binding.instrument = instrument;
      this.applyInstrumentToChannel(binding);
    }
    return binding;
  }

  private applyInstrumentToChannel(binding: MemberChannelBinding): void {
    if (!this.synth) return;
    const inst = getInstrument(binding.instrument);
    try {
      this.synth.midiChannels[binding.midiChannel]?.setDrums(inst.isDrum);
      if (!inst.isDrum) {
        this.synth.programChange(binding.midiChannel, inst.gmProgram);
      }
    } catch (err) {
      console.warn('[MuseAudioEngine] programChange error:', err);
    }
  }

  private resyncAllBindings(): void {
    for (const [memberId, binding] of this.bindings.entries()) {
      this.applyInstrumentToChannel(binding);
      this.applyMixerToMember(memberId);
    }
    for (const [trackKey, acc] of this.accompanimentBindings.entries()) {
      this.applyAccompanimentChannel(trackKey, acc);
    }
  }

  removeMember(memberId: string): void {
    this.allNotesOff(memberId);
    const binding = this.bindings.get(memberId);
    if (binding) {
      this.usedChannels.delete(binding.midiChannel);
      this.bindings.delete(memberId);
    }
    this.mixer.delete(memberId);
    this.activityLevels.delete(memberId);
  }

  setMasterVolume(vol: number): void {
    this.masterVolume = Math.max(0, Math.min(1.5, vol));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.masterVolume, this.ctx.currentTime, 0.015);
    }
  }

  setMemberMixer(memberId: string, patch: Partial<MemberMixerState>): void {
    const prev = this.mixer.get(memberId) ?? { volume: 1, muted: false, solo: false };
    this.mixer.set(memberId, { ...prev, ...patch });
    // Recompute all members because Solo affects everyone
    for (const id of new Set([...this.bindings.keys(), ...this.mixer.keys()])) {
      this.applyMixerToMember(id);
    }
  }

  getMemberMixer(memberId: string): MemberMixerState {
    return this.mixer.get(memberId) ?? { volume: 1, muted: false, solo: false };
  }

  private computeEffectiveVolume(memberId: string): number {
    const state = this.mixer.get(memberId) ?? { volume: 1, muted: false, solo: false };
    let anySolo = false;
    for (const s of this.mixer.values()) {
      if (s.solo) {
        anySolo = true;
        break;
      }
    }
    if (state.muted) return 0;
    if (anySolo && !state.solo) return 0;
    return Math.max(0, Math.min(1.25, state.volume));
  }

  private applyMixerToMember(memberId: string): void {
    const eff = this.computeEffectiveVolume(memberId);
    const binding = this.bindings.get(memberId);
    if (this.synth && binding) {
      const ch = this.synth.midiChannels[binding.midiChannel];
      try {
        ch?.setSystemParameter('isMuted', eff === 0);
        ch?.setSystemParameter('gain', eff);
      } catch {
        // ignore
      }
    }
    if (this.fallback) {
      this.fallback.setChannelVolume(memberId, eff);
    }
  }

  noteOn(memberId: string, instrument: FfxivInstrumentId, midiNote: number, velocity: number): void {
    if (!this.ctx) {
      void this.ensureInitialized();
      return;
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }

    const binding = this.ensureBinding(memberId, instrument);
    const expanded = expandInstrumentNotes(instrument, midiNote);

    // Track expanded notes for clean noteOff
    binding.activeNoteExpansions.set(midiNote, expanded);

    // Bump live visual activity level
    const currentLevel = this.activityLevels.get(memberId) ?? 0;
    this.activityLevels.set(memberId, Math.max(currentLevel, Math.min(1, velocity / 127)));

    if (this.synth && this.sfInfo.status === 'sf2') {
      for (const n of expanded) {
        this.synth.noteOn(binding.midiChannel, n, velocity);
      }
    } else if (this.fallback) {
      for (const n of expanded) {
        this.fallback.noteOn(memberId, instrument, n, velocity);
      }
    }
  }

  noteOff(memberId: string, midiNote: number): void {
    const binding = this.bindings.get(memberId);
    if (!binding) return;

    const expanded = binding.activeNoteExpansions.get(midiNote) ?? [midiNote];
    binding.activeNoteExpansions.delete(midiNote);

    if (this.synth && this.sfInfo.status === 'sf2') {
      for (const n of expanded) {
        this.synth.noteOff(binding.midiChannel, n);
      }
    } else if (this.fallback) {
      for (const n of expanded) {
        this.fallback.noteOff(memberId, n);
      }
    }
  }

  controlChange(memberId: string, controller: number, value: number): void {
    const binding = this.bindings.get(memberId);
    if (this.synth && this.sfInfo.status === 'sf2' && binding) {
      this.synth.controllerChange(binding.midiChannel, controller as MIDIController, value);
    }
    if (this.fallback && controller === 64) {
      this.fallback.setSustain(memberId, value >= 64);
    }
  }

  pitchBend(memberId: string, normalized: number): void {
    const clamped = Math.max(-1, Math.min(1, normalized));
    const binding = this.bindings.get(memberId);
    if (this.synth && this.sfInfo.status === 'sf2' && binding) {
      const val14 = Math.max(0, Math.min(16383, Math.round((clamped + 1) * 8191.5)));
      try {
        this.synth.pitchWheel(binding.midiChannel, val14);
      } catch {
        // ignore
      }
    }
    if (this.fallback) {
      this.fallback.setPitchBend(memberId, clamped);
    }
  }

  allNotesOff(memberId?: string): void {
    if (memberId) {
      const binding = this.bindings.get(memberId);
      if (binding) {
        binding.activeNoteExpansions.clear();
        if (this.synth) {
          try {
            this.synth.controllerChange(binding.midiChannel, 64, 0);
            this.synth.controllerChange(binding.midiChannel, 123, 0);
          } catch {
            // ignore
          }
        }
      }
      this.fallback?.allNotesOff(memberId);
      return;
    }

    for (const b of this.bindings.values()) {
      b.activeNoteExpansions.clear();
    }
    if (this.synth) {
      try {
        this.synth.stopAll(true);
      } catch {
        // ignore
      }
    }
    this.fallback?.allNotesOff();
  }

  /**
   * Plays a crisp metronome or count-in click directly to speakers (excluded from master recording).
   */
  playClick(accent: boolean, volume = 0.5): void {
    if (!this.ctx) return;
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const env = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(accent ? 1320 : 880, now);
    osc.frequency.exponentialRampToValueAtTime(accent ? 660 : 440, now + 0.035);

    env.gain.setValueAtTime(Math.max(0.05, Math.min(0.8, volume)), now);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.05);

    osc.connect(env);
    env.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.06);
  }

  /**
   * Decays and returns live visual activity level (0..1) per member.
   */
  sampleActivityLevels(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [id, level] of this.activityLevels.entries()) {
      const next = level * 0.86;
      if (next < 0.01) {
        this.activityLevels.delete(id);
      } else {
        this.activityLevels.set(id, next);
        out[id] = next;
      }
    }
    return out;
  }

  // ---------- Isolated Local Score Accompaniment Channels ----------

  private ensureAccompanimentBinding(
    trackKey: string,
    gmProgram: number,
    isDrum: boolean,
    fallbackInstrument: FfxivInstrumentId
  ): AccompanimentChannelBinding {
    let binding = this.accompanimentBindings.get(trackKey);
    if (!binding) {
      const midiChannel = this.allocateMidiChannel();
      binding = { midiChannel, gmProgram, isDrum, fallbackInstrument };
      this.accompanimentBindings.set(trackKey, binding);
      this.applyAccompanimentChannel(trackKey, binding);
    } else if (binding.gmProgram !== gmProgram || binding.isDrum !== isDrum) {
      binding.gmProgram = gmProgram;
      binding.isDrum = isDrum;
      binding.fallbackInstrument = fallbackInstrument;
      this.applyAccompanimentChannel(trackKey, binding);
    }
    return binding;
  }

  private applyAccompanimentChannel(trackKey: string, binding: AccompanimentChannelBinding): void {
    const eff = this.accompanimentMuted ? 0 : this.accompanimentVolume;
    if (this.synth) {
      const ch = this.synth.midiChannels[binding.midiChannel];
      try {
        ch?.setDrums(binding.isDrum);
        if (!binding.isDrum) {
          this.synth.programChange(binding.midiChannel, Math.max(0, Math.min(127, binding.gmProgram)));
        }
        ch?.setSystemParameter('isMuted', eff === 0);
        ch?.setSystemParameter('gain', eff);
      } catch {
        // ignore
      }
    }
    if (this.fallback) {
      this.fallback.setChannelVolume(`__acc_${trackKey}`, eff);
    }
  }

  setAccompanimentVolume(vol: number): void {
    this.accompanimentVolume = Math.max(0, Math.min(1.25, vol));
    for (const [trackKey, binding] of this.accompanimentBindings.entries()) {
      this.applyAccompanimentChannel(trackKey, binding);
    }
  }

  setAccompanimentMuted(muted: boolean): void {
    this.accompanimentMuted = muted;
    for (const [trackKey, binding] of this.accompanimentBindings.entries()) {
      this.applyAccompanimentChannel(trackKey, binding);
    }
    if (muted) {
      this.allAccompanimentNotesOff();
    }
  }

  noteOnAccompaniment(
    trackKey: string,
    gmProgram: number,
    isDrum: boolean,
    fallbackInstrument: FfxivInstrumentId,
    midiNote: number,
    velocity: number
  ): void {
    if (this.accompanimentMuted || this.accompanimentVolume <= 0.001) return;
    if (!this.ctx) {
      void this.ensureInitialized();
      return;
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    const binding = this.ensureAccompanimentBinding(trackKey, gmProgram, isDrum, fallbackInstrument);
    const note = Math.max(0, Math.min(127, Math.round(midiNote)));
    const vel = Math.max(1, Math.min(127, Math.round(velocity)));

    if (this.synth && this.sfInfo.status === 'sf2') {
      this.synth.noteOn(binding.midiChannel, note, vel);
    } else if (this.fallback) {
      this.fallback.noteOn(`__acc_${trackKey}`, fallbackInstrument, note, vel);
    }
  }

  noteOffAccompaniment(trackKey: string, midiNote: number): void {
    const binding = this.accompanimentBindings.get(trackKey);
    if (!binding) return;
    const note = Math.max(0, Math.min(127, Math.round(midiNote)));
    if (this.synth && this.sfInfo.status === 'sf2') {
      this.synth.noteOff(binding.midiChannel, note);
    } else if (this.fallback) {
      this.fallback.noteOff(`__acc_${trackKey}`, note);
    }
  }

  allAccompanimentNotesOff(): void {
    for (const [trackKey, binding] of this.accompanimentBindings.entries()) {
      if (this.synth) {
        try {
          this.synth.controllerChange(binding.midiChannel, 64, 0);
          this.synth.controllerChange(binding.midiChannel, 123, 0);
        } catch {
          // ignore
        }
      }
      this.fallback?.allNotesOff(`__acc_${trackKey}`);
    }
  }

  // ---------- Recording ----------

  async startRecording(format: RecordingFormat): Promise<void> {
    await this.ensureInitialized();
    this.recorder?.start(format);
  }

  async stopRecording(): Promise<{ blob: Blob; ext: RecordingFormat } | null> {
    if (!this.recorder) return null;
    return this.recorder.stop();
  }

  isRecording(): boolean {
    return this.recorder?.isRecording() ?? false;
  }
}

export const audioEngine = new MuseAudioEngine();
