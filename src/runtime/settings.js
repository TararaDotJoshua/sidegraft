// Plugin settings and storage, in the page's localStorage under "sidegraft:<plugin>:".
const prefix = (id) => `sidegraft:${id}:`;

function read(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function write(key, value) {
  try {
    if (value === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false; // storage is full or blocked
  }
}

/** The value when it fits the setting's type, else the default. */
export function coerce(setting, value) {
  if (setting.type === "boolean") return typeof value === "boolean" ? value : setting.default;
  if (setting.type === "text") return typeof value === "string" ? value : setting.default;
  if (setting.type === "select") return setting.options.some((option) => option.value === value) ? value : setting.default;
  const number = typeof value === "number" && Number.isFinite(value) ? value : setting.default;
  return Math.min(setting.max ?? Infinity, Math.max(setting.min ?? -Infinity, number));
}

export function createSettings(plugin) {
  const key = `${prefix(plugin.id)}settings`;
  const listeners = new Set();
  const all = () => {
    const saved = read(key, {}) ?? {};
    return Object.fromEntries(plugin.settings.map((setting) => [setting.key, coerce(setting, saved[setting.key])]));
  };
  return {
    all,
    get: (name) => all()[name],
    set(name, value) {
      const setting = plugin.settings.find((candidate) => candidate.key === name);
      if (!setting) throw new Error(`${plugin.id} has no setting "${name}"`);
      write(key, { ...read(key, {}), [name]: coerce(setting, value) });
      const now = all();
      for (const listener of [...listeners]) listener(now);
    },
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export function createStorage(id) {
  const key = (name) => `${prefix(id)}data:${name}`;
  return {
    get: (name, fallback = null) => read(key(name), fallback),
    set: (name, value) => write(key(name), value),
    remove: (name) => write(key(name), undefined),
  };
}

const DISABLED = "sidegraft:disabled";
export const readDisabled = () => {
  const saved = read(DISABLED, []);
  return Array.isArray(saved) ? saved : [];
};
export const writeDisabled = (ids) => write(DISABLED, [...new Set(ids)]);

/** Forgets the settings and saved data of every plugin, also of ones that were removed. */
export function deletePluginData() {
  for (const key of Object.keys(localStorage)) if (/^sidegraft:[^:]+:(?:settings$|data:)/.test(key)) localStorage.removeItem(key);
}

export function clearStarts() {
  try {
    localStorage.removeItem("sidegraft:starts");
  } catch { /* nothing was counted either */ }
}

export function leaveSafeMode() {
  try {
    localStorage.removeItem("sidegraft:safe-mode");
    localStorage.removeItem("sidegraft:starts");
  } catch { /* safe mode needs storage to exist */ }
}
