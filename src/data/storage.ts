/** Almacén clave-valor sobre IndexedDB. Si el navegador lo bloquea, la aplicación sigue sin caché. */
const STORES = ["areas", "models", "session"] as const;
type Store = (typeof STORES)[number];

let opening: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("tfg-sim", 1);
    request.onupgradeneeded = () => STORES.forEach((s) => request.result.createObjectStore(s));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return opening;
}

async function run<T>(store: Store, mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  try {
    const db = await open();
    return await new Promise<T>((resolve, reject) => {
      const request = op(db.transaction(store, mode).objectStore(store));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } catch (e) {
    console.warn("Almacén local no disponible", e);
    return undefined;
  }
}

export const storage = {
  get: <T>(store: Store, key: string) => run<T>(store, "readonly", (s) => s.get(key)),
  all: async <T>(store: Store) => (await run<T[]>(store, "readonly", (s) => s.getAll())) ?? [],
  set: (store: Store, key: string, value: unknown) => run(store, "readwrite", (s) => s.put(value, key)),
  remove: (store: Store, key: string) => run(store, "readwrite", (s) => s.delete(key)),
};
