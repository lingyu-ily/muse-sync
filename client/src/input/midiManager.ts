import { resolveVelocity, type VelocityConfig } from '@muse-sync/shared';

export interface MidiDeviceInfo {
  id: string;
  name: string;
  manufacturer: string;
  state: string;
}

export interface MidiCallbacks {
  onNoteOn: (note: number, velocity: number, rawVelocity: number) => void;
  onNoteOff: (note: number) => void;
  onControlChange: (controller: number, value: number) => void;
  onPitchBend: (normalized: number) => void;
  onDevicesChanged: (devices: MidiDeviceInfo[]) => void;
}

export class WebMidiManager {
  private access: MIDIAccess | null = null;
  private selectedDeviceId: string = 'all';
  private channelFilter: number = 0; // 0 = all channels, 1..16 = specific MIDI channel
  private velocityConfig: VelocityConfig = { enabled: true, fixedVelocity: 100, curve: 'linear' };
  private callbacks: MidiCallbacks | null = null;

  isSupported(): boolean {
    return typeof navigator !== 'undefined' && typeof navigator.requestMIDIAccess === 'function';
  }

  setVelocityConfig(config: VelocityConfig): void {
    this.velocityConfig = config;
  }

  setSelectedDevice(deviceId: string): void {
    this.selectedDeviceId = deviceId;
    this.bindInputs();
  }

  setChannelFilter(channel: number): void {
    this.channelFilter = channel;
  }

  async init(callbacks: MidiCallbacks): Promise<{ supported: boolean; granted: boolean; devices: MidiDeviceInfo[] }> {
    this.callbacks = callbacks;
    if (!this.isSupported()) {
      return { supported: false, granted: false, devices: [] };
    }

    try {
      this.access = await navigator.requestMIDIAccess({ sysex: false });
      this.access.onstatechange = () => {
        this.bindInputs();
        this.callbacks?.onDevicesChanged(this.listDevices());
      };
      this.bindInputs();
      const devices = this.listDevices();
      this.callbacks.onDevicesChanged(devices);
      return { supported: true, granted: true, devices };
    } catch {
      return { supported: true, granted: false, devices: [] };
    }
  }

  listDevices(): MidiDeviceInfo[] {
    if (!this.access) return [];
    const list: MidiDeviceInfo[] = [];
    this.access.inputs.forEach((input) => {
      list.push({
        id: input.id,
        name: input.name || '未命名 MIDI 裝置',
        manufacturer: input.manufacturer || '',
        state: input.state,
      });
    });
    return list;
  }

  private bindInputs(): void {
    if (!this.access) return;
    this.access.inputs.forEach((input) => {
      if (this.selectedDeviceId === 'all' || input.id === this.selectedDeviceId) {
        input.onmidimessage = (ev) => this.handleMessage(ev);
      } else {
        input.onmidimessage = null;
      }
    });
  }

  private handleMessage(event: MIDIMessageEvent): void {
    const data = event.data;
    if (!data || data.length < 2 || !this.callbacks) return;

    const status = data[0];
    const command = status & 0xf0;
    const channel = (status & 0x0f) + 1; // 1..16

    if (this.channelFilter !== 0 && channel !== this.channelFilter) {
      return;
    }

    const data1 = data[1];
    const data2 = data.length > 2 ? data[2] : 0;

    switch (command) {
      case 0x90: {
        // Note On (velocity 0 = Note Off)
        if (data2 === 0) {
          this.callbacks.onNoteOff(data1);
        } else {
          const resolved = resolveVelocity(data2, this.velocityConfig);
          if (resolved > 0) {
            this.callbacks.onNoteOn(data1, resolved, data2);
          }
        }
        break;
      }
      case 0x80: {
        this.callbacks.onNoteOff(data1);
        break;
      }
      case 0xb0: {
        // Control Change (e.g. CC64 Sustain Pedal)
        this.callbacks.onControlChange(data1, data2);
        break;
      }
      case 0xe0: {
        // Pitch Bend (14-bit LSB + MSB, center 8192)
        const val14 = (data2 << 7) | data1;
        const normalized = (val14 - 8192) / 8192;
        this.callbacks.onPitchBend(normalized);
        break;
      }
    }
  }

  dispose(): void {
    if (!this.access) return;
    this.access.onstatechange = null;
    this.access.inputs.forEach((input) => {
      input.onmidimessage = null;
    });
    this.access = null;
  }
}
