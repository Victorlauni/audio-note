import { memo, useCallback, useEffect, useRef } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Cpu,
  Download,
  HardDrive,
  Loader2,
  Scissors,
  Sparkles,
  Trash2,
  Waves,
  X,
} from 'lucide-react';
import { STEM_MODEL_SPECS, type CachedModelInfo } from '../storage/opfsModelCache';
import type { WebGpuSupportInfo } from '../audio/stemsRunner';
import type { LoopRegion } from '../types/project';
import {
  STEM_DESCRIPTORS,
  STEM_DISPLAY_ORDER,
  STEM_MIX_PRESETS,
  createDefaultGuitarSplitState,
  createMixPresetState,
  formatPanAngle,
  getEffectiveGuitarSubGains,
  getEffectiveStemGains,
  getGuitarSplitLabels,
  type ComputedGuitarSplit,
  type GuitarPanAnalysis,
  type GuitarSplitMode,
  type GuitarSplitParams,
  type GuitarSplitState,
  type GuitarSubStemId,
  type StemId,
  type StemMixPresetId,
  type StemMixerState,
  type StemModelPrecision,
  type StemScope,
  type StemSeparationProgress,
  type StoredProjectStems,
} from '../types/stems';
import { clamp, formatBytes, formatTime } from '../utils/time';

interface StemsPanelProps {
  stems: StoredProjectStems | null;
  mixer: StemMixerState;
  precision: StemModelPrecision;
  cachedModels: Record<StemModelPrecision, CachedModelInfo>;
  webGpuSupport: WebGpuSupportInfo;
  progress: StemSeparationProgress | null;
  errorMessage: string | null;
  duration: number;
  currentTime: number;
  loop: LoopRegion;
  isWasmAudioReady: boolean;
  guitarPanAnalysis: GuitarPanAnalysis | null;
  guitarSubStems: ComputedGuitarSplit | null;
  isSplittingGuitar: boolean;
  onChangePrecision: (precision: StemModelPrecision) => void;
  onSeparate: (scope: StemScope) => void;
  onCancel: () => void;
  onChangeMixer: (nextMixer: StemMixerState) => void;
  onExportStem: (stemId: StemId) => void;
  onExportGuitarSubStem: (subId: GuitarSubStemId) => void;
  onRemoveStems: () => void;
  onClearOpfsModel: () => void;
}

function estimateChunks(seconds: number): number {
  if (seconds <= 4) return 1;
  return 1 + Math.ceil((seconds - 4) / 2);
}

function getProgressMeta(progress: StemSeparationProgress, isUpgrade: boolean) {
  const pct = Math.round(clamp(progress.progress, 0, 1) * 100);
  const phaseLabel =
    progress.phase === 'downloading'
      ? 'Downloading ONNX Model'
      : progress.phase === 'initializing'
        ? 'Preparing Runtime'
        : progress.phase === 'separating'
          ? isUpgrade
            ? 'Upgrading to Full Song (Loop Stems Active)'
            : 'Running 6-Stem Separation'
          : 'Finalizing Mix & Guitar Waveform';
  const counterText =
    progress.phase === 'downloading' &&
    progress.downloadedBytes !== undefined &&
    progress.totalBytes
      ? `${formatBytes(progress.downloadedBytes)} / ${formatBytes(progress.totalBytes)} (${pct}%)`
      : progress.currentChunk && progress.totalChunks
        ? `Chunk ${progress.currentChunk} / ${progress.totalChunks} (${pct}%)`
        : `${pct}%`;
  return { pct, phaseLabel, counterText };
}

function SeparationProgressBanner({
  progress,
  isUpgrade,
  onCancel,
}: {
  progress: StemSeparationProgress;
  isUpgrade: boolean;
  onCancel: () => void;
}) {
  const { pct, phaseLabel, counterText } = getProgressMeta(progress, isUpgrade);

  return (
    <div
      className={
        isUpgrade
          ? 'bg-[var(--bg-card)] border border-[var(--accent-primary)]/40 rounded-lg p-3 space-y-2'
          : 'bg-[var(--bg-app)] border border-[var(--border-subtle)] rounded-xl p-4 space-y-3'
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Loader2 className="w-4 h-4 text-[var(--accent-primary)] animate-spin" />
          <span className="text-xs sm:text-sm font-semibold text-[var(--text-primary)]">
            {phaseLabel}
          </span>
          <span className="px-2 py-0.5 rounded text-[11px] font-mono bg-[var(--bg-app)] border border-[var(--border-subtle)] text-[var(--text-muted)]">
            {progress.precision.toUpperCase()} · {progress.backend.toUpperCase()}
          </span>
        </div>
        <button
          type="button"
          onClick={onCancel}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-[var(--bg-app)] border border-rose-500/40 text-rose-300 hover:bg-rose-500/15 transition cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
          <span>Cancel</span>
        </button>
      </div>

      <div className="w-full h-2 rounded-full bg-[var(--bg-app)] border border-[var(--border-subtle)] overflow-hidden">
        <div
          className="h-full bg-[var(--accent-primary)] transition-[width] duration-150"
          style={{ width: `${Math.max(4, pct)}%` }}
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-muted)] font-mono">
        <span>{progress.message}</span>
        <span>{counterText}</span>
      </div>
    </div>
  );
}

const SparklineBars = memo(function SparklineBars({
  bars,
  color,
  isAudible,
}: {
  bars: number[];
  color: string;
  isAudible: boolean;
}) {
  return (
    <svg
      viewBox="0 0 128 24"
      preserveAspectRatio="none"
      className="w-full h-5"
      aria-hidden="true"
    >
      {bars.map((val, idx) => {
        const barH = Math.max(2, val * 20);
        const x = idx * 2;
        return (
          <rect
            key={idx}
            x={x}
            y={(24 - barH) / 2}
            width={1.4}
            height={barH}
            rx={0.5}
            fill={isAudible ? color : '#475569'}
            fillOpacity={isAudible ? 0.85 : 0.4}
          />
        );
      })}
    </svg>
  );
});

function computePreviewMaskWeightForBin(
  binIdx: number,
  totalBins: number,
  params: GuitarSplitParams,
): number {
  const pan = (binIdx / Math.max(1, totalBins - 1)) * 2 - 1;
  if (params.mode === 'center-wide') {
    const sigma = 0.72 - (clamp(params.centerTightness, 0, 100) / 100) * 0.52;
    const w = Math.exp(-(pan * pan) / (2 * sigma * sigma));
    return clamp(w, 0.02, 0.98);
  }
  if (params.mode === 'left-right') {
    const cross = clamp(params.lrCrossover, -40, 40) / 100;
    const k = 4 + (clamp(params.lrSharpness, 10, 100) / 100) * 18;
    const w = 1 / (1 + Math.exp(k * (pan - cross)));
    return clamp(w, 0.02, 0.98);
  }
  const target = clamp(params.targetPan, -100, 100) / 100;
  const width = 0.14 + (clamp(params.focusWidth, 15, 80) / 100) * 0.58;
  const w = Math.exp(-Math.pow(pan - target, 2) / (2 * width * width));
  return clamp(w, 0.02, 0.98);
}

const GuitarPanMapCanvas = memo(function GuitarPanMapCanvas({
  analysis,
  guitarSplit,
  onSelectCustomPan,
}: {
  analysis: GuitarPanAnalysis | null;
  guitarSplit: GuitarSplitState;
  onSelectCustomPan: (targetPan: number) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const draggingRef = useRef(false);

  const updateFromPointer = useCallback(
    (clientX: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0) return;
      const frac = clamp((clientX - rect.left) / rect.width, 0, 1);
      onSelectCustomPan(Math.round((frac * 2 - 1) * 100));
    },
    [onSelectCustomPan],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
    ctx.lineWidth = 1;
    for (const frac of [0.25, 0.5, 0.75]) {
      const x = Math.round(w * frac) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, 6);
      ctx.lineTo(x, h - 6);
      ctx.stroke();
    }

    const numBins = analysis?.bins.length || 31;
    const bins =
      analysis?.bins ??
      Array.from({ length: numBins }, (_, i) => {
        const d = (i - (numBins - 1) / 2) / 6;
        return Math.exp(-(d * d) * 0.5) * 0.35 + 0.08;
      });
    const highBins = analysis?.highBins ?? bins;
    const binW = w / numBins;
    const maxBarH = h - 22;

    for (let i = 0; i < numBins; i++) {
      const x = i * binW + 2;
      const bw = Math.max(4, binW - 4);
      const baseVal = clamp(bins[i] ?? 0, 0.02, 1);
      const highVal = clamp(highBins[i] ?? 0, 0.01, 1);

      const weightA = guitarSplit.enabled
        ? computePreviewMaskWeightForBin(i, numBins, guitarSplit)
        : 0.5;
      let regShift = 0;
      if (guitarSplit.mode === 'center-wide' && guitarSplit.leadRegisterBias > 0) {
        regShift =
          (highVal - baseVal * 0.45) * (guitarSplit.leadRegisterBias / 100) * 0.25;
      } else if (
        guitarSplit.mode === 'custom-pan' &&
        guitarSplit.customRegisterBias !== 0
      ) {
        regShift = (highVal - 0.3) * (guitarSplit.customRegisterBias / 100) * 0.22;
      }
      const finalA = clamp(weightA + regShift, 0.02, 0.98);

      const totalH = baseVal * maxBarH;
      const topY = h - 8 - totalH;

      if (guitarSplit.enabled) {
        ctx.fillStyle = `rgba(251, 191, 36, ${(0.04 + finalA * 0.16).toFixed(3)})`;
        ctx.fillRect(i * binW, 8, binW, h - 16);
      }

      const hA = totalH * (guitarSplit.enabled ? finalA : 1);
      const hB = totalH - hA;

      if (guitarSplit.enabled && hB > 0.5) {
        ctx.fillStyle = guitarSplit.subB.muted
          ? 'rgba(100, 116, 139, 0.35)'
          : 'rgba(56, 189, 248, 0.78)';
        ctx.fillRect(x, h - 8 - hB, bw, hB);
      }
      if (hA > 0.5) {
        ctx.fillStyle =
          guitarSplit.subA.muted && guitarSplit.enabled
            ? 'rgba(100, 116, 139, 0.35)'
            : 'rgba(251, 191, 36, 0.90)';
        ctx.fillRect(x, topY, bw, hA);
      }
    }

    ctx.beginPath();
    for (let i = 0; i < numBins; i++) {
      const cx = (i + 0.5) * binW;
      const cy =
        h - 10 - computePreviewMaskWeightForBin(i, numBins, guitarSplit) * (h - 24);
      if (i === 0) ctx.moveTo(cx, cy);
      else ctx.lineTo(cx, cy);
    }
    ctx.strokeStyle = guitarSplit.enabled ? '#fde68a' : 'rgba(148,163,184,0.35)';
    ctx.lineWidth = 2;
    ctx.stroke();

    if (guitarSplit.mode === 'custom-pan') {
      const tx = ((guitarSplit.targetPan / 100 + 1) * 0.5) * w;
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(tx, 4);
      ctx.lineTo(tx, h - 4);
      ctx.stroke();
      ctx.setLineDash([]);
    } else if (guitarSplit.mode === 'left-right') {
      const cx = ((guitarSplit.lrCrossover / 100 + 1) * 0.5) * w;
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(cx, 4);
      ctx.lineTo(cx, h - 4);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    ctx.font = '600 10px Inter, ui-sans-serif, system-ui, sans-serif';
    ctx.fillStyle = '#fbbf24';
    ctx.fillText('Sub-A', 8, 15);
    ctx.fillStyle = '#38bdf8';
    ctx.fillText('Sub-B', 50, 15);
  }, [analysis, guitarSplit]);

  return (
    <canvas
      ref={canvasRef}
      width={480}
      height={112}
      onPointerDown={(e) => {
        draggingRef.current = true;
        e.currentTarget.setPointerCapture(e.pointerId);
        updateFromPointer(e.clientX);
      }}
      onPointerMove={(e) => {
        if (draggingRef.current) {
          updateFromPointer(e.clientX);
        }
      }}
      onPointerUp={() => {
        draggingRef.current = false;
      }}
      onPointerCancel={() => {
        draggingRef.current = false;
      }}
      className="w-full h-[112px] block rounded-md bg-[#080c13] border border-slate-800 cursor-ew-resize touch-none"
      aria-label="Stereo Pan Energy Map — click or drag to focus a stereo pan position"
    />
  );
});

export const StemsPanel = memo(function StemsPanel({
  stems,
  mixer,
  precision,
  cachedModels,
  webGpuSupport,
  progress,
  errorMessage,
  duration,
  currentTime,
  loop,
  isWasmAudioReady,
  guitarPanAnalysis,
  guitarSubStems,
  isSplittingGuitar,
  onChangePrecision,
  onSeparate,
  onCancel,
  onChangeMixer,
  onExportStem,
  onExportGuitarSubStem,
  onRemoveStems,
  onClearOpfsModel,
}: StemsPanelProps) {
  const hasValidLoop = loop.a !== null && loop.b !== null && loop.b - loop.a >= 0.25;
  const loopDuration = hasValidLoop && loop.a !== null && loop.b !== null ? loop.b - loop.a : 0;
  const effectiveGains = getEffectiveStemGains(mixer);
  const subGains = getEffectiveGuitarSubGains(mixer);
  const gs = mixer.guitarSplit ?? createDefaultGuitarSplitState();
  const splitLabels = getGuitarSplitLabels(gs.mode, gs.targetPan);
  const anyCached = cachedModels.fp16.cached || cachedModels.fp32.cached;
  const activeSpec = STEM_MODEL_SPECS[precision];
  const activeCached = cachedModels[precision];

  const updateGuitarSplit = useCallback(
    (updater: (prev: GuitarSplitState) => GuitarSplitState, markCustom = true) => {
      const current = mixer.guitarSplit ?? createDefaultGuitarSplitState();
      onChangeMixer({
        ...mixer,
        activePreset: markCustom ? 'custom' : mixer.activePreset,
        guitarSplit: updater(current),
      });
    },
    [mixer, onChangeMixer],
  );

  const handleToggleGuitarSplitDrawer = useCallback(() => {
    updateGuitarSplit(
      (prev) => ({
        ...prev,
        expanded: !prev.expanded,
        enabled: !prev.expanded && !prev.enabled ? true : prev.enabled,
      }),
      false,
    );
  }, [updateGuitarSplit]);

  const handleSelectCustomPanFromMap = useCallback(
    (targetPan: number) => {
      updateGuitarSplit((prev) => ({
        ...prev,
        enabled: true,
        mode: 'custom-pan',
        targetPan: clamp(targetPan, -100, 100),
      }));
    },
    [updateGuitarSplit],
  );

  const handleToggleMute = (id: StemId) => {
    const prev = mixer.channels[id];
    onChangeMixer({
      ...mixer,
      activePreset: 'custom',
      channels: {
        ...mixer.channels,
        [id]: {
          ...prev,
          muted: !prev.muted,
        },
      },
    });
  };

  const handleToggleSolo = (id: StemId) => {
    const prev = mixer.channels[id];
    const nextSolo = !prev.solo;
    onChangeMixer({
      ...mixer,
      activePreset: 'custom',
      channels: {
        ...mixer.channels,
        [id]: {
          ...prev,
          solo: nextSolo,
          // Unmute automatically when explicitly soloing a track
          muted: nextSolo ? false : prev.muted,
        },
      },
    });
  };

  const handleVolumeChange = (id: StemId, volume: number) => {
    const prev = mixer.channels[id];
    onChangeMixer({
      ...mixer,
      activePreset: 'custom',
      channels: {
        ...mixer.channels,
        [id]: {
          ...prev,
          volume: clamp(volume, 0, 1.5),
          muted: volume > 0 ? false : prev.muted,
        },
      },
    });
  };

  const handlePresetClick = (presetId: StemMixPresetId) => {
    onChangeMixer(createMixPresetState(presetId, mixer.guitarSplit));
  };

  const handleFocusSub = (target: 'both' | GuitarSubStemId) => {
    const current = mixer.guitarSplit ?? createDefaultGuitarSplitState();
    onChangeMixer({
      activePreset: 'custom',
      channels: {
        ...mixer.channels,
        guitar: {
          ...mixer.channels.guitar,
          muted: false,
        },
      },
      guitarSplit: {
        ...current,
        enabled: true,
        subA: {
          ...current.subA,
          muted: false,
          solo: target === 'subA',
        },
        subB: {
          ...current.subB,
          muted: false,
          solo: target === 'subB',
        },
      },
    });
  };

  const handleToggleSubMute = (subId: GuitarSubStemId) => {
    updateGuitarSplit((prev) => ({
      ...prev,
      [subId]: {
        ...prev[subId],
        muted: !prev[subId].muted,
      },
    }));
  };

  const handleToggleSubSolo = (subId: GuitarSubStemId) => {
    const current = mixer.guitarSplit ?? createDefaultGuitarSplitState();
    const nextSolo = !current[subId].solo;
    onChangeMixer({
      activePreset: 'custom',
      channels: {
        ...mixer.channels,
        guitar: {
          ...mixer.channels.guitar,
          muted: nextSolo ? false : mixer.channels.guitar.muted,
        },
      },
      guitarSplit: {
        ...current,
        [subId]: {
          ...current[subId],
          solo: nextSolo,
          muted: nextSolo ? false : current[subId].muted,
        },
      },
    });
  };

  const handleSubVolumeChange = (subId: GuitarSubStemId, volume: number) => {
    updateGuitarSplit((prev) => ({
      ...prev,
      [subId]: {
        ...prev[subId],
        volume: clamp(volume, 0, 1.5),
        muted: volume > 0 ? false : prev[subId].muted,
      },
    }));
  };

  // --- STATE 1 & 2: INITIAL SEPARATION (NO CACHED STEMS YET) ---
  if (!stems && progress) {
    return (
      <SeparationProgressBanner
        progress={progress}
        isUpgrade={false}
        onCancel={onCancel}
      />
    );
  }

  // --- STATE 1: SETUP / LAUNCHER ---
  if (!stems) {
    return (
      <div className="bg-[var(--bg-app)] border border-[var(--border-subtle)] rounded-xl p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Sparkles className="w-4 h-4 text-[var(--accent-loop)]" />
            <span className="text-sm font-semibold text-[var(--text-primary)]">
              AI Stem Separation · BS-RoFormer-SW (6-Stem)
            </span>
            <span
              className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[11px] font-medium border ${
                webGpuSupport.supported
                  ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-300'
                  : 'bg-amber-500/10 border-amber-500/35 text-amber-300'
              }`}
              title={webGpuSupport.reason}
            >
              <Cpu className="w-3 h-3" />
              <span>{webGpuSupport.supported ? 'WebGPU Ready' : 'CPU WASM Mode'}</span>
            </span>
            <span
              className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[11px] font-medium border ${
                activeCached.cached
                  ? 'bg-sky-500/10 border-sky-500/35 text-sky-300'
                  : 'bg-[var(--bg-card)] border-[var(--border-subtle)] text-[var(--text-muted)]'
              }`}
            >
              <HardDrive className="w-3 h-3" />
              <span>
                {activeCached.cached
                  ? `Cached (${formatBytes(activeCached.bytes)})`
                  : `Downloads ${activeSpec.approxLabel} once`}
              </span>
            </span>
          </div>

          {anyCached && (
            <button
              type="button"
              onClick={onClearOpfsModel}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs text-[var(--text-muted)] hover:text-rose-300 bg-[var(--bg-card)] border border-[var(--border-subtle)] hover:border-rose-500/40 transition cursor-pointer"
              title="Delete cached ONNX models from browser OPFS"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Clear Model Cache</span>
            </button>
          )}
        </div>

        {/* Model Precision Switch (FP16 vs FP32) */}
        <div className="flex flex-wrap items-center justify-between gap-3 bg-[var(--bg-card)] border border-[var(--border-subtle)] rounded-lg px-3 py-2">
          <div className="space-y-0.5">
            <div className="text-xs font-medium text-[var(--text-primary)]">
              Model Precision
            </div>
            <p className="text-[11px] text-[var(--text-muted)]">
              {precision === 'fp16'
                ? 'FP16 (~336 MB, ~1.2 GB VRAM): Recommended for most GPUs, fast separation.'
                : 'FP32 (~669 MB, ~2.2 GB VRAM): Higher precision for high-VRAM desktop GPUs.'}
            </p>
          </div>
          <div className="inline-flex rounded-lg bg-[var(--bg-app)] border border-[var(--border-subtle)] p-0.5">
            {(['fp16', 'fp32'] as const).map((opt) => {
              const selected = precision === opt;
              const isCached = cachedModels[opt].cached;
              return (
                <button
                  key={opt}
                  type="button"
                  onClick={() => onChangePrecision(opt)}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition cursor-pointer ${
                    selected
                      ? 'bg-[var(--accent-primary)] text-slate-950 font-semibold'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {STEM_MODEL_SPECS[opt].label}
                  {isCached ? ' ✓' : ''}
                </button>
              );
            })}
          </div>
        </div>

        {errorMessage && (
          <div className="px-3 py-2 rounded-lg bg-rose-500/10 border border-rose-500/35 text-xs text-rose-300">
            {errorMessage}
          </div>
        )}

        {!isWasmAudioReady && (
          <div className="px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/35 text-xs text-amber-200">
            This file is running in Native Fallback mode without decoded PCM audio. Load an MP3, WAV, FLAC, M4A, or MP4/AAC track to separate stems.
          </div>
        )}

        {/* Two Action Cards: A-B Loop vs Full Song */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <button
            type="button"
            disabled={!isWasmAudioReady || !hasValidLoop}
            onClick={() => onSeparate('loop')}
            className="text-left p-3.5 rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] hover:border-[var(--accent-loop)]/70 disabled:opacity-50 disabled:cursor-not-allowed transition cursor-pointer space-y-2 group"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="inline-flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
                <Scissors className="w-4 h-4 text-[var(--accent-loop)]" />
                <span>Separate A–B Loop</span>
              </div>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-wide bg-amber-500/15 text-amber-300 border border-amber-500/30">
                Fast
              </span>
            </div>
            <p className="text-xs text-[var(--text-muted)] leading-relaxed">
              {hasValidLoop && loop.a !== null && loop.b !== null
                ? `Separates ${formatTime(loop.a)} → ${formatTime(loop.b)} (${loopDuration.toFixed(1)}s · ${estimateChunks(loopDuration)} chunk${estimateChunks(loopDuration) === 1 ? '' : 's'}) and crossfades seamlessly inside the song.`
                : 'Set an A–B loop region on the waveform first to separate just the riff you are practicing.'}
            </p>
          </button>

          <button
            type="button"
            disabled={!isWasmAudioReady || duration <= 0}
            onClick={() => onSeparate('full')}
            className="text-left p-3.5 rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] hover:border-[var(--accent-primary)]/70 disabled:opacity-50 disabled:cursor-not-allowed transition cursor-pointer space-y-2 group"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="inline-flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
                <Waves className="w-4 h-4 text-[var(--accent-primary)]" />
                <span>Separate Full Song</span>
              </div>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-[var(--bg-app)] text-[var(--text-muted)] border border-[var(--border-subtle)] font-mono">
                {duration > 0 ? `${formatTime(duration)} · ~${estimateChunks(duration)} chunks` : 'Full track'}
              </span>
            </div>
            <p className="text-xs text-[var(--text-muted)] leading-relaxed">
              Separates all 6 stems across the entire track and saves them locally for instant reload.
              {!webGpuSupport.supported ? ' CPU WASM mode can take several minutes on long tracks.' : ''}
            </p>
          </button>
        </div>
      </div>
    );
  }

  // --- STATE 3: 6-TRACK GUITAR-FIRST MIXER ---
  const spanDuration = Math.max(0.01, stems.rangeEnd - stems.rangeStart);
  const playheadFraction =
    currentTime >= stems.rangeStart && currentTime <= stems.rangeEnd
      ? clamp((currentTime - stems.rangeStart) / spanDuration, 0, 1)
      : null;

  return (
    <div className="bg-[var(--bg-app)] border border-[var(--border-subtle)] rounded-xl p-3.5 space-y-3">
      {/* Mixer Top Strip: Scope, Presets, Cleanup */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-xs font-medium bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--text-primary)]">
            <Sparkles className="w-3.5 h-3.5 text-[var(--accent-loop)]" />
            <span>
              {stems.scope === 'loop'
                ? `Loop Stems (${formatTime(stems.rangeStart)} → ${formatTime(stems.rangeEnd)})`
                : 'Full Song Stems'}
            </span>
          </span>
          <span className="text-[11px] font-mono text-[var(--text-muted)]">
            {stems.modelPrecision.toUpperCase()} · {stems.backend.toUpperCase()}
          </span>
          {stems.scope === 'loop' && !progress && (
            <button
              type="button"
              onClick={() => onSeparate('full')}
              disabled={!isWasmAudioReady}
              className="px-2 py-0.5 rounded-md text-xs font-medium bg-[var(--bg-card)] border border-[var(--accent-primary)]/45 text-[var(--accent-primary)] hover:bg-[var(--accent-primary)]/10 transition cursor-pointer"
            >
              Upgrade to Full Song
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {STEM_MIX_PRESETS.map((preset) => {
            const isActive = mixer.activePreset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => handlePresetClick(preset.id)}
                title={preset.description}
                className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition cursor-pointer ${
                  isActive
                    ? 'bg-[var(--accent-primary)] text-slate-950 border-transparent font-semibold'
                    : 'bg-[var(--bg-card)] text-[var(--text-primary)] border-[var(--border-subtle)] hover:border-slate-500'
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Non-blocking upgrade banner while existing loop stems stay usable */}
      {progress && (
        <SeparationProgressBanner
          progress={progress}
          isUpgrade
          onCancel={onCancel}
        />
      )}

      {errorMessage && (
        <div className="px-3 py-2 rounded-lg bg-rose-500/10 border border-rose-500/35 text-xs text-rose-300">
          {errorMessage}
        </div>
      )}

      {/* Horizontal 6-Stem Rows (Guitar first) */}
      <div className="space-y-1.5">
        {STEM_DISPLAY_ORDER.map((id) => {
          const desc = STEM_DESCRIPTORS[id];
          const ch = mixer.channels[id];
          const effectiveGain = effectiveGains[id];
          const isAudible = effectiveGain > 1e-4;
          const pct = Math.round(ch.volume * 100);
          const sparkBars = stems.sparklines[id] ?? [];

          return (
            <div key={id} className="space-y-1.5">
              <div
                className={`grid grid-cols-[minmax(145px,215px)_auto_1fr_minmax(130px,180px)_auto] items-center gap-2.5 px-2.5 py-1.5 rounded-lg border transition ${
                  desc.highlight
                    ? 'bg-amber-500/[0.06] border-amber-500/35'
                    : 'bg-[var(--bg-card)] border-[var(--border-subtle)]'
                } ${isAudible ? '' : 'opacity-70'}`}
              >
                {/* Label + Guitar Split Trigger */}
                <div className="flex items-center justify-between gap-1.5 min-w-0">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: desc.color }}
                    />
                    <span className="text-xs font-semibold text-[var(--text-primary)] truncate">
                      {desc.label}
                    </span>
                  </div>
                  {id === 'guitar' && (
                    <button
                      type="button"
                      onClick={handleToggleGuitarSplitDrawer}
                      aria-expanded={gs.expanded}
                      title="Expand Guitar Spatial & Frequency Splitter (0 MB real-time DSP)"
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border transition shrink-0 cursor-pointer ${
                        gs.enabled
                          ? 'bg-amber-500/15 border-amber-400/55 text-amber-200'
                          : 'bg-[var(--bg-app)] border-[var(--border-subtle)] text-[var(--text-muted)] hover:border-amber-400/60 hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <span>{gs.enabled ? splitLabels.shortMode : 'Split'}</span>
                      {gs.expanded ? (
                        <ChevronUp className="w-3 h-3" />
                      ) : (
                        <ChevronDown className="w-3 h-3" />
                      )}
                    </button>
                  )}
                </div>

                {/* M / S Controls (Multi-solo supported) */}
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => handleToggleMute(id)}
                    aria-pressed={ch.muted}
                    title={`Mute ${desc.label}`}
                    className={`w-6 h-6 rounded text-[11px] font-bold border transition cursor-pointer ${
                      ch.muted
                        ? 'bg-rose-500/25 border-rose-400 text-rose-200'
                        : 'bg-[var(--bg-app)] border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    M
                  </button>
                  <button
                    type="button"
                    onClick={() => handleToggleSolo(id)}
                    aria-pressed={ch.solo}
                    title={`Solo ${desc.label} (multi-solo supported)`}
                    className={`w-6 h-6 rounded text-[11px] font-bold border transition cursor-pointer ${
                      ch.solo
                        ? 'bg-amber-400 border-amber-300 text-slate-950'
                        : 'bg-[var(--bg-app)] border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    S
                  </button>
                </div>

                {/* Mini Activity Sparkline (static SVG memoized + CSS overlay playhead) */}
                <div className="relative h-6 w-full rounded bg-[var(--bg-app)] border border-[var(--border-subtle)]/70 px-1 flex items-center overflow-hidden">
                  <SparklineBars bars={sparkBars} color={desc.color} isAudible={isAudible} />
                  {playheadFraction !== null && (
                    <div
                      className="pointer-events-none absolute top-0.5 bottom-0.5 w-0.5 bg-slate-50"
                      style={{ left: `${playheadFraction * 100}%` }}
                    />
                  )}
                </div>

                {/* Volume Slider (0% - 150%) */}
                <div className="flex items-center gap-2">
                  <input
                    type="range"
                    min={0}
                    max={150}
                    step={1}
                    value={pct}
                    onChange={(e) => handleVolumeChange(id, Number(e.target.value) / 100)}
                    className="w-full cursor-pointer"
                    style={{ accentColor: desc.color }}
                    aria-label={`${desc.label} volume`}
                  />
                  <span className="w-10 text-right font-mono tabular-nums text-[11px] text-[var(--text-muted)]">
                    {isAudible ? `${pct}%` : 'OFF'}
                  </span>
                </div>

                {/* Export Stem WAV */}
                <button
                  type="button"
                  onClick={() => onExportStem(id)}
                  title={`Download ${desc.label} stem as 16-bit WAV`}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium bg-[var(--bg-app)] border border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:border-slate-500 transition cursor-pointer"
                >
                  <Download className="w-3 h-3" />
                  <span className="hidden sm:inline">WAV</span>
                </button>
              </div>

              {/* Indented Guitar Spatial Splitter Drawer */}
              {id === 'guitar' && gs.expanded && (() => {
                const unityOk =
                  gs.enabled &&
                  !gs.subA.muted &&
                  !gs.subB.muted &&
                  Math.abs(gs.subA.volume - 1) < 0.01 &&
                  Math.abs(gs.subB.volume - 1) < 0.01;
                const focusState =
                  gs.subA.solo && !gs.subB.solo
                    ? 'subA'
                    : gs.subB.solo && !gs.subA.solo
                      ? 'subB'
                      : 'both';
                const subAAudible = gs.enabled && (subGains?.subA ?? 0) > 1e-4;
                const subBAudible = gs.enabled && (subGains?.subB ?? 0) > 1e-4;
                const subAPct = Math.round(gs.subA.volume * 100);
                const subBPct = Math.round(gs.subB.volume * 100);
                const recText =
                  guitarPanAnalysis?.recommendedMode === 'mono'
                    ? 'Mostly Centered'
                    : guitarPanAnalysis?.recommendedMode === 'left-right'
                      ? 'Great for Left / Right'
                      : 'Great for Center / Wide';
                const subASparks = guitarSubStems?.sparklines.subA ?? sparkBars;
                const subBSparks = guitarSubStems?.sparklines.subB ?? sparkBars;

                return (
                  <div className="ml-3 sm:ml-4 p-3 rounded-xl bg-[var(--bg-card)] border border-amber-500/35 border-l-[3px] border-l-[var(--accent-loop)] space-y-3">
                    {/* Top Strip */}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-bold text-amber-300">
                          Guitar Spatial Splitter
                        </span>
                        <span className="px-2 py-0.5 rounded-full font-mono text-[10px] bg-emerald-500/10 border border-emerald-500/35 text-emerald-300">
                          0 MB · Real-Time STFT
                        </span>
                        <span className="px-2 py-0.5 rounded-full font-mono text-[10px] bg-sky-500/10 border border-sky-500/30 text-sky-200">
                          {unityOk
                            ? 'A + B = 100% Unity Sum'
                            : gs.enabled
                              ? 'Custom Sub-Mix Active'
                              : 'Splitter Bypassed'}
                        </span>
                        {isSplittingGuitar && (
                          <span className="inline-flex items-center gap-1 text-[11px] font-mono text-amber-300">
                            <Loader2 className="w-3 h-3 animate-spin" />
                            <span>Splitting…</span>
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleFocusSub('both')}
                          className={`px-2 py-1 rounded-md text-[11px] font-semibold border transition cursor-pointer ${
                            focusState === 'both'
                              ? 'bg-slate-200/15 border-slate-500 text-[var(--text-primary)]'
                              : 'bg-[var(--bg-app)] border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          Both
                        </button>
                        <button
                          type="button"
                          onClick={() => handleFocusSub('subA')}
                          className={`px-2 py-1 rounded-md text-[11px] font-semibold border transition cursor-pointer ${
                            focusState === 'subA'
                              ? 'bg-amber-400/20 border-amber-400 text-amber-200'
                              : 'bg-[var(--bg-app)] border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          {splitLabels.focusA}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleFocusSub('subB')}
                          className={`px-2 py-1 rounded-md text-[11px] font-semibold border transition cursor-pointer ${
                            focusState === 'subB'
                              ? 'bg-sky-400/20 border-sky-400 text-sky-200'
                              : 'bg-[var(--bg-app)] border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          {splitLabels.focusB}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            updateGuitarSplit((prev) => ({
                              ...prev,
                              enabled: !prev.enabled,
                            }))
                          }
                          className={`px-2 py-1 rounded-md text-[11px] font-semibold border transition cursor-pointer ${
                            gs.enabled
                              ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                              : 'bg-rose-500/15 border-rose-500/40 text-rose-300'
                          }`}
                        >
                          {gs.enabled ? 'Enabled' : 'Bypassed'}
                        </button>
                      </div>
                    </div>

                    {/* Stereo Pan Map + Mode Sliders */}
                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
                      <div className="lg:col-span-7 bg-[var(--bg-app)] border border-[var(--border-subtle)] rounded-lg p-2.5 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                          <span className="font-semibold text-[var(--text-primary)]">
                            Stereo Pan Energy Map{' '}
                            <span className="font-normal text-[var(--text-muted)]">
                              (drag to focus)
                            </span>
                          </span>
                          <span className="px-2 py-0.5 rounded font-mono text-[10px] bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--text-muted)]">
                            {guitarPanAnalysis
                              ? `Width ${guitarPanAnalysis.stereoWidthPct}% · ${recText}`
                              : 'Analyzing stereo field…'}
                          </span>
                        </div>

                        <GuitarPanMapCanvas
                          analysis={guitarPanAnalysis}
                          guitarSplit={gs}
                          onSelectCustomPan={handleSelectCustomPanFromMap}
                        />

                        <div className="flex justify-between font-mono text-[10px] text-[var(--text-muted)] px-0.5">
                          <span>100% L</span>
                          <span>50% L</span>
                          <span className="text-amber-300">CENTER</span>
                          <span>50% R</span>
                          <span>100% R</span>
                        </div>

                        {guitarPanAnalysis && guitarPanAnalysis.stereoWidthPct < 20 && (
                          <div className="px-2.5 py-1.5 rounded-md bg-amber-500/10 border border-amber-500/35 text-[11px] text-amber-200 leading-snug">
                            Guitar stem is mostly centered/mono ({guitarPanAnalysis.stereoWidthPct}% width). Spatial separation has limited effect here — try increasing{' '}
                            <strong>Lead Register Bias</strong> to separate higher lead melodies from lower rhythm chords.
                          </div>
                        )}
                      </div>

                      <div className="lg:col-span-5 bg-[var(--bg-app)] border border-[var(--border-subtle)] rounded-lg p-2.5 space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[11px] font-semibold text-[var(--text-primary)]">
                            Split Mode
                          </span>
                          <div className="inline-flex rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)] p-0.5 gap-0.5">
                            {(
                              [
                                ['center-wide', 'Center / Wide'],
                                ['left-right', 'Left / Right'],
                                ['custom-pan', 'Custom Pan'],
                              ] as Array<[GuitarSplitMode, string]>
                            ).map(([modeKey, label]) => (
                              <button
                                key={modeKey}
                                type="button"
                                onClick={() =>
                                  updateGuitarSplit((prev) => ({
                                    ...prev,
                                    enabled: true,
                                    mode: modeKey,
                                  }))
                                }
                                className={`px-2 py-0.5 rounded-md text-[11px] font-medium transition cursor-pointer ${
                                  gs.mode === modeKey
                                    ? 'bg-[var(--accent-loop)] text-slate-950 font-bold'
                                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                                }`}
                              >
                                {label}
                              </button>
                            ))}
                          </div>
                        </div>

                        <p className="text-[11px] text-[var(--text-muted)] leading-snug">
                          {splitLabels.hint}
                        </p>

                        {gs.mode === 'center-wide' && (
                          <div className="space-y-2">
                            <div className="space-y-1">
                              <div className="flex justify-between text-[11px]">
                                <span className="text-[var(--text-muted)]">
                                  Center Tightness
                                </span>
                                <span className="font-mono text-[var(--text-primary)]">
                                  {gs.centerTightness}%
                                </span>
                              </div>
                              <input
                                type="range"
                                min={0}
                                max={100}
                                value={gs.centerTightness}
                                onChange={(e) =>
                                  updateGuitarSplit((prev) => ({
                                    ...prev,
                                    enabled: true,
                                    centerTightness: Number(e.target.value),
                                  }))
                                }
                                className="w-full accent-amber-400 cursor-pointer"
                                aria-label="Center Tightness"
                              />
                            </div>
                            <div className="space-y-1">
                              <div className="flex justify-between text-[11px]">
                                <span className="text-[var(--text-muted)]">
                                  Lead Register Bias{' '}
                                  <span className="opacity-75">(&gt;450 Hz)</span>
                                </span>
                                <span className="font-mono text-[var(--text-primary)]">
                                  {gs.leadRegisterBias}%
                                </span>
                              </div>
                              <input
                                type="range"
                                min={0}
                                max={100}
                                value={gs.leadRegisterBias}
                                onChange={(e) =>
                                  updateGuitarSplit((prev) => ({
                                    ...prev,
                                    enabled: true,
                                    leadRegisterBias: Number(e.target.value),
                                  }))
                                }
                                className="w-full accent-emerald-400 cursor-pointer"
                                aria-label="Lead Register Bias"
                              />
                            </div>
                          </div>
                        )}

                        {gs.mode === 'left-right' && (
                          <div className="space-y-2">
                            <div className="space-y-1">
                              <div className="flex justify-between text-[11px]">
                                <span className="text-[var(--text-muted)]">
                                  Center Crossover
                                </span>
                                <span className="font-mono text-[var(--text-primary)]">
                                  {formatPanAngle(gs.lrCrossover)}
                                </span>
                              </div>
                              <input
                                type="range"
                                min={-40}
                                max={40}
                                value={gs.lrCrossover}
                                onChange={(e) =>
                                  updateGuitarSplit((prev) => ({
                                    ...prev,
                                    enabled: true,
                                    lrCrossover: Number(e.target.value),
                                  }))
                                }
                                className="w-full accent-sky-400 cursor-pointer"
                                aria-label="Left Right Center Crossover"
                              />
                            </div>
                            <div className="space-y-1">
                              <div className="flex justify-between text-[11px]">
                                <span className="text-[var(--text-muted)]">
                                  Split Sharpness
                                </span>
                                <span className="font-mono text-[var(--text-primary)]">
                                  {gs.lrSharpness}%
                                </span>
                              </div>
                              <input
                                type="range"
                                min={10}
                                max={100}
                                value={gs.lrSharpness}
                                onChange={(e) =>
                                  updateGuitarSplit((prev) => ({
                                    ...prev,
                                    enabled: true,
                                    lrSharpness: Number(e.target.value),
                                  }))
                                }
                                className="w-full accent-amber-400 cursor-pointer"
                                aria-label="Left Right Split Sharpness"
                              />
                            </div>
                          </div>
                        )}

                        {gs.mode === 'custom-pan' && (
                          <div className="space-y-2">
                            <div className="space-y-1">
                              <div className="flex justify-between text-[11px]">
                                <span className="text-[var(--text-muted)]">
                                  Target Pan
                                </span>
                                <span className="font-mono text-[var(--text-primary)]">
                                  {formatPanAngle(gs.targetPan)}
                                </span>
                              </div>
                              <input
                                type="range"
                                min={-100}
                                max={100}
                                value={gs.targetPan}
                                onChange={(e) =>
                                  updateGuitarSplit((prev) => ({
                                    ...prev,
                                    enabled: true,
                                    targetPan: Number(e.target.value),
                                  }))
                                }
                                className="w-full accent-amber-400 cursor-pointer"
                                aria-label="Target Pan"
                              />
                            </div>
                            <div className="space-y-1">
                              <div className="flex justify-between text-[11px]">
                                <span className="text-[var(--text-muted)]">
                                  Focus Width
                                </span>
                                <span className="font-mono text-[var(--text-primary)]">
                                  {gs.focusWidth}%
                                </span>
                              </div>
                              <input
                                type="range"
                                min={15}
                                max={80}
                                value={gs.focusWidth}
                                onChange={(e) =>
                                  updateGuitarSplit((prev) => ({
                                    ...prev,
                                    enabled: true,
                                    focusWidth: Number(e.target.value),
                                  }))
                                }
                                className="w-full accent-sky-400 cursor-pointer"
                                aria-label="Focus Width"
                              />
                            </div>
                            <div className="space-y-1">
                              <div className="flex justify-between text-[11px]">
                                <span className="text-[var(--text-muted)]">
                                  Register Bias
                                </span>
                                <span className="font-mono text-[var(--text-primary)]">
                                  {gs.customRegisterBias === 0
                                    ? 'Neutral'
                                    : gs.customRegisterBias > 0
                                      ? `+${gs.customRegisterBias}% High`
                                      : `${gs.customRegisterBias}% Low`}
                                </span>
                              </div>
                              <input
                                type="range"
                                min={-100}
                                max={100}
                                value={gs.customRegisterBias}
                                onChange={(e) =>
                                  updateGuitarSplit((prev) => ({
                                    ...prev,
                                    enabled: true,
                                    customRegisterBias: Number(e.target.value),
                                  }))
                                }
                                className="w-full accent-emerald-400 cursor-pointer"
                                aria-label="Custom Register Bias"
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Two Indented Sub-Track Rows */}
                    <div className="space-y-1.5">
                      {(
                        [
                          [
                            'subA',
                            splitLabels.aName,
                            '#FBBF24',
                            gs.subA,
                            subAAudible,
                            subAPct,
                            subASparks,
                            'border-l-amber-400',
                            'bg-amber-400 border-amber-300 text-slate-950',
                          ],
                          [
                            'subB',
                            splitLabels.bName,
                            '#38BDF8',
                            gs.subB,
                            subBAudible,
                            subBPct,
                            subBSparks,
                            'border-l-sky-400',
                            'bg-sky-400 border-sky-300 text-slate-950',
                          ],
                        ] as const
                      ).map(
                        ([
                          subKey,
                          subLabel,
                          subColor,
                          subState,
                          subAudible,
                          subPct,
                          subSparks,
                          leftBorderClass,
                          soloClass,
                        ]) => (
                          <div
                            key={subKey}
                            className={`grid grid-cols-[minmax(145px,200px)_auto_1fr_minmax(130px,180px)_auto] items-center gap-2.5 px-2.5 py-1.5 rounded-lg bg-[var(--bg-app)] border border-[var(--border-subtle)] border-l-2 ${leftBorderClass} transition ${
                              subAudible ? '' : 'opacity-65'
                            }`}
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span
                                className="w-2 h-2 rounded-full shrink-0"
                                style={{ backgroundColor: subColor }}
                              />
                              <span className="text-xs font-semibold text-[var(--text-primary)] truncate">
                                {subLabel}
                              </span>
                            </div>

                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => handleToggleSubMute(subKey)}
                                aria-pressed={subState.muted}
                                title={`Mute ${subLabel}`}
                                className={`w-6 h-6 rounded text-[11px] font-bold border transition cursor-pointer ${
                                  subState.muted
                                    ? 'bg-rose-500/25 border-rose-400 text-rose-200'
                                    : 'bg-[var(--bg-card)] border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                                }`}
                              >
                                M
                              </button>
                              <button
                                type="button"
                                onClick={() => handleToggleSubSolo(subKey)}
                                aria-pressed={subState.solo}
                                title={`Solo ${subLabel}`}
                                className={`w-6 h-6 rounded text-[11px] font-bold border transition cursor-pointer ${
                                  subState.solo
                                    ? soloClass
                                    : 'bg-[var(--bg-card)] border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                                }`}
                              >
                                S
                              </button>
                            </div>

                            <div className="relative h-6 w-full rounded bg-[var(--bg-card)] border border-[var(--border-subtle)]/70 px-1 flex items-center overflow-hidden">
                              <SparklineBars
                                bars={subSparks}
                                color={subColor}
                                isAudible={subAudible}
                              />
                              {playheadFraction !== null && (
                                <div
                                  className="pointer-events-none absolute top-0.5 bottom-0.5 w-0.5 bg-slate-50"
                                  style={{ left: `${playheadFraction * 100}%` }}
                                />
                              )}
                            </div>

                            <div className="flex items-center gap-2">
                              <input
                                type="range"
                                min={0}
                                max={150}
                                step={1}
                                value={subPct}
                                onChange={(e) =>
                                  handleSubVolumeChange(
                                    subKey,
                                    Number(e.target.value) / 100,
                                  )
                                }
                                className="w-full cursor-pointer"
                                style={{ accentColor: subColor }}
                                aria-label={`${subLabel} volume`}
                              />
                              <span className="w-10 text-right font-mono tabular-nums text-[11px] text-[var(--text-muted)]">
                                {subAudible ? `${subPct}%` : 'OFF'}
                              </span>
                            </div>

                            <button
                              type="button"
                              disabled={!guitarSubStems}
                              onClick={() => onExportGuitarSubStem(subKey)}
                              title={`Download ${subLabel} as 16-bit WAV`}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:border-slate-500 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
                            >
                              <Download className="w-3 h-3" />
                              <span className="hidden sm:inline">WAV</span>
                            </button>
                          </div>
                        ),
                      )}
                    </div>
                  </div>
                );
              })()}
            </div>
          );
        })}
      </div>

      {/* Footer Info & Cleanup */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[11px] text-[var(--text-muted)]">
        <span>
          Multi-solo supported: click multiple <strong className="text-[var(--text-primary)]">S</strong> buttons (e.g. Guitar + Bass) to isolate them together.
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={Boolean(progress)}
            onClick={onRemoveStems}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[var(--bg-card)] border border-[var(--border-subtle)] hover:border-rose-500/45 hover:text-rose-300 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
          >
            <Trash2 className="w-3 h-3" />
            <span>Remove Stems</span>
          </button>
          {anyCached && (
            <button
              type="button"
              onClick={onClearOpfsModel}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[var(--bg-card)] border border-[var(--border-subtle)] hover:border-rose-500/45 hover:text-rose-300 transition cursor-pointer"
            >
              <HardDrive className="w-3 h-3" />
              <span>Clear OPFS Model</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
});
