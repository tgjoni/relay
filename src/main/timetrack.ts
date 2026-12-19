// Time tracking per project. Two things make a project active: you working in it, or its agent running.
// You: Relay is in front, the screen is unlocked, and there was input (keys, mouse, scroll) recently. A gap of input
// shorter than the idle threshold is kept (thinking, reading). A longer one ends your time at the last input plus a
// short tail, so idle minutes never count. When the agent finishes and you come back within the reading window, the
// time since it finished counts as reading. Waiting on you with no input adds nothing.
// Agent: any conversation of the project in the running state. It is "solo" (on its own) while Relay is not in front
// or the screen is locked, kept apart so the page can show or drop it.
// Closed segments are appended to one JSON lines file per local day in <stateDir>/time. Open ones are checkpointed to
// open.json on every tick, so a crash loses at most one tick.
import { powerMonitor, type BrowserWindow } from "electron";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import * as path from "node:path";

export type Kind = "you" | "agent" | "solo";
export type Seg = { p: string; k: Kind; s: number; e: number };
export type TimeSettings = { idleMin: number; countSolo: boolean; paused: boolean };
type Open = { p: string; k: Kind; s: number; last: number };

const TICK = 5000;
const TAIL = 60 * 1000;
const READ = 5 * 60 * 1000;

const dayKey = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const nextMidnight = (t: number) => {
  const d = new Date(t);
  d.setHours(24, 0, 0, 0);
  return d.getTime();
};

export function createTimeTracker(opts: { stateDir: string; win: () => BrowserWindow | null; activeTask: () => string | null; tracked: (taskId: string) => boolean }) {
  const dir = path.join(opts.stateDir, "time");
  mkdirSync(dir, { recursive: true });
  const settingsFile = path.join(dir, "settings.json");
  const openFile = path.join(dir, "open.json");
  let settings: TimeSettings = { idleMin: 5, countSolo: true, paused: false };
  try { settings = { ...settings, ...JSON.parse(readFileSync(settingsFile, "utf8")) }; } catch {}

  let you: Open | null = null;
  const agentOpen = new Map<string, Open>();
  const running = new Map<string, string>(); // conv -> taskId
  const lastDone = new Map<string, number>();
  const lastYouEnd = new Map<string, number>();
  let focused = false;
  let focusAt = 0;
  let locked = false;
  let unlockAt = 0;
  let asleep = false;
  let lastTick = Date.now();

  const idleMs = () => settings.idleMin * 60 * 1000;

  function write(seg: Seg) {
    if (seg.e - seg.s < 1000) return;
    // Split at local midnight so each day file holds only its own day.
    let s = seg.s;
    while (s < seg.e) {
      const cut = Math.min(seg.e, nextMidnight(s));
      try { appendFileSync(path.join(dir, `${dayKey(s)}.jsonl`), JSON.stringify({ ...seg, s, e: cut }) + "\n"); } catch {}
      s = cut;
    }
  }
  function closeYou(end: number) {
    if (!you) return;
    const e = Math.max(you.s, end);
    write({ p: you.p, k: "you", s: you.s, e });
    lastYouEnd.set(you.p, e);
    you = null;
  }
  const youEnd = (now: number) => (you ? Math.min(now, you.last + TAIL) : now);
  function closeAgent(taskId: string, end: number) {
    const o = agentOpen.get(taskId);
    if (!o) return;
    write({ p: o.p, k: o.k, s: o.s, e: Math.max(o.s, end) });
    agentOpen.delete(taskId);
  }

  function checkpoint(now: number) {
    const open = [...agentOpen.values()].map((o) => ({ p: o.p, k: o.k, s: o.s, e: now }));
    if (you) open.push({ p: you.p, k: "you", s: you.s, e: youEnd(now) });
    try {
      if (open.length) writeFileSync(openFile, JSON.stringify(open));
      else if (existsSync(openFile)) rmSync(openFile);
    } catch {}
  }

  function tick() {
    const now = Date.now();
    // A long pause between ticks means the machine slept without telling us. Close at the last tick we saw.
    if (now - lastTick > TICK * 12) {
      closeYou(youEnd(lastTick));
      for (const id of [...agentOpen.keys()]) closeAgent(id, lastTick);
    }
    lastTick = now;
    const idle = powerMonitor.getSystemIdleTime() * 1000;
    const lastInput = now - idle;
    const attended = focused && !locked && !asleep;
    const task = opts.activeTask();
    const on = !settings.paused && !asleep;

    // You
    if (you) {
      if (!on || !attended || task !== you.p) closeYou(youEnd(now));
      else if (idle >= idleMs()) closeYou(youEnd(now));
      else you.last = Math.max(you.last, lastInput);
    }
    // Only input since Relay came to the front (and the screen was unlocked) counts.
    const since = Math.max(focusAt, unlockAt) - 2000;
    if (!you && on && attended && task && opts.tracked(task) && idle < idleMs() && lastInput >= since) {
      let start = Math.max(lastInput, since);
      const done = lastDone.get(task);
      if (done && start - done <= READ && start > done && done >= since && done > (lastYouEnd.get(task) || 0)) start = done;
      you = { p: task, k: "you", s: start, last: lastInput };
    }

    // Agents
    const runningTasks = new Set([...running.values()].filter((id) => opts.tracked(id)));
    for (const id of [...agentOpen.keys()]) if (!on || !runningTasks.has(id)) closeAgent(id, now);
    if (on) for (const id of runningTasks) {
      const k: Kind = attended ? "agent" : "solo";
      const o = agentOpen.get(id);
      if (o && o.k !== k) closeAgent(id, now);
      if (!agentOpen.has(id)) agentOpen.set(id, { p: id, k, s: now, last: now });
    }
    checkpoint(now);
  }

  // Recover segments left open by a crash or a hard quit.
  try {
    for (const seg of JSON.parse(readFileSync(openFile, "utf8")) as Seg[]) write(seg);
    rmSync(openFile);
  } catch {}

  const bindWindow = (w: BrowserWindow) => {
    focused = w.isFocused();
    if (focused) focusAt = Date.now();
    w.on("focus", () => { focused = true; focusAt = Date.now(); tick(); });
    w.on("blur", () => { tick(); focused = false; tick(); });
  };
  powerMonitor.on("lock-screen", () => { locked = true; tick(); });
  powerMonitor.on("unlock-screen", () => { locked = false; unlockAt = Date.now(); tick(); });
  powerMonitor.on("suspend", () => { asleep = true; tick(); });
  powerMonitor.on("resume", () => { asleep = false; lastTick = unlockAt = Date.now(); tick(); });
  const timer = setInterval(tick, TICK);

  function readRange(from: number, to: number): Seg[] {
    const out: Seg[] = [];
    for (let t = from; t < to; t = nextMidnight(t)) {
      let text = "";
      try { text = readFileSync(path.join(dir, `${dayKey(t)}.jsonl`), "utf8"); } catch { continue; }
      for (const line of text.split("\n")) {
        if (!line) continue;
        try {
          const g = JSON.parse(line) as Seg;
          if (g.e > from && g.s < to) out.push({ ...g, s: Math.max(g.s, from), e: Math.min(g.e, to) });
        } catch {}
      }
    }
    const now = Date.now();
    const live: Seg[] = [...agentOpen.values()].map((o) => ({ p: o.p, k: o.k, s: o.s, e: now }));
    if (you) live.push({ p: you.p, k: "you", s: you.s, e: youEnd(now) });
    for (const g of live) if (g.e > from && g.s < to) out.push({ ...g, s: Math.max(g.s, from), e: Math.min(g.e, to) });
    return settings.countSolo ? out : out.filter((g) => g.k !== "solo");
  }

  return {
    bindWindow,
    tick,
    agentStatus(taskId: string, conv: string, status: string) {
      const was = running.has(conv);
      if (status === "running") running.set(conv, taskId);
      else running.delete(conv);
      if (was && status !== "running" && ![...running.values()].includes(taskId)) lastDone.set(taskId, Date.now());
      tick();
    },
    readRange,
    // Project time today: per project, the union of every kind, summed.
    today(): { total: number; segs: Seg[] } {
      const d = new Date();
      d.setHours(0, 0, 0, 0);
      const segs = readRange(d.getTime(), d.getTime() + 86400000);
      const by = new Map<string, Seg[]>();
      for (const g of segs) by.set(g.p, [...(by.get(g.p) || []), g]);
      let total = 0;
      for (const list of by.values()) total += unionMs(list);
      return { total, segs };
    },
    settings: () => settings,
    setSettings(next: Partial<TimeSettings>) {
      const idleMin = Number(next.idleMin);
      settings = {
        idleMin: [3, 5, 10, 15].includes(idleMin) ? idleMin : settings.idleMin,
        countSolo: typeof next.countSolo === "boolean" ? next.countSolo : settings.countSolo,
        paused: typeof next.paused === "boolean" ? next.paused : settings.paused,
      };
      try { writeFileSync(settingsFile, JSON.stringify(settings)); } catch {}
      tick();
      return settings;
    },
    stop() {
      clearInterval(timer);
      const now = Date.now();
      closeYou(youEnd(now));
      for (const id of [...agentOpen.keys()]) closeAgent(id, now);
      checkpoint(now);
    },
  };
}

export function unionMs(segs: { s: number; e: number }[]): number {
  const iv = segs.map((g) => [g.s, g.e]).sort((a, b) => a[0] - b[0]);
  let total = 0, cs = -1, ce = -1;
  for (const [s, e] of iv) {
    if (s > ce) { if (ce > cs) total += ce - cs; cs = s; ce = e; }
    else ce = Math.max(ce, e);
  }
  if (ce > cs) total += ce - cs;
  return total;
}
