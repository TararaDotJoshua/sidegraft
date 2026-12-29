import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { isSafeName, openAsar } from "../src/host/asar.js";
import { unzip } from "../src/host/zip.js";
import { makeAsar, makeZip } from "./helpers.js";

async function saved(t, data) {
  const folder = await mkdtemp(join(tmpdir(), "sidegraft-test-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, "app.asar");
  await writeFile(path, data);
  return path;
}

test("asar: lists and reads files", async (t) => {
  const archive = await openAsar(await saved(t, makeAsar({ "a/b.txt": "hello", "a/c/d.txt": "deep", "e.txt": "no" })));
  t.after(archive.close);
  const files = archive.list(["a"]);
  assert.deepEqual(files.map(([name]) => name), ["b.txt", "c/d.txt"]);
  assert.equal((await archive.read(files[1][1], ["a", "c", "d.txt"])).toString(), "deep");
  assert.equal(archive.lookup(["a", "__proto__"]), undefined);
});

test("asar: says what is wrong with a damaged archive", async (t) => {
  const use = async (data) => {
    const archive = await openAsar(await saved(t, data));
    try {
      for (const [name, node] of archive.list([])) await archive.read(node, name.split("/"));
    } finally {
      await archive.close();
    }
  };
  const files = { "a/b.txt": "hello", "c.txt": "there" };
  const cases = { "wrong hash": /c\.txt does not match its checksum/, "offset outside": /invalid position/, link: /has a link at odd/, "name that leaves the folder": /unsafe file name/ };
  for (const [damage, reason] of Object.entries(cases)) await assert.rejects(use(makeAsar(files, { damage })), reason, damage);
  await assert.rejects(use(Buffer.from("Some text that was never an archive.")), /not an asar/);
  await assert.rejects(use(makeAsar(files).subarray(0, 60)), /ends early/);
});

test("asar: reads only regular files with safe names", async (t) => {
  const archive = await openAsar(await saved(t, makeAsar({ "a/b.txt": "hello" }, { damage: "link" })));
  t.after(archive.close);
  for (const parts of [["a"], ["odd"], ["gone"]]) await assert.rejects(archive.read(archive.lookup(parts), parts), /not a regular file/);
  const node = archive.lookup(["a", "b.txt"]);
  for (const parts of [[], ["..", "b.txt"], ["a/b.txt"]]) await assert.rejects(archive.read(node, parts), /unsafe name/);
  for (const name of ["", ".", "..", "a/b", "a\\b", "C:b", "a."]) assert.equal(isSafeName(name), false, name);
});

test("zip: reads both kinds and refuses damage", () => {
  for (const method of [0, 8]) assert.equal(unzip(makeZip({ "a/b.txt": "hello" }, { method })).get("a/b.txt").toString(), "hello");
  assert.throws(() => unzip(makeZip({ "../b.txt": "x" })), /unsafe/);
  assert.throws(() => unzip(Buffer.from("nope, not a zip file at all, really")), /damaged/);
  const broken = makeZip({ "a.txt": "hello hello hello" }, { method: 0 });
  broken[40] ^= 0xff;
  if (process.versions.node >= "22") assert.throws(() => unzip(broken), /incomplete/);
});
