import React, { useRef } from 'react';
import { Upload, Mic, Radio, Usb, Wifi, AlertTriangle } from 'lucide-react';
import type { UsbRtlInfo } from '../engine/rtlsdrWebUsb';
import { R820T_GAINS_DB } from '../engine/rtlsdrWebUsb';
import type { SourceSettings, SourceType } from '../types/sdr';

interface SourcePanelProps {
  source: SourceSettings;
  playing: boolean;
  usbConnected: boolean;
  usbInfo: UsbRtlInfo | null;
  usbError: string | null;
  tcpConnected: boolean;
  onChange: (next: SourceSettings) => void;
  onConnectUsb: () => void;
  onDisconnectUsb: () => void;
  onConnectTcp: () => void;
  onDisconnectTcp: () => void;
  onLoadWavFile: (file: File) => void;
  onRequestMic: () => void;
  micConnected?: boolean;
  micSampleRate?: number;
  autoGainLive?: boolean;
  onSetAutoGainLive?: (next: boolean) => void;
}

const SAMPLE_RATES = [
  { label: '250 kHz', value: 250000 },
  { label: '1.024 MHz', value: 1024000 },
  { label: '2.048 MHz', value: 2048000 },
  { label: '2.400 MHz', value: 2400000 },
  { label: '8.000 MHz (Sim)', value: 8000000 },
];

const OFFSETS: Record<string, number> = {
  None: 0,
  SpyVerter: 120000000,
  'Ham-It-Up': 125000000,
  'MMDS S-band (1998MHz)': -1998000000,
  'DK5AV X-Band': -6800000000,
  'Ku LNB (9750MHz)': -9750000000,
  'Ku LNB (10700MHz)': -10700000000,
  Manual: 0,
};

export const SourcePanel: React.FC<SourcePanelProps> = ({
  source,
  playing,
  usbConnected,
  usbInfo,
  usbError,
  tcpConnected,
  onChange,
  onConnectUsb,
  onDisconnectUsb,
  onConnectTcp,
  onDisconnectTcp,
  onLoadWavFile,
  onRequestMic,
  micConnected = false,
  micSampleRate = 48000,
  autoGainLive = false,
  onSetAutoGainLive,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const setType = (sourceType: SourceType) => {
    const nextSr =
      (sourceType === 'RTL-SDR (WebUSB)' || sourceType === 'RTL-TCP (WebSocket)') &&
      source.sampleRate > 2400000
        ? 2048000
        : source.sampleRate;
    onChange({ ...source, sourceType, sampleRate: nextSr });
    if (sourceType === 'Audio Source (Mic)') {
      onRequestMic();
    }
  };

  const showRtlControls =
    source.sourceType === 'RTL-SDR (WebUSB)' ||
    source.sourceType === 'RTL-TCP (WebSocket)' ||
    source.sourceType === 'Simulated RF';

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <label className="text-[var(--sdr-text-disabled)] shrink-0">Source</label>
        <select
          disabled={playing && (usbConnected || tcpConnected)}
          value={source.sourceType}
          onChange={(e) => setType(e.target.value as SourceType)}
          className="flex-1 bg-[var(--sdr-frame-bg)] border border-[var(--sdr-border)] rounded px-2 py-1 text-xs outline-none disabled:opacity-50"
        >
          <option value="RTL-SDR (WebUSB)">RTL-SDR (USB / Blog V4)</option>
          <option value="RTL-TCP (WebSocket)">RTL-TCP (WebSocket)</option>
          <option value="Simulated RF">Simulated RF (Demo)</option>
          <option value="File Source (WAV)">File Source (WAV)</option>
          <option value="Audio Source (Mic)">Audio Source (Microphone)</option>
        </select>
      </div>

      {/* WebUSB RTL-SDR V4 Connect Box */}
      {source.sourceType === 'RTL-SDR (WebUSB)' && (
        <div className="space-y-2 p-2 rounded bg-black/25 border border-[var(--sdr-border)]">
          {!usbConnected ? (
            <button
              type="button"
              onClick={onConnectUsb}
              className="w-full flex items-center justify-center gap-1.5 py-1.5 rounded font-semibold bg-[var(--sdr-tab-active)] hover:opacity-90 text-white"
            >
              <Usb className="w-3.5 h-3.5" />
              <span>Connect USB RTL-SDR</span>
            </button>
          ) : (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-emerald-400 font-semibold truncate">
                  ● {usbInfo?.productName || 'RTL-SDR'} ({usbInfo?.tunerType})
                </span>
                {usbInfo?.isBlogV4 && (
                  <span className="px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-300 border border-sky-500/40 text-[10px]">
                    Blog V4
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={onDisconnectUsb}
                className="w-full py-1 rounded bg-red-600/80 hover:bg-red-500 text-white text-[11px]"
              >
                Disconnect USB
              </button>
            </div>
          )}

          {usbError && (
            <div className="p-1.5 rounded bg-amber-500/15 border border-amber-500/40 text-amber-200 text-[11px] leading-snug flex gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-400" />
              <div className="space-y-1">
                <div>{usbError}</div>
                {usbError.includes('iframe') && (
                  <a
                    href={window.location.href}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-block underline text-sky-300 font-medium"
                  >
                    Открыть в новой вкладке ↗
                  </a>
                )}
              </div>
            </div>
          )}

          <p className="text-[10px] text-[var(--sdr-text-disabled)] leading-tight">
            Chrome / Edge / Android Chrome (OTG). На Blog V4 апконвертер &lt;28.8 МГц включается автоматически.
          </p>
        </div>
      )}

      {/* RTL-TCP WebSocket Box */}
      {source.sourceType === 'RTL-TCP (WebSocket)' && (
        <div className="space-y-2 p-2 rounded bg-black/25 border border-[var(--sdr-border)]">
          <div className="flex gap-1">
            <input
              value={source.rtlTcpUrl}
              onChange={(e) => onChange({ ...source, rtlTcpUrl: e.target.value })}
              placeholder="ws://localhost:1235"
              disabled={tcpConnected}
              className="flex-1 bg-[var(--sdr-frame-bg)] border border-[var(--sdr-border)] rounded px-2 py-1 text-xs font-mono"
            />
            {!tcpConnected ? (
              <button
                type="button"
                onClick={onConnectTcp}
                className="px-2.5 py-1 rounded bg-[var(--sdr-tab-active)] text-white text-xs flex items-center gap-1"
              >
                <Wifi className="w-3 h-3" />
                <span>Connect</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={onDisconnectTcp}
                className="px-2.5 py-1 rounded bg-red-600 text-white text-xs"
              >
                Stop
              </button>
            )}
          </div>
          {usbError && <div className="text-[11px] text-amber-300">{usbError}</div>}
          <p className="text-[10px] text-[var(--sdr-text-disabled)] leading-tight">
            Подключение к локальному <code className="text-slate-300">rtl_tcp</code> через WebSocket-мост (например, <code className="text-slate-300">websockify 1235 localhost:1234</code>).
          </p>
        </div>
      )}

      {showRtlControls && (
        <>
          <div className="flex items-center justify-between gap-2">
            <label className="text-[var(--sdr-text-disabled)] shrink-0">Sample Rate</label>
            <select
              value={source.sampleRate}
              onChange={(e) => onChange({ ...source, sampleRate: Number(e.target.value) })}
              className="flex-1 bg-[var(--sdr-frame-bg)] border border-[var(--sdr-border)] rounded px-2 py-1 text-xs outline-none"
            >
              {SAMPLE_RATES.filter((sr) =>
                source.sourceType === 'Simulated RF' ? true : sr.value <= 2400000
              ).map((sr) => (
                <option key={sr.value} value={sr.value}>
                  {sr.label}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center justify-between gap-2">
            <label className="text-[var(--sdr-text-disabled)] shrink-0">Direct Sampling</label>
            <select
              value={source.rtlDirectSampling}
              onChange={(e) => onChange({ ...source, rtlDirectSampling: Number(e.target.value) })}
              className="flex-1 bg-[var(--sdr-frame-bg)] border border-[var(--sdr-border)] rounded px-2 py-1 text-xs outline-none"
            >
              <option value={0}>Disabled</option>
              <option value={1}>I branch</option>
              <option value={2}>Q branch</option>
            </select>
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <label
                className="flex items-center gap-1.5 cursor-pointer"
                title="Аппаратная авторегулировка внутри чипа RTL-SDR (резкая; для слепка и скана лучше использовать ручной Gain или «Авто ∞»)"
              >
                <input
                  type="checkbox"
                  checked={source.rtlAgc}
                  onChange={(e) => {
                    if (e.target.checked) onSetAutoGainLive?.(false);
                    onChange({ ...source, rtlAgc: e.target.checked });
                  }}
                />
                <span>RTL AGC</span>
              </label>
              <div className="flex items-center gap-1.5">
                {onSetAutoGainLive && (
                  <button
                    type="button"
                    onClick={() => onSetAutoGainLive(!autoGainLive)}
                    title="Умная авторегулировка усиления (Gain) в реальном времени: убирает перегрузку и подтягивает слабые сигналы. Ставится на паузу во время скана и слепка."
                    className={`px-1.5 py-0.5 rounded border text-[10px] font-medium transition-colors ${
                      autoGainLive
                        ? 'bg-sky-600/35 border-sky-400 text-sky-200'
                        : 'bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] border-[var(--sdr-border)] text-[var(--sdr-text-disabled)] hover:text-[var(--sdr-text)]'
                    }`}
                  >
                    Авто ∞
                  </button>
                )}
                <span className="font-mono text-[11px] text-[var(--sdr-text-disabled)]">
                  {source.rtlAgc ? 'Auto' : `${source.rtlGainDb.toFixed(1)} dB`}
                </span>
              </div>
            </div>
            {!source.rtlAgc && (
              <input
                type="range"
                min={0}
                max={R820T_GAINS_DB.length - 1}
                step={1}
                value={(() => {
                  const idx = R820T_GAINS_DB.findIndex((g) => g >= source.rtlGainDb);
                  return idx === -1 ? R820T_GAINS_DB.length - 1 : idx;
                })()}
                onChange={(e) => {
                  onSetAutoGainLive?.(false);
                  onChange({ ...source, rtlGainDb: R820T_GAINS_DB[Number(e.target.value)] ?? 28 });
                }}
                className="w-full accent-[var(--sdr-slider)]"
              />
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 pt-1">
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={source.dcBlocking}
                onChange={(e) => onChange({ ...source, dcBlocking: e.target.checked })}
              />
              <span>DC Block</span>
            </label>
            <label
              className="flex items-center gap-1.5 cursor-pointer"
              title="Автокоррекция амплитудно-фазового разбаланса I/Q (подавляет зеркальные каналы)"
            >
              <input
                type="checkbox"
                checked={source.iqImbalance}
                onChange={(e) => onChange({ ...source, iqImbalance: e.target.checked })}
              />
              <span>IQ Correction</span>
            </label>
            {source.sourceType === 'Simulated RF' ? (
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={source.simulateDcSpike}
                  onChange={(e) => onChange({ ...source, simulateDcSpike: e.target.checked })}
                />
                <span>DC Spike</span>
              </label>
            ) : (
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={source.rtlBiasT}
                  onChange={(e) => onChange({ ...source, rtlBiasT: e.target.checked })}
                />
                <span>Bias-T (5V)</span>
              </label>
            )}
          </div>
        </>
      )}

      {source.sourceType === 'File Source (WAV)' && (
        <div className="space-y-2 p-2 rounded bg-black/25 border border-[var(--sdr-border)]">
          <input
            ref={fileInputRef}
            type="file"
            accept=".wav,audio/wav"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) onLoadWavFile(f);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="w-full flex items-center justify-center gap-1.5 py-1.5 rounded bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] border border-[var(--sdr-border)]"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>{source.wavFileName ? 'Change WAV File' : 'Open WAV File'}</span>
          </button>
          <div className="text-[11px] text-[var(--sdr-text-disabled)] truncate flex items-center gap-1">
            <Radio className="w-3 h-3 shrink-0" />
            <span>{source.wavFileName ?? 'No WAV loaded — upload any .wav file for live FFT'}</span>
          </div>
          {usbError && <div className="text-[11px] text-amber-300 leading-snug">{usbError}</div>}
        </div>
      )}

      {source.sourceType === 'Audio Source (Mic)' && (
        <div className="space-y-2 p-2 rounded bg-black/25 border border-[var(--sdr-border)]">
          {micConnected && (
            <div className="text-[11px] text-emerald-400 font-semibold">
              ● Микрофон активен (0–{(micSampleRate / 2000).toFixed(1)} кГц)
            </div>
          )}
          <button
            type="button"
            onClick={onRequestMic}
            className="w-full flex items-center justify-center gap-1.5 py-1.5 rounded bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] border border-[var(--sdr-border)]"
          >
            <Mic className="w-3.5 h-3.5" />
            <span>{micConnected ? 'Reconnect Microphone' : 'Connect Microphone Stream'}</span>
          </button>
          <p className="text-[11px] text-[var(--sdr-text-disabled)]">
            Прямой БПФ-анализ аудио (без подавления шума, шкала 0–{(micSampleRate / 2000).toFixed(1)} кГц).
          </p>
        </div>
      )}

      <div className="flex items-center justify-between gap-2 pt-1 border-t border-[var(--sdr-border)]/50">
        <label className="text-[var(--sdr-text-disabled)] shrink-0">Offset</label>
        <select
          value={source.offsetName}
          onChange={(e) => {
            const name = e.target.value;
            onChange({ ...source, offsetName: name, manualOffsetHz: OFFSETS[name] ?? 0 });
          }}
          className="flex-1 bg-[var(--sdr-frame-bg)] border border-[var(--sdr-border)] rounded px-2 py-1 text-xs outline-none"
        >
          {Object.keys(OFFSETS).map((k) => (
            <option key={k} value={k}>
              {k}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
};
