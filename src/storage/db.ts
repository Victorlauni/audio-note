import type { StoredProjectAnalysis } from '../types/analysis';
import type { StoredProjectMidiTab } from '../types/midiTab';
import type { ProjectRecord } from '../types/project';
import { STEM_DISPLAY_ORDER, type StoredProjectStems } from '../types/stems';

const DB_NAME = 'earlab-db';
const DB_VERSION = 5;
const PROJECTS_STORE = 'projects';
const MEDIA_STORE = 'media';
const STEMS_STORE = 'stems';
const ANALYSIS_STORE = 'analysis';
const MIDITAB_STORE = 'miditab';
const MEDIA_SIZE_INDEX = 'size';
const STEMS_BYTES_INDEX = 'byteSize';

interface StoredMediaRecord {
  id: string;
  blob: Blob;
  size: number;
}

interface StoredStemsRecord extends StoredProjectStems {
  byteSize?: number;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      const upgradeTx = req.transaction;
      if (!db.objectStoreNames.contains(PROJECTS_STORE)) {
        db.createObjectStore(PROJECTS_STORE, { keyPath: 'id' });
      }
      const mediaStore = db.objectStoreNames.contains(MEDIA_STORE)
        ? upgradeTx?.objectStore(MEDIA_STORE)
        : db.createObjectStore(MEDIA_STORE, { keyPath: 'id' });
      if (mediaStore && !mediaStore.indexNames.contains(MEDIA_SIZE_INDEX)) {
        mediaStore.createIndex(MEDIA_SIZE_INDEX, MEDIA_SIZE_INDEX, { unique: false });
      }

      const stemsStore = db.objectStoreNames.contains(STEMS_STORE)
        ? upgradeTx?.objectStore(STEMS_STORE)
        : db.createObjectStore(STEMS_STORE, { keyPath: 'projectId' });
      if (stemsStore && !stemsStore.indexNames.contains(STEMS_BYTES_INDEX)) {
        stemsStore.createIndex(STEMS_BYTES_INDEX, STEMS_BYTES_INDEX, { unique: false });
      }

      if (!db.objectStoreNames.contains(ANALYSIS_STORE)) {
        db.createObjectStore(ANALYSIS_STORE, { keyPath: 'projectId' });
      }
      if (!db.objectStoreNames.contains(MIDITAB_STORE)) {
        db.createObjectStore(MIDITAB_STORE, { keyPath: 'projectId' });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onclose = () => {
        dbPromise = null;
      };
      db.onversionchange = () => {
        dbPromise = null;
        db.close();
      };
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error ?? new Error('Failed to open IndexedDB.'));
    };
  });

  return dbPromise;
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
          reject(err);
          return;
        }
        tx.oncomplete = () => {
          resolve((resultRequest ? resultRequest.result : undefined) as T);
        };
        tx.onerror = () => {
          reject(tx.error ?? new Error('IndexedDB transaction failed.'));
        };
        tx.onabort = () => {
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
  await runTx<void>([MEDIA_STORE, MIDITAB_STORE], 'readwrite', (tx) => {
    tx.objectStore(MEDIA_STORE).put(record);
    tx.objectStore(MIDITAB_STORE).delete(id);
  });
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

export async function saveProjectMidiTab(
  midiTab: StoredProjectMidiTab,
): Promise<void> {
  await runTx<IDBValidKey>(MIDITAB_STORE, 'readwrite', (tx) =>
    tx.objectStore(MIDITAB_STORE).put(midiTab),
  );
}

export async function getProjectMidiTab(
  projectId: string,
): Promise<StoredProjectMidiTab | null> {
  const row = await runTx<StoredProjectMidiTab | undefined>(
    MIDITAB_STORE,
    'readonly',
    (tx) => tx.objectStore(MIDITAB_STORE).get(projectId),
  );
  return row ?? null;
}

export async function deleteProjectMidiTab(projectId: string): Promise<void> {
  await runTx<void>(MIDITAB_STORE, 'readwrite', (tx) => {
    tx.objectStore(MIDITAB_STORE).delete(projectId);
  });
}

export async function deleteProject(id: string): Promise<void> {
  await runTx<void>(
    [PROJECTS_STORE, MEDIA_STORE, STEMS_STORE, ANALYSIS_STORE, MIDITAB_STORE],
    'readwrite',
    (tx) => {
      tx.objectStore(PROJECTS_STORE).delete(id);
      tx.objectStore(MEDIA_STORE).delete(id);
      tx.objectStore(STEMS_STORE).delete(id);
      tx.objectStore(ANALYSIS_STORE).delete(id);
      tx.objectStore(MIDITAB_STORE).delete(id);
    },
  );
}

export async function clearAllData(): Promise<void> {
  await runTx<void>(
    [PROJECTS_STORE, MEDIA_STORE, STEMS_STORE, ANALYSIS_STORE, MIDITAB_STORE],
    'readwrite',
    (tx) => {
      tx.objectStore(PROJECTS_STORE).clear();
      tx.objectStore(MEDIA_STORE).clear();
      tx.objectStore(STEMS_STORE).clear();
      tx.objectStore(ANALYSIS_STORE).clear();
      tx.objectStore(MIDITAB_STORE).clear();
    },
  );
}

async function sumNumericIndexKeys(
  storeName: string,
  indexName: string,
): Promise<number> {
  const db = await openDatabase();
  return new Promise<number>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    if (!store.indexNames.contains(indexName)) {
      resolve(0);
      return;
    }
    const req = store.index(indexName).openKeyCursor();
    let total = 0;
    req.onsuccess = () => {
      const cursor = req.result;
      if (cursor) {
        const val = Number(cursor.key);
        if (Number.isFinite(val)) total += val;
        cursor.continue();
      }
    };
    tx.oncomplete = () => resolve(total);
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB index sum failed.'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted.'));
  });
}

export async function getTotalMediaBytes(): Promise<number> {
  return sumNumericIndexKeys(MEDIA_STORE, MEDIA_SIZE_INDEX);
}

export async function getTotalStemBytes(): Promise<number> {
  return sumNumericIndexKeys(STEMS_STORE, STEMS_BYTES_INDEX);
}
