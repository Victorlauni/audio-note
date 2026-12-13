import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Sparkles } from 'lucide-react';
import type { LoopRegion, TimestampLabel } from '../types/project';
import { clamp, formatBytes, formatTime } from '../utils/time';

interface WaveformCanvasProps {
  peaks: number[];
  duration: number;
  currentTime: number;
  loop: LoopRegion;
  labels: TimestampLabel[];
  fileSize: number;
  sampleRate?: number;
  channels?: number;
  isDecodingWaveform: boolean;
  disabled?: boolean;
  onSeek: (time: number) => void;
  onUpdateLoop: (nextLoop: LoopRegion) => void;
}

const ZOOM_LEVELS = [1, 2, 4, 8] as const;
const RULER_HEIGHT = 26;
const MIN_LOOP_GAP = 0.25;

export function WaveformCanvas({
  peaks,
  duration,
  currentTime,
  loop,
  labels,
  fileSize,
  sampleRate,
  channels,
  isDecodingWaveform,
  disabled = false,
  onSeek,
  onUpdateLoop,
}: WaveformCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragModeRef = useRef<'a' | 'b' | 'scrub' | null>(null);

  const [zoom, setZoom] = useState<number>(1);
  const [pan, setPan] = useState<number>(0);
  const [tooltip, setTooltip] = useState<{ x: number; text: string } | null>(null);

  const windowRange = useMemo(() => {
    const safeDur = Math.max(duration, 0.1);
    const winDur = safeDur / zoom;
    const maxStart = Math.max(0, safeDur - winDur);
    const start = (pan / 100) * maxStart;
    return { start, end: start + winDur, winDur, safeDur };
  }, [duration, zoom, pan]);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;

    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);

    const styles = getComputedStyle(document.documentElement);
    const readVar = (name: string, fallback: string) =>
      styles.getPropertyValue(name).trim() || fallback;

    const bgApp = readVar('--bg-app', '#0b0f17');
    const bgCard = readVar('--bg-card', '#131a26');
    const borderSubtle = readVar('--border-subtle', '#243044');
    const textPrimary = readVar('--text-primary', '#f1f5f9');
    const textMuted = readVar('--text-muted', '#94a3b8');
    const accentPrimary = readVar('--accent-primary', '#38bdf8');
    const accentLoop = readVar('--accent-loop', '#f59e0b');
    const accentPin = readVar('--accent-pin', '#34d399');

    const w = rect.width;
    const h = rect.height;
    const waveTop = RULER_HEIGHT + 6;
    const waveH = h - waveTop - 10;
    const { start, end, winDur, safeDur } = windowRange;
    const timeToX = (t: number) => ((t - start) / winDur) * w;

    // Background
    ctx.fillStyle = bgApp;
    ctx.fillRect(0, 0, w, h);

    // Top Ruler
    ctx.fillStyle = bgCard;
    ctx.fillRect(0, 0, w, RULER_HEIGHT);
    ctx.strokeStyle = borderSubtle;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, RULER_HEIGHT);
    ctx.lineTo(w, RULER_HEIGHT);
    ctx.stroke();

    // Adaptive ruler ticks
    const step = winDur > 180 ? 30 : winDur > 75 ? 15 : winDur > 30 ? 5 : 2;
    const firstTick = Math.ceil(start / step) * step;
    ctx.fillStyle = textMuted;
    ctx.font = '12px ui-monospace, SFMono-Regular, Menlo, monospace';

    for (let t = firstTick; t <= end; t += step) {
      const x = timeToX(t);
      ctx.strokeStyle = borderSubtle;
      ctx.beginPath();
      ctx.moveTo(x, RULER_HEIGHT - 5);
      ctx.lineTo(x, RULER_HEIGHT);
      ctx.stroke();
      if (x > 22 && x < w - 42) {
        const mins = Math.floor(t / 60);
        const secs = Math.floor(t % 60);
        ctx.fillText(`${mins}:${String(secs).padStart(2, '0')}`, x + 4, 16);
      }
    }

    // Single A-B Loop Shaded Region
    if (loop.a !== null && loop.b !== null && loop.b > loop.a) {
      const ax = timeToX(loop.a);
      const bx = timeToX(loop.b);
      ctx.save();
      ctx.fillStyle = accentPrimary;
      ctx.globalAlpha = loop.enabled ? 0.16 : 0.06;
      ctx.fillRect(ax, RULER_HEIGHT, bx - ax, h - RULER_HEIGHT);
      ctx.restore();
    }

    // Waveform Bars
    const sourcePeaks = peaks.length > 0 ? peaks : [0.2];
    const barStepPx = 4;
    const numDrawBars = Math.floor(w / barStepPx);
    const centerY = waveTop + waveH / 2;

    for (let i = 0; i < numDrawBars; i++) {
      const x = i * barStepPx + 1;
      const t = start + (x / w) * winDur;
      const normIdx = Math.min(
        sourcePeaks.length - 1,
        Math.max(0, Math.floor((t / safeDur) * sourcePeaks.length)),
      );
      const amp = sourcePeaks[normIdx] ?? 0.15;
      const barH = Math.max(4, amp * waveH * 0.9);
      const isPlayed = t <= currentTime && duration > 0;
      ctx.fillStyle = isPlayed ? accentPrimary : '#334155';
      ctx.fillRect(x, centerY - barH / 2, 2.5, barH);
    }

    // Timestamp Label Pins
    for (const lbl of labels) {
      if (lbl.time < start || lbl.time > end) continue;
      const lx = timeToX(lbl.time);
      ctx.strokeStyle = accentPin;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(lx, RULER_HEIGHT);
      ctx.lineTo(lx, h);
      ctx.stroke();

      ctx.fillStyle = accentPin;
      ctx.beginPath();
      ctx.arc(lx, RULER_HEIGHT - 8, 5, 0, Math.PI * 2);
      ctx.fill();
    }

    // Draggable A / B Handles
    const drawHandle = (time: number | null, letter: 'A' | 'B') => {
      if (time === null || time < start - 2 || time > end + 2) return;
      const hx = clamp(timeToX(time), 10, w - 10);
      ctx.strokeStyle = accentLoop;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(hx, RULER_HEIGHT);
      ctx.lineTo(hx, h);
      ctx.stroke();

      ctx.fillStyle = accentLoop;
      ctx.beginPath();
      ctx.roundRect(hx - 9, 3, 18, 20, 4);
      ctx.fill();

      ctx.fillStyle = bgApp;
      ctx.font = 'bold 12px ui-sans-serif, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(letter, hx, 17);
      ctx.textAlign = 'left';
    };

    drawHandle(loop.a, 'A');
    drawHandle(loop.b, 'B');

    // Playhead
    if (duration > 0 && currentTime >= start && currentTime <= end) {
      const px = timeToX(currentTime);
      ctx.strokeStyle = textPrimary;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(px, RULER_HEIGHT);
      ctx.lineTo(px, h);
      ctx.stroke();

      ctx.fillStyle = textPrimary;
      ctx.beginPath();
      ctx.moveTo(px - 5, RULER_HEIGHT);
      ctx.lineTo(px + 5, RULER_HEIGHT);
      ctx.lineTo(px, RULER_HEIGHT + 7);
      ctx.closePath();
      ctx.fill();
    }
  }, [peaks, duration, currentTime, loop, labels, windowRange]);

  useEffect(() => {
    draw();
  }, [draw]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ro = new ResizeObserver(() => draw());
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [draw]);

  const clientXToTime = (clientX: number): number => {
    const canvas = canvasRef.current;
    if (!canvas) return 0;
    const rect = canvas.getBoundingClientRect();
    const ratio = clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    return clamp(windowRange.start + ratio * windowRange.winDur, 0, Math.max(0, duration));
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (disabled || duration <= 0) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const xPx = e.clientX - rect.left;
    const yPx = e.clientY - rect.top;
    const timeToX = (t: number) => ((t - windowRange.start) / windowRange.winDur) * rect.width;

    if (loop.a !== null && Math.abs(xPx - timeToX(loop.a)) <= 10) {
      dragModeRef.current = 'a';
      canvas.setPointerCapture(e.pointerId);
      return;
    }
    if (loop.b !== null && Math.abs(xPx - timeToX(loop.b)) <= 10) {
      dragModeRef.current = 'b';
      canvas.setPointerCapture(e.pointerId);
      return;
    }

    if (yPx <= RULER_HEIGHT + 4) {
      const hitPin = labels.find((l) => Math.abs(xPx - timeToX(l.time)) <= 9);
      if (hitPin) {
        onSeek(hitPin.time);
        return;
      }
    }

    dragModeRef.current = 'scrub';
    canvas.setPointerCapture(e.pointerId);
    onSeek(clientXToTime(e.clientX));
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (disabled || duration <= 0) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const xPx = e.clientX - rect.left;
    const yPx = e.clientY - rect.top;

    if (dragModeRef.current) {
      const t = clientXToTime(e.clientX);
      if (dragModeRef.current === 'a') {
        const maxA = loop.b !== null ? Math.max(0, loop.b - MIN_LOOP_GAP) : duration;
        onUpdateLoop({ ...loop, a: clamp(t, 0, maxA) });
      } else if (dragModeRef.current === 'b') {
        const minB = loop.a !== null ? Math.min(duration, loop.a + MIN_LOOP_GAP) : 0;
        onUpdateLoop({ ...loop, b: clamp(t, minB, duration) });
      } else {
        onSeek(t);
      }
      return;
    }

    const timeToX = (t: number) => ((t - windowRange.start) / windowRange.winDur) * rect.width;
    const hitPin =
      yPx <= RULER_HEIGHT + 6
        ? labels.find((l) => Math.abs(xPx - timeToX(l.time)) <= 9)
        : undefined;

    if (hitPin) {
      setTooltip({
        x: clamp(xPx + 10, 8, Math.max(8, rect.width - 190)),
        text: `${formatTime(hitPin.time)} — ${hitPin.text}`,
      });
    } else {
      setTooltip(null);
    }
  };

  const handlePointerUp = () => {
    dragModeRef.current = null;
  };

  const metaParts: string[] = [];
  if (sampleRate) metaParts.push(`${(sampleRate / 1000).toFixed(1).replace(/\.0$/, '')} kHz`);
  if (channels) metaParts.push(channels === 1 ? 'Mono' : channels === 2 ? 'Stereo' : `${channels}ch`);
  if (fileSize > 0) metaParts.push(formatBytes(fileSize));

  return (
    <div className="space-y-3">
      {/* Waveform Header Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-[var(--text-muted)] font-mono">
            {metaParts.length > 0 ? metaParts.join(' · ') : 'Local media'}
          </span>

          {isDecodingWaveform && (
            <span className="px-2 py-0.5 rounded bg-[var(--bg-app)] border border-[var(--border-subtle)] text-[var(--accent-primary)]">
              Analyzing waveform...
            </span>
          )}

          <span
            className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[var(--bg-app)] border border-[var(--border-subtle)] text-[var(--text-muted)] opacity-75"
            title="Planned for v2 via WebAssembly / WebGPU"
          >
            <Sparkles className="w-3 h-3" />
            <span>Stems (AI WASM — Future)</span>
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <span className="text-xs text-[var(--text-muted)] mr-1">Zoom:</span>
          <div className="inline-flex rounded-lg border border-[var(--border-subtle)] overflow-hidden bg-[var(--bg-app)]">
            {ZOOM_LEVELS.map((lvl) => {
              const active = zoom === lvl;
              return (
                <button
                  key={lvl}
                  type="button"
                  onClick={() => {
                    setZoom(lvl);
                    if (lvl === 1) setPan(0);
                  }}
                  className={`px-2.5 py-1 text-xs font-mono font-medium transition cursor-pointer ${
                    active
                      ? 'bg-[var(--accent-primary)] text-slate-950'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {lvl}x
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Canvas Container */}
      <div className="relative rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] overflow-hidden">
        <canvas
          ref={canvasRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onPointerLeave={() => setTooltip(null)}
          className={`w-full h-40 sm:h-44 block touch-none ${
            disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
          }`}
          aria-label="Interactive audio waveform with A-B loop handles and timestamp pins"
        />
        {tooltip && (
          <div
            style={{ left: tooltip.x }}
            className="pointer-events-none absolute top-2 px-2 py-1 rounded bg-[var(--bg-card)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)] shadow-md whitespace-nowrap z-10"
          >
            {tooltip.text}
          </div>
        )}
      </div>

      {/* Pan Slider when Zoomed */}
      {zoom > 1 && (
        <div className="flex items-center gap-3 text-xs">
          <span className="text-[var(--text-muted)] shrink-0">Timeline Pan</span>
          <input
            type="range"
            min={0}
            max={100}
            step={0.5}
            value={pan}
            onChange={(e) => setPan(Number(e.target.value))}
            className="w-full accent-[var(--accent-primary)] cursor-pointer"
            aria-label="Waveform pan"
          />
          <span className="font-mono tabular-nums text-[var(--text-muted)] shrink-0">
            {formatTime(windowRange.start)} – {formatTime(windowRange.end)}
          </span>
        </div>
      )}
    </div>
  );
}
