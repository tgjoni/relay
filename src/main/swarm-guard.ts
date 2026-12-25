// What keeps an agent from committing, merging or pushing without the user's OK. Agents run with every tool approved,
// so asking them nicely is not enough. Two locks:
// 1. A macOS sandbox around the whole process. The repository's branches, HEAD, config and hooks, the user's checkout and
//    Relay's own folder cannot be written, and the programs git uses to reach a server cannot be started. It holds
//    whatever the agent runs, scripts and --no-verify included. Workers always run in it. A lead gets it from its first
//    turn after the swarm starts, because a running process cannot be put in one.
// 2. A Claude Code hook that answers a blocked command with what to do instead. It also covers the lead's own turn that
//    starts the swarm. It reads a lock file, so in any other conversation it lets everything through.
import { mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import * as path from "node:path";

const q = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
export type Box = { stateDir: string; root: string; common: string; copies: string; own: { dir: string; gitDir: string }[]; readable: string[]; remotes: string[] };
export function sandboxProfile(b: Box): string {
  const sub = (p: string) => `(subpath ${q(p)})`;
  const lit = (p: string) => `(literal ${q(p)})`;
  const heads = b.own.flatMap((o) => ["HEAD", "HEAD.lock", "commondir", "gitdir"].map((f) => lit(path.join(o.gitDir, f))));
  return [
    "(version 1)",
    "(allow default)",
    `(deny file-write* ${sub(b.common)} ${sub(b.root)} ${sub(b.copies)} ${sub(b.stateDir)}${b.remotes.map((r) => " " + sub(r)).join("")})`,
    `(allow file-write* ${sub(path.join(b.common, "objects"))} ${b.own.flatMap((o) => [sub(o.dir), sub(o.gitDir)]).join(" ")})`,
    heads.length ? `(deny file-write* ${heads.join(" ")})` : "",
    // Relay's folder holds the password vault and the keys other agents use to talk to Relay.
    `(deny file-read-data ${sub(b.stateDir)})`,
    `(allow file-read-data ${[...["pastes", "shots"].map((d) => sub(path.join(b.stateDir, d))), ...b.readable.map(sub)].join(" ")})`,
    String.raw`(deny process-exec* (regex #"/git-remote-[a-z]+$") (regex #"/git-receive-pack$") (regex #"/ssh$") (regex #"/gh$"))`,
  ].filter(Boolean).join("\n");
}
// For a research worker, which runs in the user's own folder. It has no tool that writes; this also keeps it out of
// Relay's folder. The project itself is not locked here, because it can be the home folder, where Claude Code keeps its files.
export function readerProfile(stateDir: string, readable: string[]): string {
  const sub = (p: string) => `(subpath ${q(p)})`;
  return [
    "(version 1)",
    "(allow default)",
    `(deny file-write* ${sub(stateDir)})`,
    `(deny file-read-data ${sub(stateDir)})`,
    `(allow file-read-data ${[...["pastes", "shots"].map((d) => path.join(stateDir, d)), ...readable].map(sub).join(" ")})`,
  ].join("\n");
}
// For a panel worker run by the Cursor CLI, which has a shell and file tools that cannot be switched off. It may reach
// the web and nothing of the user's: the home folder, the project and Relay's folder can be neither read nor written.
// What stays open is the CLI itself, the login it keeps in the keychain, an empty folder to work in and a settings
// folder of its own, which is what keeps the user's Cursor connectors (notes, mail and the like) out of reach.
export function panelProfile(b: { stateDir: string; home: string; root: string; cwd: string; config: string; cli: string[] }): string {
  const sub = (p: string) => `(subpath ${q(p)})`;
  const shut = [b.home, b.stateDir, b.root].map(sub).join(" ");
  return [
    "(version 1)",
    "(allow default)",
    `(deny file-write* ${shut} ${sub(b.cwd)})`,
    `(deny file-read-data ${shut})`,
    `(allow file-read-data ${[...b.cli, path.join(b.home, "Library", "Keychains"), path.join(b.home, "Library", "Preferences"), b.cwd, b.config].map(sub).join(" ")})`,
    `(allow file-write* ${sub(b.config)})`,
  ].join("\n");
}
export const boxed = (profile: string, bin: string, args: string[]): [string, string[]] => ["/usr/bin/sandbox-exec", ["-p", profile, bin, ...args]];

const locks = (stateDir: string) => path.join(stateDir, "swarm", "locks");
const safe = (conv: string) => conv.replace(/[^A-Za-z0-9_-]/g, "_");
export const lockFile = (stateDir: string, conv: string) => path.join(locks(stateDir), `${safe(conv)}.json`);
export function setLock(stateDir: string, conv: string, lock: { role: "lead" | "worker"; root: string } | null) {
  if (!lock) {
    try { unlinkSync(lockFile(stateDir, conv)); } catch {}
    return;
  }
  mkdirSync(locks(stateDir), { recursive: true, mode: 0o700 });
  writeFileSync(lockFile(stateDir, conv), JSON.stringify(lock), { mode: 0o600 });
}
// The hook as Claude Code settings. The shell test comes first so an unlocked conversation pays next to nothing.
export function guardSettings(stateDir: string, conv: string, guardScript: string): string {
  const sh = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;
  const lock = sh(lockFile(stateDir, conv));
  const command = `[ -f ${lock} ] || exit 0; ELECTRON_RUN_AS_NODE=1 exec ${sh(process.execPath)} ${sh(guardScript)} ${lock}`;
  return JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash|Edit|Write|MultiEdit|NotebookEdit", hooks: [{ type: "command", command }] }] } });
}
