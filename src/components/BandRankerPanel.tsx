import React, { useMemo, useRef, useState, useEffect } from 'react';
import { Play, Square, Sparkles, Save, Trash2, Radio, ShieldCheck, Copy, Check } from 'lucide-react';
import {
  findPeaksInSpectrum,
  loadBaselineLS,
  saveBaselineLS,
  synthesizeSpectrumLine,
} from '../engine/dspEngine';
import type {
  BandBaseline,
  BandRankerSettings,
  CmpRow,
  Peak,
  SourceSettings,
  StableSig,
  SweepRun,
} from '../types/sdr';

interface BandRankerPanelProps {
  playing: boolean;
  sampleRate: number;
  source: SourceSettings;
  settings: BandRankerSettings;
  history: SweepRun[];
  presets: Record<string, BandRankerSettings>;
  onChangeSettings: (next: BandRankerSettings) => void;
  onAddRun: (run: SweepRun) => void;
  onClearHistory: () => void;
  onSavePreset: (name: string, st: BandRankerSettings) => void;
  onDeletePreset: (name: string) => void;
  onSetRtlGain: (gainDb: number) => void;
  onSetRtlDS: (ds: number) => void;
  onTuneFreq: (freqHz: number) => void;
  isHardwareConnected?: boolean;
  onCaptureHardwareSpectrum?: (
    freqHz: number,
    fftSize: number,
    settleMs: number,
    opts?: { gainDb?: number; directSampling?: number; avgFrames?: number }
  ) => Promise<Float32Array | null>;
  onSweepStateChange?: (sweeping: boolean) => void;
  onLogEvent?: (title: string, lines: string[]) => void;
  baseline?: BandBaseline | null;
  onChangeBaseline?: (next: BandBaseline | null) => void;
}

const RES_TABLE = [250, 500, 1000, 2500, 5000];
const LOW_BAND_LIMIT = 24_000_000;

function sampleBaselineMaxNear(b: BandBaseline, freqHz: number, halfWindowHz: number): number | null {
  if (freqHz < b.f0 || freqHz > b.f1 || b.levelsTenths.length < 2) return null;
  const span = b.f1 - b.f0;
  if (span <= 0) return null;
  const n = b.levelsTenths.length;
  const posLo = Math.max(0, Math.floor((((freqHz - halfWindowHz) - b.f0) / span) * (n - 1)));
  const posHi = Math.min(n - 1, Math.ceil((((freqHz + halfWindowHz) - b.f0) / span) * (n - 1)));
  let best = -1000;
  for (let i = posLo; i <= posHi; i++) {
    const v = b.levelsTenths[i] / 10;
    if (v > best) best = v;
  }
  return best > -500 ? best : null;
}

function medianFloatArray(arr: Float32Array, q = 0.5): number {
  const valid: number[] = [];
  const step = Math.max(1, Math.floor(arr.length / 4096));
  for (let i = 0; i < arr.length; i += step) {
    if (arr[i] > -500) valid.push(arr[i]);
  }
  if (valid.length === 0) return -100;
  valid.sort((a, b) => a - b);
  return valid[Math.min(valid.length - 1, Math.max(0, Math.floor(valid.length * q)))];
}

function medianOf(v: number[]): number {
  if (v.length === 0) return 0;
  const s = [...v].sort((a, b) => a - b);
  const n = s.length;
  return n % 2 === 1 ? s[Math.floor(n / 2)] : 0.5 * (s[n / 2 - 1] + s[n / 2]);
}

function measurePeakAroundTarget(
  buf: Float32Array,
  centerHz: number,
  sampleRate: number,
  targetFreqHz: number,
  searchHalfHz = 12_000
): { peakFreq: number; peakLevel: number; snr: number } {
  const n = buf.length;
  const binHz = sampleRate / n;
  const mid = n / 2;

  const loIdx = Math.max(2, Math.floor(mid + (targetFreqHz - searchHalfHz - centerHz) / binHz));
  const hiIdx = Math.min(n - 3, Math.ceil(mid + (targetFreqHz + searchHalfHz - centerHz) / binHz));

  let bestIdx = Math.max(2, Math.min(n - 3, Math.round(mid + (targetFreqHz - centerHz) / binHz)));
  let bestVal = -1000;
  for (let i = loIdx; i <= hiIdx; i++) {
    if (buf[i] > bestVal) {
      bestVal = buf[i];
      bestIdx = i;
    }
  }
  const peakFreq = centerHz + (bestIdx - mid) * binHz;

  const flLo = Math.max(4, Math.floor(mid + (targetFreqHz - 85_000 - centerHz) / binHz));
  const flHi = Math.min(n - 5, Math.ceil(mid + (targetFreqHz + 85_000 - centerHz) / binHz));
  const floorSamples: number[] = [];
  for (let i = flLo; i <= flHi; i++) {
    const fBin = centerHz + (i - mid) * binHz;
    if (Math.abs(fBin - peakFreq) < 10_000) continue;
    if (Math.abs(fBin - centerHz) < 28_000) continue;
    if (buf[i] > -500) floorSamples.push(buf[i]);
  }
  floorSamples.sort((a, b) => a - b);
  const localFloor =
    floorSamples.length >= 6
      ? floorSamples[Math.floor(floorSamples.length * 0.45)]
      : medianFloatArray(buf);

  return {
    peakFreq,
    peakLevel: bestVal,
    snr: bestVal - localFloor,
  };
}

function computeStable(
  runs: SweepRun[],
  nowSec: number,
  days: number,
  tolHz: number,
  minPresence: number,
  rankBySnr: boolean,
  topN: number,
  rangeLo: number,
  rangeHi: number
): StableSig[] {
  const tmin = nowSec - days * 86400;
  const win = runs.filter((r) => r.t >= tmin);
  if (win.length < 2) return [];

  const pts: Array<{ f: number; level: number; snr: number; run: number }> = [];
  win.forEach((r, wi) => {
    for (const p of r.peaks) {
      if (p.freq >= rangeLo && p.freq <= rangeHi) {
        pts.push({ f: p.freq, level: p.level, snr: p.snr, run: wi });
      }
    }
  });
  pts.sort((a, b) => a.f - b.f);

  const gap = Math.max(tolHz, 1) * 0.5;
  const out: StableSig[] = [];
  let i = 0;
  while (i < pts.length) {
    let j = i + 1;
    while (j < pts.length && pts[j].f - pts[j - 1].f <= gap) j++;

    const bestIdx = new Array<number>(win.length).fill(-1);
    const freqs: number[] = [];
    for (let k = i; k < j; k++) {
      freqs.push(pts[k].f - pts[i].f);
      const b = bestIdx[pts[k].run];
      if (b < 0 || pts[k].level > pts[b].level) bestIdx[pts[k].run] = k;
    }

    const lv: number[] = [];
    const sn: number[] = [];
    for (const b of bestIdx) {
      if (b >= 0) {
        lv.push(pts[b].level);
        sn.push(pts[b].snr);
      }
    }
    const cf = pts[i].f + medianOf(freqs);
    let covered = 0;
    for (const r of win) {
      if (cf >= r.f0 && cf <= r.f1) covered++;
    }
    const present = lv.length;
    if (covered >= 2 && present / covered >= minPresence) {
      const mean = lv.reduce((a, b) => a + b, 0) / lv.length;
      const variance =
        lv.length > 1 ? lv.reduce((a, b) => a + (b - mean) * (b - mean), 0) / (lv.length - 1) : 0;
      out.push({
        freq: cf,
        present,
        covered,
        medLevel: medianOf(lv),
        sdLevel: Math.sqrt(variance),
        medSnr: medianOf(sn),
      });
    }
    i = j;
  }

  out.sort((a, b) => (rankBySnr ? b.medSnr - a.medSnr : b.medLevel - a.medLevel));
  return out.slice(0, topN);
}

function compareRuns(
  a: SweepRun,
  b: SweepRun,
  tolHz: number,
  topN: number
): { rows: CmpRow[]; avgDelta: number; common: number } {
  const tol = Math.max(tolHz, 1) * 0.5;
  const findBest = (v: Peak[], f: number): Peak | null => {
    let best: Peak | null = null;
    let bd = tol;
    for (const p of v) {
      const d = Math.abs(p.freq - f);
      if (d <= bd) {
        bd = d;
        best = p;
      }
    }
    return best;
  };

  const rows: CmpRow[] = [];
  let sum = 0;
  let common = 0;

  for (const p of a.peaks.slice(0, topN)) {
    const m = findBest(b.peaks, p.freq);
    if (m) {
      const delta = p.level - m.level;
      sum += delta;
      common++;
      rows.push({ freq: p.freq, level: p.level, delta, status: 0 });
    } else if (p.freq >= b.f0 && p.freq <= b.f1) {
      rows.push({ freq: p.freq, level: p.level, delta: 0, status: 1 });
    } else {
      rows.push({ freq: p.freq, level: p.level, delta: 0, status: 3 });
    }
  }

  for (const p of b.peaks.slice(0, topN)) {
    if (p.freq < a.f0 || p.freq > a.f1) continue;
    if (!findBest(a.peaks, p.freq)) {
      rows.push({ freq: p.freq, level: p.level, delta: 0, status: 2 });
    }
  }

  return { rows, avgDelta: common > 0 ? sum / common : 0, common };
}

export const BandRankerPanel: React.FC<BandRankerPanelProps> = ({
  playing,
  sampleRate,
  source,
  settings,
  history,
  presets,
  onChangeSettings,
  onAddRun,
  onClearHistory,
  onSavePreset,
  onDeletePreset,
  onSetRtlGain,
  onSetRtlDS,
  onTuneFreq,
  isHardwareConnected = false,
  onCaptureHardwareSpectrum,
  onSweepStateChange,
  onLogEvent,
  baseline: controlledBaseline,
  onChangeBaseline,
}) => {
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [status, setStatus] = useState('Idle');
  const [results, setResults] = useState<Peak[]>([]);
  const [plotData, setPlotData] = useState<number[]>([]);
  const [activeTab, setActiveTab] = useState<'last' | 'stable' | 'compare'>('last');
  const [sortCol, setSortCol] = useState<'rank' | 'freq' | 'level' | 'snr' | 'delta'>('rank');
  const [sortAsc, setSortAsc] = useState(true);
  const [gainMsg, setGainMsg] = useState('');
  const [gainLog, setGainLog] = useState<string[]>([]);
  const [presetName, setPresetName] = useState('');
  const [selectedPreset, setSelectedPreset] = useState('');
  const [cmpBack, setCmpBack] = useState(1);
  const [confirmClear, setConfirmClear] = useState(false);
  const [snapMsg, setSnapMsg] = useState('');
  const [localBaseline, setLocalBaseline] = useState<BandBaseline | null>(() => loadBaselineLS());
  const baseline = controlledBaseline !== undefined ? controlledBaseline : localBaseline;
  const updateBaseline = (next: BandBaseline | null) => {
    saveBaselineLS(next);
    if (onChangeBaseline) onChangeBaseline(next);
    else setLocalBaseline(next);
  };
  const [subtractBaseline, setSubtractBaseline] = useState<boolean>(() => baseline !== null);
  const [baseDeltas, setBaseDeltas] = useState<Record<number, number>>({});
  const [lastNoiseFloorDb, setLastNoiseFloorDb] = useState<number | null>(null);
  const [copiedReport, setCopiedReport] = useState(false);
  const stopRef = useRef(false);
  const miniCanvasRef = useRef<HTMLCanvasElement>(null);

  const cellHz = RES_TABLE[Math.max(0, Math.min(4, settings.resId))];

  // Draw mini stitched spectrum plot
  useEffect(() => {
    const c = miniCanvasRef.current;
    if (!c || plotData.length === 0) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const w = c.width;
    const h = c.height;
    ctx.fillStyle = '#090d12';
    ctx.fillRect(0, 0, w, h);

    const minV = -120;
    const maxV = 0;
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    const denom = Math.max(1, plotData.length - 1);
    plotData.forEach((v, i) => {
      const x = (i / denom) * w;
      const y = h - ((Math.max(minV, Math.min(maxV, v)) - minV) / (maxV - minV)) * h;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
  }, [plotData]);

  const sleep = (ms: number) => new Promise<void>((res) => setTimeout(res, ms));

  const runGainSearch = async () => {
    if (!playing) {
      setGainMsg('Start the source first (Play button)');
      return;
    }
    if (source.rtlDirectSampling !== 0) {
      setGainMsg('Direct Sampling is ON: tuner gain has no effect there');
      return;
    }
    stopRef.current = false;
    setRunning(true);
    setProgress(0);
    setGainLog([]);
    setGainMsg('');

    const useLiveHw = Boolean(isHardwareConnected && onCaptureHardwareSpectrum);
    onSweepStateChange?.(true);

    const gains = [0, 3.7, 8.7, 14.4, 19.7, 25.4, 29.7, 33.8, 38.6, 43.4, 49.6];
    const midFreq = 0.5 * (settings.startFreq + settings.stopFreq);
    const logs: string[] = [];
    const meas: Array<{ g: number; fl: number; pk: number }> = [];
    const simBuf = new Float32Array(2048);

    try {
      for (let i = 0; i < gains.length; i++) {
        if (stopRef.current) break;
        const g = gains[i];
        setStatus(
          `${useLiveHw ? '[USB] ' : '[Demo] '}Finding best gain at ${(midFreq / 1e6).toFixed(2)} MHz (${g.toFixed(1)} dB)...`
        );

        let spectrum: Float32Array;
        if (useLiveHw && onCaptureHardwareSpectrum) {
          const hw = await onCaptureHardwareSpectrum(midFreq, 2048, Math.max(80, settings.settleMs), {
            gainDb: g,
            avgFrames: 5,
          });
          if (!hw) break;
          spectrum = hw;
        } else {
          onSetRtlGain(g);
          await sleep(75);
          synthesizeSpectrumLine(
            simBuf,
            midFreq,
            sampleRate,
            performance.now() / 1000,
            { ...source, rtlAgc: false, rtlGainDb: g },
            'Nuttall'
          );
          spectrum = simBuf;
        }

        const sorted = Array.from(spectrum).sort((a, b) => a - b);
        const fl = sorted[Math.floor(sorted.length * 0.3)];
        const pk = sorted[sorted.length - 1];
        meas.push({ g, fl, pk });
        const line = `${(midFreq / 1e6).toFixed(2)} MHz  gain ${g.toFixed(1)}  floor ${fl.toFixed(1)}  peak ${pk.toFixed(1)} dB`;
        logs.push(line);
        setGainLog([...logs]);
        setProgress((i + 1) / gains.length);
      }

      if (stopRef.current || meas.length < 2) {
        setGainMsg('Gain search stopped');
        return;
      }

      let knee = -1;
      let overload = -1;
      for (let i = 1; i < meas.length; i++) {
        const dg = meas[i].g - meas[i - 1].g;
        if (dg <= 0) continue;
        const sF = (meas[i].fl - meas[i - 1].fl) / dg;
        const sP = (meas[i].pk - meas[i - 1].pk) / dg;
        if (knee < 0 && sF >= 0.55) knee = meas[i - 1].g;
        else if (knee >= 0 && meas[i].g >= 18 && overload < 0 && (sP < 0.35 || sF > 1.45)) overload = meas[i - 1].g;
      }

      let best = knee >= 0 ? knee + 6 : 28;
      if (overload >= 0) best = Math.min(best, overload);
      best = Math.max(0, Math.min(49.6, Math.round(best * 10) / 10));

      onSetRtlGain(best);
      onChangeSettings({ ...settings, gainDb: best, useGain: false });
      const msg =
        overload >= 0
          ? `Best gain: ${best.toFixed(1)} dB (set & saved). Overload starts above ~${overload.toFixed(0)} dB.`
          : `Best gain: ${best.toFixed(1)} dB (set & saved).`;
      setGainMsg(msg);
      setStatus(msg);
      onLogEvent?.(
        `Best Gain @ ${(midFreq / 1e6).toFixed(2)} MHz -> ${best.toFixed(1)} dB`,
        [
          msg,
          ...logs.slice(-6),
        ]
      );
    } finally {
      onSweepStateChange?.(false);
      setRunning(false);
    }
  };

  const runSweep = async (mode: 'scan' | 'baseline' = 'scan') => {
    if (!playing) {
      setStatus('Сначала запустите приёмник (кнопка Play)');
      return;
    }
    if (settings.stopFreq <= settings.startFreq) {
      setStatus('Конечная частота должна быть выше начальной');
      return;
    }

    const useLiveHw = Boolean(isHardwareConnected && onCaptureHardwareSpectrum);
    const antiMirror = settings.verify;
    stopRef.current = false;
    setRunning(true);
    setProgress(0);
    setSnapMsg('');
    onSweepStateChange?.(true);

    try {
      const f0 = settings.startFreq;
      const f1 = settings.stopFreq;
      const nCells = Math.min(120000, Math.max(16, Math.ceil((f1 - f0) / cellHz)));
      const effectiveCellHz = (f1 - f0) / nCells;
      const usable = sampleRate * 0.8;
      // Widen center skip (~7% SR, up to 72 kHz) so both baseline and scan avoid center LO notch attenuation
      const dcSkipHz = settings.skipDC ? Math.min(72_000, Math.round(sampleRate * 0.07)) : 0;

      const centers: number[] = [];
      if (antiMirror) {
        if (f1 - f0 <= usable * 0.72) {
          const mid = 0.5 * (f0 + f1);
          const shift = Math.max(dcSkipHz + 45_000, Math.min(sampleRate * 0.16, usable * 0.25));
          const cLo = Math.max(0, mid - shift);
          const cHi = mid + shift;
          if (cLo < mid - 20_000) centers.push(cLo);
          centers.push(mid, cHi);
          if (centers.length < 3) centers.push(cHi + shift);
        } else {
          const first = f0 + usable * 0.16;
          const last = Math.max(first + 50_000, f1 - usable * 0.16);
          const maxStep = Math.max(dcSkipHz * 2.5, usable * 0.36);
          const count = Math.max(3, Math.ceil((last - first) / maxStep) + 1);
          for (let i = 0; i < count; i++) {
            centers.push(first + ((last - first) * i) / (count - 1));
          }
        }
      } else if (f1 - f0 <= usable) {
        centers.push(0.5 * (f0 + f1));
      } else {
        const first = f0 + usable / 2;
        const last = f1 - usable / 2;
        const step = settings.skipDC ? Math.max(usable / 2 - dcSkipHz, effectiveCellHz) : usable;
        const count = Math.max(2, Math.ceil((last - first) / step) + 1);
        for (let i = 0; i < count; i++) {
          centers.push(first + ((last - first) * i) / (count - 1));
        }
      }

      // Auto switch direct sampling if requested (only for generic R820T; Blog V4 uses built-in upconverter)
      if (!useLiveHw && settings.autoSwitchDS && settings.dongle === 1) {
        if (f1 <= LOW_BAND_LIMIT && source.rtlDirectSampling === 0) {
          onSetRtlDS(settings.dsBranch);
        } else if (f0 >= LOW_BAND_LIMIT && source.rtlDirectSampling !== 0) {
          onSetRtlDS(0);
        }
      }

      const level = new Float32Array(nCells).fill(-1000);
      const fftLen = cellHz <= 500 ? 8192 : 4096;
      const simBuf = new Float32Array(fftLen);
      const totalPasses = Math.max(1, settings.passes);

      for (let pass = 0; pass < totalPasses && !stopRef.current; pass++) {
        const order = pass % 2 === 1 ? [...centers].reverse() : centers;
        for (let s = 0; s < order.length && !stopRef.current; s++) {
          const c = order[s];
          const prefix = mode === 'baseline' ? 'Слепок (без антенны)' : 'Скан';
          setStatus(
            `${useLiveHw ? '[USB] ' : '[Demo] '}${prefix} ${pass + 1}/${totalPasses}: ${(c / 1e6).toFixed(3)} MHz (${s + 1}/${order.length})`
          );

          const dsForStep =
            settings.autoSwitchDS && settings.dongle === 1
              ? c < LOW_BAND_LIMIT
                ? settings.dsBranch
                : 0
              : source.rtlDirectSampling;

          let rawBuf: Float32Array;
          if (useLiveHw && onCaptureHardwareSpectrum) {
            const hw = await onCaptureHardwareSpectrum(c, fftLen, Math.max(50, settings.settleMs), {
              directSampling: settings.autoSwitchDS ? dsForStep : undefined,
              avgFrames: 8,
            });
            if (!hw) {
              stopRef.current = true;
              break;
            }
            rawBuf = hw;
          } else {
            await sleep(Math.min(120, Math.max(25, Math.round(settings.settleMs * 0.15))));
            const simSource: SourceSettings = {
              ...source,
              rtlDirectSampling: dsForStep,
            };
            synthesizeSpectrumLine(simBuf, c, sampleRate, performance.now() / 1000, simSource, 'Nuttall');
            rawBuf = simBuf;
          }

          const binHz = sampleRate / rawBuf.length;
          const uLo = Math.max(f0, c - usable / 2);
          const uHi = Math.min(f1, c + usable / 2);
          const cA = Math.max(0, Math.floor((uLo - f0) / effectiveCellHz));
          const cB = Math.min(nCells, Math.ceil((uHi - f0) / effectiveCellHz));
          const mid = rawBuf.length / 2;

          const halfCell = effectiveCellHz * 0.5;
          for (let k = cA; k < cB; k++) {
            const fa = f0 + (k + 0.5) * effectiveCellHz;
            if (dcSkipHz > 0 && Math.abs(fa - c) < dcSkipHz) continue;
            const idxLo = Math.max(0, Math.min(rawBuf.length - 1, Math.floor(mid + (fa - halfCell - c) / binHz)));
            const idxHi = Math.max(idxLo, Math.min(rawBuf.length - 1, Math.ceil(mid + (fa + halfCell - c) / binHz)));
            let val = -1000;
            for (let idx = idxLo; idx <= idxHi; idx++) {
              if (rawBuf[idx] > val) val = rawBuf[idx];
            }
            if (val <= -500) continue;
            level[k] =
              level[k] < -500
                ? val
                : mode === 'baseline'
                  ? Math.max(level[k], val)
                  : Math.min(level[k], val);
          }

          const pct = (pass + (s + 1) / order.length) / totalPasses;
          setProgress(pct);

          // Update mini plot
          const buckets = 200;
          const p: number[] = [];
          for (let b = 0; b < buckets; b++) {
            const i0 = Math.floor((nCells * b) / buckets);
            const i1 = Math.max(i0 + 1, Math.floor((nCells * (b + 1)) / buckets));
            let m = -140;
            for (let q = i0; q < i1 && q < nCells; q++) {
              if (level[q] > -500 && level[q] > m) m = level[q];
            }
            p.push(m);
          }
          setPlotData(p);
        }
      }

      if (stopRef.current) {
        setStatus('Остановлено.');
        return;
      }

      const rawMedianFloor = medianFloatArray(level, mode === 'baseline' ? 0.25 : 0.5);

      if (mode === 'baseline') {
        const maxBins = Math.min(12000, nCells);
        const levelsTenths = new Array<number>(maxBins);
        for (let b = 0; b < maxBins; b++) {
          const i0 = Math.floor((nCells * b) / maxBins);
          const i1 = Math.max(i0 + 1, Math.floor((nCells * (b + 1)) / maxBins));
          let mx = -1000;
          for (let q = i0; q < i1 && q < nCells; q++) {
            if (level[q] > mx) mx = level[q];
          }
          levelsTenths[b] = Math.round((mx > -500 ? mx : rawMedianFloor) * 10);
        }
        const savedBase: BandBaseline = {
          t: Date.now(),
          f0,
          f1,
          gainDb: source.rtlGainDb,
          agc: source.rtlAgc,
          ds: source.rtlDirectSampling,
          sampleRate,
          medianFloorDb: rawMedianFloor,
          levelsTenths,
          source: 'sweep',
        };
        updateBaseline(savedBase);
        setSubtractBaseline(true);
        setProgress(1);
        setStatus(
          `Слепок сохранён (${(f0 / 1e6).toFixed(2)}–${(f1 / 1e6).toFixed(2)} МГц, шум ${rawMedianFloor.toFixed(1)} дБ). Подключите антенну и нажмите «Сканировать эфир».`
        );
        onLogEvent?.(
          `Слепок без антенны (${(f0 / 1e6).toFixed(2)}–${(f1 / 1e6).toFixed(2)} MHz)`,
          [
            `Gain: ${savedBase.agc ? 'AGC' : `${savedBase.gainDb.toFixed(1)} dB`} | SR: ${(sampleRate / 1e6).toFixed(4)} MHz | Шум: ${rawMedianFloor.toFixed(1)} dB | Обход центра: ${dcSkipHz > 0 ? `±${Math.round(dcSkipHz / 1000)} kHz` : 'off'}`,
          ]
        );
        return;
      }

      // Apply no-antenna baseline spur subtraction if enabled
      const cleanLevel = new Float32Array(level);
      const nextDeltas: Record<number, number> = {};
      const activeBaseline = subtractBaseline && baseline ? baseline : null;
      const driftWindowHz = Math.max(6_000, effectiveCellHz * 5);

      if (activeBaseline) {
        for (let k = 0; k < nCells; k++) {
          if (level[k] <= -500) continue;
          const fa = f0 + (k + 0.5) * effectiveCellHz;
          const bVal = sampleBaselineMaxNear(activeBaseline, fa, driftWindowHz);
          if (bVal !== null) {
            const spurExcess = Math.max(0, bVal - activeBaseline.medianFloorDb);
            if (spurExcess > 0) {
              cleanLevel[k] = Math.max(rawMedianFloor - 2, level[k] - spurExcess);
            }
          }
        }
        // Update mini plot with cleaned spectrum
        const buckets = 200;
        const p: number[] = [];
        for (let b = 0; b < buckets; b++) {
          const i0 = Math.floor((nCells * b) / buckets);
          const i1 = Math.max(i0 + 1, Math.floor((nCells * (b + 1)) / buckets));
          let m = -140;
          for (let q = i0; q < i1 && q < nCells; q++) {
            if (cleanLevel[q] > -500 && cleanLevel[q] > m) m = cleanLevel[q];
          }
          p.push(m);
        }
        setPlotData(p);
      }

      const rawCandidates = findPeaksInSpectrum(
        cleanLevel,
        f0,
        effectiveCellHz,
        Math.max(settings.topN * 2, 60),
        settings.minSepHz,
        settings.minSnrDb
      );

      const candidatePeaks = activeBaseline
        ? rawCandidates.filter((pk) => {
            const kCenter = Math.max(0, Math.min(nCells - 1, Math.round((pk.freq - f0) / effectiveCellHz - 0.5)));
            const rawAtPeak = level[kCenter] > -500 ? level[kCenter] : pk.level;
            const bVal = sampleBaselineMaxNear(activeBaseline, pk.freq, driftWindowHz);
            if (bVal === null) return true;
            const deltaOverBase = rawAtPeak - bVal;
            const isKnownSpur = bVal > activeBaseline.medianFloorDb + 8;
            const minReqDelta = isKnownSpur ? 10 : Math.max(9, settings.minSnrDb);
            if (deltaOverBase < minReqDelta) return false;
            nextDeltas[Math.round(pk.freq)] = deltaOverBase;
            return true;
          })
        : rawCandidates;

      // Stage 2: Automatic "wobble" verification ("шевеление туда-сюда") in the clean 3/4 passband zone
      let allPeaks: Peak[] = candidatePeaks;
      let wobbleRejected = 0;
      const runWobble = settings.wobbleVerify ?? true;

      if (runWobble && candidatePeaks.length > 0 && !stopRef.current) {
        const toVerify = candidatePeaks.slice(0, Math.max(settings.topN + 8, 20));
        const verified: Peak[] = [];
        const wobbleFft = 4096;
        const wobbleSimBuf = new Float32Array(wobbleFft);
        const maxDriftHz = Math.max(4_500, effectiveCellHz * 2.5);
        const minWobbleSnr = Math.max(4.0, settings.minSnrDb * 0.72);

        for (let vi = 0; vi < toVerify.length && !stopRef.current; vi++) {
          const pk = toVerify[vi];
          const oldKey = Math.round(pk.freq);
          setStatus(
            `${useLiveHw ? '[USB] ' : '[Demo] '}Проверка шевелением ${vi + 1}/${toVerify.length}: ${(pk.freq / 1e6).toFixed(4)} MHz...`
          );
          setProgress(Math.min(0.99, 0.9 + 0.09 * ((vi + 1) / toVerify.length)));

          // Place candidate cleanly inside the 3/4 right-side sweet spot (+19% and +32% SR) if >= 65 kHz,
          // otherwise shift upward (+18% and +31% SR) so both centers stay clear of 0 Hz and DC notch.
          const canRightZone = pk.freq - sampleRate * 0.32 >= 65_000;
          const wobbleCenters = canRightZone
            ? [pk.freq - sampleRate * 0.19, pk.freq - sampleRate * 0.32]
            : [pk.freq + sampleRate * 0.18, pk.freq + sampleRate * 0.31];

          const dsForCand =
            settings.autoSwitchDS && settings.dongle === 1
              ? pk.freq < LOW_BAND_LIMIT
                ? settings.dsBranch
                : 0
              : source.rtlDirectSampling;

          const measList: Array<{ peakFreq: number; peakLevel: number; snr: number }> = [];
          let aborted = false;

          for (const wc of wobbleCenters) {
            if (stopRef.current) {
              aborted = true;
              break;
            }
            let wBuf: Float32Array;
            if (useLiveHw && onCaptureHardwareSpectrum) {
              const hw = await onCaptureHardwareSpectrum(wc, wobbleFft, Math.max(50, settings.settleMs), {
                directSampling: settings.autoSwitchDS ? dsForCand : undefined,
                avgFrames: 6,
              });
              if (!hw) {
                aborted = true;
                break;
              }
              wBuf = hw;
            } else {
              await sleep(Math.min(70, Math.max(20, Math.round(settings.settleMs * 0.1))));
              const simSource: SourceSettings = {
                ...source,
                rtlDirectSampling: dsForCand,
              };
              synthesizeSpectrumLine(wobbleSimBuf, wc, sampleRate, performance.now() / 1000, simSource, 'Nuttall');
              wBuf = wobbleSimBuf;
            }
            measList.push(measurePeakAroundTarget(wBuf, wc, sampleRate, pk.freq, 12_000));
          }

          if (aborted || measList.length < 2) {
            if (stopRef.current) break;
            continue;
          }

          const [mA, mB] = measList;
          const stationary =
            Math.abs(mA.peakFreq - pk.freq) <= maxDriftHz &&
            Math.abs(mB.peakFreq - pk.freq) <= maxDriftHz &&
            Math.abs(mA.peakFreq - mB.peakFreq) <= maxDriftHz;
          const consistentSnr =
            Math.min(mA.snr, mB.snr) >= minWobbleSnr &&
            Math.abs(mA.peakLevel - mB.peakLevel) <= 12;

          if (stationary && consistentSnr) {
            const refinedFreq = 0.5 * (mA.peakFreq + mB.peakFreq);
            const refinedLevel = 0.5 * (mA.peakLevel + mB.peakLevel);
            const refinedSnr = Math.min(mA.snr, mB.snr);
            const newKey = Math.round(refinedFreq);
            if (nextDeltas[oldKey] !== undefined) {
              const d = nextDeltas[oldKey];
              delete nextDeltas[oldKey];
              nextDeltas[newKey] = d;
            }
            verified.push({
              freq: refinedFreq,
              level: refinedLevel,
              snr: refinedSnr,
            });
          } else {
            wobbleRejected++;
            delete nextDeltas[oldKey];
          }
        }

        if (!stopRef.current) {
          allPeaks = verified;
        }
      }

      if (stopRef.current) {
        setStatus('Остановлено.');
        return;
      }

      const shown = allPeaks.slice(0, settings.topN);
      setLastNoiseFloorDb(rawMedianFloor);
      setBaseDeltas(nextDeltas);
      setResults(shown);

      if (settings.recordHistory && allPeaks.length > 0) {
        onAddRun({
          t: Math.floor(Date.now() / 1000),
          f0,
          f1,
          ds: source.rtlDirectSampling,
          gain: source.rtlAgc ? -1 : source.rtlGainDb,
          peaks: allPeaks,
        });
      }

      setProgress(1);
      const wobbleNote = wobbleRejected > 0 ? ` · отсеяно шевелением: ${wobbleRejected}` : '';
      const finalMsg = `${useLiveHw ? '[USB] ' : '[Demo] '}Готово: найдено ${shown.length} реальн. сигналов (${(f0 / 1e6).toFixed(3)}–${(f1 / 1e6).toFixed(3)} MHz)${activeBaseline ? ' · с вычитанием слепка' : ''}${wobbleNote}.`;
      setStatus(finalMsg);
      onLogEvent?.(
        `Скан эфира (${(f0 / 1e6).toFixed(3)}–${(f1 / 1e6).toFixed(3)} MHz)`,
        [
          `Gain: ${source.rtlAgc ? 'AGC' : `${source.rtlGainDb.toFixed(1)} dB`} | Шум: ${rawMedianFloor.toFixed(1)} dB | Min SNR: ${settings.minSnrDb} dB | 2+центра: ${settings.verify ? 'on' : 'off'} | Шевеление: ${runWobble ? `on (отсеяно ${wobbleRejected})` : 'off'} | Слепок: ${activeBaseline ? 'on' : 'off'}`,
          ...(shown.length === 0
            ? ['  (реальных сигналов не найдено)']
            : shown.map((r, i) => {
                const bd = nextDeltas[Math.round(r.freq)];
                return `  #${i + 1} ${(r.freq / 1e6).toFixed(4)} MHz : ${r.level.toFixed(1)} dB (SNR +${r.snr.toFixed(1)}${bd !== undefined ? `, +Слеп +${bd.toFixed(1)} dB` : ''})`;
              })),
        ]
      );
    } finally {
      onSweepStateChange?.(false);
      setRunning(false);
    }
  };

  // Last sweep with comparison against previous history run
  const lastRows = useMemo(() => {
    const prevRun = history.length >= 2 ? history[history.length - 2] : null;
    const tol = Math.max(settings.minSepHz, cellHz * 4) * 0.5;
    const rows = results.map((p, idx) => {
      let delta = 0;
      let statusCode: 0 | 1 | 3 = 3;
      if (prevRun) {
        const m = prevRun.peaks.find((q) => Math.abs(q.freq - p.freq) <= tol);
        if (m) {
          delta = p.level - m.level;
          statusCode = 0;
        } else if (p.freq >= prevRun.f0 && p.freq <= prevRun.f1) {
          statusCode = 1;
        }
      }
      return { rank: idx + 1, ...p, delta, status: statusCode };
    });

    rows.sort((a, b) => {
      const mul = sortAsc ? 1 : -1;
      if (sortCol === 'rank') return (a.rank - b.rank) * mul;
      if (sortCol === 'freq') return (a.freq - b.freq) * mul;
      if (sortCol === 'level') return (a.level - b.level) * mul;
      if (sortCol === 'snr') return (a.snr - b.snr) * mul;
      const da = baseDeltas[Math.round(a.freq)] ?? a.delta;
      const db = baseDeltas[Math.round(b.freq)] ?? b.delta;
      return (da - db) * mul;
    });
    return rows;
  }, [results, history, settings.minSepHz, cellHz, sortCol, sortAsc, baseDeltas]);

  const stableRows = useMemo(() => {
    const tol = Math.max(settings.minSepHz, cellHz * 4);
    return computeStable(
      history,
      Math.floor(Date.now() / 1000),
      settings.stableDays,
      tol,
      settings.stableMinPresence / 100,
      settings.stableRankBySnr,
      settings.topN,
      settings.startFreq,
      settings.stopFreq
    );
  }, [history, settings]);

  const compareData = useMemo(() => {
    if (history.length < 2) return null;
    const newer = history[history.length - 1];
    const olderIdx = Math.max(0, history.length - 1 - cmpBack);
    const older = history[olderIdx];
    const tol = Math.max(settings.minSepHz, cellHz * 4);
    return compareRuns(newer, older, tol, settings.topN);
  }, [history, cmpBack, settings.minSepHz, cellHz, settings.topN]);

  const toggleSort = (col: typeof sortCol) => {
    if (sortCol === col) setSortAsc(!sortAsc);
    else {
      setSortCol(col);
      setSortAsc(col === 'rank' || col === 'freq');
    }
  };

  const handleRowTune = (freqHz: number, levelDb: number) => {
    onTuneFreq(freqHz);
    setSnapMsg(`Tuned VFO to ${(freqHz / 1e6).toFixed(4)} MHz (${levelDb.toFixed(1)} dB)`);
  };

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between px-2 py-1 rounded bg-black/25 border border-[var(--sdr-border)] text-[10px]">
        <span className="text-[var(--sdr-text-disabled)]">Источник скана:</span>
        <span className={isHardwareConnected ? 'text-emerald-400 font-semibold' : 'text-amber-300'}>
          {isHardwareConnected ? '● Реальный RTL-SDR' : '○ Demo (имитация RF)'}
        </span>
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        <div>
          <label className="text-[10px] text-[var(--sdr-text-disabled)]">Start (MHz)</label>
          <input
            type="number"
            step={0.5}
            disabled={running}
            value={Number((settings.startFreq / 1e6).toFixed(4))}
            onChange={(e) => {
              const v = Number(e.target.value);
              if (Number.isFinite(v)) onChangeSettings({ ...settings, startFreq: Math.max(0, v * 1e6) });
            }}
            className="w-full bg-[var(--sdr-frame-bg)] border border-[var(--sdr-border)] rounded px-1.5 py-0.5 text-xs font-mono"
          />
        </div>
        <div>
          <label className="text-[10px] text-[var(--sdr-text-disabled)]">Stop (MHz)</label>
          <input
            type="number"
            step={0.5}
            disabled={running}
            value={Number((settings.stopFreq / 1e6).toFixed(4))}
            onChange={(e) => {
              const v = Number(e.target.value);
              if (Number.isFinite(v)) onChangeSettings({ ...settings, stopFreq: Math.max(0, v * 1e6) });
            }}
            className="w-full bg-[var(--sdr-frame-bg)] border border-[var(--sdr-border)] rounded px-1.5 py-0.5 text-xs font-mono"
          />
        </div>
      </div>

      <div className="grid grid-cols-3 gap-1.5">
        <div>
          <label className="text-[10px] text-[var(--sdr-text-disabled)]">Res</label>
          <select
            disabled={running}
            value={settings.resId}
            onChange={(e) => onChangeSettings({ ...settings, resId: Number(e.target.value) })}
            className="w-full bg-[var(--sdr-frame-bg)] border border-[var(--sdr-border)] rounded px-1 py-0.5 text-[11px]"
          >
            <option value={0}>250 Hz</option>
            <option value={1}>500 Hz</option>
            <option value={2}>1 kHz</option>
            <option value={3}>2.5 kHz</option>
            <option value={4}>5 kHz</option>
          </select>
        </div>
        <div>
          <label className="text-[10px] text-[var(--sdr-text-disabled)]">Top N</label>
          <input
            type="number"
            min={1}
            max={50}
            disabled={running}
            value={settings.topN}
            onChange={(e) => {
              const v = Number(e.target.value);
              if (Number.isFinite(v)) {
                onChangeSettings({ ...settings, topN: Math.max(1, Math.min(50, Math.round(v))) });
              }
            }}
            className="w-full bg-[var(--sdr-frame-bg)] border border-[var(--sdr-border)] rounded px-1.5 py-0.5 text-xs font-mono"
          />
        </div>
        <div>
          <label className="text-[10px] text-[var(--sdr-text-disabled)]">Min SNR</label>
          <input
            type="number"
            min={0}
            max={30}
            disabled={running}
            value={settings.minSnrDb}
            onChange={(e) => {
              const v = Number(e.target.value);
              if (Number.isFinite(v)) {
                onChangeSettings({ ...settings, minSnrDb: Math.max(0, Math.min(30, v)) });
              }
            }}
            className="w-full bg-[var(--sdr-frame-bg)] border border-[var(--sdr-border)] rounded px-1.5 py-0.5 text-xs font-mono"
          />
        </div>
      </div>

      <div className="p-1.5 rounded bg-black/20 border border-[var(--sdr-border)]/70 space-y-1 text-[11px]">
        <div className="text-[10px] font-semibold text-[var(--sdr-text-disabled)]">Этапы проверки:</div>
        <label
          className="flex items-center gap-1.5 cursor-pointer"
          title="Этап 1: сканирует каждую частоту с 2–3 сдвинутых центров настройки, подавляя зеркала при проходе"
        >
          <input
            type="checkbox"
            disabled={running}
            checked={settings.verify}
            onChange={(e) => onChangeSettings({ ...settings, verify: e.target.checked })}
          />
          <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          <span>1. Скан 2+ центра (от зеркал)</span>
        </label>
        <label
          className="flex items-center gap-1.5 cursor-pointer"
          title="Этап 2: после составления списка автоматически сдвигает каждую частоту в 2 точки правой 3/4 зоны и отсеивает сдвинувшиеся копии/спуры"
        >
          <input
            type="checkbox"
            disabled={running}
            checked={settings.wobbleVerify ?? true}
            onChange={(e) => onChangeSettings({ ...settings, wobbleVerify: e.target.checked })}
          />
          <span>2. Авто-шевеление списка (3/4 полосы)</span>
        </label>
        <label
          className={`flex items-center gap-1.5 ${baseline ? 'cursor-pointer' : 'opacity-50 cursor-not-allowed'}`}
          title={
            baseline
              ? 'Вычитать сохранённый слепок внутренних помех ноутбука/USB при сканировании'
              : 'Сначала снимите слепок без антенны ниже'
          }
        >
          <input
            type="checkbox"
            disabled={running || !baseline}
            checked={Boolean(baseline && subtractBaseline)}
            onChange={(e) => setSubtractBaseline(e.target.checked)}
          />
          <span>3. Вычитать слепок (без антенны)</span>
        </label>
        <div className="flex items-center justify-between gap-2 pt-0.5 border-t border-white/5">
          <label className="flex items-center gap-1 cursor-pointer">
            <input
              type="checkbox"
              disabled={running}
              checked={settings.skipDC}
              onChange={(e) => onChangeSettings({ ...settings, skipDC: e.target.checked })}
            />
            <span>Обходить центр (DC)</span>
          </label>
          <label className="flex items-center gap-1 cursor-pointer">
            <input
              type="checkbox"
              disabled={running}
              checked={settings.recordHistory}
              onChange={(e) => onChangeSettings({ ...settings, recordHistory: e.target.checked })}
            />
            <span>В историю</span>
          </label>
        </div>
      </div>

      {/* Baseline calibration (no antenna) */}
      <div className="p-1.5 rounded bg-black/25 border border-[var(--sdr-border)] space-y-1.5 text-[10px]">
        <div className="flex items-center justify-between gap-1">
          <span className="font-semibold text-[var(--sdr-text)] flex items-center gap-1">
            <Radio className="w-3 h-3 text-sky-400" />
            Калибровка шума (без антенны)
          </span>
          {baseline && (
            <button
              type="button"
              onClick={() => {
                updateBaseline(null);
                setSubtractBaseline(false);
              }}
              title="Удалить сохранённый слепок без антенны"
              className="text-red-400 hover:underline"
            >
              Удалить
            </button>
          )}
        </div>

        {baseline ? (
          <div className="text-[var(--sdr-text-disabled)] leading-tight space-y-0.5">
            <div>
              Слепок сканера: {(baseline.f0 / 1e6).toFixed(2)}–{(baseline.f1 / 1e6).toFixed(2)} МГц ·{' '}
              {baseline.agc ? 'AGC' : `${baseline.gainDb.toFixed(0)} дБ`} · шум{' '}
              {baseline.medianFloorDb.toFixed(0)} дБ (
              {new Date(baseline.t).toLocaleString('ru-RU', {
                day: '2-digit',
                month: '2-digit',
                hour: '2-digit',
                minute: '2-digit',
              })}
              )
            </div>
            {(baseline.agc !== source.rtlAgc ||
              source.rtlAgc ||
              Math.abs(baseline.gainDb - source.rtlGainDb) > 1.5 ||
              baseline.ds !== source.rtlDirectSampling ||
              (baseline.sampleRate > 0 && Math.abs(baseline.sampleRate - sampleRate) > 1000) ||
              settings.startFreq < baseline.f0 - 1000 ||
              settings.stopFreq > baseline.f1 + 1000) && (
              <div className="text-amber-300">
                ⚠ Gain/AGC/DS, SR или диапазон отличаются от слепка — снимите слепок заново при тех же настройках.
              </div>
            )}
          </div>
        ) : (
          <div className="text-[var(--sdr-text-disabled)] leading-tight">
            Отключите антенну и снимите слепок внутренних помех ноутбука/USB, затем подключите антенну обратно.
          </div>
        )}

        <div className="flex items-center justify-between gap-1.5">
          <button
            type="button"
            disabled={running}
            onClick={() => void runSweep('baseline')}
            title="Просканировать диапазон с отключённой антенной и запомнить карту внутренних помех (отдельно от «Фона» графика)"
            className="flex-1 py-1 px-1.5 rounded bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] border border-[var(--sdr-border)] disabled:opacity-40 font-medium text-[var(--sdr-text)]"
          >
            Снять слепок (без антенны)
          </button>
          {baseline && (
            <label
              className="flex items-center gap-1 cursor-pointer whitespace-nowrap text-[11px]"
              title="Вычитать слепок только при запуске «Сканировать эфир». Для живого графика используется отдельная кнопка «−Фон» сверху."
            >
              <input
                type="checkbox"
                checked={subtractBaseline}
                onChange={(e) => setSubtractBaseline(e.target.checked)}
              />
              <span>В скане</span>
            </label>
          )}
        </div>
      </div>

      {/* Presets + Gain Search */}
      <div className="flex items-center gap-1">
        <select
          value={selectedPreset}
          onChange={(e) => {
            const k = e.target.value;
            setSelectedPreset(k);
            if (k && presets[k]) {
              onChangeSettings(presets[k]);
              setPresetName(k);
            }
          }}
          className="flex-1 bg-[var(--sdr-frame-bg)] border border-[var(--sdr-border)] rounded px-1.5 py-0.5 text-[11px]"
        >
          <option value="">Load preset...</option>
          {Object.keys(presets).map((k) => (
            <option key={k} value={k}>
              {k}
            </option>
          ))}
        </select>
        <input
          value={presetName}
          onChange={(e) => setPresetName(e.target.value)}
          placeholder="Preset name"
          className="w-24 bg-[var(--sdr-frame-bg)] border border-[var(--sdr-border)] rounded px-1.5 py-0.5 text-[11px]"
        />
        <button
          type="button"
          title="Save Preset"
          onClick={() => {
            const raw = presetName.trim() || `Preset ${Object.keys(presets).length + 1}`;
            if (raw === '__proto__' || raw === 'constructor' || raw === 'prototype') return;
            onSavePreset(raw, settings);
            setSelectedPreset(raw);
          }}
          className="p-1 rounded bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] border border-[var(--sdr-border)]"
        >
          <Save className="w-3 h-3" />
        </button>
        {selectedPreset && (
          <button
            type="button"
            title="Delete Preset"
            onClick={() => {
              onDeletePreset(selectedPreset);
              setSelectedPreset('');
            }}
            className="p-1 rounded bg-[var(--sdr-button)] hover:bg-red-900/50 border border-[var(--sdr-border)]"
          >
            <Trash2 className="w-3 h-3" />
          </button>
        )}
      </div>

      {/* Start / Stop + Find Best Gain */}
      <div className="flex gap-1.5">
        {!running ? (
          <button
            type="button"
            onClick={() => void runSweep('scan')}
            className="flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded font-semibold bg-[var(--sdr-tab-active)] hover:opacity-90 text-white"
          >
            <Play className="w-3.5 h-3.5" />
            <span>Сканировать эфир</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => {
              stopRef.current = true;
            }}
            className="flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded font-semibold bg-red-600 hover:bg-red-500 text-white"
          >
            <Square className="w-3.5 h-3.5" />
            <span>Стоп</span>
          </button>
        )}
        <button
          type="button"
          disabled={running}
          onClick={runGainSearch}
          title="Подобрать оптимальный Gain без перегрузки"
          className="px-2 py-1.5 rounded bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] border border-[var(--sdr-border)] disabled:opacity-40 flex items-center gap-1"
        >
          <Sparkles className="w-3.5 h-3.5 text-amber-400" />
          <span>Best Gain</span>
        </button>
      </div>

      {running && (
        <div className="w-full h-1.5 bg-black/40 rounded overflow-hidden">
          <div className="h-full bg-[var(--sdr-slider)] transition-all" style={{ width: `${Math.round(progress * 100)}%` }} />
        </div>
      )}

      <div className="text-[11px] text-[var(--sdr-text-disabled)] leading-tight">{status}</div>
      {gainMsg && <div className="text-[11px] text-amber-300 leading-tight">{gainMsg}</div>}
      {gainLog.length > 0 && (
        <details className="text-[10px] font-mono text-[var(--sdr-text-disabled)]">
          <summary className="cursor-pointer">Gain measurements ({gainLog.length})</summary>
          <div className="mt-1 max-h-24 overflow-y-auto bg-black/30 p-1 rounded">
            {gainLog.map((l, i) => (
              <div key={i}>{l}</div>
            ))}
          </div>
        </details>
      )}

      {plotData.length > 0 && (
        <canvas ref={miniCanvasRef} width={260} height={46} className="w-full h-11 rounded border border-[var(--sdr-border)]" />
      )}

      {/* Results Tabs + Copy Report */}
      <div className="flex items-center border-b border-[var(--sdr-border)] text-[11px]">
        {(['last', 'stable', 'compare'] as const).map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setActiveTab(t)}
            className={`flex-1 py-1 font-medium capitalize border-b-2 transition-colors ${
              activeTab === t
                ? 'border-[var(--sdr-slider)] text-[var(--sdr-text)]'
                : 'border-transparent text-[var(--sdr-text-disabled)] hover:text-[var(--sdr-text)]'
            }`}
          >
            {t === 'last' ? `Last (${results.length})` : t === 'stable' ? `Stable (${stableRows.length})` : 'Compare'}
          </button>
        ))}
        <button
          type="button"
          onClick={() => {
            const baseInfo =
              subtractBaseline && baseline
                ? `on (${(baseline.f0 / 1e6).toFixed(2)}–${(baseline.f1 / 1e6).toFixed(2)} MHz, шум ${baseline.medianFloorDb.toFixed(1)} dB)`
                : 'off';
            const nowDt = new Date().toLocaleString('ru-RU', {
              day: '2-digit',
              month: '2-digit',
              year: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit',
            });
            const lines = [
              `=== Top Signals (${(settings.startFreq / 1e6).toFixed(3)}–${(settings.stopFreq / 1e6).toFixed(3)} MHz) · ${nowDt} ===`,
              `Gain: ${source.rtlAgc ? 'AGC' : `${source.rtlGainDb.toFixed(1)} dB`} | Min SNR: ${settings.minSnrDb} dB | Шум скана: ${lastNoiseFloorDb !== null ? `${lastNoiseFloorDb.toFixed(1)} dB` : '—'} | 2+центра: ${settings.verify ? 'on' : 'off'} | Шевеление: ${(settings.wobbleVerify ?? true) ? 'on' : 'off'} | Слепок: ${baseInfo}`,
              `Статус: ${status}`,
              ...results.map((r, i) => {
                const bd = baseDeltas[Math.round(r.freq)];
                return `  #${i + 1} ${(r.freq / 1e6).toFixed(4)} MHz : ${r.level.toFixed(1)} dB (SNR +${r.snr.toFixed(1)}${bd !== undefined ? `, +Слеп ${bd >= 0 ? '+' : ''}${bd.toFixed(1)} dB` : ''})`;
              }),
            ];
            void navigator.clipboard
              .writeText(lines.join('\n'))
              .then(() => {
                setCopiedReport(true);
                window.setTimeout(() => setCopiedReport(false), 1600);
              })
              .catch(() => {
                // Ignore if clipboard access is blocked
              });
          }}
          title="Скопировать отчёт сканирования в буфер обмена"
          className="px-1.5 py-1 text-[10px] text-[var(--sdr-text-disabled)] hover:text-white flex items-center gap-0.5"
        >
          {copiedReport ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
        </button>
        {(results.length > 0 || plotData.length > 0) && (
          <button
            type="button"
            onClick={() => {
              setResults([]);
              setPlotData([]);
              setBaseDeltas({});
              setLastNoiseFloorDb(null);
              setSnapMsg('');
              setStatus('Список и график очищены.');
            }}
            title="Очистить текущую таблицу результатов и мини-график"
            className="px-1.5 py-1 text-[10px] text-[var(--sdr-text-disabled)] hover:text-red-300 flex items-center gap-0.5"
          >
            <Trash2 className="w-3 h-3" />
          </button>
        )}
      </div>

      {activeTab === 'last' && (
        <div className="max-h-52 overflow-y-auto border border-[var(--sdr-border)] rounded bg-black/20">
          <table className="w-full text-[11px] font-mono">
            <thead className="bg-[var(--sdr-table-header)] sticky top-0 text-left">
              <tr>
                <th className="px-1.5 py-1 cursor-pointer" onClick={() => toggleSort('rank')}>#</th>
                <th className="px-1.5 py-1 cursor-pointer" onClick={() => toggleSort('freq')}>Freq</th>
                <th className="px-1.5 py-1 cursor-pointer" onClick={() => toggleSort('level')}>Lvl</th>
                <th className="px-1.5 py-1 cursor-pointer" onClick={() => toggleSort('snr')}>SNR</th>
                <th
                  className="px-1.5 py-1 cursor-pointer"
                  onClick={() => toggleSort('delta')}
                  title={
                    Object.keys(baseDeltas).length > 0
                      ? 'Превышение над слепком без антенны (+дБ)'
                      : 'Изменение относительно прошлого скана'
                  }
                >
                  {Object.keys(baseDeltas).length > 0 ? '+Слеп' : 'Chg'}
                </th>
              </tr>
            </thead>
            <tbody>
              {lastRows.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-2 py-3 text-center font-sans text-[var(--sdr-text-disabled)]">
                    Нажмите «Сканировать эфир» для списка топ-частот от мощных к слабым
                  </td>
                </tr>
              ) : (
                lastRows.map((r) => {
                  const baseDelta = baseDeltas[Math.round(r.freq)];
                  const hasBaseDelta = baseDelta !== undefined;
                  const chgColor = hasBaseDelta
                    ? baseDelta >= 8
                      ? 'text-emerald-400'
                      : 'text-sky-300'
                    : r.status === 1
                      ? 'text-yellow-300'
                      : r.delta >= 1
                        ? 'text-green-400'
                        : r.delta <= -1
                          ? 'text-red-400'
                          : 'text-sky-300';
                  return (
                    <tr
                      key={`${r.rank}-${r.freq}`}
                      onClick={() => handleRowTune(r.freq, r.level)}
                      className="cursor-pointer hover:bg-white/10 border-t border-white/5"
                    >
                      <td className="px-1.5 py-0.5">{r.rank}</td>
                      <td className="px-1.5 py-0.5">{(r.freq / 1e6).toFixed(4)}</td>
                      <td className="px-1.5 py-0.5">{r.level.toFixed(1)}</td>
                      <td className="px-1.5 py-0.5">{r.snr.toFixed(1)}</td>
                      <td className={`px-1.5 py-0.5 ${chgColor}`}>
                        {hasBaseDelta
                          ? `${baseDelta >= 0 ? '+' : ''}${baseDelta.toFixed(1)}`
                          : r.status === 3
                            ? '-'
                            : r.status === 1
                              ? 'new'
                              : `${r.delta >= 0 ? '+' : ''}${r.delta.toFixed(1)}`}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      )}

      {activeTab === 'stable' && (
        <div className="space-y-1.5">
          {stableRows.length === 0 ? (
            <div className="text-[11px] text-[var(--sdr-text-disabled)] p-2 bg-black/20 rounded">
              Need at least 2 saved sweeps covering this range ({history.length} in history).
            </div>
          ) : (
            <div className="max-h-48 overflow-y-auto border border-[var(--sdr-border)] rounded bg-black/20">
              <table className="w-full text-[11px] font-mono">
                <thead className="bg-[var(--sdr-table-header)] sticky top-0 text-left">
                  <tr>
                    <th className="px-1.5 py-1">#</th>
                    <th className="px-1.5 py-1">Freq</th>
                    <th className="px-1.5 py-1">Seen</th>
                    <th className="px-1.5 py-1">Med</th>
                    <th className="px-1.5 py-1">SNR</th>
                  </tr>
                </thead>
                <tbody>
                  {stableRows.map((s, idx) => (
                    <tr
                      key={s.freq}
                      onClick={() => handleRowTune(s.freq, s.medLevel)}
                      className="cursor-pointer hover:bg-white/10 border-t border-white/5"
                    >
                      <td className="px-1.5 py-0.5">{idx + 1}</td>
                      <td className="px-1.5 py-0.5">{(s.freq / 1e6).toFixed(4)}</td>
                      <td className="px-1.5 py-0.5">{s.present}/{s.covered}</td>
                      <td className="px-1.5 py-0.5">{s.medLevel.toFixed(1)}±{s.sdLevel.toFixed(1)}</td>
                      <td className="px-1.5 py-0.5">{s.medSnr.toFixed(1)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {activeTab === 'compare' && (
        <div className="space-y-1.5">
          {!compareData ? (
            <div className="text-[11px] text-[var(--sdr-text-disabled)] p-2 bg-black/20 rounded">
              Run at least 2 sweeps to compare latest vs baseline.
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between text-[11px]">
                <span>Baseline: {cmpBack} sweep(s) ago</span>
                <input
                  type="number"
                  min={1}
                  max={Math.max(1, history.length - 1)}
                  value={cmpBack}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v)) {
                      setCmpBack(Math.max(1, Math.min(Math.max(1, history.length - 1), Math.round(v))));
                    }
                  }}
                  className="w-12 bg-[var(--sdr-frame-bg)] border border-[var(--sdr-border)] rounded px-1 py-0.5 font-mono"
                />
              </div>
              <div className="text-[11px] text-[var(--sdr-text-disabled)]">
                Matched: {compareData.common} · Avg delta: {compareData.avgDelta >= 0 ? '+' : ''}
                {compareData.avgDelta.toFixed(1)} dB
              </div>
              <div className="max-h-44 overflow-y-auto border border-[var(--sdr-border)] rounded bg-black/20">
                <table className="w-full text-[11px] font-mono">
                  <thead className="bg-[var(--sdr-table-header)] sticky top-0 text-left">
                    <tr>
                      <th className="px-1.5 py-1">Freq</th>
                      <th className="px-1.5 py-1">Lvl</th>
                      <th className="px-1.5 py-1">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {compareData.rows.map((r, i) => (
                      <tr
                        key={`${r.freq}-${i}`}
                        onClick={() => handleRowTune(r.freq, r.level)}
                        className="cursor-pointer hover:bg-white/10 border-t border-white/5"
                      >
                        <td className="px-1.5 py-0.5">{(r.freq / 1e6).toFixed(4)}</td>
                        <td className="px-1.5 py-0.5">{r.level.toFixed(1)}</td>
                        <td
                          className={`px-1.5 py-0.5 ${
                            r.status === 1
                              ? 'text-yellow-300'
                              : r.status === 2
                                ? 'text-orange-400'
                                : r.delta >= 1
                                  ? 'text-green-400'
                                  : r.delta <= -1
                                    ? 'text-red-400'
                                    : 'text-sky-300'
                          }`}
                        >
                          {r.status === 1
                            ? 'new'
                            : r.status === 2
                              ? 'gone'
                              : r.status === 3
                                ? '-'
                                : `${r.delta >= 0 ? '+' : ''}${r.delta.toFixed(1)} dB`}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}

      {snapMsg && <div className="text-[11px] text-emerald-300">{snapMsg}</div>}

      <div className="flex items-center justify-between text-[11px] pt-1 border-t border-[var(--sdr-border)]/40">
        <span className="text-[var(--sdr-text-disabled)]">История: {history.length} сканов</span>
        {history.length > 0 && (
          <button
            type="button"
            onClick={() => {
              if (!confirmClear) setConfirmClear(true);
              else {
                onClearHistory();
                setConfirmClear(false);
              }
            }}
            className="text-red-400 hover:underline"
          >
            {confirmClear ? 'Точно очистить?' : 'Очистить историю'}
          </button>
        )}
      </div>
    </div>
  );
};
