import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, FileAudio, FolderOpen, Upload } from 'lucide-react';
import { HtmlMediaAudioEngine, type StretchMode } from './audio/engine';
import {
  AnalysisCancelledError,
  AnalysisRunner,
} from './audio/analysisRunner';
import { sanitizeEqSettings, type EqSettings } from './audio/eqPresets';
import { GuitarSplitRunner } from './audio/guitarSplitRunner';
import { MidiTabCancelledError, MidiTabRunner } from './audio/midiTabRunner';
import { mixStemsIntoBaseBuffer, stemRangeCovers } from './audio/stemMixer';
import {
  StemsCancelledError,
  StemsRunner,
  detectWebGpuSupport,
  type WebGpuSupportInfo,
} from './audio/stemsRunner';
import {
  DEFAULT_BAR_COUNT,
  downsampleChannelData,
  extractWaveformPeaks,
  generateFallbackPeaks,
} from './audio/waveform';
import { downloadNamedAudioWav, downloadStemWav } from './audio/wavExport';
import { ChordsBeatsPanel } from './components/ChordsBeatsPanel';
import { EqFilterPanel } from './components/EqFilterPanel';
import { GlobalMemoPanel } from './components/GlobalMemoPanel';
import { Header, type SaveStatus } from './components/Header';
import { MidiTabPanel } from './components/MidiTabPanel';
import { Modals, type ActiveModalType } from './components/Modals';
import { ProjectsDrawer } from './components/ProjectsDrawer';
import { StemsPanel } from './components/StemsPanel';
import { TimestampLabelsPanel } from './components/TimestampLabelsPanel';
import { TransportBar } from './components/TransportBar';
import { WaveformCanvas } from './components/WaveformCanvas';
import {
  clearAllData,
  deleteProject,
  deleteProjectAnalysis,
  deleteProjectMidiTab,
  deleteProjectStems,
  getProjectAnalysis,
  getProjectMedia,
  getProjectMidiTab,
  getProjectStems,
  getTotalMediaBytes,
  getTotalStemBytes,
  listProjects,
  saveProject,
  saveProjectAnalysis,
  saveProjectMedia,
  saveProjectMidiTab,
  saveProjectStems,
} from './storage/db';
import {
  clearCachedAnalysisModels,
  clearCachedBasicPitchModel,
  clearCachedModels,
  clearCachedMuscriptorModels,
  getAllCachedModelsInfo,
  getCachedAnalysisModelsInfo,
  getCachedBasicPitchInfo,
  getCachedMuscriptorModelsInfo,
  getPreferredModelPrecision,
  setPreferredModelPrecision,
  type AnalysisModelKey,
  type CachedAnalysisModelInfo,
  type CachedBasicPitchInfo,
  type CachedModelInfo,
  type CachedMuscriptorModelsInfo,
} from './storage/opfsModelCache';
import {
  computeAgreementPct,
  formatChordDisplay,
  simplifyChordLabel,
  type AnalysisAudioSource,
  type AnalysisMode,
  type AnalysisProgress,
  type BeatSnapMode,
  type ChordDisplayMode,
  type StoredProjectAnalysis,
} from './types/analysis';
import type {
  MidiNoteEvent,
  MidiPitchRangePreset,
  MidiTabProgress,
  MidiTabScope,
  MidiTabSource,
  MidiTranscriptionEngine,
  MuscriptorInstrumentPreset,
  StoredProjectMidiTab,
} from './types/midiTab';
import {
  PROJECT_SCHEMA_VERSION,
  createDefaultEqSettings,
  createEmptyLoop,
  createEmptyMemo,
  type LoopRegion,
  type ProjectRecord,
  type SongMemo,
} from './types/project';
import {
  createDefaultGuitarSplitState,
  createDefaultStemMixerState,
  getEffectiveGuitarSubGains,
  getEffectiveStemGains,
  getGuitarSplitLabels,
  isUnityStemMix,
  serializeGuitarSplitParams,
  type ComputedGuitarSplit,
  type GuitarPanAnalysis,
  type GuitarSubStemId,
  type StemId,
  type StemMixerState,
  type StemModelPrecision,
  type StemScope,
  type StemSeparationProgress,
  type StoredProjectStems,
  type WaveformSource,
} from './types/stems';
import { computeFileFingerprint } from './utils/fingerprint';
import { downloadProjectJson, parseImportedProjectJson } from './utils/projectJson';
import {
  clamp,
  detectFormatBadge,
  formatBytes,
  formatTime,
  isLikelyVideoFile,
  isSupportedMediaFile,
} from './utils/time';

function normalizeProjectRecord(proj: ProjectRecord): ProjectRecord {
  return {
    ...proj,
    pitchSemitones: typeof proj.pitchSemitones === 'number' ? clamp(Math.round(proj.pitchSemitones), -12, 12) : 0,
    eq: sanitizeEqSettings(proj.eq),
  };
}

function overlayLoopPeaks(
  basePeaks: number[],
  loopPeaks: number[],
  duration: number,
  rangeStart: number,
  rangeEnd: number,
): number[] {
  if (
    basePeaks.length === 0 ||
    loopPeaks.length === 0 ||
    duration <= 0 ||
    rangeEnd <= rangeStart
  ) {
    return basePeaks;
  }
  const out = [...basePeaks];
  const n = out.length;
  for (let i = 0; i < n; i++) {
    const t = ((i + 0.5) / n) * duration;
    if (t >= rangeStart && t <= rangeEnd) {
      const frac = clamp((t - rangeStart) / (rangeEnd - rangeStart), 0, 1);
      const srcIdx = Math.min(loopPeaks.length - 1, Math.floor(frac * loopPeaks.length));
      out[i] = loopPeaks[srcIdx];
    }
  }
  return out;
}

export default function App() {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const engineRef = useRef<HtmlMediaAudioEngine | null>(null);
  const stemsRunnerRef = useRef<StemsRunner | null>(null);
  const guitarSplitRunnerRef = useRef<GuitarSplitRunner | null>(null);
  const guitarSplitDebounceRef = useRef<number | null>(null);
  const guitarSplitSeqRef = useRef(0);
  const analysisRunnerRef = useRef<AnalysisRunner | null>(null);
  const midiTabRunnerRef = useRef<MidiTabRunner | null>(null);
  const midiMediaVersionRef = useRef(0);
  const midiJobRef = useRef<symbol | null>(null);
  const mixerThrottleRef = useRef<number | null>(null);
  const jsonInputRef = useRef<HTMLInputElement | null>(null);
  const emptyFileInputRef = useRef<HTMLInputElement | null>(null);
  const autosaveTimerRef = useRef<number | null>(null);
  const lastTimePersistRef = useRef<number>(0);

  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [activeProject, setActiveProject] = useState<ProjectRecord | null>(null);
  const activeProjectRef = useRef<ProjectRecord | null>(null);
  activeProjectRef.current = activeProject;

  const [isHydrating, setIsHydrating] = useState(true);
  const [hasMediaBlob, setHasMediaBlob] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const currentTimeRef = useRef<number>(0);
  currentTimeRef.current = currentTime;
  const [duration, setDuration] = useState(0);
  const [hasVideo, setHasVideo] = useState(false);
  const [showVideo, setShowVideo] = useState(false);
  const [stretchMode, setStretchMode] = useState<StretchMode>('native');
  const [isEqOpen, setIsEqOpen] = useState(false);
  const [isStemsOpen, setIsStemsOpen] = useState(false);
  const [isAnalysisOpen, setIsAnalysisOpen] = useState(false);
  const [isDecodingWaveform, setIsDecodingWaveform] = useState(false);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('saved');
  const [totalStorageBytes, setTotalStorageBytes] = useState(0);

  // Stems state
  const [projectStems, setProjectStems] = useState<StoredProjectStems | null>(null);
  const [stemMixer, setStemMixer] = useState<StemMixerState>(() =>
    createDefaultStemMixerState(),
  );
  const stemMixerRef = useRef<StemMixerState>(stemMixer);
  stemMixerRef.current = stemMixer;
  const [appliedStemMixer, setAppliedStemMixer] = useState<StemMixerState>(() =>
    createDefaultStemMixerState(),
  );
  const [stemPrecision, setStemPrecision] = useState<StemModelPrecision>(() =>
    getPreferredModelPrecision(),
  );
  const [cachedModels, setCachedModels] = useState<
    Record<StemModelPrecision, CachedModelInfo>
  >({
    fp16: { precision: 'fp16', cached: false, bytes: 0 },
    fp32: { precision: 'fp32', cached: false, bytes: 0 },
  });
  const [webGpuSupport, setWebGpuSupport] = useState<WebGpuSupportInfo>({
    supported: false,
  });
  const [stemProgress, setStemProgress] = useState<StemSeparationProgress | null>(null);
  const [stemError, setStemError] = useState<string | null>(null);
  const [waveformSource, setWaveformSource] = useState<WaveformSource>('full');
  const [guitarPanAnalysis, setGuitarPanAnalysis] = useState<GuitarPanAnalysis | null>(null);
  const [guitarSubStems, setGuitarSubStems] = useState<ComputedGuitarSplit | null>(null);
  const [isSplittingGuitar, setIsSplittingGuitar] = useState(false);

  // Auto Chords & Beats analysis state
  const [projectAnalysis, setProjectAnalysis] = useState<StoredProjectAnalysis | null>(
    null,
  );
  const [analysisMode, setAnalysisMode] = useState<AnalysisMode>('hybrid');
  const [analysisSource, setAnalysisSource] = useState<AnalysisAudioSource>('full');
  const [analysisSnap, setAnalysisSnap] = useState<BeatSnapMode>('beat');
  const [analysisProgress, setAnalysisProgress] = useState<AnalysisProgress | null>(
    null,
  );
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [isReanalyzing, setIsReanalyzing] = useState(false);
  const [cachedAnalysisModels, setCachedAnalysisModels] = useState<
    Record<AnalysisModelKey, CachedAnalysisModelInfo>
  >({
    beatThis: { key: 'beatThis', cached: false, bytes: 0 },
    btcChords: { key: 'btcChords', cached: false, bytes: 0 },
  });
  const [chordDisplay, setChordDisplay] = useState<ChordDisplayMode>('extended');
  const [showBeatGrid, setShowBeatGrid] = useState(true);
  const [showChordLane, setShowChordLane] = useState(true);

  const [isMidiTabOpen, setIsMidiTabOpen] = useState(false);
  const [projectMidiTab, setProjectMidiTab] = useState<StoredProjectMidiTab | null>(null);
  const [midiSourceChoice, setMidiSourceChoice] = useState<MidiTabSource | null>(null);
  const midiSource = useMemo<MidiTabSource>(() => {
    if (!projectStems) return 'full';
    const choice = midiSourceChoice ?? 'guitar';
    if (
      (choice === 'guitar-dual' ||
        choice === 'guitar-sub-a' ||
        choice === 'guitar-sub-b') &&
      (!stemMixer.guitarSplit?.enabled || !guitarSubStems)
    ) {
      return 'guitar';
    }
    return choice;
  }, [guitarSubStems, midiSourceChoice, projectStems, stemMixer.guitarSplit?.enabled]);
  const [midiRangePreset, setMidiRangePreset] = useState<MidiPitchRangePreset>('guitar');
  const [midiEngine, setMidiEngine] = useState<MidiTranscriptionEngine>('basic-pitch');
  const [muscriptorPreset, setMuscriptorPreset] =
    useState<MuscriptorInstrumentPreset>('all-guitars');
  const [isMidiAudioReady, setIsMidiAudioReady] = useState(false);
  const [midiProgress, setMidiProgress] = useState<MidiTabProgress | null>(null);
  const [midiError, setMidiError] = useState<string | null>(null);
  const [isMidiReconfiguring, setIsMidiReconfiguring] = useState(false);
  const [cachedBasicPitch, setCachedBasicPitch] = useState<CachedBasicPitchInfo>({
    cached: false,
    bytes: 0,
  });
  const [cachedMuscriptorModels, setCachedMuscriptorModels] =
    useState<CachedMuscriptorModelsInfo>({
      small: { cached: false, bytes: 0 },
      medium: { cached: false, bytes: 0 },
    });

  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [modal, setModal] = useState<ActiveModalType>(null);
  const [pendingRemoveId, setPendingRemoveId] = useState<string | null>(null);
  const [windowDragOver, setWindowDragOver] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2600);
  }, []);

  const refreshStorageStats = useCallback(async () => {
    try {
      const [rows, mediaBytes, stemBytes] = await Promise.all([
        listProjects(),
        getTotalMediaBytes(),
        getTotalStemBytes(),
      ]);
      setProjects(rows.map(normalizeProjectRecord));
      setTotalStorageBytes(mediaBytes + stemBytes);
    } catch {
      // Ignore transient storage stat errors
    }
  }, []);

  const refreshCachedModels = useCallback(async () => {
    try {
      const [stemInfo, analysisInfo, basicPitchInfo, muscriptorInfo] =
        await Promise.all([
          getAllCachedModelsInfo(),
          getCachedAnalysisModelsInfo(),
          getCachedBasicPitchInfo(),
          getCachedMuscriptorModelsInfo(),
        ]);
      setCachedModels(stemInfo);
      setCachedAnalysisModels(analysisInfo);
      setCachedBasicPitch(basicPitchInfo);
      setCachedMuscriptorModels(muscriptorInfo);
    } catch {
      // Ignore OPFS inspection errors
    }
  }, []);

  const persistNow = useCallback(async (record: ProjectRecord) => {
    try {
      await saveProject(record);
      setSaveStatus('saved');
    } catch {
      setSaveStatus('error');
    }
  }, []);

  const scheduleAutosave = useCallback(
    (record: ProjectRecord) => {
      setSaveStatus('saving');
      if (autosaveTimerRef.current) window.clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = window.setTimeout(() => {
        void persistNow(record);
      }, 400);
    },
    [persistNow],
  );

  const updateActiveProject = useCallback(
    (updater: (prev: ProjectRecord) => ProjectRecord, immediate = false) => {
      setActiveProject((prev) => {
        if (!prev) return prev;
        const next: ProjectRecord = {
          ...updater(prev),
          updatedAt: Date.now(),
        };
        activeProjectRef.current = next;
        setProjects((list) =>
          list
            .map((item) => (item.id === next.id ? next : item))
            .sort((a, b) => b.updatedAt - a.updatedAt),
        );
        if (immediate) {
          if (autosaveTimerRef.current) window.clearTimeout(autosaveTimerRef.current);
          setSaveStatus('saving');
          void persistNow(next);
        } else {
          scheduleAutosave(next);
        }
        return next;
      });
    },
    [persistNow, scheduleAutosave],
  );

  const resetMidiForMedia = useCallback(() => {
    midiMediaVersionRef.current++;
    midiJobRef.current = null;
    midiTabRunnerRef.current?.cancel();
    setIsMidiAudioReady(false);
    setProjectMidiTab(null);
    setMidiSourceChoice(null);
    setMidiRangePreset('guitar');
    setMidiProgress(null);
    setMidiError(null);
    setIsMidiReconfiguring(false);
    return midiMediaVersionRef.current;
  }, []);

  const loadProjectIntoEngine = useCallback(
    async (rawProj: ProjectRecord) => {
      const proj = normalizeProjectRecord(rawProj);
      const engine = engineRef.current;
      if (!engine) return;

      engine.unload();
      const mediaVersion = resetMidiForMedia();
      setIsDecodingWaveform(false);
      stemsRunnerRef.current?.cancel();
      analysisRunnerRef.current?.cancel();
      setStemProgress(null);
      setStemError(null);
      setProjectStems(null);
      guitarSplitSeqRef.current++;
      if (guitarSplitDebounceRef.current) {
        window.clearTimeout(guitarSplitDebounceRef.current);
        guitarSplitDebounceRef.current = null;
      }
      setGuitarPanAnalysis(null);
      setGuitarSubStems(null);
      setIsSplittingGuitar(false);
      setAnalysisProgress(null);
      setAnalysisError(null);
      setProjectAnalysis(null);
      setIsReanalyzing(false);
      const defaultMixer = createDefaultStemMixerState();
      setStemMixer(defaultMixer);
      setAppliedStemMixer(defaultMixer);
      setWaveformSource('full');
      setIsPlaying(false);
      setShowVideo(false);
      setActiveProject(proj);
      activeProjectRef.current = proj;
      setCurrentTime(proj.lastTime || 0);
      setDuration(proj.audio.duration || 0);
      setHasVideo(proj.audio.hasVideo);
      setStretchMode('native');
      engine.setPlaybackRate(proj.speed);
      engine.setPitchSemitones(proj.pitchSemitones);
      engine.setEqSettings(proj.eq);
      engine.setLoop(proj.loop);

      const blob = await getProjectMedia(proj.id);
      if (midiMediaVersionRef.current !== mediaVersion) return;
      if (!blob) {
        setHasMediaBlob(false);
        return;
      }

      try {
        const info = await engine.loadBlob(blob);
        if (midiMediaVersionRef.current !== mediaVersion) return;
        setHasMediaBlob(true);
        setStretchMode(info.stretchMode);
        const resolvedDuration = info.duration || proj.audio.duration || 0;
        setDuration(resolvedDuration);
        setHasVideo(info.hasVideo);
        const targetTime = clamp(proj.lastTime || 0, 0, Math.max(0, resolvedDuration));
        engine.seek(targetTime);
        setCurrentTime(targetTime);

        const [savedStems, savedAnalysis, savedMidiTab] = await Promise.all([
          getProjectStems(proj.id).catch(() => null),
          getProjectAnalysis(proj.id).catch(() => null),
          getProjectMidiTab(proj.id).catch(() => null),
        ]);
        if (midiMediaVersionRef.current !== mediaVersion) return;
        if (savedMidiTab) {
          setProjectMidiTab(savedMidiTab);
          setMidiSourceChoice(savedMidiTab.source);
          setMidiRangePreset(savedMidiTab.rangePreset);
          if (savedMidiTab.engine) setMidiEngine(savedMidiTab.engine);
          if (savedMidiTab.instrumentPreset) {
            setMuscriptorPreset(savedMidiTab.instrumentPreset);
          }
        }
        setIsMidiAudioReady(Boolean(engine.getOriginalPcm()?.left.length));
        if (savedStems && activeProjectRef.current?.id === proj.id) {
          setProjectStems(savedStems);
          setAnalysisSource((prev) => (prev === 'full' ? 'harmonic' : prev));
          await engine.setStemBuffers(savedStems, defaultMixer);
        } else if (activeProjectRef.current?.id === proj.id) {
          setAnalysisSource('full');
        }
        if (midiMediaVersionRef.current !== mediaVersion) return;
        if (savedAnalysis && activeProjectRef.current?.id === proj.id) {
          setProjectAnalysis(savedAnalysis);
          setAnalysisMode(savedAnalysis.mode);
          setAnalysisSource(savedAnalysis.source);
          setAnalysisSnap(savedAnalysis.snapMode);
        }

        // Upgrade older saved projects to higher-resolution 4096 waveform peaks automatically
        if (info.decodedPeaks && info.decodedPeaks.length > proj.peaks.length) {
          const upgraded: ProjectRecord = {
            ...proj,
            peaks: info.decodedPeaks,
            audio: {
              ...proj.audio,
              duration: resolvedDuration,
              sampleRate: info.sampleRate ?? proj.audio.sampleRate,
              channels: info.channels ?? proj.audio.channels,
            },
          };
          setActiveProject(upgraded);
          activeProjectRef.current = upgraded;
          void saveProject(upgraded);
        }
      } catch {
        if (midiMediaVersionRef.current !== mediaVersion) return;
        setHasMediaBlob(false);
        showToast('Saved media could not be played in this browser.');
      }
    },
    [resetMidiForMedia, showToast],
  );

  // Initialize Audio Engine & hydrate most recent project from IndexedDB
  useEffect(() => {
    const engine = new HtmlMediaAudioEngine({
      onTimeUpdate: (time) => {
        setCurrentTime(time);
        const now = performance.now();
        if (now - lastTimePersistRef.current > 15000 && activeProjectRef.current) {
          lastTimePersistRef.current = now;
          const updated: ProjectRecord = {
            ...activeProjectRef.current,
            lastTime: Number(time.toFixed(2)),
            updatedAt: Date.now(),
          };
          activeProjectRef.current = updated;
          void saveProject(updated);
        }
      },
      onPlayStateChange: (playing) => {
        setIsPlaying(playing);
        if (!playing && activeProjectRef.current) {
          const t = engine.getCurrentTime();
          const updated: ProjectRecord = {
            ...activeProjectRef.current,
            lastTime: Number(t.toFixed(2)),
            updatedAt: Date.now(),
          };
          activeProjectRef.current = updated;
          void saveProject(updated);
        }
      },
      onEnded: () => {
        setIsPlaying(false);
      },
      onError: (msg) => {
        showToast(msg);
      },
    });

    engine.attachMediaElement(videoRef.current);
    engineRef.current = engine;
    const stemsRunner = new StemsRunner();
    stemsRunnerRef.current = stemsRunner;
    const guitarSplitRunner = new GuitarSplitRunner();
    guitarSplitRunnerRef.current = guitarSplitRunner;
    const analysisRunner = new AnalysisRunner();
    analysisRunnerRef.current = analysisRunner;
    const midiTabRunner = new MidiTabRunner();
    midiTabRunnerRef.current = midiTabRunner;

    void detectWebGpuSupport().then(setWebGpuSupport);
    void refreshCachedModels();

    let cancelled = false;
    (async () => {
      try {
        const [rows, mediaBytes, stemBytes] = await Promise.all([
          listProjects(),
          getTotalMediaBytes(),
          getTotalStemBytes(),
        ]);
        if (cancelled) return;
        const normalized = rows.map(normalizeProjectRecord);
        setProjects(normalized);
        setTotalStorageBytes(mediaBytes + stemBytes);
        if (normalized.length > 0) {
          await loadProjectIntoEngine(normalized[0]);
        }
      } catch {
        // IndexedDB unavailable or empty
      } finally {
        if (!cancelled) setIsHydrating(false);
      }
    })();

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden' && activeProjectRef.current && engineRef.current) {
        const t = engineRef.current.getCurrentTime();
        const updated: ProjectRecord = {
          ...activeProjectRef.current,
          lastTime: Number(t.toFixed(2)),
          updatedAt: Date.now(),
        };
        activeProjectRef.current = updated;
        void saveProject(updated);
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (autosaveTimerRef.current) window.clearTimeout(autosaveTimerRef.current);
      if (mixerThrottleRef.current) window.clearTimeout(mixerThrottleRef.current);
      if (guitarSplitDebounceRef.current) window.clearTimeout(guitarSplitDebounceRef.current);
      stemsRunner.dispose();
      stemsRunnerRef.current = null;
      guitarSplitRunner.dispose();
      guitarSplitRunnerRef.current = null;
      analysisRunner.dispose();
      analysisRunnerRef.current = null;
      midiMediaVersionRef.current++;
      midiJobRef.current = null;
      midiTabRunner.dispose();
      midiTabRunnerRef.current = null;
      engine.destroy();
      engineRef.current = null;
    };
  }, [loadProjectIntoEngine, refreshCachedModels, showToast]);

  const handleLoadMediaFile = useCallback(
    async (file: File, attachToProjectId?: string) => {
      if (!isSupportedMediaFile(file)) {
        showToast('Unsupported file. Please choose MP3, MP4, FLAC, or WAV.');
        return;
      }

      const engine = engineRef.current;
      if (!engine) return;

      const mediaVersion = resetMidiForMedia();
      setModal(null);
      setIsDrawerOpen(false);
      setSaveStatus('saving');

      try {
        const existing =
          attachToProjectId && activeProjectRef.current?.id === attachToProjectId
            ? activeProjectRef.current
            : null;

        engine.setPlaybackRate(existing?.speed ?? 1.0);
        engine.setPitchSemitones(existing?.pitchSemitones ?? 0);
        engine.setEqSettings(existing?.eq ?? createDefaultEqSettings());
        engine.setLoop(existing?.loop ?? createEmptyLoop());

        const info = await engine.loadBlob(file);
        const fingerprint = await computeFileFingerprint(file, file.name);
        if (midiMediaVersionRef.current !== mediaVersion) return;
        const format = detectFormatBadge(file.name, file.type);
        const videoFlag = info.hasVideo || isLikelyVideoFile(file.name, file.type);

        const projectId =
          existing?.id ?? `proj-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const now = Date.now();

        const initialPeaks =
          info.decodedPeaks ??
          (existing && existing.peaks.length > 0 ? existing.peaks : generateFallbackPeaks());

        const record: ProjectRecord = existing
          ? {
              ...existing,
              audio: {
                ...existing.audio,
                fileName: file.name,
                fileSize: file.size,
                mimeType: file.type,
                format,
                hasVideo: videoFlag,
                duration: info.duration || existing.audio.duration,
                fingerprint,
                sampleRate: info.sampleRate ?? existing.audio.sampleRate,
                channels: info.channels ?? existing.audio.channels,
              },
              peaks: initialPeaks,
              updatedAt: now,
            }
          : {
              schemaVersion: PROJECT_SCHEMA_VERSION,
              id: projectId,
              title: file.name,
              audio: {
                fileName: file.name,
                fileSize: file.size,
                mimeType: file.type,
                format,
                hasVideo: videoFlag,
                duration: info.duration,
                fingerprint,
                sampleRate: info.sampleRate,
                channels: info.channels,
              },
              peaks: initialPeaks,
              lastTime: 0,
              speed: 1.0,
              pitchSemitones: 0,
              eq: createDefaultEqSettings(),
              loop: createEmptyLoop(),
              memo: createEmptyMemo(),
              labels: [],
              createdAt: now,
              updatedAt: now,
            };

        await saveProjectMedia(projectId, file);
        await deleteProjectStems(projectId).catch(() => {});
        await deleteProjectAnalysis(projectId).catch(() => {});
        await saveProject(record);
        if (midiMediaVersionRef.current !== mediaVersion) return;

        const defaultMixer = createDefaultStemMixerState();
        setProjectStems(null);
        guitarSplitSeqRef.current++;
        setGuitarPanAnalysis(null);
        setGuitarSubStems(null);
        setIsSplittingGuitar(false);
        setStemMixer(defaultMixer);
        setAppliedStemMixer(defaultMixer);
        setWaveformSource('full');
        setStemProgress(null);
        setStemError(null);
        setProjectAnalysis(null);
        setAnalysisProgress(null);
        setAnalysisError(null);
        setAnalysisSource('full');
        setIsReanalyzing(false);

        const seekTime = existing ? clamp(existing.lastTime, 0, info.duration || 0) : 0;
        engine.seek(seekTime);

        setActiveProject(record);
        activeProjectRef.current = record;
        setHasMediaBlob(true);
        setIsMidiAudioReady(Boolean(engine.getOriginalPcm()?.left.length));
        setStretchMode(info.stretchMode);
        setDuration(info.duration);
        setCurrentTime(seekTime);
        setHasVideo(videoFlag);
        setShowVideo(videoFlag);
        setSaveStatus('saved');
        await refreshStorageStats();
        showToast(existing ? `Attached ${file.name}` : `Loaded ${file.name}`);

        // Fallback waveform decode only if engine couldn't already provide decoded peaks
        if (!info.decodedPeaks) {
          setIsDecodingWaveform(true);
          const decoded = await extractWaveformPeaks(file);
          if (decoded && midiMediaVersionRef.current === mediaVersion && activeProjectRef.current?.id === projectId) {
            const enriched: ProjectRecord = {
              ...activeProjectRef.current,
              peaks: decoded.peaks,
              audio: {
                ...activeProjectRef.current.audio,
                duration: decoded.duration || activeProjectRef.current.audio.duration,
                sampleRate: decoded.sampleRate,
                channels: decoded.channels,
              },
              updatedAt: Date.now(),
            };
            setActiveProject(enriched);
            activeProjectRef.current = enriched;
            if (decoded.duration > 0) setDuration(decoded.duration);
            await saveProject(enriched);
            await refreshStorageStats();
          }
        }
      } catch (err) {
        if (midiMediaVersionRef.current !== mediaVersion) return;
        setSaveStatus('error');
        showToast(err instanceof Error ? err.message : 'Failed to load media file.');
      } finally {
        if (midiMediaVersionRef.current === mediaVersion) setIsDecodingWaveform(false);
      }
    },
    [refreshStorageStats, resetMidiForMedia, showToast],
  );

  // Playback, Loop, Speed, Pitch, EQ & Label Handlers
  const handleTogglePlay = useCallback(() => {
    if (!hasMediaBlob) return;
    void engineRef.current?.togglePlay();
  }, [hasMediaBlob]);

  const handleSeek = useCallback(
    (time: number) => {
      if (!hasMediaBlob) return;
      const clamped = clamp(time, 0, Math.max(0, duration));
      engineRef.current?.seek(clamped);
      setCurrentTime(clamped);
    },
    [duration, hasMediaBlob],
  );

  const handleNudge = useCallback(
    (delta: number) => {
      if (!hasMediaBlob) return;
      const cur = engineRef.current?.getCurrentTime() ?? currentTimeRef.current;
      handleSeek(cur + delta);
    },
    [handleSeek, hasMediaBlob],
  );

  const updateLoop = useCallback(
    (nextLoop: LoopRegion) => {
      engineRef.current?.setLoop(nextLoop);
      updateActiveProject((prev) => ({ ...prev, loop: nextLoop }));
    },
    [updateActiveProject],
  );

  const handleSetA = useCallback(() => {
    const proj = activeProjectRef.current;
    if (!proj || !hasMediaBlob) return;
    const rawTime = engineRef.current?.getCurrentTime() ?? currentTimeRef.current;
    const t = Number(rawTime.toFixed(2));
    let nextB = proj.loop.b;
    if (nextB !== null && nextB <= t) {
      nextB = duration > 0 ? Math.min(duration, t + 4) : t + 4;
    }
    updateLoop({ ...proj.loop, a: t, b: nextB });
  }, [duration, hasMediaBlob, updateLoop]);

  const handleSetB = useCallback(() => {
    const proj = activeProjectRef.current;
    if (!proj || !hasMediaBlob) return;
    const rawTime = engineRef.current?.getCurrentTime() ?? currentTimeRef.current;
    const t = Number(rawTime.toFixed(2));
    let nextA = proj.loop.a;
    if (nextA === null || nextA >= t) {
      nextA = Math.max(0, t - 4);
    }
    updateLoop({ a: nextA, b: t, enabled: t > nextA });
  }, [hasMediaBlob, updateLoop]);

  const handleToggleLoop = useCallback(() => {
    const proj = activeProjectRef.current;
    if (!proj) return;
    if (proj.loop.a === null || proj.loop.b === null || proj.loop.b <= proj.loop.a) {
      showToast('Set A and B points first ([ and ])');
      return;
    }
    updateLoop({ ...proj.loop, enabled: !proj.loop.enabled });
  }, [showToast, updateLoop]);

  const handleClearLoop = useCallback(() => {
    updateLoop(createEmptyLoop());
  }, [updateLoop]);

  const handleSetSpeed = useCallback(
    (rate: number) => {
      const clamped = Number(clamp(rate, 0.25, 1.5).toFixed(2));
      engineRef.current?.setPlaybackRate(clamped);
      updateActiveProject((prev) => ({ ...prev, speed: clamped }));
    },
    [updateActiveProject],
  );

  const handleSetPitch = useCallback(
    (semitones: number) => {
      const clamped = clamp(Math.round(semitones), -12, 12);
      engineRef.current?.setPitchSemitones(clamped);
      updateActiveProject((prev) => ({ ...prev, pitchSemitones: clamped }));
    },
    [updateActiveProject],
  );

  const handleEqChange = useCallback(
    (nextEq: EqSettings) => {
      engineRef.current?.setEqSettings(nextEq);
      updateActiveProject((prev) => ({ ...prev, eq: nextEq }));
    },
    [updateActiveProject],
  );

  // AI Stem Separation & Live Mixer Handlers
  const handleChangeStemPrecision = useCallback((nextPrecision: StemModelPrecision) => {
    setStemPrecision(nextPrecision);
    setPreferredModelPrecision(nextPrecision);
  }, []);

  const handleSeparateStems = useCallback(
    async (scope: StemScope) => {
      const proj = activeProjectRef.current;
      const engine = engineRef.current;
      const runner = stemsRunnerRef.current;
      if (!proj || !engine || !runner) return;

      const pcm = engine.getOriginalPcm();
      if (!pcm) {
        showToast('Decoded PCM audio is unavailable for this file.');
        return;
      }

      const songDur = duration || proj.audio.duration || pcm.left.length / pcm.sampleRate;
      const rangeStart =
        scope === 'loop' && proj.loop.a !== null && proj.loop.b !== null
          ? clamp(proj.loop.a, 0, songDur)
          : 0;
      const rangeEnd =
        scope === 'loop' && proj.loop.a !== null && proj.loop.b !== null
          ? clamp(proj.loop.b, rangeStart + 0.25, songDur)
          : songDur;

      const startSample = Math.max(0, Math.floor(rangeStart * pcm.sampleRate));
      const endSample = Math.min(
        pcm.left.length,
        Math.max(startSample + 1, Math.ceil(rangeEnd * pcm.sampleRate)),
      );
      const sliceL = pcm.left.slice(startSample, endSample);
      const sliceR = pcm.right.slice(startSample, endSample);

      setIsStemsOpen(true);
      setStemError(null);
      setStemProgress({
        phase: 'initializing',
        precision: stemPrecision,
        backend: webGpuSupport.supported ? 'webgpu' : 'wasm',
        message: 'Preparing audio chunks...',
        progress: 0,
      });

      try {
        const separated = await runner.separateAudio({
          projectId: proj.id,
          scope,
          rangeStart,
          rangeEnd,
          precision: stemPrecision,
          sampleRate: pcm.sampleRate,
          left: sliceL,
          right: sliceR,
          onProgress: (prog) => {
            if (activeProjectRef.current?.id === proj.id) {
              setStemProgress(prog);
            }
          },
        });

        await refreshCachedModels();
        if (activeProjectRef.current?.id !== proj.id) return;

        await saveProjectStems(separated);
        guitarSplitSeqRef.current++;
        setGuitarPanAnalysis(null);
        setGuitarSubStems(null);
        setProjectStems(separated);
        setStemProgress(null);

        const nextMixer = projectStems
          ? stemMixerRef.current
          : createDefaultStemMixerState();
        setStemMixer(nextMixer);
        setAppliedStemMixer(nextMixer);
        await engine.setStemBuffers(separated, nextMixer);
        await refreshStorageStats();
        showToast(
          scope === 'loop'
            ? 'Loop stems ready — use Guitar or Backing presets!'
            : 'Full-song 6 stems ready and saved locally!',
        );
      } catch (err) {
        setStemProgress(null);
        if (err instanceof StemsCancelledError) {
          showToast('Stem separation cancelled');
          return;
        }
        const msg =
          err instanceof Error ? err.message : 'Stem separation failed.';
        setStemError(msg);
        showToast(msg);
      }
    },
    [
      duration,
      projectStems,
      refreshCachedModels,
      refreshStorageStats,
      showToast,
      stemPrecision,
      webGpuSupport.supported,
    ],
  );

  const handleCancelStems = useCallback(() => {
    stemsRunnerRef.current?.cancel();
  }, []);

  const handleStemMixerChange = useCallback((nextMixer: StemMixerState) => {
    setStemMixer(nextMixer);
    if (mixerThrottleRef.current) {
      window.clearTimeout(mixerThrottleRef.current);
    }
    mixerThrottleRef.current = window.setTimeout(() => {
      setAppliedStemMixer(nextMixer);
      void engineRef.current?.applyStemMixer(nextMixer);
    }, 90);
  }, []);

  const handleExportStemWav = useCallback(
    (stemId: StemId) => {
      const proj = activeProjectRef.current;
      if (!proj || !projectStems) return;
      const pair = projectStems.stems[stemId];
      if (!pair) return;
      downloadStemWav(stemId, proj.title, pair[0], pair[1], projectStems.sampleRate);
      showToast(`Exported ${stemId} stem as 16-bit WAV`);
    },
    [projectStems, showToast],
  );

  const handleExportGuitarSubWav = useCallback(
    (subId: GuitarSubStemId) => {
      const proj = activeProjectRef.current;
      if (!proj || !guitarSubStems) return;
      const gs = stemMixerRef.current.guitarSplit ?? createDefaultGuitarSplitState();
      const labels = getGuitarSplitLabels(gs.mode, gs.targetPan);
      const pair = guitarSubStems[subId];
      const slug = subId === 'subA' ? labels.aSlug : labels.bSlug;
      const name = subId === 'subA' ? labels.aName : labels.bName;
      downloadNamedAudioWav(slug, proj.title, pair[0], pair[1], guitarSubStems.sampleRate);
      showToast(`Exported ${name} as 16-bit WAV`);
    },
    [guitarSubStems, showToast],
  );

  // Analyze guitar stem stereo panning whenever stems load or change
  useEffect(() => {
    const runner = guitarSplitRunnerRef.current;
    if (!projectStems || !runner) {
      setGuitarPanAnalysis(null);
      return;
    }
    const [guitarL, guitarR] = projectStems.stems.guitar;
    if (!guitarL.length || !guitarR.length) {
      setGuitarPanAnalysis(null);
      return;
    }
    let cancelled = false;
    void runner
      .analyzePan(guitarL, guitarR, projectStems.sampleRate)
      .then((analysis) => {
        if (!cancelled) {
          setGuitarPanAnalysis(analysis);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setGuitarPanAnalysis(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [projectStems]);

  // Compute sub-tracks A & B in background worker whenever split params change (not M/S/Volume!)
  const activeGuitarSplit = stemMixer.guitarSplit;
  const guitarSplitEnabled = Boolean(activeGuitarSplit?.enabled);
  const guitarSplitParamsKey = useMemo(
    () => (activeGuitarSplit ? serializeGuitarSplitParams(activeGuitarSplit) : ''),
    [activeGuitarSplit],
  );
  const activeGuitarSplitParamsRef = useRef(activeGuitarSplit);
  activeGuitarSplitParamsRef.current = activeGuitarSplit;
  const guitarSubStemsRef = useRef(guitarSubStems);
  guitarSubStemsRef.current = guitarSubStems;

  useEffect(() => {
    if (guitarSplitDebounceRef.current) {
      window.clearTimeout(guitarSplitDebounceRef.current);
      guitarSplitDebounceRef.current = null;
    }

    if (!projectStems || !guitarSplitEnabled || !activeGuitarSplitParamsRef.current) {
      guitarSplitSeqRef.current++;
      setIsSplittingGuitar(false);
      if (guitarSubStemsRef.current) {
        setGuitarSubStems(null);
        void engineRef.current?.setGuitarSubStems(null, stemMixerRef.current);
      }
      return;
    }

    const currentSub = guitarSubStemsRef.current;
    if (
      currentSub &&
      currentSub.paramsKey === guitarSplitParamsKey &&
      currentSub.lengthSamples === projectStems.lengthSamples &&
      currentSub.sampleRate === projectStems.sampleRate
    ) {
      return;
    }

    const runner = guitarSplitRunnerRef.current;
    if (!runner) return;

    const seq = ++guitarSplitSeqRef.current;
    const paramsSnapshot = { ...activeGuitarSplitParamsRef.current };
    const [guitarL, guitarR] = projectStems.stems.guitar;
    const sampleRate = projectStems.sampleRate;

    guitarSplitDebounceRef.current = window.setTimeout(() => {
      guitarSplitDebounceRef.current = null;
      setIsSplittingGuitar(true);
      void runner
        .splitGuitar(guitarL, guitarR, sampleRate, paramsSnapshot)
        .then(async (computed) => {
          if (guitarSplitSeqRef.current !== seq) return;
          setGuitarSubStems(computed);
          setIsSplittingGuitar(false);
          await engineRef.current?.setGuitarSubStems(computed, stemMixerRef.current);
        })
        .catch(() => {
          if (guitarSplitSeqRef.current !== seq) return;
          setIsSplittingGuitar(false);
        });
    }, 150);

    return () => {
      if (guitarSplitDebounceRef.current) {
        window.clearTimeout(guitarSplitDebounceRef.current);
        guitarSplitDebounceRef.current = null;
      }
    };
  }, [guitarSplitEnabled, guitarSplitParamsKey, projectStems]);

  const handleRemoveProjectStems = useCallback(async () => {
    const proj = activeProjectRef.current;
    if (!proj) return;
    await deleteProjectStems(proj.id);
    const defaultMixer = createDefaultStemMixerState();
    guitarSplitSeqRef.current++;
    setProjectStems(null);
    setGuitarPanAnalysis(null);
    setGuitarSubStems(null);
    setIsSplittingGuitar(false);
    setStemMixer(defaultMixer);
    setAppliedStemMixer(defaultMixer);
    setWaveformSource('full');
    await engineRef.current?.setStemBuffers(null, defaultMixer);
    await refreshStorageStats();
    showToast('Removed separated stems for this track');
  }, [refreshStorageStats, showToast]);

  const handleClearOpfsModels = useCallback(async () => {
    await clearCachedModels();
    await refreshCachedModels();
    showToast('Cleared cached AI models from OPFS');
  }, [refreshCachedModels, showToast]);

  // Auto Chords & Beats Analysis Handlers
  const handleRunAnalysis = useCallback(
    async (snapOverride?: BeatSnapMode) => {
      const proj = activeProjectRef.current;
      const engine = engineRef.current;
      const runner = analysisRunnerRef.current;
      if (!proj || !engine || !runner) return;

      const pcm = engine.getOriginalPcm();
      if (!pcm) {
        showToast('Decoded PCM audio is required for chord & beat analysis.');
        return;
      }

      const activeSnap = snapOverride ?? analysisSnap;
      const effectiveSource: AnalysisAudioSource =
        projectStems && (analysisSource === 'harmonic' || analysisSource === 'guitar')
          ? analysisSource
          : 'full';

      let chordLeft = pcm.left;
      let chordRight = pcm.right;

      if (effectiveSource === 'harmonic' && projectStems) {
        const [hl, hr] = mixStemsIntoBaseBuffer(
          [pcm.left, pcm.right],
          projectStems,
          { guitar: 1, bass: 1, drums: 0, vocals: 0, piano: 1, other: 1 },
          pcm.sampleRate,
        );
        chordLeft = hl;
        chordRight = hr;
      } else if (effectiveSource === 'guitar' && projectStems) {
        const [gl, gr] = mixStemsIntoBaseBuffer(
          [pcm.left, pcm.right],
          projectStems,
          { guitar: 1, bass: 0, drums: 0, vocals: 0, piano: 0, other: 0 },
          pcm.sampleRate,
        );
        chordLeft = gl;
        chordRight = gr;
      }

      setIsAnalysisOpen(true);
      setIsReanalyzing(false);
      setAnalysisError(null);
      setAnalysisProgress({
        phase: 'beats',
        mode: analysisMode,
        source: effectiveSource,
        message: 'Starting audio analysis...',
        progress: 0.05,
      });

      try {
        const result = await runner.analyzeAudio({
          projectId: proj.id,
          mode: analysisMode,
          source: effectiveSource,
          snapMode: activeSnap,
          beatSampleRate: pcm.sampleRate,
          beatLeft: pcm.left,
          beatRight: pcm.right,
          chordSampleRate: pcm.sampleRate,
          chordLeft,
          chordRight,
          onProgress: (prog) => {
            if (activeProjectRef.current?.id === proj.id) {
              setAnalysisProgress(prog);
            }
          },
        });

        await refreshCachedModels();
        if (activeProjectRef.current?.id !== proj.id) return;

        await saveProjectAnalysis(result);
        setProjectAnalysis(result);
        setAnalysisProgress(null);
        setShowBeatGrid(true);
        setShowChordLane(true);
        showToast(
          `Detected ${result.bpm} BPM · Key ${result.key} ${result.keyMode} · ${result.chords.length} chords`,
        );
      } catch (err) {
        setAnalysisProgress(null);
        if (err instanceof AnalysisCancelledError) {
          showToast('Beat & chord analysis cancelled');
          return;
        }
        const msg =
          err instanceof Error ? err.message : 'Beat & chord analysis failed.';
        setAnalysisError(msg);
        showToast(msg);
      }
    },
    [
      analysisMode,
      analysisSnap,
      analysisSource,
      projectStems,
      refreshCachedModels,
      showToast,
    ],
  );

  const handleCancelAnalysis = useCallback(() => {
    analysisRunnerRef.current?.cancel();
  }, []);

  const handleChangeAnalysisSnap = useCallback(
    (nextSnap: BeatSnapMode) => {
      setAnalysisSnap(nextSnap);
      if (projectAnalysis) {
        void handleRunAnalysis(nextSnap);
      }
    },
    [handleRunAnalysis, projectAnalysis],
  );

  const handleUpdateChordSegment = useCallback(
    (segmentId: string, nextLabel: string) => {
      setProjectAnalysis((prev) => {
        if (!prev) return prev;
        const nextChords = prev.chords.map((seg) =>
          seg.id === segmentId
            ? {
                ...seg,
                label: nextLabel,
                simpleLabel: simplifyChordLabel(nextLabel),
                customLabel: nextLabel,
                agree: true,
              }
            : seg,
        );
        const updated: StoredProjectAnalysis = {
          ...prev,
          chords: nextChords,
          agreementPct: computeAgreementPct(nextChords),
        };
        void saveProjectAnalysis(updated);
        return updated;
      });
    },
    [],
  );

  const handleFillKeyBpmToMemo = useCallback(() => {
    if (!projectAnalysis) return;
    updateActiveProject(
      (prev) => ({
        ...prev,
        memo: {
          ...prev.memo,
          key: projectAnalysis.key,
          mode: projectAnalysis.keyMode,
          bpm: String(projectAnalysis.bpm),
        },
      }),
      true,
    );
    showToast(
      `Updated Global Memo: ${projectAnalysis.key} ${projectAnalysis.keyMode} · ${projectAnalysis.bpm} BPM`,
    );
  }, [projectAnalysis, showToast, updateActiveProject]);

  const handleCopyChordsToLabels = useCallback(() => {
    if (!projectAnalysis) return;
    const validChords = projectAnalysis.chords.filter(
      (c) => formatChordDisplay(c, chordDisplay) !== 'N',
    );
    if (validChords.length === 0) {
      showToast('No non-empty chords to copy into labels.');
      return;
    }

    updateActiveProject((prev) => {
      const merged = [...prev.labels];
      for (const seg of validChords) {
        const text = formatChordDisplay(seg, chordDisplay);
        const t = Number(seg.start.toFixed(2));
        const duplicate = merged.some(
          (l) => Math.abs(l.time - t) < 0.25 && l.text === text,
        );
        if (!duplicate) {
          merged.push({
            id: `lbl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            time: t,
            text,
          });
        }
      }
      merged.sort((a, b) => a.time - b.time);
      return { ...prev, labels: merged };
    }, true);
    showToast(`Copied ${validChords.length} chord cues into Timestamp Labels`);
  }, [chordDisplay, projectAnalysis, showToast, updateActiveProject]);

  const handleClearAnalysis = useCallback(async () => {
    const proj = activeProjectRef.current;
    if (!proj) return;
    await deleteProjectAnalysis(proj.id);
    setProjectAnalysis(null);
    setIsReanalyzing(false);
    setAnalysisError(null);
    showToast('Cleared beat & chord analysis for this track');
  }, [showToast]);

  const handleClearAnalysisModels = useCallback(async () => {
    await clearCachedAnalysisModels();
    await refreshCachedModels();
    showToast('Cleared cached Beat This! & BTC models from OPFS');
  }, [refreshCachedModels, showToast]);

  const handleTranscribeMidi = useCallback(
    async (scope: MidiTabScope) => {
      const project = activeProjectRef.current;
      const runner = midiTabRunnerRef.current;
      const pcm = engineRef.current?.getOriginalPcm();
      if (!project || !runner || !isMidiAudioReady || !pcm || midiJobRef.current) return;

      const songDuration = pcm.left.length / pcm.sampleRate;
      const { a, b } = project.loop;
      const rangeStart = scope === 'loop' && a !== null ? clamp(a, 0, songDuration) : 0;
      const rangeEnd = scope === 'loop' && b !== null ? clamp(b, 0, songDuration) : songDuration;
      const startSample = Math.floor(rangeStart * pcm.sampleRate);
      const endSample = Math.min(pcm.left.length, Math.ceil(rangeEnd * pcm.sampleRate));
      if (scope === 'loop' && (a === null || b === null || rangeEnd - rangeStart < 0.25)) {
        setMidiError('Set an A–B loop of at least 0.25 seconds.');
        return;
      }
      if (endSample <= startSample) return;

      const stems = midiSource === 'full' ? null : projectStems;
      if (stems && !stemRangeCovers(stems, rangeStart, rangeEnd)) {
        setMidiError('Use Full Mix or separate stems for the entire transcription range.');
        return;
      }

      const job = Symbol();
      midiJobRef.current = job;
      setMidiError(null);
      setMidiProgress({ phase: 'transcribing', message: 'Preparing audio…', progress: 0 });

      try {
        let left = pcm.left;
        let right = pcm.right;
        let secondaryLeft: Float32Array | undefined;
        let secondaryRight: Float32Array | undefined;
        let trackLabels: { lead: string; rhythm: string } | undefined;

        if (stems) {
          if (midiSource === 'guitar-dual' && guitarSubStems) {
            const [leadL, leadR] = mixStemsIntoBaseBuffer(
              [pcm.left, pcm.right],
              stems,
              { guitar: 0, bass: 0, drums: 0, vocals: 0, piano: 0, other: 0 },
              pcm.sampleRate,
              {
                subA: guitarSubStems.subA,
                subB: guitarSubStems.subB,
                gainA: 1,
                gainB: 0,
              },
            );
            const [rhyL, rhyR] = mixStemsIntoBaseBuffer(
              [pcm.left, pcm.right],
              stems,
              { guitar: 0, bass: 0, drums: 0, vocals: 0, piano: 0, other: 0 },
              pcm.sampleRate,
              {
                subA: guitarSubStems.subA,
                subB: guitarSubStems.subB,
                gainA: 0,
                gainB: 1,
              },
            );
            left = leadL;
            right = leadR;
            secondaryLeft = rhyL;
            secondaryRight = rhyR;
            const gs =
              stemMixerRef.current.guitarSplit ?? createDefaultGuitarSplitState();
            const splitLabels = getGuitarSplitLabels(gs.mode, gs.targetPan);
            trackLabels = {
              lead: splitLabels.aName,
              rhythm: splitLabels.bName,
            };
          } else if (
            (midiSource === 'guitar-sub-a' || midiSource === 'guitar-sub-b') &&
            guitarSubStems
          ) {
            const [ml, mr] = mixStemsIntoBaseBuffer(
              [pcm.left, pcm.right],
              stems,
              { guitar: 0, bass: 0, drums: 0, vocals: 0, piano: 0, other: 0 },
              pcm.sampleRate,
              {
                subA: guitarSubStems.subA,
                subB: guitarSubStems.subB,
                gainA: midiSource === 'guitar-sub-a' ? 1 : 0,
                gainB: midiSource === 'guitar-sub-b' ? 1 : 0,
              },
            );
            left = ml;
            right = mr;
          } else {
            const stemKey: StemId =
              midiSource === 'bass' || midiSource === 'piano' ? midiSource : 'guitar';
            const [ml, mr] = mixStemsIntoBaseBuffer(
              [pcm.left, pcm.right],
              stems,
              { guitar: 0, bass: 0, drums: 0, vocals: 0, piano: 0, other: 0, [stemKey]: 1 },
              pcm.sampleRate,
            );
            left = ml;
            right = mr;
          }
        }
        const result = await runner.transcribeAudio({
          projectId: project.id,
          engine: midiEngine,
          instrumentPreset: muscriptorPreset,
          scope,
          source: midiSource,
          rangePreset: midiRangePreset,
          rangeStart,
          rangeEnd,
          sampleRate: pcm.sampleRate,
          left: left.subarray(startSample, endSample),
          right: right.subarray(startSample, endSample),
          secondaryLeft: secondaryLeft?.subarray(startSample, endSample),
          secondaryRight: secondaryRight?.subarray(startSample, endSample),
          trackLabels,
          onProgress: (progress) => {
            if (midiJobRef.current === job) setMidiProgress(progress);
          },
        });
        if (midiJobRef.current !== job) return;
        await saveProjectMidiTab(result);
        if (midiJobRef.current !== job) return;
        setProjectMidiTab(result);
        setIsMidiReconfiguring(false);
      } catch (error) {
        if (midiJobRef.current !== job) return;
        if (error instanceof MidiTabCancelledError) {
          showToast('MIDI transcription cancelled');
        } else {
          setMidiError(error instanceof Error ? error.message : 'MIDI transcription failed.');
        }
      } finally {
        if (midiJobRef.current === job) {
          midiJobRef.current = null;
          setMidiProgress(null);
        }
        void refreshCachedModels();
      }
    },
    [
      guitarSubStems,
      isMidiAudioReady,
      midiEngine,
      midiRangePreset,
      midiSource,
      muscriptorPreset,
      projectStems,
      refreshCachedModels,
      showToast,
    ],
  );

  const handleUpdateMidiNotes = useCallback((notes: MidiNoteEvent[]) => {
    if (!projectMidiTab || projectMidiTab.projectId !== activeProjectRef.current?.id) return;
    const updated = { ...projectMidiTab, notes };
    const mediaVersion = midiMediaVersionRef.current;
    setProjectMidiTab(updated);
    void saveProjectMidiTab(updated).catch(() => {
      if (midiMediaVersionRef.current === mediaVersion) showToast('MIDI note edits could not be saved.');
    });
  }, [projectMidiTab, showToast]);

  const handleClearMidiTab = useCallback(async () => {
    const projectId = activeProjectRef.current?.id;
    if (!projectId) return;
    const mediaVersion = midiMediaVersionRef.current;
    try {
      await deleteProjectMidiTab(projectId);
      if (midiMediaVersionRef.current !== mediaVersion) return;
      setProjectMidiTab(null);
      setIsMidiReconfiguring(false);
      setMidiError(null);
    } catch {
      if (midiMediaVersionRef.current === mediaVersion) showToast('Could not remove saved MIDI and tab.');
    }
  }, [showToast]);

  const handleClearBasicPitchModel = useCallback(async () => {
    midiTabRunnerRef.current?.dispose();
    await clearCachedBasicPitchModel();
    await refreshCachedModels();
  }, [refreshCachedModels]);

  const handleClearMuscriptorModel = useCallback(
    async (variant: 'small' | 'medium') => {
      midiTabRunnerRef.current?.dispose();
      await clearCachedMuscriptorModels(variant);
      await refreshCachedModels();
      showToast(`Cleared MuScriptor ${variant === 'medium' ? 'Medium' : 'Small'} cache`);
    },
    [refreshCachedModels, showToast],
  );

  const displayedPeaks = useMemo(() => {
    if (!activeProject) return [];
    if (!projectStems || waveformSource === 'full') {
      return activeProject.peaks;
    }

    const totalDur = duration || activeProject.audio.duration;
    if (waveformSource === 'guitar') {
      if (projectStems.scope === 'full') {
        return projectStems.guitarPeaks;
      }
      return overlayLoopPeaks(
        activeProject.peaks,
        projectStems.guitarPeaks,
        totalDur,
        projectStems.rangeStart,
        projectStems.rangeEnd,
      );
    }

    // waveformSource === 'active'
    const gains = getEffectiveStemGains(appliedStemMixer);
    const subGains = getEffectiveGuitarSubGains(appliedStemMixer);
    const canApplySubSplit = Boolean(subGains && guitarSubStems);
    if (isUnityStemMix(gains, canApplySubSplit ? appliedStemMixer : undefined)) {
      return activeProject.peaks;
    }
    const pcm = engineRef.current?.getOriginalPcm();
    if (!pcm) return activeProject.peaks;

    const [mixedL, mixedR] = mixStemsIntoBaseBuffer(
      [pcm.left, pcm.right],
      projectStems,
      gains,
      pcm.sampleRate,
      canApplySubSplit && subGains && guitarSubStems
        ? {
            subA: guitarSubStems.subA,
            subB: guitarSubStems.subB,
            gainA: subGains.subA,
            gainB: subGains.subB,
          }
        : null,
    );
    return downsampleChannelData([mixedL, mixedR], DEFAULT_BAR_COUNT);
  }, [activeProject, appliedStemMixer, duration, guitarSubStems, projectStems, waveformSource]);

  const handleMemoChange = useCallback(
    (nextMemo: SongMemo) => {
      updateActiveProject((prev) => ({ ...prev, memo: nextMemo }));
    },
    [updateActiveProject],
  );

  const handleAddLabel = useCallback(
    (time: number, text: string) => {
      updateActiveProject(
        (prev) => ({
          ...prev,
          labels: [
            ...prev.labels,
            {
              id: `lbl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              time,
              text,
            },
          ].sort((a, b) => a.time - b.time),
        }),
        true,
      );
    },
    [updateActiveProject],
  );

  const handleEditLabel = useCallback(
    (id: string, nextText: string) => {
      updateActiveProject(
        (prev) => ({
          ...prev,
          labels: prev.labels.map((l) => (l.id === id ? { ...l, text: nextText } : l)),
        }),
        true,
      );
    },
    [updateActiveProject],
  );

  const handleDeleteLabel = useCallback(
    (id: string) => {
      updateActiveProject(
        (prev) => ({
          ...prev,
          labels: prev.labels.filter((l) => l.id !== id),
        }),
        true,
      );
    },
    [updateActiveProject],
  );

  // Reset, Remove & Clear All
  const handleConfirmReset = useCallback(() => {
    const proj = activeProjectRef.current;
    if (!proj) return;
    const emptyLoop = createEmptyLoop();
    const defaultEq = createDefaultEqSettings();
    engineRef.current?.pause();
    engineRef.current?.setLoop(emptyLoop);
    engineRef.current?.setPlaybackRate(1.0);
    engineRef.current?.setPitchSemitones(0);
    engineRef.current?.setEqSettings(defaultEq);
    engineRef.current?.seek(0);
    setCurrentTime(0);

    updateActiveProject(
      (prev) => ({
        ...prev,
        lastTime: 0,
        speed: 1.0,
        pitchSemitones: 0,
        eq: defaultEq,
        loop: emptyLoop,
        memo: createEmptyMemo(),
        labels: [],
      }),
      true,
    );
    setModal(null);
    showToast('Reset loop, EQ, memo, and timestamp labels');
  }, [showToast, updateActiveProject]);

  const removeProjectById = useCallback(
    async (targetId: string) => {
      const wasActive = activeProjectRef.current?.id === targetId;
      if (wasActive) {
        resetMidiForMedia();
        setIsMidiTabOpen(false);
        engineRef.current?.unload();
        setIsPlaying(false);
        setShowVideo(false);
      }

      await deleteProject(targetId);
      const [remainingRows, mediaBytes, stemBytes] = await Promise.all([
        listProjects(),
        getTotalMediaBytes(),
        getTotalStemBytes(),
      ]);
      const remaining = remainingRows.map(normalizeProjectRecord);
      setProjects(remaining);
      setTotalStorageBytes(mediaBytes + stemBytes);

      if (wasActive) {
        guitarSplitSeqRef.current++;
        setProjectStems(null);
        setGuitarPanAnalysis(null);
        setGuitarSubStems(null);
        setIsSplittingGuitar(false);
        setProjectAnalysis(null);
        setWaveformSource('full');
        setIsStemsOpen(false);
        setIsAnalysisOpen(false);
        if (remaining.length > 0) {
          await loadProjectIntoEngine(remaining[0]);
        } else {
          setActiveProject(null);
          activeProjectRef.current = null;
          setHasMediaBlob(false);
          setDuration(0);
          setCurrentTime(0);
          setHasVideo(false);
        }
      }
      showToast('Removed project and cached media');
    },
    [loadProjectIntoEngine, resetMidiForMedia, showToast],
  );

  const handleConfirmRemove = useCallback(async () => {
    const targetId = pendingRemoveId ?? activeProjectRef.current?.id;
    setPendingRemoveId(null);
    setModal(null);
    if (!targetId) return;
    await removeProjectById(targetId);
  }, [pendingRemoveId, removeProjectById]);

  const handleConfirmClearAll = useCallback(async () => {
    engineRef.current?.unload();
    stemsRunnerRef.current?.cancel();
    analysisRunnerRef.current?.cancel();
    resetMidiForMedia();
    await clearAllData();
    setProjects([]);
    setTotalStorageBytes(0);
    guitarSplitSeqRef.current++;
    setProjectStems(null);
    setGuitarPanAnalysis(null);
    setGuitarSubStems(null);
    setIsSplittingGuitar(false);
    setProjectAnalysis(null);
    setWaveformSource('full');
    setStemProgress(null);
    setStemError(null);
    setAnalysisProgress(null);
    setAnalysisError(null);
    setIsStemsOpen(false);
    setIsAnalysisOpen(false);
    setIsMidiTabOpen(false);
    setActiveProject(null);
    activeProjectRef.current = null;
    setHasMediaBlob(false);
    setIsPlaying(false);
    setDuration(0);
    setCurrentTime(0);
    setHasVideo(false);
    setShowVideo(false);
    setModal(null);
    setIsDrawerOpen(false);
    showToast('Cleared all local IndexedDB projects');
  }, [resetMidiForMedia, showToast]);

  // JSON Export & Import
  const handleExportJson = useCallback(() => {
    const proj = activeProjectRef.current;
    if (!proj) return;
    downloadProjectJson(proj);
    showToast(`Exported ${proj.title.replace(/\.[^.]+$/, '')}.earlab.json`);
  }, [showToast]);

  const handleImportJsonFile = useCallback(
    async (file: File) => {
      try {
        const text = await file.text();
        const parsed = parseImportedProjectJson(text);
        const now = Date.now();
        const newId = `proj-${now}-${Math.random().toString(36).slice(2, 7)}`;

        const matchingLocal = projects.find(
          (p) =>
            parsed.audio.fingerprint &&
            p.audio.fingerprint === parsed.audio.fingerprint &&
            p.audio.fileSize === parsed.audio.fileSize,
        );
        const matchingBlob = matchingLocal ? await getProjectMedia(matchingLocal.id) : null;

        const importedRecord: ProjectRecord = {
          schemaVersion: PROJECT_SCHEMA_VERSION,
          id: newId,
          title: parsed.title,
          audio: { ...parsed.audio },
          peaks: matchingLocal?.peaks.length ? matchingLocal.peaks : generateFallbackPeaks(),
          lastTime: 0,
          speed: parsed.speed,
          pitchSemitones: parsed.pitchSemitones,
          eq: parsed.eq,
          loop: parsed.loop,
          memo: parsed.memo,
          labels: parsed.labels,
          createdAt: now,
          updatedAt: now,
        };

        if (matchingBlob) {
          await saveProjectMedia(newId, matchingBlob);
        }
        await saveProject(importedRecord);
        await refreshStorageStats();
        await loadProjectIntoEngine(importedRecord);
        showToast(
          matchingBlob
            ? `Imported "${importedRecord.title}" and matched cached media`
            : `Imported "${importedRecord.title}". Attach its song file to play.`,
        );
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Failed to import JSON.');
      }
    },
    [loadProjectIntoEngine, projects, refreshStorageStats, showToast],
  );

  // Global Keyboard Shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;

      if (e.key === 'Escape') {
        setModal(null);
        setIsDrawerOpen(false);
        return;
      }
      if (modal || isDrawerOpen) return;

      if (e.key === '?') {
        setModal({ type: 'shortcuts' });
        return;
      }
      if (!activeProjectRef.current) return;

      if (e.key === ' ') {
        e.preventDefault();
        handleTogglePlay();
      } else if (e.key === '[') {
        handleSetA();
      } else if (e.key === ']') {
        handleSetB();
      } else if (e.key.toLowerCase() === 'l') {
        handleToggleLoop();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        handleNudge(-2);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        handleNudge(2);
      } else if (e.key === '-') {
        handleSetSpeed(activeProjectRef.current.speed - 0.05);
      } else if (e.key === '+' || e.key === '=') {
        handleSetSpeed(activeProjectRef.current.speed + 0.05);
      } else if (e.key.toLowerCase() === 'm') {
        e.preventDefault();
        const rawTime = engineRef.current?.getCurrentTime() ?? currentTimeRef.current;
        const t = Number(rawTime.toFixed(1));
        handleAddLabel(t, `Mark @ ${formatTime(t)}`);
        showToast(`Marked @ ${formatTime(t)}`);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    handleAddLabel,
    handleNudge,
    handleSetA,
    handleSetB,
    handleSetSpeed,
    handleToggleLoop,
    handleTogglePlay,
    isDrawerOpen,
    modal,
    showToast,
  ]);

  // Stable UI callbacks to preserve React.memo across playback updates
  const subscribeEngineTime = useCallback(
    (listener: (time: number) => void) =>
      engineRef.current?.subscribeTime(listener) ?? (() => {}),
    [],
  );
  const guitarSplitSources = useMemo(() => {
    const gs = stemMixer.guitarSplit;
    if (!projectStems || !gs?.enabled) return null;
    const labels = getGuitarSplitLabels(gs.mode, gs.targetPan);
    return {
      enabled: true,
      ready: Boolean(guitarSubStems),
      aLabel: labels.aName,
      bLabel: labels.bName,
    };
  }, [guitarSubStems, projectStems, stemMixer.guitarSplit]);

  const handleToggleEq = useCallback(() => setIsEqOpen((v) => !v), []);
  const handleToggleStems = useCallback(() => setIsStemsOpen((v) => !v), []);
  const handleToggleAnalysis = useCallback(() => setIsAnalysisOpen((v) => !v), []);
  const handleToggleMidiTab = useCallback(() => setIsMidiTabOpen((v) => !v), []);
  const handleStartMidiReconfigure = useCallback(() => {
    setMidiError(null);
    setIsMidiReconfiguring(true);
  }, []);
  const handleCancelMidiReconfigure = useCallback(() => {
    setMidiError(null);
    setIsMidiReconfiguring(false);
  }, []);
  const handleTranscribeMidiClick = useCallback(
    (scope: MidiTabScope) => void handleTranscribeMidi(scope),
    [handleTranscribeMidi],
  );
  const handleClearMidiTabClick = useCallback(() => void handleClearMidiTab(), [handleClearMidiTab]);
  const handleClearBasicPitchClick = useCallback(
    () => void handleClearBasicPitchModel(),
    [handleClearBasicPitchModel],
  );
  const handleClearMuscriptorClick = useCallback(
    (variant: 'small' | 'medium') => void handleClearMuscriptorModel(variant),
    [handleClearMuscriptorModel],
  );
  const handleCancelMidi = useCallback(() => midiTabRunnerRef.current?.cancel(), []);
  const handleToggleBeatGrid = useCallback(() => setShowBeatGrid((v) => !v), []);
  const handleToggleChordLane = useCallback(() => setShowChordLane((v) => !v), []);
  const handleStartReanalyze = useCallback(() => setIsReanalyzing(true), []);
  const handleCancelReanalyze = useCallback(() => setIsReanalyzing(false), []);
  const handleRunAnalysisClick = useCallback(() => void handleRunAnalysis(), [handleRunAnalysis]);
  const handleClearAnalysisClick = useCallback(
    () => void handleClearAnalysis(),
    [handleClearAnalysis],
  );
  const handleClearAnalysisModelsClick = useCallback(
    () => void handleClearAnalysisModels(),
    [handleClearAnalysisModels],
  );
  const handleSeparateStemsClick = useCallback(
    (scope: StemScope) => void handleSeparateStems(scope),
    [handleSeparateStems],
  );
  const handleRemoveProjectStemsClick = useCallback(
    () => void handleRemoveProjectStems(),
    [handleRemoveProjectStems],
  );
  const handleClearOpfsModelsClick = useCallback(
    () => void handleClearOpfsModels(),
    [handleClearOpfsModels],
  );
  const handleOpenProjects = useCallback(() => setIsDrawerOpen(true), []);
  const handleOpenLoadMedia = useCallback(() => setModal({ type: 'loadMedia' }), []);
  const handleTriggerImportJson = useCallback(() => jsonInputRef.current?.click(), []);
  const handleRequestReset = useCallback(() => {
    const proj = activeProjectRef.current;
    if (proj) setModal({ type: 'reset', projectTitle: proj.title });
  }, []);
  const handleRequestRemove = useCallback(() => {
    const proj = activeProjectRef.current;
    if (proj) {
      setPendingRemoveId(proj.id);
      setModal({
        type: 'remove',
        projectTitle: proj.title,
        fileSize: proj.audio.fileSize,
      });
    }
  }, []);
  const handleOpenShortcuts = useCallback(() => setModal({ type: 'shortcuts' }), []);
  const handleToggleVideo = useCallback(() => setShowVideo((v) => !v), []);

  // Global Window Drag & Drop for Audio / Video Files
  useEffect(() => {
    let dragCounter = 0;
    const onDragEnter = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes('Files')) {
        dragCounter++;
        setWindowDragOver(true);
      }
    };
    const onDragOver = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes('Files')) {
        e.preventDefault();
      }
    };
    const onDragLeave = () => {
      dragCounter = Math.max(0, dragCounter - 1);
      if (dragCounter === 0) setWindowDragOver(false);
    };
    const onDrop = (e: DragEvent) => {
      dragCounter = 0;
      setWindowDragOver(false);
      const file = e.dataTransfer?.files?.[0];
      if (!file) return;
      e.preventDefault();
      if (file.name.toLowerCase().endsWith('.json')) {
        void handleImportJsonFile(file);
      } else {
        const attachId =
          activeProjectRef.current && !hasMediaBlob ? activeProjectRef.current.id : undefined;
        void handleLoadMediaFile(file, attachId);
      }
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [handleImportJsonFile, handleLoadMediaFile, hasMediaBlob]);

  return (
    <div className="min-h-screen bg-[var(--bg-app)] text-[var(--text-primary)]">
      <div className="max-w-7xl mx-auto px-3 sm:px-6 py-4 space-y-4">
        <Header
          activeProject={activeProject}
          projectCount={projects.length}
          saveStatus={saveStatus}
          showVideo={showVideo}
          hasVideo={hasVideo && hasMediaBlob}
          onOpenProjects={handleOpenProjects}
          onOpenLoadMedia={handleOpenLoadMedia}
          onExportJson={handleExportJson}
          onTriggerImportJson={handleTriggerImportJson}
          onRequestReset={handleRequestReset}
          onRequestRemove={handleRequestRemove}
          onOpenShortcuts={handleOpenShortcuts}
          onToggleVideo={handleToggleVideo}
        />

        {/* Hidden JSON import input */}
        <input
          ref={jsonInputRef}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void handleImportJsonFile(file);
            e.target.value = '';
          }}
        />

        {/* Persistent Video Container: kept mounted so toggling Show/Hide Video never interrupts audio */}
        <section
          className={
            activeProject && hasVideo && hasMediaBlob && showVideo
              ? 'bg-[var(--bg-card)] border border-[var(--border-subtle)] rounded-xl overflow-hidden'
              : 'hidden'
          }
        >
          <div className="px-4 py-2 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
              <span className="font-medium text-[var(--text-primary)]">Video Preview</span>
              <span>·</span>
              <span>Synced to playback &amp; speed</span>
            </div>
            <button
              type="button"
              onClick={() => setShowVideo(false)}
              className="text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              Hide
            </button>
          </div>
          <div className="p-3 sm:p-4 flex justify-center bg-[var(--bg-app)]">
            <video
              ref={videoRef}
              onClick={handleTogglePlay}
              className="w-full max-w-2xl aspect-video rounded-lg border border-[var(--border-subtle)] bg-black cursor-pointer"
            />
          </div>
        </section>

        {/* Loading State */}
        {isHydrating && (
          <section className="bg-[var(--bg-card)] border border-[var(--border-subtle)] rounded-xl p-10 text-center text-xs text-[var(--text-muted)]">
            Restoring local practice studio...
          </section>
        )}

        {/* Empty State when no active project exists */}
        {!isHydrating && !activeProject && (
          <section className="bg-[var(--bg-card)] border border-dashed border-[var(--border-subtle)] rounded-xl p-8 sm:p-12 text-center space-y-4">
            <div className="w-12 h-12 rounded-full bg-[var(--bg-elevated)] text-[var(--accent-primary)] flex items-center justify-center mx-auto">
              <FileAudio className="w-6 h-6" />
            </div>
            <div className="space-y-1 max-w-md mx-auto">
              <h1 className="text-base font-semibold text-[var(--text-primary)]">
                Load a Song to Start Learning by Ear
              </h1>
              <p className="text-xs text-[var(--text-muted)] leading-relaxed">
                Drag and drop an <span className="font-mono">.mp3</span>,{' '}
                <span className="font-mono">.mp4</span>, <span className="font-mono">.flac</span>,
                or <span className="font-mono">.wav</span> file anywhere, or import a saved{' '}
                <span className="font-mono">.earlab.json</span> project. Everything stays local in
                your browser.
              </p>
            </div>
            <input
              ref={emptyFileInputRef}
              type="file"
              accept=".mp3,.mp4,.flac,.wav,.m4a,.webm,.ogg,audio/*,video/*"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleLoadMediaFile(file);
                e.target.value = '';
              }}
            />
            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => emptyFileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-[var(--accent-primary)] text-slate-950 hover:opacity-90 transition cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>Load Audio / Video File</span>
              </button>
              <button
                type="button"
                onClick={() => jsonInputRef.current?.click()}
                className="px-3.5 py-2 rounded-lg text-xs font-medium bg-[var(--bg-elevated)] text-[var(--text-primary)] border border-[var(--border-subtle)] hover:border-slate-500 transition cursor-pointer"
              >
                Import JSON Project
              </button>
              {projects.length > 0 && (
                <button
                  type="button"
                  onClick={() => setIsDrawerOpen(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium bg-[var(--bg-elevated)] text-[var(--accent-primary)] border border-[var(--border-subtle)] hover:border-slate-500 transition cursor-pointer"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  <span>Open Saved Projects ({projects.length})</span>
                </button>
              )}
            </div>
          </section>
        )}

        {/* Active Practice Workspace */}
        {!isHydrating && activeProject && (
          <main className="space-y-4">
            {/* Missing Media Banner (e.g. after importing a JSON project) */}
            {!hasMediaBlob && (
              <div className="bg-[var(--bg-card)] border border-amber-500/50 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 text-xs">
                  <AlertTriangle className="w-4 h-4 text-[var(--accent-loop)] shrink-0" />
                  <div>
                    <span className="font-semibold text-[var(--text-primary)]">
                      Audio file not cached locally.
                    </span>{' '}
                    <span className="text-[var(--text-muted)]">
                      Attach{' '}
                      <span className="font-mono text-[var(--text-primary)]">
                        {activeProject.audio.fileName}
                      </span>{' '}
                      ({formatBytes(activeProject.audio.fileSize)}) to enable playback while keeping
                      all notes and timestamp labels.
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setModal({
                      type: 'loadMedia',
                      attachToExisting: true,
                      expectedFileName: activeProject.audio.fileName,
                    })
                  }
                  className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-[var(--accent-loop)] text-slate-950 hover:opacity-90 transition cursor-pointer shrink-0"
                >
                  Attach Song File
                </button>
              </div>
            )}

            {/* Waveform + Transport + Collapsible Stems & EQ Card */}
            <section className="bg-[var(--bg-card)] border border-[var(--border-subtle)] rounded-xl p-3 sm:p-4 space-y-3">
              <WaveformCanvas
                peaks={displayedPeaks}
                duration={duration || activeProject.audio.duration}
                currentTime={currentTime}
                loop={activeProject.loop}
                labels={activeProject.labels}
                fileSize={activeProject.audio.fileSize}
                sampleRate={activeProject.audio.sampleRate}
                channels={activeProject.audio.channels}
                isDecodingWaveform={isDecodingWaveform}
                eqEnabled={activeProject.eq.enabled}
                isEqOpen={isEqOpen}
                stemsAvailable={Boolean(projectStems)}
                isStemsOpen={isStemsOpen}
                waveformSource={waveformSource}
                stemScope={projectStems?.scope}
                stemRangeStart={projectStems?.rangeStart}
                stemRangeEnd={projectStems?.rangeEnd}
                analysis={projectAnalysis}
                isAnalysisOpen={isAnalysisOpen}
                midiTabAvailable={Boolean(projectMidiTab)}
                isMidiTabOpen={isMidiTabOpen}
                chordDisplay={chordDisplay}
                showBeatGrid={showBeatGrid}
                showChordLane={showChordLane}
                disabled={!hasMediaBlob}
                onToggleEq={handleToggleEq}
                onToggleStems={handleToggleStems}
                onToggleAnalysis={handleToggleAnalysis}
                onToggleMidiTab={handleToggleMidiTab}
                onChangeWaveformSource={setWaveformSource}
                onChangeChordDisplay={setChordDisplay}
                onToggleBeatGrid={handleToggleBeatGrid}
                onToggleChordLane={handleToggleChordLane}
                onUpdateChordSegment={handleUpdateChordSegment}
                onFillKeyBpmToMemo={handleFillKeyBpmToMemo}
                onCopyChordsToLabels={handleCopyChordsToLabels}
                subscribeTime={subscribeEngineTime}
                onSeek={handleSeek}
                onUpdateLoop={updateLoop}
              />

              <TransportBar
                isPlaying={isPlaying}
                currentTime={currentTime}
                duration={duration || activeProject.audio.duration}
                speed={activeProject.speed}
                pitchSemitones={activeProject.pitchSemitones}
                stretchMode={stretchMode}
                loop={activeProject.loop}
                disabled={!hasMediaBlob}
                onTogglePlay={handleTogglePlay}
                onSeek={handleSeek}
                onNudge={handleNudge}
                onSetA={handleSetA}
                onSetB={handleSetB}
                onToggleLoop={handleToggleLoop}
                onClearLoop={handleClearLoop}
                onSetSpeed={handleSetSpeed}
                onSetPitch={handleSetPitch}
              />

              {isAnalysisOpen && (
                <ChordsBeatsPanel
                  analysis={projectAnalysis}
                  mode={analysisMode}
                  source={analysisSource}
                  snapMode={analysisSnap}
                  hasStems={Boolean(projectStems)}
                  isWasmAudioReady={stretchMode === 'wasm' && hasMediaBlob}
                  cachedModels={cachedAnalysisModels}
                  webGpuSupport={webGpuSupport}
                  progress={analysisProgress}
                  errorMessage={analysisError}
                  isReanalyzing={isReanalyzing}
                  onChangeMode={setAnalysisMode}
                  onChangeSource={setAnalysisSource}
                  onChangeSnap={handleChangeAnalysisSnap}
                  onAnalyze={handleRunAnalysisClick}
                  onCancel={handleCancelAnalysis}
                  onStartReanalyze={handleStartReanalyze}
                  onCancelReanalyze={handleCancelReanalyze}
                  onClearAnalysis={handleClearAnalysisClick}
                  onClearAnalysisModels={handleClearAnalysisModelsClick}
                />
              )}

              {isMidiTabOpen && (
                <MidiTabPanel
                  key={activeProject.id}
                  midiTab={projectMidiTab}
                  engine={midiEngine}
                  instrumentPreset={muscriptorPreset}
                  source={midiSource}
                  rangePreset={midiRangePreset}
                  stems={projectStems}
                  guitarSplitSources={guitarSplitSources}
                  isAudioReady={isMidiAudioReady}
                  cachedModel={cachedBasicPitch}
                  cachedMuscriptorModels={cachedMuscriptorModels}
                  webGpuSupport={webGpuSupport}
                  progress={midiProgress}
                  errorMessage={midiError}
                  isReconfiguring={isMidiReconfiguring}
                  duration={duration || activeProject.audio.duration}
                  currentTime={currentTime}
                  loop={activeProject.loop}
                  beats={projectAnalysis?.beats}
                  bpm={projectAnalysis?.bpm ?? (Number(activeProject.memo.bpm) || 120)}
                  trackTitle={activeProject.title}
                  onChangeEngine={setMidiEngine}
                  onChangeInstrumentPreset={setMuscriptorPreset}
                  onChangeSource={setMidiSourceChoice}
                  onChangeRangePreset={setMidiRangePreset}
                  onTranscribe={handleTranscribeMidiClick}
                  onCancel={handleCancelMidi}
                  onStartReconfigure={handleStartMidiReconfigure}
                  onCancelReconfigure={handleCancelMidiReconfigure}
                  onUpdateNotes={handleUpdateMidiNotes}
                  onSeek={handleSeek}
                  onClearMidiTab={handleClearMidiTabClick}
                  onClearModel={handleClearBasicPitchClick}
                  onClearMuscriptorModel={handleClearMuscriptorClick}
                />
              )}

              {isStemsOpen && (
                <StemsPanel
                  stems={projectStems}
                  mixer={stemMixer}
                  precision={stemPrecision}
                  cachedModels={cachedModels}
                  webGpuSupport={webGpuSupport}
                  progress={stemProgress}
                  errorMessage={stemError}
                  duration={duration || activeProject.audio.duration}
                  currentTime={currentTime}
                  loop={activeProject.loop}
                  isWasmAudioReady={stretchMode === 'wasm' && hasMediaBlob}
                  guitarPanAnalysis={guitarPanAnalysis}
                  guitarSubStems={guitarSubStems}
                  isSplittingGuitar={isSplittingGuitar}
                  onChangePrecision={handleChangeStemPrecision}
                  onSeparate={handleSeparateStemsClick}
                  onCancel={handleCancelStems}
                  onChangeMixer={handleStemMixerChange}
                  onExportStem={handleExportStemWav}
                  onExportGuitarSubStem={handleExportGuitarSubWav}
                  onRemoveStems={handleRemoveProjectStemsClick}
                  onClearOpfsModel={handleClearOpfsModelsClick}
                />
              )}

              {isEqOpen && (
                <EqFilterPanel eq={activeProject.eq} onChange={handleEqChange} />
              )}
            </section>

            {/* Bottom Two-Column Workspace */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              <GlobalMemoPanel memo={activeProject.memo} onChange={handleMemoChange} />
              <TimestampLabelsPanel
                labels={activeProject.labels}
                currentTime={currentTime}
                onAddLabel={handleAddLabel}
                onEditLabel={handleEditLabel}
                onDeleteLabel={handleDeleteLabel}
                onSeek={handleSeek}
              />
            </div>
          </main>
        )}
      </div>

      {/* Drag & Drop Window Overlay */}
      {windowDragOver && (
        <div className="fixed inset-0 bg-slate-950/80 border-2 border-dashed border-[var(--accent-primary)] z-50 flex items-center justify-center pointer-events-none">
          <div className="px-6 py-4 rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] text-center space-y-1">
            <div className="text-sm font-semibold text-[var(--text-primary)]">
              Drop Audio, Video, or .earlab.json
            </div>
            <div className="text-xs text-[var(--text-muted)] font-mono">
              .mp3 · .mp4 · .flac · .wav · .json
            </div>
          </div>
        </div>
      )}

      <ProjectsDrawer
        isOpen={isDrawerOpen}
        projects={projects}
        activeProjectId={activeProject?.id ?? null}
        totalStorageBytes={totalStorageBytes}
        onClose={() => setIsDrawerOpen(false)}
        onSelectProject={(id) => {
          const found = projects.find((p) => p.id === id);
          if (found) {
            setIsDrawerOpen(false);
            void loadProjectIntoEngine(found);
          }
        }}
        onRemoveProject={(id) => {
          const target = projects.find((p) => p.id === id);
          if (!target) return;
          setPendingRemoveId(target.id);
          setModal({
            type: 'remove',
            projectTitle: target.title,
            fileSize: target.audio.fileSize,
          });
        }}
        onRequestClearAll={() => setModal({ type: 'clearAll', count: projects.length })}
      />

      <Modals
        modal={modal}
        onClose={() => {
          setPendingRemoveId(null);
          setModal(null);
        }}
        onFileSelected={(file) => {
          const attachId =
            modal?.type === 'loadMedia' && modal.attachToExisting && activeProject
              ? activeProject.id
              : undefined;
          void handleLoadMediaFile(file, attachId);
        }}
        onConfirmReset={handleConfirmReset}
        onConfirmRemove={() => void handleConfirmRemove()}
        onConfirmClearAll={() => void handleConfirmClearAll()}
      />

      {toast && (
        <div className="fixed bottom-4 right-4 z-50 px-3.5 py-2 rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)] shadow-xl">
          {toast}
        </div>
      )}
    </div>
  );
}
