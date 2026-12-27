// Ending what agents leave running. Every agent Relay starts carries RELAY_OWNER=<launch token>:<key> in its environment,
// and so does everything it starts in turn (shells, dev servers, watchers, MCP servers), whatever process group they move to
// and whether or not their parent is still alive. Ending a conversation, or Relay itself, ends every process with its mark.
// Terminals are not marked: what the user starts there is their own.
// One limit: macOS does not show the environment of Apple's own binaries (bash, sleep, ssh, /usr/bin/ruby), so one of those is
// only found through a parent or a child that is marked. A dev server is node, python, go or the like and is always found;
// a system binary that was detached on its own (nohup ssh -L ... &) is not.
import { execFile, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as path from "node:path";

const token = randomBytes(8).toString("hex");
const GRACE_MS = 1500;
const KILL_MS = 300;
const clean = (key: string) => key.replace(/[^\w.-]/g, "_");
// Spread into the environment of an agent's process. The key names the conversation, or anything else that ends as one.
export const ownerEnv = (key: string): Record<string, string> => ({ RELAY_OWNER: `${token}:${clean(key)}` });

type Row = { pid: number; ppid: number; marked: boolean };
// mark is matched against each process's environment. A whole key must end where the mark ends, so "a" never matches "ab".
const PS = ["/bin/ps", ["-axwwE", "-o", "pid=,ppid=,command="], { maxBuffer: 128 * 1024 * 1024, encoding: "utf8" }] as const;
export function parse(out: string, mark: string, whole: boolean): Row[] {
  const rows: Row[] = [];
  for (const line of out.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s/.exec(line);
    if (!m) continue;
    let marked = false;
    for (let at = line.indexOf(mark); at !== -1 && !marked; at = line.indexOf(mark, at + 1)) {
      const next = line[at + mark.length];
      marked = !whole || next === undefined || next === " ";
    }
    rows.push({ pid: +m[1], ppid: +m[2], marked });
  }
  return rows;
}
const table = (mark: string, whole: boolean) => new Promise<Row[]>((resolve) => execFile(...PS, (err, out) => resolve(err ? [] : parse(out, mark, whole))));
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const signal = (pid: number, sig: NodeJS.Signals) => {
  try {
    process.kill(pid, sig);
  } catch {}
};
// What ends for a mark, parents before children so a shell that restarts its child goes first. Each marked process is
// followed up to the top of its own tree and that whole tree ends: a process that hides its environment from ps (npm renames
// itself, and see the limit above) is found through the marked one below or above it. Relay and its ancestors are never in
// the list, and everything an agent starts hangs off Relay or, once its parent is gone, off nothing.
export function doomed(rows: Row[], self: number): number[] {
  const byPid = new Map(rows.map((r) => [r.pid, r]));
  const kids = new Map<number, number[]>();
  for (const r of rows) (kids.get(r.ppid) || kids.set(r.ppid, []).get(r.ppid)!).push(r.pid);
  const spare = new Set<number>([0, 1]);
  for (let p = self; p > 1 && !spare.has(p); p = byPid.get(p)?.ppid ?? 0) spare.add(p);
  const seen = new Set<number>();
  const out: number[] = [];
  const walk = (pid: number) => {
    if (seen.has(pid) || spare.has(pid)) return;
    seen.add(pid);
    out.push(pid);
    for (const k of kids.get(pid) || []) walk(k);
  };
  for (const r of rows) {
    if (!r.marked || seen.has(r.pid)) continue;
    let top = r.pid;
    const climbed = new Set<number>([top]);
    for (let p = byPid.get(r.ppid); p && !spare.has(p.pid) && !climbed.has(p.pid); p = byPid.get(p.ppid)) climbed.add((top = p.pid));
    walk(top);
  }
  return out;
}
// Most things stop when asked. Whatever has not after a moment is not going to, and is killed; that takes a moment to show.
const ask = (pids: number[]) => pids.forEach((p) => signal(p, "SIGTERM"));
const insist = (pids: number[]) => pids.forEach((p) => alive(p) && signal(p, "SIGKILL"));
async function settle(pids: number[]): Promise<number> {
  const gone = async (ms: number) => {
    for (const until = Date.now() + ms; Date.now() < until && pids.some(alive); ) await new Promise((r) => setTimeout(r, 50));
  };
  await gone(GRACE_MS);
  insist(pids);
  await gone(KILL_MS);
  return pids.length;
}
function listNow(mark: string, whole: boolean): number[] {
  try {
    return doomed(parse(execFileSync(...PS), mark, whole), process.pid);
  } catch {
    return [];
  }
}
const keyMark = (key: string) => `RELAY_OWNER=${token}:${clean(key)}`;
// Ends everything one key started. The list is taken and everything in it asked to stop before this returns, so an agent
// started for the same key right afterwards is never caught up in it. Resolves once they are gone.
export function endOwned(key: string): Promise<number> {
  const pids = listNow(keyMark(key), true);
  ask(pids);
  return settle(pids);
}
// The same without holding up the caller for the list, for a key nothing will be started under again.
export async function endOwnedLater(key: string): Promise<number> {
  const pids = doomed(await table(keyMark(key), true), process.pid);
  ask(pids);
  return settle(pids);
}
async function endToken(old: string): Promise<number> {
  const pids = doomed(await table(`RELAY_OWNER=${old}:`, false), process.pid);
  ask(pids);
  return settle(pids);
}
// All of this Relay's processes, without yielding: quitting cannot wait on a promise, and holding the quit back instead
// would cancel a macOS log out or shut down. Blocks for at most the grace period.
export function endAllOwnedSync(): number {
  const pids = listNow(`RELAY_OWNER=${token}:`, false);
  if (!pids.length) return 0;
  const nap = new Int32Array(new SharedArrayBuffer(4));
  const gone = (ms: number) => {
    for (const until = Date.now() + ms; Date.now() < until && pids.some(alive); ) Atomics.wait(nap, 0, 0, 50);
  };
  ask(pids);
  gone(GRACE_MS);
  insist(pids);
  gone(KILL_MS);
  return pids.length;
}

// A Relay that crashed or was force quit never got to clean up. Each launch leaves its token in a file named by its pid;
// the next launch ends what any dead one left behind. A launch that is still running (the dev copy next to the installed
// app) is left alone.
const ownersDir = (stateDir: string) => path.join(stateDir, "owners");
export async function sweepStale(stateDir: string): Promise<void> {
  const dir = ownersDir(stateDir);
  try {
    mkdirSync(dir, { recursive: true });
    for (const name of readdirSync(dir)) {
      const pid = Number(name);
      if (pid !== process.pid && alive(pid)) continue;
      const file = path.join(dir, name);
      const old = readFileSync(file, "utf8").trim();
      if (old === token) continue;
      if (/^[0-9a-f]{16}$/.test(old)) await endToken(old);
      rmSync(file, { force: true });
    }
    writeFileSync(path.join(dir, String(process.pid)), token);
  } catch (e: any) {
    console.error(`[procs] ${e.message}`);
  }
}
export function forgetOwner(stateDir: string) {
  rmSync(path.join(ownersDir(stateDir), String(process.pid)), { force: true });
}
