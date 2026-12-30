import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Menu,
  Play,
  Square,
  Volume2,
  VolumeX,
  Crosshair,
  MoveHorizontal,
  Sparkles,
  Usb,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  ChevronUp,
  ChevronDown,
  Lock,
  Unlock,
  Moon,
  Pause,
  RotateCcw,
  Ruler,
  SlidersHorizontal,
  Sun,
  Eye,
  AlertTriangle,
  X,
} from 'lucide-react';
import { BANDPLANS, THEMES, imguiHexToCss } from './data/resources';
import { DEFAULT_BOOKMARKS } from './engine/rfWorld';
import {
  applyBaselineToSpectrum,
  computeComplexIQFFT,
  computeRealAudioFFT,
  findClosestSignal,
  formatFreqCompact,
  loadBaselineLS,
  saveBaselineLS,
  loadScreenBaselineLS,
  saveScreenBaselineLS,
  synthesizeSpectrumLine,
} from './engine/dspEngine';
import { audioEngine } from './engine/audioEngine';
import { R820T_GAINS_DB, rtlTcpClient, rtlUsbDriver, type UsbRtlInfo } from './engine/rtlsdrWebUsb';
import { iqDemodulator } from './engine/iqDemodulator';
import { FrequencySelect } from './components/FrequencySelect';
import { SnrMeter } from './components/SnrMeter';
import { CreditsModal } from './components/CreditsModal';
import { WaterfallCanvas } from './components/WaterfallCanvas';
import { AccordionSection } from './components/AccordionSection';
import { SourcePanel } from './components/SourcePanel';
import { RadioPanel } from './components/RadioPanel';
import { BandRankerPanel } from './components/BandRankerPanel';
import { FrequencyManagerPanel } from './components/FrequencyManagerPanel';
import { RecorderPanel } from './components/RecorderPanel';
import { DisplayPanel, ThemeAndVfoPanel, BandPlanPanel } from './components/DisplayAndThemePanel';
import { DiagnosticLogPanel } from './components/DiagnosticLogPanel';
import { OfflineIndicator } from './components/PWAInstallButton';
import {
  detectQualityPreset,
  QUALITY_PRESETS,
  type BandBaseline,
  type BandRankerSettings,
  type Bookmark,
  type BookmarkDispMode,
  type BookmarkList,
  type DiagnosticLogEvent,
  type DisplaySettings,
  type RadioSettings,
  type SourceSettings,
  type SweepRun,
  type TuningMode,
} from './types/sdr';

function isSafeKey(key: string): boolean {
  return key.length > 0 && key !== '__proto__' && key !== 'constructor' && key !== 'prototype';
}

function loadLS<T extends object>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return fallback;
    return { ...fallback, ...(parsed as Partial<T>) };
  } catch {
    return fallback;
  }
}

function loadLSRaw<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

const MAX_WAV_FRAMES = 30_000_000;

function parseWavPcm(buffer: ArrayBuffer): { samples: Float32Array; sampleRate: number } | null {
  const view = new DataView(buffer);
  if (buffer.byteLength < 44) return null;
  const riff = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
  const wave = String.fromCharCode(view.getUint8(8), view.getUint8(9), view.getUint8(10), view.getUint8(11));
  if (riff !== 'RIFF' || wave !== 'WAVE') return null;
  const channels = view.getUint16(22, true);
  const sampleRate = view.getUint32(24, true);
  const bits = view.getUint16(34, true);
  if (channels < 1 || channels > 16 || (bits !== 8 && bits !== 16 && bits !== 32)) return null;
  const bytesPerSample = bits / 8;
  const frameSize = bytesPerSample * channels;
  if (frameSize <= 0) return null;

  let offset = 12;
  while (offset + 8 <= buffer.byteLength) {
    const id = String.fromCharCode(
      view.getUint8(offset),
      view.getUint8(offset + 1),
      view.getUint8(offset + 2),
      view.getUint8(offset + 3)
    );
    const sz = view.getUint32(offset + 4, true);
    const start = offset + 8;
    const avail = Math.max(0, buffer.byteLength - start);
    if (id === 'data') {
      const byteLen = Math.min(sz, avail);
      const totalFrames = Math.min(MAX_WAV_FRAMES, Math.floor(byteLen / frameSize));
      if (totalFrames <= 0) return null;
      const out = new Float32Array(Math.max(2048, totalFrames));
      for (let i = 0; i < totalFrames; i++) {
        const pos = start + i * frameSize;
        if (pos + bytesPerSample > buffer.byteLength) break;
        let v = 0;
        if (bits === 16) v = view.getInt16(pos, true) / 32768;
        else if (bits === 8) v = (view.getUint8(pos) - 128) / 128;
        else if (bits === 32) v = view.getFloat32(pos, true);
        out[i] = Number.isFinite(v) ? v : 0;
      }
      return { samples: out, sampleRate: sampleRate > 0 ? sampleRate : 48000 };
    }
    const nextStep = 8 + sz + (sz & 1);
    if (nextStep <= 0 || start + sz > buffer.byteLength) break;
    offset += nextStep;
  }
  return null;
}

export default function App() {
  // Core SDR++ state (matching core.cpp defaults)
  const [playing, setPlaying] = useState(true);
  const [showMenu, setShowMenu] = useState(true);
  const [menuWidth, setMenuWidth] = useState(310);
  const [showCredits, setShowCredits] = useState(false);

  const [centerFreq, setCenterFreq] = useState<number>(() =>
    loadLSRaw('sdrpp_center_freq', 100_000_000)
  );
  const [vfoOffset, setVfoOffset] = useState<number>(() =>
    loadLSRaw('sdrpp_vfo_offset', -500_000)
  ); // 99.5 MHz Metro Hits
  const [tuningMode, setTuningMode] = useState<TuningMode>('normal');
  const [gridStepHz, setGridStepHz] = useState<number>(() => loadLSRaw('sdrpp_grid_step', 25_000));
  const [autoGridDir, setAutoGridDir] = useState<-1 | 0 | 1>(0);
  const [autoGridMode, setAutoGridMode] = useState<'seek' | 'continuous'>('seek');
  const [holdingAutoDir, setHoldingAutoDir] = useState<-1 | 0 | 1>(0);
  const [autoGridSpeedKhz, setAutoGridSpeedKhz] = useState<number>(() =>
    loadLSRaw('sdrpp_auto_grid_speed_khz', 15)
  );
  const [editingAutoSpeed, setEditingAutoSpeed] = useState(false);
  const [autoSpeedDraft, setAutoSpeedDraft] = useState('');
  const autoGridFracRef = useRef(0);
  const seekArmedRef = useRef<boolean | null>(null);
  const seekHitStreakRef = useRef(0);
  const autoHoldRef = useRef<{
    dir: -1 | 0 | 1;
    timerId: number | null;
    longFired: boolean;
  }>({ dir: 0, timerId: null, longFired: false });
  const [volume, setVolume] = useState(0.7);
  const [muted, setMuted] = useState(true); // start muted until user unmutes (browser autoplay policy)
  const [snrDb, setSnrDb] = useState(0);

  const [fftMin, setFftMin] = useState(-120);
  const [fftMax, setFftMax] = useState(0);
  const [autoRangeLive, setAutoRangeLive] = useState(false);
  const lastAutoRangeTsRef = useRef(0);
  const smoothAutoRangeRef = useRef<{ min: number; max: number } | null>(null);
  const [autoGainLive, setAutoGainLive] = useState(false);
  const lastAutoGainTsRef = useRef(0);
  const [baseline, setBaseline] = useState<BandBaseline | null>(() => loadBaselineLS());
  const [screenBaseline, setScreenBaseline] = useState<BandBaseline | null>(() => loadScreenBaselineLS());
  const [graphSubtractBaseline, setGraphSubtractBaseline] = useState(false);
  const [showBaselineCurve, setShowBaselineCurve] = useState(false);
  const [capturingScreenBase, setCapturingScreenBase] = useState(false);
  const [screenBasePct, setScreenBasePct] = useState(0);
  const screenBaseAccumRef = useRef<{
    startedAtMs: number;
    frames: number;
    sum: Float32Array;
    top1: Float32Array;
    top2: Float32Array;
    top3: Float32Array;
    top4: Float32Array;
    center: number;
    sr: number;
    gainDb: number;
    agc: boolean;
    ds: number;
  } | null>(null);
  const [showAccuracyZones, setShowAccuracyZones] = useState<boolean>(() =>
    loadLSRaw('sdrpp_accuracy_zones', true)
  );
  const [rightWindowOnly, setRightWindowOnly] = useState<boolean>(() =>
    loadLSRaw('sdrpp_three_quarter_window', false)
  );
  const prevViewBeforeWindowRef = useRef<{ zoom: number; offset: number } | null>(null);
  const [zoomSlider, setZoomSlider] = useState(1.0); // 0..1 quadratic -> 1000..sampleRate
  const [viewOffset, setViewOffset] = useState(0);
  const [holdResetSerial, setHoldResetSerial] = useState(0);
  const [cursor1Freq, setCursor1Freq] = useState<number | null>(null);
  const [cursor2Freq, setCursor2Freq] = useState<number | null>(null);
  const [cursorsLocked, setCursorsLocked] = useState(false);
  const [showAnalyzerBar, setShowAnalyzerBar] = useState<boolean>(() =>
    loadLSRaw('sdrpp_analyzer_bar', true)
  );
  const [showRightPanel, setShowRightPanel] = useState<boolean>(() =>
    loadLSRaw('sdrpp_right_panel', true)
  );
  const [showTopExtras, setShowTopExtras] = useState<boolean>(() =>
    loadLSRaw('sdrpp_top_extras', true)
  );
  const [fpsPaused, setFpsPaused] = useState<boolean>(() =>
    loadLSRaw('sdrpp_fps_paused', false)
  );
  const perfActiveRef = useRef(!fpsPaused && showTopExtras);
  perfActiveRef.current = !fpsPaused && showTopExtras;

  const [usbConnected, setUsbConnected] = useState(false);
  const [usbInfo, setUsbInfo] = useState<UsbRtlInfo | null>(null);
  const [usbError, setUsbError] = useState<string | null>(null);
  const [usbPairedCount, setUsbPairedCount] = useState(0);
  const [tcpConnected, setTcpConnected] = useState(false);
  const [micConnected, setMicConnected] = useState(false);
  const [micSampleRate, setMicSampleRate] = useState(48000);

  const [source, setSource] = useState<SourceSettings>(() => {
    const loaded = loadLS<SourceSettings>('sdrpp_source', {
      sourceType: 'Simulated RF',
      sampleRate: 8_000_000,
      ppmCorrection: 0,
      dcBlocking: true,
      iqImbalance: false,
      simulateDcSpike: true,
      rtlDirectSampling: 0,
      rtlGainDb: 0,
      rtlAgc: false,
      rtlBiasT: false,
      rtlTcpUrl: 'ws://localhost:1235',
      offsetName: 'None',
      manualOffsetHz: 0,
      wavFileName: null,
    });
    // Cannot auto-reopen WebUSB/TCP across reload without user gesture
    if (loaded.sourceType === 'RTL-SDR (WebUSB)' || loaded.sourceType === 'RTL-TCP (WebSocket)') {
      loaded.sampleRate = Math.min(2_400_000, loaded.sampleRate);
    }
    return loaded;
  });

  const [radio, setRadio] = useState<RadioSettings>(() =>
    loadLS('sdrpp_radio', {
      enabled: true,
      mode: 'WFM',
      bandwidth: 200_000,
      squelchEnabled: false,
      squelchLevel: -70,
      deemphasis: '50us',
      wfmStereo: true,
      snapInterval: 100_000,
      agc: true,
    })
  );

  const [display, setDisplay] = useState<DisplaySettings>(() =>
    loadLS('sdrpp_display', {
      showWaterfall: true,
      fullWaterfallUpdate: true,
      fftHold: false,
      fftHoldInfinite: false,
      fftHoldSpeed: 60,
      fftSmoothing: false,
      fftSmoothingSpeed: 100,
      snrSmoothing: true,
      snrSmoothingSpeed: 20,
      showPeakLabels: true,
      peakThresholdDb: 12,
      peakLevelLineEnabled: true,
      peakLevelDb: -50,
      peakLabelMaxHold: true,
      normalizeSpectrum: false,
      maxFps: 30,
      fftRate: 20,
      waterfallSpeed: 1,
      fftSize: 4096,
      fftWindow: 'Nuttall',
      colorMap: 'Turbo',
    })
  );

  const [themeName, setThemeName] = useState<string>(() => loadLSRaw('sdrpp_theme', 'Dark'));
  const lastDarkThemeRef = useRef<string>(loadLSRaw('sdrpp_last_dark_theme', 'Dark'));
  const [vfoColor, setVfoColor] = useState<string>(() => loadLSRaw('sdrpp_vfo_color', '#40a0ff'));

  const [bandPlanCfg, setBandPlanCfg] = useState(() =>
    loadLS('sdrpp_bandplan', {
      enabled: true,
      selectedPlan: 'General',
      position: 'Top' as 'Top' | 'Bottom',
    })
  );

  const [bookmarkLists, setBookmarkLists] = useState<Record<string, BookmarkList>>(() => {
    const loaded = loadLSRaw<Record<string, BookmarkList>>('sdrpp_bookmarks', {
      General: { showOnWaterfall: true, bookmarks: DEFAULT_BOOKMARKS },
    });
    if (!loaded || typeof loaded !== 'object' || Array.isArray(loaded) || Object.keys(loaded).length === 0) {
      return { General: { showOnWaterfall: true, bookmarks: DEFAULT_BOOKMARKS } };
    }
    return loaded;
  });
  const [selectedBmList, setSelectedBmList] = useState(() =>
    bookmarkLists.General ? 'General' : Object.keys(bookmarkLists)[0] ?? 'General'
  );
  const [bookmarkDispMode, setBookmarkDispMode] = useState<BookmarkDispMode>('Top');

  const [bandRankerCfg, setBandRankerCfg] = useState<BandRankerSettings>(() =>
    loadLS('sdrpp_band_ranker', {
      startFreq: 88_000_000,
      stopFreq: 108_000_000,
      resId: 2,
      topN: 10,
      minSepHz: 100_000,
      minSnrDb: 6,
      settleMs: 300,
      dwellMs: 400,
      passes: 1,
      verify: true,
      wobbleVerify: true,
      skipDC: true,
      dsBranch: 2,
      warnLowBand: true,
      autoSwitchDS: false,
      dongle: 0,
      gainDb: 0,
      useGain: false,
      autoGainEach: false,
      repeatMin: 0,
      recordHistory: true,
      stableDays: 7,
      stableMinPresence: 60,
      stableRankBySnr: true,
    })
  );

  const [rankerHistory, setRankerHistory] = useState<SweepRun[]>(() =>
    loadLSRaw('sdrpp_ranker_history', [])
  );
  const [diagEvents, setDiagEvents] = useState<DiagnosticLogEvent[]>([]);
  const diagEventIdRef = useRef(1);
  const pushDiagEvent = useCallback((title: string, lines: string[]) => {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const timeStr = `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    const id = diagEventIdRef.current++;
    setDiagEvents((prev) => [...prev, { id, timeStr, title, lines }].slice(-20));
  }, []);
  const [rankerPresets, setRankerPresets] = useState<Record<string, BandRankerSettings>>(() =>
    loadLSRaw('sdrpp_ranker_presets', {
      'FM Broadcast (88-108 MHz)': {
        startFreq: 88_000_000,
        stopFreq: 108_000_000,
        resId: 2,
        topN: 12,
        minSepHz: 100_000,
        minSnrDb: 6,
        settleMs: 300,
        dwellMs: 400,
        passes: 1,
        verify: true,
        skipDC: true,
        dsBranch: 2,
        warnLowBand: true,
        autoSwitchDS: false,
        dongle: 0,
        gainDb: 0,
        useGain: false,
        autoGainEach: false,
        repeatMin: 0,
        recordHistory: true,
        stableDays: 7,
        stableMinPresence: 60,
        stableRankBySnr: true,
      },
      'HF Bands (3-22 MHz)': {
        startFreq: 3_000_000,
        stopFreq: 22_000_000,
        resId: 2,
        topN: 15,
        minSepHz: 5_000,
        minSnrDb: 6,
        settleMs: 300,
        dwellMs: 400,
        passes: 1,
        verify: true,
        skipDC: true,
        dsBranch: 2,
        warnLowBand: true,
        autoSwitchDS: true,
        dongle: 1,
        gainDb: 0,
        useGain: false,
        autoGainEach: false,
        repeatMin: 0,
        recordHistory: true,
        stableDays: 7,
        stableMinPresence: 60,
        stableRankBySnr: true,
      },
    })
  );

  // Accordion open sections
  const [openMenus, setOpenMenus] = useState<Record<string, boolean>>({
    Source: true,
    Radio: true,
    'Top Signals': true,
    'Frequency Manager': false,
    Recorder: false,
    'Band Plan': false,
    Display: false,
    Theme: false,
  });

  // Live FFT state
  const [rawFFT, setRawFFT] = useState<Float32Array>(() => new Float32Array(4096).fill(-95));
  const [fftSerial, setFftSerial] = useState(0);

  // Optional WAV / Mic / Live IQ refs
  const wavSamplesRef = useRef<{ samples: Float32Array; sampleRate: number; cursor: number } | null>(null);
  const micAnalyserRef = useRef<AnalyserNode | null>(null);
  const micSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const sidebarDragRef = useRef<{ startX: number; initW: number } | null>(null);
  const panHoldRef = useRef<{ timeoutId: number | null; intervalId: number | null }>({
    timeoutId: null,
    intervalId: null,
  });
  const lastIqFftTimeRef = useRef<number>(0);
  const latestVfoLevelRef = useRef<number>(-95);
  const iqAccumRef = useRef<Uint8Array>(new Uint8Array(0));
  const sweepingHardwareRef = useRef<boolean>(false);
  const sweepCaptureRef = useRef<{
    readyAtMs: number;
    fftSize: number;
    avgFrames: number;
    chunks: Uint8Array[];
    totalBytes: number;
    timeoutId: number;
    resolve: (buf: Float32Array | null) => void;
  } | null>(null);

  // Real-time performance & overload telemetry
  const perfRef = useRef<{
    frameTimestamps: number[];
    iqMsAccum: number;
    fftMsAccum: number;
    renderMsAccum: number;
    lastSampleMs: number;
    playingStartedMs: number;
  }>({
    frameTimestamps: [],
    iqMsAccum: 0,
    fftMsAccum: 0,
    renderMsAccum: 0,
    lastSampleMs: performance.now(),
    playingStartedMs: performance.now(),
  });
  const [perfStats, setPerfStats] = useState<{
    actualFps: number;
    targetFps: number;
    cpuPct: number;
    underruns: number;
    status: 'idle' | 'ok' | 'warn' | 'overload';
  }>({
    actualFps: 0,
    targetFps: 20,
    cpuPct: 0,
    underruns: 0,
    status: 'ok',
  });

  // Live state ref for hardware IQ callback
  const liveStateRef = useRef({
    playing,
    muted,
    volume,
    centerFreq,
    vfoOffset,
    sampleRate: source.sampleRate,
    radio,
    display,
    source,
    snrDb,
  });
  liveStateRef.current = {
    playing,
    muted,
    volume,
    centerFreq,
    vfoOffset,
    sampleRate: source.sampleRate,
    radio,
    display,
    source,
    snrDb,
  };

  // Persist key user preferences in localStorage
  useEffect(() => {
    try {
      localStorage.setItem('sdrpp_center_freq', JSON.stringify(centerFreq));
      localStorage.setItem('sdrpp_vfo_offset', JSON.stringify(vfoOffset));
      localStorage.setItem('sdrpp_source', JSON.stringify(source));
      localStorage.setItem('sdrpp_radio', JSON.stringify(radio));
      localStorage.setItem('sdrpp_display', JSON.stringify(display));
      localStorage.setItem('sdrpp_theme', JSON.stringify(themeName));
      localStorage.setItem('sdrpp_vfo_color', JSON.stringify(vfoColor));
      localStorage.setItem('sdrpp_bandplan', JSON.stringify(bandPlanCfg));
      localStorage.setItem('sdrpp_bookmarks', JSON.stringify(bookmarkLists));
      localStorage.setItem('sdrpp_band_ranker', JSON.stringify(bandRankerCfg));
      localStorage.setItem('sdrpp_ranker_history', JSON.stringify(rankerHistory));
      localStorage.setItem('sdrpp_ranker_presets', JSON.stringify(rankerPresets));
      localStorage.setItem('sdrpp_grid_step', JSON.stringify(gridStepHz));
      localStorage.setItem('sdrpp_auto_grid_speed_khz', JSON.stringify(autoGridSpeedKhz));
    } catch {
      // Ignore storage quota or private-mode errors
    }
  }, [
    centerFreq,
    vfoOffset,
    source,
    radio,
    display,
    themeName,
    vfoColor,
    bandPlanCfg,
    bookmarkLists,
    bandRankerCfg,
    rankerHistory,
    rankerPresets,
    gridStepHz,
    autoGridSpeedKhz,
  ]);

  // Apply active SDR++ Theme JSON variables to :root
  const activeTheme = THEMES[themeName] ?? THEMES['Dark'] ?? Object.values(THEMES)[0];
  useEffect(() => {
    if (!activeTheme) return;
    const root = document.documentElement;
    root.style.setProperty('--sdr-bg', imguiHexToCss(activeTheme.ClearColor, '#111111'));
    root.style.setProperty('--sdr-window-bg', imguiHexToCss(activeTheme.WindowBg, '#141414'));
    root.style.setProperty('--sdr-popup-bg', imguiHexToCss(activeTheme.PopupBg, '#181818'));
    root.style.setProperty('--sdr-header', imguiHexToCss(activeTheme.Header, 'rgba(160,160,178,0.31)'));
    root.style.setProperty('--sdr-header-hover', imguiHexToCss(activeTheme.HeaderHovered, 'rgba(160,160,178,0.42)'));
    root.style.setProperty('--sdr-button', imguiHexToCss(activeTheme.Button, 'rgba(112,112,112,0.4)'));
    root.style.setProperty('--sdr-button-hover', imguiHexToCss(activeTheme.ButtonHovered, 'rgba(112,112,112,0.58)'));
    root.style.setProperty('--sdr-frame-bg', imguiHexToCss(activeTheme.FrameBg, 'rgba(51,53,56,0.65)'));
    root.style.setProperty('--sdr-border', imguiHexToCss(activeTheme.Border, 'rgba(109,109,127,0.5)'));
    root.style.setProperty('--sdr-text', imguiHexToCss(activeTheme.Text, '#ffffff'));
    root.style.setProperty('--sdr-text-disabled', imguiHexToCss(activeTheme.TextDisabled, '#8f96a3'));
    root.style.setProperty('--sdr-slider', imguiHexToCss(activeTheme.SliderGrab, '#3d84e0'));
    root.style.setProperty('--sdr-tab-active', imguiHexToCss(activeTheme.TabActive, '#3268ad'));
    root.style.setProperty('--sdr-table-header', imguiHexToCss(activeTheme.TableHeaderBg, '#303033'));
    root.style.setProperty('--sdr-scrollbar-bg', imguiHexToCss(activeTheme.ScrollbarBg, '#0c0d10'));
    root.style.setProperty('--sdr-scrollbar-grab', imguiHexToCss(activeTheme.ScrollbarGrab, '#3b404c'));
    root.style.setProperty('--sdr-scrollbar-grab-hover', imguiHexToCss(activeTheme.ScrollbarGrabHovered, '#525969'));
    root.style.colorScheme = themeName === 'Light' ? 'light' : 'dark';
  }, [activeTheme, themeName]);

  const toggleShowAnalyzerBar = useCallback(() => {
    setShowAnalyzerBar((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('sdrpp_analyzer_bar', JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  const toggleShowRightPanel = useCallback(() => {
    setShowRightPanel((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('sdrpp_right_panel', JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  const handleToggleDayNight = useCallback(() => {
    if (themeName === 'Light') {
      const target = lastDarkThemeRef.current && lastDarkThemeRef.current !== 'Light' ? lastDarkThemeRef.current : 'Dark';
      setThemeName(target);
    } else {
      lastDarkThemeRef.current = themeName;
      try {
        localStorage.setItem('sdrpp_last_dark_theme', JSON.stringify(themeName));
      } catch {
        // ignore
      }
      setThemeName('Light');
    }
  }, [themeName]);

  const isBasebandAudio =
    source.sourceType === 'Audio Source (Mic)' || source.sourceType === 'File Source (WAV)';

  // Effective sample rate & viewBandwidth
  const effectiveSampleRate =
    source.sourceType === 'File Source (WAV)'
      ? (wavSamplesRef.current?.sampleRate ?? 48000) / 2
      : source.sourceType === 'Audio Source (Mic)'
        ? micSampleRate / 2
        : source.sourceType === 'RTL-SDR (WebUSB)' || source.sourceType === 'RTL-TCP (WebSocket)'
          ? Math.min(2_400_000, source.sampleRate)
          : source.sampleRate;

  const activeCenterFreq = isBasebandAudio ? effectiveSampleRate / 2 : centerFreq;

  const viewBandwidth = useMemo(() => {
    const factor = zoomSlider * zoomSlider;
    const minBw = Math.min(1000, effectiveSampleRate);
    return Math.min(effectiveSampleRate, minBw + factor * (effectiveSampleRate - minBw));
  }, [zoomSlider, effectiveSampleRate]);

  const rightWindowMetrics = useMemo(() => {
    const dcHalf = Math.min(72_000, Math.round(effectiveSampleRate * 0.07));
    const usableHalf = effectiveSampleRate * 0.4;
    const bw = Math.max(1000, usableHalf - dcHalf);
    const offset = 0.5 * (dcHalf + usableHalf);
    const minBw = Math.min(1000, effectiveSampleRate);
    const ratio = Math.max(0, Math.min(1, (bw - minBw) / Math.max(1, effectiveSampleRate - minBw)));
    return {
      bw,
      offset,
      zoom: Math.sqrt(ratio),
    };
  }, [effectiveSampleRate]);

  // Keep view locked to the clean right 3/4 passband window when toggled ON
  useEffect(() => {
    try {
      localStorage.setItem('sdrpp_three_quarter_window', JSON.stringify(rightWindowOnly));
    } catch {
      // ignore
    }
    if (!rightWindowOnly || isBasebandAudio) return;
    setZoomSlider(rightWindowMetrics.zoom);
    setViewOffset(rightWindowMetrics.offset);
  }, [rightWindowOnly, isBasebandAudio, rightWindowMetrics]);

  // Clamp viewOffset whenever zoom or sample rate changes
  useEffect(() => {
    const halfMax = Math.max(0, (effectiveSampleRate - viewBandwidth) / 2);
    if (Math.abs(viewOffset) > halfMax) {
      setViewOffset(Math.sign(viewOffset) * halfMax);
    }
  }, [effectiveSampleRate, viewBandwidth, viewOffset]);

  // Reset measurement cursors when switching between RF and baseband audio scale
  useEffect(() => {
    setCursor1Freq(null);
    setCursor2Freq(null);
    setCursorsLocked(false);
  }, [isBasebandAudio]);

  const visibleLeftFreq = activeCenterFreq + viewOffset - viewBandwidth / 2;
  const handleToggleCursor1 = () => {
    setCursor1Freq((prev) => {
      if (prev !== null) {
        setCursorsLocked(false);
        return null;
      }
      return Math.max(0, visibleLeftFreq + viewBandwidth * 0.35);
    });
  };
  const handleToggleCursor2 = () => {
    setCursor2Freq((prev) => {
      if (prev !== null) {
        setCursorsLocked(false);
        return null;
      }
      return Math.max(0, visibleLeftFreq + viewBandwidth * 0.65);
    });
  };

  const vfoFreq = Math.max(0, centerFreq + vfoOffset + source.manualOffsetHz);

  // Live hardware IQ callback (WebUSB & RTL-TCP)
  const handleHardwareIq = useCallback((iqBytes: Uint8Array) => {
    const st = liveStateRef.current;
    if (!st.playing) return;

    const cap = sweepCaptureRef.current;
    if (cap) {
      if (performance.now() >= cap.readyAtMs) {
        cap.chunks.push(new Uint8Array(iqBytes));
        cap.totalBytes += iqBytes.length;
        const frameBytes = cap.fftSize * 2;
        const frames = Math.max(1, cap.avgFrames);
        const needed = frameBytes * frames;
        if (cap.totalBytes >= needed) {
          const merged = new Uint8Array(needed);
          let off = 0;
          for (const ch of cap.chunks) {
            const take = Math.min(ch.length, needed - off);
            if (take <= 0) break;
            merged.set(ch.subarray(0, take), off);
            off += take;
          }
          const outBuf = new Float32Array(cap.fftSize);
          if (frames === 1) {
            computeComplexIQFFT(merged, cap.fftSize, 'Nuttall', st.source.dcBlocking, outBuf, st.source.iqImbalance);
          } else {
            const tmpBuf = new Float32Array(cap.fftSize);
            const accPow = new Float64Array(cap.fftSize);
            for (let f = 0; f < frames; f++) {
              const slice = merged.subarray(f * frameBytes, (f + 1) * frameBytes);
              computeComplexIQFFT(slice, cap.fftSize, 'Nuttall', st.source.dcBlocking, tmpBuf, st.source.iqImbalance);
              for (let k = 0; k < cap.fftSize; k++) {
                accPow[k] += Math.pow(10, tmpBuf[k] * 0.1);
              }
            }
            for (let k = 0; k < cap.fftSize; k++) {
              outBuf[k] = 10 * Math.log10(Math.max(1e-16, accPow[k] / frames));
            }
          }
          setRawFFT(outBuf);
          setFftSerial((s) => s + 1);
          window.clearTimeout(cap.timeoutId);
          sweepCaptureRef.current = null;
          cap.resolve(outBuf);
        }
      }
      return;
    }
    if (sweepingHardwareRef.current) return;

    const hwRate = Math.min(2_400_000, st.sampleRate);
    if (st.radio.enabled && !st.muted) {
      const tDemod0 = perfActiveRef.current ? performance.now() : 0;
      iqDemodulator.processIqBlock(
        iqBytes,
        hwRate,
        st.vfoOffset,
        st.radio.bandwidth,
        st.radio.mode,
        st.radio.squelchEnabled,
        st.radio.squelchLevel,
        latestVfoLevelRef.current
      );
      if (perfActiveRef.current) {
        perfRef.current.iqMsAccum += performance.now() - tDemod0;
      }
    }

    const effectiveRate =
      st.display.maxFps > 0 ? Math.min(st.display.fftRate, st.display.maxFps) : st.display.fftRate;
    const intervalMs = Math.max(16, Math.round(1000 / Math.max(1, effectiveRate)));
    const now = performance.now();

    const neededBytes = st.display.fftSize * 2;
    let fftInput = iqBytes;
    if (iqBytes.length < neededBytes) {
      const prev = iqAccumRef.current;
      const combined = new Uint8Array(Math.min(neededBytes * 2, prev.length + iqBytes.length));
      const keep = Math.max(0, combined.length - iqBytes.length);
      if (keep > 0 && prev.length > 0) {
        combined.set(prev.subarray(Math.max(0, prev.length - keep)), 0);
      }
      combined.set(iqBytes, keep);
      iqAccumRef.current = combined;
      fftInput = combined;
    }

    if (now - lastIqFftTimeRef.current >= intervalMs && fftInput.length >= neededBytes) {
      lastIqFftTimeRef.current = now;
      const tFft0 = perfActiveRef.current ? performance.now() : 0;
      const sz = st.display.fftSize;
      const buf = new Float32Array(sz);
      computeComplexIQFFT(fftInput, sz, st.display.fftWindow, st.source.dcBlocking, buf, st.source.iqImbalance);
      if (perfActiveRef.current) {
        perfRef.current.fftMsAccum += performance.now() - tFft0;
        perfRef.current.frameTimestamps.push(now);
      }
      setRawFFT(buf);
      setFftSerial((s) => s + 1);

      if (st.radio.enabled) {
        // Compute real VFO passband peak vs noise floor estimate
        const halfBw = st.radio.bandwidth / 2;
        const lowBin = Math.max(0, Math.floor(((st.vfoOffset - halfBw) / hwRate + 0.5) * sz));
        const highBin = Math.min(sz - 1, Math.ceil(((st.vfoOffset + halfBw) / hwRate + 0.5) * sz));
        let peakDb = -135;
        for (let k = lowBin; k <= highBin; k++) {
          if (buf[k] > peakDb) peakDb = buf[k];
        }
        let floorSum = 0;
        let floorCnt = 0;
        const step = Math.max(1, Math.floor(sz / 64));
        for (let k = 0; k < sz; k += step) {
          if (k < lowBin || k > highBin) {
            floorSum += buf[k];
            floorCnt++;
          }
        }
        const floorDb = floorCnt > 0 ? floorSum / floorCnt : -105;
        latestVfoLevelRef.current = peakDb;
        const snr = Math.max(0, peakDb - floorDb);
        setSnrDb((prev) => (st.display.snrSmoothing ? prev * 0.72 + snr * 0.28 : snr));
      } else {
        setSnrDb(0);
      }
    }
  }, []);

  const handleConnectUsb = useCallback(async () => {
    setUsbError(null);
    rtlTcpClient.disconnect();
    setTcpConnected(false);
    if (liveStateRef.current.radio.enabled) {
      iqDemodulator.start();
      iqDemodulator.setVolume(muted, volume);
    } else {
      iqDemodulator.stop();
    }
    try {
      const info = await rtlUsbDriver.connect();
      setUsbInfo(info);
      setUsbConnected(true);
      setSource((prev) => ({
        ...prev,
        sourceType: 'RTL-SDR (WebUSB)',
        sampleRate: Math.min(2_400_000, prev.sampleRate),
      }));
      setPlaying(true);
      rtlUsbDriver.startStream(handleHardwareIq, (msg) => {
        setUsbError(msg);
        setUsbConnected(false);
      });
    } catch (err) {
      setUsbError(err instanceof Error ? err.message : String(err));
      setUsbConnected(false);
    }
  }, [handleHardwareIq, muted, volume]);

  const handleDisconnectUsb = useCallback(async () => {
    await rtlUsbDriver.disconnect();
    iqDemodulator.stop();
    setUsbConnected(false);
    setUsbInfo(null);
  }, []);

  const handleConnectTcp = useCallback(async () => {
    setUsbError(null);
    if (usbConnected) {
      await rtlUsbDriver.disconnect();
      setUsbConnected(false);
      setUsbInfo(null);
    }
    if (liveStateRef.current.radio.enabled) {
      iqDemodulator.start();
      iqDemodulator.setVolume(muted, volume);
    } else {
      iqDemodulator.stop();
    }
    const rate = Math.min(2_400_000, source.sampleRate);
    rtlTcpClient.connect(
      source.rtlTcpUrl,
      () => {
        setTcpConnected(true);
        setSource((prev) => ({
          ...prev,
          sourceType: 'RTL-TCP (WebSocket)',
          sampleRate: rate,
        }));
        setPlaying(true);
        rtlTcpClient.sendCommand(0x02, rate);
        rtlTcpClient.sendCommand(0x01, centerFreq);
        rtlTcpClient.sendCommand(0x03, source.rtlAgc ? 0 : 1);
        if (!source.rtlAgc) rtlTcpClient.sendCommand(0x04, Math.round(source.rtlGainDb * 10));
        rtlTcpClient.sendCommand(0x08, source.rtlDirectSampling);
        rtlTcpClient.sendCommand(0x0e, source.rtlBiasT ? 1 : 0);
      },
      handleHardwareIq,
      (msg) => {
        setUsbError(msg);
        setTcpConnected(false);
      }
    );
  }, [
    usbConnected,
    muted,
    volume,
    source.sampleRate,
    source.rtlTcpUrl,
    source.rtlAgc,
    source.rtlGainDb,
    source.rtlDirectSampling,
    source.rtlBiasT,
    centerFreq,
    handleHardwareIq,
  ]);

  const handleDisconnectTcp = useCallback(() => {
    rtlTcpClient.disconnect();
    iqDemodulator.stop();
    setTcpConnected(false);
  }, []);

  const handleSweepStateChange = useCallback(
    (sweeping: boolean) => {
      sweepingHardwareRef.current = sweeping;
      if (!sweeping) {
        if (sweepCaptureRef.current) {
          window.clearTimeout(sweepCaptureRef.current.timeoutId);
          const r = sweepCaptureRef.current.resolve;
          sweepCaptureRef.current = null;
          r(null);
        }
        const st = liveStateRef.current;
        if (usbConnected) {
          void rtlUsbDriver.setDirectSampling(st.source.rtlDirectSampling);
          void rtlUsbDriver.setGain(st.source.rtlGainDb, st.source.rtlAgc);
          void rtlUsbDriver.setCenterFreq(st.centerFreq);
        } else if (tcpConnected) {
          rtlTcpClient.sendCommand(0x08, st.source.rtlDirectSampling);
          rtlTcpClient.sendCommand(0x03, st.source.rtlAgc ? 0 : 1);
          if (!st.source.rtlAgc) rtlTcpClient.sendCommand(0x04, Math.round(st.source.rtlGainDb * 10));
          rtlTcpClient.sendCommand(0x01, st.centerFreq);
        }
      }
    },
    [usbConnected, tcpConnected]
  );

  const handleCaptureHardwareSpectrum = useCallback(
    async (
      freqHz: number,
      fftSize: number,
      settleMs: number,
      opts?: { gainDb?: number; directSampling?: number; avgFrames?: number }
    ): Promise<Float32Array | null> => {
      if (!usbConnected && !tcpConnected) return null;
      if (sweepCaptureRef.current) {
        window.clearTimeout(sweepCaptureRef.current.timeoutId);
        sweepCaptureRef.current.resolve(null);
        sweepCaptureRef.current = null;
      }

      if (usbConnected) {
        if (opts?.directSampling !== undefined) {
          await rtlUsbDriver.setDirectSampling(opts.directSampling);
        }
        if (opts?.gainDb !== undefined) {
          await rtlUsbDriver.setGain(opts.gainDb, false);
        }
        await rtlUsbDriver.setCenterFreq(freqHz);
      } else if (tcpConnected) {
        if (opts?.directSampling !== undefined) {
          rtlTcpClient.sendCommand(0x08, opts.directSampling);
        }
        if (opts?.gainDb !== undefined) {
          rtlTcpClient.sendCommand(0x03, 1);
          rtlTcpClient.sendCommand(0x04, Math.round(opts.gainDb * 10));
        }
        rtlTcpClient.sendCommand(0x01, freqHz);
      }

      const avgFrames = Math.max(1, Math.min(16, opts?.avgFrames ?? 1));
      return new Promise<Float32Array | null>((resolve) => {
        const timeoutId = window.setTimeout(() => {
          if (sweepCaptureRef.current?.resolve === resolve) {
            sweepCaptureRef.current = null;
            resolve(null);
          }
        }, settleMs + 1500 + avgFrames * 80);
        sweepCaptureRef.current = {
          readyAtMs: performance.now() + settleMs,
          fftSize,
          avgFrames,
          chunks: [],
          totalBytes: 0,
          timeoutId,
          resolve,
        };
      });
    },
    [usbConnected, tcpConnected]
  );

  // Track paired WebUSB RTL-SDR devices and physical plug/unplug events
  useEffect(() => {
    const refreshPaired = () => {
      void rtlUsbDriver.getPairedCount().then(setUsbPairedCount);
    };
    refreshPaired();
    const usb = (navigator as unknown as {
      usb?: {
        addEventListener?: (t: string, cb: () => void) => void;
        removeEventListener?: (t: string, cb: () => void) => void;
      };
    }).usb;
    const onDisconnect = () => {
      refreshPaired();
      if (!rtlUsbDriver.isConnected()) {
        setUsbConnected(false);
        setUsbInfo(null);
      }
    };
    usb?.addEventListener?.('connect', refreshPaired);
    usb?.addEventListener?.('disconnect', onDisconnect);
    return () => {
      usb?.removeEventListener?.('connect', refreshPaired);
      usb?.removeEventListener?.('disconnect', onDisconnect);
    };
  }, [usbConnected]);

  // Sync hardware parameters to connected WebUSB / RTL-TCP device
  useEffect(() => {
    if (sweepingHardwareRef.current) return;
    if (usbConnected) void rtlUsbDriver.setCenterFreq(centerFreq);
    if (tcpConnected) rtlTcpClient.sendCommand(0x01, centerFreq);
  }, [usbConnected, tcpConnected, centerFreq]);

  useEffect(() => {
    const rate = Math.min(2_400_000, source.sampleRate);
    if (usbConnected) void rtlUsbDriver.setSampleRate(rate);
    if (tcpConnected) rtlTcpClient.sendCommand(0x02, rate);
  }, [usbConnected, tcpConnected, source.sampleRate]);

  useEffect(() => {
    if (sweepingHardwareRef.current) return;
    if (usbConnected) void rtlUsbDriver.setDirectSampling(source.rtlDirectSampling);
    if (tcpConnected) rtlTcpClient.sendCommand(0x08, source.rtlDirectSampling);
  }, [usbConnected, tcpConnected, source.rtlDirectSampling]);

  useEffect(() => {
    if (sweepingHardwareRef.current) return;
    if (usbConnected) void rtlUsbDriver.setGain(source.rtlGainDb, source.rtlAgc);
    if (tcpConnected) {
      rtlTcpClient.sendCommand(0x03, source.rtlAgc ? 0 : 1);
      if (!source.rtlAgc) rtlTcpClient.sendCommand(0x04, Math.round(source.rtlGainDb * 10));
    }
  }, [usbConnected, tcpConnected, source.rtlGainDb, source.rtlAgc]);

  useEffect(() => {
    if (usbConnected) void rtlUsbDriver.setBiasT(source.rtlBiasT);
    if (tcpConnected) rtlTcpClient.sendCommand(0x0e, source.rtlBiasT ? 1 : 0);
  }, [usbConnected, tcpConnected, source.rtlBiasT]);

  useEffect(() => {
    iqDemodulator.setVolume(muted, volume);
  }, [muted, volume]);

  useEffect(() => {
    if (!usbConnected && !tcpConnected) return;
    if (playing && radio.enabled) {
      iqDemodulator.start();
      iqDemodulator.setVolume(muted, volume);
    } else {
      iqDemodulator.stop();
    }
  }, [playing, usbConnected, tcpConnected, radio.enabled, muted, volume]);

  useEffect(() => {
    if (!usbConnected) return;
    if (playing) {
      rtlUsbDriver.startStream(handleHardwareIq, (msg) => {
        setUsbError(msg);
        setUsbConnected(false);
      });
    } else {
      rtlUsbDriver.stopStream();
    }
  }, [playing, usbConnected, handleHardwareIq]);

  useEffect(() => {
    return () => {
      void rtlUsbDriver.disconnect();
      rtlTcpClient.disconnect();
      iqDemodulator.stop();
      try {
        micSourceRef.current?.disconnect();
        micAnalyserRef.current?.disconnect();
      } catch {
        // ignore
      }
      micSourceRef.current = null;
      micAnalyserRef.current = null;
      micStreamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  // Main DSP + Spectrum Loop (Simulated / WAV / Mic)
  useEffect(() => {
    const isHardwareSource =
      source.sourceType === 'RTL-SDR (WebUSB)' || source.sourceType === 'RTL-TCP (WebSocket)';
    if (!playing || isHardwareSource) {
      audioEngine.stop();
      return;
    }

    if (!radio.enabled || isBasebandAudio) {
      audioEngine.stop();
    }

    const effectiveRate = display.maxFps > 0 ? Math.min(display.fftRate, display.maxFps) : display.fftRate;
    const intervalMs = Math.max(16, Math.round(1000 / Math.max(1, effectiveRate)));

    const timer = window.setInterval(() => {
      const tFft0 = performance.now();
      const sz = display.fftSize;
      const buf = new Float32Array(sz);
      const tSec = tFft0 / 1000;

      if (source.sourceType === 'File Source (WAV)') {
        if (wavSamplesRef.current) {
          const ws = wavSamplesRef.current;
          computeRealAudioFFT(ws.samples, ws.cursor, sz, display.fftWindow, buf);
          ws.cursor = (ws.cursor + Math.floor(ws.sampleRate / Math.max(10, display.fftRate))) % ws.samples.length;
        } else {
          buf.fill(-120);
        }
      } else if (source.sourceType === 'Audio Source (Mic)') {
        if (micAnalyserRef.current) {
          const analyser = micAnalyserRef.current;
          const freqData = new Float32Array(analyser.frequencyBinCount);
          analyser.getFloatFrequencyData(freqData);
          const maxIdx = freqData.length - 1;
          for (let i = 0; i < sz; i++) {
            const pos = (i / Math.max(1, sz - 1)) * maxIdx;
            const k0 = Math.floor(pos);
            const k1 = Math.min(maxIdx, k0 + 1);
            const frac = pos - k0;
            const v0 = Number.isFinite(freqData[k0]) ? freqData[k0] : -120;
            const v1 = Number.isFinite(freqData[k1]) ? freqData[k1] : -120;
            buf[i] = v0 * (1 - frac) + v1 * frac;
          }
        } else {
          buf.fill(-120);
        }
      } else {
        synthesizeSpectrumLine(buf, centerFreq, effectiveSampleRate, tSec, source, display.fftWindow);
      }

      const nowDone = performance.now();
      if (perfActiveRef.current) {
        perfRef.current.fftMsAccum += nowDone - tFft0;
        perfRef.current.frameTimestamps.push(nowDone);
      }
      setRawFFT(buf);
      setFftSerial((s) => s + 1);

      if (radio.enabled && !isBasebandAudio) {
        // Update SNR & Audio Engine
        const info = findClosestSignal(centerFreq + vfoOffset, radio.bandwidth, source);
        setSnrDb((prev) =>
          display.snrSmoothing ? prev * 0.72 + info.snrDb * 0.28 : info.snrDb
        );

        audioEngine.update({
          playing,
          muted,
          volume,
          mode: radio.mode,
          snrDb: info.snrDb,
          squelchEnabled: radio.squelchEnabled,
          squelchLevel: radio.squelchLevel,
          levelDb: info.levelDb,
          signal: info.signal,
        });
      } else {
        setSnrDb(0);
        audioEngine.stop();
      }
    }, intervalMs);

    return () => window.clearInterval(timer);
  }, [
    playing,
    centerFreq,
    vfoOffset,
    effectiveSampleRate,
    isBasebandAudio,
    source,
    radio,
    display.fftRate,
    display.maxFps,
    display.fftSize,
    display.fftWindow,
    display.snrSmoothing,
    muted,
    volume,
  ]);

  // Sample real FPS, main-thread DSP+render load %, and audio buffer underruns every 500ms
  useEffect(() => {
    if (playing) {
      perfRef.current.playingStartedMs = performance.now();
      perfRef.current.frameTimestamps = [];
    }
  }, [playing]);

  useEffect(() => {
    if (fpsPaused || !showTopExtras) return;
    perfRef.current.lastSampleMs = performance.now();
    perfRef.current.frameTimestamps = [];
    perfRef.current.iqMsAccum = 0;
    perfRef.current.fftMsAccum = 0;
    perfRef.current.renderMsAccum = 0;

    const id = window.setInterval(() => {
      const now = performance.now();
      const p = perfRef.current;
      const elapsed = Math.max(1, now - p.lastSampleMs);
      p.lastSampleMs = now;

      const cutoff = now - 3000;
      while (p.frameTimestamps.length > 0 && p.frameTimestamps[0] < cutoff) {
        p.frameTimestamps.shift();
      }

      const winSec = Math.min(3, Math.max(0.5, (now - p.playingStartedMs) / 1000));
      const actualFps = playing ? Math.round(p.frameTimestamps.length / winSec) : 0;
      const targetFps = playing
        ? display.maxFps > 0
          ? Math.min(display.fftRate, display.maxFps)
          : display.fftRate
        : 0;

      const totalCpuMs = p.iqMsAccum + p.fftMsAccum + p.renderMsAccum;
      p.iqMsAccum = 0;
      p.fftMsAccum = 0;
      p.renderMsAccum = 0;

      const cpuPct = playing ? Math.min(100, Math.round((totalCpuMs / elapsed) * 100)) : 0;
      const underruns = playing ? iqDemodulator.consumeUnderruns() : 0;

      let status: 'idle' | 'ok' | 'warn' | 'overload' = 'ok';
      if (!playing) {
        status = 'idle';
      } else if (cpuPct >= 85 || underruns >= 3) {
        status = 'overload';
      } else if (cpuPct >= 60 || underruns > 0) {
        status = 'warn';
      }

      setPerfStats({ actualFps, targetFps, cpuPct, underruns, status });
    }, 3000);

    return () => window.clearInterval(id);
  }, [playing, display.fftRate, display.maxFps, fpsPaused, showTopExtras]);

  const activePreset = useMemo(() => detectQualityPreset(display), [display]);

  const handleApplyQualityPreset = useCallback(
    (preset: 'low' | 'medium' | 'high' | 'analyzer') => {
      const cfg = QUALITY_PRESETS[preset];
      setDisplay((prev) => ({ ...prev, ...cfg.patch }));
      if (cfg.muteAudio) {
        setMuted(true);
      }
    },
    []
  );

  const handleRenderTime = useCallback((ms: number) => {
    if (perfActiveRef.current) {
      perfRef.current.renderMsAccum += ms;
    }
  }, []);

  const toggleTopExtras = useCallback(() => {
    setShowTopExtras((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('sdrpp_top_extras', JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  const toggleFpsPaused = useCallback(() => {
    setFpsPaused((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('sdrpp_fps_paused', JSON.stringify(next));
      } catch {
        // ignore
      }
      if (!next) {
        const now = performance.now();
        perfRef.current.playingStartedMs = now;
        perfRef.current.lastSampleMs = now;
        perfRef.current.frameTimestamps = [];
        perfRef.current.iqMsAccum = 0;
        perfRef.current.fftMsAccum = 0;
        perfRef.current.renderMsAccum = 0;
      }
      return next;
    });
  }, []);

  // Tuning helpers matching SDR++ tuner::tune
  const tuneVfo = useCallback(
    (targetFreqHz: number) => {
      const clampedFreq = Math.max(0, Math.round(targetFreqHz - source.manualOffsetHz));
      if (rightWindowOnly && !isBasebandAudio) {
        if (!radio.enabled || tuningMode === 'center') {
          setCenterFreq(Math.max(0, Math.round(clampedFreq - rightWindowMetrics.offset)));
          if (radio.enabled) setVfoOffset(rightWindowMetrics.offset);
          setViewOffset(rightWindowMetrics.offset);
        } else {
          const dcHalf = Math.min(72_000, Math.round(effectiveSampleRate * 0.07));
          const usableHalf = effectiveSampleRate * 0.4;
          const diff = clampedFreq - centerFreq;
          if (diff >= dcHalf && diff <= usableHalf) {
            setVfoOffset(diff);
          } else {
            setCenterFreq(Math.max(0, Math.round(clampedFreq - rightWindowMetrics.offset)));
            setVfoOffset(rightWindowMetrics.offset);
            setViewOffset(rightWindowMetrics.offset);
          }
        }
        return;
      }
      if (!radio.enabled || tuningMode === 'center') {
        setCenterFreq(clampedFreq);
        if (radio.enabled) setVfoOffset(0);
        setViewOffset(0);
      } else {
        const halfBw = effectiveSampleRate / 2;
        const diff = clampedFreq - centerFreq;
        if (Math.abs(diff) <= halfBw * 0.92) {
          setVfoOffset(diff);
        } else {
          // Retune center so VFO sits comfortably inside passband
          setCenterFreq(clampedFreq);
          setVfoOffset(0);
          setViewOffset(0);
        }
      }
    },
    [
      radio.enabled,
      tuningMode,
      centerFreq,
      effectiveSampleRate,
      source.manualOffsetHz,
      rightWindowOnly,
      isBasebandAudio,
      rightWindowMetrics.offset,
    ]
  );

  const stopGridPanHold = useCallback(() => {
    if (panHoldRef.current.timeoutId !== null) {
      window.clearTimeout(panHoldRef.current.timeoutId);
      panHoldRef.current.timeoutId = null;
    }
    if (panHoldRef.current.intervalId !== null) {
      window.clearInterval(panHoldRef.current.intervalId);
      panHoldRef.current.intervalId = null;
    }
  }, []);

  const stepCenterGrid = useCallback(
    (dir: -1 | 1) => {
      if (isBasebandAudio) {
        const halfMax = Math.max(0, (effectiveSampleRate - viewBandwidth) / 2);
        const step = Math.min(gridStepHz, Math.max(250, Math.round(viewBandwidth * 0.15)));
        setViewOffset((prev) => Math.max(-halfMax, Math.min(halfMax, prev + dir * step)));
      } else {
        setCenterFreq((prev) => Math.max(0, Math.round(prev + dir * gridStepHz)));
      }
    },
    [effectiveSampleRate, gridStepHz, isBasebandAudio, viewBandwidth]
  );

  const startGridPanHold = useCallback(
    (dir: -1 | 1) => {
      setAutoGridDir(0);
      stopGridPanHold();
      stepCenterGrid(dir);
      panHoldRef.current.timeoutId = window.setTimeout(() => {
        panHoldRef.current.intervalId = window.setInterval(() => {
          stepCenterGrid(dir);
        }, 75);
      }, 200);
    },
    [stepCenterGrid, stopGridPanHold]
  );

  const rawFFTRef = useRef(rawFFT);
  rawFFTRef.current = rawFFT;
  const autoGridDirRef = useRef(autoGridDir);
  autoGridDirRef.current = autoGridDir;
  const peakLevelDbRef = useRef(display.peakLevelDb ?? -50);
  peakLevelDbRef.current = display.peakLevelDb ?? -50;
  const viewOffsetLiveRef = useRef(viewOffset);
  viewOffsetLiveRef.current = viewOffset;

  const cancelAutoBtnHold = useCallback(() => {
    const h = autoHoldRef.current;
    if (h.timerId !== null) {
      window.clearTimeout(h.timerId);
      h.timerId = null;
    }
    h.dir = 0;
    h.longFired = false;
    setHoldingAutoDir(0);
  }, []);

  const startAutoBtnHold = useCallback(
    (dir: -1 | 1) => {
      cancelAutoBtnHold();
      autoHoldRef.current = { dir, timerId: null, longFired: false };
      setHoldingAutoDir(dir);
      autoHoldRef.current.timerId = window.setTimeout(() => {
        const h = autoHoldRef.current;
        if (h.dir !== dir) return;
        h.longFired = true;
        h.timerId = null;
        setHoldingAutoDir(0);
        seekArmedRef.current = null;
        seekHitStreakRef.current = 0;
        setAutoGridMode('continuous');
        setAutoGridDir(dir);
      }, 3000);
    },
    [cancelAutoBtnHold]
  );

  const finishAutoBtnHold = useCallback(
    (dir: -1 | 1) => {
      const h = autoHoldRef.current;
      if (h.dir !== dir) return;
      if (h.timerId !== null) {
        window.clearTimeout(h.timerId);
        h.timerId = null;
      }
      const wasLong = h.longFired;
      h.dir = 0;
      h.longFired = false;
      setHoldingAutoDir(0);
      if (wasLong) return;

      if (autoGridDirRef.current === dir) {
        setAutoGridDir(0);
      } else {
        seekArmedRef.current = null;
        seekHitStreakRef.current = 0;
        setAutoGridMode('seek');
        setAutoGridDir(dir);
      }
    },
    []
  );

  useEffect(() => {
    const onWinUp = () => {
      const h = autoHoldRef.current;
      if (h.dir !== 0) finishAutoBtnHold(h.dir);
    };
    window.addEventListener('pointerup', onWinUp);
    window.addEventListener('pointercancel', cancelAutoBtnHold);
    window.addEventListener('blur', cancelAutoBtnHold);
    return () => {
      cancelAutoBtnHold();
      window.removeEventListener('pointerup', onWinUp);
      window.removeEventListener('pointercancel', cancelAutoBtnHold);
      window.removeEventListener('blur', cancelAutoBtnHold);
    };
  }, [cancelAutoBtnHold, finishAutoBtnHold]);

  // Smooth continuous / seek-to-peak auto-slide loop for frequency grid
  useEffect(() => {
    if (autoGridDir === 0) {
      autoGridFracRef.current = 0;
      seekArmedRef.current = null;
      seekHitStreakRef.current = 0;
      return;
    }

    let rafId = 0;
    let lastTs = performance.now();
    let lastEmitTs = lastTs;
    const minEmitMs = usbConnected || tcpConnected ? 50 : 22;

    const readCenterPeakDb = (): number => {
      const buf = rawFFTRef.current;
      const n = buf.length;
      if (n < 16) return -160;
      const normCenter = isBasebandAudio
        ? 0.5 + viewOffsetLiveRef.current / Math.max(1, effectiveSampleRate)
        : 0.5;
      const centerIdx = Math.max(0, Math.min(n - 1, Math.round(normCenter * (n - 1))));
      const halfW = Math.max(4, Math.floor(n * 0.02));
      const dcIdx = n >> 1;
      const dcSkip = !isBasebandAudio ? Math.min(2, Math.floor(halfW / 3)) : 0;
      let maxDb = -160;
      const lo = Math.max(0, centerIdx - halfW);
      const hi = Math.min(n - 1, centerIdx + halfW);
      for (let i = lo; i <= hi; i++) {
        if (dcSkip > 0 && Math.abs(i - dcIdx) <= dcSkip) continue;
        const v = buf[i];
        if (Number.isFinite(v) && v > maxDb) maxDb = v;
      }
      return maxDb;
    };

    const tick = (now: number) => {
      const elapsedEmit = now - lastEmitTs;
      if (elapsedEmit >= minEmitMs) {
        const dt = Math.min(0.12, (now - lastTs) / 1000);
        lastTs = now;
        lastEmitTs = now;

        if (autoGridMode === 'seek') {
          const thresh = peakLevelDbRef.current;
          const centerDb = readCenterPeakDb();
          if (seekArmedRef.current === null) {
            // If starting directly on an existing peak, leave it first before stopping on the next one
            seekArmedRef.current = centerDb < thresh;
            seekHitStreakRef.current = 0;
          } else if (!seekArmedRef.current) {
            if (centerDb < thresh - 3) {
              seekArmedRef.current = true;
              seekHitStreakRef.current = 0;
            }
          } else if (centerDb >= thresh) {
            seekHitStreakRef.current += 1;
            if (seekHitStreakRef.current >= 2) {
              seekArmedRef.current = null;
              seekHitStreakRef.current = 0;
              setAutoGridDir(0);
              return;
            }
          } else {
            seekHitStreakRef.current = 0;
          }
        }

        const speedHz = Math.max(0.05, autoGridSpeedKhz) * 1000;
        const deltaHz = autoGridDir * speedHz * dt;

        if (isBasebandAudio) {
          const halfMax = Math.max(0, (effectiveSampleRate - viewBandwidth) / 2);
          setViewOffset((prev) => {
            const next = prev + deltaHz;
            if (next <= -halfMax) {
              setAutoGridDir(0);
              return -halfMax;
            }
            if (next >= halfMax) {
              setAutoGridDir(0);
              return halfMax;
            }
            return next;
          });
        } else {
          autoGridFracRef.current += deltaHz;
          const wholeHz = Math.trunc(autoGridFracRef.current);
          if (wholeHz !== 0) {
            autoGridFracRef.current -= wholeHz;
            setCenterFreq((prev) => {
              const next = Math.max(0, prev + wholeHz);
              if (next === 0 && autoGridDir === -1) {
                setAutoGridDir(0);
              }
              return next;
            });
          }
        }
      }
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [
    autoGridDir,
    autoGridMode,
    autoGridSpeedKhz,
    effectiveSampleRate,
    isBasebandAudio,
    tcpConnected,
    usbConnected,
    viewBandwidth,
  ]);

  useEffect(() => {
    window.addEventListener('pointerup', stopGridPanHold);
    window.addEventListener('pointercancel', stopGridPanHold);
    window.addEventListener('blur', stopGridPanHold);
    return () => {
      stopGridPanHold();
      window.removeEventListener('pointerup', stopGridPanHold);
      window.removeEventListener('pointercancel', stopGridPanHold);
      window.removeEventListener('blur', stopGridPanHold);
    };
  }, [stopGridPanHold]);

  const handleSetTuningMode = (next: TuningMode) => {
    setTuningMode(next);
    if (next === 'center') {
      const target = centerFreq + vfoOffset;
      setCenterFreq(target);
      setVfoOffset(0);
      setViewOffset(0);
    }
  };

  const handleLoadWav = async (file: File) => {
    try {
      const ab = await file.arrayBuffer();
      const parsed = parseWavPcm(ab);
      if (parsed) {
        setUsbError(null);
        wavSamplesRef.current = { ...parsed, cursor: 0 };
        setSource((prev) => ({ ...prev, sourceType: 'File Source (WAV)', wavFileName: file.name }));
        setZoomSlider(1.0);
        setViewOffset(0);
      } else {
        setUsbError('Неподдерживаемый или повреждённый WAV файл (поддерживаются PCM 8/16/32-bit).');
      }
    } catch {
      setUsbError('Не удалось прочитать выбранный WAV файл.');
    }
  };

  const handleRequestMic = async () => {
    try {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          },
        });
      } catch {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      }
      try {
        micSourceRef.current?.disconnect();
        micAnalyserRef.current?.disconnect();
      } catch {
        // ignore
      }
      micStreamRef.current?.getTracks().forEach((t) => t.stop());
      micStreamRef.current = stream;
      const ctx = audioEngine.ensureContext();
      if (ctx.state === 'suspended') {
        void ctx.resume();
      }
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 8192;
      analyser.smoothingTimeConstant = 0.45;
      analyser.minDecibels = -120;
      analyser.maxDecibels = 0;
      src.connect(analyser);
      micSourceRef.current = src;
      micAnalyserRef.current = analyser;
      setMicSampleRate(ctx.sampleRate || 48000);
      setMicConnected(true);
      setZoomSlider(1.0);
      setViewOffset(0);
    } catch {
      setMicConnected(false);
      // Fallback back to Simulated RF if user denies mic
      setSource((prev) => ({ ...prev, sourceType: 'Simulated RF' }));
    }
  };

  const visibleBookmarks = useMemo(() => {
    const out: Array<{ name: string; listName: string; bm: Bookmark }> = [];
    for (const [listName, list] of Object.entries(bookmarkLists)) {
      if (!list.showOnWaterfall) continue;
      for (const [name, bm] of Object.entries(list.bookmarks)) {
        out.push({ name, listName, bm });
      }
    }
    return out;
  }, [bookmarkLists]);

  const handleApplyBookmark = (bm: Bookmark) => {
    setRadio((r) => ({ ...r, mode: bm.mode, bandwidth: bm.bandwidth }));
    tuneVfo(bm.frequency);
  };

  const handleUpdateZoomFromWheel = (nextViewBw: number) => {
    setRightWindowOnly(false);
    const minBw = Math.min(1000, effectiveSampleRate);
    const ratio = Math.max(0, Math.min(1, (nextViewBw - minBw) / Math.max(1, effectiveSampleRate - minBw)));
    setZoomSlider(Math.sqrt(ratio));
  };

  const handleToggleRightWindow = useCallback(() => {
    if (isBasebandAudio) return;
    setRightWindowOnly((prev) => {
      if (!prev) {
        prevViewBeforeWindowRef.current = { zoom: zoomSlider, offset: viewOffset };
        return true;
      }
      const restore = prevViewBeforeWindowRef.current ?? { zoom: 1.0, offset: 0 };
      prevViewBeforeWindowRef.current = null;
      setZoomSlider(restore.zoom);
      setViewOffset(restore.offset);
      return false;
    });
  }, [isBasebandAudio, zoomSlider, viewOffset]);

  const finalizeScreenBaseline = useCallback(
    (acc: NonNullable<typeof screenBaseAccumRef.current>) => {
      const len = acc.sum.length;
      const mid = len >> 1;
      const dcHalf = Math.max(3, Math.floor(len * 0.03));
      const invFrames = 1 / Math.max(1, acc.frames);

      const avgArr = new Float32Array(len);
      const rawFloorSamples: number[] = [];
      for (let i = 0; i < len; i++) {
        const a = acc.sum[i] * invFrames;
        avgArr[i] = a;
        if (Math.abs(i - mid) >= dcHalf && Number.isFinite(a) && a > -200) {
          rawFloorSamples.push(a);
        }
      }
      rawFloorSamples.sort((a, b) => a - b);
      const rawFloorEst =
        rawFloorSamples.length > 0 ? rawFloorSamples[Math.floor(rawFloorSamples.length * 0.25)] : -90;

      const floorList: number[] = [];
      const levelsTenths = new Array<number>(len);
      for (let i = 0; i < len; i++) {
        const avgDb = avgArr[i];
        let envDb = avgDb;
        if (acc.frames >= 16 && acc.top4[i] > -500) {
          envDb = acc.top2[i] * 0.5 + acc.top3[i] * 0.35 + acc.top4[i] * 0.15;
        } else if (acc.frames >= 6 && acc.top3[i] > -500) {
          envDb = acc.top2[i] * 0.6 + acc.top3[i] * 0.4;
        } else if (acc.top1[i] > -500) {
          envDb = acc.top1[i];
        }
        const useEnv =
          (envDb - rawFloorEst > 5.8 && envDb - avgDb > 2.2) ||
          envDb - avgDb > 6.2;
        const v = useEnv ? envDb : avgDb;
        levelsTenths[i] = Math.round(v * 10);
        if (Math.abs(i - mid) >= dcHalf && Number.isFinite(v) && v > -200) {
          floorList.push(v);
        }
      }
      floorList.sort((a, b) => a - b);
      const medianFloorDb =
        floorList.length > 0 ? floorList[Math.floor(floorList.length * 0.25)] : -90;

      const f0 = Math.max(0, acc.center - acc.sr / 2);
      const f1 = acc.center + acc.sr / 2;
      const savedBase: BandBaseline = {
        t: Date.now(),
        f0,
        f1,
        gainDb: acc.gainDb,
        agc: acc.agc,
        ds: acc.ds,
        sampleRate: acc.sr,
        medianFloorDb,
        levelsTenths,
        source: 'screen',
      };
      saveScreenBaselineLS(savedBase);
      setScreenBaseline(savedBase);
      setGraphSubtractBaseline(true);
      const durSec = Math.max(0.2, (performance.now() - acc.startedAtMs) / 1000).toFixed(1);
      pushDiagEvent(
        `Фон экрана (${(f0 / 1e6).toFixed(2)}–${(f1 / 1e6).toFixed(2)} MHz)`,
        [
          `Gain: ${savedBase.agc ? 'AGC' : `${savedBase.gainDb.toFixed(1)} dB`} | SR: ${(acc.sr / 1e6).toFixed(4)} MHz | Шум: ${medianFloorDb.toFixed(1)} dB (${acc.frames} кадров, ${durSec} с)`,
        ]
      );
      screenBaseAccumRef.current = null;
      setCapturingScreenBase(false);
      setScreenBasePct(0);
    },
    [pushDiagEvent]
  );

  const createScreenBaseAccum = useCallback(
    (len: number) => {
      const top1 = new Float32Array(len).fill(-1000);
      const top2 = new Float32Array(len).fill(-1000);
      const top3 = new Float32Array(len).fill(-1000);
      const top4 = new Float32Array(len).fill(-1000);
      return {
        startedAtMs: performance.now(),
        frames: 0,
        sum: new Float32Array(len),
        top1,
        top2,
        top3,
        top4,
        center: activeCenterFreq,
        sr: effectiveSampleRate,
        gainDb: source.rtlGainDb,
        agc: source.rtlAgc,
        ds: source.rtlDirectSampling,
      };
    },
    [activeCenterFreq, effectiveSampleRate, source.rtlGainDb, source.rtlAgc, source.rtlDirectSampling]
  );

  const handleCaptureScreenBaseline = useCallback(() => {
    if (!playing || isBasebandAudio || rawFFT.length < 64) return;
    if (capturingScreenBase && screenBaseAccumRef.current && screenBaseAccumRef.current.frames >= 4) {
      finalizeScreenBaseline(screenBaseAccumRef.current);
      return;
    }
    screenBaseAccumRef.current = createScreenBaseAccum(rawFFT.length);
    setScreenBasePct(0);
    setCapturingScreenBase(true);
  }, [
    playing,
    isBasebandAudio,
    rawFFT.length,
    capturingScreenBase,
    finalizeScreenBaseline,
    createScreenBaseAccum,
  ]);

  useEffect(() => {
    if (!capturingScreenBase) return;
    const acc = screenBaseAccumRef.current;
    if (!acc || !playing || isBasebandAudio) {
      screenBaseAccumRef.current = null;
      setCapturingScreenBase(false);
      setScreenBasePct(0);
      return;
    }
    if (
      rawFFT.length !== acc.sum.length ||
      Math.abs(activeCenterFreq - acc.center) > 500 ||
      effectiveSampleRate !== acc.sr ||
      Math.abs(source.rtlGainDb - acc.gainDb) > 0.05 ||
      source.rtlAgc !== acc.agc ||
      source.rtlDirectSampling !== acc.ds
    ) {
      screenBaseAccumRef.current = createScreenBaseAccum(rawFFT.length);
      setScreenBasePct(0);
      return;
    }
    for (let i = 0; i < rawFFT.length; i++) {
      const v = rawFFT[i];
      acc.sum[i] += v;
      if (v > acc.top1[i]) {
        acc.top4[i] = acc.top3[i];
        acc.top3[i] = acc.top2[i];
        acc.top2[i] = acc.top1[i];
        acc.top1[i] = v;
      } else if (v > acc.top2[i]) {
        acc.top4[i] = acc.top3[i];
        acc.top3[i] = acc.top2[i];
        acc.top2[i] = v;
      } else if (v > acc.top3[i]) {
        acc.top4[i] = acc.top3[i];
        acc.top3[i] = v;
      } else if (v > acc.top4[i]) {
        acc.top4[i] = v;
      }
    }
    acc.frames += 1;

    const elapsedMs = performance.now() - acc.startedAtMs;
    const targetMs = 2500;
    const pct = Math.min(99, Math.round((Math.min(elapsedMs / targetMs, acc.frames / 12) || 0) * 100));
    setScreenBasePct(pct);

    if (elapsedMs < targetMs || acc.frames < 12) return;

    finalizeScreenBaseline(acc);
  }, [
    capturingScreenBase,
    fftSerial,
    playing,
    isBasebandAudio,
    rawFFT,
    activeCenterFreq,
    effectiveSampleRate,
    source.rtlGainDb,
    source.rtlAgc,
    source.rtlDirectSampling,
    finalizeScreenBaseline,
  ]);

  const displayFFT = useMemo(
    () =>
      graphSubtractBaseline && screenBaseline && !isBasebandAudio
        ? applyBaselineToSpectrum(rawFFT, screenBaseline, activeCenterFreq, effectiveSampleRate)
        : rawFFT,
    [rawFFT, graphSubtractBaseline, screenBaseline, isBasebandAudio, activeCenterFreq, effectiveSampleRate]
  );

  const baselineStaleReasons = useMemo(() => {
    if (!screenBaseline || isBasebandAudio) return [] as string[];
    const reasons: string[] = [];
    if (screenBaseline.agc !== source.rtlAgc) {
      reasons.push(`AGC ${screenBaseline.agc ? 'вкл→выкл' : 'выкл→вкл'}`);
    } else if (source.rtlAgc) {
      reasons.push('AGC включён (усиление плавает)');
    } else if (Math.abs(screenBaseline.gainDb - source.rtlGainDb) > 1.5) {
      reasons.push(`Gain ${screenBaseline.gainDb.toFixed(0)}≠${source.rtlGainDb.toFixed(0)} дБ`);
    }
    if (screenBaseline.ds !== source.rtlDirectSampling) {
      reasons.push('изменён Direct Sampling');
    }
    if (screenBaseline.sampleRate > 0 && Math.abs(screenBaseline.sampleRate - effectiveSampleRate) > 1000) {
      reasons.push(
        `SR ${(screenBaseline.sampleRate / 1e6).toFixed(2)}≠${(effectiveSampleRate / 1e6).toFixed(2)} МГц`
      );
    }
    const visLeft = activeCenterFreq + viewOffset - viewBandwidth / 2;
    const visRight = activeCenterFreq + viewOffset + viewBandwidth / 2;
    if (visRight < screenBaseline.f0 || visLeft > screenBaseline.f1) {
      reasons.push('вне экрана');
    } else {
      const baseCenter = (screenBaseline.f0 + screenBaseline.f1) / 2;
      const maxShift = Math.max(5000, screenBaseline.sampleRate * 0.02);
      if (Math.abs(activeCenterFreq - baseCenter) > maxShift) {
        reasons.push(
          `сдвиг центра ${(baseCenter / 1e6).toFixed(2)}→${(activeCenterFreq / 1e6).toFixed(2)} МГц`
        );
      }
    }
    if (playing && rawFFT.length >= 16 && visRight >= screenBaseline.f0 && visLeft <= screenBaseline.f1) {
      const n = rawFFT.length;
      const mid = n >> 1;
      const dcHalf = Math.max(3, Math.floor(n * 0.03));
      const step = Math.max(1, Math.floor(n / 128));
      const samples: number[] = [];
      for (let i = 0; i < n; i += step) {
        if (Math.abs(i - mid) < dcHalf) continue;
        const v = rawFFT[i];
        if (Number.isFinite(v) && v > -200) samples.push(v);
      }
      if (samples.length >= 8) {
        samples.sort((a, b) => a - b);
        const liveFloor = samples[Math.floor(samples.length * 0.25)];
        const delta = liveFloor - screenBaseline.medianFloorDb;
        if (Math.abs(delta) > 10) {
          reasons.push(`шум ${delta > 0 ? '+' : ''}${delta.toFixed(0)} дБ`);
        }
      }
    }
    return reasons;
  }, [
    screenBaseline,
    isBasebandAudio,
    source.rtlAgc,
    source.rtlGainDb,
    source.rtlDirectSampling,
    effectiveSampleRate,
    activeCenterFreq,
    viewOffset,
    viewBandwidth,
    playing,
    rawFFT,
  ]);

  const baselineOverlay = useMemo(
    () =>
      screenBaseline && !isBasebandAudio && (graphSubtractBaseline || showBaselineCurve)
        ? {
            f0: screenBaseline.f0,
            f1: screenBaseline.f1,
            gainDb: screenBaseline.gainDb,
            agc: screenBaseline.agc,
            currentGainDb: source.rtlGainDb,
            subtractActive: graphSubtractBaseline,
            showCurve: showBaselineCurve,
            levelsTenths: screenBaseline.levelsTenths,
            staleReason: baselineStaleReasons.length > 0 ? baselineStaleReasons[0] : undefined,
          }
        : null,
    [
      graphSubtractBaseline,
      showBaselineCurve,
      screenBaseline,
      isBasebandAudio,
      source.rtlGainDb,
      baselineStaleReasons,
    ]
  );

  const computeSmartAutoRange = useCallback(() => {
    if (!displayFFT || displayFFT.length < 16) return null;
    const len = displayFFT.length;
    const mid = len >> 1;
    const dcHalf = Math.max(3, Math.floor(len * 0.03));
    const offsetRatio = viewOffset / Math.max(1, effectiveSampleRate / 2);
    const drawSize = (viewBandwidth / Math.max(1, effectiveSampleRate)) * len;
    const drawStart = (len / 2) * (offsetRatio + 1) - drawSize / 2;
    const startIdx = Math.max(0, Math.floor(drawStart));
    const endIdx = Math.min(len - 1, Math.ceil(drawStart + drawSize));
    const spanLen = endIdx - startIdx + 1;
    if (spanLen < 8) return null;

    const step = Math.max(1, Math.floor(spanLen / 512));
    const samples: number[] = [];
    for (let i = startIdx; i <= endIdx; i += step) {
      if (Math.abs(i - mid) < dcHalf) continue;
      const v = displayFFT[i];
      if (Number.isFinite(v) && v > -133) samples.push(v);
    }
    if (samples.length < 4) {
      for (let i = startIdx; i <= endIdx; i += step) {
        if (Number.isFinite(displayFFT[i])) samples.push(displayFFT[i]);
      }
    }
    if (samples.length === 0) return null;

    samples.sort((a, b) => a - b);
    // Use median (~48th pct) as floor reference so noise drops into dark blue and weak tracks pop clearly
    const noiseFloor = samples[Math.floor(samples.length * 0.48)];
    const p985 = samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.985))];

    const targetMin = Math.max(-160, Math.min(-10, Math.round(noiseFloor - 1)));
    // Keep a crisp 24..40 dB contrast window above noise so tracks stand out brightly even beside strong spurs
    const desiredTop = Math.max(noiseFloor + 26, Math.min(p985 + 6, noiseFloor + 40));
    const targetMax = Math.min(0, Math.max(targetMin + 24, Math.round(desiredTop)));
    return { targetMin, targetMax };
  }, [effectiveSampleRate, displayFFT, viewBandwidth, viewOffset]);

  const handleAutoRange = () => {
    const res = computeSmartAutoRange();
    if (res) {
      smoothAutoRangeRef.current = { min: res.targetMin, max: res.targetMax };
      setFftMin(res.targetMin);
      setFftMax(res.targetMax);
    }
  };

  useEffect(() => {
    if (!autoRangeLive) {
      smoothAutoRangeRef.current = null;
      return;
    }
    const now = performance.now();
    if (now - lastAutoRangeTsRef.current < 480) return;
    lastAutoRangeTsRef.current = now;
    const res = computeSmartAutoRange();
    if (!res) return;

    // Slow EMA over noisy FFT readings so transient spikes never jerk the waterfall
    const prevSmoothed = smoothAutoRangeRef.current;
    const smoothed = prevSmoothed
      ? {
          min: prevSmoothed.min * 0.78 + res.targetMin * 0.22,
          max: prevSmoothed.max * 0.78 + res.targetMax * 0.22,
        }
      : { min: res.targetMin, max: res.targetMax };
    smoothAutoRangeRef.current = smoothed;

    const goalMin = Math.round(smoothed.min);
    const goalMax = Math.round(smoothed.max);

    setFftMin((prev) => {
      const diff = goalMin - prev;
      if (Math.abs(diff) <= 3) return prev;
      const step = Math.abs(diff) > 14 ? Math.sign(diff) * 2 : Math.sign(diff);
      return Math.max(-160, Math.min(-10, prev + step));
    });
    setFftMax((prev) => {
      const diff = goalMax - prev;
      if (Math.abs(diff) <= 3) return prev;
      const step = Math.abs(diff) > 14 ? Math.sign(diff) * 2 : Math.sign(diff);
      return Math.min(0, Math.max(-140, prev + step));
    });
  }, [autoRangeLive, computeSmartAutoRange, fftSerial]);

  const handleSetAutoGainLive = useCallback((next: boolean) => {
    setAutoGainLive(next);
    if (next) {
      lastAutoGainTsRef.current = 0;
      setSource((s) => (s.rtlAgc ? { ...s, rtlAgc: false } : s));
    }
  }, []);

  useEffect(() => {
    if (!autoGainLive || !playing || source.rtlAgc || sweepingHardwareRef.current) return;
    const len = rawFFT.length;
    if (len < 64) return;
    const now = performance.now();
    if (now - lastAutoGainTsRef.current < 950) return;
    lastAutoGainTsRef.current = now;

    const mid = len >> 1;
    const dcHalf = Math.max(4, Math.floor(len * 0.04));
    const step = Math.max(1, Math.floor(len / 512));
    const samples: number[] = [];
    let peakDb = -160;
    for (let i = 0; i < len; i += step) {
      if (Math.abs(i - mid) < dcHalf) continue;
      const v = rawFFT[i];
      if (!Number.isFinite(v) || v < -133) continue;
      samples.push(v);
      if (v > peakDb) peakDb = v;
    }
    if (samples.length < 16) return;
    samples.sort((a, b) => a - b);
    const floorDb = samples[Math.floor(samples.length * 0.3)];

    let curIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < R820T_GAINS_DB.length; i++) {
      const d = Math.abs(R820T_GAINS_DB[i] - source.rtlGainDb);
      if (d < bestDist) {
        bestDist = d;
        curIdx = i;
      }
    }

    let nextIdx = curIdx;
    if (peakDb > -18 || floorDb > -75) {
      nextIdx = Math.max(0, curIdx - 2);
    } else if (peakDb > -24 || (floorDb > -81 && curIdx > 10)) {
      nextIdx = Math.max(0, curIdx - 1);
    } else if (
      (peakDb < -36 && floorDb < -89 && curIdx < 15) ||
      (peakDb < -56 && floorDb < -92 && curIdx < 17)
    ) {
      nextIdx = curIdx + 1;
    }

    if (nextIdx !== curIdx) {
      const targetGain = R820T_GAINS_DB[nextIdx];
      setSource((s) => (s.rtlGainDb === targetGain && !s.rtlAgc ? s : { ...s, rtlAgc: false, rtlGainDb: targetGain }));
    }
  }, [autoGainLive, playing, source.rtlAgc, source.rtlGainDb, rawFFT, fftSerial]);

  return (
    <div className="flex flex-col h-screen w-screen overflow-hidden bg-[var(--sdr-bg)] text-[var(--sdr-text)]">
      {/* Top Toolbar (matching main_window.cpp) */}
      <header className="h-12 shrink-0 flex items-center justify-between gap-2 px-2.5 bg-[var(--sdr-window-bg)] border-b border-[var(--sdr-border)]">
        <div className="flex items-center gap-1.5 min-w-0 flex-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <button
            type="button"
            onClick={() => setShowMenu((v) => !v)}
            title="Toggle Sidebar Menu"
            className="p-1.5 shrink-0 rounded bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] border border-[var(--sdr-border)]"
          >
            <Menu className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => setPlaying((p) => !p)}
            title={playing ? 'Stop SDR' : 'Start SDR'}
            className={`p-1.5 shrink-0 rounded border border-[var(--sdr-border)] ${
              playing
                ? 'bg-red-600/80 hover:bg-red-500 text-white'
                : 'bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)]'
            }`}
          >
            {playing ? <Square className="w-4 h-4 fill-current" /> : <Play className="w-4 h-4 fill-current" />}
          </button>

          {/* Mute + Volume */}
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                audioEngine.ensureContext();
                if (radio.enabled && (usbConnected || tcpConnected)) {
                  iqDemodulator.start();
                }
                setMuted((m) => !m);
              }}
              title={muted ? 'Unmute Audio' : 'Mute Audio'}
              className={`p-1.5 rounded border border-[var(--sdr-border)] ${
                muted
                  ? 'bg-amber-500/20 text-amber-300 border-amber-500/50'
                  : 'bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)]'
              }`}
            >
              {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={volume}
              onChange={(e) => setVolume(Number(e.target.value))}
              className="w-20 accent-[var(--sdr-slider)] hidden xl:block"
              title={`Volume: ${Math.round(volume * 100)}%`}
            />
          </div>

          {/* Interactive Frequency Selector */}
          <FrequencySelect
            frequencyHz={
              isBasebandAudio
                ? Math.max(0, activeCenterFreq + viewOffset)
                : radio.enabled
                  ? vfoFreq
                  : Math.max(0, centerFreq + source.manualOffsetHz)
            }
            disabled={isBasebandAudio}
            onChange={tuneVfo}
          />

          {/* Normal vs Center Tuning Toggle */}
          <button
            type="button"
            onClick={() => handleSetTuningMode(tuningMode === 'center' ? 'normal' : 'center')}
            title={
              tuningMode === 'center'
                ? 'Фиксация по центру (приёмник всегда в центре экрана; клик — обычный режим)'
                : 'Обычный режим настройки (маркер двигается по экрану; клик — фиксация по центру)'
            }
            className={`h-[30px] w-[30px] shrink-0 rounded border border-[var(--sdr-border)] flex items-center justify-center transition-colors ${
              tuningMode === 'center'
                ? 'bg-[var(--sdr-tab-active)] text-white'
                : 'bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)]'
            }`}
          >
            {tuningMode === 'center' ? (
              <Crosshair className="w-4 h-4" />
            ) : (
              <MoveHorizontal className="w-4 h-4" />
            )}
          </button>

          {/* Smooth Grid Pan Buttons + Step Selector */}
          <div
            className="h-[30px] shrink-0 flex items-center rounded border border-[var(--sdr-border)] overflow-hidden bg-black/25"
            title="Сдвиг сетки по шагу: нажимайте для шага или удерживайте для плавного хода"
          >
            <button
              type="button"
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                startGridPanHold(-1);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  stepCenterGrid(-1);
                }
              }}
              title={`Сдвинуть сетку ниже (−${gridStepHz >= 1000 ? `${gridStepHz / 1000} кГц` : `${gridStepHz} Гц`}). Удерживайте для плавного хода`}
              className="h-full w-7 shrink-0 flex items-center justify-center bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] active:bg-[var(--sdr-tab-active)] border-r border-[var(--sdr-border)] transition-colors select-none"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <div
              className="relative h-full min-w-[30px] flex items-center justify-center px-1.5 hover:bg-[var(--sdr-button-hover)] transition-colors cursor-pointer"
              title={`Шаг перемещения сетки: ${gridStepHz / 1000} кГц (нажмите, чтобы выбрать)`}
            >
              <span className="text-[11px] font-mono text-[var(--sdr-text)] leading-none select-none">
                {gridStepHz / 1000}
              </span>
              <select
                value={gridStepHz}
                onChange={(e) => setGridStepHz(Number(e.target.value))}
                aria-label="Шаг перемещения сетки"
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
              >
                {[5000, 10000, 25000, 50000, 100000, 250000, 500000].map((v) => (
                  <option
                    key={v}
                    value={v}
                    style={{ backgroundColor: 'var(--sdr-popup-bg)', color: 'var(--sdr-text)' }}
                  >
                    {v / 1000} кГц
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                startGridPanHold(1);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  stepCenterGrid(1);
                }
              }}
              title={`Сдвинуть сетку выше (+${gridStepHz >= 1000 ? `${gridStepHz / 1000} кГц` : `${gridStepHz} Гц`}). Удерживайте для плавного хода`}
              className="h-full w-7 shrink-0 flex items-center justify-center bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] active:bg-[var(--sdr-tab-active)] border-l border-[var(--sdr-border)] transition-colors select-none"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>

          {/* Continuous / Seek-to-Peak Auto-Slide Grid Controls */}
          <div
            className="h-[30px] shrink-0 flex items-center rounded border border-[var(--sdr-border)] overflow-hidden bg-black/25"
            title={`Автосдвиг сетки: короткое нажатие — до следующего пика (по линии «Порог ${(display.peakLevelDb ?? -50).toFixed(0)} dB»); удержание >3 сек — без остановки; повторное нажатие — стоп`}
          >
            <button
              type="button"
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                e.preventDefault();
                startAutoBtnHold(-1);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  if (autoGridDirRef.current === -1) {
                    setAutoGridDir(0);
                  } else {
                    seekArmedRef.current = null;
                    seekHitStreakRef.current = 0;
                    setAutoGridMode('seek');
                    setAutoGridDir(-1);
                  }
                }
              }}
              title={
                autoGridDir === -1
                  ? autoGridMode === 'seek'
                    ? 'Поиск пика влево (повторное нажатие — стоп)'
                    : 'Плавный автосдвиг влево без остановки (нажмите для стопа)'
                  : `Короткое нажатие — до следующего пика влево (−${autoGridSpeedKhz} кГц/с); удержание >3 сек — без остановки`
              }
              className={`h-full w-7 shrink-0 flex items-center justify-center border-r border-[var(--sdr-border)] transition-colors touch-none select-none ${
                autoGridDir === -1
                  ? autoGridMode === 'seek'
                    ? 'bg-emerald-600 text-white'
                    : 'bg-sky-600 text-white'
                  : holdingAutoDir === -1
                    ? 'bg-sky-500/30 ring-1 ring-inset ring-sky-400 text-[var(--sdr-text)]'
                    : 'bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)]'
              }`}
            >
              <ChevronsLeft className="w-4 h-4" />
            </button>
            {editingAutoSpeed ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const cleaned = autoSpeedDraft.trim().replace(',', '.');
                  if (cleaned !== '') {
                    const val = Number(cleaned);
                    if (Number.isFinite(val)) {
                      setAutoGridSpeedKhz(Math.max(0.1, Math.min(5000, Math.round(val * 10) / 10)));
                    }
                  }
                  setEditingAutoSpeed(false);
                }}
                className="flex items-center h-full px-1.5 gap-1 bg-black/40"
              >
                <input
                  autoFocus
                  type="text"
                  inputMode="decimal"
                  value={autoSpeedDraft}
                  onFocus={(e) => e.currentTarget.select()}
                  onChange={(e) => setAutoSpeedDraft(e.target.value)}
                  onBlur={() => {
                    const cleaned = autoSpeedDraft.trim().replace(',', '.');
                    if (cleaned !== '') {
                      const val = Number(cleaned);
                      if (Number.isFinite(val)) {
                        setAutoGridSpeedKhz(Math.max(0.1, Math.min(5000, Math.round(val * 10) / 10)));
                      }
                    }
                    setEditingAutoSpeed(false);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      setAutoSpeedDraft('');
                      setEditingAutoSpeed(false);
                    }
                  }}
                  aria-label="Скорость плавного сдвига (кГц/с)"
                  title="Скорость плавного сдвига (кГц/с) — от 0.1 до 5000"
                  className="w-9 bg-transparent text-[11px] font-mono text-[var(--sdr-text)] text-center outline-none"
                />
                <span className="text-[10px] text-[var(--sdr-text-disabled)] whitespace-nowrap select-none">кГц/с</span>
              </form>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setAutoSpeedDraft(String(autoGridSpeedKhz));
                  setEditingAutoSpeed(true);
                }}
                title={`Скорость плавного сдвига: ${autoGridSpeedKhz} кГц/с (нажмите, чтобы изменить)`}
                className="h-full min-w-[30px] px-1.5 flex items-center justify-center text-[11px] font-mono text-[var(--sdr-text)] hover:bg-[var(--sdr-button-hover)] transition-colors cursor-pointer select-none"
              >
                {autoGridSpeedKhz}
              </button>
            )}
            <button
              type="button"
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                e.preventDefault();
                startAutoBtnHold(1);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  if (autoGridDirRef.current === 1) {
                    setAutoGridDir(0);
                  } else {
                    seekArmedRef.current = null;
                    seekHitStreakRef.current = 0;
                    setAutoGridMode('seek');
                    setAutoGridDir(1);
                  }
                }
              }}
              title={
                autoGridDir === 1
                  ? autoGridMode === 'seek'
                    ? 'Поиск пика вправо (повторное нажатие — стоп)'
                    : 'Плавный автосдвиг вправо без остановки (нажмите для стопа)'
                  : `Короткое нажатие — до следующего пика вправо (+${autoGridSpeedKhz} кГц/с); удержание >3 сек — без остановки`
              }
              className={`h-full w-7 shrink-0 flex items-center justify-center border-l border-[var(--sdr-border)] transition-colors touch-none select-none ${
                autoGridDir === 1
                  ? autoGridMode === 'seek'
                    ? 'bg-emerald-600 text-white'
                    : 'bg-sky-600 text-white'
                  : holdingAutoDir === 1
                    ? 'bg-sky-500/30 ring-1 ring-inset ring-sky-400 text-[var(--sdr-text)]'
                    : 'bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)]'
              }`}
            >
              <ChevronsRight className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Right side: Collapsible Utility Tray (Day/Night, USB, Presets, FPS Pause/Resume, Radio/SNR) + Logo */}
        <div className="flex items-center gap-1.5 shrink-0">
          {showTopExtras ? (
            <div className="flex items-center gap-1.5 px-1.5 py-0.5 rounded border border-[var(--sdr-border)]/70 bg-black/15">
              {/* Day / Night Theme Switch */}
              <button
                type="button"
                onClick={handleToggleDayNight}
                title={
                  themeName === 'Light'
                    ? 'Включить ночную тему'
                    : 'Включить дневную тему (Light)'
                }
                className="p-1 rounded border border-[var(--sdr-border)] bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] text-[var(--sdr-text)] transition-colors"
              >
                {themeName === 'Light' ? (
                  <Moon className="w-3.5 h-3.5 text-sky-600" />
                ) : (
                  <Sun className="w-3.5 h-3.5 text-amber-300" />
                )}
              </button>

              {/* Hardware USB / TCP Status Badge */}
              <button
                type="button"
                onClick={() => {
                  if (!usbConnected && !tcpConnected && usbPairedCount > 0) {
                    void handleConnectUsb();
                  } else {
                    setShowMenu(true);
                    setOpenMenus((prev) => ({ ...prev, Source: true }));
                    if (!usbConnected && !tcpConnected) {
                      setSource((prev) => ({
                        ...prev,
                        sourceType: 'RTL-SDR (WebUSB)',
                        sampleRate: Math.min(2_400_000, prev.sampleRate),
                      }));
                    }
                  }
                }}
                title={
                  usbConnected
                    ? `Подключён: ${usbInfo?.productName || 'RTL-SDR'} (${usbInfo?.tunerType})`
                    : tcpConnected
                      ? `Подключён RTL-TCP: ${source.rtlTcpUrl}`
                      : usbPairedCount > 0
                        ? 'RTL-SDR найден в браузере — нажмите, чтобы запустить приём'
                        : 'USB RTL-SDR не подключён — нажмите, чтобы открыть Source и выбрать USB-устройство'
                }
                className={`flex items-center gap-1 px-1.5 py-0.5 rounded border text-[11px] font-medium transition-colors ${
                  usbConnected || tcpConnected
                    ? 'bg-emerald-600/25 border-emerald-500/70 text-emerald-500'
                    : usbPairedCount > 0
                      ? 'bg-sky-500/20 border-sky-400/70 text-sky-400'
                      : 'bg-[var(--sdr-button)] border-[var(--sdr-border)] text-[var(--sdr-text-disabled)] hover:text-[var(--sdr-text)]'
                }`}
              >
                <Usb className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden sm:inline">
                  {usbConnected
                    ? usbInfo?.isBlogV4
                      ? 'USB: V4'
                      : `USB: ${usbInfo?.tunerType || 'RTL'}`
                    : tcpConnected
                      ? 'RTL-TCP'
                      : usbPairedCount > 0
                        ? 'USB найден'
                        : 'USB: нет'}
                </span>
              </button>

              {/* Quick Quality & Analyzer Presets */}
              <div
                className="hidden xl:flex items-center rounded border border-[var(--sdr-border)] overflow-hidden text-[11px]"
                title="Профиль нагрузки: Мин / Сред / Макс / Анализатор (без водопада и звука)"
              >
                {(['low', 'medium', 'high', 'analyzer'] as const).map((key) => {
                  const p = QUALITY_PRESETS[key];
                  const isSelected = activePreset === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      title={p.description}
                      onClick={() => handleApplyQualityPreset(key)}
                      className={`px-2 py-0.5 transition-colors border-r last:border-r-0 border-[var(--sdr-border)] ${
                        isSelected
                          ? 'bg-[var(--sdr-tab-active)] text-white font-semibold'
                          : 'bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] text-[var(--sdr-text)]'
                      }`}
                    >
                      {p.shortLabel}
                    </button>
                  );
                })}
              </div>

              {/* Live FPS Badge — click to pause/resume FPS counting */}
              <button
                type="button"
                onClick={toggleFpsPaused}
                title={
                  fpsPaused
                    ? 'Подсчёт FPS на паузе (экономия CPU) — нажмите, чтобы возобновить'
                    : perfStats.status === 'idle'
                      ? 'Приёмник остановлен · Нажмите, чтобы поставить подсчёт FPS на паузу'
                      : `Частота графика: ${perfStats.actualFps} FPS · Нагрузка вкладки: ${perfStats.cpuPct}%${
                          perfStats.underruns > 0 ? ` · Пропуски звука: ${perfStats.underruns}` : ''
                        } · Нажмите, чтобы поставить на паузу`
                }
                className={`flex items-center gap-1 px-1.5 py-0.5 rounded border text-[11px] font-mono transition-colors ${
                  fpsPaused
                    ? 'bg-[var(--sdr-button)] border-[var(--sdr-border)] text-[var(--sdr-text-disabled)]'
                    : perfStats.status === 'overload'
                      ? 'bg-red-600/25 border-red-500 text-red-400'
                      : perfStats.status === 'warn'
                        ? 'bg-amber-500/20 border-amber-500/70 text-amber-400'
                        : 'bg-[var(--sdr-button)] border-[var(--sdr-border)] text-[var(--sdr-text)]'
                }`}
              >
                {fpsPaused ? (
                  <>
                    <Pause className="w-3 h-3 shrink-0" />
                    <span>FPS: пауза</span>
                  </>
                ) : (
                  <>
                    <span
                      className={`w-2 h-2 rounded-full shrink-0 ${
                        perfStats.status === 'idle'
                          ? 'bg-slate-500'
                          : perfStats.status === 'overload'
                            ? 'bg-red-500'
                            : perfStats.status === 'warn'
                              ? 'bg-amber-400'
                              : 'bg-emerald-400'
                      }`}
                    />
                    {perfStats.status === 'idle' ? (
                      <span>Стоп</span>
                    ) : (
                      <span>
                        {perfStats.actualFps} FPS · {perfStats.cpuPct}%
                      </span>
                    )}
                  </>
                )}
              </button>

              <div className="hidden lg:flex items-center gap-2">
                <span
                  className={`text-[11px] font-mono px-1.5 py-0.5 rounded bg-[var(--sdr-button)] border border-[var(--sdr-border)] ${
                    radio.enabled ? '' : 'text-[var(--sdr-text-disabled)]'
                  }`}
                >
                  {radio.enabled ? `${radio.mode} · ${(radio.bandwidth / 1000).toFixed(1)} kHz` : 'Radio: OFF'}
                </span>
                {radio.enabled && <SnrMeter snrDb={snrDb} />}
              </div>

              <button
                type="button"
                onClick={toggleTopExtras}
                title="Скрыть панель FPS, USB и темы (снижает нагрузку)"
                className="p-1 rounded border border-[var(--sdr-border)] bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] text-[var(--sdr-text-disabled)] hover:text-[var(--sdr-text)] transition-colors"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={toggleTopExtras}
              title="Показать панель: День/Ночь, USB, FPS и качество"
              className="h-[30px] flex items-center gap-1 px-2 rounded border border-[var(--sdr-border)] bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] text-[11px] text-[var(--sdr-text)] transition-colors"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              <SlidersHorizontal className="w-3.5 h-3.5" />
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowCredits(true)}
            title="About SDR++"
            className="p-0.5 shrink-0 rounded hover:bg-[var(--sdr-button-hover)]"
          >
            <img src="/sdrpp.png" alt="SDR++" className="w-8 h-8 rounded" />
          </button>
        </div>
      </header>

      {/* Main 3-Column Workspace */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Left Sidebar */}
        {showMenu && (
          <>
            <aside
              style={{ width: menuWidth }}
              className="shrink-0 h-full overflow-y-auto bg-[var(--sdr-window-bg)] border-r border-[var(--sdr-border)]"
            >
              <AccordionSection
                title="Source"
                badge={
                  usbConnected
                    ? usbInfo?.isBlogV4
                      ? 'V4 USB'
                      : 'USB'
                    : tcpConnected
                      ? 'TCP'
                      : source.sourceType === 'Simulated RF'
                        ? `${(effectiveSampleRate / 1e6).toFixed(2)}M`
                        : source.sourceType === 'RTL-SDR (WebUSB)' || source.sourceType === 'RTL-TCP (WebSocket)'
                          ? 'Idle'
                          : 'Live'
                }
                open={!!openMenus['Source']}
                onToggle={() => setOpenMenus((p) => ({ ...p, Source: !p['Source'] }))}
              >
                <SourcePanel
                  source={source}
                  playing={playing}
                  usbConnected={usbConnected}
                  usbInfo={usbInfo}
                  usbError={usbError}
                  tcpConnected={tcpConnected}
                  onChange={setSource}
                  onConnectUsb={handleConnectUsb}
                  onDisconnectUsb={handleDisconnectUsb}
                  onConnectTcp={handleConnectTcp}
                  onDisconnectTcp={handleDisconnectTcp}
                  onLoadWavFile={handleLoadWav}
                  onRequestMic={handleRequestMic}
                  micConnected={micConnected}
                  micSampleRate={micSampleRate}
                  autoGainLive={autoGainLive}
                  onSetAutoGainLive={handleSetAutoGainLive}
                />
              </AccordionSection>

              <AccordionSection
                title="Radio"
                badge={radio.enabled ? radio.mode : 'OFF'}
                enabled={radio.enabled}
                onToggleEnabled={(enabled) => setRadio((r) => ({ ...r, enabled }))}
                enabledTitle={
                  radio.enabled
                    ? 'Отключить модуль Radio (убрать аудиодемодулятор и полосу VFO)'
                    : 'Включить модуль Radio'
                }
                open={!!openMenus['Radio']}
                onToggle={() => setOpenMenus((p) => ({ ...p, Radio: !p['Radio'] }))}
              >
                <RadioPanel radio={radio} onChange={setRadio} />
              </AccordionSection>

              <AccordionSection
                title="Top Signals"
                badge={`${rankerHistory.length}`}
                open={!!openMenus['Top Signals']}
                onToggle={() => setOpenMenus((p) => ({ ...p, 'Top Signals': !p['Top Signals'] }))}
              >
                <BandRankerPanel
                  playing={playing}
                  sampleRate={effectiveSampleRate}
                  source={source}
                  settings={bandRankerCfg}
                  history={rankerHistory}
                  presets={rankerPresets}
                  onChangeSettings={setBandRankerCfg}
                  onAddRun={(run) => setRankerHistory((h) => [...h, run].slice(-300))}
                  onClearHistory={() => setRankerHistory([])}
                  onSavePreset={(name, st) => {
                    if (!isSafeKey(name)) return;
                    setRankerPresets((p) => ({ ...p, [name]: st }));
                  }}
                  onDeletePreset={(name) => {
                    if (!isSafeKey(name)) return;
                    setRankerPresets((p) => {
                      const next = { ...p };
                      delete next[name];
                      return next;
                    });
                  }}
                  onSetRtlGain={(g) => setSource((s) => ({ ...s, rtlAgc: false, rtlGainDb: g }))}
                  onSetRtlDS={(ds) => setSource((s) => ({ ...s, rtlDirectSampling: ds }))}
                  onTuneFreq={tuneVfo}
                  isHardwareConnected={usbConnected || tcpConnected}
                  onCaptureHardwareSpectrum={handleCaptureHardwareSpectrum}
                  onSweepStateChange={handleSweepStateChange}
                  onLogEvent={pushDiagEvent}
                  baseline={baseline}
                  onChangeBaseline={(next) => {
                    saveBaselineLS(next);
                    setBaseline(next);
                  }}
                />
              </AccordionSection>

              <AccordionSection
                title="Frequency Manager"
                open={!!openMenus['Frequency Manager']}
                onToggle={() =>
                  setOpenMenus((p) => ({ ...p, 'Frequency Manager': !p['Frequency Manager'] }))
                }
              >
                <FrequencyManagerPanel
                  lists={bookmarkLists}
                  selectedList={selectedBmList}
                  bookmarkDispMode={bookmarkDispMode}
                  currentFreq={vfoFreq}
                  currentBw={radio.bandwidth}
                  currentMode={radio.mode}
                  onSelectList={setSelectedBmList}
                  onChangeDispMode={setBookmarkDispMode}
                  onAddBookmark={(name, bm) => {
                    if (!isSafeKey(name) || !isSafeKey(selectedBmList)) return;
                    setBookmarkLists((prev) => {
                      const list = prev[selectedBmList];
                      if (!list) return prev;
                      return {
                        ...prev,
                        [selectedBmList]: {
                          ...list,
                          bookmarks: { ...list.bookmarks, [name]: bm },
                        },
                      };
                    });
                  }}
                  onDeleteBookmark={(name) => {
                    if (!isSafeKey(name) || !isSafeKey(selectedBmList)) return;
                    setBookmarkLists((prev) => {
                      const list = prev[selectedBmList];
                      if (!list) return prev;
                      const copy = { ...list.bookmarks };
                      delete copy[name];
                      return {
                        ...prev,
                        [selectedBmList]: { ...list, bookmarks: copy },
                      };
                    });
                  }}
                  onApplyBookmark={handleApplyBookmark}
                  onCreateList={(name) => {
                    if (!isSafeKey(name)) return;
                    setBookmarkLists((prev) => ({
                      ...prev,
                      [name]: { showOnWaterfall: true, bookmarks: {} },
                    }));
                    setSelectedBmList(name);
                  }}
                />
              </AccordionSection>

              <AccordionSection
                title="Recorder"
                open={!!openMenus['Recorder']}
                onToggle={() => setOpenMenus((p) => ({ ...p, Recorder: !p['Recorder'] }))}
              >
                <RecorderPanel playing={playing} />
              </AccordionSection>

              <AccordionSection
                title="Band Plan"
                badge={bandPlanCfg.selectedPlan}
                open={!!openMenus['Band Plan']}
                onToggle={() => setOpenMenus((p) => ({ ...p, 'Band Plan': !p['Band Plan'] }))}
              >
                <BandPlanPanel
                  enabled={bandPlanCfg.enabled}
                  selectedPlan={bandPlanCfg.selectedPlan}
                  position={bandPlanCfg.position}
                  onChange={setBandPlanCfg}
                />
              </AccordionSection>

              <AccordionSection
                title="Display"
                badge={display.colorMap}
                open={!!openMenus['Display']}
                onToggle={() => setOpenMenus((p) => ({ ...p, Display: !p['Display'] }))}
              >
                <DisplayPanel
                  display={display}
                  onChange={setDisplay}
                  onApplyPreset={handleApplyQualityPreset}
                />
              </AccordionSection>

              <AccordionSection
                title="Theme & VFO Color"
                badge={themeName}
                open={!!openMenus['Theme']}
                onToggle={() => setOpenMenus((p) => ({ ...p, Theme: !p['Theme'] }))}
              >
                <ThemeAndVfoPanel
                  themeName={themeName}
                  vfoColor={vfoColor}
                  onChangeTheme={setThemeName}
                  onChangeVfoColor={setVfoColor}
                />
              </AccordionSection>

              <AccordionSection
                title="Снимок (Текст-лог)"
                badge="Анализ"
                open={!!openMenus['DiagnosticLog']}
                onToggle={() => setOpenMenus((p) => ({ ...p, DiagnosticLog: !p['DiagnosticLog'] }))}
              >
                <DiagnosticLogPanel
                  playing={playing}
                  rawFFT={rawFFT}
                  cleanFFT={displayFFT}
                  fftSerial={fftSerial}
                  centerFreq={activeCenterFreq}
                  vfoFreq={vfoFreq}
                  viewOffset={viewOffset}
                  viewBandwidth={viewBandwidth}
                  sampleRate={effectiveSampleRate}
                  fftMin={fftMin}
                  fftMax={fftMax}
                  source={source}
                  display={display}
                  usbConnected={usbConnected}
                  usbInfo={usbInfo}
                  tcpConnected={tcpConnected}
                  autoGridDir={autoGridDir}
                  autoGridSpeedKhz={autoGridSpeedKhz}
                  autoGainLive={autoGainLive}
                  baseline={screenBaseline}
                  graphSubtractBaseline={graphSubtractBaseline}
                  showAccuracyZones={showAccuracyZones}
                  holdResetSerial={holdResetSerial}
                  events={diagEvents}
                  onClearEvents={() => setDiagEvents([])}
                />
              </AccordionSection>
            </aside>

            {/* Resizable Splitter */}
            <div
              onMouseDown={(e) => {
                sidebarDragRef.current = { startX: e.clientX, initW: menuWidth };
                const onMove = (ev: MouseEvent) => {
                  if (!sidebarDragRef.current) return;
                  const next = Math.max(240, Math.min(520, sidebarDragRef.current.initW + (ev.clientX - sidebarDragRef.current.startX)));
                  setMenuWidth(next);
                };
                const onUp = () => {
                  sidebarDragRef.current = null;
                  window.removeEventListener('mousemove', onMove);
                  window.removeEventListener('mouseup', onUp);
                };
                window.addEventListener('mousemove', onMove);
                window.addEventListener('mouseup', onUp);
              }}
              className="w-1 shrink-0 cursor-ew-resize bg-[var(--sdr-border)]/40 hover:bg-[var(--sdr-slider)] transition-colors"
            />
          </>
        )}

        {/* Center Oscilloscope Analyzer Bar + Waterfall & Spectrum */}
        <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
          {showAnalyzerBar ? (
            <div className="shrink-0 flex flex-wrap items-center justify-between gap-1.5 px-2 py-1.5 bg-[var(--sdr-window-bg)] border-b border-[var(--sdr-border)] text-[11px] leading-none select-none">
              {/* Peak Hold Controls */}
              <div className="flex flex-wrap items-center gap-1 min-w-0">
                <button
                  type="button"
                  onClick={() =>
                    setDisplay((d) => {
                      const next = !d.fftHold;
                      return { ...d, fftHold: next, fftHoldInfinite: next ? false : d.fftHoldInfinite };
                    })
                  }
                  title="Обычный FFT Hold (максимумы постепенно затухают)"
                  className={`h-6 px-2 whitespace-nowrap shrink-0 inline-flex items-center justify-center gap-1 rounded border transition-colors ${
                    display.fftHold
                      ? 'bg-sky-600/30 border-sky-400 text-sky-200 font-semibold'
                      : 'bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] border-[var(--sdr-border)]'
                  }`}
                >
                  Hold
                </button>

                <button
                  type="button"
                  onClick={() =>
                    setDisplay((d) => {
                      const next = !d.fftHoldInfinite;
                      return { ...d, fftHoldInfinite: next, fftHold: next ? false : d.fftHold };
                    })
                  }
                  title="Фиксировать максимумы без затухания — пики (например, от хлопка) остаются на графике, пока не нажмёте «Сброс»"
                  className={`h-6 px-2 whitespace-nowrap shrink-0 inline-flex items-center justify-center gap-1 rounded border transition-colors ${
                    display.fftHoldInfinite
                      ? 'bg-amber-500/25 border-amber-400 text-amber-200 font-semibold'
                      : 'bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] border-[var(--sdr-border)]'
                  }`}
                >
                  <Lock className="w-3 h-3 shrink-0" />
                  <span>Фикс. ∞</span>
                </button>

                <button
                  type="button"
                  disabled={!playing || isBasebandAudio}
                  onClick={handleCaptureScreenBaseline}
                  title={
                    capturingScreenBase
                      ? 'Сбор фона (2.5 с, ловит даже медленные импульсные помехи) — нажмите ещё раз, чтобы завершить досрочно'
                      : 'Запомнить фон и медленные/импульсные помехи текущего экрана (2.5 с без антенны) и сразу вычесть их на графике'
                  }
                  className={`h-6 px-2 whitespace-nowrap shrink-0 inline-flex items-center justify-center gap-1 rounded border transition-colors disabled:opacity-45 ${
                    capturingScreenBase
                      ? 'bg-amber-600/30 border-amber-400 text-amber-200 font-semibold'
                      : 'border-[var(--sdr-border)] bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)]'
                  }`}
                >
                  {capturingScreenBase ? `Фон ${screenBasePct}%` : 'Фон'}
                </button>

                <button
                  type="button"
                  disabled={!screenBaseline}
                  onClick={() => setGraphSubtractBaseline((v) => !v)}
                  title={
                    !screenBaseline
                      ? 'Сначала нажмите «Фон» (без антенны) — он хранится отдельно от слепка сканера Top Signals'
                      : baselineStaleReasons.length > 0
                        ? `⚠ Фон может быть неактуален: ${baselineStaleReasons.join(' · ')}. Нажмите «Фон», чтобы обновить.\n(${(screenBaseline.f0 / 1e6).toFixed(2)}–${(screenBaseline.f1 / 1e6).toFixed(2)} МГц, шум ${screenBaseline.medianFloorDb.toFixed(1)} дБ)`
                        : `Вычитать сохранённый «Фон» прямо на графике (независим от слепка сканера Top Signals)\n(${(screenBaseline.f0 / 1e6).toFixed(2)}–${(screenBaseline.f1 / 1e6).toFixed(2)} МГц, шум ${screenBaseline.medianFloorDb.toFixed(1)} дБ)`
                  }
                  className={`h-6 px-2 whitespace-nowrap shrink-0 inline-flex items-center justify-center gap-1 rounded border transition-colors ${
                    !screenBaseline
                      ? 'bg-[var(--sdr-button)] border-[var(--sdr-border)] opacity-45 cursor-not-allowed'
                      : baselineStaleReasons.length > 0
                        ? graphSubtractBaseline
                          ? 'bg-amber-600/30 border-amber-400/80 text-amber-200 font-semibold'
                          : 'bg-amber-500/10 hover:bg-amber-500/20 border-amber-400/60 text-amber-300'
                        : graphSubtractBaseline
                          ? 'bg-emerald-600/25 border-emerald-400/70 text-emerald-200 font-semibold'
                          : 'bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] border-[var(--sdr-border)]'
                  }`}
                >
                  {screenBaseline && baselineStaleReasons.length > 0 && (
                    <AlertTriangle className="w-3 h-3 shrink-0 text-amber-300" />
                  )}
                  <span>−Фон</span>
                </button>

                <button
                  type="button"
                  disabled={!screenBaseline}
                  onClick={() => setShowBaselineCurve((v) => !v)}
                  title={
                    !screenBaseline
                      ? 'Нет сохранённого «Фона» для отображения'
                      : baselineStaleReasons.length > 0
                        ? `Показать/скрыть кривую «Фона» (⚠ ${baselineStaleReasons.join(' · ')})`
                        : 'Показать/скрыть кривую сохранённого «Фона» пунктиром прямо на графике (видно, какие пики и шум запомнились)'
                  }
                  className={`h-6 px-1.5 whitespace-nowrap shrink-0 inline-flex items-center justify-center rounded border transition-colors ${
                    !screenBaseline
                      ? 'bg-[var(--sdr-button)] border-[var(--sdr-border)] opacity-45 cursor-not-allowed'
                      : showBaselineCurve
                        ? baselineStaleReasons.length > 0
                          ? 'bg-amber-600/30 border-amber-400/80 text-amber-200'
                          : 'bg-emerald-600/25 border-emerald-400/70 text-emerald-200'
                        : 'bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] border-[var(--sdr-border)]'
                  }`}
                >
                  <Eye className="w-3.5 h-3.5 shrink-0" />
                </button>

                <button
                  type="button"
                  onClick={() =>
                    setShowAccuracyZones((v) => {
                      const next = !v;
                      try {
                        localStorage.setItem('sdrpp_accuracy_zones', JSON.stringify(next));
                      } catch {
                        // ignore
                      }
                      return next;
                    })
                  }
                  title="Затемнить неточные зоны (центр DC и края фильтра) и оставить яркими честные рабочие участки полосы"
                  className={`h-6 px-2 whitespace-nowrap shrink-0 inline-flex items-center justify-center gap-1 rounded border transition-colors ${
                    showAccuracyZones
                      ? 'bg-slate-600/35 border-slate-400/70 text-slate-200 font-semibold'
                      : 'bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] border-[var(--sdr-border)]'
                  }`}
                >
                  Зоны
                </button>

                <button
                  type="button"
                  disabled={isBasebandAudio}
                  onClick={handleToggleRightWindow}
                  title={`Окно 3/4: обрезать всё лишнее и оставить только чистое правое окно (+${Math.round(Math.min(72_000, effectiveSampleRate * 0.07) / 1000)}..+${Math.round((effectiveSampleRate * 0.4) / 1000)} кГц от центра, без провала DC и завала краёв)`}
                  className={`h-6 px-2 whitespace-nowrap shrink-0 inline-flex items-center justify-center gap-1 rounded border transition-colors disabled:opacity-45 ${
                    rightWindowOnly && !isBasebandAudio
                      ? 'bg-sky-600/30 border-sky-400/80 text-sky-200 font-semibold'
                      : 'bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] border-[var(--sdr-border)]'
                  }`}
                >
                  3/4 Окно
                </button>

                <button
                  type="button"
                  onClick={() =>
                    setDisplay((d) => ({
                      ...d,
                      showPeakLabels: true,
                      peakLevelLineEnabled: !(d.peakLevelLineEnabled ?? true),
                    }))
                  }
                  title="Зелёная линия порога на графике: подписываются только пики выше этого уровня (хватайте линию мышкой прямо на графике)"
                  className={`h-6 px-2 whitespace-nowrap shrink-0 inline-flex items-center justify-center gap-1 rounded border font-mono tabular-nums transition-colors ${
                    display.showPeakLabels && (display.peakLevelLineEnabled ?? true)
                      ? 'bg-emerald-600/25 border-emerald-400 text-emerald-200 font-semibold'
                      : 'bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] border-[var(--sdr-border)]'
                  }`}
                >
                  Порог {(display.peakLevelDb ?? -50).toFixed(0)} dB
                </button>

                {(display.fftHold || display.fftHoldInfinite || (display.showPeakLabels && (display.peakLabelMaxHold ?? true))) && (
                  <button
                    type="button"
                    onClick={() => setHoldResetSerial((s) => s + 1)}
                    title="Сбросить зафиксированные максимумы кривой и подписей пиков"
                    className="h-6 px-2 whitespace-nowrap shrink-0 inline-flex items-center justify-center gap-1 rounded border border-[var(--sdr-border)] bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] text-[var(--sdr-text)] transition-colors"
                  >
                    <RotateCcw className="w-3 h-3 shrink-0" />
                    <span>Сброс</span>
                  </button>
                )}

                {display.showWaterfall && (() => {
                  const wfSpeed = display.waterfallSpeed ?? 1;
                  const setWf = (val: number) =>
                    setDisplay((d) => ({
                      ...d,
                      waterfallSpeed: Math.max(0, Math.min(50, Math.round(val * 100) / 100)),
                    }));
                  const stepDown = () => {
                    if (wfSpeed > 2) setWf(wfSpeed - 0.5);
                    else if (wfSpeed > 0.5) setWf(wfSpeed - 0.25);
                    else setWf(Math.max(0, wfSpeed - 0.1));
                  };
                  const stepUp = () => {
                    if (wfSpeed >= 2) setWf(wfSpeed + 0.5);
                    else if (wfSpeed >= 0.5) setWf(wfSpeed + 0.25);
                    else setWf(wfSpeed + 0.1);
                  };
                  return (
                    <div
                      className="h-6 shrink-0 inline-flex items-center gap-0.5 md:ml-1 md:pl-1.5 md:border-l md:border-[var(--sdr-border)]/70"
                      title="Скорость водопада (0 — пауза, 1× — стандартная, можно ввести любое значение)"
                    >
                      <span className="hidden md:inline text-[10px] text-[var(--sdr-text-disabled)] mr-0.5 whitespace-nowrap">
                        Водопад:
                      </span>
                      <button
                        type="button"
                        onClick={stepDown}
                        title="Замедлить водопад"
                        className="h-6 w-6 shrink-0 inline-flex items-center justify-center rounded border border-[var(--sdr-border)] bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] font-mono leading-none"
                      >
                        −
                      </button>
                      <div className="h-6 inline-flex items-center bg-[var(--sdr-frame-bg)] border border-[var(--sdr-border)] rounded px-1">
                        <input
                          type="number"
                          min={0}
                          max={50}
                          step={0.05}
                          value={wfSpeed}
                          onChange={(e) => {
                            const n = Number(e.target.value);
                            if (!Number.isNaN(n)) setWf(n);
                          }}
                          className="w-10 bg-transparent text-[11px] font-mono text-center outline-none"
                        />
                        <span className="text-[10px] text-[var(--sdr-text-disabled)]">×</span>
                      </div>
                      <button
                        type="button"
                        onClick={stepUp}
                        title="Ускорить водопад"
                        className="h-6 w-6 shrink-0 inline-flex items-center justify-center rounded border border-[var(--sdr-border)] bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] font-mono leading-none"
                      >
                        +
                      </button>
                    </div>
                  );
                })()}
              </div>

              {/* Oscilloscope X-Axis Frequency Cursors & Δf + Collapse */}
              <div className="flex flex-wrap items-center gap-1 min-w-0">
                <Ruler className="w-3 h-3 text-[var(--sdr-text-disabled)] hidden sm:inline shrink-0" />

                <button
                  type="button"
                  onClick={handleToggleCursor1}
                  title="Добавить / убрать измерительную метку M1 (перетаскивайте по графику по оси X)"
                  className={`h-6 px-2 whitespace-nowrap shrink-0 inline-flex items-center justify-center gap-1 rounded border transition-colors ${
                    cursor1Freq !== null
                      ? 'bg-emerald-600/25 border-emerald-400 text-emerald-200 font-semibold font-mono'
                      : 'bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] border-[var(--sdr-border)]'
                  }`}
                >
                  <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0" />
                  <span>
                    {cursor1Freq !== null ? `M1: ${formatFreqCompact(cursor1Freq, viewBandwidth)}` : '+ M1'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={handleToggleCursor2}
                  title="Добавить / убрать вторую метку M2 для расчёта разницы частот Δf"
                  className={`h-6 px-2 whitespace-nowrap shrink-0 inline-flex items-center justify-center gap-1 rounded border transition-colors ${
                    cursor2Freq !== null
                      ? 'bg-orange-600/25 border-orange-400 text-orange-200 font-semibold font-mono'
                      : 'bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] border-[var(--sdr-border)]'
                  }`}
                >
                  <span className="w-2 h-2 rounded-full bg-orange-400 shrink-0" />
                  <span>
                    {cursor2Freq !== null ? `M2: ${formatFreqCompact(cursor2Freq, viewBandwidth)}` : '+ M2'}
                  </span>
                </button>

                {cursor1Freq !== null && cursor2Freq !== null && (
                  <>
                    <span
                      className={`h-6 px-2 whitespace-nowrap shrink-0 inline-flex items-center justify-center rounded font-mono font-semibold border ${
                        cursorsLocked
                          ? 'bg-amber-950/50 border-amber-400/70 text-amber-200'
                          : 'bg-black/40 border-slate-500/50 text-slate-100'
                      }`}
                      title="Разница частот между M1 и M2"
                    >
                      Δf {formatFreqCompact(Math.abs(cursor2Freq - cursor1Freq), viewBandwidth)}
                    </span>

                    <button
                      type="button"
                      onClick={() => setCursorsLocked((v) => !v)}
                      title={
                        cursorsLocked
                          ? 'Открепить метки M1 и M2 (передвигать по отдельности)'
                          : 'Замочек: сцепить M1 и M2, чтобы двигать обе метки сразу с тем же Δf'
                      }
                      className={`h-6 px-2 whitespace-nowrap shrink-0 inline-flex items-center justify-center gap-1 rounded border transition-colors ${
                        cursorsLocked
                          ? 'bg-amber-500/25 border-amber-400 text-amber-200 font-semibold'
                          : 'bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] border-[var(--sdr-border)] text-[var(--sdr-text-disabled)] hover:text-white'
                      }`}
                    >
                      {cursorsLocked ? <Lock className="w-3 h-3 shrink-0" /> : <Unlock className="w-3 h-3 shrink-0" />}
                      <span className="hidden sm:inline">Замок</span>
                    </button>
                  </>
                )}

                {(cursor1Freq !== null || cursor2Freq !== null) && (
                  <button
                    type="button"
                    onClick={() => {
                      setCursor1Freq(null);
                      setCursor2Freq(null);
                      setCursorsLocked(false);
                    }}
                    title="Убрать все метки с графика"
                    className="h-6 w-6 shrink-0 inline-flex items-center justify-center rounded border border-[var(--sdr-border)] bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] text-[var(--sdr-text-disabled)] hover:text-white transition-colors"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}

                <button
                  type="button"
                  onClick={toggleShowAnalyzerBar}
                  title="Свернуть панель Hold и меток"
                  className="h-6 px-2 whitespace-nowrap shrink-0 inline-flex items-center justify-center gap-1 rounded border border-[var(--sdr-border)] bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] text-[var(--sdr-text-disabled)] hover:text-[var(--sdr-text)] transition-colors"
                >
                  <ChevronUp className="w-3.5 h-3.5 shrink-0" />
                  <span className="hidden sm:inline">Свернуть</span>
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={toggleShowAnalyzerBar}
              title="Развернуть панель Hold и измерительных меток"
              className="shrink-0 w-full h-6 flex items-center justify-between px-2.5 bg-[var(--sdr-window-bg)] hover:bg-[var(--sdr-header-hover)] border-b border-[var(--sdr-border)] text-[11px] text-[var(--sdr-text-disabled)] hover:text-[var(--sdr-text)] transition-colors select-none"
            >
              <span className="flex items-center gap-2 truncate">
                <span className="flex items-center gap-1 font-medium text-[var(--sdr-text)]">
                  <ChevronDown className="w-3.5 h-3.5" />
                  <span>Hold и метки</span>
                </span>
                {display.fftHold && <span className="text-sky-400">· Hold</span>}
                {display.fftHoldInfinite && <span className="text-amber-400">· Фикс. ∞</span>}
                {graphSubtractBaseline && screenBaseline && (
                  <span
                    className={`font-mono ${baselineStaleReasons.length > 0 ? 'text-amber-300' : 'text-emerald-300'}`}
                  >
                    · −Фон
                  </span>
                )}
                {showAccuracyZones && <span className="text-slate-300">· Зоны</span>}
                {rightWindowOnly && !isBasebandAudio && (
                  <span className="text-sky-300 font-semibold">· 3/4 Окно</span>
                )}
                {display.showWaterfall && (display.waterfallSpeed ?? 1) !== 1 && (
                  <span className="text-sky-300 font-mono">
                    · Водопад {(display.waterfallSpeed ?? 1) === 0 ? 'Пауза' : `${display.waterfallSpeed}×`}
                  </span>
                )}
                {cursor1Freq !== null && (
                  <span className="text-emerald-400 font-mono">
                    · M1 {formatFreqCompact(cursor1Freq, viewBandwidth)}
                  </span>
                )}
                {cursor2Freq !== null && (
                  <span className="text-orange-400 font-mono">
                    · M2 {formatFreqCompact(cursor2Freq, viewBandwidth)}
                  </span>
                )}
                {cursor1Freq !== null && cursor2Freq !== null && (
                  <span className={cursorsLocked ? 'text-amber-300 font-mono font-semibold' : 'text-slate-200 font-mono'}>
                    · {cursorsLocked ? '🔒 ' : ''}Δf {formatFreqCompact(Math.abs(cursor2Freq - cursor1Freq), viewBandwidth)}
                  </span>
                )}
              </span>
              <span className="text-[10px] shrink-0">Развернуть ▾</span>
            </button>
          )}

          <WaterfallCanvas
            rawFFT={displayFFT}
            fftSerial={fftSerial}
            centerFreq={activeCenterFreq}
            sampleRate={effectiveSampleRate}
            viewBandwidth={viewBandwidth}
            viewOffset={viewOffset}
            fftMin={fftMin}
            fftMax={fftMax}
            vfoOffset={vfoOffset}
            vfoBandwidth={radio.bandwidth}
            vfoMode={radio.mode}
            vfoColor={vfoColor}
            radioEnabled={radio.enabled && !isBasebandAudio}
            tuningMode={tuningMode}
            display={display}
            theme={activeTheme}
            bandPlan={BANDPLANS[bandPlanCfg.selectedPlan] ?? null}
            bandPlanEnabled={bandPlanCfg.enabled && !isBasebandAudio}
            bandPlanPos={bandPlanCfg.position}
            bookmarks={isBasebandAudio ? [] : visibleBookmarks}
            bookmarkDispMode={isBasebandAudio ? 'Off' : bookmarkDispMode}
            onTuneVfo={tuneVfo}
            onSetCenterFreq={(f) => {
              if (!isBasebandAudio) setCenterFreq(Math.max(0, Math.round(f)));
            }}
            onSetViewOffset={(off) => {
              setRightWindowOnly(false);
              setViewOffset(off);
            }}
            onSetVfoBandwidth={(bw) => setRadio((r) => ({ ...r, bandwidth: bw }))}
            onSelectBookmark={handleApplyBookmark}
            onUpdateZoom={handleUpdateZoomFromWheel}
            gridStepHz={gridStepHz}
            basebandAudioMode={isBasebandAudio}
            holdResetSerial={holdResetSerial}
            cursor1Freq={cursor1Freq}
            cursor2Freq={cursor2Freq}
            cursorsLocked={cursorsLocked}
            onChangeCursor1={setCursor1Freq}
            onChangeCursor2={setCursor2Freq}
            onChangeCursorPair={(f1, f2) => {
              setCursor1Freq(f1);
              setCursor2Freq(f2);
            }}
            onRenderTime={fpsPaused || !showTopExtras ? undefined : handleRenderTime}
            baselineOverlay={baselineOverlay}
            showAccuracyZones={showAccuracyZones}
            onChangePeakLevelDb={(db) => setDisplay((d) => ({ ...d, peakLevelDb: db }))}
          />
        </div>

        {/* Right Waterfall Controls Column (Zoom, Max, Min, Auto) — Collapsible */}
        {showRightPanel ? (
          <aside className="w-16 shrink-0 h-full overflow-y-auto flex flex-col items-center justify-start pb-2 gap-2.5 bg-[var(--sdr-window-bg)] border-l border-[var(--sdr-border)] text-[11px] select-none">
            <button
              type="button"
              onClick={toggleShowRightPanel}
              title="Скрыть боковую панель (Zoom / Max / Min)"
              className="w-full h-6 shrink-0 flex items-center justify-center border-b border-[var(--sdr-border)] bg-[var(--sdr-window-bg)] hover:bg-[var(--sdr-header-hover)] text-[var(--sdr-text-disabled)] hover:text-[var(--sdr-text)] transition-colors"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
            <div className="flex flex-col items-center gap-1">
              <span>Zoom</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  setRightWindowOnly(false);
                  setZoomSlider((z) => Math.min(1, Math.round((z + 0.06) * 1000) / 1000));
                  if (!isBasebandAudio) setViewOffset(vfoOffset);
                }}
                title="Отдалить (увеличить полосу обзора Span)"
                className="w-5 h-5 rounded border border-[var(--sdr-border)] bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] font-mono leading-none flex items-center justify-center"
              >
                −
              </button>
              <button
                type="button"
                onClick={() => {
                  setRightWindowOnly(false);
                  setZoomSlider((z) => Math.max(0, Math.round((z - 0.06) * 1000) / 1000));
                  if (!isBasebandAudio) setViewOffset(vfoOffset);
                }}
                title="Приблизить (уменьшить полосу обзора Span)"
                className="w-5 h-5 rounded border border-[var(--sdr-border)] bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] font-mono leading-none flex items-center justify-center"
              >
                +
              </button>
            </div>
            <input
              type="range"
              min={0}
              max={1}
              step={0.005}
              value={zoomSlider}
              onChange={(e) => {
                setRightWindowOnly(false);
                setZoomSlider(Number(e.target.value));
                if (!isBasebandAudio) setViewOffset(vfoOffset);
              }}
              className="vertical-sdr-slider accent-[var(--sdr-slider)]"
              title={
                viewBandwidth >= 1e6
                  ? `Span: ${(viewBandwidth / 1e6).toFixed(3)} MHz`
                  : `Span: ${(viewBandwidth / 1e3).toFixed(1)} kHz`
              }
            />
            <span className="font-mono text-[9px] text-[var(--sdr-text-disabled)]">
              {viewBandwidth >= 1e6
                ? `${(viewBandwidth / 1e6).toFixed(2)}M`
                : `${Math.round(viewBandwidth / 1e3)}k`}
            </span>
          </div>

          <div className="flex flex-col items-center gap-1">
            <span>Max</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  setAutoRangeLive(false);
                  setFftMax((v) => Math.max(fftMin + 10, v - 2));
                }}
                title="Уменьшить верхний порог Max (−2 дБ)"
                className="w-5 h-5 rounded border border-[var(--sdr-border)] bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] font-mono leading-none flex items-center justify-center"
              >
                −
              </button>
              <button
                type="button"
                onClick={() => {
                  setAutoRangeLive(false);
                  setFftMax((v) => Math.min(0, v + 2));
                }}
                title="Увеличить верхний порог Max (+2 дБ)"
                className="w-5 h-5 rounded border border-[var(--sdr-border)] bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] font-mono leading-none flex items-center justify-center"
              >
                +
              </button>
            </div>
            <input
              type="range"
              min={-160}
              max={0}
              step={1}
              value={fftMax}
              onChange={(e) => {
                setAutoRangeLive(false);
                setFftMax(Math.max(fftMin + 10, Number(e.target.value)));
              }}
              className="vertical-sdr-slider accent-[var(--sdr-slider)]"
              title={`Max: ${fftMax} dB`}
            />
            <span className="font-mono text-[10px] text-[var(--sdr-text-disabled)]">{fftMax}</span>
          </div>

          <div className="flex flex-col items-center gap-1">
            <span>Min</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  setAutoRangeLive(false);
                  setFftMin((v) => Math.max(-160, v - 2));
                }}
                title="Уменьшить нижний порог Min (−2 дБ)"
                className="w-5 h-5 rounded border border-[var(--sdr-border)] bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] font-mono leading-none flex items-center justify-center"
              >
                −
              </button>
              <button
                type="button"
                onClick={() => {
                  setAutoRangeLive(false);
                  setFftMin((v) => Math.min(fftMax - 10, v + 2));
                }}
                title="Увеличить нижний порог Min (+2 дБ)"
                className="w-5 h-5 rounded border border-[var(--sdr-border)] bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] font-mono leading-none flex items-center justify-center"
              >
                +
              </button>
            </div>
            <input
              type="range"
              min={-160}
              max={0}
              step={1}
              value={fftMin}
              onChange={(e) => {
                setAutoRangeLive(false);
                setFftMin(Math.min(fftMax - 10, Number(e.target.value)));
              }}
              className="vertical-sdr-slider accent-[var(--sdr-slider)]"
              title={`Min: ${fftMin} dB`}
            />
            <span className="font-mono text-[10px] text-[var(--sdr-text-disabled)]">{fftMin}</span>
          </div>

          <div className="flex flex-col items-center gap-1 w-full px-1">
            <button
              type="button"
              onClick={handleAutoRange}
              title="Разовая умная автоподстройка шкалы Min/Max под текущий уровень шума и пиков"
              className="w-full py-1 rounded bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] border border-[var(--sdr-border)] text-[10px] flex items-center justify-center gap-0.5"
            >
              <Sparkles className="w-2.5 h-2.5" />
              <span>Auto</span>
            </button>
            <button
              type="button"
              onClick={() => setAutoRangeLive((v) => !v)}
              title="Автоподстройка шкалы Min/Max в реальном времени (не нужно нажимать каждый раз)"
              className={`w-full py-1 rounded border text-[10px] font-medium transition-colors ${
                autoRangeLive
                  ? 'bg-sky-600/35 border-sky-400 text-sky-200'
                  : 'bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] border-[var(--sdr-border)] text-[var(--sdr-text-disabled)] hover:text-[var(--sdr-text)]'
              }`}
            >
              Auto ∞
            </button>
          </div>
          </aside>
        ) : (
          <button
            type="button"
            onClick={toggleShowRightPanel}
            title="Показать боковую панель (Zoom / Max / Min / Auto)"
            aria-label="Показать панель Zoom, Max и Min"
            className="w-5 shrink-0 h-full flex flex-col items-center justify-center gap-2 bg-[var(--sdr-window-bg)] hover:bg-[var(--sdr-header-hover)] border-l border-[var(--sdr-border)] text-[var(--sdr-text-disabled)] hover:text-[var(--sdr-text)] transition-colors select-none"
          >
            <ChevronLeft className="w-3.5 h-3.5 shrink-0" />
            <span className="text-[9px] font-mono tracking-widest uppercase [writing-mode:vertical-rl] rotate-180 opacity-80">
              Zoom · dB
            </span>
          </button>
        )}
      </div>

      <CreditsModal open={showCredits} onClose={() => setShowCredits(false)} />
      <OfflineIndicator />
    </div>
  );
}
