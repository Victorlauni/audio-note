export type StemId = 'guitar' | 'bass' | 'drums' | 'vocals' | 'piano' | 'other';

/** Guitar-first display order in the stem mixer UI. */
export const STEM_DISPLAY_ORDER: readonly StemId[] = [
  'guitar',
  'bass',
  'drums',
  'vocals',
  'piano',
  'other',
] as const;

/** Exact stem output channel order emitted by elicwhite/bs-roformer-sw-6stem-onnx. */
export const ONNX_STEM_ORDER: readonly StemId[] = [
  'bass',
  'drums',
  'other',
  'vocals',
  'guitar',
  'piano',
] as const;

export interface StemDescriptor {
  id: StemId;
  label: string;
  shortLabel: string;
  color: string;
  highlight?: boolean;
}

export const STEM_DESCRIPTORS: Record<StemId, StemDescriptor> = {
  guitar: {
    id: 'guitar',
    label: 'Guitar',
    shortLabel: 'GTR',
    color: '#F59E0B',
    highlight: true,
  },
  bass: {
    id: 'bass',
    label: 'Bass',
    shortLabel: 'BAS',
    color: '#34D399',
  },
  drums: {
    id: 'drums',
    label: 'Drums',
    shortLabel: 'DRM',
    color: '#F43F5E',
  },
  vocals: {
    id: 'vocals',
    label: 'Vocals',
    shortLabel: 'VOX',
    color: '#38BDF8',
  },
  piano: {
    id: 'piano',
    label: 'Piano / Keys',
    shortLabel: 'KEY',
    color: '#A78BFA',
  },
  other: {
    id: 'other',
    label: 'Other / FX',
    shortLabel: 'OTH',
    color: '#94A3B8',
  },
};

export type StemModelPrecision = 'fp16' | 'fp32';
export type StemScope = 'loop' | 'full';
export type WaveformSource = 'full' | 'guitar' | 'active';
export type StemMixPresetId =
  | 'full'
  | 'solo-guitar'
  | 'backing'
  | 'guitar-bass'
  | 'drums-bass';

export interface StemChannelState {
  /** Linear gain from 0.0 (0%) to 1.5 (150%). */
  volume: number;
  muted: boolean;
  solo: boolean;
}

export interface StemMixerState {
  activePreset: StemMixPresetId | 'custom';
  channels: Record<StemId, StemChannelState>;
}

/** Separated 6-stem audio stored per project in IndexedDB as 16-bit planar PCM. */
export interface StoredProjectStems {
  projectId: string;
  scope: StemScope;
  rangeStart: number;
  rangeEnd: number;
  sampleRate: number;
  lengthSamples: number;
  stems: Record<StemId, [Int16Array, Int16Array]>;
  /** 4096-bar normalized peaks for the guitar stem over the separated range. */
  guitarPeaks: number[];
  /** Compact 64-bar normalized activity sparklines per stem. */
  sparklines: Record<StemId, number[]>;
  modelPrecision: StemModelPrecision;
  backend: 'webgpu' | 'wasm';
  createdAt: number;
}

export interface StemSeparationProgress {
  phase: 'downloading' | 'initializing' | 'separating' | 'finalizing';
  precision: StemModelPrecision;
  backend: 'webgpu' | 'wasm';
  message: string;
  /** Overall fraction in [0, 1] for current phase. */
  progress: number;
  downloadedBytes?: number;
  totalBytes?: number;
  currentChunk?: number;
  totalChunks?: number;
}

export interface StemMixPresetInfo {
  id: StemMixPresetId;
  label: string;
  description: string;
}

export const STEM_MIX_PRESETS: readonly StemMixPresetInfo[] = [
  { id: 'full', label: 'Full Mix', description: 'All 6 stems at 100%' },
  { id: 'solo-guitar', label: 'Solo Guitar', description: 'Isolate guitar stem' },
  { id: 'backing', label: 'Backing Track', description: 'Mute guitar, play along' },
  { id: 'guitar-bass', label: 'Guitar + Bass', description: 'Isolate guitar and bass' },
  { id: 'drums-bass', label: 'Drums + Bass', description: 'Pocket rhythm backing' },
];

export function clampStemVolume(volume: number): number {
  if (!Number.isFinite(volume)) return 1;
  return Math.min(1.5, Math.max(0, volume));
}

function makeAllChannels(
  overrides: Partial<Record<StemId, Partial<StemChannelState>>> = {},
): Record<StemId, StemChannelState> {
  return {
    guitar: { volume: 1, muted: false, solo: false, ...overrides.guitar },
    bass: { volume: 1, muted: false, solo: false, ...overrides.bass },
    drums: { volume: 1, muted: false, solo: false, ...overrides.drums },
    vocals: { volume: 1, muted: false, solo: false, ...overrides.vocals },
    piano: { volume: 1, muted: false, solo: false, ...overrides.piano },
    other: { volume: 1, muted: false, solo: false, ...overrides.other },
  };
}

export function createDefaultStemMixerState(): StemMixerState {
  return {
    activePreset: 'full',
    channels: makeAllChannels(),
  };
}

export function createMixPresetState(preset: StemMixPresetId): StemMixerState {
  switch (preset) {
    case 'full':
      return createDefaultStemMixerState();
    case 'solo-guitar':
      return {
        activePreset: 'solo-guitar',
        channels: makeAllChannels({
          guitar: { solo: true },
        }),
      };
    case 'backing':
      return {
        activePreset: 'backing',
        channels: makeAllChannels({
          guitar: { muted: true },
        }),
      };
    case 'guitar-bass':
      return {
        activePreset: 'guitar-bass',
        channels: makeAllChannels({
          guitar: { solo: true },
          bass: { solo: true },
        }),
      };
    case 'drums-bass':
      return {
        activePreset: 'drums-bass',
        channels: makeAllChannels({
          drums: { solo: true },
          bass: { solo: true },
        }),
      };
  }
}

/**
 * Resolves effective linear gain per stem supporting multi-solo:
 * - If any stem has `solo: true`, every soloed & unmuted stem plays at its volume; others are 0.
 * - Otherwise every unmuted stem plays at its volume.
 */
export function getEffectiveStemGains(mixer: StemMixerState): Record<StemId, number> {
  const anySolo = STEM_DISPLAY_ORDER.some((id) => mixer.channels[id].solo);
  const gains = {} as Record<StemId, number>;

  for (const id of STEM_DISPLAY_ORDER) {
    const ch = mixer.channels[id];
    const active = anySolo ? ch.solo && !ch.muted : !ch.muted;
    gains[id] = active ? clampStemVolume(ch.volume) : 0;
  }

  return gains;
}

/** Returns true when all 6 stems resolve to effective gain ~1.0 (no mute/solo/gain change). */
export function isUnityStemMix(gains: Record<StemId, number>): boolean {
  return STEM_DISPLAY_ORDER.every((id) => Math.abs(gains[id] - 1) < 1e-4);
}
