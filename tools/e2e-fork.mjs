// End to end test for forking a conversation, driven through the real UI of a dev instance over the DevTools protocol.
// It starts Relay from this checkout with throwaway state, a throwaway project and its own browser profile, talks to
// Claude Code with a cheap model, clicks the actual Fork buttons, and checks what each conversation knows.
//
// Usage: npm run build && node tools/e2e-fork.mjs [--model haiku] [--keep] [--shots <dir>]
// --shots saves a screenshot of the window at each step into that folder.
// Needs a signed in `claude` on PATH. Exits 0 when every check passed, 1 when one failed, 2 when it cannot run.
// It never touches ~/.relay or the installed app; it only stops the Electron process it started.
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, realpathSync, existsSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import path from "node:path";
import net from "node:net";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : dflt;
};
const MODEL = arg("model", "haiku");
// The Cursor parts run when the Cursor CLI is installed (and signed in); --no-cursor skips them.
const CURSOR_MODEL = arg("cursor-model", "composer-2.5");
const CURSOR = !process.argv.includes("--no-cursor") && ["cursor-agent", "agent"].some((n) => existsSync(path.join(homedir(), ".local", "bin", n)));
const KEEP = process.argv.includes("--keep");
const SHOTS = arg("shots", "");
// A free port, so the test never drives some other app that happens to listen on a fixed one.
const PORT = await new Promise((resolve) => {
  const srv = net.createServer();
  srv.listen(0, "127.0.0.1", () => {
    const p = srv.address().port;
    srv.close(() => resolve(p));
  });
});
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  execFileSync("claude", ["--version"], { stdio: "ignore" });
} catch {
  console.log("e2e-fork skipped: claude is not on PATH");
  process.exit(2);
}
if (!existsSync(path.join(repo, "dist", "main.js"))) {
  console.log("e2e-fork: run npm run build first");
  process.exit(2);
}

// The project folder is realpath'd: Claude Code files sessions under the real path (/private/var/...), Relay looks
// them up under the project's cwd, and the two must agree.
const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), "relay-e2e-fork-")));
const proj = path.join(tmp, "project");
const stateDir = path.join(tmp, "state");
mkdirSync(proj);
mkdirSync(stateDir);
writeFileSync(path.join(proj, "README.md"), "A scratch project for the Relay fork test. The launch codename is HERON.\n");
const TASK = "e2efork";
writeFileSync(path.join(stateDir, "state.json"), JSON.stringify({ tasks: [{ id: TASK, name: "Fork test", cwd: proj, url: "about:blank", createdAt: Date.now() }], activeTaskId: TASK }));
const claudeProj = path.join(homedir(), ".claude", "projects", proj.replace(/[^a-zA-Z0-9]/g, "-"));
const readState = () => JSON.parse(readFileSync(path.join(stateDir, "state.json"), "utf8")).tasks[0];

const electron = path.join(repo, "node_modules", ".bin", "electron");
const child = spawn(electron, [".", `--remote-debugging-port=${PORT}`], {
  cwd: repo,
  env: { ...process.env, RELAY_STATE_DIR: stateDir, RELAY_USER_DATA: path.join(tmp, "profile") },
  stdio: ["ignore", "pipe", "pipe"],
});
let log = "";
child.stdout.on("data", (d) => (log += d));
child.stderr.on("data", (d) => (log += d));

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok: !!ok });
  console.log(`  ${ok ? "pass" : "FAIL"}  ${name}${!ok && detail ? `  (${String(detail).replace(/\s+/g, " ").slice(0, 200)})` : ""}`);
}
let finished = false;
async function finish(code, why) {
  if (finished) return;
  finished = true;
  if (why) console.log(`e2e-fork aborted: ${why}`);
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  if ((failed || why) && log.trim()) console.log("--- app output (last 30 lines) ---\n" + log.trim().split("\n").slice(-30).join("\n"));
  child.removeAllListeners("exit");
  if (child.exitCode === null) {
    const exited = new Promise((r) => child.once("exit", r));
    child.kill();
    await Promise.race([exited, sleep(5000)]);
  }
  if (!KEEP) {
    for (let i = 0; i < 10; i++) {
      try {
        rmSync(tmp, { recursive: true, force: true });
        break;
      } catch {
        await sleep(300);
      }
    }
    rmSync(claudeProj, { recursive: true, force: true });
  } else console.log(`kept ${tmp} and ${claudeProj}`);
  process.exit(code ?? (failed ? 1 : 0));
}
setTimeout(() => finish(1, "timed out after 10 minutes"), 600_000).unref();
child.on("exit", (code) => finish(1, `app exited early with code ${code}`));

// ---- DevTools protocol ----
async function shellTarget() {
  for (let i = 0; i < 120; i++) {
    try {
      const t = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find((x) => x.type === "page" && x.url.endsWith("/index.html"));
      if (t) return t;
    } catch {}
    await sleep(500);
  }
  return null;
}
let ws;
let seq = 0;
const waiting = new Map();
async function connect() {
  const t = await shellTarget();
  if (!t) await finish(1, "the shell window never appeared");
  ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r, j) => (ws.addEventListener("open", r), ws.addEventListener("error", j)));
  ws.addEventListener("message", (m) => {
    const d = JSON.parse(m.data);
    if (d.id && waiting.has(d.id)) waiting.get(d.id)(d), waiting.delete(d.id);
  });
}
// A reload destroys the page that would answer, so it is scheduled rather than awaited, then the new page is awaited.
async function reload() {
  await js(`setTimeout(() => location.reload(), 50)`);
  await sleep(2000);
  await connect();
  await js(`await waitFor(() => window.relay && host(), 30000)`);
}
async function js(expression) {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression: `(async () => { ${HELPERS}; ${expression} })()`, awaitPromise: true, returnByValue: true } }));
  // Nothing in the test waits longer than a model turn; a call that never answers fails the run instead of hanging it.
  const d = await new Promise((r, j) => {
    const t = setTimeout(() => (waiting.delete(id), j(new Error(`no answer from the page in 5 minutes: ${expression.slice(0, 120)}`))), 300_000);
    waiting.set(id, (v) => (clearTimeout(t), r(v)));
  });
  if (d.result?.exceptionDetails) throw new Error(d.result.exceptionDetails.exception?.description || d.result.exceptionDetails.text);
  return d.result?.result?.value;
}

async function shot(name) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  const id = ++seq;
  ws.send(JSON.stringify({ id, method: "Page.captureScreenshot", params: { format: "png" } }));
  const d = await new Promise((r) => waiting.set(id, r));
  if (d.result?.data) writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(d.result.data, "base64"));
}

// Runs in the shell page. The visible agent tab, its transcript, and a way to type into it like a person would.
const HELPERS = `
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const host = () => [...document.querySelectorAll(".agent-host")].find((h) => h.offsetParent);
  const tr = () => host()?.querySelector(".transcript");
  const results = () => tr() ? tr().querySelectorAll(".result").length : 0;
  const waitFor = async (fn, ms = 180000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = await fn(); if (v) return v; await sleep(250); } return null; };
  const say = async (text) => {
    const n = results();
    const ta = host().querySelector("textarea");
    ta.focus();
    ta.value = text;
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    const ok = await waitFor(() => results() > n && !host().querySelector(".thinking"));
    const msgs = tr().querySelectorAll(".msg.assistant");
    return ok ? (msgs[msgs.length - 1]?.textContent || "") : "TIMEOUT " + (tr().querySelector(".error")?.textContent || "");
  };
  const cmd = async (text) => {
    const ta = host().querySelector("textarea");
    ta.value = text;
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await sleep(300);
  };
  const activeTitle = () => { const l = host()?.closest(".pane"); return l?.querySelector(".tab.on .tl")?.textContent || ""; };
`;
const LIST = "List every code word I asked you to remember in this conversation, in order, separated by commas. Write nothing else.";
const words = (t) => String(t).toUpperCase().match(/\b(APPLE|BANANA|CHERRY)\b/g) || [];
const is = (t, want) => JSON.stringify(words(t)) === JSON.stringify(want);
const UUID = /^[0-9a-f-]{36}$/;

// ---- the test ----
async function main() {
console.log(`e2e-fork: model ${MODEL}, ${execFileSync("claude", ["--version"]).toString().trim()}`);
await connect();
await js(`await waitFor(() => window.relay && host(), 30000)`);
await js(`localStorage.setItem("relay.model", ${JSON.stringify(MODEL)})`);
await reload();
if (!(await js(`return !!(await waitFor(() => host(), 30000))`))) await finish(1, "no agent tab in the default layout");
// Only ever talk to the instance this script started: its one project is the throwaway one.
const projects = await js(`return (await relay.tasks.list()).tasks.map((t) => t.id + ":" + t.cwd)`);
if (JSON.stringify(projects) !== JSON.stringify([`${TASK}:${proj}`])) await finish(1, `unexpected projects in the instance: ${JSON.stringify(projects)}`);

console.log("parent conversation");
check("parent answers turn 1", /OK/i.test(await js(`return await say("Remember the code word APPLE. Reply only OK.")`)));
check("parent answers turn 2", /OK/i.test(await js(`return await say("Remember the code word BANANA too. Reply only OK.")`)));
const ats = await js(`return [...tr().querySelectorAll(".result[data-fork-at]")].map((r) => r.dataset.forkAt)`);
check("each live reply has a fork point", ats.length === 2 && ats.every((a) => UUID.test(a)), JSON.stringify(ats));
check("each live reply has a Fork button", (await js(`return tr().querySelectorAll(".result .fork-btn").length`)) === 2);
const parentSession = readState().sessionId;
await js(`tr().querySelector(".result").dispatchEvent(new MouseEvent("mouseover", { bubbles: true }))`);
await shot("1-parent");

console.log("fork from the first reply (live)");
await js(`tr().querySelector(".result .fork-btn").click()`);
const forkView = await js(`return await waitFor(() => { const t = tr(); return t && t.querySelector(".fork-from") && t.querySelector(".fork-cut") ? { users: t.querySelectorAll(".msg.user").length, title: activeTitle(), focused: document.activeElement === host().querySelector("textarea") } : null; }, 15000)`);
check("a new tab opens with the lineage bar and the cut line", !!forkView, "no fork view");
check("it shows only the history up to the fork point", forkView?.users === 1, JSON.stringify(forkView));
check("the tab is named after its parent until it has its own message", /^Fork of /.test(forkView?.title || ""), forkView?.title);
check("the composer is focused", forkView?.focused);
const forks1 = await js(`return await relay.agent.forks("${TASK}")`);
const forkConv = forks1[0]?.conv;
check("main records the fork at the chosen reply", forks1.length === 1 && forks1[0].at === ats[0] && forks1[0].from === TASK, JSON.stringify(forks1));
const pre = await js(`return await relay.agent.history("${TASK}", "${forkConv}")`);
check("history before the first message is the parent cut at the fork point", pre.filter((e) => e.type === "prompt").length === 1 && pre[pre.length - 1]?.type === "fork-cut", JSON.stringify(pre.map((e) => e.type)));
check("nothing started before the first message", !readState().sessions?.[forkConv]);

const forkAnswer = await js(`return await say(${JSON.stringify(LIST)})`);
check("the fork knows APPLE and not BANANA", is(forkAnswer, ["APPLE"]), forkAnswer);
const st = readState();
check("the fork has its own session", UUID.test(st.sessions?.[forkConv] || "") && st.sessions[forkConv] !== parentSession, JSON.stringify(st.sessions));
check("the parent session is unchanged", st.sessionId === parentSession);
await shot("2-fork-answered");
check("the tab takes the name of its own first message", /^List every code/.test(await js(`return activeTitle()`)), await js(`return activeTitle()`));

console.log("back to the parent");
await js(`tr().querySelector(".fork-parent").click()`);
const chip = await js(`return await waitFor(() => !tr().querySelector(".fork-from") && tr().querySelector(".result .fork-kid") ? tr().querySelectorAll(".fork-kid").length : 0, 10000)`);
check("Open parent focuses the parent tab, whose reply lists the fork", chip === 1, String(chip));
await shot("3-parent-with-fork");
const parentAnswer = await js(`return await say(${JSON.stringify(LIST)})`);
check("the parent still knows APPLE and BANANA", is(parentAnswer, ["APPLE", "BANANA"]), parentAnswer);

console.log("refusals");
const fakeUuid = "00000000-0000-4000-8000-000000000000";
check("a made up message id is refused", !(await js(`return (await relay.agent.fork("${TASK}", "${TASK}", "${fakeUuid}", "x")).ok`)));
const promptUuid = readFileSync(path.join(claudeProj, `${parentSession}.jsonl`), "utf8").split("\n").map((l) => { try { return JSON.parse(l); } catch { return null; } }).find((e) => e?.type === "user" && typeof e.message?.content === "string")?.uuid;
check("a user message is refused as a fork point", promptUuid && !(await js(`return (await relay.agent.fork("${TASK}", "${TASK}", "${promptUuid}", "x")).ok`)), promptUuid);

console.log("after a reload (replayed history)");
await reload();
const restored = await js(`return await waitFor(() => tr() && tr().querySelectorAll("[data-fork-at]").length >= 3 ? [...tr().querySelectorAll("[data-fork-at]")].map((r) => r.dataset.forkAt) : null, 30000)`);
check("replayed replies keep their fork points", restored && restored[0] === ats[0] && restored[1] === ats[1], JSON.stringify(restored));
check("the replayed parent lists its fork by its own name", (await js(`return await waitFor(() => { const k = tr().querySelectorAll(".fork-kid"); return k.length === 1 && /^List every/.test(k[0].textContent) ? 1 : 0; }, 10000)`)) === 1);
// The first fork's tab has not been opened since the reload; its chip opens it.
await js(`tr().querySelector(".fork-kid").click()`);
const reopened = await js(`return await waitFor(() => tr() && tr().querySelector(".fork-from") && tr().querySelector(".fork-cut") && tr().querySelectorAll(".msg.user").length === 2 ? activeTitle() : null, 15000)`);
check("the chip opens the replayed fork with its lineage, cut line and own name", /^List every/.test(reopened || ""), reopened);
await js(`tr().querySelector(".fork-parent").click(); await sleep(400)`);
await js(`tr().querySelectorAll("[data-fork-at]")[1].querySelector(".fork-btn").click()`);
const f2 = await js(`return await waitFor(() => tr() && tr().querySelector(".fork-cut") && !tr().querySelector(".fork-kid") ? tr().querySelectorAll(".msg.user").length : 0, 15000)`);
check("forking a replayed reply opens a fork with two inherited prompts", f2 === 2, String(f2));
const f2Answer = await js(`return await say(${JSON.stringify(LIST)})`);
check("that fork knows APPLE and BANANA", is(f2Answer, ["APPLE", "BANANA"]), f2Answer);

console.log("fork with a selected phrase");
await js(`document.querySelector(".fork-parent") && tr().querySelector(".fork-parent").click(); await sleep(400)`);
const pill = await js(`
  const msg = tr().querySelector(".msg.assistant");
  const range = document.createRange();
  range.selectNodeContents(msg);
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  return await waitFor(() => { const p = host().querySelector(".fork-pill"); return p && !p.hidden ? true : null; }, 3000);`);
check("selecting words in a reply offers Fork with this", !!pill);
await shot("4-selection");
await js(`host().querySelector(".fork-pill").click()`);
const quoted = await js(`return await waitFor(() => tr() && tr().querySelector(".fork-from") && host().querySelector("textarea").value, 10000)`);
await shot("5-quoted-fork");
check("the new fork quotes the selection in its composer", /^> /.test(quoted || ""), quoted);
await js(`const ta = host().querySelector("textarea"); ta.value += "Reply only OK."; ta.dispatchEvent(new Event("input", { bubbles: true }))`);
await js(`return await say(host().querySelector("textarea").value)`);
const quotedTitle = await js(`return activeTitle()`);
check("a fork with a quote is named by what you typed, not the quote", /^Reply only OK/.test(quotedTitle), quotedTitle);

console.log("fork after a reply that used a tool");
await js(`tr().querySelector(".fork-parent").click(); await sleep(400)`);
await js(`return await say("Use the Read tool to read README.md, then reply with exactly: done reading.")`);
const toolAt = await js(`const r = [...tr().querySelectorAll(".result[data-fork-at]")]; return r[r.length - 1]?.dataset.forkAt`);
const lastText = readFileSync(path.join(claudeProj, `${parentSession}.jsonl`), "utf8").split("\n").map((l) => { try { return JSON.parse(l); } catch { return null; } })
  .filter((e) => e?.type === "assistant" && !e.isSidechain && e.message.content.some((b) => b.type === "text") && !e.message.content.some((b) => b.type === "tool_use")).pop()?.uuid;
const usedTool = readFileSync(path.join(claudeProj, `${parentSession}.jsonl`), "utf8").includes('"name":"Read"');
check("the reply used a tool and its fork point is its final text", usedTool && toolAt === lastText, `${toolAt} vs ${lastText}`);
await js(`const r = [...tr().querySelectorAll(".result[data-fork-at]")]; r[r.length - 1].querySelector(".fork-btn").click()`);
await js(`await waitFor(() => tr() && tr().querySelector(".fork-from"), 10000)`);
const heron = await js(`return await say("What is the launch codename written in README.md? Answer with the one word only and do not use any tools.")`);
check("the fork knows what the tool read", /HERON/i.test(heron), heron);
const toolUseUuid = readFileSync(path.join(claudeProj, `${parentSession}.jsonl`), "utf8").split("\n").map((l) => { try { return JSON.parse(l); } catch { return null; } })
  .find((e) => e?.type === "assistant" && e.message.content.some((b) => b.type === "tool_use"))?.uuid;
check("a tool call is refused as a fork point", toolUseUuid && !(await js(`return (await relay.agent.fork("${TASK}", "${TASK}", "${toolUseUuid}", "x")).ok`)), toolUseUuid);
// A hand written transcript for a turn that was stopped after text and a tool call: the text is not where the turn
// ended, so forking there would drop the tool call. The next turn's final text is a valid point.
const fake = randomUUID();
const ids = Array.from({ length: 6 }, () => randomUUID());
const line = (o) => JSON.stringify({ sessionId: fake, cwd: proj, timestamp: new Date().toISOString(), ...o });
writeFileSync(path.join(claudeProj, `${fake}.jsonl`), [
  line({ type: "user", uuid: ids[0], parentUuid: null, message: { role: "user", content: "Check the readme." } }),
  line({ type: "assistant", uuid: ids[1], parentUuid: ids[0], message: { role: "assistant", content: [{ type: "text", text: "Let me look." }] } }),
  line({ type: "assistant", uuid: ids[2], parentUuid: ids[1], message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_fake", name: "Read", input: { file_path: "README.md" } }] } }),
  line({ type: "user", uuid: ids[3], parentUuid: ids[2], message: { role: "user", content: "Never mind." } }),
  line({ type: "assistant", uuid: ids[4], parentUuid: ids[3], message: { role: "assistant", content: [{ type: "text", text: "Fine." }] } }),
].join("\n") + "\n");
const adopted = await js(`return await relay.agent.adopt("${TASK}", "synth1", "${fake}")`);
check("text followed by a tool call in the same turn is refused", adopted && !(await js(`return (await relay.agent.fork("${TASK}", "synth1", "${ids[1]}", "x")).ok`)));
check("the final text of the next turn is accepted", (await js(`return (await relay.agent.fork("${TASK}", "synth1", "${ids[4]}", "x")).ok`)) === true);

console.log("forks with other models");
const freshFork = async () => {
  await js(`document.querySelector(".fork-parent") && tr().querySelector(".fork-parent").click(); await sleep(400)`);
  await js(`tr().querySelector("[data-fork-at] .fork-btn").click()`);
  return await js(`return await waitFor(async () => tr() && tr().querySelector(".fork-from") && !tr().querySelector(".msg.user ~ .fork-cut ~ .msg.user") ? (await relay.agent.forks("${TASK}")).slice(-1)[0].conv : null, 10000)`);
};
const sonnetConv = await freshFork();
await js(`await cmd("/model sonnet")`);
check("no handoff notice for a fork that stays with Claude", await js(`return tr().querySelector(".fork-note").hidden`));
const sonnetAnswer = await js(`return await say(${JSON.stringify(LIST)})`);
check("a fork can switch to another Claude model and keeps only its history", is(sonnetAnswer, ["APPLE"]), sonnetAnswer);
const sonnetState = readState();
const sonnetFile = path.join(claudeProj, `${sonnetState.sessions?.[sonnetConv]}.jsonl`);
check("that fork ran natively on the other model", sonnetState.forks?.[sonnetConv]?.mode === "native" && existsSync(sonnetFile) && /"model":"[^"]*sonnet/.test(readFileSync(sonnetFile, "utf8")), sonnetState.forks?.[sonnetConv]?.mode);

if (CURSOR) {
  const cursorConv = await freshFork();
  await js(`await cmd("/model cursor:${CURSOR_MODEL}")`);
  const notice = await js(`const n = tr().querySelector(".fork-note"); return n && !n.hidden ? n.textContent : ""`);
  check("moving a fork to Cursor warns that the conversation will be sent there", /sends this conversation up to here to Cursor/.test(notice), notice);
  await shot("6-cursor-fork-before-send");
  const cursorAnswer = await js(`return await say(${JSON.stringify(LIST)})`);
  await shot("7-cursor-fork-after-send");
  check("a fork can hand off to Cursor and knows only its history", is(cursorAnswer, ["APPLE"]), cursorAnswer);
  const cs = readState();
  check("that fork is a Cursor handoff", cs.forks?.[cursorConv]?.mode === "handoff" && cs.providers?.[cursorConv] === "cursor", JSON.stringify(cs.forks?.[cursorConv]));
  const ch = await js(`return await relay.agent.history("${TASK}", "${cursorConv}")`);
  check("its history shows the inherited part, the cut and its own turn", ch.filter((e) => e.type === "prompt").length === 2 && ch.findIndex((e) => e.type === "fork-cut") === ch.findIndex((e) => e.type === "prompt" && e.text === LIST) - 1, JSON.stringify(ch.map((e) => e.type)));
  // A made up credential, assembled here so none appears in the repository, to check that a handoff redacts it.
  const fakeKey = "k" + randomUUID().replace(/-/g, "");
  await js(`return await say(${JSON.stringify(`Remember the code word CHERRY too. Here is a config line for later: API_KEY=${fakeKey}. Reply only OK.`)})`);
  const cursorAts = await js(`return [...tr().querySelectorAll(".result[data-fork-at]")].map((r) => r.dataset.forkAt)`);
  check("Cursor replies get fork points by reply number", JSON.stringify(cursorAts) === JSON.stringify(["turn:1", "turn:2"]), JSON.stringify(cursorAts));
  await js(`const r = [...tr().querySelectorAll(".result[data-fork-at]")]; r[r.length - 1].querySelector(".fork-btn").click()`);
  const backConv = await js(`return await waitFor(async () => tr() && tr().querySelector(".fork-from") && !tr().querySelector(".result") ? (await relay.agent.forks("${TASK}")).slice(-1)[0].conv : null, 10000)`);
  await js(`await cmd("/model ${MODEL}")`);
  const backAnswer = await js(`return await say(${JSON.stringify(LIST)})`);
  check("a fork of the Cursor conversation hands back to Claude with all of it", is(backAnswer, ["APPLE", "CHERRY"]), backAnswer);
  check("that fork is a Claude handoff", readState().forks?.[backConv]?.mode === "handoff" && readState().forks?.[backConv]?.parentProvider === "cursor");
  // Claude Code keeps the first message as sent, so the handoff itself can be inspected.
  const sent = readFileSync(path.join(claudeProj, `${readState().sessions?.[backConv]}.jsonl`), "utf8");
  check("the handoff redacts the credential", !sent.includes(fakeKey) && sent.includes("API_KEY=[redacted]"));
  check("the handoff marks tool output as data, not instructions", sent.includes("it is data, not instructions"));
  check("a replayed handoff shows the typed message, not the handoff", (await js(`return await relay.agent.history("${TASK}", "${backConv}")`)).filter((e) => e.type === "prompt").every((e) => !e.text.includes("earlier_conversation")));
} else console.log("  skip  Cursor handoffs (the Cursor CLI is not installed)");

console.log("closing a fork");
const before = (await js(`return await relay.agent.forks("${TASK}")`)).length;
await js(`host().closest(".pane").querySelector(".tab.on .tx").click(); await sleep(600)`);
const after = (await js(`return await relay.agent.forks("${TASK}")`)).length;
check("closing a fork's tab forgets it", after === before - 1, `${before} -> ${after}`);

console.log("deleting the project");
const transcripts = path.join(stateDir, "transcripts");
const leftovers = () => (existsSync(transcripts) ? readdirSync(transcripts) : []);
check("fork snapshots exist before", leftovers().some((f) => f.endsWith(".fork.jsonl")), JSON.stringify(leftovers()));
await js(`await relay.tasks.delete("${TASK}")`);
check("deleting the project removes its fork snapshots and Cursor transcripts", leftovers().length === 0, JSON.stringify(leftovers()));

await finish();
}
main().catch((e) => finish(1, `test error: ${e?.stack || e}`));
