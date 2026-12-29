// Makes the folder T3 Code loads: its own web client plus Sidegraft's part.
//
// Every folder made here holds a record, written before anything else, which says how far
// the folder is:
//   { createdBy }                        being filled or being deleted
//   { createdBy, copyOf, ... }           has the whole client; Sidegraft's part is being replaced
//   { createdBy, copyOf, clientId, ... } finished
// `tops` lists the top-level folders that are Sidegraft's: "sidegraft" and the plugins' public paths.
// So a run that stops anywhere leaves a folder that the next run repairs or clears away.
import { existsSync } from "node:fs";
import { lstat, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { PROBES } from "../runtime/selectors.js";
import { archiveStamp, openClient } from "./app.js";
import { isSafeName } from "./asar.js";
import { fail } from "./errors.js";
import { sha256 } from "./hash.js";
import { PACKAGE_ROOT } from "./paths.js";
import { readPluginFiles } from "./plugins.js";
import { move, writeAtomic } from "./store.js";

const RECORD = "sidegraft-build.json";
const CREATOR = "sidegraft";
const PAGE = "index.html";
const PART = "sidegraft";
const TOKEN = "__SIDEGRAFT_BUILD__";
const SHORT = 12;
const AT_ONCE = 32;

/** The record of a folder Sidegraft made, or null for any other folder. */
export async function readBuild(folder) {
  try {
    const record = JSON.parse(await readFile(join(folder, RECORD), "utf8"));
    return record?.createdBy === CREATOR ? record : null;
  } catch {
    return null;
  }
}

const writeRecord = (folder, record) => writeAtomic(join(folder, RECORD), `${JSON.stringify({ createdBy: CREATOR, ...record }, null, 2)}\n`);

const isUnfinishedRecord = (name) => name.startsWith(`${RECORD}.`) && name.endsWith(".tmp");

/** Refuses a place that holds something Sidegraft did not make. Free and empty places are fine. */
async function assertOurs(folder) {
  const info = await lstat(folder).catch((error) => (error.code === "ENOENT" ? null : Promise.reject(error)));
  if (!info || (info.isDirectory() && (await readBuild(folder)))) return;
  // A run that stopped while writing its very first file leaves only that file's temporary version.
  const isNothing = (name) => name === ".DS_Store" || isUnfinishedRecord(name);
  if (info.isDirectory() && (await readdir(folder)).every(isNothing)) return;
  fail(`${folder} is in the way: it holds something Sidegraft did not create. Nothing in it was changed. Move or rename it, then try again.`);
}

/** Deletes a folder Sidegraft made. Its record goes last, so what an interruption leaves is still known as Sidegraft's. */
async function discard(folder) {
  if (!existsSync(folder)) return;
  const remove = (path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  const record = await readBuild(folder);
  // Half deleted, it must not pass for a good one. (Only then: on a full disk, deleting must work without writing.)
  if (record?.copyOf) await writeRecord(folder, { t3Version: record.t3Version });
  for (const name of await readdir(folder)) if (name !== RECORD) await remove(join(folder, name));
  await remove(folder);
}

/** Clears the temporary folders. If a run stopped halfway through swapping folders, the last good one goes back first. */
async function tidy({ target, fresh, old }) {
  if (!existsSync(target) && (await readBuild(old))?.copyOf) await move(old, target);
  await discard(fresh);
  await discard(old);
}

/** Once this rejects, no write is still under way, so the folder can be deleted. Handles AT_ONCE items side by side. */
async function eachOf(items, handle) {
  const queue = [...items].values();
  const errors = [];
  const worker = async () => {
    for (const item of queue) {
      if (errors.length) return;
      try {
        await handle(item);
      } catch (error) {
        errors.push(error);
      }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  if (errors.length) throw errors[0];
}

async function put(folder, name, data) {
  const path = join(folder, ...name.split("/"));
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, data);
}

/** Adds Sidegraft's two script tags to T3 Code's page, and changes nothing else. */
export function injectTags(html, version) {
  if (html.includes("/sidegraft/")) fail("T3 Code's page already contains Sidegraft's tags.");
  // Comments and inline scripts may mention tags. Blanked out, every position stays the same.
  const tags = html.replace(/<!--[\s\S]*?-->|<(script|style|title)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, (text) => " ".repeat(text.length));
  const head = tags.search(/<head[\s>]/i);
  const end = tags.search(/<\/head\s*>/i);
  const charset = /<meta\s+charset\s*=[^>]*>/i.exec(tags);
  if (head < 0 || !charset || charset.index < head || charset.index > end || !/\sid="root"/.test(tags.slice(end))) {
    fail("T3 Code's page has changed shape. Sidegraft needs an update.");
  }
  const start = charset.index + charset[0].length;
  return `${html.slice(0, start)}<script src="/sidegraft/early.js?v=${version}"></script>${html.slice(start, end)}<script type="module" src="/sidegraft/runtime/index.js?v=${version}"></script>${html.slice(end)}`;
}

/** JSON that can stand in a script, also in one inside a page. */
const toLiteral = (value) => JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (sign) => `\\u${sign.charCodeAt(0).toString(16).padStart(4, "0")}`);

/** Everything Sidegraft adds, before it is known which probes are missing: that follows from what is in the id. */
async function planPart(client, plugins) {
  const { version } = JSON.parse(await readFile(join(PACKAGE_ROOT, "package.json"), "utf8"));
  const taken = new Set(client.files.map(([name]) => name.split("/")[0].toLowerCase()));
  if (taken.has(PART) || taken.has(RECORD)) fail("This T3 Code version has files where Sidegraft puts its own. Sidegraft needs an update.");

  const files = new Map();
  for (const [name, data] of await readPluginFiles(join(PACKAGE_ROOT, "src", "runtime"))) files.set(`${PART}/runtime/${name}`, data);
  const early = files.get(`${PART}/runtime/early.js`).toString("utf8");
  files.delete(`${PART}/runtime/early.js`);

  const listed = plugins.map(({ manifest, files: own, digest }) => {
    const { id, publicPath } = manifest;
    if (publicPath && taken.has(publicPath)) fail(`The plugin ${id} wants the folder "${publicPath}", which T3 Code itself uses. Remove the plugin, or update it.`);
    const folder = publicPath ?? `${PART}/plugins/${id}`;
    for (const [name, data] of own) files.set(`${folder}/${name}`, data);
    return { ...manifest, base: `/${folder}/`, digest: digest.slice(0, SHORT) };
  });

  const about = { sidegraft: version, t3Version: client.version };
  const id = sha256(JSON.stringify([about, client.id, early, listed, [...files].map(([name, data]) => [name, sha256(data)])]));
  return {
    id,
    files,
    tops: [PART, ...plugins.map(({ manifest }) => manifest.publicPath).filter(Boolean)],
    early: (missingProbes) => early.replaceAll(TOKEN, () => toLiteral({ ...about, graftId: id, missingProbes, plugins: listed })),
  };
}

/** Whether the page is the one this build wrote. It is not when someone deleted or replaced it. */
const hasPage = async (folder, graftId) => (await readFile(join(folder, PAGE), "utf8").catch(() => "")).includes(`?v=${graftId.slice(0, SHORT)}"`);

/** Puts a new Sidegraft part from `fresh` in place, and the page that loads it last. */
async function swapPart({ target, fresh, old }, record, tops) {
  const all = new Set([...tops, ...(record.tops ?? []).filter(isSafeName)]);
  await writeRecord(target, { ...record, clientId: null, tops: [...all] });
  await writeRecord(old, {});
  const undo = [];
  const swap = async (from, to) => {
    if (!existsSync(from)) return;
    await move(from, to);
    undo.unshift([to, from]);
  };
  try {
    for (const name of all) {
      await swap(join(target, name), join(old, name));
      await swap(join(fresh, name), join(target, name));
    }
    await move(join(fresh, PAGE), join(target, PAGE));
  } catch (error) {
    // The page still asks for the old part, so that has to be back before the temporary folders go.
    for (const [from, to] of undo) await move(from, to);
    await writeRecord(target, record);
    throw error;
  }
}

/** Brings an app's folder up to date, doing no more than needed. */
export async function syncApp(app, { plugins, frontendDir, force = false }) {
  const target = join(frontendDir, app.slug);
  const places = { target, fresh: `${target}.new`, old: `${target}.old` };
  const { fresh, old } = places;
  for (const folder of [target, fresh, old]) await assertOurs(folder);
  await tidy(places);
  for (const name of await readdir(target).catch(() => [])) if (isUnfinishedRecord(name)) await rm(join(target, name), { force: true });

  const stamp = await archiveStamp(app);
  const client = await openClient(app);
  try {
    const part = await planPart(client, plugins);
    const record = await readBuild(target);
    const result = (changed, { missingProbes }) => ({ folder: target, changed, t3Version: client.version, missingProbes });
    if (!force && record?.clientId === client.id && record.graftId === part.id && (await hasPage(target, part.id))) return result("none", record);

    const keepsClient = !force && record?.copyOf === client.id;
    const [, pageNode] = client.files.find(([name]) => name === PAGE);
    const page = injectTags((await client.read(PAGE, pageNode)).toString("utf8"), part.id.slice(0, SHORT));

    await writeRecord(fresh, { t3Version: client.version });
    const missing = new Set(PROBES);
    await eachOf(client.files, async ([name, node]) => {
      const isScript = name.endsWith(".js");
      if (name === PAGE || (keepsClient && !isScript)) return;
      const data = await client.read(name, node);
      if (isScript) for (const probe of missing) if (data.includes(probe)) missing.delete(probe);
      if (!keepsClient) await put(fresh, name, data);
    });
    const missingProbes = [...missing].sort();
    await eachOf(part.files, ([name, data]) => put(fresh, name, data));
    await put(fresh, `${PART}/early.js`, part.early(missingProbes));
    await put(fresh, PAGE, page);
    if (stamp === null || (await archiveStamp(app)) !== stamp) fail("T3 Code was updated while it was being copied. Run sidegraft sync again.");

    const finished = { copyOf: client.id, clientId: client.id, graftId: part.id, t3Version: client.version, missingProbes, tops: part.tops };
    if (keepsClient) {
      await swapPart(places, record, part.tops);
      await writeRecord(target, finished);
      return result("plugins", finished);
    }
    await writeRecord(fresh, finished);
    if (existsSync(target)) await move(target, old);
    await move(fresh, target);
    return result("all", finished);
  } finally {
    await client.close();
    // The outcome is decided by now. Whatever cannot be cleared away here, the next run clears.
    await tidy(places).catch(() => {});
  }
}

/** Deletes every folder in `frontendDir` that Sidegraft made, and says which. */
export async function removeFrontends(frontendDir) {
  const removed = [];
  const entries = await readdir(frontendDir, { withFileTypes: true }).catch((error) => (error.code === "ENOENT" ? [] : Promise.reject(error)));
  for (const entry of entries) {
    const folder = join(frontendDir, entry.name);
    if (!entry.isDirectory() || !(await readBuild(folder))) continue;
    await discard(folder);
    removed.push(folder);
  }
  return removed;
}
