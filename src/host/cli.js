import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs, promisify } from "node:util";
import { archiveStamp, findApps, openClient } from "./app.js";
import { disableAutosync, enableAutosync, installSelf, isAutosyncOn, settle } from "./autosync.js";
import { readBuild, removeFrontends, syncApp } from "./build.js";
import { convertDitherCode, DITHER_CODE, DITHER_CODE_NAMES, DITHER_CODE_NOTICE, downloadDitherCode } from "./dither-code.js";
import { fail, isExpected } from "./errors.js";
import { homePaths, isInside, PACKAGE_ROOT } from "./paths.js";
import { MANIFEST, readAllPlugins, readPlugin, readPluginFiles, SOURCE_NOTE } from "./plugins.js";
import { HOME_MARKER, move, ownsHome, readConfig, readJson, withLock, writeConfig } from "./store.js";

const run = promisify(execFile);

/** Names in the plugins folder while a plugin is being replaced: the new copy, and the old one with its id. */
const STAGING = ".new-";
const ASIDE = ".old-";

const HELP = `sidegraft - unofficial plugins for T3 Code

  sidegraft                     build the frontend folder and show what to do next
  sidegraft add <what>...       install plugins. <what> is one of:
                                  a bundled name (see "sidegraft list")
                                  dither-code     dither-code (formerly t3+), from its own release
                                  owner/repo      a GitHub repository with a ${MANIFEST}
                                  ./folder        a folder on this computer
  sidegraft remove <id>         delete an installed plugin (its settings stay in T3 Code)
  sidegraft update              get the newest version of every plugin
  sidegraft list                installed and bundled plugins
  sidegraft new <id>            start a plugin in ./<id> and link it
  sidegraft link <folder>       load a plugin straight from its folder while you work on it
  sidegraft unlink <folder>
  sidegraft sync [--watch]      rebuild now, or on every change
  sidegraft autosync on|off     rebuild by itself after T3 Code updates (macOS)
  sidegraft doctor              check the setup and T3 Code's compatibility
  sidegraft uninstall           delete Sidegraft's files (notes and plugin settings stay in T3 Code)

Options:
  --app <path>                  use the T3 Code app at this path instead of searching for one
  --yes, -y                     agree to every question in advance
  --force                       rebuild from scratch, even when nothing changed
  --version v0.32.0             with "add dither-code": that release instead of the newest`;

const OPTIONS = {
  yes: { type: "boolean", short: "y", default: false },
  force: { type: "boolean", default: false },
  watch: { type: "boolean", default: false },
  settle: { type: "boolean", default: false },
  help: { type: "boolean", short: "h", default: false },
  printVersion: { type: "boolean", short: "v", default: false },
  app: { type: "string" },
  version: { type: "string" },
};

/** Splits the command line into options and the other words. */
function parse(args) {
  // With no release after it, --version asks for Sidegraft's own.
  const list = args.at(-1) === "--version" ? args.with(-1, "-v") : args;
  // Not strict: Node's own messages are long, so the checks are here.
  const { values, positionals, tokens } = parseArgs({ args: list, options: OPTIONS, strict: false, tokens: true });
  for (const { kind, name, rawName, value, inlineValue } of tokens) {
    if (kind !== "option") continue;
    const refuse = (problem) => fail(`${problem} See sidegraft --help.`);
    if (!Object.hasOwn(OPTIONS, name)) refuse(`There is no option ${rawName}.`);
    const takesValue = OPTIONS[name].type === "string";
    if (takesValue && (!value || (!inlineValue && value.startsWith("-")))) refuse(`${rawName} needs a value after it.`);
    if (!takesValue && inlineValue) refuse(`${rawName} takes no value.`);
  }
  return { flags: values, words: positionals };
}

/** How many words each command takes after its name. */
const MOST_WORDS = { add: Infinity, remove: 1, new: 1, link: 1, unlink: 1, autosync: 1 };

/** What syncApp's `changed` means to the user. */
const CHANGES = { none: "already up to date", plugins: "plugins updated", all: "frontend rebuilt" };

/** Which folder T3 Code is set to load, read from its settings. Never written: choosing is T3 Code's own dialog. */
async function chosenFrontend({ home, env }) {
  const settings = await readJson(join(env.T3CODE_HOME || join(home, ".t3"), "userdata", "desktop-settings.json"), {}).catch(() => ({}));
  const choice = settings?.customFrontend;
  return choice?.directory ?? choice?.server ?? null;
}

export async function main(argv, { platform = process.platform, home = homedir(), env = process.env, log = console.log, ask, fetcher = fetch, cwd = process.cwd() } = {}) {
  const paths = homePaths({ home, env });
  const system = { platform, home, env };

  const confirm = async (question, flags) => {
    if (flags.yes) return true;
    if (ask) return ask(question);
    if (!process.stdin.isTTY) fail(`${question}\nRun this again with --yes to agree.`);
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await prompt.question(`${question} [y/N] `).finally(() => prompt.close());
    return /^y(es)?$/i.test(answer.trim());
  };

  const apps = async (flags, { required = true, say = () => {} } = {}) => {
    const found = await findApps({ only: flags.app, ...system });
    if (!found.length && required) fail("No T3 Code app was found. If it is in an unusual place, add --app <path>.");
    // Two apps with one name would take turns in the same folder.
    const kept = found.filter((app) => app === found.find((other) => other.slug === app.slug));
    for (const app of found) if (!kept.includes(app)) say(`Skipped ${app.path}: another ${app.name} comes first. To use this one: --app "${app.path}"`);
    return kept;
  };

  // macOS may report the same folder through a link.
  const real = (path) => realpath(path).catch(() => path);

  const changeLinks = (change) => withLock(paths, async () => {
    const config = await readConfig(paths);
    await writeConfig(paths, { ...config, links: change(config.links) });
  });

  const loadPlugins = async () => readAllPlugins({ pluginsDir: paths.plugins, links: (await readConfig(paths)).links });

  /** Clears up after an install that was cut short. An old copy whose new one never arrived goes back. */
  const tidyPlugins = async () => {
    for (const name of await readdir(paths.plugins).catch(() => [])) {
      const id = name.startsWith(ASIDE) ? name.slice(ASIDE.length) : null;
      if (id && !existsSync(join(paths.plugins, id))) await move(join(paths.plugins, name), join(paths.plugins, id));
      else if (id || name.startsWith(STAGING)) await rm(join(paths.plugins, name), { recursive: true, force: true });
    }
  };

  const sync = async (flags) => withLock(paths, async () => {
    await tidyPlugins();
    const found = await apps(flags, { say: log });
    const { plugins, problems } = await loadPlugins();
    for (const { folder, message } of problems) log(`Skipped ${folder}: ${message}`);
    const outcomes = [];
    for (const app of found) {
      try {
        outcomes.push({ app, result: await syncApp(app, { plugins, frontendDir: paths.frontend, force: flags.force }) });
      } catch (error) {
        if (!isExpected(error)) throw error;
        outcomes.push({ app, reason: error.message });
      }
    }
    const count = `${plugins.length} plugin${plugins.length === 1 ? "" : "s"}`;
    for (const { app, result, reason } of outcomes) {
      if (!result) {
        log(`${app.name} was not built: ${reason}`);
        continue;
      }
      log(`${app.name} ${result.t3Version}: ${CHANGES[result.changed]} (${count})`);
      if (result.missingProbes.length) log(`  Some plugins may do nothing: this version no longer contains ${result.missingProbes.join(", ")}`);
    }
    const results = outcomes.flatMap(({ result }) => result ?? []);
    const failed = outcomes.length - results.length;
    if (!results.length) fail("Nothing was built.");
    // The background job runs its own copy of Sidegraft; keep that at the version last used by hand.
    if (existsSync(paths.app)) await installSelf(paths);
    return { results, failed };
  });

  const isChosen = async (folder, chosen) => chosen !== null && (await real(folder)) === (await real(chosen));

  /** For runs that end without nextSteps: T3 Code may load a folder made for an app that is gone or renamed. */
  const warnIfStale = async (results) => {
    const chosen = await chosenFrontend(system);
    if (!chosen || !isInside(await real(paths.frontend), await real(chosen))) return;
    if ((await Promise.all(results.map(({ folder }) => isChosen(folder, chosen)))).some(Boolean)) return;
    log(`T3 Code still loads ${chosen}, which was not updated now. In View > Use Custom Frontend, choose:\n${results.map(({ folder }) => `  ${folder}`).join("\n")}`);
  };

  const nextSteps = async (results) => {
    const chosen = await chosenFrontend(system);
    if ((await Promise.all(results.map(({ folder }) => isChosen(folder, chosen)))).some(Boolean)) {
      log("\nT3 Code is using this folder. An open window reloads by itself.");
      return;
    }
    if (chosen) log(`\nT3 Code currently uses another custom frontend:\n  ${chosen}\nChoosing Sidegraft's folder replaces it.`);
    log(`
One step is left: tell T3 Code to load ${results.length === 1 ? "this folder" : "the folder made for it"}.

${results.map(({ folder }) => `  ${folder}`).join("\n")}

In T3 Code, choose View > Use Custom Frontend..., enter the path and confirm with "Trust and Use".${platform === "win32" ? "\nThe menu bar is hidden until you press Alt." : ""}

That trust covers your plugins too: they can do anything T3 Code's window can.
To undo it at any time, choose View > Restore Bundled Frontend.`);
  };

  /** Writes a plugin's files into ~/.sidegraft/plugins/<id>, replacing an older copy. */
  const install = async (files, source) => withLock(paths, async () => {
    await mkdir(paths.plugins, { recursive: true });
    await tidyPlugins();
    const staging = await mkdtemp(join(paths.plugins, STAGING));
    try {
      for (const [name, data] of files) {
        const path = join(staging, ...name.split("/"));
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, data);
      }
      const { manifest } = await readPlugin(staging);
      await writeFile(join(staging, SOURCE_NOTE), `${JSON.stringify(source)}\n`);
      const target = join(paths.plugins, manifest.id);
      const aside = join(paths.plugins, `${ASIDE}${manifest.id}`);
      if (existsSync(target)) {
        if (!existsSync(join(target, SOURCE_NOTE))) fail(`${target} is already there, and Sidegraft did not install it. Move it away first, or keep it elsewhere and use sidegraft link.`);
        await move(target, aside);
      }
      try {
        await move(staging, target);
      } catch (error) {
        if (existsSync(aside)) await move(aside, target);
        throw error;
      }
      await rm(aside, { recursive: true, force: true });
      return manifest;
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  });

  const cloneRepository = async (repository) => {
    const folder = await mkdtemp(join(tmpdir(), "sidegraft-"));
    try {
      await run("git", ["-c", "core.symlinks=false", "clone", "--quiet", "--depth", "1", "--", `https://github.com/${repository}.git`, join(folder, "plugin")], { env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }).catch((error) => {
        const reason = (error.stderr || error.message).trim();
        // GitHub asks for a login both for private repositories and for ones that do not exist.
        fail(`Could not download ${repository}: ${/could not read Username|not found|Authentication failed/i.test(reason) ? "it does not exist, or it is private." : reason}`);
      });
      return await readPluginFiles(join(folder, "plugin"));
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  };

  const bundled = async () => (await readdir(join(PACKAGE_ROOT, "plugins"), { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();

  const fetchPlugin = async (source, flags) => {
    if (source.type === "bundled") return (await bundled()).includes(source.name) ? readPluginFiles(join(PACKAGE_ROOT, "plugins", source.name)) : fail("Sidegraft no longer comes with this plugin.");
    if (source.type === "folder") return existsSync(source.path) ? readPluginFiles(source.path) : fail(`${source.path} no longer exists.`);
    if (source.type === "github") return cloneRepository(source.repository);
    if (source.type === DITHER_CODE) return convertDitherCode((await downloadDitherCode({ tag: flags.version, fetcher })).data);
    return fail("Unknown plugin source.");
  };

  const commands = {
    async help() {
      log(HELP);
    },

    async setup(flags) {
      const { results, failed } = await sync(flags);
      await nextSteps(results);
      return failed ? 1 : 0;
    },

    async add(flags, names) {
      if (!names.length) fail("Which plugin? See sidegraft list.");
      // Every name is resolved and agreed to before anything is downloaded.
      const sources = [];
      for (const what of names) {
        if (DITHER_CODE_NAMES.has(what)) {
          log(DITHER_CODE_NOTICE);
          if (!(await confirm("Download dither-code and use it under those terms?", flags))) return 1;
          sources.push({ type: DITHER_CODE });
        } else if ((await bundled()).includes(what)) sources.push({ type: "bundled", name: what });
        else if (existsSync(join(resolve(cwd, what), MANIFEST))) {
          const path = resolve(cwd, what);
          if (isInside(await real(paths.plugins), await real(path))) fail(`${path} is already where Sidegraft keeps its plugins.`);
          sources.push({ type: "folder", path });
        }
        else if (/^[\w-][\w.-]*\/[\w.-]+$/.test(what)) {
          if (!(await confirm(`Plugins run with T3 Code's full access. Install ${what} from GitHub?`, flags))) return 1;
          sources.push({ type: "github", repository: what });
        } else fail(`No plugin called "${what}". See sidegraft list.`);
      }
      let broken = 0;
      for (const [index, source] of sources.entries()) {
        try {
          const manifest = await install(await fetchPlugin(source, flags), source);
          log(`Added ${manifest.name} ${manifest.version}.`);
        } catch (error) {
          if (!isExpected(error)) throw error;
          broken += 1;
          log(`${names[index]} was not added: ${error.message}`);
        }
      }
      if (broken === sources.length) return 1;
      const { results, failed } = await sync(flags);
      await nextSteps(results);
      return failed + broken ? 1 : 0;
    },

    async remove(flags, [name]) {
      const id = DITHER_CODE_NAMES.has(name) ? DITHER_CODE : name;
      const linked = (await loadPlugins()).plugins.find(({ manifest, folder }) => manifest.id === id && !isInside(paths.plugins, folder));
      if (linked && !existsSync(join(paths.plugins, id))) fail(`"${id}" is linked from its own folder. To stop using it: sidegraft unlink "${linked.folder}"`);
      if (!id || !/^[a-z0-9-]+$/.test(id) || !existsSync(join(paths.plugins, id))) fail(`"${id ?? ""}" is not installed. See sidegraft list.`);
      await withLock(paths, () => rm(join(paths.plugins, id), { recursive: true, force: true }));
      log(`Removed ${id}.`);
      return (await sync(flags)).failed ? 1 : 0;
    },

    async update(flags) {
      let failed = 0;
      // Every folder, not only the plugins that load: a new version may repair a broken one.
      for (const id of (await readdir(paths.plugins).catch(() => [])).filter((name) => !name.startsWith(".")).sort()) {
        const folder = join(paths.plugins, id);
        try {
          const source = await readJson(join(folder, SOURCE_NOTE), null);
          if (!source) continue;
          const old = await readJson(join(folder, MANIFEST), null).catch(() => null);
          const next = await install(await fetchPlugin(source, flags), source);
          log(!old?.version || next.version === old.version ? `${next.name} ${next.version}` : `${next.name} ${old.version} -> ${next.version}`);
        } catch (error) {
          if (!isExpected(error)) throw error;
          failed += 1;
          log(`${id}: ${error.message}`);
        }
      }
      const { problems } = await readAllPlugins({ pluginsDir: paths.plugins });
      const synced = await sync(flags);
      await warnIfStale(synced.results);
      return synced.failed + failed + problems.length ? 1 : 0;
    },

    async list() {
      const { plugins, problems } = await loadPlugins();
      const installed = new Set(plugins.map(({ manifest }) => manifest.id));
      log(plugins.length ? "Installed:" : "No plugins installed yet.");
      for (const { manifest, folder } of plugins) log(`  ${manifest.id} ${manifest.version}  ${manifest.description}${isInside(paths.plugins, folder) ? "" : `\n    linked from ${folder}`}`);
      for (const { folder, message } of problems) log(`  Broken: ${folder}: ${message}`);
      const available = (await bundled()).filter((name) => !installed.has(name));
      if (!installed.has(DITHER_CODE)) available.push(DITHER_CODE);
      if (available.length) log(`\nAdd with "sidegraft add <name>": ${available.join(", ")}`);
    },

    async new(flags, [id]) {
      if (!/^[a-z0-9][a-z0-9-]{0,48}$/.test(id ?? "")) fail("Give the plugin an id made of lowercase letters, digits and dashes.");
      const folder = resolve(cwd, id);
      if (existsSync(folder)) fail(`${folder} already exists.`);
      await cp(join(PACKAGE_ROOT, "src", "template"), folder, { recursive: true });
      for (const name of await readdir(folder)) {
        const path = join(folder, name);
        await writeFile(path, (await readFile(path, "utf8")).replaceAll("PLUGIN_ID", id));
      }
      log(`Made ${folder}.`);
      return commands.link(flags, [folder]);
    },

    async link(flags, [folder]) {
      if (!folder) fail("Which folder?");
      const path = resolve(cwd, folder);
      const { manifest } = await readPlugin(path);
      await changeLinks((links) => (links.includes(path) ? links : [...links, path]));
      log(`Linked ${manifest.name}. Run "sidegraft sync --watch" to rebuild on every save.`);
      const { results, failed } = await sync(flags);
      await nextSteps(results);
      return failed ? 1 : 0;
    },

    async unlink(flags, [folder]) {
      const path = resolve(cwd, folder ?? ".");
      await changeLinks((links) => (links.includes(path) ? links.filter((link) => link !== path) : fail(`${path} is not linked.`)));
      log(`Unlinked ${path}. Its files were left alone.`);
      return (await sync(flags)).failed ? 1 : 0;
    },

    async sync(flags) {
      if (flags.settle) await settle(await apps(flags));
      const fingerprint = async () => {
        const found = await apps(flags, { required: false });
        const { plugins, problems } = await loadPlugins();
        return JSON.stringify([await Promise.all(found.map(archiveStamp)), plugins.map((plugin) => plugin.digest), problems]);
      };
      // Taken before each build, so a file saved during one starts the next.
      let last = flags.watch ? await fingerprint() : "";
      const { results, failed } = await sync(flags);
      await warnIfStale(results);
      if (!flags.watch) return failed ? 1 : 0;
      log("Watching T3 Code and your plugins. Press Ctrl+C to stop.");
      for (;;) {
        await new Promise((done) => setTimeout(done, 1000));
        if (!ownsHome(paths)) fail(`Stopped: ${paths.root} is gone.`);
        const next = await fingerprint().catch(() => last);
        if (next === last) continue;
        try {
          const found = await apps(flags);
          if (JSON.parse(next)[0].join() !== JSON.parse(last)[0].join()) await settle(found);
          const building = await fingerprint();
          await sync({ ...flags, force: false });
          last = building;
        } catch (error) {
          log(error.message);
          last = next;
        }
      }
    },

    async autosync(flags, [mode]) {
      if (mode === "on") {
        const file = await enableAutosync({ paths, ...system, apps: await apps(flags), only: flags.app && resolve(flags.app) });
        log(`On. Sidegraft now rebuilds after each T3 Code update.\n  ${file}\nIf an update leaves T3 Code open on the older interface, it reloads by itself when the rebuild is done.`);
      } else if (mode === "off") log((await disableAutosync({ paths, ...system })) ? "Off." : "It was not on.");
      else fail("Use sidegraft autosync on, or off.");
    },

    async doctor(flags) {
      let trouble = 0;
      const chosen = await chosenFrontend(system);
      const { plugins, problems } = await loadPlugins();
      for (const app of await apps(flags)) {
        const folder = join(paths.frontend, app.slug);
        const build = await readBuild(folder);
        const client = await openClient(app);
        await client.close();
        log(`${app.name} ${client.version}`);
        if (!build) log("  Not built yet: run sidegraft");
        else if (build.clientId !== client.id) log(`  Built from ${build.t3Version}: run sidegraft sync`);
        else log("  Frontend is current");
        if (!build || build.clientId !== client.id) trouble += 1;
        if (build?.missingProbes?.length) {
          trouble += 1;
          log(`  Hooks T3 Code no longer has: ${build.missingProbes.join(", ")}`);
        } else if (build) log("  Every hook Sidegraft uses is present");
        log((await isChosen(folder, chosen)) ? "  Switched on in T3 Code" : `  Not switched on in T3 Code${chosen ? ` (it uses ${chosen})` : ""}`);
      }
      log(`Plugins: ${plugins.map(({ manifest }) => `${manifest.id} ${manifest.version}`).join(", ") || "none"}`);
      for (const { folder, message } of problems) log(`  Broken: ${folder}: ${message}`);
      if (platform === "darwin") log(`Automatic sync: ${(await isAutosyncOn({ paths, ...system })) ? "on" : "off"}`);
      return trouble + problems.length ? 1 : 0;
    },

    async uninstall(flags) {
      if (!existsSync(paths.root)) {
        log(`Nothing to delete: there is no ${paths.root}.`);
        return 0;
      }
      if (!ownsHome(paths)) fail(`Sidegraft did not make ${paths.root}: the file ${HOME_MARKER} is not there. Nothing in the folder was touched.`);
      const chosen = await chosenFrontend(system);
      if (chosen && isInside(await real(paths.frontend), await real(chosen))) log("T3 Code still uses Sidegraft's folder. It goes back to its own interface at the next start;\nto switch now, choose View > Restore Bundled Frontend first.");
      if (!(await confirm(`Delete ${paths.root}, including installed plugins?`, flags))) return 1;
      await disableAutosync({ paths, ...system });
      await withLock(paths, async () => {
        for (const folder of await removeFrontends(paths.frontend)) log(`Removed ${folder}`);
        for (const path of [paths.plugins, paths.config, paths.log, paths.app, `${paths.app}.new`]) await rm(path, { recursive: true, force: true });
        const isOurs = (name) => [HOME_MARKER, ".DS_Store"].includes(name) || name.startsWith(basename(paths.lock)) || /^config\.json\.\d+\.tmp$/.test(name);
        const others = async (path) => (await readdir(path).catch(() => [])).filter((name) => !isOurs(name));
        if (!(await others(paths.frontend)).length) await rm(paths.frontend, { recursive: true, force: true });
        if (!(await others(paths.root)).length) await rm(paths.root, { recursive: true, force: true });
        else log(`Left files Sidegraft did not make in ${existsSync(paths.frontend) ? paths.frontend : paths.root}`);
      });
      log("Done. Notes and plugin settings are still in T3 Code's own browser storage.");
    },
  };

  try {
    const { flags, words: [word = "setup", ...rest] } = parse(argv);
    if (flags.printVersion) {
      log((await readJson(join(PACKAGE_ROOT, "package.json"))).version);
      return 0;
    }
    const name = flags.help ? "help" : word;
    if (!Object.hasOwn(commands, name)) fail(`There is no command "${name}". See sidegraft --help.`);
    if (!flags.help && rest.length > (MOST_WORDS[name] ?? 0)) {
      if (name === "uninstall") fail(`"sidegraft uninstall" deletes all of Sidegraft. To delete one plugin: sidegraft remove ${rest[0]}`);
      fail(`Too many words after "${name}": ${rest.join(" ")}. See sidegraft --help.`);
    }
    return (await commands[name](flags, rest)) ?? 0;
  } catch (error) {
    if (!isExpected(error)) throw error;
    log(error.message);
    return 1;
  }
}
