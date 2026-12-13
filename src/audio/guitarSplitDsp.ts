import {
  serializeGuitarSplitParams,
  type ComputedGuitarSplit,
  type GuitarPanAnalysis,
  type GuitarSplitParams,
} from '../types/stems';
import { clamp } from '../utils/time';
import { createPeriodicHannWindow, fftInPlace } from './stft';
import { downsampleChannelData } from './waveform';
import { float32ChannelToInt16 } from './wavExport';

export const GUITAR_SPLIT_FFT_SIZE = 2048;
export const GUITAR_SPLIT_HOP_SIZE = 512;
export const GUITAR_PAN_BINS = 31;
const GUITAR_SPARKLINE_BARS = 64;
const INT16_TO_FLOAT = 1 / 32768;

function toFloat32View(src: Float32Array | Int16Array): Float32Array {
  if (src instanceof Float32Array) return src;
  const out = new Float32Array(src.length);
  for (let i = 0; i < src.length; i++) {
    out[i] = src[i] * INT16_TO_FLOAT;
  }
  return out;
}

function reflectIndex(idx: number, length: number): number {
  if (length <= 1) return 0;
  let k = idx;
  while (k < 0 || k >= length) {
    if (k < 0) k = -k;
    if (k >= length) k = 2 * length - 2 - k;
  }
  return k;
}

function readPaddedSample(src: Float32Array, paddedIdx: number, pad: number): number {
  const rel = paddedIdx - pad;
  if (rel >= 0 && rel < src.length) return src[rel];
  return src[reflectIndex(rel, src.length)];
}

/**
 * Computes the soft complement mask M(b, t) in [0, 1] for Sub-Track A
 * from left/right complex FFT bins, frequency (Hz), and spatial split parameters.
 * Sub-Track B uses `1 - M(b, t)` so A + B reconstructs the original stereo guitar cleanly.
 */
export function computeSpatialMask(
  lReal: number,
  lImag: number,
  rReal: number,
  rImag: number,
  binFreqHz: number,
  params: GuitarSplitParams,
): number {
  const magL = Math.hypot(lReal, lImag);
  const magR = Math.hypot(rReal, rImag);
  const eps = 1e-9;

  // Energy pan angle theta in [-1, 1] (-1 = hard L, 0 = C, +1 = hard R)
  const theta = (magR - magL) / (magR + magL + eps);
  // Inter-channel phase coherence rho in [-1, 1] (+1 = in-phase mono/center)
  const rho = (lReal * rReal + lImag * rImag) / (magL * magR + eps);

  let mSpatial: number;
  if (params.mode === 'center-wide') {
    const centerScore = (1 - Math.abs(theta)) * (0.35 + 0.65 * Math.max(0, rho));
    const t = clamp(params.centerTightness, 0, 100) / 100;
    const exponent = 1.0 + t * 3.2;
    const tau = 0.24 + t * 0.34;
    mSpatial = 1 / (1 + Math.exp(-8 * (Math.pow(clamp(centerScore, 0, 1), exponent) - tau)));
  } else if (params.mode === 'left-right') {
    const crossover = clamp(params.lrCrossover, -40, 40) / 100;
    const sharpness = 3.5 + (clamp(params.lrSharpness, 10, 100) / 100) * 16;
    mSpatial = 1 / (1 + Math.exp(sharpness * (theta - crossover)));
  } else {
    const target = clamp(params.targetPan, -100, 100) / 100;
    const sigma = 0.12 + (clamp(params.focusWidth, 15, 80) / 100) * 0.55;
    let m = Math.exp(-((theta - target) * (theta - target)) / (2 * sigma * sigma));
    if (Math.abs(target) < 0.25) {
      m *= 0.65 + 0.35 * Math.max(0, rho);
    }
    mSpatial = m;
  }

  const regBias =
    params.mode === 'center-wide'
      ? params.leadRegisterBias
      : params.mode === 'custom-pan'
        ? params.customRegisterBias
        : 0;

  let mFinal = mSpatial;
  if (Math.abs(regBias) > 0.5) {
    const h = 1 / (1 + Math.exp(-Math.log2(Math.max(binFreqHz, 20) / 450) * 2.8));
    const alpha = Math.min(1, Math.abs(regBias) / 100);
    const regWeight = regBias >= 0 ? h : 1 - h;
    mFinal = mSpatial * (1 - 0.85 * alpha + 0.85 * alpha * regWeight);
  }

  return clamp(mFinal, 0, 1);
}

/**
 * Analyzes stereo panning distribution across 31 L-C-R bins for the isolated guitar stem.
 * Uses strided STFT frames to keep computation lightweight on long tracks.
 */
export function analyzeGuitarStereoPan(
  leftInput: Float32Array | Int16Array,
  rightInput: Float32Array | Int16Array,
  sampleRate: number,
): GuitarPanAnalysis {
  const bins = new Array<number>(GUITAR_PAN_BINS).fill(0);
  const highBins = new Array<number>(GUITAR_PAN_BINS).fill(0);

  const length = Math.min(leftInput.length, rightInput.length);
  if (length === 0 || sampleRate <= 0) {
    return { bins, highBins, stereoWidthPct: 0, recommendedMode: 'mono' };
  }

  const left = toFloat32View(leftInput);
  const right = toFloat32View(rightInput);

  const fftSize = GUITAR_SPLIT_FFT_SIZE;
  const hopSize = GUITAR_SPLIT_HOP_SIZE;
  const pad = fftSize >> 1;
  const paddedLen = length + 2 * pad;
  const numFrames = Math.max(1, Math.floor((paddedLen - fftSize) / hopSize) + 1);
  const frameStep = numFrames > 1500 ? 2 : 1;
  const numBins = (fftSize >> 1) + 1;
  const window = createPeriodicHannWindow(fftSize);

  const lReal = new Float64Array(fftSize);
  const lImag = new Float64Array(fftSize);
  const rReal = new Float64Array(fftSize);
  const rImag = new Float64Array(fftSize);

  const highBinCutoff = Math.max(1, Math.floor((450 * fftSize) / sampleRate));
  let totalEnergy = 0;
  let spreadEnergySum = 0;

  for (let t = 0; t < numFrames; t += frameStep) {
    const start = t * hopSize;
    for (let i = 0; i < fftSize; i++) {
      const pIdx = start + i;
      const w = window[i];
      lReal[i] = readPaddedSample(left, pIdx, pad) * w;
      lImag[i] = 0;
      rReal[i] = readPaddedSample(right, pIdx, pad) * w;
      rImag[i] = 0;
    }

    fftInPlace(lReal, lImag, false);
    fftInPlace(rReal, rImag, false);

    for (let b = 1; b < numBins; b++) {
      const lR = lReal[b];
      const lI = lImag[b];
      const rR = rReal[b];
      const rI = rImag[b];

      const magL = Math.hypot(lR, lI);
      const magR = Math.hypot(rR, rI);
      const energy = magL * magL + magR * magR;
      if (energy <= 1e-12) continue;

      const theta = (magR - magL) / (magR + magL + 1e-9);
      const rho = (lR * rR + lI * rI) / (magL * magR + 1e-9);
      const binIdx = Math.min(
        GUITAR_PAN_BINS - 1,
        Math.max(0, Math.round(((theta + 1) * 0.5) * (GUITAR_PAN_BINS - 1))),
      );

      bins[binIdx] += energy;
      if (b >= highBinCutoff) {
        highBins[binIdx] += energy;
      }

      const spread = Math.min(1, Math.abs(theta) * 0.75 + (1 - Math.max(0, rho)) * 0.55);
      spreadEnergySum += energy * spread;
      totalEnergy += energy;
    }
  }

  const maxBin = Math.max(1e-12, ...bins);
  const maxHigh = Math.max(1e-12, ...highBins);
  for (let i = 0; i < GUITAR_PAN_BINS; i++) {
    bins[i] = clamp(bins[i] / maxBin, 0, 1);
    highBins[i] = clamp(highBins[i] / maxHigh, 0, 1);
  }

  const weightedSpread = totalEnergy > 1e-12 ? spreadEnergySum / totalEnergy : 0;
  const stereoWidthPct = Math.round(clamp(weightedSpread * 115, 0, 100));

  let recommendedMode: GuitarPanAnalysis['recommendedMode'] = 'center-wide';
  if (stereoWidthPct < 20) {
    recommendedMode = 'mono';
  } else {
    let centerEnergy = 0;
    let panSum = 0;
    for (let i = 0; i < GUITAR_PAN_BINS; i++) {
      panSum += bins[i];
      if (i >= 12 && i <= 18) {
        centerEnergy += bins[i];
      }
    }
    const centerRatio = panSum > 1e-9 ? centerEnergy / panSum : 1;
    recommendedMode = centerRatio >= 0.22 ? 'center-wide' : 'left-right';
  }

  return { bins, highBins, stereoWidthPct, recommendedMode };
}

/**
 * Streaming stereo STFT spatial & frequency splitter.
 * Splits a stereo guitar stem into two complementary Int16 sub-tracks (`subA`, `subB`)
 * without allocating a full-song spectrogram in memory.
 */
export function splitGuitarStereo(
  leftInput: Float32Array | Int16Array,
  rightInput: Float32Array | Int16Array,
  sampleRate: number,
  params: GuitarSplitParams,
): ComputedGuitarSplit {
  const lengthSamples = Math.min(leftInput.length, rightInput.length);
  const paramsKey = serializeGuitarSplitParams(params);

  if (lengthSamples === 0 || sampleRate <= 0) {
    return {
      paramsKey,
      sampleRate,
      lengthSamples: 0,
      subA: [new Int16Array(0), new Int16Array(0)],
      subB: [new Int16Array(0), new Int16Array(0)],
      sparklines: {
        subA: new Array<number>(GUITAR_SPARKLINE_BARS).fill(0),
        subB: new Array<number>(GUITAR_SPARKLINE_BARS).fill(0),
      },
    };
  }

  const left = toFloat32View(leftInput);
  const right = toFloat32View(rightInput);

  const fftSize = GUITAR_SPLIT_FFT_SIZE;
  const hopSize = GUITAR_SPLIT_HOP_SIZE;
  const halfBins = fftSize >> 1;
  const pad = halfBins;
  const paddedLen = lengthSamples + 2 * pad;
  const numFrames = Math.floor((paddedLen - fftSize) / hopSize) + 1;
  const outPaddedLen = (numFrames - 1) * hopSize + fftSize;
  const window = createPeriodicHannWindow(fftSize);

  const outAL = new Float64Array(outPaddedLen);
  const outAR = new Float64Array(outPaddedLen);
  const outBL = new Float64Array(outPaddedLen);
  const outBR = new Float64Array(outPaddedLen);
  const windowSum = new Float64Array(outPaddedLen);

  // Scratch FFT buffers reused across all frames (~80 KB total)
  const fwdLReal = new Float64Array(fftSize);
  const fwdLImag = new Float64Array(fftSize);
  const fwdRReal = new Float64Array(fftSize);
  const fwdRImag = new Float64Array(fftSize);

  const aLReal = new Float64Array(fftSize);
  const aLImag = new Float64Array(fftSize);
  const aRReal = new Float64Array(fftSize);
  const aRImag = new Float64Array(fftSize);

  const bLReal = new Float64Array(fftSize);
  const bLImag = new Float64Array(fftSize);
  const bRReal = new Float64Array(fftSize);
  const bRImag = new Float64Array(fftSize);

  const hzPerBin = sampleRate / fftSize;

  for (let t = 0; t < numFrames; t++) {
    const start = t * hopSize;
    for (let i = 0; i < fftSize; i++) {
      const pIdx = start + i;
      const w = window[i];
      fwdLReal[i] = readPaddedSample(left, pIdx, pad) * w;
      fwdLImag[i] = 0;
      fwdRReal[i] = readPaddedSample(right, pIdx, pad) * w;
      fwdRImag[i] = 0;
    }

    fftInPlace(fwdLReal, fwdLImag, false);
    fftInPlace(fwdRReal, fwdRImag, false);

    // DC (b=0) & Nyquist (b=halfBins)
    for (const edgeBin of [0, halfBins]) {
      const lR = fwdLReal[edgeBin];
      const lI = fwdLImag[edgeBin];
      const rR = fwdRReal[edgeBin];
      const rI = fwdRImag[edgeBin];
      const mA = computeSpatialMask(lR, lI, rR, rI, edgeBin * hzPerBin, params);
      const mB = 1 - mA;

      aLReal[edgeBin] = lR * mA;
      aLImag[edgeBin] = lI * mA;
      aRReal[edgeBin] = rR * mA;
      aRImag[edgeBin] = rI * mA;

      bLReal[edgeBin] = lR * mB;
      bLImag[edgeBin] = lI * mB;
      bRReal[edgeBin] = rR * mB;
      bRImag[edgeBin] = rI * mB;
    }

    // Positive + conjugate-symmetric negative bins
    for (let b = 1; b < halfBins; b++) {
      const lR = fwdLReal[b];
      const lI = fwdLImag[b];
      const rR = fwdRReal[b];
      const rI = fwdRImag[b];
      const mA = computeSpatialMask(lR, lI, rR, rI, b * hzPerBin, params);
      const mB = 1 - mA;
      const mirror = fftSize - b;

      const alr = lR * mA;
      const ali = lI * mA;
      const arr = rR * mA;
      const ari = rI * mA;
      aLReal[b] = alr;
      aLImag[b] = ali;
      aLReal[mirror] = alr;
      aLImag[mirror] = -ali;
      aRReal[b] = arr;
      aRImag[b] = ari;
      aRReal[mirror] = arr;
      aRImag[mirror] = -ari;

      const blr = lR * mB;
      const bli = lI * mB;
      const brr = rR * mB;
      const bri = rI * mB;
      bLReal[b] = blr;
      bLImag[b] = bli;
      bLReal[mirror] = blr;
      bLImag[mirror] = -bli;
      bRReal[b] = brr;
      bRImag[b] = bri;
      bRReal[mirror] = brr;
      bRImag[mirror] = -bri;
    }

    fftInPlace(aLReal, aLImag, true);
    fftInPlace(aRReal, aRImag, true);
    fftInPlace(bLReal, bLImag, true);
    fftInPlace(bRReal, bRImag, true);

    for (let i = 0; i < fftSize; i++) {
      const dstIdx = start + i;
      const w = window[i];
      outAL[dstIdx] += aLReal[i] * w;
      outAR[dstIdx] += aRReal[i] * w;
      outBL[dstIdx] += bLReal[i] * w;
      outBR[dstIdx] += bRReal[i] * w;
      windowSum[dstIdx] += w * w;
    }
  }

  const floatAL = new Float32Array(lengthSamples);
  const floatAR = new Float32Array(lengthSamples);
  const floatBL = new Float32Array(lengthSamples);
  const floatBR = new Float32Array(lengthSamples);

  for (let i = 0; i < lengthSamples; i++) {
    const pIdx = pad + i;
    const denom = pIdx < outPaddedLen ? windowSum[pIdx] : 0;
    if (denom > 1e-11) {
      const inv = 1 / denom;
      floatAL[i] = outAL[pIdx] * inv;
      floatAR[i] = outAR[pIdx] * inv;
      floatBL[i] = outBL[pIdx] * inv;
      floatBR[i] = outBR[pIdx] * inv;
    }
  }

  const sparkA = downsampleChannelData([floatAL, floatAR], GUITAR_SPARKLINE_BARS);
  const sparkB = downsampleChannelData([floatBL, floatBR], GUITAR_SPARKLINE_BARS);

  return {
    paramsKey,
    sampleRate,
    lengthSamples,
    subA: [float32ChannelToInt16(floatAL), float32ChannelToInt16(floatAR)],
    subB: [float32ChannelToInt16(floatBL), float32ChannelToInt16(floatBR)],
    sparklines: {
      subA: sparkA,
      subB: sparkB,
    },
  };
}
