import type { BeatEvent } from '../types/analysis';
import {
  GUITAR_TUNINGS,
  type GuitarTuningId,
  type MidiDualTrackLabels,
  type MidiNoteEvent,
  type MidiQuantizeMode,
} from '../types/midiTab';
import { clamp } from '../utils/time';

export const BASIC_PITCH_SAMPLE_RATE = 22050;
export const BASIC_PITCH_FFT_HOP = 256;
export const BASIC_PITCH_FPS = BASIC_PITCH_SAMPLE_RATE / BASIC_PITCH_FFT_HOP; // 86.1328125
export const MIDI_OFFSET = 21; // A0
export const NUM_NOTE_BINS = 88;
export const NUM_CONTOUR_BINS = 264;

export interface DecodeBasicPitchOptions {
  onsetThreshold?: number;
  frameThreshold?: number;
  minFrames?: number;
  minMidi?: number;
  maxMidi?: number;
  timeOffsetSec?: number;
  framesPerSecond?: number;
}

/**
 * Decodes Basic Pitch `(note, onset, contour)` frame probability matrices into discrete
 * `MidiNoteEvent`s with pitch-bend estimates. Keeps low-confidence threshold permissive
 * (`0.28`) so live UI sliders filter ghost notes without re-running ONNX.
 */
export function decodeBasicPitchFrames(
  noteProbs: Float32Array,
  onsetProbs: Float32Array,
  contourProbs: Float32Array | null,
  numFrames: number,
  opts: DecodeBasicPitchOptions = {},
): MidiNoteEvent[] {
  if (numFrames <= 0 || noteProbs.length === 0) return [];

  const onsetThresh = opts.onsetThreshold ?? 0.28;
  const frameThresh = opts.frameThreshold ?? 0.22;
  const minFrames = opts.minFrames ?? 3;
  const minMidi = opts.minMidi ?? 21;
  const maxMidi = opts.maxMidi ?? 108;
  const timeOffset = opts.timeOffsetSec ?? 0;
  const fps = opts.framesPerSecond ?? BASIC_PITCH_FPS;

  const events: MidiNoteEvent[] = [];
  const minBin = Math.max(0, minMidi - MIDI_OFFSET);
  const maxBin = Math.min(NUM_NOTE_BINS - 1, maxMidi - MIDI_OFFSET);

  for (let b = minBin; b <= maxBin; b++) {
    const midi = MIDI_OFFSET + b;
    let f = 0;

    while (f < numFrames) {
      const idx = f * NUM_NOTE_BINS + b;
      const onP = onsetProbs[idx] ?? 0;
      const frP = noteProbs[idx] ?? 0;

      // Require onset peak (local max over ±1 frame) OR strong un-triggered sustain
      const prevOn = f > 0 ? (onsetProbs[(f - 1) * NUM_NOTE_BINS + b] ?? 0) : 0;
      const nextOn =
        f + 1 < numFrames ? (onsetProbs[(f + 1) * NUM_NOTE_BINS + b] ?? 0) : 0;
      const isOnsetPeak = onP >= onsetThresh && onP >= prevOn && onP >= nextOn;
      const isStrongSustain = frP >= Math.max(frameThresh + 0.25, 0.52);

      if (!isOnsetPeak && !isStrongSustain) {
        f++;
        continue;
      }

      const startFrame = f;
      let endFrame = f + 1;
      let gap = 0;
      let confSum = Math.max(onP, frP);
      let peakConf = confSum;
      let count = 1;

      while (endFrame < numFrames) {
        const curIdx = endFrame * NUM_NOTE_BINS + b;
        const curFr = noteProbs[curIdx] ?? 0;
        const curOn = onsetProbs[curIdx] ?? 0;
        const nextCurOn =
          endFrame + 1 < numFrames
            ? (onsetProbs[(endFrame + 1) * NUM_NOTE_BINS + b] ?? 0)
            : 0;
        const prevCurOn = onsetProbs[(endFrame - 1) * NUM_NOTE_BINS + b] ?? 0;

        // Break note cleanly on a distinct re-attack after >= 2 frames
        if (
          endFrame - startFrame >= 2 &&
          curOn >= onsetThresh + 0.1 &&
          curOn >= prevCurOn &&
          curOn >= nextCurOn
        ) {
          break;
        }

        if (curFr >= frameThresh) {
          gap = 0;
          confSum += curFr;
          if (curFr > peakConf) peakConf = curFr;
          count++;
        } else {
          gap++;
          if (gap > 1) {
            endFrame++;
            break;
          }
        }
        endFrame++;
      }

      const effectiveEnd = gap > 0 ? endFrame - gap : endFrame;
      const frameLen = effectiveEnd - startFrame;

      if (frameLen >= minFrames) {
        // Estimate upward pitch bend from 264-bin harmonic contour (3 bins per semitone)
        let bendSemitones = 0;
        if (contourProbs && contourProbs.length >= effectiveEnd * NUM_CONTOUR_BINS) {
          const baseContour = b * 3 + 1;
          let maxDev = 0;
          for (let cf = startFrame; cf < effectiveEnd; cf++) {
            const cOff = cf * NUM_CONTOUR_BINS;
            const lo = Math.max(0, baseContour - 1);
            const hi = Math.min(NUM_CONTOUR_BINS - 1, baseContour + 8);
            let bestBin = baseContour;
            let bestVal = 0;
            for (let cb = lo; cb <= hi; cb++) {
              const val = contourProbs[cOff + cb];
              if (val > bestVal) {
                bestVal = val;
                bestBin = cb;
              }
            }
            if (bestVal > 0.25) {
              const semiShift = (bestBin - baseContour) / 3;
              if (semiShift > maxDev) maxDev = semiShift;
            }
          }
          if (maxDev >= 0.65) {
            bendSemitones = Math.min(2, Math.round(maxDev));
          }
        }

        const startSec = timeOffset + startFrame / fps;
        const durSec = Math.max(0.035, frameLen / fps);
        const avgConf = confSum / count;
        const score = clamp(avgConf * 0.65 + peakConf * 0.35, 0.05, 0.99);

        events.push({
          id: `n-${midi}-${startFrame}`,
          start: Number(startSec.toFixed(3)),
          duration: Number(durSec.toFixed(3)),
          midi,
          confidence: Number(score.toFixed(2)),
          velocity: Math.round(clamp(score * 115 + 12, 24, 127)),
          bendSemitones,
        });
      }

      f = endFrame;
    }
  }

  events.sort((a, b) => a.start - b.start || a.midi - b.midi);
  return events;
}

/** Quantizes a note start time onto the nearest 1/8 or 1/16 beat grid position. */
export function quantizeNoteStart(
  timeSec: number,
  beats: BeatEvent[] | undefined,
  bpm: number,
  mode: MidiQuantizeMode,
): number {
  if (mode === 'off') return timeSec;
  const subDiv = mode === '1/8' ? 2 : 4;

  if (beats && beats.length >= 2) {
    // Find enclosing or nearest beat interval
    for (let i = 0; i < beats.length - 1; i++) {
      const t0 = beats[i].time;
      const t1 = beats[i + 1].time;
      if (timeSec >= t0 - 0.05 && timeSec <= t1 + 0.05 && t1 > t0) {
        const beatDur = t1 - t0;
        const step = beatDur / subDiv;
        const q = t0 + Math.round((timeSec - t0) / step) * step;
        return Math.max(0, Number(q.toFixed(3)));
      }
    }
  }

  const safeBpm = clamp(bpm || 120, 40, 240);
  const stepSec = 60 / safeBpm / subDiv;
  return Math.max(0, Number((Math.round(timeSec / stepSec) * stepSec).toFixed(3)));
}

/**
 * Dynamic-programming fretboard solver mapping MIDI notes to playable `(stringIdx, fret)`
 * coordinates (`stringIdx` 0 = high `e`, 5 = low `E`) while respecting `preferredString`.
 */
export function solveGuitarFretboard(
  notes: MidiNoteEvent[],
  tuningId: GuitarTuningId,
): Map<string, { stringIdx: number; fret: number }> {
  const result = new Map<string, { stringIdx: number; fret: number }>();
  if (notes.length === 0) return result;

  const open = GUITAR_TUNINGS[tuningId].openMidi;
  let lastFret = 5;
  // Each bit marks an occupied string. Keep the lowest-cost fingering per mask.
  type Position = { id: string; stringIdx: number; fret: number };
  type Fingering = { cost: number; positions: Position[] };
  const ordered = [...notes].sort((a, b) => a.start - b.start);
  let index = 0;
  while (index < ordered.length) {
    const start = ordered[index].start;
    let states = new Map<number, Fingering>([[0, { cost: 0, positions: [] }]]);
    while (index < ordered.length && ordered[index].start - start < 0.04) {
      const note = ordered[index++];
      // Skipping is necessary for pitches outside the tuning or unplayable chords.
      const next = new Map(states);
      for (const [mask, state] of states) {
        for (let stringIdx = 0; stringIdx < open.length; stringIdx++) {
          const bit = 1 << stringIdx;
          const fret = note.midi - open[stringIdx];
          if ((mask & bit) || fret < 0 || fret > 24) continue;
          // Prioritize playable note count, then explicit edits, then hand movement.
          const preference = note.preferredString === stringIdx ? 200 : 0;
          const cost = state.cost - 2000 - preference + Math.abs(fret - lastFret) + fret * 0.1;
          const occupied = mask | bit;
          if (cost >= (next.get(occupied)?.cost ?? Infinity)) continue;
          next.set(occupied, {
            cost,
            positions: [...state.positions, { id: note.id, stringIdx, fret }],
          });
        }
      }
      states = next;
    }
    const best = [...states.values()].reduce((a, b) => a.cost <= b.cost ? a : b);
    for (const { id, stringIdx, fret } of best.positions) {
      result.set(id, { stringIdx, fret });
      lastFret = fret;
    }
  }

  return result;
}

/** Formats visible guitar notes into a clean monospace 6-string ASCII guitar tab. */
export function generateAsciiTab(
  notes: MidiNoteEvent[],
  fretMap: Map<string, { stringIdx: number; fret: number }>,
  tuningId: GuitarTuningId,
  rangeStart: number,
  rangeEnd: number,
  bpm: number,
): string {
  const tuning = GUITAR_TUNINGS[tuningId];
  const span = Math.max(0.5, rangeEnd - rangeStart);
  const safeBpm = clamp(bpm || 120, 40, 240);
  const sixteenthDur = 60 / safeBpm / 4;
  const totalCols = Math.max(16, Math.ceil(span / sixteenthDur));
  const widths = Array<number>(totalCols).fill(3);

  const rows: string[][] = Array.from({ length: 6 }, () =>
    Array<string>(totalCols).fill(''),
  );

  for (const n of notes) {
    const pos = fretMap.get(n.id);
    if (!pos) continue;
    const col = clamp(
      Math.round((n.start - rangeStart) / sixteenthDur),
      0,
      totalCols - 1,
    );
    const tok =
      n.bendSemitones > 0
        ? `${pos.fret}b${pos.fret + n.bendSemitones}`
        : `${pos.fret}`;
    const row = rows[pos.stringIdx];
    row[col] = row[col] ? `${row[col]}-${tok}` : tok;
    widths[col] = Math.max(widths[col], row[col].length + 1);
  }

  // Split into 32-column systems so wide tabs remain readable
  const sysWidth = 32;
  const blocks: string[] = [];
  for (let startCol = 0; startCol < totalCols; startCol += sysWidth) {
    const endCol = Math.min(totalCols, startCol + sysWidth);
    const lines = tuning.stringNames.map((name, sIdx) => {
      const body = rows[sIdx].slice(startCol, endCol)
        .map((token, i) => token.padEnd(widths[startCol + i], '-')).join('');
      return `${name}|-${body}-|`;
    });
    blocks.push(lines.join('\n'));
  }

  return blocks.join('\n\n');
}

export interface DualTrackMergeOptions {
  onsetToleranceSec?: number;
  minOverlapRatio?: number;
}

function noteStrength(note: MidiNoteEvent): number {
  return note.confidence + Math.min(0.08, note.duration * 0.05);
}

/**
 * Merges independently decoded Lead (`subA`) and Rhythm (`subB`) note lists into a
 * dual-track `MidiNoteEvent[]`, suppressing same-pitch bleed duplicates one-to-one
 * in favor of whichever sub-track has stronger confidence/sustain.
 */
export function mergeAndDeduplicateDualTrackNotes(
  leadNotes: MidiNoteEvent[],
  rhythmNotes: MidiNoteEvent[],
  opts: DualTrackMergeOptions = {},
): { notes: MidiNoteEvent[]; dedupedCount: number } {
  const onsetToleranceSec = opts.onsetToleranceSec ?? 0.07;
  const minOverlapRatio = opts.minOverlapRatio ?? 0.45;

  const taggedLead: MidiNoteEvent[] = leadNotes.map((n, i) => ({
    ...n,
    id: n.id.startsWith('lead-') ? n.id : `lead-${n.id || i}`,
    track: 'lead',
  }));
  const taggedRhythm: MidiNoteEvent[] = rhythmNotes.map((n, i) => ({
    ...n,
    id: n.id.startsWith('rhythm-') ? n.id : `rhythm-${n.id || i}`,
    track: 'rhythm',
  }));

  const dropLead = new Set<number>();
  const dropRhythm = new Set<number>();

  // Group candidate indices by rounded MIDI pitch for fast matching
  const rhythmByMidi = new Map<number, number[]>();
  for (let rIdx = 0; rIdx < taggedRhythm.length; rIdx++) {
    const m = Math.round(taggedRhythm[rIdx].midi);
    const list = rhythmByMidi.get(m);
    if (list) list.push(rIdx);
    else rhythmByMidi.set(m, [rIdx]);
  }

  interface MatchPair {
    lIdx: number;
    rIdx: number;
    score: number;
  }
  const pairs: MatchPair[] = [];

  for (let lIdx = 0; lIdx < taggedLead.length; lIdx++) {
    const a = taggedLead[lIdx];
    const candidates = rhythmByMidi.get(Math.round(a.midi));
    if (!candidates) continue;

    const aEnd = a.start + a.duration;
    for (const rIdx of candidates) {
      const b = taggedRhythm[rIdx];
      const bEnd = b.start + b.duration;
      const onsetDiff = Math.abs(a.start - b.start);
      const overlap = Math.max(0, Math.min(aEnd, bEnd) - Math.max(a.start, b.start));
      const minDur = Math.max(0.01, Math.min(a.duration, b.duration));
      const overlapRatio = overlap / minDur;

      if (onsetDiff <= onsetToleranceSec || overlapRatio >= minOverlapRatio) {
        pairs.push({
          lIdx,
          rIdx,
          score: overlapRatio * 2 - onsetDiff,
        });
      }
    }
  }

  // Greedy 1-to-1 matching starting from closest/most-overlapping pairs
  pairs.sort((x, y) => y.score - x.score);
  let dedupedCount = 0;

  for (const { lIdx, rIdx } of pairs) {
    if (dropLead.has(lIdx) || dropRhythm.has(rIdx)) continue;
    const a = taggedLead[lIdx];
    const b = taggedRhythm[rIdx];
    if (noteStrength(a) >= noteStrength(b)) {
      dropRhythm.add(rIdx);
    } else {
      dropLead.add(lIdx);
    }
    dedupedCount++;
  }

  const merged: MidiNoteEvent[] = [];
  for (let i = 0; i < taggedLead.length; i++) {
    if (!dropLead.has(i)) merged.push(taggedLead[i]);
  }
  for (let i = 0; i < taggedRhythm.length; i++) {
    if (!dropRhythm.has(i)) merged.push(taggedRhythm[i]);
  }

  merged.sort(
    (a, b) =>
      a.start - b.start ||
      (a.track === b.track ? 0 : a.track === 'lead' ? -1 : 1) ||
      a.midi - b.midi,
  );

  return { notes: merged, dedupedCount };
}

function writeVarLen(out: number[], value: number): void {
  let v = Math.max(0, Math.floor(value));
  const bytes = [v & 0x7f];
  while ((v >>= 7) > 0) {
    bytes.unshift((v & 0x7f) | 0x80);
  }
  out.push(...bytes);
}

function pushUint32BE(out: number[], val: number): void {
  out.push(
    (val >> 24) & 0xff,
    (val >> 16) & 0xff,
    (val >> 8) & 0xff,
    val & 0xff,
  );
}

function wrapMtrkChunk(trackData: number[]): number[] {
  const chunk = [0x4d, 0x54, 0x72, 0x6b]; // "MTrk"
  pushUint32BE(chunk, trackData.length);
  chunk.push(...trackData);
  return chunk;
}

interface RawMidiMsg {
  tick: number;
  order: number;
  bytes: number[];
}

function buildNoteTrackBytes(
  notes: MidiNoteEvent[],
  ticksPerSec: number,
  rangeStart: number,
  options: {
    includeTempoMpqn?: number;
    trackName?: string;
    programNumber?: number;
    baseChannel?: number;
  } = {},
): number[] {
  const baseChannel = options.baseChannel ?? 0;
  const msgs: RawMidiMsg[] = [];

  if (options.includeTempoMpqn !== undefined) {
    const mpqn = options.includeTempoMpqn;
    msgs.push({
      tick: 0,
      order: 0,
      bytes: [0xff, 0x51, 0x03, (mpqn >> 16) & 0xff, (mpqn >> 8) & 0xff, mpqn & 0xff],
    });
  }

  if (options.trackName) {
    const ascii: number[] = [];
    for (let i = 0; i < options.trackName.length; i++) {
      ascii.push(options.trackName.charCodeAt(i) & 0x7f);
    }
    const nameBytes = [0xff, 0x03];
    writeVarLen(nameBytes, ascii.length);
    nameBytes.push(...ascii);
    msgs.push({ tick: 0, order: 0, bytes: nameBytes });
  }

  if (options.programNumber !== undefined) {
    msgs.push({
      tick: 0,
      order: 0,
      bytes: [0xc0 | baseChannel, options.programNumber & 0x7f],
    });
  }

  const events = notes
    .map((n) => {
      const startTick = Math.max(0, Math.round((n.start - rangeStart) * ticksPerSec));
      const endTick = startTick + Math.max(1, Math.round(n.duration * ticksPerSec));
      return { n, startTick, endTick, pitch: clamp(Math.round(n.midi), 0, 127) };
    })
    .sort((a, b) => a.startTick - b.startTick);

  // Quantization can move the next attack inside the previous note.
  const nextAttack = new Map<number, number>();
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    event.endTick = Math.min(event.endTick, nextAttack.get(event.pitch) ?? Infinity);
    nextAttack.set(event.pitch, event.startTick);
  }

  // Base channel carries straight notes. Reserve channel 9 for GM percussion.
  const availableAt = Array<number>(16).fill(0);
  for (const { n, pitch, startTick, endTick } of events) {
    if (endTick <= startTick) continue;
    const vel = clamp(Math.round(n.velocity), 1, 127);
    let channel = baseChannel;
    if (n.bendSemitones > 0 && endTick - startTick > 1) {
      const free = availableAt.findIndex(
        (tick, i) =>
          i !== baseChannel &&
          i !== 9 &&
          (options.programNumber === undefined || i >= 2) &&
          tick <= startTick,
      );
      if (free >= 0) channel = free;
    }
    if (channel !== baseChannel) {
      availableAt[channel] = endTick;
      if (options.programNumber !== undefined) {
        msgs.push({
          tick: startTick,
          order: 2,
          bytes: [0xc0 | channel, options.programNumber & 0x7f],
        });
      }
      const bendTick = startTick + Math.max(1, Math.floor((endTick - startTick) * 0.35));
      const val = n.bendSemitones >= 2 ? 16383 : 12288;
      msgs.push({
        tick: bendTick,
        order: 4,
        bytes: [0xe0 | channel, val & 0x7f, (val >> 7) & 0x7f],
      });
      msgs.push({ tick: endTick, order: 2, bytes: [0xe0 | channel, 0x00, 0x40] });
    }

    msgs.push({ tick: startTick, order: 3, bytes: [0x90 | channel, pitch, vel] });
    msgs.push({ tick: endTick, order: 1, bytes: [0x80 | channel, pitch, 0] });
  }

  msgs.sort((a, b) => a.tick - b.tick || a.order - b.order);

  const trackData: number[] = [];
  let lastTick = 0;
  for (const m of msgs) {
    writeVarLen(trackData, m.tick - lastTick);
    trackData.push(...m.bytes);
    lastTick = m.tick;
  }
  // End of Track
  trackData.push(0x00, 0xff, 0x2f, 0x00);
  return trackData;
}

/**
 * Encodes `.mid` binary Blob with tempo, note events & pitch bends.
 * Produces SMF Type-0 (1 track) for single-track notes and SMF Type-1 (Conductor + Lead + Rhythm)
 * when both `lead` and `rhythm` tracks are present.
 */
export function encodeStandardMidiFile(
  notes: MidiNoteEvent[],
  bpm: number,
  rangeStart = 0,
  trackLabels?: MidiDualTrackLabels,
): Blob {
  const tpq = 480;
  const safeBpm = clamp(bpm || 120, 40, 240);
  const mpqn = Math.round(60_000_000 / safeBpm);
  const ticksPerSec = (tpq * safeBpm) / 60;

  const leadNotes = notes.filter((n) => n.track === 'lead');
  const rhythmNotes = notes.filter((n) => n.track === 'rhythm');

  if (leadNotes.length > 0 && rhythmNotes.length > 0) {
    const conductorData = [
      0x00,
      0xff,
      0x51,
      0x03,
      (mpqn >> 16) & 0xff,
      (mpqn >> 8) & 0xff,
      mpqn & 0xff,
      0x00,
      0xff,
      0x2f,
      0x00,
    ];
    const leadData = buildNoteTrackBytes(leadNotes, ticksPerSec, rangeStart, {
      trackName: trackLabels?.lead ?? 'Lead Guitar',
      programNumber: 29,
      baseChannel: 0,
    });
    const rhythmData = buildNoteTrackBytes(rhythmNotes, ticksPerSec, rangeStart, {
      trackName: trackLabels?.rhythm ?? 'Rhythm Guitar',
      programNumber: 27,
      baseChannel: 1,
    });

    const header = [
      0x4d, 0x54, 0x68, 0x64,
      0x00, 0x00, 0x00, 0x06,
      0x00, 0x01, // Format 1
      0x00, 0x03, // 3 tracks (tempo + lead + rhythm)
      (tpq >> 8) & 0xff,
      tpq & 0xff,
    ];
    const payload = new Uint8Array([
      ...header,
      ...wrapMtrkChunk(conductorData),
      ...wrapMtrkChunk(leadData),
      ...wrapMtrkChunk(rhythmData),
    ]);
    return new Blob([payload], { type: 'audio/midi' });
  }

  const singleTrackData = buildNoteTrackBytes(notes, ticksPerSec, rangeStart, {
    includeTempoMpqn: mpqn,
    baseChannel: 0,
  });
  const header = [
    0x4d, 0x54, 0x68, 0x64, // "MThd"
    0x00, 0x00, 0x00, 0x06, // header len = 6
    0x00, 0x00, // Format 0
    0x00, 0x01, // 1 track
    (tpq >> 8) & 0xff,
    tpq & 0xff,
  ];
  const mtrk = wrapMtrkChunk(singleTrackData);
  const payload = new Uint8Array(header.length + mtrk.length);
  payload.set(header, 0);
  payload.set(mtrk, header.length);
  return new Blob([payload], { type: 'audio/midi' });
}

export function downloadMidiFile(
  notes: MidiNoteEvent[],
  bpm: number,
  trackTitle: string,
  rangeStart = 0,
  trackLabels?: MidiDualTrackLabels,
): void {
  const blob = encodeStandardMidiFile(notes, bpm, rangeStart, trackLabels);
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  const safeTitle = (trackTitle || 'earlab-track')
    .replace(/\.[^.]+$/, '')
    .replace(/[^a-z0-9-_]+/gi, '-')
    .toLowerCase();
  anchor.href = url;
  anchor.download = `${safeTitle}.mid`;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
