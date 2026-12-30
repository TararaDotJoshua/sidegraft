<div align="center">

# Sidegraft

**Plugins for [T3 Code](https://github.com/pingdotgg/t3code), on top of the app you already have.**<br>
The app itself is never changed, so T3 Code keeps updating underneath.

[![Tests](https://github.com/TararaDotJoshua/sidegraft/actions/workflows/test.yml/badge.svg)](https://github.com/TararaDotJoshua/sidegraft/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Node.js 20 or later](https://img.shields.io/badge/node-%E2%89%A520-339933)](https://nodejs.org)
[![Built for T3 Code 0.1.18](https://img.shields.io/badge/T3%20Code-0.1.18-black)](#limits)

[Install](#install) · [Plugins](#plugins) · [Make one](#make-one) · [Commands](#commands) · [How it works](docs/how-it-works.md) · [Contributing](CONTRIBUTING.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/hero-dark.png">
  <img src="docs/hero-light.png" alt="T3 Code with Sidegraft: usage limits in the sidebar, open tool output, a context ring in the composer and a note on the thread">
</picture>

<sub>A demo thread with <code>usage-strip</code>, <code>tool-output</code>, <code>context-ring</code>, <code>chat-text-size</code> and <code>thread-notes</code>.</sub>

</div>

> [!NOTE]
> **Unofficial.** Not made, endorsed or supported by T3 Tools. If something looks wrong while Sidegraft is
> on, choose **View > Restore Bundled Frontend** and check again before you report it to them.

## Why

People ask T3 Code for small things, and its team often says no. That is their call to make, and saying no
is part of why T3 Code is good. Sidegraft is the place for the rest:

- **No fork, no patched app.** It uses T3 Code's own **Use Custom Frontend** option.
- **Pick what you want.** Each plugin has its own switch and settings, inside T3 Code.
- **Easy to undo.** One menu item brings back the original interface.
- **Easy to extend.** A plugin is a folder with one JSON file and one JavaScript file. No build step.

## Install

You need the T3 Code **desktop app** (0.1.16 or later) on macOS or Windows,
[Node.js](https://nodejs.org) 20 or later, and git.

**1. Install Sidegraft and add some plugins**

```sh
npm install -g --allow-git=root github:TararaDotJoshua/sidegraft
sidegraft add context-ring usage-strip tool-output
```

**2. Switch T3 Code over, once**

The last command prints a folder. In T3 Code, choose **View > Use Custom Frontend…**, enter that folder and
confirm with **Trust and Use**.

**3. Turn plugins on and off**

Open **Settings > Plugins**, or press <kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>U</kbd>
(<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>U</kbd> on Windows).

<details>
<summary>What the Plugins window looks like</summary>
<br>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/plugins-dark.png">
  <img src="docs/plugins-light.png" width="480" alt="The Plugins window: a list of plugins, each with a switch and its own settings">
</picture>
</details>

### When T3 Code updates

T3 Code updates as usual, but keeps showing the previous interface until you rebuild it:

```sh
sidegraft sync           # after an update
sidegraft autosync on    # or let macOS do it for you
```

To update Sidegraft itself, run the `npm install` line again, then `sidegraft update`.

## Plugins

Add any of them with `sidegraft add <name>`.

| Plugin&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; | What it does | Turned down |
| :-- | :-- | :-- |
| [`usage-strip`](plugins/usage-strip) | Every provider's usage limits, always in view in the sidebar | Theo on X: ["No"](https://x.com/theo/status/2122205611156967703) |
| [`tool-output`](plugins/tool-output) | Opens tool calls by itself, so you see their output | Theo on X: ["No 🙏"](https://x.com/theo/status/2093481823527633071) |
| [`context-ring`](plugins/context-ring) | The context window ring, back in the composer | Theo on GitHub: ["I'm not clogging up the composer for this stupid indicator anymore"](https://github.com/pingdotgg/t3code/issues/33639#issuecomment-6765434810) |
| [`chat-text-size`](plugins/chat-text-size) | Message text size, apart from the interface size | T3 Code team: ["no extra size knobs"](https://github.com/pingdotgg/t3code/pull/33633#issuecomment-7124198651) |
| [`quick-thread`](plugins/quick-thread) | Double-click empty sidebar space for a new thread | T3 Code team: ["Unrequested gesture"](https://github.com/pingdotgg/t3code/pull/38808#issuecomment-7124377438) |
| [`thread-notes`](plugins/thread-notes) | A private note on each thread | T3 Code team: ["New concept nobody asked for"](https://github.com/pingdotgg/t3code/pull/33736#issuecomment-7124195854) |
| [`copy-on-select`](plugins/copy-on-select) | Copies conversation text as you select it | T3 Code team: ["New opt-in setting; earlier attempts were closed"](https://github.com/pingdotgg/t3code/pull/34109#issuecomment-7124262343) |

T3 Code can already do part of this: tool calls open with a click, and the thread details card can show
context and usage. These plugins put them where you see them without asking.

### dither-code (formerly t3+)

```sh
sidegraft add dither-code
```

Runs Alex Wang's [dither-code](https://github.com/alextyhwang/dither-code) (themes, usage charts, bot threads
and more) as a plugin, next to the others. It downloads the official release and leaves its files unchanged.
dither-code is licensed for **noncommercial use only** and is not part of this repository. See
[NOTICE.md](NOTICE.md).

### Plugins from other people

```sh
sidegraft add owner/repo
```

> [!WARNING]
> Plugins are not sandboxed. One can do whatever T3 Code's window can, including reading your chats and
> giving work to the machines you have linked. Look through a plugin's code before you add it.

## Make one

```sh
sidegraft new my-plugin    # makes ./my-plugin and links it
sidegraft sync --watch     # rebuilds on every save; T3 Code reloads by itself
```

```js
// my-plugin/main.js
export function activate(api) {
  api.addHeaderButton({ label: "Say hello", text: "👋", onClick: () => api.toast("Hello") });
}
```

The API covers buttons, panels, settings, storage, watching parts of the page, and live data about a thread's
agent. Whatever you set up through it is undone when the plugin is turned off.

**[Writing plugins](docs/writing-plugins.md)** has the full reference. To share yours, put it in a GitHub
repository and others can add it with `sidegraft add you/your-repo`.

## Commands

| Command | |
| :-- | :-- |
| `sidegraft add <what>...` | Install plugins: a name from the table, `owner/repo` or `./folder` |
| `sidegraft remove <id>` | Delete an installed plugin |
| `sidegraft list` | Show installed and bundled plugins |
| `sidegraft update` | Get the newest version of every plugin |
| `sidegraft sync [--watch]` | Rebuild now, or on every change |
| `sidegraft autosync on\|off` | Rebuild by itself after T3 Code updates (macOS) |
| `sidegraft doctor` | Check the setup and T3 Code's compatibility |
| `sidegraft new <id>` | Start a plugin of your own |
| `sidegraft uninstall` | Delete Sidegraft's files |

`sidegraft help` lists the rest.

## If something goes wrong

- **The window looks broken.** Choose **View > Restore Bundled Frontend**. That always brings back T3 Code's
  own interface.
- **T3 Code does not finish starting.** After three failed starts in a row, the next one has all plugins off
  and a button to turn them back on.
- **A plugin stopped working after an update.** Run `sidegraft sync`, then `sidegraft doctor`, which lists the
  parts of T3 Code that Sidegraft relies on and can no longer find.
- **Still stuck?** [Open an issue](https://github.com/TararaDotJoshua/sidegraft/issues/new/choose) with what
  `sidegraft doctor` prints.

## Limits

- The desktop app only. The web app at app.t3.codes and the phone apps cannot load custom frontends.
- T3 Code has no plugin API, so plugins depend on its page. An update can break one.
- `usage-strip` and `context-ring` show what T3 Code itself was told, and stay empty for agents that do not
  report it. `context-ring` follows within seconds, `usage-strip` within about a quarter of a minute.
- Developed on macOS with T3 Code 0.1.18. The Windows paths are covered by tests, not yet by use on a real
  Windows PC. [Reports are welcome](https://github.com/TararaDotJoshua/sidegraft/issues/new/choose).

## Uninstall

1. To delete your notes and plugin settings too, choose **Delete notes and settings** in
   **Settings > Plugins**. T3 Code's browser storage keeps them otherwise.
2. Choose **View > Restore Bundled Frontend**.
3. Run:

   ```sh
   sidegraft uninstall
   npm uninstall -g sidegraft
   ```

## Contributing

Bug reports, plugin ideas and pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md). For
security problems, see [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE). T3 Code and dither-code belong to their owners: see [NOTICE.md](NOTICE.md).
