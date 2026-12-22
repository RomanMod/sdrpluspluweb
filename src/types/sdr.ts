export type DemodMode = 'NFM' | 'WFM' | 'AM' | 'DSB' | 'USB' | 'CW' | 'LSB' | 'RAW';

export const DEMOD_MODES: DemodMode[] = ['NFM', 'WFM', 'AM', 'DSB', 'USB', 'CW', 'LSB', 'RAW'];

export const DEFAULT_BANDWIDTH_BY_MODE: Record<DemodMode, number> = {
  NFM: 12500,
  WFM: 200000,
  AM: 10000,
  DSB: 10000,
  USB: 2800,
  CW: 500,
  LSB: 2800,
  RAW: 25000,
};

export type SourceType =
  | 'RTL-SDR (WebUSB)'
  | 'RTL-TCP (WebSocket)'
  | 'Simulated RF'
  | 'File Source (WAV)'
  | 'Audio Source (Mic)';

export type TuningMode = 'normal' | 'center';

export type BookmarkDispMode = 'Off' | 'Top' | 'Bottom';

export interface ThemeData {
  name: string;
  author: string;
  [key: string]: string;
}

export interface ColorMapData {
  name: string;
  author: string;
  map: string[];
}

export interface BandEntry {
  name: string;
  type: string;
  start: number;
  end: number;
}

export interface BandPlanData {
  name: string;
  country_name: string;
  country_code: string;
  author_name: string;
  author_url: string;
  bands: BandEntry[];
}

export interface Bookmark {
  frequency: number;
  bandwidth: number;
  mode: DemodMode;
  label?: string;
}

export interface BookmarkList {
  showOnWaterfall: boolean;
  bookmarks: Record<string, Bookmark>;
}

export interface RadioSettings {
  enabled: boolean;
  mode: DemodMode;
  bandwidth: number;
  squelchEnabled: boolean;
  squelchLevel: number; // dB
  deemphasis: 'None' | '50us' | '75us';
  wfmStereo: boolean;
  snapInterval: number;
  agc: boolean;
}

export interface DisplaySettings {
  showWaterfall: boolean;
  fullWaterfallUpdate: boolean;
  fftHold: boolean;
  fftHoldInfinite: boolean;
  fftHoldSpeed: number;
  fftSmoothing: boolean;
  fftSmoothingSpeed: number;
  snrSmoothing: boolean;
  snrSmoothingSpeed: number;
  showPeakLabels: boolean;
  peakThresholdDb: number;
  peakLevelLineEnabled?: boolean;
  peakLevelDb?: number;
  peakLabelMaxHold?: boolean;
  normalizeSpectrum: boolean;
  maxFps: number; // 0 = unlimited
  fftRate: number;
  waterfallSpeed?: number; // multiplier relative to FFT updates (0 = pause, 1 = normal, >1 = faster)
  fftSize: number;
  fftWindow: 'Rectangular' | 'Blackman' | 'Nuttall';
  colorMap: string;
}

export type QualityPreset = 'low' | 'medium' | 'high' | 'analyzer' | 'custom';

export const QUALITY_PRESETS: Record<
  Exclude<QualityPreset, 'custom'>,
  {
    label: string;
    shortLabel: string;
    description: string;
    muteAudio?: boolean;
    patch: Partial<DisplaySettings>;
  }
> = {
  low: {
    label: 'Минимальное',
    shortLabel: 'Мин',
    description: '1024 FFT · 12 FPS · минимум нагрузки (слабые ПК / смартфоны)',
    patch: {
      showWaterfall: true,
      fftSize: 1024,
      fftRate: 12,
      maxFps: 15,
      fftWindow: 'Rectangular',
      fullWaterfallUpdate: false,
      fftSmoothing: false,
      fftHold: false,
      showPeakLabels: false,
      normalizeSpectrum: false,
    },
  },
  medium: {
    label: 'Среднее',
    shortLabel: 'Сред',
    description: '4096 FFT · 20 FPS · оптимальный баланс для RTL-SDR',
    patch: {
      showWaterfall: true,
      fftSize: 4096,
      fftRate: 20,
      maxFps: 30,
      fftWindow: 'Blackman',
      fullWaterfallUpdate: false,
      fftSmoothing: false,
      showPeakLabels: true,
      normalizeSpectrum: false,
    },
  },
  high: {
    label: 'Максимальное',
    shortLabel: 'Макс',
    description: '16384 FFT · 30 FPS · высокая детализация (нужен мощный CPU)',
    patch: {
      showWaterfall: true,
      fftSize: 16384,
      fftRate: 30,
      maxFps: 60,
      fftWindow: 'Nuttall',
      fullWaterfallUpdate: true,
      showPeakLabels: true,
      normalizeSpectrum: true,
    },
  },
  analyzer: {
    label: 'Анализатор (Пики)',
    shortLabel: 'Пики',
    description: '8192 FFT · 20 FPS · без водопада и звука, только спектр и пики',
    muteAudio: true,
    patch: {
      showWaterfall: false,
      fftSize: 8192,
      fftRate: 20,
      maxFps: 30,
      fftWindow: 'Blackman',
      fullWaterfallUpdate: false,
      showPeakLabels: true,
      normalizeSpectrum: false,
    },
  },
};

export function detectQualityPreset(d: DisplaySettings): QualityPreset {
  for (const key of ['analyzer', 'low', 'medium', 'high'] as const) {
    const p = QUALITY_PRESETS[key].patch;
    if (
      d.showWaterfall === p.showWaterfall &&
      d.fftSize === p.fftSize &&
      d.fftRate === p.fftRate &&
      d.maxFps === p.maxFps &&
      d.fftWindow === p.fftWindow &&
      d.fullWaterfallUpdate === p.fullWaterfallUpdate &&
      d.showPeakLabels === p.showPeakLabels &&
      d.normalizeSpectrum === p.normalizeSpectrum
    ) {
      return key;
    }
  }
  return 'custom';
}

export interface SourceSettings {
  sourceType: SourceType;
  sampleRate: number;
  ppmCorrection: number;
  dcBlocking: boolean;
  iqImbalance: boolean;
  simulateDcSpike: boolean;
  rtlDirectSampling: number; // 0 = off, 1 = I, 2 = Q
  rtlGainDb: number;
  rtlAgc: boolean;
  rtlBiasT: boolean;
  rtlTcpUrl: string;
  offsetName: string;
  manualOffsetHz: number;
  wavFileName: string | null;
}

export interface Peak {
  freq: number;
  level: number;
  snr: number;
}

export interface SweepRun {
  t: number; // unix seconds
  f0: number;
  f1: number;
  ds: number;
  gain: number;
  peaks: Peak[];
}

export interface StableSig {
  freq: number;
  present: number;
  covered: number;
  medLevel: number;
  sdLevel: number;
  medSnr: number;
}

export interface CmpRow {
  freq: number;
  level: number;
  delta: number;
  status: 0 | 1 | 2 | 3; // 0 matched, 1 new, 2 gone, 3 no baseline
}

export interface BandRankerSettings {
  startFreq: number;
  stopFreq: number;
  resId: number; // 0..4 => 250, 500, 1000, 2500, 5000
  topN: number;
  minSepHz: number;
  minSnrDb: number;
  settleMs: number;
  dwellMs: number;
  passes: number;
  verify: boolean;
  wobbleVerify?: boolean;
  skipDC: boolean;
  dsBranch: number; // 1 = I, 2 = Q
  warnLowBand: boolean;
  autoSwitchDS: boolean;
  dongle: number; // 0 = auto, 1 = generic, 2 = v4
  gainDb: number;
  useGain: boolean;
  autoGainEach: boolean;
  repeatMin: number;
  recordHistory: boolean;
  stableDays: number;
  stableMinPresence: number;
  stableRankBySnr: boolean;
}

export interface SignalPreset {
  id: string;
  name: string;
  freqHz: number;
  bandwidthHz: number;
  mode: DemodMode;
  levelDb: number;
  modulation: 'wfm' | 'nfm' | 'am' | 'cw' | 'ssb' | 'data';
  audioType: 'music' | 'morse' | 'voice' | 'beacon' | 'digital' | 'weather';
  morseText?: string;
  toneHz?: number;
}

export interface DiagnosticLogEvent {
  id: number;
  timeStr: string;
  title: string;
  lines: string[];
}

export interface BandBaseline {
  t: number;
  f0: number;
  f1: number;
  gainDb: number;
  agc: boolean;
  ds: number;
  sampleRate: number;
  medianFloorDb: number;
  levelsTenths: number[];
  source?: 'screen' | 'sweep';
}

