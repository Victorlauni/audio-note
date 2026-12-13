import type { ProjectRecord } from '../types/project';

const DB_NAME = 'earlab-db';
const DB_VERSION = 1;
const PROJECTS_STORE = 'projects';
const MEDIA_STORE = 'media';

interface StoredMediaRecord {
  id: string;
  blob: Blob;
  size: number;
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

export async function deleteProject(id: string): Promise<void> {
  await runTx<void>([PROJECTS_STORE, MEDIA_STORE], 'readwrite', (tx) => {
    tx.objectStore(PROJECTS_STORE).delete(id);
    tx.objectStore(MEDIA_STORE).delete(id);
  });
}

export async function clearAllData(): Promise<void> {
  await runTx<void>([PROJECTS_STORE, MEDIA_STORE], 'readwrite', (tx) => {
    tx.objectStore(PROJECTS_STORE).clear();
    tx.objectStore(MEDIA_STORE).clear();
  });
}

export async function getTotalMediaBytes(): Promise<number> {
  const rows = await runTx<StoredMediaRecord[]>(MEDIA_STORE, 'readonly', (tx) =>
    tx.objectStore(MEDIA_STORE).getAll(),
  );
  return (rows ?? []).reduce((sum, item) => sum + (item.size || item.blob?.size || 0), 0);
}
