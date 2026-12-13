/**
 * Stereo STFT / iSTFT compatible with PyTorch `torch.stft` / `torch.istft`
 * (`center=True`, `pad_mode='reflect'`, periodic Hann window, `normalized=False`)
 * plus linear stereo resampler for matching BS-RoFormer-SW's 44,100 Hz input contract.
 */

interface TwiddleTable {
  cos: Float64Array;
  sin: Float64Array;
  bitRev: Uint32Array;
}

const twiddleCache = new Map<number, TwiddleTable>();
const hannCache = new Map<number, Float64Array>();

function getTwiddleTable(fftSize: number): TwiddleTable {
  const cached = twiddleCache.get(fftSize);
  if (cached) return cached;

  if ((fftSize & (fftSize - 1)) !== 0 || fftSize < 2) {
    throw new Error(`FFT size must be a power of 2 >= 2 (got ${fftSize})`);
  }

  const bits = Math.round(Math.log2(fftSize));
  const bitRev = new Uint32Array(fftSize);
  for (let i = 0; i < fftSize; i++) {
    let rev = 0;
    let x = i;
    for (let b = 0; b < bits; b++) {
      rev = (rev << 1) | (x & 1);
      x >>= 1;
    }
    bitRev[i] = rev;
  }

  const half = fftSize >> 1;
  const cos = new Float64Array(half);
  const sin = new Float64Array(half);
  for (let i = 0; i < half; i++) {
    const angle = (-2 * Math.PI * i) / fftSize;
    cos[i] = Math.cos(angle);
    sin[i] = Math.sin(angle);
  }

  const table = { cos, sin, bitRev };
  twiddleCache.set(fftSize, table);
  return table;
}

/** Matches PyTorch `torch.hann_window(winLength, periodic=True)`. */
export function createPeriodicHannWindow(winLength: number): Float64Array {
  const cached = hannCache.get(winLength);
  if (cached) return cached;

  const win = new Float64Array(winLength);
  for (let i = 0; i < winLength; i++) {
    win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / winLength));
  }
  hannCache.set(winLength, win);
  return win;
}

/** In-place Cooley-Tukey radix-2 FFT / iFFT. */
export function fftInPlace(
  real: Float64Array,
  imag: Float64Array,
  inverse = false,
): void {
  const n = real.length;
  const { cos, sin, bitRev } = getTwiddleTable(n);

  for (let i = 0; i < n; i++) {
    const j = bitRev[i];
    if (j > i) {
      const tmpR = real[i];
      const tmpI = imag[i];
      real[i] = real[j];
      imag[i] = imag[j];
      real[j] = tmpR;
      imag[j] = tmpI;
    }
  }

  const imagSign = inverse ? -1 : 1;

  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = n / size;
    for (let start = 0; start < n; start += size) {
      for (let k = 0; k < half; k++) {
        const twIdx = k * step;
        const wR = cos[twIdx];
        const wI = sin[twIdx] * imagSign;

        const evenIdx = start + k;
        const oddIdx = evenIdx + half;

        const oR = real[oddIdx];
        const oI = imag[oddIdx];
        const tR = wR * oR - wI * oI;
        const tI = wR * oI + wI * oR;

        const eR = real[evenIdx];
        const eI = imag[evenIdx];
        real[evenIdx] = eR + tR;
        imag[evenIdx] = eI + tI;
        real[oddIdx] = eR - tR;
        imag[oddIdx] = eI - tI;
      }
    }
  }

  if (inverse) {
    const invN = 1 / n;
    for (let i = 0; i < n; i++) {
      real[i] *= invN;
      imag[i] *= invN;
    }
  }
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

export interface StereoStftResult {
  specReal: Float32Array;
  specImag: Float32Array;
  numBins: number;
  numFrames: number;
}

/**
 * Computes stereo STFT formatted as flattened `[1, 2, numBins, numFrames]`
 * Float32Arrays matching BS-RoFormer-SW (`n_fft=2048, hop_length=512, center=True`).
 */
export function computeStereoStft(
  left: Float32Array,
  right: Float32Array,
  fftSize = 2048,
  hopLength = 512,
): StereoStftResult {
  const length = left.length;
  const pad = fftSize >> 1;
  const paddedLen = length + 2 * pad;
  const numFrames = Math.floor((paddedLen - fftSize) / hopLength) + 1;
  const numBins = (fftSize >> 1) + 1;
  const planeSize = numBins * numFrames;

  const specReal = new Float32Array(2 * planeSize);
  const specImag = new Float32Array(2 * planeSize);

  const window = createPeriodicHannWindow(fftSize);
  const padded = new Float64Array(paddedLen);
  const frameReal = new Float64Array(fftSize);
  const frameImag = new Float64Array(fftSize);

  const channels = [left, right];
  for (let c = 0; c < 2; c++) {
    const src = channels[c];
    for (let i = 0; i < pad; i++) {
      padded[i] = src[reflectIndex(i - pad, length)];
    }
    for (let i = 0; i < length; i++) {
      padded[pad + i] = src[i];
    }
    for (let i = 0; i < pad; i++) {
      padded[pad + length + i] = src[reflectIndex(length + i, length)];
    }

    const chOffset = c * planeSize;
    for (let t = 0; t < numFrames; t++) {
      const start = t * hopLength;
      for (let i = 0; i < fftSize; i++) {
        frameReal[i] = padded[start + i] * window[i];
        frameImag[i] = 0;
      }

      fftInPlace(frameReal, frameImag, false);

      for (let b = 0; b < numBins; b++) {
        const outIdx = chOffset + b * numFrames + t;
        specReal[outIdx] = frameReal[b];
        specImag[outIdx] = frameImag[b];
      }
    }
  }

  return { specReal, specImag, numBins, numFrames };
}

/**
 * Reconstructs one stereo stem `[left, right]` of `outputLength` samples from a
 * stem slice starting at `stemOffset` inside flattened `[2, numBins, numFrames]`.
 */
export function computeStereoIstft(
  specReal: Float32Array,
  specImag: Float32Array,
  stemOffset: number,
  numFrames: number,
  outputLength: number,
  fftSize = 2048,
  hopLength = 512,
): [Float32Array, Float32Array] {
  const numBins = (fftSize >> 1) + 1;
  const planeSize = numBins * numFrames;
  const halfBins = fftSize >> 1;
  const pad = fftSize >> 1;
  const paddedLen = (numFrames - 1) * hopLength + fftSize;

  const window = createPeriodicHannWindow(fftSize);
  const frameReal = new Float64Array(fftSize);
  const frameImag = new Float64Array(fftSize);
  const paddedOut = new Float64Array(paddedLen);
  const windowSum = new Float64Array(paddedLen);

  const outLeft = new Float32Array(outputLength);
  const outRight = new Float32Array(outputLength);
  const outputs = [outLeft, outRight];

  for (let c = 0; c < 2; c++) {
    paddedOut.fill(0);
    windowSum.fill(0);
    const chOffset = stemOffset + c * planeSize;

    for (let t = 0; t < numFrames; t++) {
      // DC & Nyquist
      const dcIdx = chOffset + t;
      frameReal[0] = specReal[dcIdx];
      frameImag[0] = specImag[dcIdx];

      const nyqIdx = chOffset + halfBins * numFrames + t;
      frameReal[halfBins] = specReal[nyqIdx];
      frameImag[halfBins] = specImag[nyqIdx];

      // Conjugate symmetric bins
      for (let b = 1; b < halfBins; b++) {
        const inIdx = chOffset + b * numFrames + t;
        const r = specReal[inIdx];
        const im = specImag[inIdx];
        frameReal[b] = r;
        frameImag[b] = im;
        frameReal[fftSize - b] = r;
        frameImag[fftSize - b] = -im;
      }

      fftInPlace(frameReal, frameImag, true);

      const start = t * hopLength;
      for (let i = 0; i < fftSize; i++) {
        const w = window[i];
        paddedOut[start + i] += frameReal[i] * w;
        windowSum[start + i] += w * w;
      }
    }

    const dst = outputs[c];
    for (let i = 0; i < outputLength; i++) {
      const pIdx = pad + i;
      const denom = pIdx < paddedLen ? windowSum[pIdx] : 0;
      dst[i] = denom > 1e-11 ? paddedOut[pIdx] / denom : 0;
    }
  }

  return [outLeft, outRight];
}

/** Linear-interpolated stereo resampler (fast and zero external dependencies in worker). */
export function resampleStereoLinear(
  left: Float32Array,
  right: Float32Array,
  srcRate: number,
  dstRate: number,
): [Float32Array, Float32Array] {
  if (srcRate === dstRate || srcRate <= 0 || dstRate <= 0 || left.length === 0) {
    return [left, right];
  }

  const ratio = srcRate / dstRate;
  const outLength = Math.max(1, Math.round(left.length / ratio));
  const outL = new Float32Array(outLength);
  const outR = new Float32Array(outLength);
  const maxSrcIdx = left.length - 1;

  for (let i = 0; i < outLength; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    if (idx >= maxSrcIdx) {
      outL[i] = left[maxSrcIdx];
      outR[i] = right[maxSrcIdx];
    } else {
      outL[i] = left[idx] + (left[idx + 1] - left[idx]) * frac;
      outR[i] = right[idx] + (right[idx + 1] - right[idx]) * frac;
    }
  }

  return [outL, outR];
}
