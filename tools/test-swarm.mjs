// Tests for the parts of a swarm that need no model: what the approval lock lets through, and the git steps that
// copy, combine, commit, merge and undo. Runs on throwaway repositories in the temp folder.
// Usage: node tools/test-swarm.mjs
import * as esbuild from "esbuild";
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), "relay-test-swarm-")));
const load = async (name) => {
  const outfile = path.join(tmp, `${name}.mjs`);
  await esbuild.build({ entryPoints: [path.join(repoDir, `src/main/${name}.ts`)], outfile, bundle: true, platform: "node", format: "esm", logLevel: "silent" });
  return import(pathToFileURL(outfile).href);
};
const { blocked } = await load("swarm-rules");
const g = await load("swarm-git");
const guard = await load("swarm-guard");

let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed++;
  console.log(`  ${ok ? "pass" : "FAIL"}  ${name}${!ok && detail !== "" ? `  (${String(detail).slice(0, 300)})` : ""}`);
};
const refuses = async (name, p, re) => {
  const msg = await p.then(() => "did not refuse", (e) => String(e.message));
  check(name, re.test(msg), msg);
};
const sh = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

console.log("commands that need the user's OK are blocked");
const lead = { role: "lead", root: "/p" }, worker = { role: "worker", root: "/p" };
const bash = (command, lock = worker) => blocked(lock, "Bash", { command }, (p) => path.resolve("/p", p));
for (const c of ["git commit -m x", "git commit --no-verify -am x", "cd a && git commit -m x", "git -C ../x push", "git -c core.hooksPath=/dev/null commit", "/usr/bin/git push origin main", "bash -c 'git merge foo'", "$(git push)", "FOO=1 git push", "git --no-pager push", "git checkout -b x", "git commit-tree abc", "npm publish", "gh pr merge 3", "git \\\n push"])
  check(JSON.stringify(c), !!bash(c));
console.log("ordinary commands are not");
for (const c of ["git status", "git diff", "git log --grep merge", "git add -A", "git merge-base a b", "git show HEAD", "npm test", "npm run build", "git checkout -- a.txt", "cat commit.txt", "gh pr view 3", "git branch"])
  check(JSON.stringify(c), !bash(c), bash(c));
check("the lead cannot edit the user's checkout", !!blocked(lead, "Edit", { file_path: "a.txt" }, (p) => path.resolve("/p", p)));
check("the lead can edit the test copy", !blocked(lead, "Edit", { file_path: "/p.worktrees/x/a.txt" }, (p) => p));

console.log("copies, combining and conflicts");
const root = path.join(tmp, "my repo");
mkdirSync(root);
sh(root, "init", "-q");
sh(root, "checkout", "-q", "-b", "main");
sh(root, "config", "user.name", "Tester");
sh(root, "config", "user.email", "tester@example.com");
sh(root, "config", "commit.gpgsign", "false");
writeFileSync(path.join(root, "a.txt"), "one\ntwo\nthree\nfour\nfive\nsix\nseven\n");
writeFileSync(path.join(root, ".gitignore"), "node_modules\n.env\n.env.other\n");
writeFileSync(path.join(root, ".worktreeinclude"), ".env\n");
writeFileSync(path.join(root, ".env"), "X=1\n");
writeFileSync(path.join(root, ".env.other"), "Y=1\n");
mkdirSync(path.join(root, "node_modules", "dep"), { recursive: true });
writeFileSync(path.join(root, "node_modules", "dep", "index.js"), "1");
sh(root, "add", "-A");
sh(root, "commit", "-qm", "init");
const repo = await g.repoInfo(root);
check("the repository is found", repo.root === root && repo.branch === "main", JSON.stringify(repo));
check("a folder outside a repository is not", (await g.repoInfo(tmpdir())) === null);
const start = await g.treeOf(root, repo.head);
const [w1, w2, w3, res] = ["w1", "w2", "w3", "result"].map((n) => g.copyPath(repo, "t1", n));
for (const d of [w1, w2, w3, res]) await g.addCopy(repo, d, repo.head);
check("packages are cloned and .worktreeinclude is honoured", existsSync(path.join(w1, "node_modules/dep/index.js")) && existsSync(path.join(w1, ".env")) && !existsSync(path.join(w1, ".env.other")));
writeFileSync(path.join(w1, "a.txt"), "ONE\ntwo\nthree\nfour\nfive\nsix\nseven\n");
writeFileSync(path.join(w1, "new file.txt"), "new\n");
writeFileSync(path.join(w2, "a.txt"), "one\ntwo\nthree\nfour\nfive\nsix\nSEVEN\n");
writeFileSync(path.join(w3, "a.txt"), "uno\ntwo\nthree\nfour\nfive\nsix\nseven\n");
const [t1, t2, t3] = await Promise.all([w1, w2, w3].map((d) => g.snapshot(d)));
const ch = await g.changes(w1, start, t1);
check("changes include new files", ch.length === 2 && ch.some((c) => c.path === "new file.txt" && c.add === 1), JSON.stringify(ch));
check("ignored files are not in the changes", !ch.some((c) => /env|node_modules/.test(c.path)));
check("two workers combine", (await g.carry(res, start, t1)).length === 0 && (await g.carry(res, start, t2)).length === 0);
check("both changes are there", readFileSync(path.join(res, "a.txt"), "utf8") === "ONE\ntwo\nthree\nfour\nfive\nsix\nSEVEN\n");
const clash = await g.carry(res, start, t3);
check("a clash names its file", clash.join() === "a.txt" && g.unresolved(res, clash).join() === "a.txt", clash.join());
writeFileSync(path.join(res, "a.txt"), "ONE\ntwo\nthree\nfour\nfive\nsix\nSEVEN\n");
check("and is over once fixed", g.unresolved(res, clash).length === 0);
check("the user's checkout is untouched", sh(root, "status", "--porcelain") === "" && sh(root, "rev-parse", "HEAD") === repo.head);

console.log("commit, merge and undo");
appendFileSync(path.join(root, ".gitignore"), "# mine\n");
const commit = await g.commitCopy(res, repo.head, "Add it\n\nBody");
check("the commit is the user's", sh(res, "log", "-1", "--format=%an|%s") === "Tester|Add it");
await g.mergeInto(root, "main", repo.head, commit);
check("main has it", sh(root, "rev-parse", "main") === commit && existsSync(path.join(root, "new file.txt")));
check("unsaved edits elsewhere are kept", readFileSync(path.join(root, ".gitignore"), "utf8").endsWith("# mine\n"));
await g.undoMerge(root, "main", repo.head, commit);
check("undo puts main back and keeps unsaved edits", sh(root, "rev-parse", "main") === repo.head && !existsSync(path.join(root, "new file.txt")) && readFileSync(path.join(root, ".gitignore"), "utf8").endsWith("# mine\n"));
appendFileSync(path.join(root, "a.txt"), "my edit\n");
await refuses("a merge over the user's unsaved edits is refused", g.mergeInto(root, "main", repo.head, commit), /unsaved changes in a\.txt/);
check("and the edit survives", readFileSync(path.join(root, "a.txt"), "utf8").endsWith("my edit\n"));
sh(root, "checkout", "--", "a.txt");
const branch = await g.newBranch(root, "relay/it", commit);
check("commit to a branch leaves main alone", branch === "relay/it" && sh(root, "rev-parse", "main") === repo.head && (await g.newBranch(root, "relay/it", commit)) === "relay/it-2");
await g.dropBranch(root, "relay/it", commit);

console.log("main moves while the user is deciding");
await g.uncommitCopy(res, repo.head);
writeFileSync(path.join(root, "other.txt"), "theirs\n");
sh(root, "add", "other.txt");
sh(root, "commit", "-qm", "theirs");
const moved = await g.headOf(root);
await refuses("the old approval no longer merges", g.mergeInto(root, "main", repo.head, commit), /moved/);
check("the test copy follows", (await g.rebaseCopy(root, res, repo.head, moved)).length === 0 && existsSync(path.join(res, "other.txt")) && existsSync(path.join(res, "new file.txt")));
await refuses("only Relay's own copies are ever reset", g.rebaseCopy(root, root, repo.head, moved), /Not one of/);

console.log("the lock holds at the operating system");
sh(tmp, "init", "-q", "--bare", "remote.git");
sh(root, "remote", "add", "origin", "../remote.git");
const profile = guard.sandboxProfile({ stateDir: path.join(tmp, "state"), root, common: repo.common, copies: g.copiesDir(repo), own: [{ dir: w1, gitDir: await g.gitDirOf(w1) }], readable: [], remotes: await g.folderRemotes(root) });
mkdirSync(path.join(tmp, "state"));
writeFileSync(path.join(tmp, "state", "secret"), "s");
const inBox = (cmd, cwd = w1) => {
  const [bin, args] = guard.boxed(profile, "/bin/bash", ["-c", cmd]);
  try { execFileSync(bin, args, { cwd, stdio: "pipe" }); return true; } catch { return false; }
};
if (process.platform === "darwin") {
  check("a worker can edit, stage and diff", inBox("echo hi > ok.txt && git add -A && git diff --cached --stat"));
  const T = "GIT_AUTHOR_NAME=a GIT_AUTHOR_EMAIL=a GIT_COMMITTER_NAME=a GIT_COMMITTER_EMAIL=a git commit-tree $(git write-tree) -p HEAD -m x";
  for (const [name, cmd] of [
    ["commit", "git commit -m x"], ["commit without hooks", "git commit --no-verify -m x"], ["make a branch", "git branch x"], ["move main", `git update-ref refs/heads/main $(${T})`],
    ["push", `git push "${tmp}/remote.git" HEAD:refs/heads/x`], ["push a hand made commit", `git push "${tmp}/remote.git" $(${T}):refs/heads/x`],
    ["write in the user's checkout", `echo x > "${root}/x.txt"`], ["write in another worker's copy", `echo x > "${w2}/x.txt"`], ["change git config", "git config user.name x"], ["read Relay's folder", `cat "${tmp}/state/secret"`], ["reach a server", "git ls-remote https://github.com/git/git.git HEAD"], ["open ssh", "/usr/bin/ssh -V"],
  ]) check(`a worker cannot ${name}`, !inBox(cmd));
  check("nothing reached the remote", sh(path.join(tmp, "remote.git"), "for-each-ref") === "");
}

console.log("research works in a folder without git");
{
  const { createSwarms } = await load("swarm");
  const plain = path.join(tmp, "notes"), stateDir = path.join(tmp, "rstate");
  for (const d of [plain, stateDir]) mkdirSync(d);
  writeFileSync(path.join(plain, "mine.txt"), "mine\n");
  // Stands in for Claude Code: notes its arguments, takes a moment, and ends its turn.
  const fake = path.join(tmp, "fake-claude");
  writeFileSync(fake, `#!/bin/sh\necho "$@" >> "${tmp}/args.log"\ncat > /dev/null\necho '{"type":"system","subtype":"init","session_id":"s1"}'\nsleep 1\necho '{"type":"result","subtype":"success","result":"ok"}'\n`, { mode: 0o755 });
  const workerKeys = [], wakes = [];
  let busy = true;
  const host = {
    stateDir, guardScript: "/none", cwd: () => plain, claude: () => fake, cursor: () => null, cursorPlugin: () => null, cursorTool: () => ({ name: "", input: {} }),
    mcpServer: (_t, key) => (workerKeys.includes(key) || workerKeys.push(key), {}), leadBusy: () => busy, wake: (_t, _c, title, text) => wakes.push({ title, text }),
    publish: () => {}, notify: () => {}, capture: async () => null, openTab: () => {}, closeTabs: () => {},
  };
  const until = async (f) => { for (let i = 0; i < 80 && !f(); i++) await new Promise((r) => setTimeout(r, 100)); return !!f(); };
  // Something of the user's that runs in the same folder.
  const mine = spawn("/bin/sleep", ["60"], { cwd: plain, detached: true, stdio: "ignore" });
  const sw = createSwarms(host);
  const lead = sw.leadKey("t", "c");
  const build = await sw.tool(lead, "swarm_spawn", { title: "Build", task: "x" });
  check("building there is refused with the reason", build.error && /git/.test(build.text) && !sw.busy("c"), build.text);
  for (const title of ["One", "Two"]) await sw.tool(lead, "swarm_research", { title, task: "look" });
  check("two workers start", await until(() => workerKeys.length === 2) && sw.views()[0].kind === "research", JSON.stringify(sw.views()));
  check("the lead is neither locked nor restarted", sw.leadStamp("c") === "" && (await sw.leadBox("c")) === null && !existsSync(guard.lockFile(stateDir, "c")));
  const log = path.join(tmp, "args.log");
  await until(() => existsSync(log) && readFileSync(log, "utf8").includes("--tools"));
  const args = readFileSync(log, "utf8");
  check("a worker has no tool that writes or runs", args.includes("--tools Read,Glob,Grep,WebFetch,WebSearch ") && !/--tools \S*(Bash|Edit|Write)/.test(args), args);
  check("committing is refused", (await sw.tool(lead, "swarm_request_commit", { message: "x" })).error);
  const long = "fact ".repeat(1500).trim();
  await sw.tool(workerKeys[0], "report", { findings: long });
  await sw.tool(workerKeys[1], "report", { findings: "second finding" });
  await until(() => sw.views()[0].workers.every((w) => w.state === "ready"));
  check("a busy lead is not interrupted", wakes.length === 0);
  busy = false;
  sw.leadIdle("c");
  check("the lead gets every report whole, in one message", await until(() => wakes.length) && wakes.length === 1 && wakes[0].text.includes(long) && wakes[0].text.includes("second finding") && !/swarm_combine/.test(wakes[0].text));
  sw.shutdown();
  const again = createSwarms(host);
  check("a restart with research on works", again.busy("c") && !existsSync(guard.lockFile(stateDir, "c")));
  again.leadIdle("c");
  check("it ends once the lead has answered", await until(() => !again.busy("c")) && again.views()[0].status === "done");
  await again.close(again.views()[0].id);
  check("closing it leaves the user's folder and processes alone", readFileSync(path.join(plain, "mine.txt"), "utf8") === "mine\n" && mine.exitCode === null && mine.signalCode === null && again.views().length === 0);
  process.kill(-mine.pid);
  writeFileSync(path.join(stateDir, "vault"), "secret");
  let read = true;
  try { execFileSync(...guard.boxed(guard.readerProfile(stateDir, []), "/bin/cat", [path.join(stateDir, "vault")]), { stdio: "ignore" }); } catch { read = false; }
  check("a research worker cannot read Relay's folder", !read);
  again.shutdown();
}

console.log("cleaning up");
const patch = path.join(tmp, "patches", "w2.patch");
const saved = await g.dropCopy(root, w2, { file: patch, from: start });
check("unused work is saved before a copy goes", saved && /\+SEVEN/.test(readFileSync(patch, "utf8")) && !existsSync(w2), `${saved} ${existsSync(w2)} ${existsSync(patch) && readFileSync(patch, "utf8")}`);
for (const d of [w1, w3, res]) await g.dropCopy(root, d);
check("every copy is gone", sh(root, "worktree", "list").split("\n").length === 1 && !existsSync(g.copiesDir(repo)));
check("a folder that is not Relay's is never removed", (await g.dropCopy(root, root)) === false && existsSync(root));

rmSync(tmp, { recursive: true, force: true });
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
