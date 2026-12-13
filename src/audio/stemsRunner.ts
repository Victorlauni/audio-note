import type {
  StemId,
  StemModelPrecision,
  StemScope,
  StemSeparationProgress,
  StoredProjectStems,
} from '../types/stems';
import type { StemsWorkerRequest, StemsWorkerResponse } from './stemsWorker';

export interface WebGpuSupportInfo {
  supported: boolean;
  hasShaderF16?: boolean;
  reason?: string;
}

export async function detectWebGpuSupport(): Promise<WebGpuSupportInfo> {
  if (typeof navigator === 'undefined' || !('gpu' in navigator)) {
    return {
      supported: false,
      hasShaderF16: false,
      reason: 'WebGPU is not exposed in this browser; CPU WASM will be used.',
    };
  }
  try {
    const gpu = (navigator as unknown as {
      gpu?: {
        requestAdapter: () => Promise<{ features?: Set<string> } | null>;
      };
    }).gpu;
    const adapter = await gpu?.requestAdapter();
    if (!adapter) {
      return {
        supported: false,
        hasShaderF16: false,
        reason: 'No WebGPU adapter available; falling back to CPU WASM.',
      };
    }
    const hasShaderF16 = Boolean(adapter.features?.has('shader-f16'));
    return { supported: true, hasShaderF16 };
  } catch {
    return {
      supported: false,
      hasShaderF16: false,
      reason: 'WebGPU adapter check failed; falling back to CPU WASM.',
    };
  }
}

export interface SeparateAudioParams {
  projectId: string;
  scope: StemScope;
  rangeStart: number;
  rangeEnd: number;
  precision: StemModelPrecision;
  sampleRate: number;
  left: Float32Array;
  right: Float32Array;
  onProgress?: (progress: StemSeparationProgress) => void;
}

export class StemsCancelledError extends Error {
  constructor() {
    super('Stem separation cancelled');
    this.name = 'StemsCancelledError';
  }
}

export class StemsRunner {
  private worker: Worker | null = null;
  private nextJobId = 1;
  private activeJob: {
    jobId: number;
    params: SeparateAudioParams;
    resolve: (result: StoredProjectStems) => void;
    reject: (error: Error) => void;
  } | null = null;

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;

    const worker = new Worker(new URL('./stemsWorker.ts', import.meta.url), {
      type: 'module',
    });

    worker.onmessage = (event: MessageEvent<StemsWorkerResponse>) => {
      const msg = event.data;
      const job = this.activeJob;
      if (!job || msg.jobId !== job.jobId) return;

      if (msg.type === 'progress') {
        job.params.onProgress?.(msg.progress);
        return;
      }

      this.activeJob = null;

      if (msg.type === 'cancelled') {
        job.reject(new StemsCancelledError());
        return;
      }

      if (msg.type === 'error') {
        job.reject(new Error(msg.message));
        return;
      }

      if (msg.type === 'result') {
        job.resolve({
          projectId: job.params.projectId,
          scope: job.params.scope,
          rangeStart: job.params.rangeStart,
          rangeEnd: job.params.rangeEnd,
          sampleRate: msg.sampleRate,
          lengthSamples: msg.lengthSamples,
          stems: msg.stems as Record<StemId, [Int16Array, Int16Array]>,
          guitarPeaks: msg.guitarPeaks,
          sparklines: msg.sparklines,
          modelPrecision: msg.precision,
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
          new Error(event.message || 'Stem separation worker crashed unexpectedly.'),
        );
      }
    };

    this.worker = worker;
    return worker;
  }

  separateAudio(params: SeparateAudioParams): Promise<StoredProjectStems> {
    if (this.activeJob) {
      this.cancel();
    }

    const worker = this.ensureWorker();
    const jobId = this.nextJobId++;

    // Clone slice buffers before transferring so caller keeps its source PCM intact
    const leftCopy = new Float32Array(params.left);
    const rightCopy = new Float32Array(params.right);

    return new Promise<StoredProjectStems>((resolve, reject) => {
      this.activeJob = { jobId, params, resolve, reject };
      const req: StemsWorkerRequest = {
        type: 'separate',
        jobId,
        precision: params.precision,
        sampleRate: params.sampleRate,
        left: leftCopy,
        right: rightCopy,
      };
      worker.postMessage(req, [leftCopy.buffer, rightCopy.buffer]);
    });
  }

  cancel(): void {
    const job = this.activeJob;
    if (!job || !this.worker) return;
    const req: StemsWorkerRequest = { type: 'cancel', jobId: job.jobId };
    this.worker.postMessage(req);
  }

  dispose(): void {
    if (this.activeJob) {
      const job = this.activeJob;
      this.activeJob = null;
      job.reject(new StemsCancelledError());
    }
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }
}
