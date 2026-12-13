import { clamp } from '../utils/time';

export const DEFAULT_BAR_COUNT = 4096;

/**
 * Pure peak/RMS downsampler across one or more PCM Float32 channels.
 * Normalizes output into [0.06, 1.0] for clean waveform rendering.
 */
export function downsampleChannelData(
  channels: Float32Array[],
  barCount = DEFAULT_BAR_COUNT,
): number[] {
  if (channels.length === 0 || channels[0].length === 0 || barCount <= 0) {
    return [];
  }

  const sampleLength = channels[0].length;
  const count = Math.min(barCount, sampleLength);
  const samplesPerBar = sampleLength / count;
  const raw = new Float32Array(count);
  let maxVal = 0;

  for (let i = 0; i < count; i++) {
    const start = Math.floor(i * samplesPerBar);
    const end = Math.max(start + 1, Math.floor((i + 1) * samplesPerBar));
    const stride = Math.max(1, Math.floor((end - start) / 64));

    let sumSq = 0;
    let peak = 0;
    let n = 0;

    for (let s = start; s < end; s += stride) {
      let mixed = 0;
      for (let c = 0; c < channels.length; c++) {
        mixed += Math.abs(channels[c][s] ?? 0);
      }
      mixed /= channels.length;
      if (mixed > peak) peak = mixed;
      sumSq += mixed * mixed;
      n++;
    }

    const rms = n > 0 ? Math.sqrt(sumSq / n) : 0;
    const blended = rms * 0.65 + peak * 0.35;
    raw[i] = blended;
    if (blended > maxVal) maxVal = blended;
  }

  if (maxVal <= 1e-6) {
    return Array.from({ length: count }, () => 0.08);
  }

  const result: number[] = new Array(count);
  for (let i = 0; i < count; i++) {
    const normalized = raw[i] / maxVal;
    result[i] = Number(Math.max(0.06, Math.min(1, normalized)).toFixed(3));
  }
  return result;
}

export interface TimelineBar {
  index: number;
  time: number;
  amp: number;
}

/**
 * Computes timeline-anchored waveform buckets for the visible [viewStart, viewEnd] window.
 * Bucket stride uses a power-of-2 determined solely by zoom and canvas width so panning
 * horizontally never shifts bucket boundaries or causes bars to shimmer.
 */
export function computeTimelineBars(
  peaks: number[],
  duration: number,
  viewStart: number,
  viewEnd: number,
  canvasWidthPx: number,
  targetBarPitchPx = 4,
): { bars: TimelineBar[]; barWidthPx: number } {
  if (peaks.length === 0 || canvasWidthPx <= 0) {
    return { bars: [], barWidthPx: 2.5 };
  }

  const safeDur = Math.max(0.1, duration);
  const winDur = Math.max(0.05, viewEnd - viewStart);
  const fullSongTargetBars =
    (safeDur / winDur) * Math.max(1, canvasWidthPx / Math.max(1, targetBarPitchPx));

  const stride =
    peaks.length > fullSongTargetBars
      ? Math.pow(2, Math.max(0, Math.floor(Math.log2(peaks.length / fullSongTargetBars))))
      : 1;

  const totalBuckets = Math.ceil(peaks.length / stride);
  const kStart = Math.max(0, Math.floor(((viewStart / safeDur) * peaks.length) / stride) - 1);
  const kEnd = Math.min(
    totalBuckets - 1,
    Math.ceil(((viewEnd / safeDur) * peaks.length) / stride) + 1,
  );

  const bars: TimelineBar[] = [];
  for (let k = kStart; k <= kEnd; k++) {
    const startIdx = k * stride;
    const endIdx = Math.min(peaks.length, (k + 1) * stride);
    let maxAmp = 0;
    for (let i = startIdx; i < endIdx; i++) {
      if (peaks[i] > maxAmp) maxAmp = peaks[i];
    }
    const time = (((k + 0.5) * stride) / peaks.length) * safeDur;
    bars.push({ index: k, time, amp: maxAmp });
  }

  const bucketWidthPx = (((stride / peaks.length) * safeDur) / winDur) * canvasWidthPx;
  const barWidthPx = clamp(bucketWidthPx * 0.65, 1.5, Math.max(2.5, bucketWidthPx - 1));

  return { bars, barWidthPx };
}

export function generateFallbackPeaks(barCount = 480): number[] {
  const out: number[] = [];
  for (let i = 0; i < barCount; i++) {
    const wave = 0.35 + 0.18 * Math.sin(i * 0.14) + 0.1 * Math.cos(i * 0.33);
    out.push(Number(Math.max(0.12, Math.min(0.85, wave)).toFixed(3)));
  }
  return out;
}

export interface DecodedWaveformInfo {
  peaks: number[];
  duration: number;
  sampleRate: number;
  channels: number;
}

/**
 * Decode an audio/video Blob via Web Audio API to extract waveform peaks.
 * Returns null gracefully when a container codec isn't decodable by decodeAudioData.
 */
export async function extractWaveformPeaks(
  blob: Blob,
  barCount = DEFAULT_BAR_COUNT,
): Promise<DecodedWaveformInfo | null> {
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;

  const ctx = new AudioCtx();
  try {
    const arrayBuffer = await blob.arrayBuffer();
    const audioBuffer = await ctx.decodeAudioData(arrayBuffer);
    const channels: Float32Array[] = [];
    for (let c = 0; c < audioBuffer.numberOfChannels; c++) {
      channels.push(audioBuffer.getChannelData(c));
    }
    const peaks = downsampleChannelData(channels, barCount);
    return {
      peaks,
      duration: audioBuffer.duration,
      sampleRate: audioBuffer.sampleRate,
      channels: audioBuffer.numberOfChannels,
    };
  } catch {
    return null;
  } finally {
    await ctx.close().catch(() => {});
  }
}
