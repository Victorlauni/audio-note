import { describe, expect, it } from 'vitest';
import { downsampleChannelData } from '../audio/waveform';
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

describe('downsampleChannelData', () => {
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

  it('round-trips exported project JSON and sorts labels chronologically', () => {
    const exported = serializeProjectForExport(sampleProject);
    const raw = JSON.stringify(exported);
    const imported = parseImportedProjectJson(raw);

    expect(imported.schemaVersion).toBe(PROJECT_SCHEMA_VERSION);
    expect(imported.title).toBe(sampleProject.title);
    expect(imported.audio.fingerprint).toBe('abcdef123456');
    expect(imported.speed).toBe(0.85);
    expect(imported.loop).toEqual({ a: 46, b: 68.5, enabled: true });
    expect(imported.memo).toEqual(sampleProject.memo);
    expect(imported.labels.map((l) => l.time)).toEqual([12.0, 48.5]);
  });

  it('rejects malformed JSON and unsupported schema versions', () => {
    expect(() => parseImportedProjectJson('{not valid json')).toThrow(/not valid JSON/i);
    expect(() =>
      parseImportedProjectJson(JSON.stringify({ schemaVersion: 99, audio: {} })),
    ).toThrow(/Unsupported project schema version/i);
  });
});
