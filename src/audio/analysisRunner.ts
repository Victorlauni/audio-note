import type {
  AnalysisAudioSource,
  AnalysisMode,
  AnalysisProgress,
  BeatSnapMode,
  StoredProjectAnalysis,
} from '../types/analysis';
import type {
  AnalysisWorkerRequest,
  AnalysisWorkerResponse,
} from './analysisWorker';

export class AnalysisCancelledError extends Error {
  constructor() {
    super('Beat & chord analysis cancelled');
    this.name = 'AnalysisCancelledError';
  }
}

export interface AnalyzeAudioParams {
  projectId: string;
  mode: AnalysisMode;
  source: AnalysisAudioSource;
  snapMode: BeatSnapMode;
  beatSampleRate: number;
  beatLeft: Float32Array;
  beatRight: Float32Array;
  chordSampleRate: number;
  chordLeft: Float32Array;
  chordRight: Float32Array;
  onProgress?: (progress: AnalysisProgress) => void;
}

export class AnalysisRunner {
  private worker: Worker | null = null;
  private nextJobId = 1;
  private activeJob: {
    jobId: number;
    params: AnalyzeAudioParams;
    resolve: (result: StoredProjectAnalysis) => void;
    reject: (error: Error) => void;
  } | null = null;

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;

    const worker = new Worker(new URL('./analysisWorker.ts', import.meta.url), {
      type: 'module',
    });

    worker.onmessage = (event: MessageEvent<AnalysisWorkerResponse>) => {
      const msg = event.data;
      const job = this.activeJob;
      if (!job || msg.jobId !== job.jobId) return;

      if (msg.type === 'progress') {
        job.params.onProgress?.(msg.progress);
        return;
      }

      this.activeJob = null;

      if (msg.type === 'cancelled') {
        job.reject(new AnalysisCancelledError());
        return;
      }

      if (msg.type === 'error') {
        job.reject(new Error(msg.message));
        return;
      }

      if (msg.type === 'result') {
        job.resolve({
          projectId: job.params.projectId,
          mode: msg.mode,
          source: msg.source,
          bpm: msg.bpm,
          timeSignature: msg.timeSignature,
          key: msg.key,
          keyMode: msg.keyMode,
          keyConfidence: msg.keyConfidence,
          beats: msg.beats,
          chords: msg.chords,
          agreementPct: msg.agreementPct,
          snapMode: msg.snapMode,
          backend: msg.backend,
          createdAt: Date.now(),
        });
      }
    };

    worker.onerror = (event) => {
      const job = this.activeJob;
      this.activeJob = null;
      this.worker?.terminate();
      this.worker = null;
      if (job) {
        job.reject(
          new Error(event.message || 'Beat & chord analysis worker crashed.'),
        );
      }
    };

    this.worker = worker;
    return worker;
  }

  analyzeAudio(params: AnalyzeAudioParams): Promise<StoredProjectAnalysis> {
    if (this.activeJob) {
      this.cancel();
    }

    const worker = this.ensureWorker();
    const jobId = this.nextJobId++;

    const beatLeftCopy = new Float32Array(params.beatLeft);
    const beatRightCopy = new Float32Array(params.beatRight);
    const chordLeftCopy = new Float32Array(params.chordLeft);
    const chordRightCopy = new Float32Array(params.chordRight);

    return new Promise<StoredProjectAnalysis>((resolve, reject) => {
      this.activeJob = { jobId, params, resolve, reject };
      const req: AnalysisWorkerRequest = {
        type: 'analyze',
        jobId,
        mode: params.mode,
        source: params.source,
        snapMode: params.snapMode,
        sampleRate: params.beatSampleRate,
        beatLeft: beatLeftCopy,
        beatRight: beatRightCopy,
        chordSampleRate: params.chordSampleRate,
        chordLeft: chordLeftCopy,
        chordRight: chordRightCopy,
      };
      worker.postMessage(req, [
        beatLeftCopy.buffer,
        beatRightCopy.buffer,
        chordLeftCopy.buffer,
        chordRightCopy.buffer,
      ]);
    });
  }

  cancel(): void {
    const job = this.activeJob;
    if (!job || !this.worker) return;
    const req: AnalysisWorkerRequest = { type: 'cancel', jobId: job.jobId };
    this.worker.postMessage(req);
  }

  dispose(): void {
    if (this.activeJob) {
      const job = this.activeJob;
      this.activeJob = null;
      job.reject(new AnalysisCancelledError());
    }
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }
}
