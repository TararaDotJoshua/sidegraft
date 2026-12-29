// Finds installed T3 Code apps and the web client inside them. Never writes.
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { openAsar } from "./asar.js";
import { fail } from "./errors.js";

const APP_NAME = /^T3 Code(?: \([^()]+\))?$/;
/** Where the archive with the web client is, from the app's folder. The first that exists counts. */
const MAC_ARCHIVE = ["Contents", "Resources", "app.asar"];
const ARCHIVES = [MAC_ARCHIVE, ["resources", "server.asar"], ["resources", "app.asar"]];
const CLIENT = ["apps", "server", "dist", "client"];
/** The first version with custom frontends. */
const FIRST_VERSION = "0.1.16";
/** Compares digits as whole numbers, so that 0.1.9 comes before 0.1.16. */
const versionOrder = new Intl.Collator("en", { numeric: true });

const isFile = (path) => stat(path).then((info) => info.isFile(), () => false);
/** A folder that is missing or closed to us simply has no app in it. */
const namesIn = (folder) => readdir(folder).then((names) => names.sort(), () => []);
const slugOf = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "t3-code";

async function describe(path, archive) {
  const folder = basename(path);
  if (/\.app$/i.test(folder)) {
    const name = folder.slice(0, -4);
    return { name, slug: slugOf(name), path, archive };
  }
  // Windows renames the .exe with the update channel. The slug names the folder T3 Code is
  // set to load, so it comes from the install folder, which stays.
  const exe = (await namesIn(path)).find((name) => /\.exe$/i.test(name) && APP_NAME.test(name.slice(0, -4)));
  return { name: exe?.slice(0, -4) ?? folder, slug: slugOf(folder), path, archive };
}

async function appIn(path) {
  for (const parts of ARCHIVES) {
    const archive = join(path, ...parts);
    if (await isFile(archive)) return describe(path, archive);
  }
  return null;
}

/** The app an archive belongs to, so that naming either one builds the same folder. */
async function appOf(archive) {
  for (const parts of ARCHIVES) {
    const path = resolve(archive, ...parts.map(() => ".."));
    if (join(path, ...parts) === archive) return describe(path, archive);
  }
  const name = basename(archive).slice(0, -".asar".length);
  return { name, slug: slugOf(name), path: archive, archive };
}

async function candidates({ platform, home, env }) {
  if (platform === "darwin") {
    const found = [];
    for (const folder of ["/Applications", join(home, "Applications")]) {
      const names = (await namesIn(folder)).filter((name) => name.endsWith(".app")).map((name) => name.slice(0, -4));
      // Sorted without ".app", so that the app without a channel comes first.
      found.push(...names.filter((name) => APP_NAME.test(name)).sort().map((name) => join(folder, `${name}.app`)));
    }
    return found;
  }
  if (platform === "win32") {
    const found = [];
    // Installed for one user, or for everyone.
    for (const [variable, ...parts] of [["LOCALAPPDATA", "Programs", "t3code"], ["ProgramFiles", "t3code"]]) {
      if (env[variable]) found.push(join(env[variable], ...parts));
    }
    return found;
  }
  return [];
}

/** Installed apps as { name, slug, path, archive }, or exactly the one at `only`. */
export async function findApps({ only, platform = process.platform, home = homedir(), env = process.env } = {}) {
  if (only) {
    const path = resolve(only);
    const app = /\.asar$/i.test(path) && (await isFile(path)) ? await appOf(path) : await appIn(path);
    return [app ?? fail(`There is no T3 Code app at ${path}.`)];
  }
  const found = await Promise.all((await candidates({ platform, home, env })).map(appIn));
  return found.filter(Boolean);
}

async function readVersion(archive) {
  const parts = ["package.json"];
  const node = archive.lookup(parts);
  const text = node ? (await archive.read(node, parts)).toString("utf8") : "";
  let version;
  try {
    ({ version } = JSON.parse(text));
  } catch {
    // Reported below, like a missing version.
  }
  return typeof version === "string" ? version : "";
}

/** Whether this version can load a custom frontend. A prerelease counts as its release. Null when the text is not a version. */
function isSupported(version) {
  const [release] = version.split(/[-+]/, 1);
  if (!/^\d+\.\d+\.\d+$/.test(release)) return null;
  return versionOrder.compare(release, FIRST_VERSION) >= 0;
}

/** The web client inside an app. Close it after use. */
export async function openClient(app) {
  const archive = await openAsar(app.archive);
  try {
    const version = await readVersion(archive);
    const supported = isSupported(version);
    if (supported === null) fail(`The version of ${app.archive} cannot be read, so it may not be T3 Code.`);
    if (!supported) fail(`T3 Code ${version} cannot load a custom frontend. Update it to ${FIRST_VERSION} or newer first.`);
    const files = archive.list(CLIENT);
    if (!files.some(([name]) => name === "index.html")) fail(`T3 Code ${version} has no web client where Sidegraft looks for it (${CLIENT.join("/")}). Sidegraft needs an update.`);
    return { version, id: archive.id, files, read: (name, node) => archive.read(node, [...CLIENT, ...name.split("/")]), close: archive.close };
  } catch (error) {
    await archive.close();
    throw error;
  }
}

/** Changes whenever the archive on disk is replaced or modified. Null while there is none. */
export async function archiveStamp(app) {
  try {
    const { ino, size, mtimeMs, ctimeMs } = await stat(app.archive);
    return [ino, size, mtimeMs, ctimeMs].join(":");
  } catch {
    return null;
  }
}
