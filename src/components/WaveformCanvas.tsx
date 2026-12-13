import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Crosshair, Minus, Plus, SlidersHorizontal, Sparkles } from 'lucide-react';
import { computeTimelineBars } from '../audio/waveform';
import type { LoopRegion, TimestampLabel } from '../types/project';
import type { StemScope, WaveformSource } from '../types/stems';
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
  eqEnabled: boolean;
  isEqOpen: boolean;
  stemsAvailable?: boolean;
  isStemsOpen?: boolean;
  waveformSource?: WaveformSource;
  stemScope?: StemScope;
  stemRangeStart?: number;
  stemRangeEnd?: number;
  disabled?: boolean;
  onToggleEq: () => void;
  onToggleStems?: () => void;
  onChangeWaveformSource?: (source: WaveformSource) => void;
  onSeek: (time: number) => void;
  onUpdateLoop: (nextLoop: LoopRegion) => void;
}

const MAX_ZOOM = 16;
const RULER_HEIGHT = 26;
const MIN_LOOP_GAP = 0.25;

function zoomToSlider(zoom: number): number {
  return clamp((Math.log(clamp(zoom, 1, MAX_ZOOM)) / Math.log(MAX_ZOOM)) * 100, 0, 100);
}

function sliderToZoom(val: number): number {
  return Math.pow(MAX_ZOOM, clamp(val, 0, 100) / 100);
}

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
  eqEnabled,
  isEqOpen,
  stemsAvailable = false,
  isStemsOpen = false,
  waveformSource = 'full',
  stemScope,
  stemRangeStart,
  stemRangeEnd,
  disabled = false,
  onToggleEq,
  onToggleStems,
  onChangeWaveformSource,
  onSeek,
  onUpdateLoop,
}: WaveformCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragModeRef = useRef<'a' | 'b' | 'scrub' | null>(null);

  const [zoom, setZoom] = useState<number>(1);
  const [viewStart, setViewStart] = useState<number>(0);
  const [followPlayhead, setFollowPlayhead] = useState<boolean>(true);
  const [tooltip, setTooltip] = useState<{ x: number; text: string } | null>(null);

  const windowRange = useMemo(() => {
    const safeDur = Math.max(duration, 0.1);
    const winDur = safeDur / zoom;
    const maxStart = Math.max(0, safeDur - winDur);
    const start =
      zoom <= 1.001
        ? 0
        : followPlayhead && duration > 0
          ? clamp(currentTime - winDur / 2, 0, maxStart)
          : clamp(viewStart, 0, maxStart);
    return { start, end: start + winDur, winDur, maxStart, safeDur };
  }, [duration, zoom, viewStart, followPlayhead, currentTime]);

  const applyZoom = useCallback(
    (nextZoomRaw: number) => {
      const nextZoom = nextZoomRaw <= 1.02 ? 1 : clamp(nextZoomRaw, 1, MAX_ZOOM);
      const safeDur = Math.max(duration, 0.1);
      const nextWinDur = safeDur / nextZoom;
      const nextMaxStart = Math.max(0, safeDur - nextWinDur);

      if (nextZoom === 1) {
        setViewStart(0);
      } else if (followPlayhead && duration > 0) {
        setViewStart(clamp(currentTime - nextWinDur / 2, 0, nextMaxStart));
      } else {
        const ratio = clamp((currentTime - windowRange.start) / windowRange.winDur, 0, 1);
        setViewStart(clamp(currentTime - ratio * nextWinDur, 0, nextMaxStart));
      }
      setZoom(nextZoom);
    },
    [currentTime, duration, followPlayhead, windowRange.start, windowRange.winDur],
  );

  // Ctrl/Meta + Mouse Wheel zoom over waveform
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.2 : 1 / 1.2;
      applyZoom(zoom * factor);
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, [applyZoom, zoom]);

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
    const step = winDur > 180 ? 30 : winDur > 75 ? 15 : winDur > 30 ? 5 : winDur > 12 ? 2 : 1;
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

    // Separated Loop Stems Bracket
    if (
      stemsAvailable &&
      stemScope === 'loop' &&
      stemRangeStart !== undefined &&
      stemRangeEnd !== undefined &&
      stemRangeEnd > stemRangeStart
    ) {
      const sx = timeToX(stemRangeStart);
      const ex = timeToX(stemRangeEnd);
      if (ex > 0 && sx < w) {
        ctx.save();
        ctx.fillStyle = accentLoop;
        ctx.globalAlpha = 0.25;
        ctx.fillRect(Math.max(0, sx), RULER_HEIGHT, Math.min(w, ex) - Math.max(0, sx), 3);
        ctx.restore();
      }
    }

    // Timeline-Anchored Waveform Bars (zero shimmer when panning)
    const sourcePeaks = peaks.length > 0 ? peaks : [0.2];
    const { bars, barWidthPx } = computeTimelineBars(sourcePeaks, safeDur, start, end, w, 4);
    const centerY = waveTop + waveH / 2;
    const playedBarColor =
      waveformSource === 'guitar' && stemsAvailable ? accentLoop : accentPrimary;

    for (const bar of bars) {
      const x = timeToX(bar.time) - barWidthPx / 2;
      if (x + barWidthPx < 0 || x > w) continue;
      const barH = Math.max(4, bar.amp * waveH * 0.9);
      const isPlayed = bar.time <= currentTime && duration > 0;
      ctx.fillStyle = isPlayed ? playedBarColor : '#334155';
      ctx.fillRect(x, centerY - barH / 2, barWidthPx, barH);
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
  }, [
    peaks,
    duration,
    currentTime,
    loop,
    labels,
    windowRange,
    stemsAvailable,
    waveformSource,
    stemScope,
    stemRangeStart,
    stemRangeEnd,
  ]);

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

          {stemsAvailable && onChangeWaveformSource && (
            <div className="inline-flex items-center gap-0.5 rounded-lg bg-[var(--bg-app)] border border-[var(--border-subtle)] p-0.5">
              <span className="px-1.5 text-[11px] text-[var(--text-muted)]">Wave</span>
              {(
                [
                  ['full', 'Full Mix'],
                  ['guitar', 'Guitar'],
                  ['active', 'Active Mix'],
                ] as const
              ).map(([src, label]) => (
                <button
                  key={src}
                  type="button"
                  onClick={() => onChangeWaveformSource(src)}
                  className={`px-2 py-0.5 rounded-md text-[11px] font-medium transition cursor-pointer ${
                    waveformSource === src
                      ? src === 'guitar'
                        ? 'bg-[var(--accent-loop)] text-slate-950 font-semibold'
                        : 'bg-[var(--accent-primary)] text-slate-950 font-semibold'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Stems (AI) Toggle */}
          {onToggleStems && (
            <button
              type="button"
              onClick={onToggleStems}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border transition cursor-pointer ${
                isStemsOpen
                  ? 'bg-[var(--accent-loop)] text-slate-950 border-transparent font-semibold'
                  : 'bg-[var(--bg-app)] text-[var(--text-primary)] border-[var(--border-subtle)] hover:border-slate-500'
              }`}
              title="Toggle AI 6-stem separation & guitar mixer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>Stems (AI)</span>
              {stemsAvailable && (
                <span
                  className={`w-2 h-2 rounded-full ${
                    isStemsOpen ? 'bg-slate-950' : 'bg-[var(--accent-pin)]'
                  }`}
                />
              )}
            </button>
          )}

          {/* EQ & Filter Toggle */}
          <button
            type="button"
            onClick={onToggleEq}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border transition cursor-pointer ${
              isEqOpen
                ? 'bg-[var(--accent-primary)] text-slate-950 border-transparent font-semibold'
                : 'bg-[var(--bg-app)] text-[var(--text-primary)] border-[var(--border-subtle)] hover:border-slate-500'
            }`}
            title="Toggle EQ & Filter rack"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>EQ &amp; Filter</span>
            {eqEnabled && (
              <span
                className={`w-2 h-2 rounded-full ${
                  isEqOpen ? 'bg-slate-950' : 'bg-[var(--accent-pin)]'
                }`}
              />
            )}
          </button>

          {/* Follow Playhead Toggle */}
          <button
            type="button"
            onClick={() => {
              const next = !followPlayhead;
              setFollowPlayhead(next);
              if (next && zoom > 1 && duration > 0) {
                setViewStart(clamp(currentTime - windowRange.winDur / 2, 0, windowRange.maxStart));
              }
            }}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium border transition cursor-pointer ${
              followPlayhead
                ? 'bg-[var(--bg-elevated)] text-[var(--accent-primary)] border-[var(--accent-primary)]/60'
                : 'bg-[var(--bg-app)] text-[var(--text-muted)] border-[var(--border-subtle)] hover:text-[var(--text-primary)]'
            }`}
            title="Keep playhead centered when zoomed"
          >
            <Crosshair className="w-3.5 h-3.5" />
            <span>Follow</span>
          </button>

          {/* Continuous Logarithmic Zoom Slider (1.0x - 16.0x) */}
          <div className="flex items-center gap-1.5 bg-[var(--bg-app)] border border-[var(--border-subtle)] rounded-lg px-2 py-1">
            <span className="text-xs text-[var(--text-muted)]">Zoom</span>
            <button
              type="button"
              onClick={() => applyZoom(zoom / 1.35)}
              disabled={zoom <= 1}
              className="p-0.5 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:opacity-35 cursor-pointer"
              title="Zoom out"
              aria-label="Zoom out"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <input
              type="range"
              min={0}
              max={100}
              step={0.5}
              value={zoomToSlider(zoom)}
              onChange={(e) => applyZoom(sliderToZoom(Number(e.target.value)))}
              className="w-20 sm:w-24 accent-[var(--accent-primary)] cursor-pointer"
              aria-label="Waveform zoom"
              title="Ctrl + Scroll over waveform to zoom"
            />
            <button
              type="button"
              onClick={() => applyZoom(zoom * 1.35)}
              disabled={zoom >= MAX_ZOOM}
              className="p-0.5 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:opacity-35 cursor-pointer"
              title="Zoom in"
              aria-label="Zoom in"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => applyZoom(1)}
              className="px-1.5 py-0.5 rounded bg-[var(--bg-card)] border border-[var(--border-subtle)] font-mono tabular-nums text-xs text-[var(--text-primary)] hover:border-[var(--accent-primary)] cursor-pointer min-w-[44px] text-center"
              title="Click to reset zoom to 1.0x"
            >
              {zoom.toFixed(1)}x
            </button>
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

      {/* Continuous Seconds-Based Pan Slider when Zoomed */}
      {zoom > 1 && windowRange.maxStart > 0 && (
        <div className="flex items-center gap-3 text-xs">
          <span className="text-[var(--text-muted)] shrink-0">Timeline Pan</span>
          <input
            type="range"
            min={0}
            max={windowRange.maxStart}
            step={Math.max(0.01, windowRange.maxStart / 1000)}
            value={windowRange.start}
            onChange={(e) => {
              setFollowPlayhead(false);
              setViewStart(Number(e.target.value));
            }}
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
