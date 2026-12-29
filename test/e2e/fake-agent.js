#!/usr/bin/env node
// A tiny ACP agent for tests: no network, no model. It answers every prompt with
// a tool call, some markdown and a code block. Words in the prompt ask for more:
// SIDEGRAFT_LONG a long answer, SIDEGRAFT_EDIT a changed file, SIDEGRAFT_SLOW a turn that
// takes some 20 seconds, with three groups of tool calls and text between them.
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);

let cwd = process.cwd();

createInterface({ input: process.stdin }).on("line", async (line) => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  const { id, method, params } = message;
  if (method === undefined || id === undefined) return;
  const reply = (result) => send({ id, result });
  if (method === "initialize") return reply({ protocolVersion: 1, agentCapabilities: { loadSession: false }, authMethods: [], agentInfo: { name: "fake", version: "1.0.0" } });
  if (method === "session/new") cwd = params.cwd;
  if (method === "session/new") return reply({ sessionId: `fake-${randomUUID()}`, models: { currentModelId: "fake", availableModels: [{ modelId: "fake", name: "Fake" }] } });
  if (method === "session/prompt") {
    const update = (value) => send({ method: "session/update", params: { sessionId: params.sessionId, update: value } });
    const toolCallId = randomUUID();
    const prompt = params.prompt.map((part) => part.text ?? "").join(" ");
    update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Thinking about it." } });
    update({ sessionUpdate: "tool_call", toolCallId, title: "ls -la", kind: "execute", status: "in_progress", rawInput: { command: "ls -la" } });
    update({ sessionUpdate: "tool_call_update", toolCallId, status: "completed", content: [{ type: "content", content: { type: "text", text: "README.md\nsrc\nSIDEGRAFT_TOOL_OUTPUT" } }], rawOutput: { output: "README.md\nsrc\nSIDEGRAFT_TOOL_OUTPUT" } });
    if (/SIDEGRAFT_EDIT/.test(prompt)) writeFileSync(join(cwd, "edited.txt"), `${randomUUID()}\n`);
    for (const group of /SIDEGRAFT_SLOW/.test(prompt) ? ["a", "b", "c"] : []) {
      update({ sessionUpdate: "usage_update", used: { a: 60000, b: 100000, c: 170000 }[group], size: 200000 });
      for (let i = 1; i <= 3; i += 1) {
        const command = `step ${group}${i}`;
        const output = Array.from({ length: 30 }, (_, line) => `${command} line ${line + 1}`).join("\n");
        const id = randomUUID();
        update({ sessionUpdate: "tool_call", toolCallId: id, title: command, kind: "execute", status: "in_progress", rawInput: { command } });
        await sleep(1500);
        update({ sessionUpdate: "tool_call_update", toolCallId: id, status: "completed", content: [{ type: "content", content: { type: "text", text: output } }], rawOutput: { output } });
      }
      for (let i = 1; i <= 12; i += 1) {
        update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: `After group ${group}, paragraph ${i}. Some words to take up space in the view.\n\n` } });
        await sleep(120);
      }
    }
    const paragraphs = /SIDEGRAFT_LONG/.test(prompt) ? 60 : 1;
    for (let i = 0; i < paragraphs; i += 1) update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: `Paragraph ${i + 1} of the answer.\n\n` } });
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "```js\nconsole.log(\"hello\");\n```\n\nDone." } });
    update({ sessionUpdate: "usage_update", used: 42000, size: 200000 });
    return reply({ stopReason: "end_turn", usage: { inputTokens: 1200, outputTokens: 340, totalTokens: 1540 } });
  }
  if (method.startsWith("session/")) return reply({});
  return send({ id, error: { code: -32601, message: `Unknown method ${method}` } });
});
