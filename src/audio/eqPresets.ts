import { clamp } from '../utils/time';

export const MAX_EQ_BANDS = 8;
export const LEGACY_EQ_BAND_FREQS = [80, 250, 800, 2500, 8000] as const;

export type EqPresetId = string;
export type EqBandType = 'peaking' | 'lowshelf' | 'highshelf';

export interface EqBand {
  id: string;
  type: EqBandType;
  freq: number;
  gain: number;
  q: number;
  enabled: boolean;
}

export interface EqSettings {
  enabled: boolean;
  preset: EqPresetId;
  hpfEnabled: boolean;
  hpfFreq: number;
  lpfEnabled: boolean;
  lpfFreq: number;
  bands: EqBand[];
}

export interface EqPresetDefinition {
  id: 'flat' | 'guitar' | 'bass' | 'lead' | 'mudcut';
  label: string;
  settings: EqSettings;
}

export function createEqBand(overrides: Partial<EqBand> = {}): EqBand {
  return {
    id: overrides.id ?? `b-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    type: overrides.type ?? 'peaking',
    freq: clamp(Math.round(overrides.freq ?? 1000), 20, 20000),
    gain: clamp(Math.round((overrides.gain ?? 0) * 2) / 2, -12, 12),
    q: clamp(Math.round((overrides.q ?? 1.1) * 10) / 10, 0.3, 12),
    enabled: overrides.enabled ?? true,
  };
}

export function cloneEqSettings(eq: EqSettings): EqSettings {
  return {
    ...eq,
    bands: eq.bands.map((b) => ({ ...b })),
  };
}

function makePresetBands(
  specs: Array<{ id: string; type: EqBandType; freq: number; gain: number; q?: number }>,
): EqBand[] {
  return specs.map((s) =>
    createEqBand({
      id: s.id,
      type: s.type,
      freq: s.freq,
      gain: s.gain,
      q: s.q ?? (s.type === 'peaking' ? 1.1 : 0.7),
      enabled: true,
    }),
  );
}

export const EQ_PRESETS: EqPresetDefinition[] = [
  {
    id: 'flat',
    label: 'Flat',
    settings: {
      enabled: false,
      preset: 'flat',
      hpfEnabled: false,
      hpfFreq: 80,
      lpfEnabled: false,
      lpfFreq: 12000,
      bands: makePresetBands([
        { id: 'flat-1', type: 'lowshelf', freq: 80, gain: 0 },
        { id: 'flat-2', type: 'peaking', freq: 250, gain: 0 },
        { id: 'flat-3', type: 'peaking', freq: 800, gain: 0 },
        { id: 'flat-4', type: 'peaking', freq: 2500, gain: 0 },
        { id: 'flat-5', type: 'highshelf', freq: 8000, gain: 0 },
      ]),
    },
  },
  {
    id: 'guitar',
    label: 'Guitar Focus',
    settings: {
      enabled: true,
      preset: 'guitar',
      hpfEnabled: true,
      hpfFreq: 160,
      lpfEnabled: true,
      lpfFreq: 7000,
      bands: makePresetBands([
        { id: 'gtr-1', type: 'lowshelf', freq: 80, gain: -4 },
        { id: 'gtr-2', type: 'peaking', freq: 250, gain: -1.5 },
        { id: 'gtr-3', type: 'peaking', freq: 800, gain: 3 },
        { id: 'gtr-4', type: 'peaking', freq: 2500, gain: 4 },
        { id: 'gtr-5', type: 'highshelf', freq: 8000, gain: -2 },
      ]),
    },
  },
  {
    id: 'bass',
    label: 'Bass Focus',
    settings: {
      enabled: true,
      preset: 'bass',
      hpfEnabled: false,
      hpfFreq: 35,
      lpfEnabled: true,
      lpfFreq: 350,
      bands: makePresetBands([
        { id: 'bas-1', type: 'lowshelf', freq: 80, gain: 5.5 },
        { id: 'bas-2', type: 'peaking', freq: 250, gain: 1.5 },
        { id: 'bas-3', type: 'peaking', freq: 800, gain: -5 },
        { id: 'bas-4', type: 'peaking', freq: 2500, gain: -8 },
      ]),
    },
  },
  {
    id: 'lead',
    label: 'Lead / Solo',
    settings: {
      enabled: true,
      preset: 'lead',
      hpfEnabled: true,
      hpfFreq: 200,
      lpfEnabled: true,
      lpfFreq: 8500,
      bands: makePresetBands([
        { id: 'lead-1', type: 'lowshelf', freq: 100, gain: -3 },
        { id: 'lead-2', type: 'peaking', freq: 900, gain: 4 },
        { id: 'lead-3', type: 'peaking', freq: 2500, gain: 5, q: 1.3 },
        { id: 'lead-4', type: 'highshelf', freq: 8000, gain: 1 },
      ]),
    },
  },
  {
    id: 'mudcut',
    label: 'Mud Cut',
    settings: {
      enabled: true,
      preset: 'mudcut',
      hpfEnabled: true,
      hpfFreq: 110,
      lpfEnabled: false,
      lpfFreq: 16000,
      bands: makePresetBands([
        { id: 'mud-1', type: 'peaking', freq: 250, gain: -5.5, q: 1.4 },
        { id: 'mud-2', type: 'peaking', freq: 2500, gain: 2.5, q: 1.1 },
      ]),
    },
  },
];

export function createDefaultEqSettings(): EqSettings {
  return cloneEqSettings(EQ_PRESETS[0].settings);
}

const VALID_BAND_TYPES = new Set<EqBandType>(['peaking', 'lowshelf', 'highshelf']);

function sanitizeBand(raw: unknown, index: number): EqBand | null {
  // Legacy numeric band migration (from 5-band [dB, ...] arrays)
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const freq = LEGACY_EQ_BAND_FREQS[index] ?? 1000;
    const type: EqBandType =
      index === 0 ? 'lowshelf' : index === LEGACY_EQ_BAND_FREQS.length - 1 ? 'highshelf' : 'peaking';
    return createEqBand({
      id: `leg-${index + 1}`,
      type,
      freq,
      gain: raw,
      q: type === 'peaking' ? 1.1 : 0.7,
      enabled: true,
    });
  }

  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const type: EqBandType =
    typeof obj.type === 'string' && VALID_BAND_TYPES.has(obj.type as EqBandType)
      ? (obj.type as EqBandType)
      : 'peaking';
  const freq =
    typeof obj.freq === 'number' && Number.isFinite(obj.freq) ? obj.freq : 1000;
  const gain =
    typeof obj.gain === 'number' && Number.isFinite(obj.gain) ? obj.gain : 0;
  const q =
    typeof obj.q === 'number' && Number.isFinite(obj.q) ? obj.q : 1.1;
  const id =
    typeof obj.id === 'string' && obj.id.trim().length > 0
      ? obj.id.trim()
      : `b-${index + 1}`;
  const enabled = typeof obj.enabled === 'boolean' ? obj.enabled : true;

  return createEqBand({ id, type, freq, gain, q, enabled });
}

export function sanitizeEqSettings(raw: unknown): EqSettings {
  const def = createDefaultEqSettings();
  if (!raw || typeof raw !== 'object') return def;
  const obj = raw as Record<string, unknown>;

  const preset =
    typeof obj.preset === 'string' && obj.preset.trim().length > 0
      ? obj.preset.trim()
      : 'custom';

  const hpfFreq =
    typeof obj.hpfFreq === 'number' && Number.isFinite(obj.hpfFreq)
      ? clamp(Math.round(obj.hpfFreq), 20, 1000)
      : def.hpfFreq;

  const lpfFreq =
    typeof obj.lpfFreq === 'number' && Number.isFinite(obj.lpfFreq)
      ? clamp(Math.round(obj.lpfFreq), 1000, 20000)
      : def.lpfFreq;

  let bands: EqBand[];
  if (Array.isArray(obj.bands)) {
    bands = [];
    for (let i = 0; i < obj.bands.length && bands.length < MAX_EQ_BANDS; i++) {
      const sanitized = sanitizeBand(obj.bands[i], i);
      if (sanitized) bands.push(sanitized);
    }
  } else {
    bands = def.bands;
  }

  return {
    enabled: Boolean(obj.enabled),
    preset,
    hpfEnabled: Boolean(obj.hpfEnabled),
    hpfFreq,
    lpfEnabled: Boolean(obj.lpfEnabled),
    lpfFreq,
    bands,
  };
}
