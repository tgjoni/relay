// Tests for src/main/procs.ts: ending what an agent left running. It starts real processes the way an agent's tools do
// (in their own process group, detached from a parent that has already exited, ignoring SIGTERM) and checks that ending
// one key ends all of them and nothing else. No model calls, so it runs in CI.
// Usage: node tools/test-procs.mjs
import * as esbuild from "esbuild";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = mkdtempSync(path.join(tmpdir(), "relay-test-procs-"));
const file = path.join(out, "procs.mjs");
// One bundle for both modules, so the swarm runner shares this run's launch token.
const entry = path.join(out, "entry.ts");
writeFileSync(entry, `export * from ${JSON.stringify(path.join(repo, "src/main/procs.ts"))};\nexport { startApp, killTree } from ${JSON.stringify(path.join(repo, "src/main/swarm-run.ts"))};\n`);
await esbuild.build({ entryPoints: [entry], outfile: file, bundle: true, platform: "node", format: "esm", logLevel: "silent" });
const { ownerEnv, endOwned, endAllOwnedSync, sweepStale, forgetOwner, doomed, parse, startApp, killTree } = await import(pathToFileURL(file).href);

let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok || !detail ? "" : `\n     ${detail}`}`);
};
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// A shell that starts a sleeper and prints its pid; how it starts it is the case under test.
const start = (key, script, env = {}) =>
  new Promise((resolve) => {
    const child = spawn("/bin/bash", ["-c", script], { env: { ...process.env, ...env, ...(key ? ownerEnv(key) : {}) }, stdio: ["ignore", "pipe", "ignore"], detached: true });
    let text = "";
    child.stdout.on("data", (c) => {
      text += c;
      const m = /(\d+)\n/.exec(text);
      if (m) resolve({ shell: child.pid, pid: Number(m[1]) });
    });
  });

// Pure: which rows end.
{
  const rows = [
    { pid: 10, ppid: 1, marked: false },
    { pid: 20, ppid: 10, marked: false },
    { pid: 30, ppid: 20, marked: true },
    { pid: 31, ppid: 30, marked: false },
    { pid: 32, ppid: 31, marked: false },
    { pid: 40, ppid: 1, marked: true },
    { pid: 50, ppid: 1, marked: false },
  ];
  check("marked processes and their descendants, parents first", JSON.stringify(doomed(rows, 20)) === "[30,31,32,40]", JSON.stringify(doomed(rows, 20)));
  const hidden = [
    { pid: 60, ppid: 1, marked: false },
    { pid: 61, ppid: 60, marked: false },
    { pid: 62, ppid: 61, marked: true },
    { pid: 63, ppid: 60, marked: false },
    { pid: 70, ppid: 1, marked: false },
  ];
  check("the unmarked tree above a marked process ends with it", JSON.stringify(doomed(hidden, 20)) === "[60,61,62,63]", JSON.stringify(doomed(hidden, 20)));
  const loop = [
    { pid: 10, ppid: 1, marked: true },
    { pid: 20, ppid: 10, marked: true },
    { pid: 30, ppid: 20, marked: true },
    { pid: 35, ppid: 20, marked: false },
  ];
  check("Relay, its ancestors and its unmarked children are spared", JSON.stringify(doomed(loop, 20)) === "[30]", JSON.stringify(doomed(loop, 20)));
  const p = parse("  7 1 node a.js RELAY_OWNER=t:ab PATH=/bin\n  8 1 node RELAY_OWNER=t:a\n  9 1 node RELAY_OWNER=t:a X=1\n", "RELAY_OWNER=t:a", true);
  check("a key matches whole, never as a prefix of another", JSON.stringify(p.map((r) => r.marked)) === "[false,true,true]", JSON.stringify(p));
}

// Real processes.
// macOS hides the environment of Apple's own binaries (sleep, bash) from ps, so the long lived process is node, as a dev
// server would be. The shells around it are hidden ones, reached only through their parent or child.
const sleeper = `"${process.execPath}" -e "setInterval(() => {}, 1000)"`;
const child = await start("conv1", `${sleeper} & echo $!; wait`);
const orphan = await start("conv1", `(nohup ${sleeper} > /dev/null 2>&1 & echo $!)`);
const stubborn = await start("conv1", `"${process.execPath}" -e "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)" & echo $!; wait`);
// A detached shell that starts its server again whenever it dies. The shell hides its environment; only the server shows.
const loop = await start("conv1", `(nohup /bin/bash -c 'while true; do ${sleeper}; done' > /dev/null 2>&1 & echo $!)`);
const other = await start("conv10", `${sleeper} & echo $!; wait`);
const unmarked = await start("", `${sleeper} & echo $!; wait`);
await sleep(300);
check("the test processes started", [child, orphan, stubborn, other, unmarked].every((p) => alive(p.pid)));
const t = Date.now();
const n = await endOwned("conv1");
const took = Date.now() - t;
check("a child in another process group ends", !alive(child.pid));
check("a process whose parent already exited ends", !alive(orphan.pid));
check("a process that ignores SIGTERM is killed", !alive(stubborn.pid), `took ${took}ms, ended ${n}`);
await sleep(200);
check("the shell that was waiting on a marked process went too", !alive(child.shell) && !alive(stubborn.shell));
await sleep(1200);
const again = (await import("node:child_process")).execFileSync("/bin/ps", ["-axww", "-o", "ppid=,pid="], { encoding: "utf8" }).split("\n").some((l) => l.trim().split(/\s+/)[0] === String(loop.pid));
check("a shell that restarts its server ends, and the server stays down", !alive(loop.pid) && !again);
check("another conversation with a longer name is untouched", alive(other.pid));
check("an unmarked process is untouched", alive(unmarked.pid));
check("ending a key with nothing left is quick and ends nothing", (await endOwned("conv1")) === 0);

// A message sent right after a conversation is cleared starts a new agent under the same key. It must not be caught.
{
  const old = await start("conv2", `"${process.execPath}" -e "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)" & echo $!; wait`);
  await sleep(300);
  const ending = endOwned("conv2");
  const fresh = await start("conv2", `${sleeper} & echo $!; wait`);
  await ending;
  check("an agent started straight after its conversation was cleared survives", !alive(old.pid) && alive(fresh.pid));
  await endOwned("conv2");
}

// What a worker's app or check starts in another process group ends when Relay stops it.
{
  const port = 4700 + Math.floor(Math.random() * 90);
  const serve = (p) => `"${process.execPath}" -e "require('http').createServer((q, s) => s.end('ok')).listen(${p})"`;
  const app = await startApp("(version 1)(allow default)", out, `(nohup ${serve(port)} > /dev/null 2>&1 &); ${serve("process.env.PORT")}`);
  const up = async () => fetch(`http://127.0.0.1:${port}/`).then((r) => r.ok, () => false);
  check("the worker's app and its detached helper are up", (await up()) && (await fetch(app.url).then((r) => r.ok, () => false)));
  killTree(app.child);
  await sleep(600);
  check("stopping the app ends both", !(await up()) && !(await fetch(app.url).then((r) => r.ok, () => false)));
}

// A launch that died without cleaning up: the next launch ends what it left.
{
  const stateDir = path.join(out, "state");
  const dead = spawn("/bin/sh", ["-c", "exit 0"]);
  await new Promise((r) => dead.on("exit", r));
  const left = await start("", `(nohup ${sleeper} > /dev/null 2>&1 & echo $!)`, { RELAY_OWNER: "00112233aabbccdd:convX" });
  await sweepStale(stateDir);
  check("first launch records itself", readdirSync(path.join(stateDir, "owners")).join() === String(process.pid));
  writeFileSync(path.join(stateDir, "owners", String(dead.pid)), "00112233aabbccdd");
  writeFileSync(path.join(stateDir, "owners", String(process.ppid)), "ffffffffffffffff");
  await sweepStale(stateDir);
  check("what a dead launch left is ended", !alive(left.pid));
  check("a dead launch's record is removed, a live one's is kept", readdirSync(path.join(stateDir, "owners")).sort().join() === [String(process.pid), String(process.ppid)].sort().join(), readdirSync(path.join(stateDir, "owners")).join());
  forgetOwner(stateDir);
  check("a clean quit removes its own record", !readdirSync(path.join(stateDir, "owners")).includes(String(process.pid)));
}

// Quit: everything this launch started, in one blocking call.
const n2 = endAllOwnedSync();
check("quitting ends every marked process", !alive(other.pid) && n2 >= 1, `ended ${n2}`);
check("and still not the unmarked one", alive(unmarked.pid));
check("this test is still alive", alive(process.pid));
try {
  process.kill(-unmarked.shell, "SIGKILL");
} catch {}
rmSync(out, { recursive: true, force: true });
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
