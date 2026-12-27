import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pencil } from 'lucide-react';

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

export const FrequencySelect: React.FC<FrequencySelectProps> = ({
  frequencyHz,
  onChange,
  disabled = false,
}) => {
  const [editing, setEditing] = useState(false);
  const [inputVal, setInputVal] = useState('');

  const clamped = Math.max(0, Math.min(9_999_999_999, Math.round(frequencyHz)));
  const str = clamped.toString().padStart(10, '0');

  const freqRef = useRef(clamped);
  freqRef.current = clamped;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const holdRef = useRef<{
    timeoutId: number | null;
    repeatTimeoutId: number | null;
    active: boolean;
  }>({
    timeoutId: null,
    repeatTimeoutId: null,
    active: false,
  });

  let firstNonZero = str.search(/[1-9]/);
  if (firstNonZero === -1) firstNonZero = 9;

  const stopHold = useCallback(() => {
    holdRef.current.active = false;
    if (holdRef.current.timeoutId !== null) {
      window.clearTimeout(holdRef.current.timeoutId);
      holdRef.current.timeoutId = null;
    }
    if (holdRef.current.repeatTimeoutId !== null) {
      window.clearTimeout(holdRef.current.repeatTimeoutId);
      holdRef.current.repeatTimeoutId = null;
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

  const startDigitHold = (power: number, delta: number) => {
    if (disabled) return;
    stopHold();
    stepDigit(power, delta);
    holdRef.current.active = true;

    let stepCount = 0;
    const scheduleNext = () => {
      if (!holdRef.current.active) return;
      // Progressive acceleration while held: starts at ~120ms and speeds up smoothly to ~24ms
      const delayMs = Math.max(24, Math.round(120 * Math.pow(0.88, stepCount)));
      holdRef.current.repeatTimeoutId = window.setTimeout(() => {
        if (!holdRef.current.active) return;
        stepCount += 1;
        stepDigit(power, delta);
        scheduleNext();
      }, delayMs);
    };

    holdRef.current.timeoutId = window.setTimeout(() => {
      if (!holdRef.current.active) return;
      stepCount = 1;
      stepDigit(power, delta);
      scheduleNext();
    }, 240);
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
    <div
      className="h-[30px] shrink-0 flex items-center select-none font-mono tracking-tight bg-[var(--sdr-frame-bg)] border border-[var(--sdr-border)] rounded px-1.5"
      title="Клик по верхней/нижней части цифры или колесо мыши меняют частоту; удержание кнопки плавно ускоряет прокрутку. Карандаш — ввод вручную."
    >
      {DIGIT_POWERS.map((power, idx) => {
        const ch = str[idx];
        const isLeadingZero = idx < firstNonZero;
        const showDot = idx === 0 || idx === 3 || idx === 6;

        return (
          <React.Fragment key={power}>
            <span
              onWheel={(e) => {
                e.preventDefault();
                e.stopPropagation();
                stepDigit(power, e.deltaY < 0 ? 1 : -1);
              }}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                e.preventDefault();
                const rect = e.currentTarget.getBoundingClientRect();
                const isTop = e.clientY - rect.top < rect.height / 2;
                startDigitHold(power, isTop ? 1 : -1);
              }}
              className={`inline-block w-[13px] md:w-[15px] text-center text-[18px] md:text-[21px] leading-[24px] font-semibold cursor-ns-resize rounded transition-colors hover:bg-[var(--sdr-header-hover)] ${
                isLeadingZero ? 'text-[var(--sdr-text-disabled)]' : 'text-[var(--sdr-text)]'
              }`}
            >
              {ch}
            </span>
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
  );
};
