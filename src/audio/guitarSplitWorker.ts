/// <reference lib="webworker" />

import type {
  ComputedGuitarSplit,
  GuitarPanAnalysis,
  GuitarSplitParams,
} from '../types/stems';
import { analyzeGuitarStereoPan, splitGuitarStereo } from './guitarSplitDsp';

export type GuitarSplitWorkerRequest =
  | {
      type: 'analyzePan';
      jobId: number;
      sampleRate: number;
      left: Int16Array;
      right: Int16Array;
    }
  | {
      type: 'split';
      jobId: number;
      sampleRate: number;
      left: Int16Array;
      right: Int16Array;
      params: GuitarSplitParams;
    };

export type GuitarSplitWorkerResponse =
  | {
      type: 'panResult';
      jobId: number;
      analysis: GuitarPanAnalysis;
    }
  | {
      type: 'splitResult';
      jobId: number;
      result: ComputedGuitarSplit;
    }
  | {
      type: 'error';
      jobId: number;
      message: string;
    };

self.onmessage = (event: MessageEvent<GuitarSplitWorkerRequest>) => {
  const msg = event.data;
  try {
    if (msg.type === 'analyzePan') {
      const analysis = analyzeGuitarStereoPan(msg.left, msg.right, msg.sampleRate);
      const res: GuitarSplitWorkerResponse = {
        type: 'panResult',
        jobId: msg.jobId,
        analysis,
      };
      self.postMessage(res);
      return;
    }

    if (msg.type === 'split') {
      const result = splitGuitarStereo(msg.left, msg.right, msg.sampleRate, msg.params);
      const res: GuitarSplitWorkerResponse = {
        type: 'splitResult',
        jobId: msg.jobId,
        result,
      };
      self.postMessage(res, [
        result.subA[0].buffer,
        result.subA[1].buffer,
        result.subB[0].buffer,
        result.subB[1].buffer,
      ]);
    }
  } catch (err) {
    const res: GuitarSplitWorkerResponse = {
      type: 'error',
      jobId: msg.jobId,
      message: err instanceof Error ? err.message : 'Guitar spatial processing failed.',
    };
    self.postMessage(res);
  }
};
