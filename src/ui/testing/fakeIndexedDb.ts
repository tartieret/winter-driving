/**
 * A minimal in-memory IndexedDB for tests: only what `src/ui/idb.ts` uses (open with an upgrade,
 * one object store, get and put in a transaction, close, deleteDatabase), with switches to make it
 * fail the way browsers do. Events fire asynchronously, as in a browser. Not for production code.
 */

type Handler = ((event: { preventDefault?: () => void }) => void) | null;

class FakeRequest {
  result: unknown = undefined;
  error: DOMException | null = null;
  onsuccess: Handler = null;
  onerror: Handler = null;
  onupgradeneeded: Handler = null;
  onblocked: Handler = null;
}

function domError(name: string, message = name): DOMException {
  return new DOMException(message, name);
}

/** Copies a stored value the way structured clone does, for the values the tests store. */
function clone(value: unknown): unknown {
  return value instanceof ArrayBuffer ? value.slice(0) : structuredClone(value);
}

interface Database {
  version: number;
  stores: Map<string, Map<string, unknown>>;
}

class FakeDatabase {
  closed = false;
  onversionchange: (() => void) | null = null;
  onclose: (() => void) | null = null;
  readonly objectStoreNames = {
    contains: (name: string): boolean => this.data.stores.has(name),
  };

  constructor(
    readonly name: string,
    private readonly data: Database,
    private readonly factory: FakeIndexedDb,
  ) {}

  createObjectStore(name: string): void {
    this.data.stores.set(name, new Map());
  }

  close(): void {
    this.closed = true;
    this.factory.connections.delete(this);
  }

  transaction(storeName: string, mode: 'readonly' | 'readwrite'): FakeTransaction {
    if (this.closed) throw domError('InvalidStateError', 'The database connection is closing.');
    const store = this.data.stores.get(storeName);
    if (!store) throw domError('NotFoundError');
    return new FakeTransaction(store, mode, this.factory);
  }
}

class FakeTransaction {
  oncomplete: Handler = null;
  onabort: Handler = null;
  onerror: Handler = null;
  error: DOMException | null = null;
  private readonly pending: (() => void)[] = [];

  constructor(
    private readonly store: Map<string, unknown>,
    private readonly mode: 'readonly' | 'readwrite',
    private readonly factory: FakeIndexedDb,
  ) {
    setTimeout(() => this.finish(), 0);
  }

  objectStore(): {
    get: (key: string) => FakeRequest;
    put: (value: unknown, key: string) => FakeRequest;
  } {
    return {
      get: (key) => {
        const request = new FakeRequest();
        this.pending.push(() => {
          request.result = clone(this.store.get(key));
          request.onsuccess?.({});
        });
        return request;
      },
      put: (value, key) => {
        if (this.mode !== 'readwrite') throw domError('ReadOnlyError');
        const request = new FakeRequest();
        this.pending.push(() => {
          if (this.factory.quotaExceeded) {
            // Browsers succeed the request, then abort the transaction on commit.
            request.onsuccess?.({});
            this.error = domError('QuotaExceededError');
            return;
          }
          this.store.set(key, clone(value));
          request.onsuccess?.({});
        });
        return request;
      },
    };
  }

  private finish(): void {
    for (const run of this.pending) run();
    if (this.error) {
      this.onerror?.({});
      this.onabort?.({});
    } else {
      this.oncomplete?.({});
    }
  }
}

export class FakeIndexedDb {
  readonly databases = new Map<string, Database>();
  readonly connections = new Set<FakeDatabase>();
  /** `open` throws synchronously (IndexedDB blocked by the browser). */
  throwOnOpen = false;
  /** `open` fires an error event (Firefox's old private mode). */
  failOpen = false;
  /** Every put aborts its transaction with QuotaExceededError. */
  quotaExceeded = false;
  /** Open connections ignore `versionchange` (a stuck tab or an old build): deletes are blocked. */
  ignoreVersionChange = false;
  /** `open` fires `blocked` first (another tab holds an older version open), then succeeds. */
  blockOpen = false;
  /** `deleteDatabase` fires an error event (old private modes, where IndexedDB never works). */
  failDelete = false;

  open(name: string, version: number): FakeRequest {
    if (this.throwOnOpen) throw domError('SecurityError', 'The operation is insecure.');
    const request = new FakeRequest();
    if (this.blockOpen) setTimeout(() => request.onblocked?.({}), 0);
    setTimeout(() => {
      if (this.failOpen) {
        request.error = domError('InvalidStateError', 'A mutation operation was attempted.');
        request.onerror?.({});
        return;
      }
      let data = this.databases.get(name);
      if (data && data.version > version) {
        request.error = domError('VersionError');
        request.onerror?.({});
        return;
      }
      const upgrade = !data || data.version < version;
      if (!data) {
        data = { version, stores: new Map() };
        this.databases.set(name, data);
      }
      data.version = version;
      const db = new FakeDatabase(name, data, this);
      this.connections.add(db);
      request.result = db;
      if (upgrade) request.onupgradeneeded?.({});
      request.onsuccess?.({});
    }, 0);
    return request;
  }

  deleteDatabase(name: string): FakeRequest {
    const request = new FakeRequest();
    setTimeout(() => {
      if (this.failDelete) {
        request.error = domError('InvalidStateError', 'A mutation operation was attempted.');
        request.onerror?.({});
        return;
      }
      for (const db of [...this.connections]) {
        if (db.name === name && !this.ignoreVersionChange) db.onversionchange?.();
      }
      const open = [...this.connections].some((db) => db.name === name && !db.closed);
      if (open) {
        request.onblocked?.({});
        return;
      }
      this.databases.delete(name);
      request.onsuccess?.({});
    }, 0);
    return request;
  }

  /** The value stored under a key, for assertions and for planting corrupt data. */
  store(dbName: string, storeName: string): Map<string, unknown> | undefined {
    return this.databases.get(dbName)?.stores.get(storeName);
  }

  /** This fake, typed as the browser's factory. */
  asFactory(): IDBFactory {
    return this as unknown as IDBFactory;
  }
}
