import { memo } from 'react';
import {
  Activity,
  CheckCircle2,
  Cpu,
  HardDrive,
  Loader2,
  Music2,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import type { WebGpuSupportInfo } from '../audio/stemsRunner';
import {
  ANALYSIS_MODEL_SPECS,
  type AnalysisModelKey,
  type CachedAnalysisModelInfo,
} from '../storage/opfsModelCache';
import type {
  AnalysisAudioSource,
  AnalysisMode,
  AnalysisProgress,
  BeatSnapMode,
  StoredProjectAnalysis,
} from '../types/analysis';
import { clamp, formatBytes } from '../utils/time';

interface ChordsBeatsPanelProps {
  analysis: StoredProjectAnalysis | null;
  mode: AnalysisMode;
  source: AnalysisAudioSource;
  snapMode: BeatSnapMode;
  hasStems: boolean;
  isWasmAudioReady: boolean;
  cachedModels: Record<AnalysisModelKey, CachedAnalysisModelInfo>;
  webGpuSupport: WebGpuSupportInfo;
  progress: AnalysisProgress | null;
  errorMessage: string | null;
  isReanalyzing: boolean;
  onChangeMode: (mode: AnalysisMode) => void;
  onChangeSource: (source: AnalysisAudioSource) => void;
  onChangeSnap: (snap: BeatSnapMode) => void;
  onAnalyze: () => void;
  onCancel: () => void;
  onStartReanalyze: () => void;
  onCancelReanalyze: () => void;
  onClearAnalysis: () => void;
  onClearAnalysisModels: () => void;
}

const PROGRESS_PHASES: Array<{
  key: AnalysisProgress['phase'];
  label: string;
}> = [
  { key: 'beats', label: '1. Beats' },
  { key: 'cqt', label: '2. Fast CQT' },
  { key: 'chords', label: '3. Chords' },
  { key: 'crosscheck', label: '4. Cross-Check' },
];

export const ChordsBeatsPanel = memo(function ChordsBeatsPanel({
  analysis,
  mode,
  source,
  snapMode,
  hasStems,
  isWasmAudioReady,
  cachedModels,
  webGpuSupport,
  progress,
  errorMessage,
  isReanalyzing,
  onChangeMode,
  onChangeSource,
  onChangeSnap,
  onAnalyze,
  onCancel,
  onStartReanalyze,
  onCancelReanalyze,
  onClearAnalysis,
  onClearAnalysisModels,
}: ChordsBeatsPanelProps) {
  const modelsReady = cachedModels.beatThis.cached && cachedModels.btcChords.cached;
  const anyModelCached = cachedModels.beatThis.cached || cachedModels.btcChords.cached;
  const cachedTotalBytes = cachedModels.beatThis.bytes + cachedModels.btcChords.bytes;
  const totalApproxBytes =
    ANALYSIS_MODEL_SPECS.beatThis.approxBytes + ANALYSIS_MODEL_SPECS.btcChords.approxBytes;

  // --- PROGRESS STATE ---
  if (progress) {
    const pct = Math.round(clamp(progress.progress, 0, 1) * 100);
    const activePhaseIdx = PROGRESS_PHASES.findIndex((p) => p.key === progress.phase);

    return (
      <div className="bg-[var(--bg-app)] border border-[var(--border-subtle)] rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Loader2 className="w-4 h-4 text-violet-400 animate-spin" />
            <span className="text-sm font-semibold text-[var(--text-primary)]">
              Analyzing Chords &amp; Beat Grid
            </span>
            <span className="px-2 py-0.5 rounded text-[11px] font-mono bg-[var(--bg-card)] border border-[var(--border-subtle)] text-violet-300">
              {progress.mode.toUpperCase()} · {progress.source.toUpperCase()}
            </span>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-[var(--bg-card)] border border-rose-500/40 text-rose-300 hover:bg-rose-500/15 transition cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
            <span>Cancel</span>
          </button>
        </div>

        <div className="w-full h-2.5 rounded-full bg-[var(--bg-card)] border border-[var(--border-subtle)] overflow-hidden">
          <div
            className="h-full bg-gradient-to-r from-[var(--accent-primary)] to-violet-400 transition-[width] duration-150"
            style={{ width: `${Math.max(4, pct)}%` }}
          />
        </div>

        {progress.mode !== 'dsp' && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
            {PROGRESS_PHASES.map((step, idx) => {
              if (progress.mode === 'ai' && step.key === 'crosscheck') {
                return (
                  <div
                    key={step.key}
                    className="px-2 py-1 rounded text-[11px] font-mono text-center bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--text-muted)] opacity-50"
                  >
                    4. Skipped
                  </div>
                );
              }
              const isDone =
                progress.phase !== 'downloading' &&
                activePhaseIdx > idx;
              const isActive =
                progress.phase === step.key ||
                (progress.phase === 'downloading' && idx === 0);
              return (
                <div
                  key={step.key}
                  className={`px-2 py-1 rounded text-[11px] font-mono text-center border ${
                    isDone
                      ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-300'
                      : isActive
                        ? 'bg-violet-500/15 border-violet-400/50 text-violet-200'
                        : 'bg-[var(--bg-card)] border-[var(--border-subtle)] text-[var(--text-muted)]'
                  }`}
                >
                  {step.label}
                  {isDone ? ' ✓' : ''}
                </div>
              );
            })}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-muted)] font-mono">
          <span>{progress.message}</span>
          <span>
            {progress.phase === 'downloading' &&
            progress.downloadedBytes !== undefined &&
            progress.totalBytes
              ? `${formatBytes(progress.downloadedBytes)} / ${formatBytes(progress.totalBytes)} (${pct}%)`
              : `${pct}%`}
          </span>
        </div>
      </div>
    );
  }

  // --- SETUP / RE-ANALYZE VIEW ---
  if (!analysis || isReanalyzing) {
    return (
      <div className="bg-[var(--bg-app)] border border-[var(--border-subtle)] rounded-xl p-4 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Music2 className="w-4 h-4 text-violet-400" />
            <span className="text-sm font-semibold text-[var(--text-primary)]">
              Auto Chords, BPM &amp; Beat Grid
            </span>
            {mode !== 'dsp' ? (
              <>
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium border ${
                    webGpuSupport.supported
                      ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-300'
                      : 'bg-amber-500/10 border-amber-500/35 text-amber-300'
                  }`}
                >
                  <Cpu className="w-3 h-3" />
                  <span>{webGpuSupport.supported ? 'WebGPU Ready' : 'CPU WASM'}</span>
                </span>
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium border ${
                    modelsReady
                      ? 'bg-sky-500/10 border-sky-500/35 text-sky-300'
                      : 'bg-[var(--bg-card)] border-[var(--border-subtle)] text-[var(--text-muted)]'
                  }`}
                >
                  <HardDrive className="w-3 h-3" />
                  <span>
                    {modelsReady
                      ? `Cached (${formatBytes(cachedTotalBytes)})`
                      : `Downloads ~${formatBytes(totalApproxBytes)} once`}
                  </span>
                </span>
              </>
            ) : (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium bg-emerald-500/10 border border-emerald-500/35 text-emerald-300">
                0 MB · 100% Local DSP
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {anyModelCached && (
              <button
                type="button"
                onClick={onClearAnalysisModels}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs text-[var(--text-muted)] hover:text-rose-300 bg-[var(--bg-card)] border border-[var(--border-subtle)] hover:border-rose-500/40 transition cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Clear Models</span>
              </button>
            )}
            {isReanalyzing && analysis && (
              <button
                type="button"
                onClick={onCancelReanalyze}
                className="px-2.5 py-1 rounded-lg text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] bg-[var(--bg-card)] border border-[var(--border-subtle)] cursor-pointer"
              >
                Back
              </button>
            )}
          </div>
        </div>

        {/* 3 Engine Mode Cards */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
          <button
            type="button"
            onClick={() => onChangeMode('hybrid')}
            className={`text-left p-3 rounded-xl border transition cursor-pointer space-y-1.5 ${
              mode === 'hybrid'
                ? 'bg-violet-500/10 border-violet-400/60'
                : 'bg-[var(--bg-card)] border-[var(--border-subtle)] hover:border-slate-500'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[var(--text-primary)]">
                Hybrid Cross-Check
              </span>
              <span className="px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-violet-500/20 text-violet-200 border border-violet-400/40">
                Recommended
              </span>
            </div>
            <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
              Runs Beat This! (~8 MB) + BTC Chords (~13 MB) and cross-checks with local DSP CQT Chroma to flag ambiguous chords.
            </p>
          </button>

          <button
            type="button"
            onClick={() => onChangeMode('ai')}
            className={`text-left p-3 rounded-xl border transition cursor-pointer space-y-1.5 ${
              mode === 'ai'
                ? 'bg-violet-500/10 border-violet-400/60'
                : 'bg-[var(--bg-card)] border-[var(--border-subtle)] hover:border-slate-500'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[var(--text-primary)]">
                AI Neural Only
              </span>
              <span className="px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-[var(--bg-app)] text-[var(--text-muted)] border border-[var(--border-subtle)]">
                ~21 MB OPFS
              </span>
            </div>
            <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
              Uses Beat This! downbeats and BTC 170-class chord transformer directly without DSP disagreement review badges.
            </p>
          </button>

          <button
            type="button"
            onClick={() => onChangeMode('dsp')}
            className={`text-left p-3 rounded-xl border transition cursor-pointer space-y-1.5 ${
              mode === 'dsp'
                ? 'bg-violet-500/10 border-violet-400/60'
                : 'bg-[var(--bg-card)] border-[var(--border-subtle)] hover:border-slate-500'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[var(--text-primary)]">
                Instant Local DSP
              </span>
              <span className="px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">
                0 MB · No AI
              </span>
            </div>
            <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
              Pure-TypeScript onset BPM + Fast FFT-CQT Chroma + Viterbi HMM. Zero model download, instant offline results.
            </p>
          </button>
        </div>

        {errorMessage && (
          <div className="px-3 py-2 rounded-lg bg-rose-500/10 border border-rose-500/35 text-xs text-rose-300">
            {errorMessage}
          </div>
        )}

        {!isWasmAudioReady && (
          <div className="px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/35 text-xs text-amber-200">
            Decoded PCM audio is required for chord &amp; beat analysis. Load an MP3, WAV, FLAC, M4A, or MP4/AAC file.
          </div>
        )}

        {/* Audio Source & Run CTA */}
        <div className="flex flex-wrap items-center justify-between gap-3 bg-[var(--bg-card)] border border-[var(--border-subtle)] rounded-lg px-3 py-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-[var(--text-muted)]">Chord Input:</span>
            <div className="inline-flex flex-wrap rounded-lg bg-[var(--bg-app)] border border-[var(--border-subtle)] p-0.5 gap-0.5">
              {(
                [
                  ['harmonic', 'Harmonic Stems ★', true],
                  ['full', 'Full Mix', false],
                  ['guitar', 'Guitar Stem', true],
                ] as const
              ).map(([srcKey, label, needsStems]) => {
                const disabled = needsStems && !hasStems;
                const selected = source === srcKey;
                return (
                  <button
                    key={srcKey}
                    type="button"
                    disabled={disabled}
                    onClick={() => onChangeSource(srcKey)}
                    title={
                      disabled
                        ? 'Separate AI stems first to analyze without drums & vocals'
                        : srcKey === 'harmonic'
                          ? 'Uses Guitar + Bass + Piano + Other stems for cleanest chord detection (while beats still use Full Mix)'
                          : srcKey === 'guitar'
                            ? 'Analyze harmony strictly from separated Guitar stem'
                            : 'Analyze original stereo song mix'
                    }
                    className={`px-2.5 py-1 rounded-md text-xs font-medium transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                      selected
                        ? 'bg-[var(--accent-primary)] text-slate-950 font-semibold'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>

          <button
            type="button"
            disabled={!isWasmAudioReady}
            onClick={onAnalyze}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-violet-400 text-slate-950 hover:bg-violet-300 disabled:opacity-45 disabled:cursor-not-allowed transition cursor-pointer"
          >
            <Activity className="w-3.5 h-3.5" />
            <span>Analyze Chords &amp; Beats</span>
          </button>
        </div>
      </div>
    );
  }

  // --- ANALYZED SUMMARY & CONTROLS ---
  const modeLabel =
    analysis.mode === 'hybrid'
      ? 'Hybrid Cross-Check'
      : analysis.mode === 'ai'
        ? 'AI Neural'
        : 'Local DSP';
  const sourceLabel =
    analysis.source === 'harmonic'
      ? 'Harmonic Stems'
      : analysis.source === 'guitar'
        ? 'Guitar Stem'
        : 'Full Mix';

  return (
    <div className="bg-[var(--bg-app)] border border-[var(--border-subtle)] rounded-xl p-3 flex flex-wrap items-center justify-between gap-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-xs font-medium bg-violet-500/15 border border-violet-400/40 text-violet-200">
          <CheckCircle2 className="w-3.5 h-3.5" />
          <span>{modeLabel}</span>
        </span>
        <span className="px-2 py-0.5 rounded-md text-[11px] font-mono bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--text-muted)]">
          {sourceLabel} · {analysis.backend.toUpperCase()} · {analysis.chords.length} chords
        </span>
        <span className="text-xs text-[var(--text-muted)]">
          Click any chord block below the waveform to inspect candidates or edit manually.
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1">
          <span className="text-[11px] text-[var(--text-muted)]">Snap:</span>
          <div className="inline-flex rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)] p-0.5">
            {(
              [
                ['beat', '1 Beat'],
                ['half-beat', '½ Beat'],
                ['free', 'Free'],
              ] as const
            ).map(([snapKey, label]) => (
              <button
                key={snapKey}
                type="button"
                onClick={() => onChangeSnap(snapKey)}
                className={`px-2 py-0.5 rounded-md text-[11px] font-medium transition cursor-pointer ${
                  snapMode === snapKey
                    ? 'bg-[var(--accent-primary)] text-slate-950 font-semibold'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <button
          type="button"
          onClick={onStartReanalyze}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--text-primary)] hover:border-slate-500 transition cursor-pointer"
        >
          <RefreshCw className="w-3 h-3" />
          <span>Re-analyze</span>
        </button>

        <button
          type="button"
          onClick={onClearAnalysis}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs text-[var(--text-muted)] hover:text-rose-300 bg-[var(--bg-card)] border border-[var(--border-subtle)] hover:border-rose-500/40 transition cursor-pointer"
        >
          <Trash2 className="w-3 h-3" />
          <span>Clear</span>
        </button>
      </div>
    </div>
  );
});
