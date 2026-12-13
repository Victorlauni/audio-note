/// <reference lib="webworker" />

import * as ort from 'onnxruntime-web/webgpu';
import {
  BASIC_PITCH_MODEL_SPEC,
  ensureBasicPitchInOpfs,
} from '../storage/opfsModelCache';
import {
  MIDI_PITCH_RANGES,
  type MidiDualTrackLabels,
  type MidiNoteEvent,
  type MidiPitchRangePreset,
  type MidiTabProgress,
  type MidiTabScope,
  type MidiTabSource,
} from '../types/midiTab';
import {
  BASIC_PITCH_SAMPLE_RATE,
  NUM_CONTOUR_BINS,
  NUM_NOTE_BINS,
  decodeBasicPitchFrames,
  mergeAndDeduplicateDualTrackNotes,
} from './midiTabTools';
import { downmixAndResampleTo22050 } from './musicAnalysisDsp';

const ORT_WASM_CDN =
  'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';
const AUDIO_N_SAMPLES = 43844;
const HALF_OVERLAP_FRAMES = 15;
const OVERLAP_SAMPLES = 30 * 256; // 7680
const HOP_SAMPLES = AUDIO_N_SAMPLES - OVERLAP_SAMPLES; // 36164

ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = ORT_WASM_CDN;

export type MidiTabWorkerRequest =
  | {
      type: 'transcribe';
      jobId: number;
      scope: MidiTabScope;
      source: MidiTabSource;
      rangePreset: MidiPitchRangePreset;
      rangeStart: number;
      rangeEnd: number;
      sampleRate: number;
      left: Float32Array;
      right: Float32Array;
      secondaryLeft?: Float32Array;
      secondaryRight?: Float32Array;
      trackLabels?: MidiDualTrackLabels;
    }
  | {
      type: 'cancel';
      jobId: number;
    };

export type MidiTabWorkerResponse =
  | {
      type: 'progress';
      jobId: number;
      progress: MidiTabProgress;
    }
  | {
      type: 'result';
      jobId: number;
      scope: MidiTabScope;
      source: MidiTabSource;
      rangePreset: MidiPitchRangePreset;
      rangeStart: number;
      rangeEnd: number;
      notes: MidiNoteEvent[];
      backend: 'webgpu' | 'wasm';
      trackLabels?: MidiDualTrackLabels;
      dedupedCount?: number;
    }
  | {
      type: 'cancelled';
      jobId: number;
    }
  | {
      type: 'error';
      jobId: number;
      message: string;
    };

let cachedSession: ort.InferenceSession | null = null;
let cachedBackend: 'webgpu' | 'wasm' = 'wasm';
let activeJobId = 0;
let activeAbort: AbortController | null = null;

function postProgress(jobId: number, progress: MidiTabProgress): void {
  self.postMessage({
    type: 'progress',
    jobId,
    progress,
  } satisfies MidiTabWorkerResponse);
}

async function hasWebGpu(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !('gpu' in navigator)) return false;
  try {
    const gpu = (navigator as unknown as {
      gpu?: { requestAdapter: () => Promise<unknown | null> };
    }).gpu;
    return Boolean(await gpu?.requestAdapter());
  } catch {
    return false;
  }
}

async function getSession(
  jobId: number,
  signal: AbortSignal,
): Promise<{ session: ort.InferenceSession; backend: 'webgpu' | 'wasm' }> {
  if (cachedSession) {
    return { session: cachedSession, backend: cachedBackend };
  }

  let lastReport = 0;
  const buffer = await ensureBasicPitchInOpfs({
    signal,
    onProgress: (downloadedBytes, totalBytes) => {
      const now = performance.now();
      if (now - lastReport < 90 && downloadedBytes < totalBytes) return;
      lastReport = now;
      postProgress(jobId, {
        phase: 'downloading',
        message: `Downloading ${BASIC_PITCH_MODEL_SPEC.label} (${BASIC_PITCH_MODEL_SPEC.approxLabel})...`,
        progress: totalBytes > 0 ? Math.min(1, downloadedBytes / totalBytes) : 0,
        downloadedBytes,
        totalBytes,
      });
    },
  });

  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');

  const canWebGpu = await hasWebGpu();
  let session: ort.InferenceSession;
  let backend: 'webgpu' | 'wasm' = canWebGpu ? 'webgpu' : 'wasm';

  if (canWebGpu) {
    try {
      session = await ort.InferenceSession.create(buffer, {
        executionProviders: ['webgpu'],
        graphOptimizationLevel: 'all',
      });
      backend = 'webgpu';
    } catch {
      session = await ort.InferenceSession.create(buffer, {
        executionProviders: ['wasm'],
        graphOptimizationLevel: 'all',
      });
      backend = 'wasm';
    }
  } else {
    session = await ort.InferenceSession.create(buffer, {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all',
    });
    backend = 'wasm';
  }

  cachedSession = session;
  cachedBackend = backend;
  return { session, backend };
}

function resolveOutputNames(
  outputs: Record<string, ort.Tensor>,
  outputNames: readonly string[],
): { noteName: string; onsetName: string; contourName: string | null } {
  let contourName: string | null = null;
  const bin88Names: string[] = [];

  for (const name of outputNames) {
    const t = outputs[name];
    if (!t) continue;
    const lastDim = t.dims[t.dims.length - 1];
    if (lastDim === NUM_CONTOUR_BINS) {
      contourName = name;
    } else if (lastDim === NUM_NOTE_BINS) {
      bin88Names.push(name);
    }
  }

  const byNoteLabel = bin88Names.find((n) => n === 'StatefulPartitionedCall:1' || n.toLowerCase().includes('note'));
  const byOnsetLabel = bin88Names.find((n) => n === 'StatefulPartitionedCall:2' || n.toLowerCase().includes('onset'));
  const noteName = byNoteLabel ?? bin88Names[0] ?? outputNames[1] ?? outputNames[0];
  const onsetName =
    byOnsetLabel ??
    bin88Names.find((n) => n !== noteName) ??
    outputNames[2] ??
    outputNames[1];

  return { noteName, onsetName, contourName };
}

async function runSingleBasicPitchPass(params: {
  session: ort.InferenceSession;
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
  rangePreset: MidiPitchRangePreset;
  rangeStart: number;
  rangeEnd: number;
  jobId: number;
  signal: AbortSignal;
  progressBase: number;
  progressSpan: number;
  passLabel?: string;
}): Promise<MidiNoteEvent[] | null> {
  const {
    session,
    left,
    right,
    sampleRate,
    rangePreset,
    rangeStart,
    rangeEnd,
    jobId,
    signal,
    progressBase,
    progressSpan,
    passLabel,
  } = params;

  const mono = downmixAndResampleTo22050(left, right, sampleRate);
  const padPre = OVERLAP_SAMPLES >> 1;
  const padded = new Float32Array(padPre + mono.length + AUDIO_N_SAMPLES);
  padded.set(mono, padPre);

  const starts: number[] = [];
  for (let pos = 0; pos < mono.length; pos += HOP_SAMPLES) {
    starts.push(pos);
  }
  if (starts.length === 0) starts.push(0);

  const inName = session.inputNames[0] ?? 'serving_default_input_2:0';
  const chunkBuf = new Float32Array(AUDIO_N_SAMPLES);
  const noteChunks: Float32Array[] = [];
  const onsetChunks: Float32Array[] = [];
  const contourChunks: Float32Array[] = [];
  let totalFrames = 0;

  for (let c = 0; c < starts.length; c++) {
    if (signal.aborted || activeJobId !== jobId) {
      return null;
    }

    postProgress(jobId, {
      phase: 'transcribing',
      message: passLabel
        ? `Transcribing ${passLabel} · window ${c + 1} / ${starts.length}...`
        : `Transcribing window ${c + 1} / ${starts.length}...`,
      progress: progressBase + progressSpan * (c / starts.length),
    });

    const s = starts[c];
    chunkBuf.set(padded.subarray(s, s + AUDIO_N_SAMPLES));
    const inTensor = new ort.Tensor('float32', chunkBuf, [1, AUDIO_N_SAMPLES, 1]);

    let outputs: Record<string, ort.Tensor>;
    try {
      outputs = await session.run({ [inName]: inTensor });
    } finally {
      inTensor.dispose();
    }

    const { noteName, onsetName, contourName } = resolveOutputNames(
      outputs,
      session.outputNames,
    );

    const noteTensor = outputs[noteName];
    const onsetTensor = outputs[onsetName];
    const contourTensor = contourName ? outputs[contourName] : null;

    const chunkFrames = noteTensor.dims[1] || Math.floor(noteTensor.size / NUM_NOTE_BINS);
    const noteData = (await noteTensor.getData()) as Float32Array;
    const onsetData = (await onsetTensor.getData()) as Float32Array;
    const contourData = contourTensor
      ? ((await contourTensor.getData()) as Float32Array)
      : null;

    noteTensor.dispose();
    onsetTensor.dispose();
    contourTensor?.dispose();

    // Drop half-overlap edges cleanly at chunk boundaries (matching Basic Pitch unwrapping)
    const trimStart = HALF_OVERLAP_FRAMES;
    const trimEnd = chunkFrames - HALF_OVERLAP_FRAMES;

    if (trimEnd > trimStart) {
      const keep = trimEnd - trimStart;
      noteChunks.push(
        noteData.slice(trimStart * NUM_NOTE_BINS, trimEnd * NUM_NOTE_BINS),
      );
      onsetChunks.push(
        onsetData.slice(trimStart * NUM_NOTE_BINS, trimEnd * NUM_NOTE_BINS),
      );
      if (contourData) {
        contourChunks.push(
          contourData.slice(
            trimStart * NUM_CONTOUR_BINS,
            trimEnd * NUM_CONTOUR_BINS,
          ),
        );
      }
      totalFrames += keep;
    }
  }

  if (signal.aborted || activeJobId !== jobId) {
    return null;
  }

  const stitchedNotes = new Float32Array(totalFrames * NUM_NOTE_BINS);
  const stitchedOnsets = new Float32Array(totalFrames * NUM_NOTE_BINS);
  const hasContour = contourChunks.length === noteChunks.length;
  const stitchedContours = hasContour
    ? new Float32Array(totalFrames * NUM_CONTOUR_BINS)
    : null;

  let frameCursor = 0;
  for (let i = 0; i < noteChunks.length; i++) {
    const fLen = noteChunks[i].length / NUM_NOTE_BINS;
    stitchedNotes.set(noteChunks[i], frameCursor * NUM_NOTE_BINS);
    stitchedOnsets.set(onsetChunks[i], frameCursor * NUM_NOTE_BINS);
    if (stitchedContours && contourChunks[i]) {
      stitchedContours.set(contourChunks[i], frameCursor * NUM_CONTOUR_BINS);
    }
    frameCursor += fLen;
  }

  // Anchor each retained window to the audio hop to avoid cumulative drift.
  const bounds = MIDI_PITCH_RANGES[rangePreset];
  const framesPerSecond = totalFrames / starts.length * BASIC_PITCH_SAMPLE_RATE / HOP_SAMPLES;

  const rawEvents = decodeBasicPitchFrames(
    stitchedNotes,
    stitchedOnsets,
    stitchedContours,
    Math.min(totalFrames, Math.ceil((rangeEnd - rangeStart) * framesPerSecond)),
    {
      onsetThreshold: 0.28,
      frameThreshold: 0.22,
      minFrames: 3,
      minMidi: bounds.minMidi,
      maxMidi: bounds.maxMidi,
      timeOffsetSec: rangeStart,
      framesPerSecond,
    },
  ).filter((ev) => ev.start < rangeEnd);

  return rawEvents.map((ev) => ({
    ...ev,
    start: Math.max(rangeStart, ev.start),
    duration: Math.min(ev.duration, rangeEnd - Math.max(rangeStart, ev.start)),
  }));
}

async function handleTranscribe(
  req: Extract<MidiTabWorkerRequest, { type: 'transcribe' }>,
): Promise<void> {
  const {
    jobId,
    scope,
    source,
    rangePreset,
    rangeStart,
    rangeEnd,
    sampleRate,
    left,
    right,
    secondaryLeft,
    secondaryRight,
    trackLabels,
  } = req;

  activeJobId = jobId;
  activeAbort?.abort();
  const abortController = new AbortController();
  activeAbort = abortController;
  const { signal } = abortController;

  try {
    const { session, backend } = await getSession(jobId, signal);
    if (signal.aborted || activeJobId !== jobId) {
      self.postMessage({ type: 'cancelled', jobId } satisfies MidiTabWorkerResponse);
      return;
    }

    const isDualPass =
      source === 'guitar-dual' &&
      Boolean(secondaryLeft && secondaryRight && secondaryLeft.length > 0);

    if (isDualPass && secondaryLeft && secondaryRight) {
      const leadEvents = await runSingleBasicPitchPass({
        session,
        left,
        right,
        sampleRate,
        rangePreset,
        rangeStart,
        rangeEnd,
        jobId,
        signal,
        progressBase: 0.08,
        progressSpan: 0.4,
        passLabel: trackLabels?.lead ?? 'Lead / Sub-A',
      });
      if (!leadEvents) {
        self.postMessage({ type: 'cancelled', jobId } satisfies MidiTabWorkerResponse);
        return;
      }

      const rhythmEvents = await runSingleBasicPitchPass({
        session,
        left: secondaryLeft,
        right: secondaryRight,
        sampleRate,
        rangePreset,
        rangeStart,
        rangeEnd,
        jobId,
        signal,
        progressBase: 0.48,
        progressSpan: 0.4,
        passLabel: trackLabels?.rhythm ?? 'Rhythm / Sub-B',
      });
      if (!rhythmEvents) {
        self.postMessage({ type: 'cancelled', jobId } satisfies MidiTabWorkerResponse);
        return;
      }

      postProgress(jobId, {
        phase: 'decoding',
        message: 'Deduplicating cross-bleed & building dual-track tab...',
        progress: 0.93,
      });

      const { notes, dedupedCount } = mergeAndDeduplicateDualTrackNotes(
        leadEvents,
        rhythmEvents,
      );

      self.postMessage({
        type: 'result',
        jobId,
        scope,
        source,
        rangePreset,
        rangeStart,
        rangeEnd,
        notes,
        backend,
        trackLabels,
        dedupedCount,
      } satisfies MidiTabWorkerResponse);
      return;
    }

    const singleEvents = await runSingleBasicPitchPass({
      session,
      left,
      right,
      sampleRate,
      rangePreset,
      rangeStart,
      rangeEnd,
      jobId,
      signal,
      progressBase: 0.1,
      progressSpan: 0.78,
    });
    if (!singleEvents) {
      self.postMessage({ type: 'cancelled', jobId } satisfies MidiTabWorkerResponse);
      return;
    }

    postProgress(jobId, {
      phase: 'decoding',
      message: 'Decoding notes, pitch bends & fretboard tab...',
      progress: 0.92,
    });

    self.postMessage({
      type: 'result',
      jobId,
      scope,
      source,
      rangePreset,
      rangeStart,
      rangeEnd,
      notes: singleEvents,
      backend,
    } satisfies MidiTabWorkerResponse);
  } catch (err) {
    if (
      signal.aborted ||
      (err instanceof DOMException && err.name === 'AbortError')
    ) {
      self.postMessage({ type: 'cancelled', jobId } satisfies MidiTabWorkerResponse);
      return;
    }
    const message =
      err instanceof Error ? err.message : 'MIDI & tab transcription failed.';
    self.postMessage({ type: 'error', jobId, message } satisfies MidiTabWorkerResponse);
  }
}

self.onmessage = (event: MessageEvent<MidiTabWorkerRequest>) => {
  const data = event.data;
  if (data.type === 'cancel') {
    if (data.jobId === activeJobId) {
      activeJobId = 0;
      activeAbort?.abort();
    }
    return;
  }
  if (data.type === 'transcribe') {
    void handleTranscribe(data);
  }
};
