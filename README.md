# Sidegraft

Plugins for [T3 Code](https://github.com/pingdotgg/t3code) that run on top of the app you already have.
T3 Code keeps updating underneath.

> **Unofficial.** Not made, endorsed or supported by T3 Tools. If something looks wrong with Sidegraft
> on, choose **View > Restore Bundled Frontend** before you report it to them.

![T3 Code with a context ring, open tool output, usage limits in the sidebar and a thread note](docs/screenshot.png)

## Install

| Needs | |
| --- | --- |
| [Node.js](https://nodejs.org) | 20 or later |
| git | any version |
| T3 Code | the desktop app for macOS or Windows, 0.1.16 or later |

```sh
npm install -g --allow-git=root github:TararaDotJoshua/sidegraft
sidegraft add context-ring usage-strip tool-output
```

(npm 12 installs from GitHub only with `--allow-git`; older versions ignore it.)

The last command prints a folder. T3 Code asks for it under **View > Use Custom Frontend…**; confirm with
**Trust and Use**. You do this once.

Turn plugins on and off in **Settings > Plugins**, or press `Cmd+Shift+U` (`Ctrl+Shift+U` on Windows).

After T3 Code updates, run `sidegraft sync`. On macOS, `sidegraft autosync on` does that for you.

## Plugins

Each of these is something people asked for and the T3 Code team turned down. That is their call to
make, and saying no is part of why T3 Code is good. A plugin is the place for the rest.

| Plugin | What it does | Turned down |
| --- | --- | --- |
| `usage-strip` | Every provider's usage limits, always in view in the sidebar | Theo on X: ["No"](https://x.com/theo/status/2122205611156967703) |
| `tool-output` | Opens tool calls by itself, so you see their output | Theo on X: ["No 🙏"](https://x.com/theo/status/2093481823527633071) |
| `context-ring` | The context window ring, back in the composer | Theo on GitHub: ["I'm not clogging up the composer for this stupid indicator anymore"](https://github.com/pingdotgg/t3code/issues/33639#issuecomment-6765434810) |
| `chat-text-size` | Message text size, apart from the interface size | T3 Code team: ["no extra size knobs"](https://github.com/pingdotgg/t3code/pull/33633#issuecomment-7124198651) |
| `quick-thread` | Double-click empty sidebar space for a new thread | T3 Code team: ["Unrequested gesture"](https://github.com/pingdotgg/t3code/pull/38808#issuecomment-7124377438) |
| `thread-notes` | A private note on each thread | T3 Code team: ["New concept nobody asked for"](https://github.com/pingdotgg/t3code/pull/33736#issuecomment-7124195854) |
| `copy-on-select` | Copies conversation text as you select it | T3 Code team: ["New opt-in setting; earlier attempts were closed"](https://github.com/pingdotgg/t3code/pull/34109#issuecomment-7124262343) |

T3 Code can already do part of this: tool calls open with a click, and the thread details card can show
context and usage. These plugins put them where you see them without asking.

### dither-code (formerly t3+)

```sh
sidegraft add dither-code
```

This runs Alex Wang's [dither-code](https://github.com/alextyhwang/dither-code) (themes, usage charts, bot
threads and more) as a plugin, next to the others. It downloads the official release and leaves its files
unchanged. dither-code is licensed for **noncommercial use only** and is not part of this repository. See
[NOTICE.md](NOTICE.md).

### Other people's

```sh
sidegraft add owner/repo
```

Plugins are not sandboxed: one can do whatever T3 Code's window can, including reading your chats and
giving work to the machines you have linked. Look through a plugin's code before you add it.

## Make one

```sh
sidegraft new my-plugin
sidegraft sync --watch
```

```js
export function activate(api) {
  api.addHeaderButton({ label: "Say hello", text: "👋", onClick: () => api.toast("Hello") });
}
```

See [Writing plugins](docs/writing-plugins.md) and [How it works](docs/how-it-works.md).

## Limits

- The desktop app only. The web app at app.t3.codes and the phone apps cannot load custom frontends.
- T3 Code has no plugin API, so plugins depend on its page. An update can break one. `sidegraft doctor`
  shows what changed.
- `usage-strip` and `context-ring` show what T3 Code itself was told, and stay empty for agents that do not
  report it. `context-ring` follows within seconds, `usage-strip` within about a quarter of a minute.
- Developed on macOS with T3 Code 0.1.18. The Windows paths are covered by tests, not yet by use on a
  real Windows PC.

## Remove

Notes and plugin settings are kept in T3 Code's browser storage, which outlives Sidegraft. To delete them
too, first choose **Delete notes and settings** in **Settings > Plugins**.

Put T3 Code's own interface back with **View > Restore Bundled Frontend**. Then run:

```sh
sidegraft uninstall
npm uninstall -g sidegraft
```

## License

[MIT](LICENSE). T3 Code and dither-code belong to their owners: see [NOTICE.md](NOTICE.md).
