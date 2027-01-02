// The chart of a swarm: a row per agent, and bars for how much each was doing at that moment. A Trace is what Relay notes
// down while an agent works. chartPage turns the traces into a page that stands on its own, kept in ~/.relay/swarm/charts/.
import { promises as fs } from "node:fs";
import * as path from "node:path";

export type Turn = { from: number; to?: number; bad?: boolean };
// marks: when each tool call started. partial: some of its tokens were never reported, so the count is a minimum.
export type Trace = { turns: Turn[]; marks: number[]; tokens: number; partial?: boolean; model?: string };
export type Row = Trace & {
  title: string;
  kind: "lead" | "worker";
  // When it was asked for. Its first turn can start later, when it had to wait for a place.
  born: number;
  // What the second agent did that read its changes.
  review?: Trace;
  end: "ok" | "bad" | "open";
};
export type Chart = { title: string; what: string; at: number; rows: Row[]; now: number; running: boolean };

const MARKS_MAX = 5000;
export const newTrace = (): Trace => ({ turns: [], marks: [], tokens: 0 });
export function openTurn(t: Trace, at = Date.now()) {
  const last = t.turns[t.turns.length - 1];
  if (!last || last.to !== undefined) t.turns.push({ from: at });
}
// A turn that was cut off never says what it used.
export function closeTurn(t: Trace | undefined, bad = false, at = Date.now()) {
  const last = t?.turns[t.turns.length - 1];
  if (!t || !last || last.to !== undefined) return;
  last.to = Math.max(at, last.from);
  if (bad) (last.bad = true), (t.partial = true);
}
export function mark(t: Trace, at = Date.now()) {
  if (t.marks.length < MARKS_MAX) t.marks.push(at);
}
// Relay was closed by force while this was open. The last thing it did is the last thing known.
export const closeLost = (t: Trace | undefined) => {
  const last = t?.turns[t.turns.length - 1];
  if (t && last) closeTurn(t, true, Math.max(last.from, t.marks[t.marks.length - 1] || 0));
};
// Claude Code and Cursor name the same four numbers differently.
export function tokensOf(u: any): number {
  if (!u || typeof u !== "object") return 0;
  return ["input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens", "inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens"].reduce((n, k) => n + (Number(u[k]) || 0), 0);
}
// claude-opus-5-6-20270101 is shown as Opus 5.6. Any other name is left as it came.
export function modelName(id = ""): string {
  const m = /^claude-([a-z]+)-(\d+(?:-\d{1,2})*)(?:-\d{6,})?(?:\[.*\])?$/.exec(id);
  return m ? `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2].replace(/-/g, ".")}` : id;
}

// A worker from before Relay kept traces: Claude Code's own record of the session has the same times and counts.
export async function traceFromSession(home: string, session: string): Promise<Trace | null> {
  if (!/^[A-Za-z0-9-]{8,80}$/.test(session)) return null;
  const root = path.join(home, ".claude", "projects");
  for (const d of await fs.readdir(root).catch(() => [] as string[])) {
    const text = await fs.readFile(path.join(root, d, `${session}.jsonl`), "utf8").catch(() => "");
    if (text) return traceFromLines(text);
  }
  return null;
}
export function traceFromLines(text: string): Trace | null {
  const t = newTrace();
  const used = new Map<string, number>();
  let last = 0;
  for (const l of text.split("\n")) {
    let e: any;
    try { e = JSON.parse(l); } catch { continue; }
    const at = Date.parse(e?.timestamp);
    if (!at || e.isSidechain || (e.type !== "user" && e.type !== "assistant")) continue;
    const content = e.message?.content;
    // A prompt, as opposed to a tool's answer, starts a turn.
    if (e.type === "user" && !(Array.isArray(content) && content.some((b: any) => b?.type === "tool_result"))) {
      closeTurn(t, false, last);
      openTurn(t, at);
    } else openTurn(t, at);
    last = at;
    if (e.type !== "assistant") continue;
    if (e.message?.model && e.message.model !== "<synthetic>") t.model = e.message.model;
    if (Array.isArray(content)) for (const b of content) if (b?.type === "tool_use") mark(t, at);
    // One answer is written as several lines, each with the count for all of it.
    if (e.message?.id) used.set(e.message.id, Math.max(used.get(e.message.id) || 0, tokensOf(e.message.usage)));
  }
  closeTurn(t, false, last);
  t.tokens = [...used.values()].reduce((a, b) => a + b, 0);
  return t.turns.length ? t : null;
}

// ---- drawing ----
const W = 1000, PAD = 32, LEFT = 262, RIGHT = 838, LEAD_H = 52, ROW_H = 44;
const IDLE = 3 * 60_000;
const esc = (s: unknown) => String(s ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const cut = (s: string, n: number) => ([...s].length > n ? `${[...s].slice(0, n - 1).join("").trimEnd()}...` : s);
const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
export const big = (n: number) => (n >= 999_500 ? `${(n / 1e6).toFixed(n < 9.95e6 ? 1 : 0)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
export function span(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ""}`;
}

// Time on the chart. Long stretches in which nobody worked, like a night before the user answered, are cut out.
export function timeline(segs: [number, number][], from: number) {
  const gaps: { at: number; len: number }[] = [];
  let end = from;
  for (const [a, b] of [...segs].sort((x, y) => x[0] - y[0])) {
    if (a - end > IDLE) gaps.push({ at: end, len: a - end });
    end = Math.max(end, b);
  }
  const pos = (t: number) => gaps.reduce((v, g) => v - Math.max(0, Math.min(g.len, t - g.at)), t - from);
  return { pos, gaps, total: Math.max(1000, pos(end)) };
}

export function chartSvg(c: Chart): { svg: string; height: number } {
  const ends = (t?: Trace): [number, number][] => (t?.turns || []).map((x) => [x.from, x.to ?? c.now]);
  const rows = c.rows;
  const all = rows.flatMap((r) => [...ends(r), ...ends(r.review)]);
  const from = Math.min(c.at, ...rows.map((r) => r.born), ...all.map((s) => s[0]));
  const line = timeline(all, from);
  const x = (t: number) => LEFT + (Math.max(0, Math.min(line.total, line.pos(t))) / line.total) * (RIGHT - LEFT);
  const f = (n: number) => n.toFixed(1);
  // About 90 bars across, and never finer than a second.
  const bin = Math.max(1000, Math.ceil(line.total / 90_000) * 1000);
  const binsOf = (t: Trace) => {
    const m = new Map<number, number>();
    for (const at of t.marks) {
      const b = Math.floor(Math.min(line.pos(at), line.total - 1) / bin);
      m.set(b, (m.get(b) || 0) + 1);
    }
    return m;
  };
  const top = Math.max(1, ...rows.flatMap((r) => [r, r.review].flatMap((t) => (t ? [...binsOf(t).values()] : []))));
  const text = (px: number, y: number, size: number, fill: string, s: string, more = "") => `<text x="${f(px)}" y="${f(y)}" font-size="${size}" fill="var(--${fill})" ${more}>${esc(s)}</text>`;

  const workers = rows.filter((r) => r.kind === "worker");
  const traces = rows.flatMap((r) => (r.review ? [r, r.review] : [r]));
  const tokens = traces.reduce((n, t) => n + t.tokens, 0);
  const partial = traces.some((t) => t.partial || (t.turns.length > 0 && t.turns[t.turns.length - 1].to === undefined));
  const facts = [c.what, plural(workers.length, "worker"), `${span(line.total)}${c.running ? " so far" : ""}`, tokens ? `${big(tokens)}${partial ? "+" : ""} tokens` : ""].filter(Boolean).join(",  ");
  let out = text(PAD, 50, 25, "ink", cut(c.title, 62), 'font-weight="650" letter-spacing="-.4"') + text(PAD, 76, 14.5, "mut", facts, 'xml:space="preserve"');

  const first = 100;
  let y = first, body = "", lead = 0;
  for (const r of rows) {
    const isLead = r.kind === "lead", h = isLead ? LEAD_H : ROW_H, cy = y + h / 2, color = `var(--${r.kind})`;
    const model = modelName(r.model);
    let g = text(PAD, cy + (model ? -2 : 5), 14, "ink", cut(r.title, 28), isLead ? 'font-weight="600"' : "") + (model ? text(PAD, cy + 15, 12, "mut", cut(model, 32)) : "");
    const segs = ends(r), rev = ends(r.review);
    const last = Math.max(r.born, ...segs.map((s) => s[1]), ...rev.map((s) => s[1]));
    if (isLead) lead = cy;
    // From the leader down to the worker, at the moment it was asked for.
    else if (lead) body += `<path d="M${f(x(r.born))} ${f(lead)} V${f(cy - 6)} Q${f(x(r.born))} ${f(cy)} ${f(x(r.born) + 6)} ${f(cy)}" fill="none" stroke="${color}" stroke-width="1.5" opacity=".4"/>`;
    const start = Math.min(r.born, ...segs.map((s) => s[0]));
    if (x(last) - x(start) > 1) g += `<line x1="${f(x(start))}" x2="${f(x(last))}" y1="${f(cy)}" y2="${f(cy)}" stroke="${color}" stroke-width="1.5" stroke-dasharray="1.5 5" opacity=".6"/>`;
    const draw = (t: Trace, s: [number, number][], col: string) => {
      for (const [a, b] of s) g += `<line x1="${f(x(a))}" x2="${f(Math.max(x(a) + 1.5, x(b)))}" y1="${f(cy)}" y2="${f(cy)}" stroke="${col}" stroke-width="${isLead ? 3 : 1.75}"/>`;
      const step = (bin / line.total) * (RIGHT - LEFT), w = Math.max(2, Math.min(7, step - 1.5));
      for (const [b, n] of binsOf(t)) {
        const bh = Math.max(5, Math.sqrt(n / top) * (h - 12));
        g += `<rect x="${f(Math.min(LEFT + b * step, RIGHT - w))}" y="${f(cy - bh / 2)}" width="${f(w)}" height="${f(bh)}" rx="1.5" fill="${col}"/>`;
      }
    };
    draw(r, segs, color);
    if (r.review) draw(r.review, rev, "var(--review)");
    if (!isLead && r.end !== "open" && segs.length) g += `<circle cx="${f(x(last) + 7)}" cy="${f(cy)}" r="4" fill="${r.end === "ok" ? color : "var(--bg)"}" stroke="${color}" stroke-width="1.75"/>`;
    const n = r.marks.length + (r.review?.marks.length || 0), used = r.tokens + (r.review?.tokens || 0);
    if (segs.length) {
      const short = r.partial || r.review?.partial || segs.length !== r.turns.filter((t) => t.to !== undefined).length;
      g += text(W - PAD, cy - 2, 12.5, "ink", plural(n, "step"), 'text-anchor="end"') + (used ? text(W - PAD, cy + 14, 12, "mut", `${big(used)}${short ? "+" : ""} tokens`, 'text-anchor="end"') : "");
    } else g += text(W - PAD, cy + 5, 12.5, "mut", r.end === "open" ? "Not started" : "No record", 'text-anchor="end"');
    body += `<g>${g}</g>`;
    y += h;
  }

  const bottom = y + 6;
  // Round steps, four to eight of them.
  const min = line.total / 60_000;
  const tick = [1 / 12, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 240, 480, 960].find((s) => min / s <= 8) || 1920;
  let grid = "";
  for (let m = 0; m <= min; m += tick) {
    const px = LEFT + (m / min) * (RIGHT - LEFT);
    const secs = Math.round(m * 60);
    const label = m === 0 ? "0" : tick < 1 ? `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}` : `${m} min`;
    grid += `<line x1="${f(px)}" x2="${f(px)}" y1="${first}" y2="${bottom}" stroke="var(--line)"/>` + text(px, bottom + 19, 12, "mut", label, 'text-anchor="middle"');
  }
  for (const g of line.gaps) {
    const px = x(g.at);
    grid += `<line x1="${f(px)}" x2="${f(px)}" y1="${first - 4}" y2="${bottom}" stroke="var(--mut)" stroke-dasharray="4 4"/>` + text(px + (px > 700 ? -6 : 6), first + 4, 11.5, "mut", `${span(g.len)} idle, cut out`, px > 700 ? 'text-anchor="end"' : "");
  }

  let kx = PAD;
  const ky = bottom + 48;
  let key = "";
  const swatch = (col: string, label: string) => {
    key += `<rect x="${f(kx)}" y="${ky - 10}" width="12" height="12" rx="2.5" fill="var(--${col})"/>` + text(kx + 18, ky, 12.5, "mut", label);
    kx += 18 + label.length * 7 + 20;
  };
  if (rows.some((r) => r.kind === "lead")) swatch("lead", "Leader");
  swatch("worker", "Worker");
  if (rows.some((r) => r.review)) swatch("review", "Second agent reviewing");
  const notes = [`Taller bars: more steps in ${bin === 1000 ? "that second" : `those ${bin / 1000} seconds`}.`, "Dotted: waiting."];
  if (workers.some((r) => r.end === "bad")) notes.push("Hollow dot: did not finish.");
  notes.push(`Tokens include re-read context${partial ? "; + means not all were reported" : ""}.`);
  const height = ky + 46;
  const day = new Date(c.at);
  const stamp = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
  key += text(PAD, ky + 22, 12.5, "mut", notes.join(" ")) + text(W - PAD, ky, 12.5, "mut", `Relay, ${stamp}`, 'text-anchor="end"');
  return {
    height,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${height}" width="${W}" height="${height}" role="img" aria-label="${esc(`${c.title}. ${facts}`)}" font-family="Geist, -apple-system, 'Helvetica Neue', Arial, sans-serif"><rect width="${W}" height="${height}" fill="var(--bg)"/>${grid}${body}${out}${key}</svg>`,
  };
}

// The image is drawn by the page itself, so what is saved is what is on screen, in the theme it is shown in.
export function chartPage(c: Chart, name: string): string {
  const { svg } = chartSvg(c);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(c.title)}</title><style>
:root{--bg:#FFFFFF;--ink:#111111;--mut:#6B6B6B;--line:#ECECEC;--lead:#f47230;--worker:#257de0;--review:#6a4ce2;color-scheme:light}
@media (prefers-color-scheme:dark){:root{--bg:#141414;--ink:#E6E6E6;--mut:#949494;--line:#262626;--lead:#e76624;--worker:#338ced;--review:#9887ef;color-scheme:dark}}
html{background:var(--bg);color:var(--ink);font-family:"Geist",-apple-system,"Helvetica Neue",Arial,sans-serif}
body{margin:0;padding:16px 0 40px}
main{max-width:1200px;margin:0 auto;overflow-x:auto}
svg{display:block;width:100%;min-width:720px;height:auto}
.bar{max-width:1200px;margin:0 auto;padding:0 20px;box-sizing:border-box;display:flex;justify-content:flex-end}
button{font:500 12.5px/18px inherit;font-family:inherit;color:var(--ink);background:none;border:1px solid var(--line);border-radius:7px;padding:5px 12px;cursor:pointer}
button:hover{border-color:var(--mut)}
button:focus-visible{outline:2px solid var(--worker);outline-offset:1px}
</style></head><body><div class="bar"><button type="button" id="save">Save image</button></div><main>${svg}</main><script>
document.getElementById("save").onclick = async function () {
  var b = this, css = getComputedStyle(document.documentElement), el = document.querySelector("main svg");
  try {
    var src = new XMLSerializer().serializeToString(el).replace(/var\\((--[a-z]+)\\)/g, function (_, v) { return css.getPropertyValue(v).trim(); });
    var img = new Image();
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(src);
    await img.decode();
    var c = document.createElement("canvas"), box = el.viewBox.baseVal;
    c.width = box.width * 2; c.height = box.height * 2;
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    var blob = await new Promise(function (ok) { c.toBlob(ok, "image/png"); });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = ${JSON.stringify(`${name}.png`).replace(/</g, "\\u003c")};
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 60000);
  } catch (e) { b.textContent = "Could not save it"; }
};
</script></body></html>
`;
}
