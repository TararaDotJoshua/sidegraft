// Small file helpers: config, atomic writes and the lock that keeps two syncs apart.
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { link, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fail } from "./errors.js";

/** Pauses between tries, in ms: about three seconds in all. */
const MOVE_PAUSES = [50, 100, 200, 400, 800, 1600];

/** Renames. Windows refuses while a program such as a virus scanner has something open there, which usually passes. */
export async function move(from, to) {
  for (const pause of MOVE_PAUSES) {
    try {
      return await rename(from, to);
    } catch (error) {
      if (!["EPERM", "EACCES", "EBUSY"].includes(error.code)) throw error;
    }
    await new Promise((done) => setTimeout(done, pause));
  }
  return rename(from, to);
}

export async function writeAtomic(path, data) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, data);
  await move(temporary, path);
}

/** Marks the one folder Sidegraft writes in. Without it, nothing in a folder that already has files is changed. */
export const HOME_MARKER = ".sidegraft-home";

export async function claimHome(paths) {
  const names = (await readdir(paths.root).catch((error) => (error.code === "ENOENT" ? [] : Promise.reject(error)))).filter((name) => name !== ".DS_Store");
  if (names.includes(HOME_MARKER)) return;
  if (names.length) fail(`${paths.root} already holds files that Sidegraft did not make. Set SIDEGRAFT_HOME to a new or empty folder.`);
  await mkdir(paths.root, { recursive: true, mode: 0o700 });
  await writeFile(join(paths.root, HOME_MARKER), "Sidegraft made this folder. \"sidegraft uninstall\" deletes it.\n");
}

export const ownsHome = (paths) => existsSync(join(paths.root, HOME_MARKER));

export async function readJson(path, fallback) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return fallback;
    if (error instanceof SyntaxError) fail(`${path} is not valid JSON. Fix or delete it.`);
    throw error;
  }
}

export async function readConfig(paths) {
  const config = await readJson(paths.config, {});
  if (typeof config !== "object" || config === null || Array.isArray(config)) fail(`${paths.config} does not hold Sidegraft's settings. Fix or delete it.`);
  return { links: Array.isArray(config.links) ? config.links.filter((link) => typeof link === "string") : [] };
}

export async function writeConfig(paths, config) {
  await claimHome(paths);
  await writeAtomic(paths.config, `${JSON.stringify(config, null, 2)}\n`);
}

const isRunning = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};

const contentOf = (path) => readFile(path, "utf8").catch(() => null);
const isOld = async (path) => Date.now() - ((await stat(path).catch(() => null))?.mtimeMs ?? Infinity) > 5000;

/** Makes a file that is complete from the start, or returns false when there already is one. */
async function createOnce(path, content) {
  const draft = `${path}.${randomUUID()}`;
  await writeFile(draft, content);
  try {
    await link(draft, path);
    return true;
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    return false;
  } finally {
    await rm(draft, { force: true });
  }
}

/** Whether the run that made a lock has ended. An empty lock does not say, so that one has to be old. */
async function isAbandoned(paths, content) {
  const owner = Number.parseInt(content, 10);
  return owner ? !isRunning(owner) : isOld(paths.lock);
}

/**
 * Deletes an abandoned lock. Several waiting runs may find the same one, and by the time the slower
 * ones act, the lock can be a new one. So a run first claims this very lock, and then looks again.
 */
async function clearLock(paths, content) {
  const claim = `${paths.lock}.clear-${content.replace(/\W/g, "-")}`;
  if (!(await createOnce(claim, ""))) {
    if (await isOld(claim)) await rm(claim, { force: true });
    return;
  }
  if ((await contentOf(paths.lock)) === content) await rm(paths.lock, { force: true });
  await rm(claim, { force: true });
}

/** Runs `work` while holding the lock. Waits for another run, and takes over from one that died. */
export async function withLock(paths, work, { waitMs = 60_000 } = {}) {
  await claimHome(paths);
  const deadline = Date.now() + waitMs;
  const content = `${process.pid} ${randomUUID()}`;
  while (!(await createOnce(paths.lock, content))) {
    const other = await contentOf(paths.lock);
    if (other !== null && (await isAbandoned(paths, other))) await clearLock(paths, other);
    if (Date.now() > deadline) fail(`Another sidegraft run is still busy. If that is wrong, delete ${paths.lock}.`);
    await new Promise((done) => setTimeout(done, 50 + Math.random() * 100));
  }
  try {
    return await work();
  } finally {
    if ((await contentOf(paths.lock)) === content) await rm(paths.lock, { force: true });
  }
}
