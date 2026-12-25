import type { DemodMode, SignalPreset } from '../types/sdr';

class SDRAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private noiseGain: GainNode | null = null;
  private signalGain: GainNode | null = null;
  private oscPrimary: OscillatorNode | null = null;
  private oscHarmonic: OscillatorNode | null = null;
  private destNode: MediaStreamAudioDestinationNode | null = null;
  private mediaRecorder: MediaRecorder | null = null;
  private recordedChunks: Blob[] = [];
  private isPlaying = false;
  private currentMode: DemodMode = 'WFM';
  private currentAudioType: SignalPreset['audioType'] | null = null;
  private modTimer: number | null = null;
  private stepIdx = 0;

  public ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 0;

      // White noise generator for RF static
      const bufSize = this.ctx.sampleRate * 2;
      const noiseBuf = this.ctx.createBuffer(1, bufSize, this.ctx.sampleRate);
      const output = noiseBuf.getChannelData(0);
      for (let i = 0; i < bufSize; i++) {
        output[i] = Math.random() * 2 - 1;
      }
      const noiseSrc = this.ctx.createBufferSource();
      noiseSrc.buffer = noiseBuf;
      noiseSrc.loop = true;

      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = 1600;
      filter.Q.value = 0.7;

      this.noiseGain = this.ctx.createGain();
      this.noiseGain.gain.value = 0.08;

      noiseSrc.connect(filter);
      filter.connect(this.noiseGain);
      this.noiseGain.connect(this.masterGain);
      noiseSrc.start();

      // Demodulated carrier/program oscillator pair
      this.signalGain = this.ctx.createGain();
      this.signalGain.gain.value = 0;

      this.oscPrimary = this.ctx.createOscillator();
      this.oscPrimary.type = 'sine';
      this.oscPrimary.frequency.value = 440;

      this.oscHarmonic = this.ctx.createOscillator();
      this.oscHarmonic.type = 'triangle';
      this.oscHarmonic.frequency.value = 660;

      const harmGain = this.ctx.createGain();
      harmGain.gain.value = 0.25;

      this.oscPrimary.connect(this.signalGain);
      this.oscHarmonic.connect(harmGain);
      harmGain.connect(this.signalGain);
      this.signalGain.connect(this.masterGain);

      this.oscPrimary.start();
      this.oscHarmonic.start();

      this.masterGain.connect(this.ctx.destination);
      this.destNode = this.ctx.createMediaStreamDestination();
      this.masterGain.connect(this.destNode);
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  public start(): void {
    this.ensureContext();
    this.isPlaying = true;
    if (this.modTimer === null) {
      this.modTimer = window.setInterval(() => this.tickProgramModulation(), 160);
    }
  }

  public stop(): void {
    this.isPlaying = false;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.03);
    }
    if (this.modTimer !== null) {
      window.clearInterval(this.modTimer);
      this.modTimer = null;
    }
  }

  public update(params: {
    playing: boolean;
    muted: boolean;
    volume: number;
    mode: DemodMode;
    snrDb: number;
    squelchEnabled: boolean;
    squelchLevel: number;
    levelDb: number;
    signal: SignalPreset | null;
  }): void {
    if (!params.playing) {
      if (this.isPlaying) this.stop();
      return;
    }
    if (!this.isPlaying) this.start();
    if (!this.ctx || !this.masterGain || !this.noiseGain || !this.signalGain) return;

    this.currentMode = params.mode;
    this.currentAudioType = params.signal?.audioType ?? null;

    const now = this.ctx.currentTime;
    const squelched = params.squelchEnabled && params.levelDb < params.squelchLevel;
    const clampedVol = Number.isFinite(params.volume) ? Math.max(0, Math.min(1, params.volume)) : 0;
    const vol = params.muted || squelched ? 0 : Math.pow(clampedVol, 1.5) * 0.35;
    this.masterGain.gain.setTargetAtTime(vol, now, 0.03);

    // FM quieting curve vs AM linear noise
    const snrClamped = Math.max(0, Math.min(40, params.snrDb));
    const noiseFactor =
      params.mode === 'WFM' || params.mode === 'NFM'
        ? Math.max(0.015, 0.42 * Math.exp(-snrClamped / 7.5))
        : Math.max(0.03, 0.38 * Math.exp(-snrClamped / 13));

    const sigFactor = params.signal && snrClamped > 2 ? Math.min(0.42, (snrClamped / 25) * 0.32) : 0;

    this.noiseGain.gain.setTargetAtTime(noiseFactor, now, 0.05);
    this.signalGain.gain.setTargetAtTime(sigFactor, now, 0.05);

    if (params.signal && this.oscPrimary && this.oscHarmonic) {
      const base = params.signal.toneHz ?? 440;
      if (params.signal.audioType === 'beacon') {
        this.oscPrimary.frequency.setTargetAtTime(base, now, 0.02);
        this.oscHarmonic.frequency.setTargetAtTime(base * 2, now, 0.02);
      }
    }
  }

  private tickProgramModulation(): void {
    if (!this.ctx || !this.oscPrimary || !this.oscHarmonic || !this.signalGain) return;
    this.stepIdx++;
    const now = this.ctx.currentTime;

    if (this.currentAudioType === 'music') {
      const scale = [261.63, 293.66, 329.63, 392.0, 440.0, 523.25, 440.0, 392.0];
      const f = scale[this.stepIdx % scale.length];
      this.oscPrimary.frequency.setTargetAtTime(f, now, 0.04);
      this.oscHarmonic.frequency.setTargetAtTime(f * 1.5, now, 0.04);
    } else if (this.currentAudioType === 'digital') {
      // FT8 / FSK tone hops
      const f = 900 + ((this.stepIdx * 173) % 900);
      this.oscPrimary.frequency.setTargetAtTime(f, now, 0.01);
      this.oscHarmonic.frequency.setTargetAtTime(f * 1.25, now, 0.01);
    } else if (this.currentAudioType === 'morse' || (this.currentMode === 'CW' && this.currentAudioType !== null)) {
      const pattern = [1, 1, 0, 1, 0, 1, 1, 1, 0, 0, 1, 0, 1, 1, 0, 0];
      const on = pattern[this.stepIdx % pattern.length] === 1;
      this.oscPrimary.frequency.setTargetAtTime(700, now, 0.005);
      this.signalGain.gain.setTargetAtTime(on ? 0.3 : 0.01, now, 0.01);
    } else if (this.currentAudioType === 'weather') {
      const f = this.stepIdx % 12 < 3 ? 1050 : 480 + ((this.stepIdx * 37) % 180);
      this.oscPrimary.frequency.setTargetAtTime(f, now, 0.03);
      this.oscHarmonic.frequency.setTargetAtTime(f * 0.5, now, 0.03);
    } else if (this.currentAudioType === 'voice') {
      const f = 320 + Math.sin(this.stepIdx * 0.9) * 90 + (this.stepIdx % 3) * 45;
      this.oscPrimary.frequency.setTargetAtTime(f, now, 0.04);
      this.oscHarmonic.frequency.setTargetAtTime(f * 2.1, now, 0.04);
    }
  }

  public startRecording(): boolean {
    this.ensureContext();
    if (!this.destNode || typeof MediaRecorder === 'undefined') return false;
    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      return false;
    }
    this.recordedChunks = [];
    try {
      const recorder = new MediaRecorder(this.destNode.stream);
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) this.recordedChunks.push(e.data);
      };
      this.mediaRecorder = recorder;
      recorder.start(250);
      return true;
    } catch {
      this.mediaRecorder = null;
      return false;
    }
  }

  public stopRecording(): Promise<Blob | null> {
    return new Promise((resolve) => {
      const recorder = this.mediaRecorder;
      if (!recorder || recorder.state === 'inactive') {
        this.mediaRecorder = null;
        resolve(null);
        return;
      }
      recorder.onstop = () => {
        const blob = new Blob(this.recordedChunks, { type: recorder.mimeType || 'audio/webm' });
        this.recordedChunks = [];
        if (this.mediaRecorder === recorder) this.mediaRecorder = null;
        resolve(blob);
      };
      recorder.stop();
    });
  }
}

export const audioEngine = new SDRAudioEngine();
