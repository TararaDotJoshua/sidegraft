// Runs `sidegraft sync` by itself after T3 Code updates.
//
// macOS: a LaunchAgent that starts only when the app's archive changes. Elsewhere,
// `sidegraft sync --watch` does the same for as long as it runs.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { archiveStamp } from "./app.js";
import { fail } from "./errors.js";
import { PACKAGE_ROOT } from "./paths.js";
import { claimHome, writeAtomic } from "./store.js";

const run = promisify(execFile);
export const LABEL = "io.github.tararadotjoshua.sidegraft";

const xml = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function launchAgentPlist({ node, cli, only, archives, log, env = {} }) {
  const strings = (values) => values.map((value) => `    <string>${xml(value)}</string>`).join("\n");
  const variables = Object.entries(env).map(([key, value]) => `    <key>${xml(key)}</key>\n    <string>${xml(value)}</string>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${strings([node, cli, "sync", "--settle", ...(only ? ["--app", only] : [])])}
  </array>
${variables ? `  <key>EnvironmentVariables</key>\n  <dict>\n${variables}\n  </dict>\n` : ""}  <key>WatchPaths</key>
  <array>
${strings(archives)}
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>ProcessType</key>
  <string>Background</string>
  <key>StandardOutPath</key>
  <string>${xml(log)}</string>
  <key>StandardErrorPath</key>
  <string>${xml(log)}</string>
</dict>
</plist>
`;
}

export const agentPath = (home) => join(home, "Library", "LaunchAgents", `${LABEL}.plist`);

const cliIn = (paths) => join(paths.app, "bin", "sidegraft.js");

/** A copy of this package that stays put, unlike npx's cache. */
export async function installSelf(paths) {
  if (join(PACKAGE_ROOT) === join(paths.app, "/")) return cliIn(paths);
  const fresh = `${paths.app}.new`;
  await rm(fresh, { recursive: true, force: true });
  await mkdir(fresh, { recursive: true });
  for (const part of ["bin", "src", "plugins", "package.json", "LICENSE"]) {
    if (existsSync(join(PACKAGE_ROOT, part))) await cp(join(PACKAGE_ROOT, part), join(fresh, part), { recursive: true });
  }
  await rm(paths.app, { recursive: true, force: true });
  await cp(fresh, paths.app, { recursive: true });
  await rm(fresh, { recursive: true, force: true });
  return cliIn(paths);
}

export async function enableAutosync({ paths, home, env, platform, apps, only, uid = process.getuid?.(), exec = run }) {
  if (platform !== "darwin") fail("Automatic sync is a macOS feature for now. Elsewhere, keep `sidegraft sync --watch` running.");
  if (!apps.length) fail("No T3 Code app found.");
  await claimHome(paths);
  const cli = await installSelf(paths);
  const file = agentPath(home);
  await writeAtomic(file, launchAgentPlist({
    node: process.execPath,
    cli,
    only,
    archives: apps.map((app) => app.archive),
    log: paths.log,
    env: env.SIDEGRAFT_HOME ? { SIDEGRAFT_HOME: env.SIDEGRAFT_HOME } : {},
  }));
  await exec("launchctl", ["bootout", `gui/${uid}/${LABEL}`]).catch(() => {});
  await exec("launchctl", ["bootstrap", `gui/${uid}`, file]).catch((error) => fail(`macOS did not accept the background job: ${(error.stderr || error.message).trim()}`));
  return file;
}

/** Whether the job is installed and runs the Sidegraft in this home. macOS allows one job per user. */
export async function isAutosyncOn({ paths, home, platform }) {
  if (platform !== "darwin") return false;
  const plist = await readFile(agentPath(home), "utf8").catch(() => "");
  return plist.includes(`<string>${xml(cliIn(paths))}</string>`);
}

export async function disableAutosync({ paths, home, platform, uid = process.getuid?.(), exec = run }) {
  if (!(await isAutosyncOn({ paths, home, platform }))) return false;
  await exec("launchctl", ["bootout", `gui/${uid}/${LABEL}`]).catch(() => {});
  await rm(agentPath(home), { force: true });
  await rm(paths.app, { recursive: true, force: true });
  return true;
}

/** Waits until the app's archive has stopped changing, so an update in progress is not copied. */
export async function settle(apps, { quietMs = 4000, timeoutMs = 180_000, stepMs = 500 } = {}) {
  const deadline = Date.now() + timeoutMs;
  const read = async () => (await Promise.all(apps.map(archiveStamp))).join("|");
  let last = await read();
  let since = Date.now();
  while (Date.now() - since < quietMs) {
    if (Date.now() > deadline) fail("T3 Code's files kept changing. Run sidegraft sync again later.");
    await new Promise((done) => setTimeout(done, stepMs));
    const next = await read();
    if (next !== last) {
      last = next;
      since = Date.now();
    }
  }
}
