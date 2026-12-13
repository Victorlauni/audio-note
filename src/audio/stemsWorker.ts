/// <reference lib="webworker" />

import * as ort from 'onnxruntime-web/webgpu';
import { ensureModelInOpfs, STEM_MODEL_SPECS } from '../storage/opfsModelCache';
import {
  ONNX_STEM_ORDER,
  STEM_DISPLAY_ORDER,
  type StemId,
  type StemModelPrecision,
  type StemSeparationProgress,
} from '../types/stems';
import {
  computeStereoIstft,
  computeStereoStft,
  resampleStereoLinear,
} from './stft';
import { DEFAULT_BAR_COUNT, downsampleChannelData } from './waveform';
import { float32ChannelToInt16 } from './wavExport';

const MODEL_SAMPLE_RATE = 44100;
const CHUNK_SAMPLES = 176400; // 4.0s at 44100 Hz
const HOP_SAMPLES = 88200; // 50% overlap (2.0s hop)
const FFT_SIZE = 2048;
const STFT_HOP = 512;
const NUM_BINS = 1025;
const EXPECTED_FRAMES = 345;
const ORT_WASM_CDN =
  'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';

// Configure ONNX Runtime Web for GitHub Pages (single-threaded WASM when no COOP/COEP)
ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = ORT_WASM_CDN;

export type StemsWorkerRequest =
  | {
      type: 'separate';
      jobId: number;
      precision: StemModelPrecision;
      sampleRate: number;
      left: Float32Array;
      right: Float32Array;
    }
  | {
      type: 'cancel';
      jobId: number;
    };

export type StemsWorkerResponse =
  | {
      type: 'progress';
      jobId: number;
      progress: StemSeparationProgress;
    }
  | {
      type: 'result';
      jobId: number;
      sampleRate: number;
      lengthSamples: number;
      stems: Record<StemId, [Int16Array, Int16Array]>;
      guitarPeaks: number[];
      sparklines: Record<StemId, number[]>;
      backend: 'webgpu' | 'wasm';
      precision: StemModelPrecision;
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
let cachedPrecision: StemModelPrecision | null = null;
let cachedBackend: 'webgpu' | 'wasm' = 'wasm';

let activeJobId = 0;
let activeAbortController: AbortController | null = null;

function postProgress(jobId: number, progress: StemSeparationProgress): void {
  const msg: StemsWorkerResponse = { type: 'progress', jobId, progress };
  self.postMessage(msg);
}

async function hasWorkingWebGpuAdapter(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !('gpu' in navigator)) return false;
  try {
    const gpu = (navigator as unknown as { gpu?: { requestAdapter: () => Promise<unknown> } }).gpu;
    if (!gpu) return false;
    const adapter = await gpu.requestAdapter();
    return Boolean(adapter);
  } catch {
    return false;
  }
}

async function getOrCreateSession(
  jobId: number,
  precision: StemModelPrecision,
  signal: AbortSignal,
): Promise<{ session: ort.InferenceSession; backend: 'webgpu' | 'wasm' }> {
  if (cachedSession && cachedPrecision === precision) {
    return { session: cachedSession, backend: cachedBackend };
  }

  if (cachedSession) {
    try {
      await cachedSession.release();
    } catch {
      // Ignore cleanup errors.
    }
    cachedSession = null;
    cachedPrecision = null;
  }

  const spec = STEM_MODEL_SPECS[precision];
  const canUseWebGpu = await hasWorkingWebGpuAdapter();
  const initialBackend: 'webgpu' | 'wasm' = canUseWebGpu ? 'webgpu' : 'wasm';

  let lastProgressAt = 0;
  const modelBuffer = await ensureModelInOpfs(precision, {
    signal,
    onProgress: (downloadedBytes, totalBytes) => {
      const now = performance.now();
      if (now - lastProgressAt < 120 && downloadedBytes < totalBytes) return;
      lastProgressAt = now;
      const pct = totalBytes > 0 ? Math.min(1, downloadedBytes / totalBytes) : 0;
      postProgress(jobId, {
        phase: 'downloading',
        precision,
        backend: initialBackend,
        message: `Downloading BS-RoFormer-SW (${spec.approxLabel})...`,
        progress: pct,
        downloadedBytes,
        totalBytes,
      });
    },
  });

  if (signal.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  postProgress(jobId, {
    phase: 'initializing',
    precision,
    backend: initialBackend,
    message:
      initialBackend === 'webgpu'
        ? 'Compiling WebGPU inference graph...'
        : 'Initializing WASM inference engine...',
    progress: 0.1,
  });

  let session: ort.InferenceSession | null = null;
  let actualBackend: 'webgpu' | 'wasm' = initialBackend;

  if (canUseWebGpu) {
    try {
      session = await ort.InferenceSession.create(modelBuffer, {
        executionProviders: ['webgpu'],
        graphOptimizationLevel: 'all',
      });
      actualBackend = 'webgpu';
    } catch (webgpuErr) {
      console.warn('WebGPU session creation failed, falling back to WASM:', webgpuErr);
      postProgress(jobId, {
        phase: 'initializing',
        precision,
        backend: 'wasm',
        message: 'WebGPU unavailable for this model; falling back to CPU WASM...',
        progress: 0.35,
      });
      session = await ort.InferenceSession.create(modelBuffer, {
        executionProviders: ['wasm'],
        graphOptimizationLevel: 'all',
      });
      actualBackend = 'wasm';
    }
  } else {
    session = await ort.InferenceSession.create(modelBuffer, {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all',
    });
    actualBackend = 'wasm';
  }

  cachedSession = session;
  cachedPrecision = precision;
  cachedBackend = actualBackend;

  return { session, backend: actualBackend };
}

function buildChunkStarts(totalSamples: number): number[] {
  if (totalSamples <= CHUNK_SAMPLES) {
    return [0];
  }
  const starts: number[] = [];
  for (let pos = 0; pos < totalSamples; pos += HOP_SAMPLES) {
    starts.push(pos);
    if (pos + CHUNK_SAMPLES >= totalSamples) {
      break;
    }
  }
  return starts;
}

function computeChunkWeight(
  relIdx: number,
  isFirstChunk: boolean,
  isLastChunk: boolean,
): number {
  if (relIdx < HOP_SAMPLES) {
    if (isFirstChunk) return 1;
    return 0.5 * (1 - Math.cos((Math.PI * relIdx) / HOP_SAMPLES));
  }
  if (isLastChunk) return 1;
  return 0.5 * (1 + Math.cos((Math.PI * (relIdx - HOP_SAMPLES)) / HOP_SAMPLES));
}

async function handleSeparate(
  req: Extract<StemsWorkerRequest, { type: 'separate' }>,
): Promise<void> {
  const { jobId, precision, sampleRate, left, right } = req;
  activeJobId = jobId;
  activeAbortController?.abort();
  const abortController = new AbortController();
  activeAbortController = abortController;
  const { signal } = abortController;

  try {
    const { session, backend } = await getOrCreateSession(jobId, precision, signal);
    if (signal.aborted || activeJobId !== jobId) {
      self.postMessage({ type: 'cancelled', jobId } satisfies StemsWorkerResponse);
      return;
    }

    const [srcL, srcR] = resampleStereoLinear(left, right, sampleRate, MODEL_SAMPLE_RATE);
    const totalSamples = srcL.length;
    const chunkStarts = buildChunkStarts(totalSamples);
    const totalChunks = chunkStarts.length;

    const accumL = Array.from({ length: 6 }, () => new Float32Array(totalSamples));
    const accumR = Array.from({ length: 6 }, () => new Float32Array(totalSamples));
    const weightSum = new Float32Array(totalSamples);

    const chunkL = new Float32Array(CHUNK_SAMPLES);
    const chunkR = new Float32Array(CHUNK_SAMPLES);

    const realInputName = session.inputNames[0] ?? 'spec_real';
    const imagInputName = session.inputNames[1] ?? 'spec_imag';
    const realOutputName = session.outputNames[0] ?? 'out_spec_real';
    const imagOutputName = session.outputNames[1] ?? 'out_spec_imag';

    for (let c = 0; c < totalChunks; c++) {
      if (signal.aborted || activeJobId !== jobId) {
        self.postMessage({ type: 'cancelled', jobId } satisfies StemsWorkerResponse);
        return;
      }

      postProgress(jobId, {
        phase: 'separating',
        precision,
        backend,
        message: `Separating chunk ${c + 1} of ${totalChunks}...`,
        progress: c / totalChunks,
        currentChunk: c + 1,
        totalChunks,
      });

      const chunkStart = chunkStarts[c];
      const validCount = Math.min(CHUNK_SAMPLES, Math.max(0, totalSamples - chunkStart));

      chunkL.fill(0);
      chunkR.fill(0);
      if (validCount > 0) {
        chunkL.set(srcL.subarray(chunkStart, chunkStart + validCount), 0);
        chunkR.set(srcR.subarray(chunkStart, chunkStart + validCount), 0);
      }

      const { specReal, specImag, numFrames } = computeStereoStft(
        chunkL,
        chunkR,
        FFT_SIZE,
        STFT_HOP,
      );

      const frames = numFrames || EXPECTED_FRAMES;
      const inRealTensor = new ort.Tensor('float32', specReal, [1, 2, NUM_BINS, frames]);
      const inImagTensor = new ort.Tensor('float32', specImag, [1, 2, NUM_BINS, frames]);

      let outputs: Record<string, ort.Tensor>;
      try {
        outputs = await session.run({
          [realInputName]: inRealTensor,
          [imagInputName]: inImagTensor,
        });
      } finally {
        inRealTensor.dispose();
        inImagTensor.dispose();
      }

      const outRealTensor = outputs[realOutputName];
      const outImagTensor = outputs[imagOutputName];
      const outRealData = (await outRealTensor.getData()) as Float32Array;
      const outImagData = (await outImagTensor.getData()) as Float32Array;
      outRealTensor.dispose();
      outImagTensor.dispose();

      if (signal.aborted || activeJobId !== jobId) {
        self.postMessage({ type: 'cancelled', jobId } satisfies StemsWorkerResponse);
        return;
      }

      const stemStride = 2 * NUM_BINS * frames;
      const isFirstChunk = c === 0;
      const isLastChunk = c === totalChunks - 1;

      for (let i = 0; i < validCount; i++) {
        weightSum[chunkStart + i] += computeChunkWeight(i, isFirstChunk, isLastChunk);
      }

      for (let s = 0; s < 6; s++) {
        const [stemL, stemR] = computeStereoIstft(
          outRealData,
          outImagData,
          s * stemStride,
          frames,
          CHUNK_SAMPLES,
          FFT_SIZE,
          STFT_HOP,
        );
        const dstL = accumL[s];
        const dstR = accumR[s];
        for (let i = 0; i < validCount; i++) {
          const w = computeChunkWeight(i, isFirstChunk, isLastChunk);
          const dstIdx = chunkStart + i;
          dstL[dstIdx] += stemL[i] * w;
          dstR[dstIdx] += stemR[i] * w;
        }
      }
    }

    if (signal.aborted || activeJobId !== jobId) {
      self.postMessage({ type: 'cancelled', jobId } satisfies StemsWorkerResponse);
      return;
    }

    postProgress(jobId, {
      phase: 'finalizing',
      precision,
      backend,
      message: 'Encoding stems and computing guitar waveform...',
      progress: 0.95,
      currentChunk: totalChunks,
      totalChunks,
    });

    const stemsById = {} as Record<StemId, [Int16Array, Int16Array]>;
    const sparklines = {} as Record<StemId, number[]>;
    let guitarPeaks: number[] = [];
    const transferables: Transferable[] = [];

    for (let onnxIdx = 0; onnxIdx < 6; onnxIdx++) {
      const stemId = ONNX_STEM_ORDER[onnxIdx];
      const chL = accumL[onnxIdx];
      const chR = accumR[onnxIdx];

      for (let i = 0; i < totalSamples; i++) {
        const w = weightSum[i];
        if (w > 1e-6 && Math.abs(w - 1) > 1e-5) {
          const inv = 1 / w;
          chL[i] *= inv;
          chR[i] *= inv;
        }
      }

      sparklines[stemId] = downsampleChannelData([chL, chR], 64);
      if (stemId === 'guitar') {
        guitarPeaks = downsampleChannelData([chL, chR], DEFAULT_BAR_COUNT);
      }

      const intL = float32ChannelToInt16(chL);
      const intR = float32ChannelToInt16(chR);
      stemsById[stemId] = [intL, intR];
      transferables.push(intL.buffer, intR.buffer);
    }

    // Sanity check all expected keys exist
    for (const id of STEM_DISPLAY_ORDER) {
      if (!stemsById[id]) {
        throw new Error(`Missing stem "${id}" in model output.`);
      }
    }

    const resultMsg: StemsWorkerResponse = {
      type: 'result',
      jobId,
      sampleRate: MODEL_SAMPLE_RATE,
      lengthSamples: totalSamples,
      stems: stemsById,
      guitarPeaks,
      sparklines,
      backend,
      precision,
    };

    (self as DedicatedWorkerGlobalScope).postMessage(resultMsg, transferables);
  } catch (err) {
    if (
      signal.aborted ||
      (err instanceof DOMException && err.name === 'AbortError')
    ) {
      self.postMessage({ type: 'cancelled', jobId } satisfies StemsWorkerResponse);
      return;
    }
    const message =
      err instanceof Error ? err.message : 'Stem separation failed unexpectedly.';
    self.postMessage({ type: 'error', jobId, message } satisfies StemsWorkerResponse);
  }
}

self.onmessage = (event: MessageEvent<StemsWorkerRequest>) => {
  const data = event.data;
  if (data.type === 'cancel') {
    if (data.jobId === activeJobId) {
      activeJobId = 0;
      activeAbortController?.abort();
    }
    return;
  }
  if (data.type === 'separate') {
    void handleSeparate(data);
  }
};
