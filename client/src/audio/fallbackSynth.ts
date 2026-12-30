import { getInstrument, type FfxivInstrumentId } from '@muse-sync/shared';

interface ActiveVoice {
  stop: (immediate?: boolean) => void;
  setPitchBend: (semitones: number) => void;
  note: number;
  sustained: boolean;
}

function midiToFreq(note: number): number {
  return 440 * Math.pow(2, (note - 69) / 12);
}

/**
 * Polyphonic multi-timbre Web Audio fallback synthesizer.
 * Ensures immediate zero-dependency playback when SF2 is loading or unavailable.
 */
export class FallbackSynth {
  private readonly ctx: AudioContext;
  private readonly output: AudioNode;
  private readonly channelGains = new Map<string, GainNode>();
  private readonly voices = new Map<string, Map<number, ActiveVoice[]>>();
  private readonly sustainState = new Map<string, boolean>();
  private readonly pitchBendState = new Map<string, number>();
  private readonly releaseMultipliers = new Map<string, number>();
  private noiseBuffer: AudioBuffer | null = null;

  constructor(ctx: AudioContext, destination: AudioNode) {
    this.ctx = ctx;
    this.output = destination;
  }

  private getNoiseBuffer(): AudioBuffer {
    if (this.noiseBuffer) return this.noiseBuffer;
    const length = this.ctx.sampleRate * 1.0;
    const buffer = this.ctx.createBuffer(1, length, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    this.noiseBuffer = buffer;
    return buffer;
  }

  private getChannelGain(channelKey: string): GainNode {
    let gain = this.channelGains.get(channelKey);
    if (!gain) {
      gain = this.ctx.createGain();
      gain.gain.value = 1;
      gain.connect(this.output);
      this.channelGains.set(channelKey, gain);
    }
    return gain;
  }

  setChannelVolume(channelKey: string, volume: number): void {
    const gain = this.getChannelGain(channelKey);
    gain.gain.setTargetAtTime(Math.max(0, Math.min(1.5, volume)), this.ctx.currentTime, 0.015);
  }

  setReleaseMultiplier(channelKey: string, multiplier: number): void {
    const clamped = Math.max(0.15, Math.min(4.0, Number.isFinite(multiplier) ? multiplier : 1.0));
    this.releaseMultipliers.set(channelKey, clamped);
  }

  removeChannel(channelKey: string): void {
    this.allNotesOff(channelKey);
    this.sustainState.delete(channelKey);
    this.pitchBendState.delete(channelKey);
    this.releaseMultipliers.delete(channelKey);
    this.voices.delete(channelKey);
    const gain = this.channelGains.get(channelKey);
    if (gain) {
      try {
        gain.disconnect();
      } catch {
        // ignore
      }
      this.channelGains.delete(channelKey);
    }
  }

  setSustain(channelKey: string, active: boolean): void {
    this.sustainState.set(channelKey, active);
    if (!active) {
      const chVoices = this.voices.get(channelKey);
      if (!chVoices) return;
      for (const [note, list] of chVoices.entries()) {
        const remaining: ActiveVoice[] = [];
        for (const v of list) {
          if (v.sustained) {
            v.stop();
          } else {
            remaining.push(v);
          }
        }
        if (remaining.length === 0) chVoices.delete(note);
        else chVoices.set(note, remaining);
      }
    }
  }

  setPitchBend(channelKey: string, normalized: number): void {
    const semitones = normalized * 2;
    this.pitchBendState.set(channelKey, semitones);
    const chVoices = this.voices.get(channelKey);
    if (!chVoices) return;
    for (const list of chVoices.values()) {
      for (const v of list) {
        v.setPitchBend(semitones);
      }
    }
  }

  noteOn(channelKey: string, instrumentId: FfxivInstrumentId, note: number, velocity: number): void {
    const inst = getInstrument(instrumentId);
    const now = this.ctx.currentTime;
    const velNorm = Math.max(0.05, Math.min(1, velocity / 127));
    const chGain = this.getChannelGain(channelKey);

    // Percussion synthesis
    if (inst.fallbackType === 'drum' || inst.fallbackType === 'cymbal' || inst.fallbackType === 'timpani') {
      this.playPercussion(chGain, inst.id, inst.fallbackType, note, velNorm, now);
      return;
    }

    const freq = midiToFreq(note);
    const bendSemitones = this.pitchBendState.get(channelKey) ?? 0;

    const osc1 = this.ctx.createOscillator();
    const osc2 = this.ctx.createOscillator();
    const filter = this.ctx.createBiquadFilter();
    const env = this.ctx.createGain();

    let attack = 0.01;
    let decay = 0.35;
    let sustain = 0.45;
    let release = 0.35;
    let baseGain = 0.28 * velNorm;

    switch (inst.fallbackType) {
      case 'piano':
        osc1.type = 'triangle';
        osc2.type = 'sine';
        osc2.detune.value = 3;
        filter.type = 'lowpass';
        filter.frequency.setValueAtTime(1400 + velNorm * 3800, now);
        filter.frequency.exponentialRampToValueAtTime(700 + velNorm * 900, now + 0.6);
        attack = 0.005;
        decay = 0.6;
        sustain = 0.25;
        release = 0.45;
        break;
      case 'plucked':
        osc1.type = 'triangle';
        osc2.type = 'sawtooth';
        osc2.detune.value = 2;
        filter.type = 'lowpass';
        filter.frequency.setValueAtTime(2200 + velNorm * 3200, now);
        filter.frequency.exponentialRampToValueAtTime(550, now + 0.45);
        attack = 0.004;
        decay = 0.55;
        sustain = 0.08;
        release = 0.4;
        baseGain = 0.26 * velNorm;
        break;
      case 'wind':
        osc1.type = 'sine';
        osc2.type = 'triangle';
        osc2.detune.value = 4;
        filter.type = 'lowpass';
        filter.frequency.value = 2800 + velNorm * 1600;
        attack = 0.045;
        decay = 0.15;
        sustain = 0.72;
        release = 0.2;
        baseGain = 0.25 * velNorm;
        break;
      case 'brass':
        osc1.type = 'sawtooth';
        osc2.type = 'square';
        osc2.detune.value = 6;
        filter.type = 'lowpass';
        filter.frequency.setValueAtTime(600, now);
        filter.frequency.exponentialRampToValueAtTime(1800 + velNorm * 2800, now + 0.08);
        attack = 0.035;
        decay = 0.18;
        sustain = 0.68;
        release = 0.18;
        baseGain = 0.2 * velNorm;
        break;
      case 'bowed':
        osc1.type = 'sawtooth';
        osc2.type = 'triangle';
        osc2.detune.value = 7;
        filter.type = 'lowpass';
        filter.frequency.value = 1800 + velNorm * 1800;
        attack = 0.09;
        decay = 0.2;
        sustain = 0.75;
        release = 0.35;
        baseGain = 0.21 * velNorm;
        break;
      case 'guitar':
      default:
        osc1.type = 'sawtooth';
        osc2.type = 'square';
        osc2.detune.value = inst.id === 'guitar_overdriven' || inst.id === 'guitar_power_chords' ? 9 : 2;
        filter.type = 'lowpass';
        filter.frequency.setValueAtTime(
          inst.id === 'guitar_muted' ? 900 : 2400 + velNorm * 3000,
          now
        );
        filter.frequency.exponentialRampToValueAtTime(650, now + (inst.id === 'guitar_muted' ? 0.12 : 0.7));
        attack = 0.005;
        decay = inst.id === 'guitar_muted' ? 0.1 : 0.5;
        sustain = inst.id === 'guitar_muted' ? 0.02 : 0.38;
        release = inst.id === 'guitar_muted' ? 0.08 : 0.25;
        baseGain = 0.2 * velNorm;
        break;
    }

    const applyBend = (semi: number) => {
      const ratio = Math.pow(2, semi / 12);
      osc1.frequency.setTargetAtTime(freq * ratio, this.ctx.currentTime, 0.01);
      osc2.frequency.setTargetAtTime(freq * ratio, this.ctx.currentTime, 0.01);
    };

    const initRatio = Math.pow(2, bendSemitones / 12);
    osc1.frequency.setValueAtTime(freq * initRatio, now);
    osc2.frequency.setValueAtTime(freq * initRatio, now);

    const osc2Mix = this.ctx.createGain();
    osc2Mix.gain.value = 0.35;

    osc1.connect(filter);
    osc2.connect(osc2Mix);
    osc2Mix.connect(filter);
    filter.connect(env);
    env.connect(chGain);

    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(baseGain, now + attack);
    env.gain.exponentialRampToValueAtTime(Math.max(0.0001, baseGain * sustain), now + attack + decay);

    osc1.start(now);
    osc2.start(now);

    let stopped = false;
    const voice: ActiveVoice = {
      note,
      sustained: false,
      setPitchBend: applyBend,
      stop: (immediate = false) => {
        if (stopped) return;
        stopped = true;
        const t = this.ctx.currentTime;
        const mult = this.releaseMultipliers.get(channelKey) ?? 1;
        const rel = immediate ? 0.02 : Math.max(0.03, Math.min(4.0, release * mult));
        env.gain.cancelScheduledValues(t);
        env.gain.setValueAtTime(Math.max(0.0001, env.gain.value), t);
        env.gain.exponentialRampToValueAtTime(0.0001, t + rel);
        osc1.stop(t + rel + 0.02);
        osc2.stop(t + rel + 0.02);
        setTimeout(() => {
          osc1.disconnect();
          osc2.disconnect();
          osc2Mix.disconnect();
          filter.disconnect();
          env.disconnect();
        }, (rel + 0.08) * 1000);
      },
    };

    let chVoices = this.voices.get(channelKey);
    if (!chVoices) {
      chVoices = new Map();
      this.voices.set(channelKey, chVoices);
    }
    const list = chVoices.get(note) ?? [];
    // Limit overlapping identical notes to prevent runaway polyphony
    if (list.length >= 2) {
      list.shift()?.stop(true);
    }
    list.push(voice);
    chVoices.set(note, list);
  }

  private playPercussion(
    dest: AudioNode,
    id: FfxivInstrumentId,
    type: 'drum' | 'cymbal' | 'timpani',
    note: number,
    velNorm: number,
    now: number
  ): void {
    if (type === 'cymbal') {
      const src = this.ctx.createBufferSource();
      src.buffer = this.getNoiseBuffer();
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'highpass';
      filter.frequency.value = 5200;
      const env = this.ctx.createGain();
      env.gain.setValueAtTime(0.32 * velNorm, now);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.85);
      src.connect(filter);
      filter.connect(env);
      env.connect(dest);
      src.start(now);
      src.stop(now + 0.9);
      return;
    }

    const osc = this.ctx.createOscillator();
    const env = this.ctx.createGain();

    if (type === 'timpani') {
      const f = midiToFreq(Math.min(64, Math.max(36, note)));
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f * 1.15, now);
      osc.frequency.exponentialRampToValueAtTime(f, now + 0.08);
      env.gain.setValueAtTime(0.45 * velNorm, now);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.75);
      osc.connect(env);
      env.connect(dest);
      osc.start(now);
      osc.stop(now + 0.8);
      return;
    }

    // Bass drum, snare drum, bongo
    if (id === 'bass_drum') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(140, now);
      osc.frequency.exponentialRampToValueAtTime(42, now + 0.16);
      env.gain.setValueAtTime(0.6 * velNorm, now);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.35);
      osc.connect(env);
      env.connect(dest);
      osc.start(now);
      osc.stop(now + 0.38);
      return;
    }

    if (id === 'snare_drum') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(220, now);
      osc.frequency.exponentialRampToValueAtTime(120, now + 0.08);
      env.gain.setValueAtTime(0.32 * velNorm, now);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);
      osc.connect(env);
      env.connect(dest);
      osc.start(now);
      osc.stop(now + 0.2);

      const noise = this.ctx.createBufferSource();
      noise.buffer = this.getNoiseBuffer();
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 2400;
      const nEnv = this.ctx.createGain();
      nEnv.gain.setValueAtTime(0.38 * velNorm, now);
      nEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);
      noise.connect(bp);
      bp.connect(nEnv);
      nEnv.connect(dest);
      noise.start(now);
      noise.stop(now + 0.25);
      return;
    }

    // Bongo
    const bongoFreq = note % 2 === 0 ? 340 : 230;
    osc.type = 'sine';
    osc.frequency.setValueAtTime(bongoFreq * 1.25, now);
    osc.frequency.exponentialRampToValueAtTime(bongoFreq, now + 0.06);
    env.gain.setValueAtTime(0.42 * velNorm, now);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.2);
    osc.connect(env);
    env.connect(dest);
    osc.start(now);
    osc.stop(now + 0.22);
  }

  noteOff(channelKey: string, note: number): void {
    const chVoices = this.voices.get(channelKey);
    if (!chVoices) return;
    const list = chVoices.get(note);
    if (!list) return;

    if (this.sustainState.get(channelKey)) {
      for (const v of list) v.sustained = true;
      return;
    }

    for (const v of list) v.stop();
    chVoices.delete(note);
  }

  allNotesOff(channelKey?: string): void {
    if (channelKey) {
      this.sustainState.set(channelKey, false);
      const chVoices = this.voices.get(channelKey);
      if (!chVoices) return;
      for (const list of chVoices.values()) {
        for (const v of list) v.stop(true);
      }
      chVoices.clear();
      return;
    }
    this.sustainState.clear();
    for (const chVoices of this.voices.values()) {
      for (const list of chVoices.values()) {
        for (const v of list) v.stop(true);
      }
      chVoices.clear();
    }
  }
}
