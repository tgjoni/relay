import { Task, View, esc } from "../types";
import { setOverlay, overlayOpen, onOverlayChange } from "../overlay";

type TabInfo = { id: string; url: string; title: string; loading: boolean; canBack: boolean; canFwd: boolean; shield: "on" | "off" | "none"; blocked: number; audible: boolean; favicon?: string };
const bySlot = new Map<string, BrowserTab>();
// Slots ("<taskId>:<tabId>") whose page is playing sound right now. Kept for every slot, not only the ones
// with a view, because pages of other projects and background tabs keep playing while hidden.
const audibleSlots = new Set<string>();
const audioListeners = new Set<() => void>();
export const onAudioChange = (cb: () => void) => audioListeners.add(cb);
export const isAudible = (slot: string) => audibleSlots.has(slot);
export const taskIsAudible = (taskId: string) => [...audibleSlots].some((k) => k.startsWith(`${taskId}:`));
// While an overlay hides the native views, main sends a picture of each page so the pane does not go blank.
relay.browser.onFrozen(({ slot, data }: { slot: string | null; data: string | null }) => {
  if (slot === null) for (const b of bySlot.values()) b.freeze(null);
  else bySlot.get(slot)?.freeze(data);
});
relay.browser.onTabs((info: { slot: string; activeId: string | null; tabs: TabInfo[] }) => {
  const now = info.tabs.some((t) => t.audible);
  if (now !== audibleSlots.has(info.slot)) {
    if (now) audibleSlots.add(info.slot);
    else audibleSlots.delete(info.slot);
    for (const cb of audioListeners) cb();
  }
  bySlot.get(info.slot)?.apply(info);
});
export type Pick = {
  selector: string; short: string; tag: string; text: string; html: string;
  rect: { x: number; y: number; width: number; height: number };
  styles: Record<string, string>; attrs: string[]; react: { components: string[]; source: string | null } | null;
  url: string; title: string; screenshot: string | null;
};
// The browser bar (back, reload, address, tools) can hide itself to a thin strip above the page, like the top bar.
// One setting for every browser pane. It pushes the page down when it shows, since the page is a native view
// that would draw over anything laid on top of it.
// Full height of the browser bar, matching .toolbar in styles.css.
const BAR_HEIGHT = 44;
let barAutoHide = localStorage.getItem("relay.browserBarAutoHide") !== "off";
export const browserBarAutoHide = () => barAutoHide;
export function toggleBrowserBarAutoHide(force?: boolean) {
  barAutoHide = force ?? !barAutoHide;
  localStorage.setItem("relay.browserBarAutoHide", barAutoHide ? "on" : "off");
  for (const b of bySlot.values()) (b.applyBar(), b.hideBarSoon());
}
// Focus page hides the bar like auto hide does, whatever that setting is, so the page gets the whole window.
let focusPageBar = false;
const barAutoHides = () => barAutoHide || focusPageBar;
export function setFocusPageBar(on: boolean) {
  if (focusPageBar === on) return;
  focusPageBar = on;
  for (const b of bySlot.values()) (b.applyBar(), b.hideBarSoon());
}
onOverlayChange(() => { if (!overlayOpen()) for (const b of bySlot.values()) b.hideBarSoon(); });
relay.tv.onStatus(({ slot, msg }: { slot: string; msg: string }) => bySlot.get(slot)?.tvStatus(msg));
export const onPick = (cb: (slot: string, pick: Pick | null) => void) => relay.browser.onPick(({ slot, pick }: any) => cb(slot, pick));
relay.browser.onPick(({ slot }: any) => bySlot.get(slot)?.setInspecting(false));

type TvItem = { id: string; name: string; ip: string; brand: string; model?: string; mac?: string; lastUsed?: number; paired: boolean; supported: boolean; online: boolean; saved: boolean };

export class BrowserTab implements View {
  readonly kind = "browser" as const;
  readonly el = document.createElement("div");
  readonly slot: string;
  private url: HTMLInputElement;
  private back: HTMLButtonElement;
  private fwd: HTMLButtonElement;
  private slotEl: HTMLElement;
  private info: TabInfo | null = null;
  private lastUrl = "";
  private ro: ResizeObserver;
  private onResize = () => this.pushBounds();
  private shown = false;
  inspecting = false;
  onTitle: () => void = () => {};
  onOpenTab: (url: string) => void = () => {};

  constructor(task: Task, tabId: string, private initialUrl: string) {
    this.slot = `${task.id}:${tabId}`;
    this.el.className = "browser-host";
    this.el.innerHTML = `
      <div class="toolbar">
        <div class="tb-nav">
          <button class="nav back" title="Back"><svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M10 3.5L5.5 8l4.5 4.5"/></svg></button>
          <button class="nav fwd" title="Forward"><svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3.5L10.5 8 6 12.5"/></svg></button>
          <button class="nav reload" title="Reload (cmd R)"><svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M13 8a5 5 0 1 1-1.6-3.7M13 2.5v2.8h-2.8"/></svg></button>
        </div>
        <div class="omni">
          <span class="site" aria-hidden="true"></span>
          <input class="url" spellcheck="false" placeholder="Search or type a URL" autocomplete="off">
          <button class="nav star" title="Bookmark this page" hidden><svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M8 2.2l1.75 3.6 3.95.55-2.87 2.77.7 3.93L8 11.2l-3.53 1.85.7-3.93L2.3 6.35l3.95-.55z"/></svg></button>
          <button class="nav shield" title="Ad blocker" hidden><svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M8 1.8l5 1.9v3.9c0 3.1-2.1 5.6-5 6.6-2.9-1-5-3.5-5-6.6V3.7z"/><path class="slash" d="M3 13L13 3"/></svg><span class="n"></span></button>
          <button class="nav keys" title="Fill a saved password"><svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="5.5" cy="8" r="3"/><path d="M8.5 8H14M12 8v2.5M14 8v2"/></svg></button>
        </div>
        <div class="suggest" hidden></div>
        <div class="bmpop" hidden>
          <div class="bm-h"></div>
          <label class="bm-f"><span>Name</span><input class="bm-name" spellcheck="false" autocomplete="off"></label>
          <label class="bm-f"><span>Folder</span><select class="bm-folder"></select></label>
          <label class="bm-f bm-nf" hidden><span>New folder</span><input class="bm-newfolder" placeholder="Folder name" spellcheck="false" autocomplete="off"></label>
          <label class="bm-pin"><input type="checkbox" class="bm-pinbox"><span>Pin to the start page</span></label>
          <div class="bm-acts"><button type="button" class="bm-remove">Remove</button><span class="grow"></span><button type="button" class="bm-done">Done</button></div>
        </div>
        <div class="keymenu" hidden></div>
        <div class="tvpop" hidden>
          <div class="tv-h"><span>Send to TV</span><button type="button" class="tv-scan" title="Search the network again"><svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M13 8a5 5 0 1 1-1.6-3.7M13 2.5v2.8h-2.8"/></svg></button></div>
          <div class="tv-list"></div>
          <div class="tv-err" hidden></div>
          <form class="tv-add"><input class="tv-ip" placeholder="Add a TV by IP address" spellcheck="false" autocomplete="off"><button type="submit">Add</button></form>
        </div>
        <div class="pvseg" hidden><button type="button" class="pv-prev on" title="Show the rendered output">Preview</button><button type="button" class="pv-edit" title="Edit the source file">Edit</button></div>
        <div class="tb-tools">
          <button class="nav tv" title="Send this page to a TV (option click: the last TV)"><svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="12" height="8" rx="1.5"/><path d="M6 13.5h4"/></svg></button>
          <button class="txt inspect" title="Pick an element to ask Claude about (cmd shift C)"><svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M3 3l10 4-4.5 1.5L7 13z"/></svg>Inspect</button>
          <button class="nav bar-pin" title="Hide this bar automatically"><svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3h10"/><path class="arrow" d="M8 13V6.5M5.2 9.3L8 6.5l2.8 2.8"/></svg></button>
          <button class="nav fpage" title="Show this page on its own (cmd shift F)"><svg class="ico fp-in" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5L9 7M2.5 13.5L7 9"/></svg><svg class="ico fp-out" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M13.5 6.5h-4v-4M2.5 9.5h4v4M9.5 6.5L14 2M6.5 9.5L2 14"/></svg></button>
          <button class="nav dev" title="Open devtools"><svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 4.5L2 8l3.5 3.5M10.5 4.5L14 8l-3.5 3.5M9 3L7 13"/></svg></button>
        </div>
      </div>
      <div class="slot"></div>`;
    this.url = this.el.querySelector(".url")!;
    this.back = this.el.querySelector(".back")!;
    this.fwd = this.el.querySelector(".fwd")!;
    this.slotEl = this.el.querySelector(".slot")!;
    this.back.onclick = () => relay.browser.action(this.slot, "back");
    this.fwd.onclick = () => relay.browser.action(this.slot, "forward");
    this.el.querySelector<HTMLButtonElement>(".reload")!.onclick = () => relay.browser.action(this.slot, "reload");
    // Preview tabs of a project file can flip to the editor for the same file.
    this.el.querySelector<HTMLButtonElement>(".pv-edit")!.onclick = () => {
      const f = this.previewFile();
      if (f) document.dispatchEvent(new CustomEvent("relay:swapview", { detail: { el: this.el, to: "edit", file: f } }));
    };
    this.el.querySelector<HTMLButtonElement>(".dev")!.onclick = () => relay.browser.action(this.slot, "devtools");
    this.el.querySelector<HTMLButtonElement>(".inspect")!.onclick = () => this.setInspecting(!this.inspecting);
    this.el.querySelector<HTMLButtonElement>(".tv")!.onclick = (e) => {
      if (e.altKey) return void this.sendToTv(null);
      this.tvOpen ? this.closeTv() : this.openTv();
    };
    const tvpop = this.el.querySelector<HTMLElement>(".tvpop")!;
    tvpop.querySelector<HTMLButtonElement>(".tv-scan")!.onclick = () => this.scanTvs();
    tvpop.querySelector<HTMLFormElement>(".tv-add")!.onsubmit = async (e) => {
      e.preventDefault();
      const input = tvpop.querySelector<HTMLInputElement>(".tv-ip")!;
      const r = await relay.tv.add(input.value);
      if (r.error) return this.tvError(r.error);
      input.value = "";
      this.tvError("");
      this.tvs = [r, ...this.tvs.filter((t) => t.id !== r.id && t.ip !== r.ip)];
      this.renderTvs();
    };
    tvpop.addEventListener("keydown", (e) => {
      if (e.key === "Escape") (e.preventDefault(), this.closeTv());
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const rows = [...tvpop.querySelectorAll<HTMLButtonElement>(".tv-row:not(:disabled)")];
        const i = rows.indexOf(document.activeElement as HTMLButtonElement);
        rows[(i + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length]?.focus();
      }
    });

    this.el.querySelector<HTMLButtonElement>(".keys")!.onclick = () => this.toggleKeys();
    this.el.querySelector<HTMLButtonElement>(".shield")!.onclick = () => {
      const was = this.info?.shield;
      relay.browser.action(this.slot, "shield");
      this.flash(was === "on" ? `Ad blocker off for ${this.site()}` : `Ad blocker on for ${this.site()}`);
    };
    this.el.querySelector<HTMLButtonElement>(".star")!.onclick = () => (this.bmOpen ? this.closeBookmark(true) : this.openBookmark());
    const pop = this.el.querySelector<HTMLElement>(".bmpop")!;
    pop.querySelector<HTMLSelectElement>(".bm-folder")!.onchange = (e) => {
      const nf = (e.target as HTMLSelectElement).value === "__new";
      pop.querySelector<HTMLElement>(".bm-nf")!.hidden = !nf;
      if (nf) pop.querySelector<HTMLInputElement>(".bm-newfolder")!.focus();
    };
    pop.querySelector<HTMLButtonElement>(".bm-done")!.onclick = () => this.closeBookmark(true);
    pop.querySelector<HTMLButtonElement>(".bm-remove")!.onclick = async () => {
      this.closeBookmark(false);
      this.setStar(await relay.bookmarks.remove(this.slot));
      this.flash("Bookmark removed");
    };
    pop.addEventListener("keydown", (e) => {
      if (e.key === "Enter") (e.preventDefault(), this.closeBookmark(true));
      if (e.key === "Escape") (e.preventDefault(), this.closeBookmark(true));
    });
    this.url.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        if (!this.sugOpen) return;
        e.preventDefault();
        this.moveSel(e.key === "ArrowDown" ? 1 : -1);
        return;
      }
      if (e.key === "Enter") {
        const pick = this.sugSel >= 0 ? this.sugItems[this.sugSel] : null;
        this.go(pick ? pick.go : this.url.value);
      }
      if (e.key === "Escape") {
        if (this.sugOpen) (this.closeSuggest(), (this.url.value = this.typed));
        else this.url.blur();
      }
    });
    this.url.addEventListener("input", () => {
      this.typed = this.url.value;
      this.querySuggest(this.typed);
    });
    this.url.addEventListener("focus", () => (this.url.select(), this.showBar()));
    this.url.addEventListener("blur", () => setTimeout(() => (this.closeSuggest(), this.hideBarSoon()), 120));
    const bar = this.el.querySelector<HTMLElement>(".toolbar")!;
    bar.addEventListener("mouseenter", () => this.showBar());
    bar.addEventListener("mouseleave", () => this.hideBarSoon());
    this.el.querySelector<HTMLButtonElement>(".bar-pin")!.onclick = () => toggleBrowserBarAutoHide();
    this.el.querySelector<HTMLButtonElement>(".fpage")!.onclick = () =>
      document.dispatchEvent(new CustomEvent("relay:focus-page", { detail: { tabId: this.slot.slice(this.slot.indexOf(":") + 1) } }));
    this.applyBar();
    this.ro = new ResizeObserver(() => this.pushBounds());
    window.addEventListener("resize", this.onResize);
    this.ro.observe(this.slotEl);
    bySlot.set(this.slot, this);
  }
  private bounds() {
    const r = this.slotEl.getBoundingClientRect();
    // Whole pixels only: fractional bounds make the page one pixel wider than its view and cause stray scrollbars.
    const x = Math.round(r.left), y = Math.round(r.top);
    return { x, y, width: Math.round(r.right) - x, height: Math.round(r.bottom) - y };
  }
  private lastBounds = "";
  private posTimer: number | null = null;
  pushBounds(force = false) {
    if (!this.shown || !this.el.isConnected) return;
    const b = this.bounds();
    const key = `${b.x},${b.y},${b.width},${b.height},${window.devicePixelRatio}`;
    if (!force && key === this.lastBounds) return;
    this.lastBounds = key;
    relay.browser.setBounds(this.slot, b);
  }
  // ResizeObserver only reports size changes. The slot can also move without resizing (a neighbouring
  // pane or sidebar changes width, the shell zoom changes), which left the native view stranded at its
  // old position. Poll the position cheaply while shown and resend only when it actually changed.
  private startPositionWatch() {
    if (this.posTimer !== null) return;
    this.posTimer = window.setInterval(() => this.pushBounds(), 250);
  }
  private stopPositionWatch() {
    if (this.posTimer !== null) window.clearInterval(this.posTimer);
    this.posTimer = null;
  }
  onShow() {
    this.shown = true;
    requestAnimationFrame(async () => {
      if (!this.shown) return;
      const b = this.bounds();
      this.lastBounds = `${b.x},${b.y},${b.width},${b.height},${window.devicePixelRatio}`;
      const info = await relay.browser.mount(this.slot, b, this.initialUrl);
      this.apply(info);
      this.startPositionWatch();
      this.revealIfPointed();
    });
  }
  onHide() {
    this.closeBookmark(true);
    this.closeTv();
    this.closeKeys();
    this.closeSuggest();
    this.onHideInspect();
    this.shown = false;
    this.stopPositionWatch();
    this.stopBarWatch();
    relay.browser.unmount(this.slot);
  }
  apply(info: { activeId: string | null; tabs: TabInfo[] }) {
    // one Chromium tab per Relay tab; extra windows opened by the page become new Relay tabs
    const [first, ...rest] = info.tabs;
    for (const extra of rest) {
      this.onOpenTab(extra.url);
      relay.browser.closeTab(this.slot, extra.id);
    }
    this.info = first || null;
    const shown = (this.info?.url || "").replace(/^relay:\/\/start\/?$/, "");
    if (document.activeElement !== this.url || this.url.value === this.lastUrl) this.url.value = shown;
    this.lastUrl = shown;
    this.applySite();
    const pf = this.previewFile();
    // Images and videos have no source worth editing.
    this.el.querySelector<HTMLElement>(".pvseg")!.hidden = !pf || /\.(png|jpe?g|gif|webp|pdf|mp4|m4v|mov|webm)$/i.test(pf);
    if ((this.info?.url || "") !== this.starUrl) {
      this.starUrl = this.info?.url || "";
      if (this.bmOpen) this.closeBookmark(true);
      this.refreshStar();
    }
    this.applyShield();
    this.applyBar();
    this.back.disabled = !this.info?.canBack;
    this.fwd.disabled = !this.info?.canFwd;
    this.onTitle();
  }
  // The small mark at the left of the address: a lock on https, a warning on plain http, nothing on Relay pages.
  private applySite() {
    const el = this.el.querySelector<HTMLElement>(".site")!;
    const u = this.info?.url || "";
    const kind = /^https:/.test(u) ? "lock" : /^http:/.test(u) ? "warn" : /^(file|relay):/.test(u) ? "local" : "";
    el.dataset.kind = kind;
    el.title = kind === "lock" ? "Connection is secure" : kind === "warn" ? "Not secure: this page uses plain HTTP" : "";
    el.innerHTML = kind === "lock"
      ? `<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><rect x="3.5" y="7" width="9" height="6.5" rx="1.5"/><path d="M5.5 7V5.5a2.5 2.5 0 0 1 5 0V7"/></svg>`
      : kind === "warn"
        ? `<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M8 2.5l6 11H2z"/><path d="M8 6.5v3M8 11.5v.5"/></svg>`
        : kind === "local"
          ? `<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M3 3.5h10v9H3zM3 6.5h10"/></svg>`
          : `<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5L14 14"/></svg>`;
  }
  freeze(data: string | null) {
    this.slotEl.style.backgroundImage = data ? `url("${data}")` : "";
  }
  private site() {
    try { return new URL(this.info?.url || "").hostname.replace(/^www\./, ""); } catch { return "this site"; }
  }
  // The shield shows how many ads and trackers were blocked on this page. Clicking it turns blocking
  // off for the whole site and reloads, and clicking again turns it back on. Local and Relay pages have none.
  private applyShield() {
    const b = this.el.querySelector<HTMLButtonElement>(".shield")!;
    const st = this.info?.shield || "none";
    b.hidden = st === "none";
    b.classList.toggle("off", st === "off");
    const n = this.info?.blocked || 0;
    b.querySelector<HTMLElement>(".n")!.textContent = st === "on" && n ? (n > 99 ? "99+" : String(n)) : "";
    b.title = st === "on"
      ? `${n} ${n === 1 ? "ad or tracker" : "ads and trackers"} blocked on this page. Click to turn the ad blocker off for ${this.site()}.`
      : `Ad blocker is off for ${this.site()}. Click to turn it back on.`;
  }
  // ---- URL bar suggestions: what you typed, matching history, then search completions ----
  private sugOpen = false;
  private sugSel = -1;
  private sugItems: { go: string; label: string; sub: string; kind: "url" | "search" | "history" }[] = [];
  private typed = "";
  private sugSeq = 0;
  private go(target: string) {
    this.closeSuggest();
    relay.browser.navigate(this.slot, target);
    this.url.blur();
    // Hand the keyboard to the page, the way a browser does after you press Enter in the address bar.
    relay.browser.focus(this.slot);
  }
  private async querySuggest(q: string) {
    const seq = ++this.sugSeq;
    const text = q.trim();
    if (!text) return this.closeSuggest();
    const isUrl = /^[a-z]+:\/\//i.test(text) || /^(localhost|[\w.-]+\.[a-z]{2,})(:\d+)?(\/|$)/i.test(text);
    const first = { go: text, label: text, sub: isUrl ? "" : "search", kind: isUrl ? "url" : "search" } as const;
    this.renderSuggest([first]);
    const r: { history: { url: string; title: string }[]; search: string[] } = await relay.browser.suggest(text).catch(() => ({ history: [], search: [] }));
    if (seq !== this.sugSeq || document.activeElement !== this.url) return;
    const items: typeof this.sugItems = [first];
    for (const h of r.history) items.push({ go: h.url, label: h.title || h.url.replace(/^https?:\/\/(www\.)?/, ""), sub: h.url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, ""), kind: "history" });
    for (const t of r.search) if (t.toLowerCase() !== text.toLowerCase()) items.push({ go: t, label: t, sub: "search", kind: "search" });
    this.renderSuggest(items.slice(0, 9));
  }
  private renderSuggest(items: typeof this.sugItems) {
    const ICON = {
      url: `<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="8" cy="8" r="6"/><path d="M2 8h12M8 2c2 2 2 10 0 12M8 2c-2 2-2 10 0 12"/></svg>`,
      search: `<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5L14 14"/></svg>`,
      history: `<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="8" cy="8" r="6"/><path d="M8 4.5V8l2.5 1.5"/></svg>`,
    };
    const box = this.el.querySelector<HTMLElement>(".suggest")!;
    this.sugItems = items;
    this.sugSel = -1;
    box.innerHTML = items.map((it, i) => `<button data-i="${i}">${ICON[it.kind]}<span class="st">${esc(it.label)}</span>${it.sub ? `<span class="su">${esc(it.sub)}</span>` : ""}</button>`).join("");
    box.querySelectorAll<HTMLButtonElement>("button").forEach((b) => {
      b.onmousedown = (e) => e.preventDefault();
      b.onclick = () => this.go(items[Number(b.dataset.i)].go);
    });
    if (!this.sugOpen) {
      this.sugOpen = true;
      box.hidden = false;
      setOverlay(true);
    }
  }
  private moveSel(d: number) {
    const n = this.sugItems.length;
    if (!n) return;
    this.sugSel = (this.sugSel + d + n + 1) % (n + 1) - 1;
    this.el.querySelectorAll<HTMLElement>(".suggest button").forEach((b, i) => b.classList.toggle("sel", i === this.sugSel));
    this.url.value = this.sugSel < 0 ? this.typed : this.sugItems[this.sugSel].go;
  }
  closeSuggest() {
    if (!this.sugOpen) return;
    this.sugOpen = false;
    this.sugSel = -1;
    this.el.querySelector<HTMLElement>(".suggest")!.hidden = true;
    setOverlay(false);
  }
  // ---- bookmarks: the star saves the page to the start page's library; the popover edits name, folder and pin ----
  private starUrl = "";
  private bmOpen = false;
  private bmClose: ((e: MouseEvent) => void) | null = null;
  private async refreshStar() {
    const url = this.starUrl;
    const st = url ? await relay.bookmarks.state(this.slot) : null;
    if (url === this.starUrl) this.setStar(st);
  }
  private setStar(st: { bookmarkable: boolean; saved: boolean } | null) {
    const star = this.el.querySelector<HTMLButtonElement>(".star")!;
    star.hidden = !st?.bookmarkable;
    star.classList.toggle("on", !!st?.saved);
    star.title = st?.saved ? "Edit bookmark" : "Bookmark this page";
  }
  // Clicking the star on an unsaved page saves it straight away, then offers to adjust it.
  private async openBookmark() {
    let st = await relay.bookmarks.state(this.slot);
    if (!st?.bookmarkable) return;
    const added = !st.saved;
    if (added) st = await relay.bookmarks.save(this.slot, {});
    if (!st) return;
    this.setStar(st);
    const pop = this.el.querySelector<HTMLElement>(".bmpop")!;
    pop.querySelector(".bm-h")!.textContent = added ? "Bookmark added" : "Edit bookmark";
    const name = pop.querySelector<HTMLInputElement>(".bm-name")!;
    name.value = st.title;
    pop.querySelector<HTMLSelectElement>(".bm-folder")!.innerHTML =
      st.folders.map((f: { id: string; name: string }) => `<option value="${esc(f.id)}"${f.id === st.folderId ? " selected" : ""}>${esc(f.name)}</option>`).join("") +
      `<option value="__new">New folder...</option>`;
    pop.querySelector<HTMLElement>(".bm-nf")!.hidden = true;
    pop.querySelector<HTMLInputElement>(".bm-newfolder")!.value = "";
    pop.querySelector<HTMLInputElement>(".bm-pinbox")!.checked = !!st.pinned;
    const star = this.el.querySelector<HTMLElement>(".star")!;
    pop.style.left = `${Math.max(8, star.offsetLeft + star.offsetWidth - 300)}px`;
    pop.hidden = false;
    this.bmOpen = true;
    setOverlay(true);
    name.focus();
    name.select();
    this.bmClose = (e: MouseEvent) => {
      if (!pop.contains(e.target as Node) && !(e.target as Element).closest?.(".star")) this.closeBookmark(true);
    };
    setTimeout(() => this.bmClose && document.addEventListener("mousedown", this.bmClose), 0);
  }
  // Closing keeps what was typed, the way a browser's bookmark bubble does.
  private async closeBookmark(commit: boolean) {
    if (!this.bmOpen) return;
    this.bmOpen = false;
    if (this.bmClose) document.removeEventListener("mousedown", this.bmClose);
    this.bmClose = null;
    const pop = this.el.querySelector<HTMLElement>(".bmpop")!;
    pop.hidden = true;
    setOverlay(false);
    if (!commit) return;
    const folder = pop.querySelector<HTMLSelectElement>(".bm-folder")!.value;
    const folderName = folder === "__new" ? pop.querySelector<HTMLInputElement>(".bm-newfolder")!.value.trim() : "";
    const st = await relay.bookmarks.save(this.slot, {
      title: pop.querySelector<HTMLInputElement>(".bm-name")!.value.trim(),
      folderId: folder === "__new" ? undefined : folder,
      folderName: folderName || undefined,
      pin: pop.querySelector<HTMLInputElement>(".bm-pinbox")!.checked,
    });
    this.setStar(st);
  }
  private keysOpen = false;
  async toggleKeys() {
    const menu = this.el.querySelector<HTMLElement>(".keymenu")!;
    if (this.keysOpen) return this.closeKeys();
    const list: { id: string; username: string; origin: string }[] = await relay.logins.for(this.slot);
    const total: number = await relay.logins.count();
    menu.innerHTML = list.length
      ? list.map((l) => `<button data-id="${l.id}"><b>${esc(l.username || "(no username)")}</b><small>${esc(l.origin.replace(/^https?:\/\//, ""))}</small></button>`).join("")
      : `<div class="keymenu-empty">${total ? "No saved password for this site." : "No passwords yet."}<br><span>Use ⌘K, Import passwords, to bring them in from Firefox or Chrome.</span></div>`;
    menu.querySelectorAll<HTMLButtonElement>("button[data-id]").forEach((b) => {
      b.onclick = async () => {
        this.closeKeys();
        const r = await relay.logins.fill(this.slot, b.dataset.id);
        if (r.refused) this.flash("That login belongs to a different site");
        else if (!r.password && !r.user) this.flash("No login form on this page");
      };
    });
    menu.hidden = false;
    this.keysOpen = true;
    setOverlay(true);
    const close = (e: MouseEvent) => {
      if (!menu.contains(e.target as HTMLElement) && !(e.target as HTMLElement).closest(".keys")) this.closeKeys();
    };
    setTimeout(() => document.addEventListener("mousedown", close, { once: true }), 0);
  }
  closeKeys() {
    if (!this.keysOpen) return;
    this.el.querySelector<HTMLElement>(".keymenu")!.hidden = true;
    this.keysOpen = false;
    setOverlay(false);
  }
  // ---- TV: a picker of the TVs on the network; picking one sends this page to it ----
  private tvOpen = false;
  private tvSending: string | null = null;
  private tvScanning = false;
  private tvs: TvItem[] = [];
  private tvClose: ((e: MouseEvent) => void) | null = null;
  async openTv() {
    if (this.tvOpen) return;
    const pop = this.el.querySelector<HTMLElement>(".tvpop")!;
    const btn = this.el.querySelector<HTMLElement>(".tv")!;
    pop.style.left = `${Math.max(8, btn.offsetLeft + btn.offsetWidth - 300)}px`;
    this.tvError("");
    pop.hidden = false;
    this.tvOpen = true;
    setOverlay(true);
    this.tvClose = (e: MouseEvent) => {
      if (!pop.contains(e.target as Node) && !(e.target as Element).closest?.(".tv")) this.closeTv();
    };
    setTimeout(() => this.tvClose && document.addEventListener("mousedown", this.tvClose), 0);
    // Saved TVs show at once; the network scan fills in the rest a moment later.
    this.tvs = await relay.tv.list(false);
    this.renderTvs();
    this.el.querySelector<HTMLButtonElement>(".tv-row:not(:disabled)")?.focus();
    this.scanTvs();
  }
  closeTv() {
    if (!this.tvOpen) return;
    this.tvOpen = false;
    if (this.tvClose) document.removeEventListener("mousedown", this.tvClose);
    this.tvClose = null;
    this.el.querySelector<HTMLElement>(".tvpop")!.hidden = true;
    setOverlay(false);
  }
  private async scanTvs() {
    if (this.tvScanning) return;
    this.tvScanning = true;
    this.renderTvs();
    try {
      this.tvs = await relay.tv.list(true);
    } finally {
      this.tvScanning = false;
    }
    if (!this.tvOpen) return;
    const had = document.activeElement?.closest?.(".tvpop");
    this.renderTvs();
    if (!had || document.activeElement === document.body) this.el.querySelector<HTMLButtonElement>(".tv-row:not(:disabled)")?.focus();
  }
  private tvError(msg: string) {
    const el = this.el.querySelector<HTMLElement>(".tv-err")!;
    el.textContent = msg;
    el.hidden = !msg;
  }
  private renderTvs() {
    const pop = this.el.querySelector<HTMLElement>(".tvpop")!;
    pop.querySelector(".tv-scan")!.classList.toggle("spin", this.tvScanning);
    const list = pop.querySelector<HTMLElement>(".tv-list")!;
    const ok = this.tvs.filter((t) => t.supported);
    const other = this.tvs.filter((t) => !t.supported);
    const BRAND: Record<string, string> = { samsung: "Samsung", sony: "Sony", roku: "Roku", android: "Android TV", other: "This TV" };
    const sub = (t: TvItem) => {
      if (!t.supported) return `${BRAND[t.brand] || "This TV"} is not supported yet`;
      if (this.tvScanning && !t.online) return "Looking for it...";
      if (!t.online) return t.mac ? "Off or away, Relay will try to turn it on" : "Not found on this network right now";
      return t.paired ? "Ready" : "Asks to pair the first time";
    };
    const row = (t: TvItem, first: boolean) => `
      <div class="tv-item">
        <button type="button" class="tv-row${t.online ? " on" : ""}${this.tvSending === t.id ? " busy" : ""}" data-id="${esc(t.id)}"${t.supported && !this.tvSending ? "" : " disabled"}>
          <svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="1.8" y="3" width="12.4" height="8.2" rx="1.4"/><path d="M5.5 13.5h5"/></svg>
          <span class="tv-txt"><span class="tv-name">${esc(t.name)}${first && t.lastUsed ? `<em>Last used</em>` : ""}</span><span class="tv-sub">${esc(this.tvSending === t.id ? "Connecting" : sub(t))}</span></span>
          <span class="tv-dot" title="${t.online ? "On this network" : "Not seen right now"}"></span>
        </button>
        ${t.saved ? `<button type="button" class="tv-forget" data-id="${esc(t.id)}" title="Forget this TV"><svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/></svg></button>` : ""}
      </div>`;
    list.innerHTML = ok.map((t, i) => row(t, i === 0)).join("") +
      (!ok.length ? `<div class="tv-empty">${this.tvScanning ? "Looking for TVs on your network..." : other.length ? "No LG webOS TV found. Relay can send to LG TVs for now." : "No TVs found. Check the TV is on and on the same Wi-Fi as this Mac."}</div>` : "") +
      (other.length ? `<div class="tv-sep">Other TVs on the network</div>` + other.map((t) => row(t, false)).join("") : "");
    list.querySelectorAll<HTMLButtonElement>(".tv-row").forEach((b) => (b.onclick = () => this.sendToTv(b.dataset.id!)));
    list.querySelectorAll<HTMLButtonElement>(".tv-forget").forEach((b) => (b.onclick = async () => {
      await relay.tv.forget(b.dataset.id!);
      this.tvs = this.tvs.filter((t) => t.id !== b.dataset.id || t.online).map((t) => (t.id === b.dataset.id ? { ...t, saved: false, paired: false, mac: undefined, lastUsed: undefined } : t));
      this.renderTvs();
    }));
  }
  tvStatus(msg: string) {
    const sub = this.tvOpen && this.el.querySelector<HTMLElement>(".tv-row.busy .tv-sub");
    if (sub) sub.textContent = msg;
    else this.flash(msg, 60000);
  }
  async sendToTv(tvId: string | null) {
    if (this.tvSending) return;
    this.tvSending = tvId || "last";
    this.tvError("");
    if (this.tvOpen) this.renderTvs();
    else this.flash("Sending to the TV", 60000);
    let r: any;
    try {
      r = await relay.tv.send(this.slot, tvId);
    } finally {
      this.tvSending = null;
      this.el.querySelectorAll(":scope > .flash").forEach((f) => f.remove());
    }
    if (r.ok) {
      this.closeTv();
      if (r.note) this.flash(`Playing on ${r.tv}. ${r.note}`, 6000);
      else this.flash(`Playing on ${r.tv} in ${r.app}`);
      return;
    }
    if (r.needsPick && !this.tvOpen) return void this.openTv();
    if (this.tvOpen) (this.tvError(r.error), this.renderTvs());
    else this.flash(r.error);
  }
  flash(msg: string, ms = 2200) {
    // One message at a time, so quick status updates replace each other instead of stacking.
    this.el.querySelectorAll(":scope > .flash").forEach((f) => f.remove());
    const el = document.createElement("div");
    el.className = "flash";
    el.textContent = msg;
    this.el.appendChild(el);
    setTimeout(() => el.remove(), ms);
  }
  // The file behind a relay://preview tab, if this tab is one.
  previewFile(): string | null {
    const u = this.info?.url || this.initialUrl || "";
    if (!u.startsWith("relay://preview/")) return null;
    try {
      return new URL(u).searchParams.get("f");
    } catch {
      return null;
    }
  }
  setInspecting(on: boolean) {
    this.inspecting = on;
    this.applyBar();
    this.el.querySelector(".inspect")!.classList.toggle("on", on);
    relay.browser.inspect(this.slot, on);
  }
  onHideInspect() {
    if (this.inspecting) this.setInspecting(false);
  }
  focusUrl() {
    this.showBar();
    this.url.focus();
  }
  // ---- auto-hiding bar ----
  private barPeek = false;
  private barTimer: any = 0;
  // Pages with nothing loaded yet need the address field, so the bar stays there.
  private barPinned() {
    const u = this.info?.url || this.initialUrl || "";
    return !u || /^relay:\/\/start\/?$/.test(u) || u === "about:blank" || this.inspecting;
  }
  applyBar() {
    const collapsed = barAutoHides() && !this.barPeek && !this.barPinned();
    this.el.classList.toggle("bar-hidden", collapsed);
    const pin = this.el.querySelector<HTMLElement>(".bar-pin")!;
    pin.classList.toggle("on", barAutoHide);
    pin.title = barAutoHide ? "Keep this bar shown" : "Hide this bar automatically";
  }
  showBar() {
    if (!this.barPeek) {
      this.barPeek = true;
      this.applyBar();
    }
    this.watchBar();
  }
  // Once shown, the bar stays while the pointer is in it or above it in this pane's columns, or anywhere
  // in the top bar (on the way to the project switcher). The page view hides the pointer from the DOM, so
  // the real cursor is polled while the bar is open, and it hides only after a few misses in a row.
  hideBarSoon() {
    if (this.barPeek) this.watchBar();
  }
  private watchBar() {
    if (this.barTimer || !barAutoHides()) return;
    let misses = 0;
    this.barTimer = setInterval(async () => {
      if (!this.barPeek || !barAutoHides() || !this.shown) return this.stopBarWatch();
      if (await this.barHeld()) return void (misses = 0);
      if (++misses < 3 || !this.barPeek) return;
      this.stopBarWatch();
      this.barPeek = false;
      this.applyBar();
    }, 100);
  }
  private stopBarWatch() {
    clearInterval(this.barTimer);
    this.barTimer = 0;
  }
  private async barHeld() {
    if (document.activeElement === this.url || overlayOpen()) return true;
    const p = await relay.sys.cursor();
    if (!p) return false;
    const bar = this.el.querySelector<HTMLElement>(".toolbar")!.getBoundingClientRect();
    // Measured from the bar's top so a collapsed bar counts its full height.
    if (p.y > bar.top + BAR_HEIGHT) return false;
    const top = document.querySelector<HTMLElement>(".top")!.getBoundingClientRect();
    return p.y <= top.bottom || (p.x >= bar.left && p.x <= bar.right);
  }
  // A pane that appears under the pointer (switching projects from the top bar) opens its bar straight away.
  private async revealIfPointed() {
    if (!barAutoHides() || this.barPeek || this.barPinned()) return;
    if (await this.barHeld()) this.showBar();
  }
  focus() {
    this.url.focus();
  }
  // The site's own icon as a data URL, or "" to fall back to the generic browser icon.
  icon() {
    return /^data:image\//.test(this.info?.favicon || "") ? this.info!.favicon! : "";
  }
  // The page's current address, or "" until it has one.
  address() {
    return this.info?.url || "";
  }
  title() {
    const u = this.info?.url || this.initialUrl;
    if (u.startsWith("relay://stats")) return "Machine stats";
    if (!u || u.startsWith("relay://start")) return "New tab";
    return this.info?.title || u.replace(/^https?:\/\//, "").replace(/\/$/, "");
  }
  dispose() {
    window.removeEventListener("resize", this.onResize);
    this.stopBarWatch();
    this.ro.disconnect();
    bySlot.delete(this.slot);
    relay.browser.destroy(this.slot);
  }
}
