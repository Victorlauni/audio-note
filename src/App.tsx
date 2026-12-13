import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, FileAudio, FolderOpen, Upload } from 'lucide-react';
import { HtmlMediaAudioEngine, type StretchMode } from './audio/engine';
import { sanitizeEqSettings, type EqSettings } from './audio/eqPresets';
import { extractWaveformPeaks, generateFallbackPeaks } from './audio/waveform';
import { EqFilterPanel } from './components/EqFilterPanel';
import { GlobalMemoPanel } from './components/GlobalMemoPanel';
import { Header, type SaveStatus } from './components/Header';
import { Modals, type ActiveModalType } from './components/Modals';
import { ProjectsDrawer } from './components/ProjectsDrawer';
import { TimestampLabelsPanel } from './components/TimestampLabelsPanel';
import { TransportBar } from './components/TransportBar';
import { WaveformCanvas } from './components/WaveformCanvas';
import {
  clearAllData,
  deleteProject,
  getProjectMedia,
  getTotalMediaBytes,
  listProjects,
  saveProject,
  saveProjectMedia,
} from './storage/db';
import {
  PROJECT_SCHEMA_VERSION,
  createDefaultEqSettings,
  createEmptyLoop,
  createEmptyMemo,
  type LoopRegion,
  type ProjectRecord,
  type SongMemo,
} from './types/project';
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

export default function App() {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const engineRef = useRef<HtmlMediaAudioEngine | null>(null);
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
  const [duration, setDuration] = useState(0);
  const [hasVideo, setHasVideo] = useState(false);
  const [showVideo, setShowVideo] = useState(false);
  const [stretchMode, setStretchMode] = useState<StretchMode>('native');
  const [isEqOpen, setIsEqOpen] = useState(false);
  const [isDecodingWaveform, setIsDecodingWaveform] = useState(false);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('saved');
  const [totalStorageBytes, setTotalStorageBytes] = useState(0);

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
      const [rows, bytes] = await Promise.all([listProjects(), getTotalMediaBytes()]);
      setProjects(rows.map(normalizeProjectRecord));
      setTotalStorageBytes(bytes);
    } catch {
      // Ignore transient storage stat errors
    }
  }, []);

  const persistNow = useCallback(
    async (record: ProjectRecord) => {
      try {
        await saveProject(record);
        setSaveStatus('saved');
        await refreshStorageStats();
      } catch {
        setSaveStatus('error');
      }
    },
    [refreshStorageStats],
  );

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

  const loadProjectIntoEngine = useCallback(
    async (rawProj: ProjectRecord) => {
      const proj = normalizeProjectRecord(rawProj);
      const engine = engineRef.current;
      if (!engine) return;

      engine.unload();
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
      if (!blob) {
        setHasMediaBlob(false);
        return;
      }

      try {
        const info = await engine.loadBlob(blob);
        setHasMediaBlob(true);
        setStretchMode(info.stretchMode);
        const resolvedDuration = info.duration || proj.audio.duration || 0;
        setDuration(resolvedDuration);
        setHasVideo(info.hasVideo);
        const targetTime = clamp(proj.lastTime || 0, 0, Math.max(0, resolvedDuration));
        engine.seek(targetTime);
        setCurrentTime(targetTime);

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
        setHasMediaBlob(false);
        showToast('Saved media could not be played in this browser.');
      }
    },
    [showToast],
  );

  // Initialize Audio Engine & hydrate most recent project from IndexedDB
  useEffect(() => {
    const engine = new HtmlMediaAudioEngine({
      onTimeUpdate: (time) => {
        setCurrentTime(time);
        const now = performance.now();
        if (now - lastTimePersistRef.current > 2000 && activeProjectRef.current) {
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

    let cancelled = false;
    (async () => {
      try {
        const [rows, bytes] = await Promise.all([listProjects(), getTotalMediaBytes()]);
        if (cancelled) return;
        const normalized = rows.map(normalizeProjectRecord);
        setProjects(normalized);
        setTotalStorageBytes(bytes);
        if (normalized.length > 0) {
          await loadProjectIntoEngine(normalized[0]);
        }
      } catch {
        // IndexedDB unavailable or empty
      } finally {
        if (!cancelled) setIsHydrating(false);
      }
    })();

    return () => {
      cancelled = true;
      if (autosaveTimerRef.current) window.clearTimeout(autosaveTimerRef.current);
      engine.destroy();
      engineRef.current = null;
    };
  }, [loadProjectIntoEngine, showToast]);

  const handleLoadMediaFile = useCallback(
    async (file: File, attachToProjectId?: string) => {
      if (!isSupportedMediaFile(file)) {
        showToast('Unsupported file. Please choose MP3, MP4, FLAC, or WAV.');
        return;
      }

      const engine = engineRef.current;
      if (!engine) return;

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
        await saveProject(record);

        const seekTime = existing ? clamp(existing.lastTime, 0, info.duration || 0) : 0;
        engine.seek(seekTime);

        setActiveProject(record);
        activeProjectRef.current = record;
        setHasMediaBlob(true);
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
          if (decoded && activeProjectRef.current?.id === projectId) {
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
        setSaveStatus('error');
        showToast(err instanceof Error ? err.message : 'Failed to load media file.');
      } finally {
        setIsDecodingWaveform(false);
      }
    },
    [refreshStorageStats, showToast],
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
      const cur = engineRef.current?.getCurrentTime() ?? currentTime;
      handleSeek(cur + delta);
    },
    [currentTime, handleSeek, hasMediaBlob],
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
    const t = Number(currentTime.toFixed(2));
    let nextB = proj.loop.b;
    if (nextB !== null && nextB <= t) {
      nextB = duration > 0 ? Math.min(duration, t + 4) : t + 4;
    }
    updateLoop({ ...proj.loop, a: t, b: nextB });
  }, [currentTime, duration, hasMediaBlob, updateLoop]);

  const handleSetB = useCallback(() => {
    const proj = activeProjectRef.current;
    if (!proj || !hasMediaBlob) return;
    const t = Number(currentTime.toFixed(2));
    let nextA = proj.loop.a;
    if (nextA === null || nextA >= t) {
      nextA = Math.max(0, t - 4);
    }
    updateLoop({ a: nextA, b: t, enabled: t > nextA });
  }, [currentTime, hasMediaBlob, updateLoop]);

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
        engineRef.current?.unload();
        setIsPlaying(false);
        setShowVideo(false);
      }

      await deleteProject(targetId);
      const remaining = (await listProjects()).map(normalizeProjectRecord);
      const bytes = await getTotalMediaBytes();
      setProjects(remaining);
      setTotalStorageBytes(bytes);

      if (wasActive) {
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
    [loadProjectIntoEngine, showToast],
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
    await clearAllData();
    setProjects([]);
    setTotalStorageBytes(0);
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
  }, [showToast]);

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
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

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
        const t = Number(currentTime.toFixed(1));
        handleAddLabel(t, `Mark @ ${formatTime(t)}`);
        showToast(`Marked @ ${formatTime(t)}`);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    currentTime,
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
          onOpenProjects={() => setIsDrawerOpen(true)}
          onOpenLoadMedia={() => setModal({ type: 'loadMedia' })}
          onExportJson={handleExportJson}
          onTriggerImportJson={() => jsonInputRef.current?.click()}
          onRequestReset={() => {
            if (activeProject) {
              setModal({ type: 'reset', projectTitle: activeProject.title });
            }
          }}
          onRequestRemove={() => {
            if (activeProject) {
              setPendingRemoveId(activeProject.id);
              setModal({
                type: 'remove',
                projectTitle: activeProject.title,
                fileSize: activeProject.audio.fileSize,
              });
            }
          }}
          onOpenShortcuts={() => setModal({ type: 'shortcuts' })}
          onToggleVideo={() => setShowVideo((v) => !v)}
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

            {/* Waveform + Transport + Collapsible EQ Card */}
            <section className="bg-[var(--bg-card)] border border-[var(--border-subtle)] rounded-xl p-3 sm:p-4 space-y-3">
              <WaveformCanvas
                peaks={activeProject.peaks}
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
                disabled={!hasMediaBlob}
                onToggleEq={() => setIsEqOpen((v) => !v)}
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
                onNudge={handleNudge}
                onSetA={handleSetA}
                onSetB={handleSetB}
                onToggleLoop={handleToggleLoop}
                onClearLoop={handleClearLoop}
                onSetSpeed={handleSetSpeed}
                onSetPitch={handleSetPitch}
              />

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
