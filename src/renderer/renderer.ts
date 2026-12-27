import { cycleTheme, themeMode } from "./theme";
import { Task, Kind, Node as PaneNode, Leaf, Tab, View, KIND_LABEL, ICONS, STATS_ICON, TIME_ICON, PREVIEW_ICON, FEATURES, previewable, previewUrl, looksLikePath, $, esc, uid } from "./types";
import { tab as mkTab, leaf as mkLeaf, leaves, findLeaf, leafOfTab, splitLeaf, removeLeaf, moveTab, defaultLayout, tuckSide, parentOf } from "./layout";
import { EditorTab } from "./views/editor";
import { FilesTab } from "./views/files";
import { TerminalTab } from "./views/terminal";
import { BrowserTab, onPick, onAudioChange, isAudible, taskIsAudible, browserBarAutoHide, toggleBrowserBarAutoHide, setFocusPageBar } from "./views/browser";
import { setOverlay, overlayOpen, onOverlayChange } from "./overlay";
import { AgentTab, onAgentChange, agentStatus, convStatus, dropSession, planUsage, projectUsage, totalCost } from "./views/agent";
import { needs, onSwarmChange, Need } from "./views/crew";
const KEYS_ICON = `<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><rect x="1.5" y="4" width="13" height="8.5" rx="1.8"/><path d="M4 6.6h.01M6.4 6.6h.01M8.8 6.6h.01M11.2 6.6h.01M4 9.4h.01M11.2 9.4h.01M6 9.9h3.6"/></svg>`;
const PROJECT_ICON = `<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2 4.5V12a1 1 0 001 1h10a1 1 0 001-1V6a1 1 0 00-1-1H8L6.5 3.5H3a1 1 0 00-1 1z"/></svg>`;
// Speaker shown on a tab and on a project while one of its pages plays sound.
const SOUND_ICON = `<svg class="ico snd" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"><path d="M2.5 6h2.3L8 3.3v9.4L4.8 10H2.5z"/><path d="M10.5 5.5a3.5 3.5 0 0 1 0 5"/><path d="M12.4 3.6a6 6 0 0 1 0 8.8"/></svg>`;

let tasks: Task[] = [];
let activeId: string | null = null;
let layout: PaneNode | null = null;
const views = new Map<string, View>();
let focusedLeaf: string | null = null;
const current = () => tasks.find((t) => t.id === activeId) || null;

// ---------- persistence ----------
function loadLayout(task: Task): PaneNode {
  try {
    const raw = localStorage.getItem(`relay.layout.${task.id}`);
    if (raw) {
      const n: PaneNode = JSON.parse(raw);
      for (const l of leaves(n)) {
        l.tabs = l.tabs.filter((t) => (!(t.url || "").startsWith("relay://stats") || FEATURES.stats));
        if (!l.tabs.some((t) => t.id === l.active)) l.active = l.tabs[0]?.id || null;
      }
      let root: PaneNode | null = n;
      for (const l of leaves(n)) if (!l.tabs.length && root && leaves(root).length > 1) root = removeLeaf(root, l.id);
      return root || defaultLayout(task.url);
    }
  } catch {}
  return defaultLayout(task.url);
}
function saveLayout() {
  if (!layout || !activeId) return;
  try {
    localStorage.setItem(`relay.layout.${activeId}`, JSON.stringify(layout));
  } catch {}
}

// ---------- views ----------
function viewFor(t: Tab): View {
  let v = views.get(t.id);
  if (v) return v;
  const task = current()!;
  if (t.kind === "editor") v = new EditorTab(task, t.file!);
  else if (t.kind === "files") v = new FilesTab(task);
  else if (t.kind === "terminal") v = new TerminalTab(task, t.id);
  else if (t.kind === "browser") {
    const b = new BrowserTab(task, t.id, t.url || "relay://start");
    b.onOpenTab = (url) => {
      const l = leafOfTab(layout!, t.id) || leaves(layout!)[0];
      addTab(l.id, mkTab("browser", { url }), false);
    };
    v = b;
  } else {
    // Two tabs must never share a conversation, or their prompts queue behind each other. If another live
    // Claude tab already owns this one, this tab becomes a fresh session.
    const owned = new Set([...views.entries()].filter(([id, x]) => id !== t.id && x.kind === "agent").map(([, x]) => (x as AgentTab).conv));
    if (owned.has(t.conv || task.id)) {
      t.conv = uid();
      saveLayout();
    }
    const a = new AgentTab(task, t.conv);
    a.browserSlot = () => {
      let b = [...views.values()].find((x) => x.kind === "browser" && x.el.isConnected) as BrowserTab | undefined;
      // A browser folded into a side strip is still the page Claude should see.
      if (!b && layout) for (const l of leaves(layout)) {
        const v = l.tucked && l.active ? views.get(l.active) : undefined;
        if (v?.kind === "browser") (b = v as BrowserTab);
      }
      return b?.slot;
    };
    v = a;
  }
  (v as any).onTitle = () => renderTabs(leafOfTab(layout!, t.id));
  views.set(t.id, v);
  return v;
}
function disposeView(tabId: string) {
  const v = views.get(tabId);
  if (v) {
    v.onHide?.();
    v.el.remove();
    v.dispose();
    views.delete(tabId);
  }
}

// ---------- rendering ----------
const panesEl = $("panes");
function render() {
  for (const v of views.values()) {
    if (v.el.isConnected) {
      v.onHide?.();
      v.el.remove();
    }
  }
  panesEl.innerHTML = "";
  if (!layout) return applyFocusPage();
  if (layout.t === "leaf") layout.tucked = false;
  if (focusPage && !findLeaf(layout, focusPage)) focusPage = null;
  applyFocusPage();
  if (focusPage) {
    // Focus page: only this pane, with everything else in one strip on the right.
    const l = findLeaf(layout, focusPage)!;
    const wrap = document.createElement("div");
    wrap.className = "split row";
    const p = paneEl(l);
    p.style.flex = "1 1 0";
    wrap.appendChild(p);
    const others = leaves(layout).filter((x) => x.id !== l.id);
    if (others.length) wrap.appendChild(sideStrip(others, "right", "focus"));
    panesEl.appendChild(wrap);
    focusedLeaf = l.id;
    markFocus();
    return;
  }
  panesEl.appendChild(build(layout));
  const ls = leaves(layout);
  if (!focusedLeaf || !ls.some((l) => l.id === focusedLeaf)) focusedLeaf = ls[0]?.id || null;
  markFocus();
  saveLayout();
}
function build(n: PaneNode): HTMLElement {
  if (n.t === "leaf") return paneEl(n);
  const el = document.createElement("div");
  el.className = `split ${n.dir}`;
  const ta = n.dir === "row" && n.a.t === "leaf" && n.a.tucked;
  const tb = n.dir === "row" && n.b.t === "leaf" && n.b.tucked;
  if (ta || tb) {
    if (ta && tb) (n.b as Leaf).tucked = false;
    const open = build(ta ? n.b : n.a);
    open.style.flex = "1 1 0";
    if (ta) el.append(sideStrip([n.a as Leaf], "left", "tuck"), open);
    else el.append(open, sideStrip([n.b as Leaf], "right", "tuck"));
    return el;
  }
  const a = build(n.a);
  const b = build(n.b);
  const h = document.createElement("div");
  h.className = "handle";
  a.style.flex = `${n.ratio} 1 0`;
  b.style.flex = `${1 - n.ratio} 1 0`;
  h.addEventListener("mousedown", (e) => {
    e.preventDefault();
    const rect = el.getBoundingClientRect();
    h.classList.add("drag");
    setOverlay(true);
    const move = (ev: MouseEvent) => {
      const f = n.dir === "row" ? (ev.clientX - rect.left) / rect.width : (ev.clientY - rect.top) / rect.height;
      n.ratio = Math.min(0.9, Math.max(0.1, f));
      a.style.flex = `${n.ratio} 1 0`;
      b.style.flex = `${1 - n.ratio} 1 0`;
    };
    const up = () => {
      h.classList.remove("drag");
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      setOverlay(false);
      for (const v of views.values()) if (v.el.isConnected) v.onShow?.();
      saveLayout();
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  });
  el.append(a, h, b);
  return el;
}
function paneEl(l: Leaf): HTMLElement {
  const p = document.createElement("section");
  p.className = "pane";
  p.dataset.leaf = l.id;
  p.innerHTML = `<div class="tabs"></div><div class="content"></div>`;
  p.addEventListener("mousedown", () => setFocus(l.id), true);
  p.addEventListener("dragover", (e) => {
    if (!dragTabId) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = "move";
    p.classList.add("drop");
  });
  p.addEventListener("dragleave", (e) => {
    if (!p.contains(e.relatedTarget as Node)) p.classList.remove("drop");
  });
  p.addEventListener("drop", (e) => {
    const id = dragTabId || e.dataTransfer!.getData("text/relay-tab");
    if (!id) return;
    e.preventDefault();
    p.classList.remove("drop");
    // Drop on a tab inserts before it, on the strip appends, elsewhere in the pane appends.
    const over = (e.target as HTMLElement).closest<HTMLElement>(".tab[data-tab]");
    let index = l.tabs.length;
    if (over && over.dataset.tab !== id) {
      const r = over.getBoundingClientRect();
      index = l.tabs.findIndex((t) => t.id === over.dataset.tab) + (e.clientX > r.left + r.width / 2 ? 1 : 0);
    }
    dropTab(id, l.id, index);
  });
  renderTabs(l, p);
  // Also runs once the pane is first laid out, when the strip has its real width.
  const strip = p.querySelector<HTMLElement>(".tabs")!;
  new ResizeObserver(() => revealTab(strip)).observe(strip);
  showActive(l, p);
  return p;
}
function paneNode(leafId: string) {
  return panesEl.querySelector<HTMLElement>(`.pane[data-leaf="${leafId}"]`);
}
// ---------- tab names and icons ----------
// Site icons by host, shrunk to 32px, so tabs that have not loaded since Relay opened still show theirs.
const ICON_KEY = "relay.siteIcons";
const ICON_MAX = 150;
let siteIcons: Record<string, string> = {};
try {
  siteIcons = JSON.parse(localStorage.getItem(ICON_KEY) || "{}") || {};
} catch {}
const iconSeen = new Map<string, string>();
const webHost = (u: string) => {
  try {
    const x = new URL(u);
    return /^https?:$/.test(x.protocol) ? x.host.replace(/^www\./, "") : "";
  } catch {
    return "";
  }
};
function rememberIcon(host: string, src: string) {
  if (!host || !src || iconSeen.get(host) === src) return;
  iconSeen.set(host, src);
  const img = new Image();
  img.onload = () => {
    const c = document.createElement("canvas");
    c.width = c.height = 32;
    c.getContext("2d")!.drawImage(img, 0, 0, 32, 32);
    delete siteIcons[host];
    siteIcons[host] = c.toDataURL("image/png");
    for (const k of Object.keys(siteIcons).slice(0, -ICON_MAX)) delete siteIcons[k];
    try {
      localStorage.setItem(ICON_KEY, JSON.stringify(siteIcons));
    } catch {}
  };
  img.src = src;
}
let tabSaveTimer: ReturnType<typeof setTimeout> | undefined;
// Keeps the last title and address on the tab itself, saved with the layout.
function noteTab(t: Tab) {
  const v = views.get(t.id);
  if (!v) return;
  const at = v.address?.() || t.at;
  // Until a page reports its address, its view only knows where the tab was first opened.
  const name = t.kind === "browser" && !v.address?.() ? t.name : v.title();
  if (t.kind === "browser") rememberIcon(webHost(at || ""), v.icon?.() || "");
  if (name === t.name && at === t.at) return;
  t.name = name;
  t.at = at;
  // Skipped if the project changed meanwhile: switching saves its own layout, and this one belongs to the old project.
  const [forId, forLayout] = [activeId, layout];
  clearTimeout(tabSaveTimer);
  tabSaveTimer = setTimeout(() => activeId === forId && layout === forLayout && saveLayout(), 800);
}
const tabAddress = (t: Tab) => views.get(t.id)?.address?.() || t.at || t.url || "";
function tabName(t: Tab): string {
  const v = views.get(t.id);
  if (v && (t.kind !== "browser" || v.address?.())) return v.title();
  if (t.name) return t.name;
  if (t.kind === "editor") return t.file!.split("/").pop()!;
  const web = t.kind === "browser" && /^https?:\/\//.test(t.url || "") ? t.url!.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "") : "";
  return web || v?.title() || KIND_LABEL[t.kind];
}
function tabIcon(t: Tab): string {
  if (t.kind !== "browser") return ICONS[t.kind];
  const u = tabAddress(t);
  if (u.startsWith("relay://stats")) return STATS_ICON;
  if (u.startsWith("relay://time")) return TIME_ICON;
  if (u.startsWith("relay://preview")) return PREVIEW_ICON;
  const fav = views.get(t.id)?.icon?.() || siteIcons[webHost(u)] || "";
  return fav ? `<img class="ico fav" src="${esc(fav)}" alt="" draggable="false">` : ICONS.browser;
}
function tabDot(t: Tab): string {
  const cs = t.kind === "agent" && activeId ? convStatus(t.conv || activeId) : "idle";
  return cs !== "idle" ? `<span class="tdot ${cs}"></span>` : "";
}
// Shows the tab list button only when the tabs do not all fit, and fades the edge that hides some.
function fitTabs(strip: HTMLElement) {
  const sc = strip.querySelector<HTMLElement>(".tab-scroll");
  if (!sc) return;
  strip.classList.toggle("over", sc.scrollWidth > sc.clientWidth + 1);
  sc.classList.toggle("more-l", sc.scrollLeft > 1);
  sc.classList.toggle("more-r", sc.scrollLeft + sc.clientWidth < sc.scrollWidth - 1);
}
function revealTab(strip: HTMLElement) {
  fitTabs(strip);
  strip.querySelector(".tab.on")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  fitTabs(strip);
}
function renderTabs(l?: Leaf, p?: HTMLElement | null) {
  if (!l) return;
  p = p || paneNode(l.id);
  if (!p) return refreshStrips();
  const strip = p.querySelector<HTMLElement>(".tabs")!;
  const sib = layout ? parentOf(layout, l.id) : undefined;
  const sibFolded = !!sib && [sib.a, sib.b].some((x) => x.t === "leaf" && x.id !== l.id && x.tucked);
  const side = !focusPage && layout && !sibFolded ? tuckSide(layout, l.id) : null;
  // Titles and status change often, so a redraw keeps the scroll position unless the active tab or the tabs changed.
  const oldScroll = strip.querySelector<HTMLElement>(".tab-scroll")?.scrollLeft || 0;
  const shape = `${l.active} ${l.tabs.map((t) => t.id).join(" ")}`;
  const moved = strip.dataset.shape !== shape;
  strip.dataset.shape = shape;
  strip.innerHTML =
    `<div class="tab-scroll">` +
    l.tabs
      .map((t) => {
        noteTab(t);
        const title = tabName(t);
        const sound = t.kind === "browser" && activeId && isAudible(`${activeId}:${t.id}`) ? SOUND_ICON : "";
        const where = t.kind === "browser" ? webHost(tabAddress(t)) : "";
        return `<button class="tab${t.id === l.active ? " on" : ""}" data-tab="${t.id}" title="${esc(title)}${where && where !== title ? `\n${esc(where)}` : ""}${sound ? " (playing sound)" : ""}">${tabIcon(t)}<span class="tl">${esc(title)}</span>${sound}${tabDot(t)}<span class="tx" role="button" title="Close tab (cmd W)">×</span></button>`;
      })
      .join("") +
    `</div><button class="tab add" data-add="1" title="New tab">+</button>` +
    `<button class="tab-all" title="Search tabs (cmd shift A)">${l.tabs.length}<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 6.5L8 10l3.5-3.5"/></svg></button>` +
    (side ? `<button class="pane-tuck" title="Fold this pane into the ${side} edge (cmd \\)">${side === "left" ? TUCK_LEFT_ICON : TUCK_RIGHT_ICON}</button>` : "");
  const sc = strip.querySelector<HTMLElement>(".tab-scroll")!;
  sc.scrollLeft = oldScroll;
  sc.onscroll = () => fitTabs(strip);
  // A plain mouse wheel moves the strip sideways; trackpads already scroll it that way.
  sc.onwheel = (e) => {
    if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    e.preventDefault();
    sc.scrollLeft += e.deltaY;
  };
  if (moved) revealTab(strip);
  else fitTabs(strip);
  strip.querySelector<HTMLElement>(".tab-all")!.onclick = (e) => {
    e.stopPropagation();
    openTabList(l.id);
  };
  const tuckBtn = strip.querySelector<HTMLElement>(".pane-tuck");
  if (tuckBtn) tuckBtn.onclick = (e) => (e.stopPropagation(), setTucked(l.id, true));
  strip.querySelectorAll<HTMLElement>(".tab[data-tab]").forEach((el) => {
    const id = el.dataset.tab!;
    el.draggable = true;
    el.ondragstart = (e) => {
      e.dataTransfer!.setData("text/relay-tab", id);
      e.dataTransfer!.effectAllowed = "move";
      dragTabId = id;
      el.classList.add("dragging");
      setOverlay(true);
    };
    el.ondragend = () => {
      el.classList.remove("dragging");
      dragTabId = null;
      setOverlay(false);
      panesEl.querySelectorAll(".drop").forEach((x) => x.classList.remove("drop"));
    };
    el.onmousedown = (e) => {
      if ((e.target as HTMLElement).classList.contains("tx")) return;
      if (e.button === 1) {
        e.preventDefault();
        closeTab(id);
      } else if (e.button === 0) activateTab(l.id, id);
    };
    el.onauxclick = (e) => e.preventDefault();
    el.querySelector<HTMLElement>(".tx")!.onclick = (e) => {
      e.stopPropagation();
      closeTab(id);
    };
  });
  strip.querySelector<HTMLElement>("[data-add]")!.onclick = (e) => {
    e.stopPropagation();
    setFocus(l.id);
    openAddMenu(l.id, e.currentTarget as HTMLElement);
  };
}
function showActive(l: Leaf, p?: HTMLElement | null) {
  p = p || paneNode(l.id);
  if (!p) return;
  const content = p.querySelector(".content")!;
  for (const t of l.tabs) {
    const v = views.get(t.id);
    if (v && v.el.isConnected && t.id !== l.active) {
      v.onHide?.();
      v.el.remove();
    }
  }
  content.innerHTML = "";
  if (!l.active) {
    content.innerHTML = `<div class="empty-pane">
      <div class="empty-title">Empty pane</div>
      <div class="empty-grid">
        <button data-kind="browser">${ICONS.browser}<span>Browser</span></button>
        <button data-kind="agent">${ICONS.agent}<span>Agent</span></button>
        <button data-kind="terminal">${ICONS.terminal}<span>Terminal</span></button>
        <button data-kind="files">${ICONS.files}<span>Files</span></button>
        ${FEATURES.editor ? `<button data-kind="editor">${ICONS.editor}<span>Open a file</span></button>` : ""}
        ${FEATURES.stats ? `<button data-kind="stats">${STATS_ICON}<span>Machine stats</span></button>` : ""}
      </div></div>`;
    content.querySelectorAll<HTMLButtonElement>("button[data-kind]").forEach((b) => (b.onclick = () => pickKind(l.id, b.dataset.kind!)));
    return;
  }
  const t = l.tabs.find((x) => x.id === l.active)!;
  const v = viewFor(t);
  content.appendChild(v.el);
  v.onShow?.();
}
function setFocus(id: string) {
  focusedLeaf = id;
  markFocus();
}
function markFocus() {
  panesEl.querySelectorAll<HTMLElement>(".pane").forEach((p) => p.classList.toggle("focus", p.dataset.leaf === focusedLeaf));
}
function focusActive(leafId: string) {
  setFocus(leafId);
  const l = findLeaf(layout!, leafId);
  if (l?.active) views.get(l.active)?.focus();
}

// ---------- folding panes to the side, and focus page ----------
const TUCK_LEFT_ICON = `<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2.5" width="12" height="11" rx="2"/><path d="M6 2.5v11M10.5 6.5L8.5 8l2 1.5"/></svg>`;
const TUCK_RIGHT_ICON = `<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2.5" width="12" height="11" rx="2"/><path d="M10 2.5v11M5.5 6.5L7.5 8l-2 1.5"/></svg>`;
const CHEV_LEFT_ICON = `<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M10 4L6 8l4 4"/></svg>`;
const CHEV_RIGHT_ICON = `<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M6 4l4 4-4 4"/></svg>`;
const UNFOCUS_ICON = `<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M13.5 6.5h-4v-4M2.5 9.5h4v4M9.5 6.5L14 2M6.5 9.5L2 14"/></svg>`;
// The leaf shown alone in focus page, or null. Not saved: a restart always comes back to the split.
let focusPage: string | null = null;
function setTucked(leafId: string, on: boolean) {
  const l = layout && findLeaf(layout, leafId);
  if (!l || !layout) return;
  if (on && !tuckSide(layout, leafId)) return;
  l.tucked = on;
  // The keyboard goes to the pane that stays, or to the pane that just came back.
  if (on) focusedLeaf = leaves(layout).find((x) => !x.tucked)?.id || null;
  render();
  if (on) (focusedLeaf && focusActive(focusedLeaf));
  else focusActive(l.id);
}
// Cmd \: bring back anything folded, or else fold the pane with the keyboard.
function toggleTuck() {
  if (!layout || focusPage) return;
  const folded = leaves(layout).filter((l) => l.tucked);
  if (folded.length) {
    folded.forEach((l) => (l.tucked = false));
    render();
    return focusActive(folded[0].id);
  }
  if (focusedLeaf) setTucked(focusedLeaf, true);
}
function setFocusPage(leafId: string | null) {
  if (!layout) return;
  focusPage = leafId && findLeaf(layout, leafId) ? leafId : null;
  render();
  if (focusPage) focusActive(focusPage);
}
// Cmd shift F: the page in the focused pane, or else the first pane showing a page.
function toggleFocusPage() {
  if (!layout) return;
  if (focusPage) return setFocusPage(null);
  const showsPage = (l: Leaf) => l.tabs.find((t) => t.id === l.active)?.kind === "browser";
  const fl = focusedLeaf ? findLeaf(layout, focusedLeaf) : undefined;
  const target = (fl && showsPage(fl) ? fl : leaves(layout).find(showsPage)) || fl;
  if (target) setFocusPage(target.id);
}
function applyFocusPage() {
  const shell = document.getElementById("shell")!;
  const was = shell.classList.contains("focus-page");
  shell.classList.toggle("focus-page", !!focusPage);
  setFocusPageBar(!!focusPage);
  if (focusPage) relay.sys.windowButtons(false);
  else if (was) applyTop();
}
// The thin strip a folded pane, or the panes around a focused page, collapse into: an open button,
// one icon per tab with Claude's status dot, and the active tab's name written down the side.
function sideStrip(ls: Leaf[], side: "left" | "right", mode: "tuck" | "focus"): HTMLElement {
  const el = document.createElement("div");
  el.className = `side-strip ${side}`;
  const fill = () => {
    const tabs = ls.flatMap((l) => l.tabs.map((t) => ({ l, t })));
    const status = (t: Tab) => (t.kind === "agent" && activeId ? convStatus(t.conv || activeId) : "idle");
    const first = ls[0].tabs.find((t) => t.id === ls[0].active) || ls[0].tabs[0];
    const name = first ? tabName(first) : "";
    const st = tabs.map(({ t }) => status(t));
    const note = st.includes("needs-you") ? " · your turn" : st.includes("running") ? " · working" : "";
    const open = mode === "focus" ? UNFOCUS_ICON : side === "right" ? CHEV_LEFT_ICON : CHEV_RIGHT_ICON;
    const openTitle = mode === "focus" ? "Back to the split (cmd shift F)" : "Bring this pane back (cmd \\)";
    el.innerHTML =
      `<button class="ss-open" title="${openTitle}">${open}</button><span class="ss-sep"></span>` +
      tabs
        .map(({ l, t }) => {
          const icon = tabIcon(t);
          const s = status(t);
          const title = tabName(t);
          return `<button class="ss-tab${t.id === l.active ? " on" : ""}" data-leaf="${l.id}" data-tab="${t.id}" title="${esc(title)}">${icon}${s !== "idle" ? `<span class="tdot ${s}"></span>` : ""}</button>`;
        })
        .join("") +
      `<span class="ss-label">${esc(name + note)}</span>`;
    el.querySelector<HTMLElement>(".ss-open")!.onclick = () => (mode === "focus" ? setFocusPage(null) : setTucked(ls[0].id, false));
    el.querySelectorAll<HTMLElement>(".ss-tab").forEach((b) => {
      b.onclick = () => {
        const l = findLeaf(layout!, b.dataset.leaf!);
        if (!l) return;
        l.active = b.dataset.tab!;
        if (mode === "focus") {
          setFocusPage(null);
          focusActive(l.id);
        } else setTucked(l.id, false);
      };
    });
  };
  (el as any).fill = fill;
  fill();
  return el;
}
function refreshStrips() {
  panesEl.querySelectorAll<HTMLElement>(".side-strip").forEach((s) => (s as any).fill?.());
}
document.addEventListener("relay:focus-page", (e) => {
  const tabId = (e as CustomEvent).detail?.tabId as string | undefined;
  if (focusPage) return setFocusPage(null);
  const l = tabId && layout ? leafOfTab(layout, tabId) : undefined;
  if (l) setFocusPage(l.id);
});

// ---------- tab operations ----------
function addTab(leafId: string, t: Tab, activate = true) {
  const l = findLeaf(layout!, leafId);
  if (!l) return;
  l.tabs.push(t);
  if (activate || !l.active) l.active = t.id;
  renderTabs(l);
  showActive(l);
  if (activate) focusActive(l.id);
  saveLayout();
}
function activateTab(leafId: string, tabId: string) {
  const l = findLeaf(layout!, leafId);
  if (!l) return;
  if (l.tucked) {
    l.active = tabId;
    return setTucked(l.id, false);
  }
  if (l.active === tabId) return;
  l.active = tabId;
  renderTabs(l);
  showActive(l);
  focusActive(l.id);
  saveLayout();
}
let dragTabId: string | null = null;
function dropTab(tabId: string, toLeafId: string, index: number) {
  const from = leafOfTab(layout!, tabId);
  if (!from) return;
  const next = moveTab(layout!, tabId, toLeafId, index);
  if (!next) return;
  layout = next;
  focusedLeaf = leaves(layout).some((x) => x.id === toLeafId) ? toLeafId : null;
  render();
  focusActive(toLeafId);
}
function closeTab(tabId: string) {
  const l = leafOfTab(layout!, tabId);
  if (!l) return;
  const i = l.tabs.findIndex((t) => t.id === tabId);
  views.get(tabId)?.onClose?.();
  disposeView(tabId);
  l.tabs.splice(i, 1);
  if (l.active === tabId) l.active = l.tabs[Math.min(i, l.tabs.length - 1)]?.id || null;
  if (!l.tabs.length && leaves(layout!).length > 1) {
    layout = removeLeaf(layout!, l.id);
    render();
    return;
  }
  renderTabs(l);
  showActive(l);
  saveLayout();
}
function pickKind(leafId: string, kind: string) {
  if ((kind === "editor" && !FEATURES.editor) || (kind === "stats" && !FEATURES.stats)) return;
  if (kind === "editor") {
    setFocus(leafId);
    openFinder();
  } else if (kind === "stats") addTab(leafId, mkTab("browser", { url: "relay://stats" }));
  else if (kind === "browser") addTab(leafId, mkTab("browser", { url: "relay://start" }));
  else addTab(leafId, kind === "agent" ? agentTab() : mkTab(kind as Kind));
}
// Every Claude tab opened by hand is a brand new session with its own conversation, so several can work in the
// same project at once. Earlier conversations are continued from History. Only the tab a project starts with
// (no conv) resumes the project's saved conversation.
function agentTab(): Tab {
  return mkTab("agent", { conv: uid() });
}
function split(dir: "row" | "col") {
  if (!layout || !focusedLeaf) return;
  const created = mkLeaf();
  layout = splitLeaf(layout, focusedLeaf, dir, created);
  render();
  setFocus(created.id);
}
function closeFocused() {
  if (!layout || !focusedLeaf) return;
  const l = findLeaf(layout, focusedLeaf);
  if (!l) return;
  if (l.active) closeTab(l.active);
  else if (leaves(layout).length > 1) {
    layout = removeLeaf(layout, l.id);
    render();
  }
}

// ---------- add menu ----------
const menu = $("addMenu");
let menuLeaf: string | null = null;
function openAddMenu(leafId: string, anchor: HTMLElement) {
  menuLeaf = leafId;
  const r = anchor.getBoundingClientRect();
  menu.style.left = `${Math.min(r.left, window.innerWidth - 240)}px`;
  menu.style.top = `${r.bottom + 4}px`;
  menu.hidden = false;
  setOverlay(true);
  (menu.querySelector("button") as HTMLButtonElement).focus();
}
function closeAddMenu() {
  if (menu.hidden) return;
  menu.hidden = true;
  setOverlay(false);
}
menu.querySelectorAll<HTMLButtonElement>("button[data-kind]").forEach((b) => {
  b.onclick = () => {
    const l = menuLeaf;
    closeAddMenu();
    if (l) pickKind(l, b.dataset.kind!);
  };
});

// ---------- tab list: every tab of one pane by full name, with a filter ----------
const tabList = document.createElement("div");
tabList.className = "menu tab-list";
tabList.hidden = true;
document.body.appendChild(tabList);
let tabListLeaf = "";
let tabSel = 0;
let tabRows: Tab[] = [];
function openTabList(leafId: string) {
  const l = layout && findLeaf(layout, leafId);
  const strip = paneNode(leafId)?.querySelector<HTMLElement>(".tabs");
  if (!l || !l.tabs.length || !strip) return;
  if (!tabList.hidden) return closeTabList();
  tabListLeaf = leafId;
  tabList.innerHTML = `<input class="bm-filter" placeholder="Search tabs" spellcheck="false" autocomplete="off"><div class="tab-rows"></div>`;
  const input = tabList.querySelector("input")!;
  input.oninput = () => ((tabSel = 0), drawTabList());
  input.onkeydown = (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (tabRows.length) tabSel = (tabSel + (e.key === "ArrowUp" ? -1 : 1) + tabRows.length) % tabRows.length;
      drawTabList();
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (tabRows[tabSel]) pickTab(tabRows[tabSel].id);
    }
  };
  tabSel = Math.max(0, l.tabs.findIndex((t) => t.id === l.active));
  tabList.hidden = false;
  drawTabList();
  const btn = strip.querySelector<HTMLElement>(".tab-all")!;
  const r = (btn.offsetWidth ? btn : strip).getBoundingClientRect();
  tabList.style.top = `${r.bottom + 4}px`;
  tabList.style.left = `${Math.max(8, Math.min(r.right - tabList.offsetWidth, window.innerWidth - tabList.offsetWidth - 8))}px`;
  setOverlay(true);
  input.focus();
}
function closeTabList() {
  if (tabList.hidden) return;
  tabList.hidden = true;
  setOverlay(false);
}
function pickTab(tabId: string) {
  closeTabList();
  activateTab(tabListLeaf, tabId);
}
function drawTabList() {
  const l = layout && findLeaf(layout, tabListLeaf);
  if (!l || !l.tabs.length) return closeTabList();
  const words = tabList.querySelector("input")!.value.toLowerCase().split(/\s+/).filter(Boolean);
  tabRows = l.tabs.filter((t) => {
    const hay = `${tabName(t)} ${tabAddress(t)} ${KIND_LABEL[t.kind]}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
  tabSel = Math.min(tabSel, Math.max(0, tabRows.length - 1));
  const box = tabList.querySelector<HTMLElement>(".tab-rows")!;
  box.innerHTML = tabRows.length
    ? tabRows
        .map((t, i) => {
          const name = tabName(t);
          const sub = t.kind === "browser" ? webHost(tabAddress(t)) : t.kind === "editor" ? t.file! : "";
          return `<button type="button" class="tab-row${i === tabSel ? " sel" : ""}${t.id === l.active ? " cur" : ""}" data-id="${t.id}" tabindex="-1">${tabIcon(t)}<span class="tr-t"><span>${esc(name)}</span>${sub && sub !== name ? `<small>${esc(sub)}</small>` : ""}</span>${tabDot(t)}<span class="tr-x" role="button" title="Close tab">×</span></button>`;
        })
        .join("")
    : `<div class="bm-head">No tabs match</div>`;
  box.querySelectorAll<HTMLElement>(".tab-row").forEach((b) => {
    // Keeps the keyboard in the filter.
    b.onmousedown = (e) => e.preventDefault();
    b.onclick = (e) => {
      if (!(e.target as HTMLElement).classList.contains("tr-x")) return pickTab(b.dataset.id!);
      e.stopPropagation();
      closeTab(b.dataset.id!);
      drawTabList();
    };
  });
  box.querySelector(".sel")?.scrollIntoView({ block: "nearest" });
}

// ---------- projects ----------
function renderProjects() {
  // The usage pill follows the current project. Deferred so it never runs before its code has loaded.
  queueMicrotask(renderUsage);
  // Leave a name that is being edited alone; the edit re-renders when it ends.
  if (renamingId) return;
  const rail = $("railProjects");
  rail.innerHTML = tasks
    .map((t) => {
      const st = agentStatus(t.id);
      const sub = st === "running" ? "working" : st === "needs-you" ? "your turn" : "";
      const sound = taskIsAudible(t.id) ? SOUND_ICON : "";
      return `<button class="pi${t.id === activeId ? " on" : ""}" data-id="${t.id}" title="${esc(t.cwd)}${sound ? " (a tab is playing sound)" : ""}"><span class="pdot ${st}"></span><span class="pi-t">${esc(t.name)}</span>${sound}<span class="pi-s">${sub}</span></button>`;
    })
    .join("");
  rail.querySelectorAll<HTMLButtonElement>(".pi").forEach((b) => {
    b.onclick = () => b.dataset.id !== activeId && selectTask(b.dataset.id!);
    b.title += " (double click to rename)";
  });
  const task = current();
  const st = task ? agentStatus(task.id) : "idle";
  $("projName").textContent = task ? task.name : "No project";
  $("projDot").className = `pdot ${st}`;
  $("projMeta").textContent = task ? task.cwd.replace(/^\/Users\/[^/]+/, "~") : "";
  refreshBranch();
  // The list names each project, and it can be drawn before the projects have loaded.
  renderNeeds();
  // agent tab dots
  if (layout) for (const l of leaves(layout)) if (l.tabs.some((t) => t.kind === "agent")) renderTabs(l);
}
onAgentChange(renderProjects);

// ---------- needs you: open questions and commit approvals from workers, across projects ----------
let lastNeed = "";
async function goToNeed(taskId: string, conv: string) {
  if (!tasks.some((t) => t.id === taskId)) return;
  if (activeId !== taskId) await selectTask(taskId);
  if (!layout) return;
  const detail = { conv, found: false };
  document.dispatchEvent(new CustomEvent("relay:openconv", { detail }));
  // Its tab may have been closed; workers keep going without one.
  if (!detail.found) addTab((leaves(layout).find((l) => l.tabs.some((t) => t.kind === "agent")) || leaves(layout)[0]).id, mkTab("agent", conv === taskId ? {} : { conv }));
  for (const v of views.values()) if (v.kind === "agent" && (v as AgentTab).conv === conv && v.el.isConnected) requestAnimationFrame(() => (v as AgentTab).focusNeed());
}
function openNeed(n: Need) {
  lastNeed = n.id;
  renderNeeds();
  return goToNeed(n.taskId, n.conv);
}
function nextNeed() {
  const all = needs();
  if (!all.length) return toast("Nothing needs you right now.");
  openNeed(all[(all.findIndex((n) => n.id === lastNeed) + 1) % all.length]);
}
function renderNeeds() {
  const el = $("railNeeds");
  const all = needs();
  el.hidden = !all.length;
  el.innerHTML = all.length
    ? `<div class="rail-label">Needs you<kbd>⌘J</kbd></div>` + all.map((n, i) => `<button class="ny-item" data-i="${i}"><span class="pdot needs-you"></span><span class="ny-t">${esc(n.text)}<small>${esc(tasks.find((t) => t.id === n.taskId)?.name || "")}</small></span></button>`).join("")
    : "";
  el.querySelectorAll<HTMLButtonElement>(".ny-item").forEach((b) => (b.onclick = () => openNeed(all[Number(b.dataset.i)])));
}
onSwarmChange(renderNeeds);
relay.swarm.onGoto(({ taskId, conv }: { taskId: string; conv: string }) => goToNeed(taskId, conv));
// Delegated, because the first click of a double click can select the project and redraw the list.
$("railProjects").addEventListener("dblclick", (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>(".pi");
  if (b) startRename(b.querySelector<HTMLElement>(".pi-t")!, b.dataset.id!);
});
onAgentChange(renderUsage);
setInterval(renderUsage, 30000);

// ---------- Claude usage in the top bar ----------
// Plan windows are account wide and come from Claude's own reports; the session part follows the current project.
const WINDOW_LABEL: Record<string, [string, string]> = {
  five_hour: ["5h", "5-hour window"],
  seven_day: ["Week", "Weekly, all models"],
  seven_day_opus: ["Opus", "Weekly, Opus"],
  seven_day_sonnet: ["Sonnet", "Weekly, Sonnet"],
};
const tone = (pct: number) => (pct >= 90 ? "hot" : pct >= 70 ? "warn" : undefined);
// A window whose reset time has passed starts again from zero, even before a new report comes in.
const livePct = (w: { pct: number; resetsAt?: number }) => (w.resetsAt && w.resetsAt * 1000 < Date.now() ? 0 : w.pct);
const fmtTok = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(Math.round(n)));
function resetIn(sec?: number) {
  if (!sec) return "";
  const ms = sec * 1000 - Date.now();
  if (ms <= 0) return "now";
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  if (h >= 24) return new Date(sec * 1000).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" });
  return h ? `in ${h}h ${m}m` : `in ${m}m`;
}
function planWindows() {
  const p = planUsage();
  if (!p) return [];
  const order = Object.keys(WINDOW_LABEL);
  const rank = (k: string) => (order.indexOf(k) + 1 || 99);
  return Object.entries(p.windows)
    .sort(([a], [b]) => rank(a) - rank(b))
    .map(([k, w]) => ({ key: k, short: WINDOW_LABEL[k]?.[0] || k.replace(/_/g, " "), long: WINDOW_LABEL[k]?.[1] || k.replace(/_/g, " "), pct: livePct(w), resetsAt: w.resetsAt, status: w.status }));
}
function usageMeter(label: string, pct: number, title: string) {
  const w = Math.max(2, Math.min(100, pct)).toFixed(1);
  return `<span class="um" title="${esc(title)}"><b>${esc(label)}</b><i class="umbar ${tone(pct) || ""}"><i style="width:${w}%"></i></i><span>${Math.round(pct)}%</span></span>`;
}
function renderUsage() {
  const btn = $("usageBtn") as HTMLButtonElement;
  const task = current();
  const wins = planWindows().filter((w) => w.key === "five_hour" || w.key === "seven_day");
  const pu = task ? projectUsage(task.id) : null;
  const s = pu?.latest;
  btn.hidden = false;
  // Always present so it can be found; the numbers fill in with Claude's first reply.
  if (!wins.length && !s) {
    btn.innerHTML = `<span class="uempty">Claude usage</span>`;
    return;
  }
  let html = wins.map((w) => usageMeter(w.short, w.pct, `${w.long}: ${Math.round(w.pct)}% used${w.resetsAt ? `, resets ${resetIn(w.resetsAt)}` : ""}`)).join("");
  if (s && pu) {
    const cpct = Math.min(100, (s.ctx / s.window) * 100);
    if (wins.length) html += `<span class="usep"></span>`;
    html += usageMeter("Ctx", cpct, "Context used by this project's latest conversation");
    html += `<span class="ucost" title="Cost of this project's conversations since Relay opened">$${pu.cost.toFixed(2)}</span>`;
  }
  btn.innerHTML = html;
}
$("usageBtn").onclick = (e) => {
  const task = current();
  const items: any[] = [];
  const p = planUsage();
  const wins = planWindows();
  items.push({ label: "Plan usage", head: true });
  if (!wins.length) items.push({ label: "Shows up after Claude's next reply", value: "", note: true });
  for (const w of wins) {
    items.push({ label: w.long, value: `${Math.round(w.pct)}%`, meter: w.pct, tone: tone(w.pct) });
    if (w.resetsAt) items.push({ label: w.status === "rejected" ? "Limit reached, resets" : "Resets", value: resetIn(w.resetsAt), note: true });
  }
  if (p) items.push({ label: `Updated ${ago(p.at)}${p.overage ? ", using extra usage" : ""}`, value: "", note: true });
  const pu = task ? projectUsage(task.id) : null;
  const s = pu?.latest;
  items.push({ label: task ? `This project, ${task.name}` : "This project", head: true });
  if (!s || !pu) items.push({ label: "No conversation with Claude yet", value: "", note: true });
  else {
    const cpct = Math.min(100, (s.ctx / s.window) * 100);
    items.push({ label: `Context, ${fmtTok(s.ctx)} of ${fmtTok(s.window)}${s.windowKnown ? "" : " (assumed)"}`, value: `${Math.round(cpct)}%`, meter: cpct, tone: tone(cpct) });
    if (s.model) items.push({ label: "Model", value: s.model });
    items.push({ label: "Output tokens", value: fmtTok(s.out) });
    items.push({ label: "Turns", value: String(s.turns) });
    items.push({ label: "Cost, latest conversation", value: `$${s.cost.toFixed(2)}` });
    if (pu.sessions > 1) items.push({ label: `Cost, all ${pu.sessions} conversations`, value: `$${pu.cost.toFixed(2)}` });
  }
  items.push({ label: "Since Relay opened", head: true });
  items.push({ label: "Cost, all projects", value: `$${totalCost().toFixed(2)}` });
  document.dispatchEvent(new CustomEvent("relay:menu", { detail: { anchor: e.currentTarget, items } }));
};

// Sound can come from any tab of any project, including hidden ones, so mark the tab and the project.
onAudioChange(() => {
  renderProjects();
  if (layout) for (const l of leaves(layout)) if (l.tabs.some((t) => t.kind === "browser")) renderTabs(l);
  if (!switcher.hidden) renderSwitcher();
});
async function selectTask(id: string | null, focus = false) {
  if (layout) saveLayout();
  for (const v of views.values()) {
    if (v.el.isConnected) {
      v.onHide?.();
      v.el.remove();
    }
  }
  activeId = id;
  await relay.tasks.select(id);
  const task = current();
  layout = task ? loadLayout(task) : null;
  clearTimeout(tabSaveTimer);
  focusedLeaf = null;
  render();
  renderProjects();
  touchRecent(id);
  if (focus) focusProject();
}
// Renaming happens in place: the name turns into a field, Enter or clicking away saves, Escape cancels.
let renamingId: string | null = null;
async function renameTask(id: string, name: string) {
  const state = await relay.tasks.rename(id, name);
  tasks = state.tasks;
  renderProjects();
  if (!switcher.hidden) renderSwitcher();
}
function startRename(label: HTMLElement, id: string) {
  const task = tasks.find((t) => t.id === id);
  if (!task || label.querySelector(".rename-in")) return;
  renamingId = id;
  const input = document.createElement("input");
  input.className = "rename-in";
  input.value = task.name;
  input.spellcheck = false;
  input.setAttribute("aria-label", "Project name");
  label.replaceChildren(input);
  let done = false;
  const finish = (save: boolean) => {
    if (done) return;
    done = true;
    renamingId = null;
    // The top bar stays open while typing in it; let it hide again once the pointer is gone.
    if (topPeek) hideTopSoon();
    const name = input.value.trim();
    if (save && name && name !== task.name) renameTask(id, name);
    else {
      renderProjects();
      if (!switcher.hidden) renderSwitcher();
    }
    // Back to the search field, so the arrows and Enter work again.
    if (!switcher.hidden && switcher.contains(input)) switcher.querySelector<HTMLInputElement>(".sw-q")?.focus();
  };
  // The field sits inside buttons, so it keeps its own clicks and keys.
  for (const ev of ["mousedown", "click", "dblclick"]) input.addEventListener(ev, (e) => e.stopPropagation());
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") (e.preventDefault(), finish(true));
    else if (e.key === "Escape") (e.preventDefault(), finish(false));
  });
  input.addEventListener("keyup", (e) => e.stopPropagation());
  input.addEventListener("blur", () => finish(true));
  input.focus();
  input.select();
}
function renameCurrent() {
  const task = current();
  if (!task) return;
  closeSwitcher();
  if (topAutoHide) showTop();
  startRename($("projName"), task.id);
}
async function removeTask(id: string) {
  const state = await relay.tasks.delete(id);
  const t = tasks.find((x) => x.id === id);
  if (t) for (const l of leaves(loadLayout(t))) for (const tb of l.tabs) disposeView(tb.id);
  dropSession(id);
  try {
    localStorage.removeItem(`relay.layout.${id}`);
  } catch {}
  tasks = state.tasks;
  await selectTask(state.activeTaskId || null);
}

// project switcher: cmd P from anywhere. Type to filter, arrows to move, Enter to switch, Esc to close.
// Projects are listed most recently used first and the previous one is preselected, so cmd P then
// Enter flips between the two projects you are working in.
const switcher = $("switcher");
const MRU_KEY = "relay.projects.recent";
function recentOrder(): Task[] {
  let ids: string[] = [];
  try { ids = JSON.parse(localStorage.getItem(MRU_KEY) || "[]"); } catch {}
  const rank = (t: Task) => { const i = ids.indexOf(t.id); return i < 0 ? 1e9 + tasks.indexOf(t) : i; };
  return [...tasks].sort((a, b) => rank(a) - rank(b));
}
function touchRecent(id: string | null) {
  if (!id) return;
  let ids: string[] = [];
  try { ids = JSON.parse(localStorage.getItem(MRU_KEY) || "[]"); } catch {}
  ids = [id, ...ids.filter((x) => x !== id)].slice(0, 50);
  try { localStorage.setItem(MRU_KEY, JSON.stringify(ids)); } catch {}
}
let swSel = 0;
let swRows: ({ kind: "task"; task: Task } | { kind: "new" })[] = [];
function renderSwitcher() {
  const input = switcher.querySelector<HTMLInputElement>(".sw-q");
  const list = switcher.querySelector<HTMLElement>(".sw-list");
  if (!input || !list || renamingId) return;
  const q = input.value.trim();
  const found = recentOrder()
    .map((t) => ({ t, s: q ? Math.max(fuzzy(q, t.name), fuzzy(q, t.cwd) * 0.6) : 1 }))
    .filter((x) => x.s > 0);
  if (q) found.sort((a, b) => b.s - a.s);
  swRows = [...found.map((x) => ({ kind: "task" as const, task: x.t })), { kind: "new" as const }];
  swSel = Math.max(0, Math.min(swSel, swRows.length - 1));
  list.innerHTML = swRows
    .map((r, i) => {
      const sel = i === swSel ? " sel" : "";
      if (r.kind === "new") return `<button class="sw-item sw-new${sel}" data-i="${i}"><span class="pdot"></span><span class="sw-t"><span>${q ? `New project "${esc(q)}"` : "New project"}</span><small>A folder on this Mac</small></span><kbd>⌘O</kbd></button>`;
      const t = r.task;
      const st = agentStatus(t.id);
      const sub = st === "running" ? "The agent is working" : st === "needs-you" ? "The agent is waiting for you" : t.cwd.replace(/^\/Users\/[^/]+/, "~");
      const sound = taskIsAudible(t.id) ? SOUND_ICON : "";
      return `<button class="sw-item${t.id === activeId ? " on" : ""}${sel}" data-i="${i}"><span class="pdot ${st}"></span><span class="sw-t"><span>${esc(t.name)}</span><small>${esc(sub)}${sound ? " · playing sound" : ""}</small></span>${sound}<span class="sw-ren" title="Rename project"><svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M10.5 3.5l2 2L6 12H4v-2z"/></svg></span><span class="sw-x" title="Close project">×</span></button>`;
    })
    .join("");
  list.querySelectorAll<HTMLButtonElement>(".sw-item").forEach((b) => {
    b.onmousedown = (e) => e.preventDefault();
    b.onclick = (e) => {
      const r = swRows[Number(b.dataset.i)];
      if (r.kind === "task" && (e.target as HTMLElement).classList.contains("sw-x")) return (closeSwitcher(), removeTask(r.task.id));
      if (r.kind === "task" && (e.target as HTMLElement).closest(".sw-ren")) return startRename(b.querySelector<HTMLElement>(".sw-t>span")!, r.task.id);
      swPick(Number(b.dataset.i));
    };
  });
  list.querySelector(".sel")?.scrollIntoView({ block: "nearest" });
}
function swPick(i: number) {
  const r = swRows[i];
  const q = switcher.querySelector<HTMLInputElement>(".sw-q")?.value.trim() || "";
  closeSwitcher();
  if (!r) return;
  if (r.kind === "new") {
    openNewTask();
    if (q) $<HTMLInputElement>("ntName").value = q;
  } else if (r.task.id !== activeId) selectTask(r.task.id, true);
  else focusProject();
}
function openSwitcher() {
  if (!switcher.hidden) return;
  switcher.innerHTML = `<input class="sw-q" placeholder="Switch project" spellcheck="false" autocomplete="off"><div class="sw-list"></div><div class="sw-foot"><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>Enter</kbd> switch</span><span><kbd>⌃Tab</kbd> next project</span></div>`;
  const input = switcher.querySelector<HTMLInputElement>(".sw-q")!;
  // Preselect the previous project, so cmd P, Enter goes back to it.
  swSel = tasks.length > 1 ? 1 : 0;
  input.oninput = () => ((swSel = 0), renderSwitcher());
  input.onkeydown = (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp" || (e.key === "Tab" && !e.ctrlKey)) {
      e.preventDefault();
      const d = e.key === "ArrowUp" || (e.key === "Tab" && e.shiftKey) ? -1 : 1;
      swSel = (swSel + d + swRows.length) % swRows.length;
      renderSwitcher();
    } else if (e.key === "Enter") {
      e.preventDefault();
      swPick(swSel);
    }
  };
  renderSwitcher();
  switcher.hidden = false;
  setOverlay(true);
  input.focus();
}
function closeSwitcher() {
  if (switcher.hidden) return;
  // Saves a rename in progress, so it does not hang on in a closed list.
  switcher.querySelector<HTMLInputElement>(".rename-in")?.blur();
  switcher.hidden = true;
  setOverlay(false);
}
// Next or previous project in the order of the rail, for ctrl Tab and ctrl shift Tab.
function cycleProject(d: number) {
  if (tasks.length < 2) return;
  const i = tasks.findIndex((t) => t.id === activeId);
  selectTask(tasks[(i + d + tasks.length) % tasks.length].id, true);
}
// After a keyboard switch, put the keyboard somewhere useful: Claude's input if the project has it, else the first pane.
function focusProject() {
  if (!layout) return;
  const ls = leaves(layout);
  const l = ls.find((x) => x.tabs.some((t) => t.kind === "agent" && t.id === x.active)) || ls[0];
  if (l) focusActive(l.id);
}
// One click opens the switcher, a double click renames the project.
$("projBtn").onclick = (e) => (e.detail >= 2 ? renameCurrent() : switcher.hidden ? openSwitcher() : closeSwitcher());

// ---------- keyboard shortcuts sheet: the top bar button or cmd / ----------
// Keep this list in step with the keydown handler at the bottom of this file and SHELL_KEYS in main.
type Shortcut = { keys: string[]; what: string; note?: string };
const SHORTCUTS: { title: string; items: Shortcut[] }[] = [
  { title: "Projects", items: [
    { keys: ["⌘", "P"], what: "Switch project" },
    { keys: ["⌃", "Tab"], what: "Next project" },
    { keys: ["⌃", "⇧", "Tab"], what: "Previous project" },
    { keys: ["⌘", "O"], what: "New project" },
    { keys: ["⌘", "B"], what: "Show or hide the sidebar" },
    { keys: ["⌘", "⇧", "B"], what: "Hide the top bar automatically, or keep it shown" },
  ] },
  { title: "Tabs and panes", items: [
    { keys: ["⌘", "T"], what: "New browser tab" },
    { keys: ["⌘", "W"], what: "Close tab" },
    { keys: ["⌘", "⇧", "A"], what: "Search the tabs of this pane" },
    { keys: ["⌘", "]"], what: "Next tab" },
    { keys: ["⌘", "["], what: "Previous tab" },
    { keys: ["⌘", "⇧", "]"], what: "Next pane" },
    { keys: ["⌘", "⇧", "["], what: "Previous pane" },
    { keys: ["⌘", "D"], what: "Split right" },
    { keys: ["⌘", "⇧", "D"], what: "Split down" },
    { keys: ["⌘", "1"], what: "Browser in this pane" },
    { keys: ["⌘", "2"], what: "Agent in this pane" },
    { keys: ["⌘", "3"], what: "Terminal in this pane" },
    { keys: ["⌘", "4"], what: "Files in this pane" },
    { keys: ["⌘", "\\"], what: "Fold a pane to the side, or bring it back" },
    { keys: ["⌘", "⇧", "F"], what: "Show the page on its own, full window", note: "Esc or ⌘ ⇧ F to come back" },
    { keys: ["⌘", "0"], what: "Reset the layout", note: "Not from a web page" },
  ] },
  { title: "Browser", items: [
    { keys: ["⌘", "L"], what: "Go to the address bar" },
    { keys: ["Enter"], what: "Open the address", note: "The page gets the keyboard next" },
    { keys: ["⌘", "R"], what: "Reload" },
    { keys: ["⌘", "⇧", "C"], what: "Pick an element to ask the agent about" },
  ] },
  { title: "Agent", items: [
    { keys: ["Enter"], what: "Send" },
    { keys: ["⇧", "Enter"], what: "New line" },
    { keys: ["↑", "↓"], what: "Recall earlier messages" },
    { keys: ["/"], what: "Commands, Tab to complete", note: "At the start of the input" },
  ] },
  { title: "Everywhere", items: [
    { keys: ["⌘", "J"], what: "Next thing that needs you", note: "Then 1, 2 or 3 to answer" },
    { keys: ["⌘", "K"], what: "Actions and projects" },
    { keys: ["⌘", "/"], what: "This list" },
    { keys: ["Esc"], what: "Close a menu or dialog" },
    { keys: ["⌘", "⇧", "W"], what: "Close the window" },
  ] },
];
const keysSheet = $("keysSheet");
const ksQuery = $<HTMLInputElement>("ksQuery");
function renderKeys() {
  const q = ksQuery.value.trim();
  // Every typed word must appear somewhere in the row, its section or its keys ("tab", "split", "claude send").
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hit = (g: string, it: Shortcut) => { const hay = `${g} ${it.what} ${it.note || ""} ${it.keys.join(" ")}`.toLowerCase(); return words.every((w) => hay.includes(w)); };
  const groups = SHORTCUTS.map((g) => ({ ...g, items: g.items.filter((it) => hit(g.title, it)) })).filter((g) => g.items.length);
  $("ksBody").innerHTML = groups.length
    ? groups.map((g) => `<section class="ks-group"><h3>${esc(g.title)}</h3>${g.items.map((it) => `<div class="ks-row"><span class="ks-what">${esc(it.what)}${it.note ? `<small>${esc(it.note)}</small>` : ""}</span><span class="ks-keys">${it.keys.map((k) => `<kbd>${esc(k)}</kbd>`).join("")}</span></div>`).join("")}</section>`).join("")
    : `<div class="ks-empty">No shortcut matches "${esc(q)}".</div>`;
}
function openKeys() {
  if (!keysSheet.hidden) return;
  ksQuery.value = "";
  renderKeys();
  keysSheet.hidden = false;
  setOverlay(true);
  ksQuery.focus();
}
function closeKeys() {
  if (keysSheet.hidden) return;
  keysSheet.hidden = true;
  setOverlay(false);
}
ksQuery.oninput = renderKeys;
$("keysBtn").onclick = () => (keysSheet.hidden ? openKeys() : closeKeys());
keysSheet.onmousedown = (e) => {
  if (e.target === keysSheet) closeKeys();
};

// ---------- new project ----------
const modal = $("newTaskModal");
function openNewTask() {
  modal.hidden = false;
  setOverlay(true);
  $<HTMLInputElement>("ntName").focus();
}
function closeNewTask() {
  if (modal.hidden) return;
  modal.hidden = true;
  setOverlay(false);
}
$("railNew").onclick = openNewTask;
$("ntCancel").onclick = closeNewTask;
$("ntPick").onclick = async () => {
  const p = await relay.tasks.pickFolder();
  if (p) {
    $<HTMLInputElement>("ntCwd").value = p;
    const name = $<HTMLInputElement>("ntName");
    if (!name.value) name.value = p.split("/").pop() || "";
  }
};
// Folder field: a live dropdown of matching folders. Arrows move, Enter or Tab goes into the folder, Escape closes.
{
  const input = $<HTMLInputElement>("ntCwd");
  const box = $("ntSug");
  type Sug = { path: string; name: string; parent: string; git: boolean; recent?: boolean };
  let items: Sug[] = [];
  let sel = 0;
  let seq = 0;
  let timer: any;
  const FOLDER_ICO = '<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2 4.5V12a1 1 0 001 1h10a1 1 0 001-1V6a1 1 0 00-1-1H8L6.5 3.5H3a1 1 0 00-1 1z"/></svg>';
  const close = () => {
    box.hidden = true;
    items = [];
  };
  const draw = () => {
    if (!items.length) return close();
    const typed = input.value.trim();
    const q = typed.endsWith("/") ? "" : typed.slice(typed.lastIndexOf("/") + 1).toLowerCase();
    const recent = items.some((s) => s.recent);
    box.innerHTML =
      (typed ? "" : `<div class="ds-head">${recent ? "Recent and common folders" : "Common folders"}</div>`) +
      items
        .map((s, i) => {
          const at = q ? s.name.toLowerCase().indexOf(q) : -1;
          const name = at >= 0 ? `${esc(s.name.slice(0, at))}<b>${esc(s.name.slice(at, at + q.length))}</b>${esc(s.name.slice(at + q.length))}` : esc(s.name);
          return `<div class="ds-row${i === sel ? " on" : ""}" data-i="${i}">${FOLDER_ICO}<span class="ds-name">${name}</span>${s.git ? '<span class="ds-git">git</span>' : ""}<span class="ds-parent">${esc(s.parent)}</span></div>`;
        })
        .join("") +
      `<div class="ds-foot"><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>Enter</kbd> open</span><span><kbd>Esc</kbd> close</span></div>`;
    box.hidden = false;
    box.querySelector(".ds-row.on")?.scrollIntoView({ block: "nearest" });
  };
  const refresh = () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const mine = ++seq;
      const res: Sug[] = (await relay.fs.suggestDirs(input.value)) || [];
      if (mine !== seq || document.activeElement !== input) return;
      items = res;
      sel = 0;
      draw();
    }, 70);
  };
  const choose = (s: Sug) => {
    input.value = s.path + "/";
    const name = $<HTMLInputElement>("ntName");
    if (!name.value.trim() || name.dataset.auto === "1") {
      name.value = s.name;
      name.dataset.auto = "1";
    }
    refresh();
  };
  $<HTMLInputElement>("ntName").addEventListener("input", (e) => ((e.target as HTMLElement).dataset.auto = ""));
  input.addEventListener("input", refresh);
  input.addEventListener("focus", refresh);
  input.addEventListener("blur", () => setTimeout(close, 120));
  input.addEventListener("keydown", (e) => {
    if (box.hidden || !items.length) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      sel = (sel + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length;
      draw();
    } else if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      choose(items[sel]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  });
  box.addEventListener("mousedown", (e) => {
    e.preventDefault();
    const row = (e.target as Element).closest<HTMLElement>(".ds-row");
    if (row) choose(items[Number(row.dataset.i)]);
  });
  box.addEventListener("mousemove", (e) => {
    const row = (e.target as Element).closest<HTMLElement>(".ds-row");
    if (row && Number(row.dataset.i) !== sel) {
      sel = Number(row.dataset.i);
      box.querySelectorAll(".ds-row").forEach((r, i) => r.classList.toggle("on", i === sel));
    }
  });
}
$("newTaskForm").onsubmit = async (e) => {
  e.preventDefault();
  const err = $("ntError");
  err.textContent = "";
  try {
    const cwd = $<HTMLInputElement>("ntCwd").value.trim().replace(/(.)\/+$/, "$1");
    const task: Task = await relay.tasks.create({
      name: $<HTMLInputElement>("ntName").value.trim() || (cwd ? cwd.split("/").pop() : "") || "Project",
      cwd,
      url: $<HTMLInputElement>("ntUrl").value.trim() || "relay://start",
      worktree: $<HTMLInputElement>("ntWorktree").checked,
    });
    tasks.push(task);
    closeNewTask();
    $<HTMLInputElement>("ntName").value = "";
    $<HTMLInputElement>("ntCwd").value = "";
    await selectTask(task.id);
    const agentLeaf = leaves(layout!).find((l) => l.tabs.some((t) => t.kind === "agent"));
    if (agentLeaf) focusActive(agentLeaf.id);
  } catch (ex: any) {
    err.textContent = String(ex.message || ex).replace(/^Error invoking remote method '[^']+': Error: /, "");
  }
};
modal.onclick = (e) => {
  if (e.target === modal) closeNewTask();
};

// ---------- finder (cmd K): actions, projects and previewable files ----------
const finder = $("finder");
const finderInput = $<HTMLInputElement>("finderInput");
const finderList = $("finderList");
type Item = { label: string; sub?: string; icon: string; run: () => void; score: number };
let items: Item[] = [];
let idx = 0;
const fileCache = new Map<string, string[]>();
async function openFinder() {
  const task = current();
  if (!task) return;
  finder.hidden = false;
  setOverlay(true);
  finderInput.value = "";
  finderInput.focus();
  // A project at a protected folder (like the home folder) cannot be listed in full; show actions anyway.
  if (!fileCache.has(task.id)) fileCache.set(task.id, await relay.fs.list(task.cwd).catch(() => []));
  renderFinder();
}
function closeFinder() {
  if (finder.hidden) return;
  finder.hidden = true;
  setOverlay(false);
}
function fuzzy(q: string, s: string): number {
  if (!q) return 1;
  const lq = q.toLowerCase();
  const ls = s.toLowerCase();
  if (ls.includes(lq)) return 100 - ls.indexOf(lq) / 10 + (ls.endsWith(lq) ? 10 : 0);
  let qi = 0;
  let score = 0;
  for (let i = 0; i < ls.length && qi < lq.length; i++) if (ls[i] === lq[qi]) (qi++, score++);
  return qi === lq.length ? score : 0;
}
function targetLeaf(): string {
  return focusedLeaf && findLeaf(layout!, focusedLeaf) ? focusedLeaf : leaves(layout!)[0].id;
}
function renderFinder() {
  const task = current()!;
  const q = finderInput.value.trim();
  const actions: Item[] = [
    { label: "New terminal", icon: ICONS.terminal, score: fuzzy(q, "new terminal") * 0.9, run: () => addTab(targetLeaf(), mkTab("terminal")) },
    { label: "New browser tab", icon: ICONS.browser, score: fuzzy(q, "new browser tab") * 0.9, run: () => addTab(targetLeaf(), mkTab("browser", { url: "relay://start" })) },
    ...(FEATURES.stats ? [{ label: "Machine stats", sub: "CPU, memory, GPU, network", icon: STATS_ICON, score: fuzzy(q, "machine stats cpu memory gpu") * 0.9, run: () => addTab(targetLeaf(), mkTab("browser", { url: "relay://stats" })) }] : []),
    { label: "Time", sub: "Hours per project this week", icon: TIME_ICON, score: fuzzy(q, "time tracking hours week projects spent") * 0.9, run: () => openUrlTab("relay://time") },
    { label: "Agent", sub: "Claude Code or Cursor in this pane", icon: ICONS.agent, score: fuzzy(q, "agent claude cursor") * 0.9, run: () => addTab(targetLeaf(), agentTab()) },
    { label: "Split right", icon: ICONS.editor, score: fuzzy(q, "split right") * 0.8, run: () => split("row") },
    { label: "Split down", icon: ICONS.editor, score: fuzzy(q, "split down") * 0.8, run: () => split("col") },
    { label: "New project", sub: "⌘O", icon: ICONS.browser, score: fuzzy(q, "new open project") * 0.8, run: openNewTask },
    { label: "Rename project", sub: task.name, icon: PROJECT_ICON, score: fuzzy(q, "rename project name title") * 0.8, run: renameCurrent },
    { label: "Switch project", sub: "⌘P", icon: ICONS.browser, score: fuzzy(q, "switch project") * 0.8, run: openSwitcher },
    { label: topAutoHide ? "Keep the top bar shown" : "Hide the top bar automatically", sub: "⌘⇧B", icon: ICONS.editor, score: fuzzy(q, "auto hide top bar toolbar header full screen space") * 0.8, run: () => toggleTopAutoHide() },
    { label: browserBarAutoHide() ? "Keep the browser bar shown" : "Hide the browser bar automatically", sub: "Address bar, back, reload", icon: ICONS.browser, score: fuzzy(q, "auto hide browser bar address url toolbar navigation") * 0.8, run: () => toggleBrowserBarAutoHide() },
    { label: "Keyboard shortcuts", sub: "⌘/", icon: KEYS_ICON, score: fuzzy(q, "keyboard shortcuts keys help") * 0.8, run: openKeys },
    ...recentOrder().filter((t) => t.id !== task.id).map((t) => ({ label: t.name, sub: `Project · ${t.cwd.replace(/^\/Users\/[^/]+/, "~")}`, icon: PROJECT_ICON, score: q ? Math.max(fuzzy(q, t.name), fuzzy(q, `project ${t.name}`) * 0.9) : 0.5, run: () => selectTask(t.id, true) })),
    { label: "Import passwords", sub: "From a Firefox or Chrome CSV export", icon: KEY_ICON, score: fuzzy(q, "import passwords firefox chrome csv") * 0.8, run: importPasswords },
    ...(focusedBrowser() ? [{ label: "Send page to TV", sub: "Pick a TV on this network", icon: TV_ICON, score: fuzzy(q, "send page to tv cast play television youtube") * 0.8, run: () => focusedBrowser()?.openTv() }] : []),
  ];
  const files = FEATURES.editor ? (fileCache.get(task.id) || []).map((f) => ({ f, s: fuzzy(q, f) })).filter((x) => x.s > 0) : [];
  const fileItems: Item[] = files
    .sort((a, b) => b.s - a.s || a.f.length - b.f.length)
    .slice(0, 40)
    .map((x) => {
      const parts = x.f.split("/");
      const base = parts.pop()!;
      return { label: base, sub: parts.join("/"), icon: ICONS.editor, score: x.s, run: () => openFile(x.f) };
    });
  const previews: Item[] = (fileCache.get(task.id) || [])
    .filter(previewable)
    .map((f) => ({ f, s: Math.max(fuzzy(q, f), fuzzy(q, `preview ${f}`) * 0.8) * (q ? 1 : 0.5) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.f.length - b.f.length)
    .slice(0, 20)
    .map((x) => {
      const parts = x.f.split("/");
      const base = parts.pop()!;
      return { label: `Preview ${base}`, sub: parts.join("/"), icon: PREVIEW_ICON, score: x.s, run: () => openPreview(x.f) };
    });
  fileItems.push(...previews);
  if (q && looksLikePath(q)) {
    const name = q.replace(/[\/]+$/, "").split("/").pop() || q;
    fileItems.unshift({ label: `Open ${name}`, sub: q, icon: ICONS.files, score: 99, run: () => openPathString(q) });
  }
  items = (q ? [...fileItems, ...actions.filter((a) => a.score > 0)].sort((a, b) => b.score - a.score) : [...actions, ...fileItems.slice(0, 30)]).slice(0, 60);
  idx = 0;
  finderList.innerHTML = items.map((it, i) => `<div class="${i === 0 ? "on" : ""}">${it.icon}<span class="fl">${esc(it.label)}</span><span class="fs">${esc(it.sub || "")}</span></div>`).join("");
  finderList.querySelectorAll("div").forEach((el, i) => (el.onclick = () => pick(i)));
}
function pick(i: number) {
  const it = items[i];
  closeFinder();
  it?.run();
}
// Opens a pasted or typed path: a preview for pages, designs and images, the editor for everything else.
async function openPathString(raw: string) {
  const task = current();
  const r = await relay.fs.resolve(raw, task?.cwd || "");
  if (!r || !r.kind) return toast(`No file at ${raw.trim()}`);
  if (r.kind === "dir") return toast("That is a folder. Open it as a project with New project.");
  if (previewable(r.path)) openPreview(r.path);
  else openFile(r.path);
}
// Preview a markdown file, HTML artifact, design or image in a browser tab. Reuses a tab already showing it.
function openPreview(rel: string, agentOpened = false) {
  const task = current()!;
  const file = rel.startsWith("/") ? rel : `${task.cwd}/${rel}`;
  openUrlTab(previewUrl(file), agentOpened);
}
function openUrlTab(url: string, agentOpened = false) {
  for (const l of leaves(layout!)) {
    const existing = l.tabs.find((t) => t.kind === "browser" && t.url === url);
    if (existing) return activateTab(l.id, existing.id);
  }
  // Prefer the pane that already shows a browser so the preview sits next to the page, not over the agent.
  const browserLeaf = leaves(layout!).find((l) => l.tabs.some((t) => t.kind === "browser" && t.id === l.active)) || leaves(layout!).find((l) => l.tabs.some((t) => t.kind === "browser"));
  if (browserLeaf) return addTab(browserLeaf.id, mkTab("browser", { url }));
  if (!agentOpened) return addTab(targetLeaf(), mkTab("browser", { url }));
  // The agent asked for a page and no browser is open: split it in beside the agent.
  const split = splitBesideAgent(layout!);
  layout = split.root;
  split.leaf.tabs.push(mkTab("browser", { url }));
  split.leaf.active = split.leaf.tabs[0].id;
  render();
  saveLayout();
}
// A new pane to the right of the pane showing the agent (or the first pane), for a browser the agent needs.
function splitBesideAgent(root: PaneNode): { root: PaneNode; leaf: Leaf } {
  const all = leaves(root);
  const host = all.find((l) => l.tabs.some((t) => t.kind === "agent" && t.id === l.active)) || all.find((l) => l.tabs.some((t) => t.kind === "agent")) || all[0];
  const leaf = mkLeaf();
  return { root: splitLeaf(root, host.id, "row", leaf), leaf };
}
// Claude opening, switching or closing browser tabs. Never moves keyboard focus, so typing in the chat is not interrupted.
// For a project that is not on screen, its saved layout is edited so the tab is there when the user comes back.
relay.browser.onAgent(({ taskId, op, tabId, url, activate, near, keep }: { taskId: string; op: string; tabId: string; url?: string; activate?: boolean; near?: string | null; keep?: string }) => {
  const live = current()?.id === taskId && !!layout;
  let root: PaneNode | null = live ? layout : null;
  if (!live) {
    try {
      root = JSON.parse(localStorage.getItem(`relay.layout.${taskId}`) || "null");
    } catch {}
    if (!root) return;
  }
  // A pane showing the conversation in `keep` has a question the user still has to answer, so a page never covers it.
  const covers = (l: Leaf) => !!keep && l.tabs.some((t) => t.id === l.active && t.kind === "agent" && (t.conv || taskId) === keep);
  const browserLeaf = () => {
    const free = leaves(root!).filter((l) => !covers(l));
    return (near && free.find((l) => l.tabs.some((t) => t.id === near))) || free.find((l) => l.tabs.some((t) => t.kind === "browser" && t.id === l.active)) || free.find((l) => l.tabs.some((t) => t.kind === "browser")) || (keep ? free[0] : undefined);
  };
  if (op === "open") {
    if (leafOfTab(root!, tabId)) return;
    let l = browserLeaf();
    if (!l) {
      // No browser anywhere in the project: open it in a new pane beside the agent instead of covering it.
      const split = splitBesideAgent(root!);
      root = split.root;
      l = split.leaf;
      if (live) layout = root;
    }
    const at = near ? l.tabs.findIndex((t) => t.id === near) : -1;
    l.tabs.splice(at < 0 ? l.tabs.length : at + 1, 0, mkTab("browser", { id: tabId, url }));
    if (activate || !l.active) l.active = tabId;
    if (live) l.tabs.length === 1 ? render() : (renderTabs(l), showActive(l));
  } else if (op === "activate") {
    let l = leafOfTab(root!, tabId);
    if (!l || l.active === tabId) return;
    if (covers(l)) {
      const from = l;
      const tab = from.tabs.find((t) => t.id === tabId)!;
      from.tabs = from.tabs.filter((t) => t !== tab);
      l = browserLeaf();
      if (!l) {
        const split = splitBesideAgent(root!);
        root = split.root;
        l = split.leaf;
        if (live) layout = root;
      }
      l.tabs.push(tab);
      l.active = tabId;
      if (live) (render(), saveLayout());
      else localStorage.setItem(`relay.layout.${taskId}`, JSON.stringify(root));
      return;
    }
    l.active = tabId;
    if (live) (renderTabs(l), showActive(l));
  } else if (op === "drop") {
    // A server Relay started has stopped, so tabs on its address have nothing to show.
    const origin = url!.replace(/\/$/, "");
    const gone = (t: Tab) => t.kind === "browser" && `${(t.at || t.url || "").replace(/[?#].*$/, "")}/`.startsWith(`${origin}/`);
    const ids = leaves(root!).flatMap((l) => l.tabs.filter(gone).map((t) => t.id));
    if (!ids.length) return;
    if (live) return ids.forEach(closeTab);
    for (const l of leaves(root!)) {
      l.tabs = l.tabs.filter((t) => !gone(t));
      if (!l.tabs.some((t) => t.id === l.active)) l.active = l.tabs[0]?.id || null;
    }
  } else if (op === "close") {
    if (!leafOfTab(root!, tabId)) return;
    if (live) return closeTab(tabId);
    const l = leafOfTab(root!, tabId)!;
    l.tabs = l.tabs.filter((t) => t.id !== tabId);
    if (l.active === tabId) l.active = l.tabs[0]?.id || null;
  }
  if (live) saveLayout();
  else localStorage.setItem(`relay.layout.${taskId}`, JSON.stringify(root));
});
// A link opened from another app. Main has picked (or just created) the Home project for it.
relay.shell.onOpenUrl(async ({ taskId, url }: { taskId: string; url: string }) => {
  if (!tasks.some((t) => t.id === taskId)) tasks = (await relay.tasks.list()).tasks;
  if (current()?.id !== taskId) await selectTask(taskId);
  if (layout) openUrlTab(url);
});
relay.preview.onOpen(({ taskId, file }: any) => {
  if (current()?.id === taskId) openPreview(file, true);
});
document.addEventListener("relay:preview", (e) => openPreview((e as CustomEvent).detail.file));
// "New conversation" in a Claude tab: a new Claude tab next to it, with its own conversation.
document.addEventListener("relay:newagent", (e) => {
  const el = (e as CustomEvent).detail.el as HTMLElement;
  const from = [...views.entries()].find(([, v]) => v.el === el)?.[0];
  const l = (from && leafOfTab(layout!, from)) || findLeaf(layout!, targetLeaf());
  // A tab can hand over the conversation id it prepared, for example one continued from a side by side answer.
  const conv = (e as CustomEvent).detail.conv as string | undefined;
  if (l) addTab(l.id, mkTab("agent", { conv: conv && /^[a-z0-9]{1,12}$/.test(conv) ? conv : uid() }));
});
// Focuses the agent tab that holds a conversation, for links between a fork and its parent. Sets detail.found.
document.addEventListener("relay:openconv", (e) => {
  const detail = (e as CustomEvent).detail as { conv: string; found: boolean };
  const task = current();
  if (!layout || !task) return;
  for (const l of leaves(layout)) {
    const t = l.tabs.find((x) => x.kind === "agent" && (x.conv || task.id) === detail.conv);
    if (!t) continue;
    detail.found = true;
    activateTab(l.id, t.id);
    focusActive(l.id);
    return;
  }
});
// "History" in a Claude tab: pick an earlier Claude Code conversation from this project and continue it in a new tab.
let resumeBox: HTMLElement | null = null;
let resumeKey: ((e: KeyboardEvent) => void) | null = null;
function closeResume() {
  if (!resumeBox) return;
  resumeBox.remove();
  resumeBox = null;
  if (resumeKey) window.removeEventListener("keydown", resumeKey, true);
  resumeKey = null;
  setOverlay(false);
}
function ago(ms: number): string {
  const m = Math.max(1, Math.round((Date.now() - ms) / 60000));
  if (m < 60) return `${m}m ago`;
  if (m < 1440) return `${Math.round(m / 60)}h ago`;
  return `${Math.round(m / 1440)}d ago`;
}
document.addEventListener("relay:resume", async (e) => {
  const task = current();
  if (!task) return;
  const el = (e as CustomEvent).detail.el as HTMLElement;
  closeResume();
  const box = document.createElement("div");
  box.className = "overlay";
  box.innerHTML = `<div class="finder"><div class="resume-head">Continue a conversation in ${esc(task.name)}</div><div class="finder-list resume-list"><div class="resume-empty">Loading</div></div></div>`;
  box.onclick = (ev) => {
    if (ev.target === box) closeResume();
  };
  resumeKey = (ev) => {
    if (ev.key === "Escape") {
      ev.stopPropagation();
      closeResume();
    }
  };
  window.addEventListener("keydown", resumeKey, true);
  document.body.appendChild(box);
  resumeBox = box;
  setOverlay(true);
  const list = box.querySelector<HTMLElement>(".resume-list")!;
  const sessions: { id: string; mtime: number; title: string; turns: number }[] = await relay.agent.sessions(task.id);
  if (resumeBox !== box) return;
  if (!sessions.length) {
    list.innerHTML = `<div class="resume-empty">No earlier conversations in this folder yet.</div>`;
    return;
  }
  list.innerHTML = sessions.map((x) => `<div data-id="${x.id}"><span class="fl">${esc(x.title)}</span><span class="fs">${x.turns} ${x.turns === 1 ? "prompt" : "prompts"} · ${ago(x.mtime)}</span></div>`).join("");
  list.querySelectorAll<HTMLElement>("div[data-id]").forEach((row) => {
    row.onclick = async () => {
      const conv = uid();
      closeResume();
      if (!(await relay.agent.adopt(task.id, conv, row.dataset.id!))) return;
      const from = [...views.entries()].find(([, v]) => v.el === el)?.[0];
      const l = (from && leafOfTab(layout!, from)) || findLeaf(layout!, targetLeaf());
      if (l) addTab(l.id, mkTab("agent", { conv }));
    };
  });
});
// ---------- full-size viewer for images and diagrams from the transcript ----------
let lightbox: HTMLElement | null = null;
let lightboxKey: ((e: KeyboardEvent) => void) | null = null;
function closeLightbox() {
  if (!lightbox) return;
  lightbox.remove();
  lightbox = null;
  if (lightboxKey) window.removeEventListener("keydown", lightboxKey, true);
  lightboxKey = null;
  setOverlay(false);
}
document.addEventListener("relay:zoom", (e) => {
  const { src, node, url } = (e as CustomEvent).detail as { src?: string; node?: Node; url?: string };
  closeLightbox();
  const box = document.createElement("div");
  box.className = "overlay lightbox";
  const stage = document.createElement("div");
  stage.className = "lightbox-stage";
  if (node) stage.append(node);
  else if (src) {
    const img = document.createElement("img");
    img.src = src;
    // An SVG with only a viewBox has no natural size, so give it one.
    if (/^data:image\/svg|\.svg(\?|$)/i.test(src)) img.className = "vector";
    stage.append(img);
  }
  const bar = document.createElement("div");
  bar.className = "lightbox-bar";
  if (url) {
    const open = document.createElement("button");
    open.className = "pill";
    open.textContent = "Open in tab";
    open.onclick = () => {
      closeLightbox();
      openUrlTab(url);
    };
    bar.append(open);
  }
  const close = document.createElement("button");
  close.className = "pill";
  close.innerHTML = "Close <kbd>esc</kbd>";
  close.onclick = closeLightbox;
  bar.append(close);
  box.append(stage, bar);
  box.onclick = (ev) => {
    if (ev.target === box) closeLightbox();
  };
  document.body.append(box);
  lightbox = box;
  lightboxKey = (ev) => {
    if (ev.key !== "Escape") return;
    ev.preventDefault();
    ev.stopPropagation();
    closeLightbox();
  };
  window.addEventListener("keydown", lightboxKey, true);
  setOverlay(true);
});
document.addEventListener("relay:openurl", (e) => openUrlTab((e as CustomEvent).detail));
// A click in the Files tab: previewable files open as a preview, the rest in the editor, in another pane so the tree stays put.
document.addEventListener("relay:openfile", (e) => {
  const { file, el } = (e as CustomEvent).detail as { file: string; el: HTMLElement };
  if (!layout) return;
  const from = [...views.entries()].find(([, v]) => v.el === el)?.[0];
  const src = from ? leafOfTab(layout, from) : undefined;
  let dest = leaves(layout).find((l) => l.id !== src?.id);
  if (!dest && src) {
    dest = mkLeaf();
    layout = splitLeaf(layout, src.id, "row", dest);
    render();
  }
  if (!dest) return;
  if (previewable(file)) {
    const url = previewUrl(file);
    const ex = dest.tabs.find((t) => t.kind === "browser" && t.url === url);
    if (ex) activateTab(dest.id, ex.id);
    else addTab(dest.id, mkTab("browser", { url }));
  } else {
    const ex = dest.tabs.find((t) => t.kind === "editor" && t.file === file);
    if (ex) activateTab(dest.id, ex.id);
    else addTab(dest.id, mkTab("editor", { file }));
  }
  if (src) setFocus(src.id);
});
// Preview and Edit switch: replaces a preview tab with an editor tab for the same file, or back, in the same spot.
document.addEventListener("relay:swapview", (e) => {
  const { el, to, file } = (e as CustomEvent).detail as { el: HTMLElement; to: "edit" | "preview"; file: string };
  if (!layout) return;
  const tabId = [...views.entries()].find(([, v]) => v.el === el)?.[0];
  const l = tabId ? leafOfTab(layout, tabId) : undefined;
  if (!tabId || !l) return;
  const i = l.tabs.findIndex((t) => t.id === tabId);
  const next = to === "edit" ? mkTab("editor", { file }) : mkTab("browser", { url: previewUrl(file) });
  disposeView(tabId);
  l.tabs.splice(i, 1, next);
  l.active = next.id;
  renderTabs(l);
  showActive(l);
  focusActive(l.id);
  saveLayout();
});
function openFile(rel: string) {
  const task = current()!;
  const file = rel.startsWith("/") ? rel : `${task.cwd}/${rel}`;
  const lid = targetLeaf();
  const l = findLeaf(layout!, lid)!;
  const existing = l.tabs.find((t) => t.kind === "editor" && t.file === file);
  if (existing) activateTab(lid, existing.id);
  else addTab(lid, mkTab("editor", { file }));
}
finderInput.oninput = renderFinder;
finderInput.onkeydown = (e) => {
  if (e.key === "Escape") closeFinder();
  if (e.key === "Enter") pick(idx);
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    idx = Math.max(0, Math.min(items.length - 1, idx + (e.key === "ArrowDown" ? 1 : -1)));
    finderList.querySelectorAll("div").forEach((el, i) => el.classList.toggle("on", i === idx));
    finderList.querySelectorAll("div")[idx]?.scrollIntoView({ block: "nearest" });
  }
};
finder.onclick = (e) => {
  if (e.target === finder) closeFinder();
};
$("searchBtn").onclick = openFinder;
$("splitBtn").onclick = () => split("row");

const TV_ICON = '<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="12" height="8" rx="1.5"/><path d="M6 13.5h4"/></svg>';
const KEY_ICON = '<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="5.5" cy="8" r="3"/><path d="M8.5 8H14M12 8v2.5M14 8v2"/></svg>';
async function importPasswords() {
  const r = await relay.logins.import().catch((e: any) => ({ error: String(e.message || e).replace(/^Error invoking remote method '[^']+': Error: /, "") }));
  if (!r) return;
  toast(r.error ? r.error : `Imported ${r.added} passwords${r.updated ? `, updated ${r.updated}` : ""}. ${r.total} saved${r.encrypted ? ", encrypted with your keychain" : ""}. You can delete the CSV now.`);
}
function toast(msg: string) {
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 6000);
}

// Cmd+R reloads the focused browser tab, or the first browser tab, and never the shell.
function reloadFocusedBrowser() {
  if (!layout) return;
  const fl = focusedLeaf ? findLeaf(layout, focusedLeaf) : undefined;
  let v = fl?.active ? views.get(fl.active) : undefined;
  if (v?.kind !== "browser") v = [...views.values()].find((x) => x.kind === "browser" && x.el.isConnected);
  if (v?.kind === "browser") relay.browser.action((v as BrowserTab).slot, "reload");
}
relay.shell.onReload(() => reloadFocusedBrowser());

// ---------- git branch ----------
// The branch lives in the top bar, so it shows on every tab of the project, and the dropdown switches it.
const branchBtn = $("branchBtn");
const branchMenu = $("branchMenu");
let branchAnchor: HTMLElement | null = null;
async function refreshBranch() {
  const task = current();
  if (!task) {
    branchBtn.hidden = true;
    return;
  }
  const g = await relay.git.status(task.cwd);
  if (current()?.id !== task.id) return;
  branchBtn.hidden = !g;
  document.querySelectorAll<HTMLElement>(".cbranch").forEach((b) => {
    b.hidden = !g;
    if (g) b.querySelector(".cbranch-name")!.textContent = g.branch === "HEAD" ? "detached" : g.branch;
  });
  if (!g) return;
  $("branchName").textContent = g.branch === "HEAD" ? "detached" : g.branch;
  $("branchChg").textContent = g.changed ? `${g.changed}` : "";
  $("branchChg").title = g.changed ? `${g.changed} uncommitted change${g.changed === 1 ? "" : "s"}` : "";
}
function closeBranchMenu() {
  if (branchMenu.hidden) return;
  branchMenu.hidden = true;
  branchAnchor?.classList.remove("open");
  setOverlay(false);
}
async function openBranchMenu(anchor: HTMLElement = branchBtn) {
  const task = current();
  if (!task) return;
  const data = await relay.git.branches(task.cwd);
  if (!data) return;
  const r = anchor.getBoundingClientRect();
  branchMenu.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - 380))}px`;
  // From the composer at the bottom of the window the list opens upward.
  if (r.top > window.innerHeight / 2) {
    branchMenu.style.top = "auto";
    branchMenu.style.bottom = `${window.innerHeight - r.top + 6}px`;
  } else {
    branchMenu.style.bottom = "auto";
    branchMenu.style.top = `${r.bottom + 6}px`;
  }
  branchMenu.innerHTML = `<input class="bm-filter" placeholder="Find or create a branch" spellcheck="false"><div class="bm-list"></div><div class="bm-err" hidden></div>`;
  const input = branchMenu.querySelector<HTMLInputElement>(".bm-filter")!;
  const list = branchMenu.querySelector<HTMLElement>(".bm-list")!;
  const errEl = branchMenu.querySelector<HTMLElement>(".bm-err")!;
  const CHECK = '<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3.5 8.5l3 3 6-6.5"/></svg>';
  const draw = () => {
    const q = input.value.trim().toLowerCase();
    const row = (name: string, cur: boolean, remote: boolean) =>
      `<button type="button" class="bm${cur ? " cur" : ""}" data-name="${esc(name)}"><span class="ck">${cur ? CHECK : ""}</span><span>${esc(name)}</span>${remote ? '<span style="margin-left:auto;color:var(--mut);font-family:var(--sans)">origin</span>' : ""}</button>`;
    const local = data.local.filter((n: string) => !q || n.toLowerCase().includes(q));
    const remote = data.remote.filter((n: string) => !q || n.toLowerCase().includes(q)).slice(0, 40);
    const exact = [...data.local, ...data.remote].includes(input.value.trim());
    let html = "";
    if (local.length) html += `<div class="bm-head">Branches</div>` + local.map((n: string) => row(n, n === data.current, false)).join("");
    if (remote.length) html += `<div class="bm-head">On origin</div>` + remote.map((n: string) => row(n, false, true)).join("");
    if (q && !exact && !/\s/.test(q)) html += `<button type="button" class="bm new" data-new="${esc(input.value.trim())}">Create branch <b>${esc(input.value.trim())}</b> from ${esc(data.current)}</button>`;
    if (!html) html = `<div class="bm-head">No branches match</div>`;
    list.innerHTML = html;
  };
  const go = async (name: string, create: boolean) => {
    errEl.hidden = true;
    const res = await relay.git.switch(task.cwd, name, create);
    if (!res.ok) {
      errEl.textContent = res.error || "Could not switch branch.";
      errEl.hidden = false;
      return;
    }
    closeBranchMenu();
    refreshBranch();
  };
  list.onclick = (e) => {
    const b = (e.target as Element).closest<HTMLElement>("button");
    if (!b) return;
    if (b.dataset.new) go(b.dataset.new, true);
    else if (b.dataset.name && b.dataset.name !== data.current) go(b.dataset.name, false);
    else closeBranchMenu();
  };
  input.oninput = draw;
  input.onkeydown = (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const first = list.querySelector<HTMLElement>("button");
    if (first) first.click();
  };
  draw();
  branchMenu.hidden = false;
  anchor.classList.add("open");
  branchAnchor = anchor;
  setOverlay(true);
  input.focus();
}
branchBtn.onclick = () => (branchMenu.hidden ? openBranchMenu() : closeBranchMenu());
document.addEventListener("relay:branchmenu", (e) => {
  const anchor = (e as CustomEvent).detail.anchor as HTMLElement;
  if (!branchMenu.hidden) closeBranchMenu();
  else openBranchMenu(anchor);
});
document.addEventListener("relay:branchrefresh", () => refreshBranch());
// A small action menu any view can ask for, with a list of items (label, value, run and so on).
const popMenu = document.createElement("div");
popMenu.className = "menu";
popMenu.hidden = true;
document.body.appendChild(popMenu);
function closePopMenu() {
  if (popMenu.hidden) return;
  popMenu.hidden = true;
  setOverlay(false);
}
document.addEventListener("relay:menu", (e) => {
  type Item = { label: string; run?: () => void; value?: string; checked?: boolean; head?: boolean; meter?: number; tone?: "warn" | "hot"; note?: boolean };
  const { anchor, items, search } = (e as CustomEvent).detail as { anchor: HTMLElement; items: Item[]; search?: { placeholder: string; items: (q: string) => Item[] } };
  if (!popMenu.hidden) return closePopMenu();
  popMenu.innerHTML = "";
  popMenu.style.width = popMenu.style.minHeight = "";
  // With a search box the rows sit in their own scroller and are drawn again as you type.
  let list: HTMLElement = popMenu;
  let find: HTMLInputElement | undefined;
  if (search) {
    find = document.createElement("input");
    find.type = "search";
    find.className = "pm-find";
    find.placeholder = search.placeholder;
    find.spellcheck = false;
    list = document.createElement("div");
    list.className = "pm-list";
    popMenu.append(find, list);
    find.oninput = () => {
      list.innerHTML = "";
      search.items(find!.value).forEach(addRow);
      list.scrollTop = 0;
    };
    popMenu.onkeydown = (k) => {
      if (k.isComposing) return;
      const rows = [...list.querySelectorAll("button")];
      const at = rows.indexOf(document.activeElement as HTMLButtonElement);
      if (k.key === "ArrowDown") rows[Math.min(at + 1, rows.length - 1)]?.focus();
      else if (k.key === "ArrowUp") (at > 0 ? rows[at - 1] : find!).focus();
      else if (k.key === "Enter" && k.target === find) rows[0]?.click();
      else return;
      k.preventDefault();
    };
  } else popMenu.onkeydown = null;
  function addRow(it: Item) {
    if (it.head || it.value !== undefined || it.meter !== undefined) {
      const row = document.createElement("div");
      row.className = it.head ? "pm-head" : it.note ? "pm-row pm-note" : "pm-row";
      const l = document.createElement("span");
      l.textContent = it.label;
      row.appendChild(l);
      if (it.value !== undefined) {
        const v = document.createElement("span");
        v.className = "pm-val";
        v.textContent = it.value;
        row.appendChild(v);
      }
      if (it.meter !== undefined) {
        const m = document.createElement("div");
        m.className = it.tone ? `pm-meter ${it.tone}` : "pm-meter";
        const f = document.createElement("i");
        f.style.width = `${Math.max(0, Math.min(100, it.meter))}%`;
        m.appendChild(f);
        row.appendChild(m);
      }
      list.appendChild(row);
      return;
    }
    const b = document.createElement("button");
    b.type = "button";
    const mark = document.createElement("span");
    mark.className = "pm-check";
    mark.textContent = it.checked ? "\u2713" : "";
    const t = document.createElement("span");
    t.textContent = it.label;
    b.append(mark, t);
    b.onclick = () => {
      closePopMenu();
      it.run?.();
    };
    list.appendChild(b);
  }
  items.forEach(addRow);
  const r = anchor.getBoundingClientRect();
  popMenu.style.left = `${Math.max(8, r.left)}px`;
  // From the composer at the bottom of the window it opens upward; from the top bar, downward.
  if (r.top > window.innerHeight / 2) {
    popMenu.style.top = "auto";
    popMenu.style.bottom = `${window.innerHeight - r.top + 6}px`;
  } else {
    popMenu.style.bottom = "auto";
    popMenu.style.top = `${r.bottom + 6}px`;
  }
  popMenu.hidden = false;
  // Keep the menu on screen when its anchor sits near the right edge.
  popMenu.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - popMenu.offsetWidth - 8))}px`;
  // Hold the size so the search box does not move while the rows change.
  if (search) {
    popMenu.style.width = `${popMenu.offsetWidth}px`;
    popMenu.style.minHeight = `${popMenu.offsetHeight}px`;
  }
  setOverlay(true);
  if (find) find.focus();
  else (popMenu.querySelector("button") as HTMLButtonElement | null)?.focus();
});
window.addEventListener("focus", refreshBranch);
onAgentChange(refreshBranch);

// ---------- keys ----------
// A page that has keyboard focus swallows every key, so main forwards the shell shortcuts it sees
// there (cmd L, cmd T, cmd W and so on). The tab's pane becomes the focused one first, so the
// shortcut acts on the tab the user was typing in.
relay.browser.onKey(({ slot, key, shift, ctrl }: { slot: string; key: string; shift: boolean; ctrl?: boolean }) => {
  const i = slot.indexOf(":");
  if (!layout || slot.slice(0, i) !== activeId) return;
  const l = leafOfTab(layout, slot.slice(i + 1));
  if (l) setFocus(l.id);
  window.dispatchEvent(new KeyboardEvent("keydown", { key, metaKey: !ctrl, ctrlKey: !!ctrl, shiftKey: shift, bubbles: true, cancelable: true }));
});
window.addEventListener("keydown", (e) => {
  const meta = e.metaKey || e.ctrlKey;
  if (e.key === "Escape") {
    if (focusPage && !overlayOpen()) setFocusPage(null);
    closeFinder();
    closeNewTask();
    closeAddMenu();
    closeSwitcher();
    closeBranchMenu();
    closePopMenu();
    closeTabList();
    closeKeys();
    return;
  }
  if (meta && e.key === "/") return (e.preventDefault(), keysSheet.hidden ? openKeys() : closeKeys());
  if (e.ctrlKey && !e.metaKey && e.key === "Tab") return (e.preventDefault(), closeSwitcher(), cycleProject(e.shiftKey ? -1 : 1));
  if (meta && e.key === "p" && !e.shiftKey) return (e.preventDefault(), switcher.hidden ? openSwitcher() : closeSwitcher());
  if (!meta || !layout) {
    if (meta && (e.key === "n" || e.key === "o")) (e.preventDefault(), openNewTask());
    return;
  }
  const fl = focusedLeaf ? findLeaf(layout, focusedLeaf) : undefined;
  const fv = fl?.active ? views.get(fl.active) : undefined;
  const k = e.key;
  if (k === "b" && !e.shiftKey) (e.preventDefault(), toggleRail());
  else if ((k === "B" || k === "b") && e.shiftKey) (e.preventDefault(), toggleTopAutoHide());
  else if ((k === "F" || k === "f") && e.shiftKey) (e.preventDefault(), toggleFocusPage());
  else if (k === "\\" && !e.shiftKey) (e.preventDefault(), toggleTuck());
  else if ((k === "A" || k === "a") && e.shiftKey) (e.preventDefault(), focusedLeaf && openTabList(focusedLeaf));
  else if (k === "k" && !e.shiftKey) (e.preventDefault(), openFinder());
  else if (k === "j" && !e.shiftKey) (e.preventDefault(), nextNeed());
  else if (k === "o" || (k === "n" && e.shiftKey)) (e.preventDefault(), openNewTask());
  else if (k === "s") (e.preventDefault(), (fv as EditorTab)?.save?.());
  else if (k === "d" && !e.shiftKey) (e.preventDefault(), split("row"));
  else if (k === "D" || (k === "d" && e.shiftKey)) (e.preventDefault(), split("col"));
  else if (k === "w") (e.preventDefault(), closeFocused());
  else if (k === "r" && !e.shiftKey) (e.preventDefault(), reloadFocusedBrowser());
  else if (k === "C" || (k === "c" && e.shiftKey)) (e.preventDefault(), toggleInspect());
  else if (k === "t") (e.preventDefault(), addTab(targetLeaf(), mkTab("browser", { url: "relay://start" })));
  else if (k === "l") {
    e.preventDefault();
    if (fv?.kind === "browser") (fv as BrowserTab).focusUrl();
    else {
      const b = [...views.entries()].find(([, v]) => v.kind === "browser" && v.el.isConnected);
      if (b) {
        const l = leafOfTab(layout, b[0]);
        if (l) (setFocus(l.id), (b[1] as BrowserTab).focusUrl());
      }
    }
  } else if (k === "1" || k === "2" || k === "3" || k === "4") {
    e.preventDefault();
    const kind = (["browser", "agent", "terminal", "files"] as Kind[])[Number(k) - 1];
    pickKind(targetLeaf(), kind);
  } else if (k === "[" || k === "]") {
    e.preventDefault();
    if (e.shiftKey || !fl || fl.tabs.length < 2) {
      const ls = leaves(layout);
      const i = ls.findIndex((l) => l.id === focusedLeaf);
      focusActive(ls[(i + (k === "]" ? 1 : ls.length - 1)) % ls.length].id);
    } else {
      const i = fl.tabs.findIndex((t) => t.id === fl.active);
      activateTab(fl.id, fl.tabs[(i + (k === "]" ? 1 : fl.tabs.length - 1)) % fl.tabs.length].id);
    }
  } else if (k === "0") {
    e.preventDefault();
    const task = current();
    if (task) {
      for (const l of leaves(layout)) for (const t of l.tabs) disposeView(t.id);
      layout = defaultLayout(task.url);
      render();
    }
  }
});
document.addEventListener("mousedown", (e) => {
  const t = e.target as HTMLElement;
  if (!menu.hidden && !menu.contains(t)) closeAddMenu();
  if (!branchMenu.hidden && !branchMenu.contains(t) && !branchAnchor?.contains(t)) closeBranchMenu();
  if (!popMenu.hidden && !popMenu.contains(t) && !t.closest(".cplus")) closePopMenu();
  if (!tabList.hidden && !tabList.contains(t) && !t.closest(".tab-all")) closeTabList();
  if (!switcher.hidden && !switcher.contains(t) && !$("projBtn").contains(t)) closeSwitcher();
});

// ---------- element picks from the browser go to Claude ----------
onPick((slot, pick) => {
  if (!pick || !layout || !activeId || !slot.startsWith(`${activeId}:`)) return;
  let agentTabId = leaves(layout).flatMap((l) => l.tabs).find((t) => t.kind === "agent")?.id;
  if (!agentTabId) {
    const browserLeaf = leaves(layout).find((l) => l.tabs.some((t) => t.kind === "browser" && `${activeId}:${t.id}` === slot));
    const other = leaves(layout).find((l) => l.id !== browserLeaf?.id);
    const t = mkTab("agent");
    if (other) addTab(other.id, t);
    else {
      const created = mkLeaf([t]);
      layout = splitLeaf(layout, browserLeaf!.id, "row", created);
      render();
    }
    agentTabId = t.id;
  }
  const l = leafOfTab(layout, agentTabId)!;
  if (focusPage && focusPage !== l.id) setFocusPage(null);
  if (l.tucked) (l.active = agentTabId, setTucked(l.id, false));
  if (l.active !== agentTabId) activateTab(l.id, agentTabId);
  (viewFor(l.tabs.find((t) => t.id === agentTabId)!) as AgentTab).setSelection(pick);
  setFocus(l.id);
});
function toggleInspect() {
  const b = ([...views.values()].find((v) => v.kind === "browser" && v.el.isConnected && (v as BrowserTab).inspecting) as BrowserTab | undefined) || focusedBrowser();
  b?.setInspecting(!b.inspecting);
}
// The browser in the focused pane, or else any visible one.
function focusedBrowser(): BrowserTab | undefined {
  return ((focusedLeaf && layout && (() => { const l = findLeaf(layout, focusedLeaf); const v = l?.active && views.get(l.active); return v && v.kind === "browser" ? v : undefined; })()) ||
    [...views.values()].find((v) => v.kind === "browser" && v.el.isConnected)) as BrowserTab | undefined;
}

// ---------- status ----------
setInterval(async () => {
  const s = await relay.sys.stats();
  $("stMem").textContent = `${Math.round(s.rss / 1048576)} MB`;
  renderProjects();
}, 3000);

// ---------- time today, the chip at the foot of the rail ----------
async function renderTimeChip() {
  const t = await relay.time.today();
  if (!t) return;
  const m = Math.round(t.total / 60000);
  $("timeToday").textContent = m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
  // The bar spans 08:00 to 20:00, stretched to cover anything earlier or later.
  const d0 = new Date(); d0.setHours(0, 0, 0, 0);
  const H = 3600000;
  let lo = 8, hi = 20;
  for (const g of t.segs as { s: number; e: number; c: number }[]) { lo = Math.min(lo, Math.floor((g.s - d0.getTime()) / H)); hi = Math.max(hi, Math.ceil((g.e - d0.getTime()) / H)); }
  const span = (hi - lo) * H, x0 = d0.getTime() + lo * H;
  $("timeBar").innerHTML = (t.segs as { s: number; e: number; c: number }[])
    .map((g) => `<i style="left:${((g.s - x0) / span) * 100}%;width:${Math.max(0.6, ((g.e - g.s) / span) * 100)}%;background:var(--t${g.c < 8 ? g.c : "x"})"></i>`)
    .join("");
}
$("timeChip").onclick = () => layout && openUrlTab("relay://time");
renderTimeChip();
setInterval(renderTimeChip, 30000);

// ---------- boot ----------
(async () => {
  const state = await relay.tasks.list();
  tasks = state.tasks;
  await selectTask(state.activeTaskId && tasks.some((t: Task) => t.id === state.activeTaskId) ? state.activeTaskId : tasks[0]?.id || null);
  relay.shell.ready();
})();

// Collapsing the project sidebar gives the panes the full window width. The native browser views follow through their resize observers.
function toggleRail(force?: boolean) {
  const shell = document.getElementById("shell")!;
  const hide = force ?? !shell.classList.contains("rail-hidden");
  shell.classList.toggle("rail-hidden", hide);
  document.getElementById("sideBtn")!.title = hide ? "Show the sidebar (cmd B)" : "Hide the sidebar (cmd B)";
  try {
    localStorage.setItem("relay.rail", hide ? "hidden" : "shown");
  } catch {}
  queueMicrotask(applyTop);
}

// ---------- auto-hiding top bar ----------
// The bar collapses to a thin strip and the panes take its height. Pointing at the strip brings it back.
// It pushes the panes rather than covering them, because native browser views would draw over it.
let topAutoHide = localStorage.getItem("relay.topAutoHide") !== "off";
let topPeek = false;
// In macOS full screen, pointing at the top edge also slides the system menu bar down over the first ~60px,
// covering the bar. So there the bar stays while the pointer is anywhere in this many pixels from the top,
// letting the person move down past the menu bar, see the bar, and go back up to it.
const FULLSCREEN_TOP_ZONE = 110;
// How close to the top the pointer has to come in full screen to open the bar.
const FULLSCREEN_REVEAL_ZONE = 22;
let fullscreen = false;
let topHideTimer: any = 0;
function applyTop() {
  const shell = document.getElementById("shell")!;
  shell.classList.toggle("autohide", topAutoHide);
  shell.classList.toggle("peek", topAutoHide && topPeek);
  const collapsed = topAutoHide && !topPeek;
  shell.classList.toggle("fullscreen", fullscreen);
  if (!fullscreen) relay.sys.windowButtons(!(collapsed && shell.classList.contains("rail-hidden")));
  const pin = document.getElementById("topPinBtn")!;
  pin.classList.toggle("on", topAutoHide);
  pin.title = topAutoHide ? "Keep this bar shown (cmd shift B)" : "Hide this bar automatically (cmd shift B)";
}
function showTop() {
  clearTimeout(topHideTimer);
  if (topPeek) return;
  topPeek = true;
  applyTop();
}
// Stays while the pointer is on it, while one of its menus is open, or while typing in it.
function hideTopSoon(ms = 450) {
  clearTimeout(topHideTimer);
  topHideTimer = setTimeout(async () => {
    const top = document.querySelector<HTMLElement>(".top")!;
    if (!topAutoHide || !topPeek || overlayOpen() || top.querySelector("input:focus")) return;
    // The open bar is a window drag region, and macOS sends the page no pointer events over drag regions,
    // so :hover and mouseleave are wrong there. Ask for the real cursor and keep checking while it is on the bar.
    const p = await relay.sys.cursor();
    const r = top.getBoundingClientRect();
    if (top.matches(":hover") || (p && p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom)) return hideTopSoon(250);
    if (fullscreen) {
      const y = await relay.sys.cursorY();
      if (y !== null && y < FULLSCREEN_TOP_ZONE) return hideTopSoon(250);
    }
    topPeek = false;
    applyTop();
  }, ms);
}
function toggleTopAutoHide(force?: boolean) {
  topAutoHide = force ?? !topAutoHide;
  localStorage.setItem("relay.topAutoHide", topAutoHide ? "on" : "off");
  // Turning it on from the bar itself keeps the bar until the pointer leaves.
  topPeek = topAutoHide && document.querySelector(".top")!.matches(":hover");
  applyTop();
}
{
  const top = document.querySelector<HTMLElement>(".top")!;
  top.addEventListener("mouseenter", () => topAutoHide && showTop());
  top.addEventListener("mouseleave", () => hideTopSoon());
  onOverlayChange(() => { if (!overlayOpen() && topPeek) hideTopSoon(); });
  document.getElementById("topPinBtn")!.onclick = () => toggleTopAutoHide();
  // In full screen the system menu bar sits over the top edge, so the strip may never see the pointer.
  // There Relay watches the real cursor instead, a few times a second, only while the bar is hidden.
  let fsPoll: any = 0;
  relay.sys.onFullscreen((on: boolean) => {
    fullscreen = !!on;
    clearInterval(fsPoll);
    if (fullscreen) {
      // The zone is a little deeper than the strip, so the bar answers before the pointer reaches the
      // screen edge, where macOS would slide its own menu bar and window buttons down. Two samples in a
      // row are needed, so a pointer just passing over the top of a page does not open it.
      let hits = 0;
      fsPoll = setInterval(async () => {
        if (!topAutoHide || topPeek || !document.hasFocus()) return void (hits = 0);
        const y = await relay.sys.cursorY();
        hits = y !== null && y <= FULLSCREEN_REVEAL_ZONE ? hits + 1 : 0;
        if (hits >= 2) (hits = 0, showTop(), hideTopSoon(1200));
      }, 70);
    }
    // Leaving full screen also puts the window buttons back to what the windowed layout wants.
    applyTop();
  });
  applyTop();
}
document.getElementById("sideBtn")!.onclick = () => toggleRail();
try {
  if (localStorage.getItem("relay.rail") === "hidden") toggleRail(true);
} catch {}
{
  const btn = document.getElementById("themeBtn")!;
  const label = () => (btn.title = `Theme: ${themeMode()} (click to change)`);
  label();
  btn.onclick = () => {
    cycleTheme();
    label();
  };
}
