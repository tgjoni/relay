// Running things inside a worker's copy: check commands, the app for a look, and an agent's turns.
import { execFile, spawn, ChildProcess } from "node:child_process";
import * as net from "node:net";
import { boxed } from "./swarm-guard";
import { endOwnedLater, ownerEnv } from "./procs";
import type { CheckResult } from "./swarm-types";

// Each process started here gets a mark of its own, so what it started in other process groups ends with it too.
const marks = new WeakMap<ChildProcess, string>();
let markCount = 0;
function marked(env: NodeJS.ProcessEnv): { env: NodeJS.ProcessEnv; claim: (child: ChildProcess) => void } {
  const key = `run${++markCount}`;
  return { env: { ...env, ...ownerEnv(key) }, claim: (child) => void marks.set(child, key) };
}
export function killTree(child: ChildProcess) {
  const key = marks.get(child);
  if (key) endOwnedLater(key).catch(() => {});
  try {
    if (child.pid) process.kill(-child.pid, "SIGTERM");
  } catch {
    child.kill();
  }
}
const CHECK_MS = 10 * 60 * 1000;
// Runs one command after another and stops at the first that fails. The commands come from an agent, so they run in its sandbox.
export async function runChecks(profile: string, cwd: string, cmds: string[], live: Set<ChildProcess>): Promise<CheckResult[]> {
  const out: CheckResult[] = [];
  for (const cmd of cmds.map((c) => String(c).trim()).filter(Boolean).slice(0, 6)) {
    const t = Date.now();
    const r = await new Promise<{ ok: boolean; output: string }>((resolve) => {
      const [bin, args] = boxed(profile, "/bin/bash", ["-c", cmd]);
      const own = marked({ ...process.env, CI: "1" });
      const child = spawn(bin, args, { cwd, env: own.env, stdio: ["ignore", "pipe", "pipe"], detached: true });
      own.claim(child);
      live.add(child);
      let text = "";
      let late = false;
      const add = (c: Buffer) => (text = (text + c.toString()).slice(-6000));
      child.stdout!.on("data", add);
      child.stderr!.on("data", add);
      const timer = setTimeout(() => ((late = true), killTree(child)), CHECK_MS);
      const end = (ok: boolean, extra = "") => {
        clearTimeout(timer);
        live.delete(child);
        resolve({ ok, output: (text + extra).trim() });
      };
      child.on("error", (e) => end(false, e.message));
      child.on("exit", (code) => setTimeout(() => end(code === 0, late ? "\nStopped after 10 minutes." : ""), 50));
    });
    out.push({ cmd, ok: r.ok, secs: Math.round((Date.now() - t) / 1000), output: r.ok ? undefined : r.output });
    if (!r.ok) break;
  }
  return out;
}

const canListen = (port: number, host?: string) => new Promise<boolean>((ok) => {
  const s = net.createServer();
  s.on("error", () => ok(false));
  s.listen({ port, host }, () => s.close(() => ok(true)));
});
// Below the range macOS hands to outgoing connections, so nothing takes the port between this check and the app's start.
async function freePort(): Promise<number> {
  for (let i = 0; i < 50; i++) {
    const port = 20000 + Math.floor(Math.random() * 25000);
    if ((await canListen(port, "127.0.0.1")) && (await canListen(port))) return port;
  }
  throw new Error("No free port was found.");
}
const answers = (port: number) => new Promise<boolean>((ok) => {
  const s = net.connect({ port, host: "localhost" });
  s.setTimeout(800);
  const done = (v: boolean) => (s.destroy(), ok(v));
  s.on("connect", () => done(true)).on("error", () => done(false)).on("timeout", () => done(false));
});
// Starts the app and waits until something answers. Some dev servers ignore $PORT, so an address they print counts too.
export async function startApp(profile: string, cwd: string, cmd: string, again = true): Promise<{ child: ChildProcess; url: string }> {
  const port = await freePort();
  const [bin, args] = boxed(profile, "/bin/bash", ["-c", cmd]);
  const own = marked({ ...process.env, PORT: String(port), BROWSER: "none" });
  const child = spawn(bin, args, { cwd, env: own.env, stdio: ["ignore", "pipe", "pipe"], detached: true });
  own.claim(child);
  let text = "";
  let gone = false;
  const add = (c: Buffer) => (text = (text + c.toString()).slice(-6000));
  child.stdout!.on("data", add);
  child.stderr!.on("data", add);
  child.on("error", (e) => ((gone = true), (text += e.message)));
  child.on("exit", () => (gone = true));
  for (let i = 0; i < 120 && !gone; i++) {
    const said = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d+)/.exec(text.replace(/\u001b\[[0-9;]*m/g, ""));
    for (const p of new Set([port, said ? Number(said[1]) : port])) if (await answers(p)) return { child, url: `http://localhost:${p}/` };
    await new Promise((r) => setTimeout(r, 500));
  }
  killTree(child);
  if (again && text.includes("EADDRINUSE") && text.includes(String(port))) return startApp(profile, cwd, cmd, false);
  const lines = text.trim().split("\n");
  const why = lines.find((l) => /\b\w*Error\b.*:/.test(l)) || lines.slice(-4).join(" ");
  throw new Error(`It did not start: ${why.trim().slice(0, 300) || "nothing answered on its port within a minute"}`);
}

// done: text is everything the turn said, tail only its last message (a Cursor turn's text also holds what it said between tool calls).
// model and used are for the chart: which model it says it is, and the tokens of the whole turn (null when it did not say).
export type TurnEvents = { session: (id: string) => void; model?: (name: string) => void; used?: (usage: any) => void; step: (name: string, input: any) => void; done: (error: string | null, text: string, tail: string) => void };
// One Claude Code turn, or one Cursor turn, translated to the same three events. The process ends with the turn; the next one resumes the session.
export function runTurn(opts: { provider: "claude" | "cursor"; bin: string; args: string[]; prompt: string; cwd: string; profile: string; env?: Record<string, string>; cursorTool: (key: string, args: any) => { name: string; input: any } }, on: TurnEvents): ChildProcess {
  const [bin, args] = boxed(opts.profile, opts.bin, opts.provider === "cursor" ? [...opts.args, "--", opts.prompt] : opts.args);
  const own = marked(opts.env || { ...process.env });
  const child = spawn(bin, args, { cwd: opts.cwd, env: own.env, stdio: ["pipe", "pipe", "pipe"], detached: true });
  own.claim(child);
  child.stdin!.on("error", () => {});
  child.stdin!.end(opts.provider === "cursor" ? "" : opts.prompt);
  let buf = "";
  let err = "";
  let text = "";
  let tail = "";
  let over = false;
  const finish = (e: string | null) => {
    if (over) return;
    over = true;
    on.done(e, text, tail);
  };
  child.stdout!.on("data", (chunk) => {
    buf += chunk.toString();
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const l = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      let ev: any;
      try { ev = JSON.parse(l); } catch { continue; }
      if (ev.type === "system" && ev.subtype === "init" && ev.session_id) {
        on.session(ev.session_id);
        if (typeof ev.model === "string") on.model?.(ev.model);
      }
      else if (ev.type === "assistant") {
        for (const b of ev.message?.content || []) {
          if (b.type === "text" && b.text?.trim()) text = tail = b.text;
          else if (b.type === "tool_use") on.step(b.name, b.input);
        }
      } else if (ev.type === "tool_call" && ev.subtype === "started") {
        const key = Object.keys(ev.tool_call || {}).find((k) => k.endsWith("ToolCall"));
        if (key) {
          const t = opts.cursorTool(key, ev.tool_call[key]?.args);
          on.step(t.name, t.input);
        }
      } else if (ev.type === "result") {
        if (typeof ev.result === "string" && ev.result.trim()) text = ev.result;
        if (!over) on.used?.(ev.usage);
        const bad = ev.is_error || (ev.subtype && ev.subtype !== "success");
        finish(bad ? String(ev.result || ev.subtype || "It stopped with an error.").slice(0, 600) : null);
      }
    }
  });
  child.stderr!.on("data", (c) => (err = (err + c.toString()).slice(-3000)));
  child.on("error", (e) => finish(e.message));
  child.on("exit", (code) => setTimeout(() => finish(err.trim().slice(-600) || `It ended without finishing${code ? ` (code ${code})` : ""}.`), 100));
  return child;
}

// Servers an agent left running in a copy that is about to go. Anything attached to a terminal is the user's own.
export async function endLeftovers(dir: string): Promise<void> {
  const run = (bin: string, args: string[]) => new Promise<string>((ok) => execFile(bin, args, { timeout: 10_000, maxBuffer: 32 * 1024 * 1024 }, (_e, out) => ok(String(out || ""))));
  const out = await run("/usr/sbin/lsof", ["-w", "-n", "-P", "-u", String(process.getuid!()), "-a", "-d", "cwd", "-F", "pn"]);
  const pids: string[] = [];
  let pid = "";
  for (const l of out.split("\n")) {
    if (l[0] === "p") pid = l.slice(1);
    else if (l[0] === "n" && (l.slice(1) === dir || l.slice(1).startsWith(dir + "/")) && Number(pid) !== process.pid) pids.push(pid);
  }
  if (!pids.length) return;
  for (const l of (await run("/bin/ps", ["-o", "pid=,tty=", "-p", pids.join(",")])).split("\n")) {
    const [id, tty] = l.trim().split(/\s+/);
    if (!id || !/^\?+$/.test(tty)) continue;
    try {
      process.kill(Number(id), "SIGTERM");
    } catch {}
  }
}
