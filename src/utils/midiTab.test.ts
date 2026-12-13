import { describe, expect, it } from 'vitest';
import {
  BASIC_PITCH_FPS,
  decodeBasicPitchFrames,
  encodeStandardMidiFile,
  generateAsciiTab,
  mergeAndDeduplicateDualTrackNotes,
  MIDI_OFFSET,
  NUM_CONTOUR_BINS,
  NUM_NOTE_BINS,
  solveGuitarFretboard,
} from '../audio/midiTabTools';
import {
  buildForbiddenTokenSet,
  computeMuscriptorLogMel,
  downsampleStereoTo16kMono,
  DRUM_OFFSET,
  encodeTiePrologueTokens,
  MUSCRIPTOR_CHUNK_SAMPLES,
  MUSCRIPTOR_MEL_BINS,
  MUSCRIPTOR_MEL_FRAMES,
  MuscriptorOpenNoteTracker,
  PITCH_OFFSET,
  PROGRAM_OFFSET,
  programToInstrumentName,
  SHIFT_OFFSET,
  TOKEN_EOS,
  TOKEN_TIE,
  VELOCITY_OFFSET,
} from '../audio/muscriptorTools';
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

describe('dual-track lead + rhythm MIDI integration', () => {
  it('deduplicates cross-bleed notes at matching pitch while keeping distinct notes per track', () => {
    const lead: MidiNoteEvent[] = [
      { ...note(76), id: 'n-76-0', start: 0.5, duration: 0.4, confidence: 0.92 },
      { ...note(64), id: 'n-64-0', start: 0.52, duration: 0.35, confidence: 0.38 },
      { ...note(79), id: 'n-79-1', start: 1.5, duration: 0.3, confidence: 0.88 },
    ];
    const rhythm: MidiNoteEvent[] = [
      // Bleed from lead note 76 within 70ms onset tolerance (lower confidence)
      { ...note(76), id: 'n-76-b', start: 0.54, duration: 0.3, confidence: 0.42 },
      // Real rhythm chord root 64 (stronger than lead bleed)
      { ...note(64), id: 'n-64-r', start: 0.5, duration: 0.5, confidence: 0.89 },
      // Same pitch as 79 later, outside overlap/tolerance -> both survive
      { ...note(79), id: 'n-79-r', start: 2.4, duration: 0.3, confidence: 0.81 },
    ];

    const { notes, dedupedCount } = mergeAndDeduplicateDualTrackNotes(lead, rhythm);
    expect(dedupedCount).toBe(2);
    expect(notes).toHaveLength(4);
    expect(notes.find((n) => n.midi === 76)?.track).toBe('lead');
    expect(notes.find((n) => n.midi === 64)?.track).toBe('rhythm');
    expect(notes.filter((n) => n.midi === 79)).toHaveLength(2);
    expect(new Set(notes.map((n) => n.id)).size).toBe(4);
  });

  it('writes a valid 3-track SMF Type-1 MIDI file when lead and rhythm notes are present', async () => {
    const dualNotes: MidiNoteEvent[] = [
      { ...note(76), id: 'lead-1', track: 'lead', start: 0.25, duration: 0.5, bendSemitones: 2 },
      { ...note(52), id: 'rhythm-1', track: 'rhythm', start: 0.25, duration: 0.75, bendSemitones: 0 },
    ];

    const blob = encodeStandardMidiFile(dualNotes, 120, 0, {
      lead: 'Lead Guitar',
      rhythm: 'Rhythm Guitar',
    });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const view = new DataView(bytes.buffer);
    const dec = new TextDecoder();

    expect(dec.decode(bytes.slice(0, 4))).toBe('MThd');
    expect(view.getUint16(8)).toBe(1); // Format 1
    expect(view.getUint16(10)).toBe(3); // Tempo + Lead + Rhythm

    // Verify all 3 MTrk chunk boundaries & End-Of-Track markers
    let pos = 14;
    const chunkNames: string[] = [];
    for (let t = 0; t < 3; t++) {
      expect(dec.decode(bytes.slice(pos, pos + 4))).toBe('MTrk');
      const len = view.getUint32(pos + 4);
      const body = bytes.slice(pos + 8, pos + 8 + len);
      expect([...body.slice(-4)]).toEqual([0x00, 0xff, 0x2f, 0x00]);
      chunkNames.push(dec.decode(body));
      pos += 8 + len;
    }
    expect(pos).toBe(bytes.length);
    expect(chunkNames[1]).toContain('Lead Guitar');
    expect(chunkNames[2]).toContain('Rhythm Guitar');
  });
});

describe('MuScriptor tokenizer, chunk tracker, and log-mel DSP', () => {
  it('sustains and closes guitar notes cleanly across 5s tie-prologue boundaries', () => {
    const tracker = new MuscriptorOpenNoteTracker();

    // Chunk 0 [0..5s): open distorted guitar (program 29) note 64 at t=4.20s, close acoustic note (program 24) 55 inside chunk
    tracker.beginChunk(0, 5);
    for (const tok of [
      TOKEN_TIE,
      SHIFT_OFFSET + 100, // t = 1.00s
      PROGRAM_OFFSET + 24,
      VELOCITY_OFFSET + 1,
      PITCH_OFFSET + 55,
      SHIFT_OFFSET + 150, // t = 1.50s
      VELOCITY_OFFSET + 0,
      PITCH_OFFSET + 55,
      SHIFT_OFFSET + 420, // t = 4.20s
      PROGRAM_OFFSET + 29,
      VELOCITY_OFFSET + 1,
      PITCH_OFFSET + 64,
    ]) {
      tracker.feedToken(tok);
    }

    const open = tracker.openKeys();
    expect(open).toEqual([[29, 64]]);

    // Chunk 1 [5..10s): sustain (29, 64) across boundary and close at t = 5.40s
    tracker.beginChunk(5, null);
    const tie = encodeTiePrologueTokens(open);
    expect(tie).toEqual([PROGRAM_OFFSET + 29, PITCH_OFFSET + 64, TOKEN_TIE]);
    for (const tok of tie) tracker.feedToken(tok);

    tracker.feedToken(SHIFT_OFFSET + 40); // t = 5.40s
    tracker.feedToken(PROGRAM_OFFSET + 29);
    tracker.feedToken(VELOCITY_OFFSET + 0);
    tracker.feedToken(PITCH_OFFSET + 64);

    const notes = tracker.finish();
    expect(notes).toHaveLength(2);
    expect(notes[0]).toMatchObject({
      midi: 55,
      start: 1,
      duration: 0.5,
      instrument: 'acoustic_guitar',
    });
    expect(notes[1]).toMatchObject({
      midi: 64,
      start: 4.2,
      duration: 1.2,
      instrument: 'distorted_electric_guitar',
    });
  });

  it('closes open notes on malformed chunk without tie token and maps guitar GM programs', () => {
    expect(programToInstrumentName(24)).toBe('acoustic_guitar');
    expect(programToInstrumentName(26)).toBe('clean_electric_guitar');
    expect(programToInstrumentName(29)).toBe('distorted_electric_guitar');

    const tracker = new MuscriptorOpenNoteTracker();
    tracker.beginChunk(0, 5);
    tracker.feedToken(TOKEN_TIE);
    tracker.feedToken(SHIFT_OFFSET + 200);
    tracker.feedToken(PROGRAM_OFFSET + 26);
    tracker.feedToken(VELOCITY_OFFSET + 1);
    tracker.feedToken(PITCH_OFFSET + 67);

    // Chunk 1 starts with shift before tie -> closes at 5.0s and drops malformed trailing body
    tracker.beginChunk(5, 10);
    tracker.feedToken(SHIFT_OFFSET + 50);
    tracker.feedToken(VELOCITY_OFFSET + 1);
    tracker.feedToken(PITCH_OFFSET + 72);

    const notes = tracker.finish();
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({
      midi: 67,
      start: 2,
      duration: 3,
      instrument: 'clean_electric_guitar',
    });
  });

  it('masks non-target instruments when conditioned and leaves unconditional empty', () => {
    expect(buildForbiddenTokenSet([]).size).toBe(0);

    const guitarMask = buildForbiddenTokenSet([
      'acoustic_guitar',
      'clean_electric_guitar',
      'distorted_electric_guitar',
    ]);
    expect(guitarMask.has(PROGRAM_OFFSET + 24)).toBe(false);
    expect(guitarMask.has(PROGRAM_OFFSET + 26)).toBe(false);
    expect(guitarMask.has(PROGRAM_OFFSET + 29)).toBe(false);
    expect(guitarMask.has(PROGRAM_OFFSET + 0)).toBe(true); // piano forbidden
    expect(guitarMask.has(DRUM_OFFSET + 36)).toBe(true); // drums forbidden
    expect(guitarMask.has(TOKEN_EOS)).toBe(false);
    expect(guitarMask.has(TOKEN_TIE)).toBe(false);
    expect(guitarMask.has(PITCH_OFFSET + 60)).toBe(false);
  });

  it('computes 501x512 log-mel spectrogram and downsamples stereo audio to 16 kHz mono', () => {
    const srcL = new Float32Array(44100);
    const srcR = new Float32Array(44100);
    for (let i = 0; i < 44100; i++) {
      const v = Math.sin((2 * Math.PI * 440 * i) / 44100) * 0.5;
      srcL[i] = v;
      srcR[i] = v;
    }

    const mono16k = downsampleStereoTo16kMono(srcL, srcR, 44100);
    expect(mono16k.length).toBe(16000);

    const chunk = new Float32Array(MUSCRIPTOR_CHUNK_SAMPLES);
    chunk.set(mono16k, 0);
    const mel = computeMuscriptorLogMel(chunk);
    expect(mel.length).toBe(MUSCRIPTOR_MEL_FRAMES * MUSCRIPTOR_MEL_BINS);

    const floor = Math.log(1e-6) - 1e-4;
    let allFinite = true;
    let minVal = Infinity;
    let peak = -Infinity;
    for (let i = 0; i < mel.length; i++) {
      const v = mel[i];
      if (!Number.isFinite(v)) allFinite = false;
      if (v < minVal) minVal = v;
      if (v > peak) peak = v;
    }
    expect(allFinite).toBe(true);
    expect(minVal).toBeGreaterThanOrEqual(floor);
    expect(peak).toBeGreaterThan(2);
  });
});
