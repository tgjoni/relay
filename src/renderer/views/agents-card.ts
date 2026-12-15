// The card that shows the subagents Claude spawns: one row per agent with what it is doing right now,
// nested under the agent that spawned it, expandable to its brief, steps and result, with a timeline view.
import { esc } from "../types";

export type SubStatus = "running" | "completed" | "failed" | "stopped";
export type Sub = {
  id: string; // the Agent tool_use id that spawned it
  parent?: string; // the Agent tool_use id of the agent that spawned this one
  taskId?: string;
  desc: string;
  kind: string;
  prompt: string;
  background: boolean;
  status: SubStatus;
  started: number;
  ended?: number;
  now?: string;
  summary?: string;
  steps: { label: string; at: number }[];
  tools: number;
  tokens: number;
  ctx: number;
  card: SubCard;
};

const WINDOW = 200000;
const dur = (ms: number) => {
  const sec = Math.max(0, Math.round(ms / 1000));
  return sec < 60 ? `${sec}s` : sec < 3600 ? `${Math.floor(sec / 60)}m ${String(sec % 60).padStart(2, "0")}s` : `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m`;
};
const fmtTok = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));
// The gist of a result for its row: the first real line, joined with the next when it only introduces it.
const firstLine = (t: string) => {
  const lines = t.split("\n").map((l) => l.replace(/\*\*|`{1,3}/g, "").replace(/^\s*(#+|>|[-*]|\d+[.)])\s+/, "").trim()).filter(Boolean);
  const [a = "", b = ""] = lines;
  return a.endsWith(":") && b ? `${a} ${b}` : a;
};
// Past this many agents, finished ones fold into a single line so the card never takes over the chat.
const FOLD_AT = 8;
const MAX_DONE = 12;

const cards = new Set<SubCard>();
let ticker: any;
function tick() {
  let live = false;
  for (const c of cards) {
    if (!c.el.isConnected) {
      cards.delete(c);
      continue;
    }
    if (c.running()) {
      live = true;
      c.render();
    }
  }
  if (!live) {
    clearInterval(ticker);
    ticker = undefined;
  }
}

export class SubCard {
  // Markdown renderer for results, supplied by the chat so they read like any other reply.
  static md: (text: string) => string = (t) => esc(t);
  readonly el = document.createElement("div");
  readonly subs: Sub[] = [];
  private open = new Set<string>();
  private view: "list" | "timeline" = (localStorage.getItem("relay.agents.view") as any) === "timeline" ? "timeline" : "list";
  private showDone = false;
  private queued = false;
  constructor() {
    this.el.className = "subs";
    this.el.addEventListener("click", (e) => {
      const t = e.target as HTMLElement;
      const seg = t.closest<HTMLElement>("[data-view]");
      if (seg) {
        this.view = seg.dataset.view as any;
        localStorage.setItem("relay.agents.view", this.view);
        return this.render();
      }
      if (t.closest(".sb-fold")) {
        this.showDone = !this.showDone;
        return this.render();
      }
      if (t.closest(".sb-detail")) return;
      const row = t.closest<HTMLElement>("[data-sub]");
      if (row) {
        const id = row.dataset.sub!;
        // A lane in the timeline opens that agent in the list.
        if (row.classList.contains("sb-lane")) {
          this.view = "list";
          this.open.add(id);
        } else this.open.has(id) ? this.open.delete(id) : this.open.add(id);
        this.render();
      }
    });
    cards.add(this);
  }
  running() {
    return this.subs.some((x) => x.status === "running");
  }
  add(sub: Sub) {
    this.subs.push(sub);
    this.update();
  }
  // Coalesces bursts of events into one redraw per frame, and keeps the clock ticking while anything runs.
  update() {
    if (this.running() && !ticker) ticker = setInterval(tick, 1000);
    if (this.queued) return;
    this.queued = true;
    requestAnimationFrame(() => {
      this.queued = false;
      this.render();
    });
  }
  private depth(x: Sub): number {
    let d = 0;
    for (let p = x.parent; p && d < 6; d++) p = this.subs.find((y) => y.id === p)?.parent;
    return d;
  }
  // Parents before their children; at the top level, running agents first so live work stays in view.
  private ordered(): Sub[] {
    const ids = new Set(this.subs.map((x) => x.id));
    const kids = (pid?: string) => this.subs.filter((x) => (pid ? x.parent === pid : !x.parent || !ids.has(x.parent)));
    const out: Sub[] = [];
    const walk = (list: Sub[]) => list.forEach((x) => (out.push(x), walk(kids(x.id))));
    walk(kids());
    return out;
  }
  private elapsed(x: Sub) {
    return (x.ended || Date.now()) - x.started;
  }
  private counts() {
    const c = { running: 0, completed: 0, failed: 0 };
    for (const x of this.subs) x.status === "running" ? c.running++ : x.status === "completed" ? c.completed++ : c.failed++;
    return c;
  }
  // The most agents that were running at the same moment.
  private peak() {
    const ev: [number, number][] = [];
    for (const x of this.subs) ev.push([x.started, 1], [x.ended || Date.now(), -1]);
    ev.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    let n = 0, max = 0;
    for (const [, d] of ev) max = Math.max(max, (n += d));
    return max;
  }
  render() {
    const all = this.ordered();
    const c = this.counts();
    const live = c.running > 0;
    const n = this.subs.length;
    const t0 = Math.min(...this.subs.map((x) => x.started));
    const t1 = Math.max(...this.subs.map((x) => x.ended || Date.now()));
    const tokens = this.subs.reduce((a, x) => a + x.tokens, 0);
    const title = live ? `Running ${n} agent${n === 1 ? "" : "s"}` : `${n} agent${n === 1 ? "" : "s"} finished`;
    const meta = [dur(t1 - t0), tokens ? `${fmtTok(tokens)} tokens` : "", n > 1 ? `${this.peak()} at once` : ""].filter(Boolean).join(" · ");
    const sum = [
      c.running ? `<span><i class="sb-dot run"></i>${c.running}</span>` : "",
      c.completed ? `<span><i class="sb-dot ok"></i>${c.completed}</span>` : "",
      c.failed ? `<span><i class="sb-dot bad"></i>${c.failed}</span>` : "",
    ].join("");
    const head = `<div class="sb-head"><i class="sb-dot ${live ? "run" : c.failed ? "bad" : "ok"}"></i><b>${title}</b><span class="sb-meta">${meta}</span><span class="sb-sum">${sum}</span>
      <span class="sb-seg"><button type="button" data-view="list" class="${this.view === "list" ? "on" : ""}">List</button><button type="button" data-view="timeline" class="${this.view === "timeline" ? "on" : ""}">Timeline</button></span></div>`;
    this.el.classList.toggle("live", live);
    this.el.innerHTML = head + (this.view === "timeline" ? this.timeline(all, t0, t1) : this.list(all));
  }
  // While agents run, finished top-level ones fold into one line so the live work stays in view.
  // Once everything is done the card is the report, so it lists them all, capped with a "show more".
  private list(all: Sub[]) {
    let rows = all;
    let fold = "";
    const live = this.running();
    if (live && all.length > FOLD_AT) {
      const done = all.filter((x) => x.status !== "running" && !x.parent);
      if (done.length > 1 && !this.showDone) {
        const hide = new Set<string>();
        for (const x of all) if ((x.status !== "running" && !x.parent) || (x.parent && hide.has(x.parent))) hide.add(x.id);
        rows = all.filter((x) => !hide.has(x.id));
        fold = `<button type="button" class="sb-fold"><span class="sb-stack"><i class="sb-dot ok"></i><i class="sb-dot ok"></i><i class="sb-dot ok"></i></span>${done.length} finished agent${done.length === 1 ? "" : "s"}<span class="sb-more">Show</span></button>`;
      } else if (done.length > 1) fold = `<button type="button" class="sb-fold"><span class="sb-more">Fold finished agents</span></button>`;
    } else if (!live && all.length > MAX_DONE) {
      if (!this.showDone) {
        rows = all.slice(0, MAX_DONE);
        fold = `<button type="button" class="sb-fold"><span class="sb-more">Show ${all.length - MAX_DONE} more</span></button>`;
      } else fold = `<button type="button" class="sb-fold"><span class="sb-more">Show fewer</span></button>`;
    }
    return `<div class="sb-rows">${rows.map((x) => this.row(x)).join("")}${fold}</div>`;
  }
  private row(x: Sub) {
    const d = this.depth(x);
    const st = x.status === "running" ? "run" : x.status === "completed" ? "ok" : "bad";
    const line =
      x.status === "running" ? x.now || "Starting" : x.status === "completed" ? firstLine(x.summary || "") || "Done" : x.status === "failed" ? firstLine(x.summary || "") || "Failed" : "Stopped";
    const pct = Math.min(100, (x.ctx / WINDOW) * 100);
    const open = this.open.has(x.id);
    const ctx = x.ctx && x.status === "running" ? `<span class="sb-ctx${pct > 80 ? " hot" : ""}" title="${Math.round(pct)}% of its context used"><i style="width:${pct.toFixed(0)}%"></i></span>` : "";
    const time = `<span class="sb-time">${dur(this.elapsed(x))}</span>`;
    const r = `<div class="sb-row ${st}${open ? " open" : ""}${d ? " child" : ""}" data-sub="${esc(x.id)}" style="--d:${d}" title="${open ? "Hide details" : "Show what this agent was asked and did"}">
      <i class="sb-dot ${st}"></i><span class="sb-name">${esc(x.desc)}</span>${x.kind ? `<span class="sb-kind">${esc(x.kind)}</span>` : ""}${x.background ? `<span class="sb-kind">background</span>` : ""}
      <span class="sb-now${x.status === "running" ? " shim" : ""}">${esc(line)}</span>${ctx}${time}</div>`;
    return open ? r + this.detail(x, d) : r;
  }
  private detail(x: Sub, d: number) {
    const stats = [
      `<div><b>${dur(this.elapsed(x))}</b>${x.status === "running" ? "so far" : "took"}</div>`,
      `<div><b>${x.tools}</b>tool call${x.tools === 1 ? "" : "s"}</div>`,
      `<div><b>${x.tokens ? fmtTok(x.tokens) : x.ctx ? fmtTok(x.ctx) : "-"}</b>tokens</div>`,
    ].join("");
    const steps = x.steps.slice(-8);
    return `<div class="sb-detail" style="--d:${d}">
      ${x.prompt ? `<div class="sb-lab">Asked to</div><div class="sb-brief">${esc(x.prompt.slice(0, 900))}</div>` : ""}
      <div class="sb-stats">${stats}</div>
      ${steps.length ? `<div class="sb-lab">${x.steps.length > 8 ? `Last 8 of ${x.steps.length} steps` : "Steps"}</div><div class="sb-steps">${steps.map((s, i) => `<span class="${i === steps.length - 1 && x.status === "running" ? "cur" : ""}">${esc(s.label)}</span>`).join("")}</div>` : ""}
      ${x.summary ? `<div class="sb-lab">${x.status === "failed" ? "Error" : "Result"}</div><div class="sb-result msg assistant">${SubCard.md(x.summary.slice(0, 4000))}</div>` : ""}
    </div>`;
  }
  private timeline(all: Sub[], t0: number, t1: number) {
    const span = Math.max(1000, t1 - t0);
    const pos = (t: number) => (((t - t0) / span) * 100).toFixed(2);
    const marks = [0, 0.25, 0.5, 0.75].map((f) => `<span>${dur(span * f)}</span>`).join("");
    const lanes = all.slice(0, 40).map((x) => {
      const st = x.status === "running" ? "run" : x.status === "completed" ? "ok" : "bad";
      const left = pos(x.started), right = pos(x.ended || Date.now());
      const width = Math.max(0.8, Number(right) - Number(left)).toFixed(2);
      const ticks = x.steps.map((s) => `<i style="left:${(((s.at - x.started) / Math.max(1, (x.ended || Date.now()) - x.started)) * 100).toFixed(1)}%"></i>`).join("");
      return `<div class="sb-lane" data-sub="${esc(x.id)}" title="${esc(x.desc)} · ${dur(this.elapsed(x))} · ${x.tools} tool calls"><span class="sb-ll" style="--d:${this.depth(x)}"><i class="sb-dot ${st}"></i><span>${esc(x.desc)}</span></span>
        <span class="sb-track"><span class="sb-bar ${st}" style="left:${left}%;width:${width}%">${ticks}</span></span></div>`;
    }).join("");
    const live = this.running();
    return `<div class="sb-tl"><div class="sb-axis">${marks}</div>${lanes}<div class="sb-tlfoot">${live ? "Live. " : ""}Each tick is a tool call. Click a lane to open that agent.</div></div>`;
  }
}
