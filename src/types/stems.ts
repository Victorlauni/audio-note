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

export type GuitarSplitMode = 'center-wide' | 'left-right' | 'custom-pan';
export type GuitarSubStemId = 'subA' | 'subB';

export interface GuitarSplitParams {
  mode: GuitarSplitMode;
  centerTightness: number;
  leadRegisterBias: number;
  lrCrossover: number;
  lrSharpness: number;
  targetPan: number;
  focusWidth: number;
  customRegisterBias: number;
}

export interface GuitarSplitState extends GuitarSplitParams {
  expanded: boolean;
  enabled: boolean;
  subA: StemChannelState;
  subB: StemChannelState;
}

export interface GuitarPanAnalysis {
  bins: number[];
  highBins: number[];
  stereoWidthPct: number;
  recommendedMode: 'center-wide' | 'left-right' | 'mono';
}

export interface ComputedGuitarSplit {
  paramsKey: string;
  sampleRate: number;
  lengthSamples: number;
  subA: [Int16Array, Int16Array];
  subB: [Int16Array, Int16Array];
  sparklines: Record<GuitarSubStemId, number[]>;
}

export interface StemMixerState {
  activePreset: StemMixPresetId | 'custom';
  channels: Record<StemId, StemChannelState>;
  guitarSplit?: GuitarSplitState;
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
  { id: 'solo-guitar', label: 'Guitar', description: 'Isolate guitar stem' },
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

export function createDefaultGuitarSplitState(): GuitarSplitState {
  return {
    expanded: false,
    enabled: false,
    mode: 'center-wide',
    centerTightness: 64,
    leadRegisterBias: 35,
    lrCrossover: 0,
    lrSharpness: 65,
    targetPan: 0,
    focusWidth: 38,
    customRegisterBias: 0,
    subA: { volume: 1, muted: false, solo: false },
    subB: { volume: 1, muted: false, solo: false },
  };
}

export function serializeGuitarSplitParams(params: GuitarSplitParams): string {
  return [
    params.mode,
    Math.round(params.centerTightness),
    Math.round(params.leadRegisterBias),
    Math.round(params.lrCrossover),
    Math.round(params.lrSharpness),
    Math.round(params.targetPan),
    Math.round(params.focusWidth),
    Math.round(params.customRegisterBias),
  ].join(':');
}

export function formatPanAngle(pan: number): string {
  const rounded = Math.round(pan);
  if (Math.abs(rounded) <= 5) return 'C';
  return rounded < 0 ? `${Math.abs(rounded)}% L` : `${rounded}% R`;
}

export interface GuitarSplitLabels {
  shortMode: string;
  aName: string;
  bName: string;
  aSlug: string;
  bSlug: string;
  focusA: string;
  focusB: string;
  hint: string;
}

export function getGuitarSplitLabels(
  mode: GuitarSplitMode,
  targetPan = 0,
): GuitarSplitLabels {
  if (mode === 'center-wide') {
    return {
      shortMode: 'Center / Wide',
      aName: 'Guitar · Center (Lead)',
      bName: 'Guitar · Wide (Rhythm)',
      aSlug: 'guitar-center-lead',
      bSlug: 'guitar-wide-rhythm',
      focusA: 'Lead Only',
      focusB: 'Rhythm Only',
      hint: 'Keep double-tracked L/R rhythm audible while pulling the center solo forward, or solo Lead.',
    };
  }
  if (mode === 'left-right') {
    return {
      shortMode: 'Left / Right',
      aName: 'Guitar · Left',
      bName: 'Guitar · Right',
      aSlug: 'guitar-left',
      bSlug: 'guitar-right',
      focusA: 'Left Only',
      focusB: 'Right Only',
      hint: 'Ideal for twin-guitar mixes where Guitarist 1 is panned Left and Guitarist 2 is panned Right.',
    };
  }
  return {
    shortMode: 'Custom Pan',
    aName: `Guitar · Focus (${formatPanAngle(targetPan)})`,
    bName: 'Guitar · Complement',
    aSlug: 'guitar-focus',
    bSlug: 'guitar-complement',
    focusA: 'Focus Only',
    focusB: 'Complement Only',
    hint: 'Drag directly on the pan map to lock onto any stereo pocket + optional high/low tone bias.',
  };
}

export function createDefaultStemMixerState(): StemMixerState {
  return {
    activePreset: 'full',
    channels: makeAllChannels(),
    guitarSplit: createDefaultGuitarSplitState(),
  };
}

function resetGuitarSplitChannels(
  prevGuitarSplit?: GuitarSplitState,
): GuitarSplitState | undefined {
  if (!prevGuitarSplit) return undefined;
  return {
    ...prevGuitarSplit,
    subA: { volume: 1, muted: false, solo: false },
    subB: { volume: 1, muted: false, solo: false },
  };
}

export function createMixPresetState(
  preset: StemMixPresetId,
  prevGuitarSplit?: GuitarSplitState,
): StemMixerState {
  const guitarSplit = resetGuitarSplitChannels(prevGuitarSplit) ?? createDefaultGuitarSplitState();
  switch (preset) {
    case 'full':
      return {
        activePreset: 'full',
        channels: makeAllChannels(),
        guitarSplit,
      };
    case 'solo-guitar':
      return {
        activePreset: 'solo-guitar',
        channels: makeAllChannels({
          guitar: { solo: true },
        }),
        guitarSplit,
      };
    case 'backing':
      return {
        activePreset: 'backing',
        channels: makeAllChannels({
          guitar: { muted: true },
        }),
        guitarSplit,
      };
    case 'guitar-bass':
      return {
        activePreset: 'guitar-bass',
        channels: makeAllChannels({
          guitar: { solo: true },
          bass: { solo: true },
        }),
        guitarSplit,
      };
    case 'drums-bass':
      return {
        activePreset: 'drums-bass',
        channels: makeAllChannels({
          drums: { solo: true },
          bass: { solo: true },
        }),
        guitarSplit,
      };
  }
}

/**
 * Resolves effective linear gains for split guitar sub-tracks when Guitar Spatial Split is enabled.
 * Respects multi-solo across both main stems and sub-tracks, as well as parent guitar mute/volume.
 */
export function getEffectiveGuitarSubGains(
  mixer: StemMixerState,
): Record<GuitarSubStemId, number> | null {
  const gs = mixer.guitarSplit;
  if (!gs?.enabled) return null;

  const guitarCh = mixer.channels.guitar;
  if (guitarCh.muted) {
    return { subA: 0, subB: 0 };
  }

  const anySubSolo = gs.subA.solo || gs.subB.solo;
  const anyMainSolo = STEM_DISPLAY_ORDER.some((id) => mixer.channels[id].solo);
  const anySolo = anyMainSolo || anySubSolo;
  const parentGain = clampStemVolume(guitarCh.volume);

  const resolveSub = (sub: StemChannelState): number => {
    let active: boolean;
    if (anySolo) {
      active = anySubSolo ? sub.solo && !sub.muted : guitarCh.solo && !sub.muted;
    } else {
      active = !sub.muted;
    }
    return active ? parentGain * clampStemVolume(sub.volume) : 0;
  };

  return {
    subA: resolveSub(gs.subA),
    subB: resolveSub(gs.subB),
  };
}

/**
 * Resolves effective linear gain per stem supporting multi-solo:
 * - If any stem (or active guitar sub-track) has `solo: true`, only soloed & unmuted tracks play; others are 0.
 * - Otherwise every unmuted stem plays at its volume.
 */
export function getEffectiveStemGains(mixer: StemMixerState): Record<StemId, number> {
  const gs = mixer.guitarSplit;
  const subGains = getEffectiveGuitarSubGains(mixer);
  const anySubSolo = Boolean(gs?.enabled && (gs.subA.solo || gs.subB.solo));
  const anySolo = STEM_DISPLAY_ORDER.some((id) => mixer.channels[id].solo) || anySubSolo;
  const gains = {} as Record<StemId, number>;

  for (const id of STEM_DISPLAY_ORDER) {
    if (id === 'guitar' && subGains) {
      gains.guitar = Math.max(subGains.subA, subGains.subB);
      continue;
    }
    const ch = mixer.channels[id];
    const active = anySolo ? ch.solo && !ch.muted : !ch.muted;
    gains[id] = active ? clampStemVolume(ch.volume) : 0;
  }

  return gains;
}

/** Returns true when all stems (and active sub-tracks) resolve to effective gain ~1.0. */
export function isUnityStemMix(
  gains: Record<StemId, number>,
  mixer?: StemMixerState,
): boolean {
  if (mixer) {
    const subGains = getEffectiveGuitarSubGains(mixer);
    if (subGains) {
      const subsUnity =
        Math.abs(subGains.subA - 1) < 1e-4 &&
        Math.abs(subGains.subB - 1) < 1e-4;
      const othersUnity = STEM_DISPLAY_ORDER.every(
        (id) => id === 'guitar' || Math.abs(gains[id] - 1) < 1e-4,
      );
      return subsUnity && othersUnity;
    }
  }
  return STEM_DISPLAY_ORDER.every((id) => Math.abs(gains[id] - 1) < 1e-4);
}
