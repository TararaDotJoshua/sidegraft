# Writing plugins

```sh
sidegraft new my-plugin      # makes ./my-plugin and links it
sidegraft sync --watch       # rebuilds on every save; T3 Code reloads by itself
sidegraft unlink my-plugin   # stops loading it; your files stay
```

A plugin is a folder with a `sidegraft.json` and plain JavaScript that runs in T3 Code's window.
There is no build step. If you use one, point `main` at its output. Every file named in the manifest must
exist.

## sidegraft.json

```json
{
  "id": "my-plugin",
  "name": "My plugin",
  "version": "1.0.0",
  "api": 1,
  "description": "One sentence.",
  "author": "You",
  "license": "MIT",
  "main": "main.js",
  "settings": [
    { "key": "size", "type": "number", "label": "Size", "default": 16, "min": 10, "max": 28 }
  ]
}
```

| Field | Meaning |
| --- | --- |
| `id` | Lowercase letters, digits and dashes. |
| `api` | The plugin API version. Always `1` for now. |
| `main` | A `.js` file, loaded as a module, that exports `activate(api)`. |
| `styles` | CSS files, loaded while the plugin is on. |
| `settings` | Shown in the Plugins window. Types: `boolean`, `text`, `number` (`min`, `max`, `step`) and `select` (`options: [{ "value", "label" }]`). Each needs a `default` and can have a `description`; `text` can have a `placeholder`. |
| `early` | `{ "scripts": [], "styles": [] }`, loaded before T3 Code's own code. For ports of browser extensions. Turning such a plugin off takes a reload. |
| `publicPath` | Serves the plugin's files from `/<publicPath>/` instead of the usual address, for ports that expect a fixed one. `api.url()` follows it. |

## activate(api)

```js
export function activate(api) {
  api.observe("assistantMessage", (message) => {
    const badge = api.h("span", {}, "✓");
    message.append(badge);
    return () => badge.remove();
  });
}
```

Everything you set up through `api` is undone when the plugin is turned off. Return a function from
`activate` for anything else.

| | |
| --- | --- |
| `api.observe(target, mount, { key })` | Calls `mount(element)` for every match, now and later. What `mount` returns runs when the element goes away. `target` is a name from `api.t3.selectors` or any CSS selector. With `key(element)`, an element whose key changed is mounted again. Changes are noticed within a tenth of a second, except those to `style`. |
| `api.onRoute(fn)`, `api.onThreadOpen(fn)` | When the page changes; when a thread is opened (and once now, if one is open). |
| `api.every(ms, fn)` | Runs now and every `ms`. It skips while T3 Code is hidden or the last run is still busy. |
| `api.listen(target, type, fn, options)` | `addEventListener` that is removed with the plugin. |
| `api.settings` | `get(key)`, `set(key, value)`, `all()`, `onChange(fn)`. |
| `api.storage` | `get(name, fallback)`, `set(name, value)` (false if it could not be saved), `remove(name)`. Kept in this browser. |
| `api.addHeaderButton({ label, text, onClick })` | A button in every thread's header. Returns `{ update({ label, text }), remove() }`. |
| `api.addPanel({ title, render, onClose })` | A small floating panel. `render(body)` fills it. Returns a function that closes it. |
| `api.toast(message, { action, onAction, duration })` | A short message. Returns a function that dismisses it. |
| `api.addStyle(css)` | Adds CSS. Returns a function that removes it. |
| `api.h(tag, props, ...children)` | Makes an element. `props` can hold `class`, `style` (an object), handlers such as `onClick`, and any attribute. |
| `api.url(path)` | The address of one of the plugin's own files. |
| `api.plugin` | `{ id, name, version }`. |
| `api.onDispose(fn)`, `api.signal` | Runs, or aborts, when the plugin is turned off. |

### api.t3

| | |
| --- | --- |
| `version` | The T3 Code version. |
| `selectors` | Names for parts of the page. See [selectors.js](../src/runtime/selectors.js). |
| `route()`, `currentThread()` | The page, and `{ environmentId, threadId }` or `null`. |
| `threadOf(element)` | The thread an element belongs to: the open one, or a side chat beside it. `null` if that is not known. |
| `messages()`, `messageOf(element)` | Messages now in the page: `{ id, role, element, text() }`. T3 Code only renders the part of a long thread near the screen. |
| `await agent({ environmentId, threadId })` | What the thread's agent has done, up to date while it works: `{ complete, thread, runs, attempts, providerThreads, providerTurns, contextTransfers, compactions }`, or `null`. |
| `await cache.thread({ environmentId, threadId })` | T3 Code's saved copy of a thread, or `null`. |
| `await cache.servers()` | `[{ environmentId, config }]` for each connected computer. |

`cache` reads the copy of its data T3 Code keeps in the browser. T3 Code saves the open thread every two
minutes at most, not while an agent works in it, and not at all once it is larger than about 4 MB.
`agent` starts from that copy, or a newer one the server sent, and adds what has happened since. When
`complete` is `false` there was no copy, and you only get what happened since the window loaded.

Neither sends anything to the server. The format is T3 Code's and can change in any version, so check
every field you use.

## Getting along with T3 Code

- Add your own elements. Do not move, empty or remove T3 Code's: React owns them.
- Prefer names from `api.t3.selectors`. Sidegraft checks them against each new T3 Code version and
  `sidegraft doctor` lists the ones that are gone. Class names change without warning.
- Use T3 Code's theme colors (`var(--foreground)`, `var(--muted-foreground)`, `var(--border)`), so
  custom themes apply to your plugin too.
- The page's security policy refuses `eval` and scripts from other sites.

## Trying it without your own data

`npm run sandbox` in a checkout of this repository starts a throwaway T3 Code server with a pretend
agent, and prints an address to open. It uses no model and does not read your threads. It needs the
`t3` command and a T3 Code desktop app.

## Sharing

Put the folder in a GitHub repository with `sidegraft.json` at the top. Others install it with
`sidegraft add you/your-repo`.
