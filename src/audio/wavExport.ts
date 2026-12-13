import { STEM_DESCRIPTORS, type StemId } from '../types/stems';

export function float32ChannelToInt16(src: Float32Array): Int16Array {
  const out = new Int16Array(src.length);
  for (let i = 0; i < src.length; i++) {
    const s = Math.max(-1, Math.min(1, src[i]));
    out[i] = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767);
  }
  return out;
}

export function int16ChannelToFloat32(src: Int16Array): Float32Array {
  const out = new Float32Array(src.length);
  const scale = 1 / 32768;
  for (let i = 0; i < src.length; i++) {
    out[i] = src[i] * scale;
  }
  return out;
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}

/** Encodes a stereo Float32 or Int16 buffer pair into a standard 16-bit PCM WAV Blob. */
export function encodeStereoWav16(
  left: Float32Array | Int16Array,
  right: Float32Array | Int16Array,
  sampleRate: number,
): Blob {
  const numSamples = Math.min(left.length, right.length);
  const numChannels = 2;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataByteLength = numSamples * blockAlign;
  const buffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(buffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataByteLength, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // PCM linear quantization
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true); // Bits per sample
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataByteLength, true);

  let offset = 44;
  if (left instanceof Int16Array && right instanceof Int16Array) {
    for (let i = 0; i < numSamples; i++) {
      view.setInt16(offset, left[i], true);
      view.setInt16(offset + 2, right[i], true);
      offset += 4;
    }
  } else {
    for (let i = 0; i < numSamples; i++) {
      const l = Math.max(-1, Math.min(1, left[i]));
      const r = Math.max(-1, Math.min(1, right[i]));
      view.setInt16(offset, l < 0 ? Math.round(l * 32768) : Math.round(l * 32767), true);
      view.setInt16(offset + 2, r < 0 ? Math.round(r * 32768) : Math.round(r * 32767), true);
      offset += 4;
    }
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

/** Triggers a browser download for a named stereo buffer as a 16-bit WAV file. */
export function downloadNamedAudioWav(
  slug: string,
  trackTitle: string,
  left: Float32Array | Int16Array,
  right: Float32Array | Int16Array,
  sampleRate: number,
): void {
  const blob = encodeStereoWav16(left, right, sampleRate);
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  const safeTitle = (trackTitle || 'track')
    .replace(/[^a-z0-9-_]+/gi, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase();

  anchor.href = url;
  anchor.download = `${safeTitle}-${slug}.wav`;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Triggers a browser download for a separated stem WAV file. */
export function downloadStemWav(
  stemId: StemId,
  trackTitle: string,
  left: Float32Array | Int16Array,
  right: Float32Array | Int16Array,
  sampleRate: number,
): void {
  downloadNamedAudioWav(STEM_DESCRIPTORS[stemId].id, trackTitle, left, right, sampleRate);
}
