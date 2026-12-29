export function activate(api) {
  const keyOf = (thread) => `${thread.environmentId}/${thread.threadId}`;
  const read = (thread) => api.storage.get(keyOf(thread), "");
  let close = null;

  const button = api.addHeaderButton({ label: "Note", text: "Note", onClick: () => (close ? close() : open()) });
  function mark() {
    const thread = api.t3.currentThread();
    const has = Boolean(thread && read(thread));
    button.update({ text: has ? "Note •" : "Note", label: has ? "Open this thread's note" : "Write a note for this thread" });
  }

  function open() {
    const thread = api.t3.currentThread();
    if (!thread) return api.toast("Open a thread first.");
    const closePanel = api.addPanel({
      title: "Note",
      onClose: () => { close = null; },
      render(body) {
        const text = api.h("textarea", { class: "thread-note", rows: 8, "aria-label": "Note for this thread", placeholder: "Only you can see this.", value: read(thread) });
        text.addEventListener("input", () => {
          const value = text.value;
          const saved = value.trim() ? api.storage.set(keyOf(thread), value) : api.storage.remove(keyOf(thread));
          if (!saved) api.toast("This note could not be saved: the browser's storage is full.");
          mark();
        });
        // T3 Code's shortcuts must not fire while typing.
        text.addEventListener("keydown", (event) => { if (event.key !== "Escape") event.stopPropagation(); });
        body.append(text);
        requestAnimationFrame(() => text.focus());
      },
    });
    close = closePanel;
  }

  api.onRoute(() => {
    close?.();
    mark();
  });
  mark();
}
