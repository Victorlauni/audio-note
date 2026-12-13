import { describe, expect, it } from 'vitest';
import {
  analyzeGuitarStereoPan,
  splitGuitarStereo,
} from '../audio/guitarSplitDsp';
import { mixStemsIntoBaseBuffer } from '../audio/stemMixer';
import {
  computeStereoIstft,
  computeStereoStft,
  resampleStereoLinear,
} from '../audio/stft';
import {
  encodeStereoWav16,
  float32ChannelToInt16,
  int16ChannelToFloat32,
} from '../audio/wavExport';
import {
  STEM_DISPLAY_ORDER,
  STEM_MIX_PRESETS,
  createDefaultGuitarSplitState,
  createDefaultStemMixerState,
  createMixPresetState,
  getEffectiveGuitarSubGains,
  getEffectiveStemGains,
  isUnityStemMix,
  type GuitarSplitParams,
  type StemId,
  type StoredProjectStems,
} from '../types/stems';

describe('stereo STFT / iSTFT', () => {
  it('reconstructs stereo signal accurately and produces 345 frames for 4s 44.1kHz chunks', () => {
    const length = 176400; // exact BS-RoFormer-SW chunk size (4s @ 44.1kHz)
    const left = new Float32Array(length);
    const right = new Float32Array(length);

    for (let i = 0; i < length; i++) {
      left[i] = Math.sin((2 * Math.PI * 440 * i) / 44100) * 0.6;
      right[i] = Math.cos((2 * Math.PI * 660 * i) / 44100) * 0.4;
    }

    const { specReal, specImag, numBins, numFrames } = computeStereoStft(left, right);
    expect(numBins).toBe(1025);
    expect(numFrames).toBe(345);
    expect(specReal.length).toBe(2 * 1025 * 345);

    const [recL, recR] = computeStereoIstft(specReal, specImag, 0, numFrames, length);
    expect(recL.length).toBe(length);
    expect(recR.length).toBe(length);

    let maxErr = 0;
    for (let i = 0; i < length; i++) {
      maxErr = Math.max(maxErr, Math.abs(left[i] - recL[i]), Math.abs(right[i] - recR[i]));
    }
    expect(maxErr).toBeLessThan(1e-4);
  });

  it('resamples stereo buffers linearly between 48kHz and 44.1kHz', () => {
    const srcLen = 4800; // 0.1s at 48kHz
    const left = new Float32Array(srcLen).fill(0.5);
    const right = new Float32Array(srcLen).fill(-0.25);

    const [outL, outR] = resampleStereoLinear(left, right, 48000, 44100);
    expect(outL.length).toBe(4410);
    expect(outR[1000]).toBeCloseTo(-0.25, 4);
    expect(outL[2000]).toBeCloseTo(0.5, 4);
  });
});

describe('stem mixer state & multi-solo resolution', () => {
  it('supports multi-solo across multiple stems simultaneously', () => {
    const mixer = createMixPresetState('guitar-bass');
    const gains = getEffectiveStemGains(mixer);

    expect(gains.guitar).toBe(1);
    expect(gains.bass).toBe(1);
    expect(gains.drums).toBe(0);
    expect(gains.vocals).toBe(0);
    expect(gains.piano).toBe(0);
    expect(gains.other).toBe(0);
  });

  it('respects mute even if solo is enabled and clamps volumes to [0, 1.5]', () => {
    const base = createDefaultStemMixerState();
    base.channels.guitar = { volume: 2.2, muted: false, solo: true };
    base.channels.drums = { volume: 0.8, muted: true, solo: true };

    const gains = getEffectiveStemGains(base);
    expect(gains.guitar).toBe(1.5);
    expect(gains.drums).toBe(0);
    expect(gains.bass).toBe(0);
  });

  it('creates backing track preset by muting guitar only and uses clear "Guitar" label', () => {
    const guitarPreset = STEM_MIX_PRESETS.find((p) => p.id === 'solo-guitar');
    expect(guitarPreset?.label).toBe('Guitar');

    const gains = getEffectiveStemGains(createMixPresetState('backing'));
    expect(gains.guitar).toBe(0);
    expect(gains.bass).toBe(1);
    expect(gains.drums).toBe(1);
    expect(gains.vocals).toBe(1);
  });
});

describe('mixStemsIntoBaseBuffer', () => {
  function makeMockStems(scope: 'loop' | 'full', sampleRate: number): StoredProjectStems {
    const lengthSamples = sampleRate; // 1.0s
    const makeStem = (val: number): [Int16Array, Int16Array] => [
      float32ChannelToInt16(new Float32Array(lengthSamples).fill(val)),
      float32ChannelToInt16(new Float32Array(lengthSamples).fill(val)),
    ];

    return {
      projectId: 'p1',
      scope,
      rangeStart: scope === 'loop' ? 1.0 : 0,
      rangeEnd: scope === 'loop' ? 2.0 : 3.0,
      sampleRate,
      lengthSamples,
      stems: {
        guitar: makeStem(0.25),
        bass: makeStem(0.15),
        drums: makeStem(0.1),
        vocals: makeStem(0.05),
        piano: makeStem(0),
        other: makeStem(0),
      },
      guitarPeaks: [0.5],
      sparklines: Object.fromEntries(STEM_DISPLAY_ORDER.map((id) => [id, [0.5]])) as Record<
        StemId,
        number[]
      >,
      modelPrecision: 'fp16',
      backend: 'webgpu',
      createdAt: Date.now(),
    };
  }

  it('keeps original audio untouched outside separated loop range and blends stems inside', () => {
    const sr = 1000;
    const total = 3000; // 3.0s
    const origL = new Float32Array(total).fill(0.8);
    const origR = new Float32Array(total).fill(0.8);

    const stems = makeMockStems('loop', sr);
    const gains = getEffectiveStemGains(createMixPresetState('solo-guitar'));
    const [outL] = mixStemsIntoBaseBuffer([origL, origR], stems, gains, sr);

    // Before loop [0..1s): untouched original 0.8
    expect(outL[200]).toBeCloseTo(0.8, 3);
    // Middle of loop (1.5s): guitar solo stem (~0.25)
    expect(outL[1500]).toBeCloseTo(0.25, 3);
    // After loop [2..3s): untouched original 0.8
    expect(outL[2500]).toBeCloseTo(0.8, 3);
  });
});

describe('PCM16 & WAV export', () => {
  it('encodes valid 44-byte RIFF/WAVE header + stereo 16-bit PCM payload', () => {
    const left = new Float32Array([0, 0.5, -0.5, 1]);
    const right = new Float32Array([0, -0.5, 0.5, -1]);
    const intL = float32ChannelToInt16(left);
    const roundL = int16ChannelToFloat32(intL);
    expect(roundL[1]).toBeCloseTo(0.5, 3);

    const wav = encodeStereoWav16(left, right, 44100);
    // 44 header bytes + 4 samples * 2 channels * 2 bytes = 60 bytes
    expect(wav.size).toBe(60);
    expect(wav.type).toBe('audio/wav');
  });
});

function measureChannelEnergy(ch: Float32Array | Int16Array): number {
  let sum = 0;
  for (let i = 0; i < ch.length; i++) {
    const v = ch[i] / (ch instanceof Int16Array ? 32768 : 1);
    sum += v * v;
  }
  return sum;
}

describe('guitar spatial & frequency splitter DSP', () => {
  const sr = 44100;
  const len = 22050; // 0.5s
  const defaultParams: GuitarSplitParams = {
    mode: 'center-wide',
    centerTightness: 64,
    leadRegisterBias: 35,
    lrCrossover: 0,
    lrSharpness: 65,
    targetPan: 0,
    focusWidth: 38,
    customRegisterBias: 0,
  };

  it('reconstructs unity sum subA + subB ~= original across all split modes', () => {
    const left = new Float32Array(len);
    const right = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      const c = Math.sin((2 * Math.PI * 523.25 * i) / sr) * 0.35;
      const lRhy = Math.sin((2 * Math.PI * 196 * i) / sr) * 0.3;
      const rRhy = Math.cos((2 * Math.PI * 246.94 * i) / sr) * 0.3;
      left[i] = c + lRhy;
      right[i] = c + rRhy;
    }

    const configs: GuitarSplitParams[] = [
      { ...defaultParams, mode: 'center-wide', leadRegisterBias: 50 },
      { ...defaultParams, mode: 'left-right', lrCrossover: -10, lrSharpness: 80 },
      { ...defaultParams, mode: 'custom-pan', targetPan: -40, customRegisterBias: 40 },
    ];

    for (const cfg of configs) {
      const split = splitGuitarStereo(left, right, sr, cfg);
      const aL = int16ChannelToFloat32(split.subA[0]);
      const aR = int16ChannelToFloat32(split.subA[1]);
      const bL = int16ChannelToFloat32(split.subB[0]);
      const bR = int16ChannelToFloat32(split.subB[1]);

      let maxErr = 0;
      for (let i = 0; i < len; i++) {
        maxErr = Math.max(
          maxErr,
          Math.abs(aL[i] + bL[i] - left[i]),
          Math.abs(aR[i] + bR[i] - right[i]),
        );
      }
      expect(maxErr).toBeLessThan(2e-3);
    }
  });

  it('routes center in-phase lead to subA and hard-panned/out-of-phase wide signal to subB', () => {
    const centerL = new Float32Array(len);
    const centerR = new Float32Array(len);
    const wideL = new Float32Array(len);
    const wideR = new Float32Array(len);

    for (let i = 0; i < len; i++) {
      const sCenter = Math.sin((2 * Math.PI * 880 * i) / sr) * 0.5;
      centerL[i] = sCenter;
      centerR[i] = sCenter;

      // Double-tracked / anti-phase L-R rhythm
      wideL[i] = Math.sin((2 * Math.PI * 330 * i) / sr) * 0.5;
      wideR[i] = -wideL[i];
    }

    const params: GuitarSplitParams = {
      ...defaultParams,
      mode: 'center-wide',
      centerTightness: 70,
      leadRegisterBias: 0,
    };

    const centerSplit = splitGuitarStereo(centerL, centerR, sr, params);
    const cEnergyA = measureChannelEnergy(centerSplit.subA[0]) + measureChannelEnergy(centerSplit.subA[1]);
    const cEnergyB = measureChannelEnergy(centerSplit.subB[0]) + measureChannelEnergy(centerSplit.subB[1]);
    expect(cEnergyA / (cEnergyA + cEnergyB)).toBeGreaterThan(0.85);

    const wideSplit = splitGuitarStereo(wideL, wideR, sr, params);
    const wEnergyA = measureChannelEnergy(wideSplit.subA[0]) + measureChannelEnergy(wideSplit.subA[1]);
    const wEnergyB = measureChannelEnergy(wideSplit.subB[0]) + measureChannelEnergy(wideSplit.subB[1]);
    expect(wEnergyB / (wEnergyA + wEnergyB)).toBeGreaterThan(0.85);
  });

  it('separates hard-left and hard-right signals in left-right mode', () => {
    const left = new Float32Array(len);
    const right = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      left[i] = Math.sin((2 * Math.PI * 440 * i) / sr) * 0.5;
      right[i] = Math.sin((2 * Math.PI * 660 * i) / sr) * 0.5;
    }

    const split = splitGuitarStereo(left, right, sr, {
      ...defaultParams,
      mode: 'left-right',
      lrCrossover: 0,
      lrSharpness: 80,
    });

    const aLeftEnergy = measureChannelEnergy(split.subA[0]);
    const aRightEnergy = measureChannelEnergy(split.subA[1]);
    const bRightEnergy = measureChannelEnergy(split.subB[1]);
    const bLeftEnergy = measureChannelEnergy(split.subB[0]);

    expect(aLeftEnergy / (aLeftEnergy + aRightEnergy)).toBeGreaterThan(0.9);
    expect(bRightEnergy / (bLeftEnergy + bRightEnergy)).toBeGreaterThan(0.9);
  });

  it('uses leadRegisterBias on centered mono mixes to lift high notes into subA and lows into subB', () => {
    const highOnly = new Float32Array(len);
    const lowOnly = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      highOnly[i] = Math.sin((2 * Math.PI * 1200 * i) / sr) * 0.45;
      lowOnly[i] = Math.sin((2 * Math.PI * 120 * i) / sr) * 0.45;
    }

    const params: GuitarSplitParams = {
      ...defaultParams,
      mode: 'center-wide',
      centerTightness: 50,
      leadRegisterBias: 100,
    };

    const highSplit = splitGuitarStereo(highOnly, highOnly, sr, params);
    const highRatioA =
      measureChannelEnergy(highSplit.subA[0]) /
      (measureChannelEnergy(highSplit.subA[0]) + measureChannelEnergy(highSplit.subB[0]));
    expect(highRatioA).toBeGreaterThan(0.8);

    const lowSplit = splitGuitarStereo(lowOnly, lowOnly, sr, params);
    const lowRatioB =
      measureChannelEnergy(lowSplit.subB[0]) /
      (measureChannelEnergy(lowSplit.subA[0]) + measureChannelEnergy(lowSplit.subB[0]));
    expect(lowRatioB).toBeGreaterThan(0.75);
  });

  it('detects mono vs twin-panned stereo width accurately in analyzeGuitarStereoPan', () => {
    const mono = new Float32Array(len);
    const hardL = new Float32Array(len);
    const hardR = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      const s = Math.sin((2 * Math.PI * 440 * i) / sr) * 0.5;
      mono[i] = s;
      hardL[i] = s;
      hardR[i] = Math.sin((2 * Math.PI * 660 * i) / sr) * 0.5;
    }

    const monoAnalysis = analyzeGuitarStereoPan(mono, mono, sr);
    expect(monoAnalysis.stereoWidthPct).toBeLessThan(20);
    expect(monoAnalysis.recommendedMode).toBe('mono');

    const twinAnalysis = analyzeGuitarStereoPan(hardL, hardR, sr);
    expect(twinAnalysis.stereoWidthPct).toBeGreaterThan(60);
    expect(twinAnalysis.recommendedMode).toBe('left-right');
  });
});

describe('guitar sub-stem gain resolution & buffer mixing', () => {
  it('resolves multi-solo across sub-tracks and main stems cleanly', () => {
    const gs = createDefaultGuitarSplitState();
    gs.enabled = true;
    gs.subA.solo = true;
    const mixer = {
      ...createDefaultStemMixerState(),
      guitarSplit: gs,
    };
    mixer.channels.bass.solo = true;

    const gains = getEffectiveStemGains(mixer);
    const subGains = getEffectiveGuitarSubGains(mixer);

    expect(subGains).toEqual({ subA: 1, subB: 0 });
    expect(gains.bass).toBe(1);
    expect(gains.drums).toBe(0);
    expect(gains.guitar).toBe(1);
    expect(isUnityStemMix(gains, mixer)).toBe(false);

    // Unsoloing subA and bass restores full unity
    gs.subA.solo = false;
    mixer.channels.bass.solo = false;
    const unityGains = getEffectiveStemGains(mixer);
    expect(isUnityStemMix(unityGains, mixer)).toBe(true);
  });

  it('mixes guitarSubOverride into base buffer when sub-tracks replace parent guitar', () => {
    const sr = 1000;
    const n = 500;
    const zero = float32ChannelToInt16(new Float32Array(n).fill(0));
    const stems: StoredProjectStems = {
      projectId: 'p-sub',
      scope: 'full',
      rangeStart: 0,
      rangeEnd: 0.5,
      sampleRate: sr,
      lengthSamples: n,
      stems: {
        guitar: [
          float32ChannelToInt16(new Float32Array(n).fill(0.5)),
          float32ChannelToInt16(new Float32Array(n).fill(0.5)),
        ],
        bass: [
          float32ChannelToInt16(new Float32Array(n).fill(0.1)),
          float32ChannelToInt16(new Float32Array(n).fill(0.1)),
        ],
        drums: [zero, zero],
        vocals: [zero, zero],
        piano: [zero, zero],
        other: [zero, zero],
      },
      guitarPeaks: [0.5],
      sparklines: Object.fromEntries(STEM_DISPLAY_ORDER.map((id) => [id, [0.5]])) as Record<
        StemId,
        number[]
      >,
      modelPrecision: 'fp16',
      backend: 'webgpu',
      createdAt: Date.now(),
    };

    const subA: [Int16Array, Int16Array] = [
      float32ChannelToInt16(new Float32Array(n).fill(0.3)),
      float32ChannelToInt16(new Float32Array(n).fill(0.3)),
    ];
    const subB: [Int16Array, Int16Array] = [
      float32ChannelToInt16(new Float32Array(n).fill(0.2)),
      float32ChannelToInt16(new Float32Array(n).fill(0.2)),
    ];

    const orig = [new Float32Array(n).fill(0.9), new Float32Array(n).fill(0.9)] as const;
    const [outL] = mixStemsIntoBaseBuffer(
      orig,
      stems,
      { guitar: 1, bass: 1, drums: 0, vocals: 0, piano: 0, other: 0 },
      sr,
      { subA, subB, gainA: 1, gainB: 0 },
    );
    // subA (0.3) + bass (0.1) = 0.4 (parent guitar 0.5 excluded)
    expect(outL[250]).toBeCloseTo(0.4, 3);
  });
});
