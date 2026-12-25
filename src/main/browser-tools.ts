// Tools Claude can call to act inside Relay's own browser tab. Exposed to the Claude Code CLI over MCP.
import { WebContentsView } from "electron";
import { readAsk } from "./ask";
import * as http from "node:http";
import { randomBytes } from "node:crypto";

export type ToolResult = { content: { type: "text"; text: string }[] | { type: "image"; data: string; mimeType: string }[] | any[]; isError?: boolean };
export type Target = { view: WebContentsView; bounds: Electron.Rectangle; consoleLog: string[]; slotKey: string };

const locator = { ref: { type: "integer", description: "Element ref from browser_snapshot" }, selector: { type: "string", description: "CSS selector" } };

export const TOOL_DEFS = [
  { name: "browser_snapshot", description: "Look at the current page as a compact accessibility tree: URL, title, headings, landmarks, text, and every interactive element with a stable [ref] number, its role, name, state (checked, disabled, expanded, value) and center coordinates. Elements scrolled out of view are included and marked. Refs stay valid until the element leaves the page. Call this first; after that, actions report what changed so you rarely need to call it again.", inputSchema: { type: "object", properties: { interactive_only: { type: "boolean", description: "Only list interactive elements, no text or headings" }, scope: { type: "string", description: "CSS selector; only snapshot inside this element" } } } },
  { name: "browser_screenshot", description: "Screenshot of the current page as an image, sized to the CSS viewport so pixel coordinates in the image equal coordinates for browser_click_at. Use for canvas apps (Figma, maps, editors) where the DOM snapshot shows little, or to check visual layout.", inputSchema: { type: "object", properties: {} } },
  { name: "browser_text", description: "The full visible text of the page (up to 40k characters). Use to read an article, docs, or long content the snapshot truncates.", inputSchema: { type: "object", properties: { scope: { type: "string", description: "CSS selector to read from" } } } },
  { name: "browser_click", description: "Click an element by ref from browser_snapshot, by CSS selector, or by its visible text. Waits for the page to settle and reports what changed.", inputSchema: { type: "object", properties: { ...locator, text: { type: "string", description: "Visible text of the element" }, double: { type: "boolean" }, button: { type: "string", enum: ["left", "right", "middle"] } } } },
  { name: "browser_click_at", description: "Click at viewport coordinates (CSS pixels). Use with browser_screenshot for canvas apps.", inputSchema: { type: "object", properties: { x: { type: "number" }, y: { type: "number" }, double: { type: "boolean" }, button: { type: "string", enum: ["left", "right", "middle"] } }, required: ["x", "y"] } },
  { name: "browser_type", description: "Type text into the focused element, or into an element given by ref or selector (it is clicked first). Typing is real keyboard input, so it works in canvas apps and rich editors. Set clear to replace existing content and submit to press Enter afterwards.", inputSchema: { type: "object", properties: { text: { type: "string" }, ...locator, clear: { type: "boolean" }, submit: { type: "boolean" } }, required: ["text"] } },
  { name: "browser_fill", description: "Fill several form fields in one call. Each field is a ref or selector plus a value. Text inputs are cleared and retyped, selects pick the option by value or label, checkboxes and radios are set to true or false.", inputSchema: { type: "object", properties: { fields: { type: "array", items: { type: "object", properties: { ...locator, value: { description: "Text, option value or label, or true/false for checkboxes" } } } } }, required: ["fields"] } },
  { name: "browser_select", description: "Choose an option in a native <select> by option value or visible label. For custom dropdowns, click them and then click the option instead.", inputSchema: { type: "object", properties: { ...locator, value: { type: "string" } }, required: ["value"] } },
  { name: "browser_hover", description: "Move the mouse over an element (ref, selector) or a point, to open menus and tooltips.", inputSchema: { type: "object", properties: { ...locator, x: { type: "number" }, y: { type: "number" } } } },
  { name: "browser_drag", description: "Drag from one element or point to another with the mouse.", inputSchema: { type: "object", properties: { from_ref: { type: "integer" }, from_selector: { type: "string" }, from_x: { type: "number" }, from_y: { type: "number" }, to_ref: { type: "integer" }, to_selector: { type: "string" }, to_x: { type: "number" }, to_y: { type: "number" } } } },
  { name: "browser_upload", description: "Attach local files. Give a file input (ref or selector), or the button that opens the file picker; the picker is answered with these paths.", inputSchema: { type: "object", properties: { ...locator, paths: { type: "array", items: { type: "string" }, description: "Absolute file paths" } }, required: ["paths"] } },
  { name: "browser_press", description: "Press a key or shortcut, like Enter, Escape, Tab, ArrowDown, Cmd+K, Shift+A, Cmd+Shift+P.", inputSchema: { type: "object", properties: { key: { type: "string" } }, required: ["key"] } },
  { name: "browser_scroll", description: "Scroll the page, or the element under a point or given by ref, by dy and dx pixels (positive dy scrolls down). Or pass a ref alone to scroll that element into view.", inputSchema: { type: "object", properties: { dy: { type: "number" }, dx: { type: "number" }, x: { type: "number" }, y: { type: "number" }, ref: { type: "integer" } } } },
  { name: "browser_navigate", description: "Go to a URL in the current tab and wait for it to load.", inputSchema: { type: "object", properties: { url: { type: "string" } }, required: ["url"] } },
  { name: "browser_back", description: "Go back one page.", inputSchema: { type: "object", properties: {} } },
  { name: "browser_wait", description: "Wait for a number of milliseconds, until a CSS selector appears, or until some text appears on the page (up to 15 seconds).", inputSchema: { type: "object", properties: { ms: { type: "number" }, selector: { type: "string" }, text: { type: "string" } } } },
  { name: "browser_eval", description: "Run JavaScript in the page and return the result as JSON. Use to read state the snapshot does not show.", inputSchema: { type: "object", properties: { code: { type: "string" } }, required: ["code"] } },
  { name: "open_preview", description: "Open a file you made in a new Relay tab so the user sees it right away: a design canvas (.design.json), a page (.html), a document (.md), an image (.svg, .png, .jpg, .gif, .webp), a PDF, or a video (.mp4, .mov, .webm). Give an absolute path or one relative to the project. The tab reloads by itself when you change the file, so after editing you do not need to call this again. Call it after every create or edit of a design; if the file is already open it focuses that tab instead of opening another.", inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } },
  { name: "browser_tabs", description: "List this project's browser tabs with their id, title and URL, and which one the browser tools act on (marked *).", inputSchema: { type: "object", properties: {} } },
  { name: "browser_new_tab", description: "Open a URL in a new Relay browser tab next to the current one, in the same window, keeping the current tab as it is. The new tab becomes the one browser tools act on, unless background is true. Use it to compare pages, follow a link without losing your place, or work on two sites at once.", inputSchema: { type: "object", properties: { url: { type: "string" }, background: { type: "boolean", description: "Open without switching to it" } }, required: ["url"] } },
  { name: "browser_switch_tab", description: "Make a tab active by id from browser_tabs. Later browser tools act on it and the user sees it.", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
  { name: "browser_close_tab", description: "Close a tab by id from browser_tabs. Only close tabs you opened, unless the user asks.", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
  { name: "browser_console", description: "Recent console messages, page errors and dialogs from the page.", inputSchema: { type: "object", properties: {} } },
];
// Actions that change the page can hand back a screenshot of the result in the same call, saving a round trip.
const SHOT_AFTER = new Set(["browser_navigate", "browser_click", "browser_click_at", "browser_type", "browser_fill", "browser_select", "browser_press", "browser_scroll", "browser_drag", "browser_back"]);
for (const d of TOOL_DEFS as any[]) if (SHOT_AFTER.has(d.name)) d.inputSchema.properties.screenshot = { type: "boolean", description: "Also return a screenshot of the page after the action, instead of calling browser_screenshot next" };


const text = (t: string): ToolResult => ({ content: [{ type: "text", text: t }] });
const err = (t: string): ToolResult => ({ content: [{ type: "text", text: t }], isError: true });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------- page scripts ----------
// Everything injected must be self contained and framework free.

// Installed once per document: stable element refs and a mutation clock used to detect when the page has settled.
const INSTALL = `(() => {
  if (!window.__relayRefs) { window.__relayRefs = []; window.__relayRefOf = new WeakMap(); }
  if (!window.__relayMut) {
    window.__relayMut = Date.now();
    try { new MutationObserver(() => { window.__relayMut = Date.now(); }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true }); } catch (e) {}
  }
  return true;
})()`;

const SNAPSHOT = `((opts) => {
  const refs = window.__relayRefs, refOf = window.__relayRefOf;
  const refFor = (e) => { let n = refOf.get(e); if (n == null) { n = refs.length; refs.push(e); refOf.set(e, n); } return n; };
  const MAX_NODES = 900, MAX_CHARS = 16000;
  const out = []; let nodes = 0, truncated = false;
  const clean = (s) => (s || "").replace(/\\s+/g, " ").trim();
  const q = (s, n) => JSON.stringify(clean(s).slice(0, n || 80));
  const LAND = { nav: "navigation", main: "main", header: "banner", footer: "contentinfo", aside: "complementary", form: "form", dialog: "dialog", table: "table", section: "section", article: "article", ul: "list", ol: "list", fieldset: "group", details: "details" };
  const roleOf = (e) => {
    const t = e.tagName.toLowerCase(); const r = e.getAttribute("role"); if (r) return r;
    if (t === "a") return e.hasAttribute("href") ? "link" : null;
    if (t === "button" || t === "summary") return "button";
    if (t === "input") { const ty = (e.type || "text").toLowerCase(); if (ty === "hidden") return null; if (ty === "checkbox" || ty === "radio") return ty; if (ty === "range") return "slider"; if (ty === "file") return "file"; if (ty === "submit" || ty === "button" || ty === "reset" || ty === "image") return "button"; return "textbox"; }
    if (t === "select") return "combobox"; if (t === "textarea") return "textbox";
    if (e.isContentEditable && (!e.parentElement || !e.parentElement.isContentEditable)) return "textbox";
    if (t === "option") return "option"; if (t === "img") return "img"; if (/^h[1-6]$/.test(t)) return "heading";
    if (e.hasAttribute("onclick") || (e.hasAttribute("tabindex") && e.getAttribute("tabindex") !== "-1")) return "clickable";
    return LAND[t] || null;
  };
  const INTERACTIVE = /^(link|button|textbox|checkbox|radio|slider|file|combobox|listbox|option|tab|menuitem|menuitemcheckbox|menuitemradio|switch|searchbox|spinbutton|clickable|treeitem)$/;
  const labelOf = (e) => {
    const by = e.getAttribute("aria-labelledby"); if (by) { const t = by.split(/\\s+/).map((i) => { const x = e.ownerDocument.getElementById(i); return x ? x.innerText || x.textContent : ""; }).join(" "); if (clean(t)) return t; }
    const al = e.getAttribute("aria-label"); if (al) return al;
    if (e.labels && e.labels.length) { const lt = clean(e.labels[0].innerText || e.labels[0].textContent); const own = clean(e.innerText || ""); const cut = own && lt.includes(own) ? lt.replace(own, " ") : lt; if (clean(cut)) return cut; }
    const ph = e.getAttribute("placeholder"); if (ph) return ph;
    const tt = e.getAttribute("title"); if (tt) return tt;
    const alt = e.getAttribute("alt"); if (alt) return alt;
    const t = e.tagName.toLowerCase();
    if (t === "input" && e.value && /^(submit|button|reset)$/.test(e.type)) return e.value;
    const txt = e.innerText != null ? e.innerText : e.textContent; if (clean(txt)) return txt;
    const img = e.querySelector && e.querySelector("img[alt],svg[aria-label],[title]"); if (img) return img.getAttribute("alt") || img.getAttribute("aria-label") || img.getAttribute("title");
    return e.getAttribute("name") || e.id || "";
  };
  const visible = (e) => { try { if (e.checkVisibility && !e.checkVisibility({ visibilityProperty: true, contentVisibilityAuto: true })) return false; } catch (x) {} const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1; };
  const offsetOf = (win) => { let x = 0, y = 0; try { while (win && win !== win.top && win.frameElement) { const r = win.frameElement.getBoundingClientRect(); x += r.left; y += r.top; win = win.parent; } } catch (e) {} return { x, y }; };
  const stateOf = (e, role) => {
    const s = []; const t = e.tagName.toLowerCase();
    if (e.disabled || e.getAttribute("aria-disabled") === "true") s.push("disabled");
    if (role === "checkbox" || role === "radio" || role === "switch" || role === "menuitemcheckbox" || role === "menuitemradio") { const c = e.checked != null && t === "input" ? e.checked : e.getAttribute("aria-checked") === "true"; s.push(c ? "checked" : "unchecked"); }
    const ex = e.getAttribute("aria-expanded"); if (ex) s.push(ex === "true" ? "expanded" : "collapsed");
    const se = e.getAttribute("aria-selected"); if (se === "true" || (t === "option" && e.selected)) s.push("selected");
    const pr = e.getAttribute("aria-pressed"); if (pr) s.push(pr === "true" ? "pressed" : "unpressed");
    if (e.required || e.getAttribute("aria-required") === "true") s.push("required");
    if (e.getAttribute("aria-current")) s.push("current");
    if (e.readOnly) s.push("readonly");
    if (t === "select") { const o = e.selectedOptions && e.selectedOptions[0]; s.push("value=" + q(o ? o.textContent : e.value, 40) + " (" + e.options.length + " options)"); }
    else if (t === "input" || t === "textarea") { if (e.type === "password") { if (e.value) s.push("value=(filled)"); } else if (e.value && role === "textbox") s.push("value=" + q(e.value, 60)); }
    else if (role === "textbox" && e.isContentEditable) { const v = clean(e.innerText); if (v) s.push("value=" + q(v, 60)); }
    if (role === "slider") s.push("value=" + (e.value != null ? e.value : e.getAttribute("aria-valuenow")));
    if (role === "link") { const h = e.getAttribute("href") || ""; if (h && !h.startsWith("javascript:") && h !== "#") s.push("href=" + q(h, 60)); }
    if (role === "heading") { const m = /^h([1-6])$/.exec(t); if (m) s.push("level=" + m[1]); }
    if (role === "textbox" && t === "input" && e.type && e.type !== "text") s.push("type=" + e.type);
    return s;
  };
  const push = (line) => { out.push(line); nodes++; };
  const textBuf = [];
  const flushText = (depth) => { if (textBuf.length) { const s = clean(textBuf.join(" ")); if (s) push("  ".repeat(depth) + "text " + JSON.stringify(s.slice(0, 300))); textBuf.length = 0; } };
  const io = opts.interactiveOnly;
  const walk = (node, depth, win, skipText) => {
    if (nodes >= MAX_NODES) { truncated = true; return; }
    if (node.nodeType === 3) { if (!io && !skipText) { const s = node.nodeValue; if (s && s.trim()) textBuf.push(s); } return; }
    if (node.nodeType !== 1 && node.nodeType !== 11 && node.nodeType !== 9) return;
    if (node.nodeType === 1) {
      const e = node; const t = e.tagName.toLowerCase();
      if (t === "script" || t === "style" || t === "noscript" || t === "template" || t === "svg" || t === "path" || t === "meta" || t === "link" || t === "head") return;
      if (e.getAttribute("aria-hidden") === "true") return;
      if (t === "iframe" || t === "frame") { try { const d = e.contentDocument; if (d && visible(e)) { flushText(depth); push("  ".repeat(depth) + "iframe " + q(e.title || e.name || e.src, 60)); walk(d.body || d, depth + 1, e.contentWindow, skipText); } else if (visible(e)) { flushText(depth); push("  ".repeat(depth) + "iframe " + q(e.src, 60) + " (cross origin, use browser_click_at)"); } } catch (x) { flushText(depth); push("  ".repeat(depth) + "iframe " + q(e.src, 60) + " (cross origin, use browser_click_at)"); } return; }
      if (!visible(e)) { if (t !== "option" && t !== "details") return; }
      const role = roleOf(e);
      const interactive = role && INTERACTIVE.test(role);
      if (interactive) {
        flushText(depth);
        const r = e.getBoundingClientRect(); const o = offsetOf(win);
        const cx = Math.round(o.x + r.left + r.width / 2), cy = Math.round(o.y + r.top + r.height / 2);
        const vw = window.innerWidth, vh = window.innerHeight;
        const where = cy < 0 ? " (above)" : cy > vh ? " (below)" : cx < 0 || cx > vw ? " (offscreen)" : "";
        push("  ".repeat(depth) + "[" + refFor(e) + "] " + role + " " + q(labelOf(e)) + (stateOf(e, role).length ? " " + stateOf(e, role).join(" ") : "") + " @" + cx + "," + cy + where);
        if (t === "select" && e.options.length <= 30) { for (const op of e.options) push("  ".repeat(depth + 1) + "option " + q(op.textContent, 50) + (op.value !== op.textContent ? " value=" + q(op.value, 30) : "") + (op.selected ? " selected" : "")); }
        if (!/^(clickable|listbox|treeitem|tab|menuitem)$/.test(role)) return;
      } else if (role === "heading") { flushText(depth); push("  ".repeat(depth) + "heading " + q(labelOf(e), 120) + " " + stateOf(e, role).join(" ")); return; }
      else if (role === "img") { if (!io) { flushText(depth); const a = e.getAttribute("alt"); if (a) push("  ".repeat(depth) + "img " + q(a)); } return; }
      else if (role && !io) { flushText(depth); const nm = e.getAttribute("aria-label") || e.getAttribute("aria-labelledby") ? labelOf(e) : ""; push("  ".repeat(depth) + role + (nm ? " " + q(nm) : "")); depth++; }
      else if (role && io && (role === "dialog" || role === "navigation" || role === "main" || role === "form")) { push("  ".repeat(depth) + role); depth++; }
      if (t === "tr" && !io) { flushText(depth); const cells = [...e.children].map((c) => clean(c.innerText || c.textContent).slice(0, 40)); if (!e.querySelector("a,button,input,select,textarea,[role]")) { push("  ".repeat(depth) + "row " + cells.join(" | ").slice(0, 300)); return; } }
      const st = skipText || (t === "label" && !!e.querySelector("input,select,textarea"));
      if (e.shadowRoot) walk(e.shadowRoot, depth, win, st);
      for (const c of e.childNodes) walk(c, depth, win, st);
      if (role && !interactive && role !== "heading" && role !== "img") flushText(depth);
      return;
    }
    for (const c of node.childNodes) walk(c, depth, win, skipText);
  };
  let root = document.body || document.documentElement;
  if (opts.scope) { root = document.querySelector(opts.scope); if (!root) return { error: "No element matches scope " + opts.scope }; }
  walk(root, 0, window);
  flushText(0);
  let s = out.join("\\n"); if (s.length > MAX_CHARS) { s = s.slice(0, MAX_CHARS) + "\\n... (truncated; use scope or interactive_only to narrow)"; } else if (truncated) s += "\\n... (truncated; use scope or interactive_only to narrow)";
  const sc = document.scrollingElement || document.documentElement;
  return { url: location.href, title: document.title, viewport: { w: innerWidth, h: innerHeight }, scroll: { y: Math.round(sc.scrollTop), max: Math.max(0, sc.scrollHeight - innerHeight) }, tree: s, lines: out };
})`;

// Resolve a ref or selector to an element expression usable inside page scripts.
function findExpr(args: { ref?: number; selector?: string; text?: string }): string {
  return `(() => {
    let e = null;
    ${args.ref != null ? `e = (window.__relayRefs || [])[${Number(args.ref)}]; if (e && !e.isConnected) e = null;` : ""}
    ${args.selector ? `if (!e) { const sel = ${JSON.stringify(args.selector)}; const deep = (root) => { let f = null; try { f = root.querySelector(sel); } catch (x) {} if (f) return f; for (const el of root.querySelectorAll("*")) { if (el.shadowRoot) { f = deep(el.shadowRoot); if (f) return f; } } return null; }; e = deep(document); }` : ""}
    ${args.text ? `if (!e) { const t = ${JSON.stringify(args.text)}.trim().toLowerCase(); const all = [...document.querySelectorAll('a,button,[role=button],[role=link],[role=tab],[role=menuitem],[role=option],[role=treeitem],label,summary,li,span,div,p,h1,h2,h3,td,th')]; const txt = (x) => (x.innerText || x.textContent || "").trim().toLowerCase(); e = all.find((x) => x.children.length < 6 && txt(x) === t) || all.find((x) => x.children.length < 6 && txt(x).includes(t)); }` : ""}
    return e;
  })()`;
}
function centerExpr(args: { ref?: number; selector?: string; text?: string }): string {
  return `(() => {
    const e = ${findExpr(args)};
    if (!e) return null;
    try { e.scrollIntoView({ block: "center", inline: "center" }); } catch (x) {}
    const r = e.getBoundingClientRect();
    let x = 0, y = 0, win = e.ownerDocument.defaultView;
    try { while (win && win !== win.top && win.frameElement) { const fr = win.frameElement.getBoundingClientRect(); x += fr.left; y += fr.top; win = win.parent; } } catch (z) {}
    return { x: x + r.left + r.width / 2, y: y + r.top + r.height / 2, tag: e.tagName.toLowerCase(), type: e.type || "" };
  })()`;
}
async function centerOf(wc: Electron.WebContents, args: { ref?: number; selector?: string; text?: string }): Promise<{ x: number; y: number; tag: string; type: string } | string> {
  if (args.ref == null && !args.selector && !args.text) return "Give a ref, selector, or text.";
  await wc.executeJavaScript(INSTALL, true).catch(() => null);
  const r = await wc.executeJavaScript(centerExpr(args), true).catch(() => null);
  if (!r) return "No element matched. Take a new browser_snapshot and use a ref, selector, or exact text from it.";
  return r;
}

// ---------- input ----------
function keyParts(spec: string): { keyCode: string; modifiers: string[] } {
  const parts = spec.split("+").map((s) => s.trim()).filter(Boolean);
  const key = parts.pop() || "";
  const map: Record<string, string> = { cmd: "meta", command: "meta", meta: "meta", ctrl: "control", control: "control", alt: "alt", option: "alt", shift: "shift" };
  const modifiers = parts.map((p) => map[p.toLowerCase()] || p.toLowerCase());
  const norm: Record<string, string> = { enter: "Return", return: "Return", esc: "Escape", escape: "Escape", tab: "Tab", space: "Space", backspace: "Backspace", delete: "Delete", arrowup: "Up", arrowdown: "Down", arrowleft: "Left", arrowright: "Right", up: "Up", down: "Down", left: "Left", right: "Right", home: "Home", end: "End", pageup: "PageUp", pagedown: "PageDown" };
  return { keyCode: norm[key.toLowerCase()] || key, modifiers };
}
async function press(wc: Electron.WebContents, spec: string) {
  const { keyCode, modifiers } = keyParts(spec);
  wc.sendInputEvent({ type: "keyDown", keyCode, modifiers: modifiers as any });
  if (keyCode.length === 1 || keyCode === "Return" || keyCode === "Space") wc.sendInputEvent({ type: "char", keyCode: keyCode === "Return" ? "\r" : keyCode === "Space" ? " " : keyCode, modifiers: modifiers as any });
  wc.sendInputEvent({ type: "keyUp", keyCode, modifiers: modifiers as any });
  await sleep(60);
}
async function clickAt(wc: Electron.WebContents, x: number, y: number, opts: { double?: boolean; button?: string } = {}) {
  const button = (opts.button || "left") as any;
  wc.sendInputEvent({ type: "mouseMove", x, y });
  await sleep(30);
  const n = opts.double ? 2 : 1;
  for (let i = 1; i <= n; i++) {
    wc.sendInputEvent({ type: "mouseDown", x, y, button, clickCount: i });
    await sleep(20);
    wc.sendInputEvent({ type: "mouseUp", x, y, button, clickCount: i });
    await sleep(40);
  }
}
async function hoverAt(wc: Electron.WebContents, x: number, y: number) {
  wc.sendInputEvent({ type: "mouseMove", x: x - 2, y: y - 2 });
  await sleep(30);
  wc.sendInputEvent({ type: "mouseMove", x, y });
  await sleep(120);
}
async function dragTo(wc: Electron.WebContents, a: { x: number; y: number }, b: { x: number; y: number }) {
  wc.sendInputEvent({ type: "mouseMove", x: a.x, y: a.y });
  await sleep(40);
  wc.sendInputEvent({ type: "mouseDown", x: a.x, y: a.y, button: "left", clickCount: 1 });
  await sleep(80);
  const steps = 12;
  for (let i = 1; i <= steps; i++) {
    const x = a.x + ((b.x - a.x) * i) / steps, y = a.y + ((b.y - a.y) * i) / steps;
    wc.sendInputEvent({ type: "mouseMove", x, y, button: "left", buttons: 1 } as any);
    await sleep(30);
  }
  await sleep(80);
  wc.sendInputEvent({ type: "mouseUp", x: b.x, y: b.y, button: "left", clickCount: 1 });
}
async function typeInto(wc: Electron.WebContents, value: string, clear: boolean) {
  if (clear) {
    await press(wc, "Cmd+A");
    // Cmd+A reaches a text field through the app's Edit menu, which acts on the page in front, not on one off screen.
    if (await wc.executeJavaScript(`(() => { let e = document.activeElement; while (e && e.shadowRoot && e.shadowRoot.activeElement) e = e.shadowRoot.activeElement; return !!e && (e.isContentEditable || /^(INPUT|TEXTAREA|IFRAME)$/.test(e.tagName)); })()`, true).catch(() => false)) wc.selectAll();
    await press(wc, "Backspace");
  }
  // Electron's own insertText crashes the page's process when nothing on it has focus, so the text goes through the debugger.
  attachDebugger(wc);
  if (wc.debugger.isAttached()) await wc.debugger.sendCommand("Input.insertText", { text: value });
  else await wc.insertText(value);
  await sleep(60);
}

// ---------- dialogs and file choosers over the debugger ----------
type Dbg = { dialogs: string[]; pendingFiles: string[] | null; chooserOpened: ((backendNodeId: number) => void) | null };
const dbgState = new WeakMap<Electron.WebContents, Dbg>();
function attachDebugger(wc: Electron.WebContents): Dbg | null {
  let st = dbgState.get(wc);
  if (st) return st;
  st = { dialogs: [], pendingFiles: null, chooserOpened: null };
  try {
    if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
    wc.debugger.sendCommand("Page.enable").catch(() => {});
    wc.debugger.on("message", (_e, method, params) => {
      if (method === "Page.javascriptDialogOpening") {
        const p = params as { type: string; message: string; defaultPrompt?: string };
        st!.dialogs.push(`[dialog] ${p.type}: ${String(p.message).slice(0, 300)} (auto accepted)`);
        wc.debugger.sendCommand("Page.handleJavaScriptDialog", { accept: true, promptText: p.defaultPrompt || "" }).catch(() => {});
      } else if (method === "Page.fileChooserOpened") {
        const p = params as { backendNodeId?: number };
        if (st!.chooserOpened && p.backendNodeId) st!.chooserOpened(p.backendNodeId);
      }
    });
    wc.on("destroyed", () => dbgState.delete(wc));
    dbgState.set(wc, st);
    return st;
  } catch {
    return null;
  }
}
function takeDialogs(wc: Electron.WebContents): string[] {
  const st = dbgState.get(wc);
  if (!st || !st.dialogs.length) return [];
  const d = st.dialogs.splice(0);
  return d;
}

// Chromium ignores clicks and keys until a page has painted once, and a page that loads while its tab or its project is
// off screen never does. Taking a small picture of it forces that first frame.
async function painted(wc: Electron.WebContents) {
  if (!wc.debugger.isAttached() || wc.isLoadingMainFrame()) return;
  const n = await wc.executeJavaScript("performance.getEntriesByType('paint').length").catch(() => 1);
  if (n) return;
  const shot = wc.debugger.sendCommand("Page.captureScreenshot", { format: "jpeg", quality: 1, clip: { x: 0, y: 0, width: 8, height: 8, scale: 1 } }).catch(() => null);
  await Promise.race([shot, sleep(1500)]);
}

// ---------- settle and change reporting ----------
const lastSnap = new WeakMap<Electron.WebContents, { url: string; lines: string[] }>();

async function settle(wc: Electron.WebContents, maxMs = 5000) {
  const t0 = Date.now();
  await sleep(120);
  while (Date.now() - t0 < maxMs) {
    if (wc.isDestroyed()) return;
    if (wc.isLoading()) {
      await sleep(100);
      continue;
    }
    const quiet = await wc.executeJavaScript(`${INSTALL} && (document.readyState !== "loading") && (Date.now() - window.__relayMut > 350)`, true).catch(() => true);
    if (quiet) return;
    await sleep(100);
  }
}
async function snapshot(wc: Electron.WebContents, opts: { interactiveOnly?: boolean; scope?: string } = {}) {
  await wc.executeJavaScript(INSTALL, true).catch(() => null);
  const s = await wc.executeJavaScript(`${SNAPSHOT}(${JSON.stringify(opts)})`, true);
  if (s && !s.error) lastSnap.set(wc, { url: s.url, lines: s.lines });
  return s;
}
function formatSnap(s: any): string {
  const scroll = s.scroll.max > 0 ? `scroll: ${s.scroll.y}/${s.scroll.max}px` : "scroll: page fits";
  return `url: ${s.url}\ntitle: ${s.title}\nviewport: ${s.viewport.w}x${s.viewport.h}, ${scroll}\n\n${s.tree || "(nothing found; use browser_screenshot and browser_click_at)"}`;
}
// After an action: wait for the page to settle, then describe what changed since the last snapshot.
async function report(wc: Electron.WebContents, did: string): Promise<ToolResult> {
  await settle(wc);
  const dialogs = takeDialogs(wc);
  const prev = lastSnap.get(wc);
  let s: any = null;
  try {
    s = await snapshot(wc, { interactiveOnly: false });
  } catch {
    return text(`${did}\n${dialogs.join("\n")}\nurl now: ${wc.getURL()}`.trim());
  }
  const head = [did, ...dialogs];
  if (!prev || prev.url.split("#")[0] !== s.url.split("#")[0]) {
    head.push(`Page changed to ${s.url}${s.title ? ` (${s.title})` : ""}. New snapshot:`);
    return text(`${head.join("\n")}\n\n${formatSnap(s)}`);
  }
  const key = (l: string) => l.replace(/ @-?\d+,-?\d+( \((above|below|offscreen)\))?$/, "");
  const old = new Set(prev.lines.map(key));
  const now = new Set<string>((s.lines as string[]).map(key));
  const added = (s.lines as string[]).filter((l) => !old.has(key(l)));
  const removed = prev.lines.filter((l) => !now.has(key(l)));
  if (!added.length && !removed.length) return text(`${head.join("\n")}\nNo visible change on the page.`);
  if (added.length > 0.6 * s.lines.length && s.lines.length > 20) {
    head.push("Page content changed substantially. New snapshot:");
    return text(`${head.join("\n")}\n\n${formatSnap(s)}`);
  }
  const lim = 60;
  const parts = [head.join("\n")];
  if (added.length) parts.push(`Appeared (${added.length}):\n${added.slice(0, lim).map((l) => l.trim()).join("\n")}${added.length > lim ? `\n... and ${added.length - lim} more` : ""}`);
  if (removed.length) parts.push(`Disappeared (${removed.length}):\n${removed.slice(0, 20).map((l) => l.trim()).join("\n")}${removed.length > 20 ? `\n... and ${removed.length - 20} more` : ""}`);
  return text(parts.join("\n\n"));
}

// ---------- field helpers ----------
async function selectOption(wc: Electron.WebContents, loc: { ref?: number; selector?: string }, value: string): Promise<string> {
  const r = await wc.executeJavaScript(`(() => {
    const e = ${findExpr(loc)};
    if (!e) return { error: "No element matched." };
    if (e.tagName.toLowerCase() !== "select") return { error: "That element is a " + e.tagName.toLowerCase() + ", not a <select>. Click it, then click the option you want." };
    const v = ${JSON.stringify(value)}; const lc = v.trim().toLowerCase();
    const ops = [...e.options];
    const o = ops.find((x) => x.value === v) || ops.find((x) => (x.textContent || "").trim() === v) || ops.find((x) => x.value.toLowerCase() === lc) || ops.find((x) => (x.textContent || "").trim().toLowerCase() === lc) || ops.find((x) => (x.textContent || "").trim().toLowerCase().includes(lc));
    if (!o) return { error: "No option matches " + JSON.stringify(v) + ". Options: " + ops.map((x) => JSON.stringify((x.textContent || "").trim())).join(", ").slice(0, 600) };
    e.focus();
    e.value = o.value;
    e.dispatchEvent(new Event("input", { bubbles: true }));
    e.dispatchEvent(new Event("change", { bubbles: true }));
    return { ok: (o.textContent || "").trim() };
  })()`, true);
  if (r.error) throw new Error(r.error);
  return r.ok;
}
async function setField(wc: Electron.WebContents, loc: { ref?: number; selector?: string }, value: any): Promise<string> {
  const c = await centerOf(wc, loc);
  if (typeof c === "string") throw new Error(c);
  const isCheck = c.tag === "input" && (c.type === "checkbox" || c.type === "radio");
  if (c.tag === "select") return `set to ${JSON.stringify(await selectOption(wc, loc, String(value)))}`;
  if (isCheck) {
    const want = value === true || value === "true" || value === 1 || value === "1" || value === "on" || value === "checked";
    const cur = await wc.executeJavaScript(`(() => { const e = ${findExpr(loc)}; return e ? !!e.checked : null; })()`, true);
    if (cur !== want) await clickAt(wc, c.x, c.y);
    return want ? "checked" : "unchecked";
  }
  await clickAt(wc, c.x, c.y);
  await sleep(60);
  await typeInto(wc, String(value), true);
  return `typed ${JSON.stringify(String(value))}`;
}
async function uploadFiles(wc: Electron.WebContents, loc: { ref?: number; selector?: string }, paths: string[]): Promise<string> {
  const st = attachDebugger(wc);
  if (!st) throw new Error("Could not attach to the page to set files.");
  const info = await wc.executeJavaScript(`(() => { const e = ${findExpr(loc)}; if (!e) return null; const isFile = e.tagName.toLowerCase() === "input" && e.type === "file"; if (isFile) e.setAttribute("data-relay-upload", "1"); return { isFile }; })()`, true);
  if (!info) throw new Error("No element matched. Take a new browser_snapshot and use a ref or selector from it.");
  if (info.isFile) {
    try {
      const { root } = await wc.debugger.sendCommand("DOM.getDocument", { depth: 0 });
      const { nodeId } = await wc.debugger.sendCommand("DOM.querySelector", { nodeId: root.nodeId, selector: "[data-relay-upload]" });
      if (!nodeId) throw new Error("File input not reachable (it may be inside a shadow root). Give the button that opens the picker instead.");
      await wc.debugger.sendCommand("DOM.setFileInputFiles", { files: paths, nodeId });
    } finally {
      await wc.executeJavaScript(`(() => { for (const e of document.querySelectorAll("[data-relay-upload]")) e.removeAttribute("data-relay-upload"); })()`, true).catch(() => null);
    }
    return `Attached ${paths.length} file(s) to the file input.`;
  }
  // Otherwise click the element and answer the file chooser it opens.
  const c = await centerOf(wc, loc);
  if (typeof c === "string") throw new Error(c);
  await wc.debugger.sendCommand("Page.setInterceptFileChooserDialog", { enabled: true });
  try {
    const opened = new Promise<number>((ok, bad) => {
      const to = setTimeout(() => bad(new Error("Clicking that did not open a file picker within 5 seconds. Give the file input itself, or the button that opens the picker.")), 5000);
      st.chooserOpened = (id) => (clearTimeout(to), ok(id));
    });
    await clickAt(wc, c.x, c.y);
    const backendNodeId = await opened;
    await wc.debugger.sendCommand("DOM.setFileInputFiles", { files: paths, backendNodeId });
  } finally {
    st.chooserOpened = null;
    await wc.debugger.sendCommand("Page.setInterceptFileChooserDialog", { enabled: false }).catch(() => {});
  }
  return `Opened the file picker and attached ${paths.length} file(s).`;
}

// ---------- dispatcher ----------
// JPEG at CSS pixel size: a fraction of the PNG's bytes, so it reaches the model faster with no visible loss.
async function screenshot(t: Target): Promise<any[]> {
  const wc = t.view.webContents;
  const img = await wc.capturePage();
  // A tab opened a moment ago may not be laid out yet; keep its own size rather than shrinking to nothing.
  const scaled = t.bounds.width > 50 ? img.resize({ width: t.bounds.width }) : img;
  const { width, height } = scaled.getSize();
  return [{ type: "text", text: `Screenshot ${width}x${height}, coordinates match browser_click_at. url: ${wc.getURL()}` }, { type: "image", data: scaled.toJPEG(85).toString("base64"), mimeType: "image/jpeg" }];
}
const NEEDS_INPUT = new Set(["browser_click", "browser_click_at", "browser_type", "browser_fill", "browser_select", "browser_press", "browser_scroll", "browser_drag", "browser_hover", "browser_upload"]);
export async function runTool(t: Target, name: string, args: any): Promise<ToolResult> {
  const result = await runAction(t, name, args);
  if (!args?.screenshot || !SHOT_AFTER.has(name) || result.isError || t.view.webContents.isDestroyed()) return result;
  const shot = await screenshot(t).catch(() => null);
  return shot ? { ...result, content: [...result.content, ...shot] } : result;
}
async function runAction(t: Target, name: string, args: any): Promise<ToolResult> {
  const wc = t.view.webContents;
  if (wc.isDestroyed()) return err("The tab is closed.");
  args = args || {};
  attachDebugger(wc);
  if (NEEDS_INPUT.has(name)) await painted(wc);
  try {
    switch (name) {
      case "browser_snapshot": {
        const s = await snapshot(wc, { interactiveOnly: !!args.interactive_only, scope: args.scope });
        if (s.error) return err(s.error);
        const d = takeDialogs(wc);
        return text((d.length ? d.join("\n") + "\n" : "") + formatSnap(s));
      }
      case "browser_screenshot":
        return { content: await screenshot(t) };
      case "browser_text": {
        const r = await wc.executeJavaScript(`(() => { const e = ${args.scope ? `document.querySelector(${JSON.stringify(args.scope)})` : "document.body"}; if (!e) return null; return (e.innerText || e.textContent || "").replace(/\\n{3,}/g, "\\n\\n").slice(0, 40000); })()`, true);
        if (r == null) return err(`No element matches ${args.scope}.`);
        return text(`url: ${wc.getURL()}\n\n${r}`);
      }
      case "browser_click": {
        const c = await centerOf(wc, args);
        if (typeof c === "string") return err(c);
        await clickAt(wc, c.x, c.y, { double: args.double, button: args.button });
        return report(wc, `Clicked ${c.tag} at ${Math.round(c.x)},${Math.round(c.y)}.`);
      }
      case "browser_click_at": {
        await clickAt(wc, Number(args.x), Number(args.y), { double: args.double, button: args.button });
        return report(wc, `Clicked at ${args.x},${args.y}.`);
      }
      case "browser_type": {
        if (args.ref != null || args.selector) {
          const c = await centerOf(wc, args);
          if (typeof c === "string") return err(c);
          await clickAt(wc, c.x, c.y);
          await sleep(60);
        }
        await typeInto(wc, String(args.text), !!args.clear);
        if (args.submit) await press(wc, "Enter");
        return report(wc, `Typed ${JSON.stringify(String(args.text))}${args.submit ? " and pressed Enter" : ""}.`);
      }
      case "browser_fill": {
        const fields: any[] = Array.isArray(args.fields) ? args.fields : [];
        if (!fields.length) return err("Give a fields array.");
        const lines: string[] = [];
        for (const f of fields) {
          const label = f.ref != null ? `[${f.ref}]` : f.selector;
          try {
            lines.push(`${label}: ${await setField(wc, f, f.value)}`);
          } catch (e: any) {
            lines.push(`${label}: FAILED, ${e?.message || e}`);
          }
        }
        return report(wc, lines.join("\n"));
      }
      case "browser_select": {
        try {
          const chosen = await selectOption(wc, args, String(args.value));
          return report(wc, `Selected ${JSON.stringify(chosen)}.`);
        } catch (e: any) {
          return err(e?.message || String(e));
        }
      }
      case "browser_hover": {
        let x = args.x, y = args.y;
        if (args.ref != null || args.selector) {
          const c = await centerOf(wc, args);
          if (typeof c === "string") return err(c);
          x = c.x;
          y = c.y;
        }
        if (x == null || y == null) return err("Give a ref, selector, or x and y.");
        await hoverAt(wc, Number(x), Number(y));
        return report(wc, `Hovering at ${Math.round(x)},${Math.round(y)}.`);
      }
      case "browser_drag": {
        const pt = async (ref: any, selector: any, x: any, y: any) => {
          if (ref != null || selector) {
            const c = await centerOf(wc, { ref, selector });
            return typeof c === "string" ? c : { x: c.x, y: c.y };
          }
          if (x == null || y == null) return "Give from and to as refs, selectors, or coordinates.";
          return { x: Number(x), y: Number(y) };
        };
        const a = await pt(args.from_ref, args.from_selector, args.from_x, args.from_y);
        if (typeof a === "string") return err(a);
        const b = await pt(args.to_ref, args.to_selector, args.to_x, args.to_y);
        if (typeof b === "string") return err(b);
        await dragTo(wc, a, b);
        return report(wc, `Dragged from ${Math.round(a.x)},${Math.round(a.y)} to ${Math.round(b.x)},${Math.round(b.y)}.`);
      }
      case "browser_upload": {
        const paths: string[] = Array.isArray(args.paths) ? args.paths.map(String) : [];
        if (!paths.length) return err("Give paths, an array of absolute file paths.");
        if (args.ref == null && !args.selector) return err("Give the file input or the upload button as a ref or selector.");
        try {
          return report(wc, await uploadFiles(wc, args, paths));
        } catch (e: any) {
          return err(e?.message || String(e));
        }
      }
      case "browser_press": {
        await press(wc, String(args.key));
        return report(wc, `Pressed ${args.key}.`);
      }
      case "browser_scroll": {
        if (args.ref != null && args.dy == null && args.dx == null) {
          const c = await centerOf(wc, args);
          if (typeof c === "string") return err(c);
          await settle(wc, 1500);
          return text(`Scrolled [${args.ref}] into view at ${Math.round(c.x)},${Math.round(c.y)}.`);
        }
        let x = args.x ?? t.bounds.width / 2, y = args.y ?? t.bounds.height / 2;
        if (args.ref != null) {
          const c = await centerOf(wc, args);
          if (typeof c !== "string") (x = c.x), (y = c.y);
        }
        const dy = Number(args.dy ?? 600), dx = Number(args.dx || 0);
        const pos = await wc.executeJavaScript(`(() => {
          const doc = document.scrollingElement || document.documentElement;
          let n = document.elementFromPoint(${Number(x)}, ${Number(y)});
          while (n && n !== doc && n !== document.body) { const cs = getComputedStyle(n); if (/(auto|scroll|overlay)/.test(cs.overflowY + cs.overflowX) && (n.scrollHeight > n.clientHeight + 1 || n.scrollWidth > n.clientWidth + 1)) break; n = n.parentElement; }
          if (!n || n === document.body) n = doc;
          const before = n.scrollTop + n.scrollLeft;
          n.scrollBy({ top: ${dy}, left: ${dx}, behavior: "instant" });
          if (n.scrollTop + n.scrollLeft === before) return null;
          return (n === doc ? "page" : n.tagName.toLowerCase() + (n.id ? "#" + n.id : "")) + " at " + Math.round(n.scrollTop) + "/" + Math.max(0, n.scrollHeight - n.clientHeight) + "px";
        })()`, true).catch(() => null);
        if (!pos) wc.sendInputEvent({ type: "mouseWheel", x, y, deltaX: -dx, deltaY: -dy, canScroll: true } as any);
        await settle(wc, 1500);
        return text(pos ? `Scrolled ${pos}.` : "Sent a scroll wheel event; nothing scrollable was under that point.");
      }
      case "browser_navigate": {
        let u = String(args.url).trim();
        if (!/^[a-z]+:\/\//i.test(u)) u = "https://" + u;
        lastSnap.delete(wc);
        await wc.loadURL(u).catch(() => {});
        await settle(wc, 10000);
        const s = await snapshot(wc, { interactiveOnly: false }).catch(() => null);
        const d = takeDialogs(wc);
        return text(`Now at ${wc.getURL()} (${wc.getTitle()})\n${d.join("\n")}\n\n${s && !s.error ? formatSnap(s) : ""}`.trim());
      }
      case "browser_back": {
        if (!wc.navigationHistory.canGoBack()) return err("Nothing to go back to.");
        lastSnap.delete(wc);
        wc.navigationHistory.goBack();
        await settle(wc, 10000);
        const s = await snapshot(wc, { interactiveOnly: false }).catch(() => null);
        return text(`Now at ${wc.getURL()} (${wc.getTitle()})\n\n${s && !s.error ? formatSnap(s) : ""}`.trim());
      }
      case "browser_wait": {
        if (args.selector || args.text) {
          const deadline = Date.now() + 15000;
          const cond = args.selector ? `!!document.querySelector(${JSON.stringify(args.selector)})` : `(document.body && document.body.innerText || "").toLowerCase().includes(${JSON.stringify(String(args.text).toLowerCase())})`;
          while (Date.now() < deadline) {
            const ok = await wc.executeJavaScript(cond, true).catch(() => false);
            if (ok) return report(wc, `Found ${args.selector || JSON.stringify(args.text)}.`);
            await sleep(250);
          }
          return err(`Timed out waiting for ${args.selector || JSON.stringify(args.text)}.`);
        }
        await sleep(Math.min(15000, Number(args.ms) || 1000));
        return report(wc, "Waited.");
      }
      case "browser_eval": {
        const r = await wc.executeJavaScript(`(async () => { try { const v = await (async () => (${args.code}))(); return JSON.stringify(v === undefined ? null : v).slice(0, 20000); } catch (e) { return "ERROR: " + (e && e.message || e); } })()`, true);
        return text(String(r));
      }
      case "browser_console": {
        const d = takeDialogs(wc);
        return text([...t.consoleLog.slice(-60), ...d].join("\n") || "(no console output yet)");
      }
      default:
        return err(`Unknown tool ${name}`);
    }
  } catch (e: any) {
    return err(`Tool failed: ${e?.message || e}`);
  }
}

// Local HTTP bridge the MCP subprocess talks to.
// Tab tools need the pane itself, not one page, so main answers them.
export const TAB_TOOLS = new Set(["browser_tabs", "browser_new_tab", "browser_switch_tab", "browser_close_tab"]);
// Tools a worker has for talking to Relay (see swarm-prompts.ts).
const AGENT_TOOLS = new Set(["report", "note_decision", "ask_lead"]);
export function startToolServer(resolve: (taskId: string) => Target | null, preview: (taskId: string, file: string) => string, tabs: (taskId: string, name: string, args: any) => Promise<string>, agents: (key: string, name: string, args: any) => Promise<{ text: string; error?: boolean }>): Promise<{ port: number; token: string }> {
  const token = randomBytes(16).toString("hex");
  const server = http.createServer((req, res) => {
    if (req.method !== "POST" || req.url !== "/tool") return (res.statusCode = 404, res.end());
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", async () => {
      try {
        const { token: tk, taskId, key, name, args } = JSON.parse(body);
        if (tk !== token) return (res.statusCode = 403, res.end());
        if (/^swarm_/.test(name) || AGENT_TOOLS.has(name)) {
          const r = await agents(String(key || ""), name, args || {});
          res.setHeader("content-type", "application/json");
          return res.end(JSON.stringify(r.error ? err(r.text) : text(r.text)));
        }
        if (name === "ask_user") {
          res.setHeader("content-type", "application/json");
          const n = readAsk(args).length;
          return res.end(JSON.stringify(n ? text(`The user can see ${n === 1 ? "the question" : `the ${n} questions`}. End your turn now without repeating ${n === 1 ? "it" : "them"}; the answers arrive as their next message.`) : err("Give at least one question with two to four options.")));
        }
        if (name === "open_preview") {
          res.setHeader("content-type", "application/json");
          const msg = preview(taskId, String(args?.path || ""));
          return res.end(JSON.stringify(msg.startsWith("Opened") ? text(msg) : err(msg)));
        }
        if (TAB_TOOLS.has(name)) {
          res.setHeader("content-type", "application/json");
          const msg = await tabs(taskId, name, args || {});
          return res.end(JSON.stringify(msg.startsWith("Error: ") ? err(msg.slice(7)) : text(msg)));
        }
        const target = resolve(taskId);
        if (!target && name === "browser_navigate" && args?.url) {
          // No tab yet: open one. Relay puts it in a new pane beside the agent.
          res.setHeader("content-type", "application/json");
          const msg = await tabs(taskId, "browser_new_tab", { url: args.url });
          if (msg.startsWith("Error: ")) return res.end(JSON.stringify(err(msg.slice(7))));
          const opened = resolve(taskId);
          const shot = args.screenshot && opened ? await screenshot(opened).catch(() => null) : null;
          return res.end(JSON.stringify(shot ? { content: [{ type: "text", text: msg }, ...shot] } : text(msg)));
        }
        const result = target ? await runTool(target, name, args) : err("No browser tab is open in this project. Open one with browser_navigate or browser_new_tab; it appears in a split pane beside you.");
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(result));
      } catch (e: any) {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(err(String(e?.message || e))));
      }
    });
  });
  return new Promise((ok) => server.listen(0, "127.0.0.1", () => ok({ port: (server.address() as any).port, token })));
}
