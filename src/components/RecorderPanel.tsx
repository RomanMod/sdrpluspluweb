import React, { useEffect, useState } from 'react';
import { Circle, Square, Download } from 'lucide-react';
import { audioEngine } from '../engine/audioEngine';

interface RecorderPanelProps {
  playing: boolean;
}

export const RecorderPanel: React.FC<RecorderPanelProps> = ({ playing }) => {
  const [recording, setRecording] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [lastClip, setLastClip] = useState<{ url: string; name: string; sizeKb: number } | null>(null);

  useEffect(() => {
    if (!recording) return;
    const t = window.setInterval(() => setElapsedSec((s) => s + 1), 1000);
    return () => window.clearInterval(t);
  }, [recording]);

  const startRec = () => {
    if (!playing) return;
    if (audioEngine.startRecording()) {
      setElapsedSec(0);
      setRecording(true);
    }
  };

  const stopRec = async () => {
    setRecording(false);
    const blob = await audioEngine.stopRecording();
    if (blob) {
      const url = URL.createObjectURL(blob);
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      setLastClip({
        url,
        name: `sdrpp_audio_${stamp}.webm`,
        sizeKb: Math.max(1, Math.round(blob.size / 1024)),
      });
    }
  };

  const mm = String(Math.floor(elapsedSec / 60)).padStart(2, '0');
  const ss = String(elapsedSec % 60).padStart(2, '0');

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-[var(--sdr-text-disabled)]">Audio Recorder</span>
        <span className="font-mono text-xs">{mm}:{ss}</span>
      </div>

      {!recording ? (
        <button
          type="button"
          disabled={!playing}
          onClick={startRec}
          className="w-full flex items-center justify-center gap-1.5 py-1.5 rounded bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] border border-[var(--sdr-border)] disabled:opacity-40"
        >
          <Circle className="w-3.5 h-3.5 text-red-500 fill-red-500" />
          <span>{playing ? 'Record Audio' : 'Press Play to Record'}</span>
        </button>
      ) : (
        <button
          type="button"
          onClick={stopRec}
          className="w-full flex items-center justify-center gap-1.5 py-1.5 rounded bg-red-600 hover:bg-red-500 text-white"
        >
          <Square className="w-3.5 h-3.5 fill-white" />
          <span>Stop Recording</span>
        </button>
      )}

      {lastClip && (
        <a
          href={lastClip.url}
          download={lastClip.name}
          className="flex items-center justify-between px-2 py-1.5 rounded bg-black/25 border border-[var(--sdr-border)] hover:bg-white/10 text-[11px]"
        >
          <span className="truncate">{lastClip.name} ({lastClip.sizeKb} KB)</span>
          <Download className="w-3.5 h-3.5 shrink-0 ml-2 text-[var(--sdr-slider)]" />
        </a>
      )}
    </div>
  );
};
