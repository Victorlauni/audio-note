import type { MidiNoteEvent } from '../types/midiTab';
import { createPeriodicHannWindow, fftInPlace } from './stft';

export const MUSCRIPTOR_SAMPLE_RATE = 16000;
export const MUSCRIPTOR_CHUNK_SAMPLES = 80000; // 5.0s @ 16 kHz
export const MUSCRIPTOR_FRAME_RATE = 100;
export const MUSCRIPTOR_MIN_NOTE_SEC = 0.05;
export const MUSCRIPTOR_MEL_BINS = 512;
export const MUSCRIPTOR_FFT_SIZE = 2048;
export const MUSCRIPTOR_HOP_LENGTH = 160;
export const MUSCRIPTOR_MEL_FRAMES = 501;

// Exact vocab offsets matching MuScriptor's MT3 event vocabulary (1,393 tokens)
export const TOKEN_PAD = 0;
export const TOKEN_EOS = 1;
export const TOKEN_UNK = 2;
export const SHIFT_OFFSET = 3; // 0..1000 -> 3..1003
export const SHIFT_COUNT = 1001;
export const PITCH_OFFSET = 1004; // 0..127 -> 1004..1131
export const VELOCITY_OFFSET = 1132; // 0..1 -> 1132..1133
export const TOKEN_TIE = 1134;
export const PROGRAM_OFFSET = 1135; // 0..129 -> 1135..1264
export const PROGRAM_COUNT = 130;
export const DRUM_OFFSET = 1265; // 0..127 -> 1265..1392
export const DRUM_COUNT = 128;
export const VOCAB_SIZE = 1393;

export const MT3_FULL_PLUS_GROUP_IDS: Record<string, number> = {
  acoustic_piano: 0,
  electric_piano: 1,
  chromatic_percussion: 2,
  organ: 3,
  acoustic_guitar: 4,
  clean_electric_guitar: 5,
  distorted_electric_guitar: 6,
  acoustic_bass: 7,
  electric_bass: 8,
  violin: 9,
  viola: 10,
  cello: 11,
  contrabass: 12,
  orchestral_harp: 13,
  timpani: 14,
  string_ensemble: 15,
  synth_strings: 16,
  voice: 17,
  orchestra_hit: 18,
  trumpet: 19,
  trombone: 20,
  tuba: 21,
  french_horn: 22,
  brass_section: 23,
  soprano_and_alto_sax: 24,
  tenor_sax: 25,
  baritone_sax: 26,
  oboe: 27,
  english_horn: 28,
  bassoon: 29,
  clarinet: 30,
  flutes: 31,
  synth_lead: 32,
  synth_pad: 33,
  drums: 36,
};

export const MT3_GROUP_REPRESENTATIVE_PROGRAM: Record<number, number> = {
  0: 0,
  1: 2,
  2: 8,
  3: 16,
  4: 24,
  5: 26,
  6: 29,
  7: 32,
  8: 33,
  9: 40,
  10: 41,
  11: 42,
  12: 43,
  13: 46,
  14: 47,
  15: 48,
  16: 50,
  17: 52,
  18: 55,
  19: 56,
  20: 57,
  21: 58,
  22: 60,
  23: 61,
  24: 64,
  25: 66,
  26: 67,
  27: 68,
  28: 69,
  29: 70,
  30: 71,
  31: 72,
  32: 80,
  33: 88,
};

const PROGRAM_TO_NAME = new Map<number, string>();
for (const [name, gid] of Object.entries(MT3_FULL_PLUS_GROUP_IDS)) {
  const rep = MT3_GROUP_REPRESENTATIVE_PROGRAM[gid];
  if (rep !== undefined) {
    PROGRAM_TO_NAME.set(rep, name);
  }
}

export function programToInstrumentName(program: number): string {
  if (program === 128) return 'drums';
  const exact = PROGRAM_TO_NAME.get(program);
  if (exact) return exact;
  // Fallback for GM programs within broader families
  if (program >= 24 && program <= 25) return 'acoustic_guitar';
  if (program >= 26 && program <= 28) return 'clean_electric_guitar';
  if (program >= 29 && program <= 31) return 'distorted_electric_guitar';
  if (program === 32 || program === 35) return 'acoustic_bass';
  if (program >= 33 && program <= 39) return 'electric_bass';
  if (program >= 0 && program <= 7) return 'acoustic_piano';
  return `program_${program}`;
}

export function formatMuscriptorInstrumentName(name: string): string {
  switch (name) {
    case 'acoustic_guitar':
      return 'Acoustic Guitar';
    case 'clean_electric_guitar':
      return 'Clean Electric';
    case 'distorted_electric_guitar':
      return 'Distorted Electric';
    case 'acoustic_bass':
      return 'Acoustic Bass';
    case 'electric_bass':
      return 'Electric Bass';
    case 'acoustic_piano':
      return 'Acoustic Piano';
    case 'electric_piano':
      return 'Electric Piano';
    case 'drums':
      return 'Drums';
    default:
      return name
        .split('_')
        .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w))
        .join(' ');
  }
}

/**
 * Returns the hard-forbidden token IDs for instrument conditioning, matching
 * `MT3Tokenizer.forbidden_token_ids`. An empty `instrumentNames` array disables
 * all masking (`Set()`).
 */
export function buildForbiddenTokenSet(instrumentNames: readonly string[]): Set<number> {
  if (instrumentNames.length === 0) return new Set<number>();

  const allowDrums = instrumentNames.includes('drums');
  const allowedPrograms = new Set<number>();
  for (const name of instrumentNames) {
    if (name === 'drums') continue;
    const gid = MT3_FULL_PLUS_GROUP_IDS[name];
    if (gid !== undefined) {
      const rep = MT3_GROUP_REPRESENTATIVE_PROGRAM[gid];
      if (rep !== undefined) allowedPrograms.add(rep);
    }
  }

  const forbidden = new Set<number>();
  for (let p = 0; p < PROGRAM_COUNT; p++) {
    if (!allowedPrograms.has(p)) {
      forbidden.add(PROGRAM_OFFSET + p);
    }
  }
  if (!allowDrums) {
    for (let d = 0; d < DRUM_COUNT; d++) {
      forbidden.add(DRUM_OFFSET + d);
    }
  }
  return forbidden;
}

/**
 * Encodes open `(program, pitch)` keys from the previous chunk as a tie prologue
 * sequence `[program?, pitch..., TOKEN_TIE]` for teacher-forced chunk continuity.
 */
export function encodeTiePrologueTokens(
  openKeys: ReadonlyArray<readonly [number, number]>,
): number[] {
  const sorted = [...openKeys].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const tokens: number[] = [];
  let prevProgram: number | null = null;
  for (const [program, pitch] of sorted) {
    if (program !== prevProgram) {
      tokens.push(PROGRAM_OFFSET + program);
      prevProgram = program;
    }
    tokens.push(PITCH_OFFSET + pitch);
  }
  tokens.push(TOKEN_TIE);
  return tokens;
}

interface OpenNoteEntry {
  key: string;
  program: number;
  pitch: number;
  startSec: number;
  order: number;
}

/**
 * Faithful TypeScript port of MuScriptor's `OpenNoteTracker` state machine
 * (`muscriptor/events.py`) handling tie prologues, malformed chunks, chunk boundaries,
 * retriggers, and end-of-stream cleanup.
 */
export class MuscriptorOpenNoteTracker {
  private readonly frameRate: number;
  private open = new Map<string, OpenNoteEntry>();
  private nextOrder = 0;
  private finishedNotes: MidiNoteEvent[] = [];

  private seekTime = 0;
  private nextSeekTime: number | null = null;
  private startTick = 0;
  private tickState = 0;
  private program: number | null = null;
  private velocity: number | null = null;
  private inPrologue = true;
  private skipRest = false;
  private tieSet = new Set<string>();
  private chunkStarted = false;

  constructor(frameRate = MUSCRIPTOR_FRAME_RATE) {
    this.frameRate = frameRate;
  }

  private static makeKey(program: number, pitch: number): string {
    return `${program}:${pitch}`;
  }

  private closeEntry(entry: OpenNoteEntry, endSec: number): void {
    const start = Number(entry.startSec.toFixed(3));
    const dur = Math.max(MUSCRIPTOR_MIN_NOTE_SEC, endSec - entry.startSec);
    this.finishedNotes.push({
      id: `ms-${entry.program}-${entry.pitch}-${entry.order}`,
      start,
      duration: Number(dur.toFixed(3)),
      midi: entry.pitch,
      confidence: 0.92,
      velocity: 96,
      bendSemitones: 0,
      instrument: programToInstrumentName(entry.program),
    });
  }

  private endAll(timeSec: number): void {
    for (const entry of this.open.values()) {
      this.closeEntry(entry, timeSec);
    }
    this.open.clear();
  }

  beginChunk(seekTime: number, nextSeekTime: number | null): void {
    if (this.chunkStarted && this.inPrologue) {
      this.endAll(this.seekTime);
    }
    this.seekTime = seekTime;
    this.nextSeekTime = nextSeekTime;
    this.startTick = Math.round(seekTime * this.frameRate);
    this.tickState = this.startTick;
    this.program = null;
    this.velocity = null;
    this.inPrologue = true;
    this.skipRest = false;
    this.tieSet.clear();
    this.chunkStarted = true;
  }

  feedToken(tokenId: number): void {
    if (tokenId < 0 || tokenId >= VOCAB_SIZE) return;

    if (this.inPrologue) {
      if (tokenId === TOKEN_TIE) {
        this.inPrologue = false;
        this.velocity = null;
        for (const [key, entry] of [...this.open.entries()]) {
          if (!this.tieSet.has(key)) {
            this.open.delete(key);
            this.closeEntry(entry, this.seekTime);
          }
        }
        return;
      }
      // Malformed prologue: shift arrived before tie token -> close open notes & ignore chunk
      if (tokenId >= SHIFT_OFFSET && tokenId < SHIFT_OFFSET + SHIFT_COUNT) {
        this.inPrologue = false;
        this.skipRest = true;
        this.endAll(this.seekTime);
        return;
      }
      if (tokenId >= PROGRAM_OFFSET && tokenId < PROGRAM_OFFSET + PROGRAM_COUNT) {
        this.program = tokenId - PROGRAM_OFFSET;
        return;
      }
      if (tokenId >= PITCH_OFFSET && tokenId < PITCH_OFFSET + 128 && this.program !== null) {
        this.tieSet.add(MuscriptorOpenNoteTracker.makeKey(this.program, tokenId - PITCH_OFFSET));
      }
      return;
    }

    if (this.skipRest) return;

    if (tokenId >= SHIFT_OFFSET && tokenId < SHIFT_OFFSET + SHIFT_COUNT) {
      const shiftVal = tokenId - SHIFT_OFFSET;
      if (shiftVal > 0) {
        this.tickState = this.startTick + shiftVal;
      }
      return;
    }

    if (tokenId >= PROGRAM_OFFSET && tokenId < PROGRAM_OFFSET + PROGRAM_COUNT) {
      this.program = tokenId - PROGRAM_OFFSET;
      return;
    }

    if (tokenId >= VELOCITY_OFFSET && tokenId < VELOCITY_OFFSET + 2) {
      this.velocity = tokenId - VELOCITY_OFFSET;
      return;
    }

    if (tokenId >= DRUM_OFFSET && tokenId < DRUM_OFFSET + DRUM_COUNT) {
      const pitch = tokenId - DRUM_OFFSET;
      const timeSec = this.tickState / this.frameRate;
      if (this.nextSeekTime === null || timeSec < this.nextSeekTime) {
        this.finishedNotes.push({
          id: `ms-drum-${pitch}-${this.nextOrder++}`,
          start: Number(timeSec.toFixed(3)),
          duration: MUSCRIPTOR_MIN_NOTE_SEC,
          midi: pitch,
          confidence: 0.92,
          velocity: 96,
          bendSemitones: 0,
          instrument: 'drums',
        });
      }
      return;
    }

    if (tokenId >= PITCH_OFFSET && tokenId < PITCH_OFFSET + 128) {
      if (this.program === null || this.velocity === null) return;
      const pitch = tokenId - PITCH_OFFSET;
      const timeSec = this.tickState / this.frameRate;
      if (this.nextSeekTime !== null && timeSec >= this.nextSeekTime) return;

      const key = MuscriptorOpenNoteTracker.makeKey(this.program, pitch);
      const existing = this.open.get(key);
      if (existing) {
        this.open.delete(key);
        this.closeEntry(existing, timeSec);
      }
      if (this.velocity > 0) {
        this.open.set(key, {
          key,
          program: this.program,
          pitch,
          startSec: timeSec,
          order: this.nextOrder++,
        });
      }
    }
  }

  openKeys(): Array<[number, number]> {
    const keys: Array<[number, number]> = [];
    for (const entry of this.open.values()) {
      keys.push([entry.program, entry.pitch]);
    }
    return keys.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  }

  finish(): MidiNoteEvent[] {
    if (this.chunkStarted && this.inPrologue) {
      this.endAll(this.seekTime);
    } else {
      for (const entry of this.open.values()) {
        this.closeEntry(entry, entry.startSec + MUSCRIPTOR_MIN_NOTE_SEC);
      }
      this.open.clear();
    }
    return [...this.finishedNotes].sort((a, b) => a.start - b.start || a.midi - b.midi);
  }
}

/** Downmixes stereo audio and linearly resamples to MuScriptor's 16,000 Hz mono contract. */
export function downsampleStereoTo16kMono(
  left: Float32Array,
  right: Float32Array,
  srcRate: number,
): Float32Array {
  const len = Math.min(left.length, right.length);
  if (len === 0 || srcRate <= 0) return new Float32Array(0);

  if (srcRate === MUSCRIPTOR_SAMPLE_RATE) {
    const out = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      out[i] = (left[i] + right[i]) * 0.5;
    }
    return out;
  }

  const ratio = srcRate / MUSCRIPTOR_SAMPLE_RATE;
  const outLen = Math.max(1, Math.round(len / ratio));
  const out = new Float32Array(outLen);
  const maxIdx = len - 1;

  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const idx1 = Math.min(maxIdx, idx + 1);
    const l = left[idx] + (left[idx1] - left[idx]) * frac;
    const r = right[idx] + (right[idx1] - right[idx]) * frac;
    out[i] = (l + r) * 0.5;
  }
  return out;
}

interface SparseMelBand {
  binStart: number;
  weights: Float32Array;
}

let cachedMelFilterbank: SparseMelBand[] | null = null;

function hzToHtkMel(hz: number): number {
  return 2595 * Math.log10(1 + hz / 700);
}

function htkMelToHz(mel: number): number {
  return 700 * (Math.pow(10, mel / 2595) - 1);
}

function getHtkMelFilterbank(): SparseMelBand[] {
  if (cachedMelFilterbank) return cachedMelFilterbank;

  const nFft = MUSCRIPTOR_FFT_SIZE;
  const numBins = (nFft >> 1) + 1; // 1025
  const nMels = MUSCRIPTOR_MEL_BINS; // 512
  const sampleRate = MUSCRIPTOR_SAMPLE_RATE;

  const melMin = hzToHtkMel(0);
  const melMax = hzToHtkMel(sampleRate / 2);
  const melPoints = new Float64Array(nMels + 2);
  for (let i = 0; i < nMels + 2; i++) {
    melPoints[i] = htkMelToHz(melMin + ((melMax - melMin) * i) / (nMels + 1));
  }

  const fftFreqs = new Float64Array(numBins);
  for (let k = 0; k < numBins; k++) {
    fftFreqs[k] = (k * sampleRate) / nFft;
  }

  const bands: SparseMelBand[] = new Array(nMels);
  for (let m = 0; m < nMels; m++) {
    const fLeft = melPoints[m];
    const fCenter = melPoints[m + 1];
    const fRight = melPoints[m + 2];

    const denomL = Math.max(1e-12, fCenter - fLeft);
    const denomR = Math.max(1e-12, fRight - fCenter);

    let firstBin = -1;
    let lastBin = -1;
    const temp = new Float32Array(numBins);

    for (let k = 0; k < numBins; k++) {
      const f = fftFreqs[k];
      if (f > fLeft && f < fRight) {
        const w =
          f <= fCenter ? (f - fLeft) / denomL : (fRight - f) / denomR;
        if (w > 0) {
          temp[k] = w;
          if (firstBin === -1) firstBin = k;
          lastBin = k;
        }
      }
    }

    if (firstBin === -1) {
      bands[m] = { binStart: 0, weights: new Float32Array(0) };
    } else {
      bands[m] = {
        binStart: firstBin,
        weights: temp.slice(firstBin, lastBin + 1),
      };
    }
  }

  cachedMelFilterbank = bands;
  return bands;
}

function reflectIdx(idx: number, length: number): number {
  if (length <= 1) return 0;
  let k = idx;
  while (k < 0 || k >= length) {
    if (k < 0) k = -k;
    if (k >= length) k = 2 * length - 2 - k;
  }
  return k;
}

/**
 * Computes `[501 * 512]` flattened log-mel spectrogram matching `cursedhelm/cubaser-muscriptor-medium-onnx`
 * (`nFft=2048, hopLength=160, nMels=512, power=1.0, center=true, reflect, htk, melNorm=null, eps=1e-6`).
 */
export function computeMuscriptorLogMel(chunk80000: Float32Array): Float32Array {
  const fftSize = MUSCRIPTOR_FFT_SIZE;
  const hop = MUSCRIPTOR_HOP_LENGTH;
  const pad = fftSize >> 1; // 1024
  const numBins = (fftSize >> 1) + 1;
  const srcLen = chunk80000.length;

  const window = createPeriodicHannWindow(fftSize);
  const bands = getHtkMelFilterbank();
  const out = new Float32Array(MUSCRIPTOR_MEL_FRAMES * MUSCRIPTOR_MEL_BINS);

  const frameReal = new Float64Array(fftSize);
  const frameImag = new Float64Array(fftSize);
  const mag = new Float32Array(numBins);

  for (let t = 0; t < MUSCRIPTOR_MEL_FRAMES; t++) {
    const start = t * hop;
    for (let i = 0; i < fftSize; i++) {
      const rel = start + i - pad;
      const sample =
        rel >= 0 && rel < srcLen
          ? chunk80000[rel]
          : srcLen > 0
            ? chunk80000[reflectIdx(rel, srcLen)]
            : 0;
      frameReal[i] = sample * window[i];
      frameImag[i] = 0;
    }

    fftInPlace(frameReal, frameImag, false);

    for (let b = 0; b < numBins; b++) {
      mag[b] = Math.hypot(frameReal[b], frameImag[b]);
    }

    const rowOffset = t * MUSCRIPTOR_MEL_BINS;
    for (let m = 0; m < MUSCRIPTOR_MEL_BINS; m++) {
      const { binStart, weights } = bands[m];
      let sum = 0;
      for (let j = 0; j < weights.length; j++) {
        sum += mag[binStart + j] * weights[j];
      }
      out[rowOffset + m] = Math.log(Math.max(sum, 1e-6));
    }
  }

  return out;
}
