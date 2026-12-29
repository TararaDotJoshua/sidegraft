/** Called when the plugin is turned on. Everything set up through `api` is undone when it is turned off. */
export function activate(api) {
  api.addHeaderButton({
    label: "Say hello",
    text: "👋",
    onClick: () => api.toast(`${api.settings.get("greeting")} from ${api.plugin.name}`),
  });
}
