import { Minus, Pause, Play, Plus, Repeat, X } from 'lucide-react';
import type { StretchMode } from '../audio/engine';
import type { LoopRegion } from '../types/project';
import { formatTime } from '../utils/time';

interface TransportBarProps {
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  speed: number;
  pitchSemitones: number;
  stretchMode: StretchMode;
  loop: LoopRegion;
  disabled?: boolean;
  onTogglePlay: () => void;
  onNudge: (deltaSec: number) => void;
  onSetA: () => void;
  onSetB: () => void;
  onToggleLoop: () => void;
  onClearLoop: () => void;
  onSetSpeed: (rate: number) => void;
  onSetPitch: (semitones: number) => void;
}

const SPEED_PRESETS = [0.5, 0.75, 0.85, 1.0, 1.25];

export function TransportBar({
  isPlaying,
  currentTime,
  duration,
  speed,
  pitchSemitones,
  stretchMode,
  loop,
  disabled = false,
  onTogglePlay,
  onNudge,
  onSetA,
  onSetB,
  onToggleLoop,
  onClearLoop,
  onSetSpeed,
  onSetPitch,
}: TransportBarProps) {
  const loopReady = loop.a !== null && loop.b !== null && loop.b > loop.a;
  const pitchDisabled = disabled || stretchMode !== 'wasm';
  const pitchLabel =
    pitchSemitones > 0 ? `+${pitchSemitones} st` : `${pitchSemitones} st`;

  return (
    <div className="pt-3 border-t border-[var(--border-subtle)] flex flex-col xl:flex-row xl:items-center justify-between gap-3">
      {/* Playback Transport */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={disabled}
          onClick={onTogglePlay}
          className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-[var(--accent-primary)] text-slate-950 hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer min-w-[88px]"
        >
          {isPlaying ? <Pause className="w-3.5 h-3.5 fill-current" /> : <Play className="w-3.5 h-3.5 fill-current" />}
          <span>{isPlaying ? 'Pause' : 'Play'}</span>
        </button>

        <button
          type="button"
          disabled={disabled}
          onClick={() => onNudge(-2)}
          className="px-2.5 py-2 rounded-lg text-xs font-mono font-medium bg-[var(--bg-elevated)] text-[var(--text-primary)] border border-[var(--border-subtle)] hover:border-slate-500 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
          title="Back 2 seconds (Left Arrow)"
        >
          -2s
        </button>

        <button
          type="button"
          disabled={disabled}
          onClick={() => onNudge(2)}
          className="px-2.5 py-2 rounded-lg text-xs font-mono font-medium bg-[var(--bg-elevated)] text-[var(--text-primary)] border border-[var(--border-subtle)] hover:border-slate-500 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
          title="Forward 2 seconds (Right Arrow)"
        >
          +2s
        </button>

        <div className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-app)] border border-[var(--border-subtle)] font-mono tabular-nums text-xs text-[var(--text-primary)]">
          <span>{formatTime(currentTime)}</span>
          <span className="text-[var(--text-muted)]"> / </span>
          <span className="text-[var(--text-muted)]">{formatTime(duration)}</span>
        </div>
      </div>

      {/* Single A-B Loop Controls */}
      <div className="flex flex-wrap items-center gap-1.5 bg-[var(--bg-app)] border border-[var(--border-subtle)] rounded-lg p-1.5">
        <span className="text-xs text-[var(--text-muted)] px-1.5">A–B Loop:</span>

        <button
          type="button"
          disabled={disabled}
          onClick={onSetA}
          className="px-2 py-1 rounded text-xs font-mono bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--text-primary)] hover:border-[var(--accent-loop)] disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
          title="Set Loop Start A ([)"
        >
          A [<span className="ml-1 text-[var(--accent-primary)]">{formatTime(loop.a)}</span>]
        </button>

        <button
          type="button"
          disabled={disabled}
          onClick={onSetB}
          className="px-2 py-1 rounded text-xs font-mono bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--text-primary)] hover:border-[var(--accent-loop)] disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
          title="Set Loop End B (])"
        >
          B [<span className="ml-1 text-[var(--accent-primary)]">{formatTime(loop.b)}</span>]
        </button>

        <button
          type="button"
          disabled={disabled}
          onClick={onToggleLoop}
          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-medium transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
            loop.enabled && loopReady
              ? 'bg-[var(--accent-primary)] text-slate-950 font-semibold'
              : 'bg-[var(--bg-card)] text-[var(--text-muted)] border border-[var(--border-subtle)] hover:text-[var(--text-primary)]'
          }`}
          title="Toggle A-B Loop (L)"
        >
          <Repeat className="w-3.5 h-3.5" />
          <span>{loop.enabled && loopReady ? 'Loop ON' : 'Loop OFF'}</span>
        </button>

        <button
          type="button"
          disabled={disabled || (loop.a === null && loop.b === null)}
          onClick={onClearLoop}
          className="p-1 rounded text-xs text-[var(--text-muted)] hover:text-[var(--accent-danger)] disabled:opacity-30 disabled:cursor-not-allowed transition cursor-pointer"
          title="Clear A-B loop"
          aria-label="Clear A-B loop"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Speed & Pitch Controls */}
      <div className="flex flex-wrap items-center gap-2 bg-[var(--bg-app)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5">
        <div className="flex items-center gap-1.5">
          <span className="text-xs text-[var(--text-muted)]">Speed:</span>
          <span className="font-mono tabular-nums text-xs font-semibold text-[var(--text-primary)] w-11">
            {speed.toFixed(2)}x
          </span>
        </div>

        <div className="flex items-center gap-1">
          {SPEED_PRESETS.map((preset) => {
            const active = Math.abs(preset - speed) < 0.01;
            return (
              <button
                key={preset}
                type="button"
                disabled={disabled}
                onClick={() => onSetSpeed(preset)}
                className={`px-1.5 py-0.5 rounded text-xs font-mono transition cursor-pointer disabled:opacity-40 ${
                  active
                    ? 'bg-[var(--accent-primary)] text-slate-950 font-semibold'
                    : 'bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                {preset === 1 ? '1.0' : preset}
              </button>
            );
          })}
        </div>

        <input
          type="range"
          min={0.25}
          max={1.5}
          step={0.05}
          value={speed}
          disabled={disabled}
          onChange={(e) => onSetSpeed(Number(e.target.value))}
          className="w-20 sm:w-24 accent-[var(--accent-primary)] cursor-pointer disabled:opacity-40"
          aria-label="Playback speed"
        />

        {/* Semitone Pitch Shift (-6..+6) */}
        <div
          className="flex items-center gap-1 pl-2 border-l border-[var(--border-subtle)]"
          title={
            stretchMode === 'wasm'
              ? 'Transpose pitch (-12 to +12 semitones)'
              : 'Pitch shift requires WASM stretch mode'
          }
        >
          <span className="text-xs text-[var(--text-muted)]">Pitch:</span>
          <button
            type="button"
            disabled={pitchDisabled || pitchSemitones <= -12}
            onClick={() => onSetPitch(pitchSemitones - 1)}
            className="p-0.5 rounded bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:opacity-35 cursor-pointer"
            aria-label="Pitch down 1 semitone"
          >
            <Minus className="w-3 h-3" />
          </button>
          <button
            type="button"
            disabled={pitchDisabled}
            onClick={() => onSetPitch(0)}
            className={`px-1.5 py-0.5 rounded text-xs font-mono tabular-nums border cursor-pointer disabled:opacity-40 min-w-[46px] text-center ${
              pitchSemitones !== 0
                ? 'bg-[var(--accent-primary)]/15 border-[var(--accent-primary)] text-[var(--accent-primary)] font-semibold'
                : 'bg-[var(--bg-card)] border-[var(--border-subtle)] text-[var(--text-primary)]'
            }`}
            title="Click to reset pitch to 0 st"
          >
            {pitchLabel}
          </button>
          <button
            type="button"
            disabled={pitchDisabled || pitchSemitones >= 12}
            onClick={() => onSetPitch(pitchSemitones + 1)}
            className="p-0.5 rounded bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:opacity-35 cursor-pointer"
            aria-label="Pitch up 1 semitone"
          >
            <Plus className="w-3 h-3" />
          </button>
        </div>

        <span
          className={`px-1.5 py-0.5 rounded text-xs bg-[var(--bg-card)] border border-[var(--border-subtle)] ${
            stretchMode === 'wasm'
              ? 'text-[var(--accent-pin)]'
              : 'text-[var(--accent-loop)]'
          }`}
          title={
            stretchMode === 'wasm'
              ? 'Signalsmith Stretch WASM active — speed preserves pitch and semitone transpose is enabled'
              : 'Using browser native playback; pitch shift unavailable for this file'
          }
        >
          {stretchMode === 'wasm' ? 'WASM HQ' : 'Native Fallback'}
        </span>
      </div>
    </div>
  );
}
