// npm run sandbox: opens your Sidegraft build against a throwaway T3 server, for
// trying plugins in a browser without touching your real threads or settings.
//   npm run sandbox -- [frontend folder]
import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { homePaths } from "../../src/host/paths.js";
import { startHarness } from "./harness.js";

const { frontend } = homePaths({ home: homedir(), env: process.env });
const [first] = (await readdir(frontend).catch(() => [])).filter((name) => !name.includes("."));
const folder = process.argv[2] ?? (first && join(frontend, first));
if (!folder) throw new Error("Run sidegraft first, or name a frontend folder.");
const harness = await startHarness({ frontend: folder, prompts: ["hello there", "SIDEGRAFT_LONG a long answer please"] });
console.log(JSON.stringify({ origin: harness.origin, threads: harness.threads, pair: harness.pairing }, null, 2));
console.log("Ctrl+C stops it and deletes its data.");
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => harness.stop().then(() => process.exit(0)));
