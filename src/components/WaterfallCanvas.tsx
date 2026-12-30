import React, { useEffect, useRef, useState } from 'react';
import {
  computeNoiseProfile,
  doZoom,
  findBestRange,
  formatFreqCompact,
  formatPeakFreq,
  formatPeriodFromHz,
  printGridLabel,
} from '../engine/dspEngine';
import { buildColormapLUT, COLORMAPS, DEFAULT_BAND_COLORS, imguiHexToCss } from '../data/resources';
import type {
  BandPlanData,
  Bookmark,
  BookmarkDispMode,
  DemodMode,
  DisplaySettings,
  ThemeData,
  TuningMode,
} from '../types/sdr';

interface WaterfallCanvasProps {
  rawFFT: Float32Array;
  fftSerial: number;
  centerFreq: number;
  sampleRate: number;
  viewBandwidth: number;
  viewOffset: number;
  fftMin: number;
  fftMax: number;
  vfoOffset: number;
  vfoBandwidth: number;
  vfoMode: DemodMode;
  vfoColor: string;
  radioEnabled?: boolean;
  tuningMode: TuningMode;
  display: DisplaySettings;
  theme: ThemeData;
  bandPlan: BandPlanData | null;
  bandPlanEnabled: boolean;
  bandPlanPos: 'Top' | 'Bottom';
  bookmarks: Array<{ name: string; listName: string; bm: Bookmark }>;
  bookmarkDispMode: BookmarkDispMode;
  onTuneVfo: (freqHz: number) => void;
  onSetCenterFreq: (freqHz: number) => void;
  onSetViewOffset: (offsetHz: number) => void;
  onSetVfoBandwidth: (bwHz: number) => void;
  onSelectBookmark: (bm: Bookmark) => void;
  onUpdateZoom: (newViewBw: number) => void;
  gridStepHz?: number;
  basebandAudioMode?: boolean;
  holdResetSerial?: number;
  cursor1Freq?: number | null;
  cursor2Freq?: number | null;
  cursorsLocked?: boolean;
  onChangeCursor1?: (freqHz: number | null) => void;
  onChangeCursor2?: (freqHz: number | null) => void;
  onChangeCursorPair?: (freq1Hz: number, freq2Hz: number) => void;
  onRenderTime?: (ms: number) => void;
  baselineOverlay?: {
    f0: number;
    f1: number;
    gainDb: number;
    agc: boolean;
    currentGainDb: number;
    subtractActive?: boolean;
    showCurve?: boolean;
    levelsTenths?: number[];
    staleReason?: string;
  } | null;
  showAccuracyZones?: boolean;
  onChangePeakLevelDb?: (db: number) => void;
}

interface StickyPeak {
  freq: number;
  level: number;
  drawLevel: number;
  lastMs: number;
}

const AXIS_LEFT = 48;
const AXIS_BOTTOM = 24;
const WATERFALL_ROWS = 280;

export const WaterfallCanvas: React.FC<WaterfallCanvasProps> = ({
  rawFFT,
  fftSerial,
  centerFreq,
  sampleRate,
  viewBandwidth,
  viewOffset,
  fftMin,
  fftMax,
  vfoOffset,
  vfoBandwidth,
  vfoMode,
  vfoColor,
  radioEnabled = true,
  tuningMode,
  display,
  theme,
  bandPlan,
  bandPlanEnabled,
  bandPlanPos,
  bookmarks,
  bookmarkDispMode,
  onTuneVfo,
  onSetCenterFreq,
  onSetViewOffset,
  onSetVfoBandwidth,
  onSelectBookmark,
  onUpdateZoom,
  gridStepHz = 25000,
  basebandAudioMode = false,
  holdResetSerial = 0,
  cursor1Freq = null,
  cursor2Freq = null,
  cursorsLocked = false,
  onChangeCursor1,
  onChangeCursor2,
  onChangeCursorPair,
  onRenderTime,
  baselineOverlay = null,
  showAccuracyZones = false,
  onChangePeakLevelDb,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const onRenderTimeRef = useRef(onRenderTime);
  onRenderTimeRef.current = onRenderTime;
  const [dims, setDims] = useState({ width: 900, height: 600 });
  const [fftAreaHeight, setFftAreaHeight] = useState(290);
  const [hoverInfo, setHoverInfo] = useState<{ freq: number; db: number } | null>(null);
  const [hoverCursorStyle, setHoverCursorStyle] = useState<'crosshair' | 'ew-resize' | 'ns-resize' | 'pointer'>('crosshair');
  const [hoverPeakThresh, setHoverPeakThresh] = useState(false);
  const [draggingPeakThresh, setDraggingPeakThresh] = useState(false);

  // Waterfall offscreen buffer
  const wfCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const wfHistoryRef = useRef<Float32Array[]>([]);
  const lastSerialRef = useRef<number>(-1);
  const wfRowAccumRef = useRef<number>(0);
  const wfPendingRawRef = useRef<Float32Array | null>(null);
  const smoothBufRef = useRef<Float32Array | null>(null);
  const rawHoldRef = useRef<Float32Array | null>(null);
  const rawHoldMetaRef = useRef<{
    len: number;
    sr: number;
    cf: number;
    resetSerial: number;
    serial: number;
    baseActive: boolean;
  }>({
    len: 0,
    sr: 0,
    cf: 0,
    resetSerial: -1,
    serial: -1,
    baseActive: false,
  });
  const rawInfHoldRef = useRef<Float32Array | null>(null);
  const rawInfNormHoldRef = useRef<Float32Array | null>(null);
  const rawInfHoldMetaRef = useRef<{
    len: number;
    sr: number;
    cf: number;
    resetSerial: number;
    serial: number;
    baseActive: boolean;
  }>({
    len: 0,
    sr: 0,
    cf: 0,
    resetSerial: -1,
    serial: -1,
    baseActive: false,
  });
  const infScreenHoldRef = useRef<Float32Array | null>(null);
  const infScreenHoldMetaRef = useRef<{
    width: number;
    sr: number;
    cf: number;
    viewOffset: number;
    viewBw: number;
    resetSerial: number;
    baseActive: boolean;
    normalize: boolean;
  }>({
    width: 0,
    sr: 0,
    cf: 0,
    viewOffset: 0,
    viewBw: 0,
    resetSerial: -1,
    baseActive: false,
    normalize: false,
  });
  const stickyPeaksRef = useRef<StickyPeak[]>([]);
  const stickyPeaksMetaRef = useRef<{
    sr: number;
    cf: number;
    resetSerial: number;
    baseActive: boolean;
    maxHold: boolean;
    enabled: boolean;
    normalize: boolean;
  }>({
    sr: 0,
    cf: 0,
    resetSerial: -1,
    baseActive: false,
    maxHold: true,
    enabled: false,
    normalize: false,
  });
  const peakThreshHitboxRef = useRef<{
    lineY: number;
    inPlot: boolean;
    pillX1: number;
    pillY1: number;
    pillX2: number;
    pillY2: number;
  } | null>(null);
  const bookmarkHitboxesRef = useRef<Array<{ x1: number; y1: number; x2: number; y2: number; bm: Bookmark }>>([]);
  const cursorHitboxesRef = useRef<
    Array<{
      id: 'cursor1' | 'cursor2';
      cx: number;
      badgeX1: number;
      badgeY1: number;
      badgeX2: number;
      badgeY2: number;
      offscreen?: boolean;
    }>
  >([]);

  const dfBridgeHitboxRef = useRef<{ x1: number; y1: number; x2: number; y2: number } | null>(null);

  // Track recent touch interaction so compatibility mouse events don't double-trigger
  const lastTouchMsRef = useRef<number>(0);

  // Dragging state
  const dragRef = useRef<
    | null
    | {
        type: 'vfo' | 'leftBw' | 'rightBw' | 'freqScale' | 'splitter' | 'panView' | 'cursor1' | 'cursor2' | 'cursorPair' | 'peakThresh';
        startX: number;
        startY: number;
        initVal: number;
        pairDelta?: number;
      }
  >(null);

  // Two-finger pinch-to-zoom state (strictly adjusts viewBandwidth + viewOffset, never centerFreq)
  const pinchRef = useRef<null | {
    startDist: number;
    startViewBw: number;
    anchorFreq: number;
  }>(null);

  // Measure container
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.max(320, Math.floor(entry.contentRect.width));
        const h = Math.max(260, Math.floor(entry.contentRect.height));
        setDims({ width: w, height: h });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Build LUT whenever colormap changes
  const lutRef = useRef<Uint8ClampedArray>(buildColormapLUT(COLORMAPS[display.colorMap]?.map ?? []));
  useEffect(() => {
    lutRef.current = buildColormapLUT(COLORMAPS[display.colorMap]?.map ?? []);
    // Force full waterfall redraw if enabled and visible
    if (display.showWaterfall && display.fullWaterfallUpdate) {
      redrawFullWaterfall();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [display.showWaterfall, display.colorMap, fftMin, fftMax, viewBandwidth, viewOffset]);

  const dataWidth = Math.max(100, dims.width - AXIS_LEFT - 4);
  const clampedFftAreaH = display.showWaterfall
    ? Math.max(120, Math.min(dims.height - 90, fftAreaHeight))
    : dims.height - 8;
  const fftPlotH = Math.max(70, clampedFftAreaH - AXIS_BOTTOM - 6);
  const wfTop = clampedFftAreaH + 2;
  const wfHeight = Math.max(0, dims.height - wfTop - 2);

  const lowerFreq = centerFreq + viewOffset - viewBandwidth / 2;
  const upperFreq = centerFreq + viewOffset + viewBandwidth / 2;

  function ensureWfCanvas(w: number, h: number): HTMLCanvasElement {
    if (!wfCanvasRef.current) {
      wfCanvasRef.current = document.createElement('canvas');
    }
    const c = wfCanvasRef.current;
    if (c.width !== w || c.height !== WATERFALL_ROWS) {
      c.width = w;
      c.height = WATERFALL_ROWS;
      const ctx = c.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#000000';
        ctx.fillRect(0, 0, c.width, c.height);
      }
    }
    void h;
    return c;
  }

  function redrawFullWaterfall() {
    const wfC = wfCanvasRef.current;
    if (!wfC) return;
    const w = wfC.width;
    const ctx = wfC.getContext('2d');
    if (!ctx) return;

    const rows = wfHistoryRef.current;
    const img = ctx.createImageData(w, WATERFALL_ROWS);
    const lut = lutRef.current;
    const range = Math.max(1, fftMax - fftMin);
    const zoomed = new Float32Array(w);

    const offsetRatio = viewOffset / (sampleRate / 2);
    const drawSize = (viewBandwidth / sampleRate) * rawFFT.length;
    const drawStart = (rawFFT.length / 2) * (offsetRatio + 1) - drawSize / 2;

    for (let y = 0; y < Math.min(rows.length, WATERFALL_ROWS); y++) {
      doZoom(drawStart, drawSize, rows[y], zoomed);
      const rowOff = y * w * 4;
      for (let x = 0; x < w; x++) {
        const norm = Math.max(0, Math.min(1, (zoomed[x] - fftMin) / range));
        const id = Math.floor(norm * 255);
        img.data[rowOff + x * 4] = lut[id * 3];
        img.data[rowOff + x * 4 + 1] = lut[id * 3 + 1];
        img.data[rowOff + x * 4 + 2] = lut[id * 3 + 2];
        img.data[rowOff + x * 4 + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  // Render frame whenever FFT updates or view/theme/settings change
  useEffect(() => {
    const t0 = performance.now();
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.floor(dims.width * dpr) || canvas.height !== Math.floor(dims.height * dpr)) {
      canvas.width = Math.floor(dims.width * dpr);
      canvas.height = Math.floor(dims.height * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);

    // 1. Zoom current raw FFT to dataWidth
    const latestFFT = new Float32Array(dataWidth);
    const offsetRatio = viewOffset / (sampleRate / 2);
    const drawSize = (viewBandwidth / sampleRate) * rawFFT.length;
    const drawStart = (rawFFT.length / 2) * (offsetRatio + 1) - drawSize / 2;
    doZoom(drawStart, drawSize, rawFFT, latestFFT);

    // Smoothing
    if (display.fftSmoothing) {
      if (!smoothBufRef.current || smoothBufRef.current.length !== dataWidth) {
        smoothBufRef.current = new Float32Array(latestFFT);
      } else {
        const alpha = Math.min(1, Math.max(0.02, display.fftSmoothingSpeed / (display.fftRate * 10)));
        const beta = 1 - alpha;
        for (let i = 0; i < dataWidth; i++) {
          smoothBufRef.current[i] = latestFFT[i] * alpha + smoothBufRef.current[i] * beta;
          latestFFT[i] = smoothBufRef.current[i];
        }
      }
    } else {
      smoothBufRef.current = null;
    }

    // Decaying FFT Hold (stored in rawFFT bin space so zoom/pan preserves peak frequencies)
    const baseActive = Boolean(baselineOverlay?.subtractActive);
    let holdZoomed: Float32Array | null = null;
    if (display.fftHold) {
      const meta = rawHoldMetaRef.current;
      const needsInit =
        !rawHoldRef.current ||
        rawHoldRef.current.length !== rawFFT.length ||
        meta.sr !== sampleRate ||
        Math.abs(meta.cf - centerFreq) > 1 ||
        meta.resetSerial !== holdResetSerial ||
        meta.baseActive !== baseActive;

      if (needsInit) {
        rawHoldRef.current = new Float32Array(rawFFT);
        rawHoldMetaRef.current = {
          len: rawFFT.length,
          sr: sampleRate,
          cf: centerFreq,
          resetSerial: holdResetSerial,
          serial: fftSerial,
          baseActive,
        };
      } else if (fftSerial !== meta.serial && rawHoldRef.current) {
        const buf = rawHoldRef.current;
        const decay = display.fftHoldSpeed / (display.fftRate * 10);
        for (let i = 0; i < buf.length; i++) {
          buf[i] = Math.max(rawFFT[i], buf[i] - decay);
        }
        meta.serial = fftSerial;
      }

      if (rawHoldRef.current) {
        holdZoomed = new Float32Array(dataWidth);
        doZoom(drawStart, drawSize, rawHoldRef.current, holdZoomed);
      }
    } else {
      rawHoldRef.current = null;
    }

    // Strict Infinite Peak Hold (Фикс. ∞ — strictly monotonic max without any decay)
    const infHoldActive = !!display.fftHoldInfinite;
    let infHoldZoomed: Float32Array | null = null;
    let infHoldNormZoomed: Float32Array | null = null;
    if (infHoldActive) {
      const meta = rawInfHoldMetaRef.current;
      const needsInit =
        !rawInfHoldRef.current ||
        !rawInfNormHoldRef.current ||
        rawInfHoldRef.current.length !== rawFFT.length ||
        meta.sr !== sampleRate ||
        Math.abs(meta.cf - centerFreq) > 1 ||
        meta.resetSerial !== holdResetSerial ||
        meta.baseActive !== baseActive;

      if (needsInit) {
        rawInfHoldRef.current = new Float32Array(rawFFT);
        const rawNoise = new Float32Array(rawFFT.length);
        const okNoise = computeNoiseProfile(rawFFT, rawNoise);
        const normArr = new Float32Array(rawFFT.length);
        for (let i = 0; i < rawFFT.length; i++) {
          normArr[i] = okNoise && rawFFT[i] > -300 ? rawFFT[i] - rawNoise[i] : 0;
        }
        rawInfNormHoldRef.current = normArr;
        rawInfHoldMetaRef.current = {
          len: rawFFT.length,
          sr: sampleRate,
          cf: centerFreq,
          resetSerial: holdResetSerial,
          serial: fftSerial,
          baseActive,
        };
      } else if (fftSerial !== meta.serial && rawInfHoldRef.current && rawInfNormHoldRef.current) {
        const buf = rawInfHoldRef.current;
        const normBuf = rawInfNormHoldRef.current;
        const rawNoise = new Float32Array(rawFFT.length);
        const okNoise = computeNoiseProfile(rawFFT, rawNoise);
        for (let i = 0; i < buf.length; i++) {
          if (rawFFT[i] > buf[i]) buf[i] = rawFFT[i];
          if (okNoise && rawFFT[i] > -300) {
            const excess = rawFFT[i] - rawNoise[i];
            if (excess > normBuf[i]) normBuf[i] = excess;
          }
        }
        meta.serial = fftSerial;
      }

      if (rawInfHoldRef.current) {
        infHoldZoomed = new Float32Array(dataWidth);
        doZoom(drawStart, drawSize, rawInfHoldRef.current, infHoldZoomed);
      }
      if (rawInfNormHoldRef.current) {
        infHoldNormZoomed = new Float32Array(dataWidth);
        doZoom(drawStart, drawSize, rawInfNormHoldRef.current, infHoldNormZoomed);
      }
    } else {
      rawInfHoldRef.current = null;
      rawInfNormHoldRef.current = null;
      infScreenHoldRef.current = null;
    }
    const anyHoldActive = display.fftHold || infHoldActive;

    // Push new waterfall row(s) according to waterfallSpeed if serial advanced
    if (display.showWaterfall && fftSerial !== lastSerialRef.current) {
      lastSerialRef.current = fftSerial;
      const wfSpeed = Math.max(0, Math.min(50, display.waterfallSpeed ?? 1));

      if (wfSpeed === 0) {
        wfRowAccumRef.current = 0;
        wfPendingRawRef.current = null;
      } else {
        if (wfPendingRawRef.current && wfPendingRawRef.current.length !== rawFFT.length) {
          wfPendingRawRef.current = null;
        }

        // For speeds < 1, preserve transient peak maxima across skipped frames
        if (wfSpeed < 1) {
          if (!wfPendingRawRef.current) {
            wfPendingRawRef.current = new Float32Array(rawFFT);
          } else {
            const pending = wfPendingRawRef.current;
            for (let i = 0; i < pending.length; i++) {
              if (rawFFT[i] > pending[i]) pending[i] = rawFFT[i];
            }
          }
        }

        wfRowAccumRef.current += wfSpeed;
        const rowsToPush = Math.floor(wfRowAccumRef.current);

        if (rowsToPush >= 1) {
          wfRowAccumRef.current -= rowsToPush;
          const pushCount = Math.min(WATERFALL_ROWS, rowsToPush);
          const rowSource = wfPendingRawRef.current ?? rawFFT;
          wfPendingRawRef.current = null;

          for (let r = 0; r < pushCount; r++) {
            wfHistoryRef.current.unshift(new Float32Array(rowSource));
          }
          if (wfHistoryRef.current.length > WATERFALL_ROWS) {
            wfHistoryRef.current.length = WATERFALL_ROWS;
          }

          let rowZoomed = latestFFT;
          if (rowSource !== rawFFT) {
            rowZoomed = new Float32Array(dataWidth);
            doZoom(drawStart, drawSize, rowSource, rowZoomed);
          }

          const wfC = ensureWfCanvas(dataWidth, wfHeight);
          const wCtx = wfC.getContext('2d');
          if (wCtx) {
            if (pushCount < WATERFALL_ROWS) {
              wCtx.drawImage(
                wfC,
                0,
                0,
                dataWidth,
                WATERFALL_ROWS - pushCount,
                0,
                pushCount,
                dataWidth,
                WATERFALL_ROWS - pushCount
              );
            }
            const lineImg = wCtx.createImageData(dataWidth, pushCount);
            const lut = lutRef.current;
            const range = Math.max(1, fftMax - fftMin);
            for (let x = 0; x < dataWidth; x++) {
              const norm = Math.max(0, Math.min(1, (rowZoomed[x] - fftMin) / range));
              const id = Math.floor(norm * 255);
              const rCol = lut[id * 3];
              const gCol = lut[id * 3 + 1];
              const bCol = lut[id * 3 + 2];
              for (let r = 0; r < pushCount; r++) {
                const idx = (r * dataWidth + x) * 4;
                lineImg.data[idx] = rCol;
                lineImg.data[idx + 1] = gCol;
                lineImg.data[idx + 2] = bCol;
                lineImg.data[idx + 3] = 255;
              }
            }
            wCtx.putImageData(lineImg, 0, 0);
          }
        }
      }
    }

    // Background
    const wfBg = imguiHexToCss(theme.WaterfallBackground, '#000000');
    const textCol = imguiHexToCss(theme.Text, '#ffffff');
    const traceCol = imguiHexToCss(theme.PlotLines, '#66e5ff');
    const holdCol = imguiHexToCss(theme.FFTHoldColor, '#ffff00');
    ctx.fillStyle = wfBg;
    ctx.fillRect(0, 0, dims.width, dims.height);

    const fftMinX = AXIS_LEFT;
    const fftMaxX = AXIS_LEFT + dataWidth;
    const fftMinY = 6;
    const fftMaxY = fftMinY + fftPlotH;
    const horizScale = dataWidth / viewBandwidth;

    // Subtle coverage indicator & optional saved baseline curve overlay
    if (baselineOverlay) {
      const { f0, f1, gainDb, agc, currentGainDb, subtractActive = true, showCurve = false, levelsTenths, staleReason } =
        baselineOverlay;
      const gainMismatch = !agc && Math.abs(gainDb - currentGainDb) > 1.5;
      const isStale = Boolean(staleReason) || gainMismatch;
      const warnText = staleReason ?? (gainMismatch ? `Gain ${gainDb.toFixed(0)}≠${currentGainDb.toFixed(0)}` : '');
      if (f1 >= lowerFreq && f0 <= upperFreq) {
        const bx1 = Math.max(fftMinX, fftMinX + (f0 - lowerFreq) * horizScale);
        const bx2 = Math.min(fftMaxX, fftMinX + (f1 - lowerFreq) * horizScale);
        const bw = bx2 - bx1;
        if (bw >= 2) {
          ctx.fillStyle = isStale ? 'rgba(245, 158, 11, 0.04)' : 'rgba(16, 185, 129, 0.045)';
          ctx.fillRect(bx1, fftMinY, bw, fftPlotH);

          ctx.fillStyle = isStale ? 'rgba(251, 191, 36, 0.28)' : 'rgba(52, 211, 153, 0.32)';
          ctx.fillRect(bx1, fftMaxY - 2, bw, 2);
          ctx.fillStyle = isStale ? 'rgba(251, 191, 36, 0.18)' : 'rgba(52, 211, 153, 0.20)';
          ctx.fillRect(bx1, fftMinY, bw, 1.5);

          ctx.save();
          ctx.strokeStyle = isStale ? 'rgba(251, 191, 36, 0.26)' : 'rgba(52, 211, 153, 0.28)';
          ctx.lineWidth = 1;
          ctx.setLineDash([3, 4]);
          if (f0 > lowerFreq && f0 < upperFreq) {
            ctx.beginPath();
            ctx.moveTo(bx1, fftMinY);
            ctx.lineTo(bx1, fftMaxY);
            ctx.stroke();
          }
          if (f1 > lowerFreq && f1 < upperFreq) {
            ctx.beginPath();
            ctx.moveTo(bx2, fftMinY);
            ctx.lineTo(bx2, fftMaxY);
            ctx.stroke();
          }
          ctx.restore();

          if (showCurve && levelsTenths && levelsTenths.length >= 2) {
            const bLen = levelsTenths.length;
            const span = f1 - f0;
            const vRangeBase = Math.max(1, fftMax - fftMin);
            const yScaleBase = fftPlotH / vRangeBase;
            ctx.save();
            ctx.strokeStyle = isStale ? 'rgba(251, 191, 36, 0.85)' : 'rgba(52, 211, 153, 0.85)';
            ctx.lineWidth = 1.25;
            ctx.setLineDash([4, 3]);
            ctx.beginPath();
            let started = false;
            const pxStart = Math.max(0, Math.floor(bx1 - fftMinX));
            const pxEnd = Math.min(dataWidth - 1, Math.ceil(bx2 - fftMinX));
            for (let px = pxStart; px <= pxEnd; px++) {
              const f = lowerFreq + ((px + 0.5) / dataWidth) * viewBandwidth;
              if (f < f0 || f > f1) continue;
              const fNext = lowerFreq + ((px + 1.5) / dataWidth) * viewBandwidth;
              const kA = Math.max(0, Math.min(bLen - 1, Math.floor(((f - f0) / span) * bLen)));
              const kB = Math.max(kA, Math.min(bLen - 1, Math.floor(((Math.min(f1, fNext) - f0) / span) * bLen)));
              let maxVal = -1000;
              for (let k = kA; k <= kB; k++) {
                const v = levelsTenths[k] / 10;
                if (v > maxVal) maxVal = v;
              }
              if (maxVal <= -200) continue;
              const y = Math.max(fftMinY, Math.min(fftMaxY, fftMaxY - (maxVal - fftMin) * yScaleBase));
              if (!started) {
                ctx.moveTo(fftMinX + px, y);
                started = true;
              } else {
                ctx.lineTo(fftMinX + px, y);
              }
            }
            ctx.stroke();
            ctx.restore();
          }

          if (bw > 56) {
            ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
            ctx.textAlign = 'left';
            ctx.textBaseline = 'bottom';
            ctx.fillStyle = isStale ? 'rgba(251, 191, 36, 0.78)' : 'rgba(110, 231, 183, 0.68)';
            const modePrefix =
              subtractActive && showCurve ? '−фон + кривая' : subtractActive ? '−фон' : 'кривая фона';
            const label =
              bw > 190
                ? `${modePrefix} (${(f0 / 1e6).toFixed(2)}–${(f1 / 1e6).toFixed(2)} МГц${warnText ? ` · ⚠ ${warnText}` : ''})`
                : warnText
                  ? `⚠ ${modePrefix}`
                  : modePrefix;
            ctx.fillText(label, bx1 + 6, fftMaxY - 5, Math.max(20, bw - 12));
          }
        }
      } else {
        ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'bottom';
        ctx.fillStyle = 'rgba(251, 191, 36, 0.48)';
        ctx.fillText(
          `фон вне экрана (${(f0 / 1e6).toFixed(2)}–${(f1 / 1e6).toFixed(2)} МГц)`,
          fftMinX + 6,
          fftMaxY - 5
        );
      }
    }

    // Dim inaccurate passband zones (center DC notch & outer edge roll-off), leaving honest working wings bright
    const accuracyZones: Array<{ zx1: number; zx2: number; zw: number; leftEdge: boolean; rightEdge: boolean; label: string }> = [];
    if (showAccuracyZones && !basebandAudioMode && sampleRate > 0) {
      const dcHalf = Math.min(72_000, Math.round(sampleRate * 0.07));
      const usableHalf = sampleRate * 0.4;
      const rawZones = [
        { start: centerFreq - sampleRate * 0.5, end: centerFreq - usableHalf, label: 'край' },
        { start: centerFreq - dcHalf, end: centerFreq + dcHalf, label: 'центр (DC)' },
        { start: centerFreq + usableHalf, end: centerFreq + sampleRate * 0.5, label: 'край' },
      ];
      for (const z of rawZones) {
        if (z.end <= lowerFreq || z.start >= upperFreq) continue;
        const zx1 = Math.max(fftMinX, fftMinX + (z.start - lowerFreq) * horizScale);
        const zx2 = Math.min(fftMaxX, fftMinX + (z.end - lowerFreq) * horizScale);
        const zw = zx2 - zx1;
        if (zw < 1) continue;
        accuracyZones.push({
          zx1,
          zx2,
          zw,
          leftEdge: z.start > lowerFreq && z.start < upperFreq,
          rightEdge: z.end > lowerFreq && z.end < upperFreq,
          label: z.label,
        });
      }

      const labelTopY = bandPlanEnabled && bandPlanPos === 'Top' ? fftMinY + 19 : fftMinY + 5;
      for (const az of accuracyZones) {
        ctx.fillStyle = 'rgba(3, 6, 12, 0.46)';
        ctx.fillRect(az.zx1, fftMinY, az.zw, fftPlotH);

        ctx.save();
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 4]);
        if (az.leftEdge) {
          ctx.beginPath();
          ctx.moveTo(az.zx1, fftMinY);
          ctx.lineTo(az.zx1, fftMaxY);
          ctx.stroke();
        }
        if (az.rightEdge) {
          ctx.beginPath();
          ctx.moveTo(az.zx2, fftMinY);
          ctx.lineTo(az.zx2, fftMaxY);
          ctx.stroke();
        }
        ctx.restore();

        if (az.zw >= 34) {
          ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'top';
          ctx.fillStyle = 'rgba(148, 163, 184, 0.52)';
          const txt = az.label === 'центр (DC)' && az.zw < 74 ? 'DC' : az.label;
          ctx.fillText(txt, (az.zx1 + az.zx2) * 0.5, labelTopY, az.zw - 6);
        }
      }
    }

    // Noise profile + Normalization
    const noiseBuf = new Float32Array(dataWidth);
    const hasNoise = (display.normalizeSpectrum || display.showPeakLabels) && computeNoiseProfile(latestFFT, noiseBuf);
    const vertRange = Math.max(1, fftMax - fftMin);
    const scaleFactor = fftPlotH / vertRange;
    const normRef = fftMin + 0.2 * vertRange;

    let traceBuf = latestFFT;
    let holdDrawBuf = holdZoomed;
    let infHoldDrawBuf: Float32Array | null = infHoldZoomed;
    const useNormInf = Boolean(infHoldActive && display.normalizeSpectrum && hasNoise && infHoldNormZoomed);

    if (display.normalizeSpectrum && hasNoise) {
      const normFFT = new Float32Array(dataWidth);
      for (let i = 0; i < dataWidth; i++) {
        normFFT[i] = latestFFT[i] > -300 ? latestFFT[i] - noiseBuf[i] + normRef : latestFFT[i];
      }
      traceBuf = normFFT;
      if (holdDrawBuf) {
        const normHold = new Float32Array(dataWidth);
        for (let i = 0; i < dataWidth; i++) {
          const v = holdDrawBuf[i] > -300 ? holdDrawBuf[i] - noiseBuf[i] + normRef : holdDrawBuf[i];
          normHold[i] = Math.max(traceBuf[i], v);
        }
        holdDrawBuf = normHold;
      }
    }

    if (infHoldActive && infHoldZoomed) {
      const sMeta = infScreenHoldMetaRef.current;
      const needScreenInit =
        !infScreenHoldRef.current ||
        infScreenHoldRef.current.length !== dataWidth ||
        sMeta.width !== dataWidth ||
        sMeta.sr !== sampleRate ||
        Math.abs(sMeta.cf - centerFreq) > 1 ||
        Math.abs(sMeta.viewOffset - viewOffset) > 1 ||
        Math.abs(sMeta.viewBw - viewBandwidth) > 1 ||
        sMeta.resetSerial !== holdResetSerial ||
        sMeta.baseActive !== baseActive ||
        sMeta.normalize !== useNormInf;

      if (needScreenInit) {
        const screenBuf = new Float32Array(dataWidth);
        for (let i = 0; i < dataWidth; i++) {
          screenBuf[i] = useNormInf
            ? Math.max(infHoldNormZoomed![i], traceBuf[i] - normRef)
            : Math.max(infHoldZoomed[i], traceBuf[i]);
        }
        infScreenHoldRef.current = screenBuf;
        infScreenHoldMetaRef.current = {
          width: dataWidth,
          sr: sampleRate,
          cf: centerFreq,
          viewOffset,
          viewBw: viewBandwidth,
          resetSerial: holdResetSerial,
          baseActive,
          normalize: useNormInf,
        };
      } else if (infScreenHoldRef.current) {
        const screenBuf = infScreenHoldRef.current;
        for (let i = 0; i < dataWidth; i++) {
          const cand = useNormInf
            ? Math.max(infHoldNormZoomed![i], traceBuf[i] - normRef)
            : Math.max(infHoldZoomed[i], traceBuf[i]);
          if (cand > screenBuf[i]) screenBuf[i] = cand;
        }
      }

      if (infScreenHoldRef.current) {
        const out = new Float32Array(dataWidth);
        const screenBuf = infScreenHoldRef.current;
        for (let i = 0; i < dataWidth; i++) {
          out[i] = useNormInf ? normRef + screenBuf[i] : screenBuf[i];
        }
        infHoldDrawBuf = out;
      }
    }

    // Vertical dB Grid
    const vRange = findBestRange(vertRange, Math.max(3, Math.floor(fftPlotH / 32)));
    const startLine = Math.floor(fftMax / vRange) * vRange;
    ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'right';

    for (let line = startLine; line > fftMin; line -= vRange) {
      const yPos = Math.round(fftMaxY - (line - fftMin) * scaleFactor);
      if (yPos < fftMinY || yPos > fftMaxY) continue;
      ctx.strokeStyle = 'rgba(128,128,128,0.22)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(fftMinX, yPos);
      ctx.lineTo(fftMaxX, yPos);
      ctx.stroke();

      ctx.fillStyle = textCol;
      ctx.fillText(`${Math.round(line)}`, fftMinX - 6, yPos);
    }

    // Horizontal Frequency Grid
    const maxHSteps = Math.max(3, Math.floor(dataWidth / 75));
    const gridRange = findBestRange(viewBandwidth, maxHSteps);
    const firstIdx = Math.ceil(lowerFreq / gridRange);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';

    for (let n = 0; n < 400; n++) {
      const freq = (firstIdx + n) * gridRange;
      if (freq >= upperFreq) break;
      const xPos = fftMinX + (freq - lowerFreq) * horizScale;
      const xLine = Math.floor(xPos);

      ctx.strokeStyle = 'rgba(128,128,128,0.22)';
      ctx.beginPath();
      ctx.moveTo(xLine, fftMinY);
      ctx.lineTo(xLine, fftMaxY);
      ctx.stroke();

      ctx.strokeStyle = textCol;
      ctx.beginPath();
      ctx.moveTo(xLine, fftMaxY);
      ctx.lineTo(xLine, fftMaxY + 5);
      ctx.stroke();

      ctx.fillStyle = textCol;
      ctx.fillText(printGridLabel(freq, gridRange), xPos, fftMaxY + 7);
    }

    // FFT Shadow Fill + Trace
    ctx.beginPath();
    ctx.moveTo(fftMinX, fftMaxY);
    for (let i = 0; i < dataWidth; i++) {
      const y = Math.max(fftMinY, Math.min(fftMaxY, fftMaxY - (traceBuf[i] - fftMin) * scaleFactor));
      ctx.lineTo(fftMinX + i, y);
    }
    ctx.lineTo(fftMinX + dataWidth - 1, fftMaxY);
    ctx.closePath();
    ctx.fillStyle = traceCol;
    ctx.globalAlpha = 0.16;
    ctx.fill();
    ctx.globalAlpha = 1.0;

    ctx.beginPath();
    for (let i = 0; i < dataWidth; i++) {
      const y = Math.max(fftMinY, Math.min(fftMaxY, fftMaxY - (traceBuf[i] - fftMin) * scaleFactor));
      if (i === 0) ctx.moveTo(fftMinX, y);
      else ctx.lineTo(fftMinX + i, y);
    }
    ctx.strokeStyle = traceCol;
    ctx.lineWidth = 1.25;
    ctx.stroke();

    // Decaying FFT Hold Trace
    if (display.fftHold && holdDrawBuf) {
      ctx.beginPath();
      for (let i = 0; i < dataWidth; i++) {
        const y = Math.max(fftMinY, Math.min(fftMaxY, fftMaxY - (holdDrawBuf[i] - fftMin) * scaleFactor));
        if (i === 0) ctx.moveTo(fftMinX, y);
        else ctx.lineTo(fftMinX + i, y);
      }
      ctx.strokeStyle = holdCol;
      ctx.lineWidth = 1.15;
      ctx.stroke();
    }

    // Locked Infinite Peak Hold Trace (Фикс. ∞ — permanent amber-orange envelope without decay)
    if (infHoldActive && infHoldDrawBuf) {
      // Translucent amber delta fill between locked max envelope and live trace
      ctx.beginPath();
      for (let i = 0; i < dataWidth; i++) {
        const yMax = Math.max(fftMinY, Math.min(fftMaxY, fftMaxY - (infHoldDrawBuf[i] - fftMin) * scaleFactor));
        if (i === 0) ctx.moveTo(fftMinX, yMax);
        else ctx.lineTo(fftMinX + i, yMax);
      }
      for (let i = dataWidth - 1; i >= 0; i--) {
        const yLive = Math.max(fftMinY, Math.min(fftMaxY, fftMaxY - (traceBuf[i] - fftMin) * scaleFactor));
        ctx.lineTo(fftMinX + i, yLive);
      }
      ctx.closePath();
      ctx.fillStyle = 'rgba(245, 158, 11, 0.14)';
      ctx.fill();

      ctx.beginPath();
      for (let i = 0; i < dataWidth; i++) {
        const y = Math.max(fftMinY, Math.min(fftMaxY, fftMaxY - (infHoldDrawBuf[i] - fftMin) * scaleFactor));
        if (i === 0) ctx.moveTo(fftMinX, y);
        else ctx.lineTo(fftMinX + i, y);
      }
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 2.0;
      ctx.stroke();

      const tag = '🔒 Фикс. ∞ (без затухания)';
      ctx.font = 'bold 10px ui-monospace, SFMono-Regular, Menlo, monospace';
      const tw = ctx.measureText(tag).width + 10;
      const tx = fftMaxX - tw - 6;
      const ty = fftMaxY - 21;
      ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
      ctx.fillRect(tx, ty, tw, 16);
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.8)';
      ctx.lineWidth = 1;
      ctx.strokeRect(tx, ty, tw, 16);
      ctx.fillStyle = '#fde68a';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(tag, tx + tw / 2, ty + 8);
    }

    // Draggable Green Peak Threshold Line (peaks above this dB level get labeled)
    const peakLineEnabled = display.peakLevelLineEnabled ?? true;
    const peakLevelDb = display.peakLevelDb ?? -50;
    const peakLabelMaxHold = display.peakLabelMaxHold ?? true;

    if (display.showPeakLabels && peakLineEnabled) {
      const rawThreshY = fftMaxY - (peakLevelDb - fftMin) * scaleFactor;
      const inPlot = rawThreshY >= fftMinY && rawThreshY <= fftMaxY;
      const lineY = inPlot ? Math.round(rawThreshY) + 0.5 : rawThreshY < fftMinY ? fftMinY : fftMaxY;
      const isThreshActive = hoverPeakThresh || draggingPeakThresh;

      if (inPlot) {
        ctx.save();
        ctx.strokeStyle = isThreshActive ? 'rgba(74, 222, 128, 0.95)' : 'rgba(34, 197, 94, 0.65)';
        ctx.lineWidth = isThreshActive ? 1.75 : 1.25;
        ctx.setLineDash([5, 5]);
        ctx.beginPath();
        ctx.moveTo(fftMinX, lineY);
        ctx.lineTo(fftMaxX, lineY);
        ctx.stroke();
        ctx.restore();
      }

      const dbStr = Number.isInteger(peakLevelDb) ? peakLevelDb.toFixed(0) : peakLevelDb.toFixed(1);
      const pillText = inPlot ? dbStr : `${rawThreshY < fftMinY ? '▲' : '▼'}${dbStr}`;
      ctx.font = 'bold 10px ui-monospace, SFMono-Regular, Menlo, monospace';
      const pillW = Math.min(AXIS_LEFT - 4, Math.max(28, ctx.measureText(pillText).width + 8));
      const pillH = 16;
      const pillX = fftMinX - pillW - 3;
      const pillY = inPlot
        ? Math.max(fftMinY + 1, Math.min(fftMaxY - pillH - 1, lineY - pillH / 2))
        : rawThreshY < fftMinY
          ? fftMinY + 2
          : fftMaxY - pillH - 2;

      ctx.fillStyle = isThreshActive ? '#14532d' : '#052e16';
      ctx.fillRect(pillX, pillY, pillW, pillH);
      ctx.strokeStyle = isThreshActive ? '#86efac' : 'rgba(34, 197, 94, 0.9)';
      ctx.lineWidth = isThreshActive ? 1.5 : 1;
      ctx.strokeRect(pillX, pillY, pillW, pillH);
      if (inPlot) {
        ctx.fillStyle = isThreshActive ? '#86efac' : 'rgba(34, 197, 94, 0.9)';
        ctx.beginPath();
        ctx.moveTo(pillX + pillW, Math.max(pillY + 2, lineY - 3.5));
        ctx.lineTo(fftMinX, lineY);
        ctx.lineTo(pillX + pillW, Math.min(pillY + pillH - 2, lineY + 3.5));
        ctx.closePath();
        ctx.fill();
      }
      ctx.fillStyle = isThreshActive ? '#dcfce7' : '#86efac';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(pillText, pillX + pillW / 2, pillY + pillH / 2 + 0.5, pillW - 2);

      // Show a crisp compact drag indicator only while hovering or actively dragging the threshold
      if (isThreshActive && inPlot) {
        const hint = `⇅ Порог ${peakLevelDb.toFixed(1)} dB`;
        ctx.font = 'bold 10px ui-monospace, SFMono-Regular, Menlo, monospace';
        const hw = ctx.measureText(hint).width + 12;
        const hh = 16;
        const hx = fftMinX + 6;
        const hy = lineY - hh - 4 >= fftMinY ? lineY - hh - 4 : Math.min(fftMaxY - hh - 2, lineY + 5);
        ctx.fillStyle = 'rgba(5, 46, 22, 0.92)';
        ctx.fillRect(hx, hy, hw, hh);
        ctx.strokeStyle = '#4ade80';
        ctx.lineWidth = 1;
        ctx.strokeRect(hx, hy, hw, hh);
        ctx.fillStyle = '#dcfce7';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(hint, hx + 6, hy + hh / 2 + 0.5);
      }

      peakThreshHitboxRef.current = {
        lineY,
        inPlot,
        pillX1: 0,
        pillY1: pillY - 6,
        pillX2: fftMinX + 6,
        pillY2: pillY + pillH + 6,
      };
    } else {
      peakThreshHitboxRef.current = null;
    }

    // RomanMod Peak Labels (with optional max-hold latching & green dB threshold filter)
    const sMeta = stickyPeaksMetaRef.current;
    const needStickyReset =
      !display.showPeakLabels ||
      sMeta.sr !== sampleRate ||
      Math.abs(sMeta.cf - centerFreq) > 1 ||
      sMeta.resetSerial !== holdResetSerial ||
      sMeta.baseActive !== baseActive ||
      sMeta.maxHold !== peakLabelMaxHold ||
      sMeta.enabled !== display.showPeakLabels ||
      sMeta.normalize !== display.normalizeSpectrum;
    if (needStickyReset) {
      stickyPeaksRef.current = [];
      stickyPeaksMetaRef.current = {
        sr: sampleRate,
        cf: centerFreq,
        resetSerial: holdResetSerial,
        baseActive,
        maxHold: peakLabelMaxHold,
        enabled: display.showPeakLabels,
        normalize: display.normalizeSpectrum,
      };
    }

    if (display.showPeakLabels && hasNoise) {
      const nowMs = performance.now();
      const pxHz = viewBandwidth / dataWidth;
      const binHz = sampleRate / rawFFT.length;
      const resHz = Math.min(pxHz, binHz);
      const peakSrc = infHoldActive && infHoldZoomed ? infHoldZoomed : latestFFT;
      const peakDrawSrc = infHoldActive && infHoldDrawBuf ? infHoldDrawBuf : traceBuf;

      const cands: Array<{ px: number; freq: number; level: number; drawLevel: number }> = [];
      let i = 1;
      while (i < dataWidth - 1) {
        if (peakSrc[i] > peakSrc[i - 1]) {
          let j = i;
          while (j + 1 < dataWidth && peakSrc[j + 1] === peakSrc[i]) j++;
          if (j + 1 < dataWidth && peakSrc[j + 1] < peakSrc[i]) {
            const c = Math.floor((i + j) / 2);
            const drawLvl = peakDrawSrc[c];
            const peakSnr =
              infHoldActive && display.normalizeSpectrum && infScreenHoldRef.current
                ? Math.max(peakSrc[i] - noiseBuf[c], infScreenHoldRef.current[c])
                : peakSrc[i] - noiseBuf[c];
            const passesLine = !peakLineEnabled || drawLvl >= peakLevelDb;
            if (peakSnr >= display.peakThresholdDb && drawLvl >= fftMin && passesLine) {
              cands.push({
                px: c,
                freq: lowerFreq + (c + 0.5) * pxHz,
                level: peakSrc[i],
                drawLevel: drawLvl,
              });
            }
          }
          i = j + 1;
        } else {
          i++;
        }
      }

      const tolHz = Math.max(4 * pxHz, binHz * 2.5, 500);
      for (const pc of cands) {
        let match: StickyPeak | null = null;
        let bestDist = Infinity;
        for (const sp of stickyPeaksRef.current) {
          const dist = Math.abs(sp.freq - pc.freq);
          if (dist <= tolHz && dist < bestDist) {
            bestDist = dist;
            match = sp;
          }
        }
        if (match) {
          if (peakLabelMaxHold) {
            if (pc.level > match.level) {
              match.level = pc.level;
              match.freq = pc.freq;
            }
            if (pc.drawLevel > match.drawLevel) {
              match.drawLevel = pc.drawLevel;
            }
            match.lastMs = nowMs;
          } else {
            match.freq = pc.freq;
            match.level = pc.level;
            match.drawLevel = pc.drawLevel;
            match.lastMs = nowMs;
          }
        } else if (stickyPeaksRef.current.length < 64) {
          stickyPeaksRef.current.push({
            freq: pc.freq,
            level: pc.level,
            drawLevel: pc.drawLevel,
            lastMs: nowMs,
          });
        } else if (peakLabelMaxHold) {
          let weakestIdx = -1;
          let weakestLvl = pc.level;
          for (let si = 0; si < stickyPeaksRef.current.length; si++) {
            if (stickyPeaksRef.current[si].level < weakestLvl) {
              weakestLvl = stickyPeaksRef.current[si].level;
              weakestIdx = si;
            }
          }
          if (weakestIdx >= 0) {
            stickyPeaksRef.current[weakestIdx] = {
              freq: pc.freq,
              level: pc.level,
              drawLevel: pc.drawLevel,
              lastMs: nowMs,
            };
          }
        }
      }

      if (!peakLabelMaxHold) {
        stickyPeaksRef.current = stickyPeaksRef.current.filter((sp) => nowMs - sp.lastMs < 1500);
      }

      const drawList = stickyPeaksRef.current
        .filter((sp) => {
          if (sp.freq < lowerFreq || sp.freq > upperFreq) return false;
          if (sp.drawLevel < fftMin) return false;
          if (peakLineEnabled && sp.drawLevel < peakLevelDb) return false;
          return true;
        })
        .sort((a, b) => b.level - a.level);

      const placed: Array<{ cx: number; w: number }> = [];
      ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      for (const pc of drawList.slice(0, 32)) {
        if (placed.length >= 10) break;
        const x = fftMinX + (pc.freq - lowerFreq) * horizScale;
        const yPeak = Math.max(fftMinY + 2, Math.min(fftMaxY, fftMaxY - (pc.drawLevel - fftMin) * scaleFactor));
        const label = `${formatPeakFreq(pc.freq, resHz)} · ${pc.level.toFixed(1)}dB`;
        const w = ctx.measureText(label).width + 10;
        const cx = Math.max(fftMinX + w / 2 + 2, Math.min(fftMaxX - w / 2 - 2, x));

        if (placed.some((p) => Math.abs(p.cx - cx) < (p.w + w) / 2 + 4)) continue;
        placed.push({ cx, w });

        const boxY = Math.max(fftMinY + 20, yPeak - 20);
        if (peakLabelMaxHold) {
          ctx.fillStyle = '#fbbf24';
          ctx.fillRect(x - 3, yPeak - 1.5, 6, 3);
        }
        ctx.strokeStyle = 'rgba(255, 220, 80, 0.75)';
        ctx.beginPath();
        ctx.moveTo(x, yPeak);
        ctx.lineTo(cx, boxY + 8);
        ctx.stroke();

        ctx.fillStyle = 'rgba(15, 20, 28, 0.86)';
        ctx.fillRect(cx - w / 2, boxY - 8, w, 15);
        ctx.strokeStyle = 'rgba(255, 220, 80, 0.55)';
        ctx.strokeRect(cx - w / 2, boxY - 8, w, 15);

        ctx.fillStyle = '#fde68a';
        ctx.fillText(label, cx, boxY - 0.5);
      }
    }

    // Band Plan Overlay
    if (bandPlanEnabled && bandPlan) {
      const barH = 14;
      const barY = bandPlanPos === 'Top' ? fftMinY + 1 : fftMaxY - barH - 1;
      ctx.font = '10px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      for (const band of bandPlan.bands) {
        if (band.end < lowerFreq || band.start > upperFreq) continue;
        const x1 = Math.max(fftMinX, fftMinX + (band.start - lowerFreq) * horizScale);
        const x2 = Math.min(fftMaxX, fftMinX + (band.end - lowerFreq) * horizScale);
        const bw = x2 - x1;
        if (bw < 2) continue;

        const col = DEFAULT_BAND_COLORS[band.type] ?? '#64748b';
        ctx.fillStyle = col;
        ctx.globalAlpha = 0.28;
        ctx.fillRect(x1, barY, bw, barH);
        ctx.globalAlpha = 0.9;
        ctx.strokeStyle = col;
        ctx.strokeRect(x1, barY, bw, barH);
        ctx.globalAlpha = 1.0;

        if (bw > 44) {
          ctx.fillStyle = textCol;
          ctx.fillText(band.name, (x1 + x2) / 2, barY + barH / 2, bw - 6);
        }
      }
    }

    // Waterfall Image
    if (display.showWaterfall && wfHeight > 4 && wfCanvasRef.current) {
      ctx.drawImage(wfCanvasRef.current, 0, 0, dataWidth, Math.min(WATERFALL_ROWS, wfHeight), fftMinX, wfTop, dataWidth, wfHeight);
      if (accuracyZones.length > 0) {
        ctx.fillStyle = 'rgba(3, 6, 12, 0.30)';
        for (const az of accuracyZones) {
          ctx.fillRect(az.zx1, wfTop, az.zw, wfHeight);
        }
      }
      // Splitter line
      ctx.fillStyle = 'rgba(120,130,150,0.45)';
      ctx.fillRect(fftMinX, wfTop - 2, dataWidth, 2);
    }

    // VFO Passband & Red Carrier Line (across FFT + Waterfall)
    if (radioEnabled) {
      const vfoLowerOff = vfoMode === 'USB' ? vfoOffset : vfoMode === 'LSB' ? vfoOffset - vfoBandwidth : vfoOffset - vfoBandwidth / 2;
      const vfoUpperOff = vfoMode === 'USB' ? vfoOffset + vfoBandwidth : vfoMode === 'LSB' ? vfoOffset : vfoOffset + vfoBandwidth / 2;

      const vfoCenterX = fftMinX + (centerFreq + vfoOffset - lowerFreq) * horizScale;
      const vfoLeftX = Math.max(fftMinX, fftMinX + (centerFreq + vfoLowerOff - lowerFreq) * horizScale);
      const vfoRightX = Math.min(fftMaxX, fftMinX + (centerFreq + vfoUpperOff - lowerFreq) * horizScale);
      const vfoRectW = Math.max(2, vfoRightX - vfoLeftX);

      ctx.fillStyle = vfoColor;
      ctx.globalAlpha = 0.24;
      ctx.fillRect(vfoLeftX, fftMinY, vfoRectW, fftPlotH);
      if (display.showWaterfall) {
        ctx.fillRect(vfoLeftX, wfTop, vfoRectW, wfHeight);
      }
      ctx.globalAlpha = 1.0;

      if (vfoCenterX >= fftMinX && vfoCenterX <= fftMaxX) {
        ctx.strokeStyle = '#ff2b2b';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(vfoCenterX, fftMinY);
        ctx.lineTo(vfoCenterX, fftMaxY);
        if (display.showWaterfall) {
          ctx.moveTo(vfoCenterX, wfTop);
          ctx.lineTo(vfoCenterX, wfTop + wfHeight);
        }
        ctx.stroke();
      }
    }

    // Bookmarks on FFT
    const hitboxes: Array<{ x1: number; y1: number; x2: number; y2: number; bm: Bookmark }> = [];
    if (bookmarkDispMode !== 'Off') {
      ctx.font = '10px sans-serif';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      for (const item of bookmarks) {
        const f = item.bm.frequency;
        if (f < lowerFreq || f > upperFreq) continue;
        const bx = fftMinX + (f - lowerFreq) * horizScale;
        const by = bookmarkDispMode === 'Top' ? fftMinY + 22 : fftMaxY - 18;
        const tw = ctx.measureText(item.name).width + 10;
        const x1 = Math.min(fftMaxX - tw - 2, Math.max(fftMinX + 2, bx));

        ctx.strokeStyle = 'rgba(255, 196, 0, 0.7)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(bx, fftMinY);
        ctx.lineTo(bx, fftMaxY);
        ctx.stroke();

        ctx.fillStyle = 'rgba(245, 158, 11, 0.88)';
        ctx.fillRect(x1, by - 8, tw, 15);
        ctx.fillStyle = '#111827';
        ctx.fillText(item.name, x1 + 5, by - 0.5);
        hitboxes.push({ x1, y1: by - 8, x2: x1 + tw, y2: by + 7, bm: item.bm });
      }
    }
    bookmarkHitboxesRef.current = hitboxes;

    // Oscilloscope X-Axis Frequency Cursors (M1, M2, Δf)
    const cHitboxes: typeof cursorHitboxesRef.current = [];
    const cursorSpecs: Array<{
      id: 'cursor1' | 'cursor2';
      tag: 'M1' | 'M2';
      freq: number;
      lineCol: string;
      bgCol: string;
      borderCol: string;
    }> = [];
    if (cursor1Freq !== null) {
      cursorSpecs.push({
        id: 'cursor1',
        tag: 'M1',
        freq: cursor1Freq,
        lineCol: '#34d399',
        bgCol: 'rgba(6, 78, 59, 0.54)',
        borderCol: 'rgba(52, 211, 153, 0.85)',
      });
    }
    if (cursor2Freq !== null) {
      cursorSpecs.push({
        id: 'cursor2',
        tag: 'M2',
        freq: cursor2Freq,
        lineCol: '#fb923c',
        bgCol: 'rgba(124, 45, 18, 0.54)',
        borderCol: 'rgba(251, 146, 60, 0.85)',
      });
    }

    const cursorReadouts: Array<{
      tag: 'M1' | 'M2';
      freq: number;
      db: number;
      col: string;
      offscreen: boolean;
    }> = [];

    // Shaded delta span between M1 and M2
    dfBridgeHitboxRef.current = null;
    if (cursor1Freq !== null && cursor2Freq !== null) {
      const rawX1 = fftMinX + (cursor1Freq - lowerFreq) * horizScale;
      const rawX2 = fftMinX + (cursor2Freq - lowerFreq) * horizScale;
      const sx1 = Math.max(fftMinX, Math.min(fftMaxX, Math.min(rawX1, rawX2)));
      const sx2 = Math.max(fftMinX, Math.min(fftMaxX, Math.max(rawX1, rawX2)));
      if (sx2 - sx1 >= 1) {
        ctx.fillStyle = cursorsLocked ? 'rgba(251, 191, 36, 0.06)' : 'rgba(255, 255, 255, 0.045)';
        ctx.fillRect(sx1, fftMinY, sx2 - sx1, fftPlotH);
      }

      // Draw delta bridge bar if both markers or span are reasonably visible
      const spanPx = sx2 - sx1;
      if (spanPx >= 48) {
        const bridgeY = fftMaxY - 14;
        ctx.strokeStyle = cursorsLocked ? 'rgba(251, 191, 36, 0.75)' : 'rgba(226, 232, 240, 0.65)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(sx1, bridgeY);
        ctx.lineTo(sx2, bridgeY);
        ctx.stroke();

        const dfLabel = `${cursorsLocked ? '🔒 ' : ''}Δf ${formatFreqCompact(Math.abs(cursor2Freq - cursor1Freq), viewBandwidth)}`;
        ctx.font = 'bold 10px ui-monospace, SFMono-Regular, Menlo, monospace';
        const dw = ctx.measureText(dfLabel).width + 10;
        const dcx = (sx1 + sx2) / 2;
        if (spanPx >= dw + 10) {
          ctx.fillStyle = 'rgba(15, 23, 42, 0.56)';
          ctx.fillRect(dcx - dw / 2, bridgeY - 8, dw, 16);
          ctx.strokeStyle = cursorsLocked ? 'rgba(251, 191, 36, 0.8)' : 'rgba(148, 163, 184, 0.55)';
          ctx.strokeRect(dcx - dw / 2, bridgeY - 8, dw, 16);
          ctx.save();
          ctx.shadowColor = 'rgba(0, 0, 0, 0.75)';
          ctx.shadowBlur = 2;
          ctx.fillStyle = cursorsLocked ? '#fde68a' : '#f8fafc';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(dfLabel, dcx, bridgeY);
          ctx.restore();
          if (cursorsLocked) {
            dfBridgeHitboxRef.current = { x1: dcx - dw / 2, y1: bridgeY - 8, x2: dcx + dw / 2, y2: bridgeY + 8 };
          }
        }
      }
    }

    const baseBadgeY = bandPlanEnabled && bandPlanPos === 'Top' ? fftMinY + 20 : fftMinY + 6;
    const placedBadges: Array<{ x1: number; x2: number; y: number }> = [];

    for (const cs of cursorSpecs) {
      const freq = cs.freq;
      // Sample dB at cursor frequency (prefer locked/held trace when active, else live trace)
      const relPx = ((freq - lowerFreq) / viewBandwidth) * dataWidth;
      const pxClamped = Math.max(0, Math.min(dataWidth - 1, Math.round(relPx)));
      const sampleDb =
        infHoldActive && infHoldDrawBuf
          ? infHoldDrawBuf[pxClamped]
          : anyHoldActive && holdDrawBuf
            ? holdDrawBuf[pxClamped]
            : traceBuf[pxClamped];

      const isOffscreen = freq < lowerFreq || freq > upperFreq;
      cursorReadouts.push({ tag: cs.tag, freq, db: sampleDb, col: cs.lineCol, offscreen: isOffscreen });

      if (isOffscreen) {
        // Off-screen edge indicator button
        const isLeft = freq < lowerFreq;
        const label = isLeft ? `◀ ${cs.tag}` : `${cs.tag} ▶`;
        ctx.font = 'bold 10px ui-monospace, SFMono-Regular, Menlo, monospace';
        const bw = ctx.measureText(label).width + 10;
        const bx = isLeft ? fftMinX + 4 : fftMaxX - bw - 4;
        let by = baseBadgeY;
        for (const pb of placedBadges) {
          if (Math.abs(pb.y - by) < 20 && bx < pb.x2 + 4 && bx + bw + 4 > pb.x1) {
            by = pb.y + 21;
          }
        }
        placedBadges.push({ x1: bx, x2: bx + bw, y: by });

        ctx.fillStyle = cs.bgCol;
        ctx.fillRect(bx, by, bw, 18);
        ctx.strokeStyle = cs.borderCol;
        ctx.lineWidth = 1;
        ctx.strokeRect(bx, by, bw, 18);
        ctx.save();
        ctx.shadowColor = 'rgba(0, 0, 0, 0.75)';
        ctx.shadowBlur = 2;
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, bx + bw / 2, by + 9);
        ctx.restore();

        cHitboxes.push({
          id: cs.id,
          cx: isLeft ? fftMinX : fftMaxX,
          badgeX1: bx,
          badgeY1: by,
          badgeX2: bx + bw,
          badgeY2: by + 18,
          offscreen: true,
        });
        continue;
      }

      const cx = fftMinX + (freq - lowerFreq) * horizScale;

      // Vertical dashed oscilloscope cursor line
      ctx.save();
      ctx.strokeStyle = cs.lineCol;
      ctx.lineWidth = 1.6;
      ctx.setLineDash([5, 3]);
      ctx.beginPath();
      ctx.moveTo(cx, fftMinY);
      ctx.lineTo(cx, fftMaxY);
      ctx.stroke();
      if (display.showWaterfall && wfHeight > 4) {
        ctx.globalAlpha = 0.5;
        ctx.beginPath();
        ctx.moveTo(cx, wfTop);
        ctx.lineTo(cx, wfTop + wfHeight);
        ctx.stroke();
      }
      ctx.restore();

      // Intersection marker dot on trace / held max
      const yDot = Math.max(fftMinY + 3, Math.min(fftMaxY - 3, fftMaxY - (sampleDb - fftMin) * scaleFactor));
      ctx.fillStyle = cs.lineCol;
      ctx.beginPath();
      ctx.arc(cx, yDot, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#090d16';
      ctx.lineWidth = 1.2;
      ctx.stroke();

      // Draggable frequency badge directly over the cursor line
      const badgeLabel = `${cs.tag}: ${formatFreqCompact(freq, viewBandwidth)} · ${sampleDb.toFixed(1)}dB`;
      ctx.font = 'bold 10px ui-monospace, SFMono-Regular, Menlo, monospace';
      const bw = ctx.measureText(badgeLabel).width + 12;
      const bh = 18;
      const bx = Math.max(fftMinX + 2, Math.min(fftMaxX - bw - 2, cx - bw / 2));
      let by = baseBadgeY;
      for (const pb of placedBadges) {
        if (Math.abs(pb.y - by) < bh + 2 && bx < pb.x2 + 4 && bx + bw + 4 > pb.x1) {
          by = pb.y + bh + 3;
        }
      }
      placedBadges.push({ x1: bx, x2: bx + bw, y: by });

      ctx.fillStyle = cs.bgCol;
      ctx.fillRect(bx, by, bw, bh);
      ctx.strokeStyle = cs.borderCol;
      ctx.lineWidth = 1;
      ctx.strokeRect(bx, by, bw, bh);
      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.75)';
      ctx.shadowBlur = 2;
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(badgeLabel, bx + bw / 2, by + bh / 2);
      ctx.restore();

      cHitboxes.push({
        id: cs.id,
        cx,
        badgeX1: bx,
        badgeY1: by,
        badgeX2: bx + bw,
        badgeY2: by + bh,
      });
    }
    cursorHitboxesRef.current = cHitboxes;

    // Oscilloscope Measurement Summary Card (only unique info: off-screen markers and Δf / ΔL)
    if (cursorReadouts.length > 0) {
      ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
      const lines: Array<{ text: string; color: string }> = [];
      for (const r of cursorReadouts) {
        if (!r.offscreen) continue;
        lines.push({
          text: `${r.tag}  ${formatFreqCompact(r.freq, viewBandwidth).padEnd(11, ' ')}  ${r.db.toFixed(1)} dB`,
          color: r.col,
        });
      }
      if (cursorReadouts.length === 2) {
        const f1 = cursorReadouts[0].freq;
        const f2 = cursorReadouts[1].freq;
        const d1 = cursorReadouts[0].db;
        const d2 = cursorReadouts[1].db;
        const df = Math.abs(f2 - f1);
        const dl = d2 - d1;
        lines.push({
          text: `${cursorsLocked ? '🔒 ' : ''}Δf  ${formatFreqCompact(df, viewBandwidth)}  (${formatPeriodFromHz(df)})`,
          color: cursorsLocked ? '#fcd34d' : '#f8fafc',
        });
        lines.push({
          text: `ΔL  ${dl >= 0 ? '+' : ''}${dl.toFixed(1)} dB${
            f1 > 0 && f2 > 0
              ? ` · ×${(Math.max(f1, f2) / Math.min(f1, f2)).toFixed(2)}`
              : ''
          }`,
          color: '#cbd5e1',
        });
      }

      if (lines.length > 0) {
        let maxW = 0;
        for (const l of lines) {
          maxW = Math.max(maxW, ctx.measureText(l.text).width);
        }
        const cardW = maxW + 16;
        const cardH = lines.length * 15 + 10;
        const cardX = fftMinX + 8;
        // Place cleanly below any overlapping top cursor / offscreen badges
        let cardY = baseBadgeY;
        for (const pb of placedBadges) {
          if (pb.x1 < cardX + cardW + 4 && pb.x2 + 4 > cardX && pb.y < cardY + cardH && pb.y + 18 > cardY) {
            cardY = Math.min(fftMaxY - cardH - 6, pb.y + 22);
          }
        }

        ctx.fillStyle = 'rgba(9, 13, 22, 0.56)';
        ctx.fillRect(cardX, cardY, cardW, cardH);
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
        ctx.lineWidth = 1;
        ctx.strokeRect(cardX, cardY, cardW, cardH);

        ctx.save();
        ctx.shadowColor = 'rgba(0, 0, 0, 0.75)';
        ctx.shadowBlur = 2;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        for (let li = 0; li < lines.length; li++) {
          ctx.fillStyle = lines[li].color;
          ctx.fillText(lines[li].text, cardX + 8, cardY + 6 + li * 15);
        }
        ctx.restore();
      }
    }

    // FFT Axes borders
    ctx.strokeStyle = textCol;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(fftMinX, fftMinY);
    ctx.lineTo(fftMinX, fftMaxY);
    ctx.lineTo(fftMaxX, fftMaxY);
    ctx.stroke();

    ctx.restore();
    onRenderTimeRef.current?.(performance.now() - t0);
  }, [
    rawFFT,
    fftSerial,
    dims,
    clampedFftAreaH,
    centerFreq,
    sampleRate,
    viewBandwidth,
    viewOffset,
    fftMin,
    fftMax,
    vfoOffset,
    vfoBandwidth,
    vfoMode,
    vfoColor,
    radioEnabled,
    display,
    theme,
    bandPlan,
    bandPlanEnabled,
    bandPlanPos,
    bookmarks,
    bookmarkDispMode,
    dataWidth,
    fftPlotH,
    wfTop,
    wfHeight,
    lowerFreq,
    upperFreq,
    holdResetSerial,
    cursor1Freq,
    cursor2Freq,
    cursorsLocked,
    baselineOverlay,
    showAccuracyZones,
    hoverPeakThresh,
    draggingPeakThresh,
  ]);

  const clampViewOffset = (off: number) => {
    const halfMax = Math.max(0, (sampleRate - viewBandwidth) / 2);
    return Math.max(-halfMax, Math.min(halfMax, off));
  };

  const getCanvasCoords = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const sx = rect.width > 0 ? dims.width / rect.width : 1;
    const sy = rect.height > 0 ? dims.height / rect.height : 1;
    return {
      x: (clientX - rect.left) * sx,
      y: (clientY - rect.top) * sy,
    };
  };

  const applyDragAtClientPos = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    const drag = dragRef.current;
    if (!canvas || !drag) return;
    const { x, y } = getCanvasCoords(clientX, clientY);
    const fftMinX = AXIS_LEFT;
    const dx = x - drag.startX;
    const dy = y - drag.startY;

    if (drag.type === 'cursor1' || drag.type === 'cursor2' || drag.type === 'cursorPair') {
      const minVis = Math.max(0, lowerFreq);
      const maxVis = upperFreq;
      const rawFreq = lowerFreq + ((x - fftMinX) / dataWidth) * viewBandwidth;

      if (drag.pairDelta !== undefined) {
        const delta = drag.pairDelta;
        const visSpan = maxVis - minVis;
        let f1: number;
        let f2: number;
        if (Math.abs(delta) <= visSpan) {
          const desiredF1 =
            drag.type === 'cursor1'
              ? rawFreq
              : drag.type === 'cursor2'
                ? rawFreq - delta
                : rawFreq + drag.initVal;
          const f1Min = minVis + Math.max(0, -delta);
          const f1Max = maxVis - Math.max(0, delta);
          f1 = Math.max(f1Min, Math.min(f1Max, desiredF1));
          f2 = f1 + delta;
        } else if (drag.type === 'cursor2') {
          f2 = Math.max(minVis, Math.min(maxVis, rawFreq));
          if (f2 - delta < 0) f2 = delta;
          f1 = f2 - delta;
        } else {
          const desiredF1 = drag.type === 'cursor1' ? rawFreq : rawFreq + drag.initVal;
          f1 = Math.max(minVis, Math.min(maxVis, desiredF1));
          if (f1 + delta < 0) f1 = -delta;
          f2 = f1 + delta;
        }
        if (onChangeCursorPair) {
          onChangeCursorPair(f1, f2);
        } else {
          onChangeCursor1?.(f1);
          onChangeCursor2?.(f2);
        }
      } else {
        const clampedFreq = Math.max(minVis, Math.min(maxVis, rawFreq));
        if (drag.type === 'cursor1') onChangeCursor1?.(clampedFreq);
        else if (drag.type === 'cursor2') onChangeCursor2?.(clampedFreq);
      }
    } else if (drag.type === 'peakThresh') {
      const fftMinY = 6;
      const clampedY = Math.max(fftMinY, Math.min(fftMinY + fftPlotH, y));
      const newDb = fftMax - ((clampedY - fftMinY) / fftPlotH) * (fftMax - fftMin);
      const snappedDb = Math.round(Math.max(fftMin, Math.min(fftMax, newDb)) * 2) / 2;
      onChangePeakLevelDb?.(snappedDb);
    } else if (drag.type === 'splitter') {
      setFftAreaHeight(Math.max(120, Math.min(dims.height - 90, drag.initVal + dy)));
    } else if (drag.type === 'freqScale') {
      const df = (dx / dataWidth) * viewBandwidth;
      onSetCenterFreq(Math.max(0, drag.initVal - df));
    } else if (drag.type === 'panView') {
      const df = (dx / dataWidth) * viewBandwidth;
      onSetViewOffset(clampViewOffset(drag.initVal - df));
    } else if (drag.type === 'vfo') {
      if (tuningMode === 'center') {
        const df = (dx / dataWidth) * viewBandwidth;
        onSetCenterFreq(Math.max(0, drag.initVal - df));
      } else {
        const freq = lowerFreq + ((x - fftMinX) / dataWidth) * viewBandwidth;
        onTuneVfo(freq);
      }
    } else if (drag.type === 'leftBw' || drag.type === 'rightBw') {
      const df = (dx / dataWidth) * viewBandwidth;
      const sign = drag.type === 'rightBw' ? 1 : -1;
      const mult = vfoMode === 'USB' || vfoMode === 'LSB' ? 1 : 2;
      onSetVfoBandwidth(Math.max(200, Math.min(250000, drag.initVal + sign * df * mult)));
    }
  };

  const applyDragRef = useRef(applyDragAtClientPos);
  applyDragRef.current = applyDragAtClientPos;

  const applyPinchAtTouches = (t1: Touch, t2: Touch) => {
    const pinch = pinchRef.current;
    if (!pinch || dataWidth <= 0) return;
    const p1 = getCanvasCoords(t1.clientX, t1.clientY);
    const p2 = getCanvasCoords(t2.clientX, t2.clientY);
    const dist = Math.max(12, Math.hypot(p2.x - p1.x, p2.y - p1.y));
    const ratio = pinch.startDist / dist;
    const nextBw = Math.max(1000, Math.min(sampleRate, pinch.startViewBw * ratio));
    const midX = (p1.x + p2.x) / 2;
    const relX = Math.max(0, Math.min(1, (midX - AXIS_LEFT) / dataWidth));
    const desiredOff = pinch.anchorFreq - centerFreq + (0.5 - relX) * nextBw;
    const halfMax = Math.max(0, (sampleRate - nextBw) / 2);
    const clampedOff = Math.max(-halfMax, Math.min(halfMax, desiredOff));
    onUpdateZoom(nextBw);
    onSetViewOffset(clampedOff);
  };

  const applyPinchRef = useRef(applyPinchAtTouches);
  applyPinchRef.current = applyPinchAtTouches;

  useEffect(() => {
    const onWinMove = (ev: MouseEvent) => {
      if (!dragRef.current) return;
      if (dragRef.current.type === 'peakThresh') {
        ev.preventDefault();
      }
      applyDragRef.current(ev.clientX, ev.clientY);
    };
    const onWinTouchMove = (ev: TouchEvent) => {
      if (ev.touches.length === 2 && pinchRef.current) {
        lastTouchMsRef.current = performance.now();
        ev.preventDefault();
        applyPinchRef.current(ev.touches[0], ev.touches[1]);
        return;
      }
      if (!dragRef.current || ev.touches.length !== 1) return;
      lastTouchMsRef.current = performance.now();
      ev.preventDefault();
      applyDragRef.current(ev.touches[0].clientX, ev.touches[0].clientY);
    };
    const onWinUp = () => {
      if (dragRef.current?.type === 'peakThresh') {
        setDraggingPeakThresh(false);
      }
      dragRef.current = null;
    };
    const onWinTouchEnd = (ev: TouchEvent) => {
      lastTouchMsRef.current = performance.now();
      if (ev.touches.length < 2) {
        pinchRef.current = null;
      }
      if (ev.touches.length === 0) {
        onWinUp();
      }
    };
    window.addEventListener('mousemove', onWinMove);
    window.addEventListener('mouseup', onWinUp);
    window.addEventListener('touchmove', onWinTouchMove, { passive: false });
    window.addEventListener('touchend', onWinTouchEnd);
    window.addEventListener('touchcancel', onWinTouchEnd);
    return () => {
      window.removeEventListener('mousemove', onWinMove);
      window.removeEventListener('mouseup', onWinUp);
      window.removeEventListener('touchmove', onWinTouchMove);
      window.removeEventListener('touchend', onWinTouchEnd);
      window.removeEventListener('touchcancel', onWinTouchEnd);
    };
  }, []);

  const startDragAt = (
    x: number,
    y: number,
    options: { isTouch: boolean; button?: number; shiftKey?: boolean; preventDefault?: () => void }
  ) => {
    const { isTouch, button = 0, shiftKey = false, preventDefault } = options;
    const fftMinX = AXIS_LEFT;
    const fftMinY = 6;
    const fftMaxY = fftMinY + fftPlotH;
    const lineTol = isTouch ? 18 : 12;
    const cursorLineTol = isTouch ? 16 : 8;
    const bwEdgeTol = isTouch ? 14 : 5;

    // Check green peak threshold pill on Y-axis first
    const pth = peakThreshHitboxRef.current;
    if (pth && x >= pth.pillX1 && x <= pth.pillX2 && y >= pth.pillY1 && y <= pth.pillY2) {
      preventDefault?.();
      dragRef.current = { type: 'peakThresh', startX: x, startY: y, initVal: display.peakLevelDb ?? -50 };
      setDraggingPeakThresh(true);
      return;
    }

    // Check oscilloscope cursor handles/lines
    const pairReady = cursorsLocked && cursor1Freq !== null && cursor2Freq !== null;
    for (const ch of cursorHitboxesRef.current) {
      const pad = isTouch ? 6 : 0;
      const inBadge =
        x >= ch.badgeX1 - pad && x <= ch.badgeX2 + pad && y >= ch.badgeY1 - pad && y <= ch.badgeY2 + pad;
      if (ch.offscreen) {
        if (inBadge) {
          const broughtFreq = Math.max(0, lowerFreq + viewBandwidth * (ch.id === 'cursor1' ? 0.35 : 0.65));
          if (pairReady) {
            const delta = cursor2Freq - cursor1Freq;
            let f1 = ch.id === 'cursor1' ? broughtFreq : broughtFreq - delta;
            if (f1 < 0) f1 = 0;
            if (f1 + delta < 0) f1 = -delta;
            const f2 = f1 + delta;
            if (onChangeCursorPair) onChangeCursorPair(f1, f2);
            else {
              onChangeCursor1?.(f1);
              onChangeCursor2?.(f2);
            }
          } else {
            if (ch.id === 'cursor1') onChangeCursor1?.(broughtFreq);
            else onChangeCursor2?.(broughtFreq);
          }
          return;
        }
        continue;
      }
      const nearLine = Math.abs(x - ch.cx) <= cursorLineTol && y >= fftMinY && y <= fftMaxY;
      if (inBadge || nearLine) {
        dragRef.current = {
          type: ch.id,
          startX: x,
          startY: y,
          initVal: ch.id === 'cursor1' ? (cursor1Freq ?? lowerFreq) : (cursor2Freq ?? lowerFreq),
          pairDelta: pairReady ? cursor2Freq - cursor1Freq : undefined,
        };
        return;
      }
    }

    // Drag locked Δf bridge pill to move both markers together
    const dbh = dfBridgeHitboxRef.current;
    if (pairReady && dbh && x >= dbh.x1 && x <= dbh.x2 && y >= dbh.y1 && y <= dbh.y2) {
      const clickFreq = lowerFreq + ((x - fftMinX) / dataWidth) * viewBandwidth;
      dragRef.current = {
        type: 'cursorPair',
        startX: x,
        startY: y,
        initVal: cursor1Freq - clickFreq,
        pairDelta: cursor2Freq - cursor1Freq,
      };
      return;
    }

    // Drag green peak threshold line anywhere across spectrum plot (takes priority over bookmarks)
    if (pth && pth.inPlot && x >= fftMinX && x <= fftMinX + dataWidth && Math.abs(y - pth.lineY) <= lineTol) {
      preventDefault?.();
      dragRef.current = { type: 'peakThresh', startX: x, startY: y, initVal: display.peakLevelDb ?? -50 };
      setDraggingPeakThresh(true);
      return;
    }

    // Check bookmark click
    for (const hb of bookmarkHitboxesRef.current) {
      if (x >= hb.x1 && x <= hb.x2 && y >= hb.y1 && y <= hb.y2) {
        onSelectBookmark(hb.bm);
        return;
      }
    }

    // Frequency scale drag (pans viewOffset in baseband audio mode, tunes centerFreq in RF mode).
    // Checked before the splitter so the entire ruler bar (plus a slight touch margin above it)
    // reliably pans/tunes instead of accidentally resizing the waterfall.
    const scaleTop = isTouch ? fftMaxY - 8 : fftMaxY;
    const scaleBottom = fftMaxY + AXIS_BOTTOM;
    if (y >= scaleTop && y <= scaleBottom && x >= fftMinX) {
      if (basebandAudioMode) {
        dragRef.current = { type: 'panView', startX: x, startY: y, initVal: viewOffset };
      } else {
        dragRef.current = { type: 'freqScale', startX: x, startY: y, initVal: centerFreq };
      }
      return;
    }

    // Splitter drag (just below the frequency ruler bar, at the top edge of the waterfall)
    const splitterBottom = isTouch ? wfTop + 12 : wfTop + 6;
    if (display.showWaterfall && y > scaleBottom && y <= splitterBottom && x >= fftMinX) {
      dragRef.current = { type: 'splitter', startX: x, startY: y, initVal: clampedFftAreaH };
      return;
    }

    if (x < fftMinX) return;

    // Green zone: waterfall area strictly pans the zoomed view (viewOffset) without moving centerFreq.
    // On touch, dragging inside the waterfall never retunes VFO or local oscillator; with mouse,
    // panning takes over whenever zoomed in (or right-click / Shift).
    const inWaterfall = display.showWaterfall && y > splitterBottom;
    if (inWaterfall && (isTouch || viewBandwidth < sampleRate || button === 2 || shiftKey)) {
      if (viewBandwidth < sampleRate) {
        dragRef.current = { type: 'panView', startX: x, startY: y, initVal: viewOffset };
      }
      return;
    }

    if (!radioEnabled) {
      if (button === 2 || shiftKey || viewBandwidth < sampleRate) {
        dragRef.current = { type: 'panView', startX: x, startY: y, initVal: viewOffset };
      }
      return;
    }

    const horizScale = dataWidth / viewBandwidth;
    const vfoLowerOff = vfoMode === 'USB' ? vfoOffset : vfoMode === 'LSB' ? vfoOffset - vfoBandwidth : vfoOffset - vfoBandwidth / 2;
    const vfoUpperOff = vfoMode === 'USB' ? vfoOffset + vfoBandwidth : vfoMode === 'LSB' ? vfoOffset : vfoOffset + vfoBandwidth / 2;
    const vfoLeftX = fftMinX + (centerFreq + vfoLowerOff - lowerFreq) * horizScale;
    const vfoRightX = fftMinX + (centerFreq + vfoUpperOff - lowerFreq) * horizScale;

    if (Math.abs(x - vfoLeftX) <= bwEdgeTol && vfoMode !== 'USB') {
      dragRef.current = { type: 'leftBw', startX: x, startY: y, initVal: vfoBandwidth };
      return;
    }
    if (Math.abs(x - vfoRightX) <= bwEdgeTol && vfoMode !== 'LSB') {
      dragRef.current = { type: 'rightBw', startX: x, startY: y, initVal: vfoBandwidth };
      return;
    }

    // Right click or Shift+drag pans viewOffset
    if (button === 2 || shiftKey) {
      dragRef.current = { type: 'panView', startX: x, startY: y, initVal: viewOffset };
      return;
    }

    // Tune VFO to clicked frequency
    const clickedFreq = lowerFreq + ((x - fftMinX) / dataWidth) * viewBandwidth;
    onTuneVfo(clickedFreq);
    dragRef.current = { type: 'vfo', startX: x, startY: y, initVal: clickedFreq };
  };

  const handleTouchStart = (e: React.TouchEvent<HTMLCanvasElement>) => {
    lastTouchMsRef.current = performance.now();
    if (e.touches.length === 2) {
      if (dragRef.current?.type === 'peakThresh') {
        setDraggingPeakThresh(false);
      }
      dragRef.current = null;
      const p1 = getCanvasCoords(e.touches[0].clientX, e.touches[0].clientY);
      const p2 = getCanvasCoords(e.touches[1].clientX, e.touches[1].clientY);
      const startDist = Math.max(12, Math.hypot(p2.x - p1.x, p2.y - p1.y));
      const midX = (p1.x + p2.x) / 2;
      const relX = dataWidth > 0 ? Math.max(0, Math.min(1, (midX - AXIS_LEFT) / dataWidth)) : 0.5;
      pinchRef.current = {
        startDist,
        startViewBw: viewBandwidth,
        anchorFreq: lowerFreq + relX * viewBandwidth,
      };
      return;
    }
    if (e.touches.length !== 1) {
      pinchRef.current = null;
      if (dragRef.current?.type === 'peakThresh') {
        setDraggingPeakThresh(false);
      }
      dragRef.current = null;
      return;
    }
    const { x, y } = getCanvasCoords(e.touches[0].clientX, e.touches[0].clientY);
    startDragAt(x, y, { isTouch: true });
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (performance.now() - lastTouchMsRef.current < 600) return;
    const { x, y } = getCanvasCoords(e.clientX, e.clientY);
    startDragAt(x, y, {
      isTouch: false,
      button: e.button,
      shiftKey: e.shiftKey,
      preventDefault: () => e.preventDefault(),
    });
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const { x, y } = getCanvasCoords(e.clientX, e.clientY);
    const fftMinX = AXIS_LEFT;
    const fftMinY = 6;
    const fftMaxY = fftMinY + fftPlotH;

    if (x >= fftMinX && x <= fftMinX + dataWidth && y >= fftMinY && y <= dims.height) {
      const freq = lowerFreq + ((x - fftMinX) / dataWidth) * viewBandwidth;
      const db = fftMax - ((Math.min(fftMaxY, Math.max(fftMinY, y)) - fftMinY) / fftPlotH) * (fftMax - fftMin);
      setHoverInfo({ freq, db });
    } else {
      setHoverInfo(null);
    }

    if (dragRef.current) return;

    // Update cursor style when hovering interactive handles
    const pth = peakThreshHitboxRef.current;
    const isOverThreshPill = Boolean(pth && x >= pth.pillX1 && x <= pth.pillX2 && y >= pth.pillY1 && y <= pth.pillY2);
    const isOverThreshLine = Boolean(pth && pth.inPlot && x >= fftMinX && x <= fftMinX + dataWidth && Math.abs(y - pth.lineY) <= 12);

    let nextStyle: 'crosshair' | 'ew-resize' | 'ns-resize' | 'pointer' = 'crosshair';
    if (isOverThreshPill) {
      nextStyle = 'ns-resize';
    } else {
      for (const ch of cursorHitboxesRef.current) {
        const inBadge = x >= ch.badgeX1 && x <= ch.badgeX2 && y >= ch.badgeY1 && y <= ch.badgeY2;
        if (ch.offscreen) {
          if (inBadge) {
            nextStyle = 'pointer';
            break;
          }
          continue;
        }
        if (inBadge || (Math.abs(x - ch.cx) <= 8 && y >= fftMinY && y <= fftMaxY)) {
          nextStyle = 'ew-resize';
          break;
        }
      }
    }
    if (nextStyle === 'crosshair') {
      const dbh = dfBridgeHitboxRef.current;
      if (cursorsLocked && dbh && x >= dbh.x1 && x <= dbh.x2 && y >= dbh.y1 && y <= dbh.y2) {
        nextStyle = 'ew-resize';
      }
    }
    if (nextStyle === 'crosshair') {
      if (isOverThreshLine) {
        nextStyle = 'ns-resize';
      } else if (y >= fftMaxY && y <= fftMaxY + AXIS_BOTTOM && x >= fftMinX) {
        nextStyle = 'ew-resize';
      } else if (display.showWaterfall && y > fftMaxY + AXIS_BOTTOM && y <= wfTop + 6 && x >= fftMinX) {
        nextStyle = 'ns-resize';
      } else if (viewBandwidth < sampleRate && x >= fftMinX && (!radioEnabled || (display.showWaterfall && y > wfTop + 6))) {
        nextStyle = 'ew-resize';
      }
    }
    const overThresh = isOverThreshPill || (nextStyle === 'ns-resize' && isOverThreshLine);
    setHoverPeakThresh((prev) => (prev === overThresh ? prev : overThresh));
    setHoverCursorStyle(nextStyle);
  };

  const handleMouseUp = () => {
    if (dragRef.current?.type === 'peakThresh') {
      setDraggingPeakThresh(false);
    }
    dragRef.current = null;
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      const factor = e.deltaY > 0 ? 1.15 : 0.87;
      const nextBw = Math.max(1000, Math.min(sampleRate, viewBandwidth * factor));
      onUpdateZoom(nextBw);
      return;
    }
    const { x, y } = getCanvasCoords(e.clientX, e.clientY);
    const pth = peakThreshHitboxRef.current;
    if (
      pth &&
      ((x >= pth.pillX1 && x <= pth.pillX2 && y >= pth.pillY1 && y <= pth.pillY2) ||
        (pth.inPlot && x >= AXIS_LEFT && x <= AXIS_LEFT + dataWidth && Math.abs(y - pth.lineY) <= 12))
    ) {
      const cur = display.peakLevelDb ?? -50;
      const step = e.shiftKey ? 5 : e.altKey ? 0.5 : 1;
      const dir = e.deltaY < 0 ? 1 : -1;
      const next = Math.round(Math.max(fftMin, Math.min(fftMax, cur + dir * step)) * 2) / 2;
      onChangePeakLevelDb?.(next);
      return;
    }
    const fftMaxY = 6 + fftPlotH;
    if (y >= fftMaxY && y <= fftMaxY + AXIS_BOTTOM && x >= AXIS_LEFT) {
      const dir = e.deltaY < 0 ? 1 : -1;
      if (basebandAudioMode) {
        const step = Math.min(gridStepHz, Math.max(100, Math.round(viewBandwidth * 0.15)));
        onSetViewOffset(clampViewOffset(viewOffset + dir * step));
      } else {
        onSetCenterFreq(Math.max(0, centerFreq + dir * gridStepHz));
      }
      return;
    }
    if (!radioEnabled) {
      if (viewBandwidth < sampleRate) {
        const dir = e.deltaY < 0 ? 1 : -1;
        const step = basebandAudioMode
          ? Math.max(100, Math.round(viewBandwidth * (e.shiftKey ? 0.25 : e.altKey ? 0.03 : 0.12)))
          : e.shiftKey
            ? 50000
            : e.altKey
              ? 500
              : 5000;
        onSetViewOffset(clampViewOffset(viewOffset + dir * step));
      }
      return;
    }
    const dir = e.deltaY < 0 ? 1 : -1;
    const step = e.shiftKey ? 50000 : e.altKey ? 500 : 5000;
    const curVfoFreq = centerFreq + vfoOffset;
    onTuneVfo(Math.max(0, Math.round((curVfoFreq + dir * step) / step) * step));
  };

  return (
    <div ref={containerRef} className="relative flex-1 min-h-0 w-full overflow-hidden select-none">
      <canvas
        ref={canvasRef}
        style={{ width: dims.width, height: dims.height, cursor: hoverCursorStyle, touchAction: 'none' }}
        className="block touch-none"
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onTouchStart={handleTouchStart}
        onMouseLeave={() => {
          setHoverInfo(null);
          setHoverPeakThresh(false);
        }}
        onWheel={handleWheel}
        onContextMenu={(e) => e.preventDefault()}
      />
      {hoverInfo && (
        <div className="pointer-events-none absolute top-2 right-2 px-2 py-0.5 rounded bg-black/75 border border-white/15 font-mono text-[11px] text-slate-200">
          {hoverInfo.freq >= 1e6
            ? `${(hoverInfo.freq / 1e6).toFixed(5)} MHz`
            : hoverInfo.freq >= 1e3
              ? `${(hoverInfo.freq / 1e3).toFixed(2)} kHz`
              : `${Math.round(hoverInfo.freq)} Hz`}{' '}
          · {hoverInfo.db.toFixed(1)} dB
        </div>
      )}
    </div>
  );
};
