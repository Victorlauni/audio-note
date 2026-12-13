/// <reference lib="webworker" />

import * as ort from 'onnxruntime-web/webgpu';
import {
  ANALYSIS_MODEL_SPECS,
  ensureAnalysisModelInOpfs,
  type AnalysisModelKey,
} from '../storage/opfsModelCache';
import {
  btcIndexToChord,
  type AnalysisAudioSource,
  type AnalysisMode,
  type AnalysisProgress,
  type BeatEvent,
  type BeatSnapMode,
  type ChordSegment,
} from '../types/analysis';
import {
  ANALYSIS_SAMPLE_RATE,
  buildChordSegments,
  computeBeatThisLogMel,
  computeLogCqt144,
  decodeBeatThisLogits,
  detectBeatsDsp,
  downmixAndResampleTo22050,
  estimateKeyAndMode,
  recognizeChordsDsp,
  type FrameChordPrediction,
} from './musicAnalysisDsp';

const ORT_WASM_CDN =
  'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';
const BEAT_THIS_CHUNK_FRAMES = 1500;
const BEAT_THIS_HOP_FRAMES = 1200;
const BTC_CHUNK_FRAMES = 108;
const BTC_NUM_BINS = 144;
const BTC_MEAN = -2.22799;
const BTC_STD = 1.71913;
const BTC_NUM_CLASSES = 170;

ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = ORT_WASM_CDN;

export type AnalysisWorkerRequest =
  | {
      type: 'analyze';
      jobId: number;
      mode: AnalysisMode;
      source: AnalysisAudioSource;
      snapMode: BeatSnapMode;
      sampleRate: number;
      beatLeft: Float32Array;
      beatRight: Float32Array;
      chordSampleRate: number;
      chordLeft: Float32Array;
      chordRight: Float32Array;
    }
  | {
      type: 'cancel';
      jobId: number;
    };

export type AnalysisWorkerResponse =
  | {
      type: 'progress';
      jobId: number;
      progress: AnalysisProgress;
    }
  | {
      type: 'result';
      jobId: number;
      mode: AnalysisMode;
      source: AnalysisAudioSource;
      snapMode: BeatSnapMode;
      bpm: number;
      timeSignature: string;
      key: string;
      keyMode: 'Major' | 'Minor';
      keyConfidence: number;
      beats: BeatEvent[];
      chords: ChordSegment[];
      agreementPct: number;
      backend: 'webgpu' | 'wasm' | 'dsp';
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

const cachedSessions = new Map<
  AnalysisModelKey,
  { session: ort.InferenceSession; backend: 'webgpu' | 'wasm' }
>();

let activeJobId = 0;
let activeAbort: AbortController | null = null;

function postProgress(jobId: number, progress: AnalysisProgress): void {
  const msg: AnalysisWorkerResponse = { type: 'progress', jobId, progress };
  self.postMessage(msg);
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

async function getAnalysisSession(
  jobId: number,
  key: AnalysisModelKey,
  mode: AnalysisMode,
  source: AnalysisAudioSource,
  signal: AbortSignal,
): Promise<{ session: ort.InferenceSession; backend: 'webgpu' | 'wasm' }> {
  const existing = cachedSessions.get(key);
  if (existing) return existing;

  const spec = ANALYSIS_MODEL_SPECS[key];
  let lastReport = 0;
  const buffer = await ensureAnalysisModelInOpfs(key, {
    signal,
    onProgress: (downloadedBytes, totalBytes) => {
      const now = performance.now();
      if (now - lastReport < 100 && downloadedBytes < totalBytes) return;
      lastReport = now;
      postProgress(jobId, {
        phase: 'downloading',
        mode,
        source,
        message: `Downloading ${spec.label} (${spec.approxLabel})...`,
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

  const entry = { session, backend };
  cachedSessions.set(key, entry);
  return entry;
}

async function runBeatThisInference(
  jobId: number,
  mono22050: Float32Array,
  mode: AnalysisMode,
  source: AnalysisAudioSource,
  signal: AbortSignal,
): Promise<{
  beats: BeatEvent[];
  bpm: number;
  timeSignature: string;
  backend: 'webgpu' | 'wasm';
}> {
  const { session, backend } = await getAnalysisSession(
    jobId,
    'beatThis',
    mode,
    source,
    signal,
  );
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');

  postProgress(jobId, {
    phase: 'beats',
    mode,
    source,
    message: 'Computing log-mel spectrogram & detecting beats...',
    progress: 0.2,
  });

  const { data: melData, numFrames, numMels } = computeBeatThisLogMel(mono22050);
  if (numFrames === 0) {
    return { beats: [], bpm: 120, timeSignature: '4/4', backend };
  }

  const beatAccum = new Float32Array(numFrames);
  const downAccum = new Float32Array(numFrames);
  const weightSum = new Float32Array(numFrames);

  const inName = session.inputNames[0] ?? 'input_spectrogram';
  const beatOutName =
    session.outputNames.find((n) => n.toLowerCase() === 'beat') ??
    session.outputNames[0] ??
    'beat';
  const downOutName =
    session.outputNames.find((n) => n.toLowerCase().includes('down')) ??
    session.outputNames[1] ??
    'downbeat';

  const starts: number[] = [];
  if (numFrames <= BEAT_THIS_CHUNK_FRAMES) {
    starts.push(0);
  } else {
    for (let pos = 0; pos < numFrames; pos += BEAT_THIS_HOP_FRAMES) {
      starts.push(pos);
      if (pos + BEAT_THIS_CHUNK_FRAMES >= numFrames) break;
    }
  }

  const overlapFrames = BEAT_THIS_CHUNK_FRAMES - BEAT_THIS_HOP_FRAMES;

  for (let c = 0; c < starts.length; c++) {
    if (signal.aborted || activeJobId !== jobId) {
      throw new DOMException('Aborted', 'AbortError');
    }

    const start = starts[c];
    const len = Math.min(BEAT_THIS_CHUNK_FRAMES, numFrames - start);
    const chunkBuf = melData.subarray(start * numMels, (start + len) * numMels);
    const tensorData = new Float32Array(chunkBuf);
    const inTensor = new ort.Tensor('float32', tensorData, [1, len, numMels]);

    let outputs: Record<string, ort.Tensor>;
    try {
      outputs = await session.run({ [inName]: inTensor });
    } finally {
      inTensor.dispose();
    }

    const beatTensor = outputs[beatOutName];
    const downTensor = outputs[downOutName];
    const beatLogits = (await beatTensor.getData()) as Float32Array;
    const downLogits = (await downTensor.getData()) as Float32Array;
    beatTensor.dispose();
    downTensor.dispose();

    const isFirst = c === 0;
    const isLast = c === starts.length - 1;
    for (let i = 0; i < len; i++) {
      let w = 1;
      if (!isFirst && i < overlapFrames) {
        w = i / Math.max(1, overlapFrames);
      } else if (!isLast && i >= BEAT_THIS_HOP_FRAMES) {
        w = (len - 1 - i) / Math.max(1, len - 1 - BEAT_THIS_HOP_FRAMES);
      }
      w = Math.max(0.05, w);
      beatAccum[start + i] += beatLogits[i] * w;
      downAccum[start + i] += downLogits[i] * w;
      weightSum[start + i] += w;
    }

    postProgress(jobId, {
      phase: 'beats',
      mode,
      source,
      message: `Detecting beats & downbeats (${c + 1}/${starts.length})...`,
      progress: 0.25 + 0.2 * ((c + 1) / starts.length),
    });
  }

  for (let i = 0; i < numFrames; i++) {
    if (weightSum[i] > 0) {
      beatAccum[i] /= weightSum[i];
      downAccum[i] /= weightSum[i];
    }
  }

  const decoded = decodeBeatThisLogits(beatAccum, downAccum, 50);
  return { ...decoded, backend };
}

async function runBtcChordsInference(
  jobId: number,
  logCqt: Float32Array,
  numFrames: number,
  mode: AnalysisMode,
  source: AnalysisAudioSource,
  signal: AbortSignal,
): Promise<{ frames: FrameChordPrediction[]; backend: 'webgpu' | 'wasm' }> {
  const { session, backend } = await getAnalysisSession(
    jobId,
    'btcChords',
    mode,
    source,
    signal,
  );
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');

  const inName = session.inputNames[0] ?? 'cqt';
  const outName = session.outputNames[0] ?? 'logits';
  const totalChunks = Math.max(1, Math.ceil(numFrames / BTC_CHUNK_FRAMES));
  const chunkInput = new Float32Array(BTC_CHUNK_FRAMES * BTC_NUM_BINS);
  const results: FrameChordPrediction[] = new Array(numFrames);

  for (let c = 0; c < totalChunks; c++) {
    if (signal.aborted || activeJobId !== jobId) {
      throw new DOMException('Aborted', 'AbortError');
    }

    const startFrame = c * BTC_CHUNK_FRAMES;
    const validFrames = Math.min(BTC_CHUNK_FRAMES, numFrames - startFrame);

    chunkInput.fill(0);
    for (let f = 0; f < validFrames; f++) {
      const srcOff = (startFrame + f) * BTC_NUM_BINS;
      const dstOff = f * BTC_NUM_BINS;
      for (let b = 0; b < BTC_NUM_BINS; b++) {
        chunkInput[dstOff + b] = (logCqt[srcOff + b] - BTC_MEAN) / BTC_STD;
      }
    }

    const inTensor = new ort.Tensor('float32', chunkInput, [
      1,
      BTC_CHUNK_FRAMES,
      BTC_NUM_BINS,
    ]);

    let outputs: Record<string, ort.Tensor>;
    try {
      outputs = await session.run({ [inName]: inTensor });
    } finally {
      inTensor.dispose();
    }

    const outTensor = outputs[outName];
    const logits = (await outTensor.getData()) as Float32Array;
    outTensor.dispose();

    for (let f = 0; f < validFrames; f++) {
      const rowOff = f * BTC_NUM_CLASSES;
      let maxLogit = -Infinity;
      let bestIdx = 169;
      for (let k = 0; k < BTC_NUM_CLASSES; k++) {
        const v = logits[rowOff + k];
        if (v > maxLogit) {
          maxLogit = v;
          bestIdx = k;
        }
      }

      let expSum = 0;
      for (let k = 0; k < BTC_NUM_CLASSES; k++) {
        expSum += Math.exp(logits[rowOff + k] - maxLogit);
      }
      const prob = expSum > 0 ? 1 / expSum : 0.5;
      const mapped = btcIndexToChord(bestIdx);
      results[startFrame + f] = {
        extended: mapped.extended,
        simple: mapped.simple,
        confidence: prob,
      };
    }

    postProgress(jobId, {
      phase: 'chords',
      mode,
      source,
      message: `Recognizing chords (${c + 1}/${totalChunks})...`,
      progress: 0.58 + 0.3 * ((c + 1) / totalChunks),
    });
  }

  return { frames: results, backend };
}

async function handleAnalyze(
  req: Extract<AnalysisWorkerRequest, { type: 'analyze' }>,
): Promise<void> {
  const {
    jobId,
    mode,
    source,
    snapMode,
    sampleRate,
    beatLeft,
    beatRight,
    chordSampleRate,
    chordLeft,
    chordRight,
  } = req;

  activeJobId = jobId;
  activeAbort?.abort();
  const abortController = new AbortController();
  activeAbort = abortController;
  const { signal } = abortController;

  try {
    const beatMono = downmixAndResampleTo22050(beatLeft, beatRight, sampleRate);
    const chordMono = downmixAndResampleTo22050(
      chordLeft,
      chordRight,
      chordSampleRate,
    );
    const duration = chordMono.length / ANALYSIS_SAMPLE_RATE;

    // 1. Beat & Downbeat Tracking
    let beatsResult: { beats: BeatEvent[]; bpm: number; timeSignature: string };
    let usedBackend: 'webgpu' | 'wasm' | 'dsp' = 'dsp';

    if (mode === 'dsp') {
      postProgress(jobId, {
        phase: 'beats',
        mode,
        source,
        message: 'Tracking tempo & beats (Local DSP)...',
        progress: 0.25,
      });
      beatsResult = detectBeatsDsp(beatMono);
    } else {
      const aiBeats = await runBeatThisInference(
        jobId,
        beatMono,
        mode,
        source,
        signal,
      );
      beatsResult = aiBeats;
      usedBackend = aiBeats.backend;
    }

    if (signal.aborted || activeJobId !== jobId) {
      self.postMessage({ type: 'cancelled', jobId } satisfies AnalysisWorkerResponse);
      return;
    }

    // 2. Shared Fast 144-bin Pyramid CQT + 12-bin Chroma
    postProgress(jobId, {
      phase: 'cqt',
      mode,
      source,
      message: 'Computing Constant-Q spectrogram & chroma...',
      progress: 0.5,
    });

    const { logCqt, chroma12, frameRms, numFrames, hopSec } =
      computeLogCqt144(chordMono);

    if (signal.aborted || activeJobId !== jobId) {
      self.postMessage({ type: 'cancelled', jobId } satisfies AnalysisWorkerResponse);
      return;
    }

    // 3. Chord Recognition + Cross-Check
    let aiFrames: FrameChordPrediction[] | undefined;
    let dspFrames: FrameChordPrediction[] | undefined;

    if (mode === 'ai' || mode === 'hybrid') {
      const btcRes = await runBtcChordsInference(
        jobId,
        logCqt,
        numFrames,
        mode,
        source,
        signal,
      );
      aiFrames = btcRes.frames;
      if (usedBackend !== 'webgpu') usedBackend = btcRes.backend;
    }

    if (mode === 'dsp' || mode === 'hybrid') {
      postProgress(jobId, {
        phase: mode === 'hybrid' ? 'crosscheck' : 'chords',
        mode,
        source,
        message:
          mode === 'hybrid'
            ? 'Running DSP CQT Chroma cross-check & key detection...'
            : 'Decoding chords via CQT Chroma Viterbi & estimating key...',
        progress: 0.92,
      });
      dspFrames = recognizeChordsDsp(chroma12, frameRms, numFrames);
    }

    if (signal.aborted || activeJobId !== jobId) {
      self.postMessage({ type: 'cancelled', jobId } satisfies AnalysisWorkerResponse);
      return;
    }

    const keyInfo = estimateKeyAndMode(chroma12, numFrames);
    const { chords, agreementPct } = buildChordSegments({
      duration,
      hopSec,
      beats: beatsResult.beats,
      snapMode,
      aiFrames,
      dspFrames,
    });

    const resultMsg: AnalysisWorkerResponse = {
      type: 'result',
      jobId,
      mode,
      source,
      snapMode,
      bpm: beatsResult.bpm,
      timeSignature: beatsResult.timeSignature,
      key: keyInfo.key,
      keyMode: keyInfo.keyMode,
      keyConfidence: keyInfo.confidence,
      beats: beatsResult.beats,
      chords,
      agreementPct,
      backend: usedBackend,
    };

    self.postMessage(resultMsg);
  } catch (err) {
    if (
      signal.aborted ||
      (err instanceof DOMException && err.name === 'AbortError')
    ) {
      self.postMessage({ type: 'cancelled', jobId } satisfies AnalysisWorkerResponse);
      return;
    }
    const message =
      err instanceof Error ? err.message : 'Chord & beat analysis failed.';
    self.postMessage({ type: 'error', jobId, message } satisfies AnalysisWorkerResponse);
  }
}

self.onmessage = (event: MessageEvent<AnalysisWorkerRequest>) => {
  const data = event.data;
  if (data.type === 'cancel') {
    if (data.jobId === activeJobId) {
      activeJobId = 0;
      activeAbort?.abort();
    }
    return;
  }
  if (data.type === 'analyze') {
    void handleAnalyze(data);
  }
};
