// Runs a Sidegraft build of the installed T3 Code against a separate, throwaway T3
// server: its own data folder, telemetry off, no real providers, loopback only.
import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import { connect, createServer as createTcpServer } from "node:net";
import { tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const here = fileURLToPath(new URL(".", import.meta.url));
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".wasm": "application/wasm" };

const freePort = () => new Promise((done) => {
  const probe = createTcpServer().listen(0, "127.0.0.1", () => {
    const { port } = probe.address();
    probe.close(() => done(port));
  });
});

/** Serves `folder` like the desktop app does, and passes everything else to the T3 server. */
function serve(folder, target) {
  const server = createServer(async (incoming, outgoing) => {
    const { pathname } = new URL(incoming.url, "http://x");
    const path = resolve(folder, `.${decodeURIComponent(pathname)}`);
    const isPage = incoming.method === "GET" && (incoming.headers.accept ?? "").includes("text/html");
    const file = isPage && !extname(pathname) ? join(folder, "index.html") : path;
    if (incoming.method === "GET" && extname(file) && file.startsWith(resolve(folder) + sep)) {
      const data = await readFile(file).catch(() => null);
      if (data) {
        // The desktop app's own policy for scripts, so a plugin that passes here is allowed there.
        outgoing.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "content-security-policy": "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://challenges.cloudflare.com" });
        return outgoing.end(data);
      }
    }
    const upstream = request({ host: "127.0.0.1", port: target, path: incoming.url, method: incoming.method, headers: incoming.headers }, (response) => {
      outgoing.writeHead(response.statusCode, response.headers);
      response.pipe(outgoing);
    });
    upstream.on("error", () => { outgoing.writeHead(502); outgoing.end(); });
    incoming.pipe(upstream);
  });
  server.on("upgrade", (incoming, socket, head) => {
    const upstream = connect(target, "127.0.0.1", () => {
      upstream.write(`${incoming.method} ${incoming.url} HTTP/1.1\r\n${Object.entries(incoming.headers).map(([key, value]) => `${key}: ${value}`).join("\r\n")}\r\n\r\n`);
      upstream.write(head);
      upstream.pipe(socket).pipe(upstream);
    });
    for (const end of [socket, upstream]) end.on("error", () => { socket.destroy(); upstream.destroy(); });
  });
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done(server)));
}

export async function startHarness({ frontend, prompts = ["hello"], t3 = process.env.T3_BIN ?? "t3" }) {
  const root = await mkdtemp(join(tmpdir(), "sidegraft-e2e-"));
  const home = join(root, "t3");
  const project = join(root, "project");
  await mkdir(join(home, "userdata"), { recursive: true });
  await mkdir(project);
  await writeFile(join(project, "README.md"), "# test\n");
  await run("git", ["init", "-q", project]);
  const off = Object.fromEntries(["claudeAgent", "codex", "opencode", "cursor", "grok", "copilot", "antigravity", "pi"].map((id) => [id, { driver: id, enabled: false, usageAccess: "denied" }]));
  await writeFile(join(home, "userdata", "settings.json"), JSON.stringify({
    providerInstances: { ...off, fake: { driver: "acpRegistry", displayName: "Fake", enabled: true, config: { source: "local", commandPath: process.execPath, commandArgs: [join(here, "fake-agent.js")] } } },
  }));
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, SHELL: "/bin/sh", TMPDIR: process.env.TMPDIR, T3CODE_HOME: home, DO_NOT_TRACK: "1", T3CODE_TELEMETRY_ENABLED: "false", OTEL_SDK_DISABLED: "true" };
  const port = await freePort();
  let output = "";
  const child = spawn(t3, ["serve", "--base-dir", home, "--host", "127.0.0.1", "--port", String(port), "--no-browser", project], { env, stdio: ["ignore", "pipe", "pipe"] });
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => { output += chunk; });
  let front;
  const stop = async () => {
    front?.closeAllConnections();
    front?.close();
    child.kill("SIGTERM");
    await new Promise((done) => { if (child.exitCode !== null || child.signalCode) done(); else { child.once("exit", done); setTimeout(() => child.kill("SIGKILL"), 5000).unref(); } });
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  };
  try {
    const cli = async (...args) => (await run(t3, args, { env, cwd: project, timeout: 60_000 })).stdout.trim();
    const deadline = Date.now() + 40_000;
    for (;;) {
      if (await fetch(`http://127.0.0.1:${port}/`).then((response) => response.ok, () => false)) break;
      if (child.exitCode !== null || Date.now() > deadline) throw new Error(`T3 server did not start:\n${output}`);
      await new Promise((done) => setTimeout(done, 200));
    }
    front = await serve(frontend, port);
    const origin = `http://127.0.0.1:${front.address().port}`;
    await cli("project", "add", project, "--base-dir", home);
    const threads = [];
    // Each run goes to its end, so a browser that connects next sees whole threads.
    for (const prompt of prompts) threads.push(JSON.parse(await cli("thread", "start", ".", prompt, "--provider", "fake", "--model", "default", "--title", prompt.slice(0, 40), "--wait", "--json")).threadId);
    const pairing = JSON.parse(await cli("auth", "pairing", "create", "--base-dir", home, "--base-url", origin, "--json"));
    return { origin, threads, pairing, cli, stop, output: () => output };
  } catch (error) {
    error.message += `\n--- server ---\n${output.slice(-3000)}\n${error.stderr ?? ""}`;
    await stop();
    throw error;
  }
}
