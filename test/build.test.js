// The parts under the command line: errors, paths, archives, finding apps, and making the folder.
import assert from "node:assert/strict";
import { existsSync, readdirSync, utimesSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, win32 } from "node:path";
import { test } from "node:test";
import { archiveStamp, findApps, openClient } from "../src/host/app.js";
import { isSafeName, openAsar } from "../src/host/asar.js";
import { injectTags, readBuild, removeFrontends, syncApp } from "../src/host/build.js";
import { fail, isExpected } from "../src/host/errors.js";
import { isInside } from "../src/host/paths.js";
import { readPlugin } from "../src/host/plugins.js";
import { PROBES } from "../src/runtime/selectors.js";
import { clientFiles, DAMAGE_KINDS, makeAsar, makeHome, makePlugin, PAGE } from "./helpers.js";

const CLIENT = "apps/server/dist/client";
const RECORD = "sidegraft-build.json";
const text = (...path) => readFile(join(...path), "utf8");

async function makeFolder(t) {
  const folder = await mkdtemp(join(tmpdir(), "sidegraft-test-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  return folder;
}

/** An app, and a way to build it with the given plugins. */
async function makeBuild(t, options) {
  const made = await makeHome(t, options);
  const frontendDir = dirname(made.frontend);
  const [app] = await findApps({ only: made.app });
  const plugin = async (manifest, files) => readPlugin(await makePlugin(join(made.home, manifest.id), manifest, files));
  const sync = (plugins = [], more = {}) => syncApp(app, { plugins, frontendDir, ...more });
  return { ...made, frontendDir, app: { ...app }, plugin, sync };
}

/** Every file below a folder, with what would change if it were written again. */
async function snapshot(folder) {
  const names = (await readdir(folder, { recursive: true })).sort();
  return Promise.all(names.map(async (name) => {
    const { ino, mtimeMs } = await stat(join(folder, name));
    return `${name} ${ino} ${mtimeMs}`;
  }));
}

test("errors: problems to act on, and bugs", () => {
  const caught = (work) => { try { return work(); } catch (error) { return error; } };
  assert.equal(isExpected(caught(() => fail("x"))), true);
  for (const code of ["ENOENT", "ECONNREFUSED", "EAI_AGAIN"]) assert.equal(isExpected(Object.assign(new Error("x"), { code })), true);
  for (const error of [new TypeError("x"), caught(() => Buffer.from(1)), Object.assign(new Error("x"), { code: 1 }), undefined, "ENOENT"]) assert.equal(isExpected(error), false);
});

test("isInside: siblings, odd names and Windows drives", () => {
  for (const child of ["/a/b", "/a/b/c", "/a/b/..c", "/a/b/..c/d"]) assert.equal(isInside("/a/b", child), true, child);
  for (const child of ["/a", "/a/bc", "/a/c", "/"]) assert.equal(isInside("/a/b", child), false, child);
  assert.equal(isInside("C:\\a", "c:\\A\\b", win32), true);
  for (const child of ["D:\\a\\b", "C:\\ab", "\\\\server\\a\\b"]) assert.equal(isInside("C:\\a", child, win32), false, child);
});

test("asar: names that mean the same on macOS and Windows", () => {
  for (const name of ["a", ".vite", "..a", "a b.js", "console.js", "com10", "nulls.txt", "é"]) assert.equal(isSafeName(name), true, name);
  for (const name of ["NUL", "con.js", "aux .txt", "COM1", "lpt9.log", "com¹", "a ", "a?", "a*", "a<b", 'a"', "a|b", "a\n", "x".repeat(256), undefined, 1]) assert.equal(isSafeName(name), false, String(name));
});

test("asar: files kept beside the archive", async (t) => {
  const folder = await makeFolder(t);
  const path = join(folder, "app.asar");
  await writeFile(path, makeAsar({ "a/b.txt": "hello" }, { unpacked: ["a/b.txt"] }));
  const archive = await openAsar(path);
  t.after(archive.close);
  const read = () => archive.read(archive.lookup(["a", "b.txt"]), ["a", "b.txt"]);
  await assert.rejects(read, /cannot be read.*try again/);
  await mkdir(join(`${path}.unpacked`, "a"), { recursive: true });
  for (const [data, reason] of [["hell", /size/], ["hullo", /checksum/]]) {
    await writeFile(join(`${path}.unpacked`, "a", "b.txt"), data);
    await assert.rejects(read, reason);
  }
  await writeFile(join(`${path}.unpacked`, "a", "b.txt"), "hello");
  assert.equal((await read()).toString(), "hello");
});

test("asar: the id follows the content", async (t) => {
  const folder = await makeFolder(t);
  const id = async (files) => {
    await writeFile(join(folder, "x.asar"), makeAsar(files));
    const archive = await openAsar(join(folder, "x.asar"));
    await archive.close();
    return archive.id;
  };
  assert.equal(await id({ a: "one" }), await id({ a: "one" }));
  assert.notEqual(await id({ a: "one" }), await id({ a: "two" }));
});

test("asar: every kind of damage is a plain message, and leaves nothing open", async (t) => {
  const path = join(await makeFolder(t), "app.asar");
  const openFiles = () => (process.platform === "win32" ? 0 : readdirSync("/dev/fd").length);
  const before = openFiles();
  const useAll = async (data) => {
    await writeFile(path, data);
    const archive = await openAsar(path);
    try {
      for (const [name, node] of archive.list([])) await archive.read(node, name.split("/"));
    } finally {
      await archive.close();
    }
  };
  const good = makeAsar({ "a/b.txt": "hello", "c.txt": "there" });
  await useAll(good);
  for (let length = 0; length < good.length; length += 1) await assert.rejects(useAll(good.subarray(0, length)), isExpected, `cut at ${length}`);
  await assert.rejects(useAll(good.subarray(0, -1)), /try again when the update is done/);
  for (let at = 0; at < 16; at += 1) {
    for (const value of [0, 0x7f, 0xff]) {
      const bad = Buffer.from(good);
      bad[at] = value;
      if (!bad.equals(good)) await useAll(bad).catch((error) => assert.ok(isExpected(error), `byte ${at}: ${error.stack}`));
    }
  }
  for (const damage of DAMAGE_KINDS) await assert.rejects(useAll(makeAsar({ "a/b.txt": "hello", "c.txt": "there" }, { damage })), isExpected, damage);
  assert.equal(openFiles(), before);
});

test("apps: which ones are found, and what their folders are called", async (t) => {
  const { home } = await makeHome(t);
  const add = async (...path) => {
    await mkdir(dirname(join(home, ...path)), { recursive: true });
    await writeFile(join(home, ...path), "");
  };
  const mac = ["Contents", "Resources", "app.asar"];
  for (const name of ["T3 Code.app", "T3 Code (Some Channel).app", "T3 Codec.app", "Other.app"]) await add("Applications", name, ...mac);
  await mkdir(join(home, "Applications", "T3 Code (Empty).app"));
  // The computer the test runs on may have T3 Code too.
  const found = (await findApps({ platform: "darwin", home, env: {} })).filter(({ path }) => path.startsWith(home));
  assert.deepEqual(found.map(({ name, slug }) => [name, slug]), [["T3 Code", "t3-code"], ["T3 Code (Some Channel)", "t3-code-some-channel"], ["T3 Code (Test)", "t3-code-test"]]);

  // Naming the app or its archive comes to the same.
  assert.deepEqual(await findApps({ only: found[0].archive }), [found[0]]);
  assert.deepEqual(await findApps({ only: `${found[0].path}/`, platform: "linux" }), [found[0]]);
  await add("loose", "日本.asar");
  assert.equal((await findApps({ only: join(home, "loose", "日本.asar") }))[0].slug, "t3-code");
  await assert.rejects(findApps({ only: join(home, "Applications", "T3 Code (Empty).app") }), /no T3 Code app/);
  assert.deepEqual(await findApps({ platform: "linux", home, env: {} }), []);

  const env = { LOCALAPPDATA: join(home, "Local"), ProgramFiles: join(home, "Program Files") };
  await add("Program Files", "t3code", "resources", "app.asar");
  await add("Program Files", "t3code", "T3 Code (Beta).exe");
  const windows = await findApps({ platform: "win32", home, env });
  assert.deepEqual(windows.map(({ name, slug }) => [name, slug]), [["T3 Code (Beta)", "t3code"]]);
  assert.match(windows[0].archive, /app\.asar$/);
  await add("Program Files", "t3code", "resources", "server.asar");
  assert.match((await findApps({ platform: "win32", home, env }))[0].archive, /server\.asar$/);
  assert.deepEqual(await findApps({ platform: "win32", home, env: {} }), []);
});

test("apps: only versions that can load a frontend", async (t) => {
  const { app, archive, updateApp } = await makeBuild(t);
  for (const version of ["0.1.16", "0.1.16-nightly.3", "0.2.0", "1.0.0"]) {
    await updateApp(clientFiles({ version }));
    const client = await openClient(app);
    assert.equal(client.version, version);
    assert.deepEqual(client.files.map(([name]) => name), ["index.html", "assets/index.js"]);
    await client.close();
  }
  for (const version of ["0.1.15", "0.0.99"]) {
    await updateApp(clientFiles({ version }));
    await assert.rejects(openClient(app), /cannot load a custom frontend/);
  }
  for (const content of ["{}", "null", "not json", '{"version":17}', '{"version":"new"}']) {
    await updateApp({ ...clientFiles(), "package.json": content });
    await assert.rejects(openClient(app), /version .* cannot be read/);
  }
  await updateApp({ "package.json": '{"version":"0.1.18"}' });
  await assert.rejects(openClient(app), /no web client/);
  const stamp = await archiveStamp(app);
  assert.equal(await archiveStamp(app), stamp);
  await updateApp(clientFiles());
  assert.notEqual(await archiveStamp(app), stamp);
  await rm(archive);
  assert.equal(await archiveStamp(app), null);
});

test("tags: comments and scripts that mention tags do not mislead", () => {
  const page = '<html><head><!-- <meta charset="x"> </head> --><script>"</head>"</script><META CHARSET="UTF-8"><title>é</title></head><body><div id="root"></div></body></html>';
  const tagged = injectTags(page, "v");
  assert.ok(tagged.includes('<META CHARSET="UTF-8"><script src="/sidegraft/early.js?v=v"></script><title>'));
  assert.ok(tagged.includes('<script type="module" src="/sidegraft/runtime/index.js?v=v"></script></head><body>'));
  assert.throws(() => injectTags('<head></head><body><meta charset="utf-8"><div id="root">', "v"), /changed shape/);
  assert.throws(() => injectTags(PAGE.replace('id="root"', 'id="app"'), "v"), /changed shape/);
});

test("build: what the page is told is safe in scripts and pages", async (t) => {
  const { sync, plugin, frontend } = await makeBuild(t, { files: clientFiles({ script: PROBES.slice(2).join(" ") }) });
  const name = "</script><!-- $& \u2028 x";
  const result = await sync([await plugin({ id: "odd", name }), await plugin({ id: "open", publicPath: "open" })]);
  assert.deepEqual([result.changed, result.folder, result.missingProbes], ["all", frontend, PROBES.slice(0, 2).sort()]);
  const early = await text(frontend, "sidegraft", "early.js");
  const literal = /const build = (.*);\r?\n/.exec(early)[1];
  assert.doesNotMatch(literal, /[<>\u2028]/);
  const build = JSON.parse(literal);
  assert.deepEqual([build.t3Version, build.missingProbes, build.plugins[0].name], ["0.1.18", result.missingProbes, name]);
  assert.deepEqual(build.plugins.map(({ base }) => base), ["/sidegraft/plugins/odd/", "/open/"]);
  assert.match(build.plugins[0].digest, /^[0-9a-f]{12}$/);
  assert.ok((await text(frontend, "index.html")).includes(`early.js?v=${build.graftId.slice(0, 12)}"`));
  assert.ok(existsSync(join(frontend, "sidegraft", "runtime", "index.js")) && !existsSync(join(frontend, "sidegraft", "runtime", "early.js")));
  assert.equal((await readBuild(frontend)).t3Version, "0.1.18");
});

test("build: nothing to do means nothing is written", async (t) => {
  const { sync, plugin, frontendDir } = await makeBuild(t);
  const demo = await plugin({ id: "demo" });
  await sync([demo]);
  const before = await snapshot(frontendDir);
  assert.equal((await sync([demo])).changed, "none");
  assert.deepEqual(await snapshot(frontendDir), before);
  assert.equal((await sync([demo], { force: true })).changed, "all");
  assert.notDeepEqual(await snapshot(frontendDir), before);
});

test("build: public paths come and go, and never cover T3 Code's own files", async (t) => {
  const { sync, plugin, frontend, frontendDir } = await makeBuild(t, { files: clientFiles({ extra: { [`${CLIENT}/Fonts/a.woff`]: "f" } }) });
  const art = await plugin({ id: "art", publicPath: "art" });
  await sync();
  assert.equal((await sync([art])).changed, "plugins");
  assert.ok(existsSync(join(frontend, "art", "main.js")));
  await assert.rejects(sync([await plugin({ id: "fonts", publicPath: "fonts" })]), /which T3 Code itself uses/);
  assert.ok(existsSync(join(frontend, "art", "main.js")));
  assert.equal((await sync()).changed, "plugins");
  assert.ok(!existsSync(join(frontend, "art")));
  assert.equal(await text(frontend, "Fonts", "a.woff"), "f");
  assert.deepEqual(await readdir(frontendDir), ["t3-code-test"]);
});

test("build: an app updated during the copy is not used", async (t) => {
  const { sync, plugin, archive, frontend, frontendDir } = await makeBuild(t);
  await sync();
  const before = await snapshot(frontend);
  const demo = await plugin({ id: "demo" });
  let ticks = 0;
  const files = { *[Symbol.iterator]() { utimesSync(archive, 1, (ticks += 1)); yield* demo.files; } };
  for (const force of [false, true]) {
    await assert.rejects(sync([{ ...demo, files }], { force }), /updated while .* sync again/);
    assert.deepEqual(await snapshot(frontend), before);
    assert.deepEqual(await readdir(frontendDir), ["t3-code-test"]);
  }
});

test("build: a stop while folders are swapped brings the last good one back", async (t) => {
  const { sync, updateApp, frontend, frontendDir } = await makeBuild(t);
  await sync();
  await rename(frontend, `${frontend}.old`);
  await mkdir(`${frontend}.new`);
  // As left by a stop during the very first write.
  await writeFile(join(`${frontend}.new`, `${RECORD}.123.tmp`), "{");
  await updateApp({ "package.json": "{}" });
  await assert.rejects(sync(), /cannot be read/);
  assert.ok(existsSync(join(frontend, "index.html")));
  assert.deepEqual(await readdir(frontendDir), ["t3-code-test"]);
});

test("build: a plugin update that is refused leaves the last build working", async (t) => {
  const { sync, plugin, frontend } = await makeBuild(t);
  await sync([await plugin({ id: "first" })]);
  const page = await text(frontend, "index.html");
  const record = await text(frontend, RECORD);
  await rm(join(frontend, "index.html"));
  await mkdir(join(frontend, "index.html", "in-the-way"), { recursive: true });
  const art = await plugin({ id: "art", publicPath: "art" });
  await assert.rejects(sync([art]), isExpected);
  await rm(join(frontend, "index.html"), { recursive: true });
  await writeFile(join(frontend, "index.html"), page);
  assert.equal(await text(frontend, RECORD), record);
  assert.ok(existsSync(join(frontend, "sidegraft", "plugins", "first", "main.js")));
  assert.ok(!existsSync(join(frontend, "art")));
  assert.deepEqual((await readdir(dirname(frontend))).length, 1);
  assert.equal((await sync([art])).changed, "plugins");
});

test("build: an unfinished plugin update does not look finished", async (t) => {
  const { sync, frontend, app } = await makeBuild(t);
  await sync();
  const page = await text(frontend, "index.html");
  // What a run that is killed while it swaps folders leaves.
  const { clientId, ...rest } = await readBuild(frontend);
  await writeFile(join(frontend, RECORD), JSON.stringify({ ...rest, clientId: null, tops: ["sidegraft", "art"] }));
  await writeFile(join(frontend, `${RECORD}.123.tmp`), "{");
  await mkdir(join(frontend, "art"));
  const client = await openClient(app);
  await client.close();
  assert.equal(clientId, client.id);
  assert.equal((await sync()).changed, "plugins");
  assert.equal((await readBuild(frontend)).clientId, client.id);
  for (const name of ["art", `${RECORD}.123.tmp`]) assert.ok(!existsSync(join(frontend, name)), name);
  // A page that was deleted or replaced is put back too.
  await writeFile(join(frontend, "index.html"), PAGE);
  assert.equal((await sync()).changed, "plugins");
  assert.equal(await text(frontend, "index.html"), page);
});

test("build: only folders with Sidegraft's record are its own", async (t) => {
  const { sync, frontend, frontendDir, home } = await makeBuild(t);
  assert.deepEqual(await removeFrontends(frontendDir), []);
  for (const record of ['{"createdBy":"someone"}', "null", "{", ""]) {
    await mkdir(frontend, { recursive: true });
    await writeFile(join(frontend, RECORD), record);
    assert.equal(await readBuild(frontend), null);
    await assert.rejects(sync(), /in the way.*Nothing in it was changed/);
    assert.deepEqual(await removeFrontends(frontendDir), []);
    assert.equal(await text(frontend, RECORD), record);
    await rm(frontend, { recursive: true });
  }
  await mkdir(frontend);
  assert.equal((await sync()).changed, "all");
  await mkdir(join(frontendDir, "mine"));
  if (process.platform !== "win32") {
    await rename(frontend, join(home, "elsewhere"));
    await symlink(join(home, "elsewhere"), frontend);
    await assert.rejects(sync(), /in the way.*Nothing in it was changed/);
    await rm(frontend);
    await rename(join(home, "elsewhere"), frontend);
  }
  assert.deepEqual(await removeFrontends(frontendDir), [frontend]);
  assert.deepEqual(await readdir(frontendDir), ["mine"]);
});

test("asar: two names that Macs and Windows take for one are refused", async (t) => {
  const path = join(await makeFolder(t), "app.asar");
  await writeFile(path, makeAsar({ "a/X.js": "1", "a/x.js": "2", "b/X.js": "3" }));
  const archive = await openAsar(path);
  t.after(archive.close);
  assert.throws(() => archive.list(["a"]), /two files called/);
  assert.equal(archive.list(["b"]).length, 1);
});
