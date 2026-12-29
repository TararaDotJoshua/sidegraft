import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { beforeEach, test } from "node:test";
import { JSDOM } from "jsdom";
import { createCache } from "../src/runtime/cache.js";
import { createWatcher } from "../src/runtime/dom.js";
import { coerce, createSettings, createStorage, deletePluginData } from "../src/runtime/settings.js";
import { createLive } from "../src/runtime/live.js";
import { PROBES, SELECTORS } from "../src/runtime/selectors.js";
import { createT3, parseRoute } from "../src/runtime/t3.js";
import { h } from "../src/runtime/ui.js";

const wait = (ms) => new Promise((done) => setTimeout(done, ms));
let win;
beforeEach(() => {
  win = new JSDOM("<!doctype html><body></body>", { url: "http://localhost/", pretendToBeVisual: true }).window;
  globalThis.localStorage = win.localStorage;
});

async function early(plugins, storage = {}, prepare = () => {}) {
  const source = (await readFile(new URL("../src/runtime/early.js", import.meta.url), "utf8")).replace("__SIDEGRAFT_BUILD__", () => JSON.stringify({ plugins }));
  const written = [];
  const dom = new JSDOM("<!doctype html>", { url: "http://localhost/", runScripts: "outside-only" });
  for (const [key, value] of Object.entries(storage)) dom.window.localStorage.setItem(key, value);
  dom.window.document.write = (text) => written.push(text);
  prepare(dom.window);
  dom.window.eval(source);
  return { window: dom.window, state: dom.window.__sidegraft, tags: written.join(""), storage: dom.window.localStorage };
}
const PLUGIN = { id: "a", base: "/sidegraft/plugins/a/", digest: "d1", early: { scripts: ["x.js"], styles: ["x.css"] } };

test("early: loads early files of plugins that are on", async () => {
  const on = await early([PLUGIN]);
  assert.equal(on.tags, '<link rel="stylesheet" href="/sidegraft/plugins/a/x.css?v=d1"><script src="/sidegraft/plugins/a/x.js?v=d1"></script>');
  assert.deepEqual([...on.state.loaded], ["a"]);
  assert.equal((await early([PLUGIN], { "sidegraft:disabled": '["a"]' })).tags, "");
  assert.notEqual((await early([PLUGIN], { "sidegraft:disabled": "not json" })).state, undefined);
});

test("early: three starts that never finished turn plugins off", async () => {
  assert.equal((await early([PLUGIN], { "sidegraft:starts": "2" })).state.safeMode, false);
  const { state, tags, storage } = await early([PLUGIN], { "sidegraft:starts": "3" });
  assert.equal(state.safeMode, true);
  assert.equal(tags, "");
  assert.equal(storage.getItem("sidegraft:safe-mode"), "1");
});

test("early: reads along with agent news, and T3 Code gets the same socket and messages", async () => {
  const install = (window) => {
    window.WebSocket = class WebSocket extends window.EventTarget {
      static OPEN = 1;
      constructor(...args) {
        super();
        this.args = args;
      }
      emit(data) {
        this.dispatchEvent(new window.MessageEvent("message", { data }));
      }
    };
    window.Original = window.WebSocket;
  };
  const news = '{"_tag":"Chunk","values":[{"kind":"event","event":{"type":"provider-turn.updated"}}]}';
  const { window, state } = await early([], {}, install);
  const socket = new window.WebSocket("ws://x", ["p"]);
  assert.ok(socket instanceof window.Original && socket instanceof window.WebSocket);
  assert.deepEqual([window.WebSocket.OPEN, socket.args], [1, ["ws://x", ["p"]]]);
  const received = [];
  socket.onmessage = undefined;
  socket.addEventListener("message", ({ data }) => received.push(data));
  // Words in a message are escaped, so quoting T3 Code's own terms does not count as news.
  const quoted = JSON.stringify({ text: news });
  for (const data of [news, quoted, '{"kind":"text-delta"}', new ArrayBuffer(4)]) socket.emit(data);
  assert.equal(received.length, 4);
  assert.deepEqual([...state.live.waiting], [news]);
  // A large message comes in parts, and the telling words may be split between two of them.
  socket.emit(`\u001e${news.slice(0, 60)}`);
  new window.WebSocket("ws://y").emit(quoted);
  socket.emit(`\u001e${news.slice(60, 70)}`);
  socket.emit(news.slice(70));
  assert.deepEqual([...state.live.waiting], [news, news]);
  const later = [];
  state.live.receive = (data) => later.push(data);
  socket.emit(news);
  assert.deepEqual(later, []);
  await wait(20);
  assert.deepEqual(later, [news]);
  const safe = await early([], { "sidegraft:safe-mode": "1" }, install);
  assert.equal(safe.window.WebSocket, safe.window.Original);
});

test("watcher: mounts once per element, cleans up, and survives a throwing plugin", async () => {
  const errors = [];
  const watcher = createWatcher({ doc: win.document, win, onError: (owner, error) => errors.push([owner, error.message]) });
  const log = [];
  const stop = watcher.watch({ owner: "p", selector: ".row", mount: (element) => { log.push(`+${element.id}`); return () => log.push(`-${element.id}`); } });
  watcher.watch({ owner: "bad", selector: ".row", mount: () => { throw new Error("boom"); } });
  win.document.body.innerHTML = '<p class="row" id="1"></p>';
  await wait(200);
  win.document.body.insertAdjacentHTML("beforeend", '<p class="row" id="2"></p>');
  await wait(200);
  win.document.getElementById("1").remove();
  await wait(200);
  stop();
  assert.deepEqual(log, ["+1", "+2", "-1", "-2"]);
  assert.deepEqual(errors, [["bad", "boom"], ["bad", "boom"]]);
  assert.throws(() => watcher.watch({ owner: "p", selector: "((", mount() {} }));
  watcher.stop();
});

test("watcher: an async mount that fails is reported, and one that outlives its element is cleaned up", async () => {
  const errors = [];
  const log = [];
  const watcher = createWatcher({ doc: win.document, win, onError: (owner, error) => errors.push([owner, error.message]) });
  win.document.body.innerHTML = "<p></p><b></b>";
  watcher.watch({ owner: "bad", selector: "b", mount: async () => { throw new Error("late"); } });
  watcher.watch({ owner: "slow", selector: "p", mount: async () => { await wait(150); return () => log.push("cleaned"); } });
  win.document.querySelector("p").remove();
  await wait(300);
  assert.deepEqual([errors, log], [[["bad", "late"]], ["cleaned"]]);
  watcher.stop();
});

test("watcher: a key that throws is reported once, and holds up nobody else", async () => {
  const errors = [];
  const watcher = createWatcher({ doc: win.document, win, onError: (owner, error) => errors.push([owner, error.message]) });
  const seen = [];
  watcher.watch({ owner: "bad", selector: ".row", key: (element) => { if (!element.id) throw new Error("no id"); return element.id; }, mount: (element) => { seen.push(`bad ${element.id}`); } });
  watcher.watch({ owner: "good", selector: ".row", mount: (element) => { seen.push(`good ${element.id}`); } });
  win.document.body.innerHTML = '<p class="row"></p>';
  await wait(120);
  win.document.body.append(win.document.createElement("i"));
  await wait(120);
  assert.deepEqual(errors, [["bad", "no id"]]);
  assert.deepEqual(seen, ["good "]);
  win.document.querySelector(".row").id = "x";
  await wait(120);
  assert.deepEqual(seen, ["good ", "bad x"]);
  watcher.stop();
});

test("watcher: notices attributes, but not styles", async () => {
  const watcher = createWatcher({ doc: win.document, win, onError: assert.fail });
  win.document.body.innerHTML = '<p aria-expanded="false"></p>';
  const row = win.document.querySelector("p");
  const log = [];
  watcher.watch({ owner: "p", selector: '[aria-expanded="true"]', mount: () => { log.push("open"); return () => log.push("closed"); } });
  let checks = 0;
  watcher.watch({ owner: "p", selector: "p", key: () => { checks += 1; }, mount() {} });
  row.setAttribute("aria-expanded", "true");
  await wait(120);
  row.setAttribute("aria-expanded", "false");
  await wait(120);
  assert.deepEqual(log, ["open", "closed"]);
  const before = checks;
  row.style.top = "1px";
  await wait(120);
  assert.equal(checks, before);
  watcher.stop();
});

test("selectors: sidegraft doctor would notice each one disappearing", () => {
  for (const [name, selector] of Object.entries(SELECTORS)) assert.ok(PROBES.some((probe) => selector.includes(probe)), name);
});

test("elements in a side chat belong to its thread", () => {
  win.location.hash = "#/env/main";
  win.document.body.innerHTML = '<i id="a"></i><div data-side-chat-pane="side"><i id="b"></i></div>';
  const t3 = createT3({ doc: win.document, win, build: {}, cache: {} });
  assert.deepEqual(t3.threadOf(win.document.getElementById("a")), { environmentId: "env", threadId: "main" });
  assert.deepEqual(t3.threadOf(win.document.getElementById("b")), { environmentId: "env", threadId: "side" });
  win.document.body.innerHTML = '<div data-side-chat-pane="true"><i id="c"></i></div><i id="a"></i>';
  assert.equal(t3.threadOf(win.document.getElementById("c")), null, "a pane that does not name its thread");
  win.location.hash = "#/settings/chat";
  assert.equal(t3.threadOf(win.document.getElementById("a")), null);
});

test("h: styles by either name", () => {
  globalThis.document = win.document;
  const element = h("i", { class: "x", style: { fontSize: "12px", "line-height": "2", "--gap": "3px" } }, "text");
  assert.equal(element.style.fontSize, "12px");
  assert.equal(element.style.lineHeight, "2");
  assert.equal(element.style.getPropertyValue("--gap"), "3px");
  delete globalThis.document;
});

test("watcher: reports route changes, and a key that changed on a reused element", async () => {
  const watcher = createWatcher({ doc: win.document, win, onError: assert.fail });
  let routes = 0;
  watcher.onRoute(() => { routes += 1; });
  const log = [];
  win.document.body.innerHTML = '<p data-id="a"></p>';
  const row = win.document.querySelector("p");
  watcher.watch({ owner: "p", selector: "p", key: (element) => element.dataset.id, mount: (element) => { log.push(element.dataset.id); } });
  win.location.hash = "#/env/thread";
  row.dataset.id = "b";
  await wait(200);
  assert.equal(routes, 1);
  assert.deepEqual(log, ["a", "b"]);
  watcher.stop();
});

test("routes: desktop hashes and web paths", () => {
  const at = (hash, pathname = "/") => parseRoute({ hash, pathname });
  assert.deepEqual(at("#/env/mcp:1").thread, { environmentId: "env", threadId: "mcp:1" });
  assert.deepEqual(at("", "/env/a%20b").thread, { environmentId: "env", threadId: "a b" });
  assert.equal(at("#/settings/appearance").thread, null);
  assert.equal(at("#/settings/appearance").page, "settings");
  assert.equal(at("").page, "home");
  assert.equal(at("#/env/%E0%A4%A").thread.threadId, "%E0%A4%A");
});

test("settings: defaults, limits, and saved values that no longer fit", () => {
  const plugin = { id: "p", settings: [{ key: "n", type: "number", default: 5, min: 1, max: 9 }, { key: "s", type: "select", default: "a", options: [{ value: "a" }, { value: "b" }] }] };
  const settings = createSettings(plugin);
  const seen = [];
  settings.onChange((all) => seen.push(all.n));
  settings.set("n", 100);
  assert.deepEqual(settings.all(), { n: 9, s: "a" });
  assert.deepEqual(seen, [9]);
  localStorage.setItem("sidegraft:p:settings", '{"n":"x","s":"gone"}');
  assert.deepEqual(settings.all(), { n: 5, s: "a" });
  localStorage.setItem("sidegraft:p:settings", "{broken");
  assert.equal(settings.get("n"), 5);
  assert.throws(() => settings.set("nope", 1), /no setting/);
  assert.equal(coerce({ type: "boolean", default: true }, "false"), true);
  const storage = createStorage("p");
  storage.set("x", { a: 1 });
  assert.deepEqual([storage.get("x"), createStorage("q").get("x", "none")], [{ a: 1 }, "none"]);
});

test("deleting plugin data leaves T3 Code's own, and which plugins are off", () => {
  for (const key of ["sidegraft:notes:data:env/a", "sidegraft:p:settings", "sidegraft:disabled", "t3code:theme"]) localStorage.setItem(key, "[]");
  deletePluginData();
  assert.deepEqual(Object.keys(win.localStorage).sort(), ["sidegraft:disabled", "t3code:theme"]);
});

/** Just enough IndexedDB for one-shot reads. */
function fakeDatabase(stores) {
  const later = (result) => { const request = {}; queueMicrotask(() => { request.result = result; request.onsuccess(); }); return request; };
  let open = 0;
  return {
    opened: () => open,
    databases: async () => (stores ? [{ name: "t3code:connection-runtime" }] : []),
    open: () => { open += 1; return later({ close: () => { open -= 1; }, objectStoreNames: { contains: (name) => name in stores }, transaction: (name, mode) => { assert.equal(mode, "readonly"); return { objectStore: () => ({ get: (key) => later(stores[name][key]), getAll: () => later(Object.values(stores[name])) }) }; } }); },
  };
}

test("cache: reads packed and plain threads, once per saved version", async () => {
  const pack = async (projection, sequence) => ({ head: `{"snapshotSequence":${sequence}`, gzip: new Uint8Array(await new Response(new Blob([JSON.stringify({ snapshot: { projection } })]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer()) });
  const stores = { thread: { "e:t": await pack({ n: 1 }, 1), "e:u": JSON.stringify({ snapshot: { projection: { n: 9 } } }) }, "server-config": { e: JSON.stringify({ environmentId: "e", config: { a: 1 } }), bad: "{" } };
  const idb = fakeDatabase(stores);
  const cache = createCache({ idb });
  const thread = { environmentId: "e", threadId: "t" };
  const first = await cache.thread(thread);
  assert.deepEqual(first, { n: 1 });
  assert.equal(await cache.thread(thread), first);
  stores.thread["e:t"] = await pack({ n: 2 }, 2);
  assert.deepEqual(await cache.thread(thread), { n: 2 });
  assert.deepEqual(await cache.thread({ environmentId: "e", threadId: "u" }), { n: 9 });
  assert.equal(await cache.thread({ environmentId: "e", threadId: "none" }), null);
  assert.deepEqual(await cache.servers(), [{ environmentId: "e", config: { a: 1 } }]);
  assert.equal(idb.opened(), 0);
});

test("cache: never creates T3 Code's database, and shrugs off what it does not know", async () => {
  const none = fakeDatabase(null);
  assert.equal(await createCache({ idb: none }).thread({ environmentId: "e", threadId: "t" }), null);
  assert.equal(none.opened(), 0);
  const odd = createCache({ idb: fakeDatabase({ thread: { "e:t": 42 } }) });
  assert.equal(await odd.thread({ environmentId: "e", threadId: "t" }), null);
  assert.deepEqual(await odd.servers(), []);
});

const event = (sequence, type, payload, threadId = "t") => ({ kind: "event", sequence, event: { threadId, type, payload } });
const chunk = (...values) => JSON.stringify({ _tag: "Chunk", requestId: 1, values });

test("live: newer events are put into the saved copy, older ones are not", () => {
  const live = createLive();
  const usage = { usedTokens: 50 };
  const saved = { snapshotSequence: 10, projection: { thread: { id: "t", activeProviderThreadId: "p1", title: "x" }, runs: [{ id: "r1", status: "running", output: "kept" }], providerTurns: [{ id: "u1", tokenUsage: { usedTokens: 1 } }], visibleTurnItems: [{ item: { id: "c1", type: "compaction" } }, { item: { id: "m", type: "assistant_message" } }] } };
  assert.equal(live.state("t", null), null);
  assert.deepEqual(live.state("t", saved).compactions, [{ id: "c1", type: "compaction" }]);
  live.receive(chunk(event(9, "run.updated", { id: "r1", status: "queued" }), event(11, "run.created", { id: "r2", status: "running" }), event(12, "provider-turn.updated", { id: "u2", tokenUsage: usage })));
  // A later update of the turn does not repeat its tokens.
  live.receive(chunk(event(13, "provider-turn.updated", { id: "u2", status: "completed" }), event(14, "turn-item.updated", { id: "c2", type: "compaction", runId: "r2" }), event(15, "turn-item.updated", { id: "m2", type: "assistant_message" }), event(16, "provider-thread.updated", { id: "p2", appThreadId: "t", status: "idle" }), event(17, "provider-turn.updated", { id: "u1", status: "completed" }), event(18, "run.updated", { id: "r1", status: "completed" }, "other")));
  const state = live.state("t", saved);
  assert.deepEqual(state.runs, [{ id: "r1", status: "running", output: "kept" }, { id: "r2", status: "running" }]);
  assert.deepEqual(state.providerTurns, [{ id: "u1", status: "completed", tokenUsage: { usedTokens: 1 } }, { id: "u2", status: "completed", tokenUsage: usage }]);
  assert.deepEqual(state.compactions.map(({ id }) => id), ["c1", "c2"]);
  assert.deepEqual(state.thread, { id: "t", activeProviderThreadId: "p2", title: "x" });
  assert.equal(saved.projection.runs.length, 1, "the saved copy is left alone");
  live.receive(chunk(event(19, "run.updated", { id: "r1", status: "completed" }), event(20, "run.updated", { id: "r2", status: "rolled_back" })));
  assert.equal(live.state("t", saved).runs[0].output, "kept");
  assert.deepEqual(live.state("t", saved).compactions.map(({ id }) => id), ["c1"], "a rewound run takes its compaction along");
  // T3 Code deletes its copy of a thread that grows too large. What was in it still counts.
  assert.equal(live.state("t", null).runs.length, 2);
  assert.deepEqual(live.state("t", { ...saved, snapshotSequence: 30 }).runs, saved.projection.runs);
});

test("live: OpenCode's last report can take a turn's token count away", () => {
  const live = createLive();
  const saved = { snapshotSequence: 1, projection: { thread: { id: "t" }, providerTurns: [{ id: "u", tokenUsage: { usedTokens: 90 } }] } };
  live.receive(chunk(event(2, "provider-turn.updated", { id: "u", nativeTurnRef: { driver: "opencode" }, completedAt: "2026-01-01T00:00:00Z", turnTokenUsage: {} })));
  assert.equal(live.state("t", saved).providerTurns[0].tokenUsage, undefined);
});

test("live: a whole copy from the server replaces what was known, with its ids restored", () => {
  const live = createLive();
  const saved = { snapshotSequence: 10, projection: { thread: { id: "t", activeProviderThreadId: "p1" }, runs: [{ id: "r1" }] } };
  live.receive(chunk(event(900, "run.updated", { id: "r1", status: "running" })));
  const projection = { thread: { id: 0, activeProviderThreadId: 1 }, runs: [{ id: 2, status: "completed", ordinal: 1 }], providerTurns: [{ id: 3, providerThreadId: 1, runAttemptId: null, tokenUsage: { usedTokens: 7 } }], visibleTurnItems: [{ position: 0, sourceItemId: 4, item: { id: 4, type: "compaction", runId: 2, itemIds: [4] } }] };
  live.receive(chunk({ kind: "snapshot", snapshotSequence: 500, projection, ids: ["t", "p2", "r2", "u2", "c2"] }));
  const state = live.state("t", saved);
  assert.equal(state.complete, true);
  assert.deepEqual(state.thread, { id: "t", activeProviderThreadId: "p2" });
  assert.deepEqual(state.runs, [{ id: "r2", status: "completed", ordinal: 1 }]);
  assert.deepEqual(state.providerTurns, [{ id: "u2", providerThreadId: "p2", runAttemptId: null, tokenUsage: { usedTokens: 7 } }]);
  assert.deepEqual(state.compactions, [{ id: "c2", type: "compaction", runId: "r2", itemIds: ["c2"] }]);
  live.receive(chunk(event(501, "run.created", { id: "r3" })));
  assert.deepEqual(live.state("t", saved).runs.map(({ id }) => id), ["r2", "r3"]);
  // The list of threads comes in a message of the same kind.
  live.receive(chunk({ kind: "snapshot", snapshot: { projects: [] } }, { kind: "snapshot", snapshotSequence: 1, projection: null }));
});

test("live: works without a copy, forgets old threads, and shrugs off nonsense", () => {
  const live = createLive();
  for (const text of ["{", "null", "[]", '{"values":3}', '{"values":[null,{"kind":"event"}]}', chunk({ kind: "event", sequence: 1, event: { type: "run.created", threadId: "t", payload: null } })]) live.receive(text);
  assert.equal(live.state("t", null), null);
  live.receive(`[${chunk(event(1, "run.created", { id: "r" }))}]`);
  const state = live.state("t", null);
  assert.deepEqual([state.complete, state.runs, state.thread], [false, [{ id: "r" }], { id: "t" }]);
  // A place held for a run that is still waiting does not make its agent the active one.
  live.receive(chunk(event(2, "provider-thread.updated", { id: "p", appThreadId: "t", status: "not_loaded", firstRunOrdinal: null, nativeThreadRef: null, providerSessionId: null })));
  assert.deepEqual(live.state("t", null).thread, { id: "t" });
  for (let i = 0; i < 20; i += 1) live.receive(chunk(event(3, "run.created", { id: "r" }, `t${i}`)));
  assert.equal(live.state("t", null), null);
});
