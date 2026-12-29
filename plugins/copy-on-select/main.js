export function activate(api) {
  const timeline = (node) => (node instanceof Element ? node : node?.parentElement)?.closest(api.t3.selectors.timeline);
  const now = () => {
    const selection = getSelection();
    return [selection?.anchorNode, selection?.anchorOffset, selection?.focusNode, selection?.focusOffset, selection?.toString() ?? ""];
  };
  let before = null; // the selection when the button went down in the conversation
  let dismiss = null;

  api.listen(document, "pointerdown", (event) => {
    const selecting = event.button === 0 && timeline(event.target) && !event.target.closest('button, a, input, textarea, [role="button"]');
    before = selecting ? now() : null;
  }, { capture: true });
  // A click after the drag can still change the selection, so read it once that has settled.
  api.listen(document, "pointerup", () => {
    if (!before) return;
    const old = before;
    before = null;
    setTimeout(async () => {
      const selected = now();
      const [start, , , , text] = selected;
      // A click that leaves an older selection standing did not select anything.
      if (api.signal.aborted || !text.trim() || !timeline(start) || selected.every((part, index) => part === old[index])) return;
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        return api.toast("The browser did not allow copying.");
      }
      if (!api.settings.get("confirm")) return;
      dismiss?.();
      dismiss = api.toast("Copied", { duration: 1200 });
    }, 0);
  }, { capture: true });
}
