// The git side of a swarm. Every worker builds in a worktree of its own and leaves its changes uncommitted; Relay
// photographs a worktree as a git tree, combines the differences in one more worktree (the test copy), and only
// commits when the user says so. The user's own checkout is not touched before that.
import { execFile } from "node:child_process";
import { existsSync, promises as fs, copyFileSync, mkdirSync, realpathSync, unlinkSync, rmdirSync, writeFileSync, readFileSync, statSync, utimesSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { FileChange } from "./swarm-types";

export type Repo = { root: string; common: string; branch: string; head: string; sub: string };

export function git(args: string[], cwd: string, opts: { env?: Record<string, string>; input?: string; timeout?: number } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile("git", args, { cwd, maxBuffer: 256 * 1024 * 1024, timeout: opts.timeout, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...opts.env } }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || stdout || err.message).trim()));
      else resolve(stdout);
    });
    if (opts.input !== undefined) child.stdin?.end(opts.input);
  });
}
const line = async (args: string[], cwd: string) => (await git(args, cwd)).trim();

// Null when the folder is not in a repository, or the repository has no commit to start from.
export async function repoInfo(cwd: string): Promise<Repo | null> {
  try {
    const real = realpathSync(cwd);
    const root = realpathSync(await line(["rev-parse", "--show-toplevel"], real));
    const common = realpathSync(path.resolve(real, await line(["rev-parse", "--git-common-dir"], real)));
    const head = await line(["rev-parse", "--verify", "HEAD^{commit}"], real);
    const branch = await line(["rev-parse", "--abbrev-ref", "HEAD"], real);
    return { root, common, head, branch: branch === "HEAD" ? "" : branch, sub: path.relative(root, real) };
  } catch {
    return null;
  }
}
export const headOf = (dir: string) => line(["rev-parse", "--verify", "HEAD^{commit}"], dir);
export const branchOf = async (dir: string) => {
  const b = await line(["rev-parse", "--abbrev-ref", "HEAD"], dir);
  return b === "HEAD" ? "" : b;
};
export const gitDirOf = async (dir: string) => realpathSync(path.resolve(dir, await line(["rev-parse", "--git-dir"], dir)));
export const uncommitted = async (dir: string) => (await git(["status", "--porcelain"], dir)).split("\n").filter(Boolean).map((l) => l.slice(3));

// Relay's worktrees sit beside the project, where its other worktrees already go, under a name only Relay uses.
const MARK = "relay-swarm-";
export const copiesDir = (repo: { root: string }) => `${repo.root}.worktrees`;
export const copyPath = (repo: { root: string }, swarmId: string, name: string) => path.join(copiesDir(repo), `${MARK}${swarmId}-${name}`);
const isCopy = (root: string, dir: string) => path.dirname(dir) === copiesDir({ root }) && path.basename(dir).startsWith(MARK);

// A new copy at a commit, with what git leaves out but the project needs to run: installed packages (cloned, which is
// instant and takes no space on APFS) and the ignored files the project lists in .worktreeinclude.
const DEP_DIRS = new Set(["node_modules", ".venv", "venv", "vendor", "Pods"]);
export async function addCopy(repo: Repo, dir: string, at: string) {
  mkdirSync(path.dirname(dir), { recursive: true });
  await git(["worktree", "add", "--detach", dir, at], repo.root);
  const ignored = (await git(["ls-files", "-o", "-i", "--exclude-standard", "--directory", "-z"], repo.root)).split("\0").filter(Boolean);
  for (const rel of ignored) {
    if (!rel.endsWith("/") || !DEP_DIRS.has(path.basename(rel))) continue;
    const to = path.join(dir, rel.slice(0, -1));
    if (existsSync(to)) continue;
    mkdirSync(path.dirname(to), { recursive: true });
    await new Promise<void>((done) => execFile("cp", ["-cR", path.join(repo.root, rel.slice(0, -1)), to], () => done()));
  }
  const list = path.join(repo.root, ".worktreeinclude");
  if (existsSync(list)) {
    // The file uses .gitignore patterns. Only files git already ignores are copied, so none can end up in a commit.
    const listed = (await git(["ls-files", "-o", "-i", `--exclude-from=${list}`, "-z"], repo.root).catch(() => "")).split("\0").filter(Boolean);
    const tracked = new Set((await git(["ls-files", "-o", "--exclude-standard", "-z"], repo.root)).split("\0"));
    for (const rel of listed.slice(0, 500)) {
      if (tracked.has(rel)) continue;
      const to = path.join(dir, rel);
      mkdirSync(path.dirname(to), { recursive: true });
      await fs.cp(path.join(repo.root, rel), to, { recursive: true }).catch(() => {});
    }
  }
}

// The whole state of a copy as a git tree, new files included, without touching its own index.
let seq = 0;
export async function snapshot(dir: string): Promise<string> {
  const index = path.join(await gitDirOf(dir), "index");
  const tmp = path.join(os.tmpdir(), `relay-index-${process.pid}-${++seq}`);
  if (existsSync(index)) {
    copyFileSync(index, tmp);
    // Git rechecks files changed in the same second as the index was written. A copy with a newer date would skip that
    // and miss an edit that kept the file's size.
    const st = statSync(index);
    utimesSync(tmp, st.atime, st.mtime);
  }
  const env = { GIT_INDEX_FILE: tmp };
  try {
    await git(["add", "-A"], dir, { env });
    return (await git(["write-tree"], dir, { env })).trim();
  } finally {
    try { unlinkSync(tmp); } catch {}
  }
}
export const treeOf = (dir: string, commit: string) => line(["rev-parse", `${commit}^{tree}`], dir);
export async function changes(dir: string, from: string, to: string): Promise<FileChange[]> {
  const out = await git(["diff", "--numstat", "--no-renames", "-z", from, to], dir);
  return out.split("\0").filter(Boolean).map((l) => {
    const [a, d, ...p] = l.split("\t");
    return { path: p.join("\t"), add: Number(a) || 0, del: Number(d) || 0 };
  });
}
export const diffText = (dir: string, from: string, to: string, file?: string) => git(["diff", "--no-ext-diff", from, to, ...(file ? ["--", file] : [])], dir);

// Carries the change between two trees into a copy. Returns the files that clash, left there with conflict markers.
const WHO = { GIT_AUTHOR_NAME: "Relay", GIT_AUTHOR_EMAIL: "relay@localhost", GIT_COMMITTER_NAME: "Relay", GIT_COMMITTER_EMAIL: "relay@localhost" };
export async function carry(dir: string, from: string, to: string): Promise<string[]> {
  if (from === to) return [];
  await git(["add", "-A"], dir);
  // Loose commits that no branch points at: git needs commits to merge, and forgets these on its own later.
  const a = (await git(["commit-tree", from, "-m", "relay: before"], dir, { env: WHO })).trim();
  const b = (await git(["commit-tree", to, "-p", a, "-m", "relay: after"], dir, { env: WHO })).trim();
  try {
    await git(["cherry-pick", "--no-commit", "--allow-empty", b], dir, { env: WHO });
    return [];
  } catch (e) {
    const clash = (await git(["diff", "--name-only", "--diff-filter=U", "-z"], dir)).split("\0").filter(Boolean);
    if (!clash.length) throw e;
    return clash;
  }
}
// Files from a clash that still hold conflict markers.
export function unresolved(dir: string, files: string[]): string[] {
  return files.filter((f) => {
    try {
      return /^(<{7} |>{7} )/m.test(readFileSync(path.join(dir, f), "utf8"));
    } catch {
      return false;
    }
  });
}
// Moves the test copy onto a newer commit of the branch, keeping its changes.
export async function rebaseCopy(root: string, dir: string, from: string, to: string): Promise<string[]> {
  if (!isCopy(root, dir)) throw new Error("Not one of Relay's copies.");
  const tree = await snapshot(dir);
  await git(["reset", "--hard", to], dir);
  await git(["clean", "-fd"], dir);
  return carry(dir, await treeOf(dir, from), tree);
}

// Commits the test copy with the user's own git identity, signing and hooks. The commit is on no branch yet.
export async function commitCopy(dir: string, base: string, message: string): Promise<string> {
  await git(["add", "-A"], dir);
  await git(["commit", "-F", "-"], dir, { input: message, timeout: 10 * 60 * 1000 });
  const commit = await headOf(dir);
  if (commit === base) throw new Error("There was nothing to commit.");
  return commit;
}
export const uncommitCopy = (dir: string, base: string) => git(["reset", "--soft", base], dir);
// Fast forward only: it either lands exactly what was approved or refuses. Git keeps unsaved edits in the user's
// checkout, and refuses when they are in a file this changes.
export async function mergeInto(root: string, branch: string, base: string, commit: string) {
  if ((await branchOf(root)) !== branch) throw new Error(`The project is on another branch now. Switch back to ${branch} and try again.`);
  if ((await headOf(root)) !== base) throw new Error(`${branch} moved.`);
  try {
    await git(["merge", "--ff-only", commit], root);
  } catch (e: any) {
    const files = /overwritten by merge:\n([\s\S]*?)\n(?:Please|Aborting)/.exec(String(e.message))?.[1]?.trim().split("\n").map((f) => f.trim());
    throw new Error(files ? `You have unsaved changes in ${files.slice(0, 3).join(", ")}${files.length > 3 ? ` and ${files.length - 3} more` : ""}, which this also changes. Commit or put those aside first.` : e.message);
  }
}
export async function undoMerge(root: string, branch: string, base: string, commit: string) {
  if ((await branchOf(root)) !== branch || (await headOf(root)) !== commit) throw new Error(`${branch} has moved on since, so this can no longer be undone from here.`);
  // --keep leaves the user's unsaved edits alone and refuses when undoing would lose one.
  await git(["reset", "--keep", base], root);
}
export async function newBranch(root: string, want: string, commit: string): Promise<string> {
  for (let i = 1; i < 50; i++) {
    const name = i === 1 ? want : `${want}-${i}`;
    if (await git(["rev-parse", "--verify", "--quiet", `refs/heads/${name}`], root).then(() => true, () => false)) continue;
    await git(["branch", name, commit], root);
    return name;
  }
  throw new Error("Could not find a free branch name.");
}
export async function dropBranch(root: string, name: string, commit: string) {
  if ((await line(["rev-parse", `refs/heads/${name}`], root)) !== commit) throw new Error(`${name} has moved on since, so it was left alone.`);
  await git(["branch", "-D", name], root);
}
export async function remoteFor(root: string, branch: string): Promise<string> {
  const remotes = (await git(["remote"], root)).split("\n").filter(Boolean);
  const set = (await git(["config", `branch.${branch}.remote`], root).catch(() => "")).trim();
  return remotes.includes(set) ? set : remotes.includes("origin") ? "origin" : remotes[0] || "";
}
// Remotes that are folders on this Mac. Git writes to those itself, so the sandbox has to name them.
export async function folderRemotes(root: string): Promise<string[]> {
  const out = await git(["remote", "-v"], root).catch(() => "");
  const dirs = new Set<string>();
  for (const l of out.split("\n")) {
    const url = /^\S+\t(.+) \((?:push|fetch)\)$/.exec(l)?.[1];
    if (!url) continue;
    try {
      dirs.add(realpathSync(url.startsWith("file://") ? decodeURIComponent(new URL(url).pathname) : path.resolve(root, url)));
    } catch {}
  }
  return [...dirs];
}
export const push = (root: string, remote: string, branch: string) => git(["push", "-u", remote, `refs/heads/${branch}:refs/heads/${branch}`], root, { timeout: 3 * 60 * 1000 });

// Removes a copy. Work that never reached a commit is written out as a patch first, so nothing an agent made is lost.
export async function dropCopy(root: string, dir: string, saveAs?: { file: string; from: string }): Promise<boolean> {
  if (!isCopy(root, dir)) return false;
  let saved = false;
  if (existsSync(dir)) {
    if (saveAs) {
      const tree = await snapshot(dir);
      if (tree !== saveAs.from) {
        const patch = await git(["diff", "--binary", saveAs.from, tree], dir);
        mkdirSync(path.dirname(saveAs.file), { recursive: true, mode: 0o700 });
        writeFileSync(saveAs.file, patch, { mode: 0o600 });
        saved = true;
      }
    }
    await git(["worktree", "remove", "--force", dir], root);
  }
  try { rmdirSync(path.dirname(dir)); } catch {}
  return saved;
}
