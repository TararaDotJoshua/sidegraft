# How it works

Sidegraft never changes the installed app, so the app's signature stays valid and its own updates keep
working. Instead it generates a folder of interface files, which T3 Code loads through an official option,
**View > Use Custom Frontend…**. To make that folder, Sidegraft does three things:

1. It reads the interface out of the installed app (`app.asar`, or `server.asar` on Windows) and checks
   each file against the checksum stored in the archive.
2. It copies those files, unchanged, to `~/.sidegraft/frontend/<app>/`.
3. It adds `/sidegraft/` with the runtime and your plugins, and two script tags to `index.html`.

T3 Code reloads its window when `index.html` changes, so Sidegraft writes that file last. A rebuild
happens in a second folder that takes the first one's place when it is complete.

## After a T3 Code update

The app updates as usual, but the folder still holds the previous interface until `sidegraft sync` runs.
Until then you see a note in the corner. `sidegraft autosync on` (macOS) runs the sync for you: a
LaunchAgent starts when the app's archive changes and stops when it is done. On other systems, leave
`sidegraft sync --watch` running.

Plugins depend on T3 Code's page and data. On each rebuild Sidegraft looks for the names it relies on in
T3 Code's new code and tells you which are gone. A name that stays but means something else goes unnoticed.

## Where plugins get their data

From the page, from the copy of its data T3 Code keeps in the browser, and from the messages T3 Code's
server sends the window. For the last one, `early.js` adds a listener to each WebSocket the page opens and
keeps the messages about an agent's runs, turns and compactions. It never sends, delays or changes one.

## When a plugin breaks something

- One that fails to start is stopped. Later errors in anything set up through `api` are
  caught, and the Plugins window shows the last one. Errors in a plugin's own timers and listeners only
  reach the browser console. The other plugins keep running.
- If T3 Code fails to start three times in a row, the next start has all plugins off, with a
  button to turn them back on.
- **View > Restore Bundled Frontend** always brings back T3 Code's own interface.

## What it writes

Everything is in `~/.sidegraft` (or `$SIDEGRAFT_HOME`), plus one LaunchAgent if you turn on autosync.
Sidegraft reads T3 Code's `desktop-settings.json` to see which folder is in use and never writes to it.
Plugin settings and notes are in T3 Code's browser storage, under names starting with `sidegraft:`.
`sidegraft uninstall` cannot reach those; the Plugins window has a button that deletes them.

## What it sends

Nothing by itself. `add` and `update` contact GitHub for plugins that come from there. A plugin can
contact anyone, because it runs with the same access as T3 Code's window.
