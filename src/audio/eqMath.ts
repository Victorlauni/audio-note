import { clamp } from '../utils/time';
import type { EqBand, EqSettings } from './eqPresets';

export type BiquadType = 'highpass' | 'lowpass' | 'lowshelf' | 'peaking' | 'highshelf';

export const EQ_MIN_FREQ = 20;
export const EQ_MAX_FREQ = 20000;
export const EQ_MIN_DB = -15;
export const EQ_MAX_DB = 15;

export function freqToNormX(freqHz: number): number {
  const f = clamp(freqHz, EQ_MIN_FREQ, EQ_MAX_FREQ);
  return Math.log(f / EQ_MIN_FREQ) / Math.log(EQ_MAX_FREQ / EQ_MIN_FREQ);
}

export function normXToFreq(normX: number): number {
  const t = clamp(normX, 0, 1);
  return EQ_MIN_FREQ * Math.pow(EQ_MAX_FREQ / EQ_MIN_FREQ, t);
}

export function dbToNormY(db: number): number {
  return clamp((EQ_MAX_DB - db) / (EQ_MAX_DB - EQ_MIN_DB), 0, 1);
}

export function normYToDb(normY: number): number {
  const t = clamp(normY, 0, 1);
  return EQ_MAX_DB - t * (EQ_MAX_DB - EQ_MIN_DB);
}

/**
 * Computes exact RBJ Audio EQ Cookbook magnitude response in dB at evalFreqHz,
 * matching Web Audio's BiquadFilterNode frequency response.
 */
export function computeBiquadMagnitudeDb(
  type: BiquadType,
  freqHz: number,
  q: number,
  gainDb: number,
  evalFreqHz: number,
  sampleRate = 48000,
): number {
  const safeFs = Math.max(8000, sampleRate);
  const f0 = clamp(freqHz, 1, safeFs * 0.49);
  const f = clamp(evalFreqHz, 1, safeFs * 0.49);

  const w0 = (2 * Math.PI * f0) / safeFs;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * Math.max(0.05, q));
  const A = Math.pow(10, gainDb / 40);

  let b0 = 1;
  let b1 = 0;
  let b2 = 0;
  let a0 = 1;
  let a1 = 0;
  let a2 = 0;

  switch (type) {
    case 'highpass': {
      b0 = (1 + cosW0) / 2;
      b1 = -(1 + cosW0);
      b2 = (1 + cosW0) / 2;
      a0 = 1 + alpha;
      a1 = -2 * cosW0;
      a2 = 1 - alpha;
      break;
    }
    case 'lowpass': {
      b0 = (1 - cosW0) / 2;
      b1 = 1 - cosW0;
      b2 = (1 - cosW0) / 2;
      a0 = 1 + alpha;
      a1 = -2 * cosW0;
      a2 = 1 - alpha;
      break;
    }
    case 'peaking': {
      b0 = 1 + alpha * A;
      b1 = -2 * cosW0;
      b2 = 1 - alpha * A;
      a0 = 1 + alpha / A;
      a1 = -2 * cosW0;
      a2 = 1 - alpha / A;
      break;
    }
    case 'lowshelf': {
      const alphaShelf = (sinW0 / 2) * Math.SQRT2;
      const t = 2 * Math.sqrt(A) * alphaShelf;
      b0 = A * (A + 1 - (A - 1) * cosW0 + t);
      b1 = 2 * A * (A - 1 - (A + 1) * cosW0);
      b2 = A * (A + 1 - (A - 1) * cosW0 - t);
      a0 = A + 1 + (A - 1) * cosW0 + t;
      a1 = -2 * (A - 1 + (A + 1) * cosW0);
      a2 = A + 1 + (A - 1) * cosW0 - t;
      break;
    }
    case 'highshelf': {
      const alphaShelf = (sinW0 / 2) * Math.SQRT2;
      const t = 2 * Math.sqrt(A) * alphaShelf;
      b0 = A * (A + 1 + (A - 1) * cosW0 + t);
      b1 = -2 * A * (A - 1 + (A + 1) * cosW0);
      b2 = A * (A + 1 + (A - 1) * cosW0 - t);
      a0 = A + 1 - (A - 1) * cosW0 + t;
      a1 = 2 * (A - 1 - (A + 1) * cosW0);
      a2 = A + 1 - (A - 1) * cosW0 - t;
      break;
    }
  }

  const w = (2 * Math.PI * f) / safeFs;
  const cos1 = Math.cos(w);
  const sin1 = Math.sin(w);
  const cos2 = Math.cos(2 * w);
  const sin2 = Math.sin(2 * w);

  const numRe = b0 + b1 * cos1 + b2 * cos2;
  const numIm = -b1 * sin1 - b2 * sin2;
  const denRe = a0 + a1 * cos1 + a2 * cos2;
  const denIm = -a1 * sin1 - a2 * sin2;

  const numMagSq = numRe * numRe + numIm * numIm;
  const denMagSq = Math.max(1e-24, denRe * denRe + denIm * denIm);
  const magSq = Math.max(1e-12, numMagSq / denMagSq);
  return 10 * Math.log10(magSq);
}

/**
 * Computes magnitude dB curve for a single parametric band across evalFreqs.
 */
export function computeSingleBandCurve(
  band: EqBand,
  evalFreqs: number[],
  sampleRate = 48000,
): number[] {
  if (!band.enabled || Math.abs(band.gain) < 1e-4) {
    return evalFreqs.map(() => 0);
  }
  const q = band.type === 'peaking' ? band.q : 0.707;
  return evalFreqs.map((f) =>
    computeBiquadMagnitudeDb(band.type, band.freq, q, band.gain, f, sampleRate),
  );
}

/**
 * Computes the combined dB curve ignoring eq.enabled (useful for dimmed bypassed preview).
 */
export function computeRawEqCurve(
  eq: EqSettings,
  evalFreqs: number[],
  sampleRate = 48000,
): number[] {
  return evalFreqs.map((f) => {
    let db = 0;
    if (eq.hpfEnabled) {
      db += computeBiquadMagnitudeDb('highpass', eq.hpfFreq, 0.707, 0, f, sampleRate);
    }
    if (eq.lpfEnabled) {
      db += computeBiquadMagnitudeDb('lowpass', eq.lpfFreq, 0.707, 0, f, sampleRate);
    }
    for (const band of eq.bands) {
      if (!band.enabled || Math.abs(band.gain) < 1e-4) continue;
      const q = band.type === 'peaking' ? band.q : 0.707;
      db += computeBiquadMagnitudeDb(band.type, band.freq, q, band.gain, f, sampleRate);
    }
    return db;
  });
}

/**
 * Computes the active combined dB response across evalFreqs (returns 0 dB when bypassed).
 */
export function computeCombinedEqCurve(
  eq: EqSettings,
  evalFreqs: number[],
  sampleRate = 48000,
): number[] {
  if (!eq.enabled) {
    return evalFreqs.map(() => 0);
  }
  return computeRawEqCurve(eq, evalFreqs, sampleRate);
}
