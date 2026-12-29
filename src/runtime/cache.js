// Read-only access to the copy of its data T3 Code keeps in this browser (IndexedDB).
//
// T3 Code saves the open thread every two minutes at most, and not while an agent works in
// it, so this trails the screen. It keeps no copy of a thread larger than about 4 MB.
// Nothing is requested from the server.
// The format belongs to T3 Code and can change; every reader returns null when it does
// not recognise what it finds.
const DATABASE = "t3code:connection-runtime";

const done = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

/** Opens T3 Code's database for one read. Never creates it, and never holds up an upgrade. */
async function read(idb, store, work) {
  try {
    const known = await idb.databases();
    if (!known.some(({ name }) => name === DATABASE)) return null;
    const database = await done(idb.open(DATABASE));
    database.onversionchange = () => database.close();
    try {
      if (!database.objectStoreNames.contains(store)) return null;
      return await work(database.transaction(store, "readonly").objectStore(store));
    } finally {
      database.close();
    }
  } catch {
    return null;
  }
}

async function unpack(record) {
  if (typeof record === "string") return JSON.parse(record);
  if (typeof record?.head !== "string" || !(record.gzip instanceof Uint8Array)) return null;
  const text = await new Response(new Blob([record.gzip]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
  return JSON.parse(text);
}

export function createCache({ idb = globalThis.indexedDB } = {}) {
  const unpacked = new Map(); // the last few, since a side chat is read beside its thread
  /** { snapshotSequence, projection } as T3 Code saved it, or null. */
  async function snapshot({ environmentId, threadId }) {
    const key = `${environmentId}:${threadId}`;
    const record = await read(idb, "thread", (store) => done(store.get(key)));
    if (!record) return null;
    const head = typeof record === "string" ? record : record.head;
    const known = unpacked.get(key);
    if (known && known.head === head) return known.saved;
    const saved = (await unpack(record).catch(() => null))?.snapshot ?? null;
    unpacked.delete(key);
    unpacked.set(key, { head, saved });
    if (unpacked.size > 3) unpacked.delete(unpacked.keys().next().value);
    return saved;
  }
  return {
    snapshot,
    /** The saved copy of a thread, or null. The same object comes back until T3 Code saves a newer one. */
    thread: async (thread) => (await snapshot(thread))?.projection ?? null,
    /** The saved configuration of every connected machine: [{ environmentId, config }]. */
    async servers() {
      const records = (await read(idb, "server-config", (store) => done(store.getAll()))) ?? [];
      return records.flatMap((record) => {
        try {
          const { environmentId, config } = JSON.parse(record);
          return config && typeof config === "object" ? [{ environmentId, config }] : [];
        } catch {
          return [];
        }
      });
    },
  };
}
