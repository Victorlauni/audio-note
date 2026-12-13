import type { StemModelPrecision } from '../types/stems';

const OPFS_MODELS_DIR = 'earlab-models';
const PRECISION_STORAGE_KEY = 'earlab-stem-precision';

export interface StemModelSpec {
  precision: StemModelPrecision;
  label: string;
  fileName: string;
  url: string;
  approxBytes: number;
  approxLabel: string;
}

export const STEM_MODEL_SPECS: Record<StemModelPrecision, StemModelSpec> = {
  fp16: {
    precision: 'fp16',
    label: 'FP16 (Fast)',
    fileName: 'bs_roformer_sw_6stem_fp16.onnx',
    url: 'https://huggingface.co/elicwhite/bs-roformer-sw-6stem-onnx/resolve/main/bs_roformer_sw_6stem_fp16.onnx',
    approxBytes: 352_321_536,
    approxLabel: '~336 MB',
  },
  fp32: {
    precision: 'fp32',
    label: 'FP32 (HQ)',
    fileName: 'bs_roformer_sw_6stem_fp32.onnx',
    url: 'https://huggingface.co/elicwhite/bs-roformer-sw-6stem-onnx/resolve/main/bs_roformer_sw_6stem_fp32.onnx',
    approxBytes: 701_497_344,
    approxLabel: '~669 MB',
  },
};

export type AnalysisModelKey = 'beatThis' | 'btcChords';

export interface AnalysisModelSpec {
  key: AnalysisModelKey;
  label: string;
  fileName: string;
  url: string;
  approxBytes: number;
  approxLabel: string;
}

export const ANALYSIS_MODEL_SPECS: Record<AnalysisModelKey, AnalysisModelSpec> = {
  beatThis: {
    key: 'beatThis',
    label: 'Beat This! (Beats & Downbeats)',
    fileName: 'beat_this_small0.onnx',
    url: 'https://huggingface.co/nilsbc/beat-this-onnx/resolve/main/beat_this_small0.onnx',
    approxBytes: 8_500_000,
    approxLabel: '~8.1 MB',
  },
  btcChords: {
    key: 'btcChords',
    label: 'BTC-ISMIR19 (170-Chord Transformer)',
    fileName: 'btc_chords.onnx',
    url: 'https://huggingface.co/leejsool/dsmuse-models/resolve/main/btc_chords.onnx',
    approxBytes: 13_069_786,
    approxLabel: '~13.1 MB',
  },
};

export interface CachedAnalysisModelInfo {
  key: AnalysisModelKey;
  cached: boolean;
  bytes: number;
}

export const BASIC_PITCH_MODEL_SPEC = {
  label: 'Spotify Basic Pitch (ICASSP 2022)',
  fileName: 'nmp.onnx',
  url: 'https://huggingface.co/AEmotionStudio/basic-pitch-onnx-models/resolve/main/nmp.onnx',
  approxBytes: 230_000,
  approxLabel: '~230 kB',
} as const;

export interface CachedBasicPitchInfo {
  cached: boolean;
  bytes: number;
}

export interface MuscriptorModelFileSpec {
  fileName: string;
  url: string;
  approxBytes: number;
  minValidBytes: number;
}

export const MUSCRIPTOR_MODEL_SPECS = {
  small: {
    variant: 'small' as const,
    label: 'MuScriptor Small (103M · FP32)',
    approxLabel: '~393 MB',
    totalApproxBytes: 412_011_466,
    files: {
      cond: {
        fileName: 'muscriptor-small-cond.onnx',
        url: 'https://huggingface.co/unifolia/muscriptor-small-onnx/resolve/main/muscriptor-small-cond.onnx',
        approxBytes: 6_799_538,
        minValidBytes: 1_000_000,
      },
      lm: {
        fileName: 'muscriptor-small-lm.onnx',
        url: 'https://huggingface.co/unifolia/muscriptor-small-onnx/resolve/main/muscriptor-small-lm.onnx',
        approxBytes: 405_211_928,
        minValidBytes: 100_000_000,
      },
    },
  },
  medium: {
    variant: 'medium' as const,
    label: 'MuScriptor Medium (307M · FP16 WebGPU)',
    approxLabel: '~588 MB',
    totalApproxBytes: 616_274_526,
    files: {
      cond: {
        fileName: 'muscriptor-medium-cond.onnx',
        url: 'https://huggingface.co/cursedhelm/cubaser-muscriptor-medium-onnx/resolve/main/conditioner.onnx',
        approxBytes: 1_591,
        minValidBytes: 500,
      },
      condData: {
        fileName: 'muscriptor-medium-cond.onnx.data',
        url: 'https://huggingface.co/cursedhelm/cubaser-muscriptor-medium-onnx/resolve/main/conditioner.onnx.data',
        approxBytes: 6_221_824,
        minValidBytes: 1_000_000,
      },
      lm: {
        fileName: 'muscriptor-medium-lm.onnx',
        url: 'https://huggingface.co/cursedhelm/cubaser-muscriptor-medium-onnx/resolve/main/model.onnx',
        approxBytes: 154_663,
        minValidBytes: 50_000,
      },
      lmData: {
        fileName: 'muscriptor-medium-lm.onnx.data',
        url: 'https://huggingface.co/cursedhelm/cubaser-muscriptor-medium-onnx/resolve/main/model.onnx.data',
        approxBytes: 609_896_448,
        minValidBytes: 100_000_000,
      },
    },
  },
} as const;

export interface CachedMuscriptorModelsInfo {
  small: CachedBasicPitchInfo;
  medium: CachedBasicPitchInfo;
}

export interface CachedModelInfo {
  precision: StemModelPrecision;
  cached: boolean;
  bytes: number;
}

export function isOpfsSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.storage?.getDirectory === 'function'
  );
}

export function getPreferredModelPrecision(): StemModelPrecision {
  try {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem(PRECISION_STORAGE_KEY);
      if (saved === 'fp16' || saved === 'fp32') {
        return saved;
      }
    }
  } catch {
    // Ignore storage errors (e.g., worker or private context).
  }
  return 'fp16';
}

export function setPreferredModelPrecision(precision: StemModelPrecision): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(PRECISION_STORAGE_KEY, precision);
    }
  } catch {
    // Ignore storage errors.
  }
}

async function getModelsDir(create: boolean): Promise<FileSystemDirectoryHandle | null> {
  if (!isOpfsSupported()) return null;
  try {
    const root = await navigator.storage.getDirectory();
    return await root.getDirectoryHandle(OPFS_MODELS_DIR, { create });
  } catch {
    return null;
  }
}

export async function getCachedModelInfo(
  precision: StemModelPrecision,
): Promise<CachedModelInfo> {
  const dir = await getModelsDir(false);
  if (!dir) {
    return { precision, cached: false, bytes: 0 };
  }
  try {
    const fileHandle = await dir.getFileHandle(STEM_MODEL_SPECS[precision].fileName);
    const file = await fileHandle.getFile();
    return {
      precision,
      cached: file.size > 1_000_000,
      bytes: file.size,
    };
  } catch {
    return { precision, cached: false, bytes: 0 };
  }
}

export async function getAllCachedModelsInfo(): Promise<
  Record<StemModelPrecision, CachedModelInfo>
> {
  const [fp16, fp32] = await Promise.all([
    getCachedModelInfo('fp16'),
    getCachedModelInfo('fp32'),
  ]);
  return { fp16, fp32 };
}

export async function clearCachedModels(precision?: StemModelPrecision): Promise<void> {
  const dir = await getModelsDir(false);
  if (!dir) return;

  const targets: StemModelPrecision[] = precision ? [precision] : ['fp16', 'fp32'];
  await Promise.all(
    targets.map(async (p) => {
      try {
        await dir.removeEntry(STEM_MODEL_SPECS[p].fileName);
      } catch {
        // Ignore if file does not exist.
      }
    }),
  );
}

export async function getCachedAnalysisModelsInfo(): Promise<
  Record<AnalysisModelKey, CachedAnalysisModelInfo>
> {
  const dir = await getModelsDir(false);
  const readKey = async (key: AnalysisModelKey): Promise<CachedAnalysisModelInfo> => {
    if (!dir) return { key, cached: false, bytes: 0 };
    try {
      const fileHandle = await dir.getFileHandle(ANALYSIS_MODEL_SPECS[key].fileName);
      const file = await fileHandle.getFile();
      return { key, cached: file.size > 500_000, bytes: file.size };
    } catch {
      return { key, cached: false, bytes: 0 };
    }
  };
  const [beatThis, btcChords] = await Promise.all([
    readKey('beatThis'),
    readKey('btcChords'),
  ]);
  return { beatThis, btcChords };
}

export async function clearCachedAnalysisModels(): Promise<void> {
  const dir = await getModelsDir(false);
  if (!dir) return;
  await Promise.all(
    (['beatThis', 'btcChords'] as const).map(async (k) => {
      try {
        await dir.removeEntry(ANALYSIS_MODEL_SPECS[k].fileName);
      } catch {
        // Ignore missing entries
      }
    }),
  );
}

export async function getCachedBasicPitchInfo(): Promise<CachedBasicPitchInfo> {
  const dir = await getModelsDir(false);
  if (!dir) return { cached: false, bytes: 0 };
  try {
    const fileHandle = await dir.getFileHandle(BASIC_PITCH_MODEL_SPEC.fileName);
    const file = await fileHandle.getFile();
    return { cached: file.size > 200_000, bytes: file.size };
  } catch {
    return { cached: false, bytes: 0 };
  }
}

export async function clearCachedBasicPitchModel(): Promise<void> {
  const dir = await getModelsDir(false);
  if (!dir) return;
  try {
    await dir.removeEntry(BASIC_PITCH_MODEL_SPEC.fileName);
  } catch {
    // Ignore missing entry
  }
}

async function readMuscriptorVariantCache(
  dir: FileSystemDirectoryHandle | null,
  specs: readonly MuscriptorModelFileSpec[],
): Promise<CachedBasicPitchInfo> {
  if (!dir) return { cached: false, bytes: 0 };
  let total = 0;
  let allCached = true;
  for (const spec of specs) {
    try {
      const fh = await dir.getFileHandle(spec.fileName);
      const file = await fh.getFile();
      if (file.size >= spec.minValidBytes) {
        total += file.size;
      } else {
        allCached = false;
      }
    } catch {
      allCached = false;
    }
  }
  return { cached: allCached, bytes: total };
}

export async function getCachedMuscriptorModelsInfo(): Promise<CachedMuscriptorModelsInfo> {
  const dir = await getModelsDir(false);
  const [small, medium] = await Promise.all([
    readMuscriptorVariantCache(dir, Object.values(MUSCRIPTOR_MODEL_SPECS.small.files)),
    readMuscriptorVariantCache(dir, Object.values(MUSCRIPTOR_MODEL_SPECS.medium.files)),
  ]);
  return { small, medium };
}

export async function clearCachedMuscriptorModels(
  variant?: 'small' | 'medium',
): Promise<void> {
  const dir = await getModelsDir(false);
  if (!dir) return;
  const targets = [
    ...(variant === 'medium' ? [] : Object.values(MUSCRIPTOR_MODEL_SPECS.small.files)),
    ...(variant === 'small' ? [] : Object.values(MUSCRIPTOR_MODEL_SPECS.medium.files)),
  ];
  await Promise.all(
    targets.map(async (spec) => {
      try {
        await dir.removeEntry(spec.fileName);
      } catch {
        // Ignore missing entry
      }
    }),
  );
}

async function ensureOpfsBinary(params: {
  fileName: string;
  url: string;
  label: string;
  approxBytes: number;
  minValidBytes: number;
  signal?: AbortSignal;
  onProgress?: (downloadedBytes: number, totalBytes: number) => void;
}): Promise<ArrayBuffer> {
  const dir = await getModelsDir(true);

  if (dir) {
    try {
      const existingHandle = await dir.getFileHandle(params.fileName);
      const file = await existingHandle.getFile();
      if (file.size > params.minValidBytes) {
        params.onProgress?.(file.size, file.size);
        return await file.arrayBuffer();
      }
    } catch {
      // Not cached yet; continue to download.
    }
  }

  const response = await fetch(params.url, { signal: params.signal });
  if (!response.ok || !response.body) {
    throw new Error(
      `Failed to download ${params.label} (HTTP ${response.status} ${response.statusText})`,
    );
  }

  const contentLengthHeader = Number(response.headers.get('content-length') || 0);
  const totalBytes = contentLengthHeader > 0 ? contentLengthHeader : params.approxBytes;
  const reader = response.body.getReader();

  let fileHandle: FileSystemFileHandle | null = null;
  let writable: FileSystemWritableFileStream | null = null;
  const fallbackChunks: Uint8Array[] = [];

  if (dir) {
    try {
      fileHandle = await dir.getFileHandle(params.fileName, { create: true });
      if (typeof fileHandle.createWritable === 'function') {
        writable = await fileHandle.createWritable();
      }
    } catch {
      writable = null;
    }
  }

  let downloadedBytes = 0;
  try {
    while (true) {
      if (params.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      downloadedBytes += value.byteLength;
      if (writable) {
        await writable.write(value as unknown as BufferSource);
      } else {
        fallbackChunks.push(value);
      }
      params.onProgress?.(downloadedBytes, totalBytes);
    }

    if (writable && fileHandle) {
      await writable.close();
      writable = null;
      const savedFile = await fileHandle.getFile();
      return await savedFile.arrayBuffer();
    }

    const totalLen = fallbackChunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
    const merged = new Uint8Array(totalLen);
    let offset = 0;
    for (const chunk of fallbackChunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return merged.buffer;
  } catch (err) {
    if (writable) {
      try {
        await writable.abort();
      } catch {
        // Ignore abort cleanup failure.
      }
    }
    throw err;
  }
}

/**
 * Loads the BS-RoFormer-SW ONNX model buffer from OPFS, or downloads it from Hugging Face.
 */
export async function ensureModelInOpfs(
  precision: StemModelPrecision,
  options?: {
    signal?: AbortSignal;
    onProgress?: (downloadedBytes: number, totalBytes: number) => void;
  },
): Promise<ArrayBuffer> {
  const spec = STEM_MODEL_SPECS[precision];
  return ensureOpfsBinary({
    fileName: spec.fileName,
    url: spec.url,
    label: `${spec.label} model`,
    approxBytes: spec.approxBytes,
    minValidBytes: 1_000_000,
    signal: options?.signal,
    onProgress: options?.onProgress,
  });
}

/**
 * Loads a beat/chord analysis ONNX model buffer from OPFS, or downloads it from Hugging Face.
 */
export async function ensureAnalysisModelInOpfs(
  key: AnalysisModelKey,
  options?: {
    signal?: AbortSignal;
    onProgress?: (downloadedBytes: number, totalBytes: number) => void;
  },
): Promise<ArrayBuffer> {
  const spec = ANALYSIS_MODEL_SPECS[key];
  return ensureOpfsBinary({
    fileName: spec.fileName,
    url: spec.url,
    label: spec.label,
    approxBytes: spec.approxBytes,
    minValidBytes: 500_000,
    signal: options?.signal,
    onProgress: options?.onProgress,
  });
}

/**
 * Loads the Spotify Basic Pitch ONNX model buffer from OPFS, or downloads it from Hugging Face.
 */
export async function ensureBasicPitchInOpfs(options?: {
  signal?: AbortSignal;
  onProgress?: (downloadedBytes: number, totalBytes: number) => void;
}): Promise<ArrayBuffer> {
  return ensureOpfsBinary({
    fileName: BASIC_PITCH_MODEL_SPEC.fileName,
    url: BASIC_PITCH_MODEL_SPEC.url,
    label: BASIC_PITCH_MODEL_SPEC.label,
    approxBytes: BASIC_PITCH_MODEL_SPEC.approxBytes,
    minValidBytes: 200_000,
    signal: options?.signal,
    onProgress: options?.onProgress,
  });
}

async function ensureMuscriptorFileSequence(
  specs: readonly { spec: MuscriptorModelFileSpec; label: string }[],
  totalApproxBytes: number,
  options?: {
    signal?: AbortSignal;
    onProgress?: (downloadedBytes: number, totalBytes: number) => void;
  },
): Promise<ArrayBuffer[]> {
  let completedBytes = 0;
  const buffers: ArrayBuffer[] = [];

  for (const item of specs) {
    const baseOffset = completedBytes;
    const buf = await ensureOpfsBinary({
      fileName: item.spec.fileName,
      url: item.spec.url,
      label: item.label,
      approxBytes: item.spec.approxBytes,
      minValidBytes: item.spec.minValidBytes,
      signal: options?.signal,
      onProgress: (downloadedBytes, _fileTotal) => {
        const agg = Math.min(totalApproxBytes, baseOffset + downloadedBytes);
        options?.onProgress?.(agg, totalApproxBytes);
      },
    });
    completedBytes += buf.byteLength || item.spec.approxBytes;
    buffers.push(buf);
  }

  options?.onProgress?.(totalApproxBytes, totalApproxBytes);
  return buffers;
}

export async function ensureMuscriptorSmallInOpfs(options?: {
  signal?: AbortSignal;
  onProgress?: (downloadedBytes: number, totalBytes: number) => void;
}): Promise<{ condBuffer: ArrayBuffer; lmBuffer: ArrayBuffer }> {
  const { files, totalApproxBytes } = MUSCRIPTOR_MODEL_SPECS.small;
  const [condBuffer, lmBuffer] = await ensureMuscriptorFileSequence(
    [
      { spec: files.cond, label: 'MuScriptor Small conditioner' },
      { spec: files.lm, label: 'MuScriptor Small transformer' },
    ],
    totalApproxBytes,
    options,
  );
  return { condBuffer, lmBuffer };
}

export async function ensureMuscriptorMediumInOpfs(options?: {
  signal?: AbortSignal;
  onProgress?: (downloadedBytes: number, totalBytes: number) => void;
}): Promise<{
  condBuffer: ArrayBuffer;
  condDataBuffer: ArrayBuffer;
  lmBuffer: ArrayBuffer;
  lmDataBuffer: ArrayBuffer;
}> {
  const { files, totalApproxBytes } = MUSCRIPTOR_MODEL_SPECS.medium;
  const [condBuffer, condDataBuffer, lmBuffer, lmDataBuffer] =
    await ensureMuscriptorFileSequence(
      [
        { spec: files.cond, label: 'MuScriptor Medium conditioner graph' },
        { spec: files.condData, label: 'MuScriptor Medium conditioner weights' },
        { spec: files.lm, label: 'MuScriptor Medium decoder graph' },
        { spec: files.lmData, label: 'MuScriptor Medium decoder weights' },
      ],
      totalApproxBytes,
      options,
    );
  return { condBuffer, condDataBuffer, lmBuffer, lmDataBuffer };
}
