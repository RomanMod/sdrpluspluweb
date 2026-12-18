import React from 'react';
import { DEFAULT_BANDWIDTH_BY_MODE, DEMOD_MODES, type DemodMode, type RadioSettings } from '../types/sdr';

interface RadioPanelProps {
  radio: RadioSettings;
  onChange: (next: RadioSettings) => void;
}

export const RadioPanel: React.FC<RadioPanelProps> = ({ radio, onChange }) => {
  const selectMode = (mode: DemodMode) => {
    onChange({
      ...radio,
      mode,
      bandwidth: DEFAULT_BANDWIDTH_BY_MODE[mode],
    });
  };

  return (
    <div className="space-y-2.5">
      {!radio.enabled && (
        <div className="flex items-center justify-between gap-2 px-2 py-1.5 rounded bg-black/30 border border-[var(--sdr-border)] text-[11px]">
          <span className="text-[var(--sdr-text-disabled)]">
            Аудиодемодулятор и полоса VFO отключены
          </span>
          <button
            type="button"
            onClick={() => onChange({ ...radio, enabled: true })}
            className="shrink-0 px-2 py-0.5 rounded bg-[var(--sdr-tab-active)] text-white font-semibold"
          >
            Включить
          </button>
        </div>
      )}

      <div className={!radio.enabled ? 'space-y-2.5 opacity-45 pointer-events-none select-none' : 'space-y-2.5'}>
        <div className="grid grid-cols-4 gap-1">
        {DEMOD_MODES.map((m) => {
          const active = radio.mode === m;
          return (
            <button
              key={m}
              type="button"
              onClick={() => selectMode(m)}
              className={`py-1 rounded text-[11px] font-semibold border transition-colors ${
                active
                  ? 'bg-[var(--sdr-tab-active)] border-[var(--sdr-slider)] text-white'
                  : 'bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] border-[var(--sdr-border)] text-[var(--sdr-text)]'
              }`}
            >
              {m}
            </button>
          );
        })}
      </div>

      <div className="space-y-1">
        <div className="flex justify-between text-[11px]">
          <span className="text-[var(--sdr-text-disabled)]">Bandwidth</span>
          <span className="font-mono">{Math.round(radio.bandwidth).toLocaleString()} Hz</span>
        </div>
        <input
          type="range"
          min={200}
          max={radio.mode === 'WFM' ? 250000 : 50000}
          step={radio.mode === 'WFM' ? 1000 : 100}
          value={radio.bandwidth}
          onChange={(e) => onChange({ ...radio, bandwidth: Number(e.target.value) })}
          className="w-full accent-[var(--sdr-slider)]"
        />
      </div>

      <div className="flex items-center justify-between gap-2">
        <label className="text-[var(--sdr-text-disabled)]">Snap Interval</label>
        <select
          value={radio.snapInterval}
          onChange={(e) => onChange({ ...radio, snapInterval: Number(e.target.value) })}
          className="bg-[var(--sdr-frame-bg)] border border-[var(--sdr-border)] rounded px-2 py-0.5 text-xs outline-none"
        >
          <option value={100}>100 Hz</option>
          <option value={500}>500 Hz</option>
          <option value={1000}>1 kHz</option>
          <option value={5000}>5 kHz</option>
          <option value={10000}>10 kHz</option>
          <option value={25000}>25 kHz</option>
          <option value={100000}>100 kHz</option>
        </select>
      </div>

      <div className="space-y-1 pt-1 border-t border-[var(--sdr-border)]/40">
        <div className="flex items-center justify-between">
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={radio.squelchEnabled}
              onChange={(e) => onChange({ ...radio, squelchEnabled: e.target.checked })}
            />
            <span>Squelch</span>
          </label>
          <span className="font-mono text-[11px]">{radio.squelchLevel} dB</span>
        </div>
        <input
          type="range"
          min={-120}
          max={0}
          step={1}
          disabled={!radio.squelchEnabled}
          value={radio.squelchLevel}
          onChange={(e) => onChange({ ...radio, squelchLevel: Number(e.target.value) })}
          className="w-full accent-[var(--sdr-slider)] disabled:opacity-40"
        />
      </div>

      {radio.mode === 'WFM' && (
        <div className="flex items-center justify-between gap-2">
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={radio.wfmStereo}
              onChange={(e) => onChange({ ...radio, wfmStereo: e.target.checked })}
            />
            <span>FM Stereo</span>
          </label>
          <select
            value={radio.deemphasis}
            onChange={(e) => onChange({ ...radio, deemphasis: e.target.value as RadioSettings['deemphasis'] })}
            className="bg-[var(--sdr-frame-bg)] border border-[var(--sdr-border)] rounded px-2 py-0.5 text-xs outline-none"
          >
            <option value="None">De-emph: None</option>
            <option value="50us">De-emph: 50 µs</option>
            <option value="75us">De-emph: 75 µs</option>
          </select>
        </div>
      )}
      </div>
    </div>
  );
};
