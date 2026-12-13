const SLICE_BYTES = 64 * 1024;

function fallbackHash(bytes: Uint8Array): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < bytes.length; i++) {
    h1 ^= bytes[i];
    h1 = Math.imul(h1, 0x01000193);
    h2 = Math.imul(h2 ^ bytes[i], 0x85ebca6b);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

/**
 * Compute a lightweight deterministic fingerprint for matching a local audio/video file
 * across JSON export/import without hashing an entire multi-hundred-MB file.
 */
export async function computeFileFingerprint(file: Blob, fileName: string): Promise<string> {
  const headerBytes = new TextEncoder().encode(`${fileName}:${file.size}:`);
  const headSlice = new Uint8Array(await file.slice(0, Math.min(SLICE_BYTES, file.size)).arrayBuffer());
  const tailStart = Math.max(0, file.size - SLICE_BYTES);
  const tailSlice =
    tailStart > 0
      ? new Uint8Array(await file.slice(tailStart, file.size).arrayBuffer())
      : new Uint8Array(0);

  const combined = new Uint8Array(headerBytes.length + headSlice.length + tailSlice.length);
  combined.set(headerBytes, 0);
  combined.set(headSlice, headerBytes.length);
  combined.set(tailSlice, headerBytes.length + headSlice.length);

  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', combined);
    const hex = Array.from(new Uint8Array(digest))
      .slice(0, 12)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    return hex;
  }

  return fallbackHash(combined);
}
