import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Camera, Copy, Check, Trash2 } from 'lucide-react';
import { computeNoiseProfile, findPeaksInSpectrum, formatFreqCompact } from '../engine/dspEngine';
import type { BandBaseline, DiagnosticLogEvent, DisplaySettings, Peak, SourceSettings } from '../types/sdr';
import type { UsbRtlInfo } from '../engine/rtlsdrWebUsb';

export interface InfHoldPeakSummary {
  freq: number;
  offsetHz: number;
  maxLevelDb: number;
  maxNormSnr: number;
  currSnr: number;
}

export interface InfHoldSnapshot {
  frames: number;
  noiseMinDb: number;
  noiseMaxDb: number;
  lastNoiseDb: number;
  peaks: InfHoldPeakSummary[];
}

export interface DiagnosticFrame {
  timeStr: string;
  centerFreq: number;
  vfoFreq: number;
  viewOffset: number;
  viewBandwidth: number;
  noiseDb: number;
  peaks: Array<Peak & { offsetHz: number }>;
  cleanActive?: boolean;
  cleanNoiseDb?: number;
  cleanPeaks?: Array<Peak & { offsetHz: number }>;
  infSnap?: InfHoldSnapshot;
}

interface DiagnosticLogPanelProps {
  playing?: boolean;
  rawFFT: Float32Array;
  cleanFFT?: Float32Array;
  fftSerial: number;
  centerFreq: number;
  vfoFreq: number;
  viewOffset: number;
  viewBandwidth: number;
  sampleRate: number;
  fftMin: number;
  fftMax: number;
  source: SourceSettings;
  display: DisplaySettings;
  usbConnected: boolean;
  usbInfo: UsbRtlInfo | null;
  tcpConnected: boolean;
  autoGridDir: -1 | 0 | 1;
  autoGridSpeedKhz: number;
  autoGainLive?: boolean;
  baseline?: BandBaseline | null;
  graphSubtractBaseline?: boolean;
  showAccuracyZones?: boolean;
  holdResetSerial?: number;
  events?: DiagnosticLogEvent[];
  onClearEvents?: () => void;
}

function formatDateTimeRu(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

interface PeakClassification {
  tag: string;
  kind: 'real' | 'mirror' | 'spur' | 'dclo' | 'unknown';
  pivotHz?: number;
}

const MIN_LOG_PEAK_SNR = 15;
const MIN_CLASSIFY_SNR = 19;

function classifyPeakAcrossFrames(
  peak: Peak & { offsetHz: number },
  currentCenter: number,
  allFrames: DiagnosticFrame[],
  currentIndex: number
): PeakClassification {
  if (peak.snr < MIN_CLASSIFY_SNR) return { tag: '', kind: 'unknown' };

  const compareFrames = allFrames
    .map((fr, i) => ({ fr, i }))
    .filter(({ i }) => i !== currentIndex);
  if (compareFrames.length === 0) return { tag: '', kind: 'unknown' };

  let comparableCount = 0;
  let realCovered = 0;
  let realHits = 0;
  let mirrorCovered = 0;
  let mirrorHits = 0;
  let fixedOffsetHits = 0;
  let adjFixedOffsetHits = 0;
  let adjMirrorHits = 0;
  let mirrorPivotSum = 0;
  const spurSlopeCounts: Record<number, number> = {};
  const spurAdjCounts: Record<number, number> = {};

  for (const { fr: other, i: otherIdx } of compareFrames) {
    const dCenter = currentCenter - other.centerFreq;
    if (Math.abs(dCenter) < 12_000) continue;

    const strongPeaks = other.peaks.filter((p) => p.snr >= MIN_LOG_PEAK_SNR);
    comparableCount++;
    const isAdjacent = Math.abs(currentIndex - otherIdx) <= 2;

    const tolHz = Math.min(3_500, Math.max(1_500, other.viewBandwidth * 0.0035));
    const realTolHz = Math.min(9_500, Math.max(4_000, other.viewBandwidth * 0.009));
    const wideTolHz = Math.min(5_000, Math.max(2_000, other.viewBandwidth * 0.005));
    const otherHalfSpan = other.viewBandwidth * 0.4;
    const isInsideOther = (f: number) =>
      Math.abs(f - other.centerFreq) <= otherHalfSpan && Math.abs(f - other.centerFreq) >= 22_000;

    // 1. Real stationary RF peak (k = 0: frequency stays fixed across frames covering it)
    if (isInsideOther(peak.freq)) {
      realCovered++;
      if (strongPeaks.some((p) => Math.abs(p.freq - peak.freq) <= realTolHz)) {
        realHits++;
      }
    }

    // 2. Fixed offset from center (k = +1: IF / USB / upconverter spur riding at constant offset)
    const offsetMatch = strongPeaks.find((p) => Math.abs(p.offsetHz - peak.offsetHz) <= tolHz);
    if (offsetMatch) {
      fixedOffsetHits++;
      if (
        isAdjacent &&
        Math.abs(offsetMatch.offsetHz - peak.offsetHz) <= 2_200 &&
        Math.abs(offsetMatch.level - peak.level) <= 8
      ) {
        adjFixedOffsetHits++;
      }
    }

    // 3. Conjugate / tuner image mirror (k = +2: moves at +2 * dCenter on RF axis)
    const expectedMirrorFreq = peak.freq - 2 * dCenter;
    if (isInsideOther(expectedMirrorFreq)) {
      mirrorCovered++;
      const mirrorMatch = strongPeaks.find(
        (p) => Math.abs(peak.freq - (p.freq + 2 * dCenter)) <= wideTolHz
      );
      if (mirrorMatch) {
        mirrorHits++;
        mirrorPivotSum += (2 * currentCenter - peak.freq + (2 * other.centerFreq - mirrorMatch.freq)) * 0.5;
        if (isAdjacent && Math.abs(mirrorMatch.level - peak.level) <= 9) {
          adjMirrorHits++;
        }
      }
    }

    // 4. Higher-order LO / XTAL mixer spurs moving at slope k * dCenter
    for (const k of [-5, -4, -3, -2, -1, 3, 4, 5]) {
      const expectedSpurFreq = peak.freq - k * dCenter;
      if (!isInsideOther(expectedSpurFreq)) continue;
      const spurMatch = strongPeaks.find(
        (p) => Math.abs(peak.freq - (p.freq + k * dCenter)) <= wideTolHz
      );
      if (spurMatch) {
        spurSlopeCounts[k] = (spurSlopeCounts[k] ?? 0) + 1;
        if (isAdjacent && Math.abs(spurMatch.level - peak.level) <= 9) {
          spurAdjCounts[k] = (spurAdjCounts[k] ?? 0) + 1;
        }
      }
    }
  }

  if (comparableCount === 0) return { tag: '', kind: 'unknown' };

  // Strong multi-frame stationary confirmation (>= 3 covered frames and >= 50% hit rate) beats random moving coincidences
  if (realCovered >= 3 && realHits >= Math.max(3, Math.ceil(realCovered * 0.5))) {
    return { tag: ' [РЕАЛ]', kind: 'real' };
  }

  // Check fixed-IF / ×+1 spur if confirmed in >=2 frames or adjacent step with matching offset & level
  const minOffsetHits = comparableCount === 1 ? 1 : 2;
  if (fixedOffsetHits >= minOffsetHits || adjFixedOffsetHits >= 1) {
    return { tag: ' [ПЧ/LO ×+1]', kind: 'dclo' };
  }

  // Real RF fallback for narrow 1-2 frame coverage
  const reqRealHits = realCovered >= 2 ? 2 : 1;
  const realConfirmed = realCovered >= 1 && realHits >= reqRealHits && adjFixedOffsetHits === 0;

  let bestK = 0;
  let bestSpurHits = 0;
  for (const [kStr, cnt] of Object.entries(spurSlopeCounts)) {
    if (cnt > bestSpurHits) {
      bestSpurHits = cnt;
      bestK = Number(kStr);
    }
  }

  const minMovingHits = comparableCount === 1 ? 1 : 2;
  const mirrorConfirmed = mirrorHits >= minMovingHits || (adjMirrorHits >= 1 && mirrorCovered >= 1 && comparableCount <= 3);
  const spurConfirmed = bestSpurHits >= minMovingHits || ((spurAdjCounts[bestK] ?? 0) >= 1 && comparableCount <= 3);

  if (realConfirmed && realHits >= mirrorHits && realHits >= bestSpurHits) {
    return { tag: ' [РЕАЛ]', kind: 'real' };
  }
  if (mirrorConfirmed && mirrorHits >= bestSpurHits) {
    const pivot = mirrorPivotSum / mirrorHits;
    return {
      tag: ` [ЗЕРКАЛО/IMAGE, центр≈${formatFreqCompact(pivot)}]`,
      kind: 'mirror',
      pivotHz: pivot,
    };
  }
  if (spurConfirmed) {
    const label = bestK === -2 ? '3×LO / шаг ×-2' : `шаг ×${bestK > 0 ? `+${bestK}` : bestK}`;
    return { tag: ` [СПУР ${label}]`, kind: 'spur' };
  }

  return { tag: '', kind: 'unknown' };
}

export const DiagnosticLogPanel: React.FC<DiagnosticLogPanelProps> = ({
  playing = false,
  rawFFT,
  cleanFFT,
  fftSerial,
  centerFreq,
  vfoFreq,
  viewOffset,
  viewBandwidth,
  sampleRate,
  fftMin,
  fftMax,
  source,
  display,
  usbConnected,
  usbInfo,
  tcpConnected,
  autoGridDir,
  autoGridSpeedKhz,
  autoGainLive = false,
  baseline = null,
  graphSubtractBaseline = false,
  showAccuracyZones = false,
  holdResetSerial = 0,
  events = [],
  onClearEvents,
}) => {
  const [frames, setFrames] = useState<DiagnosticFrame[]>([]);
  const [autoOnShift, setAutoOnShift] = useState(true);
  const [analyzeSeries, setAnalyzeSeries] = useState(true);
  const [shiftStepKhz, setShiftStepKhz] = useState(40);
  const [copied, setCopied] = useState(false);
  const [infHoldReport, setInfHoldReport] = useState<InfHoldSnapshot | null>(null);
  const lastRecordedCenterRef = useRef<number | null>(null);
  const lastReportMsRef = useRef<number>(0);
  const infHoldRef = useRef<{
    rawBuf: Float32Array;
    normBuf: Float32Array;
    cf: number;
    sr: number;
    resetSerial: number;
    baseActive: boolean;
    lastSerial: number;
    frames: number;
    noiseMinDb: number;
    noiseMaxDb: number;
    lastNoiseDb: number;
  } | null>(null);

  const buildInfHoldSnapshot = (): InfHoldSnapshot | null => {
    const h = infHoldRef.current;
    if (!h || h.frames === 0 || h.rawBuf.length < 16 || sampleRate <= 0) return null;
    const f0 = centerFreq - sampleRate / 2;
    const cellHz = sampleRate / h.rawBuf.length;
    const visLo = centerFreq + viewOffset - viewBandwidth / 2;
    const visHi = centerFreq + viewOffset + viewBandwidth / 2;
    const minSepHz = Math.max(1500, viewBandwidth / 75);
    const thresh = Math.min(MIN_LOG_PEAK_SNR, display.peakThresholdDb ?? 12);
    const peaks = findPeaksInSpectrum(h.rawBuf, f0, cellHz, 14, minSepHz, thresh)
      .filter((p) => p.freq >= visLo && p.freq <= visHi)
      .slice(0, 8)
      .map((p) => {
        const k = Math.max(0, Math.min(h.normBuf.length - 1, Math.round((p.freq - f0) / cellHz)));
        return {
          freq: p.freq,
          offsetHz: p.freq - centerFreq,
          maxLevelDb: p.level,
          maxNormSnr: h.normBuf[k],
          currSnr: p.level - h.lastNoiseDb,
        };
      });
    return {
      frames: h.frames,
      noiseMinDb: h.noiseMinDb,
      noiseMaxDb: h.noiseMaxDb,
      lastNoiseDb: h.lastNoiseDb,
      peaks,
    };
  };

  useEffect(() => {
    if (!display.fftHoldInfinite) {
      infHoldRef.current = null;
      setInfHoldReport(null);
      return;
    }
    const baseActive = Boolean(graphSubtractBaseline && baseline && cleanFFT && cleanFFT.length === rawFFT.length);
    const activeFFT = baseActive && cleanFFT ? cleanFFT : rawFFT;
    if (!activeFFT || activeFFT.length < 16) return;

    const prev = infHoldRef.current;
    const needsInit =
      !prev ||
      prev.rawBuf.length !== activeFFT.length ||
      prev.sr !== sampleRate ||
      Math.abs(prev.cf - centerFreq) > 1 ||
      prev.resetSerial !== holdResetSerial ||
      prev.baseActive !== baseActive;

    if (!needsInit && prev && prev.lastSerial === fftSerial) {
      return;
    }

    const noiseArr = new Float32Array(activeFFT.length);
    const okNoise = computeNoiseProfile(activeFFT, noiseArr);
    let meanNoise = -100;
    if (okNoise) {
      let sum = 0;
      for (let i = 0; i < noiseArr.length; i++) sum += noiseArr[i];
      meanNoise = sum / noiseArr.length;
    }

    if (needsInit || !prev) {
      const normArr = new Float32Array(activeFFT.length);
      for (let i = 0; i < activeFFT.length; i++) {
        normArr[i] = okNoise && activeFFT[i] > -300 ? activeFFT[i] - noiseArr[i] : 0;
      }
      infHoldRef.current = {
        rawBuf: new Float32Array(activeFFT),
        normBuf: normArr,
        cf: centerFreq,
        sr: sampleRate,
        resetSerial: holdResetSerial,
        baseActive,
        lastSerial: fftSerial,
        frames: 1,
        noiseMinDb: meanNoise,
        noiseMaxDb: meanNoise,
        lastNoiseDb: meanNoise,
      };
      lastReportMsRef.current = performance.now();
      setInfHoldReport(buildInfHoldSnapshot());
    } else {
      for (let i = 0; i < prev.rawBuf.length; i++) {
        if (activeFFT[i] > prev.rawBuf[i]) prev.rawBuf[i] = activeFFT[i];
        if (okNoise && activeFFT[i] > -300) {
          const ex = activeFFT[i] - noiseArr[i];
          if (ex > prev.normBuf[i]) prev.normBuf[i] = ex;
        }
      }
      prev.lastSerial = fftSerial;
      prev.frames += 1;
      prev.lastNoiseDb = meanNoise;
      if (meanNoise < prev.noiseMinDb) prev.noiseMinDb = meanNoise;
      if (meanNoise > prev.noiseMaxDb) prev.noiseMaxDb = meanNoise;

      const now = performance.now();
      if (now - lastReportMsRef.current >= 900) {
        lastReportMsRef.current = now;
        setInfHoldReport(buildInfHoldSnapshot());
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    display.fftHoldInfinite,
    fftSerial,
    centerFreq,
    sampleRate,
    holdResetSerial,
    graphSubtractBaseline,
    baseline,
  ]);

  const extractFrameMetrics = (fft: Float32Array) => {
    const f0 = centerFreq - sampleRate / 2;
    const cellHz = sampleRate / fft.length;
    const visLo = centerFreq + viewOffset - viewBandwidth / 2;
    const visHi = centerFreq + viewOffset + viewBandwidth / 2;

    const minSepHz = Math.max(1500, viewBandwidth / 75);
    const allPeaks = findPeaksInSpectrum(fft, f0, cellHz, 16, minSepHz, MIN_LOG_PEAK_SNR);
    const visiblePeaks = allPeaks
      .filter((p) => p.freq >= visLo && p.freq <= visHi)
      .slice(0, 8)
      .map((p) => ({ ...p, offsetHz: p.freq - centerFreq }));

    const noiseArr = new Float32Array(fft.length);
    let noiseDb = -100;
    if (computeNoiseProfile(fft, noiseArr)) {
      let sum = 0;
      for (let i = 0; i < noiseArr.length; i++) sum += noiseArr[i];
      noiseDb = sum / noiseArr.length;
    }
    return { peaks: visiblePeaks, noiseDb };
  };

  const captureCurrentFrame = () => {
    if (!rawFFT || rawFFT.length < 16) return;
    const rawMetrics = extractFrameMetrics(rawFFT);
    const hasClean =
      Boolean(graphSubtractBaseline && baseline && cleanFFT && cleanFFT.length === rawFFT.length);
    const cleanMetrics = hasClean && cleanFFT ? extractFrameMetrics(cleanFFT) : null;

    const timeStr = formatDateTimeRu(new Date());
    const infSnap = display.fftHoldInfinite ? buildInfHoldSnapshot() ?? undefined : undefined;
    if (infSnap) setInfHoldReport(infSnap);

    const frame: DiagnosticFrame = {
      timeStr,
      centerFreq,
      vfoFreq,
      viewOffset,
      viewBandwidth,
      noiseDb: rawMetrics.noiseDb,
      peaks: rawMetrics.peaks,
      cleanActive: hasClean,
      cleanNoiseDb: cleanMetrics?.noiseDb,
      cleanPeaks: cleanMetrics?.peaks,
      infSnap,
    };

    lastRecordedCenterRef.current = centerFreq + viewOffset;
    setFrames((prev) => [...prev, frame].slice(-20));
  };

  useEffect(() => {
    if (!autoOnShift) {
      lastRecordedCenterRef.current = null;
      return;
    }
    if (!playing || fftSerial <= 0 || !rawFFT || rawFFT.length < 16) {
      return;
    }
    const pos = centerFreq + viewOffset;
    if (lastRecordedCenterRef.current === null) {
      captureCurrentFrame();
      return;
    }
    const thresholdHz = Math.max(5_000, shiftStepKhz * 1000);
    if (Math.abs(pos - lastRecordedCenterRef.current) >= thresholdHz) {
      captureCurrentFrame();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoOnShift, playing, centerFreq, viewOffset, fftSerial, shiftStepKhz]);

  const logText = useMemo(() => {
    const hwLabel = usbConnected
      ? `WebUSB (${usbInfo?.isBlogV4 ? 'Blog V4' : 'RTL-SDR'}, ${usbInfo?.tunerType ?? '?'})`
      : tcpConnected
        ? 'RTL-TCP'
        : source.sourceType;
    const dsNames = ['Disabled', 'I-branch', 'Q-branch'];
    const latestEventStamp = events.length > 0 ? events[events.length - 1].timeStr : null;
    const stamp = frames.length > 0 ? frames[frames.length - 1].timeStr : (latestEventStamp ?? formatDateTimeRu(new Date()));
    const baseRangeStr = baseline
      ? `${(baseline.f0 / 1e6).toFixed(2)}–${(baseline.f1 / 1e6).toFixed(2)} MHz (шум ${baseline.medianFloorDb.toFixed(1)} dB, Gain ${baseline.agc ? 'AGC' : `${baseline.gainDb.toFixed(1)} dB`})`
      : 'нет';
    const holdModeStr = display.fftHoldInfinite
      ? 'Фикс. ∞ (без затухания)'
      : display.fftHold
        ? `обычный (скорость ${display.fftHoldSpeed})`
        : 'выкл';
    const peakThreshStr = display.showPeakLabels
      ? (display.peakLevelLineEnabled ?? true)
        ? `${(display.peakLevelDb ?? -50).toFixed(1)} dB (${(display.peakLabelMaxHold ?? true) ? 'макс-индикатор' : 'живые'})`
        : `SNR≥${display.peakThresholdDb} (${(display.peakLabelMaxHold ?? true) ? 'макс-индикатор' : 'живые'})`
      : 'выкл';
    const headerLines = [
      `=== SDR++ Web v${__APP_VERSION__} Лог-снимок (${stamp}) ===`,
      `Источник: ${hwLabel} | SR: ${formatFreqCompact(sampleRate)} | DS: ${dsNames[source.rtlDirectSampling] ?? source.rtlDirectSampling}`,
      `Gain: ${source.rtlAgc ? 'AGC' : `${source.rtlGainDb.toFixed(1)} dB${autoGainLive ? ' (Авто)' : ''}`} | DC Block: ${source.dcBlocking ? 'on' : 'off'} | IQ Corr: ${source.iqImbalance ? 'on' : 'off'} | Bias-T: ${source.rtlBiasT ? 'on' : 'off'} | Offset: ${source.manualOffsetHz} Hz`,
      `Спектр: FFT ${display.fftSize} ${display.fftWindow} | Шкала Y: ${fftMin}..${fftMax} dB | Span: ${formatFreqCompact(viewBandwidth)} | Норм: ${display.normalizeSpectrum ? 'on' : 'off'} | Водопад: ${display.waterfallSpeed ?? 1}×`,
      `Автосдвиг: ${autoGridDir === 0 ? 'выкл' : `${autoGridDir > 0 ? '+' : '−'}${autoGridSpeedKhz} кГц/с`} | −Слепок на графике: ${baseline ? `${graphSubtractBaseline ? 'on' : 'off'} [${baseRangeStr}]` : 'нет'} | Зоны: ${showAccuracyZones ? 'on' : 'off'} | Hold: ${holdModeStr} | Порог пиков: ${peakThreshStr}`,
    ];

    const formatInfHoldSection = (snap: InfHoldSnapshot | null): string[] => {
      if (!snap) return [];
      const lines = [
        '=== Фикс. ∞ (без затухания) ===',
        `Удержано кадров: ${snap.frames} | Шум за период: ${snap.noiseMinDb.toFixed(1)}..${snap.noiseMaxDb.toFixed(1)} dB (сейчас ${snap.lastNoiseDb.toFixed(1)} dB)`,
      ];
      if (snap.peaks.length === 0) {
        lines.push(`  (удержанных пиков ≥ +${Math.min(MIN_LOG_PEAK_SNR, display.peakThresholdDb ?? 12)} dB SNR пока нет)`);
      } else {
        for (const p of snap.peaks) {
          const sign = p.offsetHz >= 0 ? '+' : '−';
          lines.push(
            `  • ${formatFreqCompact(p.freq, viewBandwidth)} (${sign}${formatFreqCompact(Math.abs(p.offsetHz), viewBandwidth)}) : макс ${p.maxLevelDb.toFixed(1)} dB (SNRтек +${Math.round(p.currSnr)}, макс.прев +${Math.round(p.maxNormSnr)})`
          );
        }
      }
      return lines;
    };

    const infBlock = display.fftHoldInfinite ? formatInfHoldSection(infHoldReport) : [];

    const eventLines =
      events.length > 0
        ? [
            '=== События сканера и слепка ===',
            ...events.flatMap((ev) => [`[${ev.timeStr}] ${ev.title}`, ...ev.lines.map((l) => `  ${l}`)]),
          ]
        : [];

    if (frames.length === 0) {
      const blocks = [headerLines.join('\n')];
      if (infBlock.length > 0) blocks.push(infBlock.join('\n'));
      if (eventLines.length > 0) {
        blocks.push(eventLines.join('\n'));
      } else if (infBlock.length === 0) {
        blocks.push('(Запустите приёмник Play и сдвигайте спектр — кадры запишутся автоматически, или нажмите «+ Кадр»)');
      }
      return blocks.join('\n\n');
    }

    const realClusterFreqs: number[] = [];
    const mirrorPivots: number[] = [];
    let spurHitsCount = 0;
    let fixedLoHitsCount = 0;

    const frameLines = frames.map((fr, idx) => {
      const noiseLabel =
        fr.cleanActive && fr.cleanNoiseDb !== undefined
          ? `Шум: ${fr.noiseDb.toFixed(1)} dB → после −Слепок: ${fr.cleanNoiseDb.toFixed(1)} dB`
          : `Шум: ${fr.noiseDb.toFixed(1)} dB`;
      const top = `[#${idx + 1}] ${fr.timeStr} | Центр: ${formatFreqCompact(fr.centerFreq, fr.viewBandwidth)} | VFO: ${formatFreqCompact(fr.vfoFreq, fr.viewBandwidth)} | ${noiseLabel}`;

      const formatPeakLine = (p: Peak & { offsetHz: number }, tag: string, indent = '  ') => {
        const sign = p.offsetHz >= 0 ? '+' : '−';
        return `${indent}• ${formatFreqCompact(p.freq, fr.viewBandwidth)} (${sign}${formatFreqCompact(Math.abs(p.offsetHz), fr.viewBandwidth)}) : ${p.level.toFixed(1)} dB (SNR +${Math.round(p.snr)})${tag}`;
      };

      const pLines = fr.peaks.map((p) => {
        const res = analyzeSeries
          ? classifyPeakAcrossFrames(p, fr.centerFreq, frames, idx)
          : { tag: '', kind: 'unknown' as const };
        if (res.kind === 'real') {
          if (!realClusterFreqs.some((rf) => Math.abs(rf - p.freq) < 6000)) {
            realClusterFreqs.push(p.freq);
          }
        } else if (res.kind === 'mirror' && res.pivotHz !== undefined) {
          if (!mirrorPivots.some((mp) => Math.abs(mp - res.pivotHz!) < 10000)) {
            mirrorPivots.push(res.pivotHz);
          }
        } else if (res.kind === 'spur') {
          spurHitsCount++;
        } else if (res.kind === 'dclo') {
          fixedLoHitsCount++;
        }
        return formatPeakLine(p, res.tag, fr.cleanActive ? '    ' : '  ');
      });

      const infFrameNote =
        fr.infSnap
          ? `\n  [Фикс. ∞ на кадре: ${fr.infSnap.frames} к., шум ${fr.infSnap.noiseMinDb.toFixed(1)}..${fr.infSnap.noiseMaxDb.toFixed(1)} dB${
              fr.infSnap.peaks.length > 0
                ? `, макс пик ${formatFreqCompact(fr.infSnap.peaks[0].freq, fr.viewBandwidth)} ${fr.infSnap.peaks[0].maxLevelDb.toFixed(1)} dB`
                : ''
            }]`
          : '';

      if (fr.cleanActive) {
        const cleanList = fr.cleanPeaks ?? [];
        const cleanSection =
          cleanList.length > 0
            ? cleanList.map((p) => formatPeakLine(p, '', '    ')).join('\n')
            : `    (чисто — пиков ≥ +${MIN_LOG_PEAK_SNR} dB SNR не осталось)`;
        const rawSection =
          pLines.length > 0
            ? pLines.join('\n')
            : `    (нет пиков ≥ +${MIN_LOG_PEAK_SNR} dB SNR)`;
        return `${top}\n  [После −Слепок (на графике)]:\n${cleanSection}\n  [До слепка (сырой вход)]:\n${rawSection}${infFrameNote}`;
      }

      if (fr.peaks.length === 0) {
        return `${top}\n  (нет пиков ≥ +${MIN_LOG_PEAK_SNR} dB SNR)${infFrameNote}`;
      }
      return `${top}\n${pLines.join('\n')}${infFrameNote}`;
    });

    const summaryLines: string[] = [];
    if (analyzeSeries && frames.length >= 2) {
      summaryLines.push('--- Итог по серии ---');
      if (realClusterFreqs.length > 0) {
        summaryLines.push(
          `Подтверждённые [РЕАЛ]: ${realClusterFreqs
            .slice(0, 6)
            .map((f) => formatFreqCompact(f, viewBandwidth))
            .join(', ')}`
        );
      } else {
        summaryLines.push('Подтверждённые [РЕАЛ]: нет (ни один пик не устоял при сдвигах)');
      }
      if (fixedLoHitsCount > 0) {
        summaryLines.push(`Синхронные с центром ПЧ/LO (шаг ×+1): ${fixedLoHitsCount}`);
      }
      if (mirrorPivots.length > 0) {
        summaryLines.push(
          `Зеркала (оси симметрии): ${mirrorPivots
            .slice(0, 4)
            .map((f) => formatFreqCompact(f, viewBandwidth))
            .join(', ')}`
        );
      }
      if (spurHitsCount > 0) {
        summaryLines.push(`Обнаружены гармоники/спуры LO (сдвиг ×N от центра): ${spurHitsCount}`);
      }
    }

    const evBlock =
      events.length > 0
        ? [
            '=== События сканера и слепка ===',
            ...events.flatMap((ev) => [`[${ev.timeStr}] ${ev.title}`, ...ev.lines.map((l) => `  ${l}`)]),
          ]
        : [];

    return `${headerLines.join('\n')}\n\n${frameLines.join('\n')}${
      infBlock.length > 0 ? `\n\n${infBlock.join('\n')}` : ''
    }${
      summaryLines.length > 0 ? `\n\n${summaryLines.join('\n')}` : ''
    }${evBlock.length > 0 ? `\n\n${evBlock.join('\n')}` : ''}`;
  }, [
    analyzeSeries,
    autoGainLive,
    autoGridDir,
    autoGridSpeedKhz,
    baseline,
    display.fftHold,
    display.fftHoldInfinite,
    display.fftHoldSpeed,
    display.fftSize,
    display.fftWindow,
    display.normalizeSpectrum,
    display.peakLabelMaxHold,
    display.peakLevelDb,
    display.peakLevelLineEnabled,
    display.peakThresholdDb,
    display.showPeakLabels,
    display.waterfallSpeed,
    events,
    fftMax,
    fftMin,
    frames,
    graphSubtractBaseline,
    infHoldReport,
    sampleRate,
    showAccuracyZones,
    source.dcBlocking,
    source.iqImbalance,
    source.manualOffsetHz,
    source.rtlAgc,
    source.rtlBiasT,
    source.rtlDirectSampling,
    source.rtlGainDb,
    source.sourceType,
    tcpConnected,
    usbConnected,
    usbInfo,
    viewBandwidth,
  ]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(logText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Fallback: ignore if clipboard blocked
    }
  };

  const isActivelyRecording = autoOnShift && playing;

  return (
    <div className="space-y-2 text-[11px]">
      {/* Live log recording indicator */}
      <div
        className={`flex items-center justify-between gap-2 px-2 py-1 rounded border text-[10px] ${
          isActivelyRecording
            ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-300'
            : autoOnShift
              ? 'bg-amber-950/35 border-amber-500/35 text-amber-300'
              : 'bg-black/25 border-[var(--sdr-border)] text-[var(--sdr-text-disabled)]'
        }`}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className={`w-2 h-2 rounded-full shrink-0 ${
              isActivelyRecording
                ? 'bg-red-500 animate-pulse'
                : autoOnShift
                  ? 'bg-amber-400'
                  : 'bg-neutral-500'
            }`}
          />
          <span className="truncate font-medium">
            {isActivelyRecording
              ? 'Идёт автозапись в лог'
              : autoOnShift
                ? 'Автозапись ждёт Play'
                : 'Автозапись выкл'}
          </span>
        </div>
        <span className="font-mono shrink-0">
          Кадров: {frames.length}
          {events.length > 0 ? ` · Соб: ${events.length}` : ''}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-1">
        <button
          type="button"
          onClick={captureCurrentFrame}
          title="Вручную добавить дополнительный кадр текущей частоты"
          className="flex-1 flex items-center justify-center gap-1 py-1 px-2 rounded bg-[var(--sdr-tab-active)] hover:brightness-110 text-white font-medium transition-all"
        >
          <Camera className="w-3.5 h-3.5" />
          <span>+ Кадр</span>
        </button>
        <button
          type="button"
          onClick={handleCopy}
          title="Скопировать весь текстовый лог для вставки в чат"
          className="flex items-center gap-1 py-1 px-2 rounded border border-[var(--sdr-border)] bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] transition-colors"
        >
          {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
          <span>{copied ? 'Готово' : 'Копировать'}</span>
        </button>
        <button
          type="button"
          disabled={frames.length === 0 && events.length === 0}
          onClick={() => {
            setFrames([]);
            lastRecordedCenterRef.current = null;
            onClearEvents?.();
          }}
          title="Очистить записанные кадры перед новой серией"
          className="flex items-center gap-1 py-1 px-2 rounded border border-[var(--sdr-border)] bg-[var(--sdr-button)] hover:bg-red-900/40 text-[var(--sdr-text-disabled)] hover:text-red-200 disabled:opacity-40 disabled:pointer-events-none transition-colors"
        >
          <Trash2 className="w-3.5 h-3.5" />
          <span>Очистить</span>
        </button>
      </div>

      <div className="space-y-1 px-1.5 py-1 rounded bg-black/20 border border-[var(--sdr-border)]/70">
        <div className="flex items-center justify-between gap-2">
          <label
            className="flex items-center gap-1.5 cursor-pointer"
            title="Автоматически записывать настройки и пики в лог при запуске и при каждом сдвиге частоты"
          >
            <input
              type="checkbox"
              checked={autoOnShift}
              onChange={(e) => setAutoOnShift(e.target.checked)}
            />
            <span>Автозапись при сдвиге</span>
          </label>
          <div className="flex items-center gap-1">
            <input
              type="number"
              min={5}
              max={1000}
              step={5}
              value={shiftStepKhz}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (!Number.isNaN(v)) setShiftStepKhz(Math.max(5, Math.min(1000, v)));
              }}
              className="w-12 bg-[var(--sdr-frame-bg)] border border-[var(--sdr-border)] rounded px-1 py-0.5 text-[11px] font-mono text-right outline-none"
            />
            <span className="text-[10px] text-[var(--sdr-text-disabled)]">кГц</span>
          </div>
        </div>
        <label
          className="flex items-center gap-1.5 cursor-pointer text-[11px]"
          title="Автоматически помечать по серии кадров [РЕАЛ], [ЗЕРКАЛО], [СПУР] и [ПЧ/LO ×+1]"
        >
          <input
            type="checkbox"
            checked={analyzeSeries}
            onChange={(e) => setAnalyzeSeries(e.target.checked)}
          />
          <span>Анализ серии ([РЕАЛ] / зеркало / спур)</span>
        </label>
      </div>

      <textarea
        readOnly
        value={logText}
        rows={8}
        onFocus={(e) => e.currentTarget.select()}
        className="w-full p-1.5 rounded bg-black/35 border border-[var(--sdr-border)] font-mono text-[10px] leading-snug text-[var(--sdr-text)] outline-none resize-y"
      />
    </div>
  );
};
