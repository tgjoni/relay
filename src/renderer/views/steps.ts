// Tool calls between two pieces of prose fold into one step group: a quiet summary line that names what was done,
// thumbnails of any images the steps produced, and a list of readable rows that expand to the raw input and output.
import { esc } from "../types";
import { requestZoom } from "../artifacts";

export type StepKind = "run" | "read" | "search" | "edit" | "browser" | "other";
export type StepLabel = { kind: StepKind; verb: string; target: string };

const svg = (d: string) => `<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const ICON: Record<StepKind, string> = {
  run: svg(`<path d="M3 4.5l3 3.5-3 3.5M8 12h5"/>`),
  read: svg(`<path d="M4 1.75h5l3 3v9.5H4z"/><path d="M9 1.75v3h3"/>`),
  search: svg(`<circle cx="7" cy="7" r="4.25"/><path d="M10.25 10.25L14 14"/>`),
  edit: svg(`<path d="M10.5 2.5l3 3L6 13H3v-3z"/>`),
  browser: svg(`<circle cx="8" cy="8" r="6"/><path d="M2 8h12M8 2c1.8 1.7 2.6 3.7 2.6 6S9.8 12.3 8 14M8 2C6.2 3.7 5.4 5.7 5.4 8S6.2 12.3 8 14"/>`),
  other: svg(`<circle cx="8" cy="8" r="2.25"/>`),
};
const CHEVRON = svg(`<path d="M6 4l4 4-4 4"/>`);

const base = (p: string) => p.replace(/\/+$/, "").split("/").pop() || p;
const short = (s: string, n = 90) => (s.length > n ? s.slice(0, n - 1) + "\u2026" : s);
const unquote = (s: string) => s.replace(/^(['"])(.*)\1$/, "$2");

// Splits a shell command into words, keeping quoted strings whole. Good enough to name what a command does.
function words(cmd: string): string[] {
  return cmd.match(/'[^']*'|"(?:\\.|[^"\\])*"|\S+/g) || [];
}
// The part of a compound command that does the work: setup like cd, source and nvm is skipped.
function mainPart(cmd: string): string {
  const first = cmd.split("\n")[0];
  const parts = first.split(/\s*(?:&&|;|\|\|)\s*/).map((p) => p.trim()).filter(Boolean);
  const real = parts.find((p) => !/^(cd|source|\.|nvm|export|set|sleep)\b/.test(p));
  return real || parts[parts.length - 1] || first;
}
function fileArgs(ws: string[]): string[] {
  return ws.slice(1).filter((w) => !w.startsWith("-") && !/^\d+(,\d+)?p?$/.test(w) && /[./]/.test(w) && !/^[<>|]/.test(w)).map(unquote);
}

export function bashLabel(cmd: string, rel: (p: string) => string): StepLabel {
  const whole = cmd.trim();
  const part = mainPart(whole).split("|")[0].trim();
  const ws = words(part);
  const prog = base(ws[0] || "");
  // Scripts fed through a heredoc usually edit a file; name it when the script says which.
  if (/<<-?\s*['"]?\w+/.test(whole) && /^(python3?|node|ruby|perl|bash|sh)$/.test(prog)) {
    const f = whole.match(/(?:p|path|file)\s*=\s*['"]([^'"]+\.\w+)['"]/) || whole.match(/open\(\s*['"]([^'"]+\.\w+)['"]/);
    return f ? { kind: "edit", verb: "Edit", target: `${rel(f[1])} with a script` } : { kind: "run", verb: "Run", target: `${prog} script` };
  }
  if (prog === "grep" || prog === "rg" || prog === "ag") {
    const rest = ws.slice(1).filter((w) => !w.startsWith("-"));
    const pat = rest[0] ? unquote(rest[0]) : "";
    const where = rest.slice(1).filter((w) => !/^[<>|2]/.test(w)).map((w) => rel(unquote(w)));
    return { kind: "search", verb: "Search", target: `${short(pat, 48)}${where.length ? `  in ${short(where.join(", "), 40)}` : ""}` };
  }
  if (prog === "find") return { kind: "search", verb: "Find", target: short(ws.slice(1).map(unquote).join(" ")) };
  if (prog === "sed" && ws.includes("-i")) return { kind: "edit", verb: "Edit", target: fileArgs(ws).map(rel).pop() || "files" };
  if (["sed", "cat", "head", "tail", "less", "wc", "nl"].includes(prog)) {
    const files = fileArgs(ws).map(rel);
    const range = ws.find((w) => /^'?\d+,\d+p'?$/.test(w));
    const lines = range ? `  lines ${unquote(range).replace("p", "").replace(",", "-")}` : "";
    return files.length ? { kind: "read", verb: "Read", target: `${files.join(", ")}${lines}` } : { kind: "run", verb: "Run", target: short(part) };
  }
  if (prog === "ls") return { kind: "read", verb: "List", target: fileArgs(ws).map(rel).join(", ") || "folder" };
  if (prog === "npm" || prog === "npx" || prog === "pnpm" || prog === "yarn") return { kind: "run", verb: "Run", target: short(ws.slice(ws[1] === "run" ? 2 : 1).join(" ")) };
  if (prog === "git") return { kind: "run", verb: "Git", target: short(ws.slice(1).join(" ")) };
  if (prog === "curl") return { kind: "browser", verb: "Fetch", target: short(ws.find((w) => /^['"]?https?:/.test(w))?.replace(/['"]/g, "") || ws.slice(1).join(" ")) };
  return { kind: "run", verb: "Run", target: short(part) };
}

const pageName = (u: string) => {
  try {
    const url = new URL(u.includes("://") ? u : `https://${u}`);
    if (url.protocol === "file:") return base(decodeURIComponent(url.pathname));
    if (url.protocol === "relay:") return url.hostname === "preview" ? base(url.searchParams.get("f") || "preview") : `relay://${url.hostname}`;
    return url.hostname.replace(/^www\./, "") + (url.pathname.length > 1 ? short(url.pathname, 40) : "");
  } catch {
    return short(u, 60);
  }
};
const BROWSER_VERB: Record<string, string> = {
  navigate: "Open", snapshot: "Read page", screenshot: "Screenshot", click: "Click", click_at: "Click", type: "Type", press: "Press", fill: "Fill form",
  select: "Select", scroll: "Scroll", hover: "Hover", drag: "Drag", wait: "Wait for", text: "Read page text", eval: "Run script in page", back: "Back",
  console: "Read console", upload: "Upload", tabs: "List tabs", new_tab: "New tab", switch_tab: "Switch tab", close_tab: "Close tab",
};

export function stepLabel(name: string, input: any, cwd: string): StepLabel {
  const rel = (v: string) => {
    for (const root of [cwd, `/private${cwd}`]) if (v.startsWith(root + "/")) return v.slice(root.length + 1);
    return v.replace(/^\/Users\/[^/]+/, "~");
  };
  const p = (k: string) => (input?.[k] ? rel(String(input[k])) : "");
  switch (name) {
    case "Bash": return bashLabel(String(input?.command || ""), rel);
    case "Read": return { kind: "read", verb: "Read", target: p("file_path") };
    case "Edit": case "MultiEdit": return { kind: "edit", verb: "Edit", target: p("file_path") };
    case "Write": return { kind: "edit", verb: "Write", target: p("file_path") };
    case "Grep": return { kind: "search", verb: "Search", target: `${short(String(input?.pattern || ""), 48)}${input?.path ? `  in ${p("path")}` : ""}` };
    case "Glob": return { kind: "search", verb: "Find", target: p("pattern") };
    case "WebFetch": return { kind: "browser", verb: "Fetch", target: pageName(String(input?.url || "")) };
    case "WebSearch": return { kind: "search", verb: "Search the web", target: short(String(input?.query || "")) };
    case "TodoWrite": return { kind: "other", verb: "Update plan", target: "" };
    case "ToolSearch": return { kind: "other", verb: "Load tools", target: "" };
    case "mcp__relay__open_preview": return { kind: "browser", verb: "Open preview", target: base(p("path")) };
  }
  if (name.startsWith("mcp__relay__browser_")) {
    const a = name.slice("mcp__relay__browser_".length);
    const verb = BROWSER_VERB[a] || a;
    let target = "";
    if (a === "navigate" || a === "new_tab") target = pageName(String(input?.url || ""));
    else if (a === "type") target = input?.text != null ? `\u201c${short(String(input.text), 50)}\u201d` : "";
    else if (a === "press") target = String(input?.key || "");
    else if (a === "wait") target = String(input?.text || input?.selector || "");
    else if (a === "click_at") target = input?.x != null ? `${input.x}, ${input.y}` : "";
    else if (a === "eval") target = "";
    else target = input?.selector ? String(input.selector) : input?.ref != null ? `element ${input.ref}` : "";
    return { kind: "browser", verb, target: short(target) };
  }
  const crew: Record<string, [string, string]> = {
    swarm_research: ["Start research", input?.title], swarm_spawn: ["Start worker", input?.title], swarm_status: ["Check on the workers", ""], swarm_message: ["Message worker", input?.id], swarm_stop: ["Stop worker", input?.id], swarm_ask_user: ["Ask you", input?.question],
    swarm_note_decision: ["Decide", input?.text], swarm_combine: ["Combine the parts", ""], swarm_request_commit: ["Check, then ask to commit", String(input?.message || "").split("\n")[0]],
  };
  const c = crew[name.replace(/^mcp__relay__/, "")];
  if (c) return { kind: "other", verb: c[0], target: short(String(c[1] || ""), 60) };
  const bare = name.replace(/^mcp__/, "").replace(/__/g, " ");
  return { kind: "other", verb: bare, target: "" };
}

const dur = (ms: number) => (ms < 1000 ? "" : ms < 60000 ? `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)}s` : `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`);
const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const fileUrl = (abs: string) => "file://" + encodeURI(abs);
const MAX_THUMBS = 6;

type Step = { id: string; el: HTMLDetailsElement; label: StepLabel; started: number; ended?: number; error?: boolean };

export class StepGroup {
  el: HTMLElement;
  private head: HTMLButtonElement;
  private title: HTMLElement;
  private meta: HTMLElement;
  private media: HTMLElement;
  private list: HTMLElement;
  private steps = new Map<string, Step>();
  private thumbs = new Map<string, HTMLImageElement>();
  private closed = false;
  private timer: any;

  constructor() {
    this.el = document.createElement("div");
    this.el.className = "sg running";
    this.el.innerHTML = `<button type="button" class="sg-h"><span class="sg-lead"><span class="sg-spin"></span>${CHEVRON}</span><span class="sg-t"></span><span class="sg-m"></span></button><div class="sg-media" hidden></div><div class="sg-list" hidden></div>`;
    this.head = this.el.querySelector(".sg-h")!;
    this.title = this.el.querySelector(".sg-t")!;
    this.meta = this.el.querySelector(".sg-m")!;
    this.media = this.el.querySelector(".sg-media")!;
    this.list = this.el.querySelector(".sg-list")!;
    this.head.onclick = () => {
      const open = this.list.hidden;
      this.list.hidden = !open;
      this.el.classList.toggle("open", open);
    };
    this.timer = setInterval(() => this.render(), 1000);
    this.render();
  }

  // A row for one tool call. `card` replaces the plain row, for edits that come with their own diff card.
  add(id: string, label: StepLabel, input: any, at: number, card?: HTMLDetailsElement | null): HTMLDetailsElement {
    let el = card || null;
    if (el) el.classList.add("stp-card");
    else {
      el = document.createElement("details");
      el.className = "stp";
      const raw = typeof input?.command === "string" ? input.command : JSON.stringify(input ?? {}, null, 2);
      el.innerHTML = `<summary>${ICON[label.kind]}<span class="stp-v">${esc(label.verb)}</span><span class="stp-x">${esc(label.target)}</span><span class="stp-e"></span><span class="stp-d"></span></summary><pre class="stp-in">${esc(raw.slice(0, 4000))}</pre>`;
    }
    this.list.appendChild(el);
    this.steps.set(id, { id, el, label, started: at });
    this.render();
    return el;
  }

  finish(id: string, output: string, error: boolean, at: number) {
    const st = this.steps.get(id);
    if (!st) return;
    st.ended = at;
    st.error = error;
    if (!st.el.classList.contains("stp-card") || error) {
      const pre = document.createElement("pre");
      pre.className = "stp-out";
      pre.textContent = output.slice(0, 4000) || "(no output)";
      st.el.appendChild(pre);
    }
    if (error) {
      st.el.classList.add("err");
      const e = st.el.querySelector(".stp-e");
      if (e) e.textContent = short(output.split("\n").find((l) => l.trim()) || "failed", 80);
    }
    const d = st.el.querySelector(".stp-d");
    if (d) d.textContent = dur(at - st.started);
    this.render();
  }

  // Images a step produced (screenshots, rendered files) as small thumbnails that stay visible when folded.
  images(paths: string[]) {
    for (const abs of paths) {
      const old = this.thumbs.get(abs);
      if (old) {
        old.src = `${fileUrl(abs)}?t=${Date.now()}`;
        continue;
      }
      const img = document.createElement("img");
      img.className = "sg-thumb";
      img.alt = base(abs);
      img.title = base(abs);
      img.hidden = true;
      img.onload = () => {
        img.hidden = false;
        this.media.hidden = false;
      };
      img.onerror = () => {
        img.remove();
        this.thumbs.delete(abs);
      };
      img.onclick = () => requestZoom({ src: img.src, url: fileUrl(abs) });
      img.src = `${fileUrl(abs)}?t=${Date.now()}`;
      this.media.appendChild(img);
      this.thumbs.set(abs, img);
      while (this.thumbs.size > MAX_THUMBS) {
        const [k, v] = this.thumbs.entries().next().value as [string, HTMLImageElement];
        v.remove();
        this.thumbs.delete(k);
      }
    }
  }

  // No more steps will join: the agent wrote text, finished, or stopped. Unfinished steps count as stopped.
  close(at?: number) {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    for (const st of this.steps.values()) if (st.ended == null) st.ended = at ?? st.started;
    this.el.classList.remove("running");
    this.render();
  }

  private render() {
    const all = [...this.steps.values()];
    const running = !this.closed;
    const current = running ? [...all].reverse().find((s) => s.ended == null) || all[all.length - 1] : undefined;
    const first = all[0]?.started ?? Date.now();
    const last = Math.max(first, ...all.map((s) => s.ended ?? (running ? Date.now() : s.started)));
    const failed = all.filter((s) => s.error).length;
    if (current) {
      this.title.innerHTML = `<b>${esc(current.label.verb)}</b> ${esc(current.label.target)}`;
      this.meta.textContent = [all.length > 1 ? `step ${all.length}` : "", dur(last - first)].filter(Boolean).join(" \u00b7 ");
    } else {
      this.title.textContent = summary(all.map((s) => s.label));
      this.meta.textContent = [plural(all.length, "step"), dur(last - first)].filter(Boolean).join(" \u00b7 ");
    }
    this.el.classList.toggle("has-err", failed > 0);
    this.head.title = failed ? `${plural(failed, "step")} failed` : "";
  }
}

// "Searched 3 times, read 2 files and ran 4 commands", most frequent first, at most three parts.
function summary(labels: StepLabel[]): string {
  const n: Record<StepKind, number> = { run: 0, read: 0, search: 0, edit: 0, browser: 0, other: 0 };
  for (const l of labels) n[l.kind]++;
  const files = (k: StepKind) => new Set(labels.filter((l) => l.kind === k).map((l) => l.target.split("  ")[0])).size;
  const parts: [number, string][] = [
    [n.edit, `edited ${plural(files("edit"), "file")}`],
    [n.read, `read ${plural(files("read"), "file")}`],
    [n.search, n.search === 1 ? "searched once" : `searched ${n.search} times`],
    [n.run, `ran ${plural(n.run, "command")}`],
    [n.browser, n.browser === 1 ? "used the browser" : `${n.browser} browser steps`],
    [n.other, plural(n.other, "other step")],
  ];
  const kept = parts.filter(([c]) => c > 0).sort((a, b) => b[0] - a[0]).slice(0, 3).map(([, t]) => t);
  if (!kept.length) return "Worked";
  const text = kept.length > 1 ? `${kept.slice(0, -1).join(", ")} and ${kept[kept.length - 1]}` : kept[0];
  return text[0].toUpperCase() + text.slice(1);
}
