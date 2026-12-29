import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { sha256 } from "../src/host/hash.js";
import { convertDitherCode } from "../src/host/dither-code.js";
import { makeHome, makeZip } from "./helpers.js";

// A made-up release in the shape of the real one. None of dither-code's code is in this repository.
const FILES = { "content.js": "/* script */", "content.css": "/* style */", "assets/a.png": "png" };
function release(change = {}) {
  const listing = { name: "t3plus", version: "1.2.3", files: Object.fromEntries(Object.entries(FILES).map(([name, data]) => [name, sha256(data)])) };
  return makeZip({ LICENSE: "PolyForm", "t3plus/files.json": JSON.stringify(listing), ...Object.fromEntries(Object.entries(FILES).map(([name, data]) => [`t3plus/${name}`, data])), ...change });
}

test("converts a release without changing its files, and keeps the license beside them", () => {
  const files = convertDitherCode(release());
  for (const [name, data] of Object.entries(FILES)) assert.equal(files.get(name).toString(), data);
  assert.equal(files.get("LICENSE").toString(), "PolyForm");
  assert.equal(JSON.parse(files.get("sidegraft.json")).license, "PolyForm-Noncommercial-1.0.0");
});

test("refuses a damaged release", () => {
  assert.throws(() => convertDitherCode(release({ "t3plus/content.js": "changed" })), /damaged \(content\.js\)/);
  assert.throws(() => convertDitherCode(makeZip({ "readme.txt": "x" })), /not a dither-code/);
});

test("installs from GitHub once agreed to, checking the download", async (t) => {
  const { run, frontend } = await makeHome(t);
  const zip = release();
  const fetcher = (digest, name = "dither-code") => async (url) => url.startsWith("https://api.github.com/repos/alextyhwang/dither-code/releases/latest")
    ? Response.json({ tag_name: "v1.2.3", assets: [{ name: `${name}-desktop-v1.2.3.zip`, browser_download_url: "https://example.test/x.zip", digest }] })
    : new Response(zip);
  assert.match((await run("add", "dither-code", "--yes", { fetcher: fetcher("sha256:bad") })).text, /does not match GitHub's checksum/);
  const { code, text } = await run("add", "t3plus", "--yes", { fetcher: fetcher(`sha256:${sha256(zip)}`, "t3plus") });
  assert.equal(code, 0, text);
  assert.match(text, /noncommercial use only/);
  assert.ok(existsSync(join(frontend, "t3plus", "assets", "a.png")));
  assert.match(await readFile(join(frontend, "sidegraft", "early.js"), "utf8"), /"base":"\/t3plus\/"/);
  assert.equal((await run("update", { fetcher: fetcher() })).code, 0);
  assert.match((await run("remove", "t3plus")).text, /Removed dither-code/);
  assert.ok(!existsSync(join(frontend, "t3plus")));
});
