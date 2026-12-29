// Turns an official dither-code release into a Sidegraft plugin, on the user's machine.
//
// dither-code, called t3+ before v0.32.0 (https://github.com/alextyhwang/dither-code), is
// by Alex Wang under the PolyForm Noncommercial license, which is not an open-source
// license. None of its code is in this repository: it is downloaded from its own releases
// and kept unmodified, with its license, which holds its required notice, beside it.
import { sha256 } from "./hash.js";
import { fail } from "./errors.js";
import { API_VERSION, MANIFEST } from "./plugins.js";
import { unzip } from "./zip.js";

export const DITHER_CODE = "dither-code";
/** The names it can be asked for by, old ones included. */
export const DITHER_CODE_NAMES = new Set([DITHER_CODE, "t3plus", "t3+"]);
const REPOSITORY = "alextyhwang/dither-code";
export const DITHER_CODE_NOTICE = `dither-code (formerly t3+) is made by Alex Wang, not by Sidegraft, and is licensed for\nnoncommercial use only (PolyForm Noncommercial 1.0.0):\nhttps://github.com/${REPOSITORY}/blob/main/LICENSE`;
/** Its releases still use the old name inside. */
const FOLDER = "t3plus/";

const headers = { "user-agent": "sidegraft", accept: "application/vnd.github+json" };

async function get(url, fetcher) {
  let response;
  let body;
  try {
    response = await fetcher(url, { headers, signal: AbortSignal.timeout(120_000) });
    body = Buffer.from(await response.arrayBuffer());
  } catch (error) {
    fail(`Could not download from GitHub: ${error.message}.`);
  }
  if (!response.ok) fail(`GitHub answered ${response.status} for ${url}.`);
  return body;
}

/** The desktop zip of a release: { version, data }. `tag` defaults to the latest one. */
export async function downloadDitherCode({ tag, fetcher = fetch } = {}) {
  if (tag && !/^v\d+\.\d+\.\d+$/.test(tag)) fail("The dither-code version must look like v0.32.0.");
  const release = JSON.parse((await get(`https://api.github.com/repos/${REPOSITORY}/releases/${tag ? `tags/${tag}` : "latest"}`, fetcher)).toString("utf8"));
  const asset = release.assets?.find(({ name }) => /^(?:t3plus|dither-code)-desktop-v[\d.]+\.zip$/.test(name));
  if (!asset) fail(`dither-code ${release.tag_name ?? ""} has no desktop zip.`);
  const data = await get(asset.browser_download_url, fetcher);
  if (asset.digest && asset.digest !== `sha256:${sha256(data)}`) fail("The dither-code download does not match GitHub's checksum.");
  return { version: release.tag_name.slice(1), data };
}

/** The plugin's files: dither-code's own desktop build unchanged, its license, and a manifest. */
export function convertDitherCode(zipData) {
  const entries = unzip(zipData);
  // Releases may put everything in one top folder.
  const root = [...entries.keys()].find((name) => name.endsWith(`${FOLDER}files.json`))?.slice(0, -`${FOLDER}files.json`.length);
  if (root === undefined) fail("This is not a dither-code desktop release.");
  const listing = JSON.parse(entries.get(`${root}${FOLDER}files.json`).toString("utf8"));
  if (!DITHER_CODE_NAMES.has(listing.name) || !listing.files) fail("This is not a dither-code desktop release.");
  const files = new Map();
  for (const [name, hash] of Object.entries(listing.files)) {
    const data = entries.get(`${root}${FOLDER}${name}`);
    if (!data || sha256(data) !== hash) fail(`The dither-code release is damaged (${name}).`);
    files.set(name, data);
  }
  if (!files.has("content.js") || !files.has("content.css")) fail("This dither-code release has changed shape. Sidegraft needs an update.");
  const license = entries.get(`${root}LICENSE`);
  if (!license) fail("This dither-code release has no license file, so it was not installed.");
  files.set("LICENSE", license);
  files.set(MANIFEST, Buffer.from(`${JSON.stringify({
    id: DITHER_CODE,
    name: DITHER_CODE,
    version: listing.version,
    api: API_VERSION,
    description: "Alex Wang's add-on for T3 Code, called t3+ until version 0.32. To set it up, look for its name in T3 Code's own Settings.",
    author: "Alex Wang",
    license: "PolyForm-Noncommercial-1.0.0",
    homepage: `https://github.com/${REPOSITORY}`,
    // It is built as a browser extension: it must run before the page's own code,
    // and it loads its pictures from /t3plus/.
    early: { scripts: ["content.js"], styles: ["content.css"] },
    publicPath: "t3plus",
  }, null, 2)}\n`));
  return files;
}
