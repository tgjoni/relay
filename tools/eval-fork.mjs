// Evals for the fork primitive Relay builds on: `claude --resume <parent> --resume-session-at <uuid> --fork-session`.
// The flag is not in `claude --help`, so this is the canary that tells you a Claude Code update changed it.
// Each case builds a small conversation with code words in a throwaway folder, forks it, and grades what the fork
// knows with exact checks. It also reports how much of the fork's first turn came from the prompt cache.
//
// Usage: node tools/eval-fork.mjs [--runs 3] [--model haiku] [--case simple,tool,...] [--keep]
// Needs a signed in `claude` on PATH. Exits 0 when every case passed in every run, 1 otherwise, 2 when it cannot run.
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, realpathSync, existsSync, statSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import path from "node:path";

const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : dflt;
};
const RUNS = Number(arg("runs", "3"));
const MODEL = arg("model", "haiku");
const ONLY = arg("case", "") ? arg("case", "").split(",") : null;
const KEEP = process.argv.includes("--keep");

try {
  execFileSync("claude", ["--version"], { stdio: "ignore" });
} catch {
  console.log("eval-fork skipped: claude is not on PATH");
  process.exit(2);
}

// Claude Code files a folder's sessions under its real path with every non-alphanumeric turned into a dash.
const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "relay-eval-fork-")));
const projDir = path.join(homedir(), ".claude", "projects", dir.replace(/[^a-zA-Z0-9]/g, "-"));
writeFileSync(path.join(dir, "facts.txt"), "The meeting room number is 7319.\n");

// One turn: spawn claude in stream-json, send a message, collect events until the result.
function turn(text, extra = []) {
  return new Promise((resolve, reject) => {
    const args = ["-p", "--model", MODEL, "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--permission-mode", "bypassPermissions", ...extra];
    const child = spawn("claude", args, { cwd: dir, stdio: ["pipe", "pipe", "pipe"] });
    const events = [];
    let buf = "";
    let err = "";
    child.stdout.on("data", (c) => {
      buf += c;
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        try {
          const ev = JSON.parse(line);
          events.push(ev);
          if (ev.type === "result") child.stdin.end();
        } catch {}
      }
    });
    child.stderr.on("data", (c) => (err += c));
    child.on("error", reject);
    child.on("exit", (code) => {
      const result = events.find((e) => e.type === "result");
      if (!result) return reject(new Error(`no result (exit ${code}): ${err.trim().slice(-400)}`));
      const init = events.find((e) => e.type === "system" && e.subtype === "init");
      const firstUsage = events.find((e) => e.type === "assistant" && e.message?.usage)?.message.usage || {};
      resolve({ session: init?.session_id, text: String(result.result || ""), subtype: result.subtype, events, usage: firstUsage });
    });
    child.stdin.write(JSON.stringify({ type: "user", message: { role: "user", content: text } }) + "\n");
  });
}
// The uuid Relay offers as the fork point for each finished turn: the last assistant line with text and no tool call.
function turnEnds(session) {
  const file = path.join(projDir, `${session}.jsonl`);
  const ends = [];
  let last = null;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (e.isSidechain) continue;
    const blocks = Array.isArray(e.message?.content) ? e.message.content : [];
    if (e.type === "user" && !blocks.some((b) => b.type === "tool_result") && !e.isMeta) {
      if (last) ends.push(last);
      last = null;
    }
    if (e.type === "assistant" && blocks.some((b) => b.type === "text") && !blocks.some((b) => b.type === "tool_use")) last = e.uuid;
  }
  if (last) ends.push(last);
  return ends;
}
const fork = (parent, at, text) => turn(text, ["--resume", parent, "--resume-session-at", at, "--fork-session"]);
const resume = (session, text) => turn(text, ["--resume", session]);
const fileHash = (session) => {
  const f = path.join(projDir, `${session}.jsonl`);
  return existsSync(f) ? `${statSync(f).size}` : "missing";
};
const resumeCaches = [];
const LIST = "List every code word I asked you to remember in this conversation, in order, separated by commas. Write nothing else.";
const words = (t) => t.toUpperCase().match(/\b(APPLE|BANANA|CHERRY|DAMSON)\b/g) || [];
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

// Each case returns { checks: [[name, ok, detail]], cache?: number }.
const CASES = {
  // Fork after the first reply: knows only what came before the cut.
  async simple() {
    const p1 = await turn("Remember the code word APPLE. Reply only OK.");
    await resume(p1.session, "Remember the code word BANANA too. Reply only OK.");
    const [a1] = turnEnds(p1.session);
    const before = fileHash(p1.session);
    const f = await fork(p1.session, a1, LIST);
    const untouched = fileHash(p1.session) === before;
    // A plain resume of the parent: what continuing the thread instead would have read from the cache.
    resumeCaches.push((await resume(p1.session, "Reply only OK.")).usage.cache_read_input_tokens || 0);
    return {
      cache: f.usage.cache_read_input_tokens || 0,
      checks: [
        ["fork knows APPLE and not BANANA", same(words(f.text), ["APPLE"]), f.text],
        ["fork has a new session id", !!f.session && f.session !== p1.session, f.session],
        ["parent transcript untouched", untouched, ""],
      ],
    };
  },
  // Fork at the end of a turn that used a tool: the tool result comes along.
  async tool() {
    const p1 = await turn("Use the Read tool to read facts.txt, then say only: read it.");
    await resume(p1.session, "Remember the code word CHERRY. Reply only OK.");
    const [a1] = turnEnds(p1.session);
    const f = await fork(p1.session, a1, "What is the meeting room number in facts.txt, and have I told you any code word? Answer as: <number>, <word or NONE>. Do not use any tools.");
    const toolUsed = f.events.some((e) => e.type === "assistant" && (e.message?.content || []).some((b) => b.type === "tool_use"));
    return {
      cache: f.usage.cache_read_input_tokens || 0,
      checks: [
        ["fork remembers the tool result", /7319/.test(f.text), f.text],
        ["fork does not know CHERRY", !/CHERRY/i.test(f.text), f.text],
        ["fork answered without re-reading", !toolUsed, ""],
      ],
    };
  },
  // Fork of a fork: the second fork cuts inside the first fork's own part.
  async nested() {
    const p1 = await turn("Remember the code word APPLE. Reply only OK.");
    await resume(p1.session, "Remember the code word BANANA too. Reply only OK.");
    const [a1] = turnEnds(p1.session);
    const f1 = await fork(p1.session, a1, "Remember the code word CHERRY too. Reply only OK.");
    await resume(f1.session, "Remember the code word DAMSON too. Reply only OK.");
    const ends = turnEnds(f1.session);
    // Turn ends in the first fork: APPLE (inherited), CHERRY, DAMSON. Cut after CHERRY.
    const f2 = await fork(f1.session, ends[1], LIST);
    const f1Check = await resume(f1.session, LIST);
    return {
      cache: f2.usage.cache_read_input_tokens || 0,
      checks: [
        ["first fork keeps inherited uuid", ends[0] === a1, `${ends[0]} vs ${a1}`],
        ["second fork knows APPLE, CHERRY", same(words(f2.text), ["APPLE", "CHERRY"]), f2.text],
        ["first fork knows APPLE, CHERRY, DAMSON", same(words(f1Check.text), ["APPLE", "CHERRY", "DAMSON"]), f1Check.text],
      ],
    };
  },
  // Fork while the parent is in the middle of a turn, which is when you usually want to branch off.
  async busy() {
    const p1 = await turn("Remember the code word APPLE. Reply only OK.");
    const [a1] = turnEnds(p1.session);
    const parent = resume(p1.session, "Run this bash command: sleep 12. Then remember the code word BANANA and reply only OK.");
    await new Promise((r) => setTimeout(r, 5000));
    const f = await fork(p1.session, a1, LIST);
    const pr = await parent;
    const after = await resume(p1.session, LIST);
    return {
      cache: f.usage.cache_read_input_tokens || 0,
      checks: [
        ["fork knows only APPLE", same(words(f.text), ["APPLE"]), f.text],
        ["parent turn finished", pr.subtype === "success", pr.subtype],
        ["parent knows APPLE, BANANA", same(words(after.text), ["APPLE", "BANANA"]), after.text],
      ],
    };
  },
  // Fork onto a different Claude model than the parent used: the session carries over, the model does not have to.
  async model() {
    const p1 = await turn("Remember the code word APPLE. Reply only OK.");
    await resume(p1.session, "Remember the code word BANANA too. Reply only OK.");
    const [a1] = turnEnds(p1.session);
    const other = MODEL === "sonnet" ? "haiku" : "sonnet";
    const f = await turn(LIST, ["--model", other, "--resume", p1.session, "--resume-session-at", a1, "--fork-session"]);
    const used = f.events.find((e) => e.type === "assistant" && e.message?.model)?.message.model || "";
    return {
      checks: [
        ["fork on the other model knows only APPLE", same(words(f.text), ["APPLE"]), f.text],
        [`fork ran on ${other}`, used.includes(other), used],
      ],
    };
  },
  // Fork across a compaction: from a reply before /compact and from one after it.
  async compact() {
    const p1 = await turn("Remember the code word APPLE. Reply only OK.");
    await resume(p1.session, "Remember the code word BANANA too. Reply only OK.");
    const c = await resume(p1.session, "/compact");
    await resume(p1.session, "Remember the code word CHERRY too. Reply only OK.");
    const ends = turnEnds(p1.session);
    const early = await fork(p1.session, ends[0], LIST);
    const late = await fork(p1.session, ends[ends.length - 1], LIST);
    return {
      checks: [
        ["compaction ran", c.subtype === "success" && readFileSync(path.join(projDir, `${p1.session}.jsonl`), "utf8").includes("compact_boundary"), c.subtype],
        ["fork before the compaction knows only APPLE", same(words(early.text), ["APPLE"]), early.text],
        ["fork after the compaction knows APPLE, BANANA, CHERRY", same(words(late.text), ["APPLE", "BANANA", "CHERRY"]), late.text],
      ],
    };
  },
};

const names = Object.keys(CASES).filter((n) => !ONLY || ONLY.includes(n));
console.log(`eval-fork: ${names.length} cases x ${RUNS} runs, model ${MODEL}, ${execFileSync("claude", ["--version"]).toString().trim()}`);
const tally = {};
const caches = {};
let failed = 0;
for (let run = 1; run <= RUNS; run++) {
  for (const name of names) {
    const t0 = Date.now();
    let res;
    try {
      res = await CASES[name]();
    } catch (e) {
      res = { checks: [["ran without error", false, String(e.message || e)]] };
    }
    for (const [check, ok, detail] of res.checks) {
      const k = `${name}: ${check}`;
      tally[k] ||= { pass: 0, total: 0 };
      tally[k].total++;
      if (ok) tally[k].pass++;
      else {
        failed++;
        console.log(`  FAIL run ${run} ${k}${detail ? `  (${String(detail).replace(/\s+/g, " ").slice(0, 160)})` : ""}`);
      }
    }
    if (res.cache != null) (caches[name] ||= []).push(res.cache);
    console.log(`  run ${run} ${name} ${res.checks.every((c) => c[1]) ? "ok" : "FAILED"} in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  }
}
console.log("\nresults");
for (const [k, v] of Object.entries(tally)) console.log(`  ${v.pass === v.total ? "pass" : "FAIL"}  ${v.pass}/${v.total}  ${k}`);
// Compared with a plain resume of the parent: if they match, forking costs no more than continuing the thread.
console.log("\nprompt cache on the first turn, cache_read_input_tokens");
if (resumeCaches.length) console.log(`  plain resume of the parent: ${resumeCaches.join(", ")}`);
for (const [k, v] of Object.entries(caches)) console.log(`  fork, ${k}: ${v.join(", ")}`);
if (!KEEP) {
  rmSync(dir, { recursive: true, force: true });
  rmSync(projDir, { recursive: true, force: true });
} else console.log(`\nkept ${dir} and ${projDir}`);
process.exit(failed ? 1 : 0);
