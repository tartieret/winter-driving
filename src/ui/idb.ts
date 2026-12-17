/**
 * A small promise wrapper over the parts of IndexedDB that storage uses (`src/ui/storage.ts`): one
 * database with one object store holding the last replay of each drill, keyed by drill id.
 *
 * Every function rejects instead of throwing, including when the browser throws synchronously
 * (IndexedDB blocked by the browser's privacy settings, a closed connection). The caller decides
 * what a failure means; storage falls back to memory for the session.
 */

/** Name of the app's IndexedDB database. `clearMyData` deletes it whole. */
export const REPLAY_DB_NAME = 'winter-driving';
/** Schema version of the database. Bump it, and handle the upgrade, to change the stores. */
export const REPLAY_DB_VERSION = 1;
/** The object store of last replays: key = drill id, value = the encoded record (ArrayBuffer). */
export const REPLAY_STORE = 'last-replays';

/** What deleting the database gave: done, or waiting for another tab to close its connection. */
export type DeleteOutcome = 'deleted' | 'blocked';

function failure(error: DOMException | null | undefined, what: string): Error {
  return error ?? new Error(`IndexedDB: ${what} failed`);
}

/**
 * Opens (and on first use creates) the replay database. `onClose` runs when the connection closes
 * without the app asking: another tab deletes or upgrades the database (the connection closes
 * itself so it never blocks that tab), or the browser drops it (the person cleared site data).
 */
export function openReplayDatabase(factory: IDBFactory, onClose: () => void): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = factory.open(REPLAY_DB_NAME, REPLAY_DB_VERSION);
    } catch (error) {
      reject(error);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(REPLAY_STORE)) db.createObjectStore(REPLAY_STORE);
    };
    let settled = false;
    // Another tab holds an older version open and does not close it (a stuck tab or an old build):
    // fail now so storage falls back to memory instead of waiting for that tab to close.
    request.onblocked = () => {
      settled = true;
      reject(new DOMException('the replay database is held open by another tab', 'BlockedError'));
    };
    request.onsuccess = () => {
      const db = request.result;
      if (settled) {
        db.close(); // Opened after all, once the caller had given up on it.
        return;
      }
      settled = true;
      db.onversionchange = () => {
        db.close();
        onClose();
      };
      db.onclose = onClose;
      resolve(db);
    };
    request.onerror = () => {
      settled = true;
      reject(failure(request.error, 'open'));
    };
  });
}

function transact(
  db: IDBDatabase,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let request: IDBRequest;
    let transaction: IDBTransaction;
    try {
      transaction = db.transaction(REPLAY_STORE, mode);
      request = run(transaction.objectStore(REPLAY_STORE));
    } catch (error) {
      reject(error);
      return;
    }
    // Resolve on completion, not on the request's success: a write is durable only then, and a
    // quota error aborts the transaction after the request itself succeeded. A failed request
    // aborts the transaction too (its error event is not prevented), so `onabort` covers both.
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(failure(transaction.error, 'transaction'));
  });
}

/** Reads the value stored for a drill id, or `undefined` when there is none. Unvalidated. */
export function getStoredReplay(db: IDBDatabase, drillId: string): Promise<unknown> {
  return transact(db, 'readonly', (store) => store.get(drillId));
}

/** Stores (or replaces) the value for a drill id. Resolves once the write is committed. */
export async function putStoredReplay(
  db: IDBDatabase,
  drillId: string,
  buffer: ArrayBuffer,
): Promise<void> {
  await transact(db, 'readwrite', (store) => store.put(buffer, drillId));
}

/**
 * Deletes the whole database. Resolves `blocked` when another tab keeps a connection open: the
 * deletion then completes as soon as that tab closes it (open connections of this app close
 * themselves on `versionchange`, so this happens only with a tab that is stuck or an old build).
 */
export function deleteReplayDatabase(factory: IDBFactory): Promise<DeleteOutcome> {
  return new Promise((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = factory.deleteDatabase(REPLAY_DB_NAME);
    } catch (error) {
      reject(error);
      return;
    }
    request.onsuccess = () => resolve('deleted');
    request.onblocked = () => resolve('blocked');
    request.onerror = () => reject(failure(request.error, 'delete'));
  });
}
