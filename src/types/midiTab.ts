export type MidiNoteTrack = 'lead' | 'rhythm';
export type MidiTrackFilter = 'both' | 'lead' | 'rhythm';
export type MidiTranscriptionEngine =
  | 'basic-pitch'
  | 'muscriptor-small'
  | 'muscriptor-medium';
export type MuscriptorInstrumentPreset =
  | 'all-guitars'
  | 'acoustic-guitar'
  | 'clean-electric'
  | 'distorted-electric'
  | 'bass'
  | 'piano'
  | 'all';

export interface MuscriptorInstrumentPresetSpec {
  id: MuscriptorInstrumentPreset;
  label: string;
  shortLabel: string;
  groups: readonly string[];
}

export const MUSCRIPTOR_INSTRUMENT_PRESETS: readonly MuscriptorInstrumentPresetSpec[] =
  [
    {
      id: 'all-guitars',
      label: 'All Guitars ★',
      shortLabel: 'All Guitars',
      groups: [
        'acoustic_guitar',
        'clean_electric_guitar',
        'distorted_electric_guitar',
      ],
    },
    {
      id: 'acoustic-guitar',
      label: 'Acoustic Guitar',
      shortLabel: 'Acoustic',
      groups: ['acoustic_guitar'],
    },
    {
      id: 'clean-electric',
      label: 'Clean Electric',
      shortLabel: 'Clean Elec',
      groups: ['clean_electric_guitar'],
    },
    {
      id: 'distorted-electric',
      label: 'Distorted Electric',
      shortLabel: 'Distorted',
      groups: ['distorted_electric_guitar'],
    },
    {
      id: 'bass',
      label: 'Bass',
      shortLabel: 'Bass',
      groups: ['acoustic_bass', 'electric_bass'],
    },
    {
      id: 'piano',
      label: 'Piano / Keys',
      shortLabel: 'Piano',
      groups: ['acoustic_piano', 'electric_piano'],
    },
    {
      id: 'all',
      label: 'All Instruments',
      shortLabel: 'All',
      groups: [],
    },
  ];

export const MUSCRIPTOR_GUITAR_INSTRUMENTS = new Set<string>([
  'acoustic_guitar',
  'clean_electric_guitar',
  'distorted_electric_guitar',
]);

export interface MidiDualTrackLabels {
  lead: string;
  rhythm: string;
}

export type MidiTabSource =
  | 'guitar-dual'
  | 'guitar'
  | 'guitar-sub-a'
  | 'guitar-sub-b'
  | 'bass'
  | 'piano'
  | 'full';
export type MidiTabScope = 'loop' | 'full';
export type MidiPitchRangePreset = 'guitar' | 'bass' | 'full';
export type GuitarTuningId = 'standard' | 'dropd' | 'eb' | 'dadgad';
export type MidiQuantizeMode = '1/16' | '1/8' | 'off';

export interface MidiRangeBounds {
  id: MidiPitchRangePreset;
  label: string;
  minMidi: number;
  maxMidi: number;
}

export const MIDI_PITCH_RANGES: Record<MidiPitchRangePreset, MidiRangeBounds> = {
  guitar: { id: 'guitar', label: 'Guitar (E2–E6)', minMidi: 40, maxMidi: 88 },
  bass: { id: 'bass', label: 'Bass (E1–G4)', minMidi: 28, maxMidi: 67 },
  full: { id: 'full', label: 'Full Range', minMidi: 21, maxMidi: 108 },
};

export interface GuitarTuningSpec {
  id: GuitarTuningId;
  label: string;
  /** String labels ordered high-to-low (string 1 to string 6). */
  stringNames: readonly [string, string, string, string, string, string];
  /** Open string MIDI note numbers high-to-low (string 1 to string 6). */
  openMidi: readonly [number, number, number, number, number, number];
}

export const GUITAR_TUNINGS: Record<GuitarTuningId, GuitarTuningSpec> = {
  standard: {
    id: 'standard',
    label: 'Standard (E A D G B E)',
    stringNames: ['e', 'B', 'G', 'D', 'A', 'E'],
    openMidi: [64, 59, 55, 50, 45, 40],
  },
  dropd: {
    id: 'dropd',
    label: 'Drop D (D A D G B E)',
    stringNames: ['e', 'B', 'G', 'D', 'A', 'D'],
    openMidi: [64, 59, 55, 50, 45, 38],
  },
  eb: {
    id: 'eb',
    label: 'Eb Standard',
    stringNames: ['eb', 'Bb', 'Gb', 'Db', 'Ab', 'Eb'],
    openMidi: [63, 58, 54, 49, 44, 39],
  },
  dadgad: {
    id: 'dadgad',
    label: 'DADGAD',
    stringNames: ['d', 'A', 'G', 'D', 'A', 'D'],
    openMidi: [62, 57, 55, 50, 45, 38],
  },
};

export interface MidiNoteEvent {
  id: string;
  start: number;
  duration: number;
  midi: number;
  confidence: number;
  velocity: number;
  bendSemitones: number;
  preferredString?: number;
  track?: MidiNoteTrack;
  instrument?: string;
}

export interface StoredProjectMidiTab {
  projectId: string;
  scope: MidiTabScope;
  source: MidiTabSource;
  rangePreset: MidiPitchRangePreset;
  rangeStart: number;
  rangeEnd: number;
  notes: MidiNoteEvent[];
  backend: 'webgpu' | 'wasm';
  createdAt: number;
  engine?: MidiTranscriptionEngine;
  instrumentPreset?: MuscriptorInstrumentPreset;
  trackLabels?: MidiDualTrackLabels;
  dedupedCount?: number;
}

export interface MidiTabProgress {
  phase: 'downloading' | 'transcribing' | 'decoding';
  message: string;
  progress: number;
  downloadedBytes?: number;
  totalBytes?: number;
}

const NOTE_NAMES = [
  'C',
  'C#',
  'D',
  'D#',
  'E',
  'F',
  'F#',
  'G',
  'G#',
  'A',
  'A#',
  'B',
] as const;

export function midiToNoteName(midi: number): string {
  const m = Math.round(midi);
  const name = NOTE_NAMES[((m % 12) + 12) % 12];
  const octave = Math.floor(m / 12) - 1;
  return `${name}${octave}`;
}
