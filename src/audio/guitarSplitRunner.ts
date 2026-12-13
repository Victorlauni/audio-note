import type {
  ComputedGuitarSplit,
  GuitarPanAnalysis,
  GuitarSplitParams,
} from '../types/stems';
import type {
  GuitarSplitWorkerRequest,
  GuitarSplitWorkerResponse,
} from './guitarSplitWorker';

interface PendingJob<T> {
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

export class GuitarSplitRunner {
  private worker: Worker | null = null;
  private nextJobId = 1;
  private pendingPan = new Map<number, PendingJob<GuitarPanAnalysis>>();
  private pendingSplit = new Map<number, PendingJob<ComputedGuitarSplit>>();

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;

    const worker = new Worker(new URL('./guitarSplitWorker.ts', import.meta.url), {
      type: 'module',
    });

    worker.onmessage = (event: MessageEvent<GuitarSplitWorkerResponse>) => {
      const msg = event.data;
      if (msg.type === 'panResult') {
        const job = this.pendingPan.get(msg.jobId);
        if (job) {
          this.pendingPan.delete(msg.jobId);
          job.resolve(msg.analysis);
        }
        return;
      }

      if (msg.type === 'splitResult') {
        const job = this.pendingSplit.get(msg.jobId);
        if (job) {
          this.pendingSplit.delete(msg.jobId);
          job.resolve(msg.result);
        }
        return;
      }

      if (msg.type === 'error') {
        const panJob = this.pendingPan.get(msg.jobId);
        if (panJob) {
          this.pendingPan.delete(msg.jobId);
          panJob.reject(new Error(msg.message));
          return;
        }
        const splitJob = this.pendingSplit.get(msg.jobId);
        if (splitJob) {
          this.pendingSplit.delete(msg.jobId);
          splitJob.reject(new Error(msg.message));
        }
      }
    };

    worker.onerror = (event) => {
      if (worker !== this.worker) return;
      const err = new Error(event.message || 'Guitar split worker crashed.');
      for (const job of this.pendingPan.values()) job.reject(err);
      for (const job of this.pendingSplit.values()) job.reject(err);
      this.pendingPan.clear();
      this.pendingSplit.clear();
      this.worker?.terminate();
      this.worker = null;
    };

    this.worker = worker;
    return worker;
  }

  analyzePan(
    left: Int16Array,
    right: Int16Array,
    sampleRate: number,
  ): Promise<GuitarPanAnalysis> {
    const worker = this.ensureWorker();
    const jobId = this.nextJobId++;
    const leftCopy = new Int16Array(left);
    const rightCopy = new Int16Array(right);

    return new Promise<GuitarPanAnalysis>((resolve, reject) => {
      this.pendingPan.set(jobId, { resolve, reject });
      const req: GuitarSplitWorkerRequest = {
        type: 'analyzePan',
        jobId,
        sampleRate,
        left: leftCopy,
        right: rightCopy,
      };
      try {
        worker.postMessage(req, [leftCopy.buffer, rightCopy.buffer]);
      } catch (err) {
        this.pendingPan.delete(jobId);
        reject(err);
      }
    });
  }

  splitGuitar(
    left: Int16Array,
    right: Int16Array,
    sampleRate: number,
    params: GuitarSplitParams,
  ): Promise<ComputedGuitarSplit> {
    const worker = this.ensureWorker();
    const jobId = this.nextJobId++;
    const leftCopy = new Int16Array(left);
    const rightCopy = new Int16Array(right);

    return new Promise<ComputedGuitarSplit>((resolve, reject) => {
      this.pendingSplit.set(jobId, { resolve, reject });
      const req: GuitarSplitWorkerRequest = {
        type: 'split',
        jobId,
        sampleRate,
        left: leftCopy,
        right: rightCopy,
        params,
      };
      try {
        worker.postMessage(req, [leftCopy.buffer, rightCopy.buffer]);
      } catch (err) {
        this.pendingSplit.delete(jobId);
        reject(err);
      }
    });
  }

  dispose(): void {
    const cancelledErr = new Error('Guitar split worker disposed.');
    for (const job of this.pendingPan.values()) job.reject(cancelledErr);
    for (const job of this.pendingSplit.values()) job.reject(cancelledErr);
    this.pendingPan.clear();
    this.pendingSplit.clear();
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }
}
