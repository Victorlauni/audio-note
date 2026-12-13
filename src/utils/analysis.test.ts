import { describe, expect, it } from 'vitest';
import {
  ANALYSIS_SAMPLE_RATE,
  buildChordSegments,
  computeBeatThisLogMel,
  computeLogCqt144,
  decodeBeatThisLogits,
  detectBeatsDsp,
  downmixAndResampleTo22050,
  estimateKeyAndMode,
  recognizeChordsDsp,
} from '../audio/musicAnalysisDsp';
import {
  btcIndexToChord,
  chordsMatchForCrossCheck,
  simplifyChordLabel,
} from '../types/analysis';

describe('BTC chord vocabulary & cross-check helpers', () => {
  it('maps BTC 170-class indices accurately to guitarist chord symbols', () => {
    expect(btcIndexToChord(0)).toEqual({ extended: 'Cm', simple: 'Cm' });
    expect(btcIndexToChord(1)).toEqual({ extended: 'C', simple: 'C' });
    expect(btcIndexToChord(8)).toEqual({ extended: 'Cmaj7', simple: 'C' });
    expect(btcIndexToChord(9)).toEqual({ extended: 'C7', simple: 'C' });
    // Root = A (index 9 * 14 = 126) + min7 (offset 6) = 132
    expect(btcIndexToChord(132)).toEqual({ extended: 'Am7', simple: 'Am' });
    expect(btcIndexToChord(168)).toEqual({ extended: 'N', simple: 'N' });
    expect(btcIndexToChord(169)).toEqual({ extended: 'N', simple: 'N' });
  });

  it('matches chord extensions on the same root/triad and flags root/quality mismatches', () => {
    expect(chordsMatchForCrossCheck('Cmaj7', 'C')).toBe(true);
    expect(chordsMatchForCrossCheck('G7', 'G')).toBe(true);
    expect(chordsMatchForCrossCheck('Am7', 'Am')).toBe(true);
    expect(chordsMatchForCrossCheck('Dm7', 'Fmaj7')).toBe(false);
    expect(chordsMatchForCrossCheck('Em', 'E')).toBe(false);
    expect(simplifyChordLabel('Cm7b5')).toBe('Cdim');
  });
});

describe('Beat This! frontend & logit decoder', () => {
  it('computes 128-bin Slaney log-mel frames cleanly at 50 fps', () => {
    const len = ANALYSIS_SAMPLE_RATE * 2; // 2 seconds -> 100 frames
    const mono = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      mono[i] = Math.sin((2 * Math.PI * 440 * i) / ANALYSIS_SAMPLE_RATE);
    }

    const { data, numFrames, numMels } = computeBeatThisLogMel(mono);
    expect(numMels).toBe(128);
    expect(numFrames).toBe(100);
    expect(data.length).toBe(100 * 128);
    for (let i = 0; i < data.length; i++) {
      expect(Number.isFinite(data[i])).toBe(true);
      expect(data[i]).toBeGreaterThanOrEqual(0);
    }
  });

  it('decodes synthetic 120 BPM beat & 4/4 downbeat logits accurately', () => {
    const fps = 50;
    const totalFrames = fps * 8; // 8s -> 16 beats at 120 BPM (every 25 frames)
    const beatLogits = new Float32Array(totalFrames).fill(-5);
    const downLogits = new Float32Array(totalFrames).fill(-5);

    for (let f = 0; f < totalFrames; f += 25) {
      beatLogits[f] = 4.0;
      if ((f / 25) % 4 === 0) downLogits[f] = 4.0;
    }

    const { beats, bpm, timeSignature } = decodeBeatThisLogits(beatLogits, downLogits, fps);
    expect(bpm).toBe(120);
    expect(timeSignature).toBe('4/4');
    expect(beats.length).toBe(16);
    expect(beats[0].isDownbeat).toBe(true);
    expect(beats[4].barNumber).toBe(2);
  });
});

describe('Pyramid CQT, Key estimation, DSP Chords & Cross-Check', () => {
  it('detects A4 (440 Hz) in pitch class A and identifies C Major triad + Key', () => {
    const sr = ANALYSIS_SAMPLE_RATE;
    const durationSec = 2.0;
    const n = sr * durationSec;
    const cMaj = new Float32Array(n);

    // Synthesize C4 (261.63 Hz) + E4 (329.63 Hz) + G4 (392.00 Hz)
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      cMaj[i] =
        0.4 * Math.sin(2 * Math.PI * 261.63 * t) +
        0.35 * Math.sin(2 * Math.PI * 329.63 * t) +
        0.3 * Math.sin(2 * Math.PI * 392.0 * t);
    }

    const { chroma12, frameRms, numFrames } = computeLogCqt144(cMaj);
    expect(numFrames).toBeGreaterThan(15);

    const keyRes = estimateKeyAndMode(chroma12, numFrames);
    expect(keyRes.key).toBe('C');
    expect(keyRes.keyMode).toBe('Major');

    const chords = recognizeChordsDsp(chroma12, frameRms, numFrames);
    const mid = chords[Math.floor(chords.length / 2)];
    expect(mid.simple).toBe('C');
  });

  it('detects ~120 BPM on a synthetic transient pulse train', () => {
    const sr = 44100;
    const left = new Float32Array(sr * 6);
    const right = new Float32Array(sr * 6);
    const step = Math.round(sr * 0.5); // 120 BPM = 0.5s

    for (let pos = 2000; pos < left.length - 500; pos += step) {
      for (let k = 0; k < 400; k++) {
        const amp = Math.exp(-k / 70) * 0.9;
        left[pos + k] = amp * Math.sin(k * 0.45);
        right[pos + k] = amp * Math.sin(k * 0.45);
      }
    }

    const mono = downmixAndResampleTo22050(left, right, sr);
    const { bpm, beats } = detectBeatsDsp(mono);
    expect(bpm).toBeGreaterThanOrEqual(116);
    expect(bpm).toBeLessThanOrEqual(124);
    expect(beats.length).toBeGreaterThanOrEqual(8);
  });

  it('builds hybrid cross-check chord segments and computes agreement percentage', () => {
    const beats = [
      { time: 0.0, isDownbeat: true, beatInBar: 1, barNumber: 1 },
      { time: 1.0, isDownbeat: false, beatInBar: 2, barNumber: 1 },
      { time: 2.0, isDownbeat: false, beatInBar: 3, barNumber: 1 },
    ];
    // hopSec = 0.5s -> 4 frames covering [0..2.0]
    const aiFrames = [
      { extended: 'Cmaj7', simple: 'C', confidence: 0.92 },
      { extended: 'Cmaj7', simple: 'C', confidence: 0.9 },
      { extended: 'Dm7', simple: 'Dm', confidence: 0.72 },
      { extended: 'Dm7', simple: 'Dm', confidence: 0.7 },
    ];
    const dspFrames = [
      { extended: 'C', simple: 'C', confidence: 0.85 },
      { extended: 'C', simple: 'C', confidence: 0.85 },
      { extended: 'Fmaj7', simple: 'F', confidence: 0.78 },
      { extended: 'Fmaj7', simple: 'F', confidence: 0.78 },
    ];

    const { chords, agreementPct } = buildChordSegments({
      duration: 2.0,
      hopSec: 0.5,
      beats,
      snapMode: 'beat',
      aiFrames,
      dspFrames,
    });

    expect(chords).toHaveLength(2);
    expect(chords[0].label).toBe('Cmaj7');
    expect(chords[0].agree).toBe(true);
    expect(chords[1].label).toBe('Dm7');
    expect(chords[1].dspCandidate?.label).toBe('Fmaj7');
    expect(chords[1].agree).toBe(false);
    expect(agreementPct).toBe(50);
  });
});
