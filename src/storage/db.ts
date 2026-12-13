import type { StoredProjectAnalysis } from '../types/analysis';
import type { ProjectRecord } from '../types/project';
import { STEM_DISPLAY_ORDER, type StoredProjectStems } from '../types/stems';

const DB_NAME = 'earlab-db';
const DB_VERSION = 3;
const PROJECTS_STORE = 'projects';
const MEDIA_STORE = 'media';
const STEMS_STORE = 'stems';
const ANALYSIS_STORE = 'analysis';

interface StoredMediaRecord {
  id: string;
  blob: Blob;
  size: number;
}

interface StoredStemsRecord extends StoredProjectStems {
  byteSize?: number;
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(PROJECTS_STORE)) {
        db.createObjectStore(PROJECTS_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(MEDIA_STORE)) {
        db.createObjectStore(MEDIA_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STEMS_STORE)) {
        db.createObjectStore(STEMS_STORE, { keyPath: 'projectId' });
      }
      if (!db.objectStoreNames.contains(ANALYSIS_STORE)) {
        db.createObjectStore(ANALYSIS_STORE, { keyPath: 'projectId' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB.'));
  });
}

function runTx<T>(
  storeNames: string | string[],
  mode: IDBTransactionMode,
  executor: (tx: IDBTransaction) => IDBRequest<T> | void,
): Promise<T> {
  return openDatabase().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(storeNames, mode);
        let resultRequest: IDBRequest<T> | void;
        try {
          resultRequest = executor(tx);
        } catch (err) {
          db.close();
          reject(err);
          return;
        }
        tx.oncomplete = () => {
          db.close();
          resolve((resultRequest ? resultRequest.result : undefined) as T);
        };
        tx.onerror = () => {
          db.close();
          reject(tx.error ?? new Error('IndexedDB transaction failed.'));
        };
        tx.onabort = () => {
          db.close();
          reject(tx.error ?? new Error('IndexedDB transaction aborted.'));
        };
      }),
  );
}

export async function listProjects(): Promise<ProjectRecord[]> {
  const rows = await runTx<ProjectRecord[]>(PROJECTS_STORE, 'readonly', (tx) =>
    tx.objectStore(PROJECTS_STORE).getAll(),
  );
  return (rows ?? []).sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function getProject(id: string): Promise<ProjectRecord | null> {
  const row = await runTx<ProjectRecord | undefined>(PROJECTS_STORE, 'readonly', (tx) =>
    tx.objectStore(PROJECTS_STORE).get(id),
  );
  return row ?? null;
}

export async function saveProject(project: ProjectRecord): Promise<void> {
  await runTx<IDBValidKey>(PROJECTS_STORE, 'readwrite', (tx) =>
    tx.objectStore(PROJECTS_STORE).put(project),
  );
}

export async function saveProjectMedia(id: string, blob: Blob): Promise<void> {
  const record: StoredMediaRecord = { id, blob, size: blob.size };
  await runTx<IDBValidKey>(MEDIA_STORE, 'readwrite', (tx) =>
    tx.objectStore(MEDIA_STORE).put(record),
  );
}

export async function getProjectMedia(id: string): Promise<Blob | null> {
  const record = await runTx<StoredMediaRecord | undefined>(MEDIA_STORE, 'readonly', (tx) =>
    tx.objectStore(MEDIA_STORE).get(id),
  );
  return record?.blob ?? null;
}

function computeStemRecordBytes(record: StoredProjectStems): number {
  let bytes = 0;
  for (const id of STEM_DISPLAY_ORDER) {
    const pair = record.stems[id];
    if (pair) {
      bytes += pair[0].byteLength + pair[1].byteLength;
    }
  }
  return bytes;
}

export async function saveProjectStems(stems: StoredProjectStems): Promise<void> {
  const record: StoredStemsRecord = {
    ...stems,
    byteSize: computeStemRecordBytes(stems),
  };
  await runTx<IDBValidKey>(STEMS_STORE, 'readwrite', (tx) =>
    tx.objectStore(STEMS_STORE).put(record),
  );
}

export async function getProjectStems(
  projectId: string,
): Promise<StoredProjectStems | null> {
  const row = await runTx<StoredStemsRecord | undefined>(STEMS_STORE, 'readonly', (tx) =>
    tx.objectStore(STEMS_STORE).get(projectId),
  );
  return row ?? null;
}

export async function deleteProjectStems(projectId: string): Promise<void> {
  await runTx<void>(STEMS_STORE, 'readwrite', (tx) => {
    tx.objectStore(STEMS_STORE).delete(projectId);
  });
}

export async function saveProjectAnalysis(
  analysis: StoredProjectAnalysis,
): Promise<void> {
  await runTx<IDBValidKey>(ANALYSIS_STORE, 'readwrite', (tx) =>
    tx.objectStore(ANALYSIS_STORE).put(analysis),
  );
}

export async function getProjectAnalysis(
  projectId: string,
): Promise<StoredProjectAnalysis | null> {
  const row = await runTx<StoredProjectAnalysis | undefined>(
    ANALYSIS_STORE,
    'readonly',
    (tx) => tx.objectStore(ANALYSIS_STORE).get(projectId),
  );
  return row ?? null;
}

export async function deleteProjectAnalysis(projectId: string): Promise<void> {
  await runTx<void>(ANALYSIS_STORE, 'readwrite', (tx) => {
    tx.objectStore(ANALYSIS_STORE).delete(projectId);
  });
}

export async function deleteProject(id: string): Promise<void> {
  await runTx<void>(
    [PROJECTS_STORE, MEDIA_STORE, STEMS_STORE, ANALYSIS_STORE],
    'readwrite',
    (tx) => {
      tx.objectStore(PROJECTS_STORE).delete(id);
      tx.objectStore(MEDIA_STORE).delete(id);
      tx.objectStore(STEMS_STORE).delete(id);
      tx.objectStore(ANALYSIS_STORE).delete(id);
    },
  );
}

export async function clearAllData(): Promise<void> {
  await runTx<void>(
    [PROJECTS_STORE, MEDIA_STORE, STEMS_STORE, ANALYSIS_STORE],
    'readwrite',
    (tx) => {
      tx.objectStore(PROJECTS_STORE).clear();
      tx.objectStore(MEDIA_STORE).clear();
      tx.objectStore(STEMS_STORE).clear();
      tx.objectStore(ANALYSIS_STORE).clear();
    },
  );
}

export async function getTotalMediaBytes(): Promise<number> {
  const rows = await runTx<StoredMediaRecord[]>(MEDIA_STORE, 'readonly', (tx) =>
    tx.objectStore(MEDIA_STORE).getAll(),
  );
  return (rows ?? []).reduce((sum, item) => sum + (item.size || item.blob?.size || 0), 0);
}

export async function getTotalStemBytes(): Promise<number> {
  const rows = await runTx<StoredStemsRecord[]>(STEMS_STORE, 'readonly', (tx) =>
    tx.objectStore(STEMS_STORE).getAll(),
  );
  return (rows ?? []).reduce(
    (sum, item) => sum + (item.byteSize ?? computeStemRecordBytes(item)),
    0,
  );
}
