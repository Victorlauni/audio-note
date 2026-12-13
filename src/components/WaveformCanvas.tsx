import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Crosshair,
  Minus,
  Music,
  Music2,
  Plus,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import { computeTimelineBars, type TimelineBar } from '../audio/waveform';
import {
  formatChordDisplay,
  type BeatEvent,
  type ChordDisplayMode,
  type ChordSegment,
  type StoredProjectAnalysis,
} from '../types/analysis';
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
  analysis?: StoredProjectAnalysis | null;
  isAnalysisOpen?: boolean;
  midiTabAvailable?: boolean;
  isMidiTabOpen?: boolean;
  chordDisplay?: ChordDisplayMode;
  showBeatGrid?: boolean;
  showChordLane?: boolean;
  disabled?: boolean;
  onToggleEq: () => void;
  onToggleStems?: () => void;
  onToggleAnalysis?: () => void;
  onToggleMidiTab?: () => void;
  onChangeWaveformSource?: (source: WaveformSource) => void;
  onChangeChordDisplay?: (mode: ChordDisplayMode) => void;
  onToggleBeatGrid?: () => void;
  onToggleChordLane?: () => void;
  onUpdateChordSegment?: (segmentId: string, nextLabel: string) => void;
  onFillKeyBpmToMemo?: () => void;
  onCopyChordsToLabels?: () => void;
  subscribeTime?: (listener: (time: number) => void) => () => void;
  onSeek: (time: number) => void;
  onUpdateLoop: (nextLoop: LoopRegion) => void;
}

const MAX_ZOOM = 16;
const RULER_HEIGHT = 26;
const MIN_LOOP_GAP = 0.25;

function findChordIndexAtTime(chords: ChordSegment[], t: number): number {
  let lo = 0;
  let hi = chords.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const seg = chords[mid];
    if (t < seg.start) {
      hi = mid - 1;
    } else if (t >= seg.end) {
      lo = mid + 1;
    } else {
      return mid;
    }
  }
  return -1;
}

function findBeatInBarAtTime(beats: BeatEvent[], t: number): number {
  if (beats.length === 0) return 1;
  const target = t + 0.04;
  let lo = 0;
  let hi = beats.length - 1;
  let bestIdx = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (beats[mid].time <= target) {
      bestIdx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return beats[bestIdx]?.beatInBar ?? 1;
}

function zoomToSlider(zoom: number): number {
  return clamp((Math.log(clamp(zoom, 1, MAX_ZOOM)) / Math.log(MAX_ZOOM)) * 100, 0, 100);
}

function sliderToZoom(val: number): number {
  return Math.pow(MAX_ZOOM, clamp(val, 0, 100) / 100);
}

const ChordLaneBlocks = memo(function ChordLaneBlocks({
  chords,
  safeDur,
  zoom,
  chordDisplay,
  activeChordId,
  onSelectChord,
}: {
  chords: ChordSegment[];
  safeDur: number;
  zoom: number;
  chordDisplay: ChordDisplayMode;
  activeChordId: string | null;
  onSelectChord: (seg: ChordSegment, label: string) => void;
}) {
  return (
    <>
      {chords.map((seg) => {
        const spanFrac = (seg.end - seg.start) / safeDur;
        if (spanFrac * zoom < 0.002) return null;

        const leftPct = (seg.start / safeDur) * 100;
        const widthPct = spanFrac * 100;
        const isPlayingHere = seg.id === activeChordId;
        const label = formatChordDisplay(seg, chordDisplay);
        const altDsp = seg.dspCandidate
          ? chordDisplay === 'simple'
            ? seg.dspCandidate.simpleLabel
            : seg.dspCandidate.label
          : '';

        return (
          <button
            key={seg.id}
            type="button"
            onClick={() => onSelectChord(seg, label)}
            style={{
              left: `calc(${leftPct}% + 2px)`,
              width: `calc(${widthPct}% - 4px)`,
            }}
            title={
              !seg.agree && seg.dspCandidate
                ? `${label} (DSP suggests ${altDsp}) — click to inspect`
                : `${label} (${formatTime(seg.start)}) — click to inspect/edit`
            }
            className={`absolute top-1 bottom-1 px-1.5 rounded-md border flex items-center justify-between text-[11px] font-mono font-semibold overflow-hidden cursor-pointer ${
              isPlayingHere
                ? 'bg-violet-500/20 border-violet-400 text-[var(--text-primary)]'
                : !seg.agree
                  ? 'bg-amber-500/[0.07] border-dashed border-amber-400/70 text-[var(--text-primary)] hover:border-amber-300'
                  : 'bg-[var(--bg-card)] border-[var(--border-subtle)] text-[var(--text-primary)] hover:border-violet-400/60'
            }`}
          >
            <span className="truncate">{label}</span>
            {!seg.agree && (
              <span className="ml-1 shrink-0 px-1 rounded text-[9px] font-bold bg-amber-500/20 text-amber-300">
                ~
              </span>
            )}
          </button>
        );
      })}
    </>
  );
});

export const WaveformCanvas = memo(function WaveformCanvas({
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
  analysis = null,
  isAnalysisOpen = false,
  midiTabAvailable = false,
  isMidiTabOpen = false,
  chordDisplay = 'extended',
  showBeatGrid = true,
  showChordLane = true,
  disabled = false,
  onToggleEq,
  onToggleStems,
  onToggleAnalysis,
  onToggleMidiTab,
  onChangeWaveformSource,
  onChangeChordDisplay,
  onToggleBeatGrid,
  onToggleChordLane,
  onUpdateChordSegment,
  onFillKeyBpmToMemo,
  onCopyChordsToLabels,
  subscribeTime,
  onSeek,
  onUpdateLoop,
}: WaveformCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const chordLaneTrackRef = useRef<HTMLDivElement | null>(null);
  const chordPlayheadRef = useRef<HTMLDivElement | null>(null);
  const dragModeRef = useRef<'a' | 'b' | 'scrub' | null>(null);
  const liveTimeRef = useRef<number>(currentTime);
  liveTimeRef.current = currentTime;

  const sizeRef = useRef<{ width: number; height: number; dpr: number }>({
    width: 0,
    height: 0,
    dpr: 1,
  });
  const themeRef = useRef({
    bgApp: '#0b0f17',
    bgCard: '#131a26',
    borderSubtle: '#243044',
    textPrimary: '#f1f5f9',
    textMuted: '#94a3b8',
    accentPrimary: '#38bdf8',
    accentLoop: '#f59e0b',
    accentPin: '#34d399',
  });
  const barsCacheRef = useRef<{
    peaks: number[];
    safeDur: number;
    start: number;
    end: number;
    width: number;
    bars: TimelineBar[];
    barWidthPx: number;
  } | null>(null);

  const [zoom, setZoom] = useState<number>(1);
  const [viewStart, setViewStart] = useState<number>(0);
  const [followPlayhead, setFollowPlayhead] = useState<boolean>(true);
  const [tooltip, setTooltip] = useState<{ x: number; text: string } | null>(null);
  const [inspectingChordId, setInspectingChordId] = useState<string | null>(null);
  const [customChordInput, setCustomChordInput] = useState<string>('');

  const reviewCount = useMemo(
    () => (analysis ? analysis.chords.filter((c) => !c.agree).length : 0),
    [analysis],
  );

  const activeChordId = useMemo(() => {
    if (!analysis) return null;
    const idx = findChordIndexAtTime(analysis.chords, currentTime);
    return idx >= 0 ? analysis.chords[idx].id : null;
  }, [analysis, currentTime]);

  const handleSelectChord = useCallback(
    (seg: ChordSegment, label: string) => {
      onSeek(seg.start);
      setInspectingChordId(seg.id);
      setCustomChordInput(label);
    },
    [onSeek],
  );

  // Cache CSS theme variables once on mount (never read getComputedStyle in 60fps draw loop)
  useEffect(() => {
    const styles = getComputedStyle(document.documentElement);
    const readVar = (name: string, fallback: string) =>
      styles.getPropertyValue(name).trim() || fallback;
    themeRef.current = {
      bgApp: readVar('--bg-app', '#0b0f17'),
      bgCard: readVar('--bg-card', '#131a26'),
      borderSubtle: readVar('--border-subtle', '#243044'),
      textPrimary: readVar('--text-primary', '#f1f5f9'),
      textMuted: readVar('--text-muted', '#94a3b8'),
      accentPrimary: readVar('--accent-primary', '#38bdf8'),
      accentLoop: readVar('--accent-loop', '#f59e0b'),
      accentPin: readVar('--accent-pin', '#34d399'),
    };
  }, []);

  const inspectingChord = useMemo(
    () =>
      analysis?.chords.find((c) => c.id === inspectingChordId) ?? null,
    [analysis, inspectingChordId],
  );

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

    let { width: w, height: h, dpr } = sizeRef.current;
    if (w === 0 || h === 0) {
      const rect = canvas.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      w = rect.width;
      h = rect.height;
      dpr = window.devicePixelRatio || 1;
      sizeRef.current = { width: w, height: h, dpr };
    }

    const targetWidth = Math.round(w * dpr);
    const targetHeight = Math.round(h * dpr);
    if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
      canvas.width = targetWidth;
      canvas.height = targetHeight;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const {
      bgApp,
      bgCard,
      borderSubtle,
      textPrimary,
      textMuted,
      accentPrimary,
      accentLoop,
      accentPin,
    } = themeRef.current;

    const activeTime = liveTimeRef.current;
    const safeDur = Math.max(duration, 0.1);
    const winDur = safeDur / zoom;
    const maxStart = Math.max(0, safeDur - winDur);
    const start =
      zoom <= 1.001
        ? 0
        : followPlayhead && duration > 0
          ? clamp(activeTime - winDur / 2, 0, maxStart)
          : clamp(viewStart, 0, maxStart);
    const end = start + winDur;

    // Synchronize Attached Chord Lane & its playhead at 60fps via GPU transform
    if (chordLaneTrackRef.current) {
      chordLaneTrackRef.current.style.transform = `translate3d(${-(start / safeDur) * 100}%, 0, 0)`;
    }
    if (chordPlayheadRef.current) {
      if (duration > 0 && activeTime >= start && activeTime <= end) {
        const px = ((activeTime - start) / winDur) * w;
        chordPlayheadRef.current.style.opacity = '1';
        chordPlayheadRef.current.style.transform = `translate3d(${px}px, 0, 0)`;
      } else {
        chordPlayheadRef.current.style.opacity = '0';
      }
    }

    const waveTop = RULER_HEIGHT + 6;
    const waveH = h - waveTop - 10;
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

    // Adaptive ruler ticks or bar numbers
    const hasDownbeats = Boolean(analysis && showBeatGrid && analysis.beats.length > 0);
    if (!hasDownbeats) {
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
    }

    // Beat & Downbeat Grid Lines
    if (analysis && showBeatGrid && analysis.beats.length > 0) {
      let lastBarLabelX = -100;
      ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
      for (const beat of analysis.beats) {
        if (beat.time < start || beat.time > end) continue;
        const x = timeToX(beat.time);
        ctx.save();
        ctx.strokeStyle = beat.isDownbeat ? accentLoop : textMuted;
        ctx.globalAlpha = beat.isDownbeat ? 0.36 : 0.12;
        ctx.lineWidth = beat.isDownbeat ? 1.25 : 1;
        ctx.beginPath();
        ctx.moveTo(x, RULER_HEIGHT);
        ctx.lineTo(x, h);
        ctx.stroke();
        ctx.restore();

        if (beat.isDownbeat && x > lastBarLabelX + 34 && x < w - 26) {
          ctx.fillStyle = textMuted;
          ctx.fillText(`B${beat.barNumber}`, x + 3, 16);
          lastBarLabelX = x;
        }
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

    // Timeline-Anchored Waveform Bars (zero shimmer + cached when window unchanged)
    const sourcePeaks = peaks.length > 0 ? peaks : [0.2];
    const cache = barsCacheRef.current;
    let bars: TimelineBar[];
    let barWidthPx: number;
    if (
      cache &&
      cache.peaks === sourcePeaks &&
      cache.safeDur === safeDur &&
      Math.abs(cache.start - start) < 1e-4 &&
      Math.abs(cache.end - end) < 1e-4 &&
      cache.width === w
    ) {
      bars = cache.bars;
      barWidthPx = cache.barWidthPx;
    } else {
      const computed = computeTimelineBars(sourcePeaks, safeDur, start, end, w, 4);
      bars = computed.bars;
      barWidthPx = computed.barWidthPx;
      barsCacheRef.current = {
        peaks: sourcePeaks,
        safeDur,
        start,
        end,
        width: w,
        bars,
        barWidthPx,
      };
    }

    const centerY = waveTop + waveH / 2;
    const playedBarColor =
      waveformSource === 'guitar' && stemsAvailable ? accentLoop : accentPrimary;

    for (const bar of bars) {
      const x = timeToX(bar.time) - barWidthPx / 2;
      if (x + barWidthPx < 0 || x > w) continue;
      const barH = Math.max(4, bar.amp * waveH * 0.9);
      const isPlayed = bar.time <= activeTime && duration > 0;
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
    if (duration > 0 && activeTime >= start && activeTime <= end) {
      const px = timeToX(activeTime);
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
    zoom,
    viewStart,
    followPlayhead,
    loop,
    labels,
    stemsAvailable,
    analysis,
    showBeatGrid,
    waveformSource,
    stemScope,
    stemRangeStart,
    stemRangeEnd,
  ]);

  const drawRef = useRef(draw);
  drawRef.current = draw;

  useEffect(() => {
    draw();
  }, [draw, currentTime]);

  useEffect(() => {
    if (!subscribeTime) return;
    return subscribeTime((time) => {
      liveTimeRef.current = time;
      drawRef.current();
    });
  }, [subscribeTime]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const syncSize = (width: number, height: number) => {
      sizeRef.current = { width, height, dpr: window.devicePixelRatio || 1 };
      drawRef.current();
    };
    const rect = canvas.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      syncSize(rect.width, rect.height);
    }
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const { width, height } = entry.contentRect;
      if (width > 0 && height > 0) {
        syncSize(width, height);
      }
    });
    ro.observe(canvas);
    return () => ro.disconnect();
  }, []);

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
          {/* Chords & Beats Toggle */}
          {onToggleAnalysis && (
            <button
              type="button"
              onClick={onToggleAnalysis}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border transition cursor-pointer ${
                isAnalysisOpen
                  ? 'bg-violet-400 text-slate-950 border-transparent font-semibold'
                  : 'bg-[var(--bg-app)] text-[var(--text-primary)] border-[var(--border-subtle)] hover:border-slate-500'
              }`}
              title="Toggle Auto Chords, BPM & Beat Grid"
            >
              <Music2 className="w-3.5 h-3.5" />
              <span>Chords &amp; Beats</span>
              {analysis && (
                <span
                  className={`w-2 h-2 rounded-full ${
                    isAnalysisOpen ? 'bg-slate-950' : 'bg-[var(--accent-pin)]'
                  }`}
                />
              )}
            </button>
          )}

          {onToggleMidiTab && (
            <button
              type="button"
              onClick={onToggleMidiTab}
              aria-expanded={isMidiTabOpen}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border transition cursor-pointer ${
                isMidiTabOpen
                  ? 'bg-emerald-400 text-slate-950 border-transparent font-semibold'
                  : 'bg-[var(--bg-app)] text-[var(--text-primary)] border-[var(--border-subtle)] hover:border-emerald-500'
              }`}
            >
              <Music className="w-3.5 h-3.5" />
              <span>MIDI &amp; Tab</span>
              {midiTabAvailable && (
                <span
                  role="img"
                  aria-label="Saved transcription"
                  className={`w-2 h-2 rounded-full ${isMidiTabOpen ? 'bg-emerald-900' : 'bg-emerald-400'}`}
                />
              )}
            </button>
          )}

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

      {/* Live Chord & Tempo HUD (when beat/chord analysis exists) */}
      {analysis && (
        <div className="bg-[var(--bg-app)] border border-[var(--border-subtle)] rounded-xl px-3 py-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2.5">
            {(() => {
              const curIdx = findChordIndexAtTime(analysis.chords, currentTime);
              const curSeg =
                curIdx >= 0
                  ? analysis.chords[curIdx]
                  : analysis.chords[0] ?? null;
              const nextSeg =
                curIdx >= 0 && curIdx + 1 < analysis.chords.length
                  ? analysis.chords[curIdx + 1]
                  : null;
              const nowText = curSeg ? formatChordDisplay(curSeg, chordDisplay) : '—';
              const nextText = nextSeg ? formatChordDisplay(nextSeg, chordDisplay) : 'End';

              const activeBeatInBar = findBeatInBarAtTime(analysis.beats, currentTime);
              const beatsCount = analysis.timeSignature.startsWith('3/') ? 3 : 4;

              return (
                <>
                  <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-lg bg-violet-500/15 border border-violet-400/45">
                    <span className="text-[10px] uppercase tracking-wider text-violet-300">
                      Now
                    </span>
                    <span className="font-mono text-sm font-bold text-[var(--text-primary)] min-w-[44px]">
                      {nowText}
                    </span>
                  </div>

                  {analysis.beats.length > 0 && (
                    <div
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-[var(--bg-card)] border border-[var(--border-subtle)]"
                      title="Beat pulse synced to detected beat grid"
                    >
                      {Array.from({ length: beatsCount }, (_, idx) => {
                        const beatNum = idx + 1;
                        const isActive = beatNum === activeBeatInBar && duration > 0;
                        return (
                          <span
                            key={beatNum}
                            className={`rounded-full transition-transform ${
                              beatNum === 1 ? 'w-2.5 h-2.5' : 'w-2 h-2'
                            } ${
                              isActive
                                ? beatNum === 1
                                  ? 'bg-[var(--accent-loop)] scale-115'
                                  : 'bg-[var(--accent-primary)] scale-110'
                                : 'bg-slate-700'
                            }`}
                          />
                        );
                      })}
                    </div>
                  )}

                  <span className="text-xs text-[var(--text-muted)] font-mono">
                    Next:{' '}
                    <strong className="text-[var(--text-primary)]">{nextText}</strong>
                  </span>

                  <span className="px-2 py-0.5 rounded bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[11px] font-mono text-violet-200">
                    {analysis.bpm} BPM · {analysis.timeSignature}
                  </span>

                  <span className="px-2 py-0.5 rounded bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[11px] font-mono text-sky-300">
                    Key: {analysis.key} {analysis.keyMode}
                  </span>

                  {analysis.mode === 'hybrid' && (
                    <span
                      className={`px-2 py-0.5 rounded bg-[var(--bg-card)] border text-[11px] font-mono ${
                        reviewCount > 0
                          ? 'border-amber-500/40 text-amber-300'
                          : 'border-emerald-500/40 text-emerald-300'
                      }`}
                      title="Agreement between Neural BTC and Local DSP CQT Chroma"
                    >
                      {reviewCount > 0
                        ? `Cross-Check: ${analysis.agreementPct}% (${reviewCount} review)`
                        : 'Cross-Check: 100%'}
                    </span>
                  )}
                </>
              );
            })()}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {onChangeChordDisplay && (
              <div className="inline-flex rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)] p-0.5">
                {(['simple', 'extended'] as const).map((dm) => (
                  <button
                    key={dm}
                    type="button"
                    onClick={() => onChangeChordDisplay(dm)}
                    className={`px-2 py-0.5 rounded-md text-[11px] font-medium transition cursor-pointer ${
                      chordDisplay === dm
                        ? 'bg-violet-400 text-slate-950 font-semibold'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {dm === 'simple' ? 'Simple' : 'Extended'}
                  </button>
                ))}
              </div>
            )}

            {onToggleBeatGrid && (
              <button
                type="button"
                onClick={onToggleBeatGrid}
                className={`px-2 py-1 rounded-lg text-[11px] font-medium border transition cursor-pointer ${
                  showBeatGrid
                    ? 'bg-[var(--bg-elevated)] border-[var(--accent-primary)]/60 text-[var(--accent-primary)]'
                    : 'bg-[var(--bg-card)] border-[var(--border-subtle)] text-[var(--text-muted)]'
                }`}
              >
                Grid {showBeatGrid ? 'ON' : 'OFF'}
              </button>
            )}

            {onToggleChordLane && (
              <button
                type="button"
                onClick={onToggleChordLane}
                className={`px-2 py-1 rounded-lg text-[11px] font-medium border transition cursor-pointer ${
                  showChordLane
                    ? 'bg-[var(--bg-elevated)] border-violet-400/60 text-violet-200'
                    : 'bg-[var(--bg-card)] border-[var(--border-subtle)] text-[var(--text-muted)]'
                }`}
              >
                Chords {showChordLane ? 'ON' : 'OFF'}
              </button>
            )}

            {onFillKeyBpmToMemo && (
              <button
                type="button"
                onClick={onFillKeyBpmToMemo}
                className="px-2 py-1 rounded-lg text-[11px] font-medium bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--text-primary)] hover:border-sky-400/60 transition cursor-pointer"
                title="Write detected Key, Mode & BPM into Global Song Memo"
              >
                ↗ Fill Memo
              </button>
            )}

            {onCopyChordsToLabels && (
              <button
                type="button"
                onClick={onCopyChordsToLabels}
                className="px-2 py-1 rounded-lg text-[11px] font-medium bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--text-primary)] hover:border-emerald-400/60 transition cursor-pointer"
                title="Copy chord transitions into editable Timestamp Labels"
              >
                ↘ Copy Labels
              </button>
            )}
          </div>
        </div>
      )}

      {/* Canvas & Attached Chord Lane Container */}
      <div className="relative rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)]">
        <canvas
          ref={canvasRef}
          onPointerDown={(e) => {
            setInspectingChordId(null);
            handlePointerDown(e);
          }}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onPointerLeave={() => setTooltip(null)}
          className={`w-full h-40 sm:h-44 block touch-none rounded-t-lg ${
            analysis && showChordLane ? '' : 'rounded-b-lg'
          } ${disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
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

        {/* Attached Chord Lane synced at 60fps via GPU translate3d */}
        {analysis && showChordLane && (
          <div className="relative h-11 border-t border-[var(--border-subtle)] bg-[#0e1420] rounded-b-lg overflow-hidden">
            <div
              ref={chordLaneTrackRef}
              className="relative h-full will-change-transform"
              style={{
                width: `${zoom * 100}%`,
                transform: `translate3d(${-(windowRange.start / windowRange.safeDur) * 100}%, 0, 0)`,
              }}
            >
              <ChordLaneBlocks
                chords={analysis.chords}
                safeDur={windowRange.safeDur}
                zoom={zoom}
                chordDisplay={chordDisplay}
                activeChordId={activeChordId}
                onSelectChord={handleSelectChord}
              />
            </div>
            <div
              ref={chordPlayheadRef}
              className="pointer-events-none absolute top-0 bottom-0 left-0 w-0.5 bg-slate-100/80 will-change-transform"
              style={{ opacity: 0 }}
            />
          </div>
        )}

        {/* Inline Chord Cross-Check Inspector Popover */}
        {inspectingChord && onUpdateChordSegment && (
          <div className="absolute left-1/2 bottom-12 -translate-x-1/2 w-[min(360px,calc(100%-16px))] bg-[var(--bg-elevated)] border border-violet-400/55 rounded-xl p-3 shadow-2xl z-30 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[var(--text-primary)]">
                Bar {inspectingChord.barNumber} · Beat {inspectingChord.beatInBar} (
                {formatTime(inspectingChord.start)})
              </span>
              <button
                type="button"
                onClick={() => setInspectingChordId(null)}
                className="p-0.5 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                aria-label="Close chord inspector"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            {inspectingChord.aiCandidate && (
              <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[var(--bg-app)] border border-[var(--border-subtle)]">
                <div>
                  <div className="text-[10px] text-[var(--text-muted)]">
                    AI Neural (BTC-ISMIR19)
                  </div>
                  <div className="font-mono text-xs font-bold text-[var(--text-primary)]">
                    {chordDisplay === 'simple'
                      ? inspectingChord.aiCandidate.simpleLabel
                      : inspectingChord.aiCandidate.label}{' '}
                    <span className="font-normal text-[var(--text-muted)]">
                      ({Math.round(inspectingChord.aiCandidate.confidence * 100)}%)
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onUpdateChordSegment(
                      inspectingChord.id,
                      inspectingChord.aiCandidate!.label,
                    );
                    setInspectingChordId(null);
                  }}
                  className="px-2 py-0.5 rounded text-[11px] font-semibold bg-violet-400 text-slate-950 hover:bg-violet-300 cursor-pointer"
                >
                  Use
                </button>
              </div>
            )}

            {inspectingChord.dspCandidate && (
              <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[var(--bg-app)] border border-[var(--border-subtle)]">
                <div>
                  <div className="text-[10px] text-[var(--text-muted)]">
                    DSP Cross-Check (CQT Chroma)
                  </div>
                  <div className="font-mono text-xs font-bold text-[var(--text-primary)]">
                    {chordDisplay === 'simple'
                      ? inspectingChord.dspCandidate.simpleLabel
                      : inspectingChord.dspCandidate.label}{' '}
                    <span className="font-normal text-[var(--text-muted)]">
                      ({Math.round(inspectingChord.dspCandidate.confidence * 100)}%)
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onUpdateChordSegment(
                      inspectingChord.id,
                      inspectingChord.dspCandidate!.label,
                    );
                    setInspectingChordId(null);
                  }}
                  className="px-2 py-0.5 rounded text-[11px] font-semibold bg-[var(--accent-loop)] text-slate-950 hover:opacity-90 cursor-pointer"
                >
                  Use
                </button>
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                const cleaned = customChordInput.trim();
                if (!cleaned) return;
                onUpdateChordSegment(inspectingChord.id, cleaned);
                setInspectingChordId(null);
              }}
              className="flex items-center gap-1.5"
            >
              <input
                type="text"
                value={customChordInput}
                onChange={(e) => setCustomChordInput(e.target.value)}
                placeholder="Custom chord (e.g. F/A)"
                className="flex-1 px-2 py-1 rounded-md bg-[var(--bg-app)] border border-[var(--border-subtle)] focus:border-[var(--accent-primary)] focus:outline-none font-mono text-xs text-[var(--text-primary)]"
              />
              <button
                type="submit"
                className="px-2.5 py-1 rounded-md text-xs font-semibold bg-[var(--accent-primary)] text-slate-950 hover:opacity-90 cursor-pointer"
              >
                Apply
              </button>
            </form>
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
});
