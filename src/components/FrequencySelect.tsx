import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Minus, Pencil, Plus } from 'lucide-react';

interface FrequencySelectProps {
  frequencyHz: number;
  onChange: (newFreqHz: number) => void;
  disabled?: boolean;
}

const DIGIT_POWERS = [
  1_000_000_000, // GHz
  100_000_000,
  10_000_000,
  1_000_000, // MHz
  100_000,
  10_000,
  1_000, // kHz
  100,
  10,
  1, // Hz
];

const LS_STEP_POWER_KEY = 'sdrpp_freq_step_power';
const HOLD_INITIAL_DELAY_MS = 350;
const HOLD_REPEAT_MS = 380;

function formatPowerLabel(power: number): string {
  if (power >= 1_000_000_000) return `${power / 1_000_000_000} ГГц`;
  if (power >= 1_000_000) return `${power / 1_000_000} МГц`;
  if (power >= 1_000) return `${power / 1_000} кГц`;
  return `${power} Гц`;
}

function loadInitialPower(): number {
  try {
    const raw = window.localStorage.getItem(LS_STEP_POWER_KEY);
    const parsed = raw ? Number(raw) : NaN;
    if (DIGIT_POWERS.includes(parsed)) return parsed;
  } catch {
    // ignore storage errors
  }
  return 1_000_000;
}

export const FrequencySelect: React.FC<FrequencySelectProps> = ({
  frequencyHz,
  onChange,
  disabled = false,
}) => {
  const [editing, setEditing] = useState(false);
  const [inputVal, setInputVal] = useState('');
  const [selectedPower, setSelectedPower] = useState<number>(loadInitialPower);

  const clamped = Math.max(0, Math.min(9_999_999_999, Math.round(frequencyHz)));
  const str = clamped.toString().padStart(10, '0');

  const freqRef = useRef(clamped);
  freqRef.current = clamped;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const holdRef = useRef<{
    timeoutId: number | null;
    intervalId: number | null;
    active: boolean;
  }>({
    timeoutId: null,
    intervalId: null,
    active: false,
  });

  useEffect(() => {
    try {
      window.localStorage.setItem(LS_STEP_POWER_KEY, String(selectedPower));
    } catch {
      // ignore storage errors
    }
  }, [selectedPower]);

  let firstNonZero = str.search(/[1-9]/);
  if (firstNonZero === -1) firstNonZero = 9;

  const stopHold = useCallback(() => {
    holdRef.current.active = false;
    if (holdRef.current.timeoutId !== null) {
      window.clearTimeout(holdRef.current.timeoutId);
      holdRef.current.timeoutId = null;
    }
    if (holdRef.current.intervalId !== null) {
      window.clearInterval(holdRef.current.intervalId);
      holdRef.current.intervalId = null;
    }
  }, []);

  useEffect(() => {
    window.addEventListener('pointerup', stopHold);
    window.addEventListener('pointercancel', stopHold);
    window.addEventListener('blur', stopHold);
    return () => {
      stopHold();
      window.removeEventListener('pointerup', stopHold);
      window.removeEventListener('pointercancel', stopHold);
      window.removeEventListener('blur', stopHold);
    };
  }, [stopHold]);

  useEffect(() => {
    if (disabled || editing) stopHold();
  }, [disabled, editing, stopHold]);

  const stepDigit = useCallback(
    (power: number, delta: number) => {
      if (disabled) return;
      const next = Math.max(0, Math.min(9_999_999_999, freqRef.current + delta * power));
      freqRef.current = next;
      onChangeRef.current(next);
    },
    [disabled]
  );

  const startConstantHold = (delta: number) => {
    if (disabled) return;
    stopHold();
    const power = selectedPower;
    stepDigit(power, delta);
    holdRef.current.active = true;

    holdRef.current.timeoutId = window.setTimeout(() => {
      if (!holdRef.current.active) return;
      stepDigit(power, delta);
      holdRef.current.intervalId = window.setInterval(() => {
        if (!holdRef.current.active) return;
        stepDigit(power, delta);
      }, HOLD_REPEAT_MS);
    }, HOLD_INITIAL_DELAY_MS);
  };

  const openManualEdit = () => {
    if (disabled) return;
    stopHold();
    setInputVal((clamped / 1e6).toFixed(6));
    setEditing(true);
  };

  const commitDirect = () => {
    setEditing(false);
    const cleaned = inputVal.trim().replace(',', '.').replace(/\s+/g, '');
    const lower = cleaned.toLowerCase();
    const parsed = parseFloat(cleaned);
    if (Number.isFinite(parsed) && parsed >= 0) {
      let hz = parsed;
      if (lower.includes('g')) hz = parsed * 1e9;
      else if (lower.includes('m')) hz = parsed * 1e6;
      else if (lower.includes('k')) hz = parsed * 1e3;
      else if (!lower.includes('hz') && parsed < 3000) hz = parsed * 1e6;
      onChange(Math.max(0, Math.min(9_999_999_999, Math.round(hz))));
    }
  };

  const stepLabel = formatPowerLabel(selectedPower);

  if (editing) {
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          commitDirect();
        }}
        className="flex items-center shrink-0"
      >
        <input
          autoFocus
          onFocus={(e) => e.currentTarget.select()}
          value={inputVal}
          onChange={(e) => setInputVal(e.target.value)}
          onBlur={commitDirect}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setEditing(false);
          }}
          placeholder="МГц или Гц"
          className="h-[30px] w-44 px-2 font-mono text-base bg-black/50 border border-[var(--sdr-slider)] text-[var(--sdr-text)] rounded outline-none"
        />
      </form>
    );
  }

  return (
    <div className="h-[30px] shrink-0 flex items-center select-none font-mono tracking-tight bg-[var(--sdr-frame-bg)] border border-[var(--sdr-border)] rounded overflow-hidden">
      <button
        type="button"
        disabled={disabled}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          startConstantHold(-1);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            stepDigit(selectedPower, -1);
          }
        }}
        aria-label={`Уменьшить частоту на ${stepLabel}`}
        title={`−${stepLabel} (удерживайте для плавного уменьшения)`}
        className="h-full w-7 shrink-0 flex items-center justify-center bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] active:bg-[var(--sdr-tab-active)] border-r border-[var(--sdr-border)] text-[var(--sdr-text)] transition-colors touch-none select-none disabled:opacity-40 disabled:pointer-events-none"
      >
        <Minus className="w-3.5 h-3.5" />
      </button>

      <div
        className="flex items-center px-1.5"
        title={`Нажмите на нужный разряд, чтобы выбрать шаг (сейчас: ${stepLabel})`}
      >
        {DIGIT_POWERS.map((power, idx) => {
          const ch = str[idx];
          const isLeadingZero = idx < firstNonZero;
          const isSelected = power === selectedPower;
          const showDot = idx === 0 || idx === 3 || idx === 6;

          return (
            <React.Fragment key={power}>
              <button
                type="button"
                disabled={disabled}
                onClick={() => setSelectedPower(power)}
                onWheel={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setSelectedPower(power);
                  stepDigit(power, e.deltaY < 0 ? 1 : -1);
                }}
                title={`Выбрать шаг: ${formatPowerLabel(power)}`}
                className={`inline-flex items-center justify-center w-[13px] md:w-[15px] h-[24px] text-[18px] md:text-[21px] leading-none font-semibold rounded transition-colors cursor-pointer disabled:cursor-default ${
                  isSelected
                    ? 'bg-sky-500/25 ring-1 ring-inset ring-[var(--sdr-slider)] text-[var(--sdr-text)]'
                    : isLeadingZero
                      ? 'text-[var(--sdr-text-disabled)] hover:bg-[var(--sdr-header-hover)]'
                      : 'text-[var(--sdr-text)] hover:bg-[var(--sdr-header-hover)]'
                }`}
              >
                {ch}
              </button>
              {showDot && (
                <span
                  className={`text-[16px] md:text-[19px] leading-[24px] px-[0.5px] ${
                    idx < firstNonZero ? 'text-[var(--sdr-text-disabled)]' : 'text-[var(--sdr-text)]'
                  }`}
                >
                  .
                </span>
              )}
            </React.Fragment>
          );
        })}
        <span className="ml-1 text-[10px] font-sans text-[var(--sdr-text-disabled)]">Hz</span>
        <button
          type="button"
          disabled={disabled}
          onClick={openManualEdit}
          title="Ввести частоту вручную (например: 100.5, 433.92M, 7100k)"
          className="ml-1 p-1 rounded border border-transparent hover:border-[var(--sdr-border)] hover:bg-[var(--sdr-button-hover)] text-[var(--sdr-text-disabled)] hover:text-[var(--sdr-text)] transition-colors disabled:opacity-40 disabled:pointer-events-none"
        >
          <Pencil className="w-3.5 h-3.5" />
        </button>
      </div>

      <button
        type="button"
        disabled={disabled}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          startConstantHold(1);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            stepDigit(selectedPower, 1);
          }
        }}
        aria-label={`Увеличить частоту на ${stepLabel}`}
        title={`+${stepLabel} (удерживайте для плавного увеличения)`}
        className="h-full w-7 shrink-0 flex items-center justify-center bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] active:bg-[var(--sdr-tab-active)] border-l border-[var(--sdr-border)] text-[var(--sdr-text)] transition-colors touch-none select-none disabled:opacity-40 disabled:pointer-events-none"
      >
        <Plus className="w-3.5 h-3.5" />
      </button>
    </div>
  );
};
