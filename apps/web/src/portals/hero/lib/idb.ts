/**
 * Tiny IndexedDB key-value store (one object store, keyPath = `key`). Used by the
 * hero outbox because it must hold photo Blobs and survive reloads, app restarts
 * and low-storage evictions of localStorage. Falls back to memory when IndexedDB
 * is unavailable (some private modes) — the app keeps working, the queue just
 * does not survive a reload there.
 */
const DB_NAME = 'goturtle-hero';
const DB_VERSION = 1;

export interface KvStore<T> {
  all(): Promise<T[]>;
  put(value: T): Promise<void>;
  delete(key: string): Promise<void>;
  /** True when values survive a reload (IndexedDB available). */
  durable(): Promise<boolean>;
}

let opening: Promise<IDBDatabase | null> | null = null;

function open(stores: string[]): Promise<IDBDatabase | null> {
  if (!opening) {
    opening = new Promise((resolve) => {
      try {
        if (typeof indexedDB === 'undefined') return resolve(null);
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          for (const s of stores) if (!req.result.objectStoreNames.contains(s)) req.result.createObjectStore(s, { keyPath: 'key' });
        };
        req.onsuccess = () => {
          const db = req.result;
          // Another tab upgraded the schema: let it, and reopen next time.
          db.onversionchange = () => {
            db.close();
            opening = null;
          };
          resolve(db);
        };
        req.onerror = () => resolve(null);
        req.onblocked = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }
  return opening;
}

const done = (tx: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB write failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB write aborted'));
  });

/** All stores of the database must be declared up front (created on first open). */
const STORES = ['outbox'];

export function kvStore<T extends { key: string }>(name: (typeof STORES)[number]): KvStore<T> {
  const memory = new Map<string, T>();
  return {
    async all() {
      const db = await open(STORES);
      if (!db) return [...memory.values()];
      return new Promise<T[]>((resolve, reject) => {
        const req = db.transaction(name, 'readonly').objectStore(name).getAll();
        req.onsuccess = () => resolve(req.result as T[]);
        req.onerror = () => reject(req.error);
      });
    },
    async put(value) {
      const db = await open(STORES);
      if (!db) {
        memory.set(value.key, value);
        return;
      }
      const tx = db.transaction(name, 'readwrite');
      tx.objectStore(name).put(value);
      await done(tx);
    },
    async delete(key) {
      const db = await open(STORES);
      if (!db) {
        memory.delete(key);
        return;
      }
      const tx = db.transaction(name, 'readwrite');
      tx.objectStore(name).delete(key);
      await done(tx);
    },
    async durable() {
      return !!(await open(STORES));
    },
  };
}
