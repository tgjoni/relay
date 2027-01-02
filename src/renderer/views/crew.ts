// What a swarm looks like in its conversation: the dock of workers above the composer, the question or the one commit
// approval, and builds side by side. Main owns the state (src/main/swarm.ts) and sends all of it on every change.
import { esc } from "../types";
import { setOverlay } from "../overlay";
import { SubCard } from "./agents-card";
import type { FileChange, SwarmView, WorkerState, WorkerView } from "../../main/swarm-types";

let swarms: SwarmView[] = [];
const watchers = new Set<() => void>();
export const onSwarmChange = (cb: () => void) => {
  watchers.add(cb);
  return () => void watchers.delete(cb);
};
const take = (v: SwarmView[]) => {
  swarms = v || [];
  watchers.forEach((f) => f());
};
relay.swarm.onState(take);
relay.swarm.list().then(take);

// The newest swarm of a conversation: the one running, or else the last one finished.
export const swarmOf = (conv: string) => swarms.find((s) => s.conv === conv && s.status === "active") || swarms.filter((s) => s.conv === conv && s.status === "done").pop();
export const swarmActive = (conv: string) => swarmOf(conv)?.status === "active";
const RUNNING: WorkerState[] = ["building", "fixing", "reviewing", "queued"];
const running = (s: SwarmView) => s.workers.filter((w) => RUNNING.includes(w.state)).length;
const choosing = (s: SwarmView) => s.kind === "builds" && s.status === "active" && !s.kept && !s.approval && !running(s) && s.workers.some((w) => w.state === "ready");
export type Need = { id: string; taskId: string; conv: string; text: string };
// Everything waiting on the user, oldest first, across projects.
export function needs(): Need[] {
  return swarms.filter((s) => s.status === "active").sort((a, b) => a.startedAt - b.startedAt).flatMap((s) => {
    const at = { taskId: s.taskId, conv: s.conv };
    return [
      ...s.asks.map((a) => ({ ...at, id: a.id, text: a.question })),
      ...(s.approval?.state === "open" ? [{ ...at, id: `${s.id}-ok`, text: `Commit and merge into ${s.branch}?` }] : []),
      ...(choosing(s) ? [{ ...at, id: `${s.id}-pick`, text: `Pick one of ${s.workers.length} builds` }] : []),
    ];
  });
}
export function projectSwarm(taskId: string): "needs-you" | "running" | null {
  if (needs().some((n) => n.taskId === taskId)) return "needs-you";
  return swarms.some((s) => s.taskId === taskId && s.status === "active" && running(s)) ? "running" : null;
}

const dot = (kind: string) => `<i class="crew-dot ${kind}"></i>`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const DOT: Record<WorkerState, string> = { queued: "wait", building: "run", fixing: "run", reviewing: "run", waiting: "need", ready: "ok", stuck: "bad", failed: "bad", stopped: "", paused: "" };
const STEP: Record<WorkerState, [number, string]> = {
  queued: [0, "Waiting"], building: [1, "Building"], fixing: [1, "Fixing"], waiting: [1, "Asking"], reviewing: [2, "Reviewing"], ready: [3, "Ready"], stuck: [1, "Stuck"], failed: [1, "Failed"], stopped: [0, "Stopped"], paused: [0, "Paused"],
};
// Research has no review and nothing to fit together.
const READ: Partial<Record<WorkerState, [number, string]>> = { building: [1, "Reading"], fixing: [1, "Reading"], reviewing: [2, "Reporting"], ready: [3, "Done"] };
const mins = (w: WorkerView) => {
  const s = Math.max(1, Math.round(((w.ended || Date.now()) - w.started) / 1000));
  return s < 60 ? `${s}s` : `${Math.round(s / 60)}m`;
};
const pic = (shot?: string) => (shot ? `<img src="file://${encodeURI(shot)}" alt="">` : "");
const btn = (act: string, label: string, arg = "", cls = "") => `<button type="button" class="crew-btn ${cls}" data-act="${act}" data-a="${esc(arg)}">${esc(label)}</button>`;
const link = (act: string, label: string, arg = "") => `<button type="button" class="crew-link" data-act="${act}" data-a="${esc(arg)}">${esc(label)}</button>`;
const line = (text: string, right = "", cls = "") => `<div class="crew-line ${cls}"><span>${text}</span>${right}</div>`;
const checksText = (cs: { cmd: string; ok: boolean }[]) => (cs.length ? `${cs.map((c) => `<code>${esc(c.cmd)}</code>`).join(", ")} ${cs.length === 1 ? "passes" : "all pass"}` : "No checks were run");

export class CrewPanel {
  readonly el = document.createElement("div");
  private rows = new Set<string>();
  private dock: boolean | null = null;
  private showDecided = false;
  private showLater = false;
  private message: string | null = null;
  private tab = 0;
  private armed = "";
  private busy = "";
  private last = "";
  private off: () => void;
  constructor(private conv: string, private compose: (text: string) => void) {
    this.el.className = "crew";
    this.el.hidden = true;
    this.el.addEventListener("click", (e) => {
      const b = (e.target as Element).closest<HTMLElement>("[data-act]");
      if (b) this.act(b.dataset.act!, b.dataset.a || "");
    });
    this.el.addEventListener("input", (e) => {
      if ((e.target as Element).classList.contains("crew-msg")) this.message = (e.target as HTMLTextAreaElement).value;
    });
    // 1, 2 and 3 pick an option, but only while the card itself has the keyboard: in the composer they are just text.
    this.el.addEventListener("keydown", (e) => {
      if ((e.target as Element).tagName === "TEXTAREA" || e.metaKey || e.ctrlKey || e.altKey) return;
      const b = this.el.querySelector<HTMLElement>(`.crew-card [data-key="${e.key}"]`);
      if (!b) return;
      e.preventDefault();
      this.act(b.dataset.act!, b.dataset.a || "");
    });
    this.off = onSwarmChange(() => this.render());
    this.render();
  }
  dispose() {
    this.off();
  }
  focus() {
    this.showLater = true;
    this.render();
    const c = this.el.querySelector<HTMLElement>(".crew-card");
    c?.focus();
    c?.scrollIntoView({ block: "nearest" });
    return !!c;
  }
  placeholder(): string | null {
    const s = swarmOf(this.conv);
    if (!s || s.status !== "active") return null;
    if (s.asks.length) return "Or answer in your own words";
    if (s.approval) return "Or ask for changes first";
    if (choosing(s)) return "Or mix them: say what to take from which";
    // A panel takes nothing from the composer: what is typed goes to the conversation's own agent.
    return running(s) && s.kind !== "builds" && !s.panel ? "Add something, or leave it running" : null;
  }
  private async act(act: string, a: string) {
    const s = swarmOf(this.conv);
    if (!s) return;
    const run = (what: string, x?: string, y?: string | number) => relay.swarm.do(what, s.id, x, y);
    switch (act) {
      case "row": this.rows.has(a) ? this.rows.delete(a) : this.rows.add(a); break;
      case "dock": this.dock = !this.dockOpen(s); break;
      case "decided": this.showDecided = !this.showDecided; break;
      case "change": this.compose(`Change this: "${a}". Instead, `); break;
      case "own": this.compose(""); break;
      case "tab": this.tab = Number(a); break;
      case "reopen": this.showLater = true; break;
      case "later": this.showLater = false; run("later"); break;
      case "answer": run("answer", s.asks[0]?.id, Number(a)); break;
      case "approve":
        this.showLater = false;
        run("approve", a, this.message ?? s.approval?.message ?? "");
        this.message = null;
        break;
      case "code": showDiff(a === "result" ? "Changes" : s.workers.find((w) => w.id === a)?.title || "Changes", await run("diff", a)); break;
      case "chart":
      case "open": {
        this.busy = act === "chart" ? act : a;
        this.render();
        const r = await run(act, a || undefined);
        this.busy = "";
        if (r && !r.ok) this.note(r.error);
        break;
      }
      case "close":
        if (this.armed !== "close" && s.status === "active") {
          this.armed = "close";
          setTimeout(() => ((this.armed = ""), this.render()), 4000);
        } else run("close");
        break;
      default: run(act, a || undefined);
    }
    this.render();
  }
  private error = "";
  private note(text: string) {
    this.error = text;
    setTimeout(() => ((this.error = ""), this.render()), 8000);
  }
  private dockOpen(s: SwarmView) {
    return this.dock ?? !(s.asks.length || s.approval || s.done || s.status === "done");
  }

  render() {
    const s = swarmOf(this.conv);
    const html = s ? this.html(s) : "";
    if (html === this.last) return;
    this.last = html;
    const typing = this.el.querySelector<HTMLTextAreaElement>(".crew-msg");
    const caret = typing && document.activeElement === typing ? [typing.selectionStart, typing.selectionEnd] : null;
    const held = !caret && this.el.contains(document.activeElement);
    const top = this.el.scrollTop;
    this.el.hidden = !html;
    this.el.innerHTML = html;
    this.el.scrollTop = top;
    const box = this.el.querySelector<HTMLTextAreaElement>(".crew-msg");
    if (caret && box) (box.focus(), box.setSelectionRange(caret[0], caret[1]));
    else if (held) this.el.querySelector<HTMLElement>(".crew-card")?.focus();
  }
  private html(s: SwarmView): string {
    const err = this.error ? `<div class="crew-err">${esc(this.error)}</div>` : "";
    if (s.kind === "builds" && !s.approval && !s.done) return this.builds(s) + err;
    if (s.panel) return this.panel(s) + err + this.workers(s);
    const all = needs();
    const at = all.findIndex((n) => n.conv === this.conv);
    const jump = at >= 0 && all.length > 1 ? `<span class="crew-jump">${at + 1} of ${all.length}<kbd>⌘J</kbd>next</span>` : "";
    const card = s.done ? this.done(s) : s.asks.length ? this.ask(s, jump) : s.approval ? this.approval(s, jump) : "";
    return this.decided(s) + card + err + this.workers(s);
  }
  private ask(s: SwarmView, jump: string): string {
    const q = s.asks[0];
    const looks = q.options.some((o) => o.agent);
    const mine = `<span class="crew-pick">My pick</span>`;
    const head = `<div class="crew-q">${dot("need")}<div><b>${esc(q.question)}</b>${q.why ? `<p>${esc(q.why)}</p>` : ""}</div>${jump}</div>`;
    const body = looks
      ? `<div class="crew-grid">${q.options.map((o, i) => `<div class="crew-col${q.pick === i ? " best" : ""}"><div class="crew-ch"><b>${i + 1}. ${esc(o.label)}</b>${q.pick === i ? mine : ""}<span class="grow"></span>${o.agent && o.hasPage ? link("open", this.busy === o.agent ? "Opening" : "Open", o.agent) : ""}${o.agent ? link("code", "Code", o.agent) : ""}</div>${o.shot ? `<div class="crew-shot">${pic(o.shot)}</div>` : ""}<div class="crew-cb">${o.detail ? `<span>${esc(o.detail)}</span>` : ""}<button type="button" class="crew-btn${q.pick === i ? " main" : ""}" data-act="answer" data-a="${i}" data-key="${i + 1}">Use this</button></div></div>`).join("")}</div>`
      : q.options.map((o, i) => `<button type="button" class="crew-opt" data-act="answer" data-a="${i}" data-key="${i + 1}"><kbd>${i + 1}</kbd><span><b>${esc(o.label)}</b>${o.detail ? `<small>${esc(o.detail)}</small>` : ""}</span>${q.pick === i ? mine : ""}</button>`).join("") +
        `<button type="button" class="crew-opt" data-act="own" data-key="${q.options.length + 1}"><kbd>${q.options.length + 1}</kbd><span><b>Something else</b><small>Say it in your own words.</small></span></button>`;
    return `<div class="crew-card need" tabindex="-1" role="group" aria-label="Question">${head}${body}</div>`;
  }
  private approval(s: SwarmView, jump: string): string {
    const a = s.approval!;
    if (a.state === "working") return `<div class="crew-card" tabindex="-1"><div class="crew-q">${dot("run")}<div><b>${esc(a.working || "Working")}</b></div></div></div>`;
    if (a.state === "later" && !this.showLater) return `<div class="crew-chip">${dot("need")}<span>Not committed yet</span>${link("reopen", "Commit")}</div>`;
    const back = s.workers.reduce((n, w) => n + w.sentBack, 0);
    const skipped = s.workers.filter((w) => w.state === "ready" && w.reviewed === "skipped").length;
    const review = s.kept ? "" : line(`${back ? `The reviewer sent work back ${plural(back, "time")}, now fixed` : "The reviewer found no problems"}${skipped ? `. ${plural(skipped, "part")} could not be reviewed` : ""}`);
    return (
      `<div class="crew-card need" tabindex="-1" role="group" aria-label="Commit approval"><div class="crew-q">${dot("need")}<div><b>Commit and merge into ${esc(s.branch)}?</b><p>${a.moved ? esc(a.moved) : "Nothing has been committed yet. This OK covers these changes only."}</p></div>${jump}</div>` +
      `<div class="crew-facts">${a.summary ? line(esc(a.summary)) : ""}${line(checksText(a.checks))}${review}${line(`${plural(a.files.length, "file")} changed`, link("code", "See code", "result"))}` +
      `${a.hasPage ? line("It runs as a test copy, not in your project yet", link("open", this.busy === "result" ? "Opening" : "Try it", "result")) : ""}</div>` +
      `<textarea class="crew-msg" rows="${Math.min(6, (this.message ?? a.message).split("\n").length)}" aria-label="Commit message" spellcheck="false">${esc(this.message ?? a.message)}</textarea>` +
      `${a.error ? `<div class="crew-err">${esc(a.error)}</div>` : ""}` +
      `<div class="crew-acts">${btn("approve", "Commit and merge", "merge", "main")}${btn("approve", "Commit to a branch", "branch")}<span class="grow"></span>${btn("later", "Not yet", "", "quiet")}</div></div>`
    );
  }
  private done(s: SwarmView): string {
    const d = s.done!;
    const title = d.how === "merge" ? `Merged into ${esc(d.branch)}` : `Committed to ${esc(d.branch)}`;
    return (
      `<div class="crew-card" tabindex="-1"><div class="crew-q">${dot(d.busy ? "run" : "ok")}<div><b>${title}</b><p><code>${esc(d.commit.slice(0, 8))}</code> ${esc(s.approval?.message.split("\n")[0] || "")}</p></div>${d.busy ? `<span class="crew-jump">${esc(d.busy)}</span>` : `${d.canUndo ? btn("undo", "Undo") : ""}${btn("close", "Clear", "", "quiet")}`}</div>` +
      `<div class="crew-facts">${d.pushed ? line("Pushed") : d.canPush ? line("Not pushed. That needs its own OK.", d.busy ? "" : link("push", "Push")) : ""}${line("What each worker did, and when", this.chart(s))}</div>${d.error ? `<div class="crew-err">${esc(d.error)}</div>` : ""}</div>`
    );
  }
  // A research panel: which round it is in, and at the end the page with the summary and every report.
  private panel(s: SwarmView): string {
    const p = s.panel!;
    const asked = `<p>${esc(p.question.length > 220 ? `${p.question.slice(0, 220)}...` : p.question)}</p>`;
    if (p.stage !== "done") {
      const title = p.stage === "first" ? "Round 1 of 2: each model researches on its own" : p.stage === "check" ? "Round 2 of 2: each reads the others and checks their sources" : `${esc(p.by || "One of them")}, picked at random, is writing the summary`;
      return `<div class="crew-card" tabindex="-1"><div class="crew-q">${dot("run")}<div><b>${title}</b>${asked}</div></div><div class="crew-facts">${line("Web only. They cannot read your files, notes or connectors.", "", "soft")}</div></div>`;
    }
    const title = p.summarized ? "Research done" : "Research ended without a summary";
    const fact = p.summarized ? `${esc(p.by || "One of them")} was picked at random to write the summary. Every report is on the page in full.` : p.file ? "The reports that were finished are on the page." : "";
    return (
      `<div class="crew-card" tabindex="-1"><div class="crew-q">${dot(p.summarized ? "ok" : "bad")}<div><b>${title}</b>${asked}</div>${p.file ? btn("open", this.busy === "report" ? "Opening" : "Open report", "report", "main") : ""}${btn("close", "Clear", "", "quiet")}</div>` +
      `${fact ? `<div class="crew-facts">${line(fact)}</div>` : ""}${p.error ? `<div class="crew-err">${esc(p.error)}</div>` : ""}</div>`
    );
  }
  private decided(s: SwarmView): string {
    if (!s.decided.length) return "";
    const open = this.showDecided;
    return `<div class="crew-box"><button type="button" class="crew-dh" data-act="decided" aria-expanded="${open}"><b>Decided without you</b><span class="grow"></span><span>${s.decided.length}</span><i class="crew-chev${open ? " open" : ""}"></i></button>${open ? s.decided.map((d) => line(esc(d.text), link("change", "Change", d.text))).join("") : ""}</div>`;
  }
  // There is something to draw once a worker has started.
  private chart(s: SwarmView): string {
    return s.workers.some((w) => w.started) ? link("chart", this.busy === "chart" ? "Opening" : "Chart") : "";
  }
  private workers(s: SwarmView): string {
    if (s.done) return "";
    const n = running(s);
    const bad = s.workers.filter((w) => w.state === "stuck" || w.state === "failed").length;
    const paused = s.workers.filter((w) => w.state === "paused").length;
    const summary = [n ? `${n} working` : "", bad ? plural(bad, "problem") : "", paused ? `${paused} paused` : ""].filter(Boolean).join(", ") || (s.panel ? `${s.workers.filter((w) => w.state === "ready" && !w.role).length} of ${plural(s.workers.filter((w) => !w.role).length, "model")} finished` : s.kind === "research" ? `${s.workers.filter((w) => w.state === "ready").length} of ${plural(s.workers.length, "research worker")} finished` : s.workers.every((w) => w.state === "ready") ? "All parts ready" : "Nothing running");
    if (!this.dockOpen(s)) return `<div class="crew-chips"><button type="button" class="crew-chip" data-act="dock">${dot(bad ? "bad" : n ? "run" : "ok")}<span>${summary}</span><i class="crew-chev"></i></button>${this.chart(s)}</div>`;
    // A finished panel has its Clear on the card above.
    const acts = s.panel && s.status === "done" ? "" : `${n ? btn("stop", "Stop all", "", "quiet") : ""}${s.status === "done" ? btn("close", "Clear", "", "quiet") : btn("close", this.armed === "close" ? "Click again to discard" : "Discard", "", "quiet")}`;
    const left = s.leftOut ? line(`${plural(s.leftOut, "file")} you have not committed ${s.leftOut === 1 ? "is" : "are"} not in the workers' copies`, "", "soft") : "";
    return `<div class="crew-box dock"><div class="crew-dh"><button type="button" class="crew-fold" data-act="dock"><b>${summary}</b><i class="crew-chev open"></i></button><span class="grow"></span>${this.chart(s)}${acts}</div>${left}${s.workers.map((w) => this.row(s, w)).join("")}</div>`;
  }
  private row(s: SwarmView, w: WorkerView): string {
    const reads = s.kind === "research";
    const [n, label] = s.panel && w.state === "fixing" ? [2, "Checking"] : reads && READ[w.state] ? READ[w.state]! : STEP[w.state];
    const open = this.rows.has(w.id);
    const main = `<button type="button" class="crew-row" data-act="row" data-a="${w.id}" aria-expanded="${open}">${dot(DOT[w.state])}<span class="crew-rt"><b>${esc(w.title)}</b><small>${esc(w.error || w.now)}</small></span><span class="crew-steps">${[1, 2, 3].map((i) => `<i class="${i <= n ? "f" : ""}"></i>`).join("")}<span>${label}</span></span></button>`;
    if (!open) return main;
    const part = (h: string, body: string) => (body ? `<div class="crew-part"><h4>${h}</h4>${body}</div>` : "");
    const p = (t: string) => `<p>${esc(t)}</p>`;
    const acts = [
      w.files.length ? link("code", "See code", w.id) : "",
      w.hasPage && w.state === "ready" ? link("open", this.busy === w.id ? "Opening" : "Open", w.id) : "",
      RUNNING.includes(w.state) || w.state === "waiting" ? link("stop", "Stop", w.id) : "",
      s.panel && w.state === "paused" && s.status === "active" ? link("stop", "Leave it out", w.id) : "",
      ["stopped", "paused", "failed"].includes(w.state) && s.status === "active" && w.role !== "summary" ? link("resume", "Carry on", w.id) : "",
    ].join("");
    return `${main}<div class="crew-more">${part("Task", p(w.task.length > 700 ? `${w.task.slice(0, 700)}...` : w.task))}${part("Lately", RUNNING.includes(w.state) ? w.steps.slice(-4).map(p).join("") : "")}${part("Report", w.report ? (reads ? `<div class="sb-result msg assistant">${SubCard.md(w.report)}</div>` : p(w.report)) : "")}${part("The reviewer found", w.problems.map(p).join(""))}${part("Files", fileList(w.files))}${w.checks.some((c) => !c.ok) ? part("Failed check", w.checks.filter((c) => !c.ok).map((c) => `<pre>${esc(`$ ${c.cmd}\n${(c.output || "").slice(-1200)}`)}</pre>`).join("")) : ""}${acts ? `<div class="crew-links">${acts}</div>` : ""}</div>`;
  }
  private builds(s: SwarmView): string {
    const n = running(s);
    const sel = Math.min(this.tab, s.workers.length - 1);
    const head = `<div class="crew-dh"><b>${n ? `${n} of ${s.workers.length} still building` : `${s.workers.length} builds of the same request`}</b><span class="crew-title">${esc(s.title)}</span><span class="grow"></span>${this.chart(s)}${n ? btn("stop", "Stop all", "", "quiet") : ""}${btn("close", this.armed === "close" ? "Click again to discard" : "Discard", "", "quiet")}</div>`;
    const tabs = `<div class="crew-tabs">${s.workers.map((w, i) => `<button type="button" data-act="tab" data-a="${i}" class="${i === sel ? "on" : ""}">${dot(DOT[w.state])}${esc(w.title)}</button>`).join("")}</div>`;
    const col = (w: WorkerView, i: number) => {
      const best = s.best?.id === w.id;
      const ok = w.state === "ready";
      const shot = w.shot ? `<div class="crew-shot">${pic(w.shot)}</div>` : ok ? `<div class="crew-shot none">${!w.hasPage ? "Nothing to look at" : w.noShot ? "No picture. Open it to look." : "Taking a picture"}</div>` : `<div class="crew-shot none">${esc(w.now)}</div>`;
      const text = best ? s.best!.why : w.error || (ok ? w.report || "" : "");
      return `<div class="crew-col${best ? " best" : ""}${i === sel ? " sel" : ""}"><div class="crew-ch">${ok ? "" : dot(DOT[w.state])}<b>${i + 1}. ${esc(w.title)}</b>${best ? `<span class="crew-pick">My pick</span>` : ""}<span class="grow"></span>${ok && w.hasPage ? link("open", this.busy === w.id ? "Opening" : "Open", w.id) : ""}${ok ? link("code", "Code", w.id) : ""}</div>${shot}<div class="crew-cb"><span${w.error ? ' class="bad"' : ""}>${esc(text)}</span>${ok ? `<small>${checksText(w.checks)}. ${plural(w.files.length, "file")}, ${mins(w)}</small>` : w.state === "failed" || w.state === "paused" || w.state === "stopped" ? link("resume", "Carry on", w.id) : ""}${ok ? `<button type="button" class="crew-btn${best ? " main" : ""}" data-act="keep" data-a="${w.id}" data-key="${i + 1}"${s.kept ? " disabled" : ""}>${s.kept === w.id ? "Checking it" : "Keep this one"}</button>` : ""}</div></div>`;
    };
    return `<div class="crew-card wide${choosing(s) ? " need" : ""}" tabindex="-1">${head}${tabs}<div class="crew-grid tabbed">${s.workers.map(col).join("")}</div></div>`;
  }
}
function fileList(files: FileChange[]): string {
  const row = (f: FileChange) => `<div class="crew-file"><span>${esc(f.path)}</span><span class="df-add">+${f.add}</span><span class="df-del">-${f.del}</span></div>`;
  return files.slice(0, 12).map(row).join("") + (files.length > 12 ? `<p>${files.length - 12} more</p>` : "");
}

// The code, for when the user wants to look. Nothing asks them to.
function showDiff(title: string, diff: string) {
  const box = document.createElement("div");
  box.className = "overlay crew-diff";
  const parts = (diff || "").split(/^(?=diff --git )/m).filter(Boolean);
  const file = (p: string) => {
    const name = /^\+\+\+ b\/(.+)$/m.exec(p)?.[1] || /^--- a\/(.+)$/m.exec(p)?.[1] || /^diff --git a\/.+ b\/(.+)$/m.exec(p)?.[1] || "File";
    const at = p.search(/^@@/m);
    const lines = at < 0 ? [] : p.slice(at).replace(/\n$/, "").split("\n");
    const body = lines.slice(0, 1500).map((l) => (l.startsWith("@@") ? `<div class="dl gap"><span class="dm"></span><span class="dt">${esc(l.replace(/^@@ .*? @@ ?/, "") || "...")}</span></div>` : l.startsWith("\\") ? "" : `<div class="dl ${l[0] === "+" ? "add" : l[0] === "-" ? "del" : ""}"><span class="dm">${esc(l[0] || " ")}</span><span class="dt">${esc(l.slice(1)) || " "}</span></div>`)).join("");
    const add = lines.filter((l) => l[0] === "+").length, del = lines.filter((l) => l[0] === "-").length;
    return `<details class="diffcard"${lines.length <= 400 ? " open" : ""}><summary><span class="df-name">${esc(name)}</span><span class="df-add">+${add}</span><span class="df-del">-${del}</span></summary><div class="df-body">${body || `<div class="dl gap"><span class="dt">Not text</span></div>`}</div></details>`;
  };
  box.innerHTML = `<div class="crew-sheet" role="dialog" aria-label="${esc(title)}"><div class="crew-sh"><b>${esc(title)}</b><span>${plural(parts.length, "file")}</span><span class="grow"></span><button type="button" class="crew-btn quiet">Close</button></div><div class="crew-sb">${parts.slice(0, 200).map(file).join("") || "No changes."}</div></div>`;
  const close = () => {
    box.remove();
    window.removeEventListener("keydown", key, true);
    setOverlay(false);
  };
  const key = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    close();
  };
  box.onclick = (e) => {
    if (e.target === box || (e.target as Element).closest(".crew-sh button")) close();
  };
  window.addEventListener("keydown", key, true);
  document.body.append(box);
  setOverlay(true);
}
