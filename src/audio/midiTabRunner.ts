import type {
  MidiDualTrackLabels,
  MidiPitchRangePreset,
  MidiTabProgress,
  MidiTabScope,
  MidiTabSource,
  MidiTranscriptionEngine,
  MuscriptorInstrumentPreset,
  StoredProjectMidiTab,
} from '../types/midiTab';
import type { MidiTabWorkerRequest, MidiTabWorkerResponse } from './midiTabWorker';

export class MidiTabCancelledError extends Error {
  constructor() {
    super('MIDI & tab transcription cancelled');
    this.name = 'MidiTabCancelledError';
  }
}

export interface TranscribeMidiParams {
  projectId: string;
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
  onProgress?: (progress: MidiTabProgress) => void;
}

export class MidiTabRunner {
  private worker: Worker | null = null;
  private nextJobId = 1;
  private activeJob: {
    jobId: number;
    params: TranscribeMidiParams;
    resolve: (result: StoredProjectMidiTab) => void;
    reject: (error: Error) => void;
  } | null = null;

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;

    const worker = new Worker(new URL('./midiTabWorker.ts', import.meta.url), {
      type: 'module',
    });

    worker.onmessage = (event: MessageEvent<MidiTabWorkerResponse>) => {
      const msg = event.data;
      const job = this.activeJob;
      if (!job || msg.jobId !== job.jobId) return;

      if (msg.type === 'progress') {
        job.params.onProgress?.(msg.progress);
        return;
      }

      this.activeJob = null;

      if (msg.type === 'cancelled') {
        job.reject(new MidiTabCancelledError());
        return;
      }

      if (msg.type === 'error') {
        job.reject(new Error(msg.message));
        return;
      }

      job.resolve({
        projectId: job.params.projectId,
        engine: msg.engine,
        instrumentPreset: msg.instrumentPreset,
        scope: msg.scope,
        source: msg.source,
        rangePreset: msg.rangePreset,
        rangeStart: msg.rangeStart,
        rangeEnd: msg.rangeEnd,
        notes: msg.notes,
        backend: msg.backend,
        createdAt: Date.now(),
        trackLabels: msg.trackLabels,
        dedupedCount: msg.dedupedCount,
      });
    };

    worker.onerror = (event) => {
      if (worker !== this.worker) return;
      const job = this.activeJob;
      this.activeJob = null;
      this.worker?.terminate();
      this.worker = null;
      if (job) {
        job.reject(
          new Error(event.message || 'MIDI transcription worker crashed.'),
        );
      }
    };

    this.worker = worker;
    return worker;
  }

  transcribeAudio(params: TranscribeMidiParams): Promise<StoredProjectMidiTab> {
    if (this.activeJob) {
      this.cancel();
    }

    const worker = this.ensureWorker();
    const jobId = this.nextJobId++;

    const leftCopy = new Float32Array(params.left);
    const rightCopy = new Float32Array(params.right);
    const secLeftCopy = params.secondaryLeft
      ? new Float32Array(params.secondaryLeft)
      : undefined;
    const secRightCopy = params.secondaryRight
      ? new Float32Array(params.secondaryRight)
      : undefined;

    return new Promise<StoredProjectMidiTab>((resolve, reject) => {
      this.activeJob = { jobId, params, resolve, reject };
      const req: MidiTabWorkerRequest = {
        type: 'transcribe',
        jobId,
        engine: params.engine,
        instrumentPreset: params.instrumentPreset,
        scope: params.scope,
        source: params.source,
        rangePreset: params.rangePreset,
        rangeStart: params.rangeStart,
        rangeEnd: params.rangeEnd,
        sampleRate: params.sampleRate,
        left: leftCopy,
        right: rightCopy,
        secondaryLeft: secLeftCopy,
        secondaryRight: secRightCopy,
        trackLabels: params.trackLabels,
      };
      const transfers: ArrayBuffer[] = [leftCopy.buffer, rightCopy.buffer];
      if (secLeftCopy && secRightCopy) {
        transfers.push(secLeftCopy.buffer, secRightCopy.buffer);
      }
      try {
        worker.postMessage(req, transfers);
      } catch (error) {
        this.activeJob = null;
        reject(error);
      }
    });
  }

  cancel(): void {
    if (this.activeJob) this.dispose();
  }

  dispose(): void {
    if (this.activeJob) {
      const job = this.activeJob;
      this.activeJob = null;
      job.reject(new MidiTabCancelledError());
    }
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }
}
