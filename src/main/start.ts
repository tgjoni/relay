// relay://start, the start page: the user's own bookmark library (imported from Brave and Firefox, then kept and
// ordered here), a pinned row, a random "rediscover" pick, a stock watchlist, a TradingView chart and an earnings calendar.
// The page runs in a sandboxed tab without a preload, so everything goes through relay://start/api/*, guarded by
// a per launch token that is only handed out inside the page itself.
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { promises as fs, existsSync, readFileSync, mkdtempSync, copyFileSync, rmSync, statSync, readdirSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export type Item = { id: string; url: string; title: string; added: number; sources: string[]; visits: number; lastVisit: number; archived?: boolean };
export type Folder = { id: string; name: string; order: string[]; sort?: "manual" | "visits" | "recent" | "az"; hidden?: boolean };
export type Ticker = { y: string; tv: string; name: string };
export type Library = {
  version: 1;
  items: Record<string, Item>;
  folders: Folder[];
  pinned: string[];
  watchlist: Ticker[];
  chart?: string;
  // The folder the last hand-added bookmark went to, offered first next time.
  lastFolder?: string;
  imported?: { at: number; brave: number; firefox: number; unique: number; dupes: number };
};
type Raw = { url: string; title: string; folder: string; added: number; source: "brave" | "firefox" };
type Visits = Map<string, { visits: number; last: number }>;

const DEFAULT_WATCH: Ticker[] = [
  { y: "NVDA", tv: "NASDAQ:NVDA", name: "NVIDIA" },
  { y: "AAPL", tv: "NASDAQ:AAPL", name: "Apple" },
  { y: "MSFT", tv: "NASDAQ:MSFT", name: "Microsoft" },
  { y: "TSLA", tv: "NASDAQ:TSLA", name: "Tesla" },
  { y: "SPY", tv: "AMEX:SPY", name: "S&P 500 ETF" },
  { y: "BTC-USD", tv: "BITSTAMP:BTCUSD", name: "Bitcoin" },
  { y: "ETH-USD", tv: "BITSTAMP:ETHUSD", name: "Ethereum" },
];
// Root containers in both browsers; bookmarks sitting directly in them land in Unsorted.
const ROOTS = new Set(["bookmark_bar", "bookmarks bar", "other", "other bookmarks", "synced", "mobile bookmarks", "toolbar", "menu", "unfiled", "mobile", ""]);
const SQLITE = "/usr/bin/sqlite3";

export const normUrl = (u: string) => {
  try {
    const x = new URL(u);
    x.hash = "";
    return (x.host.replace(/^www\./, "") + x.pathname.replace(/\/+$/, "") + x.search).toLowerCase();
  } catch {
    return u.toLowerCase();
  }
};
const fid = () => randomBytes(4).toString("hex");

export function createStart(stateDir: string, relayHistory: () => Iterable<{ url: string; count: number; last: number }>) {
  const file = path.join(stateDir, "start.json");
  const token = randomBytes(16).toString("hex");
  let lib: Library = load();

  function load(): Library {
    try {
      const l = JSON.parse(readFileSync(file, "utf8"));
      if (l && l.version === 1) return l;
    } catch {}
    return { version: 1, items: {}, folders: [], pinned: [], watchlist: DEFAULT_WATCH.slice(), chart: "NVDA" };
  }
  let saving: Promise<void> = Promise.resolve();
  function save() {
    const data = JSON.stringify(lib);
    saving = saving.then(async () => {
      const tmp = `${file}.${process.pid}.tmp`;
      await fs.writeFile(tmp, data);
      await fs.rename(tmp, file);
    }).catch(() => {});
    return saving;
  }

  // ---- reading the browsers, read only ----
  const sql = (db: string, query: string): Promise<any[]> =>
    new Promise((resolve) => {
      execFile(SQLITE, ["-readonly", "-json", db, query], { maxBuffer: 64 * 1024 * 1024 }, (err, out) => {
        if (err || !out.trim()) return resolve([]);
        try {
          resolve(JSON.parse(out));
        } catch {
          resolve([]);
        }
      });
    });
  // Browsers keep their databases open and locked, so read a copy, WAL included, or recent changes are missed.
  async function withCopy<T>(db: string, fn: (copy: string) => Promise<T>, fallback: T): Promise<T> {
    if (!existsSync(db)) return fallback;
    const dir = mkdtempSync(path.join(os.tmpdir(), "relay-start-"));
    try {
      const copy = path.join(dir, path.basename(db));
      copyFileSync(db, copy);
      for (const ext of ["-wal", "-shm"]) if (existsSync(db + ext)) copyFileSync(db + ext, copy + ext);
      return await fn(copy);
    } catch {
      return fallback;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const braveDir = path.join(os.homedir(), "Library", "Application Support", "BraveSoftware", "Brave-Browser", "Default");
  function firefoxProfile(): string | null {
    const root = path.join(os.homedir(), "Library", "Application Support", "Firefox", "Profiles");
    let best: { dir: string; m: number } | null = null;
    try {
      for (const d of readdirSync(root)) {
        const f = path.join(root, d, "places.sqlite");
        if (!existsSync(f)) continue;
        const m = Math.max(statSync(f).mtimeMs, existsSync(f + "-wal") ? statSync(f + "-wal").mtimeMs : 0);
        if (!best || m > best.m) best = { dir: path.join(root, d), m };
      }
    } catch {}
    return best?.dir || null;
  }

  function readBrave(): Raw[] {
    const out: Raw[] = [];
    try {
      const d = JSON.parse(readFileSync(path.join(braveDir, "Bookmarks"), "utf8"));
      // Chrome times are microseconds since 1601.
      const t = (s: string) => (s ? Math.round(Number(s) / 1000 - 11644473600000) : 0);
      const walk = (n: any, folder: string) => {
        if (n.type === "url") out.push({ url: n.url, title: n.name || n.url, folder, added: t(n.date_added), source: "brave" });
        for (const c of n.children || []) walk(c, n.type === "folder" && n.name ? n.name : folder);
      };
      for (const [k, r] of Object.entries<any>(d.roots || {})) if (r && typeof r === "object") walk({ ...r, name: k }, "");
    } catch {}
    return out;
  }
  async function braveVisits(): Promise<Visits> {
    const m: Visits = new Map();
    const rows = await withCopy(path.join(braveDir, "History"), (c) => sql(c, "select url, visit_count as v, last_visit_time as t from urls where visit_count > 0"), [] as any[]);
    for (const r of rows) m.set(normUrl(r.url), { visits: r.v || 0, last: r.t ? Math.round(r.t / 1000 - 11644473600000) : 0 });
    return m;
  }
  async function readFirefox(): Promise<{ raw: Raw[]; visits: Visits }> {
    const prof = firefoxProfile();
    if (!prof) return { raw: [], visits: new Map() };
    return withCopy(path.join(prof, "places.sqlite"), async (c) => {
      const rows = await sql(c,
        "select b.title as title, p.url as url, f.title as folder, b.dateAdded as added, p.visit_count as v, p.last_visit_date as t " +
        "from moz_bookmarks b join moz_places p on p.id = b.fk left join moz_bookmarks f on f.id = b.parent " +
        "where b.type = 1 and (p.url like 'http:%' or p.url like 'https:%')");
      const raw: Raw[] = [];
      const visits: Visits = new Map();
      for (const r of rows) {
        // Firefox ships its own "Mozilla Firefox" folder of help links; those are not the user's.
        if (r.folder === "Mozilla Firefox") continue;
        raw.push({ url: r.url, title: r.title || r.url, folder: r.folder || "", added: r.added ? Math.round(r.added / 1000) : 0, source: "firefox" });
        visits.set(normUrl(r.url), { visits: r.v || 0, last: r.t ? Math.round(r.t / 1000) : 0 });
      }
      return { raw, visits };
    }, { raw: [] as Raw[], visits: new Map() as Visits });
  }

  // Adds what is new and refreshes visit counts; never touches the user's order, folders, pins or archive.
  async function runImport() {
    const brave = readBrave();
    const [bv, ff] = await Promise.all([braveVisits(), readFirefox()]);
    const all = [...brave, ...ff.raw];
    const firstTime = !lib.imported;
    const folderBy = new Map(lib.folders.map((f) => [f.name.toLowerCase(), f]));
    const seen = new Set<string>();
    let added = 0;
    for (const r of all) {
      const id = normUrl(r.url);
      if (!id) continue;
      const v1 = bv.get(id), v2 = ff.visits.get(id);
      const visits = (v1?.visits || 0) + (v2?.visits || 0);
      const last = Math.max(v1?.last || 0, v2?.last || 0);
      const it = lib.items[id];
      if (seen.has(id) || it) {
        const x = it || lib.items[id];
        if (!x.sources.includes(r.source)) x.sources.push(r.source);
        x.visits = Math.max(x.visits, visits);
        x.lastVisit = Math.max(x.lastVisit, last);
        seen.add(id);
        continue;
      }
      seen.add(id);
      const name = ROOTS.has(r.folder.toLowerCase()) ? "Unsorted" : r.folder.trim();
      let f = folderBy.get(name.toLowerCase());
      if (!f) {
        f = { id: fid(), name, order: [], sort: "manual" };
        lib.folders.push(f);
        folderBy.set(name.toLowerCase(), f);
      }
      lib.items[id] = { id, url: r.url, title: r.title.trim(), added: r.added, sources: [r.source], visits, lastVisit: last };
      f.order.push(id);
      added++;
    }
    if (firstTime) {
      lib.folders.sort((a, b) => (a.name === "Unsorted" ? 1 : 0) - (b.name === "Unsorted" ? 1 : 0) || b.order.length - a.order.length);
      lib.pinned = Object.values(lib.items).filter((i) => i.visits > 0).sort((a, b) => b.visits - a.visits).slice(0, 10).map((i) => i.id);
    }
    lib.imported = { at: Date.now(), brave: brave.length, firefox: ff.raw.length, unique: Object.keys(lib.items).length, dupes: all.length - seen.size };
    await save();
    return { added, ...lib.imported };
  }

  // The library as the page sees it, with Relay's own visits folded in.
  function view() {
    const rh = new Map<string, { count: number; last: number }>();
    for (const v of relayHistory()) {
      const k = normUrl(v.url);
      const p = rh.get(k);
      rh.set(k, { count: (p?.count || 0) + v.count, last: Math.max(p?.last || 0, v.last) });
    }
    const items: Record<string, Item> = {};
    for (const [id, it] of Object.entries(lib.items)) {
      const r = rh.get(id);
      items[id] = r ? { ...it, visits: it.visits + r.count, lastVisit: Math.max(it.lastVisit, r.last) } : it;
    }
    return { ...lib, items };
  }

  // Page edits come in as whole fields; validate shape and drop unknown ids so a bad write cannot corrupt the file.
  function applyPatch(p: any) {
    const known = (id: any) => typeof id === "string" && !!lib.items[id];
    if (Array.isArray(p.folders)) {
      const used = new Set<string>();
      const next: Folder[] = [];
      for (const f of p.folders) {
        if (!f || typeof f.name !== "string" || !Array.isArray(f.order)) continue;
        const order = f.order.filter((id: any) => known(id) && !used.has(id));
        order.forEach((id: string) => used.add(id));
        next.push({ id: typeof f.id === "string" ? f.id.slice(0, 16) : fid(), name: f.name.slice(0, 60) || "Untitled", order,
          sort: ["manual", "visits", "recent", "az"].includes(f.sort) ? f.sort : "manual", hidden: !!f.hidden });
      }
      // Anything the page forgot to place goes to Unsorted rather than vanishing.
      const lost = Object.keys(lib.items).filter((id) => !used.has(id));
      if (lost.length) {
        let u = next.find((f) => f.name === "Unsorted");
        if (!u) next.push((u = { id: fid(), name: "Unsorted", order: [], sort: "manual" }));
        u.order.push(...lost);
      }
      lib.folders = next;
    }
    if (Array.isArray(p.pinned)) lib.pinned = p.pinned.filter(known).slice(0, 20);
    if (Array.isArray(p.watchlist))
      lib.watchlist = p.watchlist
        .filter((t: any) => t && typeof t.y === "string" && /^[A-Za-z0-9.^=:-]{1,24}$/.test(t.y))
        .map((t: any) => ({ y: t.y, tv: String(t.tv || t.y).slice(0, 40), name: String(t.name || t.y).slice(0, 60) }))
        .slice(0, 30);
    if (typeof p.chart === "string") lib.chart = p.chart.slice(0, 24);
    if (p.items && typeof p.items === "object")
      for (const [id, ch] of Object.entries<any>(p.items)) {
        const it = lib.items[id];
        if (!it || !ch) continue;
        if (typeof ch.title === "string" && ch.title.trim()) it.title = ch.title.trim().slice(0, 200);
        if (typeof ch.archived === "boolean") it.archived = ch.archived;
      }
    return save();
  }

  // ---- adding and removing by hand, from the start page or the browser's star ----
  // Only real web pages can be bookmarked, not relay:// pages, files or scripts.
  const webUrl = (u: unknown) => {
    try {
      const x = new URL(String(u).trim());
      return x.protocol === "http:" || x.protocol === "https:" ? x.toString() : null;
    } catch {
      return null;
    }
  };
  const folderOfId = (id: string) => lib.folders.find((f) => f.order.includes(id));
  function bookmarkState(url: string) {
    const id = normUrl(url);
    const it = lib.items[id];
    const saved = !!it && !it.archived;
    const fallback = lib.folders.find((f) => f.id === lib.lastFolder) || lib.folders.find((f) => f.name === "Unsorted") || lib.folders[0];
    return {
      bookmarkable: !!webUrl(url),
      saved,
      title: saved ? it.title : "",
      folderId: (saved ? folderOfId(id)?.id : undefined) || fallback?.id || "",
      pinned: saved && lib.pinned.includes(id),
      folders: lib.folders.map((f) => ({ id: f.id, name: f.name })),
    };
  }
  // Adds a bookmark, or updates the one already there for this URL (title, folder, pin) and brings it back from the archive.
  async function addBookmark(p: { url?: unknown; title?: unknown; folderId?: unknown; folderName?: unknown; pin?: unknown }) {
    const url = webUrl(p.url);
    if (!url) throw new Error("Only http and https pages can be bookmarked.");
    const id = normUrl(url);
    const title = typeof p.title === "string" && p.title.trim() ? p.title.trim().slice(0, 200) : "";
    let it = lib.items[id];
    if (!it) it = lib.items[id] = { id, url, title: title || new URL(url).hostname.replace(/^www\./, ""), added: Date.now(), sources: ["relay"], visits: 0, lastVisit: 0 };
    else {
      if (title) it.title = title;
      it.archived = false;
    }
    let f: Folder | undefined;
    const newName = typeof p.folderName === "string" ? p.folderName.trim().slice(0, 60) : "";
    if (newName) {
      f = lib.folders.find((x) => x.name.toLowerCase() === newName.toLowerCase());
      if (!f) lib.folders.unshift((f = { id: fid(), name: newName, order: [], sort: "manual" }));
    } else f = lib.folders.find((x) => x.id === p.folderId) || folderOfId(id) || lib.folders.find((x) => x.id === lib.lastFolder);
    if (!f) {
      f = lib.folders.find((x) => x.name === "Unsorted");
      if (!f) lib.folders.push((f = { id: fid(), name: "Unsorted", order: [], sort: "manual" }));
    }
    // A bookmark lives in exactly one folder; a new one goes to the top of it.
    if (!f.order.includes(id)) {
      for (const x of lib.folders) x.order = x.order.filter((i) => i !== id);
      f.order.unshift(id);
    }
    lib.lastFolder = f.id;
    if (p.pin === true && !lib.pinned.includes(id)) lib.pinned.push(id);
    if (p.pin === false) lib.pinned = lib.pinned.filter((x) => x !== id);
    await save();
    return id;
  }
  async function removeBookmark(url: string) {
    const id = lib.items[url] ? url : normUrl(url);
    if (!lib.items[id]) return;
    delete lib.items[id];
    for (const f of lib.folders) f.order = f.order.filter((i) => i !== id);
    lib.pinned = lib.pinned.filter((i) => i !== id);
    await save();
  }

  // ---- markets: Yahoo for prices and symbol search, cached briefly ----
  const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
  const cache = new Map<string, { at: number; data: any }>();
  async function cached(key: string, ttl: number, fn: () => Promise<any>) {
    const c = cache.get(key);
    if (c && Date.now() - c.at < ttl) return c.data;
    const data = await fn();
    if (data) cache.set(key, { at: Date.now(), data });
    return data;
  }
  const getJson = async (url: string) => {
    const r = await fetch(url, { headers: { "user-agent": UA, accept: "application/json" } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  };
  async function quote(sym: string) {
    return cached(`q:${sym}`, 60000, async () => {
      try {
        const j: any = await getJson(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=1d&interval=5m&includePrePost=false`);
        const r = j?.chart?.result?.[0];
        if (!r) return null;
        const m = r.meta || {};
        const closes: number[] = (r.indicators?.quote?.[0]?.close || []).filter((x: any) => typeof x === "number");
        const price = m.regularMarketPrice ?? closes[closes.length - 1];
        const prev = m.chartPreviousClose ?? m.previousClose ?? closes[0];
        const step = Math.max(1, Math.floor(closes.length / 60));
        return { sym, price, prev, change: price - prev, pct: prev ? ((price - prev) / prev) * 100 : 0, currency: m.currency || "USD",
          name: m.shortName || m.longName || "", exchange: m.fullExchangeName || m.exchangeName || "", state: m.marketState || "",
          time: m.regularMarketTime ? m.regularMarketTime * 1000 : 0, points: closes.filter((_, i) => i % step === 0).concat(closes.length ? [closes[closes.length - 1]] : []),
          dayHigh: m.regularMarketDayHigh, dayLow: m.regularMarketDayLow, volume: m.regularMarketVolume };
      } catch {
        return null;
      }
    });
  }
  const TV_EXCHANGE: Record<string, string> = { NMS: "NASDAQ", NGM: "NASDAQ", NCM: "NASDAQ", NAS: "NASDAQ", NYQ: "NYSE", NYS: "NYSE", PCX: "AMEX", ASE: "AMEX", BTS: "CBOE" };
  function tvSymbol(q: any): string {
    const s = String(q.symbol || "");
    if (q.quoteType === "CRYPTOCURRENCY") return s.endsWith("-USD") ? `BITSTAMP:${s.replace("-", "")}` : s.replace("-", "");
    if (q.quoteType === "INDEX") return s.replace(/^\^/, "");
    const ex = TV_EXCHANGE[q.exchange];
    return ex && !s.includes(".") ? `${ex}:${s}` : s;
  }
  async function symbolSearch(q: string) {
    return cached(`s:${q.toLowerCase()}`, 300000, async () => {
      try {
        const j: any = await getJson(`https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=8&newsCount=0&listsCount=0`);
        return (j?.quotes || [])
          .filter((x: any) => x.symbol && ["EQUITY", "ETF", "CRYPTOCURRENCY", "INDEX", "MUTUALFUND"].includes(x.quoteType))
          .map((x: any) => ({ y: x.symbol, tv: tvSymbol(x), name: x.shortname || x.longname || x.symbol, exchange: x.exchDisp || x.exchange || "", type: x.typeDisp || x.quoteType }));
      } catch {
        return [];
      }
    });
  }

  // ---- earnings calendar: Nasdaq's public calendar, one request per weekday, cached per day ----
  // A row is compact: s symbol, n name, c market cap, t "pre" | "post" | "", f fiscal quarter,
  // e consensus EPS, a actual EPS, p surprise percent. Missing numbers are null.
  const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const num = (v: any): number | null => {
    if (v == null) return null;
    const s = String(v).trim();
    if (!s || /^n\/?a$/i.test(s) || s === "--") return null;
    const neg = /^\(.*\)$/.test(s) || s.startsWith("-");
    const n = parseFloat(s.replace(/[$,()%\s-]/g, ""));
    return Number.isFinite(n) ? (neg ? -n : n) : null;
  };
  async function earningsDay(day: string, ttl: number) {
    return cached(`e:${day}`, ttl, async () => {
      try {
        const r = await fetch(`https://api.nasdaq.com/api/calendar/earnings?date=${day}`, {
          headers: { "user-agent": UA, accept: "application/json" },
          signal: AbortSignal.timeout(9000),
        });
        if (!r.ok) return null;
        const j: any = await r.json();
        const rows: any[] = Array.isArray(j?.data?.rows) ? j.data.rows : [];
        return rows
          .filter((x) => x && x.symbol)
          .map((x) => ({
            s: String(x.symbol).trim(), n: String(x.name || "").trim(), c: num(x.marketCap),
            t: x.time === "time-pre-market" ? "pre" : x.time === "time-after-hours" ? "post" : "",
            f: String(x.fiscalQuarterEnding || ""), e: num(x.epsForecast), a: num(x.eps), p: num(x.surprise),
          }))
          .sort((a, b) => (b.c || 0) - (a.c || 0));
      } catch {
        return null;
      }
    });
  }
  async function earningsMonth(month: string) {
    const [y, m] = month.split("-").map(Number);
    const now = new Date();
    const recent = ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 3));
    const days: string[] = [];
    for (let d = new Date(y, m - 1, 1); d.getMonth() === m - 1; d.setDate(d.getDate() + 1)) {
      if (d.getDay() !== 0 && d.getDay() !== 6) days.push(ymd(d));
    }
    const out: Record<string, any[] | null> = {};
    // A few at a time, so a cold month does not fire twenty requests at once.
    let i = 0;
    const worker = async () => {
      while (i < days.length) {
        const day = days[i++];
        // Older days are settled; recent and upcoming ones still get actuals, dates and times filled in.
        out[day] = await earningsDay(day, day < recent ? 12 * 3600000 : 20 * 60000);
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    return { month, today: ymd(now), days: out };
  }

  // ---- the protocol routes ----
  const json = (d: any, status = 200) => new Response(JSON.stringify(d), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  async function handle(req: Request, u: URL, distDir: string): Promise<Response> {
    if (u.pathname === "/app.js") {
      const js = await fs.readFile(path.join(distDir, "start.js"), "utf8").catch(() => "document.body.textContent='Start page bundle missing, run npm run build'");
      return new Response(js, { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" } });
    }
    if (u.pathname.startsWith("/api/")) {
      if (req.headers.get("x-relay-token") !== token) return json({ error: "forbidden" }, 403);
      const route = u.pathname.slice(5);
      if (route === "library") {
        if (req.method === "POST") {
          await applyPatch(await req.json().catch(() => ({})));
        } else if (!lib.imported) {
          await runImport().catch(() => {});
        }
        return json(view());
      }
      if (route === "add" && req.method === "POST") {
        try {
          await addBookmark(await req.json());
        } catch (e: any) {
          return json({ error: String(e?.message || e) }, 400);
        }
        return json(view());
      }
      if (route === "remove" && req.method === "POST") {
        const b = await req.json().catch(() => ({}));
        if (typeof b.id === "string") await removeBookmark(b.id);
        return json(view());
      }
      if (route === "import" && req.method === "POST") return json({ result: await runImport(), library: view() });
      if (route === "quotes") {
        const syms = (u.searchParams.get("s") || "").split(",").filter((s) => /^[A-Za-z0-9.^=-]{1,24}$/.test(s)).slice(0, 30);
        return json((await Promise.all(syms.map(quote))).filter(Boolean));
      }
      if (route === "earnings") {
        const month = u.searchParams.get("month") || "";
        if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(month)) return json({ error: "bad month" }, 400);
        return json(await earningsMonth(month));
      }
      if (route === "search") {
        const q = (u.searchParams.get("q") || "").trim().slice(0, 40);
        return json(q ? await symbolSearch(q) : []);
      }
      return json({ error: "not found" }, 404);
    }
    return new Response(pageHtml(token), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
  }
  return { handle, bookmarkState, addBookmark, removeBookmark };
}

function pageHtml(token: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>New tab</title>
<meta name="relay-token" content="${token}">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600&family=Geist+Mono:wght@400;500&display=swap">
<style>html,body{background:#F7F7F7;margin:0}@media (prefers-color-scheme: dark){html,body{background:#141414}}</style>
</head><body><div id="app"></div><script src="/app.js"></script></body></html>`;
}
