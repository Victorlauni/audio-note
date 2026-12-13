import { sanitizeEqSettings } from '../audio/eqPresets';
import {
  PROJECT_SCHEMA_VERSION,
  createEmptyLoop,
  createEmptyMemo,
  type AudioMeta,
  type ExportedProjectJson,
  type LoopRegion,
  type ProjectRecord,
  type SongMemo,
  type TimestampLabel,
} from '../types/project';
import { clamp } from './time';

export function serializeProjectForExport(project: ProjectRecord): ExportedProjectJson {
  return {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    title: project.title,
    audio: { ...project.audio },
    speed: project.speed,
    pitchSemitones: project.pitchSemitones ?? 0,
    eq: sanitizeEqSettings(project.eq),
    loop: { ...project.loop },
    memo: { ...project.memo },
    labels: project.labels.map((l) => ({ ...l })),
    exportedAt: new Date().toISOString(),
  };
}

export function downloadProjectJson(project: ProjectRecord): void {
  const payload = serializeProjectForExport(project);
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const baseName = project.title.replace(/\.[^.]+$/, '') || 'earlab-project';
  const a = document.createElement('a');
  a.href = url;
  a.download = `${baseName}.earlab.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function sanitizeLoop(raw: unknown): LoopRegion {
  if (!raw || typeof raw !== 'object') return createEmptyLoop();
  const obj = raw as Record<string, unknown>;
  const a = asFiniteNumber(obj.a);
  const b = asFiniteNumber(obj.b);
  const validPair = a !== null && b !== null && a >= 0 && b > a;
  return {
    a: a !== null && a >= 0 ? a : null,
    b: b !== null && b >= 0 ? b : null,
    enabled: Boolean(obj.enabled) && validPair,
  };
}

function sanitizeMemo(raw: unknown): SongMemo {
  const empty = createEmptyMemo();
  if (!raw || typeof raw !== 'object') return empty;
  const obj = raw as Record<string, unknown>;
  return {
    key: asString(obj.key, empty.key),
    mode: asString(obj.mode, empty.mode),
    tuning: asString(obj.tuning, empty.tuning),
    capo: asString(obj.capo, empty.capo),
    bpm: asString(obj.bpm, empty.bpm),
    notes: asString(obj.notes, empty.notes),
  };
}

function sanitizeLabels(raw: unknown): TimestampLabel[] {
  if (!Array.isArray(raw)) return [];
  const results: TimestampLabel[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const time = asFiniteNumber(obj.time);
    const text = asString(obj.text).trim();
    if (time === null || time < 0 || !text) continue;
    results.push({
      id: asString(obj.id) || `lbl-${i}-${Math.round(time * 10)}`,
      time,
      text,
    });
  }
  return results.sort((x, y) => x.time - y.time);
}

function sanitizeAudioMeta(raw: unknown, fallbackTitle: string): AudioMeta {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Project JSON is missing audio metadata.');
  }
  const obj = raw as Record<string, unknown>;
  const fileName = asString(obj.fileName, fallbackTitle);
  const fileSize = asFiniteNumber(obj.fileSize) ?? 0;
  const duration = asFiniteNumber(obj.duration) ?? 0;
  const sampleRate = asFiniteNumber(obj.sampleRate) ?? undefined;
  const channels = asFiniteNumber(obj.channels) ?? undefined;
  return {
    fileName,
    fileSize: Math.max(0, fileSize),
    mimeType: asString(obj.mimeType),
    format: asString(obj.format, 'MEDIA'),
    hasVideo: Boolean(obj.hasVideo),
    duration: Math.max(0, duration),
    fingerprint: asString(obj.fingerprint),
    sampleRate,
    channels,
  };
}

export function parseImportedProjectJson(rawText: string): ExportedProjectJson {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('File is not valid JSON.');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid EarLab project JSON structure.');
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.schemaVersion !== PROJECT_SCHEMA_VERSION) {
    throw new Error(`Unsupported project schema version: ${String(obj.schemaVersion ?? 'unknown')}.`);
  }

  const title = asString(obj.title).trim() || 'Imported Song';
  const audio = sanitizeAudioMeta(obj.audio, title);
  const speedRaw = asFiniteNumber(obj.speed) ?? 1;
  const pitchRaw = asFiniteNumber(obj.pitchSemitones) ?? 0;

  return {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    title,
    audio,
    speed: clamp(speedRaw, 0.25, 1.5),
    pitchSemitones: clamp(Math.round(pitchRaw), -12, 12),
    eq: sanitizeEqSettings(obj.eq),
    loop: sanitizeLoop(obj.loop),
    memo: sanitizeMemo(obj.memo),
    labels: sanitizeLabels(obj.labels),
    exportedAt: asString(obj.exportedAt, new Date().toISOString()),
  };
}
