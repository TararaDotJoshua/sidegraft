// Watching T3 Code's page without getting in React's way.
//
// React owns T3 Code's elements, so Sidegraft only puts its own next to them and never moves
// or removes one of T3 Code's. A streaming answer changes the page many times a second: such
// changes are gathered, and one pass a moment later checks every watch.
const INTERVAL = 80;
/** The key of an element whose key function threw. It is tried again, and reported only once. */
const NO_KEY = Symbol("no key");

export function createWatcher({ doc = document, win = window, onError }) {
  const watches = new Set();
  const routeListeners = new Set();
  let timer = null;
  let route = null;
  const readRoute = () => win.location.pathname + win.location.hash;

  function release(watch, element) {
    const entry = watch.mounted.get(element);
    watch.mounted.delete(element);
    try {
      entry?.cleanup?.();
    } catch (error) {
      onError(watch.owner, error);
    }
  }

  function keyOf(watch, element) {
    try {
      return watch.key?.(element);
    } catch (error) {
      if (watch.mounted.get(element)?.key !== NO_KEY) onError(watch.owner, error);
      return NO_KEY;
    }
  }

  function checkWatch(watch) {
    const matches = new Set(doc.querySelectorAll(watch.selector));
    const keys = new Map([...matches].map((element) => [element, keyOf(watch, element)]));
    for (const [element, entry] of [...watch.mounted]) {
      if (!matches.has(element) || keys.get(element) !== entry.key) release(watch, element);
    }
    for (const element of matches) {
      if (!watches.has(watch)) return;
      if (watch.mounted.has(element)) continue;
      const entry = { key: keys.get(element), cleanup: null };
      watch.mounted.set(element, entry);
      if (entry.key === NO_KEY) continue;
      try {
        const cleanup = watch.mount(element);
        if (typeof cleanup === "function") entry.cleanup = cleanup;
        else if (typeof cleanup?.then === "function") settle(watch, element, entry, cleanup);
      } catch (error) {
        onError(watch.owner, error);
      }
    }
  }

  /** An async mount may finish after its element has gone. Its cleanup runs then. */
  async function settle(watch, element, entry, mounting) {
    try {
      const cleanup = await mounting;
      if (typeof cleanup !== "function") return;
      if (watch.mounted.get(element) === entry) entry.cleanup = cleanup;
      else cleanup();
    } catch (error) {
      onError(watch.owner, error);
    }
  }

  function check() {
    timer = null;
    const now = readRoute();
    if (now !== route) {
      route = now;
      for (const listener of [...routeListeners]) listener();
    }
    for (const watch of [...watches]) checkWatch(watch);
  }

  const schedule = () => {
    timer ??= win.setTimeout(check, INTERVAL);
  };

  // Styles change on every frame of a scroll or animation, and no selector should depend on them.
  const observer = new win.MutationObserver((records) => {
    if (timer === null && records.some(({ attributeName }) => attributeName !== "style")) schedule();
  });
  observer.observe(doc.documentElement, { childList: true, subtree: true, attributes: true });
  win.addEventListener("popstate", schedule);
  win.addEventListener("hashchange", schedule);
  win.navigation?.addEventListener?.("currententrychange", schedule);
  route = readRoute();

  return {
    /** Calls `mount(element)` for every match, now and later. What it returns runs when the element goes away. */
    watch({ owner, selector, mount, key }) {
      doc.querySelector(selector); // an invalid selector should fail here, in the plugin's own call
      const watch = { owner, selector, mount, key, mounted: new Map() };
      watches.add(watch);
      checkWatch(watch);
      return () => {
        if (!watches.delete(watch)) return;
        for (const element of [...watch.mounted.keys()]) release(watch, element);
      };
    },
    onRoute(listener) {
      routeListeners.add(listener);
      return () => routeListeners.delete(listener);
    },
    schedule,
    flush: check,
    stop() {
      observer.disconnect();
      if (timer !== null) win.clearTimeout(timer);
    },
  };
}
