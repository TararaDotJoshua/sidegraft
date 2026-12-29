// The plugin manager: a dialog that lists plugins with their switches and settings.
// Opened from T3 Code's settings sidebar or with Cmd+Shift+U (Ctrl+Shift+U on Windows and Linux),
// which T3 Code does not use itself.
import { h } from "./ui.js";
import { SELECTORS } from "./selectors.js";

function control(setting, settings) {
  const value = settings.get(setting.key);
  const save = (next) => settings.set(setting.key, next);
  const id = `sidegraft-setting-${Math.random().toString(36).slice(2)}`;
  let input;
  if (setting.type === "boolean") input = h("input", { id, type: "checkbox", checked: value, onChange: (event) => save(event.target.checked) });
  else if (setting.type === "select") {
    input = h("select", { id, onChange: (event) => save(event.target.value) }, setting.options.map((option) => h("option", { value: option.value }, option.label)));
    input.value = value;
  } else if (setting.type === "number") {
    input = h("input", { id, type: "number", value: String(value), min: setting.min, max: setting.max, step: setting.step, onChange: (event) => {
      if (event.target.value !== "") save(Number(event.target.value));
      event.target.value = String(settings.get(setting.key));
    } });
  } else input = h("input", { id, type: "text", value, placeholder: setting.placeholder, onChange: (event) => save(event.target.value) });
  return h("div", { class: "sidegraft-setting" },
    h("label", { for: id }, setting.label, setting.description && h("small", {}, setting.description)), input);
}

export function createManager({ host, watcher }) {
  let dialog = null;

  function pluginCard(plugin) {
    const state = host.stateOf(plugin.id);
    const settings = host.settingsOf(plugin.id);
    const toggle = h("input", { type: "checkbox", role: "switch", "aria-label": `Turn ${plugin.name} on or off`, checked: state.enabled, disabled: host.safeMode, onChange: async (event) => {
      await host.setEnabled(plugin.id, event.target.checked);
      render();
    } });
    return h("article", { class: "sidegraft-plugin", "data-plugin": plugin.id },
      h("div", { class: "sidegraft-plugin-head" },
        h("div", {}, h("strong", {}, plugin.name), h("span", { class: "sidegraft-muted" }, ` ${plugin.version}${plugin.author ? ` · ${plugin.author}` : ""}${plugin.license ? ` · ${plugin.license}` : ""}`)), toggle),
      plugin.description && h("p", { class: "sidegraft-muted" }, plugin.description),
      state.error && h("p", { class: "sidegraft-error" }, `${state.dispose ? "Had an error" : "Stopped working"}: ${state.error}`),
      state.needsReload && h("p", {}, "Takes effect after a reload. ", h("button", { type: "button", class: "sidegraft-button", onClick: () => location.reload() }, "Reload now")),
      state.enabled && plugin.settings.length > 0 && h("div", { class: "sidegraft-settings" }, plugin.settings.map((setting) => control(setting, settings))));
  }

  function render() {
    if (!dialog) return;
    const { build } = host;
    const scrolled = dialog.querySelector(".sidegraft-list")?.scrollTop ?? 0;
    const focused = document.activeElement?.closest?.(".sidegraft-plugin-head") && document.activeElement.closest(".sidegraft-plugin").dataset.plugin;
    const erase = h("button", { type: "button", class: "sidegraft-button", onClick: () => {
      if (erase.dataset.sure) return host.deletePluginData();
      erase.dataset.sure = "yes";
      erase.textContent = "Really delete them?";
    } }, "Delete notes and settings");
    dialog.replaceChildren(
      h("header", {}, h("h2", { id: "sidegraft-title" }, "Plugins"), h("button", { type: "button", class: "sidegraft-icon-button", "aria-label": "Close", onClick: () => dialog.close() }, "×")),
      h("div", { class: "sidegraft-list" },
        host.safeMode && h("p", { class: "sidegraft-warning" }, "Plugins are off because T3 Code did not finish starting several times in a row. ", h("button", { type: "button", class: "sidegraft-button", onClick: () => host.leaveSafeMode() }, "Turn plugins back on")),
        host.staleVersion && h("p", { class: "sidegraft-warning" }, "Run ", h("code", {}, "sidegraft sync"), ` in a terminal to rebuild this interface. It is out of date: made from T3 Code ${build.t3Version}, while the app is now ${host.staleVersion}.`),
        build.missingProbes.length > 0 && h("p", { class: "sidegraft-warning" }, `This T3 Code version changed parts Sidegraft relies on (${build.missingProbes.join(", ")}). Some plugins may do nothing until Sidegraft is updated.`),
        build.plugins.map(pluginCard),
        build.plugins.length === 0 && h("p", {}, "No plugins yet. In a terminal, run ", h("code", {}, "sidegraft list"), ".")),
      h("footer", { class: "sidegraft-muted" }, h("span", {}, `Sidegraft ${build.sidegraft} on T3 Code ${build.t3Version}. Unofficial, not made by T3 Tools.`), erase));
    // The switch that was just used is a new element now. The keyboard stays on it.
    if (focused) dialog.querySelector(`[data-plugin="${focused}"] [role="switch"]`)?.focus({ preventScroll: true });
    dialog.querySelector(".sidegraft-list").scrollTop = scrolled;
  }

  function open() {
    if (!dialog?.isConnected) {
      dialog = h("dialog", { class: "sidegraft-dialog", "aria-labelledby": "sidegraft-title", onClick: (event) => { if (event.target === dialog) dialog.close(); } });
      // T3 Code's shortcuts must not fire while typing in a setting.
      dialog.addEventListener("keydown", (event) => event.stopPropagation());
      document.body.append(dialog);
    }
    render();
    if (!dialog.open) dialog.showModal();
  }

  const isMac = /Mac/.test(navigator.platform);
  window.addEventListener("keydown", (event) => {
    if (event.code !== "KeyU" || !event.shiftKey || event.altKey) return;
    if (event.metaKey !== isMac || event.ctrlKey === isMac) return;
    event.preventDefault();
    event.stopPropagation();
    if (dialog?.open) dialog.close();
    else open();
  }, true);

  // An entry in T3 Code's settings sidebar, shaped like the one above it.
  watcher.watch({
    owner: null,
    selector: `${SELECTORS.settingsLink}[data-settings-section="/settings/appearance"]`,
    mount(link) {
      const item = link.closest("li");
      if (!item) return undefined;
      const button = h("button", { type: "button", class: link.className, "data-slot": link.getAttribute("data-slot"), "data-size": link.getAttribute("data-size"), "data-sidebar": link.getAttribute("data-sidebar"), onClick: open });
      button.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 4h6v6H4zM4 14h6v6H4zM14 14h6v6h-6zM17 3.5v7M13.5 7h7"/></svg><span class="truncate max-md:sr-only">Plugins</span>';
      const entry = h("li", { class: item.className, "data-slot": item.getAttribute("data-slot"), "data-sidegraft": "settings-link", role: item.getAttribute("role") }, button);
      item.after(entry);
      return () => entry.remove();
    },
  });

  return { open, render };
}
