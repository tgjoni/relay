import { app, nativeTheme, Notification, BrowserWindow, WebContentsView, ipcMain, dialog, shell, protocol, Menu, net, session, clipboard, nativeImage, ClipboardItem, webContents, screen } from "electron";
import { spawn, execFile, execFileSync, ChildProcess } from "node:child_process";
import { promises as fs, existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, unlinkSync } from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import * as pty from "node-pty";
import { sample, statsPage } from "./stats";
import { createStart } from "./start";
import { inspectScript } from "./inspect";
import { createAdblock } from "./adblock";
import { previewResponse, previewable } from "./preview";
import { startToolServer, TOOL_DEFS, Target } from "./browser-tools";
import { ASK_PROMPT, ASK_TOOL } from "./ask";
import { sendToTv, listTvs, forgetTv, addTvByIp } from "./tv";
import { buildHandoff } from "./handoff";
import { createSwarms, Swarms } from "./swarm";
import { LEAD_PROMPT } from "./swarm-prompts";
import { boxed } from "./swarm-guard";
import { createTimeTracker } from "./timetrack";
import { endAllOwnedSync, endOwned, forgetOwner, ownerEnv, sweepStale } from "./procs";
import { timePage } from "./time-page";
import { initLogins, loadLogins, importCsv, loginsFor, loginById, sameSite, fillScript, autofillScript, count as loginCount, encrypted as loginsEncrypted } from "./logins";

// providers: which agent a conversation belongs to, when it is not Claude Code. Keyed like sessions, with the project id for the first conversation.
// forks: conversations started from a reply in another one. session and at are the parent's Claude Code session and the
// assistant message the fork continues from; the fork's own session id lands in sessions once its first message starts it.
// A Claude fork of a Claude parent runs natively (Claude Code copies the session). Any fork that crosses agents (into or
// out of Cursor) is a handoff: a new conversation whose first message carries the parent's conversation up to the fork
// point as text. at is a message uuid for a Claude parent and "turn:N" (after its Nth reply) for a Cursor parent; session
// is empty for a Cursor parent. mode is decided by the first message.
type Fork = { session: string; at: string; from: string; parentTitle: string; title?: string; createdAt: number; parentProvider?: "cursor"; mode?: "native" | "handoff" };
type Task = { id: string; name: string; cwd: string; url: string; sessionId?: string; sessions?: Record<string, string>; providers?: Record<string, "cursor">; forks?: Record<string, Fork>; createdAt: number };
type SlotState = { urls: string[]; active: number };
type State = { tasks: Task[]; activeTaskId?: string; slots?: Record<string, SlotState> };

// RELAY_STATE_DIR lets a test instance keep its own projects instead of sharing the installed app's.
const stateDir = process.env.RELAY_STATE_DIR || path.join(os.homedir(), ".relay");
// RELAY_USER_DATA gives a test instance its own browser profile. The dev copy otherwise opens the same profile as the
// installed app (~/Library/Application Support/Relay), and a newer Chromium would migrate it under the app's feet.
if (process.env.RELAY_USER_DATA) app.setPath("userData", process.env.RELAY_USER_DATA);
const statePath = path.join(stateDir, "state.json");
mkdirSync(stateDir, { recursive: true, mode: 0o700 });
initLogins(stateDir);
function loadState(): State {
  try {
    return JSON.parse(readFileSync(statePath, "utf8"));
  } catch {
    return { tasks: [] };
  }
}
const state: State = loadState();
state.slots ||= {};
let saveTimer: NodeJS.Timeout | null = null;
function saveState() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    writeFileSync(statePath, JSON.stringify(state, null, 2));
  }, 150);
}

ipcMain.handle("theme:set", (_e, mode: string) => {
  nativeTheme.themeSource = mode === "dark" || mode === "light" ? mode : "system";
});
let win: BrowserWindow | null = null;
const ptys = new Map<string, pty.IPty>();
// One long lived Claude process per conversation. A conversation is a Claude tab; the first one in a project is keyed by the project id.
// The process stays up between turns and takes each new message on stdin, so only the first turn pays for startup and MCP connects.
type Agent = { child: ChildProcess; model: string; busy: boolean; provider?: "cursor"; oneShot?: boolean; swarm?: string; wake?: boolean; background?: Set<string>; idleTimer?: ReturnType<typeof setTimeout>; cancelTimer?: ReturnType<typeof setTimeout> };
const agents = new Map<string, Agent>();
const agentTask = new Map<string, string>();
// An idle process holds memory and MCP servers; drop it after a while and resume the session on the next message.
const AGENT_IDLE_MS = 30 * 60 * 1000;
function stopAgent(conv: string) {
  const a = agents.get(conv);
  if (!a) return;
  agents.delete(conv);
  clearTimeout(a.idleTimer);
  clearTimeout(a.cancelTimer);
  a.child.kill();
  swarms?.leadGone(conv);
  // Its background agents and commands went with it.
  send("agent:event", { taskId: agentTask.get(conv) || conv, conv, ev: { type: "relay-gone" } });
}
// Ends a conversation for good: its agent and everything the agent started (dev servers, watchers), wherever they ended up.
// stopAgent alone only drops the agent's process, for when the session carries on (another model, an idle drop, Stop).
// The list of what to end is taken before the agent goes, while its children still hang off it, and all of this happens
// at once: a message sent to the conversation straight afterwards starts a new agent that none of it touches.
function endConversation(conv: string) {
  endOwned(conv).catch((e) => console.error(`[procs] ${e.message}`));
  stopAgent(conv);
  seenProcs.delete(conv);
}

// Time tracking starts once the app is ready (powerMonitor needs it). Agent status changes feed it from send().
let timeTracker: ReturnType<typeof createTimeTracker> | null = null;
const timeToken = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
// Home is not a project anyone works on, so it is not tracked.
const timeTracked = (taskId: string) => { const t = state.tasks.find((x) => x.id === taskId); return !!t && t.cwd !== os.homedir(); };
// Colors follow the project, by its place among tracked projects in the rail, so they never repaint by rank.
function timeProjects() {
  const out: Record<string, { name: string; color: number }> = {};
  state.tasks.filter((t) => timeTracked(t.id)).forEach((t, i) => (out[t.id] = { name: t.name, color: i }));
  return out;
}
function send(channel: string, payload: unknown) {
  if (channel === "agent:status") {
    const p = payload as { taskId: string; conv: string; status: string };
    timeTracker?.agentStatus(p.taskId, p.conv, p.status);
  }
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}
function id() {
  return Math.random().toString(36).slice(2, 10);
}
function run(cmd: string, args: string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { cwd, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(stderr || err.message));
      else resolve(stdout);
    });
  });
}

// ---- PATH: apps launched from Finder or a bare npm script miss the login shell's PATH ----
function shellPath(): string {
  try {
    const shellBin = process.env.SHELL || "/bin/zsh";
    const out = execFileSync(shellBin, ["-ilc", "echo __PATH__$PATH"], { encoding: "utf8", timeout: 4000, stdio: ["ignore", "pipe", "ignore"] }) as string;
    const m = /__PATH__(.*)/.exec(out);
    return m ? m[1].trim() : "";
  } catch {
    return "";
  }
}
function fixPath() {
  const extra = [
    path.join(os.homedir(), ".local", "bin"),
    path.join(os.homedir(), ".claude", "local"),
    path.join(os.homedir(), ".npm-global", "bin"),
    path.join(os.homedir(), ".volta", "bin"),
    path.join(os.homedir(), ".bun", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
  const parts = new Set<string>();
  for (const p of [...shellPath().split(":"), ...(process.env.PATH || "").split(":"), ...extra]) if (p) parts.add(p);
  process.env.PATH = [...parts].join(":");
}
function findClaude(): string | null {
  for (const dir of (process.env.PATH || "").split(":")) {
    const f = path.join(dir, "claude");
    if (existsSync(f)) return f;
  }
  return null;
}
// The Cursor CLI installs as cursor-agent with a shorter alias, agent. The alias is too generic a name to trust first.
function findCursor(): string | null {
  const dirs = [path.join(os.homedir(), ".local", "bin"), ...(process.env.PATH || "").split(":")];
  for (const name of ["cursor-agent", "agent"]) for (const dir of dirs) {
    const f = path.join(dir, name);
    if (dir && existsSync(f)) return f;
  }
  return null;
}
const sessionFor = (task: Task, conv: string) => (conv === task.id ? task.sessionId : task.sessions?.[conv]);
const providerFor = (task: Task, conv: string): "claude" | "cursor" => task.providers?.[conv] || "claude";

// ---- internal pages: relay://start, relay://preview, relay://stats ----
protocol.registerSchemesAsPrivileged([{ scheme: "relay", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);
function registerProtocol() {
  protocol.handle("relay", async (req) => {
    const u = new URL(req.url);
    const html = (body: string) => new Response(body, { headers: { "content-type": "text/html; charset=utf-8" } });
    if (u.host === "stats" && u.pathname === "/api") {
      const data = await sample();
      return new Response(JSON.stringify(data), { headers: { "content-type": "application/json" } });
    }
    if (u.host === "stats") return html(statsPage);
    if (u.host === "time") {
      if (u.pathname === "/" || u.pathname === "") return html(timePage(timeToken));
      const json = (d: unknown) => new Response(JSON.stringify(d), { headers: { "content-type": "application/json" } });
      if (!timeTracker || u.searchParams.get("t") !== timeToken) return new Response("Forbidden", { status: 403 });
      if (u.pathname === "/api/range") {
        const from = Number(u.searchParams.get("from")), to = Number(u.searchParams.get("to"));
        if (!(to > from) || to - from > 40 * 86400000) return new Response("Bad range", { status: 400 });
        return json({ segs: timeTracker.readRange(from, to), projects: timeProjects(), settings: timeTracker.settings() });
      }
      if (u.pathname === "/api/settings" && req.method === "POST") return json(timeTracker.setSettings(await req.json().catch(() => ({}))));
      return new Response("Not found", { status: 404 });
    }
    if (u.host === "start" || u.host === "newtab") return startPage.handle(req, u, __dirname);
    if (u.host === "preview") return previewResponse(u, req);
    return new Response("Not found", { status: 404 });
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1500,
    height: 940,
    minWidth: 900,
    minHeight: 600,
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 14, y: 14 },
    backgroundColor: "#00000000",
    vibrancy: "under-window",
    visualEffectState: "active",
    show: false,
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, nodeIntegration: false, spellcheck: false },
  });
  win.loadFile(path.join(__dirname, "index.html"));
  win.once("ready-to-show", () => win?.show());
  // Full screen changes how the top of the window behaves (macOS slides its own menu bar over it), so the shell is told.
  win.on("enter-full-screen", () => {
    win?.setWindowButtonVisibility(true);
    send("sys:fullscreen", true);
  });
  win.on("leave-full-screen", () => send("sys:fullscreen", false));
  win.webContents.on("did-finish-load", () => send("sys:fullscreen", !!win?.isFullScreen()));
  // A reloaded shell boots again and says so; until then links wait.
  win.webContents.on("did-start-loading", () => (shellReady = false));
  // Since Electron 35 the details are on the event, and level is a string (info, warning, error, debug).
  win.webContents.on("context-menu", (_e, p) => {
    const m = shellMenu(win!.webContents, p);
    if (m) m.popup({ window: win ?? undefined });
  });
  win.webContents.on("console-message", (e: any) => {
    if (e.level === "error") console.error(`[renderer] ${e.message} (${path.basename(String(e.sourceId || ""))}:${e.lineNumber})`);
  });
}

// ---- browser slots: a slot is one browser pane for one task; it owns a tab list ----
type Tab = { id: string; view: WebContentsView; consoleLog: string[]; favicon?: string };
type Slot = { key: string; tabs: Tab[]; activeId: string | null; bounds: Electron.Rectangle; visible: boolean };
const slots = new Map<string, Slot>();
let overlayHidden = false;

// Blocks arrive many per second while a page loads, so the shield count is sent at most a few times a second.
const shieldTimers = new Map<string, NodeJS.Timeout>();
const adblock = createAdblock(stateDir, (wcId) => {
  for (const slot of slots.values()) {
    if (!slot.tabs.some((t) => !t.view.webContents.isDestroyed() && t.view.webContents.id === wcId)) continue;
    if (shieldTimers.has(slot.key)) return;
    shieldTimers.set(slot.key, setTimeout(() => { shieldTimers.delete(slot.key); send("browser:tabs", tabInfo(slot)); }, 400));
    return;
  }
});
function tabInfo(slot: Slot) {
  return {
    slot: slot.key,
    activeId: slot.activeId,
    tabs: slot.tabs.map((t) => {
      const wc = t.view.webContents;
      return {
        id: t.id,
        url: wc.isDestroyed() ? "" : wc.getURL(),
        title: wc.isDestroyed() ? "" : wc.getTitle(),
        loading: !wc.isDestroyed() && wc.isLoading(),
        canBack: !wc.isDestroyed() && wc.navigationHistory.canGoBack(),
        canFwd: !wc.isDestroyed() && wc.navigationHistory.canGoForward(),
        shield: wc.isDestroyed() ? "none" : adblock.state(wc.getURL()),
        blocked: wc.isDestroyed() ? 0 : adblock.blocked(wc.id),
        audible: !wc.isDestroyed() && wc.isCurrentlyAudible(),
        favicon: t.favicon || "",
      };
    }),
  };
}
function pushSlot(slot: Slot) {
  send("browser:tabs", tabInfo(slot));
  state.slots![slot.key] = { urls: slot.tabs.map((t) => t.view.webContents.getURL()), active: Math.max(0, slot.tabs.findIndex((t) => t.id === slot.activeId)) };
  saveState();
}
function normalizeUrl(url: string) {
  let target = url.trim();
  if (!target) return "relay://start";
  if (/^[a-z]+:\/\//i.test(target)) return target;
  if (/^(localhost|[\w.-]+\.[a-z]{2,})(:\d+)?(\/|$)/i.test(target)) return `http://${target}`;
  return `https://www.google.com/search?q=${encodeURIComponent(target)}`;
}
// ---- visit history, feeds the URL bar suggestions ----
type Visit = { url: string; title: string; count: number; last: number };
const historyPath = path.join(stateDir, "history.json");
let history: Map<string, Visit> = new Map();
try { for (const v of JSON.parse(readFileSync(historyPath, "utf8")) as Visit[]) history.set(v.url, v); } catch {}
let historyTimer: NodeJS.Timeout | null = null;
const startPage = createStart(stateDir, () => history.values());
function saveHistory() {
  if (historyTimer) return;
  historyTimer = setTimeout(() => {
    historyTimer = null;
    const all = [...history.values()].sort((a, b) => b.last - a.last).slice(0, 5000);
    history = new Map(all.map((v) => [v.url, v]));
    try { writeFileSync(historyPath, JSON.stringify(all)); } catch {}
  }, 1500);
}
function recordVisit(url: string, title: string) {
  if (!/^https?:\/\//.test(url) || /^https:\/\/(www\.google\.com\/search|duckduckgo\.com\/)\?q=/.test(url)) return;
  const v = history.get(url);
  if (v) { v.count++; v.last = Date.now(); if (title) v.title = title; }
  else history.set(url, { url, title, count: 1, last: Date.now() });
  saveHistory();
}
function retitleVisit(url: string, title: string) {
  const v = history.get(url);
  if (v && title) { v.title = title; saveHistory(); }
}
function suggestHistory(q: string): { url: string; title: string }[] {
  const needle = q.trim().toLowerCase();
  if (!needle) return [];
  const words = needle.split(/\s+/);
  const scored: { v: Visit; s: number }[] = [];
  for (const v of history.values()) {
    const u = v.url.toLowerCase(), host = u.replace(/^https?:\/\/(www\.)?/, ""), t = (v.title || "").toLowerCase();
    if (!words.every((w) => u.includes(w) || t.includes(w))) continue;
    let s = host.startsWith(needle) ? 100 : u.includes(needle) ? 40 : 20;
    s += Math.min(30, v.count * 3) + Math.max(0, 20 - (Date.now() - v.last) / 864e5);
    scored.push({ v, s });
  }
  return scored.sort((a, b) => b.s - a.s).slice(0, 5).map(({ v }) => ({ url: v.url, title: v.title }));
}
async function suggestSearch(q: string): Promise<string[]> {
  const needle = q.trim();
  if (!needle || /^[a-z]+:\/\//i.test(needle)) return [];
  try {
    const ctl = new AbortController();
    const to = setTimeout(() => ctl.abort(), 900);
    const r = await net.fetch(`https://suggestqueries.google.com/complete/search?client=firefox&q=${encodeURIComponent(needle)}`, { signal: ctl.signal });
    clearTimeout(to);
    const j = await r.json();
    return Array.isArray(j) && Array.isArray(j[1]) ? j[1].slice(0, 6).map(String) : [];
  } catch {
    return [];
  }
}
ipcMain.handle("browser:suggest", async (_e, q: string) => {
  const [hist, search] = await Promise.all([suggestHistory(q), suggestSearch(q)]);
  return { history: hist, search };
});

// Slim, quiet scrollbars for every page: thin, no arrows, a rounded thumb that darkens on hover. Pages that style their own scrollbars win because their rules are more specific.
const PAGE_SCROLLBARS = `
  ::-webkit-scrollbar{width:10px;height:10px;background:transparent}
  ::-webkit-scrollbar-track{background:transparent}
  ::-webkit-scrollbar-corner{background:transparent}
  ::-webkit-scrollbar-thumb{background-color:rgba(115,115,115,.35);border-radius:10px;border:3px solid transparent;background-clip:content-box;min-height:36px}
  ::-webkit-scrollbar-thumb:hover{background-color:rgba(115,115,115,.65)}
  ::-webkit-scrollbar-button{display:none;width:0;height:0}
`;
const SHELL_KEYS = new Set(["l", "t", "w", "j", "k", "p", "b", "d", "n", "o", "r", "[", "]", "1", "2", "3", "4", "/", "\\"]);
// Site icons for the tab strip. Fetched in the main process through the page's own session and handed
// to the shell as data URLs, so the shell's CSP stays closed to the network. Cached per icon URL.
const faviconCache = new Map<string, Promise<string>>();
function loadFavicon(wc: Electron.WebContents, u: string): Promise<string> {
  if (/^data:image\//.test(u)) return Promise.resolve(u.length < 300_000 ? u : "");
  if (!/^https?:\/\//.test(u)) return Promise.resolve("");
  let p = faviconCache.get(u);
  if (!p) {
    p = (async () => {
      try {
        const r = await wc.session.fetch(u, { signal: AbortSignal.timeout(8000) } as any);
        if (!r.ok) return "";
        const buf = Buffer.from(await r.arrayBuffer());
        if (!buf.length || buf.length > 200_000) return "";
        let type = (r.headers.get("content-type") || "").split(";")[0].trim();
        if (!type.startsWith("image/")) type = /\.svg(\?|$)/i.test(u) ? "image/svg+xml" : /\.png(\?|$)/i.test(u) ? "image/png" : "image/x-icon";
        return `data:${type};base64,${buf.toString("base64")}`;
      } catch {
        return "";
      }
    })();
    faviconCache.set(u, p);
    p.then((d) => { if (!d) setTimeout(() => faviconCache.delete(u), 5_000); });
    if (faviconCache.size > 500) faviconCache.delete(faviconCache.keys().next().value!);
  }
  return p;
}
function makeTab(slot: Slot, url: string): Tab {
  // plugins turns on Chromium's built in PDF viewer, so PDFs open in the tab instead of as a blank page.
  const view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, plugins: true } });
  const tab: Tab = { id: id(), view, consoleLog: [] };
  const wc = view.webContents;
  const push = () => pushSlot(slot);
  wc.on("did-navigate", push);
  wc.on("did-navigate-in-page", push);
  wc.on("did-start-loading", push);
  wc.on("did-stop-loading", push);
  wc.on("page-title-updated", push);
  wc.on("audio-state-changed", push);
  // The icon follows the page: cleared when a new document starts, set when the page declares one,
  // and if it declares none, the site's /favicon.ico is tried once loading stops.
  let iconUrl = "";
  const setIcon = async (u: string) => {
    iconUrl = u;
    const d = await loadFavicon(wc, u);
    if (iconUrl !== u || wc.isDestroyed() || tab.favicon === d) return;
    tab.favicon = d;
    push();
  };
  wc.on("did-navigate", () => {
    iconUrl = "";
    if (tab.favicon) { tab.favicon = ""; push(); }
  });
  // Tries the declared icons, then /favicon.ico, then all of them once more: a request that fails while the app
  // is starting would otherwise leave the tab without its icon for good.
  wc.on("page-favicon-updated", async (_e: any, icons: string[]) => {
    const list = [...(icons || [])];
    try {
      const o = new URL(wc.getURL());
      if (/^https?:$/.test(o.protocol)) list.push(`${o.origin}/favicon.ico`);
    } catch {}
    for (let round = 0; round < 2; round++) {
      for (const u of list) {
        await setIcon(u);
        if (iconUrl !== u || wc.isDestroyed() || tab.favicon) return;
      }
      const last = iconUrl;
      await new Promise((r) => setTimeout(r, 6_000));
      if (iconUrl !== last || wc.isDestroyed() || tab.favicon) return;
    }
  });
  wc.on("did-stop-loading", () => {
    if (iconUrl || tab.favicon) return;
    try {
      const o = new URL(wc.getURL());
      if (o.protocol === "http:" || o.protocol === "https:") setIcon(`${o.origin}/favicon.ico`);
    } catch {}
  });
  wc.on("did-navigate", (_e: any, u: string) => recordVisit(u, wc.getTitle()));
  wc.on("page-title-updated", (_e: any, title: string) => retitleVisit(wc.getURL(), title));
  wc.setWindowOpenHandler(({ url: u, disposition, features }) => {
    // Links with target=_blank, cmd click and middle click become Relay tabs next to this one, opened
    // with the link's URL straight away. (Adding a second page to this slot and converting it afterwards
    // lost the URL, because a page that has not committed its first navigation reports none.)
    // Cmd click opens in the background, like any browser. Scripted window.open (OAuth, SSO,
    // payment flows) needs a real popup with window.opener, so allow those.
    if (disposition !== "new-window") {
      openBeside(slot, u, disposition !== "background-tab");
      return { action: "deny" };
    }
    const size = (k: string, d: number) => {
      const m = features.match(new RegExp(`${k}=(\\d+)`));
      return m ? Math.max(200, Number(m[1])) : d;
    };
    return {
      action: "allow",
      overrideBrowserWindowOptions: {
        width: size("width", 600),
        height: size("height", 720),
        parent: win ?? undefined,
        autoHideMenuBar: true,
        backgroundColor: "#FFFFFF",
        webPreferences: { sandbox: true, contextIsolation: true, plugins: true },
      },
    };
  });
  // A new page starts its blocked count at zero and gets the ad blocker's early scripts for its site.
  let adScript: string | null = null;
  wc.on("did-start-navigation", (d: any) => {
    if (!d.isMainFrame || d.isSameDocument) return;
    adblock.reset(wc.id);
    if (!wc.debugger.isAttached()) return;
    if (adScript) wc.debugger.sendCommand("Page.removeScriptToEvaluateOnNewDocument", { identifier: adScript }).catch(() => {});
    adScript = null;
    const source = adblock.pageScript(d.url);
    if (source) wc.debugger.sendCommand("Page.addScriptToEvaluateOnNewDocument", { source }).then((r: any) => { adScript = r?.identifier ?? null; }).catch(() => {});
  });
  wc.on("context-menu", (_e, p) => pageMenu(slot, wc, p).popup({ window: win ?? undefined }));
  // Shell shortcuts keep working while the page has the keyboard. Only the keys the shell binds are
  // taken, so copy, paste, find and the rest still reach the page. Shortcuts that end in a shell
  // control (the address bar, the finder, a new tab) move the keyboard to the shell first.
  wc.on("before-input-event", (e, input) => {
    if (input.type !== "keyDown" || input.isAutoRepeat || input.alt) return;
    if (input.control && !input.meta && input.key === "Tab") {
      e.preventDefault();
      send("browser:key", { slot: slot.key, key: "Tab", shift: input.shift, ctrl: true });
      return;
    }
    if (!(process.platform === "darwin" ? input.meta : input.control)) return;
    const key = input.code === "BracketLeft" ? "[" : input.code === "BracketRight" ? "]" : input.key.length === 1 ? input.key.toLowerCase() : input.key;
    const plain = !input.shift && SHELL_KEYS.has(key);
    const shifted = input.shift && (key === "a" || key === "c" || key === "n" || key === "d" || key === "b" || key === "f" || key === "[" || key === "]");
    if (!plain && !shifted) return;
    e.preventDefault();
    if (key !== "r" && key !== "b" && key !== "\\" && !(input.shift && (key === "c" || key === "f"))) win?.webContents.focus();
    send("browser:key", { slot: slot.key, key: input.shift && key.length === 1 && /[a-z]/.test(key) ? key.toUpperCase() : key, shift: input.shift });
  });
  const inject = () => wc.executeJavaScript(autofillScript, true).catch(() => {});
  wc.on("did-finish-load", inject);
  wc.on("did-navigate-in-page", inject);
  wc.on("dom-ready", inject);
  wc.on("dom-ready", () => { wc.insertCSS(PAGE_SCROLLBARS).catch(() => {}); });
  wc.on("console-message", async (e: any) => {
    const msg = String(e.message ?? "");
    if (!msg.startsWith("__RELAY_")) {
      const lvl = ({ info: "log", warning: "warn", error: "error", debug: "debug" } as Record<string, string>)[e.level] || "log";
      tab.consoleLog.push(`[${lvl}] ${msg.slice(0, 500)}`);
      if (tab.consoleLog.length > 200) tab.consoleLog.shift();
    }
    if (msg === "__RELAY_LOGIN_FOCUS__") {
      const list = loginsFor(wc.getURL());
      if (list.length) wc.executeJavaScript(`window.__relayShowLogins && window.__relayShowLogins(${JSON.stringify(list)})`, true).catch(() => {});
      return;
    }
    if (msg.startsWith("__RELAY_LOGIN_PICK__")) {
      const l = loginById(msg.slice("__RELAY_LOGIN_PICK__".length));
      if (l && sameSite(wc.getURL(), l.origin)) wc.executeJavaScript(fillScript(l.username, l.password), true).catch(() => {});
      return;
    }
    if (!msg.startsWith("__RELAY_PICK__")) return;
    if (msg === "__RELAY_PICK__CANCEL") return send("browser:pick", { slot: slot.key, pick: null });
    try {
      const pick = JSON.parse(msg.slice("__RELAY_PICK__".length));
      let screenshot: string | null = null;
      try {
        const b = slot.bounds;
        const r = pick.rect;
        const pad = 12;
        const clip = {
          x: Math.max(0, Math.floor(r.x - pad)),
          y: Math.max(0, Math.floor(r.y - pad)),
          width: Math.min(b.width, Math.ceil(r.width + pad * 2)),
          height: Math.min(b.height, Math.ceil(r.height + pad * 2)),
        };
        if (clip.width > 4 && clip.height > 4) {
          const img = await wc.capturePage(clip);
          const shotDir = path.join(stateDir, "shots");
          mkdirSync(shotDir, { recursive: true });
          screenshot = path.join(shotDir, `pick-${Date.now()}.png`);
          await fs.writeFile(screenshot, img.toPNG());
        }
      } catch {}
      send("browser:pick", { slot: slot.key, pick: { ...pick, screenshot } });
    } catch {}
  });
  wc.loadURL(normalizeUrl(url));
  slot.tabs.push(tab);
  return tab;
}
function applyVisibility(slot: Slot) {
  if (!win) return;
  for (const t of slot.tabs) {
    const shouldShow = slot.visible && !overlayHidden && t.id === slot.activeId;
    const attached = win.contentView.children.includes(t.view);
    if (shouldShow && !attached) win.contentView.addChildView(t.view);
    if (!shouldShow && attached) win.contentView.removeChildView(t.view);
    if (shouldShow) t.view.setBounds(slot.bounds);
  }
}
// A new Relay tab next to the one in `slot`, the way a link with target=_blank opens.
function openBeside(slot: Slot, url: string, activate: boolean) {
  const taskId = slot.key.slice(0, slot.key.indexOf(":"));
  const tabId = Math.random().toString(36).slice(2, 8);
  openTab(getSlot(`${taskId}:${tabId}`), url, true);
  send("browser:agent", { taskId, op: "open", tabId, url, activate, near: slotTabId(slot.key) });
}
// Finds the media element under a point in the page and runs `code` with it bound to `m`. Walks into
// shadow roots so players built from custom elements work too.
const MEDIA_AT = `(function(x, y){
  var el = document.elementFromPoint(x, y);
  while (el && el.shadowRoot) { var inner = el.shadowRoot.elementFromPoint(x, y); if (!inner || inner === el) break; el = inner; }
  while (el && !(el instanceof HTMLMediaElement)) el = el.parentElement || (el.getRootNode() && el.getRootNode().host) || null;
  return el || null;
})`;
function mediaAt(wc: Electron.WebContents, x: number, y: number, code: string) {
  return wc.executeJavaScript(`(function(){ var m = ${MEDIA_AT}(${x}, ${y}); if (!m) return null; return (function(m){ ${code} })(m); })()`, true).catch(() => null);
}
// Electron 45 replaced clipboard.writeImage with the W3C style ClipboardItem API.
function writePng(png: Buffer) {
  return clipboard.write([new ClipboardItem({ "image/png": new Blob([png], { type: "image/png" }) })]);
}
async function copyVideoFrame(wc: Electron.WebContents, x: number, y: number) {
  // Draws the current frame to a canvas. A cross origin video taints the canvas and the export throws,
  // and a video that has not loaded has no frame yet. Either way, fall back to capturing the pixels
  // painted on screen for the element, which also covers the poster image.
  const r: string | { x: number; y: number; width: number; height: number } | null = await mediaAt(wc, x, y, `
    if (m instanceof HTMLVideoElement && m.videoWidth) {
      var c = document.createElement("canvas"); c.width = m.videoWidth; c.height = m.videoHeight;
      c.getContext("2d").drawImage(m, 0, 0); try { return c.toDataURL("image/png"); } catch (e) {}
    }
    var b = m.getBoundingClientRect();
    var x1 = Math.max(0, b.left), y1 = Math.max(0, b.top), x2 = Math.min(innerWidth, b.right), y2 = Math.min(innerHeight, b.bottom);
    return x2 > x1 && y2 > y1 ? { x: Math.round(x1), y: Math.round(y1), width: Math.round(x2 - x1), height: Math.round(y2 - y1) } : null;`);
  if (!r) return;
  if (typeof r === "string") return writePng(nativeImage.createFromDataURL(r).toPNG());
  const img = await wc.capturePage(r).catch(() => null);
  if (img && !img.isEmpty()) await writePng(img.toPNG());
}
async function saveCanvasAt(wc: Electron.WebContents, x: number, y: number) {
  const data: string | null = await wc.executeJavaScript(`(function(){ var el = document.elementFromPoint(${x}, ${y}); if (!(el instanceof HTMLCanvasElement)) return null; try { return el.toDataURL("image/png"); } catch (e) { return null; } })()`, true).catch(() => null);
  if (data) wc.downloadURL(data);
}
// Right click inside Relay itself: the chat, editor, terminal and other shell panes.
function shellMenu(wc: Electron.WebContents, p: Electron.ContextMenuParams) {
  type Item = Electron.MenuItemConstructorOptions;
  const groups: Item[][] = [];
  if (p.linkURL && /^https?:/.test(p.linkURL)) {
    groups.push([
      { label: "Open Link in Default Browser", click: () => shell.openExternal(p.linkURL) },
      { label: "Copy Link Address", click: () => clipboard.writeText(p.linkURL) },
    ]);
  }
  if (p.mediaType === "image" && p.srcURL) {
    const src = p.srcURL;
    groups.push([
      { label: "Copy Image", click: () => wc.copyImageAt(p.x, p.y) },
      { label: "Save Image As...", click: () => wc.downloadURL(src) },
      ...(/^https?:/.test(src) ? [{ label: "Copy Image Address", click: () => clipboard.writeText(src) }] : []),
    ]);
  }
  const sel = p.selectionText.trim();
  if (p.isEditable) {
    const f = p.editFlags;
    groups.push([
      { label: "Undo", enabled: f.canUndo, click: () => wc.undo() },
      { label: "Redo", enabled: f.canRedo, click: () => wc.redo() },
    ]);
    groups.push([
      { label: "Cut", enabled: f.canCut, click: () => wc.cut() },
      { label: "Copy", enabled: f.canCopy, click: () => wc.copy() },
      { label: "Paste", enabled: f.canPaste, click: () => wc.paste() },
      { label: "Select All", enabled: f.canSelectAll, click: () => wc.selectAll() },
    ]);
  } else if (sel) {
    groups.push([{ label: "Copy", click: () => wc.copy() }]);
  }
  if (!app.isPackaged) groups.push([{ label: "Inspect Element", click: () => wc.inspectElement(p.x, p.y) }]);
  if (!groups.length) return null;
  const template: Item[] = [];
  for (const g of groups) { if (template.length) template.push({ type: "separator" }); template.push(...g); }
  return Menu.buildFromTemplate(template);
}
// The right click menu for pages, built from what is under the pointer, in the order Chrome uses:
// spelling, link, image or video, selection, editing, then the page itself. It is a native menu, so it
// draws above the page views and needs no setOverlay.
function pageMenu(slot: Slot, wc: Electron.WebContents, p: Electron.ContextMenuParams) {
  type Item = Electron.MenuItemConstructorOptions;
  const groups: Item[][] = [];
  const web = (u: string) => /^(https?|file|relay):/i.test(u);
  const short = (t: string) => { const one = t.replace(/\s+/g, " ").trim(); return one.length > 32 ? one.slice(0, 31) + "..." : one; };
  if (p.misspelledWord) {
    const fixes: Item[] = p.dictionarySuggestions.slice(0, 5).map((w) => ({ label: w, click: () => wc.replaceMisspelling(w) }));
    if (!fixes.length) fixes.push({ label: "No suggestions", enabled: false });
    fixes.push({ label: "Add to Dictionary", click: () => wc.session.addWordToSpellCheckerDictionary(p.misspelledWord) });
    groups.push(fixes);
  }
  if (p.linkURL) {
    const link = p.linkURL;
    groups.push([
      { label: "Open Link in New Tab", enabled: web(link), click: () => openBeside(slot, link, true) },
      { label: "Open Link in Background Tab", enabled: web(link), click: () => openBeside(slot, link, false) },
      { label: "Open Link in Default Browser", enabled: /^https?:/i.test(link), click: () => shell.openExternal(link) },
    ]);
    groups.push([
      { label: "Copy Link Address", click: () => clipboard.writeText(link) },
      ...(p.linkText.trim() && !p.selectionText ? [{ label: "Copy Link Text", click: () => clipboard.writeText(p.linkText.trim()) }] : []),
      { label: "Save Link As...", enabled: web(link), click: () => wc.downloadURL(link) },
    ]);
  }
  if (p.mediaType === "image" && p.srcURL) {
    const src = p.srcURL;
    groups.push([
      { label: "Open Image in New Tab", click: () => openBeside(slot, src, true) },
      { label: "Save Image As...", click: () => wc.downloadURL(src) },
      { label: "Copy Image", click: () => wc.copyImageAt(p.x, p.y) },
      { label: "Copy Image Address", click: () => clipboard.writeText(src) },
    ]);
  } else if (p.mediaType === "canvas") {
    groups.push([
      { label: "Save Image As...", click: () => saveCanvasAt(wc, p.x, p.y) },
      { label: "Copy Image", click: () => wc.copyImageAt(p.x, p.y) },
    ]);
  } else if (p.mediaType === "video" || p.mediaType === "audio") {
    const kind = p.mediaType === "video" ? "Video" : "Audio";
    const f = p.mediaFlags;
    const src = p.srcURL && !p.srcURL.startsWith("blob:") ? p.srcURL : "";
    // Same controls Chrome offers on a media element. They act on the element under the pointer.
    const act = (code: string) => mediaAt(wc, p.x, p.y, code);
    groups.push([
      { label: f.isPaused ? "Play" : "Pause", enabled: !f.inError, click: () => act("m.paused ? m.play() : m.pause()") },
      { label: f.isMuted ? "Unmute" : "Mute", enabled: f.hasAudio, click: () => act("m.muted = !m.muted") },
      { label: "Loop", type: "checkbox", checked: f.isLooping, enabled: f.canLoop, click: () => act("m.loop = !m.loop") },
      { label: "Show Controls", type: "checkbox", checked: f.isControlsVisible, enabled: f.canToggleControls, click: () => act("m.controls = !m.controls") },
      ...(p.mediaType === "video" ? [{ label: f.isShowingPictureInPicture ? "Exit Picture in Picture" : "Picture in Picture", enabled: f.canShowPictureInPicture || f.isShowingPictureInPicture, click: () => act("document.pictureInPictureElement ? document.exitPictureInPicture() : m.requestPictureInPicture()") }] : []),
    ]);
    groups.push([
      ...(p.mediaType === "video" ? [{ label: "Copy Video Frame", click: () => copyVideoFrame(wc, p.x, p.y) }] : []),
      { label: `Open ${kind} in New Tab`, enabled: !!src, click: () => openBeside(slot, src, true) },
      { label: `Save ${kind} As...`, enabled: !!src && f.canSave, click: () => wc.downloadURL(src) },
      { label: `Copy ${kind} Address`, enabled: !!src, click: () => clipboard.writeText(src) },
    ]);
  }
  const sel = p.selectionText.trim();
  if (p.isEditable) {
    const f = p.editFlags;
    groups.push([
      { label: "Undo", enabled: f.canUndo, click: () => wc.undo() },
      { label: "Redo", enabled: f.canRedo, click: () => wc.redo() },
    ]);
    groups.push([
      { label: "Cut", enabled: f.canCut, click: () => wc.cut() },
      { label: "Copy", enabled: f.canCopy, click: () => wc.copy() },
      { label: "Paste", enabled: f.canPaste, click: () => wc.paste() },
      { label: "Paste and Match Style", enabled: f.canPaste, click: () => wc.pasteAndMatchStyle() },
      { label: "Select All", enabled: f.canSelectAll, click: () => wc.selectAll() },
    ]);
  } else if (sel) {
    groups.push([{ label: "Copy", click: () => wc.copy() }]);
  }
  if (sel) {
    const looksLikeUrl = /^(https?:\/\/)?[\w-]+(\.[\w-]+)+(:\d+)?(\/\S*)?$/i.test(sel) && !/\s/.test(sel);
    const searches: Item[] = [{ label: `Search Google for "${short(sel)}"`, click: () => openBeside(slot, `https://www.google.com/search?q=${encodeURIComponent(sel)}`, true) }];
    if (looksLikeUrl) searches.unshift({ label: `Go to ${short(sel)}`, click: () => openBeside(slot, normalizeUrl(sel), true) });
    groups.push(searches);
  }
  if (!p.linkURL && !p.mediaType.match(/image|video|audio|canvas/) && !sel && !p.isEditable) {
    const url = wc.getURL();
    groups.push([
      { label: "Back", enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
      { label: "Forward", enabled: wc.navigationHistory.canGoForward(), click: () => wc.navigationHistory.goForward() },
      { label: "Reload", click: () => wc.reload() },
    ]);
    groups.push([
      { label: "Copy Page Address", click: () => clipboard.writeText(url) },
      { label: "Save Page As...", enabled: /^https?:/.test(url), click: () => wc.downloadURL(url) },
      { label: "View Page Source", enabled: /^https?:/.test(url), click: () => openBeside(slot, `view-source:${url}`, true) },
      { label: "Print...", click: () => wc.print() },
    ]);
  }
  groups.push([{ label: "Inspect Element", click: () => { wc.inspectElement(p.x, p.y); if (wc.isDevToolsOpened()) wc.devToolsWebContents?.focus(); } }]);
  const template: Item[] = [];
  for (const g of groups) { if (template.length) template.push({ type: "separator" }); template.push(...g); }
  return Menu.buildFromTemplate(template);
}
function openTab(slot: Slot, url: string, activate: boolean) {
  const tab = makeTab(slot, url);
  if (activate || !slot.activeId) slot.activeId = tab.id;
  applyVisibility(slot);
  pushSlot(slot);
  return tab;
}
function getSlot(key: string): Slot {
  let s = slots.get(key);
  if (!s) {
    s = { key, tabs: [], activeId: null, bounds: { x: 0, y: 0, width: 0, height: 0 }, visible: false };
    slots.set(key, s);
  }
  return s;
}
function activeTab(slot: Slot) {
  return slot.tabs.find((t) => t.id === slot.activeId) || null;
}
function closeTab(slot: Slot, tabId: string) {
  const i = slot.tabs.findIndex((t) => t.id === tabId);
  if (i < 0) return;
  const [tab] = slot.tabs.splice(i, 1);
  if (win && win.contentView.children.includes(tab.view)) win.contentView.removeChildView(tab.view);
  tab.view.webContents.close();
  if (slot.activeId === tabId) slot.activeId = slot.tabs[Math.min(i, slot.tabs.length - 1)]?.id || null;
  applyVisibility(slot);
  pushSlot(slot);
}
function destroySlot(key: string) {
  const s = slots.get(key);
  if (!s) return;
  for (const t of [...s.tabs]) closeTab(s, t.id);
  slots.delete(key);
  delete state.slots![key];
  saveState();
}

ipcMain.handle("browser:mount", (_e, { slot: key, bounds, initialUrl }: { slot: string; bounds: Electron.Rectangle; initialUrl?: string }) => {
  const slot = getSlot(key);
  slot.bounds = slotToWindow(bounds);
  slot.visible = true;
  if (!slot.tabs.length) {
    const saved = state.slots![key];
    if (saved?.urls?.length) {
      saved.urls.forEach((u) => makeTab(slot, u));
      slot.activeId = slot.tabs[Math.min(saved.active || 0, slot.tabs.length - 1)].id;
    } else {
      makeTab(slot, initialUrl || "relay://start");
      slot.activeId = slot.tabs[0].id;
    }
  }
  applyVisibility(slot);
  pushSlot(slot);
  return tabInfo(slot);
});
ipcMain.handle("browser:unmount", (_e, key: string) => {
  const slot = slots.get(key);
  if (!slot) return;
  slot.visible = false;
  applyVisibility(slot);
});
ipcMain.handle("browser:destroy", (_e, key: string) => destroySlot(key));
ipcMain.on("browser:bounds", (_e, { slot: key, bounds }: { slot: string; bounds: Electron.Rectangle }) => {
  const slot = slots.get(key);
  if (!slot) return;
  slot.bounds = slotToWindow(bounds);
  applyVisibility(slot);
});
// Hiding the views for an overlay would leave the panes blank, so each visible page is photographed
// first and the renderer shows that picture until the views come back. The capture is quick, but a
// close that arrives while it runs wins, otherwise the pages would be hidden with nothing open.
let overlaySeq = 0;
let overlayFocus: Electron.WebContents | null = null;
ipcMain.handle("browser:overlay", async (_e, hidden: boolean) => {
  const seq = ++overlaySeq;
  if (hidden === overlayHidden) return;
  if (hidden) {
    const focused = webContents.getFocusedWebContents();
    overlayFocus = focused && focused !== win?.webContents ? focused : null;
    const shots = await Promise.all([...slots.values()].filter((s) => s.visible).map(async (s) => {
      const t = activeTab(s);
      if (!t || t.view.webContents.isDestroyed()) return null;
      const img = await Promise.race([
        t.view.webContents.capturePage().catch(() => null),
        new Promise<null>((r) => setTimeout(() => r(null), 150)),
      ]);
      return img && !img.isEmpty() ? { slot: s.key, data: `data:image/jpeg;base64,${img.toJPEG(80).toString("base64")}` } : null;
    }));
    if (seq !== overlaySeq) return;
    for (const shot of shots) if (shot) send("browser:frozen", shot);
  }
  overlayHidden = hidden;
  for (const s of slots.values()) applyVisibility(s);
  if (!hidden) {
    send("browser:frozen", { slot: null, data: null });
    // The page that had the keyboard gets it back, unless the overlay left the shell with focus.
    const f = overlayFocus;
    overlayFocus = null;
    if (f && !f.isDestroyed() && win && win.contentView.children.some((v) => (v as WebContentsView).webContents === f) && webContents.getFocusedWebContents() !== win.webContents) f.focus();
  }
});
ipcMain.handle("browser:focus", (_e, key: string) => {
  const slot = slots.get(key);
  const tab = slot && activeTab(slot);
  if (tab && !tab.view.webContents.isDestroyed()) tab.view.webContents.focus();
});
ipcMain.handle("browser:closeTab", (_e, { slot: key, tabId }: { slot: string; tabId: string }) => {
  const slot = slots.get(key);
  if (slot) closeTab(slot, tabId);
});
ipcMain.handle("browser:navigate", (_e, { slot: key, url }: { slot: string; url: string }) => {
  const slot = slots.get(key);
  const tab = slot && activeTab(slot);
  if (tab) tab.view.webContents.loadURL(normalizeUrl(url));
  else if (slot) openTab(slot, url, true);
});
ipcMain.handle("browser:action", (_e, { slot: key, action }: { slot: string; action: string }) => {
  const slot = slots.get(key);
  const tab = slot && activeTab(slot);
  if (!tab) return;
  const wc = tab.view.webContents;
  if (action === "back" && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
  if (action === "forward" && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
  if (action === "reload") wc.reload();
  if (action === "devtools") wc.openDevTools({ mode: "detach" });
  if (action === "shield") {
    adblock.toggle(wc.getURL());
    wc.reload();
    pushSlot(slot!);
  }
});
// The active tab's address, title and visible text, sent along with a message when the agent sees the browser.
async function pageText(key: string) {
  const slot = slots.get(key);
  const tab = slot && activeTab(slot);
  if (!tab) return null;
  const wc = tab.view.webContents;
  const text: string = await wc.executeJavaScript("document.body ? document.body.innerText.slice(0, 12000) : ''", true).catch(() => "");
  return { url: wc.getURL(), title: wc.getTitle(), text };
}
ipcMain.handle("tv:list", (_e, scan: boolean) => listTvs(stateDir, !!scan));
ipcMain.handle("tv:forget", (_e, id: string) => forgetTv(stateDir, String(id)));
ipcMain.handle("tv:add", (_e, ip: string) => addTvByIp(stateDir, String(ip)));
ipcMain.handle("tv:send", async (e, { slot: key, tvId }: { slot: string; tvId: string | null }) => {
  const slot = slots.get(key);
  const tab = slot && activeTab(slot);
  if (!tab) return { ok: false, error: "No page to send" };
  const wc = tab.view.webContents;
  const status = (msg: string) => { if (!e.sender.isDestroyed()) e.sender.send("tv:status", { slot: key, msg }); };
  // Where the main video is up to, so the TV continues from there.
  const seconds = () => wc.executeJavaScript(
    "(function(){ var v = Array.prototype.slice.call(document.querySelectorAll('video')).sort(function(a, b){ return b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight; })[0]; return v && v.currentTime > 0 ? v.currentTime : null; })()",
    true,
  ).catch(() => null);
  const r = await sendToTv(stateDir, tvId || null, { url: wc.getURL(), seconds }, status);
  // Playing in two places at once is never wanted, so pause the page here once the TV has it.
  if (r.ok && !wc.isDestroyed()) wc.executeJavaScript("document.querySelectorAll('video, audio').forEach(function(m){ try { m.pause(); } catch (e) {} })", true).catch(() => {});
  return r;
});
// ---- browser tools for Claude ----
let toolBridge: { port: number; token: string } | null = null;
// In Relay every browser tab is its own pane (slot) holding one page, keyed "<taskId>:<tabId>".
// Claude works in the tab it last opened or switched to while that tab is on screen, else the one the user sees.
const agentSlot = new Map<string, string>();
const projectSlots = (taskId: string) => [...slots.values()].filter((s) => s.key.startsWith(`${taskId}:`) && s.tabs.length);
function slotForTask(taskId: string): Slot | null {
  const mine = projectSlots(taskId);
  const pref = mine.find((s) => s.key === agentSlot.get(taskId));
  return (pref?.visible && pref) || mine.find((x) => x.visible) || pref || mine[0] || null;
}
function targetForTask(taskId: string): Target | null {
  const s = slotForTask(taskId);
  const tab = s && activeTab(s);
  return tab ? { view: tab.view, bounds: s.bounds, consoleLog: tab.consoleLog, slotKey: s.key } : null;
}
function waitForLoad(wc: Electron.WebContents, ms = 15000): Promise<void> {
  if (!wc.isLoading()) return Promise.resolve();
  return new Promise((ok) => {
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      wc.removeListener("did-stop-loading", done);
      ok();
    }
    wc.once("did-stop-loading", done);
  });
}
const slotTabId = (key: string) => key.slice(key.indexOf(":") + 1);
function describeTabs(taskId: string) {
  const cur = slotForTask(taskId);
  return projectSlots(taskId).map((s) => {
    const wc = activeTab(s)!.view.webContents;
    const flags = [s === cur ? "active, browser tools act here" : "", s.visible ? "on screen" : ""].filter(Boolean).join(", ");
    return `${s === cur ? "* " : "  "}[${slotTabId(s.key)}] ${wc.getTitle() || "(untitled)"} | ${wc.getURL()}${flags ? `  (${flags})` : ""}`;
  }).join("\n");
}
async function tabTool(taskId: string, name: string, args: any): Promise<string> {
  if (!state.tasks.some((t) => t.id === taskId)) return "Error: Unknown project.";
  const from = slotForTask(taskId);
  if (name === "browser_tabs") return from ? `Browser tabs in this project:\n${describeTabs(taskId)}` : "No browser tabs are open in this project. Open one with browser_new_tab.";
  if (name === "browser_new_tab") {
    const url = String(args.url || "").trim();
    if (!url) return "Error: Give a url.";
    const tabId = Math.random().toString(36).slice(2, 8);
    const slot = getSlot(`${taskId}:${tabId}`);
    const tab = openTab(slot, normalizeUrl(url), true);
    // The renderer turns the slot into a Relay tab next to the one Claude was using.
    send("browser:agent", { taskId, op: "open", tabId, url: normalizeUrl(url), activate: !args.background, near: from ? slotTabId(from.key) : null, keep: args.keep });
    if (!args.background || !from) agentSlot.set(taskId, slot.key);
    await waitForLoad(tab.view.webContents);
    const wc = tab.view.webContents;
    return `Opened tab [${tabId}]${args.background ? " in the background" : " and switched to it; browser tools now act on it"}: ${wc.getTitle() || "(untitled)"} | ${wc.getURL()}\n\nAll tabs:\n${describeTabs(taskId)}`;
  }
  const id = String(args.id || args.tab || args.tab_id || "").replace(/^\[|\]$/g, "");
  const slot = slots.get(`${taskId}:${id}`);
  if (!slot || !slot.tabs.length) return `Error: No tab [${id}]. Tabs:\n${describeTabs(taskId)}`;
  if (name === "browser_switch_tab") {
    agentSlot.set(taskId, slot.key);
    send("browser:agent", { taskId, op: "activate", tabId: id });
    const wc = activeTab(slot)!.view.webContents;
    return `Switched to [${id}]: ${wc.getTitle()} | ${wc.getURL()}`;
  }
  if (name === "browser_close_tab") {
    if (projectSlots(taskId).length === 1) return "Error: That is the only browser tab in this project; navigate it instead of closing it.";
    send("browser:agent", { taskId, op: "close", tabId: id });
    destroySlot(slot.key);
    if (agentSlot.get(taskId) === slot.key) agentSlot.delete(taskId);
    return `Closed [${id}]. Tabs now:\n${describeTabs(taskId)}`;
  }
  return "Error: Unknown tab tool.";
}

// ---- bookmarks: the browser's star, sharing the start page's library ----
const pageOf = (key: string) => {
  const slot = slots.get(key);
  const tab = slot && activeTab(slot);
  const wc = tab && !tab.view.webContents.isDestroyed() ? tab.view.webContents : null;
  return wc ? { url: wc.getURL(), title: wc.getTitle() } : null;
};
ipcMain.handle("bookmarks:state", (_e, key: string) => {
  const page = pageOf(key);
  if (!page) return null;
  const st = startPage.bookmarkState(page.url);
  return { ...st, title: st.title || page.title };
});
ipcMain.handle("bookmarks:save", async (_e, key: string, p: { title?: string; folderId?: string; folderName?: string; pin?: boolean }) => {
  const page = pageOf(key);
  if (!page) return null;
  await startPage.addBookmark({ url: page.url, title: p?.title || page.title, folderId: p?.folderId, folderName: p?.folderName, pin: p?.pin });
  return startPage.bookmarkState(page.url);
});
ipcMain.handle("bookmarks:remove", async (_e, key: string) => {
  const page = pageOf(key);
  if (!page) return null;
  await startPage.removeBookmark(page.url);
  return startPage.bookmarkState(page.url);
});

// ---- passwords ----
ipcMain.handle("logins:import", async (_e, csvPath?: string) => {
  if (!csvPath) {
    if (!win) return null;
    const r = await dialog.showOpenDialog(win, { title: "Import passwords from a CSV export", properties: ["openFile"], filters: [{ name: "CSV", extensions: ["csv"] }] });
    if (r.canceled || !r.filePaths[0]) return null;
    csvPath = r.filePaths[0];
  }
  return { ...(await importCsv(csvPath)), encrypted: await loginsEncrypted() };
});
ipcMain.handle("logins:count", () => loginCount());
ipcMain.handle("logins:for", (_e, key: string) => {
  const slot = slots.get(key);
  const tab = slot && activeTab(slot);
  return tab ? loginsFor(tab.view.webContents.getURL()) : [];
});
ipcMain.handle("logins:fill", async (_e, { slot: key, id }: { slot: string; id: string }) => {
  const slot = slots.get(key);
  const tab = slot && activeTab(slot);
  const l = loginById(id);
  if (!tab || !l) return { user: false, password: false };
  if (!sameSite(tab.view.webContents.getURL(), l.origin)) return { user: false, password: false, refused: true };
  return tab.view.webContents.executeJavaScript(fillScript(l.username, l.password), true).catch(() => ({ user: false, password: false }));
});
ipcMain.handle("browser:inspect", async (_e, { slot: key, on }: { slot: string; on: boolean }) => {
  const slot = slots.get(key);
  const tab = slot && activeTab(slot);
  if (!tab) return false;
  await tab.view.webContents.executeJavaScript(inspectScript(on), true).catch(() => {});
  return true;
});
function round(b: Electron.Rectangle): Electron.Rectangle {
  return { x: Math.round(b.x), y: Math.round(b.y), width: Math.max(0, Math.round(b.width)), height: Math.max(0, Math.round(b.height)) };
}
// The shell measures slots in its own CSS pixels. When the shell page is zoomed (View > Zoom In/Out),
// those differ from window coordinates, so scale by the shell zoom or the browser view lands offset
// and clipped.
function slotToWindow(b: Electron.Rectangle): Electron.Rectangle {
  const z = win && !win.isDestroyed() ? win.webContents.getZoomFactor() || 1 : 1;
  return round({ x: b.x * z, y: b.y * z, width: b.width * z, height: b.height * z });
}

// ---- tasks ----
function ensureDefaultTask() {
  if (state.tasks.length) return;
  const task: Task = { id: id(), name: "Home", cwd: os.homedir(), url: "relay://start", createdAt: Date.now() };
  state.tasks.push(task);
  state.activeTaskId = task.id;
  saveState();
}
ipcMain.handle("tasks:list", () => {
  ensureDefaultTask();
  return state;
});
ipcMain.handle("tasks:create", async (_e, input: { name: string; cwd: string; worktree: boolean; url?: string }) => {
  let cwd = (input.cwd || "").trim().replace(/^~(?=$|\/)/, os.homedir()) || os.homedir();
  if (!existsSync(cwd)) throw new Error(`Folder does not exist: ${cwd}`);
  const slug = input.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "") || "task";
  if (input.worktree) {
    const root = (await run("git", ["rev-parse", "--show-toplevel"], cwd)).trim();
    const wtDir = path.join(path.dirname(root), `${path.basename(root)}.worktrees`, slug);
    if (!existsSync(wtDir)) {
      await run("git", ["worktree", "add", "-b", `relay/${slug}`, wtDir], root).catch(async (err) => {
        if (/already exists/.test(String(err))) await run("git", ["worktree", "add", wtDir, `relay/${slug}`], root);
        else throw err;
      });
    }
    cwd = wtDir;
  }
  const task: Task = { id: id(), name: input.name, cwd, url: input.url || "http://localhost:3000", createdAt: Date.now() };
  state.tasks.push(task);
  state.activeTaskId = task.id;
  saveState();
  return task;
});
ipcMain.handle("tasks:delete", (_e, taskId: string) => {
  for (const key of [...slots.keys()]) if (key.startsWith(`${taskId}:`)) destroySlot(key);
  for (const [k, p] of ptys) if (k.startsWith(`${taskId}:`)) {
    p.kill();
    ptys.delete(k);
  }
  for (const [conv, tid] of [...agentTask]) if (tid === taskId) {
    endConversation(conv);
    agentTask.delete(conv);
  }
  swarms?.closeProject(taskId).catch((e) => console.error(`[swarm] ${e.message}`));
  // Relay's own copies of the project's conversations (Cursor transcripts, fork snapshots) go with it.
  const gone = state.tasks.find((t) => t.id === taskId);
  if (gone) for (const conv of new Set([taskId, ...Object.keys(gone.sessions || {}), ...Object.keys(gone.providers || {}), ...Object.keys(gone.forks || {})])) dropRelayTranscript(conv);
  state.tasks = state.tasks.filter((t) => t.id !== taskId);
  if (state.activeTaskId === taskId) state.activeTaskId = state.tasks[0]?.id;
  saveState();
  ensureDefaultTask();
  return state;
});
ipcMain.handle("tasks:rename", (_e, taskId: string, name: string) => {
  const task = state.tasks.find((t) => t.id === taskId);
  const clean = String(name || "").replace(/\s+/g, " ").trim().slice(0, 80);
  if (task && clean) {
    task.name = clean;
    saveState();
  }
  return state;
});
// ---- links from other apps ----
// Relay registers for http and https (see the package script), so it can be the system browser. A link opened from
// another app, or a URL passed on the command line, lands in a new tab of the Home project, which is created with ~ as
// its folder when there is none. URLs that arrive before the shell has booted wait for it.
const pendingUrls: string[] = [];
let shellReady = false;
function homeTask(): Task {
  const home = os.homedir();
  const named = state.tasks.filter((t) => t.name.trim().toLowerCase() === "home");
  let task = named.find((t) => t.cwd === home) || named[0];
  if (!task) {
    task = { id: id(), name: "Home", cwd: home, url: "relay://start", createdAt: Date.now() };
    state.tasks.push(task);
  }
  return task;
}
function isOpenableUrl(u: string) {
  return /^(https?|file):/i.test(u);
}
function openFromOutside(url: string) {
  if (!isOpenableUrl(url)) return;
  if (!shellReady || !win || win.isDestroyed()) {
    pendingUrls.push(url);
    return;
  }
  const task = homeTask();
  state.activeTaskId = task.id;
  saveState();
  send("shell:openUrl", { taskId: task.id, url });
  if (win.isMinimized()) win.restore();
  win.show();
  app.focus({ steal: true });
}
function flushPendingUrls() {
  for (const u of pendingUrls.splice(0)) openFromOutside(u);
}
// Registered before ready, because macOS delivers the link that launched the app before the window exists.
app.on("open-url", (e, url) => {
  e.preventDefault();
  openFromOutside(url);
});
ipcMain.handle("shell:ready", () => {
  shellReady = true;
  flushPendingUrls();
});
// Only the packaged app holds the single instance lock. The dev copy shares its profile folder with the installed
// app, so a lock there would make `npm run dev` quit whenever Relay.app is running.
if (app.isPackaged) {
  if (!app.requestSingleInstanceLock()) app.quit();
  else app.on("second-instance", (_e, argv) => {
    const urls = argv.slice(1).filter(isOpenableUrl);
    if (urls.length) urls.forEach(openFromOutside);
    else if (win && !win.isDestroyed()) (win.isMinimized() && win.restore(), win.show(), win.focus());
  });
}
for (const a of process.argv.slice(1)) if (isOpenableUrl(a)) pendingUrls.push(a);
ipcMain.handle("tasks:select", (_e, taskId: string | null) => {
  state.activeTaskId = taskId || undefined;
  saveState();
  timeTracker?.tick();
});
ipcMain.handle("dialog:pickFolder", async () => {
  if (!win) return null;
  const r = await dialog.showOpenDialog(win, { properties: ["openDirectory", "createDirectory"], defaultPath: os.homedir() });
  return r.canceled ? null : r.filePaths[0];
});

// ---- terminals: keyed by `${taskId}:${paneId}` ----
ipcMain.handle("term:open", (_e, { key, taskId, cols, rows }: { key: string; taskId: string; cols: number; rows: number }) => {
  if (ptys.has(key)) return true;
  const task = state.tasks.find((t) => t.id === taskId);
  if (!task) return false;
  if (!existsSync(task.cwd)) {
    send("term:data", { key, data: `\x1b[31mFolder does not exist: ${task.cwd}\x1b[0m\r\n` });
    return false;
  }
  const shellPath = process.env.SHELL || "/bin/zsh";
  const p = pty.spawn(shellPath, ["-l"], {
    name: "xterm-256color",
    cols,
    rows,
    cwd: task.cwd,
    env: { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor", RELAY_TASK: task.name },
  });
  p.onData((d) => send("term:data", { key, data: d }));
  p.onExit(() => {
    ptys.delete(key);
    send("term:exit", { key });
  });
  ptys.set(key, p);
  return true;
});
ipcMain.on("term:write", (_e, { key, data }: { key: string; data: string }) => ptys.get(key)?.write(data));
ipcMain.on("term:resize", (_e, { key, cols, rows }: { key: string; cols: number; rows: number }) => {
  try {
    ptys.get(key)?.resize(Math.max(2, cols), Math.max(1, rows));
  } catch {}
});
ipcMain.handle("term:close", (_e, key: string) => {
  ptys.get(key)?.kill();
  ptys.delete(key);
});

// ---- agent: Claude Code headless, one long lived process per conversation, fed turns as stream-json on stdin ----
// How Relay asks an agent to work: its browser tools, the design canvas, previews and what the chat can show.
// Claude Code gets it as a system prompt; Cursor, which has no such flag, gets it at the top of a conversation's first message.
const RELAY_PROMPT =
      "You are running inside Relay, a desktop app that has its own browser next to you. The user's browser tab is available through the mcp__relay__browser_* tools. " +
      "When the user asks you to do anything on a website or in a web app (Figma, Linear, a dashboard, their localhost app), do it in that tab with those tools: call browser_snapshot first to see the page as a tree of elements with [ref] numbers, then act with browser_click, browser_type, browser_fill, browser_select and browser_press using those refs. " +
      "Every action waits for the page to settle and reports what appeared or disappeared, so act on that instead of re-snapshotting after each step; take a fresh browser_snapshot when the report says the page changed or you need refs for new elements. Refs stay stable while an element is on the page. " +
      "You can open more tabs in the same pane with browser_new_tab (it becomes the active tab), list them with browser_tabs, and move between them with browser_switch_tab; close only tabs you opened with browser_close_tab. Prefer a new tab over navigating away from a page the user is on. " +
      "Use browser_fill for forms with several fields, browser_upload for file inputs, browser_text to read long content, and browser_wait with text or selector when something is loading. " +
      "For canvas apps like Figma, rely on browser_screenshot and browser_click_at, and keyboard shortcuts via browser_press. When you need to see the result of an action (a navigate, click or keypress), pass screenshot: true to that action instead of calling browser_screenshot after it, and check layout facts like overflow or sizes with browser_eval rather than a screenshot. Native alerts and confirms are answered automatically and reported to you. " +
      "DESIGNS. When the user asks for a design, mockup, UI, screens, logo directions or any visual exploration, make a design canvas, like Figma, not a plain web page. A canvas is ONE JSON file named design/<short-slug>.design.json in the project (create the design folder if needed), shaped as " +
      '{"title":"Name","pages":[{"id":"p1","name":"Round 1"},{"id":"p2","name":"Earlier"}],"artboards":[{"id":"home","name":"Home","page":"p1","x":0,"y":0,"width":1440,"height":900,"html":"<!doctype html>..."}],"notes":[{"id":"intro","page":"p1","x":0,"y":-170,"width":640,"text":"Heading\nWhat this board shows and what you recommend."}]}. ' +
      "Use pages to group a design into rounds, directions or flows (put old rounds on their own page instead of deleting them); every artboard and note takes a page id, and a design with one page can omit pages. Add a note above each page that says what it shows and your recommendation. The viewer lets the user switch pages, drag artboards by their title and zoom, so do not build any of that. " +
      "Each artboard is a complete, self contained HTML document (inline CSS, no build step; web fonts from Google Fonts are fine) rendered in its own frame at exactly its width and height. Lay artboards out on the board with x and y, leaving about 120px between them, and put related screens or variants side by side (for example light and dark, or direction A, B and C) so the user can compare them. Give each artboard a clear name. Make the designs polished and specific, with real copy, real hierarchy and spacing, not placeholders. " +
      "The viewer pans, zooms, selects and fits the artboards by itself; never build that yourself. " +
      "The user can also edit the canvas by hand, like Figma: a layers panel built from each artboard's DOM, an inspector for position, size, fill, stroke, type and text, rectangle and text tools, color swaps, and artboard moves, all saved straight back into the same .design.json. So always re-read the file before editing it, keep their hand edits (inline styles, a translate, data-name and data-locked attributes) unless asked to change them, and write artboards as plain HTML and SVG without scripts, since an artboard with scripts can only be viewed, not edited by hand. Give important elements a data-name so they read well in the layers panel. " +
      "ONE FILE PER DESIGN: when the user asks for changes to a design you already made, edit the SAME .design.json in place (change, add or remove artboards inside it, keep the ids of the artboards you keep). Never create a v2, copy or new file for a revision. Before making a new design, list the design folder; only start a new file for a genuinely new design. " +
      "ALWAYS OPEN IT: after every create or edit of a design file, call open_preview with its path. It opens in a tab, or focuses the tab already showing it, and updates live. " +
      "For other deliverables (a document or a single page) call open_preview with the .md or .html file the same way. " +
      "This chat renders a fenced mermaid code block as a diagram and shows any image file (png, jpg, gif, webp, svg) you write or mention by path as a thumbnail, so for diagrams write mermaid, for a simple SVG put the markup in a fenced svg code block and it is drawn right there, and for logos, charts and other pictures save an image file and state its full path in your reply. Never tell the user that this chat cannot show images or SVG. " +
      "Never use Playwright, Puppeteer, Chrome extensions, curl to fetch the page, or open any other browser, and never say you cannot access the browser. Ask the user to log in only if the page shows a login screen. " +
      ASK_PROMPT;
// Relay's own MCP server for a project: browser tools and open_preview, talking back to this app over the tool bridge.
// key tells the bridge which agent is calling, for the swarm tools; tools replaces the browser tools (see swarm.ts).
function relayMcpServer(taskId: string, key = "", tools: unknown[] = TOOL_DEFS) {
  if (!toolBridge) return null;
  return {
    command: process.execPath,
    args: [path.join(__dirname, "mcp-server.js")],
    env: { ELECTRON_RUN_AS_NODE: "1", RELAY_PORT: String(toolBridge.port), RELAY_TOKEN: toolBridge.token, RELAY_TASK: taskId, RELAY_KEY: key, RELAY_TOOLS: JSON.stringify(tools) },
  };
}
// The Cursor CLI takes MCP servers only from ~/.cursor/mcp.json, the project, or a plugin. Relay hands it a small plugin
// of its own under ~/.relay (passed with --plugin-dir), so nothing is written into the project or the user's Cursor
// settings, and the bridge token stays in Relay's folder. Cursor names its tools plugin-Relay-relay.
function cursorPluginFor(taskId: string, name = taskId, key = "", tools: unknown[] = TOOL_DEFS): string | null {
  const relay = relayMcpServer(taskId, key, tools);
  if (!relay) return null;
  const dir = path.join(stateDir, "cursor", name.replace(/[^A-Za-z0-9_-]/g, "_"));
  mkdirSync(path.join(dir, ".cursor-plugin"), { recursive: true, mode: 0o700 });
  writeFileSync(path.join(dir, ".cursor-plugin", "plugin.json"), JSON.stringify({ name: "relay", displayName: "Relay", version: "1.0.0", description: "Relay's browser tools and previews", mcpServers: "./.mcp.json" }, null, 2));
  writeFileSync(path.join(dir, ".mcp.json"), JSON.stringify({ mcpServers: { relay } }, null, 2), { mode: 0o600 });
  return dir;
}
// Every model the signed in Cursor account offers, from `agent --list-models`, kept for ten minutes.
let cursorModelCache: { at: number; list: { id: string; label: string }[] } | null = null;
async function cursorModels(): Promise<{ id: string; label: string }[]> {
  if (cursorModelCache && Date.now() - cursorModelCache.at < 10 * 60 * 1000) return cursorModelCache.list;
  const bin = findCursor();
  if (!bin) return [];
  const out: string = await new Promise((resolve) => execFile(bin, ["--list-models"], { timeout: 30000, maxBuffer: 4 * 1024 * 1024 }, (_err, stdout) => resolve(String(stdout || ""))));
  const list: { id: string; label: string }[] = [];
  for (const line of out.split("\n")) {
    const m = /^\s*([A-Za-z0-9._\[\]=,-]+) - (.+?)\s*$/.exec(line.replace(/\u001b\[[0-9;]*m/g, ""));
    if (m) list.push({ id: m[1], label: m[2].replace(/[\u200b\u200c\u200d]/g, "").replace(/\((default|current)\)/g, "").replace(/\s+/g, " ").trim() });
  }
  if (list.length) cursorModelCache = { at: Date.now(), list };
  return list;
}
// What the agent gets for a message: the text, then the open browser tab, a picked element and pasted images.
async function buildPrompt(text: string, browserSlot?: string, context?: string, images?: string[], readOnly = false) {
  let prompt = text;
  if (browserSlot) {
    const cap = await pageText(browserSlot);
    if (cap) {
      prompt =
        `${text}\n\n<browser_tab url="${cap.url}" title="${cap.title.replace(/"/g, "'")}">\n` +
        (readOnly ? `This is the tab the user is looking at.\n` : `This is the tab the user is looking at. Call browser_screenshot if you need to see it.\n`) +
        `Visible text:\n${cap.text}\n</browser_tab>`;
    }
  }
  if (context) prompt += `\n\n${context}`;
  if (images?.length) prompt += `\n\nThe user attached ${images.length === 1 ? "an image" : "images"}. View ${images.length === 1 ? "it" : "them"} with the Read tool:\n${images.map((f) => `- ${f}`).join("\n")}`;
  return prompt;
}
// The model a conversation last used, so a message from Relay goes to the same one.
const leadModel = new Map<string, string>();
type SendInput = { taskId: string; text: string; browserSlot?: string; context?: string; conv?: string; images?: string[]; model?: string; provider?: string; wake?: string };
ipcMain.handle("agent:send", (_e, input: SendInput) => sendToAgent({ ...input, wake: undefined }));
// wake: the message is Relay's own, about the conversation's workers (see swarm.ts), and holds the line shown in the chat.
async function sendToAgent({ taskId, text, browserSlot, context, conv: convIn, images, model, provider, wake }: SendInput): Promise<{ ok: boolean; error?: string }> {
  const conv = convIn || taskId;
  const task = state.tasks.find((t) => t.id === taskId);
  if (!task) return { ok: false, error: "no task" };
  const now = agents.get(conv);
  // The user's message can cross one from Relay. Claude Code takes it from stdin and answers it next.
  const crossing = !wake && !!now?.busy && !!now.wake && !!now.child.stdin?.writable;
  if (now?.busy && !crossing) return { ok: false, error: "The agent is already working in this conversation" };
  if (!wake && provider !== "cursor" && swarms) {
    const extra = swarms.contextFor(conv, text);
    if (extra) context = [context, extra].filter(Boolean).join("\n\n");
  }
  const basePrompt = await buildPrompt(text, browserSlot, context, images);
  // A conversation belongs to one agent. The other one cannot pick up its session, so it is refused rather than started afresh.
  const want: "claude" | "cursor" = provider === "cursor" ? "cursor" : "claude";
  const bound = providerFor(task, conv);
  if (sessionFor(task, conv) && bound !== want) return { ok: false, error: `This conversation is with ${bound === "cursor" ? "Cursor" : "Claude Code"}. Start a new conversation to use ${want === "cursor" ? "Cursor" : "Claude Code"}.` };
  // A fork is named by its first own message, kept here so its parent can list it before the fork's tab is opened.
  const named = task.forks?.[conv];
  if (named && !named.title) {
    // Like the tab title: a quoted selection is skipped when the message says more.
    const own = text.split("\n").filter((l) => !/^\s*>/.test(l)).join(" ").trim();
    named.title = (own || text.replace(/^\s*>\s?/gm, "")).replace(/\s+/g, " ").trim().slice(0, 22);
    saveState();
  }
  // A fork that has not run yet: native when Claude continues a Claude parent, otherwise a handoff.
  const pendingFork = !sessionFor(task, conv) && !(want === "cursor" && readRelayTranscript(conv).length) ? task.forks?.[conv] : undefined;
  if (pendingFork) {
    pendingFork.mode = want === "claude" && pendingFork.session && !pendingFork.parentProvider ? "native" : "handoff";
    saveState();
  }
  const handoff = pendingFork?.mode === "handoff" ? handoffText(conv, pendingFork) : "";
  const prompt = handoff ? await buildPrompt(text, browserSlot, [handoff, context].filter(Boolean).join("\n\n"), images) : basePrompt;
  const userMsg = JSON.stringify({ type: "user", message: { role: "user", content: prompt } }) + "\n";
  const wantModel = model && /^[A-Za-z0-9._\[\]=,-]{1,80}$/.test(model) ? model : "";
  if (want === "cursor") return startCursorTurn(task, conv, text, prompt, wantModel);
  leadModel.set(conv, wantModel);
  if (crossing && agents.get(conv) === now && now?.busy) {
    now.child.stdin!.write(userMsg);
    return { ok: true };
  }
  const live = agents.get(conv);
  // A different model needs a fresh process; the session carries over through --resume. So does a swarm starting or
  // ending, which puts the process in or out of its sandbox.
  const stamp = swarms?.leadStamp(conv) || "";
  if (live && (live.model !== wantModel || (live.swarm || "") !== stamp)) stopAgent(conv);
  const running = agents.get(conv);
  if (running && running.child.stdin?.writable) {
    clearTimeout(running.idleTimer);
    running.busy = true;
    running.wake = !!wake;
    send("agent:status", { taskId, conv, status: "running" });
    running.child.stdin.write(userMsg);
    return { ok: true };
  }
  if (running) stopAgent(conv);
  // Print mode has no way to answer a permission prompt, so anything not pre-approved is denied outright.
  // Relay is the user's own desktop agent, so approve everything; the browser tool blocklist below still applies.
  const args = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--permission-mode", "bypassPermissions"];
  if (toolBridge) {
    const canSwarm = !!swarms;
    const mcpConfig = path.join(stateDir, `mcp-${conv}.json`);
    writeFileSync(mcpConfig, JSON.stringify({ mcpServers: { relay: canSwarm ? relayMcpServer(taskId, swarms!.leadKey(taskId, conv), [...TOOL_DEFS, ASK_TOOL, ...swarms!.leadTools])! : relayMcpServer(taskId, "", [...TOOL_DEFS, ASK_TOOL])! } }), { mode: 0o600 });
    if (canSwarm) args.push("--settings", swarms!.leadSettings(conv));
    // Not strict: the user's own MCP servers (~/.claude.json, project .mcp.json, claude.ai connectors) load alongside relay.
    args.push("--mcp-config", mcpConfig);
    args.push("--allowedTools", "mcp__relay");
    args.push("--disallowedTools", "mcp__playwright", "mcp__claude-in-chrome", "mcp__puppeteer", "mcp__chrome-devtools");
    args.push("--append-system-prompt", canSwarm ? `${RELAY_PROMPT} ${LEAD_PROMPT}` : RELAY_PROMPT);
  }
  if (wantModel) args.push("--model", wantModel);
  const resumeId = conv === taskId ? task.sessionId : task.sessions?.[conv];
  // A native fork starts as a copy of its parent cut at the chosen reply, under a new session id.
  if (resumeId) args.push("--resume", resumeId);
  else if (pendingFork?.mode === "native") args.push("--resume", pendingFork.session, "--resume-session-at", pendingFork.at, "--fork-session");
  if (!existsSync(task.cwd)) {
    send("agent:event", { taskId, conv, ev: { type: "error", text: `This project's folder does not exist: ${task.cwd}. Close the project and open the folder again.` } });
    send("agent:status", { taskId, conv, status: "needs-you" });
    return { ok: false, error: "folder missing" };
  }
  const claudeBin = findClaude();
  if (!claudeBin) {
    send("agent:event", { taskId, conv, ev: { type: "error", text: "Claude Code is not installed, or not on your PATH. Install it with: npm install -g @anthropic-ai/claude-code" } });
    send("agent:status", { taskId, conv, status: "needs-you" });
    return { ok: false, error: "claude not found" };
  }
  if (task.providers?.[conv]) {
    delete task.providers[conv];
    saveState();
  }
  const box = stamp ? await swarms!.leadBox(conv) : null;
  const [bin, binArgs] = box ? boxed(box, claudeBin, args) : [claudeBin, args];
  const child = spawn(bin, binArgs, { cwd: task.cwd, env: { ...process.env, ...ownerEnv(conv) }, stdio: ["pipe", "pipe", "pipe"] });
  const agent: Agent = { child, model: wantModel, busy: true, swarm: stamp, wake: !!wake };
  agents.set(conv, agent);
  agentTask.set(conv, taskId);
  const current = () => agents.get(conv) === agent;
  const finishTurn = () => {
    agent.busy = false;
    clearTimeout(agent.cancelTimer);
    clearTimeout(agent.idleTimer);
    const drop = () => {
      if (!current() || agent.busy) return;
      // Work it started in the background would end with it.
      if (agent.background?.size) agent.idleTimer = setTimeout(drop, AGENT_IDLE_MS);
      else stopAgent(conv);
    };
    agent.idleTimer = setTimeout(drop, AGENT_IDLE_MS);
    send("agent:status", { taskId, conv, status: "needs-you" });
    swarms?.leadIdle(conv);
  };
  child.stdin!.on("error", () => {});
  child.stdin!.write(userMsg);
  send("agent:status", { taskId, conv, status: "running" });
  let buf = "";
  child.stdout!.on("data", (chunk) => {
    if (!current()) return;
    buf += chunk.toString();
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      try {
        const ev = JSON.parse(line);
        if (ev.type === "control_response" || ev.type === "control_request") continue;
        if (ev.type === "system" && ev.subtype === "init" && ev.session_id) {
          (convSessionIds.get(conv) || convSessionIds.set(conv, new Set()).get(conv)!).add(ev.session_id);
          if (conv === taskId) task.sessionId = ev.session_id;
          else (task.sessions ||= {})[conv] = ev.session_id;
          saveState();
        }
        if (ev.type === "system" && ev.task_id) {
          if (ev.subtype === "task_started") (agent.background ||= new Set()).add(ev.task_id);
          else if (ev.subtype === "task_notification" || (ev.subtype === "task_updated" && ev.patch?.status && ev.patch.status !== "running")) agent.background?.delete(ev.task_id);
        }
        // Between turns Claude can start one on its own, for example when a background task finishes.
        if (!agent.busy && ev.type === "assistant") {
          agent.busy = true;
          clearTimeout(agent.idleTimer);
          send("agent:status", { taskId, conv, status: "running" });
        }
        send("agent:event", { taskId, conv, ev });
        swarms?.leadEvent(conv, ev);
        if (ev.type === "result") finishTurn();
      } catch {
        send("agent:event", { taskId, conv, ev: { type: "raw", text: line } });
      }
    }
  });
  let errBuf = "";
  child.stderr!.on("data", (c) => (errBuf = (errBuf + c.toString()).slice(-8000)));
  child.on("error", (err) => {
    if (!current()) return;
    stopAgent(conv);
    send("agent:event", { taskId, conv, ev: { type: "error", text: `Could not start claude: ${err.message}` } });
    send("agent:status", { taskId, conv, status: "needs-you" });
  });
  child.on("exit", (code) => {
    if (!current()) return;
    const wasBusy = agent.busy;
    stopAgent(conv);
    // --resume-session-at is not in claude --help, so an older or newer Claude Code may not know it.
    const noForkFlag = pendingFork?.mode === "native" && /unknown option.*resume-session-at|resume-session-at.*(unknown|not supported)/i.test(errBuf);
    if (wasBusy && code && code !== 0) send("agent:event", { taskId, conv, ev: { type: "error", text: noForkFlag ? "This version of Claude Code cannot fork a conversation (it does not know --resume-session-at). Update Claude Code, or start a new conversation." : errBuf.trim() || `claude exited ${code}` } });
    if (wasBusy) send("agent:status", { taskId, conv, status: "needs-you" });
    if (wasBusy) swarms?.leadIdle(conv);
  });
  return { ok: true };
}
// ---- Cursor: the Cursor CLI in print mode, one process per turn, resumed by chat id ----
// Its events are close cousins of Claude Code's. They are translated here into the shapes the renderer already draws:
// assistant text and tool_use blocks, user tool_result blocks, stream_event deltas and a result. Thinking and the
// echoed prompt are dropped. Cursor keeps its own chat on its servers, so Relay writes a small transcript of its own
// for reopening the tab later.
const CURSOR_TOOL_NAMES: [RegExp, string, (a: any) => any][] = [
  [/^read/i, "Read", (a) => ({ file_path: a?.path })],
  [/^shell|^bash|^terminal/i, "Bash", (a) => ({ command: a?.command })],
  [/^write|^create/i, "Write", (a) => ({ file_path: a?.path, content: a?.contents ?? a?.content })],
  [/^edit|^strReplace|^searchReplace|^applyPatch|^multiEdit/i, "Edit", (a) => ({ file_path: a?.path, old_string: a?.oldString ?? a?.old_string, new_string: a?.newString ?? a?.new_string })],
  [/^delete|^remove/i, "Delete", (a) => ({ file_path: a?.path })],
  [/^grep|^ripgrep|^codebaseSearch|^semanticSearch/i, "Grep", (a) => ({ pattern: a?.pattern ?? a?.query })],
  [/^glob|^findFiles|^fileSearch/i, "Glob", (a) => ({ pattern: a?.pattern ?? a?.globPattern ?? a?.query })],
  [/^ls|^listDir/i, "LS", (a) => ({ path: a?.path })],
  [/^webFetch|^fetch/i, "WebFetch", (a) => ({ url: a?.url })],
  [/^webSearch|^search/i, "WebSearch", (a) => ({ query: a?.query })],
  [/^todo|^task/i, "TodoWrite", (a) => a],
];
function cursorTool(key: string, args: any): { name: string; input: any } {
  const base = key.replace(/ToolCall$/, "");
  // Cursor looks a tool's schema up before its first call; it is shown as a quiet step.
  if (/^getMcpTools/i.test(base)) return { name: "LookUpTool", input: { tool: args?.toolName, server: String(args?.server ?? "").replace(/^plugin-Relay-/, "") } };
  if (/^mcp/i.test(base)) {
    const tool = String(args?.toolName ?? args?.name ?? "tool");
    // plugin-Relay-relay is Relay's own server; servers from the user's settings come as user-<name> or plain.
    const server = String(args?.providerIdentifier ?? args?.serverIdentifier ?? args?.serverName ?? args?.server ?? "mcp").replace(/^plugin-Relay-/, "").replace(/^plugin-[^-]+-/, "").replace(/^user-/, "");
    const input = args?.args ?? args?.arguments ?? args?.input ?? {};
    return { name: `mcp__${server}__${tool}`, input: typeof input === "string" ? (() => { try { return JSON.parse(input); } catch { return { value: input }; } })() : input };
  }
  for (const [re, name, map] of CURSOR_TOOL_NAMES) if (re.test(base)) return { name, input: map(args) };
  return { name: base, input: args ?? {} };
}
function cursorToolResult(result: any): { text: string; error: boolean } {
  if (!result || typeof result !== "object") return { text: result == null ? "" : String(result), error: false };
  if (result.success !== undefined) {
    const s = result.success;
    if (s && typeof s === "object") {
      if (typeof s.content === "string") return { text: s.content, error: false };
      // MCP results: a list of content parts, text nested one level deeper than in Claude's.
      if (Array.isArray(s.content)) {
        const text = s.content.map((c: any) => (typeof c?.text === "string" ? c.text : typeof c?.text?.text === "string" ? c.text.text : c?.type === "image" ? "[image]" : JSON.stringify(c))).join("\n");
        return { text, error: !!s.isError };
      }
      if (typeof s.stdout === "string" || typeof s.stderr === "string") return { text: [s.stdout, s.stderr].filter(Boolean).join("\n"), error: !!s.exitCode };
      if (typeof s.interleavedOutput === "string") return { text: s.interleavedOutput, error: false };
    }
    return { text: typeof s === "string" ? s : JSON.stringify(s, null, 2), error: false };
  }
  const err = result.error ?? result.failure ?? result.rejected?.reason ?? result.rejected;
  if (err !== undefined) return { text: typeof err === "string" ? err : JSON.stringify(err, null, 2), error: true };
  return { text: JSON.stringify(result, null, 2), error: false };
}
const relayTranscriptsDir = path.join(stateDir, "transcripts");
const relayTranscriptFile = (conv: string) => path.join(relayTranscriptsDir, `${conv.replace(/[^A-Za-z0-9_-]/g, "_")}.jsonl`);
function appendRelayTranscript(conv: string, ev: any) {
  try {
    mkdirSync(relayTranscriptsDir, { recursive: true });
    appendFileSync(relayTranscriptFile(conv), JSON.stringify(ev) + "\n");
  } catch {}
}
function readRelayTranscript(conv: string): any[] {
  const f = relayTranscriptFile(conv);
  if (!existsSync(f)) return [];
  const out: any[] = [];
  for (const line of readFileSync(f, "utf8").split("\n")) {
    try {
      if (line) out.push(JSON.parse(line));
    } catch {}
  }
  return out;
}
function dropRelayTranscript(conv: string) {
  for (const f of [relayTranscriptFile(conv), forkSnapshotFile(conv)])
    try {
      unlinkSync(f);
    } catch {}
}
// What a fork inherited, copied when it was made: the parent's history up to the fork point, in history's event shapes.
const forkSnapshotFile = (conv: string) => path.join(relayTranscriptsDir, `${conv.replace(/[^A-Za-z0-9_-]/g, "_")}.fork.jsonl`);
function writeForkSnapshot(conv: string, events: any[]) {
  try {
    mkdirSync(relayTranscriptsDir, { recursive: true });
    writeFileSync(forkSnapshotFile(conv), events.map((e) => JSON.stringify(e)).join("\n") + "\n", { mode: 0o600 });
  } catch {}
}
function readForkSnapshot(conv: string): any[] {
  try {
    return readFileSync(forkSnapshotFile(conv), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  } catch {
    return [];
  }
}
// The conversation a handoff fork carries into its first message. Long ones keep their most recent part. The
// redaction and fencing that make it safe to send to another agent live in handoff.ts.
function handoffText(conv: string, fork: Fork): string {
  return buildHandoff(readForkSnapshot(conv), fork.parentTitle, fork.parentProvider === "cursor" ? "Cursor" : "Claude Code");
}
// One turn with Cursor. readOnly puts it in ask mode (no edits, no shell); ephemeral keeps it out of the saved state,
// so a side by side run leaves no session or transcript behind.
function startCursorTurn(task: Task, conv: string, text: string, prompt: string, model: string, opts: { readOnly?: boolean; ephemeral?: boolean; env?: Record<string, string> } = {}) {
  const taskId = task.id;
  stopAgent(conv);
  if (!existsSync(task.cwd)) {
    send("agent:event", { taskId, conv, ev: { type: "error", text: `This project's folder does not exist: ${task.cwd}. Close the project and open the folder again.` } });
    send("agent:status", { taskId, conv, status: "needs-you" });
    return { ok: false, error: "folder missing" };
  }
  const bin = findCursor();
  if (!bin) {
    send("agent:event", { taskId, conv, ev: { type: "error", text: "The Cursor CLI is not installed. Install it with: curl https://cursor.com/install -fsS | bash, then sign in with: agent login" } });
    send("agent:status", { taskId, conv, status: "needs-you" });
    return { ok: false, error: "cursor not found" };
  }
  const args = ["-p", "--output-format", "stream-json", "--stream-partial-output", "--trust"];
  // Ask mode cannot edit or run commands even when asked to; outside it Relay approves everything, as with Claude Code,
  // and gives Cursor Relay's MCP server (browser tools, open_preview) through a config folder of its own.
  const env: Record<string, string> = { ...opts.env };
  if (opts.readOnly) args.push("--mode", "ask");
  else {
    args.push("--force", "--approve-mcps");
    const plugin = cursorPluginFor(taskId, taskId, "", [...TOOL_DEFS, ASK_TOOL]);
    if (plugin) args.push("--plugin-dir", plugin);
  }
  if (model) args.push("--model", model);
  const resumeId = opts.ephemeral ? undefined : sessionFor(task, conv);
  if (resumeId) args.push("--resume", resumeId);
  // A new Cursor conversation starts with Relay's instructions; resumed ones already have them in their history.
  const full = !opts.readOnly && !resumeId ? `<relay_instructions>\n${RELAY_PROMPT}\n</relay_instructions>\n\n${prompt}` : prompt;
  args.push("--", full);
  const child = spawn(bin, args, { cwd: task.cwd, env: { ...process.env, ...env, ...ownerEnv(conv) }, stdio: ["ignore", "pipe", "pipe"] });
  const agent: Agent = { child, model, busy: true, provider: "cursor", oneShot: opts.ephemeral };
  agents.set(conv, agent);
  agentTask.set(conv, taskId);
  const current = () => agents.get(conv) === agent;
  if (!opts.ephemeral) {
    (task.providers ||= {})[conv] = "cursor";
    saveState();
    appendRelayTranscript(conv, { type: "prompt", text });
  }
  const emit = (ev: any) => {
    send("agent:event", { taskId, conv, ev });
    if (!opts.ephemeral && (ev.type === "assistant" || ev.type === "user" || ev.type === "result")) appendRelayTranscript(conv, ev);
  };
  send("agent:status", { taskId, conv, status: "running" });
  // Text arrives as deltas and then once more whole; the whole copy ends the segment and replaces the live text.
  let acc = "";
  let streaming = false;
  const flush = () => {
    if (!acc) return;
    emit({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: acc }] } });
    acc = "";
    streaming = false;
  };
  let gotResult = false;
  const finish = () => {
    gotResult = true;
    agent.busy = false;
    send("agent:status", { taskId, conv, status: "needs-you" });
  };
  let buf = "";
  child.stdout!.on("data", (chunk) => {
    if (!current()) return;
    buf += chunk.toString();
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      let ev: any;
      try {
        ev = JSON.parse(line);
      } catch {
        continue;
      }
      if (ev.type === "system" && ev.subtype === "init") {
        if (ev.session_id && !opts.ephemeral) {
          if (conv === taskId) task.sessionId = ev.session_id;
          else (task.sessions ||= {})[conv] = ev.session_id;
          saveState();
        }
        emit({ type: "system", subtype: "init", model: ev.model, session_id: ev.session_id, provider: "cursor" });
      } else if (ev.type === "assistant") {
        const text = (ev.message?.content || []).filter((b: any) => b.type === "text").map((b: any) => b.text || "").join("");
        if (!text) continue;
        if (ev.timestamp_ms === undefined || (acc && text === acc)) {
          acc = text;
          flush();
        } else {
          if (!streaming) {
            streaming = true;
            emit({ type: "stream_event", event: { type: "content_block_start", content_block: { type: "text" } } });
          }
          acc += text;
          emit({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text } } });
        }
      } else if (ev.type === "tool_call") {
        const key = Object.keys(ev.tool_call || {}).find((k) => k.endsWith("ToolCall"));
        if (!key) continue;
        const call = ev.tool_call[key];
        const idv = String(ev.call_id || call?.toolCallId || id());
        if (ev.subtype === "started") {
          flush();
          const { name, input } = cursorTool(key, call?.args);
          emit({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: idv, name, input }] } });
        } else if (ev.subtype === "completed") {
          const r = cursorToolResult(call?.result);
          emit({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: idv, content: r.text.slice(0, 4000), is_error: r.error }] } });
        }
      } else if (ev.type === "result") {
        flush();
        emit({ type: "result", subtype: ev.subtype, is_error: !!ev.is_error, duration_ms: ev.duration_ms, usage: ev.usage, session_id: ev.session_id, provider: "cursor" });
        if (ev.is_error && ev.result) emit({ type: "error", text: String(ev.result).slice(0, 2000) });
        finish();
      }
    }
  });
  let errBuf = "";
  child.stderr!.on("data", (c) => (errBuf = (errBuf + c.toString()).slice(-8000)));
  child.on("error", (err) => {
    if (!current()) return;
    agents.delete(conv);
    send("agent:event", { taskId, conv, ev: { type: "error", text: `Could not start the Cursor CLI: ${err.message}` } });
    send("agent:status", { taskId, conv, status: "needs-you" });
  });
  child.on("exit", (code) => {
    if (!current()) return;
    agents.delete(conv);
    if (gotResult) return;
    flush();
    const msg = errBuf.trim() || (code ? `Cursor exited ${code}` : "Cursor ended without an answer");
    send("agent:event", { taskId, conv, ev: { type: "error", text: /not logged in|authentication required/i.test(msg) ? "Cursor is not signed in. In a terminal, run: agent login" : msg } });
    send("agent:status", { taskId, conv, status: "needs-you" });
  });
  return { ok: true };
}

// ---- side by side: one question to several models at once, read only ----
// Each model runs once, on its own, with no session kept: Claude Code with only the reading tools and no MCP servers,
// Cursor in ask mode with a config folder of its own so none of the user's MCP servers load. Events go out as
// agent:event under the run's own key ("cmp-<run>-<n>"), which no conversation uses, so they never reach a transcript.
const READ_ONLY_NOTE =
  "This question is being answered by several models side by side, and the user will compare the answers. " +
  "You are read only: read files, search the project and the web as needed, but do not try to edit files, run commands, or change anything. " +
  "Answer directly and concretely, with file paths where they help.";
function startClaudeOneShot(task: Task, key: string, prompt: string, model: string) {
  const taskId = task.id;
  const bin = findClaude();
  if (!bin) {
    send("agent:event", { taskId, conv: key, ev: { type: "error", text: "Claude Code is not installed, or not on your PATH." } });
    send("agent:status", { taskId, conv: key, status: "needs-you" });
    return;
  }
  // --tools is the hard limit: whatever the user's settings allow, these are the only built-in tools that exist in the run.
  const args = ["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--no-session-persistence",
    "--tools", "Read,Glob,Grep,WebFetch,WebSearch", "--disallowedTools", "Bash", "Edit", "Write", "NotebookEdit", "Task",
    "--strict-mcp-config", "--append-system-prompt", READ_ONLY_NOTE];
  if (model) args.push("--model", model);
  const child = spawn(bin, args, { cwd: task.cwd, env: { ...process.env, ...ownerEnv(key) }, stdio: ["pipe", "pipe", "pipe"] });
  const agent: Agent = { child, model, busy: true, oneShot: true };
  agents.set(key, agent);
  agentTask.set(key, taskId);
  child.stdin!.on("error", () => {});
  child.stdin!.end(prompt);
  send("agent:status", { taskId, conv: key, status: "running" });
  let buf = "";
  let gotResult = false;
  child.stdout!.on("data", (chunk) => {
    buf += chunk.toString();
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      try {
        const ev = JSON.parse(line);
        if (ev.type === "control_response" || ev.type === "control_request") continue;
        send("agent:event", { taskId, conv: key, ev });
        if (ev.type === "result") {
          gotResult = true;
          agent.busy = false;
          send("agent:status", { taskId, conv: key, status: "needs-you" });
        }
      } catch {}
    }
  });
  let errBuf = "";
  child.stderr!.on("data", (c) => (errBuf = (errBuf + c.toString()).slice(-8000)));
  child.on("error", (err) => {
    if (agents.get(key) !== agent) return;
    agents.delete(key);
    send("agent:event", { taskId, conv: key, ev: { type: "error", text: `Could not start claude: ${err.message}` } });
    send("agent:status", { taskId, conv: key, status: "needs-you" });
  });
  child.on("exit", (code) => {
    // Stopped from Relay: the cancel already reported it, so the exit says nothing more.
    if (agents.get(key) !== agent) return;
    agents.delete(key);
    if (gotResult) return;
    send("agent:event", { taskId, conv: key, ev: { type: "error", text: errBuf.trim() || (code ? `claude exited ${code}` : "Claude ended without an answer") } });
    send("agent:status", { taskId, conv: key, status: "needs-you" });
  });
}
// Side by side Cursor runs keep their chats here, out of the user's Cursor history. MCP servers from ~/.cursor still load,
// but ask mode rejects any MCP tool that is not marked read only.
const cursorReadOnlyConfig = path.join(stateDir, "cursor-readonly");
ipcMain.handle("agent:compare", async (_e, { taskId, runId, text, browserSlot, context, images, models }: { taskId: string; runId: string; text: string; browserSlot?: string; context?: string; images?: string[]; models: { provider: string; model: string }[] }) => {
  const task = state.tasks.find((t) => t.id === taskId);
  if (!task) return { ok: false, error: "no task" };
  if (!/^[a-z0-9]{1,16}$/.test(runId)) return { ok: false, error: "bad run id" };
  if (!existsSync(task.cwd)) return { ok: false, error: `This project's folder does not exist: ${task.cwd}` };
  const prompt = await buildPrompt(text, browserSlot, context, images, true);
  mkdirSync(cursorReadOnlyConfig, { recursive: true });
  (models || []).slice(0, 4).forEach((m, i) => {
    const key = `cmp-${runId}-${i}`;
    const model = /^[A-Za-z0-9._\[\]=,-]{0,80}$/.test(m.model || "") ? m.model : "";
    if (m.provider === "cursor") startCursorTurn(task, key, text, `${READ_ONLY_NOTE}\n\n${prompt}`, model, { readOnly: true, ephemeral: true, env: { CURSOR_CONFIG_DIR: cursorReadOnlyConfig } });
    else startClaudeOneShot(task, key, prompt, model);
  });
  return { ok: true };
});

// ---- swarms: workers building parts of a job in copies of the project (see swarm.ts) ----
let swarms: Swarms | null = null;
// A picture of a page, taken in a window that is never shown.
async function pictureOf(url: string): Promise<string | null> {
  const w = new BrowserWindow({ show: false, width: 1280, height: 800, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true } });
  try {
    await Promise.race([w.loadURL(url), new Promise((r) => setTimeout(r, 15000))]);
    await new Promise((r) => setTimeout(r, 1500));
    const img = await w.webContents.capturePage();
    if (img.isEmpty()) return null;
    const dir = path.join(stateDir, "shots");
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `build-${Date.now()}-${id()}.png`);
    await fs.writeFile(file, img.resize({ width: 960 }).toPNG());
    return file;
  } catch {
    return null;
  } finally {
    w.destroy();
  }
}
const notices = new Set<Notification>();
function startSwarms() {
  swarms = createSwarms({
    stateDir,
    guardScript: path.join(__dirname, "swarm-guard-hook.js"),
    cwd: (taskId) => state.tasks.find((t) => t.id === taskId)?.cwd,
    claude: findClaude,
    cursor: findCursor,
    mcpServer: relayMcpServer,
    cursorPlugin: (name, taskId, key, tools) => cursorPluginFor(taskId, name, key, tools),
    cursorTool,
    leadBusy: (conv) => !!agents.get(conv)?.busy,
    wake: (taskId, conv, title, text) => {
      const line = title.replace(/["<>\n]/g, " ").slice(0, 200);
      send("agent:event", { taskId, conv, ev: { type: "relay-note", text: line } });
      sendToAgent({ taskId, conv, wake: line, model: leadModel.get(conv), text: `<relay_update title="${line}">\n${text}\n</relay_update>` }).then((r) => {
        if (!r.ok) send("agent:event", { taskId, conv, ev: { type: "error", text: r.error } });
      });
    },
    publish: (views) => send("swarm:state", views),
    notify: ({ title, body, taskId, conv }) => {
      if (win?.isFocused() || !Notification.isSupported()) return;
      const n = new Notification({ title, body });
      // Kept until it is closed, or it is collected and its click does nothing.
      notices.add(n);
      n.on("close", () => notices.delete(n));
      n.on("click", () => {
        notices.delete(n);
        if (!win || win.isDestroyed()) return;
        if (win.isMinimized()) win.restore();
        win.show();
        app.focus({ steal: true });
        send("swarm:goto", { taskId, conv });
      });
      n.show();
    },
    capture: pictureOf,
    closeTabs: (taskId, url) => send("browser:agent", { taskId, op: "drop", tabId: "", url }),
    openTab: (taskId, url, keep) => {
      const open = projectSlots(taskId).find((s) => activeTab(s)?.view.webContents.getURL() === url);
      if (open) {
        activeTab(open)!.view.webContents.reload();
        send("browser:agent", { taskId, op: "activate", tabId: slotTabId(open.key), keep });
      } else tabTool(taskId, "browser_new_tab", { url, keep }).catch(() => {});
    },
  });
}
ipcMain.handle("swarm:list", () => swarms?.views() || []);
ipcMain.handle("swarm:builds", async (_e, { taskId, conv, text, models, browserSlot, context, images }: { taskId: string; conv: string; text: string; models: { provider: string; model: string; label?: string }[]; browserSlot?: string; context?: string; images?: string[] }) =>
  swarms ? swarms.builds(taskId, conv, text, await buildPrompt(text, browserSlot, context, images, true), models) : { ok: false, error: "Relay is still starting." });
// The question goes to every model as the user typed it: no page context, attachments or wording of Relay's around it.
ipcMain.handle("swarm:panel", async (_e, { taskId, conv, text, models }: { taskId: string; conv: string; text: string; models: { provider: string; model: string; label?: string }[] }) =>
  swarms ? swarms.panel(taskId, conv, String(text || ""), Array.isArray(models) ? models : []) : { ok: false, error: "Relay is still starting." });
// The user's own clicks. Committing, merging and pushing happen nowhere else.
ipcMain.handle("swarm:do", (_e, act: string, id: string, a?: string, b?: string | number) => {
  if (!swarms) return;
  switch (act) {
    case "answer": return swarms.answer(id, String(a), Number(b));
    case "approve": return swarms.approve(id, a === "branch" ? "branch" : "merge", String(b ?? ""));
    case "later": return swarms.later(id);
    case "undo": return swarms.undo(id);
    case "push": return swarms.push(id);
    case "keep": return swarms.keep(id, String(a));
    case "stop": return swarms.stop(id, a);
    case "resume": return swarms.carryOn(id, String(a));
    case "close": return swarms.close(id);
    case "open": return swarms.open(id, String(a));
    case "diff": return swarms.diff(id, String(a));
    case "chart": return swarms.chart(id);
  }
});

// Everything a conversation's Claude Code has running: its own process and every descendant (shells, scripts, servers, MCP servers).
// Claude Code tags what it starts with CLAUDE_CODE_SESSION_ID, so processes that detached or outlived it (a dev server left running)
// are found by that tag. The environment is only matched here, never passed on.
type ProcRow = { pid: number; ppid: number; cpu: number; rss: number; etime: string; command: string };
type Proc = ProcRow & { depth: number; root?: boolean; orphan?: boolean };
const seenProcs = new Map<string, Map<number, string>>();
function psTable(): Promise<ProcRow[]> {
  return new Promise((resolve) => {
    execFile("ps", ["-axww", "-o", "pid=,ppid=,pcpu=,rss=,etime=,command="], { maxBuffer: 16 * 1024 * 1024 }, (err, out) => {
      if (err) return resolve([]);
      const rows: ProcRow[] = [];
      for (const line of out.split("\n")) {
        const m = /^\s*(\d+)\s+(\d+)\s+([\d.]+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
        if (m) rows.push({ pid: +m[1], ppid: +m[2], cpu: +m[3], rss: +m[4], etime: m[5], command: m[6] });
      }
      resolve(rows);
    });
  });
}
// Session ids a conversation has used while Relay has been open, in case resuming ever hands out a new one.
const convSessionIds = new Map<string, Set<string>>();
function sessionPids(ids: string[]): Promise<Set<number>> {
  const valid = ids.filter((i) => SESSION_ID.test(i));
  if (!valid.length) return Promise.resolve(new Set());
  return new Promise((resolve) => {
    execFile("ps", ["-axwwE", "-o", "pid=,command="], { maxBuffer: 64 * 1024 * 1024 }, (err, out) => {
      const pids = new Set<number>();
      if (!err)
        for (const line of out.split("\n")) {
          if (!valid.some((id) => line.includes(`CLAUDE_CODE_SESSION_ID=${id}`))) continue;
          const m = /^\s*(\d+)\s/.exec(line);
          if (m) pids.add(+m[1]);
        }
      resolve(pids);
    });
  });
}
async function convProcs(conv: string, taskId?: string): Promise<Proc[]> {
  const task = state.tasks.find((t) => t.id === (taskId || agentTask.get(conv)));
  const ids = new Set(convSessionIds.get(conv) || []);
  const current = task ? (conv === task.id ? task.sessionId : task.sessions?.[conv]) : undefined;
  if (current) ids.add(current);
  const [rows, tagged] = await Promise.all([psTable(), sessionPids([...ids])]);
  const byPid = new Map(rows.map((r) => [r.pid, r]));
  const kids = new Map<number, ProcRow[]>();
  for (const r of rows) (kids.get(r.ppid) || kids.set(r.ppid, []).get(r.ppid)!).push(r);
  const seen = seenProcs.get(conv) || new Map<number, string>();
  for (const [pid, cmd] of seen) if (byPid.get(pid)?.command !== cmd) seen.delete(pid);
  for (const pid of tagged) if (byPid.has(pid)) seen.set(pid, byPid.get(pid)!.command);
  const out: Proc[] = [];
  const done = new Set<number>();
  const walk = (r: ProcRow, depth: number, extra: Partial<Proc>) => {
    if (done.has(r.pid)) return;
    done.add(r.pid);
    seen.set(r.pid, r.command);
    out.push({ ...r, depth, ...extra });
    for (const k of kids.get(r.pid) || []) walk(k, depth + 1, {});
  };
  const rootPid = agents.get(conv)?.child.pid;
  const root = rootPid ? byPid.get(rootPid) : undefined;
  if (root) walk(root, 0, { root: true });
  // Anything seen before whose parent is no longer part of the tree has been left behind.
  for (const pid of [...seen.keys()]) {
    const r = byPid.get(pid);
    if (r && !done.has(pid) && !seen.has(r.ppid)) walk(r, 0, { orphan: true });
  }
  if (seen.size) seenProcs.set(conv, seen);
  else seenProcs.delete(conv);
  return out;
}
ipcMain.handle("agent:procs", (_e, conv: string, taskId?: string) => convProcs(conv, taskId));
// Stops a process and everything under it, but only one that belongs to this conversation.
ipcMain.handle("agent:killproc", async (_e, conv: string, pid: number, taskId?: string) => {
  const list = await convProcs(conv, taskId);
  const target = list.find((p) => p.pid === pid);
  if (!target || target.root) return false;
  const kids = new Map<number, number[]>();
  for (const p of list) (kids.get(p.ppid) || kids.set(p.ppid, []).get(p.ppid)!).push(p.pid);
  const order: number[] = [];
  const walk = (p: number) => {
    for (const k of kids.get(p) || []) walk(k);
    order.push(p);
  };
  walk(pid);
  for (const p of order) {
    try {
      process.kill(p, "SIGTERM");
    } catch {}
  }
  return true;
});
// Every slash command the installed Claude Code offers in this folder (built-ins, skills, plugins, custom commands).
// The SDK initialize request answers before any model call, so asking costs nothing.
type SlashCommand = { name: string; description: string; argumentHint: string; aliases?: string[] };
// The same answer lists the models this account can use. "older" marks the ones Claude Code folds away in its own picker.
type ClaudeModel = { id: string; label: string; older?: boolean };
type ClaudeInfo = { list: SlashCommand[]; models: ClaudeModel[] };
const commandCache = new Map<string, { at: number } & ClaudeInfo>();
const commandLoads = new Map<string, Promise<ClaudeInfo>>();
function askClaude(cwd: string): Promise<ClaudeInfo> {
  const claudeBin = findClaude();
  if (!claudeBin || !existsSync(cwd)) return Promise.resolve({ list: [], models: [] });
  return new Promise((resolve) => {
    const child = spawn(claudeBin, ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"], { cwd, env: { ...process.env }, stdio: ["pipe", "pipe", "ignore"] });
    let buf = "";
    let done = false;
    const finish = (list: SlashCommand[], models: ClaudeModel[] = []) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.kill();
      resolve({ list, models });
    };
    const timer = setTimeout(() => finish([]), 15000);
    child.on("error", () => finish([]));
    child.on("exit", () => finish([]));
    child.stdout!.on("data", (chunk) => {
      buf += chunk.toString();
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        try {
          const ev = JSON.parse(line);
          if (ev.type !== "control_response" || ev.response?.request_id !== "relay-commands") continue;
          const raw: any[] = ev.response?.response?.commands || [];
          const models: any[] = ev.response?.response?.models || [];
          finish(
            raw
              .filter((c) => c?.name && !String(c.name).startsWith("__") && !/^\((removed)\)|^Renamed to/i.test(String(c.description || "")) && c.name !== "workflow-launch-exec")
              .map((c) => ({ name: String(c.name), description: String(c.description || ""), argumentHint: String(c.argumentHint || ""), aliases: Array.isArray(c.aliases) ? c.aliases.map(String) : undefined })),
            models.filter((m) => m?.value && m.value !== "default").map((m) => ({ id: String(m.value), label: String(m.displayName || m.value), ...(m.overflow ? { older: true } : {}) })),
          );
        } catch {}
      }
    });
    child.stdin!.on("error", () => {});
    child.stdin!.write(JSON.stringify({ type: "control_request", request_id: "relay-commands", request: { subtype: "initialize" } }) + "\n");
  });
}
async function claudeInfo(taskId: string, fresh?: boolean): Promise<ClaudeInfo> {
  const task = state.tasks.find((t) => t.id === taskId);
  if (!task) return { list: [], models: [] };
  const hit = commandCache.get(task.cwd);
  if (hit && !fresh && Date.now() - hit.at < 5 * 60 * 1000) return hit;
  // Commands and models are asked for together when a tab opens; one process answers both.
  let load = commandLoads.get(task.cwd);
  if (!load) {
    load = askClaude(task.cwd).finally(() => commandLoads.delete(task.cwd));
    commandLoads.set(task.cwd, load);
  }
  const got = await load;
  if (got.list.length) commandCache.set(task.cwd, { at: Date.now(), ...got });
  return got.list.length ? got : hit || got;
}
ipcMain.handle("agent:commands", async (_e, taskId: string, fresh?: boolean) => (await claudeInfo(taskId, fresh)).list);
// Every model both agents offer right now, for the model menu and the Compare picker.
ipcMain.handle("agent:models", async (_e, taskId: string) => {
  const [claude, cursor] = await Promise.all([claudeInfo(taskId), cursorModels()]);
  return { claude: claude.models, cursor };
});
ipcMain.handle("agent:savepaste", async (_e, dataUrl: string) => {
  const m = /^data:image\/(png|jpe?g|gif|webp);base64,(.+)$/.exec(String(dataUrl));
  if (!m) return null;
  const dir = path.join(stateDir, "pastes");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${Date.now()}-${Math.random().toString(36).slice(2, 6)}.${m[1] === "jpeg" ? "jpg" : m[1]}`);
  await fs.writeFile(file, Buffer.from(m[2], "base64"));
  return file;
});
// Interrupts the turn but keeps the process; if Claude does not wind the turn down promptly, the process goes.
ipcMain.handle("agent:cancel", (_e, taskId: string, conv?: string) => {
  const key = conv || taskId;
  const a = agents.get(key);
  if (!a?.busy) return;
  if (a.provider === "cursor" || a.oneShot) {
    // One process per turn and no interrupt message: ending the process ends the turn.
    stopAgent(key);
    send("agent:event", { taskId: agentTask.get(key) || taskId, conv: key, ev: { type: "result", subtype: "stopped", duration_ms: undefined } });
    send("agent:status", { taskId: agentTask.get(key) || taskId, conv: key, status: "needs-you" });
    return;
  }
  a.child.stdin?.write(JSON.stringify({ type: "control_request", request_id: `int-${id()}`, request: { subtype: "interrupt" } }) + "\n");
  clearTimeout(a.cancelTimer);
  a.cancelTimer = setTimeout(() => {
    if (agents.get(key) !== a || !a.busy) return;
    stopAgent(key);
    send("agent:status", { taskId: agentTask.get(key) || taskId, conv: key, status: "needs-you" });
  }, 4000);
});
// The conversation's tab was closed: its agent and everything it started end, a turn in progress included. The session
// stays, so opening the conversation again carries on from where it was.
ipcMain.handle("agent:end", (_e, taskId: string, conv?: string) => {
  const key = conv || taskId;
  // Workers report to this conversation, so its agent stays until they are finished or discarded.
  if (swarms?.busy(key)) return;
  const wasBusy = !!agents.get(key)?.busy;
  endConversation(key);
  if (!wasBusy) return;
  send("agent:event", { taskId, conv: key, ev: { type: "result", subtype: "stopped", duration_ms: undefined } });
  send("agent:status", { taskId, conv: key, status: "needs-you" });
});
ipcMain.handle("agent:reset", (_e, taskId: string, conv?: string) => {
  const task = state.tasks.find((t) => t.id === taskId);
  // Workers report to this conversation, so it stays until they are finished or discarded.
  if (!task || swarms?.busy(conv || taskId)) return;
  endConversation(conv || taskId);
  if (!conv || conv === taskId) delete task.sessionId;
  else if (task.sessions) delete task.sessions[conv];
  if (task.providers) delete task.providers[conv || taskId];
  if (task.forks) delete task.forks[conv || taskId];
  dropRelayTranscript(conv || taskId);
  saveState();
});
ipcMain.handle("agent:provider", (_e, taskId: string, conv?: string) => {
  const task = state.tasks.find((t) => t.id === taskId);
  if (!task) return null;
  const key = conv || taskId;
  return { provider: providerFor(task, key), bound: !!sessionFor(task, key) || !!task.providers?.[key] };
});

// Claude Code keeps every conversation as a jsonl file under ~/.claude/projects/<cwd with non-alphanumerics as dashes>.
const transcriptDir = (cwd: string) => path.join(os.homedir(), ".claude", "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
const SESSION_ID = /^[0-9a-f-]{36}$/i;
// The prompt as the user typed it: Relay appends the browser tab and the picked element to what it sends.
function promptText(content: any): string | null {
  const raw = typeof content === "string" ? content : Array.isArray(content) ? content.filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n") : "";
  const text = raw.split(/\n\n(?:<(?:browser_tab|selected_element|earlier_conversation|relay_update|side_by_side_answers|earlier_answer)[ >]|The user attached (?:an image|images)\. )/)[0].trim();
  if (!text || /^<(command-|local-command|system-reminder|relay_update)/.test(text) || text.startsWith("Caveat:")) return null;
  return text;
}
// Images pasted into the composer, from the list Relay appends to the prompt, so a reopened conversation still shows them.
function pastedImages(content: any): string[] | undefined {
  const raw = typeof content === "string" ? content : Array.isArray(content) ? content.filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n") : "";
  const m = /\n\nThe user attached (?:an image|images)\. View (?:it|them) with the Read tool:\n((?:- .+(?:\n|$))+)/.exec(raw);
  const dir = path.join(stateDir, "pastes") + path.sep;
  const list = m ? m[1].split("\n").map((l) => l.replace(/^- /, "").trim()).filter((f) => f.startsWith(dir) && existsSync(f)) : [];
  return list.length ? list : undefined;
}
// How Claude Code tells the conversation that a background agent or command ended: a user message between turns, or an
// attachment when it lands during one.
function taskEnd(e: any): any | null {
  const c = e.type === "attachment" ? e.attachment?.type === "queued_command" && e.attachment.prompt : e.type === "user" && e.message?.content;
  const raw = typeof c === "string" ? c : Array.isArray(c) ? String(c[0]?.text || "") : "";
  if (!raw.startsWith("<task-notification>")) return null;
  const tag = (name: string) => (new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(raw)?.[1] || "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").trim();
  const status = tag("status");
  return status ? { type: "relay-task-end", timestamp: e.timestamp, toolUseId: tag("tool-use-id"), status, summary: (tag("result") || tag("summary")).slice(0, 4000) } : null;
}
// stopAt ends the read after that message (a fork not yet started shows its parent up to there); cutAt marks where a
// started fork's own conversation begins.
function readTranscript(cwd: string, id: string, maxBytes?: number, opts: { stopAt?: string; cutAt?: string } = {}): any[] {
  if (!SESSION_ID.test(id)) return [];
  const file = path.join(transcriptDir(cwd), `${id}.jsonl`);
  if (!existsSync(file)) return [];
  let raw = readFileSync(file, "utf8");
  if (maxBytes) raw = raw.slice(0, maxBytes);
  const out: any[] = [];
  for (const line of raw.split("\n")) {
    let e: any;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (e.isSidechain || e.isMeta) continue;
    const ended = taskEnd(e);
    if (ended) out.push(ended);
    if (e.type === "assistant") out.push({ type: "assistant", uuid: e.uuid, timestamp: e.timestamp, message: { content: (e.message?.content || []).filter((b: any) => b.type === "text" || b.type === "tool_use") } });
    else if (e.type === "user") {
      const results = Array.isArray(e.message?.content) ? e.message.content.filter((b: any) => b.type === "tool_result") : [];
      // What a finished subagent reported about itself, so its card can show how long it took and how much it did.
      const r = e.toolUseResult && typeof e.toolUseResult === "object" && e.toolUseResult.agentId ? e.toolUseResult : null;
      const tool_use_result = r ? { status: r.status, agentId: r.agentId, agentType: r.agentType, totalDurationMs: r.totalDurationMs, totalTokens: r.totalTokens, totalToolUseCount: r.totalToolUseCount } : undefined;
      if (results.length) out.push({ type: "user", timestamp: e.timestamp, tool_use_result, message: { content: results.map((b: any) => ({ ...b, content: Array.isArray(b.content) ? b.content.map((c: any) => ({ text: String(c.text || "").slice(0, 4000) })) : String(b.content ?? "").slice(0, 4000) })) } });
      else {
        const raw = typeof e.message?.content === "string" ? e.message.content : Array.isArray(e.message?.content) ? String(e.message.content[0]?.text || "") : "";
        const update = /^<relay_update title="([^"]*)">/.exec(raw);
        if (update) out.push({ type: "relay-note", text: update[1] });
        // Claude Code tells itself when a background command ends. The user never typed that.
        const text = raw.startsWith("<task-notification>") ? "" : promptText(e.message?.content);
        if (text) out.push({ type: "prompt", text, images: pastedImages(e.message?.content) });
      }
    }
    if (e.uuid && e.uuid === opts.stopAt) {
      out.push({ type: "fork-cut" });
      break;
    }
    if (e.uuid && e.uuid === opts.cutAt) out.push({ type: "fork-cut" });
  }
  return out;
}
// A reply can be forked only where it ended: an assistant message with text and no tool call. Cutting inside a turn
// leaves a tool call without its result, which the forked agent reads as a failed tool.
function forkPoint(cwd: string, session: string, at: string): boolean {
  if (!SESSION_ID.test(session) || !SESSION_ID.test(at)) return false;
  const file = path.join(transcriptDir(cwd), `${session}.jsonl`);
  if (!existsSync(file)) return false;
  // The message must be the last word of its turn: no tool call may follow it before the next prompt.
  let found = false;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!found && !line.includes(at)) continue;
    let e: any;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (e.isSidechain) continue;
    const blocks: any[] = Array.isArray(e.message?.content) ? e.message.content : [];
    if (!found) {
      if (e.uuid !== at) continue;
      if (e.type !== "assistant" || !blocks.some((b) => b.type === "text") || blocks.some((b) => b.type === "tool_use")) return false;
      found = true;
      continue;
    }
    if (e.type === "user" && !e.isMeta && !blocks.some((b) => b.type === "tool_result")) return true;
    if (e.type === "assistant" && blocks.some((b) => b.type === "tool_use")) return false;
  }
  return found;
}
// What a conversation said so far, so a reopened tab shows it again. A fork shows what it inherited, a cut line, then
// its own part; a native fork's own transcript already holds the inherited part, so only the cut is marked there.
ipcMain.handle("agent:history", (_e, taskId: string, conv?: string) => {
  const task = state.tasks.find((t) => t.id === taskId);
  if (!task) return [];
  const key = conv || taskId;
  const id = sessionFor(task, key);
  const fork = task.forks?.[key];
  // Background agents outlive the turn, so the tab is told which ones are still going.
  const background = [...(agents.get(key)?.background || [])];
  const working = background.length ? [{ type: "relay-working", tasks: background }] : [];
  if (fork?.mode === "native" && id) return [...readTranscript(task.cwd, id, undefined, { cutAt: fork.at }).slice(-600), ...working];
  const own = providerFor(task, key) === "cursor" ? readRelayTranscript(key) : id ? readTranscript(task.cwd, id) : [];
  if (!fork) return [...own.slice(-600), ...working];
  return [...[...readForkSnapshot(key), { type: "fork-cut" }, ...own].slice(-600), ...working];
});
// Starts a new conversation from a reply in another one. What it inherits is copied now, so it survives the parent
// being closed; nothing runs until its first message (see agent:send).
ipcMain.handle("agent:fork", (_e, taskId: string, from: string, at: string, parentTitle: string) => {
  const task = state.tasks.find((t) => t.id === taskId);
  if (!task) return { ok: false, error: "no task" };
  const parent = task.forks?.[from];
  let record: Fork;
  let inherited: any[];
  if (providerFor(task, from) === "cursor") {
    // Cursor replies have no ids Relay can resume at, so a Cursor parent is cut after its Nth reply.
    const n = /^turn:(\d{1,5})$/.exec(String(at));
    const own = readRelayTranscript(from);
    let seen = 0;
    const cut = n ? own.findIndex((e) => e.type === "result" && ++seen === Number(n[1])) : -1;
    if (cut < 0) return { ok: false, error: "A conversation can only be forked where a reply finished." };
    inherited = [...(parent ? readForkSnapshot(from) : []), ...own.slice(0, cut).filter((e) => e.type !== "result")];
    record = { session: "", at, from, parentTitle: "", parentProvider: "cursor", createdAt: Date.now() };
  } else {
    // A fork that has not sent anything yet forks from the same parent, since what it shows is the parent's history.
    const session = sessionFor(task, from) || parent?.session;
    if (!session || !SESSION_ID.test(session)) return { ok: false, error: "This conversation has not started yet, so there is nothing to fork." };
    if (!forkPoint(task.cwd, session, at)) return { ok: false, error: "A conversation can only be forked where a reply finished." };
    // A handoff parent's own transcript lacks what it inherited, so that comes from its snapshot.
    const before = parent?.mode === "handoff" && sessionFor(task, from) ? readForkSnapshot(from) : [];
    inherited = [...before, ...readTranscript(task.cwd, session, undefined, { stopAt: at }).filter((e) => e.type !== "fork-cut")];
    record = { session, at, from, parentTitle: "", createdAt: Date.now() };
    // Forking a Claude handoff fork natively would lose what it inherited, so it hands off too.
    if (parent?.mode === "handoff" || parent?.parentProvider) record.parentProvider = parent.parentProvider;
    if (parent?.mode === "handoff") record.session = "";
  }
  record.parentTitle = String(parentTitle || "").slice(0, 60);
  const conv = Math.random().toString(36).slice(2, 10);
  writeForkSnapshot(conv, inherited);
  (task.forks ||= {})[conv] = record;
  saveState();
  return { ok: true, conv };
});
ipcMain.handle("agent:forks", (_e, taskId: string) => {
  const task = state.tasks.find((t) => t.id === taskId);
  return Object.entries(task?.forks || {}).map(([conv, f]) => ({ conv, ...f }));
});
// Earlier Claude Code conversations in this project's folder, newest first, including ones started in a terminal.
ipcMain.handle("agent:sessions", async (_e, taskId: string) => {
  const task = state.tasks.find((t) => t.id === taskId);
  if (!task) return [];
  const dir = transcriptDir(task.cwd);
  let names: string[] = [];
  try {
    names = (await fs.readdir(dir)).filter((n) => n.endsWith(".jsonl"));
  } catch {
    return [];
  }
  const stats = await Promise.all(names.map(async (n) => ({ id: n.slice(0, -6), mtime: (await fs.stat(path.join(dir, n))).mtimeMs })));
  return stats
    .filter((x) => SESSION_ID.test(x.id))
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, 60)
    .map((x) => {
      const prompts = readTranscript(task.cwd, x.id, 400000).filter((e) => e.type === "prompt");
      return { id: x.id, mtime: x.mtime, title: prompts[0]?.text.replace(/\s+/g, " ").slice(0, 90) || "", turns: prompts.length };
    })
    .filter((x) => x.title);
});
// Points a conversation at an existing Claude Code session so its next message continues it.
ipcMain.handle("agent:adopt", (_e, taskId: string, conv: string, sessionId: string) => {
  const task = state.tasks.find((t) => t.id === taskId);
  if (!task || !SESSION_ID.test(sessionId)) return false;
  stopAgent(conv);
  if (conv === taskId) task.sessionId = sessionId;
  else (task.sessions ||= {})[conv] = sessionId;
  // Only Claude Code sessions are listed in History, so the conversation is Claude's from here.
  if (task.providers) delete task.providers[conv];
  if (task.forks) delete task.forks[conv];
  dropRelayTranscript(conv);
  saveState();
  return true;
});

// ---- files, git, system ----
ipcMain.handle("fs:list", async (_e, cwd: string) => {
  try {
    const out = await run("git", ["ls-files", "-co", "--exclude-standard"], cwd);
    return out.split("\n").filter(Boolean).slice(0, 20000);
  } catch {
    const acc: string[] = [];
    async function walk(dir: string, rel: string, depth: number) {
      if (depth > 6 || acc.length > 20000) return;
      for (const ent of await fs.readdir(dir, { withFileTypes: true })) {
        if (ent.name.startsWith(".") || ent.name === "node_modules") continue;
        const r = rel ? `${rel}/${ent.name}` : ent.name;
        if (ent.isDirectory()) await walk(path.join(dir, ent.name), r, depth + 1);
        else acc.push(r);
      }
    }
    await walk(cwd, "", 0);
    return acc;
  }
});
// Folder suggestions for the New project form: folders matching what has been typed so far, plus recent project folders when empty.
ipcMain.handle("fs:suggestDirs", async (_e, raw: string) => {
  const home = os.homedir();
  const tilde = (p: string) => (p === home || p.startsWith(home + "/") ? "~" + p.slice(home.length) : p);
  const typed = String(raw || "").trim();
  const isRepo = (p: string) => existsSync(path.join(p, ".git"));
  if (!typed) {
    const seen = new Set<string>();
    const out: { path: string; name: string; parent: string; git: boolean; recent?: boolean }[] = [];
    for (const t of [...state.tasks].reverse()) {
      if (!t.cwd || seen.has(t.cwd) || !existsSync(t.cwd)) continue;
      seen.add(t.cwd);
      out.push({ path: tilde(t.cwd), name: t.cwd === home ? "Home" : path.basename(t.cwd), parent: t.cwd === home ? "~" : tilde(path.dirname(t.cwd)), git: isRepo(t.cwd), recent: true });
    }
    for (const d of ["dev", "Developer", "Projects", "code", "src", "Desktop", "Documents"]) {
      const p = path.join(home, d);
      if (!seen.has(p) && existsSync(p)) out.push({ path: tilde(p), name: d, parent: "~", git: isRepo(p) });
    }
    return out.slice(0, 10);
  }
  let full = typed.replace(/^~(?=\/|$)/, home);
  if (!full.startsWith("/")) full = path.join(home, full);
  const dir = typed.endsWith("/") ? full : path.dirname(full);
  const prefix = typed.endsWith("/") ? "" : path.basename(full).toLowerCase();
  let entries: import("node:fs").Dirent[] = [];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const dirs = entries.filter((e) => (e.isDirectory() || e.isSymbolicLink()) && (prefix.startsWith(".") || !e.name.startsWith(".")) && e.name !== "node_modules");
  const starts = dirs.filter((e) => e.name.toLowerCase().startsWith(prefix));
  const contains = prefix ? dirs.filter((e) => !e.name.toLowerCase().startsWith(prefix) && e.name.toLowerCase().includes(prefix)) : [];
  return [...starts.sort((a, b) => a.name.localeCompare(b.name)), ...contains]
    .slice(0, 12)
    .map((e) => {
      const p = path.join(dir, e.name);
      return { path: tilde(p), name: e.name, parent: tilde(dir), git: isRepo(p) };
    });
});
// Turns whatever was pasted (quotes, file:// URLs, ~/, a path relative to the project, a trailing :line) into a real path.
ipcMain.handle("fs:resolve", async (_e, raw: string, cwd: string) => {
  let p = String(raw || "").trim().replace(/^['"]|['"]$/g, "");
  if (!p) return null;
  if (p.startsWith("file://")) {
    try {
      p = decodeURIComponent(new URL(p).pathname);
    } catch {}
  }
  let line: number | undefined;
  const m = /^(.*?):(\d+)(?::\d+)?$/.exec(p);
  if (m && !existsSync(p)) {
    p = m[1];
    line = Number(m[2]);
  }
  p = p.replace(/\\ /g, " ").replace(/^~(?=\/|$)/, os.homedir());
  const abs = path.isAbsolute(p) ? p : path.join(cwd || os.homedir(), p);
  try {
    const st = await fs.stat(abs);
    return { path: abs, kind: st.isDirectory() ? "dir" : "file", line };
  } catch {
    return { path: abs, kind: null, line };
  }
});
ipcMain.handle("fs:read", async (_e, file: string) => fs.readFile(file, "utf8"));
ipcMain.handle("fs:write", async (_e, { file, content }: { file: string; content: string }) => {
  await fs.writeFile(file, content, "utf8");
  return true;
});
ipcMain.handle("git:status", async (_e, cwd: string) => {
  try {
    const branch = (await run("git", ["rev-parse", "--abbrev-ref", "HEAD"], cwd)).trim();
    const changed = (await run("git", ["status", "--porcelain"], cwd)).split("\n").filter(Boolean).length;
    return { branch, changed };
  } catch {
    return null;
  }
});
ipcMain.handle("git:branches", async (_e, cwd: string) => {
  try {
    let current = (await run("git", ["rev-parse", "--abbrev-ref", "HEAD"], cwd)).trim();
    if (current === "HEAD") current = `detached at ${(await run("git", ["rev-parse", "--short", "HEAD"], cwd)).trim()}`;
    const names = (await run("git", ["for-each-ref", "--sort=-committerdate", "--format=%(refname:short)", "refs/heads"], cwd)).split("\n").filter(Boolean);
    // Branches that exist only on origin can be checked out too; git switch creates the tracking branch.
    const remote = (await run("git", ["for-each-ref", "--sort=-committerdate", "--format=%(refname:short)", "refs/remotes/origin"], cwd))
      .split("\n").filter((n) => n && n !== "origin" && n !== "origin/HEAD").map((n) => n.replace(/^origin\//, "")).filter((n) => !names.includes(n));
    return { current, local: names, remote };
  } catch {
    return null;
  }
});
ipcMain.handle("git:switch", async (_e, { cwd, name, create }: { cwd: string; name: string; create?: boolean }) => {
  if (!name || name.startsWith("-") || /\s/.test(name)) return { ok: false, error: "Not a valid branch name." };
  try {
    await run("git", create ? ["switch", "-c", name] : ["switch", name], cwd);
    return { ok: true };
  } catch (e: any) {
    const msg = String(e?.message || e).replace(/^error: /, "").trim();
    return { ok: false, error: msg.split("\n").slice(0, 4).join("\n") };
  }
});
// The traffic lights hide with an auto-hidden top bar when the sidebar is closed, so they do not sit on the tabs.
ipcMain.handle("sys:windowButtons", (_e, visible: boolean) => {
  // In full screen macOS shows the buttons in its own slide-down strip; hiding them there leaves that strip broken.
  if (process.platform === "darwin" && win && !win.isDestroyed() && !win.isFullScreen()) win.setWindowButtonVisibility(!!visible);
});
// Where the pointer is, measured from the top of the window's content, or null when it is outside the window.
// The shell cannot see the pointer over native browser views, so it asks here.
ipcMain.handle("sys:cursorY", () => {
  if (!win || win.isDestroyed()) return null;
  const p = screen.getCursorScreenPoint();
  const b = win.getContentBounds();
  if (p.x < b.x || p.x > b.x + b.width || p.y < b.y || p.y > b.y + b.height) return null;
  return p.y - b.y;
});
// The same, as { x, y } in the shell's CSS pixels (the shell may be zoomed), so it compares with getBoundingClientRect.
ipcMain.handle("sys:cursor", () => {
  if (!win || win.isDestroyed()) return null;
  const p = screen.getCursorScreenPoint();
  const b = win.getContentBounds();
  if (p.x < b.x || p.x > b.x + b.width || p.y < b.y || p.y > b.y + b.height) return null;
  const z = win.webContents.getZoomFactor() || 1;
  return { x: (p.x - b.x) / z, y: (p.y - b.y) / z };
});
ipcMain.handle("sys:stats", () => ({ rss: process.memoryUsage().rss, views: [...slots.values()].reduce((n, s) => n + s.tabs.length, 0), agents: agents.size }));

// The default Electron menu binds Cmd+R to reloading the shell window, which throws away the agent transcript.
// Cmd+R here only reloads the focused browser tab; the renderer decides.
function installMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: app.name, submenu: [
      { role: "about" },
      { type: "separator" },
      // macOS asks the person to confirm. The dev copy is not an app bundle that declares http, so it is packaged only.
      { label: "Make Relay the Default Browser", enabled: app.isPackaged, click: () => {
        app.setAsDefaultProtocolClient("http");
        app.setAsDefaultProtocolClient("https");
      } },
      { type: "separator" },
      { role: "services" },
      { type: "separator" },
      { role: "hide" }, { role: "hideOthers" }, { role: "unhide" },
      { type: "separator" },
      { role: "quit" },
    ] },
    { label: "File", submenu: [{ role: "close", accelerator: "Shift+CommandOrControl+W" }] },
    { role: "editMenu" },
    { label: "View", submenu: [
      { label: "Reload Page", accelerator: "CommandOrControl+R", click: () => send("shell:reload", {}) },
      { type: "separator" },
      { role: "toggleDevTools" },
      { type: "separator" },
      { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" },
      { type: "separator" },
      { role: "togglefullscreen" },
    ] },
    { role: "windowMenu" },
  ]));
}

app.whenReady().then(async () => {
  // The dev instance has no app bundle, so give its dock tile the same icon the packaged app gets.
  if (!app.isPackaged && process.platform === "darwin") app.dock?.setIcon(path.join(__dirname, "..", "build", "icon.png"));
  installMenu();
  fixPath();
  loadLogins();
  // Present as plain Chromium everywhere except Google sign-in. TikTok refuses video for clients that
  // announce Electron, so the UA is built from scratch with no app or Electron token. It is set as the
  // app wide fallback, so every renderer reports it: top frames, cross-site iframes and workers alike.
  // Client hints are left as Chromium reports them. An earlier version claimed the "Google Chrome" brand
  // through a CDP override, but that only reaches the top frame, so cross-site iframes still said
  // Electron. Cloudflare's checkbox runs in such an iframe, saw two different browsers and looped forever
  // (x.com, November 2026). One consistent identity in every frame matters more than the brand name.
  const chromeFull = process.versions.chrome;
  const chromeMajor = chromeFull.split(".")[0];
  const chromeUA = `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeMajor}.0.0.0 Safari/537.36`;
  // Google sign-in is the exception. A UA shaped exactly like stock Chrome gets Google's full Chrome
  // checks, which an embedded runtime fails ("This browser or app may not be secure"). A Firefox UA is
  // rejected too. Electron's own UA, with its Electron token, gets the flow Google serves to embedded
  // browsers and signs in, 2FA and OAuth consent included. Measured in stablyai/orca#11518 and
  // Rakosn1cek/Mise-browser#19. So a tab on accounts.google.com presents Electron as it is, headers and
  // navigator alike, and goes back to Chrome when it leaves.
  const electronUA = session.defaultSession.getUserAgent();
  app.userAgentFallback = chromeUA;
  const electronBrands = [
    { brand: "Not?A_Brand", version: "99" },
    { brand: "Chromium", version: chromeMajor },
  ];
  const electronSecChUa = electronBrands.map((b) => `"${b.brand}";v="${b.version}"`).join(", ");
  const electronSecChUaFull = electronBrands.map((b) => `"${b.brand}";v="${b.brand === "Not?A_Brand" ? "99.0.0.0" : chromeFull}"`).join(", ");
  // Electron has none of Chrome's passkey interface (the "use your phone" QR code, the Touch ID passkey picker), so
  // when Google verifies with a passkey the step dead-ends ("Make sure Bluetooth is on"). On Google sign-in only, the
  // page is told passkeys are not supported, so Google offers the password, a phone prompt or a code instead.
  const HIDE_PASSKEYS_ON_GOOGLE = `(() => {
    if (location.hostname !== "accounts.google.com") return;
    try { Object.defineProperty(window, "PublicKeyCredential", { value: undefined, configurable: true, writable: true }); } catch (e) {}
    try {
      const c = navigator.credentials;
      if (!c) return;
      const refuse = () => Promise.reject(new DOMException("Passkeys are not supported in this browser.", "NotSupportedError"));
      const get = c.get.bind(c), create = c.create.bind(c);
      c.get = (o) => (o && o.publicKey ? refuse() : get(o));
      c.create = (o) => (o && o.publicKey ? refuse() : create(o));
    } catch (e) {}
  })();`;
  const isGoogleSignIn = (u: string) => {
    try { return new URL(u).hostname === "accounts.google.com"; } catch { return false; }
  };
  // Tabs and popups currently showing Google sign-in. Everything they load (gstatic scripts, logging)
  // carries the same identity as the page, so Google never sees two browsers in one sign-in.
  const onGoogleSignIn = new Set<number>();
  session.defaultSession.setUserAgent(chromeUA);
  session.defaultSession.webRequest.onBeforeSendHeaders((details, cb) => {
    const h = details.requestHeaders;
    // A page load is judged by its own URL, so the redirect out of Google back to the site that asked (Cloudflare's
    // OIDC callback, for one) already goes out as Chrome. Subresources follow the page they belong to.
    const google = isGoogleSignIn(details.url) || (details.resourceType !== "mainFrame" && details.webContentsId != null && onGoogleSignIn.has(details.webContentsId));
    for (const k of Object.keys(h)) {
      const l = k.toLowerCase();
      if (!google) continue;
      if (l === "user-agent") h[k] = electronUA;
      else if (l === "sec-ch-ua") h[k] = electronSecChUa;
      else if (l === "sec-ch-ua-full-version-list") h[k] = electronSecChUaFull;
    }
    cb({ requestHeaders: h });
  });
  // Make navigator.userAgent and navigator.userAgentData match the headers, for every page and popup.
  app.on("web-contents-created", (_e, wc) => {
    if (wc.getType() !== "window" && wc.getType() !== "browserView") return;
    const metadata = (list: typeof electronBrands) => ({
      brands: list,
      fullVersionList: list.map((b) => ({ brand: b.brand, version: b.brand === "Not?A_Brand" ? "99.0.0.0" : chromeFull })),
      fullVersion: chromeFull,
      platform: "macOS",
      platformVersion: "15.0.0",
      architecture: process.arch === "arm64" ? "arm" : "x86",
      model: "",
      mobile: false,
    });
    // Only Google sign-in gets an override. Everywhere else an empty user agent clears it, so the page
    // reports exactly what its iframes and workers report.
    const present = (google: boolean) =>
      wc.debugger.sendCommand("Emulation.setUserAgentOverride", google ? { userAgent: electronUA, platform: "MacIntel", userAgentMetadata: metadata(electronBrands) } : { userAgent: "" }).catch(() => {});
    const id = wc.id;
    wc.once("destroyed", () => onGoogleSignIn.delete(id));
    try {
      wc.debugger.attach("1.3");
      present(false);
      // Runs in every document before the page's own scripts, including Google sign-in popups and frames.
      wc.debugger.sendCommand("Page.enable").catch(() => {});
      wc.debugger.sendCommand("Page.addScriptToEvaluateOnNewDocument", { source: HIDE_PASSKEYS_ON_GOOGLE, runImmediately: true }).catch(() => {});
    } catch {}
    // Swap identity as the navigation starts, before the document loads, and again on each server redirect: signing in
    // ends with Google redirecting back to the site, which must land as Chrome. Sites like Cloudflare tie the new session
    // to the browser that finished the sign-in, so landing as Electron and then reloading as Chrome logged you straight out.
    const swap = (details: any) => {
      if (!details.isMainFrame || details.isSameDocument) return;
      const g = isGoogleSignIn(details.url);
      if (g === onGoogleSignIn.has(id)) return;
      if (g) onGoogleSignIn.add(id);
      else onGoogleSignIn.delete(id);
      if (wc.debugger.isAttached()) present(g);
    };
    wc.on("did-start-navigation", swap);
    wc.on("did-redirect-navigation", swap);
  });
  toolBridge = await startToolServer(targetForTask, (taskId, rel) => {
    const task = state.tasks.find((t) => t.id === taskId);
    if (!task) return "Unknown project.";
    const file = path.isAbsolute(rel) ? rel : path.join(task.cwd, rel);
    if (!previewable(file)) return "Only .html, .md, .svg, .png, .jpg, .gif, .webp, .pdf, .mp4, .mov and .webm files can be previewed.";
    if (!existsSync(file)) return `${file} does not exist yet. Write the file first.`;
    send("preview:open", { taskId, file });
    return `Opened ${file} in a new tab. It reloads when the file changes.`;
  }, tabTool, (key, name, args) => swarms!.tool(key, name, args));
  startSwarms();
  sweepStale(stateDir);
  adblock.start(session.defaultSession);
  registerProtocol();
  createWindow();
  timeTracker = createTimeTracker({ stateDir, win: () => win, activeTask: () => state.activeTaskId || null, tracked: timeTracked });
  if (win) timeTracker.bindWindow(win);
});
ipcMain.handle("time:today", () => {
  if (!timeTracker) return null;
  const t = timeTracker.today();
  const colors = timeProjects();
  return { total: t.total, segs: t.segs.filter((g) => g.k === "you").map((g) => ({ s: g.s, e: g.e, c: colors[g.p]?.color ?? 8 })) };
});
// Every way out ends here: cmd Q and a log out skip window-all-closed, and closing the last window quits. What the agents
// started is ended before Relay goes, since nothing can end it afterwards.
let cleanedUp = false;
function cleanUp() {
  if (cleanedUp) return;
  cleanedUp = true;
  timeTracker?.stop();
  for (const p of ptys.values()) p.kill();
  swarms?.shutdown();
  endAllOwnedSync();
  for (const conv of [...agents.keys()]) stopAgent(conv);
  forgetOwner(stateDir);
}
app.on("will-quit", cleanUp);
app.on("window-all-closed", () => {
  cleanUp();
  app.quit();
});
