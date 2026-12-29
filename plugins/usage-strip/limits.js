// Turns T3 Code's saved provider statuses into the rows of the strip.

/** Limits that count for one model or provider only. Claude marks those by their id. */
const isForOneModel = (driver, { id, modelIds, providerIds }) => Boolean(modelIds?.length || providerIds?.length || (driver === "claudeAgent" && String(id).startsWith("seven_day_")));

const loginOf = ({ driver, auth }) => (auth?.email ? `${driver}:${auth.email.trim().toLowerCase()}` : null);

/** The account a provider uses, so the same one on two computers is recognised, or null. */
function accountOf(provider, workspaces) {
  const login = loginOf(provider);
  if (login) {
    // Not every computer reports the workspace. With only one known, that must be it.
    const known = workspaces.get(login) ?? new Set();
    return `${login}:${provider.auth.workspaceId ?? (known.size === 1 ? [...known][0] : "")}`;
  }
  const { credentialFingerprint } = provider.usageLimits;
  return credentialFingerprint ? `${provider.driver}:credential:${credentialFingerprint}` : null;
}

/** [{ key, name, windows: [{ label, used, resetsAt }] }]. `used` is null once a window has reset. */
export function limitRows(servers, { models = false, now = Date.now() } = {}) {
  const rows = new Map();
  const workspaces = new Map(); // login -> workspace ids
  for (const provider of servers.flatMap(({ config }) => config?.providers ?? [])) {
    const login = provider && loginOf(provider);
    if (login && provider.auth.workspaceId) workspaces.set(login, (workspaces.get(login) ?? new Set()).add(provider.auth.workspaceId));
  }
  for (const { environmentId, config } of servers) {
    for (const provider of config?.providers ?? []) {
      const limits = provider?.usageLimits;
      if (provider?.enabled === false || !Array.isArray(limits?.windows)) continue;
      const windows = limits.windows.flatMap((window) => {
        if (typeof window?.usedPercent !== "number") return [];
        if (!models && isForOneModel(provider.driver, window)) return [];
        const over = window.resetsAt && Date.parse(window.resetsAt) <= now;
        return [{ label: String(window.label ?? window.kind ?? ""), used: over ? null : Math.round(window.usedPercent), resetsAt: window.resetsAt ?? null }];
      });
      if (!windows.length) continue;
      // The same account on two machines is one row, from whichever machine asked last.
      const key = accountOf(provider, workspaces) ?? `${environmentId}:${provider.instanceId}`;
      const checkedAt = Date.parse(limits.checkedAt) || 0;
      if (rows.has(key) && rows.get(key).checkedAt >= checkedAt) continue;
      rows.set(key, { key, name: provider.displayName ?? provider.instanceId, checkedAt, windows });
    }
  }
  return [...rows.values()].sort((a, b) => a.name.localeCompare(b.name));
}
