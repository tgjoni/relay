// The relay://start page. Runs inside a sandboxed browser tab; talks to the main process only through
// relay://start/api/*, with the token the page was served with.
// Three tabs: Home (search, pins, one rediscover card), Library (folders and bookmarks) and Markets
// (watchlist, chart, earnings). Light or dark follows the app theme through prefers-color-scheme.
import css from "./page.css";

type Item = { id: string; url: string; title: string; added: number; sources: string[]; visits: number; lastVisit: number; archived?: boolean };
type Folder = { id: string; name: string; order: string[]; sort?: "manual" | "visits" | "recent" | "az"; hidden?: boolean };
type Ticker = { y: string; tv: string; name: string };
type Library = { items: Record<string, Item>; folders: Folder[]; pinned: string[]; watchlist: Ticker[]; chart?: string; lastFolder?: string; imported?: { at: number; brave: number; firefox: number; unique: number; dupes: number } };
type Quote = { sym: string; price: number; prev: number; change: number; pct: number; currency: string; name: string; exchange: string; state: string; time: number; points: number[]; volume?: number };
type Sym = { y: string; tv: string; name: string; exchange: string; type: string };
type Tab = "home" | "library" | "markets";

const TOKEN = document.querySelector<HTMLMetaElement>('meta[name="relay-token"]')?.content || "";
const style = document.createElement("style");
style.textContent = css;
document.head.appendChild(style);

const api = async (p: string, body?: any) => {
  const r = await fetch(`/api/${p}`, {
    method: body ? "POST" : "GET",
    headers: { "x-relay-token": TOKEN, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
};

// ---------- helpers ----------
const esc = (s: string) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const $ = <T extends HTMLElement = HTMLElement>(sel: string, root: ParentNode = document) => root.querySelector<T>(sel)!;
const host = (u: string) => {
  try {
    return new URL(u).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
};
const iconHost = (u: string) => {
  const h = host(u);
  const parts = h.split(".");
  return parts.length >= 4 ? parts.slice(-2).join(".") : h;
};
const fav = (u: string, cls = "fav") => `<img class="${cls}" src="https://www.google.com/s2/favicons?domain=${encodeURIComponent(iconHost(u))}&sz=64" alt="" loading="lazy">`;
const shortDomain = (u: string) => {
  const parts = host(u).split(".");
  return parts.length > 1 ? parts[parts.length - 2] : parts[0];
};
// A pin label: the most specific short part of the title, skipping generic words like Home.
// Title separators: pipe, middle dot, colon, hyphen, en dash and em dash (built from char codes).
const TITLE_SEP = new RegExp("\\s*:\\s+|\\s+[|\\-" + String.fromCharCode(0xb7, 0x2013, 0x2014) + "]\\s+");
const GENERIC = /^(home|dashboard|welcome|sign in|log ?in|new tab|untitled|index)$/i;
const shortName = (it: Item) => {
  const parts = it.title.split(TITLE_SEP).map((x) => x.trim()).filter((x) => x && !GENERIC.test(x));
  let t = parts[0] || "";
  if (t.length > 16) {
    let out = "";
    for (const w of t.split(/\s+/)) {
      if ((out + " " + w).trim().length > 16) break;
      out = (out + " " + w).trim();
    }
    t = out;
  }
  return t.length >= 2 ? t : shortDomain(it.url).replace(/^\w/, (c) => c.toUpperCase());
};
const ago = (t: number) => {
  if (!t) return "";
  const d = (Date.now() - t) / 86400000;
  if (d < 1) return "today";
  if (d < 2) return "yesterday";
  if (d < 30) return `${Math.round(d)} days ago`;
  if (d < 365) {
    const m = Math.round(d / 30);
    return `${m} month${m > 1 ? "s" : ""} ago`;
  }
  const y = Math.round(d / 365);
  return `${y} year${y > 1 ? "s" : ""} ago`;
};
const monthYear = (t: number) => (t ? new Date(t).toLocaleDateString("en-US", { month: "long", year: "numeric" }) : "");
const fmtPrice = (n: number) => (n == null ? "--" : n >= 10000 ? n.toLocaleString("en-US", { maximumFractionDigits: 0 }) : n >= 1000 ? n.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : n.toFixed(2));
const fmtPct = (n: number) => `${n >= 0 ? "+" : ""}${n.toFixed(2)}%`;
const fmtBig = (n?: number) => (!n ? "" : n >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : String(n));
const newId = () => Math.random().toString(36).slice(2, 10);

function ico(name: string, s = 16, w = 1.6) {
  const p: Record<string, string> = {
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
    shuffle: '<path d="M16 3h5v5"/><path d="M4 20 21 3"/><path d="M21 16v5h-5"/><path d="m15 15 6 6"/><path d="M4 4l5 5"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    pin: '<path d="M12 17v5"/><path d="M9 10.76V6h6v4.76a2 2 0 0 0 1.11 1.79l1.78.9A2 2 0 0 1 19 15.24V17H5v-1.76a2 2 0 0 1 1.11-1.79l1.78-.9A2 2 0 0 0 9 10.76Z"/>',
    ext: '<path d="M7 17 17 7"/><path d="M8 7h9v9"/>',
    edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    archive: '<rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8"/><path d="M10 12h4"/>',
    restore: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
    chart: '<path d="M3 3v18h18"/><path d="m7 15 4-5 3 3 5-7"/>',
    left: '<path d="m15 18-6-6 6-6"/>',
    right: '<path d="m9 18 6-6-6-6"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5Z"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
    inbox: '<path d="M3 13h5l2 3h4l2-3h5"/><path d="M5 5h14l2 8v6H3v-6Z"/>',
    trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  };
  return `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round">${p[name] || ""}</svg>`;
}
const cssVar = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
// TradingView wants rgba strings; the tokens are hex or rgba already.
const rgba = (c: string, a: number) => {
  const m = /^#([0-9a-f]{6})$/i.exec(c);
  if (!m) return c;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
};
const darkMq = window.matchMedia("(prefers-color-scheme: dark)");

// ---------- state ----------
let lib: Library = { items: {}, folders: [], pinned: [], watchlist: [], chart: "NVDA" };
const quotes = new Map<string, Quote>();
const TABS: Tab[] = ["home", "library", "markets"];
const ui = {
  tab: (TABS.includes(localStorage.getItem("relay.start.tab") as Tab) ? localStorage.getItem("relay.start.tab") : "home") as Tab,
  // Library selection: a folder id, or "pinned" or "archived".
  folder: localStorage.getItem("relay.start.folder") || "",
  redisId: "",
  range: localStorage.getItem("relay.start.range") || "3M",
  addingTicker: false,
};
const SIX_MONTHS = 182 * 86400000;
// Folders with fewer bookmarks than this are grouped under "Smaller" in the sidebar.
const SMALL = 5;

// Saves send only the fields that changed, so a tab with an older copy cannot overwrite another tab's edits.
type Field = "folders" | "pinned" | "watchlist" | "chart";
let saveTimer: any = null;
let pendingItems: Record<string, Partial<Item>> = {};
const pendingFields = new Set<Field>();
let saving = false;
function persist(fields: Field[], itemChanges?: Record<string, Partial<Item>>) {
  fields.forEach((f) => pendingFields.add(f));
  if (itemChanges) Object.assign(pendingItems, itemChanges);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    const body: any = { items: pendingItems };
    for (const f of pendingFields) body[f] = lib[f];
    pendingItems = {};
    pendingFields.clear();
    saveTimer = null;
    saving = true;
    await api("library", body).catch(() => toast("Could not save your changes"));
    saving = false;
  }, 250);
}
// Coming back to a tab picks up what other start tabs or an import changed meanwhile.
async function refresh() {
  if (saveTimer || saving || drag || document.activeElement?.closest("[contenteditable='true']")) return;
  try {
    lib = await api("library");
    if (!lib.items[ui.redisId]) pickRandom();
    renderLibraryParts();
    if (!ui.addingTicker) renderWatch();
    renderChartHead();
    renderEarn();
  } catch {}
}
document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && refresh());
window.addEventListener("focus", () => refresh());
let toastTimer: any = null;
function toast(text: string) {
  const t = $("#toast");
  t.textContent = text;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 2600);
}

const live = (id: string) => lib.items[id] && !lib.items[id].archived;
function sorted(f: Folder): Item[] {
  const list = f.order.filter(live).map((id) => lib.items[id]);
  if (f.sort === "visits") list.sort((a, b) => b.visits - a.visits || b.lastVisit - a.lastVisit);
  else if (f.sort === "recent") list.sort((a, b) => b.added - a.added);
  else if (f.sort === "az") list.sort((a, b) => a.title.localeCompare(b.title));
  return list;
}
const liveCount = (f: Folder) => f.order.filter(live).length;

// ---------- skeleton ----------
document.getElementById("app")!.innerHTML = `
<div class="shell">
  <nav class="top"><div class="seg" id="tabs">${TABS.map((t) => `<button data-tab="${t}">${t[0].toUpperCase() + t.slice(1)}</button>`).join("")}</div><span class="when" id="when"></span></nav>
  <section class="view home" id="v-home"><div class="home-in">
    <div class="search-box"><label class="search">${ico("search", 18)}<input id="q" placeholder="Search bookmarks, the web, or a ticker" spellcheck="false" autocomplete="off" autofocus><span class="kbd">/</span></label>
    <div class="results" id="results"></div></div>
    <div class="pins" id="pins"></div>
    <div class="redis" id="redis"></div>
  </div></section>
  <section class="view lib" id="v-library"><aside class="side" id="side"></aside><div class="lmain" id="lmain"></div></section>
  <section class="view mk" id="v-markets"><aside class="wside" id="watch"></aside>
    <div class="mmain"><div class="ch" id="chartHead"></div><div class="tv" id="tv"></div><div class="tvf" id="tvFoot"></div><div class="earn" id="earn"></div></div></section>
</div>
<div class="toast" id="toast"></div>
<div class="add-bm" id="addBm" hidden><form class="add-card" id="addForm">
  <h3>Add bookmark</h3>
  <label class="af"><span>Address</span><input id="abUrl" placeholder="example.com" spellcheck="false" autocomplete="off"></label>
  <label class="af"><span>Name</span><input id="abName" placeholder="Optional, the site name is used otherwise" spellcheck="false" autocomplete="off"></label>
  <label class="af"><span>Folder</span><select id="abFolder"></select></label>
  <label class="af" id="abNewWrap" hidden><span>New folder</span><input id="abNew" placeholder="Folder name" spellcheck="false" autocomplete="off"></label>
  <label class="apin"><input type="checkbox" id="abPin"> Pin to Home</label>
  <div class="aacts"><button type="button" class="btn" id="abCancel">Cancel</button><button type="submit" class="btn primary">Save</button></div>
</form></div>`;

// ---------- tabs ----------
function setTab(t: Tab) {
  ui.tab = t;
  localStorage.setItem("relay.start.tab", t);
  document.querySelectorAll<HTMLElement>("#tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === t));
  for (const x of TABS) $(`#v-${x}`).classList.toggle("on", x === t);
  // The chart widget is only built once Markets is first shown, so a plain new tab never loads TradingView.
  if (t === "markets") renderChartHead();
  if (t === "home") setTimeout(() => qEl.focus(), 0);
}

function renderClock() {
  $("#when").textContent = new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
}
// US equity hours from the New York clock; holidays are not known here.
function marketStatus() {
  const ny = new Date(new Date().toLocaleString("en-US", { timeZone: "America/New_York" }));
  const day = ny.getDay();
  const mins = ny.getHours() * 60 + ny.getMinutes();
  const weekday = day > 0 && day < 6;
  const open = weekday && mins >= 570 && mins < 960;
  if (open) return { open, label: "US markets open" };
  const next = !weekday || (day === 5 && mins >= 960) ? "Mon 9:30" : mins < 570 ? "9:30" : "tomorrow 9:30";
  const label = weekday && mins >= 240 && mins < 570 ? "Pre-market, opens 9:30" : weekday && mins >= 960 && mins < 1200 ? "After hours" : `US markets closed, opens ${next}`;
  return { open, label };
}

// ---------- home: pins ----------
function renderPins() {
  const pins = lib.pinned.filter(live);
  $("#pins").innerHTML = (pins.length
    ? pins.map((id) => {
        const it = lib.items[id];
        return `<a class="pin" href="${esc(it.url)}" draggable="true" data-drag="pin" data-id="${esc(id)}" title="${esc(it.title)}">${fav(it.url)}<span class="n">${esc(shortName(it))}</span><button class="x" data-act="unpin" data-id="${esc(id)}" title="Unpin">${ico("x", 10, 2)}</button></a>`;
      }).join("")
    : `<div class="pins-empty">Pin bookmarks from the Library to keep them here.</div>`) +
    `<button class="pin add" data-act="addpin" title="Add a bookmark to Home">${ico("plus", 16)}</button>`;
}

// ---------- home: rediscover, a bookmark not opened in six months ----------
function pickRandom(exclude?: string) {
  const all = Object.values(lib.items).filter((i) => !i.archived && i.id !== exclude);
  const pool = all.filter((i) => !i.lastVisit || Date.now() - i.lastVisit > SIX_MONTHS);
  const from = pool.length ? pool : all;
  ui.redisId = from.length ? from[Math.floor(Math.random() * from.length)].id : "";
}
function renderRedis() {
  const el = $("#redis");
  const it = lib.items[ui.redisId];
  if (!it) {
    el.innerHTML = `<div class="big" style="color:var(--need)">${ico("shuffle", 20)}</div><div class="meta"><div class="k">Rediscover</div><span class="n">Nothing yet. Import your bookmarks from Brave and Firefox.</span></div>
      <div class="acts"><button class="btn primary" data-act="import">Import</button></div>`;
    return;
  }
  const saved = monthYear(it.added);
  const opened = it.lastVisit ? `last opened ${ago(it.lastVisit)}` : "never opened";
  const pinned = lib.pinned.includes(it.id);
  el.innerHTML = `<div class="big">${fav(it.url)}</div>
    <div class="meta"><div class="k">Rediscover${saved ? `, saved ${esc(saved)}` : ""}, ${opened}</div><a class="n" href="${esc(it.url)}" title="${esc(it.url)}">${esc(it.title)}</a></div>
    <div class="acts">
      <button class="btn" data-act="another">${ico("shuffle", 13)} Another</button>
      ${pinned ? "" : `<button class="btn icon" data-act="pin" data-id="${esc(it.id)}" title="Pin to Home">${ico("pin", 14)}</button>`}
      <button class="btn icon" data-act="archive" data-id="${esc(it.id)}" title="Archive">${ico("archive", 14)}</button>
      <a class="btn primary" href="${esc(it.url)}">Open</a></div>`;
}

// ---------- library ----------
function currentFolder(): Folder | undefined {
  return lib.folders.find((f) => f.id === ui.folder);
}
function selectFolder(id: string) {
  ui.folder = id;
  localStorage.setItem("relay.start.folder", id);
  renderSide();
  renderLib();
}
function renderSide() {
  const el = $("#side");
  if (ui.folder !== "pinned" && ui.folder !== "archived" && !currentFolder()) ui.folder = lib.folders.find((f) => f.name !== "Unsorted" && liveCount(f) >= SMALL)?.id || lib.folders[0]?.id || "pinned";
  const item = (id: string, icon: string, name: string, count: number, folder?: Folder) =>
    `<button class="fi${ui.folder === id ? " on" : ""}" data-folder="${esc(id)}"${folder ? ` draggable="true" data-drag="folder"` : ""}>${ico(icon, 15)}<span class="nm">${esc(name)}</span><span class="ct">${count}</span></button>`;
  const unsorted = lib.folders.find((f) => f.name === "Unsorted");
  const rest = lib.folders.filter((f) => f !== unsorted);
  const big = rest.filter((f) => liveCount(f) >= SMALL);
  const small = rest.filter((f) => liveCount(f) < SMALL);
  const archived = Object.values(lib.items).filter((i) => i.archived).length;
  const im = lib.imported;
  el.innerHTML =
    item("pinned", "pin", "Pinned", lib.pinned.filter(live).length) +
    (unsorted ? item(unsorted.id, "inbox", "Unsorted", liveCount(unsorted)) : "") +
    `<div class="sep"></div>` +
    big.map((f) => item(f.id, "folder", f.name, liveCount(f), f)).join("") +
    (small.length ? `<div class="sub">Smaller</div>` + small.map((f) => item(f.id, "folder", f.name, liveCount(f), f)).join("") : "") +
    `<button class="fi newf" data-act="newfolder">${ico("plus", 15)}<span class="nm">New folder</span></button>` +
    (archived ? `<div class="sep"></div>` + item("archived", "archive", "Archived", archived) : "") +
    `<div class="src">${Object.values(lib.items).filter((i) => !i.archived).length} bookmarks${im ? `, from Brave and Firefox, imported ${ago(im.at)}` : ""}.<br><button data-act="import">${im ? "Import again" : "Import from Brave and Firefox"}</button></div>`;
}
const SORTS = { manual: "My order", visits: "Most visited", recent: "Recently added", az: "A to Z" } as const;
function renderLib() {
  const el = $("#lmain");
  const f = currentFolder();
  let title = "", items: Item[] = [], head = "";
  if (ui.folder === "pinned") {
    title = "Pinned";
    items = lib.pinned.filter(live).map((id) => lib.items[id]);
    head = `<span class="cnt">Shown on Home, drag to reorder</span>`;
  } else if (ui.folder === "archived") {
    title = "Archived";
    items = Object.values(lib.items).filter((i) => i.archived);
  } else if (f) {
    title = f.name;
    items = sorted(f);
    head = `<div class="acts"><select data-sort="${esc(f.id)}" title="Order">${(Object.keys(SORTS) as (keyof typeof SORTS)[]).map((s) => `<option value="${s}"${(f.sort || "manual") === s ? " selected" : ""}>${SORTS[s]}</option>`).join("")}</select>
      <button class="btn" data-act="add">${ico("plus", 13)} Add</button>
      ${f.name === "Unsorted" ? "" : `<button class="btn icon" data-act="delfolder" data-id="${esc(f.id)}" title="Delete folder, its bookmarks move to Unsorted">${ico("trash", 14)}</button>`}</div>`;
  }
  const canRename = !!f && f.name !== "Unsorted";
  const rows = items.map((it) => {
    const pinned = lib.pinned.includes(it.id);
    const acts = ui.folder === "archived"
      ? `<button class="icon-btn" data-act="restore" data-id="${esc(it.id)}" title="Restore">${ico("restore", 14)}</button>`
      : `<button class="icon-btn${pinned ? " on" : ""}" data-act="${pinned ? "unpin" : "pin"}" data-id="${esc(it.id)}" title="${pinned ? "Unpin from Home" : "Pin to Home"}">${ico("pin", 14)}</button>
         <button class="icon-btn" data-act="rename" data-id="${esc(it.id)}" title="Rename">${ico("edit", 14)}</button>
         <button class="icon-btn" data-act="archive" data-id="${esc(it.id)}" title="Archive">${ico("archive", 14)}</button>`;
    return `<a class="row" href="${esc(it.url)}" draggable="${ui.folder === "archived" ? "false" : "true"}" data-drag="item" data-id="${esc(it.id)}" title="${esc(it.title)}\n${esc(it.url)}">
      ${fav(it.url)}<span class="n" data-id="${esc(it.id)}">${esc(it.title)}</span><span class="d">${esc(host(it.url))}</span>
      <span class="t">${it.lastVisit ? ago(it.lastVisit) : "never"}</span><span class="ra">${acts}</span></a>`;
  }).join("");
  const empty = ui.folder === "pinned" ? "Nothing pinned yet. Use the pin on any bookmark." : ui.folder === "archived" ? "Nothing archived." : "Empty. Drag bookmarks onto this folder in the sidebar.";
  el.innerHTML = `<div class="lh"><h2${canRename ? ` data-rename="folder" data-id="${esc(f!.id)}" title="Click to rename"` : ""}>${esc(title)}</h2><span class="cnt">${items.length}</span>${head}</div>
    <div class="rows" data-list="${esc(ui.folder)}">${rows || `<div class="lempty">${empty}</div>`}</div>`;
}
function renderLibraryParts() {
  renderPins();
  renderRedis();
  renderSide();
  renderLib();
}

// ---------- markets: watchlist and benchmarks ----------
const BENCH: Ticker[] = [
  { y: "CL=F", tv: "TVC:USOIL", name: "WTI crude oil" },
  { y: "BZ=F", tv: "TVC:UKOIL", name: "Brent crude oil" },
  { y: "GC=F", tv: "TVC:GOLD", name: "Gold" },
];
const BENCH_LABEL: Record<string, string> = { "CL=F": "WTI", "BZ=F": "Brent", "GC=F": "Gold" };
const label = (y: string) => BENCH_LABEL[y] || y.replace(/-USD$/, "").replace(/^\^/, "");
function currentTicker(): Ticker | undefined {
  return lib.watchlist.find((t) => t.y === lib.chart) || BENCH.find((t) => t.y === lib.chart) || lib.watchlist[0];
}
let addResults: Sym[] = [];
let addSel = 0;
function wrow(t: Ticker, removable: boolean) {
  const q = quotes.get(t.y);
  return `<div class="wr${t.y === currentTicker()?.y ? " sel" : ""}" data-y="${esc(t.y)}"${removable ? ` draggable="true" data-drag="tick"` : ""}>
    ${removable ? `<button class="x" data-act="untick" data-y="${esc(t.y)}" title="Remove">${ico("x", 9, 2)}</button>` : ""}
    <span class="s">${esc(label(t.y))}</span><span class="nm">${esc(BENCH_LABEL[t.y] ? t.name : q?.name || t.name)}</span>
    <span class="p">${q ? fmtPrice(q.price) : "--"}</span><span class="c">${q ? `<span class="${q.pct >= 0 ? "up" : "down"}">${fmtPct(q.pct)}</span>` : ""}</span></div>`;
}
function renderWatch() {
  const el = $("#watch");
  const st = marketStatus();
  const adder = ui.addingTicker
    ? `<div class="add-tick"><label class="in">${ico("search", 14)}<input id="tq" placeholder="Ticker or company" spellcheck="false" autocomplete="off"><span class="kbd">esc</span></label><div class="list" id="tres"></div></div>`
    : "";
  el.innerHTML = `<div class="mstatus${st.open ? " open" : ""}"><i></i>${esc(st.label)}</div>
    <div class="wh"><span class="lbl">Watchlist</span><button class="link" data-act="addtick">${ico("plus", 13)} Add</button></div>${adder}
    ${lib.watchlist.map((t) => wrow(t, true)).join("") || `<div class="uempty" style="padding:8px 10px">No tickers yet</div>`}
    <div class="sub">Benchmarks</div>${BENCH.map((t) => wrow(t, false)).join("")}`;
  if (ui.addingTicker) {
    const i = $<HTMLInputElement>("#tq");
    i.focus();
    i.addEventListener("input", () => tickerSearch(i.value, renderAddResults));
    i.addEventListener("keydown", (e) => {
      if (e.key === "Escape") (ui.addingTicker = false), renderWatch();
      else if (e.key === "ArrowDown") (addSel = Math.min(addSel + 1, addResults.length - 1)), renderAddResults(addResults);
      else if (e.key === "ArrowUp") (addSel = Math.max(addSel - 1, 0)), renderAddResults(addResults);
      else if (e.key === "Enter" && addResults[addSel]) addTicker(addResults[addSel]);
    });
  }
}
function renderAddResults(list: Sym[]) {
  addResults = list;
  addSel = Math.min(addSel, Math.max(0, list.length - 1));
  const el = document.getElementById("tres");
  if (!el) return;
  el.innerHTML = list.map((s, i) => `<div class="res${i === addSel ? " sel" : ""}" data-addsym="${i}"><div class="logo">${esc(s.y.slice(0, 2))}</div><span class="t">${esc(s.y)}<small>${esc(s.name)}</small></span><span class="meta">${esc(s.exchange)}</span></div>`).join("");
}
let tsTimer: any = null;
let tsSeq = 0;
function tickerSearch(q: string, cb: (l: Sym[]) => void) {
  clearTimeout(tsTimer);
  const seq = ++tsSeq;
  if (!q.trim()) return cb([]);
  tsTimer = setTimeout(async () => {
    const list: Sym[] = await api(`search?q=${encodeURIComponent(q.trim())}`).catch(() => []);
    if (seq === tsSeq) cb(list);
  }, 200);
}
function showChart(y?: string) {
  lib.chart = y;
  persist(["chart"]);
  renderWatch();
  renderChartHead();
}
function addTicker(s: Sym, chart = true) {
  if (!lib.watchlist.some((t) => t.y === s.y)) lib.watchlist.push({ y: s.y, tv: s.tv, name: s.name });
  if (chart) lib.chart = s.y;
  ui.addingTicker = false;
  persist(["watchlist", "chart"]);
  renderWatch();
  renderChartHead();
  renderEarn();
  loadQuotes();
  toast(`${s.y} added to your watchlist`);
}

// ---------- chart ----------
let tvKey = "";
function renderChartHead() {
  const t = currentTicker();
  const head = $("#chartHead");
  if (!t) {
    head.innerHTML = `<div class="nm">Add a ticker to see its chart.</div>`;
    $("#tvFoot").innerHTML = "";
    $("#tv").innerHTML = "";
    tvKey = "";
    return;
  }
  const q = quotes.get(t.y);
  const up = !q || q.pct >= 0;
  const ranges = ["1D", "5D", "1M", "3M", "12M", "60M"];
  const name = BENCH_LABEL[t.y] ? t.name : q?.name || t.name;
  head.innerHTML = `<div class="nm">${esc(label(t.y))} &middot; ${esc(name)}${q?.exchange ? ` &middot; ${esc(q.exchange)}` : ""}</div>
    <div class="px">${q ? fmtPrice(q.price) : "--"}</div>
    <div class="chg">${q ? `<span class="chip ${up ? "up" : "down"}">${q.change >= 0 ? "+" : ""}${fmtPrice(Math.abs(q.change) < 1000 ? q.change : Math.round(q.change))} &middot; ${fmtPct(q.pct)}</span><span>today${q.state && q.state !== "REGULAR" ? ", closed" : ""}</span>` : ""}</div>
    <div class="ranges">${ranges.map((r) => `<button class="${r === ui.range ? "on" : ""}" data-range="${r}">${r === "12M" ? "1Y" : r === "60M" ? "5Y" : r}</button>`).join("")}</div>`;
  $("#tvFoot").innerHTML = `<a href="https://www.tradingview.com/chart/?symbol=${encodeURIComponent(t.tv)}">Chart by TradingView</a><span>${q?.volume ? `Vol ${fmtBig(q.volume)} &middot; ` : ""}${q?.currency || ""}</span>`;
  if (ui.tab === "markets") renderTv(t, up);
}
// The widget is an iframe; rebuilding it reloads TradingView, so only do that when the symbol, range, colour or theme changes.
function renderTv(t: Ticker, up: boolean) {
  const dark = darkMq.matches;
  const key = `${t.tv}|${ui.range}|${up}|${dark}`;
  if (key === tvKey) return;
  tvKey = key;
  const box = $("#tv");
  box.innerHTML = "";
  const c = document.createElement("div");
  c.className = "tradingview-widget-container";
  c.innerHTML = '<div class="tradingview-widget-container__widget" style="height:100%"></div>';
  const s = document.createElement("script");
  s.src = "https://s3.tradingview.com/external-embedding/embed-widget-symbol-overview.js";
  s.async = true;
  const line = cssVar(up ? "--up" : "--down");
  s.textContent = JSON.stringify({
    symbols: [[t.name || t.y, `${t.tv}|${ui.range}`]],
    chartOnly: true, width: "100%", height: "100%", autosize: true, locale: "en", colorTheme: dark ? "dark" : "light",
    showVolume: false, showMA: false, hideDateRanges: true, hideMarketStatus: true, hideSymbolLogo: true,
    scalePosition: "right", scaleMode: "Normal", fontFamily: "Geist Mono, monospace", fontSize: "10", noTimeScale: false,
    valuesTracking: "1", changeMode: "price-and-percent", chartType: "area", lineWidth: 2, lineType: 0,
    backgroundColor: "rgba(0, 0, 0, 0)", gridLineColor: rgba(cssVar("--line"), 0.6), widgetFontColor: rgba(cssVar("--mut"), 1),
    lineColor: rgba(line, 1), topColor: rgba(line, 0.2), bottomColor: rgba(line, 0),
    dateRanges: ["1d|1", "5d|5", "1m|30", "3m|60", "12m|1D", "60m|1W"],
  });
  c.appendChild(s);
  box.appendChild(c);
}
darkMq.addEventListener("change", () => {
  tvKey = "";
  renderChartHead();
});

let quoteTimer: any = null;
async function loadQuotes() {
  clearTimeout(quoteTimer);
  const syms = [...new Set([...BENCH.map((p) => p.y), ...lib.watchlist.map((t) => t.y)])];
  if (syms.length) {
    const list: Quote[] = await api(`quotes?s=${encodeURIComponent(syms.join(","))}`).catch(() => []);
    for (const q of list) quotes.set(q.sym, q);
    if (!ui.addingTicker) renderWatch();
    renderChartHead();
  }
  quoteTimer = setTimeout(loadQuotes, 60000);
}

// ---------- earnings: your tickers by default, the full Nasdaq calendar on demand ----------
type ERow = { s: string; n: string; c: number | null; t: "pre" | "post" | ""; f: string; e: number | null; a: number | null; p: number | null };
type EMonth = { month: string; today: string; days: Record<string, ERow[] | null> };
// Dates are local calendar days, never toISOString, which is already tomorrow in the US evening.
const ymdLocal = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const parseYmd = (s: string) => {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d || 1);
};
const monthAdd = (month: string, n: number) => {
  const d = parseYmd(month + "-01");
  d.setMonth(d.getMonth() + n);
  return ymdLocal(d).slice(0, 7);
};
const earn = {
  month: ymdLocal(new Date()).slice(0, 7),
  data: new Map<string, EMonth>(),
  loading: new Set<string>(),
  // Months whose last load failed; the 30 minute timer retries them, renders do not.
  failed: new Set<string>(),
  day: "",
  all: false,
  view: (localStorage.getItem("relay.start.earnView") === "calendar" ? "calendar" : "mine") as "mine" | "calendar",
};
const EARN_SESSIONS: { t: ERow["t"]; label: string; icon: string }[] = [
  { t: "pre", label: "Before the open", icon: "sun" },
  { t: "post", label: "After the close", icon: "moon" },
  { t: "", label: "Time not announced", icon: "clock" },
];
const fmtCap = (n: number | null) => (!n ? "--" : n >= 1e12 ? `$${(n / 1e12).toFixed(2)}T` : n >= 1e9 ? `$${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `$${Math.round(n / 1e6)}M` : `$${Math.round(n / 1e3)}K`);
const fmtEps = (n: number | null) => (n == null ? "--" : `${n < 0 ? "-" : ""}$${Math.abs(n).toFixed(2)}`);
// Nasdaq and Yahoo write share classes differently (BRK.B and BRK-B), so compare on one form.
const symKey = (s: string) => s.toUpperCase().replace(/[./]/g, "-");
const watchSet = () => new Set(lib.watchlist.map((t) => symKey(t.y)));
const inWatch = (w: Set<string>, s: string) => w.has(symKey(s));
function elogo(r: ERow, w: Set<string>, cls = "el") {
  const res = r.a != null && r.e != null ? (r.a >= r.e ? " beat" : " miss") : "";
  const tip = `${r.s}, ${r.n}${r.e != null ? `\nEst. EPS ${fmtEps(r.e)}` : ""}${r.a != null ? `, actual ${fmtEps(r.a)}` : ""}`;
  return `<span class="${cls}${inWatch(w, r.s) ? " w" : ""}${res}" title="${esc(tip)}"><img src="https://financialmodelingprep.com/image-stock/${encodeURIComponent(symKey(r.s))}.png" alt="" loading="lazy"><i>${esc(r.s.slice(0, 4))}</i></span>`;
}

async function loadEarn(month = earn.month) {
  if (earn.loading.has(month)) return;
  earn.loading.add(month);
  if (!earn.data.has(month)) renderEarn();
  const d: EMonth | null = await api(`earnings?month=${month}`).catch(() => null);
  earn.loading.delete(month);
  if (d) (earn.data.set(month, d), earn.failed.delete(month));
  else earn.failed.add(month);
  renderEarn();
}
function earnMonth(step: number) {
  earn.month = step === 0 ? ymdLocal(new Date()).slice(0, 7) : monthAdd(earn.month, step);
  earn.day = "";
  earn.all = false;
  renderEarn();
  if (!earn.data.has(earn.month)) (earn.failed.delete(earn.month), loadEarn(earn.month));
}
async function watchSymbol(sym: string, name: string) {
  const have = lib.watchlist.find((t) => symKey(t.y) === symKey(sym));
  if (have) return showChart(have.y);
  // Yahoo spells share classes with a hyphen (BRK-B), so search that form; Nasdaq's dot form finds the wrong company.
  const list: Sym[] = await api(`search?q=${encodeURIComponent(symKey(sym))}`).catch(() => []);
  const hit = list.find((s) => symKey(s.y) === symKey(sym));
  addTicker(hit || { y: symKey(sym), tv: sym, name, exchange: "", type: "" });
}

function renderEarn() {
  const el = $("#earn");
  const seg = `<div class="eseg"><button class="${earn.view === "mine" ? "on" : ""}" data-act="eview" data-v="mine">Your tickers</button><button class="${earn.view === "calendar" ? "on" : ""}" data-act="eview" data-v="calendar">Full calendar</button></div>`;
  if (earn.view === "mine") return renderMine(el, seg);
  renderCalendar(el, seg);
}
// The watchlist's reports from two weeks back through next month, soonest first.
function renderMine(el: HTMLElement, seg: string) {
  const today = ymdLocal(new Date());
  const thisM = today.slice(0, 7);
  const months = [thisM, monthAdd(thisM, 1)];
  const back = ymdLocal(new Date(Date.now() - 14 * 86400000));
  if (back.slice(0, 7) !== thisM) months.unshift(back.slice(0, 7));
  const w = watchSet();
  const list: { day: string; r: ERow }[] = [];
  for (const m of months) {
    const d = earn.data.get(m);
    if (!d) continue;
    for (const [day, rows] of Object.entries(d.days)) if (day >= back) for (const r of rows || []) if (inWatch(w, r.s)) list.push({ day, r });
  }
  list.sort((a, b) => a.day.localeCompare(b.day));
  const loading = months.some((m) => !earn.data.has(m) && !earn.failed.has(m));
  const when = (day: string) => (day === today ? "Today" : parseYmd(day).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }));
  const rows = list.map(({ day, r }) => {
    const s = EARN_SESSIONS.find((x) => x.t === r.t)!;
    const result = r.a != null
      ? `<span class="${r.e != null && r.a >= r.e ? "up" : "down"}">${fmtEps(r.a)}</span> <span style="color:var(--faint)">vs ${fmtEps(r.e)}</span>`
      : `<span style="color:var(--mut)">est. ${fmtEps(r.e)}</span>`;
    return `<div class="ue" data-act="esym" data-id="${esc(r.s)}" data-n="${esc(r.n)}" title="${esc(`${r.n}, ${s.label.toLowerCase()}`)}">
      <span class="d${day === today ? " today" : ""}">${esc(when(day))}</span>${elogo(r, new Set(), "el")}<span class="s">${esc(r.s)}</span><span class="n">${esc(r.n)}</span>
      <span class="w">${ico(s.icon, 12, 1.8)}${s.label}</span><span class="v">${result}</span></div>`;
  }).join("");
  el.innerHTML = `<div class="eh"><h3>Earnings</h3><div class="r">${loading && !list.length ? `<span class="eload">Loading</span>` : ""}${seg}</div></div>
    <div class="ul">${rows || `<div class="uempty">${loading ? "Checking the calendar for your tickers." : "None of your tickers report in the next few weeks."}</div>`}</div>`;
  for (const m of months) if (!earn.data.has(m) && !earn.failed.has(m)) loadEarn(m);
}
// A Mon to Fri month grid with logos by market cap, and a day list below.
function renderCalendar(el: HTMLElement, seg: string) {
  const keep = el.querySelector(".edl")?.scrollTop || 0;
  const today = ymdLocal(new Date());
  const data = earn.data.get(earn.month);
  const w = watchSet();
  const first = parseYmd(earn.month + "-01");
  const title = first.toLocaleDateString("en-US", { month: "long", year: "numeric" });
  const nav = `<div class="enav"><button class="icon-btn" data-act="emonth" data-d="-1" title="Previous month">${ico("left", 14)}</button><button class="etoday" data-act="emonth" data-d="0">Today</button><button class="icon-btn" data-act="emonth" data-d="1" title="Next month">${ico("right", 14)}</button></div>`;
  const start = new Date(first);
  start.setDate(first.getDate() - ((first.getDay() + 6) % 7));
  const cells: string[] = [];
  let total = 0;
  // How many logos fit on one row of a day cell: 20px padding, the session icon, 24px logos with 4px gaps.
  const cellW = ((el.clientWidth || 900) - 4 * 8) / 5;
  const fit = Math.max(1, Math.floor((cellW - 20 - 18 + 4) / 28));
  earnFit = fit;
  for (let d = new Date(start); d.getMonth() === first.getMonth() || d < first; d.setDate(d.getDate() + 7)) {
    // Skip a week whose weekdays all fall in the next or previous month, like Oct 26 to 30 when the 1st is a Sunday.
    const fri = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 4);
    if (d.getMonth() !== first.getMonth() && fri.getMonth() !== first.getMonth()) continue;
    for (let k = 0; k < 5; k++) {
      const day = new Date(d.getFullYear(), d.getMonth(), d.getDate() + k);
      const key = ymdLocal(day);
      if (day.getMonth() !== first.getMonth()) {
        cells.push(`<div class="ed out"><div class="edh"><b>${day.getDate()}</b></div></div>`);
        continue;
      }
      const raw = data?.days[key];
      const rows = raw || [];
      total += rows.length;
      const cls = `ed${key === today ? " today" : ""}${key < today ? " past" : ""}${key === earn.day ? " sel" : ""}`;
      let body = "";
      if (!data) body = "";
      else if (raw === null) body = `<div class="enote">Unavailable</div>`;
      else if (!rows.length) body = `<div class="enote">No reports</div>`;
      else
        body = EARN_SESSIONS.map((s) => {
          const g = rows.filter((r) => r.t === s.t);
          if (!g.length) return "";
          const max = g.length > fit ? Math.max(0, fit - 1) : fit;
          return `<div class="eg" title="${s.label}"><span class="egi">${ico(s.icon, 11, 1.8)}</span><div class="els">${g.slice(0, max).map((r) => elogo(r, w)).join("")}${g.length > max ? `<span class="emore">+${g.length - max}</span>` : ""}</div></div>`;
        }).join("");
      cells.push(`<button class="${cls}" data-act="eday" data-id="${key}"><div class="edh"><b>${day.getDate()}</b>${rows.length ? `<span>${rows.length}</span>` : ""}</div>${body}</button>`);
    }
  }
  let detail = "";
  if (earn.day && data) {
    const LIMIT = 60;
    const drows = data.days[earn.day] || [];
    const shown = earn.all ? drows : drows.slice(0, LIMIT);
    const groups = EARN_SESSIONS.map((s) => {
      const g = shown.filter((r) => r.t === s.t);
      if (!g.length) return "";
      return `<div class="edg">${ico(s.icon, 12, 1.8)} ${s.label}<span>${drows.filter((r) => r.t === s.t).length}</span></div>` +
        g.map((r) => {
          const on = inWatch(w, r.s);
          const sur = r.p != null ? `<span class="chip ${r.p >= 0 ? "up" : "down"}">${r.p >= 0 ? "+" : ""}${r.p.toFixed(1)}%</span>` : "";
          return `<div class="er${on ? " w" : ""}" data-act="esym" data-id="${esc(r.s)}" data-n="${esc(r.n)}" title="${on ? "Show the chart" : "Add to your watchlist and show the chart"}">
            ${elogo(r, w, "el big")}<div class="s"><b>${esc(r.s)}</b><span>${esc(r.n)}</span></div>
            <div class="v"><small>Cap</small>${fmtCap(r.c)}</div><div class="v"><small>Est.</small>${fmtEps(r.e)}</div>
            <div class="v"><small>Actual</small>${fmtEps(r.a)}</div><div class="v sur">${sur}</div>
            <div class="ea">${on ? ico("chart", 13) : ico("plus", 13)}</div></div>`;
        }).join("");
    }).join("");
    const dl = parseYmd(earn.day).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
    detail = `<div class="edet"><div class="edt"><b>${esc(dl)}</b><span>${drows.length} report${drows.length === 1 ? "" : "s"}</span><button class="icon-btn" data-act="eday" data-id="${earn.day}" title="Close">${ico("x", 13)}</button></div>
      <div class="edl">${groups || `<div class="enote">${data.days[earn.day] === null ? "This day could not be loaded. It will retry on the next refresh." : "No reports on this day."}</div>`}
      ${!earn.all && drows.length > LIMIT ? `<button class="more" data-act="emore">Show all ${drows.length}, smaller companies included</button>` : ""}</div></div>`;
  }
  const status = earn.loading.has(earn.month) && !data ? `<span class="eload">Loading</span>` : data ? `<span class="emonth">${total.toLocaleString("en-US")} reports</span>` : `<span class="emonth">Could not load</span>`;
  el.innerHTML = `<div class="eh"><h3>${esc(title)}</h3>${status}<div class="r">${nav}${seg}</div></div>
    <div class="ewk">${["Mon", "Tue", "Wed", "Thu", "Fri"].map((d) => `<span>${d}</span>`).join("")}</div>
    <div class="egrid">${cells.join("")}</div>${detail}
    <div class="elegend"><span>${ico("sun", 11, 1.8)} Before the open</span><span>${ico("moon", 11, 1.8)} After the close</span><span>${ico("clock", 11, 1.8)} Time not announced</span><span><i class="lw"></i> On your watchlist</span><span><i class="lb"></i> Beat</span><span><i class="lm"></i> Missed</span><span class="src">Data from Nasdaq</span></div>`;
  const list = el.querySelector(".edl");
  if (list && keep) list.scrollTop = keep;
  if (!data && !earn.loading.has(earn.month) && !earn.failed.has(earn.month)) loadEarn(earn.month);
}
let earnFit = 0;
let earnResize: any = null;
window.addEventListener("resize", () => {
  clearTimeout(earnResize);
  earnResize = setTimeout(() => {
    const el = $("#earn");
    if (earn.view === "calendar" && Math.max(1, Math.floor((((el.clientWidth || 900) - 32) / 5 - 34) / 28)) !== earnFit) renderEarn();
  }, 150);
});
// A logo that does not exist falls back to the ticker letters underneath it.
document.addEventListener("error", (e) => {
  const t = e.target as HTMLElement;
  if (t instanceof HTMLImageElement && t.parentElement?.classList.contains("el")) {
    t.parentElement.classList.add("nologo");
    t.remove();
  }
}, true);

function renderAll() {
  renderClock();
  renderLibraryParts();
  renderWatch();
  renderChartHead();
  renderEarn();
}

// ---------- search ----------
type Result = { kind: "item" | "web" | "url" | "sym"; label: string; sub?: string; url?: string; item?: Item; sym?: Sym };
let results: Result[] = [];
let sel = 0;
let symResults: Sym[] = [];
const qEl = $<HTMLInputElement>("#q");
const looksUrl = (q: string) => /^[a-z]+:\/\//i.test(q) || /^(localhost|[\w.-]+\.[a-z]{2,})(:\d+)?(\/|$)/i.test(q);
const toUrl = (q: string) => (/^[a-z]+:\/\//i.test(q) ? q : `http://${q}`);
function highlight(s: string, q: string) {
  const i = s.toLowerCase().indexOf(q.toLowerCase());
  return i < 0 ? esc(s) : esc(s.slice(0, i)) + "<mark>" + esc(s.slice(i, i + q.length)) + "</mark>" + esc(s.slice(i + q.length));
}
function buildResults() {
  const q = qEl.value.trim();
  results = [];
  if (!q) return renderResults();
  const ql = q.toLowerCase();
  const scored = Object.values(lib.items).filter((i) => !i.archived).map((it) => {
    const t = it.title.toLowerCase(), u = it.url.toLowerCase();
    const s = t.startsWith(ql) ? 4 : t.split(/\W+/).some((w) => w.startsWith(ql)) ? 3 : t.includes(ql) ? 2 : u.includes(ql) ? 1 : 0;
    return { it, s: s ? s + Math.min(it.visits, 200) / 400 : 0 };
  }).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 6);
  if (looksUrl(q)) results.push({ kind: "url", label: `Go to ${q}`, url: toUrl(q) });
  for (const { it } of scored) results.push({ kind: "item", label: it.title, sub: host(it.url), url: it.url, item: it });
  results.push({ kind: "web", label: `Search the web for "${q}"`, url: `https://www.google.com/search?q=${encodeURIComponent(q)}` });
  for (const s of symResults.slice(0, 4)) results.push({ kind: "sym", label: s.y, sub: s.name, sym: s });
  sel = Math.min(sel, results.length - 1);
  renderResults();
}
function renderResults() {
  const el = $("#results");
  const q = qEl.value.trim();
  if (!results.length) return el.classList.remove("open");
  let html = "";
  let group = "";
  results.forEach((r, i) => {
    const g = r.kind === "item" ? "Bookmarks" : r.kind === "sym" ? "Tickers" : "";
    if (g !== group && g) html += `<div class="res-group">${g}</div>`;
    group = g || group;
    const icon = r.kind === "item" ? fav(r.url!) : r.kind === "sym" ? `<span class="ic">${ico("chart", 14)}</span>` : `<span class="ic">${ico(r.kind === "url" ? "ext" : "globe", 14)}</span>`;
    const meta = r.kind === "sym" ? (lib.watchlist.some((t) => t.y === r.sym!.y) ? "in watchlist, show chart" : `${esc(r.sym!.exchange)}, add`) : r.kind === "item" ? esc(r.sub || "") : "";
    html += `<div class="res${i === sel ? " sel" : ""}" data-res="${i}">${icon}<span class="t">${r.kind === "item" ? highlight(r.label, q) : esc(r.label)}${r.kind === "sym" ? `<small>${esc(r.sub || "")}</small>` : ""}</span><span class="meta">${meta}</span></div>`;
  });
  el.innerHTML = html;
  el.classList.add("open");
}
function runResult(r?: Result) {
  if (!r) return;
  if (r.kind === "sym") {
    if (lib.watchlist.some((t) => t.y === r.sym!.y)) showChart(r.sym!.y);
    else addTicker(r.sym!);
    qEl.value = "";
    buildResults();
    setTab("markets");
    return;
  }
  if (r.url) location.href = r.url;
}
qEl.addEventListener("input", () => {
  sel = 0;
  symResults = [];
  buildResults();
  const q = qEl.value.trim();
  if (/^\$?[A-Za-z][A-Za-z0-9.\-]{0,9}$/.test(q) || /^\$/.test(q)) tickerSearch(q.replace(/^\$/, ""), (l) => ((symResults = l), buildResults()));
});
qEl.addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown") (e.preventDefault(), (sel = Math.min(sel + 1, results.length - 1)), renderResults());
  else if (e.key === "ArrowUp") (e.preventDefault(), (sel = Math.max(sel - 1, 0)), renderResults());
  else if (e.key === "Enter") (e.preventDefault(), runResult(results[sel]));
  else if (e.key === "Escape") ((qEl.value = ""), buildResults(), qEl.blur());
});
qEl.addEventListener("blur", () => setTimeout(() => $("#results").classList.remove("open"), 150));
qEl.addEventListener("focus", () => buildResults());
$("#results").addEventListener("mousedown", (e) => {
  const r = (e.target as HTMLElement).closest<HTMLElement>("[data-res]");
  if (r) (e.preventDefault(), runResult(results[Number(r.dataset.res)]));
});
document.addEventListener("keydown", (e) => {
  const typing = (e.target as HTMLElement).closest("input,[contenteditable='true'],select");
  if (typing) return;
  if (e.key === "/" || (e.key === "k" && (e.metaKey || e.ctrlKey))) {
    e.preventDefault();
    if (ui.tab !== "home") setTab("home");
    qEl.focus();
    qEl.select();
  }
});

// ---------- actions ----------
async function doImport() {
  toast("Reading Brave and Firefox...");
  try {
    const r = await api("import", {});
    lib = r.library;
    if (!lib.items[ui.redisId]) pickRandom();
    renderAll();
    toast(r.result.added ? `Imported ${r.result.added} new bookmark${r.result.added > 1 ? "s" : ""}` : "Up to date, no new bookmarks");
  } catch {
    toast("Import failed");
  }
}
function pin(id: string, on: boolean) {
  lib.pinned = on ? (lib.pinned.includes(id) ? lib.pinned : [...lib.pinned, id]) : lib.pinned.filter((x) => x !== id);
  persist(["pinned"]);
  renderLibraryParts();
}
document.addEventListener("click", (e) => {
  const t = e.target as HTMLElement;
  const tab = t.closest<HTMLElement>("[data-tab]");
  if (tab) return setTab(tab.dataset.tab as Tab);
  const range = t.closest<HTMLElement>("[data-range]");
  if (range) {
    ui.range = range.dataset.range!;
    localStorage.setItem("relay.start.range", ui.range);
    return renderChartHead();
  }
  const addsym = t.closest<HTMLElement>("[data-addsym]");
  if (addsym) return addTicker(addResults[Number(addsym.dataset.addsym)]);
  // A rename in progress keeps its clicks.
  if (t.closest("[contenteditable='true']")) return e.preventDefault();
  const a = t.closest<HTMLElement>("[data-act]");
  if (a) {
    e.preventDefault();
    e.stopPropagation();
    const id = a.dataset.id || "";
    switch (a.dataset.act) {
      case "pin":
        pin(id, true);
        toast("Pinned to Home");
        break;
      case "unpin":
        pin(id, false);
        break;
      case "archive":
        lib.items[id].archived = true;
        lib.pinned = lib.pinned.filter((x) => x !== id);
        persist(["pinned"], { [id]: { archived: true } });
        if (ui.redisId === id) pickRandom(id);
        renderLibraryParts();
        toast("Archived. It is under Archived in the Library.");
        break;
      case "restore":
        lib.items[id].archived = false;
        persist([], { [id]: { archived: false } });
        renderLibraryParts();
        break;
      case "rename": {
        const n = document.querySelector<HTMLElement>(`.row .n[data-id="${CSS.escape(id)}"]`);
        if (n) startRename(n, "item");
        break;
      }
      case "another":
        pickRandom(ui.redisId);
        renderRedis();
        break;
      case "add":
        openAdd(currentFolder()?.id, false);
        break;
      case "addpin":
        openAdd(undefined, true);
        break;
      case "delfolder": {
        const f = lib.folders.find((x) => x.id === id)!;
        let u = lib.folders.find((x) => x.name === "Unsorted" && x.id !== id);
        if (f.order.length) {
          if (!u) lib.folders.push((u = { id: newId(), name: "Unsorted", order: [], sort: "manual" }));
          u.order.push(...f.order);
        }
        lib.folders = lib.folders.filter((x) => x.id !== id);
        persist(["folders"]);
        selectFolder(u?.id || "pinned");
        if (f.order.length) toast(`Moved ${f.order.length} bookmarks to Unsorted`);
        break;
      }
      case "newfolder": {
        const f: Folder = { id: newId(), name: "New folder", order: [], sort: "manual" };
        const ui2 = lib.folders.findIndex((x) => x.name === "Unsorted");
        lib.folders.splice(ui2 < 0 ? lib.folders.length : ui2, 0, f);
        persist(["folders"]);
        selectFolder(f.id);
        startRename($("#lmain h2"), "folder");
        break;
      }
      case "addtick":
        ui.addingTicker = !ui.addingTicker;
        addResults = [];
        addSel = 0;
        renderWatch();
        break;
      case "untick":
        lib.watchlist = lib.watchlist.filter((x) => x.y !== a.dataset.y);
        if (lib.chart === a.dataset.y) lib.chart = lib.watchlist[0]?.y;
        persist(["watchlist", "chart"]);
        renderWatch();
        renderChartHead();
        renderEarn();
        break;
      case "eview":
        earn.view = a.dataset.v === "calendar" ? "calendar" : "mine";
        localStorage.setItem("relay.start.earnView", earn.view);
        renderEarn();
        break;
      case "emonth":
        earnMonth(Number(a.dataset.d));
        break;
      case "eday":
        earn.day = earn.day === id ? "" : id;
        earn.all = false;
        renderEarn();
        break;
      case "emore":
        earn.all = true;
        renderEarn();
        break;
      case "esym":
        watchSymbol(id, a.dataset.n || id);
        break;
      case "import":
        doImport();
        break;
    }
    return;
  }
  const fi = t.closest<HTMLElement>(".fi[data-folder]");
  if (fi) return selectFolder(fi.dataset.folder!);
  const wr = t.closest<HTMLElement>(".wr");
  if (wr) return showChart(wr.dataset.y);
  const rn = t.closest<HTMLElement>("h2[data-rename]");
  if (rn) return startRename(rn, "folder");
});
document.addEventListener("change", (e) => {
  const s = (e.target as HTMLElement).closest<HTMLSelectElement>("[data-sort]");
  if (!s) return;
  const f = lib.folders.find((x) => x.id === s.dataset.sort)!;
  f.sort = s.value as Folder["sort"];
  persist(["folders"]);
  renderLib();
});

// ---------- add a bookmark by hand ----------
function openAdd(folderId?: string, pinIt = false) {
  const sel = $<HTMLSelectElement>("#abFolder");
  const def = lib.folders.find((f) => f.id === folderId) || lib.folders.find((f) => f.id === lib.lastFolder) || lib.folders.find((f) => f.name === "Unsorted") || lib.folders[0];
  sel.innerHTML = lib.folders.map((f) => `<option value="${esc(f.id)}"${f.id === def?.id ? " selected" : ""}>${esc(f.name)}</option>`).join("") + `<option value="__new">New folder...</option>`;
  $("#abNewWrap").hidden = !!lib.folders.length;
  if (!lib.folders.length) sel.value = "__new";
  ($<HTMLInputElement>("#abUrl").value = ""), ($<HTMLInputElement>("#abName").value = ""), ($<HTMLInputElement>("#abNew").value = "");
  $<HTMLInputElement>("#abPin").checked = pinIt;
  $("#addBm").hidden = false;
  $<HTMLInputElement>("#abUrl").focus();
}
const closeAdd = () => ($("#addBm").hidden = true);
$("#abCancel").addEventListener("click", closeAdd);
$("#addBm").addEventListener("mousedown", (e) => e.target === e.currentTarget && closeAdd());
$("#addBm").addEventListener("keydown", (e) => e.key === "Escape" && closeAdd());
$("#abFolder").addEventListener("change", () => {
  const nf = $<HTMLSelectElement>("#abFolder").value === "__new";
  $("#abNewWrap").hidden = !nf;
  if (nf) $<HTMLInputElement>("#abNew").focus();
});
$("#addForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  let url = $<HTMLInputElement>("#abUrl").value.trim();
  if (!url) return $<HTMLInputElement>("#abUrl").focus();
  // Typing just a domain is fine; it becomes https.
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) url = `https://${url}`;
  const folder = $<HTMLSelectElement>("#abFolder").value;
  const folderName = folder === "__new" ? $<HTMLInputElement>("#abNew").value.trim() || "Saved" : undefined;
  try {
    lib = await api("add", { url, title: $<HTMLInputElement>("#abName").value.trim(), folderId: folderName ? undefined : folder, folderName, pin: $<HTMLInputElement>("#abPin").checked });
  } catch {
    return toast("That address does not look like a web page");
  }
  closeAdd();
  renderAll();
  toast("Bookmark added");
});

// ---------- rename in place ----------
function startRename(el: HTMLElement, kind: "folder" | "item") {
  if (!el || el.isContentEditable) return;
  const before = el.textContent || "";
  const row = el.closest<HTMLElement>("[draggable]");
  row?.setAttribute("draggable", "false");
  el.contentEditable = "true";
  el.focus();
  const r = document.createRange();
  r.selectNodeContents(el);
  getSelection()?.removeAllRanges();
  getSelection()?.addRange(r);
  const finish = (keep: boolean) => {
    el.contentEditable = "false";
    row?.setAttribute("draggable", "true");
    el.removeEventListener("blur", onBlur);
    el.removeEventListener("keydown", onKey);
    const v = (el.textContent || "").trim();
    if (!keep || !v) return void (el.textContent = before);
    if (v === before) return;
    if (kind === "folder") {
      lib.folders.find((f) => f.id === el.dataset.id)!.name = v;
      persist(["folders"]);
      renderSide();
    } else {
      lib.items[el.dataset.id!].title = v;
      persist([], { [el.dataset.id!]: { title: v } });
      renderPins();
    }
  };
  const onBlur = () => finish(true);
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Enter") (e.preventDefault(), el.blur());
    if (e.key === "Escape") (e.preventDefault(), finish(false), el.blur());
  };
  el.addEventListener("blur", onBlur);
  el.addEventListener("keydown", onKey);
}

// ---------- drag and drop ----------
// Pins reorder on Home. In the Library, rows reorder within a folder or the Pinned list, and drop onto a sidebar
// folder to move there (or onto Pinned to pin). Sidebar folders reorder among themselves. Tickers reorder.
type Drag = { type: "item" | "folder" | "pin" | "tick"; id: string; el: HTMLElement };
let drag: Drag | null = null;
let marked: HTMLElement[] = [];
const clearMarks = () => {
  for (const m of marked) m.classList.remove("drop-before", "drop-after", "drop-into", "drop-left", "drop-right");
  marked = [];
};
const mark = (el: HTMLElement, cls: string) => (el.classList.add(cls), marked.push(el));

document.addEventListener("dragstart", (e) => {
  const el = (e.target as HTMLElement).closest<HTMLElement>("[data-drag]");
  if (!el) return;
  const type = el.dataset.drag as Drag["type"];
  drag = { type, id: type === "tick" ? el.dataset.y! : type === "folder" ? el.dataset.folder! : el.dataset.id!, el };
  e.dataTransfer!.effectAllowed = "move";
  // Rows and pins are links, so dragging one out to the address bar or another tab still carries the URL.
  if (type === "item" || type === "pin") e.dataTransfer!.setData("text/uri-list", lib.items[drag.id]?.url || "");
  e.dataTransfer!.setData("text/plain", type === "item" || type === "pin" ? lib.items[drag.id]?.url || drag.id : drag.id);
  setTimeout(() => el.classList.add("dragging"), 0);
});
document.addEventListener("dragend", () => endDrag());
const half = (el: HTMLElement, e: DragEvent, axis: "x" | "y") => {
  const r = el.getBoundingClientRect();
  return axis === "x" ? e.clientX < r.left + r.width / 2 : e.clientY < r.top + r.height / 2;
};
function dropTarget(e: DragEvent) {
  if (!drag) return null;
  const t = e.target as HTMLElement;
  if (drag.type === "item") {
    const fi = t.closest<HTMLElement>(".fi[data-folder]");
    if (fi && fi.dataset.folder !== "archived" && fi.dataset.folder !== ui.folder) return { kind: "into" as const, el: fi, ref: fi.dataset.folder! };
    const row = t.closest<HTMLElement>(".row[data-id]");
    if (row && row.dataset.id !== drag.id && ui.folder !== "archived") return { kind: "row" as const, el: row, before: half(row, e, "y"), ref: row.dataset.id! };
    return null;
  }
  if (drag.type === "folder") {
    const fi = t.closest<HTMLElement>(".fi[data-drag='folder']");
    if (!fi || fi.dataset.folder === drag.id) return null;
    return { kind: "folder" as const, el: fi, before: half(fi, e, "y"), ref: fi.dataset.folder! };
  }
  if (drag.type === "pin") {
    const p = t.closest<HTMLElement>(".pin[data-id]");
    if (!p || p.dataset.id === drag.id) return null;
    return { kind: "pin" as const, el: p, before: half(p, e, "x"), ref: p.dataset.id! };
  }
  const wr = t.closest<HTMLElement>(".wr[data-drag]");
  if (!wr || wr.dataset.y === drag.id) return null;
  return { kind: "tick" as const, el: wr, before: half(wr, e, "y"), ref: wr.dataset.y! };
}
document.addEventListener("dragover", (e) => {
  const d = dropTarget(e);
  clearMarks();
  if (!d) return;
  e.preventDefault();
  e.dataTransfer!.dropEffect = "move";
  if (d.kind === "into") mark(d.el, "drop-into");
  else if (d.kind === "pin") mark(d.el, d.before ? "drop-left" : "drop-right");
  else mark(d.el, d.before ? "drop-before" : "drop-after");
});
const moveIn = <T>(list: T[], item: T, ref: T | undefined, before: boolean) => {
  const out = list.filter((x) => x !== item);
  const i = ref === undefined ? -1 : out.indexOf(ref);
  if (i < 0) out.push(item);
  else out.splice(before ? i : i + 1, 0, item);
  return out;
};
const endDrag = () => {
  drag?.el.classList.remove("dragging");
  drag = null;
  clearMarks();
};
// Drops re-render and detach the dragged element, so dragend may never reach the document; end the drag here too.
document.addEventListener("drop", (e) => {
  const d = dropTarget(e);
  clearMarks();
  if (!d || !drag) return;
  e.preventDefault();
  const kind = drag.type;
  const id = drag.id;
  endDrag();
  if (kind === "item" && d.kind === "into") {
    if (d.ref === "pinned") {
      pin(id, true);
      toast("Pinned to Home");
    } else {
      const target = lib.folders.find((f) => f.id === d.ref)!;
      for (const f of lib.folders) f.order = f.order.filter((x) => x !== id);
      target.order.unshift(id);
      persist(["folders"]);
      renderSide();
      renderLib();
      toast(`Moved to ${target.name}`);
    }
  } else if (kind === "item" && d.kind === "row") {
    if (ui.folder === "pinned") {
      lib.pinned = moveIn(lib.pinned, id, d.ref, d.before);
      persist(["pinned"]);
      renderPins();
    } else {
      const target = currentFolder();
      if (!target) return;
      // What the user sees becomes the new manual order, then the move is applied to it.
      const visible = sorted(target).map((i) => i.id);
      const rest = target.order.filter((x) => !visible.includes(x));
      target.order = [...moveIn(visible, id, d.ref, d.before), ...rest.filter((x) => x !== id)];
      target.sort = "manual";
      persist(["folders"]);
    }
    renderLib();
  } else if (kind === "folder" && d.kind === "folder") {
    const f = lib.folders.find((x) => x.id === id)!;
    lib.folders = moveIn(lib.folders, f, lib.folders.find((x) => x.id === d.ref), d.before);
    persist(["folders"]);
    renderSide();
  } else if (kind === "pin" && d.kind === "pin") {
    lib.pinned = moveIn(lib.pinned, id, d.ref, d.before);
    persist(["pinned"]);
    renderPins();
    if (ui.folder === "pinned") renderLib();
  } else if (kind === "tick" && d.kind === "tick") {
    const t = lib.watchlist.find((x) => x.y === id)!;
    lib.watchlist = moveIn(lib.watchlist, t, lib.watchlist.find((x) => x.y === d.ref), d.before);
    persist(["watchlist"]);
    renderWatch();
  }
});

// ---------- boot ----------
renderClock();
setTab(ui.tab);
setInterval(() => (renderClock(), ui.addingTicker || renderWatch()), 60000);
(async () => {
  try {
    lib = await api("library");
  } catch {
    toast("Could not load your library");
  }
  pickRandom();
  renderAll();
  loadQuotes();
})();
// Upcoming reports get dates, times and actuals filled in through the day, so the current month refreshes slowly.
setInterval(() => {
  const m = ymdLocal(new Date()).slice(0, 7);
  for (const f of earn.failed) if (f !== m) (earn.failed.delete(f), loadEarn(f));
  earn.failed.delete(m);
  loadEarn(m);
}, 30 * 60000);
