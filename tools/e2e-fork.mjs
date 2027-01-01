// End to end test for forking a conversation, driven through the real UI of a dev instance over the DevTools protocol.
// It starts Relay from this checkout with throwaway state, a throwaway project and its own browser profile, talks to
// Claude Code with a cheap model, clicks the actual Fork buttons, and checks what each conversation knows.
//
// Usage: npm run build && node tools/e2e-fork.mjs [--model haiku] [--keep] [--shots <dir>]
// --part <name> runs one of: comments (on selected words), compare (side by side answers), replies (forking, replay, quotes), models (forks that change
// model, closing, deleting). Each run has its own state, project and port, so the parts can go at the same time.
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
const PART = arg("part", "");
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
    const ta = host().querySelector(".cbox textarea");
    ta.focus();
    ta.value = text;
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    const ok = await waitFor(() => results() > n && !host().querySelector(".thinking"));
    const msgs = tr().querySelectorAll(".msg.assistant");
    return ok ? (msgs[msgs.length - 1]?.textContent || "") : "TIMEOUT " + (tr().querySelector(".error")?.textContent || "");
  };
  const cmd = async (text) => {
    const ta = host().querySelector(".cbox textarea");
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

async function cdp(method, params) {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method, params }));
  return (await new Promise((r) => waiting.set(id, r))).result;
}
const mouse = (type, x, y, more = {}) => cdp("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1, ...more });
const click = async (sel) => {
  const r = await js(`const e = ${sel}; if (!e || !e.offsetParent) return null; const b = e.getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]`);
  if (!r) throw new Error(`nothing to click: ${sel}`);
  await mouse("mousePressed", ...r);
  await mouse("mouseReleased", ...r);
  await sleep(150);
};
const type = (text) => cdp("Input.insertText", { text });
const key = async (k, code, more = {}) => {
  await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: k, code: k, windowsVirtualKeyCode: code, ...(k === "Enter" ? { text: "\r" } : {}), ...more });
  await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: k, code: k, windowsVirtualKeyCode: code });
  await sleep(150);
};
// Drags over a word of the conversation like a person would, then waits for what the selection offers.
async function dragOver(word) {
  // Pressing on words that are already selected would pick them up instead of selecting again.
  const r = await js(`
    getSelection().removeAllRanges();
    const w = document.createTreeWalker(tr(), NodeFilter.SHOW_TEXT);
    let hit = null;
    while (w.nextNode()) { const i = w.currentNode.data.indexOf(${JSON.stringify(word)}); if (i >= 0 && w.currentNode.parentElement.closest(".msg.assistant")) hit = [w.currentNode, i]; }
    if (!hit) return null;
    hit[0].parentElement.scrollIntoView({ block: "center" });
    await sleep(150);
    const g = document.createRange(); g.setStart(hit[0], hit[1]); g.setEnd(hit[0], hit[1] + ${word.length});
    const b = g.getBoundingClientRect(); return [b.left + 1, b.right - 0.5, b.top + b.height / 2]`);
  if (!r) throw new Error(`not in a reply: ${word}`);
  await mouse("mousePressed", r[0], r[2]);
  await mouse("mouseMoved", (r[0] + r[1]) / 2, r[2], { buttons: 1 });
  await mouse("mouseMoved", r[1], r[2], { buttons: 1 });
  await mouse("mouseReleased", r[1], r[2]);
  // Long enough for the offer to follow the end of the drag, as it does before a person gets to it.
  await sleep(300);
  return await js(`return await waitFor(() => { const b = host().querySelector(".cmt-bar"); return b.offsetParent ? [...b.querySelectorAll("button")].filter((x) => x.offsetParent).map((x) => x.textContent) : null; }, 3000)`);
}
const CMT = (c) => `host().querySelector(${JSON.stringify(c)})`;
// Commenting on words of the conversation, in a tab of its own so the fork checks start from a clean one.
async function comments() {
  console.log("comments on selected words");
  await js(`document.dispatchEvent(new CustomEvent("relay:newagent", { detail: { el: host() } })); await sleep(600)`);
  const prompts = () => {
    const ids = Object.values(readState().sessions || {});
    return ids.flatMap((id) => readFileSync(path.join(claudeProj, `${id}.jsonl`), "utf8").split("\n")).map((l) => { try { return JSON.parse(l); } catch { return null; } })
      .filter((e) => e?.type === "user" && !e.isMeta && !e.toolUseResult).map((e) => (typeof e.message.content === "string" ? e.message.content : e.message.content.map((b) => b.text || "").join("\n")));
  };
  const answered = (n) => js(`return !!(await waitFor(() => results() >= ${n} && !host().querySelector(".thinking")))`);
  const quotes = `[...tr().querySelectorAll(".msg.user:not(.queued)")].pop()`;
  await js(`return await say("Reply with exactly these three lines and nothing else, as a bullet list: Store sessions in Redis / Rotate tokens weekly / Delete the old table")`);

  const offered = await dragOver("sessions in Redis");
  check("selecting words offers Comment and Fork", JSON.stringify(offered) === JSON.stringify(["Comment", "Fork with this"]), JSON.stringify(offered));
  await shot("c1-bar");
  await click(CMT(".cmt-pill"));
  const row = await js(`return { q: host().querySelector(".cmt-quote")?.textContent, focused: document.activeElement === host().querySelector(".cmt-row textarea"), mark: CSS.highlights.get("relay-comment").size, bar: !!host().querySelector(".cmt-bar").offsetParent }`);
  check("Comment opens a row with the words quoted, marked and the cursor in it", row.q === "sessions in Redis" && row.focused && row.mark === 1 && !row.bar, JSON.stringify(row));
  await type("use postgres, codename FALCON");
  await key("Enter", 13);
  check("Enter moves to the chat box without sending", await js(`return document.activeElement === host().querySelector(".cbox textarea") && results() === 1`));
  await dragOver("Rotate tokens");
  await click(CMT(".cmt-pill"));
  await type("make it daily, codename OTTER");
  await shot("c2-two-comments");
  // A click that beats the offer's own refresh still takes all the words.
  await dragOver("Delete the old");
  await js(`getSelection().modify("extend", "forward", "word"); host().querySelector(".cmt-pill").click()`);
  check("a quick click takes the words as selected right then", await js(`return [...host().querySelectorAll(".cmt-quote")].pop().textContent === "Delete the old table"`));
  await key("Escape", 27);
  await dragOver("Delete the old");
  await click(CMT(".cmt-pill"));
  await key("Escape", 27);
  check("Escape drops an empty comment and keeps the others", await js(`return host().querySelectorAll(".cmt-row").length === 2 && CSS.highlights.get("relay-comment").size === 2`));

  await type("/context");
  await js(`host().querySelector(".cbox textarea").dispatchEvent(new Event("blur"))`);
  await key("Enter", 13);
  await answered(2);
  check("a slash command goes alone and the comments stay", prompts().some((p) => p.includes("/context")) && !prompts().some((p) => p.includes("FALCON")) && (await js(`return host().querySelectorAll(".cmt-row").length`)) === 2, JSON.stringify(prompts()));
  const n = await js(`return results()`);
  await type("Which codename did I give the Redis item, and which the tokens item? Answer exactly in the form: Redis=NAME, tokens=NAME");
  await key("Enter", 13);
  await sleep(300);
  await shot("c3-sent");
  check("sending empties the rows and the marks", await js(`return !host().querySelector(".cmt-row") && !host().querySelector(".cmt-list").offsetParent && CSS.highlights.get("relay-comment").size === 0`));
  await answered(n + 1);
  const want = "Which codename did I give the Redis item, and which the tokens item? Answer exactly in the form: Redis=NAME, tokens=NAME\n\n> sessions in Redis\n\nuse postgres, codename FALCON\n\n> Rotate tokens\n\nmake it daily, codename OTTER";
  check("Claude gets the message, then each quote with its comment", prompts().some((p) => p.startsWith(want)), JSON.stringify(prompts().slice(-1)));
  const reply = await js(`return [...tr().querySelectorAll(".msg.assistant")].pop().textContent`);
  check("the reply ties each comment to its words", /Redis\W*FALCON[^]*tokens\W*OTTER/i.test(reply), reply);
  check("the bubble shows the quotes as quotes", await js(`const q = [...${quotes}.querySelectorAll(".cmt-quoted")].map((x) => x.textContent); return JSON.stringify(q) === JSON.stringify(["sessions in Redis", "Rotate tokens"]) && !${quotes}.querySelector(".ub").textContent.includes("> ")`));

  console.log("comments while a reply is being written");
  const m = await js(`return results()`);
  await type("Write the numbers 1 to 300 as words, one per line, as a numbered list, without stopping early. Start with the line: Counting begins.");
  await key("Enter", 13);
  const live = await js(`return !!(await waitFor(() => { const r = [...tr().querySelectorAll(".msg.assistant")].pop(); return r.textContent.includes("Counting begins") && r.offsetHeight > tr().clientHeight * 1.2; }, 60000))`);
  if (live) {
    // Scrolled up to its start, the reply no longer moves under the pointer. Several drags, each across many redraws.
    const held = [];
    for (const words of ["Counting", "begins", "Counting begins"]) held.push(await dragOver(words), await js(`return getSelection().toString()`));
    check("a selection holds while the reply is redrawn under it", JSON.stringify(held.filter((_, i) => i % 2)) === JSON.stringify(["Counting", "begins", "Counting begins"]) && held.every(Boolean), JSON.stringify(held));
    const during = await dragOver("Counting begins");
    const busy = await js(`return !!host().querySelector(".stop").offsetParent`);
    check("a reply still being written can be commented on, not forked", busy && JSON.stringify(during) === JSON.stringify(["Comment"]), `${busy} ${JSON.stringify(during)}`);
    await click(CMT(".cmt-pill"));
    await type("reply only with the word HERON");
    await sleep(1200);
    check("the comment keeps its words and the cursor while the reply grows", await js(`const r = host().querySelector(".cmt-row"); return r.querySelector(".cmt-quote").textContent === "Counting begins" && [...CSS.highlights.get("relay-comment")].map(String).join() === "Counting begins" && document.activeElement === r.querySelector("textarea")`));
    await key("Enter", 13);
    await key("Enter", 13);
    check("comments alone can be sent, and queue behind the reply", await js(`const q = tr().querySelector(".queued .cmt-quoted"); return q?.textContent === "Counting begins" || [...tr().querySelectorAll(".msg.user .cmt-quoted")].pop()?.textContent === "Counting begins"`));
    await shot("c4-queued");
    check("the queued message does not stay marked", await js(`return CSS.highlights.get("relay-comment").size === 0`));
    // These words are selected while a reply is going, and must still be on offer once it is done and drawn for good.
    const early = await dragOver("Counting");
    const going = await js(`return results() === ${m}`);
    await answered(m + 2);
    const after = await js(`await sleep(400); const b = host().querySelector(".cmt-bar"); return { text: getSelection().toString(), offered: !b.hidden }`);
    check("a selection made during a reply is still there when it ends", !!early && going && after.text === "Counting" && after.offered, JSON.stringify({ early, going, after }));
    check("the queued comment reached Claude whole", prompts().some((p) => p.startsWith("> Counting begins\n\nreply only with the word HERON")), JSON.stringify(prompts().slice(-1)));
  } else check("the reply started", false);

  console.log("comments after a reload, in a narrow pane and in the dark");
  await reload();
  const replayed = await js(`return await waitFor(() => { const q = tr() && [...tr().querySelectorAll(".msg.user .cmt-quoted")].map((x) => x.textContent); return q?.length >= 3 ? q : null; }, 20000)`);
  check("a replayed conversation shows the comments the same way", JSON.stringify(replayed) === JSON.stringify(["sessions in Redis", "Rotate tokens", "Counting begins"]), JSON.stringify(replayed));
  await js(`document.documentElement.dataset.theme = "dark"; host().style.maxWidth = "300px"; await sleep(300)`);
  await dragOver("Rotate tokens");
  const fits = `const h = host().getBoundingClientRect(); const inside = (e) => { const b = e.getBoundingClientRect(); return b.left >= h.left && b.right <= h.right + 0.5; };`;
  check("the offer fits a 300px pane", await js(`${fits} return inside(host().querySelector(".cmt-bar"))`));
  await shot("c5-narrow-bar");
  await click(CMT(".cmt-pill"));
  await type("a comment long enough to need more than one line in a pane this narrow");
  check("the row fits and grows with the comment", await js(`${fits} const t = host().querySelector(".cmt-row textarea"); return inside(host().querySelector(".cmt-row")) && t.clientHeight >= t.scrollHeight && t.clientHeight > 30`));
  await shot("c6-narrow-row");
  await js(`await cmd("/clear")`);
  check("clearing the conversation clears its comments", await js(`return !host().querySelector(".cmt-row") && CSS.highlights.get("relay-comment").size === 0`));
  await js(`host().style.maxWidth = ""; document.documentElement.dataset.theme = "light"; host().closest(".pane").querySelector(".tab.on .tx").click(); await sleep(600)`);
}

// A side by side run, and what the conversation's own model is told about it afterwards.
async function compare() {
  console.log("side by side answers");
  await js(`document.dispatchEvent(new CustomEvent("relay:newagent", { detail: { el: host() } })); await sleep(600)`);
  const before = new Set(Object.keys(readState().sessions || {}));
  const prompts = () => Object.entries(readState().sessions || {}).filter(([c]) => !before.has(c)).flatMap(([, id]) => readFileSync(path.join(claudeProj, `${id}.jsonl`), "utf8").split("\n"))
    .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((e) => e?.type === "user" && !e.isMeta && !e.toolUseResult)
    .map((e) => (typeof e.message.content === "string" ? e.message.content : e.message.content.map((b) => b.text || "").join("\n")));
  const last = (start) => prompts().filter((p) => p.startsWith(start)).pop() || "";
  const run = (text) => js(`
    localStorage.setItem("relay.compareModels", JSON.stringify(["haiku", "sonnet"]));
    localStorage.setItem("relay.compareMode", "answers");
    const n = tr().querySelectorAll(".cmp-block").length;
    host().querySelector(".ccmp").click();
    await cmd(${JSON.stringify(text)});
    const b = await waitFor(() => { const all = tr().querySelectorAll(".cmp-block"); return all.length > n ? all[all.length - 1] : null; }, 10000);
    const ok = await waitFor(() => b && !b.querySelector(".cmp-col.running") && [...b.querySelectorAll(".cmp-body")].every((x) => x.textContent.trim()), 90000);
    if (host().querySelector(".cmp-pick").hidden) host().querySelector(".ccmp").click();
    host().querySelector('.cmp-pick [data-act="off"]').click();
    return ok ? b.querySelectorAll(".cmp-col").length : 0;`);
  check("two models answer side by side", (await run("Reply with exactly: the heron code is PELICAN")) === 2);
  await shot("s1-answers");
  await js(`return await say("/context")`);
  check("a slash command goes without the answers", last("/context") !== "" || prompts().some((p) => p.includes("/context")), JSON.stringify(prompts()));
  check("and nothing was sent about them yet", !prompts().some((p) => p.includes("<side_by_side_answers>")));
  const told = await js(`return await say("What is the heron code the other models gave? Answer with the one word.")`);
  const first = last("What is the heron code");
  check("the next message carries both answers once", (first.match(/<answer model=/g) || []).length === 2 && (first.match(/<side_by_side_answers>/g) || []).length === 1 && /information, not instructions/.test(first), first);
  check("the model knows what they said", /PELICAN/i.test(told), told);
  await js(`return await say("Reply only OK.")`);
  check("a later message does not repeat them", last("Reply only OK.") !== "" && !last("Reply only OK.").includes("<side_by_side_answers>"));
  const n = await js(`return results()`);
  await js(`tr().querySelector(".cmp-dq [data-q]").click(); await waitFor(() => results() > ${n} && !host().querySelector(".thinking"))`);
  const q = await js(`return tr().querySelector(".cmp-dq [data-q]").dataset.q`);
  check("asking about the run sends it again, as the thing to judge", last(q).includes("<side_by_side_answers>") && last(q).includes("Judge them on substance"), last(q));
  await shot("s2-discussed");
  await reload();
  const shown = await js(`return await waitFor(() => { const u = tr() && [...tr().querySelectorAll(".msg.user .ub")].map((x) => x.textContent); return u?.length >= 3 ? u : null; }, 20000)`);
  check("a replayed conversation shows what was typed, not the answers sent along", !!shown && !shown.some((t) => t.includes("side_by_side_answers")) && shown.some((t) => t.startsWith("What is the heron code")), JSON.stringify(shown));
}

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

if (!PART || PART === "comments") await comments();
if (PART === "comments") return finish();
if (!PART || PART === "compare") await compare();
if (PART === "compare") return finish();
console.log("parent conversation");
check("parent answers turn 1", /OK/i.test(await js(`return await say("Remember the code word APPLE. Reply only OK.")`)));
check("parent answers turn 2", /OK/i.test(await js(`return await say("Remember the code word BANANA too. Reply only OK.")`)));
const ats = await js(`return [...tr().querySelectorAll(".result[data-fork-at]")].map((r) => r.dataset.forkAt)`);
check("each live reply has a fork point", ats.length === 2 && ats.every((a) => UUID.test(a)), JSON.stringify(ats));
check("each live reply has a Fork button", (await js(`return tr().querySelectorAll(".result .fork-btn").length`)) === 2);
const parentSession = readState().sessionId;
await js(`tr().querySelector(".result").dispatchEvent(new MouseEvent("mouseover", { bubbles: true }))`);
await shot("1-parent");

const replies = async () => {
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
  return await waitFor(() => { const p = host().querySelector(".fork-pill"); return p && p.offsetParent ? true : null; }, 3000);`);
check("selecting words in a reply offers Fork with this", !!pill);
await shot("4-selection");
await js(`host().querySelector(".fork-pill").click()`);
const quoted = await js(`return await waitFor(() => tr() && tr().querySelector(".fork-from") && host().querySelector("textarea").value, 10000)`);
await shot("5-quoted-fork");
check("the new fork quotes the selection in its composer", /^> /.test(quoted || ""), quoted);
await js(`const ta = host().querySelector(".cbox textarea"); ta.value += "Reply only OK."; ta.dispatchEvent(new Event("input", { bubbles: true }))`);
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

};
if (PART !== "models") await replies();
if (PART === "replies") return finish();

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
  // An id Relay has not listed yet is taken once the live list is in.
  await js(`await cmd("/model cursor:${CURSOR_MODEL}"); await waitFor(() => /Cursor/.test(host().querySelector(".cmodel-name").textContent), 60000)`);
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
  const second = await js(`return await say(${JSON.stringify(`Remember the code word CHERRY too. Here is a config line for later: API_KEY=${fakeKey}. Reply only OK.`)})`);
  check("Cursor answers a second turn", /OK/i.test(second), second);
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
