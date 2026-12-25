import type { DemodMode } from '../types/sdr';

/**
 * Real-time Complex IQ -> Audio PCM demodulator for live RTL-SDR hardware streams
 */
class IqAudioDemodulator {
  private ctx: AudioContext | null = null;
  private scriptNode: ScriptProcessorNode | null = null;
  private gainNode: GainNode | null = null;
  private ring = new Float32Array(48000 * 2);
  private writePtr = 0;
  private readPtr = 0;
  private available = 0;

  // Demodulator state
  private ncoPhase = 0;
  private prevI = 0;
  private prevQ = 0;
  private deemphState = 0;
  private dcAvg = 0;
  private agcGain = 1.0;
  private lpI = 0;
  private lpQ = 0;

  // Performance / underrun telemetry
  private active = false;
  private hasFedAudio = false;
  private squelchMuted = false;
  private muted = true;
  private underruns = 0;

  public consumeUnderruns(): number {
    const u = this.underruns;
    this.underruns = 0;
    return u;
  }

  public start(): void {
    this.active = true;
    this.hasFedAudio = false;
    this.underruns = 0;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      try {
        this.ctx = new AudioCtx({ sampleRate: 48000 });
      } catch {
        this.ctx = new AudioCtx();
      }
      this.gainNode = this.ctx.createGain();
      this.gainNode.gain.value = 0;

      this.scriptNode = this.ctx.createScriptProcessor(2048, 0, 1);
      this.scriptNode.onaudioprocess = (e) => {
        const out = e.outputBuffer.getChannelData(0);
        const len = out.length;
        let starved = false;
        for (let i = 0; i < len; i++) {
          if (this.available > 0) {
            out[i] = this.ring[this.readPtr];
            this.readPtr = (this.readPtr + 1) % this.ring.length;
            this.available--;
          } else {
            out[i] = 0;
            starved = true;
          }
        }
        if (starved && this.active && this.hasFedAudio && !this.squelchMuted && !this.muted) {
          this.underruns++;
        }
      };

      this.scriptNode.connect(this.gainNode);
      this.gainNode.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
  }

  public stop(): void {
    this.active = false;
    this.hasFedAudio = false;
    this.underruns = 0;
    if (this.gainNode && this.ctx) {
      this.gainNode.gain.setTargetAtTime(0, this.ctx.currentTime, 0.02);
    }
    this.available = 0;
    this.readPtr = this.writePtr;
    this.lpI = 0;
    this.lpQ = 0;
    this.prevI = 0;
    this.prevQ = 0;
    this.deemphState = 0;
    this.dcAvg = 0;
    this.agcGain = 1.0;
  }

  public setVolume(muted: boolean, volume: number): void {
    this.muted = muted;
    if (muted) {
      this.hasFedAudio = false;
      this.underruns = 0;
      this.available = 0;
      this.readPtr = this.writePtr;
    }
    if (!this.gainNode || !this.ctx) return;
    const clampedVol = Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : 0;
    const g = muted ? 0 : Math.pow(clampedVol, 1.5) * 0.65;
    this.gainNode.gain.setTargetAtTime(g, this.ctx.currentTime, 0.02);
  }

  public processIqBlock(
    iqBytes: Uint8Array,
    sampleRate: number,
    vfoOffsetHz: number,
    bandwidthHz: number,
    mode: DemodMode,
    squelchEnabled: boolean,
    squelchLevelDb: number,
    vfoSnrLevelDb: number
  ): void {
    if (!this.ctx || !this.gainNode || !Number.isFinite(sampleRate) || sampleRate <= 0) return;
    if (squelchEnabled && vfoSnrLevelDb < squelchLevelDb) {
      this.squelchMuted = true;
      return;
    }
    this.squelchMuted = false;
    this.hasFedAudio = true;

    const audioRate = this.ctx.sampleRate;
    if (!Number.isFinite(audioRate) || audioRate <= 0) return;
    // Stage 1: decimate down to ~192 kHz for WFM or ~48 kHz for narrow modes
    const intermediateRate = mode === 'WFM' ? 192000 : audioRate;
    const decim1 = Math.max(1, Math.round(sampleRate / intermediateRate));
    const subDecim = mode === 'WFM' ? Math.max(1, Math.round(sampleRate / decim1 / audioRate)) : 1;

    const nPairs = iqBytes.length >> 1;
    const phaseInc = (-2 * Math.PI * vfoOffsetHz) / sampleRate;
    // Simple 1-pole LPF alpha tuned to VFO bandwidth
    const cutoff = Math.max(400, Math.min(intermediateRate * 0.45, bandwidthHz * 0.5));
    const lpfAlpha = Math.max(0.0001, Math.min(1, (2 * Math.PI * cutoff) / sampleRate));

    let lpI = Number.isFinite(this.lpI) ? this.lpI : 0;
    let lpQ = Number.isFinite(this.lpQ) ? this.lpQ : 0;
    let count1 = 0;
    let count2 = 0;
    let accAudio = 0;

    for (let n = 0; n < nPairs; n++) {
      const rawI = (iqBytes[n * 2] - 127.5) / 127.5;
      const rawQ = (iqBytes[n * 2 + 1] - 127.5) / 127.5;

      // Mix VFO to baseband
      const c = Math.cos(this.ncoPhase);
      const s = Math.sin(this.ncoPhase);
      const mixI = rawI * c - rawQ * s;
      const mixQ = rawI * s + rawQ * c;
      this.ncoPhase += phaseInc;
      if (this.ncoPhase > Math.PI) this.ncoPhase -= 2 * Math.PI;
      else if (this.ncoPhase < -Math.PI) this.ncoPhase += 2 * Math.PI;

      lpI += lpfAlpha * (mixI - lpI);
      lpQ += lpfAlpha * (mixQ - lpQ);

      count1++;
      if (count1 < decim1) continue;
      count1 = 0;

      let sample = 0;
      if (mode === 'WFM' || mode === 'NFM') {
        const re = lpI * this.prevI + lpQ * this.prevQ;
        const im = lpQ * this.prevI - lpI * this.prevQ;
        this.prevI = lpI;
        this.prevQ = lpQ;
        const angle = Math.atan2(im, re);
        sample = angle * (mode === 'WFM' ? 0.32 : 0.75);
        // De-emphasis
        this.deemphState = this.deemphState * 0.85 + sample * 0.15;
        sample = this.deemphState;
      } else if (mode === 'AM') {
        const env = Math.sqrt(lpI * lpI + lpQ * lpQ);
        this.dcAvg = this.dcAvg * 0.995 + env * 0.005;
        sample = (env - this.dcAvg) * 3.0;
      } else {
        // USB / LSB / DSB / CW / RAW
        sample = lpI * 2.5;
      }

      accAudio += sample;
      count2++;
      if (count2 < subDecim) continue;
      const outSample = accAudio / count2;
      accAudio = 0;
      count2 = 0;

      // Gentle AGC
      const absS = Math.abs(outSample);
      if (absS > 0.01) {
        const target = Math.min(8, 0.25 / absS);
        this.agcGain = this.agcGain * 0.995 + target * 0.005;
      }
      const finalSample = Math.max(-0.95, Math.min(0.95, outSample * this.agcGain));

      if (this.available < this.ring.length - 1) {
        this.ring[this.writePtr] = Number.isFinite(finalSample) ? finalSample : 0;
        this.writePtr = (this.writePtr + 1) % this.ring.length;
        this.available++;
      }
    }
    this.lpI = lpI;
    this.lpQ = lpQ;
  }
}

export const iqDemodulator = new IqAudioDemodulator();
