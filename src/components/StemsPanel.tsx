import { memo } from 'react';
import {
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
  createMixPresetState,
  getEffectiveStemGains,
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
  onChangePrecision: (precision: StemModelPrecision) => void;
  onSeparate: (scope: StemScope) => void;
  onCancel: () => void;
  onChangeMixer: (nextMixer: StemMixerState) => void;
  onExportStem: (stemId: StemId) => void;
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
  onChangePrecision,
  onSeparate,
  onCancel,
  onChangeMixer,
  onExportStem,
  onRemoveStems,
  onClearOpfsModel,
}: StemsPanelProps) {
  const hasValidLoop = loop.a !== null && loop.b !== null && loop.b - loop.a >= 0.25;
  const loopDuration = hasValidLoop && loop.a !== null && loop.b !== null ? loop.b - loop.a : 0;
  const effectiveGains = getEffectiveStemGains(mixer);
  const anyCached = cachedModels.fp16.cached || cachedModels.fp32.cached;
  const activeSpec = STEM_MODEL_SPECS[precision];
  const activeCached = cachedModels[precision];

  const handleToggleMute = (id: StemId) => {
    const prev = mixer.channels[id];
    onChangeMixer({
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
    onChangeMixer(createMixPresetState(presetId));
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
            <div
              key={id}
              className={`grid grid-cols-[minmax(112px,140px)_auto_1fr_minmax(130px,180px)_auto] items-center gap-2.5 px-2.5 py-1.5 rounded-lg border transition ${
                desc.highlight
                  ? 'bg-amber-500/[0.06] border-amber-500/35'
                  : 'bg-[var(--bg-card)] border-[var(--border-subtle)]'
              } ${isAudible ? '' : 'opacity-70'}`}
            >
              {/* Label */}
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className="w-2.5 h-2.5 rounded-full shrink-0"
                  style={{ backgroundColor: desc.color }}
                />
                <span className="text-xs font-semibold text-[var(--text-primary)] truncate">
                  {desc.label}
                </span>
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
