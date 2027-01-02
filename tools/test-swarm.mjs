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

console.log("the chart of a swarm");
{
  const c = await load("swarm-chart");
  const min = 60_000;
  const t = c.newTrace();
  c.openTurn(t, 0); c.openTurn(t, 5); c.mark(t, 10); c.closeTurn(t, false, 20); c.closeTurn(t, true, 30);
  check("a turn opens and closes once", JSON.stringify(t.turns) === '[{"from":0,"to":20}]' && !t.partial, JSON.stringify(t));
  c.openTurn(t, 40); c.mark(t, 55); c.closeLost(t);
  check("a turn lost to a crash ends at its last step", t.turns[1].to === 55 && t.turns[1].bad && t.partial);
  check("both makers' token counts are read", c.tokensOf({ input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 3, cache_creation_input_tokens: 4 }) === 10 && c.tokensOf({ inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4 }) === 10 && c.tokensOf(null) === 0);
  check("model names are readable", c.modelName("claude-opus-5-6") === "Opus 5.6" && c.modelName("claude-haiku-4-5-20251001") === "Haiku 4.5" && c.modelName("claude-opus-5-6[1m]") === "Opus 5.6" && c.modelName("Composer 2.5") === "Composer 2.5");
  const line = c.timeline([[0, min], [600 * min, 601 * min]], 0);
  check("a night of nothing is cut out", line.gaps.length === 1 && line.total === 2 * min && line.pos(600.5 * min) === 1.5 * min, JSON.stringify(line.gaps));
  const at = (s) => new Date(Date.UTC(2027, 0, 1, 0, 0, s)).toISOString();
  const said = (s, id, n, tool) => ({ type: "assistant", timestamp: at(s), message: { id, model: "claude-sonnet-5-6", usage: { input_tokens: n }, content: tool ? [{ type: "tool_use", name: "Read" }] : [{ type: "text", text: "x" }] } });
  const old = c.traceFromLines([{ type: "user", timestamp: at(0), message: { content: "go" } }, said(1, "a", 100), said(2, "a", 100, true), { type: "user", timestamp: at(3), message: { content: [{ type: "tool_result" }] } }, said(4, "b", 50), { type: "user", timestamp: at(60), message: { content: "more" } }, said(61, "c", 7)].map((l) => JSON.stringify(l)).join("\n") + "\n{half");
  check("an old session gives turns, steps and tokens, each message counted once", old.turns.length === 2 && old.marks.length === 1 && old.tokens === 157 && old.model === "claude-sonnet-5-6", JSON.stringify(old));
  const row = (o) => ({ ...c.newTrace(), title: "A", kind: "worker", born: 0, end: "ok", ...o });
  const page = (rows, title = "T") => c.chartPage({ title, what: "x", at: 0, rows, now: min, running: false }, "n");
  const evil = page([row({ title: '</svg><script>alert(1)</script>"', turns: [{ from: 0, to: 5 }], model: "<b>" })], "</title><img src=x onerror=1>");
  check("text from an agent stays text", !/<script>alert|<img|<b>/.test(evil));
  const odd = [page([]), page([row({ turns: [] })]), page([row({ turns: [{ from: 5, to: 5 }], marks: [5] })]), page([row({ kind: "lead", turns: [{ from: 0 }], end: "open" }), row({ born: 900, turns: [{ from: 1000 }], marks: Array.from({ length: 5000 }, (_, i) => 1000 + i), end: "open" })])];
  check("empty, instant and running swarms draw without bad numbers", odd.every((h) => !/NaN|Infinity|undefined/.test(h)));

  // Through the real swarm code: a stand-in for Claude Code that uses two tools.
  const { createSwarms } = await load("swarm");
  const stateDir = path.join(tmp, "chart-state"), plain = path.join(tmp, "chart-proj"), fake = path.join(tmp, "fake-chart");
  for (const d of [stateDir, plain]) mkdirSync(d);
  writeFileSync(fake, `#!/bin/sh\ncat > /dev/null\necho '{"type":"system","subtype":"init","session_id":"s1","model":"claude-sonnet-5-6"}'\necho '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Read","input":{}},{"type":"tool_use","name":"Read","input":{}}]}}'\nsleep 1\necho '{"type":"result","subtype":"success","result":"ok","usage":{"input_tokens":1000,"output_tokens":200}}'\n`, { mode: 0o755 });
  const opened = [], keys = [];
  const host = {
    stateDir, home: path.join(tmp, "nohome"), guardScript: "/none", cwd: () => plain, claude: () => fake, cursor: () => null, cursorPlugin: () => null, cursorTool: () => ({ name: "", input: {} }),
    mcpServer: (_t, key) => (keys.includes(key) || keys.push(key), {}), leadBusy: () => false, wake: () => {}, publish: () => {}, notify: () => {}, capture: async () => null, openTab: (_t, url) => opened.push(url), closeTabs: () => {},
  };
  const until = async (f) => { for (let i = 0; i < 80 && !f(); i++) await new Promise((r) => setTimeout(r, 100)); return !!f(); };
  const sw = createSwarms(host), lead = sw.leadKey("t", "c");
  await sw.tool(lead, "swarm_research", { title: "Part one", task: "look" });
  const id = sw.views()[0].id;
  const msg = (n) => ({ type: "assistant", message: { id: "m1", model: "claude-opus-5-6", usage: { input_tokens: n }, content: n > 300 ? [{ type: "tool_use", name: "x", input: {} }] : [] } });
  sw.leadEvent("c", msg(300)); sw.leadEvent("c", msg(500)); sw.leadEvent("c", { ...msg(9000), parent_tool_use_id: "sub" }); sw.leadEvent("other", msg(9000)); sw.leadEvent("c", { type: "result" });
  await until(() => keys.length === 1);
  const live = await sw.chart(id);
  const at1 = decodeURIComponent(opened[0]?.split("?f=")[1] || ""), read = () => (existsSync(at1) ? readFileSync(at1, "utf8") : "");
  check("it opens while the swarm runs", live.ok && /so far/.test(read()) && read().includes("Opus 5.6"), JSON.stringify(live));
  check("the chart is private to the user", (await import("node:fs")).statSync(at1).mode % 512 === 0o600);
  await sw.tool(keys[0], "report", { findings: "found it" });
  await until(() => sw.views()[0].workers[0].state === "ready");
  sw.leadIdle("c");
  check("it is redrawn by itself to the end", await until(() => sw.views()[0].status === "done" && !/so far/.test(read())), read().slice(0, 200));
  check("leader and worker counts are right, without the leader's own subagents", read().includes(">500 tokens<") && read().includes(">1k tokens<") && (read().match(/>2 steps</g) || []).length === 2 && read().includes("Sonnet 5.6"), read().match(/>[^<]*(tokens|steps?)</g)?.join());
  check("none of it is sent to the window", !JSON.stringify(sw.views()).includes("marks"));
  // Another swarm at work must not keep redrawing this one: an open chart would reload every few seconds.
  const stat = (await import("node:fs")).statSync;
  await sw.tool(sw.leadKey("t", "c9"), "swarm_research", { title: "Other", task: "look" });
  const poke = async (ms) => { for (let t = 0; t < ms; t += 250) { sw.leadEvent("c9", msg(1)); await new Promise((r) => setTimeout(r, 250)); } };
  await poke(5000);
  const drawnAt = stat(at1).mtimeMs;
  await poke(5000);
  check("a finished chart is left alone while another swarm works", stat(at1).mtimeMs === drawnAt && sw.busy("c9"));
  await sw.close(id);
  check("clearing the swarm keeps the chart", existsSync(at1) && !(await sw.chart(id)).ok);
  sw.shutdown();
}

console.log("a research panel");
{
  const { createSwarms } = await load("swarm");
  const panel = await load("swarm-panel");
  // What a Cursor panel worker can touch, through the real sandbox.
  const base = path.join(tmp, "panel-box");
  const at = (...p) => path.join(base, ...p);
  for (const d of ["home/Library/Keychains", "home/bin", "state", "proj", "cwd", "config"]) mkdirSync(at(d), { recursive: true });
  for (const f of ["home/notes.txt", "home/bin/tool", "home/Library/Keychains/k", "state/vault", "proj/code.txt"]) writeFileSync(at(f), "x");
  const profile = guard.panelProfile({ stateDir: at("state"), home: at("home"), root: at("proj"), cwd: at("cwd"), config: at("config"), cli: [at("home/bin")] });
  const can = (...cmd) => {
    try { execFileSync(...guard.boxed(profile, cmd[0], cmd.slice(1)), { stdio: "ignore" }); return true; } catch { return false; }
  };
  check("a panel worker cannot read the home folder", !can("/bin/cat", at("home/notes.txt")));
  check("nor the project", !can("/bin/cat", at("proj/code.txt")));
  check("nor Relay's folder", !can("/bin/cat", at("state/vault")));
  check("it cannot write to the home folder, the project or its own folder", !can("/usr/bin/touch", at("home/a")) && !can("/usr/bin/touch", at("proj/a")) && !can("/usr/bin/touch", at("cwd/a")));
  check("it can read its CLI and the keychain", can("/bin/cat", at("home/bin/tool")) && can("/bin/cat", at("home/Library/Keychains/k")));
  check("it can write its own settings folder and read the system", can("/usr/bin/touch", at("config/a")) && can("/bin/cat", "/etc/hosts"));

  // The installed app keeps its folder inside the home folder, so what a worker may use sits inside what it may not.
  for (const d of ["home/.relay/swarm/panels/p/cwd", "home/.relay/swarm/panels/p/config"]) mkdirSync(at(d), { recursive: true });
  for (const f of ["home/.relay/vault", "home/.relay/swarm/panels/p/cwd/seen"]) writeFileSync(at(f), "x");
  const inner = guard.panelProfile({ stateDir: at("home/.relay"), home: at("home"), root: at("home"), cwd: at("home/.relay/swarm/panels/p/cwd"), config: at("home/.relay/swarm/panels/p/config"), cli: [at("home/bin")] });
  const canIn = (...cmd) => {
    try { execFileSync(...guard.boxed(inner, cmd[0], cmd.slice(1)), { stdio: "ignore", cwd: at("home/.relay/swarm/panels/p/cwd") }); return true; } catch { return false; }
  };
  check("with Relay's folder inside the home folder it still runs in its own folder", canIn("/bin/cat", "seen") && canIn("/usr/bin/touch", at("home/.relay/swarm/panels/p/config/a")));
  check("and still cannot read the vault, the home folder or write where it runs", !canIn("/bin/cat", at("home/.relay/vault")) && !canIn("/bin/cat", at("home/notes.txt")) && !canIn("/usr/bin/touch", "made"));

  const env = panel.panelEnv("cursor", { PATH: "/bin", HOME: "/h", GITHUB_TOKEN: "t", AWS_SECRET_ACCESS_KEY: "k", ANTHROPIC_API_KEY: "a", CURSOR_API_KEY: "c" }, { CURSOR_CONFIG_DIR: "/c" });
  check("a worker's environment carries no secrets of the user's", env.PATH === "/bin" && env.CURSOR_API_KEY === "c" && env.CURSOR_CONFIG_DIR === "/c" && !env.GITHUB_TOKEN && !env.AWS_SECRET_ACCESS_KEY && !env.ANTHROPIC_API_KEY, JSON.stringify(env));
  const voices = [{ letter: "A", name: "Alpha", first: "alpha-first", check: "alpha-check" }, { letter: "B", name: "Beta", first: "beta-first" }];
  const cp = panel.checkPrompt(voices[0], [voices[1]]);
  check("a check shows the other reports without names, and not its own", cp.includes("beta-first") && cp.includes("Report A") && !cp.includes("alpha-first") && !/Alpha|Beta/.test(cp), cp);
  const page = panel.panelPage({ question: "Q?", at: 0, voices, out: ["Gamma"], summary: "the summary", by: "Beta" });
  check("the page names every author and keeps each round", /# Report A, Alpha: written alone/.test(page) && /# Report A, Alpha: after reading the others/.test(page) && /# Report B, Beta: written alone/.test(page) && page.includes("alpha-check") && page.includes("the summary") && /Did not finish: Gamma/.test(page) && /written by Beta, picked at random/.test(page), page);

  // The rounds, with a stand-in for the model: it says which round it was asked for, and logs what it was sent.
  const stateDir = path.join(tmp, "panel-state"), proj = path.join(tmp, "panel-proj"), log = path.join(tmp, "panel-log");
  for (const d of [stateDir, proj, log]) mkdirSync(d);
  writeFileSync(path.join(proj, "CLAUDE.md"), "project rules");
  const fake = path.join(tmp, "fake-panel-model");
  writeFileSync(fake, `#!${process.execPath}
const fs = require("fs");
const a = process.argv.slice(2);
const model = a[a.indexOf("--model") + 1];
let text = "";
process.stdin.on("data", (c) => (text += c)).on("end", () => {
  const round = text.includes("<question>") ? "summary" : text.includes("<report letter=") ? "check" : "first";
  fs.appendFileSync(${JSON.stringify(log)} + "/calls.jsonl", JSON.stringify({ model, round, text, cwd: process.cwd(), args: a, env: Object.keys(process.env) }) + "\\n");
  const out = (o) => console.log(JSON.stringify(o));
  out({ type: "system", subtype: "init", session_id: "s-" + model });
  setTimeout(() => {
    if (model === "bad" || (model === "slow" && round === "first")) return model === "bad" ? out({ type: "result", subtype: "error", is_error: true, result: "no such model" }) : setTimeout(() => {}, 60000);
    out({ type: "assistant", message: { content: [{ type: "text", text: "I will look into it." }] } });
    out({ type: "assistant", message: { content: [{ type: "text", text: round + "-from-" + model + " with enough words to be the longer part of the turn" }] } });
    out({ type: "result", subtype: "success", result: "I will look into it." + round + "-from-" + model + " with enough words to be the longer part of the turn" });
  }, 250);
});
`, { mode: 0o755 });
  const wakes = [], tabs = [];
  const host = {
    stateDir, home: path.join(tmp, "panel-box", "home"), guardScript: "/none", cwd: () => proj, claude: () => fake, cursor: () => null, mcpServer: () => null, cursorPlugin: () => null, cursorTool: () => ({ name: "", input: {} }),
    leadBusy: () => false, wake: (...x) => wakes.push(x), publish: () => {}, notify: () => {}, capture: async () => null, openTab: (_t, url) => tabs.push(url), closeTabs: () => {},
  };
  const until = async (f) => { for (let i = 0; i < 150 && !f(); i++) await new Promise((r) => setTimeout(r, 100)); return !!f(); };
  const calls = () => (existsSync(path.join(log, "calls.jsonl")) ? readFileSync(path.join(log, "calls.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
  const models = (...ids) => ids.map((m) => ({ provider: "claude", model: m, label: `Label-${m}` }));
  const sw = createSwarms(host);
  const of = (conv) => sw.views().find((v) => v.conv === conv);

  check("it needs two models and a question", !(await sw.panel("t", "c0", "Q?", models("m1"))).ok && !(await sw.panel("t", "c0", "  ", models("m1", "m2"))).ok && !sw.busy("c0"));
  const question = "Which is better, A or B?\nSay why.";
  check("a panel starts", (await sw.panel("t", "c1", question, models("m1", "m2", "bad"))).ok && of("c1").kind === "research" && of("c1").panel.stage === "first");
  const refused = await sw.tool(sw.leadKey("t", "c1"), "swarm_research", { title: "x", task: "y" });
  check("the conversation's agent cannot add to it or steer it", refused.error && /research panel/.test(refused.text) && of("c1").workers.length === 3, refused.text);
  check("another cannot start in the same conversation", !(await sw.panel("t", "c1", "Q2", models("m1", "m2"))).ok);
  check("it runs to the end by itself", await until(() => of("c1").status === "done"), JSON.stringify(of("c1")?.panel));
  const v = of("c1"), all = calls();
  const first = all.filter((c) => c.round === "first"), second = all.filter((c) => c.round === "check"), sum = all.filter((c) => c.round === "summary");
  check("every model got the question word for word", first.length === 3 && first.every((c) => c.text === question), JSON.stringify(first.map((c) => c.text)));
  check("they run in an empty folder, not the project", first.every((c) => c.cwd !== proj && !existsSync(path.join(c.cwd, "CLAUDE.md"))), first[0]?.cwd);
  check("they get the web and no other tool, and no secrets", first.every((c) => c.args[c.args.indexOf("--tools") + 1] === "WebFetch,WebSearch" && c.args.includes("--strict-mcp-config") && c.args.includes("--safe-mode") && !c.args.includes("--mcp-config")));
  check("the model that failed is left out and the rest go on", second.length === 2 && !second.some((c) => c.model === "bad"));
  check("each checks the other's report, not its own, in its own session", second.every((c) => c.text.includes(`first-from-${c.model === "m1" ? "m2" : "m1"}`) && !c.text.includes(`first-from-${c.model}`) && c.args[c.args.indexOf("--resume") + 1] === `s-${c.model}`));
  check("no report carries its author's name", [...second, ...sum].every((c) => !/Label-/.test(c.text)));
  check("one summary, from a new session of one of them, with every round in it", sum.length === 1 && ["m1", "m2"].includes(sum[0].model) && !sum[0].args.includes("--resume") && ["first-from-m1", "first-from-m2", "check-from-m1", "check-from-m2", question].every((t) => sum[0].text.includes(t)) && sum[0].args[sum[0].args.indexOf("--tools") + 1] === "");
  const doc = v.panel.file && existsSync(v.panel.file) ? readFileSync(v.panel.file, "utf8") : "";
  check("the page has the summary as written and every report", v.panel.summarized && v.panel.by === `Label-${sum[0]?.model}` && doc.includes(`summary-from-${sum[0]?.model}`) && doc.includes("check-from-m1") && doc.includes("first-from-m2") && /Did not finish: Label-bad/.test(doc) && !doc.includes("I will look into it"), doc);
  check("the page opens and the conversation's agent is never woken", tabs.length === 1 && decodeURIComponent(tabs[0]).endsWith(v.panel.file) && wakes.length === 0, JSON.stringify(tabs));
  const heard = sw.contextFor("c1", "what do you make of it?");
  check("the agent hears the outcome once, when the user next writes", heard.includes(v.panel.file) && heard.includes(`summary-from-${sum[0]?.model}`) && sw.contextFor("c1", "and?") === "");
  await sw.close(v.id);
  check("clearing it keeps the page and removes the workers' folders", existsSync(v.panel.file) && !existsSync(first[0].cwd) && sw.views().length === 0);

  check("with one model left there is nothing to check against", (await sw.panel("t", "c2", "Q?", models("m1", "bad"))).ok && (await until(() => of("c2").status === "done")) && !of("c2").panel.summarized && /Only one model/.test(of("c2").panel.error) && existsSync(of("c2").panel.file) && calls().filter((c) => c.round !== "first").length === 3, JSON.stringify(of("c2")?.panel));
  check("with none there is no page", (await sw.panel("t", "c3", "Q?", models("bad", "bad"))).ok && (await until(() => of("c3").status === "done")) && !of("c3").panel.file && /No model finished/.test(of("c3").panel.error));
  // One model hangs; the user stops it and the rest carry on without it.
  await sw.panel("t", "c4", "Q?", models("m1", "m2", "slow"));
  await until(() => of("c4").workers.filter((w) => w.state === "ready").length === 2);
  check("a slow model holds the round", of("c4").panel.stage === "first");
  sw.stop(of("c4").id, of("c4").workers.find((w) => w.model === "slow").id);
  check("stopping it lets the others finish", (await until(() => of("c4").status === "done")) && of("c4").panel.summarized && /Did not finish: Label-slow/.test(readFileSync(of("c4").panel.file, "utf8")));
  // Stop all, then a restart in the middle of a round.
  const before = tabs.length;
  await sw.panel("t", "c5", "Q?", models("m1", "slow"));
  await until(() => of("c5").workers.some((w) => w.state === "ready"));
  sw.stop(of("c5").id);
  check("stop all ends it with what is there and opens nothing", of("c5").status === "done" && /You stopped it/.test(of("c5").panel.error) && existsSync(of("c5").panel.file) && tabs.length === before);
  await sw.panel("t", "c6", "Q?", models("m1", "slow"));
  await until(() => of("c6").workers.some((w) => w.state === "ready"));
  sw.shutdown();
  const again = createSwarms(host);
  const c6 = () => again.views().find((x) => x.conv === "c6");
  await new Promise((r) => setTimeout(r, 1500));
  check("a restart pauses what was running and waits", c6().status === "active" && c6().panel.stage === "first" && c6().workers.find((w) => w.model === "slow").state === "paused");
  again.stop(c6().id, c6().workers.find((w) => w.model === "slow").id);
  check("and ends once the paused one is dropped", (await until(() => c6().status === "done")) && /Only one model/.test(c6().panel.error));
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
