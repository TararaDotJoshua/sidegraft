import { limitRows } from "./limits.js";

const level = (used) => (used === null || used < 75 ? "ok" : used < 90 ? "high" : "full");

export function activate(api) {
  const { h } = api;
  const strips = new Set();
  let servers = [];

  function row({ name, windows }) {
    const showUsed = api.settings.get("show") === "used";
    return h("div", { class: "usage-strip-row" }, h("span", { class: "usage-strip-name", title: name }, name),
      windows.map(({ label, used, resetsAt }) => {
        const when = resetsAt ? new Date(resetsAt).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" }) : null;
        const shown = showUsed ? used : 100 - used;
        const value = used === null ? "–" : `${shown}%`;
        const title = used === null ? `${label}: reset since T3 Code last checked` : `${label}: ${value} ${showUsed ? "used" : "left"}${when ? `, resets ${when}` : ""}`;
        return h("span", { class: "usage-strip-limit", "data-level": level(used), role: "img", "aria-label": title, title },
          h("span", { class: "usage-strip-bar" }, h("i", { style: { width: `${used === null ? 0 : shown}%` } })), value);
      }));
  }

  function paint(strip) {
    const rows = limitRows(servers, { models: api.settings.get("models") });
    strip.hidden = rows.length === 0;
    strip.replaceChildren(...rows.map(row));
  }

  api.observe("sidebarFooter", (footer) => {
    const strip = h("div", { class: "usage-strip", role: "group", "aria-label": "Provider usage limits" });
    footer.prepend(strip);
    strips.add(strip);
    paint(strip);
    return () => {
      strips.delete(strip);
      strip.remove();
    };
  });
  api.settings.onChange(() => strips.forEach(paint));
  api.every(5000, async () => {
    servers = await api.t3.cache.servers();
    strips.forEach(paint);
  });
}
