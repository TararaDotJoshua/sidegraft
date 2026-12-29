// Plugin folders: reading and checking their manifests.
import { existsSync } from "node:fs";
import { lstat, readFile, readdir } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { sha256 } from "./hash.js";
import { fail, isExpected } from "./errors.js";

export const MANIFEST = "sidegraft.json";
export const API_VERSION = 1;
const ID = /^[a-z0-9][a-z0-9-]{0,48}$/;
const isId = (value) => typeof value === "string" && ID.test(value);
const SETTING_TYPES = new Set(["boolean", "text", "number", "select"]);
const MAX_PLUGIN_BYTES = 64 * 1024 * 1024;
/** Where an installed plugin came from, for "sidegraft update". It can name a folder on this computer, so it is not one of the plugin's files. */
export const SOURCE_NOTE = ".source.json";
const SKIP = new Set(["node_modules", ".git", ".DS_Store", SOURCE_NOTE]);

function isRelativeFile(path) {
  return typeof path === "string" && /^[\w@-][\w.@-]*(?:\/[\w@-][\w.@-]*)*$/.test(path);
}

function checkSettings(settings, bad) {
  if (!Array.isArray(settings)) bad('"settings" must be a list');
  const keys = new Set();
  for (const setting of settings) {
    if (!/^[A-Za-z][\w]{0,48}$/.test(setting?.key ?? "")) bad("every setting needs a key made of letters and digits");
    if (keys.has(setting.key)) bad(`the setting "${setting.key}" is listed twice`);
    keys.add(setting.key);
    if (!SETTING_TYPES.has(setting.type)) bad(`the setting "${setting.key}" has an unknown type`);
    if (typeof setting.label !== "string") bad(`the setting "${setting.key}" has no label`);
    if (setting.type === "select") {
      if (!Array.isArray(setting.options) || !setting.options.length || setting.options.some((o) => typeof o?.value !== "string" || typeof o?.label !== "string")) bad(`the setting "${setting.key}" needs options with a value and a label`);
      if (!setting.options.some((o) => o.value === setting.default)) bad(`the default of "${setting.key}" is not one of its options`);
    } else {
      const wanted = { boolean: "boolean", text: "string", number: "number" }[setting.type];
      if (typeof setting.default !== wanted) bad(`the setting "${setting.key}" needs a ${wanted} default`);
    }
  }
}

/** Returns a normalized manifest or explains what is wrong with it. */
export function checkManifest(raw, where = MANIFEST) {
  const bad = (what) => fail(`${where}: ${what}.`);
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) bad("must be a JSON object");
  if (!isId(raw.id)) bad('"id" must be lowercase letters, digits and dashes');
  if (typeof raw.name !== "string" || !raw.name.trim()) bad('"name" is missing');
  if (typeof raw.version !== "string" || !/^\d+\.\d+\.\d+/.test(raw.version)) bad('"version" must look like 1.2.3');
  if (raw.api !== API_VERSION) bad(`"api" must be ${API_VERSION}; this Sidegraft supports no other version`);
  const list = (value, field) => {
    if (value === undefined) return [];
    if (!Array.isArray(value) || !value.every(isRelativeFile)) bad(`"${field}" must list files inside the plugin`);
    return value;
  };
  if (raw.main !== undefined && !(isRelativeFile(raw.main) && raw.main.endsWith(".js"))) bad('"main" must be a .js file inside the plugin');
  const early = raw.early ?? {};
  const manifest = {
    id: raw.id,
    name: raw.name.trim(),
    version: raw.version,
    description: String(raw.description ?? ""),
    author: String(raw.author ?? ""),
    license: String(raw.license ?? ""),
    homepage: typeof raw.homepage === "string" && raw.homepage.startsWith("https://") ? raw.homepage : "",
    main: raw.main ?? null,
    styles: list(raw.styles, "styles"),
    early: { scripts: list(early.scripts, "early.scripts"), styles: list(early.styles, "early.styles") },
    publicPath: raw.publicPath ?? null,
    settings: raw.settings ?? [],
  };
  if (manifest.publicPath !== null && (!isId(manifest.publicPath) || ["assets", "sidegraft"].includes(manifest.publicPath))) bad('"publicPath" must be one free folder name');
  if (!manifest.main && !manifest.styles.length && !manifest.early.scripts.length && !manifest.early.styles.length) bad("the plugin loads nothing");
  checkSettings(manifest.settings, bad);
  return manifest;
}

/** Every file of a plugin as name -> bytes. Links are refused, so a plugin cannot pull in files from elsewhere. */
export async function readPluginFiles(folder) {
  const files = new Map();
  let total = 0;
  const walk = async (at) => {
    for (const name of (await readdir(at)).sort()) {
      if (SKIP.has(name)) continue;
      const path = join(at, name);
      const info = await lstat(path);
      if (info.isSymbolicLink()) fail(`${path} is a link. Plugins may only contain regular files.`);
      if (info.isDirectory()) await walk(path);
      else if (info.isFile()) {
        total += info.size;
        if (total > MAX_PLUGIN_BYTES) fail(`${folder} is larger than ${MAX_PLUGIN_BYTES / 1024 / 1024} MB.`);
        files.set(relative(folder, path).split(sep).join("/"), await readFile(path));
      }
    }
  };
  await walk(folder);
  return files;
}

export async function readPlugin(folder) {
  const path = join(folder, MANIFEST);
  let raw;
  try {
    raw = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    fail(error.code === "ENOENT" ? `${folder} has no ${MANIFEST}.` : `${path} is not valid JSON.`);
  }
  const manifest = checkManifest(raw, path);
  const files = await readPluginFiles(folder);
  for (const file of [manifest.main, ...manifest.styles, ...manifest.early.scripts, ...manifest.early.styles].filter(Boolean)) {
    if (!files.has(file)) fail(`${path}: ${file} does not exist.`);
  }
  const digest = sha256([...files].map(([name, data]) => `${name}\0${sha256(data)}\n`).join(""));
  return { folder, manifest, files, digest };
}

/** All installed and linked plugins. One broken plugin is reported and skipped, never fatal to the others. */
export async function readAllPlugins({ pluginsDir, links = [] }) {
  const folders = [];
  if (existsSync(pluginsDir)) {
    for (const entry of (await readdir(pluginsDir, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (entry.isDirectory() && !entry.name.startsWith(".")) folders.push(join(pluginsDir, entry.name));
    }
  }
  const plugins = new Map();
  const problems = [];
  const paths = new Map();
  // Linked folders come first: a plugin being worked on beats its installed copy.
  for (const folder of [...links.map((link) => resolve(link)), ...folders]) {
    try {
      const plugin = await readPlugin(folder);
      const { id, publicPath } = plugin.manifest;
      if (plugins.has(id)) continue;
      if (publicPath && paths.has(publicPath)) fail(`${id} and ${paths.get(publicPath)} both use the public path "${publicPath}".`);
      if (publicPath) paths.set(publicPath, id);
      plugins.set(id, plugin);
    } catch (error) {
      if (!isExpected(error)) throw error;
      problems.push({ folder, message: error.message });
    }
  }
  return { plugins: [...plugins.values()], problems };
}
