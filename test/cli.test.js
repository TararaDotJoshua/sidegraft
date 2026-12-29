import assert from "node:assert/strict";
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { chmod, mkdir, readFile, readdir, rename, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { injectTags } from "../src/host/build.js";
import { main } from "../src/host/cli.js";
import { claimHome, move, withLock } from "../src/host/store.js";
import { clientFiles, makeHome, makePlugin, PAGE } from "./helpers.js";

const read = (...path) => readFile(join(...path), "utf8");

test("setup builds an exact copy plus two tags, and never touches the app", async (t) => {
  const { run, archive, frontend } = await makeHome(t);
  const before = await readFile(archive);
  const { code, text } = await run();
  assert.equal(code, 0, text);
  assert.match(text, /Use Custom Frontend/);
  assert.ok(text.includes("frontend"));
  const html = await read(frontend, "index.html");
  assert.match(html, /^<!doctype html>\s*<html lang="en">\s*<head>\s*<meta charset="UTF-8" \/><script src="\/sidegraft\/early\.js\?v=[0-9a-f]{12}"><\/script>\s*<title>/);
  assert.match(html, /<script type="module" src="\/sidegraft\/runtime\/index\.js\?v=[0-9a-f]{12}"><\/script><\/head>/);
  assert.equal(html.replace(/<script[^>]*\/sidegraft\/[^>]*><\/script>/g, ""), PAGE);
  assert.equal(await read(frontend, "assets", "index.js"), clientFiles()["apps/server/dist/client/assets/index.js"]);
  assert.deepEqual(await readFile(archive), before);
  assert.match((await run()).text, /already up to date/);
});

test("Windows: finds the client in server.asar, and keeps its folder when the .exe is renamed", async (t) => {
  const { run, app, frontend, updateApp } = await makeHome(t, { platform: "win32" });
  const { code, text } = await run();
  assert.equal(code, 0, text);
  assert.ok(existsSync(join(frontend, "index.html")));
  await rename(join(app, "T3 Code.exe"), join(app, "T3 Code (Nightly).exe"));
  await updateApp(clientFiles({ version: "0.1.19" }));
  assert.match((await run("sync")).text, /T3 Code \(Nightly\) 0\.1\.19: frontend rebuilt/);
  assert.match(await read(frontend, "sidegraft-build.json"), /0\.1\.19/);
});

test("add, link, sync and remove change only Sidegraft's part, and index.html last", async (t) => {
  const { run, home, frontend, root } = await makeHome(t);
  await run();
  const asset = (await stat(join(frontend, "assets", "index.js"))).mtimeMs;
  await makePlugin(join(home, "demo"), { settings: [{ key: "a", type: "boolean", label: "A", default: true }] });
  assert.match((await run("add", "./demo")).text, /Added Demo 1\.0\.0[\s\S]*plugins updated \(1 plugin\)/);
  assert.equal((await stat(join(frontend, "assets", "index.js"))).mtimeMs, asset);
  assert.ok(existsSync(join(frontend, "sidegraft", "plugins", "demo", "main.js")));
  assert.match(await read(frontend, "sidegraft", "early.js"), /"id":"demo"/);

  await run("link", "demo");
  await writeFile(join(home, "demo", "main.js"), "export function activate() { /* two */ }\n");
  assert.match((await run("sync")).text, /plugins updated/);
  assert.match(await read(frontend, "sidegraft", "plugins", "demo", "main.js"), /two/);
  assert.match((await run("list")).text, /linked from/);
  await run("unlink", "demo");
  assert.doesNotMatch(await read(frontend, "sidegraft", "plugins", "demo", "main.js"), /two/);
  assert.ok(existsSync(join(home, "demo", "main.js")));

  assert.equal((await run("remove", "demo")).code, 0);
  assert.ok(!existsSync(join(frontend, "sidegraft", "plugins", "demo")));
  assert.deepEqual(await readdir(join(root, "plugins")), []);
  assert.equal((await run("remove", "../..")).code, 1);
});

test("an update of T3 Code is picked up; missing hooks are named", async (t) => {
  const { run, updateApp, frontend } = await makeHome(t);
  await run("add", "context-ring");
  await updateApp(clientFiles({ version: "0.1.19", script: "nothing we know", extra: { "apps/server/dist/client/assets/new.js": "1" } }));
  assert.match((await run("doctor")).text, /Built from 0\.1\.18/);
  const { text } = await run("sync");
  assert.match(text, /0\.1\.19: frontend rebuilt \(1 plugin\)[\s\S]*no longer contains .*data-chat-header/);
  assert.ok(existsSync(join(frontend, "assets", "new.js")));
  assert.ok(!existsSync(`${frontend}.old`) && !existsSync(`${frontend}.new`));
});

test("a failed rebuild leaves the last good one in place", async (t) => {
  const { run, updateApp, frontend } = await makeHome(t);
  await run();
  const good = await read(frontend, "index.html");
  await updateApp({ ...clientFiles({ version: "0.1.20" }), "apps/server/dist/client/index.html": "<html>changed</html>" });
  const { code, text } = await run("sync");
  assert.equal(code, 1);
  assert.match(text, /changed shape/);
  assert.equal(await read(frontend, "index.html"), good);
  await updateApp(clientFiles({ version: "0.1.9" }));
  assert.match((await run("sync")).text, /T3 Code 0\.1\.9 cannot load a custom frontend.* 0\.1\.16 or newer/);
});

test("your files survive in every folder Sidegraft builds or swaps", async (t) => {
  for (const ending of ["", ".old", ".new"]) {
    const { run, frontend } = await makeHome(t);
    await run();
    const folder = `${frontend}${ending}`;
    await rm(folder, { recursive: true, force: true });
    await mkdir(folder);
    await writeFile(join(folder, "work.txt"), "keep");
    const rebuilt = await run("sync", "--force");
    assert.equal(rebuilt.code, 1);
    assert.ok(rebuilt.text.includes(`${folder} is in the way`), rebuilt.text);
    const removed = await run("uninstall", "--yes");
    assert.equal(removed.code, 0);
    assert.ok(removed.text.includes(`Left files Sidegraft did not make in ${dirname(frontend)}`), removed.text);
    assert.deepEqual(await readdir(folder), ["work.txt"]);
    assert.equal(await read(folder, "work.txt"), "keep");
  }
});

test("a home folder that already holds something else is refused", async (t) => {
  const { run, home } = await makeHome(t);
  const env = { SIDEGRAFT_HOME: join(home, "dev") };
  await mkdir(join(home, "dev", "app"), { recursive: true });
  await writeFile(join(home, "dev", "app", "work.txt"), "keep");
  for (const args of [["sync"], ["add", "quick-thread"], ["new", "thing"], ["uninstall", "--yes"]]) {
    const { code, text } = await run(...args, { env });
    assert.equal(code, 1);
    assert.match(text, /Sidegraft did not make/);
  }
  assert.deepEqual(await readdir(join(home, "dev")), ["app"]);
  assert.equal(await read(home, "dev", "app", "work.txt"), "keep");
});

test("a run that stops before index.html is written is finished by the next one", async (t) => {
  const { run, frontend } = await makeHome(t);
  await run();
  const page = join(frontend, "index.html");
  const old = await readFile(page, "utf8");
  await rm(page);
  await mkdir(join(page, "in-the-way"), { recursive: true });
  assert.equal((await run("add", "quick-thread")).code, 1);
  await rm(page, { recursive: true });
  await writeFile(page, old);
  assert.match((await run("sync")).text, /plugins updated/);
  assert.notEqual(await readFile(page, "utf8"), old);
});

test("what an interrupted rebuild leaves is Sidegraft's to clean up", async (t) => {
  const { run, frontend, root } = await makeHome(t);
  await run();
  await mkdir(`${frontend}.new`);
  await writeFile(join(`${frontend}.new`, "sidegraft-build.json"), '{"createdBy":"sidegraft"}');
  assert.match((await run("uninstall", "--yes")).text, /^(?!.*Left files)[\s\S]*Done/);
  assert.ok(!existsSync(root));
});

test("uninstall removes everything it made, and asks first", async (t) => {
  const { run, root } = await makeHome(t);
  await run("add", "quick-thread");
  assert.equal((await run("uninstall")).code, 1);
  assert.ok(existsSync(root));
  assert.equal((await run("uninstall", "--yes")).code, 0);
  assert.ok(!existsSync(root));
});

test("one broken plugin does not stop the others", async (t) => {
  const { run, home, root, frontend } = await makeHome(t);
  await run("add", "quick-thread", "context-ring");
  await makePlugin(join(root, "plugins", "bad"), { id: "bad", api: 2 });
  const { code, text } = await run("sync");
  assert.equal(code, 0);
  assert.match(text, /Skipped .*bad.*"api" must be 1/);
  assert.ok(existsSync(join(frontend, "sidegraft", "plugins", "quick-thread")));
  if (process.platform === "win32") return;
  await makePlugin(join(home, "linked"));
  await symlink("/etc/hosts", join(home, "linked", "hosts"));
  assert.match((await run("add", "./linked")).text, /is a link/);
});

test("bad manifests are refused with a reason", async (t) => {
  const { run, home } = await makeHome(t);
  const cases = [
    [{ id: "Bad Id" }, /"id" must/], [{ version: "1" }, /"version"/], [{ main: "../x.js" }, /"main"/],
    [{ styles: ["/etc/x.css"] }, /"styles"/], [{ early: { scripts: ["a/../../b.js"] } }, /early\.scripts/],
    [{ publicPath: "assets" }, /publicPath/], [{ publicPath: "sidegraft" }, /publicPath/], [{ publicPath: 5 }, /publicPath/], [{ publicPath: ["assets"] }, /publicPath/],
    [{ id: 123 }, /"id" must/], [{ version: ["1.0.0"] }, /"version"/], [{ main: "gone.js" }, /does not exist/],
    [{ settings: [{ key: "a", type: "color", label: "A" }] }, /unknown type/], [{ settings: [{ key: "a", type: "number", label: "A", default: "1" }] }, /number default/],
  ];
  for (const [index, [manifest, reason]] of cases.entries()) {
    await makePlugin(join(home, `p${index}`), manifest);
    const { code, text } = await run("add", `./p${index}`);
    assert.equal(code, 1);
    assert.match(text, reason);
  }
});

test("an install that was cut short loses no plugin", async (t) => {
  const { run, home, root } = await makeHome(t);
  await makePlugin(join(home, "demo"));
  await run("add", "./demo");
  await rename(join(root, "plugins", "demo"), join(root, "plugins", ".old-demo"));
  await mkdir(join(root, "plugins", ".new-abc"));
  assert.match((await run("sync")).text, /1 plugin\)/);
  assert.deepEqual(await readdir(join(root, "plugins")), ["demo"]);
});

test("add never deletes a plugin it did not install", async (t) => {
  const { run, root } = await makeHome(t);
  await run();
  const mine = await makePlugin(join(root, "plugins", "quick-thread"), { id: "quick-thread" }, { "main.js": "", "mine.js": "keep" });
  const over = await run("add", "quick-thread");
  assert.equal(over.code, 1);
  assert.match(over.text, /did not install it/);
  const itself = await run("add", ".", { cwd: mine });
  assert.equal(itself.code, 1);
  assert.match(itself.text, /already where Sidegraft keeps/);
  assert.equal(await read(mine, "mine.js"), "keep");
});

test("extra words are refused, above all after uninstall", async (t) => {
  const { run, root } = await makeHome(t);
  await run("add", "quick-thread", "thread-notes");
  const slip = await run("uninstall", "quick-thread", "--yes");
  assert.equal(slip.code, 1);
  assert.match(slip.text, /sidegraft remove quick-thread/);
  assert.equal((await run("remove", "quick-thread", "thread-notes")).code, 1);
  assert.deepEqual(await readdir(join(root, "plugins")), ["quick-thread", "thread-notes"]);
});

test("links made at the same time are all kept", async (t) => {
  const { run, home, root } = await makeHome(t);
  const ids = ["one", "two", "three"];
  for (const id of ids) await makePlugin(join(home, id), { id });
  for (const { code, text } of await Promise.all(ids.map((id) => run("link", id)))) assert.equal(code, 0, text);
  assert.equal(JSON.parse(await read(root, "config.json")).links.length, 3);
  await writeFile(join(root, "config.json"), "null");
  assert.match((await run("list")).text, /Fix or delete it/);
});

test("new makes a plugin that builds; update refreshes copies", async (t) => {
  const { run, home, frontend, root } = await makeHome(t);
  assert.equal((await run("new", "my-plugin")).code, 0);
  assert.match(await read(home, "my-plugin", "sidegraft.json"), /"id": "my-plugin"/);
  assert.ok(existsSync(join(frontend, "sidegraft", "plugins", "my-plugin", "main.js")));
  assert.equal((await run("new", "my-plugin")).code, 1);
  await makePlugin(join(home, "demo"));
  await run("add", "./demo");
  await makePlugin(join(home, "demo"), { version: "1.1.0" });
  assert.match((await run("update")).text, /Demo 1\.0\.0 -> 1\.1\.0/);
  assert.match(await read(root, "plugins", "demo", "sidegraft.json"), /1\.1\.0/);
  // The note on where it came from is for updates only. T3 Code's window never gets it.
  assert.ok((await read(root, "plugins", "demo", ".source.json")).includes(JSON.stringify(join(home, "demo"))));
  assert.deepEqual(await readdir(join(frontend, "sidegraft", "plugins", "demo")), ["main.js", "sidegraft.json"]);
});

test("a plugin that cannot be added or updated does not hold up the others", async (t) => {
  const { run, home, root, frontend } = await makeHome(t);
  await mkdir(join(home, "bad"));
  await writeFile(join(home, "bad", "sidegraft.json"), "{}");
  await makePlugin(join(home, "demo"));
  await makePlugin(join(home, "other"), { id: "other", name: "Other" });
  const added = await run("add", "./bad", "./demo", "./other", "quick-thread");
  assert.equal(added.code, 1);
  assert.match(added.text, /\.\/bad was not added/);
  assert.ok(existsSync(join(frontend, "sidegraft", "plugins", "other")));

  await rm(join(home, "demo"), { recursive: true });
  await makePlugin(join(home, "other"), { id: "other", name: "Other", version: "2.0.0" });
  await writeFile(join(root, "plugins", "quick-thread", "sidegraft.json"), "");
  const updated = await run("update");
  assert.equal(updated.code, 1);
  assert.match(updated.text, /demo: .*no longer exists/);
  assert.match(updated.text, /Other 1\.0\.0 -> 2\.0\.0/);
  assert.match(updated.text, /\(3 plugins\)/);
});

test("removing a linked plugin says how to unlink it", async (t) => {
  const { run, home } = await makeHome(t);
  await run("new", "mine");
  const { code, text } = await run("remove", "mine");
  assert.equal(code, 1);
  assert.ok(text.includes(`sidegraft unlink "${join(home, "mine")}"`), text);
});

test("watching rebuilds for a save made during a rebuild", { timeout: 30_000 }, async (t) => {
  const { run, home, frontend } = await makeHome(t);
  await run("new", "mine");
  const main = join(home, "mine", "main.js");
  const save = async (name) => {
    await writeFile(main, `export function activate() { /* ${name} */ }\n`);
  };
  const stop = new Error("stop");
  const built = [];
  // The log line comes right after a build, before the watcher looks at the files again.
  const log = (line) => {
    if (/Watching/.test(line)) writeFileSync(main, "export function activate() { /* two */ }\n");
    if (/plugins updated/.test(line)) {
      built.push(line);
      if (built.length === 1) writeFileSync(main, "export function activate() { /* three */ }\n");
      if (built.length === 2) throw stop;
    }
    if (line === stop.message) throw stop;
  };
  await save("one");
  await run("sync");
  await assert.rejects(run("sync", "--watch", { log }), stop);
  assert.match(await read(frontend, "sidegraft", "plugins", "mine", "main.js"), /three/);
});

test("plugins from the internet need a yes", async (t) => {
  const { run, root } = await makeHome(t);
  const fetcher = () => assert.fail("nothing may be downloaded before the user agrees");
  assert.equal((await run("add", "t3plus", { fetcher })).code, 1);
  assert.equal((await run("add", "someone/plugin", { fetcher })).code, 1);
  assert.equal((await run("add", "nothing-here")).code, 1);
  assert.ok(!existsSync(join(root, "plugins")));
});

test("doctor says when T3 Code uses the folder, and never writes T3 Code's settings", async (t) => {
  const { run, home, frontend } = await makeHome(t);
  await run();
  const settings = join(home, ".t3", "userdata", "desktop-settings.json");
  await mkdir(join(home, ".t3", "userdata"), { recursive: true });
  const text = JSON.stringify({ customFrontend: { directory: frontend } });
  await writeFile(settings, text);
  assert.match((await run("doctor")).text, /Switched on in T3 Code/);
  assert.match((await run()).text, /is using this folder/);
  assert.equal(await readFile(settings, "utf8"), text);
});

test("the command line: options, their values, and what is not known", async (t) => {
  const { home, app } = await makeHome(t);
  const run = async (...args) => {
    const lines = [];
    const code = await main(args, { platform: "linux", home, env: {}, cwd: home, log: (line) => lines.push(line) });
    return { code, text: lines.join("\n") };
  };
  const { version } = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  for (const args of [["-v"], ["--version"], ["list", "--version"]]) assert.deepEqual(await run(...args), { code: 0, text: version });
  for (const args of [["--help"], ["-h"], ["help"], ["sync", "--help"]]) assert.match((await run(...args)).text, /--app <path>/);
  for (const [args, reason] of [
    [["--nope"], /no option --nope/], [["-x"], /no option -x/], [["dance"], /no command "dance"/], [["toString"], /no command/],
    [["sync", "--app"], /--app needs a value/], [["--app", "--yes"], /--app needs a value/], [["--app="], /--app needs a value/], [["--yes=no"], /--yes takes no value/],
  ]) {
    const { code, text } = await run(...args);
    assert.equal(code, 1);
    assert.match(text, reason);
    assert.match(text, /^[^\n]*sidegraft --help\.$/);
  }
  assert.match((await run()).text, /No T3 Code app was found.*--app/);
  assert.equal((await run(`--app=${app}`, "sync")).code, 0);
});

test("a move that is refused for a moment is tried again, and other errors are not", async (t) => {
  if (process.platform === "win32" || process.getuid() === 0) return;
  const { home } = await makeHome(t);
  const locked = join(home, "locked");
  await mkdir(locked);
  await writeFile(join(home, "a.txt"), "a");
  await chmod(locked, 0o500);
  setTimeout(() => chmodSync(locked, 0o700), 100);
  await move(join(home, "a.txt"), join(locked, "a.txt"));
  assert.equal(await read(locked, "a.txt"), "a");
  await assert.rejects(move(join(home, "gone"), join(locked, "b.txt")), { code: "ENOENT" });
});

test("tags go in once, into a page that still looks right", () => {
  assert.throws(() => injectTags(injectTags(PAGE, "1"), "1"), /already contains/);
  assert.throws(() => injectTags("<html><head></head></html>", "1"), /changed shape/);
});

test("a lock left by a dead process is taken over; a live one is waited for", async (t) => {
  const { root } = await makeHome(t);
  const paths = { root, lock: join(root, "sync.lock") };
  await claimHome(paths);
  await writeFile(paths.lock, "999999999");
  assert.equal(await withLock(paths, async () => "ran"), "ran");
  await writeFile(paths.lock, String(process.pid));
  await assert.rejects(withLock(paths, async () => {}, { waitMs: 300 }), /still busy/);
  assert.equal(await read(paths.lock), String(process.pid));
  // Empty: from a run that ended before it could say who it was. Only an old one is taken over.
  await writeFile(paths.lock, "");
  await assert.rejects(withLock(paths, async () => {}, { waitMs: 300 }), /still busy/);
  await utimes(paths.lock, new Date(0), new Date(0));
  let inside = 0;
  await Promise.all(Array.from({ length: 6 }, () => withLock(paths, async () => {
    inside += 1;
    assert.equal(inside, 1);
    await new Promise((done) => setTimeout(done, 5));
    inside -= 1;
  })));
  assert.deepEqual((await readdir(root)).filter((name) => name.startsWith("sync.lock")), []);
});
