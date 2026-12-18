import React from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';

interface AccordionSectionProps {
  title: string;
  open: boolean;
  onToggle: () => void;
  badge?: string;
  enabled?: boolean;
  onToggleEnabled?: (enabled: boolean) => void;
  enabledTitle?: string;
  children: React.ReactNode;
}

export const AccordionSection: React.FC<AccordionSectionProps> = ({
  title,
  open,
  onToggle,
  badge,
  enabled,
  onToggleEnabled,
  enabledTitle,
  children,
}) => {
  return (
    <div className="border-b border-[var(--sdr-border)]">
      <div className="w-full flex items-center bg-[var(--sdr-header)] hover:bg-[var(--sdr-header-hover)] text-[var(--sdr-text)] transition-colors">
        {onToggleEnabled !== undefined && enabled !== undefined && (
          <label
            className="flex items-center pl-2.5 py-1.5 cursor-pointer"
            title={enabledTitle ?? `${enabled ? 'Disable' : 'Enable'} ${title}`}
          >
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => onToggleEnabled(e.target.checked)}
              className="accent-[var(--sdr-slider)] cursor-pointer"
            />
          </label>
        )}
        <button
          type="button"
          onClick={onToggle}
          className="flex-1 flex items-center justify-between px-2.5 py-1.5 text-left text-xs font-semibold"
        >
          <span className={`flex items-center gap-1.5 ${enabled === false ? 'opacity-60' : ''}`}>
            {open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            {title}
          </span>
          {badge && (
            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-black/30 text-[var(--sdr-text-disabled)]">
              {badge}
            </span>
          )}
        </button>
      </div>
      {open && <div className="p-2.5 space-y-2 text-xs text-[var(--sdr-text)]">{children}</div>}
    </div>
  );
};
