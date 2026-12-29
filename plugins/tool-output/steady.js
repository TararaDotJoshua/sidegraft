// Opening something in the conversation makes it taller. T3 Code expects a person to have
// clicked, so it stops following the reply and holds on to the clicked row. This keeps the
// conversation where it was instead: at its end if it was there, or at what is being read.
const FRESH = 500; // ms T3 Code gets to put a conversation it just opened in place
const REST = 250; // ms without the user scrolling
const HOLD = 600; // ms that rows may take to reach their size
const AT_END = 40; // px; T3 Code's own limit
const STILL = 3; // frames without a change in height

export function createSteady(api) {
  const { selectors } = api.t3;
  const views = new Map();
  let busy = false;

  const isAtEnd = (view) => view.scrollHeight - view.scrollTop - view.clientHeight <= AT_END;

  /** What must not move: the end, or the row at the top of the view. */
  function anchor(view, state) {
    if (state.atEnd || isAtEnd(view)) return { end: true };
    const { top, bottom } = view.getBoundingClientRect();
    const row = [...view.querySelectorAll(selectors.timelineRow)].map((element) => ({ id: element.dataset.timelineRowId, box: element.getBoundingClientRect() })).filter(({ box }) => box.bottom > top + 1 && box.top < bottom).sort((a, b) => a.box.top - b.box.top)[0];
    return row ? { id: row.id, top: row.box.top } : null;
  }

  function hold(view, state) {
    if (!state.hold) return;
    const held = state.hold;
    const { end, id, top, until } = held;
    if (end) {
      held.still = view.scrollHeight === held.height ? held.still + 1 : 0;
      held.height = view.scrollHeight;
      // T3 Code follows the reply again when the view scrolls down to its very end, so once the
      // new rows have their size, take one small step back for the next frame to undo.
      if (held.still === STILL) view.scrollTop -= 2;
      else if (view.scrollHeight - view.scrollTop - view.clientHeight > 1) view.scrollTop = view.scrollHeight;
    } else {
      const row = view.querySelector(`[data-timeline-row-id="${CSS.escape(id)}"]`);
      const moved = row ? row.getBoundingClientRect().top - top : 0;
      if (Math.abs(moved) > 1) view.scrollTop += moved;
    }
    if ((performance.now() > until && !(end && held.still < STILL && performance.now() < until + HOLD)) || !view.isConnected || api.signal.aborted) state.hold = null;
    else requestAnimationFrame(() => hold(view, state));
  }

  function flush(view, state) {
    state.timer = null;
    if (api.signal.aborted || !view.isConnected) return;
    const wait = Math.max(state.openedAt + FRESH, state.scrolledAt + REST) - performance.now();
    if (wait > 0) {
      state.timer = setTimeout(flush, wait, view, state);
      return;
    }
    const changes = state.queue.splice(0).filter(({ control }) => control.isConnected);
    if (!changes.length) return;
    const running = Boolean(state.hold);
    state.hold ??= anchor(view, state);
    busy = true;
    try {
      for (const { work } of changes) work();
    } finally {
      busy = false;
    }
    if (!state.hold) return;
    state.hold.until = performance.now() + HOLD;
    if (!running) requestAnimationFrame(() => hold(view, state));
  }

  // One conversation can take over the element of another, so the page's address is part of the key.
  api.observe("timeline", (view) => {
    const state = { openedAt: performance.now(), scrolledAt: 0, atEnd: false, at: view.scrollTop, queue: [], timer: null, hold: null };
    views.set(view, state);
    const taken = () => {
      state.scrolledAt = performance.now();
      state.atEnd = false;
      state.hold = null;
    };
    // New text puts the end out of reach for a moment. Only moving up means leaving it.
    const moved = () => {
      if (isAtEnd(view)) state.atEnd = true;
      else if (view.scrollTop < state.at - 2) state.atEnd = false;
      state.at = view.scrollTop;
    };
    view.addEventListener("scroll", moved, { passive: true });
    const events = ["wheel", "touchmove", "pointerdown", "keydown"];
    for (const type of events) view.addEventListener(type, taken, { passive: true });
    return () => {
      for (const type of events) view.removeEventListener(type, taken);
      view.removeEventListener("scroll", moved);
      clearTimeout(state.timer);
      state.hold = null;
      views.delete(view);
    };
  }, { key: () => location.href });

  return {
    /** True while changes are being made, so their clicks can be told from the user's. */
    get busy() {
      return busy;
    },
    /** Runs `work` once the conversation around `control` is at rest. */
    change(control, work) {
      const view = control.closest(selectors.timeline);
      const state = views.get(view);
      if (!state) return;
      state.queue.push({ control, work });
      state.timer ??= setTimeout(flush, 0, view, state);
    },
  };
}
