import { describe, expect, it } from 'vitest';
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
  createDefaultStemMixerState,
  createMixPresetState,
  getEffectiveStemGains,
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
