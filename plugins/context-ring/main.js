import { contextUsage, percentOf, shortTokens } from "./usage.js";

const SVG = "http://www.w3.org/2000/svg";
const LENGTH = 2 * Math.PI * 6;

function ring() {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  for (const name of ["track", "fill"]) {
    const circle = document.createElementNS(SVG, "circle");
    for (const [key, value] of Object.entries({ cx: 8, cy: 8, r: 6, class: name })) circle.setAttribute(key, value);
    svg.append(circle);
  }
  svg.lastChild.setAttribute("stroke-dasharray", LENGTH);
  return svg;
}

export function activate(api) {
  const meters = new Set();
  /** Thread -> { used, max }, or null while nothing is known. */
  const known = new Map();
  const keyOf = (thread) => thread && `${thread.environmentId}/${thread.threadId}`;

  function paint(meter) {
    const usage = known.get(keyOf(api.t3.threadOf(meter)));
    meter.hidden = !usage;
    if (!usage) return;
    const percent = percentOf(usage);
    const tokens = `${shortTokens(usage.used)}${usage.max ? ` of ${shortTokens(usage.max)}` : ""} tokens`;
    const label = `Context: ${percent === null ? "" : `${percent}% used, `}${tokens}`;
    meter.title = label;
    meter.setAttribute("aria-label", label);
    meter.dataset.level = percent === null || percent < api.settings.get("warnAt") ? "ok" : percent >= 95 ? "full" : "high";
    meter.querySelector(".fill").setAttribute("stroke-dashoffset", LENGTH * (1 - (percent ?? 0) / 100));
    meter.lastChild.textContent = percent === null ? shortTokens(usage.used) : api.settings.get("percent") ? `${percent}%` : "";
  }

  async function refresh() {
    const threads = new Map([...meters].map((meter) => api.t3.threadOf(meter)).filter(Boolean).map((thread) => [keyOf(thread), thread]));
    for (const [key, thread] of threads) known.set(key, contextUsage(await api.t3.agent(thread)));
    meters.forEach(paint);
  }

  api.observe("composerFooter", (footer) => {
    const meter = api.h("span", { class: "context-ring", role: "img" }, ring(), api.h("span"));
    footer.insertBefore(meter, footer.querySelector(":scope > [data-chat-composer-actions]"));
    meters.add(meter);
    paint(meter);
    refresh();
    return () => {
      meters.delete(meter);
      meter.remove();
    };
  });
  api.onRoute(() => {
    meters.forEach(paint);
    return refresh();
  });
  api.settings.onChange(() => meters.forEach(paint));
  api.every(2000, refresh);
}
