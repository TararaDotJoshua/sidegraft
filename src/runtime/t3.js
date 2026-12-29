// What plugins can learn about T3 Code, read from the page. Read-only.
import { SELECTORS } from "./selectors.js";

const PAGES = new Set(["draft", "settings", "usage", "issues", "pull-requests", "workflows", "new", "linked", "pair", "welcome", "connect", "guest", "projects", "threads", "wrapped", "connect-agent", "approve-agent"]);
const decode = (part) => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};

/** The desktop app routes in the hash, the web app in the path. */
export function parseRoute(location) {
  const path = (location.hash.startsWith("#/") ? location.hash.slice(1) : location.pathname).split(/[?#]/)[0];
  const parts = path.split("/").filter(Boolean).map(decode);
  const thread = parts.length === 2 && !PAGES.has(parts[0]) ? { environmentId: parts[0], threadId: parts[1] } : null;
  return { path, page: thread ? "thread" : parts[0] ?? "home", thread };
}

export function createT3({ doc = document, win = window, build, cache: { snapshot, ...cache }, live }) {
  const messageOf = (element) => ({
    id: element.getAttribute("data-message-id"),
    role: element.getAttribute("data-message-role"),
    element,
    text: () => (element.querySelector(SELECTORS.markdown) ?? element).textContent ?? "",
  });
  const currentThread = () => parseRoute(win.location).thread;
  return {
    /** The T3 Code version this interface came from. */
    version: build.t3Version,
    selectors: SELECTORS,
    route: () => parseRoute(win.location),
    /** { environmentId, threadId } of the open thread, or null. */
    currentThread,
    /** The thread an element belongs to: the open one, or a side chat beside it. Null if unknown. */
    threadOf(element) {
      const open = currentThread();
      const pane = element.closest(SELECTORS.sidePane);
      if (!open || !pane) return open;
      // Some panes do not say which thread they show. It is not the open one.
      const threadId = pane.getAttribute("data-side-chat-pane");
      return threadId && threadId !== "true" ? { environmentId: open.environmentId, threadId } : null;
    },
    /** Messages currently in the page. T3 Code only renders the part of a long thread near the screen. */
    messages: () => [...doc.querySelectorAll(SELECTORS.message)].map(messageOf),
    messageOf,
    /**
     * What a thread's agent has done, up to date while it works: { complete, thread, runs, attempts,
     * providerThreads, providerTurns, contextTransfers, compactions }, or null. `complete` is false when
     * only what happened since the page loaded is known. See live.js.
     */
    agent: async (thread) => live.state(thread.threadId, await snapshot(thread)),
    /** Data T3 Code keeps in this browser: thread({ environmentId, threadId }) and servers(). See cache.js. */
    cache,
  };
}
