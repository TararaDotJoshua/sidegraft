import { createSteady } from "./steady.js";

const FOLD = '[data-timeline-row-kind="turn-fold"]';
const DONE = '[data-timeline-row-kind="work-toggle"]';
const LIVE = '[data-timeline-row-kind="work-live"]';
/** The one furthest down. T3 Code reuses row elements, so their order in the page means nothing. */
const lowest = (elements) => [...elements].sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).at(-1);
const button = (row) => `${row} button[aria-expanded]`;

export function activate(api) {
  const { selectors } = api.t3;
  // Each fold, group and call is opened once. After that it is the user's: closing it, or
  // scrolling away and back, changes nothing.
  const seen = new Set();
  const steady = createSteady(api);
  const rowId = (control) => control.closest(selectors.timelineRow)?.dataset.timelineRowId;

  function open(control, id = null) {
    if (id && seen.has(id)) return;
    steady.change(control, () => {
      if (id && seen.has(id)) return;
      if (id) seen.add(id);
      if (control.getAttribute("aria-expanded") === "false") control.click();
    });
  }

  // T3 Code gives every running group the same row id, and a finished one a new id. So when the
  // user closes a running group, that is remembered until its finished row turns up.
  let closedLive = false;
  api.listen(document, "click", (event) => {
    if (steady.busy || !(event.target instanceof Element)) return;
    const control = event.target.closest("[aria-expanded]");
    const row = control?.closest(selectors.timelineRow);
    if (!row) return;
    if (row.matches(LIVE)) closedLive = control.getAttribute("aria-expanded") === "true";
    else if (row.matches(`${FOLD}, ${DONE}`)) seen.add(rowId(control));
  }, { capture: true });

  /** Whether a fold belongs to the newest turn of its conversation. */
  async function isLatest(row) {
    const thread = api.t3.threadOf(row);
    const runs = (thread && (await api.t3.agent(thread))?.runs) ?? [];
    const newer = (run) => runs.some(({ startedAt, status, ordinal }) => startedAt && status !== "rolled_back" && ordinal > run.ordinal);
    const saved = runs.find(({ id }) => row.dataset.timelineRowId === `turn-fold:${id}`);
    if (saved && newer(saved)) return false;
    // Not every run may be known. The page shows the rest, but only of what is near the screen.
    return lowest(row.closest(selectors.timeline)?.querySelectorAll(`${FOLD}, ${selectors.userMessage}`) ?? []) === row;
  }

  api.observe(button(FOLD), async (control) => {
    const which = api.settings.get("finished");
    if (which === "none" || seen.has(rowId(control))) return;
    if (which === "all" || (await isLatest(control.closest(FOLD)))) open(control, rowId(control));
  });
  // Before the running ones: a group that has just finished settles whether it was closed by hand.
  api.observe(button(DONE), (control) => {
    const id = rowId(control);
    if (closedLive && !seen.has(id) && lowest(control.closest(selectors.timeline).querySelectorAll(button(DONE))) === control) {
      closedLive = false;
      seen.add(id);
    }
    open(control, id);
  });
  api.observe(button(LIVE), (control) => {
    if (!closedLive) open(control);
  });
  api.observe(`${selectors.toolCall} > [role="button"][aria-expanded]`, (control) => {
    const call = control.parentElement;
    if (call.dataset.v2ItemType !== "reasoning" || api.settings.get("thinking")) open(control, call.dataset.workEntryId);
  });
}
