// Launches a packaged Relay.app with throwaway state, opens a terminal through the preload bridge and checks that a
// shell answers. Catches packaging breaks (asar, native modules, missing files) that a successful build does not.
// Usage: node tools/smoke-test.mjs release/Relay-darwin-x64/Relay.app
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const appPath = path.resolve(process.argv[2] || "release/Relay-darwin-x64/Relay.app");
const PORT = 9555;
const tmp = mkdtempSync(path.join(tmpdir(), "relay-smoke-"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const child = spawn(path.join(appPath, "Contents/MacOS/Relay"), [`--remote-debugging-port=${PORT}`], {
  env: { ...process.env, RELAY_STATE_DIR: path.join(tmp, "state"), RELAY_USER_DATA: path.join(tmp, "profile") },
  stdio: ["ignore", "pipe", "pipe"],
});
let log = "";
child.stdout.on("data", (d) => (log += d));
child.stderr.on("data", (d) => (log += d));

let finished = false;
async function finish(ok, msg) {
  if (finished) return;
  finished = true;
  console.log(ok ? `smoke test passed: ${msg}` : `smoke test FAILED: ${msg}`);
  if (!ok && log.trim()) console.log("--- app output ---\n" + log.trim().split("\n").slice(-40).join("\n"));
  child.removeAllListeners("exit");
  if (child.exitCode === null) {
    const exited = new Promise((r) => child.once("exit", r));
    child.kill();
    await Promise.race([exited, sleep(5000)]);
  }
  // The app can still be flushing its profile for a moment after exit.
  for (let i = 0; i < 10; i++) {
    try { rmSync(tmp, { recursive: true, force: true }); break; } catch { await sleep(300); }
  }
  process.exit(ok ? 0 : 1);
}

// On Apple Silicon an Intel build runs under Rosetta, and its first launch translates all of Electron, which can take
// a minute or more on a CI runner. Wait generously for the window.
async function shellTarget() {
  for (let i = 0; i < 300; i++) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      const t = targets.find((x) => x.type === "page" && x.url.endsWith("/index.html"));
      if (t) return t;
    } catch {}
    await sleep(500);
  }
  return null;
}

async function evaluate(wsUrl, expression) {
  const ws = new WebSocket(wsUrl);
  await new Promise((r, j) => (ws.addEventListener("open", r), ws.addEventListener("error", j)));
  ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
  const reply = await new Promise((r) => ws.addEventListener("message", (m) => { const d = JSON.parse(m.data); if (d.id === 1) r(d); }));
  ws.close();
  return reply.result?.result?.value ?? reply.result?.exceptionDetails?.exception?.description ?? reply;
}

const started = Date.now();
setTimeout(() => finish(false, "timed out after 240s"), 240_000).unref();
child.on("exit", (code) => finish(false, `app exited early with code ${code}`));

const target = await shellTarget();
if (!target) await finish(false, "the shell window never appeared");
console.log(`shell window up after ${((Date.now() - started) / 1000).toFixed(1)}s`);

// Runs in the shell page: open a pty for the first project, run a command, wait for its output.
const result = await evaluate(target.webSocketDebuggerUrl, `(async () => { try {
  const { tasks } = await relay.tasks.list();
  if (!tasks.length) return "no project";
  let out = "";
  const off = relay.term.onData((p) => { if (p.key === "smoke") out += p.data; });
  const opened = await relay.term.open("smoke", tasks[0].id, 80, 24);
  if (!opened) return "term.open returned false";
  relay.term.write("smoke", "echo RELAY_SMOKE_$((6*7))\\r");
  for (let i = 0; i < 100 && !out.includes("RELAY_SMOKE_42"); i++) await new Promise((r) => setTimeout(r, 100));
  off();
  relay.term.close("smoke");
  return out.includes("RELAY_SMOKE_42") ? "ok" : "no shell output: " + JSON.stringify(out.slice(-300));
} catch (e) { return "error: " + (e && e.message ? e.message : String(e)); } })()`);

if (result === "ok") finish(true, "app launched and the terminal ran a command");
else finish(false, typeof result === "string" ? result : JSON.stringify(result));
