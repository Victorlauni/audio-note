import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  Cpu,
  Download,
  FileCode2,
  HardDrive,
  Loader2,
  Music,
  RefreshCw,
  Scissors,
  Trash2,
  Volume2,
  Waves,
  X,
} from 'lucide-react';
import {
  downloadMidiFile,
  generateAsciiTab,
  quantizeNoteStart,
  solveGuitarFretboard,
} from '../audio/midiTabTools';
import { formatMuscriptorInstrumentName } from '../audio/muscriptorTools';
import { stemRangeCovers } from '../audio/stemMixer';
import type { WebGpuSupportInfo } from '../audio/stemsRunner';
import {
  BASIC_PITCH_MODEL_SPEC,
  MUSCRIPTOR_MODEL_SPECS,
  type CachedBasicPitchInfo,
  type CachedMuscriptorModelsInfo,
} from '../storage/opfsModelCache';
import type { BeatEvent } from '../types/analysis';
import type {
  GuitarTuningId,
  MidiDualTrackLabels,
  MidiNoteEvent,
  MidiNoteTrack,
  MidiPitchRangePreset,
  MidiQuantizeMode,
  MidiTabProgress,
  MidiTabScope,
  MidiTabSource,
  MidiTrackFilter,
  MidiTranscriptionEngine,
  MuscriptorInstrumentPreset,
  StoredProjectMidiTab,
} from '../types/midiTab';
import {
  GUITAR_TUNINGS,
  MIDI_PITCH_RANGES,
  MUSCRIPTOR_GUITAR_INSTRUMENTS,
  MUSCRIPTOR_INSTRUMENT_PRESETS,
  midiToNoteName,
} from '../types/midiTab';
import type { LoopRegion } from '../types/project';
import type { StoredProjectStems } from '../types/stems';
import { clamp, formatBytes, formatTime } from '../utils/time';

interface MidiTabSourceSplitInfo {
  enabled: boolean;
  ready: boolean;
  aLabel: string;
  bLabel: string;
}

interface MidiTabPanelProps {
  midiTab: StoredProjectMidiTab | null;
  engine: MidiTranscriptionEngine;
  instrumentPreset: MuscriptorInstrumentPreset;
  source: MidiTabSource;
  rangePreset: MidiPitchRangePreset;
  stems: Pick<StoredProjectStems, 'scope' | 'rangeStart' | 'rangeEnd'> | null;
  guitarSplitSources?: MidiTabSourceSplitInfo | null;
  isAudioReady: boolean;
  cachedModel: CachedBasicPitchInfo;
  cachedMuscriptorModels: CachedMuscriptorModelsInfo;
  webGpuSupport: WebGpuSupportInfo;
  progress: MidiTabProgress | null;
  errorMessage: string | null;
  isReconfiguring: boolean;
  duration: number;
  currentTime: number;
  loop: LoopRegion;
  beats?: BeatEvent[];
  bpm: number;
  trackTitle: string;
  onChangeEngine: (engine: MidiTranscriptionEngine) => void;
  onChangeInstrumentPreset: (preset: MuscriptorInstrumentPreset) => void;
  onChangeSource: (src: MidiTabSource) => void;
  onChangeRangePreset: (preset: MidiPitchRangePreset) => void;
  onTranscribe: (scope: MidiTabScope) => void;
  onCancel: () => void;
  onStartReconfigure: () => void;
  onCancelReconfigure: () => void;
  onUpdateNotes: (nextNotes: MidiNoteEvent[]) => void;
  onSeek: (timeSec: number) => void;
  onClearMidiTab: () => void;
  onClearModel: () => void;
  onClearMuscriptorModel: (variant: 'small' | 'medium') => void;
}

type StudioViewMode = 'both' | 'tab' | 'roll';

function formatEngineShort(engine?: MidiTranscriptionEngine): string {
  if (engine === 'muscriptor-medium') return 'MuScriptor Medium';
  if (engine === 'muscriptor-small') return 'MuScriptor Small';
  return 'Basic Pitch';
}

function playAuditionTone(midi: number): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.value = 440 * Math.pow(2, (midi - 69) / 12);
    gain.gain.setValueAtTime(0.16, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.32);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.34);
    window.setTimeout(() => void ctx.close().catch(() => {}), 400);
  } catch {
    // Ignore audio context errors in restricted contexts
  }
}

export const MidiTabPanel = memo(function MidiTabPanel({
  midiTab,
  engine,
  instrumentPreset,
  source,
  rangePreset,
  stems,
  guitarSplitSources,
  isAudioReady,
  cachedModel,
  cachedMuscriptorModels,
  webGpuSupport,
  progress,
  errorMessage,
  isReconfiguring,
  duration,
  currentTime,
  loop,
  beats,
  bpm,
  trackTitle,
  onChangeEngine,
  onChangeInstrumentPreset,
  onChangeSource,
  onChangeRangePreset,
  onTranscribe,
  onCancel,
  onStartReconfigure,
  onCancelReconfigure,
  onUpdateNotes,
  onSeek,
  onClearMidiTab,
  onClearModel,
  onClearMuscriptorModel,
}: MidiTabPanelProps) {
  const [viewMode, setViewMode] = useState<StudioViewMode>('both');
  const [confThreshold, setConfThreshold] = useState<number>(0.42);
  const [minDurationMs, setMinDurationMs] = useState<number>(70);
  const [quantizeMode, setQuantizeMode] = useState<MidiQuantizeMode>('1/16');
  const [tuningId, setTuningId] = useState<GuitarTuningId>('standard');
  const [trackFilter, setTrackFilter] = useState<MidiTrackFilter>('both');
  const [instrumentFilter, setInstrumentFilter] = useState<string>('all');
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);
  const [showAscii, setShowAscii] = useState(false);
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState({ left: 0, width: 1200 });

  const detectedInstruments = useMemo(() => {
    if (!midiTab) return [] as string[];
    const set = new Set<string>();
    for (const n of midiTab.notes) {
      if (n.instrument) set.add(n.instrument);
    }
    return [...set].sort((a, b) => {
      const ag = MUSCRIPTOR_GUITAR_INSTRUMENTS.has(a) ? 0 : 1;
      const bg = MUSCRIPTOR_GUITAR_INSTRUMENTS.has(b) ? 0 : 1;
      return ag - bg || a.localeCompare(b);
    });
  }, [midiTab]);

  const hasGuitarInstruments = useMemo(
    () => detectedInstruments.some((inst) => MUSCRIPTOR_GUITAR_INSTRUMENTS.has(inst)),
    [detectedInstruments],
  );
  const hasNonGuitarInstruments = useMemo(
    () => detectedInstruments.some((inst) => !MUSCRIPTOR_GUITAR_INSTRUMENTS.has(inst)),
    [detectedInstruments],
  );

  useEffect(() => {
    setTrackFilter('both');
    setInstrumentFilter(
      hasGuitarInstruments && hasNonGuitarInstruments ? 'guitars' : 'all',
    );
  }, [midiTab?.createdAt, hasGuitarInstruments, hasNonGuitarInstruments]);

  const hasValidLoop = loop.a !== null && loop.b !== null && loop.b - loop.a >= 0.25;
  const loopDur = hasValidLoop && loop.a !== null && loop.b !== null ? loop.b - loop.a : 0;
  const needsFullMixForLoop = source !== 'full' && stems && loop.a !== null && loop.b !== null &&
    !stemRangeCovers(stems, loop.a, loop.b);
  const needsFullMixForSong = source !== 'full' && stems?.scope === 'loop';

  const hasDualTracks = useMemo(
    () =>
      Boolean(
        midiTab?.notes.some((n) => n.track === 'lead') ||
          midiTab?.notes.some((n) => n.track === 'rhythm'),
      ),
    [midiTab],
  );

  const quantizedBaseNotes = useMemo(() => {
    if (!midiTab) return [];
    const safeBpm = bpm || 120;
    return midiTab.notes
      .filter(
        (n) =>
          n.confidence >= confThreshold &&
          n.duration * 1000 >= minDurationMs,
      )
      .map((n) => ({
        ...n,
        start: clamp(
          quantizeNoteStart(n.start, beats, safeBpm, quantizeMode),
          midiTab.rangeStart,
          Math.max(n.start, midiTab.rangeEnd - n.duration),
        ),
      }))
      .sort((a, b) => a.start - b.start || a.midi - b.midi);
  }, [beats, bpm, confThreshold, midiTab, minDurationMs, quantizeMode]);

  const instrumentFilteredNotes = useMemo(() => {
    if (detectedInstruments.length === 0 || instrumentFilter === 'all') {
      return quantizedBaseNotes;
    }
    if (instrumentFilter === 'guitars') {
      return quantizedBaseNotes.filter(
        (n) => !n.instrument || MUSCRIPTOR_GUITAR_INSTRUMENTS.has(n.instrument),
      );
    }
    return quantizedBaseNotes.filter((n) => n.instrument === instrumentFilter);
  }, [detectedInstruments.length, instrumentFilter, quantizedBaseNotes]);

  const { leadCount, rhythmCount } = useMemo(() => {
    let lead = 0;
    let rhythm = 0;
    for (const n of instrumentFilteredNotes) {
      if (n.track === 'lead') lead++;
      else if (n.track === 'rhythm') rhythm++;
    }
    return { leadCount: lead, rhythmCount: rhythm };
  }, [instrumentFilteredNotes]);

  const visibleNotes = useMemo(() => {
    if (!hasDualTracks || trackFilter === 'both') return instrumentFilteredNotes;
    return instrumentFilteredNotes.filter((n) => n.track === trackFilter);
  }, [hasDualTracks, instrumentFilteredNotes, trackFilter]);

  const fretMap = useMemo(() => {
    if (!hasDualTracks) {
      return solveGuitarFretboard(visibleNotes, tuningId);
    }
    const leadMap = solveGuitarFretboard(
      visibleNotes.filter((n) => n.track !== 'rhythm'),
      tuningId,
    );
    const rhythmMap = solveGuitarFretboard(
      visibleNotes.filter((n) => n.track === 'rhythm'),
      tuningId,
    );
    const combined = new Map<string, { stringIdx: number; fret: number }>();
    for (const [id, pos] of leadMap) combined.set(id, pos);
    for (const [id, pos] of rhythmMap) combined.set(id, pos);
    return combined;
  }, [hasDualTracks, tuningId, visibleNotes]);

  const dualLabels: MidiDualTrackLabels = useMemo(
    () => ({
      lead: midiTab?.trackLabels?.lead ?? 'Guitar · Lead',
      rhythm: midiTab?.trackLabels?.rhythm ?? 'Guitar · Rhythm',
    }),
    [midiTab?.trackLabels],
  );

  const asciiPreview = useMemo(() => {
    if (!showAscii || !midiTab || !fretMap.size) return null;
    if (hasDualTracks && trackFilter === 'both') {
      const leadNotes = visibleNotes.filter((n) => n.track === 'lead');
      const rhythmNotes = visibleNotes.filter((n) => n.track === 'rhythm');
      const sections: string[] = [];
      if (leadNotes.length > 0) {
        sections.push(
          `=== ${dualLabels.lead} ===\n` +
            generateAsciiTab(
              leadNotes,
              fretMap,
              tuningId,
              midiTab.rangeStart,
              midiTab.rangeEnd,
              bpm,
            ),
        );
      }
      if (rhythmNotes.length > 0) {
        sections.push(
          `=== ${dualLabels.rhythm} ===\n` +
            generateAsciiTab(
              rhythmNotes,
              fretMap,
              tuningId,
              midiTab.rangeStart,
              midiTab.rangeEnd,
              bpm,
            ),
        );
      }
      return sections.join('\n\n');
    }
    return generateAsciiTab(
      visibleNotes,
      fretMap,
      tuningId,
      midiTab.rangeStart,
      midiTab.rangeEnd,
      bpm,
    );
  }, [
    showAscii,
    midiTab,
    fretMap,
    hasDualTracks,
    trackFilter,
    visibleNotes,
    dualLabels,
    tuningId,
    bpm,
  ]);

  useEffect(() => setCopyStatus('idle'), [asciiPreview]);
  useEffect(() => {
    if (copyStatus !== 'copied') return;
    const timer = window.setTimeout(() => setCopyStatus('idle'), 1800);
    return () => window.clearTimeout(timer);
  }, [copyStatus]);

  const rangeStart = midiTab?.rangeStart ?? 0;
  const rangeEnd = midiTab?.rangeEnd ?? 0;
  const spanDuration = Math.max(0.001, rangeEnd - rangeStart);
  const trackWidthPx = useMemo(() => {
    const lastTime = Array<number>(6).fill(-Infinity);
    let scale = 180;
    for (const note of visibleNotes) {
      const position = fretMap.get(note.id);
      if (!position) continue;
      const gap = note.start - lastTime[position.stringIdx];
      if (gap > 0) scale = Math.max(scale, 48 / gap);
      lastTime[position.stringIdx] = note.start;
    }
    return Math.max(760, Math.ceil(spanDuration * scale));
  }, [visibleNotes, fretMap, spanDuration]);
  const playheadInRange = currentTime >= rangeStart && currentTime <= rangeEnd;
  const playheadPx = playheadInRange
    ? ((currentTime - rangeStart) / spanDuration) * trackWidthPx
    : -1;
  const studioOpen = Boolean(midiTab && !progress && !isReconfiguring);
  const readViewport = useCallback(() => {
    const el = scrollContainerRef.current;
    if (el) setViewport({ left: el.scrollLeft, width: el.clientWidth });
  }, []);

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!studioOpen || !el) return;
    const observer = new ResizeObserver(readViewport);
    observer.observe(el);
    readViewport();
    return () => observer.disconnect();
  }, [studioOpen, readViewport, trackWidthPx]);

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el || playheadPx < 0) return;
    if (playheadPx < el.scrollLeft || playheadPx > el.scrollLeft + el.clientWidth - 16) {
      el.scrollLeft = Math.max(0, playheadPx - el.clientWidth * 0.2);
    }
  }, [playheadPx, studioOpen]);

  // Keep a margin for partially visible labels and long notes crossing the left edge.
  const { trackNotes, visibleBeats } = useMemo(() => {
    const secondsPerPixel = spanDuration / trackWidthPx;
    const from = rangeStart + Math.max(0, viewport.left - 100) * secondsPerPixel;
    const to = Math.min(rangeEnd, rangeStart + (viewport.left + viewport.width + 100) * secondsPerPixel);
    return {
      trackNotes: visibleNotes.filter(n => n.start <= to && n.start + n.duration >= from),
      visibleBeats: (beats ?? []).filter(b => b.isDownbeat && b.time >= from && b.time <= to),
    };
  }, [visibleNotes, beats, viewport, trackWidthPx, spanDuration, rangeStart, rangeEnd]);

  const selectedNote = useMemo(
    () =>
      visibleNotes.find((n) => n.id === selectedNoteId) ?? visibleNotes[0] ?? null,
    [selectedNoteId, visibleNotes],
  );

  const handleSelectNote = useCallback(
    (note: MidiNoteEvent) => {
      setSelectedNoteId(note.id);
      onSeek(note.start);
      playAuditionTone(note.midi + (note.bendSemitones > 0 ? note.bendSemitones : 0));
    },
    [onSeek],
  );

  const handleShiftString = useCallback(
    (dir: -1 | 1) => {
      if (!midiTab || !selectedNote) return;
      const pos = fretMap.get(selectedNote.id);
      if (!pos) return;
      const open = GUITAR_TUNINGS[tuningId].openMidi;
      let target = pos.stringIdx + dir;
      while (target >= 0 && target < 6) {
        const f = selectedNote.midi - open[target];
        if (f >= 0 && f <= 24) {
          const nextNotes = midiTab.notes.map((n) =>
            n.id === selectedNote.id ? { ...n, preferredString: target } : n,
          );
          onUpdateNotes(nextNotes);
          return;
        }
        target += dir;
      }
    },
    [fretMap, midiTab, onUpdateNotes, selectedNote, tuningId],
  );

  const handleNudgeMidi = useCallback(
    (delta: -1 | 1) => {
      if (!midiTab || !selectedNote) return;
      const nextMidi = clamp(selectedNote.midi + delta, 21, 108);
      const nextNotes = midiTab.notes.map((n) =>
        n.id === selectedNote.id ? { ...n, midi: nextMidi } : n,
      );
      onUpdateNotes(nextNotes);
      playAuditionTone(nextMidi);
    },
    [midiTab, onUpdateNotes, selectedNote],
  );

  const handleDeleteSelected = useCallback(() => {
    if (!midiTab || !selectedNote) return;
    const nextNotes = midiTab.notes.filter((n) => n.id !== selectedNote.id);
    setSelectedNoteId(null);
    onUpdateNotes(nextNotes);
  }, [midiTab, onUpdateNotes, selectedNote]);

  const handleToggleSelectedTrack = useCallback(() => {
    if (!midiTab || !selectedNote || !selectedNote.track) return;
    const nextTrack: MidiNoteTrack =
      selectedNote.track === 'lead' ? 'rhythm' : 'lead';
    const nextNotes = midiTab.notes.map((n) =>
      n.id === selectedNote.id ? { ...n, track: nextTrack } : n,
    );
    onUpdateNotes(nextNotes);
  }, [midiTab, onUpdateNotes, selectedNote]);

  // --- STATE 2: TRANSCRIBING PROGRESS ---
  if (progress) {
    const pct = Math.round(clamp(progress.progress, 0, 1) * 100);
    return (
      <div className="bg-[var(--bg-app)] border border-[var(--border-subtle)] rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Loader2 className="w-4 h-4 text-emerald-400 animate-spin" />
            <span className="text-sm font-semibold text-[var(--text-primary)]">
              Transcribing Audio to MIDI &amp; Guitar Tab
            </span>
            <span className="px-2 py-0.5 rounded text-[11px] font-mono bg-[var(--bg-card)] border border-[var(--border-subtle)] text-emerald-300">
              {formatEngineShort(engine)} ·{' '}
              {source === 'guitar-dual'
                ? 'DUAL LEAD + RHYTHM'
                : source === 'guitar-sub-a'
                  ? 'GUITAR SUB-A'
                  : source === 'guitar-sub-b'
                    ? 'GUITAR SUB-B'
                    : source.toUpperCase()}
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
            className="h-full bg-gradient-to-r from-[var(--accent-primary)] to-emerald-400 transition-[width] duration-150"
            style={{ width: `${Math.max(4, pct)}%` }}
          />
        </div>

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

  // --- STATE 1: SETUP ---
  if (!midiTab || isReconfiguring) {
    const activeEngineCache =
      engine === 'muscriptor-small'
        ? cachedMuscriptorModels.small
        : engine === 'muscriptor-medium'
          ? cachedMuscriptorModels.medium
          : cachedModel;
    const activeEngineLabel =
      engine === 'muscriptor-small'
        ? MUSCRIPTOR_MODEL_SPECS.small.label
        : engine === 'muscriptor-medium'
          ? MUSCRIPTOR_MODEL_SPECS.medium.label
          : BASIC_PITCH_MODEL_SPEC.label;
    const activeDownloadText =
      engine === 'muscriptor-small'
        ? `Downloads ${MUSCRIPTOR_MODEL_SPECS.small.approxLabel} · CC BY-NC 4.0`
        : engine === 'muscriptor-medium'
          ? `Downloads ${MUSCRIPTOR_MODEL_SPECS.medium.approxLabel} · CC BY-NC 4.0`
          : `Downloads ${BASIC_PITCH_MODEL_SPEC.approxLabel} · Apache-2.0`;
    const handleClearActiveModel = () => {
      if (engine === 'muscriptor-small') onClearMuscriptorModel('small');
      else if (engine === 'muscriptor-medium') onClearMuscriptorModel('medium');
      else onClearModel();
    };

    return (
      <div className="bg-[var(--bg-app)] border border-[var(--border-subtle)] rounded-xl p-4 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Music className="w-4 h-4 text-emerald-400" />
            <span className="text-sm font-semibold text-[var(--text-primary)]">
              Audio → MIDI &amp; Guitar Tab · {activeEngineLabel}
            </span>
            <span
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium border ${
                webGpuSupport.supported
                  ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-300'
                  : 'bg-amber-500/10 border-amber-500/35 text-amber-300'
              }`}
            >
              <Cpu className="w-3 h-3" />
              <span>
                {webGpuSupport.supported
                  ? webGpuSupport.hasShaderF16
                    ? 'WebGPU + FP16'
                    : 'WebGPU Ready'
                  : 'CPU WASM'}
              </span>
            </span>
            <span
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium border ${
                activeEngineCache.cached
                  ? 'bg-sky-500/10 border-sky-500/35 text-sky-300'
                  : 'bg-[var(--bg-card)] border-[var(--border-subtle)] text-[var(--text-muted)]'
              }`}
            >
              <HardDrive className="w-3 h-3" />
              <span>
                {activeEngineCache.cached
                  ? `Cached (${formatBytes(activeEngineCache.bytes)})`
                  : activeDownloadText}
              </span>
            </span>
          </div>

          <div className="flex items-center gap-2">
            {activeEngineCache.cached && (
              <button
                type="button"
                onClick={handleClearActiveModel}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs text-[var(--text-muted)] hover:text-rose-300 bg-[var(--bg-card)] border border-[var(--border-subtle)] hover:border-rose-500/40 transition cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Clear Model</span>
              </button>
            )}
            {isReconfiguring && midiTab && (
              <button
                type="button"
                onClick={onCancelReconfigure}
                className="px-2.5 py-1 rounded-lg text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] bg-[var(--bg-card)] border border-[var(--border-subtle)] cursor-pointer"
              >
                Back
              </button>
            )}
          </div>
        </div>

        {/* AI Engine & Instrument Conditioning Strip */}
        <div className="flex flex-col gap-2.5 bg-[var(--bg-card)] border border-[var(--border-subtle)] rounded-lg px-3 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-[var(--text-muted)]">Engine:</span>
              <div className="inline-flex flex-wrap rounded-lg bg-[var(--bg-app)] border border-[var(--border-subtle)] p-0.5 gap-0.5">
                {(
                  [
                    [
                      'basic-pitch',
                      'Basic Pitch (Fast · Bends)',
                      false,
                      cachedModel.cached,
                    ],
                    [
                      'muscriptor-small',
                      'MuScriptor Small (HQ)',
                      false,
                      cachedMuscriptorModels.small.cached,
                    ],
                    [
                      'muscriptor-medium',
                      'MuScriptor Medium (Best FP16)',
                      !webGpuSupport.hasShaderF16,
                      cachedMuscriptorModels.medium.cached,
                    ],
                  ] as const
                ).map(([engKey, label, unsupported, isCached]) => (
                  <button
                    key={engKey}
                    type="button"
                    disabled={unsupported}
                    onClick={() => onChangeEngine(engKey)}
                    title={
                      unsupported
                        ? 'Requires a browser/GPU supporting WebGPU shader-f16'
                        : label
                    }
                    className={`px-2.5 py-1 rounded-md text-xs font-medium transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                      engine === engKey
                        ? engKey === 'basic-pitch'
                          ? 'bg-emerald-400 text-slate-950 font-semibold'
                          : 'bg-[var(--accent-loop)] text-slate-950 font-semibold'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {label}
                    {isCached ? ' ✓' : ''}
                  </button>
                ))}
              </div>
            </div>

            <span className="text-[11px] text-[var(--text-muted)]">
              {engine === 'basic-pitch'
                ? 'Detects pitch bends smoothly; works best on isolated guitar.'
                : 'Instrument-aware Transformer (no bends); excels even on dense Full Mixes. Tip: test on an A–B Loop first (first chunk compiles WebGPU shaders).'}
            </span>
          </div>

          {engine !== 'basic-pitch' && (
            <div className="flex flex-wrap items-center gap-2 pt-1.5 border-t border-[var(--border-subtle)]/70">
              <span className="text-xs text-[var(--text-muted)]">Instrument:</span>
              <div className="inline-flex flex-wrap rounded-lg bg-[var(--bg-app)] border border-[var(--border-subtle)] p-0.5 gap-0.5">
                {MUSCRIPTOR_INSTRUMENT_PRESETS.map((spec) => (
                  <button
                    key={spec.id}
                    type="button"
                    onClick={() => onChangeInstrumentPreset(spec.id)}
                    className={`px-2 py-0.5 rounded-md text-[11px] font-medium transition cursor-pointer ${
                      instrumentPreset === spec.id
                        ? 'bg-amber-400 text-slate-950 font-semibold'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {spec.label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Source & Pitch Range Selectors */}
        <div className="flex flex-wrap items-center justify-between gap-3 bg-[var(--bg-card)] border border-[var(--border-subtle)] rounded-lg px-3 py-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-[var(--text-muted)]">Source:</span>
            <div className="inline-flex flex-wrap rounded-lg bg-[var(--bg-app)] border border-[var(--border-subtle)] p-0.5 gap-0.5">
              {(
                [
                  ...(guitarSplitSources?.enabled
                    ? [
                        [
                          'guitar-dual',
                          'Dual: Lead + Rhythm ★',
                          true,
                          !guitarSplitSources.ready,
                        ] as const,
                      ]
                    : []),
                  ['guitar', 'Guitar Stem ★', true, false],
                  ...(guitarSplitSources?.enabled
                    ? [
                        [
                          'guitar-sub-a',
                          guitarSplitSources.aLabel,
                          true,
                          !guitarSplitSources.ready,
                        ] as const,
                        [
                          'guitar-sub-b',
                          guitarSplitSources.bLabel,
                          true,
                          !guitarSplitSources.ready,
                        ] as const,
                      ]
                    : []),
                  ['bass', 'Bass Stem', true, false],
                  ['piano', 'Piano Stem', true, false],
                  ['full', 'Full Mix', false, false],
                ] as const
              ).map(([srcKey, label, needsStems, splitPending]) => {
                const disabled = (needsStems && !stems) || splitPending;
                const selected = source === srcKey;
                return (
                  <button
                    key={srcKey}
                    type="button"
                    disabled={disabled}
                    onClick={() => onChangeSource(srcKey)}
                    title={
                      !stems && needsStems
                        ? 'Separate AI Stems first for isolated guitar/bass/piano transcription'
                        : splitPending
                          ? 'Computing split guitar sub-tracks…'
                          : srcKey === 'guitar-dual'
                            ? 'Transcribes both Lead & Rhythm sub-tracks separately, deduplicates bleed, and exports 2-track MIDI'
                            : `Transcribe using ${label}`
                    }
                    className={`px-2.5 py-1 rounded-md text-xs font-medium transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                      selected
                        ? srcKey === 'guitar-dual'
                          ? 'bg-gradient-to-r from-amber-400 to-sky-400 text-slate-950 font-semibold'
                          : srcKey === 'guitar-sub-a'
                            ? 'bg-amber-400 text-slate-950 font-semibold'
                            : srcKey === 'guitar-sub-b'
                              ? 'bg-sky-400 text-slate-950 font-semibold'
                              : 'bg-emerald-400 text-slate-950 font-semibold'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-[var(--text-muted)]">Range:</span>
            <div className="inline-flex rounded-lg bg-[var(--bg-app)] border border-[var(--border-subtle)] p-0.5 gap-0.5">
              {(['guitar', 'bass', 'full'] as const).map((presetKey) => (
                <button
                  key={presetKey}
                  type="button"
                  onClick={() => onChangeRangePreset(presetKey)}
                  className={`px-2 py-1 rounded-md text-xs font-medium transition cursor-pointer ${
                    rangePreset === presetKey
                      ? 'bg-[var(--accent-primary)] text-slate-950 font-semibold'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {MIDI_PITCH_RANGES[presetKey].label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {errorMessage && (
          <div className="px-3 py-2 rounded-lg bg-rose-500/10 border border-rose-500/35 text-xs text-rose-300">
            {errorMessage}
          </div>
        )}

        {!isAudioReady && (
          <div className="px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/35 text-xs text-amber-200">
            Decoded PCM audio is required to transcribe MIDI &amp; Guitar Tab. Load an MP3, WAV, FLAC, M4A, or MP4/AAC track.
          </div>
        )}

        {/* Scope Cards: A-B Loop vs Full Song */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <button
            type="button"
            disabled={!isAudioReady || !hasValidLoop || Boolean(needsFullMixForLoop)}
            onClick={() => onTranscribe('loop')}
            className="text-left p-3.5 rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] hover:border-[var(--accent-loop)]/70 disabled:opacity-50 disabled:cursor-not-allowed transition cursor-pointer space-y-1.5"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-[var(--text-primary)]">
                <Scissors className="w-4 h-4 text-[var(--accent-loop)]" />
                <span>Transcribe A–B Loop</span>
              </span>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase bg-amber-500/15 text-amber-300 border border-amber-500/30">
                Fast
              </span>
            </div>
            <p className="text-xs text-[var(--text-muted)] leading-relaxed">
              {hasValidLoop && needsFullMixForLoop
                ? 'Use Full Mix or separate stems for this A–B loop.'
                : hasValidLoop && loop.a !== null && loop.b !== null
                ? `Transcribes ${formatTime(loop.a)} → ${formatTime(loop.b)} (${loopDur.toFixed(1)}s) to MIDI + 6-string tab with pitch bends.`
                : 'Set an A–B loop on the waveform to transcribe just the solo or riff you are practicing.'}
            </p>
          </button>

          <button
            type="button"
            disabled={!isAudioReady || duration <= 0 || needsFullMixForSong}
            onClick={() => onTranscribe('full')}
            className="text-left p-3.5 rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] hover:border-emerald-400/70 disabled:opacity-50 disabled:cursor-not-allowed transition cursor-pointer space-y-1.5"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-[var(--text-primary)]">
                <Waves className="w-4 h-4 text-emerald-400" />
                <span>Transcribe Full Song</span>
              </span>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-[var(--bg-app)] text-[var(--text-muted)] border border-[var(--border-subtle)]">
                {duration > 0 ? formatTime(duration) : 'Full track'}
              </span>
            </div>
            <p className="text-xs text-[var(--text-muted)] leading-relaxed">
              {needsFullMixForSong
                ? 'Use Full Mix or separate full-song stems.'
                : 'Converts the full track into an editable note roll and guitar tab saved on this device.'}
            </p>
          </button>
        </div>
      </div>
    );
  }

  // --- STATE 3: INTERACTIVE TAB + NOTE ROLL STUDIO ---
  const tuning = GUITAR_TUNINGS[tuningId];
  const minRollMidi = MIDI_PITCH_RANGES[midiTab.rangePreset].minMidi;
  const maxRollMidi = MIDI_PITCH_RANGES[midiTab.rangePreset].maxMidi;
  const rollSpan = Math.max(12, maxRollMidi - minRollMidi);

  return (
    <div className="bg-[var(--bg-app)] border border-[var(--border-subtle)] rounded-xl p-3.5 space-y-3">
      {/* Studio Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)] p-0.5">
            {(
              [
                ['both', 'Tab + Roll'],
                ['tab', 'Guitar Tab'],
                ['roll', 'Note Roll'],
              ] as const
            ).map(([vm, label]) => (
              <button
                key={vm}
                type="button"
                onClick={() => setViewMode(vm)}
                className={`px-2 py-0.5 rounded-md text-[11px] font-medium transition cursor-pointer ${
                  viewMode === vm
                    ? 'bg-emerald-400 text-slate-950 font-semibold'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div
            className="inline-flex items-center gap-1.5 bg-[var(--bg-card)] border border-[var(--border-subtle)] rounded-lg px-2 py-1 text-[11px] text-[var(--text-muted)]"
            title="Filter out low-confidence overtone ghost notes live without re-running AI"
          >
            <span>Conf ≥</span>
            <input
              type="range"
              min={0.22}
              max={0.85}
              step={0.03}
              value={confThreshold}
              onChange={(e) => setConfThreshold(Number(e.target.value))}
              className="w-16 accent-emerald-400 cursor-pointer"
              aria-label="MIDI confidence threshold"
            />
            <span className="font-mono text-[var(--text-primary)] w-8">
              {confThreshold.toFixed(2)}
            </span>
          </div>

          <div
            className="inline-flex items-center gap-1.5 bg-[var(--bg-card)] border border-[var(--border-subtle)] rounded-lg px-2 py-1 text-[11px] text-[var(--text-muted)]"
            title="Hide very brief pick-noise transients"
          >
            <span>Min</span>
            <input
              type="range"
              min={30}
              max={180}
              step={10}
              value={minDurationMs}
              onChange={(e) => setMinDurationMs(Number(e.target.value))}
              className="w-14 accent-[var(--accent-primary)] cursor-pointer"
              aria-label="Minimum note duration in milliseconds"
            />
            <span className="font-mono text-[var(--text-primary)] w-9">
              {minDurationMs}ms
            </span>
          </div>

          <div
            className="inline-flex rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)] p-0.5"
            title="Quantize note positions to detected beats"
          >
            {(['1/16', '1/8', 'off'] as const).map((qm) => (
              <button
                key={qm}
                type="button"
                onClick={() => setQuantizeMode(qm)}
                className={`px-2 py-0.5 rounded-md text-[11px] font-mono transition cursor-pointer ${
                  quantizeMode === qm
                    ? 'bg-[var(--accent-primary)] text-slate-950 font-semibold'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                {qm === 'off' ? 'Raw' : qm}
              </button>
            ))}
          </div>

          <select
            value={tuningId}
            onChange={(e) => setTuningId(e.target.value as GuitarTuningId)}
            className="bg-[var(--bg-card)] border border-[var(--border-subtle)] rounded-lg px-2 py-1 text-[11px] font-mono text-[var(--text-primary)] focus:outline-none cursor-pointer"
            aria-label="Guitar tuning"
          >
            {(Object.keys(GUITAR_TUNINGS) as GuitarTuningId[]).map((tid) => (
              <option key={tid} value={tid}>
                {GUITAR_TUNINGS[tid].label}
              </option>
            ))}
          </select>

          {hasDualTracks && (
            <div
              className="inline-flex rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)] p-0.5 gap-0.5"
              title="Filter between combined Lead + Rhythm or view each track separately"
            >
              {(
                [
                  ['both', `Both (${instrumentFilteredNotes.length})`],
                  ['lead', `Lead (${leadCount})`],
                  ['rhythm', `Rhythm (${rhythmCount})`],
                ] as const
              ).map(([fk, label]) => (
                <button
                  key={fk}
                  type="button"
                  onClick={() => setTrackFilter(fk)}
                  className={`px-2 py-0.5 rounded-md text-[11px] font-medium transition cursor-pointer ${
                    trackFilter === fk
                      ? fk === 'lead'
                        ? 'bg-amber-400 text-slate-950 font-semibold'
                        : fk === 'rhythm'
                          ? 'bg-sky-400 text-slate-950 font-semibold'
                          : 'bg-slate-200 text-slate-950 font-semibold'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          {detectedInstruments.length > 0 && (
            <div
              className="inline-flex flex-wrap rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)] p-0.5 gap-0.5"
              title="Filter detected MuScriptor instrument tracks"
            >
              {hasGuitarInstruments && hasNonGuitarInstruments && (
                <button
                  type="button"
                  onClick={() => setInstrumentFilter('guitars')}
                  className={`px-2 py-0.5 rounded-md text-[11px] font-medium transition cursor-pointer ${
                    instrumentFilter === 'guitars'
                      ? 'bg-amber-400 text-slate-950 font-semibold'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  Guitars ★
                </button>
              )}
              <button
                type="button"
                onClick={() => setInstrumentFilter('all')}
                className={`px-2 py-0.5 rounded-md text-[11px] font-medium transition cursor-pointer ${
                  instrumentFilter === 'all'
                    ? 'bg-emerald-400 text-slate-950 font-semibold'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                All ({quantizedBaseNotes.length})
              </button>
              {detectedInstruments.length > 1 &&
                detectedInstruments.map((inst) => (
                  <button
                    key={inst}
                    type="button"
                    onClick={() => setInstrumentFilter(inst)}
                    className={`px-2 py-0.5 rounded-md text-[11px] font-medium transition cursor-pointer ${
                      instrumentFilter === inst
                        ? 'bg-sky-400 text-slate-950 font-semibold'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {formatMuscriptorInstrumentName(inst)}
                  </button>
                ))}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={visibleNotes.length === 0}
            onClick={() =>
              downloadMidiFile(
                visibleNotes,
                bpm || 120,
                trackTitle,
                rangeStart,
                midiTab.trackLabels,
              )
            }
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-[var(--accent-primary)] text-slate-950 hover:opacity-90 disabled:opacity-40 cursor-pointer"
            title={
              hasDualTracks && trackFilter === 'both'
                ? 'Download 2-track SMF Type-1 MIDI (Lead + Rhythm)'
                : 'Download filtered notes & pitch bends as Standard MIDI (.mid)'
            }
          >
            <Download className="w-3 h-3" />
            <span>{hasDualTracks && trackFilter === 'both' ? '2-Track .MID' : '.MID'}</span>
          </button>

          <button
            type="button"
            disabled={fretMap.size === 0}
            onClick={() => setShowAscii(true)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-emerald-400 text-slate-950 hover:opacity-90 disabled:opacity-40 cursor-pointer"
          >
            <FileCode2 className="w-3 h-3" />
            <span>ASCII Tab</span>
          </button>

          <button
            type="button"
            onClick={onStartReconfigure}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--text-primary)] hover:border-slate-500 cursor-pointer"
          >
            <RefreshCw className="w-3 h-3" />
            <span>Re-run</span>
          </button>

          <button
            type="button"
            onClick={onClearMidiTab}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-rose-300 hover:border-rose-500/40 cursor-pointer"
          >
            <Trash2 className="w-3 h-3" />
            <span>Clear</span>
          </button>
        </div>
      </div>

      {/* Scrollable Horizontal Viewport Syncing Tab + Note Roll */}
      <div className="rounded-xl border border-[var(--border-subtle)] bg-[#0d121c] overflow-hidden">
        <div className="px-3 py-1.5 bg-[var(--bg-card)] border-b border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
          <div className="flex items-center gap-2">
            <span className="font-semibold text-[var(--text-primary)]">
              {midiTab.scope === 'loop'
                ? `Loop (${formatTime(rangeStart)} → ${formatTime(rangeEnd)})`
                : 'Full Song'}
            </span>
            <span className="font-mono">
              {visibleNotes.length} / {midiTab.notes.length} notes ·{' '}
              {formatEngineShort(midiTab.engine)} ·{' '}
              {midiTab.source === 'guitar-dual'
                ? 'DUAL LEAD + RHYTHM'
                : midiTab.source === 'guitar-sub-a'
                  ? 'GUITAR SUB-A'
                  : midiTab.source === 'guitar-sub-b'
                    ? 'GUITAR SUB-B'
                    : midiTab.source.toUpperCase()}{' '}
              · {midiTab.backend.toUpperCase()}
              {midiTab.dedupedCount && midiTab.dedupedCount > 0
                ? ` · ${midiTab.dedupedCount} bleed deduped`
                : ''}
            </span>
          </div>
          {visibleNotes.length > fretMap.size && (
            <span className="text-amber-300">
              {visibleNotes.length - fretMap.size} of {visibleNotes.length} notes fit only in the roll and MIDI.
              This tuning has six strings and a 24-fret limit.
            </span>
          )}
        </div>

        <div className="flex">
          {/* Sticky Left Labels Column */}
          <div className="w-9 shrink-0 bg-[#101724] border-r border-[var(--border-subtle)] flex flex-col">
            {viewMode !== 'roll' && (
              <div className="pt-[18px] pb-2 flex flex-col">
                {tuning.stringNames.map((sName, idx) => (
                  <div
                    key={idx}
                    className="h-6 flex items-center justify-center font-mono text-[11px] font-bold text-[var(--text-muted)]"
                  >
                    {sName}
                  </div>
                ))}
              </div>
            )}
            {viewMode !== 'tab' && (
              <div
                className={`h-[116px] flex flex-col justify-between py-1.5 text-center font-mono text-[9px] text-[var(--text-muted)] ${
                  viewMode === 'both' ? 'border-t border-[var(--border-subtle)]' : ''
                }`}
              >
                <span>{midiToNoteName(maxRollMidi)}</span>
                <span>{midiToNoteName(Math.round((maxRollMidi + minRollMidi) / 2))}</span>
                <span>{midiToNoteName(minRollMidi)}</span>
              </div>
            )}
          </div>

          {/* Synchronized Horizontally Scrollable Track */}
          <div
            ref={scrollContainerRef}
            onScroll={readViewport}
            className="flex-1 overflow-x-auto overflow-y-hidden"
          >
            <div className="relative" style={{ width: trackWidthPx }}>
              {/* 6-String Guitar Tab Track */}
              {viewMode !== 'roll' && (
                <div className="relative h-[170px]">
                  {Array.from({ length: 6 }, (_, s) => (
                    <div
                      key={s}
                      className="absolute left-0 right-0 h-px bg-slate-400/20 pointer-events-none"
                      style={{ top: 30 + s * 24 }}
                    />
                  ))}

                  {visibleBeats.map((b, idx) => {
                      const bx = ((b.time - rangeStart) / spanDuration) * trackWidthPx;
                      return (
                        <div key={`bar-${idx}`}>
                          <div
                            className="absolute top-4 bottom-2 w-px bg-amber-400/35 pointer-events-none"
                            style={{ left: bx }}
                          />
                          <span
                            className="absolute top-0.5 font-mono text-[10px] text-[var(--text-muted)] pointer-events-none"
                            style={{ left: bx + 3 }}
                          >
                            B{b.barNumber}
                          </span>
                        </div>
                      );
                    })}

                  {trackNotes.map((n) => {
                    const pos = fretMap.get(n.id);
                    if (!pos) return null;
                    const x = clamp(
                      ((n.start - rangeStart) / spanDuration) * trackWidthPx,
                      12,
                      trackWidthPx - 12,
                    );
                    const y = 30 + pos.stringIdx * 24;
                    const isSelected = selectedNote?.id === n.id;
                    const isActiveNow =
                      currentTime >= n.start && currentTime <= n.start + n.duration;
                    const label =
                      n.bendSemitones > 0
                        ? `${pos.fret}b${pos.fret + n.bendSemitones}`
                        : String(pos.fret);

                    return (
                      <button
                        key={n.id}
                        type="button"
                        onClick={() => handleSelectNote(n)}
                        style={{ left: x, top: y }}
                        title={`${n.track ? `[${n.track === 'lead' ? 'Lead' : 'Rhythm'}] ` : ''}${midiToNoteName(n.midi)} · Str ${pos.stringIdx + 1} Fret ${pos.fret} (${Math.round(n.confidence * 100)}%)`}
                        className={`absolute -translate-x-1/2 -translate-y-1/2 min-w-[22px] h-[19px] px-1 rounded border font-mono text-[11px] font-bold flex items-center justify-center cursor-pointer transition ${
                          isActiveNow
                            ? 'bg-emerald-400 border-emerald-300 text-slate-950 z-10'
                            : isSelected
                              ? 'bg-emerald-500/25 border-emerald-400 text-emerald-100 ring-2 ring-emerald-400/25 z-10'
                              : hasDualTracks && n.track === 'lead'
                                ? n.confidence < 0.5
                                  ? 'bg-[#1f1a10] border-dashed border-amber-400/70 text-amber-200 opacity-80 hover:border-amber-300'
                                  : 'bg-[#221b0f] border-amber-400/80 text-amber-100 hover:border-amber-300'
                                : hasDualTracks && n.track === 'rhythm'
                                  ? n.confidence < 0.5
                                    ? 'bg-[#101c2a] border-dashed border-sky-400/65 text-sky-200 opacity-80 hover:border-sky-300'
                                    : 'bg-[#111e2d] border-sky-400/75 text-sky-100 hover:border-sky-300'
                                  : n.bendSemitones > 0
                                    ? 'bg-[#162032] border-amber-400/70 text-amber-200 hover:border-emerald-400'
                                    : n.confidence < 0.5
                                      ? 'bg-[#162032] border-dashed border-slate-500 text-slate-300 opacity-75 hover:border-emerald-400'
                                      : 'bg-[#162032] border-slate-600 text-[var(--text-primary)] hover:border-emerald-400'
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* MIDI Note Roll + Pitch Bend Track */}
              {viewMode !== 'tab' && (
                <div
                  className={`relative h-[116px] bg-[#0b1019] ${
                    viewMode === 'both' ? 'border-t border-[var(--border-subtle)]' : ''
                  }`}
                >
                  {trackNotes.map((n) => {
                    const left = clamp(
                      ((n.start - rangeStart) / spanDuration) * trackWidthPx,
                      0,
                      trackWidthPx - 6,
                    );
                    const width = Math.max(
                      6,
                      (n.duration / spanDuration) * trackWidthPx,
                    );
                    const normY = clamp((n.midi - minRollMidi) / rollSpan, 0, 1);
                    const top = Math.round(100 - normY * 90);
                    const isSelected = selectedNote?.id === n.id;
                    const isActiveNow =
                      currentTime >= n.start && currentTime <= n.start + n.duration;

                    return (
                      <button
                        key={`r-${n.id}`}
                        type="button"
                        onClick={() => handleSelectNote(n)}
                        style={{ left, width, top }}
                        title={`${n.track ? `[${n.track === 'lead' ? 'Lead' : 'Rhythm'}] ` : ''}${midiToNoteName(n.midi)} (${Math.round(n.confidence * 100)}%)`}
                        className={`absolute h-2.5 rounded-sm border cursor-pointer ${
                          isActiveNow
                            ? 'bg-emerald-400 border-emerald-200 z-10'
                            : isSelected
                              ? 'bg-emerald-500/60 border-emerald-300 z-10'
                              : hasDualTracks && n.track === 'lead'
                                ? n.confidence < 0.5
                                  ? 'bg-amber-400/30 border-dashed border-amber-300/80'
                                  : 'bg-amber-400/55 border-amber-300/90 hover:bg-amber-400/75'
                                : hasDualTracks && n.track === 'rhythm'
                                  ? n.confidence < 0.5
                                    ? 'bg-sky-400/25 border-dashed border-sky-400/70'
                                    : 'bg-sky-400/45 border-sky-400/85 hover:bg-sky-400/70'
                                  : n.confidence < 0.5
                                    ? 'bg-amber-500/30 border-dashed border-amber-400/75'
                                    : 'bg-sky-400/45 border-sky-400/85 hover:bg-sky-400/70'
                        }`}
                      >
                        {n.bendSemitones > 0 && (
                          <span className="pointer-events-none absolute left-1/3 right-0.5 -top-1.5 h-1.5 border-t-2 border-amber-400 rounded-t-full" />
                        )}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Continuous Playhead Line across Tab + Roll */}
              {playheadInRange && playheadPx >= 0 && (
                <div
                  className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-slate-100/90 z-20"
                  style={{ left: playheadPx }}
                />
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Selected Note Quick-Edit Bar */}
      {selectedNote && (() => {
        const pos = fretMap.get(selectedNote.id);
        const sName = pos ? tuning.stringNames[pos.stringIdx] : '?';
        return (
          <div className="bg-[var(--bg-card)] border border-emerald-500/40 rounded-lg px-3 py-2 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/35 text-emerald-200 font-mono font-semibold">
                {midiToNoteName(selectedNote.midi)} (MIDI {selectedNote.midi})
              </span>
              {selectedNote.instrument && (
                <span className="px-2 py-0.5 rounded bg-amber-500/10 border border-amber-400/35 text-amber-200 font-mono text-[11px]">
                  {formatMuscriptorInstrumentName(selectedNote.instrument)}
                </span>
              )}
              {selectedNote.track && (
                <span
                  className={`px-2 py-0.5 rounded border font-mono text-[11px] font-semibold ${
                    selectedNote.track === 'lead'
                      ? 'bg-amber-500/15 border-amber-400/45 text-amber-200'
                      : 'bg-sky-500/15 border-sky-400/45 text-sky-200'
                  }`}
                >
                  {selectedNote.track === 'lead' ? 'Lead Track' : 'Rhythm Track'}
                </span>
              )}
              {pos && (
                <span className="px-2 py-0.5 rounded bg-[var(--bg-app)] border border-[var(--border-subtle)] font-mono text-[var(--text-primary)]">
                  String {pos.stringIdx + 1} ({sName}) · Fret {pos.fret}
                </span>
              )}
              <span className="font-mono text-[var(--text-muted)]">
                Conf {Math.round(selectedNote.confidence * 100)}%
                {selectedNote.bendSemitones > 0
                  ? ` · Bend +${selectedNote.bendSemitones} st`
                  : ` · ${Math.round(selectedNote.duration * 1000)} ms`}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {selectedNote.track && (
                <button
                  type="button"
                  onClick={handleToggleSelectedTrack}
                  className={`px-2 py-1 rounded text-[11px] font-medium border cursor-pointer ${
                    selectedNote.track === 'lead'
                      ? 'bg-sky-500/10 border-sky-400/45 text-sky-200 hover:bg-sky-500/20'
                      : 'bg-amber-500/10 border-amber-400/45 text-amber-200 hover:bg-amber-500/20'
                  }`}
                  title="Reassign this note to the other guitar track"
                >
                  {selectedNote.track === 'lead' ? 'Move to Rhythm' : 'Move to Lead'}
                </button>
              )}
              <button
                type="button"
                onClick={() => handleShiftString(-1)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] bg-[var(--bg-app)] border border-[var(--border-subtle)] text-[var(--text-primary)] hover:border-emerald-400 cursor-pointer"
                title="Move same note pitch to a higher string"
              >
                <ArrowUp className="w-3 h-3" />
                <span>String</span>
              </button>
              <button
                type="button"
                onClick={() => handleShiftString(1)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] bg-[var(--bg-app)] border border-[var(--border-subtle)] text-[var(--text-primary)] hover:border-emerald-400 cursor-pointer"
                title="Move same note pitch to a lower string"
              >
                <ArrowDown className="w-3 h-3" />
                <span>String</span>
              </button>
              <button
                type="button"
                onClick={() => handleNudgeMidi(-1)}
                className="px-2 py-1 rounded text-[11px] font-mono bg-[var(--bg-app)] border border-[var(--border-subtle)] text-[var(--text-primary)] hover:border-slate-500 cursor-pointer"
              >
                Fret -1
              </button>
              <button
                type="button"
                onClick={() => handleNudgeMidi(1)}
                className="px-2 py-1 rounded text-[11px] font-mono bg-[var(--bg-app)] border border-[var(--border-subtle)] text-[var(--text-primary)] hover:border-slate-500 cursor-pointer"
              >
                Fret +1
              </button>
              <button
                type="button"
                onClick={() =>
                  playAuditionTone(
                    selectedNote.midi +
                      (selectedNote.bendSemitones > 0 ? selectedNote.bendSemitones : 0),
                  )
                }
                className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-semibold bg-[var(--accent-primary)] text-slate-950 hover:opacity-90 cursor-pointer"
              >
                <Volume2 className="w-3 h-3" />
                <span>Audition</span>
              </button>
              <button
                type="button"
                onClick={handleDeleteSelected}
                className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] bg-[var(--bg-app)] border border-rose-500/40 text-rose-300 hover:bg-rose-500/15 cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
                <span>Delete</span>
              </button>
            </div>
          </div>
        );
      })()}

      {/* Inline Copyable ASCII Tab Preview Drawer */}
      {asciiPreview !== null && (
        <div className="bg-[var(--bg-card)] border border-emerald-500/40 rounded-lg p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[var(--text-primary)]">
              ASCII Guitar Tab ({tuning.label})
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(asciiPreview);
                    setCopyStatus('copied');
                  } catch {
                    setCopyStatus('failed');
                  }
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-semibold bg-emerald-400 text-slate-950 cursor-pointer"
              >
                {copyStatus === 'copied' ? (
                  <Check className="w-3 h-3" />
                ) : (
                  <Copy className="w-3 h-3" />
                )}
                <span>{copyStatus === 'copied' ? 'Copied!' : 'Copy'}</span>
              </button>
              <button
                type="button"
                onClick={() => setShowAscii(false)}
                className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                aria-label="Close ASCII tab preview"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
          {copyStatus === 'failed' && (
            <p role="alert" className="text-xs text-amber-300">
              Clipboard unavailable. Select the tab below and copy it manually.
            </p>
          )}
          <pre className="p-2.5 rounded bg-[var(--bg-app)] border border-[var(--border-subtle)] font-mono text-[11px] text-slate-200 overflow-x-auto max-h-56 leading-relaxed">
            {asciiPreview}
          </pre>
        </div>
      )}
    </div>
  );
});
