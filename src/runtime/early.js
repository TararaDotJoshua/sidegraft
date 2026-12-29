// Runs before any of T3 Code's own code. It decides which plugins may load, and
// writes the tags of the ones that must run first (browser-extension style).
//
// The crash guard: each page load is counted here, and the count is cleared once T3
// Code is showing something (index.js). After three loads in a row that never got that
// far, T3 Code starts without plugins, so a broken one cannot lock anyone out.
(() => {
  const build = __SIDEGRAFT_BUILD__;
  const DISABLED = "sidegraft:disabled";
  const STARTS = "sidegraft:starts";
  const SAFE = "sidegraft:safe-mode";
  let disabled = [];
  let safeMode = false;
  try {
    const saved = JSON.parse(localStorage.getItem(DISABLED) ?? "[]");
    if (Array.isArray(saved)) disabled = saved.filter((id) => typeof id === "string");
    const starts = (Number(localStorage.getItem(STARTS)) || 0) + 1;
    localStorage.setItem(STARTS, String(starts));
    if (starts > 3) localStorage.setItem(SAFE, "1");
    safeMode = localStorage.getItem(SAFE) === "1";
  } catch {
    // No usable storage: every plugin loads, and there is nothing to count.
  }
  const loaded = [];
  const live = { waiting: [], receive: null };
  Object.defineProperty(window, "__sidegraft", { value: { build, disabled, safeMode, loaded, live } });
  if (safeMode) return;

  // Reads along with what T3 Code's server sends about agents (live.js). The socket T3 Code
  // gets is an ordinary one, with one more listener. Most messages stop at the first test.
  const ABOUT_AGENTS = /"type":"(?:provider-(?:thread|turn)\.updated|run(?:-attempt)?\.(?:created|updated)|context-transfer\.(?:created|updated)|thread\.provider-switched|compaction)"|"projection":\{/;
  const readAlong = () => {
    let begun = "";
    return ({ data }) => {
      if (typeof data !== "string") return;
      // A large message comes in parts. All but the last start with this character.
      if (data.startsWith("\u001e")) {
        begun += data.slice(1);
        return;
      }
      const message = begun + data;
      begun = "";
      if (!ABOUT_AGENTS.test(message)) return;
      // After T3 Code has had its turn, so that this never delays it.
      if (live.receive) setTimeout(() => live.receive(message));
      else if (live.waiting.length < 200) live.waiting.push(message);
    };
  };
  if (typeof window.WebSocket === "function") {
    window.WebSocket = new Proxy(window.WebSocket, {
      construct(target, args, newTarget) {
        const socket = Reflect.construct(target, args, newTarget);
        socket.addEventListener("message", readAlong());
        return socket;
      },
    });
  }

  const escape = (url) => url.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  let tags = "";
  for (const plugin of build.plugins) {
    if (disabled.includes(plugin.id)) continue;
    const version = `?v=${plugin.digest}`;
    for (const file of plugin.early.styles) tags += `<link rel="stylesheet" href="${escape(plugin.base + file + version)}">`;
    for (const file of plugin.early.scripts) tags += `<script src="${escape(plugin.base + file + version)}"></script>`;
    if (plugin.early.styles.length || plugin.early.scripts.length) loaded.push(plugin.id);
  }
  if (tags) document.write(tags);
})();
