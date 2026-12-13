import { clamp } from '../utils/time';

export const EQ_BAND_FREQS = [80, 250, 800, 2500, 8000] as const;
export const EQ_BAND_LABELS = ['80 Hz', '250 Hz', '800 Hz', '2.5 kHz', '8 kHz'] as const;

export type EqPresetId = 'flat' | 'guitar' | 'bass' | 'lead' | 'mudcut' | 'custom';

export type EqBands = [number, number, number, number, number];

export interface EqSettings {
  enabled: boolean;
  preset: EqPresetId;
  hpfEnabled: boolean;
  hpfFreq: number;
  lpfEnabled: boolean;
  lpfFreq: number;
  bands: EqBands;
}

export interface EqPresetDefinition {
  id: Exclude<EqPresetId, 'custom'>;
  label: string;
  settings: EqSettings;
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
      bands: [0, 0, 0, 0, 0],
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
      bands: [-4, -1.5, 3, 4, -2],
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
      bands: [5.5, 1.5, -5, -8, -10],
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
      bands: [-3, -2, 4, 5, 1],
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
      bands: [-2, -5.5, 1, 2.5, 1],
    },
  },
];

export function createDefaultEqSettings(): EqSettings {
  return {
    enabled: false,
    preset: 'flat',
    hpfEnabled: false,
    hpfFreq: 80,
    lpfEnabled: false,
    lpfFreq: 12000,
    bands: [0, 0, 0, 0, 0],
  };
}

const VALID_PRESETS = new Set<EqPresetId>(['flat', 'guitar', 'bass', 'lead', 'mudcut', 'custom']);

export function sanitizeEqSettings(raw: unknown): EqSettings {
  const def = createDefaultEqSettings();
  if (!raw || typeof raw !== 'object') return def;
  const obj = raw as Record<string, unknown>;

  const preset =
    typeof obj.preset === 'string' && VALID_PRESETS.has(obj.preset as EqPresetId)
      ? (obj.preset as EqPresetId)
      : 'custom';

  const hpfFreq =
    typeof obj.hpfFreq === 'number' && Number.isFinite(obj.hpfFreq)
      ? clamp(Math.round(obj.hpfFreq), 20, 1000)
      : def.hpfFreq;

  const lpfFreq =
    typeof obj.lpfFreq === 'number' && Number.isFinite(obj.lpfFreq)
      ? clamp(Math.round(obj.lpfFreq), 1000, 20000)
      : def.lpfFreq;

  const rawBands = Array.isArray(obj.bands) ? obj.bands : [];
  const bands: EqBands = [0, 0, 0, 0, 0];
  for (let i = 0; i < 5; i++) {
    const val = rawBands[i];
    bands[i] =
      typeof val === 'number' && Number.isFinite(val)
        ? clamp(Math.round(val * 2) / 2, -12, 12)
        : 0;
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
