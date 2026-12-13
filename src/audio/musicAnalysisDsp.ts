import {
  BTC_ROOTS,
  chordsMatchForCrossCheck,
  computeAgreementPct,
  simplifyChordLabel,
  type BeatEvent,
  type BeatSnapMode,
  type ChordCandidate,
  type ChordSegment,
} from '../types/analysis';
import { clamp } from '../utils/time';
import { createPeriodicHannWindow, fftInPlace } from './stft';

export const ANALYSIS_SAMPLE_RATE = 22050;

export function downmixAndResampleTo22050(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
): Float32Array {
  const len = Math.min(left.length, right.length);
  if (len === 0 || sampleRate <= 0) return new Float32Array(0);

  if (sampleRate === ANALYSIS_SAMPLE_RATE) {
    const mono = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      mono[i] = 0.5 * (left[i] + right[i]);
    }
    return mono;
  }

  const ratio = sampleRate / ANALYSIS_SAMPLE_RATE;
  const outLen = Math.max(1, Math.round(len / ratio));
  const out = new Float32Array(outLen);
  const maxIdx = len - 1;

  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    if (idx >= maxIdx) {
      out[i] = 0.5 * (left[maxIdx] + right[maxIdx]);
    } else {
      const m0 = 0.5 * (left[idx] + right[idx]);
      const m1 = 0.5 * (left[idx + 1] + right[idx + 1]);
      out[i] = m0 + (m1 - m0) * frac;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 1. Beat This! 128-bin Slaney Log-Mel Spectrogram (22050Hz, hop=441, 50fps)
// ---------------------------------------------------------------------------

function hzToMelSlaney(hz: number): number {
  const fSp = 200 / 3;
  const minLogHz = 1000;
  const minLogMel = minLogHz / fSp;
  const logStep = Math.log(6.4) / 27;
  if (hz < minLogHz) {
    return hz / fSp;
  }
  return minLogMel + Math.log(hz / minLogHz) / logStep;
}

function melToHzSlaney(mel: number): number {
  const fSp = 200 / 3;
  const minLogHz = 1000;
  const minLogMel = minLogHz / fSp;
  const logStep = Math.log(6.4) / 27;
  if (mel < minLogMel) {
    return mel * fSp;
  }
  return minLogHz * Math.exp(logStep * (mel - minLogMel));
}

interface SparseMelRow {
  startBin: number;
  weights: Float32Array;
}

let cachedBeatThisMelBank: SparseMelRow[] | null = null;

function getBeatThisMelBank(): SparseMelRow[] {
  if (cachedBeatThisMelBank) return cachedBeatThisMelBank;

  const numBins = 513; // 1024 / 2 + 1
  const numMels = 128;
  const sampleRate = ANALYSIS_SAMPLE_RATE;
  const minMel = hzToMelSlaney(30);
  const maxMel = hzToMelSlaney(11000);

  const melPts = new Float64Array(numMels + 2);
  for (let i = 0; i < numMels + 2; i++) {
    melPts[i] = melToHzSlaney(minMel + ((maxMel - minMel) * i) / (numMels + 1));
  }

  const fftFreqs = new Float64Array(numBins);
  for (let k = 0; k < numBins; k++) {
    fftFreqs[k] = (k * sampleRate) / 1024;
  }

  const rows: SparseMelRow[] = [];
  for (let m = 0; m < numMels; m++) {
    const fLow = melPts[m];
    const fCenter = melPts[m + 1];
    const fHigh = melPts[m + 2];
    const enorm = 2 / Math.max(1e-6, fHigh - fLow);

    let first = -1;
    let last = -1;
    const temp = new Float64Array(numBins);

    for (let k = 0; k < numBins; k++) {
      const f = fftFreqs[k];
      let w = 0;
      if (f >= fLow && f <= fCenter) {
        w = (f - fLow) / Math.max(1e-9, fCenter - fLow);
      } else if (f > fCenter && f <= fHigh) {
        w = (fHigh - f) / Math.max(1e-9, fHigh - fCenter);
      }
      if (w > 0) {
        temp[k] = w * enorm;
        if (first === -1) first = k;
        last = k;
      }
    }

    if (first === -1) {
      rows.push({ startBin: 0, weights: new Float32Array(0) });
    } else {
      const weights = new Float32Array(last - first + 1);
      for (let k = first; k <= last; k++) {
        weights[k - first] = temp[k];
      }
      rows.push({ startBin: first, weights });
    }
  }

  cachedBeatThisMelBank = rows;
  return rows;
}

export interface LogMelResult {
  data: Float32Array; // [numFrames, 128]
  numFrames: number;
  numMels: 128;
}

export function computeBeatThisLogMel(mono22050: Float32Array): LogMelResult {
  const fftSize = 1024;
  const hop = 441; // 50 fps
  const numBins = 513;
  const numMels = 128;
  const pad = fftSize >> 1;
  const len = mono22050.length;

  if (len === 0) {
    return { data: new Float32Array(0), numFrames: 0, numMels };
  }

  const numFrames = Math.max(1, Math.ceil(len / hop));
  const data = new Float32Array(numFrames * numMels);
  const window = createPeriodicHannWindow(fftSize);
  const melBank = getBeatThisMelBank();

  const frameReal = new Float64Array(fftSize);
  const frameImag = new Float64Array(fftSize);
  const magSpec = new Float64Array(numBins);
  const normScale = 1 / Math.sqrt(fftSize);

  const sampleAt = (idx: number) => {
    if (len <= 1) return mono22050[0] ?? 0;
    let k = idx;
    while (k < 0 || k >= len) {
      if (k < 0) k = -k;
      if (k >= len) k = 2 * len - 2 - k;
    }
    return mono22050[k];
  };

  for (let t = 0; t < numFrames; t++) {
    const start = t * hop - pad;
    for (let i = 0; i < fftSize; i++) {
      frameReal[i] = sampleAt(start + i) * window[i];
      frameImag[i] = 0;
    }
    fftInPlace(frameReal, frameImag, false);

    for (let k = 0; k < numBins; k++) {
      magSpec[k] = Math.hypot(frameReal[k], frameImag[k]) * normScale;
    }

    const rowOffset = t * numMels;
    for (let m = 0; m < numMels; m++) {
      const row = melBank[m];
      let sum = 0;
      for (let j = 0; j < row.weights.length; j++) {
        sum += magSpec[row.startBin + j] * row.weights[j];
      }
      data[rowOffset + m] = Math.log1p(1000 * sum);
    }
  }

  return { data, numFrames, numMels };
}

function sigmoid(x: number): number {
  if (x >= 0) {
    const z = Math.exp(-x);
    return 1 / (1 + z);
  }
  const z = Math.exp(x);
  return z / (1 + z);
}

function pickActivationPeaks(
  logits: Float32Array,
  threshold: number,
  radius: number,
  minDistance: number,
): number[] {
  const n = logits.length;
  const probs = new Float32Array(n);
  for (let i = 0; i < n; i++) probs[i] = sigmoid(logits[i]);

  const peaks: number[] = [];
  for (let i = 0; i < n; i++) {
    const p = probs[i];
    if (p < threshold) continue;
    let isMax = true;
    const lo = Math.max(0, i - radius);
    const hi = Math.min(n - 1, i + radius);
    for (let j = lo; j <= hi; j++) {
      if (j !== i && probs[j] > p) {
        isMax = false;
        break;
      }
    }
    if (!isMax) continue;
    if (peaks.length > 0 && i - peaks[peaks.length - 1] < minDistance) {
      if (p > probs[peaks[peaks.length - 1]]) {
        peaks[peaks.length - 1] = i;
      }
    } else {
      peaks.push(i);
    }
  }
  return peaks;
}

export function decodeBeatThisLogits(
  beatLogits: Float32Array,
  downbeatLogits: Float32Array,
  fps = 50,
): { beats: BeatEvent[]; bpm: number; timeSignature: string } {
  let beatFrames = pickActivationPeaks(beatLogits, 0.5, 3, 7);
  if (beatFrames.length < 4) {
    beatFrames = pickActivationPeaks(beatLogits, 0.25, 3, 7);
  }

  let downFrames = pickActivationPeaks(downbeatLogits, 0.45, 4, 18);
  if (downFrames.length < 2) {
    downFrames = pickActivationPeaks(downbeatLogits, 0.2, 4, 18);
  }

  if (beatFrames.length === 0) {
    return { beats: [], bpm: 120, timeSignature: '4/4' };
  }

  const beatTimes = beatFrames.map((f) => f / fps);
  const downTimes = downFrames.map((f) => f / fps);

  // Median inter-beat interval -> BPM
  const ibis: number[] = [];
  for (let i = 1; i < beatTimes.length; i++) {
    const dt = beatTimes[i] - beatTimes[i - 1];
    if (dt >= 0.25 && dt <= 1.5) ibis.push(dt);
  }
  ibis.sort((a, b) => a - b);
  const medianIbi = ibis.length > 0 ? ibis[Math.floor(ibis.length / 2)] : 0.5;
  const bpm = clamp(Math.round(60 / medianIbi), 45, 220);

  // Mark which beats coincide with a detected downbeat
  const downbeatFlags = new Array<boolean>(beatTimes.length).fill(false);
  for (const dt of downTimes) {
    let bestIdx = -1;
    let bestDist = 0.09;
    for (let i = 0; i < beatTimes.length; i++) {
      const dist = Math.abs(beatTimes[i] - dt);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
    if (bestIdx !== -1) {
      downbeatFlags[bestIdx] = true;
    }
  }

  // Infer meter (3/4 vs 4/4) from gaps between flagged downbeats
  const barBeatCounts: number[] = [];
  let lastDownIdx = -1;
  for (let i = 0; i < downbeatFlags.length; i++) {
    if (downbeatFlags[i]) {
      if (lastDownIdx !== -1) {
        const diff = i - lastDownIdx;
        if (diff >= 2 && diff <= 6) barBeatCounts.push(diff);
      }
      lastDownIdx = i;
    }
  }
  const count3 = barBeatCounts.filter((c) => c === 3).length;
  const count4 = barBeatCounts.filter((c) => c === 4).length;
  const beatsPerBar = count3 > count4 && count3 >= 2 ? 3 : 4;
  const timeSignature = `${beatsPerBar}/4`;

  // Ensure sensible downbeat progression even if individual downbeat peaks were missed
  const firstDownIdx = downbeatFlags.findIndex(Boolean);
  const startOffset = firstDownIdx >= 0 ? firstDownIdx % beatsPerBar : 0;

  let barNumber = 0;
  let beatInBar = 0;
  const events: BeatEvent[] = beatTimes.map((time, idx) => {
    const flagged = downbeatFlags[idx];
    const hasAnyDown = firstDownIdx !== -1;
    const isDown = hasAnyDown
      ? flagged || (beatInBar >= beatsPerBar)
      : idx % beatsPerBar === startOffset;

    if (idx === 0 || isDown) {
      barNumber = Math.max(1, barNumber + 1);
      beatInBar = 1;
    } else {
      beatInBar++;
    }

    return {
      time: Number(time.toFixed(3)),
      isDownbeat: beatInBar === 1,
      beatInBar,
      barNumber,
    };
  });

  return { beats: events, bpm, timeSignature };
}

// ---------------------------------------------------------------------------
// 2. Pure-JS Spectral-Flux Beat Tracker (Zero-Download DSP Mode)
// ---------------------------------------------------------------------------

export function detectBeatsDsp(
  mono22050: Float32Array,
): { beats: BeatEvent[]; bpm: number; timeSignature: string } {
  const fftSize = 1024;
  const hop = 441; // 50 fps
  const fps = ANALYSIS_SAMPLE_RATE / hop;
  const numBins = 513;
  const len = mono22050.length;

  if (len < fftSize) {
    return { beats: [], bpm: 120, timeSignature: '4/4' };
  }

  const numFrames = Math.max(2, Math.floor((len - fftSize) / hop) + 1);
  const window = createPeriodicHannWindow(fftSize);
  const frameReal = new Float64Array(fftSize);
  const frameImag = new Float64Array(fftSize);
  const prevMag = new Float64Array(numBins);
  const flux = new Float64Array(numFrames);
  const lowFlux = new Float64Array(numFrames);

  let sumFlux = 0;
  for (let t = 0; t < numFrames; t++) {
    const start = t * hop;
    for (let i = 0; i < fftSize; i++) {
      frameReal[i] = mono22050[start + i] * window[i];
      frameImag[i] = 0;
    }
    fftInPlace(frameReal, frameImag, false);

    let fTotal = 0;
    let fLow = 0;
    for (let k = 1; k < numBins; k++) {
      const mag = Math.log1p(10 * Math.hypot(frameReal[k], frameImag[k]));
      const diff = mag - prevMag[k];
      if (diff > 0) {
        fTotal += diff;
        if (k <= 14) fLow += diff; // ~< 300 Hz kick / bass onset energy
      }
      prevMag[k] = mag;
    }
    flux[t] = fTotal;
    lowFlux[t] = fLow;
    sumFlux += fTotal;
  }

  // Adaptive local mean subtraction + normalization
  const normFlux = new Float64Array(numFrames);
  const winHalf = 10;
  for (let t = 0; t < numFrames; t++) {
    let localSum = 0;
    let count = 0;
    for (let k = Math.max(0, t - winHalf); k <= Math.min(numFrames - 1, t + winHalf); k++) {
      localSum += flux[k];
      count++;
    }
    normFlux[t] = Math.max(0, flux[t] - (count > 0 ? localSum / count : sumFlux / numFrames));
  }

  // Estimate dominant tempo in [60, 190] BPM via weighted autocorrelation
  const minLag = Math.round((fps * 60) / 190);
  const maxLag = Math.min(Math.floor(numFrames / 3), Math.round((fps * 60) / 60));

  const acf = (lag: number): number => {
    if (lag <= 0 || lag >= numFrames) return 0;
    let sum = 0;
    for (let i = 0; i < numFrames - lag; i++) {
      sum += normFlux[i] * normFlux[i + lag];
    }
    return sum / (numFrames - lag);
  };

  let bestLag = Math.round((fps * 60) / 120);
  let bestScore = -1;

  for (let lag = minLag; lag <= maxLag; lag++) {
    const candidateBpm = (fps * 60) / lag;
    const tempoPrior = Math.exp(-0.5 * Math.pow(Math.log2(candidateBpm / 116) / 0.6, 2));
    const score =
      (acf(lag) + 0.45 * acf(lag * 2) + 0.3 * acf(Math.round(lag / 2))) * tempoPrior;
    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }

  const bpm = clamp(Math.round((fps * 60) / Math.max(1, bestLag)), 55, 195);
  const periodFrames = Math.max(8, (fps * 60) / bpm);

  // Ellis-style dynamic programming beat tracking
  const cumScore = new Float64Array(numFrames);
  const backPtr = new Int32Array(numFrames).fill(-1);
  const minStep = Math.max(4, Math.floor(0.5 * periodFrames));
  const maxStep = Math.min(numFrames - 1, Math.ceil(1.6 * periodFrames));
  const penaltyWeight = Math.max(0.2, (sumFlux / Math.max(1, numFrames)) * 2.5);

  let bestEndFrame = 0;
  let bestEndScore = -Infinity;

  for (let t = 0; t < numFrames; t++) {
    let bestPrev = -1;
    let bestPrevVal = 0;

    for (let step = minStep; step <= maxStep; step++) {
      const prev = t - step;
      if (prev < 0) break;
      const ratio = step / periodFrames;
      const pen = penaltyWeight * Math.log(ratio) * Math.log(ratio);
      const val = cumScore[prev] - pen;
      if (val > bestPrevVal) {
        bestPrevVal = val;
        bestPrev = prev;
      }
    }

    cumScore[t] = normFlux[t] + bestPrevVal;
    backPtr[t] = bestPrev;
    if (t >= numFrames - Math.round(2 * periodFrames) && cumScore[t] > bestEndScore) {
      bestEndScore = cumScore[t];
      bestEndFrame = t;
    }
  }

  const traced: number[] = [];
  let cursor = bestEndFrame;
  while (cursor >= 0) {
    traced.push(cursor);
    cursor = backPtr[cursor];
  }
  traced.reverse();

  if (traced.length < 2) {
    // Fallback uniform grid if silent or unpulsed ambient
    const events: BeatEvent[] = [];
    const totalSec = len / ANALYSIS_SAMPLE_RATE;
    const stepSec = 60 / bpm;
    for (let i = 0; i * stepSec < totalSec; i++) {
      events.push({
        time: Number((i * stepSec).toFixed(3)),
        isDownbeat: i % 4 === 0,
        beatInBar: (i % 4) + 1,
        barNumber: Math.floor(i / 4) + 1,
      });
    }
    return { beats: events, bpm, timeSignature: '4/4' };
  }

  // Estimate downbeat phase (0..3) using low-frequency onset energy
  const phaseEnergy = [0, 0, 0, 0];
  for (let i = 0; i < traced.length; i++) {
    const f = traced[i];
    phaseEnergy[i % 4] += lowFlux[f] + normFlux[f] * 0.4;
  }
  let bestPhase = 0;
  for (let p = 1; p < 4; p++) {
    if (phaseEnergy[p] > phaseEnergy[bestPhase]) bestPhase = p;
  }

  const events: BeatEvent[] = traced.map((frameIdx, i) => {
    const beatInBar = ((i - bestPhase + 4000) % 4) + 1;
    return {
      time: Number((frameIdx / fps).toFixed(3)),
      isDownbeat: beatInBar === 1,
      beatInBar,
      barNumber: 0, // normalized right below
    };
  });

  // Normalize sequential 1-based bar numbers cleanly
  let bar = 0;
  for (let i = 0; i < events.length; i++) {
    if (i === 0 || events[i].isDownbeat) bar++;
    events[i].barNumber = bar;
  }

  return { beats: events, bpm, timeSignature: '4/4' };
}

// ---------------------------------------------------------------------------
// 3. Fast 6-Octave Pyramid CQT (144 bins, C1..B6, 24 bins/oct, hop=2048)
// ---------------------------------------------------------------------------

interface CqtKernel24 {
  cos: Float32Array;
  sin: Float32Array;
  len: number;
  halfLen: number;
  normScale: number;
}

let cachedTopOctaveKernels: CqtKernel24[] | null = null;

function getTopOctaveCqtKernels(): CqtKernel24[] {
  if (cachedTopOctaveKernels) return cachedTopOctaveKernels;

  const binsPerOct = 24;
  const fMinTop = 32.70319566257483 * Math.pow(2, 5); // C6 = 1046.502 Hz
  const Q = 1 / (Math.pow(2, 1 / binsPerOct) - 1);
  const kernels: CqtKernel24[] = [];

  for (let b = 0; b < binsPerOct; b++) {
    const freq = fMinTop * Math.pow(2, b / binsPerOct);
    const nLen = Math.max(64, Math.round((ANALYSIS_SAMPLE_RATE * Q) / freq));
    const win = createPeriodicHannWindow(nLen);
    const cosArr = new Float32Array(nLen);
    const sinArr = new Float32Array(nLen);
    let winSum = 0;

    for (let i = 0; i < nLen; i++) {
      const w = win[i];
      winSum += w;
      const angle = (2 * Math.PI * freq * (i - nLen / 2)) / ANALYSIS_SAMPLE_RATE;
      cosArr[i] = w * Math.cos(angle);
      sinArr[i] = w * Math.sin(angle);
    }

    // Normalize relative to sqrt(N) to stay energy-balanced across octaves (librosa CQT convention)
    const inv = Math.sqrt(nLen) / Math.max(1e-6, winSum);
    for (let i = 0; i < nLen; i++) {
      cosArr[i] *= inv;
      sinArr[i] *= inv;
    }

    kernels.push({
      cos: cosArr,
      sin: sinArr,
      len: nLen,
      halfLen: nLen >> 1,
      normScale: inv,
    });
  }

  cachedTopOctaveKernels = kernels;
  return kernels;
}

function lowpassDecimate2x(src: Float32Array): Float32Array {
  const outLen = Math.max(1, src.length >> 1);
  const dst = new Float32Array(outLen);
  const maxIdx = src.length - 1;
  // 7-tap symmetric lowpass filter (~0.45 Nyquist cutoff) before 2x decimation
  for (let i = 0; i < outLen; i++) {
    const c = i << 1;
    const s = (k: number) => src[k < 0 ? 0 : k > maxIdx ? maxIdx : k];
    dst[i] =
      0.015 * (s(c - 3) + s(c + 3)) +
      0.065 * (s(c - 2) + s(c + 2)) +
      0.22 * (s(c - 1) + s(c + 1)) +
      0.4 * s(c);
  }
  return dst;
}

export interface LogCqtResult {
  /** Normalized `[numFrames, 144]` log10-like natural log amplitude `ln(|CQT| + 1e-6)`. */
  logCqt: Float32Array;
  /** `[numFrames, 12]` L2-normalized chromagram across octaves C2..B5. */
  chroma12: Float32Array;
  frameRms: Float32Array;
  numFrames: number;
  hopSec: number;
}

export function computeLogCqt144(mono22050: Float32Array): LogCqtResult {
  const hop = 2048;
  const numBins = 144;
  const len = mono22050.length;
  const hopSec = hop / ANALYSIS_SAMPLE_RATE;

  if (len === 0) {
    return {
      logCqt: new Float32Array(0),
      chroma12: new Float32Array(0),
      frameRms: new Float32Array(0),
      numFrames: 0,
      hopSec,
    };
  }

  const numFrames = Math.max(1, Math.floor(len / hop) + 1);
  const logCqt = new Float32Array(numFrames * numBins);
  const chroma12 = new Float32Array(numFrames * 12);
  const frameRms = new Float32Array(numFrames);

  // Build 6-level octave pyramid (level 0 = 22050 Hz -> C6..B6; level 5 = 689 Hz -> C1..B1)
  const levels: Float32Array[] = [mono22050];
  for (let l = 1; l < 6; l++) {
    levels.push(lowpassDecimate2x(levels[l - 1]));
  }

  const kernels = getTopOctaveCqtKernels();

  // Compute frame RMS at full rate
  for (let t = 0; t < numFrames; t++) {
    const start = Math.max(0, t * hop - (hop >> 1));
    const end = Math.min(len, start + hop);
    let sq = 0;
    for (let i = start; i < end; i++) {
      const v = mono22050[i];
      sq += v * v;
    }
    frameRms[t] = end > start ? Math.sqrt(sq / (end - start)) : 0;
  }

  // Evaluate 24 kernels per octave level
  for (let level = 0; level < 6; level++) {
    const octSignal = levels[level];
    const octLen = octSignal.length;
    const octHop = hop >> level; // 2048, 1024, 512, 256, 128, 64
    const binBase = (5 - level) * 24;
    const octEnergyBoost = Math.pow(Math.SQRT2, level);

    for (let b = 0; b < 24; b++) {
      const kernel = kernels[b];
      const kCos = kernel.cos;
      const kSin = kernel.sin;
      const kLen = kernel.len;
      const kHalf = kernel.halfLen;
      const absBin = binBase + b;
      const pitchA = (b >> 1) % 12;
      const pitchB = (pitchA + 1) % 12;
      const isQuarterToneMid = (b & 1) === 1;

      for (let t = 0; t < numFrames; t++) {
        const start = t * octHop - kHalf;
        let re = 0;
        let im = 0;

        if (start >= 0 && start + kLen <= octLen) {
          for (let i = 0; i < kLen; i++) {
            const x = octSignal[start + i];
            re += x * kCos[i];
            im += x * kSin[i];
          }
        } else {
          for (let i = 0; i < kLen; i++) {
            const si = start + i;
            if (si >= 0 && si < octLen) {
              const x = octSignal[si];
              re += x * kCos[i];
              im += x * kSin[i];
            }
          }
        }

        const mag = Math.hypot(re, im) * octEnergyBoost;
        logCqt[t * numBins + absBin] = Math.log(mag + 1e-6);

        // Weight harmonic middle octaves (C2..B5 -> absBin 24..119) symmetrically into 12-bin chroma
        if (absBin >= 24 && absBin < 120) {
          const pwr = mag * mag;
          if (isQuarterToneMid) {
            chroma12[t * 12 + pitchA] += 0.5 * pwr;
            chroma12[t * 12 + pitchB] += 0.5 * pwr;
          } else {
            chroma12[t * 12 + pitchA] += pwr;
          }
        }
      }
    }
  }

  // Convert power chroma to amplitude & L2 normalize each frame
  for (let t = 0; t < numFrames; t++) {
    const off = t * 12;
    let norm = 0;
    for (let p = 0; p < 12; p++) {
      const val = Math.sqrt(chroma12[off + p]);
      chroma12[off + p] = val;
      norm += val * val;
    }
    const denom = Math.sqrt(norm);
    if (denom > 1e-7) {
      for (let p = 0; p < 12; p++) chroma12[off + p] /= denom;
    }
  }

  return { logCqt, chroma12, frameRms, numFrames, hopSec };
}

// ---------------------------------------------------------------------------
// 4. DSP Chord Recognition (Weighted Chroma Templates + Viterbi Smoothing)
// ---------------------------------------------------------------------------

export interface FrameChordPrediction {
  extended: string;
  simple: string;
  confidence: number;
}

interface ChordTemplate {
  extended: string;
  simple: string;
  weights: Float32Array; // 12-dim L2-normalized vector
}

const DSP_TEMPLATES_SPEC: Array<{
  suffix: string;
  simpleSuffix: string;
  intervals: Array<[number, number]>;
}> = [
  { suffix: '', simpleSuffix: '', intervals: [[0, 1.0], [4, 0.85], [7, 0.8]] },
  { suffix: 'm', simpleSuffix: 'm', intervals: [[0, 1.0], [3, 0.85], [7, 0.8]] },
  { suffix: '7', simpleSuffix: '', intervals: [[0, 1.0], [4, 0.82], [7, 0.72], [10, 0.68]] },
  { suffix: 'maj7', simpleSuffix: '', intervals: [[0, 1.0], [4, 0.82], [7, 0.72], [11, 0.65]] },
  { suffix: 'm7', simpleSuffix: 'm', intervals: [[0, 1.0], [3, 0.82], [7, 0.72], [10, 0.65]] },
  { suffix: 'sus4', simpleSuffix: '', intervals: [[0, 1.0], [5, 0.82], [7, 0.8]] },
  { suffix: 'dim', simpleSuffix: 'dim', intervals: [[0, 1.0], [3, 0.85], [6, 0.82]] },
];

let cachedChordTemplates: ChordTemplate[] | null = null;

function getChordTemplates(): ChordTemplate[] {
  if (cachedChordTemplates) return cachedChordTemplates;
  const templates: ChordTemplate[] = [];

  for (let r = 0; r < 12; r++) {
    const root = BTC_ROOTS[r];
    for (const spec of DSP_TEMPLATES_SPEC) {
      const w = new Float32Array(12);
      for (const [interval, amp] of spec.intervals) {
        w[(r + interval) % 12] = amp;
      }
      let norm = 0;
      for (let i = 0; i < 12; i++) norm += w[i] * w[i];
      const inv = 1 / Math.sqrt(norm);
      for (let i = 0; i < 12; i++) w[i] *= inv;
      templates.push({
        extended: `${root}${spec.suffix}`,
        simple: `${root}${spec.simpleSuffix}`,
        weights: w,
      });
    }
  }

  cachedChordTemplates = templates;
  return templates;
}

export function recognizeChordsDsp(
  chroma12: Float32Array,
  frameRms: Float32Array,
  numFrames: number,
): FrameChordPrediction[] {
  if (numFrames === 0) return [];

  const templates = getChordTemplates();
  const numTemplates = templates.length; // 84
  const noChordIdx = numTemplates; // 84
  const numStates = numTemplates + 1;

  // Frame silence threshold relative to track max RMS
  let maxRms = 0;
  for (let t = 0; t < numFrames; t++) {
    if (frameRms[t] > maxRms) maxRms = frameRms[t];
  }
  const silenceRms = maxRms * 0.03;

  // Viterbi log-likelihood smoothing across 85 states
  const stayReward = 0.35;
  const prevScores = new Float64Array(numStates);
  const currScores = new Float64Array(numStates);
  const backPtr = new Int16Array(numFrames * numStates);
  const rawBestSim = new Float32Array(numFrames);

  for (let t = 0; t < numFrames; t++) {
    const isSilent = frameRms[t] <= silenceRms;
    const chOff = t * 12;

    // Best global state from t-1 for transition penalty
    let prevGlobalMax = -Infinity;
    let prevGlobalArg = 0;
    if (t > 0) {
      for (let s = 0; s < numStates; s++) {
        if (prevScores[s] > prevGlobalMax) {
          prevGlobalMax = prevScores[s];
          prevGlobalArg = s;
        }
      }
    } else {
      prevGlobalMax = 0;
    }

    let frameMaxSim = 0;
    for (let s = 0; s < numStates; s++) {
      let emission = 0;
      if (s === noChordIdx) {
        emission = isSilent ? 0.9 : 0.25;
      } else if (isSilent) {
        emission = 0.0;
      } else {
        const w = templates[s].weights;
        for (let p = 0; p < 12; p++) {
          emission += chroma12[chOff + p] * w[p];
        }
        if (emission > frameMaxSim) frameMaxSim = emission;
      }

      if (t === 0) {
        currScores[s] = emission;
        backPtr[s] = -1;
      } else {
        const stayScore = prevScores[s] + stayReward;
        const switchScore = prevGlobalMax;
        if (stayScore >= switchScore) {
          currScores[s] = stayScore + emission;
          backPtr[t * numStates + s] = s;
        } else {
          currScores[s] = switchScore + emission;
          backPtr[t * numStates + s] = prevGlobalArg;
        }
      }
    }

    rawBestSim[t] = frameMaxSim;
    prevScores.set(currScores);
  }

  let bestState = 0;
  for (let s = 1; s < numStates; s++) {
    if (prevScores[s] > prevScores[bestState]) bestState = s;
  }

  const states = new Int16Array(numFrames);
  let cur = bestState;
  for (let t = numFrames - 1; t >= 0; t--) {
    states[t] = cur;
    cur = backPtr[t * numStates + cur];
    if (cur < 0) cur = bestState;
  }

  const results: FrameChordPrediction[] = new Array(numFrames);
  for (let t = 0; t < numFrames; t++) {
    const s = states[t];
    if (s === noChordIdx) {
      results[t] = { extended: 'N', simple: 'N', confidence: 0.8 };
    } else {
      const tpl = templates[s];
      results[t] = {
        extended: tpl.extended,
        simple: tpl.simple,
        confidence: clamp(rawBestSim[t], 0.2, 0.99),
      };
    }
  }
  return results;
}

// ---------------------------------------------------------------------------
// 5. Krumhansl-Schmuckler Key & Mode Estimator
// ---------------------------------------------------------------------------

const KRUMHANSL_MAJOR = [
  6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88,
];
const KRUMHANSL_MINOR = [
  6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17,
];

function pearsonCorrelation(a: Float64Array, b: number[], shift: number): number {
  let meanA = 0;
  let meanB = 0;
  for (let i = 0; i < 12; i++) {
    meanA += a[i];
    meanB += b[i];
  }
  meanA /= 12;
  meanB /= 12;

  let num = 0;
  let denA = 0;
  let denB = 0;
  for (let i = 0; i < 12; i++) {
    const da = a[(i + shift) % 12] - meanA;
    const db = b[i] - meanB;
    num += da * db;
    denA += da * da;
    denB += db * db;
  }
  const denom = Math.sqrt(denA * denB);
  return denom > 1e-9 ? num / denom : 0;
}

export function estimateKeyAndMode(
  chroma12: Float32Array,
  numFrames: number,
): { key: string; keyMode: 'Major' | 'Minor'; confidence: number } {
  if (numFrames === 0) {
    return { key: 'C', keyMode: 'Major', confidence: 0 };
  }

  const avg = new Float64Array(12);
  for (let t = 0; t < numFrames; t++) {
    const off = t * 12;
    for (let p = 0; p < 12; p++) avg[p] += chroma12[off + p];
  }

  let bestKey = 'C';
  let bestMode: 'Major' | 'Minor' = 'Major';
  let bestCorr = -Infinity;

  for (let r = 0; r < 12; r++) {
    const corrMaj = pearsonCorrelation(avg, KRUMHANSL_MAJOR, r);
    if (corrMaj > bestCorr) {
      bestCorr = corrMaj;
      bestKey = BTC_ROOTS[r];
      bestMode = 'Major';
    }
    const corrMin = pearsonCorrelation(avg, KRUMHANSL_MINOR, r);
    if (corrMin > bestCorr) {
      bestCorr = corrMin;
      bestKey = BTC_ROOTS[r];
      bestMode = 'Minor';
    }
  }

  return {
    key: bestKey,
    keyMode: bestMode,
    confidence: Number(clamp((bestCorr + 1) / 2, 0, 1).toFixed(2)),
  };
}

// ---------------------------------------------------------------------------
// 6. Beat-Synchronous Pooling & Hybrid AI + DSP Cross-Check Merging
// ---------------------------------------------------------------------------

function summarizeIntervalFrames(
  frames: FrameChordPrediction[] | undefined,
  startFrame: number,
  endFrame: number,
): ChordCandidate | undefined {
  if (!frames || frames.length === 0) return undefined;
  const lo = Math.max(0, Math.min(frames.length - 1, startFrame));
  const hi = Math.max(lo + 1, Math.min(frames.length, endFrame));

  const weights = new Map<string, { weight: number; confSum: number; count: number; simple: string }>();
  for (let i = lo; i < hi; i++) {
    const f = frames[i];
    const w = Math.max(0.1, f.confidence);
    const prev = weights.get(f.extended);
    if (prev) {
      prev.weight += w;
      prev.confSum += f.confidence;
      prev.count += 1;
    } else {
      weights.set(f.extended, {
        weight: w,
        confSum: f.confidence,
        count: 1,
        simple: f.simple,
      });
    }
  }

  let bestLabel = 'N';
  let bestSimple = 'N';
  let bestWeight = -1;
  let totalWeight = 0;

  for (const [label, stats] of weights.entries()) {
    totalWeight += stats.weight;
    if (stats.weight > bestWeight) {
      bestWeight = stats.weight;
      bestLabel = label;
      bestSimple = stats.simple;
    }
  }

  const bestStats = weights.get(bestLabel);
  const dominance = totalWeight > 0 ? bestWeight / totalWeight : 0;
  const avgConf = bestStats ? bestStats.confSum / bestStats.count : 0.5;
  return {
    label: bestLabel,
    simpleLabel: bestSimple || simplifyChordLabel(bestLabel),
    confidence: Number(clamp(avgConf * (0.5 + 0.5 * dominance), 0.1, 0.99).toFixed(2)),
  };
}

interface RawInterval {
  start: number;
  end: number;
  barNumber: number;
  beatInBar: number;
}

function buildGridIntervals(
  duration: number,
  beats: BeatEvent[],
  snapMode: BeatSnapMode,
): RawInterval[] {
  const intervals: RawInterval[] = [];
  if (duration <= 0) return intervals;

  if (snapMode === 'free' || beats.length < 2) {
    const step = 0.5;
    for (let t = 0, idx = 0; t < duration - 0.02; t += step, idx++) {
      intervals.push({
        start: Number(t.toFixed(3)),
        end: Number(Math.min(duration, t + step).toFixed(3)),
        barNumber: Math.floor(idx / 4) + 1,
        beatInBar: (idx % 4) + 1,
      });
    }
    return intervals;
  }

  if (beats[0].time > 0.15) {
    intervals.push({
      start: 0,
      end: beats[0].time,
      barNumber: 1,
      beatInBar: 1,
    });
  }

  for (let i = 0; i < beats.length; i++) {
    const cur = beats[i];
    const nextTime = i + 1 < beats.length ? beats[i + 1].time : duration;
    if (nextTime <= cur.time + 0.03) continue;

    if (snapMode === 'half-beat' && nextTime - cur.time > 0.22) {
      const mid = Number(((cur.time + nextTime) * 0.5).toFixed(3));
      intervals.push({
        start: cur.time,
        end: mid,
        barNumber: cur.barNumber,
        beatInBar: cur.beatInBar,
      });
      intervals.push({
        start: mid,
        end: nextTime,
        barNumber: cur.barNumber,
        beatInBar: cur.beatInBar,
      });
    } else {
      intervals.push({
        start: cur.time,
        end: nextTime,
        barNumber: cur.barNumber,
        beatInBar: cur.beatInBar,
      });
    }
  }

  return intervals;
}

export function buildChordSegments(params: {
  duration: number;
  hopSec: number;
  beats: BeatEvent[];
  snapMode: BeatSnapMode;
  aiFrames?: FrameChordPrediction[];
  dspFrames?: FrameChordPrediction[];
}): { chords: ChordSegment[]; agreementPct: number } {
  const { duration, hopSec, beats, snapMode, aiFrames, dspFrames } = params;
  const intervals = buildGridIntervals(duration, beats, snapMode);
  const rawSegments: ChordSegment[] = [];

  for (let i = 0; i < intervals.length; i++) {
    const iv = intervals[i];
    const fStart = Math.floor(iv.start / hopSec);
    const fEnd = Math.ceil(iv.end / hopSec);

    const aiCand = summarizeIntervalFrames(aiFrames, fStart, fEnd);
    const dspCand = summarizeIntervalFrames(dspFrames, fStart, fEnd);

    const primary = aiCand ?? dspCand;
    if (!primary) continue;

    const agree =
      aiCand && dspCand
        ? chordsMatchForCrossCheck(aiCand.label, dspCand.label)
        : true;

    rawSegments.push({
      id: `ch-${i}`,
      start: iv.start,
      end: iv.end,
      barNumber: iv.barNumber,
      beatInBar: iv.beatInBar,
      label: primary.label,
      simpleLabel: primary.simpleLabel,
      aiCandidate: aiCand,
      dspCandidate: dspCand,
      agree,
      confidence: primary.confidence,
    });
  }

  // Merge consecutive beats carrying the exact same primary chord & agreement status
  const merged: ChordSegment[] = [];
  for (const seg of rawSegments) {
    const prev = merged[merged.length - 1];
    if (prev && prev.label === seg.label && prev.agree === seg.agree) {
      prev.end = seg.end;
      prev.confidence = Number(((prev.confidence + seg.confidence) * 0.5).toFixed(2));
    } else {
      merged.push({ ...seg, id: `ch-${merged.length}` });
    }
  }

  return {
    chords: merged,
    agreementPct: computeAgreementPct(merged),
  };
}
