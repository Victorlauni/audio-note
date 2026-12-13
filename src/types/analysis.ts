export type AnalysisMode = 'hybrid' | 'ai' | 'dsp';
export type AnalysisAudioSource = 'harmonic' | 'full' | 'guitar';
export type ChordDisplayMode = 'simple' | 'extended';
export type BeatSnapMode = 'beat' | 'half-beat' | 'free';

export interface BeatEvent {
  time: number;
  isDownbeat: boolean;
  beatInBar: number;
  barNumber: number;
}

export interface ChordCandidate {
  label: string;
  simpleLabel: string;
  confidence: number;
}

export interface ChordSegment {
  id: string;
  start: number;
  end: number;
  barNumber: number;
  beatInBar: number;
  /** Extended chord name (e.g. Cmaj7, Dm7, G7, N). */
  label: string;
  /** Simplified triad name (e.g. C, Dm, G, N). */
  simpleLabel: string;
  /** Optional user-edited / manually accepted override. */
  customLabel?: string;
  aiCandidate?: ChordCandidate;
  dspCandidate?: ChordCandidate;
  /** True if user verified it, non-hybrid mode, or AI & DSP candidates match. */
  agree: boolean;
  confidence: number;
}

export interface StoredProjectAnalysis {
  projectId: string;
  mode: AnalysisMode;
  source: AnalysisAudioSource;
  bpm: number;
  timeSignature: string;
  key: string;
  keyMode: 'Major' | 'Minor';
  keyConfidence: number;
  beats: BeatEvent[];
  chords: ChordSegment[];
  agreementPct: number;
  snapMode: BeatSnapMode;
  backend: 'webgpu' | 'wasm' | 'dsp';
  createdAt: number;
}

export interface AnalysisProgress {
  phase: 'downloading' | 'beats' | 'cqt' | 'chords' | 'crosscheck';
  message: string;
  progress: number;
  mode: AnalysisMode;
  source: AnalysisAudioSource;
  downloadedBytes?: number;
  totalBytes?: number;
}

export const BTC_ROOTS = [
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

export const BTC_QUALITIES = [
  'min',
  'maj',
  'dim',
  'aug',
  'min6',
  'maj6',
  'min7',
  'minmaj7',
  'maj7',
  '7',
  'dim7',
  'hdim7',
  'sus2',
  'sus4',
] as const;

const QUALITY_TO_SUFFIX: Record<(typeof BTC_QUALITIES)[number], string> = {
  min: 'm',
  maj: '',
  dim: 'dim',
  aug: 'aug',
  min6: 'm6',
  maj6: '6',
  min7: 'm7',
  minmaj7: 'm(maj7)',
  maj7: 'maj7',
  '7': '7',
  dim7: 'dim7',
  hdim7: 'm7b5',
  sus2: 'sus2',
  sus4: 'sus4',
};

const ENHARMONIC_TO_SHARP: Record<string, string> = {
  Db: 'C#',
  Eb: 'D#',
  Fb: 'E',
  Gb: 'F#',
  Ab: 'G#',
  Bb: 'A#',
  Cb: 'B',
  'E#': 'F',
  'B#': 'C',
};

export function simplifyChordLabel(label: string): string {
  const trimmed = label.trim();
  if (!trimmed || trimmed === 'N' || trimmed === 'X') return 'N';
  const match = trimmed.match(/^([A-G][#b]?)(.*)$/);
  if (!match) return trimmed;
  const [, root, rest] = match;
  if (
    rest.startsWith('dim') ||
    rest.startsWith('hdim') ||
    rest === 'm7b5' ||
    rest.includes('b5')
  ) {
    return `${root}dim`;
  }
  if (rest.startsWith('m') && !rest.startsWith('maj')) {
    return `${root}m`;
  }
  return root;
}

export function btcIndexToChord(idx: number): { extended: string; simple: string } {
  if (idx < 0 || idx >= 168) {
    return { extended: 'N', simple: 'N' };
  }
  const root = BTC_ROOTS[Math.floor(idx / 14)];
  const quality = BTC_QUALITIES[idx % 14];
  const extended = `${root}${QUALITY_TO_SUFFIX[quality]}`;
  return {
    extended,
    simple: simplifyChordLabel(extended),
  };
}

function parseChordCore(label: string): { root: string; group: 'N' | 'maj' | 'min' | 'dim' } {
  const trimmed = label.trim();
  if (!trimmed || trimmed === 'N' || trimmed === 'X') {
    return { root: 'N', group: 'N' };
  }
  const match = trimmed.match(/^([A-G][#b]?)(.*)$/);
  if (!match) return { root: trimmed, group: 'maj' };
  const rawRoot = match[1];
  const root = ENHARMONIC_TO_SHARP[rawRoot] ?? rawRoot;
  const rest = match[2];
  if (rest.startsWith('dim') || rest.startsWith('m7b5')) {
    return { root, group: 'dim' };
  }
  if (rest.startsWith('m') && !rest.startsWith('maj')) {
    return { root, group: 'min' };
  }
  return { root, group: 'maj' };
}

/**
 * Checks whether AI neural and DSP chroma chords agree at the root + triad-quality level.
 * Extensions on the same root/triad (e.g. `Cmaj7` vs `C`, `G7` vs `G`) count as agreement,
 * while root or major/minor differences (e.g. `Dm7` vs `Fmaj7`) flag for user review.
 */
export function chordsMatchForCrossCheck(a: string, b: string): boolean {
  const ca = parseChordCore(a);
  const cb = parseChordCore(b);
  if (ca.group === 'N' && cb.group === 'N') return true;
  if (ca.group === 'N' || cb.group === 'N') return false;
  return ca.root === cb.root && ca.group === cb.group;
}

export function formatChordDisplay(
  seg: ChordSegment,
  displayMode: ChordDisplayMode,
): string {
  if (seg.customLabel) return seg.customLabel;
  return displayMode === 'simple' ? seg.simpleLabel : seg.label;
}

export function computeAgreementPct(chords: ChordSegment[]): number {
  if (chords.length === 0) return 100;
  const agreed = chords.filter((c) => c.agree).length;
  return Math.round((agreed / chords.length) * 100);
}
