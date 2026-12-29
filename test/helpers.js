// Builds small stand-ins for the T3 Code app and for release zips.
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import zlib from "node:zlib";
import { openAsar } from "../src/host/asar.js";
import { main } from "../src/host/cli.js";
import { sha256 } from "../src/host/hash.js";
import { PROBES } from "../src/runtime/selectors.js";

const opened = new WeakMap();

/** A folder that is deleted after the test. */
export async function makeFolder(t) {
  const folder = await mkdtemp(join(tmpdir(), "sidegraft-test-"));
  t.after(async () => {
    // Windows cannot delete a folder with an open file in it.
    for (const archive of opened.get(t) ?? []) await archive.close();
    await rm(folder, { recursive: true, force: true });
  });
  return folder;
}

/** Opens an archive inside a folder from `makeFolder`. It is closed after the test. */
export async function openFor(t, path) {
  const archive = await openAsar(path);
  opened.set(t, [...opened.get(t) ?? [], archive]);
  return archive;
}

/** A page like the one T3 Code ships. */
export const PAGE = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>T3 Code</title>
    <script type="module" crossorigin src="/assets/index.js"></script>
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>
`;

const nested = (depth) => {
  let node = {};
  for (let i = 0; i < depth; i += 1) node = { files: { a: node } };
  return node;
};
/** Ways to damage an archive. Each gets the index and the entry of the last file. */
const DAMAGE = {
  "no files": (index) => { index.files = null; },
  "files in a list": (index) => { index.files = []; },
  "null entry": (index) => { index.files.odd = null; },
  "text entry": (index) => { index.files.odd = "x"; },
  "number as folder": (index) => { index.files.odd = { files: 5 }; },
  "endless folders": (index) => { index.files.odd = nested(200); },
  link: (index) => { index.files.odd = { link: "../elsewhere" }; },
  "name that leaves the folder": (index, file) => { index.files[".."] = { files: { "odd.txt": file } }; },
  "negative size": (_, file) => { file.size = -1; },
  "fractional size": (_, file) => { file.size = 1.5; },
  "text size": (_, file) => { file.size = String(file.size); },
  "no size": (_, file) => { delete file.size; },
  "huge size": (_, file) => { file.size = 2 ** 52; },
  "number offset": (_, file) => { file.offset = Number(file.offset); },
  "negative offset": (_, file) => { file.offset = "-5"; },
  "offset outside": (_, file) => { file.offset = "999999"; },
  "endless offset": (_, file) => { file.offset = "9".repeat(400); },
  "wrong hash": (_, file) => { file.integrity.hash = sha256("something else"); },
  "no hash": (_, file) => { delete file.integrity.hash; },
};
export const DAMAGE_KINDS = Object.keys(DAMAGE);

/** An Electron archive of path -> content. The paths in `unpacked` are only listed, as files kept beside the archive. */
export function makeAsar(files, { unpacked = [], damage } = {}) {
  const index = { files: {} };
  const contents = [];
  let offset = 0;
  let file;
  for (const [path, content] of Object.entries(files)) {
    const data = Buffer.from(content);
    const hash = sha256(data);
    file = { size: data.length, integrity: { algorithm: "SHA256", hash, blockSize: 4 * 1024 * 1024, blocks: [hash] } };
    if (unpacked.includes(path)) file.unpacked = true;
    else {
      file.offset = String(offset);
      offset += data.length;
      contents.push(data);
    }
    const folders = path.split("/");
    const name = folders.pop();
    let folder = index;
    for (const part of folders) folder = folder.files[part] ??= { files: {} };
    folder.files[name] = file;
  }
  if (damage) DAMAGE[damage](index, file);
  const json = Buffer.from(JSON.stringify(index));
  const padding = Buffer.alloc(-json.length & 3);
  const payload = 4 + json.length + padding.length;
  const prefix = Buffer.alloc(16);
  for (const [at, value] of [4, payload + 4, payload, json.length].entries()) prefix.writeUInt32LE(value, at * 4);
  return Buffer.concat([prefix, json, padding, ...contents]);
}

export const clientFiles = ({ version = "0.1.18", script = PROBES.join(" "), extra = {} } = {}) => ({
  "package.json": JSON.stringify({ name: "t3code", version }),
  "apps/server/dist/client/index.html": PAGE,
  "apps/server/dist/client/assets/index.js": script,
  ...extra,
});

/** A temporary home with a T3 Code app in it, and a way to run the command line there. */
export async function makeHome(t, { platform = "darwin", files = clientFiles() } = {}) {
  const home = await makeFolder(t);
  const app = platform === "win32" ? join(home, "Local", "Programs", "t3code") : join(home, "Applications", "T3 Code (Test).app");
  const archive = platform === "win32" ? join(app, "resources", "server.asar") : join(app, "Contents", "Resources", "app.asar");
  await mkdir(dirname(archive), { recursive: true });
  await writeFile(archive, makeAsar(files));
  if (platform === "win32") await writeFile(join(app, "T3 Code.exe"), "");
  const root = join(home, ".sidegraft");
  const run = async (...args) => {
    const lines = [];
    const options = args.length && typeof args.at(-1) === "object" ? args.pop() : {};
    const code = await main([...args, "--app", app], { platform, home, env: {}, cwd: home, log: (line) => lines.push(String(line)), ask: async () => false, ...options });
    return { code, text: lines.join("\n") };
  };
  let ticks = 0;
  /** What an app update does: another archive in the same place. */
  const updateApp = async (next) => {
    await writeFile(archive, makeAsar(next));
    const time = new Date(Date.now() + (ticks += 5000));
    await utimes(archive, time, time);
  };
  return { home, app, archive, root, run, updateApp, frontend: join(root, "frontend", platform === "win32" ? "t3code" : "t3-code-test") };
}

export async function makePlugin(folder, manifest = {}, files = { "main.js": "export function activate() {}\n" }) {
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "sidegraft.json"), JSON.stringify({ id: "demo", name: "Demo", version: "1.0.0", api: 1, main: "main.js", ...manifest }));
  for (const [name, data] of Object.entries(files)) {
    await mkdir(dirname(join(folder, name)), { recursive: true });
    await writeFile(join(folder, name), data);
  }
  return folder;
}

/** Little-endian fields, each [bytes, value]. */
const fields = (...list) => Buffer.concat(list.map(([bytes, value]) => {
  const field = Buffer.alloc(bytes);
  field.writeUIntLE(value, 0, bytes);
  return field;
}));

/** A release zip with these files (path -> text). Method 0 stores them, 8 deflates them. */
export function makeZip(files, { method = 8 } = {}) {
  let position = 0;
  const members = Object.entries(files).map(([path, text]) => {
    const body = method === 8 ? zlib.deflateRawSync(text) : Buffer.from(text);
    const name = Buffer.from(path);
    // Both records of a file share this middle part: version to name length, then no extra field.
    const facts = fields([2, 20], [2, 0], [2, method], [4, 0], [4, zlib.crc32?.(Buffer.from(text)) ?? 0], [4, body.length], [4, Buffer.byteLength(text)], [2, name.length], [2, 0]);
    const content = Buffer.concat([fields([4, 0x04034b50]), facts, name, body]);
    const listing = Buffer.concat([fields([4, 0x02014b50], [2, 20]), facts, fields([2, 0], [2, 0], [2, 0], [4, 0], [4, position]), name]);
    position += content.length;
    return { content, listing };
  });
  const listings = Buffer.concat(members.map(({ listing }) => listing));
  const summary = fields([4, 0x06054b50], [2, 0], [2, 0], [2, members.length], [2, members.length], [4, listings.length], [4, position], [2, 0]);
  return Buffer.concat([...members.map(({ content }) => content), listings, summary]);
}
