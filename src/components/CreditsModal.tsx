import React from 'react';
import { X } from 'lucide-react';
import { PWAInstallButton } from './PWAInstallButton';

interface CreditsModalProps {
  open: boolean;
  onClose: () => void;
}

const CONTRIBUTORS = [
  'Aang23', 'Alexsey Shestacov', 'Aosync', 'Benjamin Kyd', 'Benjamin Vernoux',
  'Cropinghigh', 'Fred F4EED', 'Howard0su', 'John Donkersley', 'Joshua Kimsey',
  'Manawyrm', 'Martin Hauke', 'Marvin Sinister', 'Maxime Biette', 'Paulo Matias',
  'Raov', 'Cam K.', 'Shuyuan Liu', 'Syne Ardwin (WI9SYN)', 'Szymon Zakrent',
  'Youssef Touil', 'Zimm',
];

const LIBRARIES = [
  'React + TypeScript + Vite',
  'HTML5 Canvas 2D + Web Audio API',
  'Original SDR++ Themes, Colormaps & Bandplans',
  'Dear ImGui (ocornut) — reference UI design',
];

export const CreditsModal: React.FC<CreditsModalProps> = ({ open, onClose }) => {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl rounded border border-[var(--sdr-border)] bg-[var(--sdr-popup-bg)] text-[var(--sdr-text)] shadow-2xl p-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--sdr-border)] pb-3 mb-4">
          <div className="flex items-center gap-3">
            <img src="/sdrpp.png" alt="SDR++ Web" className="w-9 h-9 rounded" />
            <div>
              <h2 className="text-base font-bold">SDR++ Web v{__APP_VERSION__}</h2>
              <p className="text-xs text-[var(--sdr-text-disabled)]">
                The bloat-free SDR software — RomanMod fork (with Top Signals & Peak Labels)
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded hover:bg-[var(--sdr-button-hover)] text-[var(--sdr-text)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-3 text-xs">
          <div>
            <h3 className="font-semibold text-sm mb-1 text-[var(--sdr-slider)]">Web Runtime Capabilities</h3>
            <p className="text-[var(--sdr-text-disabled)] leading-relaxed">
              Replicates the SDR++ core waterfall/spectrum engine, double-precision zoom & grid labeling,
              RomanMod peak labels & spectrum normalization, analog radio demodulator with Web Audio synthesis,
              Frequency Manager bookmarks, Band Plan overlays, and Top Signals (band_ranker) sweep/history analysis.
              Also supports real WAV file FFT analysis and live Microphone Audio Source input.
            </p>
          </div>

          <div>
            <h3 className="font-semibold text-sm mb-1 text-[var(--sdr-slider)]">Original SDR++ Contributors</h3>
            <p className="text-[var(--sdr-text-disabled)] leading-relaxed">
              {CONTRIBUTORS.join(' · ')}
            </p>
          </div>

          <div>
            <h3 className="font-semibold text-sm mb-1 text-[var(--sdr-slider)]">Stack & Assets</h3>
            <ul className="list-disc list-inside text-[var(--sdr-text-disabled)] space-y-0.5">
              {LIBRARIES.map((lib) => (
                <li key={lib}>{lib}</li>
              ))}
            </ul>
          </div>
        </div>

        <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--sdr-border)] pt-3">
          <PWAInstallButton inMenu />
          <button
            onClick={onClose}
            className="px-4 py-1.5 text-xs font-medium rounded bg-[var(--sdr-tab-active)] text-white hover:opacity-90 ml-auto"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
