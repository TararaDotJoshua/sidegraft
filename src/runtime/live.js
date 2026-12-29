// What each thread's agent has done, kept up to date while it works.
//
// T3 Code saves an open thread every two minutes at most, and not while an agent works in it.
// So this starts from the newest whole copy, saved or just sent by the server, and adds the
// events that came after it. early.js hands over the messages T3 Code receives. They are only
// read: nothing is sent, held up or changed.
//
// T3 Code sometimes fetches a whole copy over HTTP instead. Those are not seen here, and what
// they brought is missing until T3 Code saves the thread.
const THREADS = 20;
const LISTS = {
  "run.created": "runs",
  "run.updated": "runs",
  "run-attempt.created": "attempts",
  "run-attempt.updated": "attempts",
  "provider-thread.updated": "providerThreads",
  "provider-turn.updated": "providerTurns",
  "context-transfer.created": "contextTransfers",
  "context-transfer.updated": "contextTransfers",
};
const list = (value) => (Array.isArray(value) ? value : []);
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

/** Only the parts a plugin can use, so that the rest of a long thread is not kept in memory. */
const partsOf = (projection) => ({
  thread: projection.thread ?? {},
  ...Object.fromEntries([...new Set(Object.values(LISTS))].map((name) => [name, list(projection[name])])),
  compactions: list(projection.visibleTurnItems).map((row) => row?.item).filter((item) => item?.type === "compaction"),
});

/** In a copy sent by the server, ids are numbers that point into a table beside it. */
function withIds(record, ids) {
  const real = (value) => (typeof value === "number" ? ids[value] : value);
  return Object.fromEntries(Object.entries(record).map(([key, value]) => {
    if (key === "id" || key.endsWith("Id")) return [key, real(value)];
    if (key.endsWith("Ids") && Array.isArray(value)) return [key, value.map(real)];
    return [key, value];
  }));
}

function unpack({ projection, ids }) {
  const parts = partsOf(projection);
  if (!Array.isArray(ids)) return parts;
  return Object.fromEntries(Object.entries(parts).map(([name, value]) => [name, Array.isArray(value) ? value.filter(isObject).map((record) => withIds(record, ids)) : withIds(value, ids)]));
}

/** An update leaves out what it does not change. T3 Code keeps the old value in the same two cases. */
function carryOver(name, before, next) {
  if (name === "runs" && next.output === undefined && before?.output !== undefined) return { ...next, output: before.output };
  if (name !== "providerTurns" || next.tokenUsage !== undefined || before?.tokenUsage === undefined) return next;
  // For OpenCode, a last report without a context size means a compaction has made the old one wrong.
  if (next.nativeTurnRef?.driver === "opencode" && next.completedAt !== null && next.turnTokenUsage !== undefined) return next;
  return { ...next, tokenUsage: before.tokenUsage };
}

/** The same rule T3 Code uses: this record only holds a place for a run that is still waiting. */
const isPlaceholder = ({ status, firstRunOrdinal, nativeThreadRef, providerSessionId }) => status === "not_loaded" && firstRunOrdinal === null && nativeThreadRef === null && providerSessionId === null;

export function createLive() {
  /** Thread id -> { base: { sequence, parts } or null, events: Map }. The least recently used goes first. */
  const threads = new Map();

  function use(threadId) {
    const entry = threads.get(threadId) ?? { base: null, events: new Map() };
    threads.delete(threadId);
    threads.set(threadId, entry);
    if (threads.size > THREADS) threads.delete(threads.keys().next().value);
    return entry;
  }

  function receiveCopy(item) {
    if (!isObject(item.projection) || typeof item.snapshotSequence !== "number") return;
    const parts = unpack(item);
    if (typeof parts.thread.id !== "string") return;
    // The server only sends this in place of everything before it.
    const entry = use(parts.thread.id);
    entry.base = { sequence: item.snapshotSequence, parts };
    entry.events.clear();
  }

  function receiveEvent({ sequence, event }) {
    const { type, threadId, payload } = event ?? {};
    if (typeof sequence !== "number" || typeof threadId !== "string" || !isObject(payload)) return;
    const name = type === "turn-item.updated" && payload.type === "compaction" ? "compactions" : type === "thread.provider-switched" ? "thread" : LISTS[type];
    if (!name) return;
    const { events } = use(threadId);
    // Only the newest version of each record matters.
    const id = `${name}:${payload.id}`;
    const before = events.get(id);
    if (before && before.sequence >= sequence) return;
    events.set(id, { sequence, type, name, payload: carryOver(name, before?.payload, payload) });
  }

  return {
    /** Takes one message as T3 Code received it. */
    receive(text) {
      let messages;
      try {
        messages = JSON.parse(text);
      } catch {
        return;
      }
      for (const message of Array.isArray(messages) ? messages : [messages]) {
        for (const item of list(message?.values)) {
          if (item?.kind === "snapshot") receiveCopy(item);
          else if (item?.kind === "event") receiveEvent(item);
        }
      }
    },
    /** Everything known about a thread's agent, given T3 Code's saved copy of it (or null). */
    state(threadId, saved) {
      if (!threads.has(threadId) && !saved?.projection) return null;
      const entry = use(threadId);
      const sequence = saved?.snapshotSequence ?? 0;
      if (saved?.projection && (!entry.base || sequence > entry.base.sequence)) entry.base = { sequence, parts: partsOf(saved.projection) };
      for (const [id, event] of entry.events) if (entry.base && event.sequence <= entry.base.sequence) entry.events.delete(id);

      const state = { complete: Boolean(entry.base), ...partsOf({}), ...entry.base?.parts };
      state.thread = { ...state.thread, id: threadId };
      for (const { type, name, payload } of [...entry.events.values()].sort((a, b) => a.sequence - b.sequence)) {
        if (name === "thread") {
          state.thread = payload;
          continue;
        }
        const at = state[name].findIndex(({ id }) => id === payload.id);
        const record = carryOver(name, state[name][at], payload);
        state[name] = at === -1 ? [...state[name], record] : state[name].with(at, record);
        if (type === "provider-thread.updated" && payload.appThreadId === threadId && !isPlaceholder(payload)) state.thread = { ...state.thread, activeProviderThreadId: payload.id };
      }
      // Rewinding a run takes its compactions out of the conversation too.
      const rewound = new Set(state.runs.filter(({ status }) => status === "rolled_back").map(({ id }) => id));
      state.compactions = state.compactions.filter(({ runId }) => !rewound.has(runId));
      return state;
    },
  };
}
