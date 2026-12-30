# Contributing

Bug reports, plugin ideas and pull requests are all welcome.

## Reporting a bug

First choose **View > Restore Bundled Frontend** in T3 Code. If the problem is still there, it is not
Sidegraft's: report it to [T3 Code](https://github.com/pingdotgg/t3code/issues). If it is gone,
[open an issue here](https://github.com/TararaDotJoshua/sidegraft/issues/new/choose) with what
`sidegraft doctor` prints. It shows folder paths, so remove your user name if you like.

## A plugin of your own

It does not have to live here. Put it in your own GitHub repository, and people can add it with
`sidegraft add you/your-repo`. See [Writing plugins](docs/writing-plugins.md).

A plugin fits in this repository when it is small, does one thing, needs no other service, and does something
T3 Code does not. Open an issue before you write it.

## Working on Sidegraft

```sh
git clone https://github.com/TararaDotJoshua/sidegraft.git
cd sidegraft
npm ci
npm test
node bin/sidegraft.js help
```

`node bin/sidegraft.js` uses `~/.sidegraft`, like the installed command. Set `SIDEGRAFT_HOME` to another
folder to keep your own setup out of it.

`npm run sandbox` opens your build against a throwaway T3 Code server with a pretend agent, away from your
real threads. It needs the `t3` command and the T3 Code desktop app.

| Folder | What is in it |
| --- | --- |
| `src/host` | The command: reads the app, builds the folder, installs plugins |
| `src/runtime` | What runs in T3 Code's window: the plugin API and the Plugins window |
| `plugins` | The bundled plugins |
| `test` | Tests, and the sandbox in `test/e2e` |

[How it works](docs/how-it-works.md) explains how these fit together.

## Pull requests

- Keep each one to a single change, and add a test when behavior changes.
- `npm test` has to pass. GitHub runs it on macOS, Windows and Linux.
- Sidegraft has no runtime dependencies. Please keep it that way.
- Never write to the T3 Code app or its settings file.
- Only add code you may release under MIT. Do not copy from dither-code, which is noncommercial, and do not
  add T3 Code's interface files.
