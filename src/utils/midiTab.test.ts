import { describe, expect, it } from 'vitest';
import {
  BASIC_PITCH_FPS,
  decodeBasicPitchFrames,
  encodeStandardMidiFile,
  generateAsciiTab,
  MIDI_OFFSET,
  NUM_CONTOUR_BINS,
  NUM_NOTE_BINS,
  solveGuitarFretboard,
} from '../audio/midiTabTools';
import { stemRangeCovers } from '../audio/stemMixer';
import { GUITAR_TUNINGS, type MidiNoteEvent } from '../types/midiTab';

function note(midi: number, preferredString?: number): MidiNoteEvent {
  return {
    id: String(midi), midi, preferredString, start: 0, duration: 0.5,
    confidence: 0.9, velocity: 96, bendSemitones: 0,
  };
}

describe('Basic Pitch decoding', () => {
  const frames = 24;
  const notes = new Float32Array(frames * NUM_NOTE_BINS);
  const onsets = new Float32Array(notes.length);
  const contours = new Float32Array(frames * NUM_CONTOUR_BINS);
  for (const midi of [39, 40, 64, 88, 89]) {
    const bin = midi - MIDI_OFFSET;
    for (let frame = 2; frame < 18; frame++) {
      notes[frame * NUM_NOTE_BINS + bin] = 0.45;
      if (frame === 2 || frame === 10) onsets[frame * NUM_NOTE_BINS + bin] = 0.9;
      if (midi === 64) {
        const shift = frame >= 6 && frame < 10 ? 6 : 0;
        contours[frame * NUM_CONTOUR_BINS + bin * 3 + 1 + shift] = 0.9;
      }
    }
  }

  it('keeps both attacks and their exact durations at a loop offset', () => {
    const events = decodeBasicPitchFrames(notes, onsets, contours, frames, {
      minMidi: 64, maxMidi: 64, timeOffsetSec: 7,
    });
    expect(events).toHaveLength(2);
    expect(events[0].start).toBeCloseTo(7 + 2 / BASIC_PITCH_FPS, 3);
    expect(events[1].start).toBeCloseTo(7 + 10 / BASIC_PITCH_FPS, 3);
    for (const event of events) expect(event.duration).toBeCloseTo(8 / BASIC_PITCH_FPS, 3);
    expect(events.map(event => event.bendSemitones)).toEqual([2, 0]);
  });

  it('includes both pitch limits and works without contours', () => {
    const events = decodeBasicPitchFrames(notes, onsets, null, frames, { minMidi: 40, maxMidi: 88 });
    expect(events.map(event => event.midi)).toEqual([40, 64, 88, 40, 64, 88]);
  });
});

describe('guitar positions', () => {
  it('assigns different strings to a chord and respects a later preferred string', () => {
    const chord = [note(59), note(60, 2), note(64), note(67)];
    const positions = solveGuitarFretboard(chord, 'standard');
    expect(positions.get('60')).toEqual({ stringIdx: 2, fret: 5 });
    expect(new Set([...positions.values()].map(pos => pos.stringIdx)).size).toBe(4);
    for (const event of chord) {
      const { stringIdx, fret } = positions.get(event.id)!;
      expect(fret).toBeGreaterThanOrEqual(0);
      expect(fret).toBeLessThanOrEqual(24);
      expect(GUITAR_TUNINGS.standard.openMidi[stringIdx] + fret).toBe(event.midi);
    }
  });

  it('retunes both outer strings without changing pitch', () => {
    const chord = [note(40, 5), note(64, 0)];
    for (const tuning of ['standard', 'dropd', 'dadgad'] as const) {
      const positions = solveGuitarFretboard(chord, tuning);
      expect(positions.get('40')?.fret).toBe(tuning === 'standard' ? 0 : 2);
      expect(positions.get('64')?.fret).toBe(tuning === 'dadgad' ? 2 : 0);
    }
  });
});

const bends = [71, 76].map((midi, index) => ({
  ...note(midi, 0), start: index, bendSemitones: 2,
}));

it('aligns six labeled ASCII rows and preserves multi-digit bends', () => {
  const positions = solveGuitarFretboard(bends, 'standard');
  const rows = generateAsciiTab(bends, positions, 'standard', 0, 2, 120).split('\n');
  expect(rows.map(row => row.slice(0, 2))).toEqual(['e|', 'B|', 'G|', 'D|', 'A|', 'E|']);
  expect(new Set(rows.map(row => row.length)).size).toBe(1);
  expect(rows[0]).toContain('7b9');
  expect(rows[0]).toContain('12b14');
});

it('writes a type-0 MIDI file with a correctly sized track, bends and end marker', async () => {
  const blob = encodeStandardMidiFile(bends, 120);
  expect(blob.type).toBe('audio/midi');
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(bytes.buffer);
  expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe('MThd');
  expect(view.getUint16(8)).toBe(0);
  expect(view.getUint16(10)).toBe(1);
  expect(new TextDecoder().decode(bytes.slice(14, 18))).toBe('MTrk');
  expect(view.getUint32(18)).toBe(bytes.length - 22);
  expect(bytes.join(',')).toContain('225,127,127');
  expect([...bytes.slice(-4)]).toEqual([0, 255, 47, 0]);
});

async function trackBytes(notes: MidiNoteEvent[], origin = 0) {
  const blob = encodeStandardMidiFile(notes, 120, origin);
  return [...new Uint8Array(await blob.arrayBuffer()).slice(22)];
}

it('isolates concurrent bends from each other and from sustained notes', async () => {
  const track = await trackBytes([note(60), ...bends.map(n => ({ ...n, start: 0 }))]);
  const bytes = track.join(',');
  expect(bytes).toContain('144,60,96');
  expect(bytes).toContain('145,71,96');
  expect(bytes).toContain('146,76,96');
  for (const status of [225, 226]) {
    expect(bytes).toContain(`${status},127,127`);
    expect(bytes).toContain(`${status},0,64`);
  }
  expect(bytes).not.toContain('224,127,127');
});

it('preserves leading silence relative to the song or loop start', async () => {
  for (const origin of [0, 10]) {
    const track = await trackBytes([{ ...note(60), start: origin + 0.5 }], origin);
    const on = track.indexOf(0x90);
    expect(track.slice(on - 2, on)).toEqual([0x83, 0x60]); // 480 ticks
  }
});

it.each([0.5, 0.6])('ends a %s second note before the same pitch retriggers', async duration => {
  const track = await trackBytes([{ ...note(60), duration }, { ...note(60), start: 0.5 }]);
  expect(track.join(',')).toContain('131,96,128,60,0,0,144,60,96');
});

it('keeps rapid same-string notes sharing one ASCII grid cell', () => {
  const notes = [{ ...note(64, 0), start: 0.09 }, { ...note(66, 0), start: 0.17 }];
  const tab = generateAsciiTab(notes, solveGuitarFretboard(notes, 'standard'), 'standard', 0, 2, 120);
  expect(tab.split('\n')[0]).toContain('0-2');
});

it('only offers isolated audio within the separated region', () => {
  const stems = { scope: 'loop', rangeStart: 10, rangeEnd: 12 } as const;
  expect(stemRangeCovers(stems, 10, 12)).toBe(true);
  expect(stemRangeCovers(stems, 9, 11)).toBe(false);
  expect(stemRangeCovers(stems, 10, 13)).toBe(false);
});
