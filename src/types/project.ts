import { createDefaultEqSettings, type EqSettings } from '../audio/eqPresets';

export type { EqSettings };
export { createDefaultEqSettings };

export const PROJECT_SCHEMA_VERSION = 1 as const;

/** Single active A-B loop interval in seconds. */
export interface LoopRegion {
  a: number | null;
  b: number | null;
  enabled: boolean;
}

/** Global song memo fields for key, mode, tuning, and general notes. */
export interface SongMemo {
  key: string;
  mode: string;
  tuning: string;
  capo: string;
  bpm: string;
  notes: string;
}

/** Plain timestamped label attached to a point in the song timeline. */
export interface TimestampLabel {
  id: string;
  time: number;
  text: string;
}

/** Metadata and lightweight fingerprint for the associated local media file. */
export interface AudioMeta {
  fileName: string;
  fileSize: number;
  mimeType: string;
  format: string;
  hasVideo: boolean;
  duration: number;
  fingerprint: string;
  sampleRate?: number;
  channels?: number;
}

/** Full project record persisted in IndexedDB. */
export interface ProjectRecord {
  schemaVersion: typeof PROJECT_SCHEMA_VERSION;
  id: string;
  title: string;
  audio: AudioMeta;
  peaks: number[];
  lastTime: number;
  speed: number;
  pitchSemitones: number;
  eq: EqSettings;
  loop: LoopRegion;
  memo: SongMemo;
  labels: TimestampLabel[];
  createdAt: number;
  updatedAt: number;
}

/** Portable JSON representation for export/import (excludes binary blob and cached peaks). */
export interface ExportedProjectJson {
  schemaVersion: typeof PROJECT_SCHEMA_VERSION;
  title: string;
  audio: AudioMeta;
  speed: number;
  pitchSemitones: number;
  eq: EqSettings;
  loop: LoopRegion;
  memo: SongMemo;
  labels: TimestampLabel[];
  exportedAt: string;
}

export function createEmptyMemo(): SongMemo {
  return {
    key: '',
    mode: '',
    tuning: 'E A D G B E',
    capo: '0',
    bpm: '',
    notes: '',
  };
}

export function createEmptyLoop(): LoopRegion {
  return {
    a: null,
    b: null,
    enabled: false,
  };
}
