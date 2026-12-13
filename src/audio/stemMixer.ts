import {
  STEM_DISPLAY_ORDER,
  type StemId,
  type StoredProjectStems,
} from '../types/stems';

const INT16_TO_FLOAT = 1 / 32768;

export function stemRangeCovers(
  stems: Pick<StoredProjectStems, 'scope' | 'rangeStart' | 'rangeEnd'>,
  rangeStart: number,
  rangeEnd: number,
): boolean {
  return stems.scope === 'full' ||
    (rangeStart >= stems.rangeStart && rangeEnd <= stems.rangeEnd);
}

export interface GuitarSubStemMixOverride {
  subA: [Int16Array, Int16Array];
  subB: [Int16Array, Int16Array];
  gainA: number;
  gainB: number;
}

/**
 * Produces a stereo `[left, right]` mix buffer ready for `SignalsmithStretch.addBuffers()`.
 *
 * - For `full` scope: sums the 6 stems (or split guitar sub-tracks when overridden) with `gains` over the entire song.
 * - For `loop` scope: keeps original mix outside `[rangeStart, rangeEnd]` and replaces
 *   the separated region with the stem sum, applying a 20ms boundary crossfade to avoid clicks.
 */
export function mixStemsIntoBaseBuffer(
  originalChannels: readonly [Float32Array, Float32Array],
  storedStems: StoredProjectStems,
  gains: Record<StemId, number>,
  engineSampleRate: number,
  guitarSubOverride?: GuitarSubStemMixOverride | null,
): [Float32Array, Float32Array] {
  const [origL, origR] = originalChannels;
  const totalLen = origL.length;
  const outL = new Float32Array(origL);
  const outR = new Float32Array(origR);

  if (totalLen === 0 || storedStems.lengthSamples === 0) {
    return [outL, outR];
  }

  const startIdx = Math.max(
    0,
    Math.min(totalLen, Math.round(storedStems.rangeStart * engineSampleRate)),
  );
  const expectedEngineSpan =
    storedStems.sampleRate === engineSampleRate
      ? storedStems.lengthSamples
      : Math.max(
          1,
          Math.round(
            storedStems.lengthSamples * (engineSampleRate / storedStems.sampleRate),
          ),
        );
  const endIdx =
    storedStems.scope === 'full'
      ? Math.min(totalLen, startIdx + expectedEngineSpan)
      : Math.min(
          totalLen,
          Math.min(
            Math.round(storedStems.rangeEnd * engineSampleRate),
            startIdx + expectedEngineSpan,
          ),
        );

  const span = Math.max(0, endIdx - startIdx);
  if (span === 0) {
    return [outL, outR];
  }

  const fadeSamples =
    storedStems.scope === 'loop'
      ? Math.min(Math.floor(0.02 * engineSampleRate), Math.floor(span / 4))
      : 0;

  const activeStems: Array<{ gain: number; left: Int16Array; right: Int16Array }> = [];
  for (const id of STEM_DISPLAY_ORDER) {
    if (id === 'guitar' && guitarSubOverride) {
      if (guitarSubOverride.gainA > 1e-4) {
        activeStems.push({
          gain: guitarSubOverride.gainA * INT16_TO_FLOAT,
          left: guitarSubOverride.subA[0],
          right: guitarSubOverride.subA[1],
        });
      }
      if (guitarSubOverride.gainB > 1e-4) {
        activeStems.push({
          gain: guitarSubOverride.gainB * INT16_TO_FLOAT,
          left: guitarSubOverride.subB[0],
          right: guitarSubOverride.subB[1],
        });
      }
      continue;
    }
    if (gains[id] > 1e-4) {
      activeStems.push({
        gain: gains[id] * INT16_TO_FLOAT,
        left: storedStems.stems[id][0],
        right: storedStems.stems[id][1],
      });
    }
  }

  const sameRate = storedStems.sampleRate === engineSampleRate;
  const rateRatio = storedStems.sampleRate / engineSampleRate;
  const maxStemIdx = storedStems.lengthSamples - 1;

  for (let rel = 0; rel < span; rel++) {
    const outIdx = startIdx + rel;
    let sumL = 0;
    let sumR = 0;

    if (sameRate) {
      const sIdx = rel <= maxStemIdx ? rel : maxStemIdx;
      for (let s = 0; s < activeStems.length; s++) {
        const stem = activeStems[s];
        sumL += stem.left[sIdx] * stem.gain;
        sumR += stem.right[sIdx] * stem.gain;
      }
    } else {
      const pos = rel * rateRatio;
      const idx0 = Math.min(maxStemIdx, Math.floor(pos));
      const idx1 = Math.min(maxStemIdx, idx0 + 1);
      const frac = pos - idx0;
      for (let s = 0; s < activeStems.length; s++) {
        const stem = activeStems[s];
        const l = stem.left[idx0] + (stem.left[idx1] - stem.left[idx0]) * frac;
        const r = stem.right[idx0] + (stem.right[idx1] - stem.right[idx0]) * frac;
        sumL += l * stem.gain;
        sumR += r * stem.gain;
      }
    }

    if (fadeSamples > 0 && rel < fadeSamples) {
      const wet = rel / fadeSamples;
      const dry = 1 - wet;
      outL[outIdx] = origL[outIdx] * dry + sumL * wet;
      outR[outIdx] = origR[outIdx] * dry + sumR * wet;
    } else if (fadeSamples > 0 && rel >= span - fadeSamples) {
      const wet = (span - 1 - rel) / fadeSamples;
      const dry = 1 - wet;
      outL[outIdx] = origL[outIdx] * dry + sumL * wet;
      outR[outIdx] = origR[outIdx] * dry + sumR * wet;
    } else {
      outL[outIdx] = sumL;
      outR[outIdx] = sumR;
    }
  }

  return [outL, outR];
}
