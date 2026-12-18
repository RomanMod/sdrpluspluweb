import React from 'react';

interface SnrMeterProps {
  snrDb: number;
}

export const SnrMeter: React.FC<SnrMeterProps> = ({ snrDb }) => {
  const clamped = Math.max(0, Math.min(80, snrDb));
  const pct = Math.min(100, (clamped / 50) * 100);

  return (
    <div className="flex items-center gap-2 min-w-[140px] max-w-[240px] flex-1">
      <div className="relative flex-1 h-4 bg-black/40 border border-[var(--sdr-border)] rounded-sm overflow-hidden">
        <div
          className="h-full transition-[width] duration-75"
          style={{
            width: `${pct}%`,
            background:
              clamped > 25
                ? 'linear-gradient(90deg, #3b82f6, #22c55e)'
                : clamped > 10
                  ? 'linear-gradient(90deg, #3b82f6, #06b6d4)'
                  : '#3d84e0',
          }}
        />
        <div className="absolute inset-0 flex justify-between px-1.5 items-center pointer-events-none text-[10px] font-mono text-white/75">
          <span>0</span>
          <span>25</span>
          <span>50 dB</span>
        </div>
      </div>
      <span className="w-16 text-right font-mono text-xs text-[var(--sdr-text)] shrink-0">
        {snrDb.toFixed(1)} dB
      </span>
    </div>
  );
};
