const BUSY = 'button, a, input, textarea, [role="button"], [role="menuitem"], [data-thread-item], .sidegraft-panel, .usage-strip';

export function activate(api) {
  const { selectors } = api.t3;
  api.listen(document, "dblclick", (event) => {
    if (event.button !== 0 || !(event.target instanceof Element)) return;
    if (!event.target.closest(selectors.sidebarContent) || event.target.closest(BUSY)) return;
    // The pen icon finds the button in every language T3 Code is translated to.
    const button = document.querySelector(`${selectors.sidebar} .lucide-square-pen`)?.closest('button[data-slot="sidebar-menu-button"]');
    if (!button) return api.toast("T3 Code's New thread button was not found.");
    getSelection()?.removeAllRanges();
    button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, shiftKey: api.settings.get("sameProject") }));
  });
}
