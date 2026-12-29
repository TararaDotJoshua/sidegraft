import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { agentPath, disableAutosync, enableAutosync, launchAgentPlist } from "../src/host/autosync.js";
import { homePaths } from "../src/host/paths.js";
import { makeHome } from "./helpers.js";

test("installs a job that watches the app archive, and removes it again", async (t) => {
  const { home, archive, run } = await makeHome(t);
  const paths = homePaths({ home, env: {} });
  const calls = [];
  const options = { paths, home, env: {}, platform: "darwin", uid: 501, exec: async (...call) => { calls.push(call.flat().join(" ")); } };
  const file = await enableAutosync({ ...options, apps: [{ archive }], only: "/Volumes/Apps/T3 Code.app" });
  assert.equal(file, agentPath(home));
  const plist = await readFile(file, "utf8");
  assert.ok(plist.includes(`<string>${archive}</string>`));
  assert.match(plist, /<string>--app<\/string>\s*<string>\/Volumes\/Apps\/T3 Code\.app<\/string>/);
  // A Sidegraft in another home leaves this one's job alone.
  assert.equal(await disableAutosync({ ...options, paths: homePaths({ home, env: { SIDEGRAFT_HOME: join(home, "other") } }) }), false);
  assert.ok(existsSync(file) && !/bootout.*\n[\s\S]*bootout/.test(calls.join("\n")));
  assert.ok(plist.includes(join(paths.app, "bin", "sidegraft.js")));
  assert.ok(existsSync(join(paths.app, "src", "host", "cli.js")) && existsSync(join(paths.app, "plugins", "context-ring")));
  if (process.platform === "darwin") execFileSync("plutil", ["-lint", file]);
  // The job's own copy is a working Sidegraft.
  assert.match(execFileSync(process.execPath, [join(paths.app, "bin", "sidegraft.js"), "--help"], { encoding: "utf8" }), /unofficial plugins/);
  assert.equal((await run("sync")).code, 0);
  assert.equal(await disableAutosync(options), true);
  assert.ok(!existsSync(file) && !existsSync(paths.app));
  assert.match(calls.join("\n"), /bootstrap gui\/501/);
  await assert.rejects(enableAutosync({ ...options, platform: "linux", apps: [{ archive }] }), /macOS/);
});

test("the job file escapes what it is given", () => {
  assert.ok(launchAgentPlist({ node: "/a&b", cli: "/<c>", archives: ["/x"], log: "/l" }).includes("<string>/a&amp;b</string>\n    <string>/&lt;c&gt;</string>"));
});
