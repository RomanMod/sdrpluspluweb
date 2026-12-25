import { RF_SIGNALS } from './rfWorld';
import type { BandBaseline, Peak, SignalPreset, SourceSettings } from '../types/sdr';

export const FREQ_RANGES = [
  1.0, 2.0, 2.5, 5.0,
  10.0, 20.0, 25.0, 50.0,
  100.0, 200.0, 250.0, 500.0,
  1000.0, 2000.0, 2500.0, 5000.0,
  10000.0, 20000.0, 25000.0, 50000.0,
  100000.0, 200000.0, 250000.0, 500000.0,
  1000000.0, 2000000.0, 2500000.0, 5000000.0,
  10000000.0, 20000000.0, 25000000.0, 50000000.0,
];

export function findBestRange(bandwidth: number, maxSteps: number): number {
  for (let i = 0; i < FREQ_RANGES.length; i++) {
    if (bandwidth / FREQ_RANGES[i] < maxSteps) {
      return FREQ_RANGES[i];
    }
  }
  return 50000000.0;
}

function gridDecimals(step: number, unit: number): number {
  const s = step / unit;
  for (let d = 0; d < 9; d++) {
    const scaled = s * Math.pow(10, d);
    if (Math.abs(scaled - Math.round(scaled)) < 1e-6 * Math.max(1.0, Math.abs(scaled))) {
      return d;
    }
  }
  return 6;
}

export function printGridLabel(freq: number, step: number): string {
  const fa = Math.abs(freq);
  let unit = 1.0;
  let suffix = '';
  if (fa < 1e3) {
    unit = 1.0;
    suffix = '';
  } else if (fa < 1e6) {
    unit = 1e3;
    suffix = 'K';
  } else if (fa < 1e9) {
    unit = 1e6;
    suffix = 'M';
  } else {
    unit = 1e9;
    suffix = 'G';
  }
  const dec = Math.min(gridDecimals(step, unit), 6);
  return `${(freq / unit).toFixed(dec)}${suffix}`;
}

export function formatPeakFreq(freq: number, resolutionHz: number): string {
  const fa = Math.abs(freq);
  let unit = 1.0;
  let suffix = ' Hz';
  let minDec = 0;
  if (fa >= 1e9) {
    unit = 1e9;
    suffix = ' GHz';
    minDec = 3;
  } else if (fa >= 1e6) {
    unit = 1e6;
    suffix = ' MHz';
    minDec = 3;
  } else if (fa >= 1e3) {
    unit = 1e3;
    suffix = ' kHz';
    minDec = 2;
  }
  const dec = Math.max(minDec, Math.min(9, Math.ceil(Math.log10(unit / Math.max(resolutionHz, 1e-3)) - 1e-9)));
  return `${(freq / unit).toFixed(dec)}${suffix}`;
}

export function formatFreqHuman(freqHz: number): string {
  const fa = Math.abs(freqHz);
  if (fa >= 1e9) return `${(freqHz / 1e9).toFixed(6)} GHz`;
  if (fa >= 1e6) return `${(freqHz / 1e6).toFixed(4)} MHz`;
  if (fa >= 1e3) return `${(freqHz / 1e3).toFixed(2)} kHz`;
  return `${freqHz.toFixed(0)} Hz`;
}

/**
 * Exact port of SDR++'s double-precision doZoom (waterfall.cpp)
 */
export function doZoom(
  start: number,
  width: number,
  inData: Float32Array,
  outData: Float32Array
): void {
  const inSize = inData.length;
  const outSize = outData.length;
  if (inSize <= 0 || outSize <= 0) return;

  const factor = width / outSize;
  for (let i = 0; i < outSize; i++) {
    const lo = start + i * factor;
    const hi = lo + factor;
    let kA = Math.ceil(lo);
    let kB = Math.ceil(hi) - 1;
    let maxVal: number;
    if (kB < kA) {
      let k = Math.round(0.5 * (lo + hi));
      k = Math.max(0, Math.min(inSize - 1, k));
      maxVal = inData[k];
    } else {
      kA = Math.max(0, Math.min(inSize - 1, kA));
      kB = Math.max(0, Math.min(inSize - 1, kB));
      maxVal = inData[kA];
      for (let k = kA + 1; k <= kB; k++) {
        if (inData[k] > maxVal) maxVal = inData[k];
      }
    }
    outData[i] = maxVal;
  }
}

/**
 * Exact port of RomanMod's 12-block lower-half mean noise floor estimation (waterfall.cpp)
 */
export function computeNoiseProfile(src: Float32Array, out: Float32Array): boolean {
  const n = src.length;
  if (n < 16) return false;
  const block = Math.max(8, Math.floor(n / 12));
  const nb = Math.ceil(n / block);
  const est = new Float32Array(nb);

  for (let b = 0; b < nb; b++) {
    const s = b * block;
    const e = Math.min(n, s + block);
    let sum = 0;
    let cnt = 0;
    for (let i = s; i < e; i++) {
      if (src[i] > -300) {
        sum += src[i];
        cnt++;
      }
    }
    if (cnt === 0) {
      est[b] = -1000;
      continue;
    }
    const mean = sum / cnt;
    let sum2 = 0;
    let cnt2 = 0;
    for (let i = s; i < e; i++) {
      if (src[i] > -300 && src[i] <= mean) {
        sum2 += src[i];
        cnt2++;
      }
    }
    est[b] = cnt2 > 0 ? sum2 / cnt2 : mean;
  }

  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) / block - 0.5;
    if (t <= 0) out[i] = est[0];
    else if (t >= nb - 1) out[i] = est[nb - 1];
    else {
      const b0 = Math.floor(t);
      const fr = t - b0;
      out[i] = est[b0] * (1 - fr) + est[b0 + 1] * fr;
    }
  }
  return true;
}

/**
 * Synthesize realistic raw FFT spectrum line (dBFS) centered at centerFreqHz with bandwidthHz
 */
export function synthesizeSpectrumLine(
  outBins: Float32Array,
  centerFreqHz: number,
  bandwidthHz: number,
  timeSec: number,
  source: SourceSettings,
  windowType: 'Rectangular' | 'Blackman' | 'Nuttall'
): void {
  const n = outBins.length;
  const binHz = bandwidthHz / n;
  const lowFreq = centerFreqHz - bandwidthHz / 2;
  const highFreq = centerFreqHz + bandwidthHz / 2;

  // Gain & noise floor physics (models RTL-SDR tuner knee + overload for Band Ranker Gain Search)
  const g = source.rtlAgc ? 28 : source.rtlGainDb;
  // Low gain -> ADC noise floor dominates around -92 dB; above ~20 dB tuner noise rises 1:1
  const tunerNoiseBoost = g <= 18 ? (g * 0.15) : (18 * 0.15 + (g - 18) * 0.85);
  const overloadPenalty = g > 42 ? (g - 42) * 1.4 : 0;
  const baseNoiseFloor = -95 + tunerNoiseBoost + overloadPenalty;

  // Slight passband roll-off at edges (realistic CIC/FIR filter)
  const windowNoiseJitter = windowType === 'Rectangular' ? 3.2 : windowType === 'Blackman' ? 2.1 : 1.7;

  for (let i = 0; i < n; i++) {
    const u = (i / (n - 1)) * 2 - 1; // -1..1
    const rolloff = u * u * u * u * -4.5;
    // Fast deterministic-ish noise
    const r1 = Math.random();
    const r2 = Math.random();
    const gauss = Math.sqrt(-2 * Math.log(Math.max(1e-6, r1))) * Math.cos(2 * Math.PI * r2);
    outBins[i] = baseNoiseFloor + rolloff + gauss * windowNoiseJitter;
  }

  // DC spike if enabled & DC blocking off
  if (source.simulateDcSpike && !source.dcBlocking) {
    const mid = Math.floor(n / 2);
    const spikeHeight = 28;
    for (let k = Math.max(0, mid - 6); k <= Math.min(n - 1, mid + 6); k++) {
      const d = Math.abs(k - mid);
      outBins[k] = Math.max(outBins[k], baseNoiseFloor + spikeHeight * Math.exp(-0.55 * d * d));
    }
  }

  // Gain scaling for real signals (compression above 42 dB gain)
  const sigGainBoost = Math.min(g, 42) * 0.65 - (g > 42 ? (g - 42) * 0.35 : 0);
  const directSamplingActive = source.rtlDirectSampling !== 0;

  for (const sig of RF_SIGNALS) {
    // Handle RTL-SDR Direct Sampling physics below 24 MHz
    let effectiveLevel = sig.levelDb + sigGainBoost;
    if (sig.freqHz < 24_000_000) {
      if (!directSamplingActive) {
        // Without DS (and generic dongle), tuner heavily attenuates <24 MHz
        effectiveLevel -= 48;
      }
    } else if (directSamplingActive) {
      // With DS on, signals above 24 MHz are attenuated/aliased
      effectiveLevel -= 32;
    }

    // Check if signal overlaps visible span (with margin)
    const margin = Math.max(sig.bandwidthHz * 1.5, binHz * 8);
    if (sig.freqHz + margin < lowFreq || sig.freqHz - margin > highFreq) continue;

    // Time-varying modulation & fading
    const fade =
      sig.freqHz < 30_000_000
        ? Math.sin(timeSec * 0.45 + sig.freqHz * 1e-5) * 3.0
        : Math.sin(timeSec * 1.3 + sig.freqHz * 1e-6) * 0.8;

    let activity = 1.0;
    if (sig.modulation === 'cw') {
      // Keying envelope
      const pulse = Math.sin(timeSec * 8.5 + sig.freqHz * 1e-4);
      activity = pulse > -0.2 ? 1.0 : 0.1;
    } else if (sig.modulation === 'data' && sig.name.includes('APRS')) {
      // Periodic packet bursts
      activity = (timeSec % 4.5) < 0.7 ? 1.0 : 0.05;
    }

    const peakDb = effectiveLevel + fade + (activity < 0.5 ? -35 : 0);
    const centerBin = (sig.freqHz - lowFreq) / binHz;
    const halfWidthBins = Math.max(1.2, (sig.bandwidthHz * 0.5) / binHz);
    const kStart = Math.max(0, Math.floor(centerBin - halfWidthBins * 2.2));
    const kEnd = Math.min(n - 1, Math.ceil(centerBin + halfWidthBins * 2.2));

    for (let k = kStart; k <= kEnd; k++) {
      const distBins = Math.abs(k - centerBin);
      const normDist = distBins / halfWidthBins;
      let shapeDb = -120;

      if (sig.modulation === 'wfm') {
        // Flat-topped FM broadcast hump + RDS side-lobes + dynamic music modulation
        const jitter = Math.sin(timeSec * 17 + k * 0.9) * 2.2 + Math.cos(timeSec * 29 - k * 0.5) * 1.5;
        if (normDist < 0.75) {
          shapeDb = peakDb - normDist * normDist * 5 + jitter;
        } else {
          shapeDb = peakDb - 2.8 - Math.pow(normDist - 0.75, 2) * 34 + jitter * 0.5;
        }
      } else if (sig.modulation === 'am') {
        // Sharp AM carrier + symmetric sidebands
        const carrier = Math.exp(-Math.pow(distBins / Math.max(0.8, binHz < 500 ? 1.5 : 0.9), 2));
        const sbMod = 0.35 + 0.18 * Math.sin(timeSec * 9 + k * 1.3);
        const sideband = normDist <= 1.0 ? sbMod * (1 - normDist * 0.5) : Math.exp(-Math.pow((normDist - 1) * 3.5, 2)) * 0.2;
        const amp = Math.max(carrier, sideband);
        shapeDb = peakDb - (1 - amp) * 36;
      } else if (sig.modulation === 'cw') {
        shapeDb = peakDb - distBins * distBins * 14;
      } else if (sig.modulation === 'data') {
        // Flat rectangular digital burst (FT8 / APT / APRS)
        const ripple = Math.sin(timeSec * 23 + k * 2.1) * 2.5;
        shapeDb = normDist <= 0.95 ? peakDb + ripple - normDist * 2.5 : peakDb - Math.pow(normDist - 0.95, 2) * 48;
      } else {
        // NFM / SSB
        const jitter = Math.sin(timeSec * 14 + k * 1.4) * 2.8;
        shapeDb = peakDb - Math.pow(normDist, 1.8) * 18 + jitter * (normDist < 1 ? 1 : 0.2);
      }

      if (shapeDb > outBins[k]) {
        outBins[k] = shapeDb;
      }
    }
  }
}

/**
 * In-place Radix-2 Cooley-Tukey FFT for WAV file analysis
 */
export function computeRealAudioFFT(
  samples: Float32Array,
  offset: number,
  fftSize: number,
  windowType: 'Rectangular' | 'Blackman' | 'Nuttall',
  outBinsDb: Float32Array
): void {
  const len = samples.length;
  if (len === 0 || fftSize < 2 || (fftSize & (fftSize - 1)) !== 0 || outBinsDb.length < fftSize) {
    return;
  }
  const re = new Float32Array(fftSize);
  const im = new Float32Array(fftSize);

  for (let i = 0; i < fftSize; i++) {
    const idx = (offset + i) % len;
    let w = 1;
    if (windowType === 'Blackman') {
      const a = (2 * Math.PI * i) / (fftSize - 1);
      w = 0.42 - 0.5 * Math.cos(a) + 0.08 * Math.cos(2 * a);
    } else if (windowType === 'Nuttall') {
      const a = (2 * Math.PI * i) / (fftSize - 1);
      w = 0.355768 - 0.487396 * Math.cos(a) + 0.144232 * Math.cos(2 * a) - 0.012604 * Math.cos(3 * a);
    }
    re[i] = samples[idx] * w;
  }

  // Bit-reversal permutation
  let j = 0;
  for (let i = 0; i < fftSize; i++) {
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
    }
    let m = fftSize >> 1;
    while (m >= 1 && j >= m) {
      j -= m;
      m >>= 1;
    }
    j += m;
  }

  // Butterfly stages
  for (let s = 1; s < fftSize; s <<= 1) {
    const step = s << 1;
    const theta = -Math.PI / s;
    const wpr = Math.cos(theta);
    const wpi = Math.sin(theta);
    for (let k = 0; k < fftSize; k += step) {
      let wr = 1;
      let wi = 0;
      for (let m = 0; m < s; m++) {
        const i1 = k + m;
        const i2 = i1 + s;
        const tr = wr * re[i2] - wi * im[i2];
        const ti = wr * im[i2] + wi * re[i2];
        re[i2] = re[i1] - tr;
        im[i2] = im[i1] - ti;
        re[i1] += tr;
        im[i1] += ti;
        const nextWr = wr * wpr - wi * wpi;
        wi = wr * wpi + wi * wpr;
        wr = nextWr;
      }
    }
  }

  // Single-sided positive audio spectrum (0 Hz .. Fs/2)
  const half = fftSize >> 1;
  const norm = 2 / fftSize;
  for (let i = 0; i < fftSize; i++) {
    const pos = (i / Math.max(1, fftSize - 1)) * (half - 1);
    const k0 = Math.floor(pos);
    const k1 = Math.min(half - 1, k0 + 1);
    const frac = pos - k0;
    const mag0 = Math.sqrt(re[k0] * re[k0] + im[k0] * im[k0]) * norm;
    const mag1 = Math.sqrt(re[k1] * re[k1] + im[k1] * im[k1]) * norm;
    const mag = mag0 * (1 - frac) + mag1 * frac;
    outBinsDb[i] = Math.max(-135, 20 * Math.log10(Math.max(1e-7, mag)));
  }
}

let iqCorrInit = false;
let iqVarI = 0;
let iqVarQ = 0;
let iqCov = 0;

/**
 * Complex Radix-2 FFT on 8-bit unsigned interleaved IQ bytes from RTL-SDR
 */
export function computeComplexIQFFT(
  iqBytes: Uint8Array,
  fftSize: number,
  windowType: 'Rectangular' | 'Blackman' | 'Nuttall',
  dcBlocking: boolean,
  outBinsDb: Float32Array,
  iqImbalance = false
): void {
  const nPairs = iqBytes.length >> 1;
  if (fftSize < 2 || (fftSize & (fftSize - 1)) !== 0 || nPairs < fftSize || outBinsDb.length < fftSize) {
    return;
  }

  const re = new Float32Array(fftSize);
  const im = new Float32Array(fftSize);

  let sumI = 0;
  let sumQ = 0;
  if (dcBlocking || iqImbalance) {
    for (let i = 0; i < fftSize; i++) {
      sumI += (iqBytes[i * 2] - 127.5) / 127.5;
      sumQ += (iqBytes[i * 2 + 1] - 127.5) / 127.5;
    }
    sumI /= fftSize;
    sumQ /= fftSize;
  }
  const meanI = dcBlocking ? sumI : 0;
  const meanQ = dcBlocking ? sumQ : 0;

  let iqW1 = 0;
  let iqW2 = 1;
  if (iqImbalance) {
    let vI = 0;
    let vQ = 0;
    let cIQ = 0;
    for (let i = 0; i < fftSize; i++) {
      const dI = (iqBytes[i * 2] - 127.5) / 127.5 - sumI;
      const dQ = (iqBytes[i * 2 + 1] - 127.5) / 127.5 - sumQ;
      vI += dI * dI;
      vQ += dQ * dQ;
      cIQ += dI * dQ;
    }
    vI /= fftSize;
    vQ /= fftSize;
    cIQ /= fftSize;

    if (!iqCorrInit) {
      iqVarI = vI;
      iqVarQ = vQ;
      iqCov = cIQ;
      iqCorrInit = true;
    } else {
      const alpha = 0.15;
      iqVarI = iqVarI * (1 - alpha) + vI * alpha;
      iqVarQ = iqVarQ * (1 - alpha) + vQ * alpha;
      iqCov = iqCov * (1 - alpha) + cIQ * alpha;
    }

    if (iqVarI > 1e-10 && iqVarQ > 1e-10) {
      iqW1 = Math.max(-0.5, Math.min(0.5, iqCov / iqVarI));
      const remQ = Math.max(1e-10, iqVarQ - iqW1 * iqCov);
      iqW2 = Math.max(0.5, Math.min(2.0, Math.sqrt(iqVarI / remQ)));
    }
  } else {
    iqCorrInit = false;
  }

  for (let i = 0; i < fftSize; i++) {
    let w = 1;
    if (windowType === 'Blackman') {
      const a = (2 * Math.PI * i) / (fftSize - 1);
      w = 0.42 - 0.5 * Math.cos(a) + 0.08 * Math.cos(2 * a);
    } else if (windowType === 'Nuttall') {
      const a = (2 * Math.PI * i) / (fftSize - 1);
      w = 0.355768 - 0.487396 * Math.cos(a) + 0.144232 * Math.cos(2 * a) - 0.012604 * Math.cos(3 * a);
    }
    const rawI = (iqBytes[i * 2] - 127.5) / 127.5 - meanI;
    let rawQ = (iqBytes[i * 2 + 1] - 127.5) / 127.5 - meanQ;
    if (iqImbalance) {
      rawQ = (rawQ - iqW1 * rawI) * iqW2;
    }
    re[i] = rawI * w;
    im[i] = rawQ * w;
  }

  let j = 0;
  for (let i = 0; i < fftSize; i++) {
    if (i < j) {
      const tr = re[i];
      const ti = im[i];
      re[i] = re[j];
      im[i] = im[j];
      re[j] = tr;
      im[j] = ti;
    }
    let m = fftSize >> 1;
    while (m >= 1 && j >= m) {
      j -= m;
      m >>= 1;
    }
    j += m;
  }

  for (let s = 1; s < fftSize; s <<= 1) {
    const step = s << 1;
    const theta = -Math.PI / s;
    const wpr = Math.cos(theta);
    const wpi = Math.sin(theta);
    for (let k = 0; k < fftSize; k += step) {
      let wr = 1;
      let wi = 0;
      for (let m = 0; m < s; m++) {
        const i1 = k + m;
        const i2 = i1 + s;
        const tr = wr * re[i2] - wi * im[i2];
        const ti = wr * im[i2] + wi * re[i2];
        re[i2] = re[i1] - tr;
        im[i2] = im[i1] - ti;
        re[i1] += tr;
        im[i1] += ti;
        const nextWr = wr * wpr - wi * wpi;
        wi = wr * wpi + wi * wpr;
        wr = nextWr;
      }
    }
  }

  const half = fftSize >> 1;
  const norm = 1 / fftSize;
  for (let i = 0; i < fftSize; i++) {
    const shifted = (i + half) % fftSize;
    const mag = Math.sqrt(re[shifted] * re[shifted] + im[shifted] * im[shifted]) * norm;
    outBinsDb[i] = Math.max(-135, 20 * Math.log10(Math.max(1e-7, mag)));
  }
}

export function findClosestSignal(
  vfoFreqHz: number,
  vfoBwHz: number,
  source: SourceSettings
): { signal: SignalPreset | null; snrDb: number; levelDb: number } {
  const g = source.rtlAgc ? 28 : source.rtlGainDb;
  const tunerNoiseBoost = g <= 18 ? g * 0.15 : 18 * 0.15 + (g - 18) * 0.85;
  const overloadPenalty = g > 42 ? (g - 42) * 1.4 : 0;
  const noiseFloor = -95 + tunerNoiseBoost + overloadPenalty;
  const sigGainBoost = Math.min(g, 42) * 0.65 - (g > 42 ? (g - 42) * 0.35 : 0);

  let best: SignalPreset | null = null;
  let bestLevel = noiseFloor;

  for (const sig of RF_SIGNALS) {
    const tol = Math.max(vfoBwHz * 0.65, sig.bandwidthHz * 0.55);
    const df = Math.abs(vfoFreqHz - sig.freqHz);
    if (df <= tol) {
      let lvl = sig.levelDb + sigGainBoost;
      if (sig.freqHz < 24_000_000 && source.rtlDirectSampling === 0) lvl -= 48;
      if (sig.freqHz >= 24_000_000 && source.rtlDirectSampling !== 0) lvl -= 32;
      const roll = (df / tol) * 12;
      const eff = lvl - roll;
      if (eff > bestLevel) {
        bestLevel = eff;
        best = sig;
      }
    }
  }

  const snr = Math.max(0, bestLevel - noiseFloor);
  return { signal: best, snrDb: snr, levelDb: bestLevel };
}

/**
 * Port of BandRanker's peak finder + parabolic frequency refinement
 */
export function findPeaksInSpectrum(
  lv: Float32Array,
  f0: number,
  cellHz: number,
  topN: number,
  minSepHz: number,
  minSnrDb: number
): Peak[] {
  const n = lv.length;
  if (n < 8) return [];
  const fl = new Float32Array(n);
  const block = Math.max(8, Math.floor(100000 / Math.max(1, cellHz)));
  const nb = Math.ceil(n / block);
  const est = new Float32Array(nb);

  for (let b = 0; b < nb; b++) {
    const s = b * block;
    const e = Math.min(n, s + block);
    let sum = 0;
    let cnt = 0;
    for (let i = s; i < e; i++) {
      if (Number.isFinite(lv[i]) && lv[i] > -500) {
        sum += lv[i];
        cnt++;
      }
    }
    if (cnt === 0) {
      est[b] = -1000;
      continue;
    }
    const mean = sum / cnt;
    let sum2 = 0;
    let cnt2 = 0;
    for (let i = s; i < e; i++) {
      if (Number.isFinite(lv[i]) && lv[i] > -500 && lv[i] <= mean) {
        sum2 += lv[i];
        cnt2++;
      }
    }
    est[b] = cnt2 > 0 ? sum2 / cnt2 : mean;
  }
  for (let b = 1; b < nb; b++) {
    if (est[b] < -500 && est[b - 1] > -500) est[b] = est[b - 1];
  }
  for (let b = nb - 2; b >= 0; b--) {
    if (est[b] < -500 && est[b + 1] > -500) est[b] = est[b + 1];
  }
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) / block - 0.5;
    if (t <= 0) fl[i] = est[0];
    else if (t >= nb - 1) fl[i] = est[nb - 1];
    else {
      const b0 = Math.floor(t);
      const fr = t - b0;
      fl[i] = est[b0] * (1 - fr) + est[b0 + 1] * fr;
    }
  }

  const cand: Peak[] = [];
  let i = 1;
  while (i < n - 1) {
    if (lv[i] > -500 && lv[i] > lv[i - 1]) {
      let j = i;
      while (j + 1 < n && lv[j + 1] === lv[i]) j++;
      if (j + 1 < n && lv[j + 1] < lv[i]) {
        const c = Math.floor((i + j) / 2);
        const snr = lv[i] - fl[c];
        if (snr >= minSnrDb) {
          const a = lv[c - 1];
          const b = lv[c];
          const d = lv[c + 1];
          let delta = 0;
          let peakLevel = b;
          const denom = a - 2 * b + d;
          if (a > -500 && d > -500 && b >= a && b >= d && denom < -1e-6) {
            delta = Math.max(-0.5, Math.min(0.5, (0.5 * (a - d)) / denom));
            peakLevel = b - 0.25 * (a - d) * delta;
          }
          cand.push({
            freq: f0 + (c + 0.5 + delta) * cellHz,
            level: peakLevel,
            snr,
          });
        }
      }
      i = j + 1;
    } else {
      i++;
    }
  }

  cand.sort((x, y) => y.level - x.level);
  const picked: Peak[] = [];
  for (const p of cand) {
    if (picked.length >= topN) break;
    if (!picked.some((q) => Math.abs(p.freq - q.freq) < minSepHz)) {
      picked.push(p);
    }
  }
  return picked;
}

export function formatFreqCompact(freqHz: number, spanHz?: number): string {
  const abs = Math.abs(freqHz);
  if (abs >= 1e6) {
    const dec = spanHz !== undefined ? (spanHz < 100_000 ? 5 : spanHz < 1_000_000 ? 4 : 3) : 4;
    return `${(freqHz / 1e6).toFixed(dec)} MHz`;
  }
  if (abs >= 1e3) {
    const dec = spanHz !== undefined && spanHz < 10_000 ? 3 : 2;
    return `${(freqHz / 1e3).toFixed(dec)} kHz`;
  }
  return `${freqHz.toFixed(1)} Hz`;
}

export function formatPeriodFromHz(freqHz: number): string {
  if (!Number.isFinite(freqHz) || freqHz <= 0) return '—';
  const periodSec = 1 / freqHz;
  if (periodSec >= 1) return `${periodSec.toFixed(3)} s`;
  if (periodSec >= 1e-3) return `${(periodSec * 1e3).toFixed(2)} ms`;
  if (periodSec >= 1e-6) return `${(periodSec * 1e6).toFixed(2)} µs`;
  return `${(periodSec * 1e9).toFixed(1)} ns`;
}

export const BASELINE_LS_KEY = 'sdrpp_band_baseline';
export const SCREEN_BASELINE_LS_KEY = 'sdrpp_screen_baseline';

function readBaselineKey(key: string): BandBaseline | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as BandBaseline;
    if (!parsed || !Array.isArray(parsed.levelsTenths) || parsed.levelsTenths.length < 2) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeBaselineKey(key: string, b: BandBaseline | null): void {
  try {
    if (!b) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(b));
  } catch {
    // ignore quota errors
  }
}

export function loadBaselineLS(): BandBaseline | null {
  const b = readBaselineKey(BASELINE_LS_KEY);
  // Legacy shared slot may hold a single-screen Фон capture; keep it out of scanner baseline
  if (b?.source === 'screen') return null;
  return b;
}

export function saveBaselineLS(b: BandBaseline | null): void {
  writeBaselineKey(BASELINE_LS_KEY, b);
}

export function loadScreenBaselineLS(): BandBaseline | null {
  const screen = readBaselineKey(SCREEN_BASELINE_LS_KEY);
  if (screen) return screen;
  // Migrate legacy single-screen Фон capture from the old shared slot once
  const legacy = readBaselineKey(BASELINE_LS_KEY);
  if (legacy?.source === 'screen') {
    writeBaselineKey(SCREEN_BASELINE_LS_KEY, legacy);
    writeBaselineKey(BASELINE_LS_KEY, null);
    return legacy;
  }
  return null;
}

export function saveScreenBaselineLS(b: BandBaseline | null): void {
  writeBaselineKey(SCREEN_BASELINE_LS_KEY, b);
}

/**
 * Subtract stored no-antenna baseline from a live FFT frame inside [baseline.f0, baseline.f1],
 * shifting the residual back onto baseline.medianFloorDb so static spurs/noise flatten out
 * while real signals stand out cleanly above the floor.
 */
export function applyBaselineToSpectrum(
  rawFFT: Float32Array,
  baseline: BandBaseline | null,
  centerFreq: number,
  sampleRate: number
): Float32Array {
  if (!baseline || baseline.levelsTenths.length < 2 || rawFFT.length < 16 || sampleRate <= 0) {
    return rawFFT;
  }
  const span = baseline.f1 - baseline.f0;
  if (span <= 0) return rawFFT;

  const fftStart = centerFreq - sampleRate / 2;
  const fftEnd = centerFreq + sampleRate / 2;
  if (fftEnd < baseline.f0 || fftStart > baseline.f1) {
    return rawFFT;
  }

  const n = rawFFT.length;
  const bLen = baseline.levelsTenths.length;
  const binHz = sampleRate / n;

  // Estimate quietest baseline floor (25th percentile) so partial noise humps don't hide spurs
  const bStep = Math.max(1, Math.floor(bLen / 512));
  const bSamples: number[] = [];
  for (let k = 0; k < bLen; k += bStep) {
    const v = baseline.levelsTenths[k] / 10;
    if (Number.isFinite(v) && v > -200) bSamples.push(v);
  }
  let baseLowFloor = baseline.medianFloorDb;
  if (bSamples.length >= 8) {
    bSamples.sort((a, b) => a - b);
    baseLowFloor = bSamples[Math.floor(bSamples.length * 0.25)];
  }

  // Estimate current live noise floor (25th percentile outside center DC notch)
  const mid = n >> 1;
  const dcHalf = Math.max(3, Math.floor(n * 0.03));
  const step = Math.max(1, Math.floor(n / 256));
  const floorSamples: number[] = [];
  for (let i = 0; i < n; i += step) {
    if (Math.abs(i - mid) < dcHalf) continue;
    const v = rawFFT[i];
    if (Number.isFinite(v) && v > -200) floorSamples.push(v);
  }
  let liveFloorDb = baseLowFloor;
  if (floorSamples.length >= 8) {
    floorSamples.sort((a, b) => a - b);
    liveFloorDb = floorSamples[Math.floor(floorSamples.length * 0.25)];
  }

  const softLimit = liveFloorDb - 3.5;
  const driftBins = Math.max(2, Math.min(6, Math.round(2500 / Math.max(1, span / bLen))));
  const out = new Float32Array(rawFFT);

  for (let i = 0; i < n; i++) {
    const f = fftStart + (i + 0.5) * binHz;
    if (f < baseline.f0 || f > baseline.f1) continue;

    const pos = ((f - baseline.f0) / span) * bLen - 0.5;
    const k0 = Math.max(0, Math.min(bLen - 1, Math.floor(pos)));
    const k1 = Math.min(bLen - 1, k0 + 1);
    const frac = Math.max(0, Math.min(1, pos - k0));
    const baseVal =
      (baseline.levelsTenths[k0] * (1 - frac) + baseline.levelsTenths[k1] * frac) / 10;

    const baseExcess = baseVal - baseLowFloor;
    let effectiveExcess = baseExcess > 1.5 ? baseExcess : 0;

    // If live bin still protrudes above noise floor, match nearby (±2.5 kHz) baseline spur to absorb clock/SMPS jitter
    const liveAboveFloor = rawFFT[i] - liveFloorDb;
    if (liveAboveFloor > 3.0) {
      const nLo = Math.max(0, k0 - driftBins);
      const nHi = Math.min(bLen - 1, k1 + driftBins);
      let nearMax = baseVal;
      for (let nk = nLo; nk <= nHi; nk++) {
        const nv = baseline.levelsTenths[nk] / 10;
        if (nv > nearMax) nearMax = nv;
      }
      const nearExcess = nearMax - baseLowFloor;
      if (nearExcess > effectiveExcess + 1.2) {
        effectiveExcess = Math.min(nearExcess, liveAboveFloor);
      }
    }

    if (effectiveExcess > 1.5) {
      const sub = rawFFT[i] - effectiveExcess;
      out[i] = sub < softLimit ? softLimit + (sub - softLimit) * 0.25 : sub;
    }
  }
  return out;
}


