import { describe, expect, it } from 'vitest';
import { computeCombinedEqCurve } from '../audio/eqMath';
import { EQ_PRESETS, createDefaultEqSettings, sanitizeEqSettings } from '../audio/eqPresets';
import { computeTimelineBars, downsampleChannelData } from '../audio/waveform';
import {
  createCustomTemplate,
  deleteEqTemplate,
  eqSettingsEqual,
  getDefaultEqTemplates,
  updateTemplateSettings,
} from '../storage/eqTemplates';
import { PROJECT_SCHEMA_VERSION, type ProjectRecord } from '../types/project';
import { parseImportedProjectJson, serializeProjectForExport } from './projectJson';
import { formatTime } from './time';

describe('formatTime', () => {
  it('formats null, undefined, and non-finite inputs as --:--', () => {
    expect(formatTime(null)).toBe('--:--');
    expect(formatTime(undefined)).toBe('--:--');
    expect(formatTime(Number.NaN)).toBe('--:--');
  });

  it('formats zero, negative values, and standard timestamps cleanly', () => {
    expect(formatTime(0)).toBe('00:00.0');
    expect(formatTime(-5)).toBe('00:00.0');
    expect(formatTime(54.2)).toBe('00:54.2');
    expect(formatTime(222.05)).toBe('03:42.1');
    expect(formatTime(59.99)).toBe('01:00.0');
  });
});

describe('downsampleChannelData and computeTimelineBars', () => {
  it('returns empty array for empty channels', () => {
    expect(downsampleChannelData([], 100)).toEqual([]);
    expect(downsampleChannelData([new Float32Array(0)], 100)).toEqual([]);
  });

  it('downsamples to requested bar count normalized within [0.06, 1.0]', () => {
    const ch1 = new Float32Array(4000);
    const ch2 = new Float32Array(4000);
    for (let i = 0; i < 4000; i++) {
      ch1[i] = Math.sin(i * 0.05) * (i / 4000);
      ch2[i] = Math.cos(i * 0.03) * 0.5;
    }

    const bars = downsampleChannelData([ch1, ch2], 120);
    expect(bars).toHaveLength(120);
    for (const bar of bars) {
      expect(bar).toBeGreaterThanOrEqual(0.06);
      expect(bar).toBeLessThanOrEqual(1);
    }
    expect(Math.max(...bars)).toBe(1);
  });

  it('handles completely silent audio without NaN', () => {
    const silent = new Float32Array(1024);
    const bars = downsampleChannelData([silent], 32);
    expect(bars).toHaveLength(32);
    expect(bars.every((b) => b === 0.08)).toBe(true);
  });

  it('keeps overlapping timeline bars identical across pan offsets (zero shimmer)', () => {
    const peaks = Array.from({ length: 4096 }, (_, i) =>
      Number((0.1 + 0.9 * Math.abs(Math.sin(i * 0.37))).toFixed(3)),
    );
    const duration = 200;
    const winDur = 40;
    const canvasWidthPx = 800;

    const viewA = computeTimelineBars(peaks, duration, 20.0, 20.0 + winDur, canvasWidthPx, 4);
    const viewB = computeTimelineBars(peaks, duration, 23.73, 23.73 + winDur, canvasWidthPx, 4);

    const mapA = new Map(viewA.bars.map((b) => [b.index, b]));
    let overlapCount = 0;
    for (const barB of viewB.bars) {
      const barA = mapA.get(barB.index);
      if (barA) {
        overlapCount++;
        expect(barB.amp).toBe(barA.amp);
        expect(barB.time).toBe(barA.time);
      }
    }
    expect(overlapCount).toBeGreaterThan(20);
  });
});

describe('EQ presets, RBJ curve math, and local templates', () => {
  it('sanitizes malformed or out-of-range EQ settings safely while preserving custom preset ids', () => {
    const def = createDefaultEqSettings();
    expect(sanitizeEqSettings(null)).toEqual(def);

    const sanitized = sanitizeEqSettings({
      enabled: true,
      preset: 'tpl-my-strat',
      hpfEnabled: true,
      hpfFreq: 5,
      lpfEnabled: true,
      lpfFreq: 99000,
      bands: [-50, 2.3, 'bad', 18, -3.7],
    });

    expect(sanitized.enabled).toBe(true);
    expect(sanitized.preset).toBe('tpl-my-strat');
    expect(sanitized.hpfFreq).toBe(20);
    expect(sanitized.lpfFreq).toBe(20000);
    expect(sanitized.bands).toEqual([-12, 2.5, 0, 12, -3.5]);
  });

  it('provides valid built-in EQ presets', () => {
    expect(EQ_PRESETS.length).toBeGreaterThanOrEqual(5);
    for (const preset of EQ_PRESETS) {
      expect(preset.settings.bands).toHaveLength(5);
    }
  });

  it('computes flat 0 dB when bypassed or flat, and attenuates/boosts accurately', () => {
    const freqs = [30, 800, 15000];
    const flatCurve = computeCombinedEqCurve(createDefaultEqSettings(), freqs);
    expect(flatCurve).toEqual([0, 0, 0]);

    const activeEq = {
      enabled: true,
      preset: 'custom',
      hpfEnabled: true,
      hpfFreq: 200,
      lpfEnabled: true,
      lpfFreq: 1500,
      bands: [0, 0, 6, 0, 0] as [number, number, number, number, number],
    };
    const [lowDb, midDb, highDb] = computeCombinedEqCurve(activeEq, freqs);
    expect(lowDb).toBeLessThan(-20);
    expect(midDb).toBeGreaterThan(4.5);
    expect(midDb).toBeLessThan(7);
    expect(highDb).toBeLessThan(-20);

    const bypassed = computeCombinedEqCurve({ ...activeEq, enabled: false }, freqs);
    expect(bypassed).toEqual([0, 0, 0]);
  });

  it('creates, updates, compares, and deletes EQ templates while protecting flat', () => {
    let list = getDefaultEqTemplates();
    const custom = createCustomTemplate('Strat Neck', {
      enabled: true,
      preset: 'custom',
      hpfEnabled: true,
      hpfFreq: 140,
      lpfEnabled: false,
      lpfFreq: 12000,
      bands: [-2, 0, 3, 2, 0],
    });
    list = [...list, custom];
    expect(list.some((t) => t.name === 'Strat Neck' && !t.isBuiltIn)).toBe(true);

    const modifiedSettings = {
      ...custom.settings,
      bands: [-2, 1.5, 4, 2, 0] as [number, number, number, number, number],
    };
    expect(eqSettingsEqual(custom.settings, modifiedSettings)).toBe(false);

    list = updateTemplateSettings(list, custom.id, modifiedSettings);
    const updated = list.find((t) => t.id === custom.id)!;
    expect(eqSettingsEqual(updated.settings, modifiedSettings)).toBe(true);

    // Deleting 'flat' is a no-op; deleting custom succeeds
    const afterFlatAttempt = deleteEqTemplate(list, 'flat');
    expect(afterFlatAttempt.some((t) => t.id === 'flat')).toBe(true);
    const afterDeleteCustom = deleteEqTemplate(list, custom.id);
    expect(afterDeleteCustom.some((t) => t.id === custom.id)).toBe(false);
  });
});

describe('project JSON export and import', () => {
  const sampleProject: ProjectRecord = {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    id: 'proj-test-1',
    title: 'Autumn Leaves - Live.mp4',
    audio: {
      fileName: 'Autumn Leaves - Live.mp4',
      fileSize: 44669337,
      mimeType: 'video/mp4',
      format: 'MP4',
      hasVideo: true,
      duration: 222,
      fingerprint: 'abcdef123456',
      sampleRate: 48000,
      channels: 2,
    },
    peaks: [0.2, 0.5, 0.8],
    lastTime: 54.2,
    speed: 0.85,
    pitchSemitones: -9,
    eq: {
      enabled: true,
      preset: 'guitar',
      hpfEnabled: true,
      hpfFreq: 160,
      lpfEnabled: true,
      lpfFreq: 7000,
      bands: [-4, -1.5, 3, 4, -2],
    },
    loop: { a: 46, b: 68.5, enabled: true },
    memo: {
      key: 'G minor',
      mode: 'Dorian',
      tuning: 'E A D G B E',
      capo: '0',
      bpm: '96',
      notes: 'ii-V-i in G minor',
    },
    labels: [
      { id: 'l2', time: 48.5, text: 'Main melody' },
      { id: 'l1', time: 12.0, text: 'Intro vamp' },
    ],
    createdAt: 1700000000000,
    updatedAt: 1700000001000,
  };

  it('round-trips exported project JSON including -12..+12 pitch and EQ', () => {
    const exported = serializeProjectForExport(sampleProject);
    const raw = JSON.stringify(exported);
    const imported = parseImportedProjectJson(raw);

    expect(imported.schemaVersion).toBe(PROJECT_SCHEMA_VERSION);
    expect(imported.title).toBe(sampleProject.title);
    expect(imported.audio.fingerprint).toBe('abcdef123456');
    expect(imported.speed).toBe(0.85);
    expect(imported.pitchSemitones).toBe(-9);
    expect(imported.eq).toEqual(sampleProject.eq);
    expect(imported.loop).toEqual({ a: 46, b: 68.5, enabled: true });
    expect(imported.memo).toEqual(sampleProject.memo);
    expect(imported.labels.map((l) => l.time)).toEqual([12.0, 48.5]);
  });

  it('clamps out-of-range pitchSemitones to [-12, 12] and handles legacy v1 JSON', () => {
    const legacyJson = JSON.stringify({
      schemaVersion: 1,
      title: 'Legacy Song.mp3',
      audio: {
        fileName: 'Legacy Song.mp3',
        fileSize: 1000,
        mimeType: 'audio/mpeg',
        format: 'MP3',
        hasVideo: false,
        duration: 180,
        fingerprint: 'abc123',
      },
      speed: 0.75,
      pitchSemitones: 24,
      loop: { a: 10, b: 20, enabled: true },
      memo: { key: 'A', mode: 'Mixolydian', tuning: 'E A D G B E', capo: '0', bpm: '100', notes: '' },
      labels: [],
      exportedAt: '2026-01-01T00:00:00.000Z',
    });

    const imported = parseImportedProjectJson(legacyJson);
    expect(imported.pitchSemitones).toBe(12);
    expect(imported.eq).toEqual(createDefaultEqSettings());
  });

  it('rejects malformed JSON and unsupported schema versions', () => {
    expect(() => parseImportedProjectJson('{not valid json')).toThrow(/not valid JSON/i);
    expect(() =>
      parseImportedProjectJson(JSON.stringify({ schemaVersion: 99, audio: {} })),
    ).toThrow(/Unsupported project schema version/i);
  });
});
