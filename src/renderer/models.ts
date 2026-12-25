// Which models the menus offer. The lists come live from the two CLIs (see agent:models in main) and the last good
// answer is kept, so menus open at once and still work offline. The names below are used only before the first answer.
export type ModelRow = { id: string; label: string; older?: boolean };
type Lists = { claude: ModelRow[]; cursor: ModelRow[] };

const FIRST: Lists = {
  claude: [
    { id: "opus", label: "Opus" },
    { id: "fable", label: "Fable" },
    { id: "sonnet", label: "Sonnet" },
    { id: "haiku", label: "Haiku" },
  ],
  cursor: [{ id: "auto", label: "Auto" }],
};
const KEY = "relay.models";
const FRESH = 10 * 60 * 1000;
const RETRY = 30 * 1000;

// Cursor lists every model once per effort and speed, in no useful order. The menu shows one row for the newest version
// of each family from each maker's current generation; search covers the rest.
const MAKERS = ["auto", "composer", "gpt", "claude", "grok", "gemini"];
const PER_MAKER = 4;
const EFFORT = /\b(none|minimal|low|medium|extra high|high|max)\b/i;
function readName(m: ModelRow) {
  const name = m.label.replace(/\(.*?\)/g, " ").replace(/\b\d+[MK]\b/g, " ");
  const effort = EFFORT.exec(name)?.[1].toLowerCase() || "";
  const base = name.replace(EFFORT, " ").replace(/\b(no thinking|thinking|fast)\b/gi, " ");
  const shown = /(?:^|[\s-])[a-z]?(\d+)(?:\.(\d+))?(?=\s|$)/i.exec(base);
  // Some labels leave the version out ("Gemini Neon" is gemini-4-neon), so the id is asked next.
  const v = shown || /-(\d+)(?:[.-](\d+))?(?=-|$)/.exec(m.id);
  const family = (shown ? base.replace(shown[0], " ") : base).trim().replace(/\s+/g, " ").toLowerCase();
  // The row without an effort word is Cursor's own default. Otherwise medium, then high; fast and thinking rows last.
  const rank = ["", "medium", "high", "low"].indexOf(effort);
  const cost = (rank < 0 ? 4 : rank) + (/-fast$/.test(m.id) ? 20 : 0) + (/thinking/i.test(name) ? 10 : 0);
  return { m, family, maker: family.split(" ")[0], major: v ? +v[1] : null, version: v ? +v[1] * 1000 + +(v[2] || 0) : 0, cost };
}
export function newestOfEach(all: ModelRow[]): ModelRow[] {
  const best = new Map<string, ReturnType<typeof readName>>();
  const major = new Map<string, number>();
  for (const r of all.map(readName)) {
    if (!MAKERS.includes(r.maker)) continue;
    if (r.major !== null) major.set(r.maker, Math.max(major.get(r.maker) || 0, r.major));
    const b = best.get(r.family);
    if (!b || r.version > b.version || (r.version === b.version && r.cost < b.cost)) best.set(r.family, r);
  }
  const rows = [...best.values()].filter((r) => r.major === null || r.major === major.get(r.maker)).sort((a, b) => b.version - a.version);
  return MAKERS.flatMap((k) => rows.filter((r) => r.maker === k).slice(0, PER_MAKER)).map((r) => r.m);
}

const clean = (v: any): ModelRow[] =>
  (Array.isArray(v) ? v : []).filter((m) => m && typeof m.id === "string" && m.id && typeof m.label === "string").map((m) => ({ id: m.id, label: m.label, ...(m.older ? { older: true } : {}) }));
let lists: Lists = FIRST;
let short: ModelRow[] = FIRST.cursor;
function use(l: any): Lists {
  const claude = clean(l?.claude);
  const cursor = clean(l?.cursor);
  lists = { claude: claude.length ? claude : lists.claude, cursor: cursor.length ? cursor : lists.cursor };
  short = newestOfEach(lists.cursor);
  return lists;
}
try {
  use(JSON.parse(localStorage.getItem(KEY) || "null"));
} catch {}

export const claudeModels = () => lists.claude;
export const cursorModels = () => lists.cursor;
export const cursorShort = () => short;

let nextAsk = 0;
let asking: Promise<void> | null = null;
// Asks the CLIs again when the last answer is old. Resolves once the lists are as fresh as they will get.
export function refreshModels(taskId: string): Promise<void> {
  if (asking) return asking;
  if (Date.now() < nextAsk) return Promise.resolve();
  return (asking = (window as any).relay.agent
    .models(taskId)
    .then(
      (l: any) => {
        localStorage.setItem(KEY, JSON.stringify(use(l)));
        // One of the two missing may be a slow start, so ask again soon.
        nextAsk = Date.now() + (l?.claude?.length && l?.cursor?.length ? FRESH : RETRY);
        document.dispatchEvent(new CustomEvent("relay:models"));
      },
      () => void (nextAsk = Date.now() + RETRY),
    )
    .finally(() => (asking = null)));
}
