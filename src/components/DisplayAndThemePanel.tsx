import React from 'react';
import { COLORMAP_NAMES, COLORMAPS, THEME_NAMES, BANDPLAN_NAMES } from '../data/resources';
import { detectQualityPreset, QUALITY_PRESETS, type DisplaySettings } from '../types/sdr';

interface DisplayPanelProps {
  display: DisplaySettings;
  onChange: (next: DisplaySettings) => void;
  onApplyPreset?: (preset: 'low' | 'medium' | 'high' | 'analyzer') => void;
}

export const DisplayPanel: React.FC<DisplayPanelProps> = ({ display, onChange, onApplyPreset }) => {
  const cmAuthor = COLORMAPS[display.colorMap]?.author ?? 'Unknown';
  const activePreset = detectQualityPreset(display);

  const applyPreset = (key: 'low' | 'medium' | 'high' | 'analyzer') => {
    if (onApplyPreset) {
      onApplyPreset(key);
    } else {
      onChange({ ...display, ...QUALITY_PRESETS[key].patch });
    }
  };

  return (
    <div className="space-y-2">
      {/* Quality Presets */}
      <div className="p-1.5 rounded bg-black/25 border border-[var(--sdr-border)] space-y-1.5">
        <div className="flex items-center justify-between text-[11px]">
          <span className="text-[var(--sdr-text-disabled)]">Профиль качества</span>
          <span className="font-mono text-[10px] text-sky-300">
            {activePreset === 'custom' ? 'Свой' : QUALITY_PRESETS[activePreset].label}
          </span>
        </div>
        <div className="grid grid-cols-3 gap-1">
          {(['low', 'medium', 'high'] as const).map((key) => {
            const p = QUALITY_PRESETS[key];
            const selected = activePreset === key;
            return (
              <button
                key={key}
                type="button"
                title={p.description}
                onClick={() => applyPreset(key)}
                className={`py-1 rounded text-[11px] border transition-colors ${
                  selected
                    ? 'bg-[var(--sdr-tab-active)] border-sky-400 text-white font-semibold'
                    : 'bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] border-[var(--sdr-border)]'
                }`}
              >
                {p.label}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          title={QUALITY_PRESETS.analyzer.description}
          onClick={() => applyPreset('analyzer')}
          className={`w-full py-1 rounded text-[11px] border transition-colors ${
            activePreset === 'analyzer'
              ? 'bg-[var(--sdr-tab-active)] border-sky-400 text-white font-semibold'
              : 'bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] border-[var(--sdr-border)]'
          }`}
        >
          {QUALITY_PRESETS.analyzer.label} (без водопада и звука)
        </button>
        <div className="text-[10px] text-[var(--sdr-text-disabled)] leading-tight">
          {activePreset === 'custom'
            ? 'Пользовательские параметры FFT и FPS.'
            : QUALITY_PRESETS[activePreset].description}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-1.5">
        <label className="flex items-center gap-1.5 cursor-pointer">
          <input
            type="checkbox"
            checked={display.showWaterfall}
            onChange={(e) => onChange({ ...display, showWaterfall: e.target.checked })}
          />
          <span>Show Waterfall</span>
        </label>
        <label className="flex items-center gap-1.5 cursor-pointer">
          <input
            type="checkbox"
            checked={display.fullWaterfallUpdate}
            onChange={(e) => onChange({ ...display, fullWaterfallUpdate: e.target.checked })}
          />
          <span>Full WF Update</span>
        </label>
        <label className="flex items-center gap-1.5 cursor-pointer">
          <input
            type="checkbox"
            checked={display.fftHold}
            onChange={(e) =>
              onChange({
                ...display,
                fftHold: e.target.checked,
                fftHoldInfinite: e.target.checked ? false : display.fftHoldInfinite,
              })
            }
          />
          <span>FFT Hold</span>
        </label>
        <label
          className="flex items-center gap-1.5 cursor-pointer"
          title="Фиксировать максимумы без затухания (бесконечный Hold)"
        >
          <input
            type="checkbox"
            checked={!!display.fftHoldInfinite}
            onChange={(e) =>
              onChange({
                ...display,
                fftHoldInfinite: e.target.checked,
                fftHold: e.target.checked ? false : display.fftHold,
              })
            }
          />
          <span>Фикс. макс (∞)</span>
        </label>
        <label className="flex items-center gap-1.5 cursor-pointer">
          <input
            type="checkbox"
            checked={display.fftSmoothing}
            onChange={(e) => onChange({ ...display, fftSmoothing: e.target.checked })}
          />
          <span>FFT Smoothing</span>
        </label>
        <label className="flex items-center gap-1.5 cursor-pointer">
          <input
            type="checkbox"
            checked={display.snrSmoothing}
            onChange={(e) => onChange({ ...display, snrSmoothing: e.target.checked })}
          />
          <span>SNR Smoothing</span>
        </label>
        <label className="flex items-center gap-1.5 cursor-pointer">
          <input
            type="checkbox"
            checked={display.normalizeSpectrum}
            onChange={(e) => onChange({ ...display, normalizeSpectrum: e.target.checked })}
          />
          <span>Normalize FFT</span>
        </label>
      </div>

      {/* RomanMod Peak Labels */}
      <div className="space-y-1.5 pt-1 border-t border-[var(--sdr-border)]/40">
        <div className="flex items-center justify-between gap-2">
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={display.showPeakLabels}
              onChange={(e) => onChange({ ...display, showPeakLabels: e.target.checked })}
            />
            <span>Peak Labels</span>
          </label>
          <div className="flex items-center gap-1">
            <span className="text-[10px] text-[var(--sdr-text-disabled)]">SNR≥</span>
            <input
              type="number"
              min={3}
              max={60}
              value={display.peakThresholdDb}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (Number.isFinite(v)) {
                  onChange({
                    ...display,
                    peakThresholdDb: Math.max(3, Math.min(60, v)),
                  });
                }
              }}
              className="w-12 bg-[var(--sdr-frame-bg)] border border-[var(--sdr-border)] rounded px-1 py-0.5 text-xs font-mono"
            />
          </div>
        </div>
        {display.showPeakLabels && (
          <div className="pl-2 space-y-1 text-[11px]">
            <div className="flex items-center justify-between gap-2">
              <label
                className="flex items-center gap-1.5 cursor-pointer text-emerald-300"
                title="Рисовать на графике зелёную линию уровня: подписываются только пики выше этой линии (линию можно тягать мышкой)"
              >
                <input
                  type="checkbox"
                  checked={display.peakLevelLineEnabled ?? true}
                  onChange={(e) => onChange({ ...display, peakLevelLineEnabled: e.target.checked })}
                />
                <span>Порог линией</span>
              </label>
              <div className="flex items-center gap-1">
                <input
                  type="number"
                  min={-140}
                  max={20}
                  step={0.5}
                  disabled={!(display.peakLevelLineEnabled ?? true)}
                  value={display.peakLevelDb ?? -50}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (!Number.isNaN(v)) {
                      onChange({ ...display, peakLevelDb: Math.max(-140, Math.min(20, v)) });
                    }
                  }}
                  className="w-14 bg-[var(--sdr-frame-bg)] border border-[var(--sdr-border)] rounded px-1 py-0.5 text-xs font-mono text-right disabled:opacity-45"
                />
                <span className="text-[10px] text-[var(--sdr-text-disabled)]">dB</span>
              </div>
            </div>
            <label
              className="flex items-center gap-1.5 cursor-pointer"
              title="Фиксировать надпись на максимальном значении, до которого допрыгнул пик (не прыгает вверх-вниз)"
            >
              <input
                type="checkbox"
                checked={display.peakLabelMaxHold ?? true}
                onChange={(e) => onChange({ ...display, peakLabelMaxHold: e.target.checked })}
              />
              <span>Фикс. макс. подписей (индикатор)</span>
            </label>
          </div>
        )}
      </div>

      <div className="flex items-center justify-between gap-2">
        <label className="text-[var(--sdr-text-disabled)] shrink-0">Max FPS</label>
        <select
          value={display.maxFps}
          onChange={(e) => onChange({ ...display, maxFps: Number(e.target.value) })}
          className="flex-1 bg-[var(--sdr-frame-bg)] border border-[var(--sdr-border)] rounded px-2 py-0.5 text-xs outline-none"
        >
          <option value={0}>Unlimited</option>
          <option value={60}>60</option>
          <option value={30}>30</option>
          <option value={20}>20</option>
          <option value={15}>15</option>
        </select>
      </div>

      <div className="flex items-center justify-between gap-2">
        <label className="text-[var(--sdr-text-disabled)] shrink-0">FFT Rate</label>
        <input
          type="number"
          min={1}
          max={60}
          value={display.fftRate}
          onChange={(e) =>
            onChange({ ...display, fftRate: Math.max(1, Math.min(60, Number(e.target.value) || 1)) })
          }
          className="flex-1 bg-[var(--sdr-frame-bg)] border border-[var(--sdr-border)] rounded px-2 py-0.5 text-xs font-mono"
        />
      </div>

      {/* Waterfall Speed */}
      {(() => {
        const wfSpeed = display.waterfallSpeed ?? 1;
        const effFps = display.maxFps > 0 ? Math.min(display.fftRate, display.maxFps) : display.fftRate;
        const rowsPerSec = effFps * wfSpeed;
        const setWfSpeed = (val: number) => {
          const clamped = Math.max(0, Math.min(50, Math.round(val * 100) / 100));
          onChange({ ...display, waterfallSpeed: clamped });
        };
        return (
          <div className="p-1.5 rounded bg-black/25 border border-[var(--sdr-border)] space-y-1.5">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-[var(--sdr-text-disabled)]">Скорость водопада</span>
              <span className="font-mono text-[10px] text-sky-300">
                {wfSpeed === 0
                  ? 'Пауза (0×)'
                  : `${wfSpeed}× (~${rowsPerSec >= 10 ? Math.round(rowsPerSec) : rowsPerSec.toFixed(1)} стр/с)`}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="range"
                min={0}
                max={5}
                step={0.05}
                value={Math.min(5, wfSpeed)}
                onChange={(e) => setWfSpeed(Number(e.target.value))}
                className="flex-1 accent-[var(--sdr-slider)]"
                title="Плавная регулировка скорости прокрутки водопада (0 — пауза, 1× — обычная, >1× — быстрее)"
              />
              <div className="flex items-center gap-0.5 shrink-0">
                <input
                  type="number"
                  min={0}
                  max={50}
                  step={0.05}
                  value={wfSpeed}
                  onChange={(e) => {
                    const num = Number(e.target.value);
                    if (!Number.isNaN(num)) setWfSpeed(num);
                  }}
                  title="Введите любую свою скорость (от 0 до 50×)"
                  className="w-14 bg-[var(--sdr-frame-bg)] border border-[var(--sdr-border)] rounded px-1.5 py-0.5 text-xs font-mono text-right outline-none"
                />
                <span className="text-[11px] text-[var(--sdr-text-disabled)]">×</span>
              </div>
            </div>
            <div className="grid grid-cols-6 gap-1">
              {[
                { v: 0, label: 'Пауза' },
                { v: 0.25, label: '0.25×' },
                { v: 0.5, label: '0.5×' },
                { v: 1, label: '1×' },
                { v: 2, label: '2×' },
                { v: 4, label: '4×' },
              ].map((p) => (
                <button
                  key={p.v}
                  type="button"
                  onClick={() => setWfSpeed(p.v)}
                  className={`py-0.5 rounded text-[10px] border transition-colors ${
                    Math.abs(wfSpeed - p.v) < 0.001
                      ? 'bg-[var(--sdr-tab-active)] border-sky-400 text-white font-semibold'
                      : 'bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] border-[var(--sdr-border)]'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>
        );
      })()}

      <div className="flex items-center justify-between gap-2">
        <label className="text-[var(--sdr-text-disabled)] shrink-0">FFT Size</label>
        <select
          value={display.fftSize}
          onChange={(e) => onChange({ ...display, fftSize: Number(e.target.value) })}
          className="flex-1 bg-[var(--sdr-frame-bg)] border border-[var(--sdr-border)] rounded px-2 py-0.5 text-xs outline-none"
        >
          {[1024, 2048, 4096, 8192, 16384].map((sz) => (
            <option key={sz} value={sz}>
              {sz}
            </option>
          ))}
        </select>
      </div>

      <div className="flex items-center justify-between gap-2">
        <label className="text-[var(--sdr-text-disabled)] shrink-0">FFT Window</label>
        <select
          value={display.fftWindow}
          onChange={(e) =>
            onChange({ ...display, fftWindow: e.target.value as DisplaySettings['fftWindow'] })
          }
          className="flex-1 bg-[var(--sdr-frame-bg)] border border-[var(--sdr-border)] rounded px-2 py-0.5 text-xs outline-none"
        >
          <option value="Rectangular">Rectangular</option>
          <option value="Blackman">Blackman</option>
          <option value="Nuttall">Nuttall</option>
        </select>
      </div>

      <div className="space-y-0.5">
        <div className="flex items-center justify-between gap-2">
          <label className="text-[var(--sdr-text-disabled)] shrink-0">Color Map</label>
          <select
            value={display.colorMap}
            onChange={(e) => onChange({ ...display, colorMap: e.target.value })}
            className="flex-1 bg-[var(--sdr-frame-bg)] border border-[var(--sdr-border)] rounded px-2 py-0.5 text-xs outline-none"
          >
            {COLORMAP_NAMES.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </div>
        <div className="text-[10px] text-[var(--sdr-text-disabled)]">Author: {cmAuthor}</div>
      </div>
    </div>
  );
};

interface BandPlanPanelProps {
  enabled: boolean;
  selectedPlan: string;
  position: 'Top' | 'Bottom';
  onChange: (next: { enabled: boolean; selectedPlan: string; position: 'Top' | 'Bottom' }) => void;
}

export const BandPlanPanel: React.FC<BandPlanPanelProps> = ({
  enabled,
  selectedPlan,
  position,
  onChange,
}) => {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <label className="flex items-center gap-1.5 cursor-pointer">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => onChange({ enabled: e.target.checked, selectedPlan, position })}
          />
          <span>Show Band Plan</span>
        </label>
        <select
          value={position}
          onChange={(e) =>
            onChange({ enabled, selectedPlan, position: e.target.value as 'Top' | 'Bottom' })
          }
          className="bg-[var(--sdr-frame-bg)] border border-[var(--sdr-border)] rounded px-2 py-0.5 text-xs outline-none"
        >
          <option value="Top">Top</option>
          <option value="Bottom">Bottom</option>
        </select>
      </div>

      <div className="flex items-center justify-between gap-2">
        <label className="text-[var(--sdr-text-disabled)] shrink-0">Plan</label>
        <select
          value={selectedPlan}
          onChange={(e) => onChange({ enabled, selectedPlan: e.target.value, position })}
          className="flex-1 bg-[var(--sdr-frame-bg)] border border-[var(--sdr-border)] rounded px-2 py-0.5 text-xs outline-none"
        >
          {BANDPLAN_NAMES.map((bp) => (
            <option key={bp} value={bp}>
              {bp}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
};

interface ThemeAndVfoPanelProps {
  themeName: string;
  vfoColor: string;
  onChangeTheme: (name: string) => void;
  onChangeVfoColor: (hex: string) => void;
}

export const ThemeAndVfoPanel: React.FC<ThemeAndVfoPanelProps> = ({
  themeName,
  vfoColor,
  onChangeTheme,
  onChangeVfoColor,
}) => {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <label className="text-[var(--sdr-text-disabled)] shrink-0">Theme</label>
        <select
          value={themeName}
          onChange={(e) => onChangeTheme(e.target.value)}
          className="flex-1 bg-[var(--sdr-frame-bg)] border border-[var(--sdr-border)] rounded px-2 py-0.5 text-xs outline-none"
        >
          {THEME_NAMES.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
      </div>

      <div className="flex items-center justify-between gap-2">
        <label className="text-[var(--sdr-text-disabled)] shrink-0">VFO Color</label>
        <div className="flex items-center gap-2">
          <input
            type="color"
            value={vfoColor}
            onChange={(e) => onChangeVfoColor(e.target.value)}
            className="w-8 h-6 bg-transparent border border-[var(--sdr-border)] rounded cursor-pointer"
          />
          <span className="font-mono text-[11px]">{vfoColor.toUpperCase()}</span>
        </div>
      </div>
    </div>
  );
};
