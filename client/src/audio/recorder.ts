export type RecordingFormat = 'wav' | 'webm';

function encodeWav(leftChunks: Float32Array[], rightChunks: Float32Array[], sampleRate: number): Blob {
  let totalLength = 0;
  for (const chunk of leftChunks) totalLength += chunk.length;

  const numChannels = 2;
  const bytesPerSample = 2;
  const dataSize = totalLength * numChannels * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * bytesPerSample, true);
  view.setUint16(32, numChannels * bytesPerSample, true);
  view.setUint16(34, 16, true); // bits per sample
  writeString(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let c = 0; c < leftChunks.length; c++) {
    const left = leftChunks[c];
    const right = rightChunks[c];
    for (let i = 0; i < left.length; i++) {
      const l = Math.max(-1, Math.min(1, left[i]));
      const r = Math.max(-1, Math.min(1, right[i]));
      view.setInt16(offset, l < 0 ? l * 0x8000 : l * 0x7fff, true);
      offset += 2;
      view.setInt16(offset, r < 0 ? r * 0x8000 : r * 0x7fff, true);
      offset += 2;
    }
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

export class EnsembleRecorder {
  private readonly ctx: AudioContext;
  private readonly sourceNode: AudioNode;
  private recording = false;
  private format: RecordingFormat = 'wav';
  private startedAt = 0;

  // WAV capture nodes
  private scriptNode: ScriptProcessorNode | null = null;
  private silentGain: GainNode | null = null;
  private leftChunks: Float32Array[] = [];
  private rightChunks: Float32Array[] = [];

  // WebM capture nodes
  private streamDest: MediaStreamAudioDestinationNode | null = null;
  private mediaRecorder: MediaRecorder | null = null;
  private webmChunks: Blob[] = [];

  constructor(ctx: AudioContext, sourceNode: AudioNode) {
    this.ctx = ctx;
    this.sourceNode = sourceNode;
  }

  isRecording(): boolean {
    return this.recording;
  }

  getElapsedMs(): number {
    return this.recording ? Date.now() - this.startedAt : 0;
  }

  start(format: RecordingFormat): void {
    if (this.recording) return;
    this.format = format;
    this.startedAt = Date.now();
    this.recording = true;

    if (format === 'wav') {
      this.leftChunks = [];
      this.rightChunks = [];
      // ScriptProcessorNode provides reliable cross-browser stereo PCM capture without extra worklet files
      this.scriptNode = this.ctx.createScriptProcessor(4096, 2, 2);
      this.silentGain = this.ctx.createGain();
      this.silentGain.gain.value = 0;

      this.scriptNode.onaudioprocess = (ev) => {
        if (!this.recording) return;
        const left = ev.inputBuffer.getChannelData(0);
        const right = ev.inputBuffer.numberOfChannels > 1 ? ev.inputBuffer.getChannelData(1) : left;
        this.leftChunks.push(new Float32Array(left));
        this.rightChunks.push(new Float32Array(right));
      };

      this.sourceNode.connect(this.scriptNode);
      this.scriptNode.connect(this.silentGain);
      this.silentGain.connect(this.ctx.destination);
      return;
    }

    // WebM via MediaRecorder
    this.webmChunks = [];
    this.streamDest = this.ctx.createMediaStreamDestination();
    this.sourceNode.connect(this.streamDest);

    const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
      ? 'audio/webm;codecs=opus'
      : 'audio/webm';
    this.mediaRecorder = new MediaRecorder(this.streamDest.stream, { mimeType });
    this.mediaRecorder.ondataavailable = (ev) => {
      if (ev.data.size > 0) this.webmChunks.push(ev.data);
    };
    this.mediaRecorder.start(250);
  }

  async stop(): Promise<{ blob: Blob; ext: RecordingFormat } | null> {
    if (!this.recording) return null;
    this.recording = false;

    if (this.format === 'wav') {
      if (this.scriptNode) {
        this.sourceNode.disconnect(this.scriptNode);
        this.scriptNode.disconnect();
        this.scriptNode.onaudioprocess = null;
        this.scriptNode = null;
      }
      if (this.silentGain) {
        this.silentGain.disconnect();
        this.silentGain = null;
      }
      const blob = encodeWav(this.leftChunks, this.rightChunks, this.ctx.sampleRate);
      this.leftChunks = [];
      this.rightChunks = [];
      return { blob, ext: 'wav' };
    }

    const recorder = this.mediaRecorder;
    const dest = this.streamDest;
    this.mediaRecorder = null;
    this.streamDest = null;

    if (!recorder) return null;
    return await new Promise<{ blob: Blob; ext: RecordingFormat }>((resolve) => {
      recorder.onstop = () => {
        if (dest) {
          try {
            this.sourceNode.disconnect(dest);
          } catch {
            // already disconnected
          }
        }
        const blob = new Blob(this.webmChunks, { type: recorder.mimeType || 'audio/webm' });
        this.webmChunks = [];
        resolve({ blob, ext: 'webm' });
      };
      recorder.stop();
    });
  }
}

export function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
