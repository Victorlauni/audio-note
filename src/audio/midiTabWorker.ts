/// <reference lib="webworker" />

import * as ort from 'onnxruntime-web/webgpu';
import {
  ensureBasicPitchInOpfs,
  ensureMuscriptorMediumInOpfs,
  ensureMuscriptorSmallInOpfs,
} from '../storage/opfsModelCache';
import {
  MIDI_PITCH_RANGES,
  MUSCRIPTOR_INSTRUMENT_PRESETS,
  type MidiDualTrackLabels,
  type MidiNoteEvent,
  type MidiPitchRangePreset,
  type MidiTabProgress,
  type MidiTabScope,
  type MidiTabSource,
  type MidiTranscriptionEngine,
  type MuscriptorInstrumentPreset,
} from '../types/midiTab';
import {
  BASIC_PITCH_SAMPLE_RATE,
  NUM_CONTOUR_BINS,
  NUM_NOTE_BINS,
  decodeBasicPitchFrames,
  mergeAndDeduplicateDualTrackNotes,
} from './midiTabTools';
import {
  MT3_FULL_PLUS_GROUP_IDS,
  MUSCRIPTOR_CHUNK_SAMPLES,
  MUSCRIPTOR_MEL_BINS,
  MUSCRIPTOR_MEL_FRAMES,
  MuscriptorOpenNoteTracker,
  TOKEN_EOS,
  TOKEN_PAD,
  TOKEN_UNK,
  VOCAB_SIZE,
  buildForbiddenTokenSet,
  computeMuscriptorLogMel,
  downsampleStereoTo16kMono,
  encodeTiePrologueTokens,
} from './muscriptorTools';
import { downmixAndResampleTo22050 } from './musicAnalysisDsp';

const ORT_WASM_CDN =
  'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';
const AUDIO_N_SAMPLES = 43844;
const HALF_OVERLAP_FRAMES = 15;
const OVERLAP_SAMPLES = 30 * 256; // 7680
const HOP_SAMPLES = AUDIO_N_SAMPLES - OVERLAP_SAMPLES; // 36164

const MUSCRIPTOR_MAX_CHUNK_TOKENS = 1200;
const MUSCRIPTOR_SMALL_BOS = 1393n;
const MUSCRIPTOR_MEDIUM_BOS = 1395n;
const MUSCRIPTOR_MEDIUM_LAYERS = 24;

ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = ORT_WASM_CDN;
ort.env.logLevel = 'error';

export type MidiTabWorkerRequest =
  | {
      type: 'transcribe';
      jobId: number;
      engine: MidiTranscriptionEngine;
      instrumentPreset?: MuscriptorInstrumentPreset;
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
      engine: MidiTranscriptionEngine;
      instrumentPreset?: MuscriptorInstrumentPreset;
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

let cachedBasicPitch: { session: ort.InferenceSession; backend: 'webgpu' | 'wasm' } | null = null;
let cachedMuscriptorSmall: {
  cond: ort.InferenceSession;
  lm: ort.InferenceSession;
  backend: 'webgpu' | 'wasm';
} | null = null;
let cachedMuscriptorMedium: {
  cond: ort.InferenceSession;
  lm: ort.InferenceSession;
} | null = null;

let activeJobId = 0;
let activeAbort: AbortController | null = null;

async function releaseMuscriptorCaches(except?: 'small' | 'medium'): Promise<void> {
  if (except !== 'small' && cachedMuscriptorSmall) {
    try {
      await cachedMuscriptorSmall.cond.release();
      await cachedMuscriptorSmall.lm.release();
    } catch {
      // Ignore session release errors
    }
    cachedMuscriptorSmall = null;
  }
  if (except !== 'medium' && cachedMuscriptorMedium) {
    try {
      await cachedMuscriptorMedium.cond.release();
      await cachedMuscriptorMedium.lm.release();
    } catch {
      // Ignore session release errors
    }
    cachedMuscriptorMedium = null;
  }
}

function postProgress(jobId: number, progress: MidiTabProgress): void {
  self.postMessage({
    type: 'progress',
    jobId,
    progress,
  } satisfies MidiTabWorkerResponse);
}

async function getWebGpuCapabilities(): Promise<{
  supported: boolean;
  hasShaderF16: boolean;
}> {
  if (typeof navigator === 'undefined' || !('gpu' in navigator)) {
    return { supported: false, hasShaderF16: false };
  }
  try {
    const gpu = (navigator as unknown as {
      gpu?: {
        requestAdapter: () => Promise<{ features?: Set<string> } | null>;
      };
    }).gpu;
    const adapter = await gpu?.requestAdapter();
    if (!adapter) return { supported: false, hasShaderF16: false };
    return {
      supported: true,
      hasShaderF16: Boolean(adapter.features?.has('shader-f16')),
    };
  } catch {
    return { supported: false, hasShaderF16: false };
  }
}

async function createSessionWithFallback(
  source: ArrayBuffer | Uint8Array,
  preferWebGpu: boolean,
  externalData?: ort.InferenceSession.SessionOptions['externalData'],
  webgpuPreferredOutputLocation?: ort.InferenceSession.SessionOptions['preferredOutputLocation'],
): Promise<{ session: ort.InferenceSession; backend: 'webgpu' | 'wasm' }> {
  const bytes = source instanceof Uint8Array ? source : new Uint8Array(source);
  if (preferWebGpu) {
    try {
      const session = await ort.InferenceSession.create(bytes, {
        executionProviders: ['webgpu'],
        graphOptimizationLevel: 'all',
        logSeverityLevel: 3,
        ...(externalData ? { externalData } : {}),
        ...(webgpuPreferredOutputLocation
          ? { preferredOutputLocation: webgpuPreferredOutputLocation }
          : {}),
      });
      return { session, backend: 'webgpu' };
    } catch {
      // Fall back to CPU WASM if WebGPU session creation fails
    }
  }
  const session = await ort.InferenceSession.create(bytes, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
    logSeverityLevel: 3,
    ...(externalData ? { externalData } : {}),
  });
  return { session, backend: 'wasm' };
}

async function getBasicPitchSession(
  jobId: number,
  signal: AbortSignal,
): Promise<{ session: ort.InferenceSession; backend: 'webgpu' | 'wasm' }> {
  if (cachedBasicPitch) return cachedBasicPitch;

  let lastReport = 0;
  const buffer = await ensureBasicPitchInOpfs({
    signal,
    onProgress: (downloadedBytes, totalBytes) => {
      const now = performance.now();
      if (now - lastReport < 90 && downloadedBytes < totalBytes) return;
      lastReport = now;
      postProgress(jobId, {
        phase: 'downloading',
        message: 'Downloading Spotify Basic Pitch (~230 kB)...',
        progress: totalBytes > 0 ? Math.min(1, downloadedBytes / totalBytes) : 0,
        downloadedBytes,
        totalBytes,
      });
    },
  });

  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  const caps = await getWebGpuCapabilities();
  cachedBasicPitch = await createSessionWithFallback(buffer, caps.supported);
  return cachedBasicPitch;
}

async function getMuscriptorSmallSessions(
  jobId: number,
  signal: AbortSignal,
): Promise<{
  cond: ort.InferenceSession;
  lm: ort.InferenceSession;
  backend: 'webgpu' | 'wasm';
}> {
  if (cachedMuscriptorSmall) return cachedMuscriptorSmall;
  await releaseMuscriptorCaches('small');

  let lastReport = 0;
  const { condBuffer, lmBuffer } = await ensureMuscriptorSmallInOpfs({
    signal,
    onProgress: (downloadedBytes, totalBytes) => {
      const now = performance.now();
      if (now - lastReport < 90 && downloadedBytes < totalBytes) return;
      lastReport = now;
      postProgress(jobId, {
        phase: 'downloading',
        message: 'Downloading MuScriptor Small (~393 MB)...',
        progress: totalBytes > 0 ? Math.min(1, downloadedBytes / totalBytes) : 0,
        downloadedBytes,
        totalBytes,
      });
    },
  });

  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  postProgress(jobId, {
    phase: 'transcribing',
    message: 'Initializing MuScriptor Small ONNX sessions...',
    progress: 0.04,
  });

  const caps = await getWebGpuCapabilities();
  const lmRes = await createSessionWithFallback(lmBuffer, caps.supported, undefined, {
    logits: 'cpu',
    present_k: 'gpu-buffer',
    present_v: 'gpu-buffer',
  });
  const useWebGpuForCond = lmRes.backend === 'webgpu';
  const condRes = await createSessionWithFallback(
    condBuffer,
    useWebGpuForCond,
    undefined,
    useWebGpuForCond ? { prefix: 'gpu-buffer' } : undefined,
  );

  cachedMuscriptorSmall = {
    cond: condRes.session,
    lm: lmRes.session,
    backend: lmRes.backend,
  };
  return cachedMuscriptorSmall;
}

function buildMuscriptorMediumPreferredOutputLocation(): Record<
  string,
  ort.Tensor.DataLocation
> {
  const locations: Record<string, ort.Tensor.DataLocation> = {
    logits: 'cpu',
  };
  for (let l = 0; l < MUSCRIPTOR_MEDIUM_LAYERS; l++) {
    locations[`present.${l}.key`] = 'gpu-buffer';
    locations[`present.${l}.value`] = 'gpu-buffer';
  }
  return locations;
}

async function getMuscriptorMediumSessions(
  jobId: number,
  signal: AbortSignal,
): Promise<{
  cond: ort.InferenceSession;
  lm: ort.InferenceSession;
  backend: 'webgpu';
}> {
  const caps = await getWebGpuCapabilities();
  if (!caps.supported || !caps.hasShaderF16) {
    throw new Error(
      'MuScriptor Medium requires a browser and GPU with WebGPU shader-f16 support. Use MuScriptor Small or Basic Pitch instead.',
    );
  }
  if (cachedMuscriptorMedium) {
    return { ...cachedMuscriptorMedium, backend: 'webgpu' };
  }
  await releaseMuscriptorCaches('medium');

  let lastReport = 0;
  const { condBuffer, condDataBuffer, lmBuffer, lmDataBuffer } =
    await ensureMuscriptorMediumInOpfs({
      signal,
      onProgress: (downloadedBytes, totalBytes) => {
        const now = performance.now();
        if (now - lastReport < 90 && downloadedBytes < totalBytes) return;
        lastReport = now;
        postProgress(jobId, {
          phase: 'downloading',
          message: 'Downloading MuScriptor Medium (~588 MB)...',
          progress: totalBytes > 0 ? Math.min(1, downloadedBytes / totalBytes) : 0,
          downloadedBytes,
          totalBytes,
        });
      },
    });

  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  postProgress(jobId, {
    phase: 'transcribing',
    message: 'Initializing MuScriptor Medium WebGPU FP16 sessions...',
    progress: 0.04,
  });

  const cond = await ort.InferenceSession.create(new Uint8Array(condBuffer), {
    executionProviders: ['webgpu'],
    graphOptimizationLevel: 'all',
    logSeverityLevel: 3,
    preferredOutputLocation: { condition_embeds: 'gpu-buffer' },
    externalData: [
      { path: 'conditioner.onnx.data', data: new Uint8Array(condDataBuffer) },
    ],
  });
  const lm = await ort.InferenceSession.create(new Uint8Array(lmBuffer), {
    executionProviders: ['webgpu'],
    graphOptimizationLevel: 'all',
    logSeverityLevel: 3,
    preferredOutputLocation: buildMuscriptorMediumPreferredOutputLocation(),
    externalData: [
      { path: 'model.onnx.data', data: new Uint8Array(lmDataBuffer) },
    ],
  });

  cachedMuscriptorMedium = { cond, lm };
  return { cond, lm, backend: 'webgpu' };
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

function resolveInstrumentConditioning(
  preset: MuscriptorInstrumentPreset | undefined,
): { groupIds: number[]; forbidden: Set<number> } {
  const spec =
    MUSCRIPTOR_INSTRUMENT_PRESETS.find((p) => p.id === preset) ??
    MUSCRIPTOR_INSTRUMENT_PRESETS[0];
  const groupIds: number[] = [];
  for (const name of spec.groups) {
    const gid = MT3_FULL_PLUS_GROUP_IDS[name];
    if (gid !== undefined) groupIds.push(gid);
  }
  return {
    groupIds,
    forbidden: buildForbiddenTokenSet(spec.groups),
  };
}

function pickGreedyToken(
  logitsData: Float32Array,
  offset: number,
  forbidden: Set<number>,
): number {
  let bestIdx = TOKEN_EOS;
  let bestVal = -Infinity;
  const end = Math.min(logitsData.length, offset + VOCAB_SIZE);
  for (let i = offset; i < end; i++) {
    const tok = i - offset;
    if (tok === TOKEN_PAD || tok === TOKEN_UNK || forbidden.has(tok)) continue;
    const val = logitsData[i];
    if (val > bestVal) {
      bestVal = val;
      bestIdx = tok;
    }
  }
  return bestIdx;
}

async function runMuscriptorSmallPass(params: {
  cond: ort.InferenceSession;
  lm: ort.InferenceSession;
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
  rangePreset: MidiPitchRangePreset;
  rangeStart: number;
  rangeEnd: number;
  instrumentPreset?: MuscriptorInstrumentPreset;
  jobId: number;
  signal: AbortSignal;
  progressBase: number;
  progressSpan: number;
  passLabel?: string;
}): Promise<MidiNoteEvent[] | null> {
  const {
    cond,
    lm,
    left,
    right,
    sampleRate,
    rangePreset,
    rangeStart,
    rangeEnd,
    instrumentPreset,
    jobId,
    signal,
    progressBase,
    progressSpan,
    passLabel,
  } = params;

  const mono = downsampleStereoTo16kMono(left, right, sampleRate);
  const numChunks = Math.max(1, Math.ceil(mono.length / MUSCRIPTOR_CHUNK_SAMPLES));
  const { groupIds, forbidden } = resolveInstrumentConditioning(instrumentPreset);

  const instArray =
    groupIds.length > 0
      ? BigInt64Array.from(groupIds, (g) => BigInt(g + 2))
      : new BigInt64Array([1n]);
  const instTensor = new ort.Tensor('int64', instArray, [1, instArray.length]);
  const dsTensor = new ort.Tensor('int64', new BigInt64Array([1n]), [1, 1]);
  const emptyPrefix = new ort.Tensor('float32', new Float32Array(0), [1, 0, 768]);

  const tracker = new MuscriptorOpenNoteTracker();
  const chunkBuf = new Float32Array(MUSCRIPTOR_CHUNK_SAMPLES);
  const engineLabel = passLabel ? `MuScriptor ${passLabel}` : 'MuScriptor Small';

  try {
    for (let c = 0; c < numChunks; c++) {
      if (signal.aborted || activeJobId !== jobId) return null;

      postProgress(jobId, {
        phase: 'transcribing',
        message: `${engineLabel} · chunk ${c + 1}/${numChunks} · encoding audio...`,
        progress: progressBase + progressSpan * (c / numChunks),
      });

      chunkBuf.fill(0);
      const srcStart = c * MUSCRIPTOR_CHUNK_SAMPLES;
      const slice = mono.subarray(srcStart, srcStart + MUSCRIPTOR_CHUNK_SAMPLES);
      chunkBuf.set(slice, 0);

      const seekTime = c * 5;
      const nextSeekTime = c + 1 < numChunks ? (c + 1) * 5 : null;
      tracker.beginChunk(seekTime, nextSeekTime);

      const tieTokens =
        c > 0 ? encodeTiePrologueTokens(tracker.openKeys()) : [];
      for (const tok of tieTokens) {
        tracker.feedToken(tok);
      }

      const audioTensor = new ort.Tensor('float32', chunkBuf, [
        1,
        MUSCRIPTOR_CHUNK_SAMPLES,
      ]);
      let prefixTensor: ort.Tensor | null = null;
      let pastK: ort.Tensor | null = null;
      let pastV: ort.Tensor | null = null;

      try {
        const condOut = await cond.run({
          audio: audioTensor,
          instrument: instTensor,
          dataset: dsTensor,
        });
        prefixTensor = condOut.prefix;

        const prefillTokens = BigInt64Array.from([
          MUSCRIPTOR_SMALL_BOS,
          ...tieTokens.map((t) => BigInt(t)),
        ]);
        let curTokens = new ort.Tensor('int64', prefillTokens, [
          1,
          prefillTokens.length,
        ]);
        pastK = new ort.Tensor('float32', new Float32Array(0), [14, 1, 0, 12, 64]);
        pastV = new ort.Tensor('float32', new Float32Array(0), [14, 1, 0, 12, 64]);

        postProgress(jobId, {
          phase: 'transcribing',
          message:
            c === 0
              ? `${engineLabel} · chunk 1/${numChunks} · prefill & compiling WebGPU shaders...`
              : `${engineLabel} · chunk ${c + 1}/${numChunks} · prefill...`,
          progress: progressBase + progressSpan * ((c + 0.04) / numChunks),
        });

        let decodeStartMs = 0;
        let lastProgressMs = 0;

        for (let step = 0; step < MUSCRIPTOR_MAX_CHUNK_TOKENS; step++) {
          if (signal.aborted || activeJobId !== jobId) {
            curTokens.dispose();
            return null;
          }

          const lmOut: Record<string, ort.Tensor> = await lm.run({
            tokens: curTokens,
            prefix: step === 0 ? (prefixTensor ?? emptyPrefix) : emptyPrefix,
            past_k: pastK!,
            past_v: pastV!,
          });
          curTokens.dispose();
          pastK?.dispose();
          pastV?.dispose();

          if (step === 0) {
            prefixTensor?.dispose();
            prefixTensor = null;
          }

          pastK = lmOut.present_k;
          pastV = lmOut.present_v;

          const logitsTensor = lmOut.logits;
          const logitsData = (await logitsTensor.getData()) as Float32Array;
          const stride = logitsTensor.dims[logitsTensor.dims.length - 1] || VOCAB_SIZE;
          const offset = Math.max(0, logitsData.length - stride);
          logitsTensor.dispose();

          const now = performance.now();
          if (step === 0) {
            decodeStartMs = now;
            lastProgressMs = now;
            const chunkFrac = (c + 0.08) / numChunks;
            postProgress(jobId, {
              phase: 'transcribing',
              message: `${engineLabel} · chunk ${c + 1}/${numChunks} · 1 tok...`,
              progress: progressBase + progressSpan * chunkFrac,
            });
          } else if (now - lastProgressMs >= 250) {
            lastProgressMs = now;
            const elapsedSec = Math.max(0.001, (now - decodeStartMs) / 1000);
            const tokPerSec = step / elapsedSec;
            const chunkFrac =
              (c + 0.08 + 0.9 * Math.min(1, (step + 1) / 350)) / numChunks;
            postProgress(jobId, {
              phase: 'transcribing',
              message: `${engineLabel} · chunk ${c + 1}/${numChunks} · ${step + 1} tok (${tokPerSec.toFixed(1)} tok/s)`,
              progress: progressBase + progressSpan * chunkFrac,
            });
          }

          const nextTok = pickGreedyToken(logitsData, offset, forbidden);
          if (nextTok === TOKEN_EOS) break;

          tracker.feedToken(nextTok);
          curTokens = new ort.Tensor(
            'int64',
            new BigInt64Array([BigInt(nextTok)]),
            [1, 1],
          );
        }
      } finally {
        audioTensor.dispose();
        prefixTensor?.dispose();
        pastK?.dispose();
        pastV?.dispose();
      }
    }
  } finally {
    instTensor.dispose();
    dsTensor.dispose();
    emptyPrefix.dispose();
  }

  const bounds = MIDI_PITCH_RANGES[rangePreset];
  return tracker
    .finish()
    .filter((ev) => ev.midi >= bounds.minMidi && ev.midi <= bounds.maxMidi)
    .map((ev) => {
      const start = Number((rangeStart + ev.start).toFixed(3));
      const maxDur = Math.max(0.035, rangeEnd - start);
      return {
        ...ev,
        start,
        duration: Number(Math.min(ev.duration, maxDur).toFixed(3)),
      };
    })
    .filter((ev) => ev.start < rangeEnd);
}

async function runMuscriptorMediumPass(params: {
  cond: ort.InferenceSession;
  lm: ort.InferenceSession;
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
  rangePreset: MidiPitchRangePreset;
  rangeStart: number;
  rangeEnd: number;
  instrumentPreset?: MuscriptorInstrumentPreset;
  jobId: number;
  signal: AbortSignal;
  progressBase: number;
  progressSpan: number;
  passLabel?: string;
}): Promise<MidiNoteEvent[] | null> {
  const {
    cond,
    lm,
    left,
    right,
    sampleRate,
    rangePreset,
    rangeStart,
    rangeEnd,
    instrumentPreset,
    jobId,
    signal,
    progressBase,
    progressSpan,
    passLabel,
  } = params;

  const mono = downsampleStereoTo16kMono(left, right, sampleRate);
  const numChunks = Math.max(1, Math.ceil(mono.length / MUSCRIPTOR_CHUNK_SAMPLES));
  const { groupIds, forbidden } = resolveInstrumentConditioning(instrumentPreset);

  // Medium conditioner adds +2 internally, so raw group IDs or -1 (unconditional)
  const instArray =
    groupIds.length > 0
      ? BigInt64Array.from(groupIds, (g) => BigInt(g))
      : new BigInt64Array([-1n]);
  const instTensor = new ort.Tensor('int64', instArray, [1, instArray.length]);
  const dsTensor = new ort.Tensor('int64', new BigInt64Array([-1n]), [1, 1]);
  const emptyCond = new ort.Tensor('float16', new Uint16Array(0), [1, 0, 1024]);

  const tracker = new MuscriptorOpenNoteTracker();
  const chunkBuf = new Float32Array(MUSCRIPTOR_CHUNK_SAMPLES);
  const engineLabel = passLabel ? `MuScriptor ${passLabel}` : 'MuScriptor Medium';

  try {
    for (let c = 0; c < numChunks; c++) {
      if (signal.aborted || activeJobId !== jobId) return null;

      postProgress(jobId, {
        phase: 'transcribing',
        message: `${engineLabel} · chunk ${c + 1}/${numChunks} · encoding audio...`,
        progress: progressBase + progressSpan * (c / numChunks),
      });

      chunkBuf.fill(0);
      const srcStart = c * MUSCRIPTOR_CHUNK_SAMPLES;
      chunkBuf.set(mono.subarray(srcStart, srcStart + MUSCRIPTOR_CHUNK_SAMPLES), 0);

      const seekTime = c * 5;
      const nextSeekTime = c + 1 < numChunks ? (c + 1) * 5 : null;
      tracker.beginChunk(seekTime, nextSeekTime);

      const tieTokens =
        c > 0 ? encodeTiePrologueTokens(tracker.openKeys()) : [];
      for (const tok of tieTokens) {
        tracker.feedToken(tok);
      }

      const logMel = computeMuscriptorLogMel(chunkBuf);
      const logMelTensor = new ort.Tensor('float32', logMel, [
        1,
        MUSCRIPTOR_MEL_FRAMES,
        MUSCRIPTOR_MEL_BINS,
      ]);

      let condEmbeds: ort.Tensor | null = null;
      let kvTensors: Array<{ key: ort.Tensor; value: ort.Tensor }> = [];

      try {
        const condOut = await cond.run({
          log_mel: logMelTensor,
          instrument_ids: instTensor,
          dataset_ids: dsTensor,
        });
        condEmbeds = condOut.condition_embeds;

        for (let l = 0; l < MUSCRIPTOR_MEDIUM_LAYERS; l++) {
          kvTensors.push({
            key: new ort.Tensor('float16', new Uint16Array(0), [1, 16, 0, 64]),
            value: new ort.Tensor('float16', new Uint16Array(0), [1, 16, 0, 64]),
          });
        }

        const prefillTokens = BigInt64Array.from([
          MUSCRIPTOR_MEDIUM_BOS,
          ...tieTokens.map((t) => BigInt(t)),
        ]);
        let curTokens = new ort.Tensor('int64', prefillTokens, [
          1,
          prefillTokens.length,
        ]);

        postProgress(jobId, {
          phase: 'transcribing',
          message:
            c === 0
              ? `${engineLabel} · chunk 1/${numChunks} · prefill & compiling WebGPU shaders...`
              : `${engineLabel} · chunk ${c + 1}/${numChunks} · prefill...`,
          progress: progressBase + progressSpan * ((c + 0.04) / numChunks),
        });

        let decodeStartMs = 0;
        let lastProgressMs = 0;

        for (let step = 0; step < MUSCRIPTOR_MAX_CHUNK_TOKENS; step++) {
          if (signal.aborted || activeJobId !== jobId) {
            curTokens.dispose();
            return null;
          }

          const feeds: Record<string, ort.Tensor> = {
            input_ids: curTokens,
            condition_embeds: step === 0 ? (condEmbeds ?? emptyCond) : emptyCond,
          };
          for (let l = 0; l < MUSCRIPTOR_MEDIUM_LAYERS; l++) {
            feeds[`past_key_values.${l}.key`] = kvTensors[l].key;
            feeds[`past_key_values.${l}.value`] = kvTensors[l].value;
          }

          const lmOut: Record<string, ort.Tensor> = await lm.run(feeds);
          curTokens.dispose();
          for (const kv of kvTensors) {
            kv.key.dispose();
            kv.value.dispose();
          }
          kvTensors = [];

          if (step === 0) {
            condEmbeds?.dispose();
            condEmbeds = null;
          }

          for (let l = 0; l < MUSCRIPTOR_MEDIUM_LAYERS; l++) {
            kvTensors.push({
              key: lmOut[`present.${l}.key`],
              value: lmOut[`present.${l}.value`],
            });
          }

          const logitsTensor = lmOut.logits;
          const logitsData = (await logitsTensor.getData()) as Float32Array;
          const stride = logitsTensor.dims[logitsTensor.dims.length - 1] || 1395;
          const offset = Math.max(0, logitsData.length - stride);
          logitsTensor.dispose();

          const now = performance.now();
          if (step === 0) {
            decodeStartMs = now;
            lastProgressMs = now;
            const chunkFrac = (c + 0.08) / numChunks;
            postProgress(jobId, {
              phase: 'transcribing',
              message: `${engineLabel} · chunk ${c + 1}/${numChunks} · 1 tok...`,
              progress: progressBase + progressSpan * chunkFrac,
            });
          } else if (now - lastProgressMs >= 250) {
            lastProgressMs = now;
            const elapsedSec = Math.max(0.001, (now - decodeStartMs) / 1000);
            const tokPerSec = step / elapsedSec;
            const chunkFrac =
              (c + 0.08 + 0.9 * Math.min(1, (step + 1) / 350)) / numChunks;
            postProgress(jobId, {
              phase: 'transcribing',
              message: `${engineLabel} · chunk ${c + 1}/${numChunks} · ${step + 1} tok (${tokPerSec.toFixed(1)} tok/s)`,
              progress: progressBase + progressSpan * chunkFrac,
            });
          }

          const nextTok = pickGreedyToken(logitsData, offset, forbidden);
          if (nextTok === TOKEN_EOS) break;

          tracker.feedToken(nextTok);
          curTokens = new ort.Tensor(
            'int64',
            new BigInt64Array([BigInt(nextTok)]),
            [1, 1],
          );
        }
      } finally {
        logMelTensor.dispose();
        condEmbeds?.dispose();
        for (const kv of kvTensors) {
          kv.key.dispose();
          kv.value.dispose();
        }
      }
    }
  } finally {
    instTensor.dispose();
    dsTensor.dispose();
    emptyCond.dispose();
  }

  const bounds = MIDI_PITCH_RANGES[rangePreset];
  return tracker
    .finish()
    .filter((ev) => ev.midi >= bounds.minMidi && ev.midi <= bounds.maxMidi)
    .map((ev) => {
      const start = Number((rangeStart + ev.start).toFixed(3));
      const maxDur = Math.max(0.035, rangeEnd - start);
      return {
        ...ev,
        start,
        duration: Number(Math.min(ev.duration, maxDur).toFixed(3)),
      };
    })
    .filter((ev) => ev.start < rangeEnd);
}

async function handleTranscribe(
  req: Extract<MidiTabWorkerRequest, { type: 'transcribe' }>,
): Promise<void> {
  const {
    jobId,
    engine,
    instrumentPreset,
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
    let backend: 'webgpu' | 'wasm' = 'wasm';
    let runPass: (args: {
      left: Float32Array;
      right: Float32Array;
      progressBase: number;
      progressSpan: number;
      passLabel?: string;
    }) => Promise<MidiNoteEvent[] | null>;

    if (engine === 'muscriptor-medium') {
      const sessions = await getMuscriptorMediumSessions(jobId, signal);
      backend = sessions.backend;
      runPass = (args) =>
        runMuscriptorMediumPass({
          cond: sessions.cond,
          lm: sessions.lm,
          left: args.left,
          right: args.right,
          sampleRate,
          rangePreset,
          rangeStart,
          rangeEnd,
          instrumentPreset,
          jobId,
          signal,
          progressBase: args.progressBase,
          progressSpan: args.progressSpan,
          passLabel: args.passLabel,
        });
    } else if (engine === 'muscriptor-small') {
      const sessions = await getMuscriptorSmallSessions(jobId, signal);
      backend = sessions.backend;
      runPass = (args) =>
        runMuscriptorSmallPass({
          cond: sessions.cond,
          lm: sessions.lm,
          left: args.left,
          right: args.right,
          sampleRate,
          rangePreset,
          rangeStart,
          rangeEnd,
          instrumentPreset,
          jobId,
          signal,
          progressBase: args.progressBase,
          progressSpan: args.progressSpan,
          passLabel: args.passLabel,
        });
    } else {
      const bp = await getBasicPitchSession(jobId, signal);
      backend = bp.backend;
      runPass = (args) =>
        runSingleBasicPitchPass({
          session: bp.session,
          left: args.left,
          right: args.right,
          sampleRate,
          rangePreset,
          rangeStart,
          rangeEnd,
          jobId,
          signal,
          progressBase: args.progressBase,
          progressSpan: args.progressSpan,
          passLabel: args.passLabel,
        });
    }

    if (signal.aborted || activeJobId !== jobId) {
      self.postMessage({ type: 'cancelled', jobId } satisfies MidiTabWorkerResponse);
      return;
    }

    const isDualPass =
      source === 'guitar-dual' &&
      Boolean(secondaryLeft && secondaryRight && secondaryLeft.length > 0);

    if (isDualPass && secondaryLeft && secondaryRight) {
      const leadEvents = await runPass({
        left,
        right,
        progressBase: 0.08,
        progressSpan: 0.4,
        passLabel: trackLabels?.lead ?? 'Lead / Sub-A',
      });
      if (!leadEvents) {
        self.postMessage({ type: 'cancelled', jobId } satisfies MidiTabWorkerResponse);
        return;
      }

      const rhythmEvents = await runPass({
        left: secondaryLeft,
        right: secondaryRight,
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
        engine,
        instrumentPreset,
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

    const singleEvents = await runPass({
      left,
      right,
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
      engine,
      instrumentPreset,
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
