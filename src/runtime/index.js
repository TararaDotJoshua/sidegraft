// Starts the plugins inside T3 Code's page. Loaded beside T3 Code's own modules.
import { createCache } from "./cache.js";
import { createWatcher } from "./dom.js";
import { createLive } from "./live.js";
import { createManager } from "./manager.js";
import { SELECTORS } from "./selectors.js";
import { clearStarts, createSettings, createStorage, deletePluginData, leaveSafeMode, readDisabled, writeDisabled } from "./settings.js";
import { createT3 } from "./t3.js";
import { createUi, h } from "./ui.js";

/** T3 Code must be up this many checks in a row before a start counts as good. */
const HEALTHY_CHECKS = 3;
const HEALTHY_INTERVAL = 500;
/** Pages T3 Code shows without the rest of the app around them. */
const STANDALONE = new Set(["pair", "welcome", "connect", "connect-agent", "approve-agent", "guest"]);

const { build, safeMode, loaded: loadedEarly, live: early } = window.__sidegraft;
const states = new Map(build.plugins.map((plugin) => [plugin.id, { enabled: false, error: null, needsReload: false, dispose: null, turn: Promise.resolve() }]));
const settings = new Map(build.plugins.map((plugin) => [plugin.id, createSettings(plugin)]));
const find = (id) => build.plugins.find((plugin) => plugin.id === id);
const isEarly = (plugin) => plugin.early.scripts.length + plugin.early.styles.length > 0;

function report(id, error) {
  console.error(`[sidegraft] ${id ?? "runtime"}:`, error);
  const state = states.get(id);
  if (state) state.error = String(error?.message ?? error);
}

const watcher = createWatcher({ onError: report });
const live = createLive();
for (const text of early.waiting.splice(0)) live.receive(text);
early.receive = live.receive;
const t3 = createT3({ build, cache: createCache(), live });
const ui = createUi({ watcher, selectors: SELECTORS });

/** The object a plugin's activate() gets. Everything it sets up is undone when the plugin is turned off. */
function createApi(plugin, disposers, signal) {
  const own = (dispose) => {
    if (signal.aborted) dispose();
    else disposers.push(dispose);
    return dispose;
  };
  const guard = (work) => (...args) => {
    try {
      const result = work(...args);
      if (typeof result?.catch === "function") return result.catch((error) => report(plugin.id, error));
      return result;
    } catch (error) {
      report(plugin.id, error);
      return undefined;
    }
  };
  const mine = settings.get(plugin.id);
  return Object.freeze({
    h: (tag, props = {}, ...children) => h(tag, Object.fromEntries(Object.entries(props ?? {}).map(([name, value]) => [name, name.startsWith("on") && typeof value === "function" ? guard(value) : value])), ...children),
    plugin: Object.freeze({ id: plugin.id, name: plugin.name, version: plugin.version }),
    signal,
    t3,
    settings: { all: mine.all, get: mine.get, set: mine.set, onChange: (listener) => own(mine.onChange(guard(listener))) },
    storage: createStorage(plugin.id),
    onDispose: (dispose) => own(guard(dispose)),
    /** `target` is a name from t3.selectors or any CSS selector. */
    observe: (target, mount, { key } = {}) => own(watcher.watch({ owner: plugin.id, selector: Object.hasOwn(SELECTORS, target) ? SELECTORS[target] : target, mount, key })),
    onRoute: (listener) => own(watcher.onRoute(() => guard(listener)(t3.route()))),
    onThreadOpen(listener) {
      let last = null;
      const check = () => {
        const thread = t3.currentThread();
        const id = thread && `${thread.environmentId}/${thread.threadId}`;
        if (id !== last && thread) guard(listener)(thread);
        last = id;
      };
      own(watcher.onRoute(check));
      check();
    },
    listen(target, type, listener, options = {}) {
      const all = typeof options === "boolean" ? { capture: options } : options;
      target.addEventListener(type, guard(listener), { ...all, signal });
    },
    /** Runs now and then every `ms`, one run at a time, and not while T3 Code is hidden. */
    every(ms, work) {
      let busy = false;
      const run = async () => {
        if (busy || signal.aborted || document.hidden) return;
        busy = true;
        await guard(work)();
        busy = false;
      };
      const timer = setInterval(run, Math.max(250, ms));
      document.addEventListener("visibilitychange", run, { signal });
      own(() => clearInterval(timer));
      run();
    },
    addStyle(css) {
      const style = document.createElement("style");
      style.dataset.sidegraft = plugin.id;
      style.textContent = css;
      document.head.append(style);
      return own(() => style.remove());
    },
    url: (path) => new URL(plugin.base + String(path).replace(/^\/+/, ""), location.origin).href,
    toast: (message, { onAction, ...options } = {}) => own(ui.toast(message, { ...options, onAction: onAction && guard(onAction) })),
    addHeaderButton: ({ label, text, onClick }) => {
      const button = ui.headerButton({ owner: plugin.id, label, text, onClick: guard(onClick) });
      own(button.remove);
      return button;
    },
    addPanel: ({ title, render, onClose }) => own(ui.panel({ title, render: guard(render), onClose: onClose && guard(onClose) })),
  });
}

async function start(plugin) {
  const state = states.get(plugin.id);
  if (state.dispose) return;
  const disposers = [];
  const controller = new AbortController();
  state.error = null;
  state.dispose = () => {
    state.dispose = null;
    controller.abort();
    for (const dispose of disposers.reverse()) {
      try {
        dispose();
      } catch (error) {
        report(plugin.id, error);
      }
    }
  };
  for (const file of plugin.styles) {
    const link = Object.assign(document.createElement("link"), { rel: "stylesheet", href: `${plugin.base}${file}?v=${plugin.digest}` });
    link.dataset.sidegraft = plugin.id;
    document.head.append(link);
    disposers.push(() => link.remove());
  }
  if (!plugin.main) return;
  try {
    const module = await import(`${plugin.base}${plugin.main}?v=${plugin.digest}`);
    const activate = module.activate ?? module.default;
    if (typeof activate !== "function") throw new Error(`${plugin.main} does not export activate()`);
    const cleanup = await activate(createApi(plugin, disposers, controller.signal));
    if (typeof cleanup === "function") disposers.push(cleanup);
  } catch (error) {
    state.dispose?.();
    report(plugin.id, error);
  }
}

const host = {
  build,
  safeMode,
  staleVersion: null,
  stateOf: (id) => states.get(id),
  settingsOf: (id) => settings.get(id),
  /** One change at a time per plugin, so quick clicks end in the last state asked for. */
  setEnabled(id, enabled) {
    const plugin = find(id);
    const state = states.get(id);
    state.enabled = enabled;
    const others = readDisabled().filter((other) => other !== id);
    writeDisabled(enabled ? others : [...others, id]);
    // Code that ran before the page did cannot be taken back.
    if (isEarly(plugin)) state.needsReload = enabled !== loadedEarly.includes(id);
    state.turn = state.turn.then(() => (state.enabled ? start(plugin) : state.dispose?.()));
    return state.turn;
  },
  leaveSafeMode() {
    leaveSafeMode();
    location.reload();
  },
  deletePluginData() {
    // Turned off first, so that nothing is saved again on the way out.
    for (const state of states.values()) state.dispose?.();
    deletePluginData();
    location.reload();
  },
};

const style = Object.assign(document.createElement("link"), { rel: "stylesheet", href: `/sidegraft/runtime/style.css?v=${build.graftId.slice(0, 12)}` });
document.head.append(style);

const manager = createManager({ host, watcher });

if (safeMode) {
  ui.toast("Plugins are off: T3 Code did not finish starting several times in a row.", { action: "Show plugins", onAction: manager.open, duration: 0 });
} else {
  const disabled = new Set(readDisabled());
  for (const plugin of build.plugins) {
    const state = states.get(plugin.id);
    state.enabled = !disabled.has(plugin.id);
    if (state.enabled) state.turn = start(plugin);
  }
}

// innerText is empty for a page that is blank or hidden, and a frozen page never gets here.
// T3 Code's own error pages have text too, but not the app around it.
function isUp() {
  const app = document.querySelector(SELECTORS.app) ?? (STANDALONE.has(t3.route().page) ? document.getElementById("root") : null);
  return Boolean(app?.innerText.trim()) && !document.getElementById("boot-shell");
}
let shown = 0;
const health = setInterval(() => {
  shown = isUp() ? shown + 1 : 0;
  if (shown < HEALTHY_CHECKS) return;
  clearInterval(health);
  clearStarts();
}, HEALTHY_INTERVAL);

// The desktop app says which version it is; after an update this copy is older until the next sync.
Promise.resolve(window.desktopBridge?.getUpdateState?.()).then((update) => {
  const running = update?.currentVersion;
  if (!running || running === build.t3Version) return;
  host.staleVersion = running;
  manager.render();
  ui.toast(`This interface is from T3 Code ${build.t3Version}, but the app is now ${running}. To rebuild it, run "sidegraft sync" in a terminal.`, { duration: 0 });
}).catch(() => {});

/** For the browser console, and for tests. */
Object.defineProperty(window, "sidegraft", { value: Object.freeze({ open: manager.open, plugins: () => build.plugins.map(({ id }) => ({ id, enabled: states.get(id).enabled, error: states.get(id).error })) }) });
