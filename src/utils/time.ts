/** Format seconds into MM:SS.d (e.g. 00:54.2), or --:-- when unset. */
export function formatTime(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) {
    return '--:--';
  }
  const clamped = Math.max(0, sec);
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  // Handle rounding overflow where secs.toFixed(1) produces "60.0"
  const roundedTenths = Math.round(secs * 10);
  const finalMins = mins + Math.floor(roundedTenths / 600);
  const remTenths = roundedTenths % 600;
  const wholeSecs = Math.floor(remTenths / 10);
  const tenths = remTenths % 10;
  return `${String(finalMins).padStart(2, '0')}:${String(wholeSecs).padStart(2, '0')}.${tenths}`;
}

/**
 * Parses a timestamp string (`83.5`, `1:23`, `01:23.5`, `:45`, or `1:02:03.5`) into seconds.
 * Returns null when the input cannot be parsed as a valid non-negative timestamp.
 */
export function parseTimestamp(input: string): number | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  const parts = trimmed.split(':');
  if (parts.length > 3) return null;

  if (parts.length === 1) {
    if (!/^\d+(?:\.\d+)?$/.test(parts[0])) return null;
    const secs = Number(parts[0]);
    return Number.isFinite(secs) && secs >= 0 ? secs : null;
  }

  const secPart = parts[parts.length - 1];
  const minPart = parts[parts.length - 2];
  const hourPart = parts.length === 3 ? parts[0] : '0';

  if (!/^\d+(?:\.\d+)?$/.test(secPart)) return null;
  if (minPart !== '' && !/^\d+$/.test(minPart)) return null;
  if (parts.length === 3 && !/^\d+$/.test(hourPart)) return null;

  const hours = Number(hourPart || '0');
  const mins = Number(minPart || '0');
  const secs = Number(secPart);

  if (
    !Number.isFinite(hours) ||
    !Number.isFinite(mins) ||
    !Number.isFinite(secs) ||
    hours < 0 ||
    mins < 0 ||
    secs < 0 ||
    secs >= 60 ||
    (parts.length === 3 && mins >= 60)
  ) {
    return null;
  }

  return hours * 3600 + mins * 60 + secs;
}

export function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const val = bytes / Math.pow(1024, idx);
  return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

export function detectFormatBadge(fileName: string, mimeType: string): string {
  const extMatch = fileName.trim().match(/\.([a-zA-Z0-9]+)$/);
  if (extMatch) {
    return extMatch[1].toUpperCase();
  }
  if (mimeType) {
    const sub = mimeType.split('/')[1];
    if (sub) return sub.split(';')[0].toUpperCase();
  }
  return 'MEDIA';
}

const SUPPORTED_EXTENSIONS = new Set([
  'mp3',
  'mp4',
  'flac',
  'wav',
  'm4a',
  'webm',
  'ogg',
  'aac',
  'mov',
]);

export function isSupportedMediaFile(file: File): boolean {
  if (file.type.startsWith('audio/') || file.type.startsWith('video/')) {
    return true;
  }
  const extMatch = file.name.trim().toLowerCase().match(/\.([a-z0-9]+)$/);
  return extMatch ? SUPPORTED_EXTENSIONS.has(extMatch[1]) : false;
}

export function isLikelyVideoFile(fileName: string, mimeType: string): boolean {
  if (mimeType.startsWith('video/')) return true;
  const lower = fileName.toLowerCase();
  return lower.endsWith('.mp4') || lower.endsWith('.webm') || lower.endsWith('.mov');
}
