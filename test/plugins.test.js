import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { contextUsage, percentOf, shortTokens } from "../plugins/context-ring/usage.js";
import { limitRows } from "../plugins/usage-strip/limits.js";
import { readPlugin } from "../src/host/plugins.js";

const folder = fileURLToPath(new URL("../plugins", import.meta.url));

test("every bundled plugin is valid, named after its folder, and exports activate", async () => {
  for (const name of await readdir(folder)) {
    const { manifest } = await readPlugin(join(folder, name));
    assert.equal(manifest.id, name);
    assert.equal(manifest.license, "MIT");
    assert.ok(manifest.description.endsWith("."), name);
    assert.equal(typeof (await import(pathToFileURL(join(folder, name, manifest.main)).href)).activate, "function");
  }
});

const thread = (extra) => ({ thread: { activeProviderThreadId: "p" }, providerThreads: [{ id: "p", contextUsage: null, updatedAt: "2026-01-01T00:00:00Z" }], ...extra });
const turn = (usedTokens, updatedAt, providerThreadId = "p") => ({ providerThreadId, tokenUsage: { usedTokens, maxTokens: 100, updatedAt } });

test("context ring: newest report of the active agent wins", () => {
  assert.equal(contextUsage(null), null);
  assert.equal(contextUsage(thread()), null);
  assert.deepEqual(contextUsage(thread({ providerThreads: [{ id: "p", contextUsage: { usedTokens: 42, maxTokens: 200 } }] })), { used: 42, max: 200 });
  assert.equal(contextUsage(thread({ providerTurns: [turn(10, "2026-01-01T00:00:00Z"), turn(30, "2026-01-03T00:00:00Z"), turn(20, "2026-01-02T00:00:00Z"), turn(99, "2026-01-09T00:00:00Z", "old")] })).used, 30);
});

test("context ring: a compaction replaces what was reported before it", () => {
  const compaction = (completedAt, status = "completed") => ({ type: "compaction", status, completedAt, afterTokenCount: 5, providerThreadId: "p" });
  const turns = [turn(90, "2026-01-02T00:00:00Z")];
  assert.deepEqual(contextUsage(thread({ providerTurns: turns, compactions: [compaction("2026-01-03T00:00:00Z")] })), { used: 5, max: 100 });
  assert.equal(contextUsage(thread({ providerTurns: turns, compactions: [compaction("2026-01-01T00:00:00Z")] })).used, 90);
  assert.equal(contextUsage(thread({ providerTurns: turns, compactions: [compaction("2026-01-03T00:00:00Z", "failed")] })).used, 90);
});

test("context ring: nothing is better than a number from before a rewind or a compaction", () => {
  const kept = { ...turn(30, "2026-01-01T00:00:00Z"), runAttemptId: "a1" };
  const undone = { ...turn(90, "2026-01-02T00:00:00Z"), runAttemptId: "a2" };
  const runs = [{ id: "r1", status: "completed" }, { id: "r2", status: "rolled_back" }];
  const attempts = [{ id: "a1", runId: "r1" }, { id: "a2", runId: "r2" }];
  assert.equal(contextUsage(thread({ runs, attempts, providerTurns: [kept, undone] })).used, 30);
  const silent = { type: "compaction", status: "completed", completedAt: "2026-01-03T00:00:00Z", providerThreadId: "p" };
  assert.equal(contextUsage(thread({ providerTurns: [kept], compactions: [silent] })), null);
});

test("context ring: a fork starts with the context of the thread it came from", () => {
  const forkedFrom = { type: "run", threadId: "source", runId: "r" };
  const transfer = { type: "fork", targetThreadId: "t", sourceThreadId: "source", sourcePoint: { runId: "r" }, sourceProviderInstanceId: "claude", status: "pending", sourceTokenUsage: { usedTokens: 70, maxTokens: 100, updatedAt: "2026-01-01T00:00:00Z" } };
  const fork = (over, extra) => ({ thread: { id: "t", forkedFrom, modelSelection: { instanceId: "claude" } }, contextTransfers: [{ ...transfer, ...over }], ...extra });
  assert.deepEqual(contextUsage(fork()), { used: 70, max: 100 });
  assert.equal(contextUsage(fork({ sourceProviderInstanceId: "codex" })), null);
  assert.equal(contextUsage(fork({}, { providerTurns: [turn(5, "2026-01-02T00:00:00Z")] })).used, 5);
});

test("context ring: numbers", () => {
  assert.equal(percentOf({ used: 42000, max: 200000 }), 21);
  assert.equal(percentOf({ used: 5, max: null }), null);
  assert.equal(percentOf({ used: 300, max: 200 }), 100);
  assert.deepEqual([999, 42000, 1_000_000, 1_250_000].map(shortTokens), ["999", "42k", "1M", "1.3M"]);
});

test("usage strip: one row per account, without other people's surprises", () => {
  const now = Date.parse("2026-01-02T00:00:00Z");
  const provider = (over = {}, limits = {}) => ({ instanceId: "claude", driver: "claudeAgent", displayName: "Claude", enabled: true, usageLimits: { checkedAt: "2026-01-01T00:00:00Z", credentialFingerprint: "f", windows: [{ id: "a", label: "5h", usedPercent: 41.6, resetsAt: "2026-01-02T05:00:00Z" }, { id: "m", label: "One model", usedPercent: 9, modelIds: ["x"] }], ...limits }, ...over });
  const rows = (list, options) => limitRows(list.map((providers, index) => ({ environmentId: `e${index}`, config: { providers } })), { now, ...options });
  assert.deepEqual(rows([[provider()]])[0].windows, [{ label: "5h", used: 42, resetsAt: "2026-01-02T05:00:00Z" }]);
  assert.equal(rows([[provider()]], { models: true })[0].windows.length, 2);
  // Same account on two machines: the newer check wins.
  const newer = provider({}, { checkedAt: "2026-01-01T09:00:00Z", windows: [{ id: "a", label: "5h", usedPercent: 50 }] });
  for (const order of [[[provider()], [newer]], [[newer], [provider()]]]) assert.deepEqual(rows(order).map((row) => row.windows[0].used), [50]);
  // Claude and Codex report the account by its email address instead.
  const login = (email, workspaceId) => provider({ auth: { email, workspaceId } }, { credentialFingerprint: undefined });
  assert.equal(rows([[login("A@x.test")], [login("a@x.test ")]]).length, 1);
  assert.equal(rows([[login("a@x.test", "one")], [login("a@x.test", "two")], [login("b@x.test")]]).length, 3);
  assert.equal(rows([[login()], [login()]]).length, 2);
  assert.equal(rows([[login("a@x.test", "one")], [login("a@x.test")]]).length, 1);
  assert.equal(rows([[login("a@x.test", "one")], [login("a@x.test", "two")], [login("a@x.test")]]).length, 3);
  // Claude marks a limit for one model by its id only.
  const scoped = provider({}, { windows: [{ id: "seven_day", label: "Weekly", usedPercent: 10 }, { id: "seven_day_opus", label: "Opus", usedPercent: 97 }] });
  assert.deepEqual([false, true].map((models) => rows([[scoped]], { models })[0].windows.length), [1, 2]);
  assert.equal(rows([[provider({ enabled: false })]]).length, 0);
  assert.equal(rows([[{ instanceId: "x" }, provider({}, { windows: [] })]]).length, 0);
  assert.equal(rows([[provider({}, { windows: [{ id: "a", label: "5h", usedPercent: 90, resetsAt: "2026-01-01T12:00:00Z" }] })]])[0].windows[0].used, null);
  assert.deepEqual(limitRows([{ environmentId: "e", config: null }]), []);
});
