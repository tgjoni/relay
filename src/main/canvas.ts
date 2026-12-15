// A design canvas served for *.design.json files: an infinite pannable, zoomable board of artboards
// that can also be edited by hand, like Figma. Each artboard is a complete HTML document shown in its
// own frame. The DOM of that document is the layer tree: the left panel lists it, the right panel
// edits the selected element (position, size, fill, stroke, type, text), and every change is written
// back into the artboard's html in the file (canvas-save.ts). The page polls the file and swaps in only
// the artboards that changed, so the agent and the person can work on the same file.
//
// Editable artboards are loaded with sandbox="allow-same-origin" and no scripts, so this page can reach
// into them while nothing inside them can run. Artboards that contain scripts keep the old
// sandbox="allow-scripts" frame and are view only (double click to interact).
import { randomBytes } from "node:crypto";
export const isDesign = (file: string) => /\.design\.json$/i.test(file);
// Required on save requests. Only pages this process served know it.
export const canvasToken = randomBytes(16).toString("hex");

const css = `
  :root{--bg:#F5F5F5;--panel:#FFFFFF;--line:#E4E4E4;--line-2:#D4D4D4;--ink:#111111;--ink-2:#3A3A3A;--mut:#737373;--acc:#0A84FF;--acc-soft:#E8F1FF;--acc-ink:#FFFFFF;--dot:#D9D9D9;--note:#FFF1A8;--note-ink:#4A3F00;
    --field:#F2F2F2;--hover:#F0F0F0;--guide:#FF3B6B;--danger:#D93025;--frame-bg:#FFFFFF;
    --shadow:0 1px 2px rgba(0,0,0,.06),0 12px 32px rgba(0,0,0,.10);
    --sans:"Geist",-apple-system,"Helvetica Neue",Arial,sans-serif;--mono:"Geist Mono","SF Mono",Menlo,monospace;
    --lw:248px;--rw:272px}
  @media (max-width:1180px){:root{--lw:208px;--rw:240px}}
  @media (prefers-color-scheme:dark){:root{--bg:#141414;--panel:#1B1B1B;--line:#2A2A2A;--line-2:#3A3A3A;--ink:#E6E6E6;--ink-2:#C4C4C4;--mut:#8A8A8A;--acc:#4C9EFF;--acc-soft:#15283F;--acc-ink:#FFFFFF;--dot:#2C2C2C;--note:#5A4E12;--note-ink:#FFF1A8;
    --field:#242424;--hover:#232323;--guide:#FF5C85;--danger:#FF6B5E;
    --shadow:0 1px 2px rgba(0,0,0,.4),0 12px 32px rgba(0,0,0,.5)}}
  *{box-sizing:border-box;margin:0;padding:0}
  html,body{height:100%;overflow:hidden;background:var(--bg);color:var(--ink);font-family:var(--sans);font-size:12px;-webkit-font-smoothing:antialiased;user-select:none}
  #board{position:fixed;inset:0;cursor:default;background-image:radial-gradient(var(--dot) 1px,transparent 1px);overflow:hidden}
  #board.panning,body.space #board{cursor:grab}
  body.space #board.panning{cursor:grabbing}
  body.tool-rect .ab-shield,body.tool-text .ab-shield{cursor:crosshair}
  #stage{position:absolute;left:0;top:0;transform-origin:0 0;will-change:transform}
  .ab{position:absolute}
  .ab-label{position:absolute;left:0;bottom:100%;padding-bottom:8px;font-size:12px;color:var(--mut);white-space:nowrap;cursor:grab}
  .ab-label.dragging{cursor:grabbing}
  .ab-label b{font-weight:600;color:var(--ink);margin-right:8px}
  .ab-label span{font-family:var(--mono);font-size:11px}
  .ab-frame{position:absolute;inset:0;background:var(--frame-bg);box-shadow:var(--shadow);border-radius:2px;overflow:hidden}
  .ab-frame iframe{width:100%;height:100%;border:0;display:block;background:var(--frame-bg)}
  .ab-shield{position:absolute;inset:0;z-index:2}
  .ab.sel .ab-frame{outline:2px solid var(--acc);outline-offset:0}
  .ab.sel .ab-label b{color:var(--acc)}
  .ab.live .ab-shield,.ab.texting .ab-shield{display:none}
  .note{position:absolute;background:var(--note);color:var(--note-ink);padding:14px 16px;border-radius:4px;box-shadow:var(--shadow);font-size:13px;line-height:1.5;white-space:pre-wrap;cursor:grab}
  .note.dragging{cursor:grabbing}
  .note b{display:block;font-weight:600;margin-bottom:4px}

  #ovl{position:fixed;inset:0;pointer-events:none;z-index:5;overflow:hidden}
  .cv-box{position:absolute;border:1px solid var(--acc);pointer-events:none}
  .cv-box.hov{border-width:1.5px}
  .cv-box.sel{border-width:1.5px}
  .cv-h{position:absolute;width:8px;height:8px;margin:-4px 0 0 -4px;background:var(--panel);border:1.5px solid var(--acc);border-radius:2px;pointer-events:auto}
  .cv-dim{position:absolute;transform:translateX(-50%);margin-top:8px;padding:2px 6px;border-radius:4px;background:var(--acc);color:var(--acc-ink);font-family:var(--mono);font-size:10.5px;white-space:nowrap}
  .cv-guide{position:absolute;background:var(--guide)}

  .bar{position:fixed;left:max(224px,calc(var(--l) + (100vw - var(--l) - var(--r)) / 2));z-index:11;bottom:16px;transform:translateX(-50%);display:flex;align-items:center;gap:2px;padding:4px;background:var(--panel);border:1px solid var(--line);border-radius:10px;box-shadow:var(--shadow)}
  body{--l:var(--lw);--r:var(--rw)}
  body.nopanels{--l:0px;--r:0px}
  body.nolayers{--l:0px}
  body.nolayers .cv-left{display:none}
  .bar button{display:flex;align-items:center;justify-content:center;gap:6px;min-width:30px;height:28px;border:0;background:none;color:var(--ink);font:inherit;font-size:12px;padding:0 8px;border-radius:7px;cursor:pointer}
  .bar button:hover{background:var(--hover)}
  .bar button:focus{outline:none}
  .bar button.on{background:var(--acc);color:var(--acc-ink)}
  .bar button:disabled{opacity:.35;cursor:default;background:none}
  .bar .zoom{min-width:48px;text-align:center;font-family:var(--mono);font-size:11.5px;color:var(--mut)}
  .bar .sep{width:1px;height:16px;background:var(--line);margin:0 4px}
  .bar svg{display:block}

  .title{position:fixed;left:16px;top:12px;z-index:10;max-width:calc(100vw - var(--r) - 32px);overflow:hidden;white-space:nowrap;display:flex;align-items:center;gap:10px;padding:6px 12px;background:var(--panel);border:1px solid var(--line);border-radius:9px;box-shadow:var(--shadow)}
  .title b{font-weight:600;font-size:13px}
  .title span{font-family:var(--mono);font-size:11px;color:var(--mut)}
  .title .pg{display:flex;align-items:center;gap:6px;border:0;background:none;color:var(--ink);font:inherit;font-size:13px;padding:2px 6px;margin:-2px 0 -2px -6px;border-radius:6px;cursor:pointer}
  .title .pg:hover{background:var(--acc-soft)}
  body:not(.nopanels):not(.nolayers) .title,body:not(.nopanels):not(.nolayers) .pgmenu{display:none}
  .pgmenu{position:fixed;left:16px;top:52px;z-index:11;min-width:200px;padding:4px;background:var(--panel);border:1px solid var(--line);border-radius:10px;box-shadow:var(--shadow);display:flex;flex-direction:column;gap:1px}
  .pgmenu[hidden]{display:none}
  .pgmenu button{border:0;background:none;color:var(--ink);font:inherit;text-align:left;padding:7px 10px;border-radius:7px;cursor:pointer}
  .pgmenu button:hover{background:var(--acc-soft)}
  .pgmenu button.on{color:var(--acc);font-weight:600}
  .err{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;color:var(--mut);font-family:var(--mono);font-size:13px;padding:24px;text-align:center;z-index:20;pointer-events:none}

  .cv-panel{position:fixed;top:0;bottom:0;z-index:10;background:var(--panel);display:flex;flex-direction:column;min-height:0}
  body.nopanels .cv-panel{display:none}
  .cv-left{left:0;width:var(--lw);border-right:1px solid var(--line)}
  .cv-right{right:0;width:var(--rw);border-left:1px solid var(--line);overflow-y:auto;overflow-x:hidden}
  .cv-head{padding:14px 14px 10px;border-bottom:1px solid var(--line)}
  .cv-head b{display:block;font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .cv-head span{display:block;margin-top:3px;font-family:var(--mono);font-size:10.5px;color:var(--mut);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .cv-head span.bad{color:var(--danger)}
  .cv-sub{display:flex;align-items:center;justify-content:space-between;padding:12px 14px 6px;font-size:11px;font-weight:600;color:var(--ink-2)}
  .cv-pages{padding:0 6px 8px;border-bottom:1px solid var(--line);max-height:30vh;overflow-y:auto}
  .cv-pages div{padding:5px 8px;border-radius:6px;cursor:default;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--ink-2)}
  .cv-pages div:hover{background:var(--hover)}
  .cv-pages div.on{color:var(--ink);font-weight:600;background:var(--field)}
  .cv-lyr{flex:1;min-height:0;overflow:auto;padding:0 0 24px}
  .cv-row{display:flex;align-items:center;height:28px;padding-right:6px;white-space:nowrap;cursor:default;color:var(--ink-2);position:relative}
  .cv-row:hover{background:var(--hover)}
  .cv-row.on{background:var(--acc-soft);color:var(--ink)}
  .cv-row.ab-row{font-weight:600;color:var(--ink)}
  .cv-row.dim .cv-nm{opacity:.45}
  .cv-row .cv-car{width:16px;height:28px;flex:none;display:flex;align-items:center;justify-content:center;color:var(--mut)}
  .cv-row .cv-car svg{transition:transform .1s}
  .cv-row .cv-car.open svg{transform:rotate(90deg)}
  .cv-row .cv-ic{width:16px;flex:none;display:flex;align-items:center;justify-content:center;color:var(--mut);margin-right:6px}
  .cv-row.on .cv-ic{color:var(--acc)}
  .cv-row .cv-nm{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis}
  .cv-row .cv-nm input{width:100%;font:inherit;color:var(--ink);background:var(--panel);border:1px solid var(--acc);border-radius:4px;padding:2px 4px;outline:0}
  .cv-row .cv-tg{width:22px;height:22px;flex:none;display:none;align-items:center;justify-content:center;border:0;background:none;color:var(--mut);border-radius:4px;cursor:pointer}
  .cv-row .cv-tg:hover{color:var(--ink);background:var(--field)}
  .cv-row:hover .cv-tg,.cv-row .cv-tg.set{display:flex}
  .cv-row.drop-before::before,.cv-row.drop-after::after{content:"";position:absolute;left:0;right:0;height:2px;background:var(--acc)}
  .cv-row.drop-before::before{top:0}
  .cv-row.drop-after::after{bottom:0}
  .cv-more{padding:4px 0 4px 40px;color:var(--mut);font-size:11px}

  .cv-sec{padding:12px 14px 14px;border-bottom:1px solid var(--line)}
  .cv-sec-h{display:flex;align-items:center;justify-content:space-between;font-size:11px;font-weight:600;color:var(--ink);margin-bottom:10px}
  .cv-sec-h span{font-weight:400;color:var(--mut);font-family:var(--mono);font-size:10.5px}
  .cv-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px}
  .cv-grid.three{grid-template-columns:1fr 1fr 1fr}
  .cv-stack{display:flex;flex-direction:column;gap:8px}
  .cv-f{display:flex;align-items:center;height:28px;background:var(--field);border:1px solid transparent;border-radius:6px;min-width:0}
  .cv-f:hover{border-color:var(--line-2)}
  .cv-f:focus-within{border-color:var(--acc)}
  .cv-f label{flex:none;padding:0 4px 0 8px;color:var(--mut);font-size:11px;cursor:ew-resize;min-width:22px}
  .cv-f input,.cv-f select,.cv-f textarea{flex:1;min-width:0;width:100%;height:100%;border:0;background:none;color:var(--ink);font:inherit;font-size:11.5px;padding:0 8px 0 2px;outline:0}
  .cv-f select{padding-left:6px;cursor:pointer}
  .cv-f.ta{height:auto}
  .cv-f textarea{resize:vertical;min-height:56px;padding:6px 8px;line-height:1.4;font-family:var(--sans)}
  .cv-f input[type=number]::-webkit-inner-spin-button{display:none}
  .cv-f .cv-sw{flex:none;width:18px;height:18px;margin-left:5px;border-radius:4px;border:1px solid var(--line-2);overflow:hidden;position:relative;cursor:pointer;background:repeating-conic-gradient(var(--line) 0 25%,var(--panel) 0 50%) 0 0/8px 8px}
  .cv-f .cv-sw i{position:absolute;inset:0}
  .cv-f .cv-sw input{position:absolute;inset:-6px;width:40px;height:40px;opacity:0;cursor:pointer;padding:0}
  .cv-f.full{grid-column:1/-1}
  .cv-lbl{font-size:11px;color:var(--mut);margin:2px 0 -2px}
  .cv-hint{color:var(--mut);line-height:1.55;font-size:11.5px}
  .cv-hint kbd{font-family:var(--mono);font-size:10.5px;background:var(--field);border:1px solid var(--line);border-radius:4px;padding:0 4px;color:var(--ink-2)}
  .cv-keys{display:grid;grid-template-columns:auto 1fr;gap:6px 10px;margin-top:10px;color:var(--ink-2);font-size:11.5px}
  .cv-keys kbd{justify-self:start}
  .cv-btns{display:flex;flex-wrap:wrap;gap:6px}
  .cv-btn{height:28px;padding:0 10px;border:1px solid var(--line);background:var(--panel);color:var(--ink);font:inherit;font-size:11.5px;border-radius:6px;cursor:pointer}
  .cv-btn:hover{background:var(--hover)}
  .cv-btn.danger{color:var(--danger)}
  .cv-colors{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:6px}
  .cv-col{display:flex;align-items:center;gap:8px;height:28px;padding:0 6px;border-radius:6px;background:var(--field)}
  .cv-col .cv-sw{flex:none;width:18px;height:18px;border-radius:4px;border:1px solid var(--line-2);position:relative;overflow:hidden;cursor:pointer}
  .cv-col .cv-sw input{position:absolute;inset:-6px;width:40px;height:40px;opacity:0;cursor:pointer}
  .cv-col code{flex:1;font-family:var(--mono);font-size:11px;color:var(--ink)}
  .cv-col span{font-family:var(--mono);font-size:10.5px;color:var(--mut)}
  .cv-chk{display:flex;align-items:center;gap:6px;color:var(--ink-2);font-size:11.5px;margin-top:8px}
  .cv-kind{display:inline-flex;align-items:center;gap:6px;color:var(--mut);font-weight:400;font-family:var(--mono);font-size:10.5px}
`;

const script = String.raw`
(function(){
  "use strict";
  var FILE = __FILE__, TOKEN = __TOKEN__;
  var KEY = "relay.canvas." + FILE;
  var SVGNS = "http://www.w3.org/2000/svg";
  var $ = function(id){ return document.getElementById(id); };
  var board = $("board"), stage = $("stage"), ovl = $("ovl"), lyr = $("lyr"), insp = $("insp");
  var view = { x: 40, y: 80, k: 1 }, boards = {}, notes = {}, doc = null, fitted = false, last = null, curPage = null;
  var sel = null, hover = null, tool = "move", spaceDown = false, guides = [];
  var undoStack = [], redoStack = [], edit = null, texting = null, refreshers = [];
  var openAb = {}, openEl = {};
  var dirty = {}, geomDirty = {}, noteDirty = {}, struct = [], pageOps = {}, saveT = null, saving = false;
  var clip = null;
  // Positions people dragged before the canvas could save are migrated into the file once.
  var OVK = "relay.canvas.pos." + FILE, ov = {}, migrate = [];
  try { ov = JSON.parse(localStorage.getItem(OVK) || "{}") || {}; } catch (e) {}
  try { curPage = sessionStorage.getItem(KEY + ".page"); } catch (e) {}
  try { var saved = JSON.parse(sessionStorage.getItem(KEY) || "null"); if (saved) { view = saved; fitted = true; } } catch (e) {}
  // Panels follow the person's last choice; without one they hide when the tab is too narrow to edit in.
  var panelPref = null;
  try { panelPref = localStorage.getItem("relay.canvas.panels"); } catch (e) {}
  // In a narrow tab the layers panel goes first, then the inspector, so the canvas keeps some room.
  function autoPanels(){
    var w = innerWidth, on = panelPref === "1" ? true : panelPref === "0" ? false : w >= 520;
    document.body.classList.toggle("nopanels", !on);
    document.body.classList.toggle("nolayers", on && panelPref !== "1" && w < 900);
  }
  autoPanels();

  // ---------- helpers ----------
  function hash(s){ var h = 0x811c9dc5; for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(16); }
  function h(tag, cls, text){ var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function r2(n){ return Math.round(n * 100) / 100; }
  function fmt(n){ n = r2(n); return String(Object.is(n, -0) ? 0 : n); }
  function abOf(id){ return doc && doc.artboards.filter(function(a){ return a.id === id; })[0]; }
  function visible(list){ return list.filter(function(a){ return a.page === curPage; }); }
  function fdocOf(id){ var b = boards[id]; if (!b || !b.editable || !b.ready) return null; try { return b.frame.contentDocument; } catch (e) { return null; } }
  function abOfEl(el){ for (var id in boards) { if (boards[id].editable && boards[id].ready) { try { if (boards[id].frame.contentDocument === el.ownerDocument) return id; } catch (e) {} } } return null; }
  function cs(el){ return el.ownerDocument.defaultView.getComputedStyle(el); }
  function isSvg(el){ return el.namespaceURI === SVGNS; }
  function isSvgChild(el){ return isSvg(el) && el.parentNode && el.parentNode.namespaceURI === SVGNS; }
  function isRoot(el){ return !el || el.localName === "body" || el.localName === "html"; }
  function pathOf(el){ var p = []; while (el && el.parentElement && el.localName !== "body") { var i = 0, s = el; while ((s = s.previousElementSibling)) i++; p.unshift(i); el = el.parentElement; } return p; }
  function atPath(fd, p){ var el = fd && fd.body; for (var i = 0; el && i < p.length; i++) el = el.children[p[i]]; return el || null; }
  function indexOf(el){ var i = 0, s = el; while ((s = s.previousElementSibling)) i++; return i; }
  function locked(el){ for (var n = el; n && n.nodeType === 1; n = n.parentElement) if (n.hasAttribute && n.hasAttribute("data-locked")) return true; return false; }
  var SKIP = { script: 1, style: 1, link: 1, meta: 1, title: 1, head: 1, noscript: 1, template: 1, base: 1 };
  function kids(el){ var out = []; for (var i = 0; i < el.children.length; i++) if (!SKIP[el.children[i].localName]) out.push(el.children[i]); return out; }
  function ownText(el){ for (var n = el.firstChild; n; n = n.nextSibling) if (n.nodeType === 3 && n.nodeValue.trim()) return true; return false; }
  function texty(el){ return /^(text|tspan|textPath)$/.test(el.localName) || ownText(el); }
  function leafText(el){ return el.children.length === 0 && (texty(el) || /^(text|tspan|textPath|p|h1|h2|h3|h4|h5|h6|span|a|button|label|li|div)$/.test(el.localName)); }
  function layerName(el){
    var n = el.getAttribute("data-name"); if (n) return n;
    if (texty(el)) { var t = el.textContent.trim().replace(/\s+/g, " "); if (t) return t.length > 42 ? t.slice(0, 42) + "..." : t; }
    if (el.id) return el.id;
    var c = el.getAttribute("class"); if (c && c.trim()) return el.localName + "." + c.trim().split(/\s+/)[0];
    return el.localName;
  }
  function kindOf(el){
    var t = el.localName;
    if (texty(el)) return "text";
    if (t === "img" || t === "image" || t === "video" || t === "picture" || t === "canvas") return "image";
    if (t === "svg") return "vector";
    if (/^(path|line|polyline|polygon|use)$/.test(t)) return "path";
    if (t === "circle" || t === "ellipse") return "ellipse";
    if (t === "rect") return "rect";
    if (/^(defs|linearGradient|radialGradient|pattern|mask|clipPath|symbol|filter|stop|marker)$/.test(t)) return "def";
    if (el.children.length) return "group";
    return "rect";
  }
  var ICON = {
    frame: '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.2"><path d="M3 0.5v11M9 0.5v11M0.5 3h11M0.5 9h11"/></svg>',
    group: '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.2" stroke-dasharray="2 1.4"><rect x="1" y="1" width="10" height="10" rx="1"/></svg>',
    rect: '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.2"><rect x="1.5" y="1.5" width="9" height="9" rx="1"/></svg>',
    ellipse: '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.2"><circle cx="6" cy="6" r="4.6"/></svg>',
    path: '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.2"><path d="M1.5 10.5C3 3 6 9 10.5 1.5"/><circle cx="1.5" cy="10.5" r=".9" fill="currentColor"/><circle cx="10.5" cy="1.5" r=".9" fill="currentColor"/></svg>',
    vector: '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.2"><path d="M6 1l5 9H1z"/></svg>',
    text: '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M1.5 2.5V1.5h9v1M6 1.5v9M4.2 10.5h3.6"/></svg>',
    image: '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.2"><rect x="1" y="1.5" width="10" height="9" rx="1"/><path d="M1 8.5l3-3 3 3 1.5-1.5L11 9.5"/></svg>',
    def: '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.2"><path d="M4 1.5C2.5 1.5 3 6 1.5 6 3 6 2.5 10.5 4 10.5M8 1.5c1.5 0 1 4.5 2.5 4.5C9 6 9.5 10.5 8 10.5"/></svg>',
    eye: '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.2"><path d="M1 7s2.2-4 6-4 6 4 6 4-2.2 4-6 4-6-4-6-4z"/><circle cx="7" cy="7" r="1.8"/></svg>',
    eyeOff: '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.2"><path d="M1 7s2.2-4 6-4 6 4 6 4-2.2 4-6 4-6-4-6-4zM2 12L12 2"/></svg>',
    lock: '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.2"><rect x="3" y="6.5" width="8" height="5.5" rx="1"/><path d="M4.8 6.5V4.8a2.2 2.2 0 014.4 0v1.7"/></svg>',
    unlock: '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.2"><rect x="3" y="6.5" width="8" height="5.5" rx="1"/><path d="M4.8 6.5V4.8a2.2 2.2 0 014.2-.9"/></svg>',
    caret: '<svg width="8" height="8" viewBox="0 0 8 8" fill="currentColor"><path d="M2.5 1.2L6 4 2.5 6.8z"/></svg>'
  };

  // ---------- viewport ----------
  function insetL(){ return document.body.classList.contains("nopanels") || document.body.classList.contains("nolayers") ? 0 : $("left").offsetWidth; }
  function insetR(){ return document.body.classList.contains("nopanels") ? 0 : insp.offsetWidth; }
  function apply(){
    stage.style.transform = "translate(" + view.x + "px," + view.y + "px) scale(" + view.k + ")";
    board.style.backgroundSize = (24*view.k) + "px " + (24*view.k) + "px"; board.style.backgroundPosition = view.x + "px " + view.y + "px";
    $("zoom").textContent = Math.round(view.k*100) + "%";
    try { sessionStorage.setItem(KEY, JSON.stringify(view)); } catch (e) {}
    drawOverlay();
  }
  function bounds(list){ var x0=1e9,y0=1e9,x1=-1e9,y1=-1e9; list.forEach(function(a){ x0=Math.min(x0,a.x); y0=Math.min(y0,a.y-24); x1=Math.max(x1,a.x+a.width); y1=Math.max(y1,a.y+a.height); }); return list.length ? {x:x0,y:y0,w:x1-x0,h:y1-y0} : null; }
  function fit(list){
    if (!list && doc) list = visible(doc.artboards).concat(visible(doc.notes).map(function(n){ var el = notes[n.id]; return { x: n.x, y: n.y + 24, width: n.width, height: el ? el.offsetHeight : 80 }; }));
    var b = bounds(list || []); if (!b) return;
    var L = insetL(), R = insetR(), W = innerWidth - L - R, pad = 70;
    var k = Math.min((W-pad*2)/b.w, (innerHeight-pad*2)/b.h, 1); k = Math.max(0.02, k);
    view = { k: k, x: L + (W - b.w*k)/2 - b.x*k, y: (innerHeight - b.h*k)/2 - b.y*k }; apply();
  }
  function zoomAt(cx, cy, nk){ nk = Math.max(0.02, Math.min(8, nk)); view.x = cx - (cx - view.x) * (nk / view.k); view.y = cy - (cy - view.y) * (nk / view.k); view.k = nk; apply(); }
  function step(f){ zoomAt(insetL() + (innerWidth - insetL() - insetR())/2, innerHeight/2, view.k * f); }

  // ---------- geometry ----------
  function frameRect(id){ return boards[id].frame.getBoundingClientRect(); }
  function elRect(el){ var r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; }
  function toScreen(id, r){ var f = frameRect(id); return { x: f.left + r.x*view.k, y: f.top + r.y*view.k, w: r.w*view.k, h: r.h*view.k }; }
  function toFrame(id, cx, cy){ var f = frameRect(id); return { x: (cx - f.left)/view.k, y: (cy - f.top)/view.k }; }
  function inRect(p, r){ return p.x >= r.x && p.y >= r.y && p.x <= r.x + r.w && p.y <= r.y + r.h; }
  function parseTranslate(s){ var m = String(s || "").trim().split(/\s+/); return { x: parseFloat(m[0]) || 0, y: parseFloat(m[1]) || 0 }; }
  function mat(a){ return { a: a[0], b: a[1], c: a[2], d: a[3], e: a[4], f: a[5] }; }
  function mul(m, n){ return { a: m.a*n.a + m.c*n.b, b: m.b*n.a + m.d*n.b, c: m.a*n.c + m.c*n.d, d: m.b*n.c + m.d*n.d, e: m.a*n.e + m.c*n.f + m.e, f: m.b*n.e + m.d*n.f + m.f }; }
  function inv(m){ var det = m.a*m.d - m.b*m.c || 1e-9; return { a: m.d/det, b: -m.b/det, c: -m.c/det, d: m.a/det, e: (m.c*m.f - m.d*m.e)/det, f: (m.b*m.e - m.a*m.f)/det }; }
  function tp(m, x, y){ return { x: m.a*x + m.c*y + m.e, y: m.b*x + m.d*y + m.f }; }
  // Splits an SVG transform attribute into a leading matrix (merging a leading translate or matrix) and the rest.
  function leadSplit(t){
    t = String(t || "").trim();
    var m = /^matrix\(\s*([^)]*)\)\s*,?\s*/.exec(t);
    if (m) { var v = m[1].split(/[\s,]+/).map(parseFloat); if (v.length === 6 && v.every(isFinite)) return { m: mat(v), rest: t.slice(m[0].length) }; }
    m = /^translate\(\s*([^)]*)\)\s*,?\s*/.exec(t);
    if (m) { var w = m[1].split(/[\s,]+/).map(parseFloat); if (isFinite(w[0])) return { m: mat([1,0,0,1,w[0],isFinite(w[1]) ? w[1] : 0]), rest: t.slice(m[0].length) }; }
    return { m: mat([1,0,0,1,0,0]), rest: t };
  }
  function boxState(el){
    var s = { el: el, rect: elRect(el), svg: isSvgChild(el), transform: el.getAttribute("transform"), translate: el.style.translate, width: el.style.width, height: el.style.height, display: el.style.display };
    if (s.svg) { var P = el.parentNode.getScreenCTM && el.parentNode.getScreenCTM(); s.pinv = P ? inv({ a: P.a, b: P.b, c: P.c, d: P.d, e: P.e, f: P.f }) : mat([1,0,0,1,0,0]); }
    return s;
  }
  // Moves and sizes an element so its box lands on target (artboard pixels), starting from state st.
  function applyBox(st, t){
    var el = st.el;
    if (st.svg) {
      var p0 = tp(st.pinv, st.rect.x, st.rect.y), p1 = tp(st.pinv, st.rect.x + st.rect.w, st.rect.y + st.rect.h);
      var q0 = tp(st.pinv, t.x, t.y), q1 = tp(st.pinv, t.x + t.w, t.y + t.h);
      var sx = Math.abs(p1.x - p0.x) > 1e-6 ? (q1.x - q0.x) / (p1.x - p0.x) : 1, sy = Math.abs(p1.y - p0.y) > 1e-6 ? (q1.y - q0.y) / (p1.y - p0.y) : 1;
      var N = { a: sx, b: 0, c: 0, d: sy, e: q0.x - sx*p0.x, f: q0.y - sy*p0.y };
      var sp = leadSplit(st.transform), M = mul(N, sp.m);
      var lead = (Math.abs(M.a-1) < 1e-6 && Math.abs(M.d-1) < 1e-6 && Math.abs(M.b) < 1e-6 && Math.abs(M.c) < 1e-6)
        ? (Math.abs(M.e) < 1e-4 && Math.abs(M.f) < 1e-4 ? "" : "translate(" + fmt(M.e) + " " + fmt(M.f) + ")")
        : "matrix(" + [M.a, M.b, M.c, M.d, M.e, M.f].map(function(v){ return String(Math.round(v*10000)/10000); }).join(" ") + ")";
      var tr = (lead + " " + sp.rest).trim();
      if (tr) el.setAttribute("transform", tr); else el.removeAttribute("transform");
      return;
    }
    var sized = Math.abs(t.w - st.rect.w) > 0.01 || Math.abs(t.h - st.rect.h) > 0.01;
    el.style.width = st.width; el.style.height = st.height; el.style.display = st.display;
    if (!el.getAttribute("style")) el.removeAttribute("style");
    if (sized) {
      var c = cs(el);
      if (c.display === "inline") el.style.display = "inline-block";
      var bx = c.boxSizing === "border-box" ? 0 : 1;
      var ex = bx * ((parseFloat(c.paddingLeft)||0) + (parseFloat(c.paddingRight)||0) + (parseFloat(c.borderLeftWidth)||0) + (parseFloat(c.borderRightWidth)||0));
      var ey = bx * ((parseFloat(c.paddingTop)||0) + (parseFloat(c.paddingBottom)||0) + (parseFloat(c.borderTopWidth)||0) + (parseFloat(c.borderBottomWidth)||0));
      if (Math.abs(t.w - st.rect.w) > 0.01) el.style.width = fmt(Math.max(0, t.w - ex)) + "px";
      if (Math.abs(t.h - st.rect.h) > 0.01) el.style.height = fmt(Math.max(0, t.h - ey)) + "px";
    }
    var base = parseTranslate(st.translate);
    el.style.translate = st.translate || "";
    var r = elRect(el), nx = base.x + t.x - r.x, ny = base.y + t.y - r.y;
    if (Math.abs(nx) < 0.005 && Math.abs(ny) < 0.005) el.style.removeProperty("translate"); else el.style.translate = fmt(nx) + "px " + fmt(ny) + "px";
    if (!el.getAttribute("style")) el.removeAttribute("style");
  }

  // ---------- undo ----------
  function snap(el, content){ var a = {}; for (var i = 0; i < el.attributes.length; i++) a[el.attributes[i].name] = el.attributes[i].value; var s = { attrs: a }; if (content) s.html = el.innerHTML; return s; }
  function restore(el, s){
    var names = []; for (var i = 0; i < el.attributes.length; i++) names.push(el.attributes[i].name);
    names.forEach(function(n){ if (!(n in s.attrs)) el.removeAttribute(n); });
    for (var n in s.attrs) if (el.getAttribute(n) !== s.attrs[n]) el.setAttribute(n, s.attrs[n]);
    if (s.html != null && el.innerHTML !== s.html) el.innerHTML = s.html;
  }
  function beginEdit(ab, el, content){ if (edit && edit.el === el && (!content || edit.content)) return; commitEdit(); edit = { ab: ab, el: el, before: snap(el, content), content: !!content }; }
  function commitEdit(noPush){
    if (!edit) return null; var e = edit; edit = null;
    if (!e.el.isConnected) return null;
    var after = snap(e.el, e.content);
    if (JSON.stringify(after) === JSON.stringify(e.before)) return null;
    var op = { kind: "attrs", ab: e.ab, path: pathOf(e.el), before: e.before, after: after };
    if (!noPush) push(op); else markDirty(e.ab);
    return op;
  }
  function push(op){ undoStack.push(op); if (undoStack.length > 300) undoStack.shift(); redoStack = []; touched(op); updateBar(); }
  function touched(op){
    if (op.kind === "batch") { op.ops.forEach(touched); return; }
    if (op.kind === "abGeom") { geomDirty[op.id] = 1; queueSave(); return; }
    if (op.kind === "abAdd" || op.kind === "abRemove" || op.kind === "page") return;
    markDirty(op.ab);
  }
  function applyOp(op, back){
    if (op.kind === "batch") { var list = back ? op.ops.slice().reverse() : op.ops; list.forEach(function(o){ applyOp(o, back); }); return; }
    if (op.kind === "abGeom") { setAbGeom(op.id, back ? op.before : op.after); select(op.id, null); return; }
    if (op.kind === "abAdd" || op.kind === "abRemove") { var add = (op.kind === "abAdd") !== !!back; if (add) addArtboard(op.a, op.after); else removeArtboard(op.a.id); return; }
    if (op.kind === "page") { renamePage(op.id, back ? op.before : op.after); return; }
    if (op.kind === "html") { var b = boards[op.ab]; if (b) loadFrame(b, back ? op.before : op.after, true, true); markDirty(op.ab); return; }
    var fd = fdocOf(op.ab); if (!fd) return;
    if (op.kind === "attrs") { var el = atPath(fd, op.path); if (el) { restore(el, back ? op.before : op.after); select(op.ab, el); } }
    else if (op.kind === "insert" || op.kind === "remove") {
      var parent = atPath(fd, op.pp); if (!parent) return;
      var doInsert = (op.kind === "insert") !== !!back;
      if (doInsert) { var n = op.node.cloneNode(true); parent.insertBefore(n, parent.children[op.i] || null); select(op.ab, n); }
      else { var c = parent.children[op.i]; if (c) c.remove(); select(op.ab, isRoot(parent) ? null : parent); }
    }
    touched(op);
  }
  function undo(){ endText(); commitEdit(); var op = undoStack.pop(); if (!op) return; applyOp(op, true); redoStack.push(op); afterChange(); }
  function redo(){ endText(); commitEdit(); var op = redoStack.pop(); if (!op) return; applyOp(op, false); undoStack.push(op); afterChange(); }
  function dropHistory(ab){ var f = function(op){ return !(op.ab === ab || (op.kind === "batch" && op.ops.some(function(o){ return o.ab === ab; }))); }; undoStack = undoStack.filter(f); redoStack = redoStack.filter(f); updateBar(); }
  function afterChange(){ renderLayers(); renderInspector(); drawOverlay(); updateBar(); }
  function insertOp(ab, parent, node, ref){ parent.insertBefore(node, ref || null); return { kind: "insert", ab: ab, pp: pathOf(parent), i: indexOf(node), node: node.cloneNode(true) }; }
  function removeOp(ab, node){ var parent = node.parentElement, op = { kind: "remove", ab: ab, pp: pathOf(parent), i: indexOf(node), node: node.cloneNode(true) }; node.remove(); return op; }

  // ---------- saving ----------
  function serialize(id){
    var b = boards[id]; if (b && !b.ready && b.local != null) return b.local;
    var fd = fdocOf(id); if (!fd) return null;
    var dt = (b.html || "").match(/^\s*<!doctype[^>]*>/i);
    return (dt ? dt[0] : (fd.doctype ? "<!doctype html>" : "")) + fd.documentElement.outerHTML;
  }
  function markDirty(ab){ if (ab) { dirty[ab] = 1; queueSave(); } }
  function status(t, bad){ var s = $("st"); s.textContent = t; s.className = bad ? "bad" : ""; $("cnt2").textContent = t; }
  function queueSave(){ clearTimeout(saveT); saveT = setTimeout(flush, 350); status("Unsaved changes"); }
  async function flush(){
    if (saving) { queueSave(); return; }
    if (texting) { queueSave(); return; }
    var ops = struct.splice(0), sent = {}, prevHtml = {}, wasPages = pageOps;
    Object.keys(pageOps).forEach(function(id){ ops.push({ type: "page", id: id, name: pageOps[id] }); }); pageOps = {};
    var ids = {}; Object.keys(dirty).concat(Object.keys(geomDirty)).forEach(function(id){ ids[id] = 1; });
    Object.keys(ids).forEach(function(id){
      var a = abOf(id), b = boards[id]; if (!a || !b) return;
      var op = { type: "set", id: id };
      if (dirty[id] && b.editable) { var html = serialize(id); if (html != null && html !== b.html) { op.html = html; op.prevHash = b.hash; sent[id] = html; prevHtml[id] = b.html; b.html = html; } }
      if (geomDirty[id]) { op.x = a.x; op.y = a.y; op.width = a.width; op.height = a.height; op.name = a.name; }
      if (op.html != null || geomDirty[id]) ops.push(op);
    });
    Object.keys(noteDirty).forEach(function(id){ var n = noteDirty[id]; ops.push({ type: "note", id: id, x: n.x, y: n.y }); });
    var wasDirty = dirty, wasGeom = geomDirty, wasNotes = noteDirty;
    dirty = {}; geomDirty = {}; noteDirty = {};
    if (!ops.length) { status("Saved"); return; }
    saving = true; status("Saving");
    try {
      var r = await fetch("relay://preview/save?f=" + encodeURIComponent(FILE), { method: "POST", headers: { "content-type": "application/json", "x-relay-canvas": TOKEN }, body: JSON.stringify({ ops: ops }) });
      var j = await r.json();
      if (!r.ok) throw new Error(j && j.error || ("HTTP " + r.status));
      last = j.mtime;
      Object.keys(sent).forEach(function(id){ if (boards[id]) boards[id].hash = hash(sent[id]); });
      if (migrate.length) { migrate = []; try { localStorage.removeItem(OVK); } catch (e) {} }
      if (j.conflicts && j.conflicts.length) {
        j.conflicts.forEach(function(id){ if (boards[id]) { boards[id].html = null; dropHistory(id); } });
        last = null; status("Changed on disk, reloaded " + j.conflicts.length + " artboard" + (j.conflicts.length > 1 ? "s" : ""), true);
      } else status("Saved");
    } catch (e) {
      Object.keys(wasDirty).forEach(function(id){ dirty[id] = 1; }); Object.keys(wasGeom).forEach(function(id){ geomDirty[id] = 1; });
      Object.keys(wasNotes).forEach(function(id){ if (!noteDirty[id]) noteDirty[id] = wasNotes[id]; });
      // b.html was moved ahead optimistically; put it back so the retry still sees the edit as unsaved.
      Object.keys(prevHtml).forEach(function(id){ if (boards[id] && boards[id].html === sent[id]) boards[id].html = prevHtml[id]; });
      Object.keys(wasPages).forEach(function(id){ if (!(id in pageOps)) pageOps[id] = wasPages[id]; });
      struct = ops.filter(function(o){ return o.type === "add" || o.type === "remove"; }).concat(struct);
      status("Save failed: " + (e && e.message || e) + ". Retrying", true);
      saving = false; clearTimeout(saveT); saveT = setTimeout(flush, 3000); return;
    }
    saving = false;
  }

  // ---------- document model ----------
  function place(it){ it.bx = it.x; it.by = it.y; var o = ov[it.id]; if (o && o.bx === it.bx && o.by === it.by && (o.x !== it.x || o.y !== it.y)) { it.x = o.x; it.y = o.y; migrate.push(it.id); } return it; }
  function norm(a, i){ return place({ id: String(a.id || a.name || ("artboard-" + (i+1))), name: String(a.name || a.title || ("Artboard " + (i+1))), x: +a.x || 0, y: +a.y || 0, width: +(a.width || a.w) || 1280, height: +(a.height || a.h) || 800, html: String(a.html || ""), page: a.page != null ? String(a.page) : null }); }
  function scripted(html){ return /<script[\s>]|\son[a-z]+\s*=\s*["']|javascript:/i.test(html); }
  // local: html produced here (color swap, undo of one) that the file does not have yet. b.html and
  // b.hash keep describing the file, and b.local stands in for the frame until it has loaded.
  function loadFrame(b, html, keepSel, local){
    var ed = !scripted(html);
    if (local) b.local = html; else { b.html = html; b.hash = hash(html); b.local = null; }
    b.editable = ed; b.ready = false;
    var old = b.frame, fr = document.createElement("iframe");
    fr.setAttribute("sandbox", ed ? "allow-same-origin" : "allow-scripts");
    fr.addEventListener("load", function(){ if (b.frame !== fr) return; b.ready = true; b.local = null; frameReady(b, keepSel); });
    fr.srcdoc = html;
    if (old) old.replaceWith(fr); else b.el.querySelector(".ab-frame").appendChild(fr);
    b.frame = fr;
    b.el.classList.toggle("ro", !ed);
  }
  function frameReady(b, keepSel){
    var fd = fdocOf(b.id);
    if (sel && sel.ab === b.id) {
      var el = fd && sel.path ? atPath(fd, sel.path) : null;
      sel.el = el && !isRoot(el) ? el : null; if (!sel.el) sel.path = null;
    }
    if (fd) {
      fd.addEventListener("keydown", function(e){ if (e.key === "Escape" || ((e.metaKey || e.ctrlKey) && e.key === "Enter")) { e.preventDefault(); endText(); } });
      if (fd.fonts && fd.fonts.ready) fd.fonts.ready.then(drawOverlay);
    }
    renderLayers(); if (sel && sel.ab === b.id) renderInspector(); drawOverlay();
  }
  function ensureBoard(a){
    var b = boards[a.id];
    if (b) return b;
    var el = document.createElement("div"); el.className = "ab";
    el.innerHTML = '<div class="ab-label"><b></b><span></span></div><div class="ab-frame"></div><div class="ab-shield"></div>';
    stage.appendChild(el);
    b = boards[a.id] = { el: el, html: null, hash: "", id: a.id, frame: null, editable: false, ready: false };
    var shield = el.querySelector(".ab-shield");
    shield.addEventListener("mousedown", function(e){ shieldDown(e, a.id); });
    shield.addEventListener("mousemove", function(e){ shieldMove(e, a.id); });
    shield.addEventListener("mouseleave", function(){ setHover(null); });
    shield.addEventListener("dblclick", function(e){ shieldDbl(e, a.id); });
    var lab = el.querySelector(".ab-label");
    lab.addEventListener("mousedown", function(e){ dragItem(e, a.id, "ab", lab); });
    return b;
  }
  function layoutBoard(a){
    var b = boards[a.id];
    b.el.style.left = a.x + "px"; b.el.style.top = a.y + "px"; b.el.style.width = a.width + "px"; b.el.style.height = a.height + "px";
    b.el.querySelector(".ab-label b").textContent = a.name; b.el.querySelector(".ab-label span").textContent = a.width + " x " + a.height;
  }
  function sync(data){
    var pages = (data.pages || []).map(function(p, i){ return { id: String(p.id || ("page-" + (i+1))), name: String(p.name || ("Page " + (i+1))) }; });
    if (!pages.length) pages = [{ id: "main", name: "Design" }];
    var first = pages[0].id;
    doc = { title: String(data.title || "Design"), pages: pages, artboards: (data.artboards || []).map(norm), notes: (data.notes || data.annotations || []).map(function(n, i){
      var t = String(n.text || ""), nl = t.indexOf("\n");
      return place({ id: "note:" + String(n.id || i), x: +n.x || 0, y: +n.y || 0, width: +(n.width || n.w) || 420, head: nl > 0 ? t.slice(0, nl) : "", body: nl > 0 ? t.slice(nl + 1) : t, page: n.page != null ? String(n.page) : null });
    }) };
    doc.artboards.forEach(function(a){ if (a.page == null || !pages.some(function(p){ return p.id === a.page; })) a.page = first; });
    doc.notes.forEach(function(n){ if (n.page == null || !pages.some(function(p){ return p.id === n.page; })) n.page = first; });
    if (!curPage || !pages.some(function(p){ return p.id === curPage; })) curPage = first;
    $("ttl").textContent = doc.title; $("ttl2").textContent = doc.title; document.title = doc.title;
    var seen = {};
    doc.artboards.forEach(function(a){
      seen[a.id] = 1;
      var b = ensureBoard(a);
      layoutBoard(a);
      if (b.html !== a.html) {
        if (b.html != null) { delete dirty[a.id]; dropHistory(a.id); }
        loadFrame(b, a.html, true);
      }
    });
    Object.keys(boards).forEach(function(id){ if (!seen[id]) { boards[id].el.remove(); delete boards[id]; if (sel && sel.ab === id) sel = null; } });
    var nseen = {};
    doc.notes.forEach(function(n){
      nseen[n.id] = 1;
      var el = notes[n.id];
      if (!el) {
        el = notes[n.id] = document.createElement("div"); el.className = "note"; stage.appendChild(el);
        el.addEventListener("mousedown", function(e){ dragItem(e, n.id, "note", el); });
      }
      el.style.left = n.x + "px"; el.style.top = n.y + "px"; el.style.width = n.width + "px";
      el.innerHTML = ""; if (n.head) { var hd = document.createElement("b"); hd.textContent = n.head; el.appendChild(hd); }
      el.appendChild(document.createTextNode(n.body));
    });
    Object.keys(notes).forEach(function(id){ if (!nseen[id]) { notes[id].remove(); delete notes[id]; } });
    if (migrate.length) { migrate.forEach(function(id){ if (id.indexOf("note:") === 0) { var n = doc.notes.filter(function(x){ return x.id === id; })[0]; if (n) noteDirty[id] = n; } else geomDirty[id] = 1; }); queueSave(); }
    ov = {};
    showPage();
    if (!fitted) { fit(); fitted = true; } else apply();
  }
  function setAbGeom(id, g){
    var a = abOf(id); if (!a) return;
    a.x = g.x; a.y = g.y; a.width = Math.max(1, Math.round(g.width)); a.height = Math.max(1, Math.round(g.height)); a.name = g.name;
    layoutBoard(a); geomDirty[id] = 1; queueSave();
  }
  function geomOf(a){ return { x: a.x, y: a.y, width: a.width, height: a.height, name: a.name }; }
  function uniqueId(base){ var id = base, n = 2; while (abOf(id)) id = base + "-" + (n++); return id; }
  function addArtboard(a, after){
    if (abOf(a.id)) return;
    var i = after ? doc.artboards.indexOf(abOf(after)) : -1;
    var copy = { id: a.id, name: a.name, page: a.page, x: a.x, y: a.y, width: a.width, height: a.height, html: a.html, bx: a.x, by: a.y };
    doc.artboards.splice(i >= 0 ? i + 1 : doc.artboards.length, 0, copy);
    var b = ensureBoard(copy); layoutBoard(copy); loadFrame(b, copy.html, false);
    struct.push({ type: "add", artboard: { id: copy.id, name: copy.name, page: copy.page, x: copy.x, y: copy.y, width: copy.width, height: copy.height, html: copy.html }, after: after || undefined });
    queueSave(); showPage(); select(copy.id, null);
  }
  function removeArtboard(id){
    var a = abOf(id); if (!a) return;
    doc.artboards.splice(doc.artboards.indexOf(a), 1);
    if (boards[id]) { boards[id].el.remove(); delete boards[id]; }
    delete dirty[id]; delete geomDirty[id];
    struct.push({ type: "remove", id: id }); queueSave();
    if (sel && sel.ab === id) sel = null;
    showPage(); afterChange();
  }
  function renamePage(id, name){ var p = doc.pages.filter(function(p){ return p.id === id; })[0]; if (!p) return; p.name = name; pageOps[id] = name; queueSave(); showPage(); }

  // ---------- pages ----------
  function setPage(id){
    endText(); commitEdit();
    curPage = id; try { sessionStorage.setItem(KEY + ".page", id); } catch (e) {}
    $("pgmenu").hidden = true; sel = null;
    showPage(); fit(); afterChange();
  }
  function showPage(){
    if (!doc) return;
    doc.artboards.forEach(function(a){ if (boards[a.id]) boards[a.id].el.style.display = a.page === curPage ? "" : "none"; });
    doc.notes.forEach(function(n){ if (notes[n.id]) notes[n.id].style.display = n.page === curPage ? "" : "none"; });
    var pg = doc.pages.filter(function(p){ return p.id === curPage; })[0];
    $("pgn").textContent = pg ? pg.name : "";
    $("pg").style.display = doc.pages.length > 1 ? "" : "none";
    var vis = visible(doc.artboards).length; $("cnt").textContent = vis + (vis === 1 ? " artboard" : " artboards");
    var menu = $("pgmenu"); menu.innerHTML = "";
    var list = $("pages"); list.innerHTML = "";
    doc.pages.forEach(function(p){
      var b = document.createElement("button"); b.textContent = p.name; if (p.id === curPage) b.className = "on"; b.onclick = function(){ setPage(p.id); }; menu.appendChild(b);
      var d = h("div", p.id === curPage ? "on" : "", p.name);
      d.onclick = function(){ if (p.id !== curPage) setPage(p.id); };
      d.ondblclick = function(){ inlineRename(d, p.name, function(v){ if (v && v !== p.name) push({ kind: "page", id: p.id, before: p.name, after: v }), renamePage(p.id, v); }); };
      list.appendChild(d);
    });
    afterChange();
  }
  function inlineRename(host, value, done){
    var inp = h("input"); inp.value = value; host.textContent = ""; host.appendChild(inp); inp.focus(); inp.select();
    var fin = false;
    function end(ok){ if (fin) return; fin = true; var v = inp.value.trim(); if (ok) done(v); afterChange(); showPage(); }
    inp.onkeydown = function(e){ e.stopPropagation(); if (e.key === "Enter") end(true); else if (e.key === "Escape") end(false); };
    inp.onblur = function(){ end(true); };
    inp.onmousedown = function(e){ e.stopPropagation(); };
  }

  // ---------- selection and overlay ----------
  function select(id, el){
    if (el && isRoot(el)) el = null;
    sel = id ? { ab: id, el: el || null, path: el ? pathOf(el) : null } : null;
    Object.keys(boards).forEach(function(k){ boards[k].el.classList.toggle("sel", !!sel && k === id && !sel.el); if (!sel || k !== id) boards[k].el.classList.remove("live"); });
    if (sel) { openAb[id] = 1; for (var n = el && el.parentElement; n && !isRoot(n); n = n.parentElement) openEl[id + "|" + pathOf(n).join(".")] = 1; }
    afterChange();
    var row = lyr.querySelector(".cv-row.on"); if (row) row.scrollIntoView({ block: "nearest" });
  }
  function setHover(el){ if (hover === el) return; hover = el; drawOverlay(); }
  function box(cls, r){ var d = h("div", "cv-box " + cls); d.style.left = r.x + "px"; d.style.top = r.y + "px"; d.style.width = Math.max(0, r.w) + "px"; d.style.height = Math.max(0, r.h) + "px"; ovl.appendChild(d); return d; }
  function selRect(){
    if (!sel || !boards[sel.ab] || boards[sel.ab].el.style.display === "none") return null;
    if (!sel.el) { var f = frameRect(sel.ab); return { x: f.left, y: f.top, w: f.width, h: f.height }; }
    if (!sel.el.isConnected) return null;
    var r = elRect(sel.el); if (!r.w && !r.h) return null;
    return toScreen(sel.ab, r);
  }
  function drawOverlay(){
    ovl.innerHTML = "";
    if (!doc) return;
    if (hover && hover.isConnected && (!sel || hover !== sel.el)) { var id = abOfEl(hover); if (id && boards[id].el.style.display !== "none") { var r = elRect(hover); if (r.w || r.h) box("hov", toScreen(id, r)); } }
    var s = selRect();
    if (s) {
      if (sel.el) box("sel", s);
      if (!texting) ["nw","n","ne","e","se","s","sw","w"].forEach(function(k){
        var x = k.indexOf("w") >= 0 ? s.x : k.indexOf("e") >= 0 ? s.x + s.w : s.x + s.w/2;
        var y = k.indexOf("n") >= 0 ? s.y : k.indexOf("s") >= 0 ? s.y + s.h : s.y + s.h/2;
        if ((k === "n" || k === "s") && s.w < 24) return; if ((k === "e" || k === "w") && s.h < 24) return;
        var d = h("div", "cv-h"); d.style.left = x + "px"; d.style.top = y + "px";
        d.style.cursor = (k === "n" || k === "s") ? "ns-resize" : (k === "e" || k === "w") ? "ew-resize" : (k === "nw" || k === "se") ? "nwse-resize" : "nesw-resize";
        d.addEventListener("mousedown", function(e){ resizeStart(e, k); });
        ovl.appendChild(d);
      });
      if (sel.el) { var r0 = elRect(sel.el), dm = h("div", "cv-dim", fmt(r0.w) + " x " + fmt(r0.h)); dm.style.left = (s.x + s.w/2) + "px"; dm.style.top = (s.y + s.h) + "px"; ovl.appendChild(dm); }
    }
    guides.forEach(function(g){ var d = h("div", "cv-guide"); d.style.left = g.x + "px"; d.style.top = g.y + "px"; d.style.width = (g.w || 1) + "px"; d.style.height = (g.h || 1) + "px"; ovl.appendChild(d); });
  }

  // ---------- canvas pointer ----------
  function hitTest(id, p){
    var fd = fdocOf(id); if (!fd) return null;
    var list = fd.elementsFromPoint(p.x, p.y);
    for (var i = 0; i < list.length; i++) { var el = list[i]; if (isRoot(el)) return null; if (locked(el)) continue; return el; }
    return null;
  }
  var hoverQ = null;
  function shieldMove(e, id){
    if (e.buttons || tool !== "move" || spaceDown) return;
    var x = e.clientX, y = e.clientY;
    if (hoverQ) return; hoverQ = requestAnimationFrame(function(){ hoverQ = null; if (!boards[id]) return; setHover(hitTest(id, toFrame(id, x, y))); });
  }
  function shieldDown(e, id){
    if (e.button !== 0 || spaceDown) return;
    var b = boards[id];
    endText(); commitEdit();
    if (!b.editable || !b.ready) { select(id, null); return; }
    e.stopPropagation(); e.preventDefault();
    var p = toFrame(id, e.clientX, e.clientY);
    if (tool === "rect" || tool === "text") { createAt(e, id, p); return; }
    var hit = hitTest(id, p);
    var cur = sel && sel.ab === id && sel.el && sel.el.isConnected && !locked(sel.el) && inRect(p, elRect(sel.el)) ? sel.el : null;
    if (!cur) select(id, hit);
    if (!cur && !hit) { dragItem(e, id, "ab", b.el.querySelector(".ab-label")); return; }
    moveStart(e, id, cur || hit, function(){ if (cur && hit && hit !== cur) select(id, hit); });
  }
  function shieldDbl(e, id){
    var b = boards[id];
    if (!b.editable) { select(id, null); b.el.classList.add("live"); return; }
    if (sel && sel.ab === id && sel.el) {
      if (!isSvg(sel.el) && leafText(sel.el)) startText(id, sel.el, false, toFrame(id, e.clientX, e.clientY));
      else if (isSvg(sel.el) && texty(sel.el)) { var ta = insp.querySelector("textarea"); if (ta) { ta.focus(); ta.select(); } }
    }
  }
  function snapTargets(id, el){
    var a = abOf(id), xs = [0, a.width/2, a.width], ys = [0, a.height/2, a.height];
    var parent = el.parentElement, sibs = parent ? kids(parent) : [];
    if (parent && !isRoot(parent)) sibs.push(parent);
    sibs.slice(0, 200).forEach(function(s){ if (s === el) return; var r = elRect(s); if (!r.w && !r.h) return; xs.push(r.x, r.x + r.w/2, r.x + r.w); ys.push(r.y, r.y + r.h/2, r.y + r.h); });
    return { xs: xs, ys: ys };
  }
  function snapMove(id, t, tg){
    var thr = 5 / view.k, best = function(vals, cands){ var bd = null; vals.forEach(function(v, i){ cands.forEach(function(c){ var d = c - v; if (Math.abs(d) <= thr && (bd === null || Math.abs(d) < Math.abs(bd.d))) bd = { d: d, at: c }; }); }); return bd; };
    var bx = best([t.x, t.x + t.w/2, t.x + t.w], tg.xs), by = best([t.y, t.y + t.h/2, t.y + t.h], tg.ys);
    guides = [];
    var f = frameRect(id);
    if (bx) { t.x += bx.d; guides.push({ x: f.left + bx.at*view.k, y: f.top, h: f.height }); }
    if (by) { t.y += by.d; guides.push({ x: f.left, y: f.top + by.at*view.k, w: f.width }); }
    return t;
  }
  function moveStart(e, id, el, onClick){
    var sx = e.clientX, sy = e.clientY, st = null, moved = false, alt = e.altKey, dupOp = null, tg = null;
    function mv(ev){
      if (!moved && Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) < 3) return;
      if (!moved) {
        moved = true;
        if (alt && el.parentElement) { var c = el.cloneNode(true); c.removeAttribute("id"); dupOp = insertOp(id, el.parentElement, c, el.nextSibling); el = c; select(id, el); }
        st = boxState(el); beginEdit(id, el); tg = snapTargets(id, el);
      }
      var dx = (ev.clientX - sx) / view.k, dy = (ev.clientY - sy) / view.k;
      if (ev.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
      var t = { x: st.rect.x + dx, y: st.rect.y + dy, w: st.rect.w, h: st.rect.h };
      if (!ev.metaKey) t = snapMove(id, t, tg); else guides = [];
      applyBox(st, t); drawOverlay(); refreshInspector();
    }
    function up(){
      removeEventListener("mousemove", mv); removeEventListener("mouseup", up); guides = [];
      if (!moved) { onClick && onClick(); return; }
      var op = commitEdit(true);
      if (dupOp) push(op ? { kind: "batch", ops: [dupOp, op] } : dupOp); else if (op) push(op);
      afterChange();
    }
    addEventListener("mousemove", mv); addEventListener("mouseup", up);
  }
  function resizeStart(e, k){
    if (e.button !== 0 || !sel) return;
    e.stopPropagation(); e.preventDefault();
    var id = sel.ab, el = sel.el, sx = e.clientX, sy = e.clientY, moved = false;
    var a = abOf(id), g0 = geomOf(a);
    var st = el ? boxState(el) : null, r0 = el ? st.rect : { x: 0, y: 0, w: a.width, h: a.height };
    var ratio = r0.w / (r0.h || 1);
    function mv(ev){
      var dx = (ev.clientX - sx) / view.k, dy = (ev.clientY - sy) / view.k;
      if (!moved) { moved = true; if (el) beginEdit(id, el); }
      var x0 = r0.x, y0 = r0.y, x1 = r0.x + r0.w, y1 = r0.y + r0.h;
      if (k.indexOf("w") >= 0) x0 += dx; if (k.indexOf("e") >= 0) x1 += dx;
      if (k.indexOf("n") >= 0) y0 += dy; if (k.indexOf("s") >= 0) y1 += dy;
      if (ev.altKey) { if (k.indexOf("w") >= 0) x1 -= dx; if (k.indexOf("e") >= 0) x0 -= dx; if (k.indexOf("n") >= 0) y1 -= dy; if (k.indexOf("s") >= 0) y0 -= dy; }
      var w = Math.max(1, x1 - x0), hh = Math.max(1, y1 - y0);
      if (ev.shiftKey && k.length === 2) { if (w / hh > ratio) hh = w / ratio; else w = hh * ratio; if (k.indexOf("w") >= 0) x0 = x1 - w; if (k.indexOf("n") >= 0) y0 = y1 - hh; }
      if (el) { applyBox(st, { x: x0, y: y0, w: w, h: hh }); refreshInspector(); }
      else setAbGeom(id, { x: Math.round(g0.x + x0), y: Math.round(g0.y + y0), width: Math.round(w), height: Math.round(hh), name: g0.name });
      drawOverlay();
    }
    function up(){
      removeEventListener("mousemove", mv); removeEventListener("mouseup", up);
      if (!moved) return;
      if (el) commitEdit(); else push({ kind: "abGeom", id: id, before: g0, after: geomOf(a) });
      afterChange();
    }
    addEventListener("mousemove", mv); addEventListener("mouseup", up);
  }
  function dragItem(e, id, kind, handle){
    if (e.button !== 0 || spaceDown) return;
    e.stopPropagation(); e.preventDefault();
    endText(); commitEdit();
    var it = kind === "note" ? doc.notes.filter(function(x){ return x.id === id; })[0] : abOf(id);
    if (!it) return;
    if (kind === "ab") select(id, null);
    var sx = e.clientX, sy = e.clientY, ox = it.x, oy = it.y, g0 = kind === "ab" ? geomOf(it) : null, moved = false;
    var el = kind === "note" ? notes[id] : boards[id].el;
    handle.classList.add("dragging");
    function mv(ev){ moved = true; it.x = Math.round(ox + (ev.clientX - sx) / view.k); it.y = Math.round(oy + (ev.clientY - sy) / view.k); el.style.left = it.x + "px"; el.style.top = it.y + "px"; drawOverlay(); }
    function up(){
      handle.classList.remove("dragging"); removeEventListener("mousemove", mv); removeEventListener("mouseup", up);
      if (!moved || (it.x === ox && it.y === oy)) return;
      if (kind === "note") { noteDirty[id] = it; queueSave(); }
      else push({ kind: "abGeom", id: id, before: g0, after: geomOf(it) });
      renderInspector();
    }
    addEventListener("mousemove", mv); addEventListener("mouseup", up);
  }
  function createAt(e, id, p){
    var fd = fdocOf(id), body = fd.body, el = fd.createElement("div"), isText = tool === "text";
    if (!isText) el.setAttribute("data-name", "Rectangle");
    el.setAttribute("style", isText ? "position:absolute;left:0px;top:0px;font-size:24px;line-height:1.25;white-space:pre-wrap;z-index:1" : "position:absolute;left:0px;top:0px;width:1px;height:1px;background:#D9D9D9;z-index:1");
    if (isText) el.textContent = "Text";
    body.appendChild(el);
    var r = elRect(el), bx = p.x - r.x, by = p.y - r.y;
    el.style.left = fmt(bx) + "px"; el.style.top = fmt(by) + "px";
    setTool("move");
    if (isText) { var op = { kind: "insert", ab: id, pp: [], i: indexOf(el), node: el.cloneNode(true) }; push(op); select(id, el); startText(id, el, true); return; }
    var sx = e.clientX, sy = e.clientY;
    select(id, el);
    function mv(ev){
      var dx = (ev.clientX - sx) / view.k, dy = (ev.clientY - sy) / view.k;
      if (ev.shiftKey) { var m = Math.max(Math.abs(dx), Math.abs(dy)); dx = dx < 0 ? -m : m; dy = dy < 0 ? -m : m; }
      el.style.left = fmt(bx + Math.min(0, dx)) + "px"; el.style.top = fmt(by + Math.min(0, dy)) + "px";
      el.style.width = fmt(Math.abs(dx)) + "px"; el.style.height = fmt(Math.abs(dy)) + "px"; drawOverlay();
    }
    function up(){
      removeEventListener("mousemove", mv); removeEventListener("mouseup", up);
      if ((parseFloat(el.style.width) || 0) < 3 && (parseFloat(el.style.height) || 0) < 3) { el.style.width = "100px"; el.style.height = "100px"; }
      push({ kind: "insert", ab: id, pp: [], i: indexOf(el), node: el.cloneNode(true) });
      select(id, el);
    }
    addEventListener("mousemove", mv); addEventListener("mouseup", up);
  }
  function startText(id, el, selectAll, at){
    endText(); commitEdit();
    beginEdit(id, el, true);
    texting = { ab: id, el: el };
    el.setAttribute("contenteditable", "plaintext-only");
    boards[id].el.classList.add("texting");
    el.addEventListener("blur", endText);
    el.focus();
    var fd = el.ownerDocument, s = fd.getSelection(), rg = !selectAll && at && fd.caretRangeFromPoint ? fd.caretRangeFromPoint(at.x, at.y) : null;
    if (s) { if (rg && el.contains(rg.startContainer)) { s.removeAllRanges(); s.addRange(rg); } else { s.selectAllChildren(el); if (!selectAll) s.collapseToEnd(); } }
    drawOverlay();
  }
  function endText(){
    if (!texting) return;
    var t = texting; texting = null;
    t.el.removeEventListener("blur", endText);
    t.el.removeAttribute("contenteditable");
    // Give the keyboard back to the canvas, or shortcuts would keep landing in the artboard frame.
    try { var sl = t.el.ownerDocument.getSelection(); if (sl) sl.removeAllRanges(); t.el.blur(); } catch (e) {}
    window.focus(); if (document.activeElement && document.activeElement.tagName === "IFRAME") document.activeElement.blur();
    if (boards[t.ab]) boards[t.ab].el.classList.remove("texting");
    commitEdit();
    afterChange();
  }

  // ---------- element actions ----------
  function deleteSel(){
    if (!sel) return;
    if (!sel.el) { var a = abOf(sel.ab); if (!a) return; var html = boards[sel.ab].editable ? serialize(sel.ab) || a.html : a.html; var i = doc.artboards.indexOf(a); var prev = i > 0 ? doc.artboards[i-1].id : null;
      var copy = { id: a.id, name: a.name, page: a.page, x: a.x, y: a.y, width: a.width, height: a.height, html: html };
      undoStack.push({ kind: "abRemove", a: copy, after: prev }); redoStack = []; removeArtboard(a.id); return; }
    var id = sel.ab, el = sel.el, parent = el.parentElement;
    push(removeOp(id, el)); select(id, isRoot(parent) ? null : parent);
  }
  function duplicateSel(){
    if (!sel) return;
    if (!sel.el) { var a = abOf(sel.ab), html = boards[sel.ab].editable ? serialize(sel.ab) || a.html : a.html;
      // Lands in the first free spot to the right of everything sharing its row, so nothing overlaps.
      var right = a.x + a.width; visible(doc.artboards).forEach(function(o){ if (o.y < a.y + a.height && o.y + o.height > a.y) right = Math.max(right, o.x + o.width); });
      var copy = { id: uniqueId(a.id + "-copy"), name: a.name + " copy", page: a.page, x: right + 120, y: a.y, width: a.width, height: a.height, html: html };
      undoStack.push({ kind: "abAdd", a: copy, after: a.id }); redoStack = []; addArtboard(copy, a.id); return; }
    var id = sel.ab, el = sel.el, c = el.cloneNode(true); c.removeAttribute("id");
    var op = insertOp(id, el.parentElement, c, el.nextSibling);
    var st = boxState(c); beginEdit(id, c); applyBox(st, { x: st.rect.x + 16, y: st.rect.y + 16, w: st.rect.w, h: st.rect.h }); var mv = commitEdit(true);
    push(mv ? { kind: "batch", ops: [op, mv] } : op); select(id, c);
  }
  function restack(dir, toEnd){
    if (!sel || !sel.el) return;
    var id = sel.ab, el = sel.el, parent = el.parentElement, list = kids(parent), i = list.indexOf(el);
    var j = toEnd ? (dir > 0 ? list.length - 1 : 0) : Math.max(0, Math.min(list.length - 1, i + dir));
    if (j === i) return;
    var rem = removeOp(id, el);
    var rest = kids(parent), ref = rest[j] || null;
    var ins = insertOp(id, parent, el, ref);
    push({ kind: "batch", ops: [rem, ins] }); select(id, el);
  }
  function nudge(dx, dy){
    if (!sel) return;
    if (!sel.el) { var a = abOf(sel.ab), g0 = geomOf(a); setAbGeom(sel.ab, { x: a.x + dx, y: a.y + dy, width: a.width, height: a.height, name: a.name }); push({ kind: "abGeom", id: sel.ab, before: g0, after: geomOf(a) }); drawOverlay(); return; }
    var st = boxState(sel.el); beginEdit(sel.ab, sel.el); applyBox(st, { x: st.rect.x + dx, y: st.rect.y + dy, w: st.rect.w, h: st.rect.h }); commitEdit(); drawOverlay(); refreshInspector();
  }
  function toggleHidden(id, el){
    beginEdit(id, el);
    if (el.style.visibility === "hidden") { el.style.removeProperty("visibility"); if (!el.getAttribute("style")) el.removeAttribute("style"); }
    else el.style.visibility = "hidden";
    commitEdit(); afterChange();
  }
  function toggleLock(id, el){ beginEdit(id, el); if (el.hasAttribute("data-locked")) el.removeAttribute("data-locked"); else el.setAttribute("data-locked", ""); commitEdit(); afterChange(); }
  function pasteMarkup(text){
    if (!sel || !boards[sel.ab] || !fdocOf(sel.ab)) return false;
    var id = sel.ab, fd = fdocOf(id), parent = sel.el ? sel.el.parentElement : fd.body, ref = sel.el ? sel.el.nextSibling : null;
    var tmp = isSvg(parent) ? fd.createElementNS(SVGNS, "g") : fd.createElement("div");
    tmp.innerHTML = text;
    var nodes = Array.prototype.filter.call(tmp.children, function(n){ return !/^(script|style|link|meta)$/i.test(n.localName); });
    if (!nodes.length) return false;
    nodes.forEach(function(n){ n.querySelectorAll("script").forEach(function(s){ s.remove(); }); Array.prototype.slice.call(n.attributes).forEach(function(at){ if (/^on/i.test(at.name)) n.removeAttribute(at.name); }); });
    var ops = nodes.map(function(n){ return insertOp(id, parent, n, ref); });
    push(ops.length === 1 ? ops[0] : { kind: "batch", ops: ops }); select(id, nodes[nodes.length - 1]);
    return true;
  }
  function insertImage(id, src, at){
    var fd = fdocOf(id); if (!fd) return;
    var img = fd.createElement("img"); img.setAttribute("data-name", "Image");
    var probe = new Image();
    probe.onload = function(){
      var a = abOf(id), w = probe.naturalWidth || 200, hh = probe.naturalHeight || 200, s = Math.min(1, (a.width * 0.6) / w, (a.height * 0.6) / hh);
      w = Math.round(w * s); hh = Math.round(hh * s);
      var x = at ? at.x - w/2 : (a.width - w)/2, y = at ? at.y - hh/2 : (a.height - hh)/2;
      img.setAttribute("src", src);
      img.setAttribute("style", "position:absolute;left:" + fmt(x) + "px;top:" + fmt(y) + "px;width:" + w + "px;height:" + hh + "px;z-index:1");
      push(insertOp(id, fd.body, img, null)); select(id, img);
    };
    probe.src = src;
  }

  // ---------- colors ----------
  var COLOR_RE = /(?<!url\(|href=["']|&|[\w-])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w-])|rgba?\(\s*[\d.]+%?\s*[,\s]\s*[\d.]+%?\s*[,\s]\s*[\d.]+%?\s*(?:[,\/]\s*[\d.]+%?\s*)?\)/gi;
  function hex2(n){ n = Math.max(0, Math.min(255, Math.round(n))); return (n < 16 ? "0" : "") + n.toString(16); }
  function normColor(s){
    s = String(s || "").trim().toLowerCase();
    if (s[0] === "#") { var x = s.slice(1); if (x.length === 3 || x.length === 4) x = x.split("").map(function(c){ return c + c; }).join(""); if (x.length === 8 && x.slice(6) === "ff") x = x.slice(0, 6); return "#" + x; }
    var m = /rgba?\(([^)]*)\)/.exec(s); if (!m) return null;
    var p = m[1].split(/[\s,\/]+/).filter(Boolean).map(function(v, i){ return v.indexOf("%") > 0 ? parseFloat(v) * (i < 3 ? 2.55 : 0.01) : parseFloat(v); });
    var out = "#" + hex2(p[0]) + hex2(p[1]) + hex2(p[2]);
    if (p.length > 3 && p[3] < 1) out += hex2(p[3] * 255);
    return out;
  }
  function docColors(html){ var counts = {}; (html.replace(/data:[^"')\s]+/g, "").match(COLOR_RE) || []).forEach(function(c){ var k = normColor(c); if (k) counts[k] = (counts[k] || 0) + 1; }); return Object.keys(counts).map(function(k){ return { c: k, n: counts[k] }; }).sort(function(a, b){ return b.n - a.n; }); }
  function replaceColor(html, from, to){ return html.replace(COLOR_RE, function(m){ return normColor(m) === from ? to : m; }); }
  // Computed colors come back as rgb()/rgba(); the swatch wants #rrggbb.
  function toHex(c){ var n = normColor(c); return n ? n.slice(0, 7) : null; }
  function nice(v){ v = String(v || ""); return /^rgba?\(/.test(v) ? normColor(v) : v; }
  function alphaOf(c){ var n = normColor(c); return n && n.length === 9 ? parseInt(n.slice(7), 16) / 255 : 1; }

  // ---------- layers panel ----------
  function lrow(depth, opts){
    var r = h("div", "cv-row" + (opts.on ? " on" : "") + (opts.cls ? " " + opts.cls : ""));
    r.style.paddingLeft = (6 + depth * 14) + "px";
    var car = h("span", "cv-car" + (opts.open ? " open" : "")); if (opts.caret) car.innerHTML = ICON.caret;
    car.onmousedown = function(e){ e.stopPropagation(); }; car.onclick = function(e){ e.stopPropagation(); if (opts.caret) opts.toggle(); };
    r.appendChild(car);
    var ic = h("span", "cv-ic"); ic.innerHTML = ICON[opts.icon] || ICON.rect; r.appendChild(ic);
    var nm = h("span", "cv-nm", opts.name); r.appendChild(nm);
    (opts.tools || []).forEach(function(t){ var b = h("button", "cv-tg" + (t.set ? " set" : "")); b.title = t.title; b.innerHTML = t.icon; b.onmousedown = function(e){ e.stopPropagation(); }; b.onclick = function(e){ e.stopPropagation(); t.run(); }; r.appendChild(b); });
    r.onclick = opts.click; r.ondblclick = function(e){ e.stopPropagation(); if (opts.rename) inlineRename(nm, opts.name, opts.rename); };
    if (opts.el) { r.onmouseenter = function(){ setHover(opts.el); }; r.onmouseleave = function(){ setHover(null); }; }
    lyr.appendChild(r);
    return r;
  }
  var dragRow = null;
  function walk(id, parent, depth){
    var list = kids(parent), max = 400;
    list.slice(0, max).forEach(function(el){
      var key = id + "|" + pathOf(el).join("."), sub = kids(el), open = !!openEl[key];
      var hid = el.style.visibility === "hidden", lk = el.hasAttribute("data-locked");
      var r = lrow(depth, { name: layerName(el), icon: kindOf(el), on: sel && sel.el === el, cls: hid ? "dim" : "", caret: sub.length > 0, open: open, el: el,
        toggle: function(){ if (openEl[key]) delete openEl[key]; else openEl[key] = 1; renderLayers(); },
        click: function(){ endText(); commitEdit(); select(id, el); },
        rename: function(v){ beginEdit(id, el); if (v) el.setAttribute("data-name", v); else el.removeAttribute("data-name"); commitEdit(); },
        tools: [
          { icon: lk ? ICON.lock : ICON.unlock, set: lk, title: lk ? "Unlock" : "Lock", run: function(){ toggleLock(id, el); } },
          { icon: hid ? ICON.eyeOff : ICON.eye, set: hid, title: hid ? "Show" : "Hide", run: function(){ toggleHidden(id, el); } }
        ] });
      r.draggable = true;
      r.ondragstart = function(e){ dragRow = { id: id, el: el }; e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", ""); };
      r.ondragend = function(){ dragRow = null; lyr.querySelectorAll(".drop-before,.drop-after").forEach(function(x){ x.classList.remove("drop-before", "drop-after"); }); };
      r.ondragover = function(e){
        if (!dragRow || dragRow.id !== id || dragRow.el === el || dragRow.el.contains(el) || isSvg(el.parentElement) !== isSvg(dragRow.el.parentElement)) return;
        e.preventDefault(); var rc = r.getBoundingClientRect(), after = e.clientY > rc.top + rc.height/2;
        r.classList.toggle("drop-after", after); r.classList.toggle("drop-before", !after);
      };
      r.ondragleave = function(){ r.classList.remove("drop-before", "drop-after"); };
      r.ondrop = function(e){
        e.preventDefault(); var after = r.classList.contains("drop-after"); r.classList.remove("drop-before", "drop-after");
        if (!dragRow || dragRow.el === el) return;
        var node = dragRow.el, rem = removeOp(id, node), ins = insertOp(id, el.parentElement, node, after ? el.nextSibling : el);
        push({ kind: "batch", ops: [rem, ins] }); select(id, node);
      };
      if (open) walk(id, el, depth + 1);
    });
    if (list.length > max) lyr.appendChild(h("div", "cv-more", (list.length - max) + " more layers"));
  }
  function renderLayers(){
    var top = lyr.scrollTop; lyr.innerHTML = "";
    if (!doc) return;
    visible(doc.artboards).forEach(function(a){
      var b = boards[a.id], fd = fdocOf(a.id), open = !!openAb[a.id];
      lrow(0, { name: a.name, icon: "frame", cls: "ab-row", on: sel && sel.ab === a.id && !sel.el, caret: !!fd && kids(fd.body).length > 0, open: open,
        toggle: function(){ if (openAb[a.id]) delete openAb[a.id]; else openAb[a.id] = 1; renderLayers(); },
        click: function(){ endText(); commitEdit(); select(a.id, null); },
        rename: function(v){ if (!v || v === a.name) return; var g0 = geomOf(a); a.name = v; layoutBoard(a); push({ kind: "abGeom", id: a.id, before: g0, after: geomOf(a) }); } });
      if (open && fd) walk(a.id, fd.body, 1);
    });
    lyr.scrollTop = top;
  }

  // ---------- inspector ----------
  function sec(title, extra){ var s = h("div", "cv-sec"); if (title) { var t = h("div", "cv-sec-h", title); if (extra) t.appendChild(h("span", "", extra)); s.appendChild(t); } insp.appendChild(s); return s; }
  // A field edits one element: it snapshots on the first change, applies live while typing, commits on change.
  function bindEdit(input, id, target, setter){
    input.addEventListener("input", function(){ if (!target) return; beginEdit(id, target, input.tagName === "TEXTAREA"); setter(input.value); drawOverlay(); renderLayersSoon(); });
    input.addEventListener("change", function(){ if (!target) return; beginEdit(id, target, input.tagName === "TEXTAREA"); setter(input.value); commitEdit(); drawOverlay(); refreshInspector(); renderLayersSoon(); if (input.tagName === "SELECT") input.blur(); });
    input.addEventListener("keydown", function(e){ e.stopPropagation(); if (e.key === "Enter" && input.tagName !== "TEXTAREA") input.blur(); if (e.key === "Escape") input.blur(); });
  }
  var lsT = null; function renderLayersSoon(){ clearTimeout(lsT); lsT = setTimeout(renderLayers, 250); }
  function field(parent, label, get, onSet, opts){
    opts = opts || {};
    var f = h("div", "cv-f" + (opts.full ? " full" : "") + (opts.textarea ? " ta" : ""));
    if (label) f.appendChild(h("label", "", label));
    var inp;
    if (opts.options) { inp = h("select"); opts.options.forEach(function(o){ var op = h("option", "", o[1]); op.value = o[0]; inp.appendChild(op); }); }
    else if (opts.textarea) inp = h("textarea");
    else { inp = h("input"); inp.type = "text"; inp.spellcheck = false; if (opts.list) inp.setAttribute("list", opts.list); }
    if (opts.placeholder) inp.placeholder = opts.placeholder;
    f.appendChild(inp);
    var refresh = function(){ if (document.activeElement !== inp) { var v = get(); inp.value = v == null ? "" : v; } };
    refresh(); refreshers.push(refresh);
    bindEdit(inp, opts.ab, opts.target, onSet);
    if (opts.scrub && label) {
      var lb = f.querySelector("label");
      lb.onmousedown = function(e){
        e.preventDefault(); var sx = e.clientX, v0 = parseFloat(inp.value) || 0, moved = false;
        function mv(ev){ moved = true; var nv = v0 + Math.round((ev.clientX - sx) / 2) * (ev.shiftKey ? 10 : 1) * (opts.scrub || 1); if (opts.min != null) nv = Math.max(opts.min, nv); inp.value = fmt(nv); inp.dispatchEvent(new Event("input")); }
        function up(){ removeEventListener("mousemove", mv); removeEventListener("mouseup", up); if (moved) inp.dispatchEvent(new Event("change")); }
        addEventListener("mousemove", mv); addEventListener("mouseup", up);
      };
      inp.addEventListener("keydown", function(e){ if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); var d = (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 10 : 1) * (opts.scrub || 1); inp.value = fmt((parseFloat(inp.value) || 0) + d); inp.dispatchEvent(new Event("change")); } });
    }
    parent.appendChild(f);
    return inp;
  }
  function colorField(parent, label, get, onSet, opts){
    opts = opts || {};
    var f = h("div", "cv-f" + (opts.full !== false ? " full" : ""));
    var sw = h("span", "cv-sw"), chip = h("i"), pick = h("input"); pick.type = "color"; sw.appendChild(chip); sw.appendChild(pick); f.appendChild(sw);
    var inp = h("input"); inp.type = "text"; inp.spellcheck = false; f.appendChild(inp);
    if (label) { var lb = h("label", "", label); lb.style.cursor = "default"; f.appendChild(lb); }
    var refresh = function(){ var v = get() || ""; chip.style.background = v; var hx = toHex(v); pick.value = hx || "#000000"; if (document.activeElement !== inp) inp.value = v; };
    refresh(); refreshers.push(refresh);
    bindEdit(inp, opts.ab, opts.target, function(v){ onSet(v); chip.style.background = v; });
    var live = function(final){ if (!opts.target) return; beginEdit(opts.ab, opts.target); var a = alphaOf(get()), v = pick.value; if (a < 1) v = v + hex2(a * 255); onSet(v); chip.style.background = v; inp.value = v; drawOverlay(); if (final) { commitEdit(); refreshInspector(); } };
    pick.addEventListener("input", function(){ live(false); }); pick.addEventListener("change", function(){ live(true); pick.blur(); });
    parent.appendChild(f);
    return inp;
  }
  function setStyle(el, prop, v){ v = String(v).trim(); if (v === "") el.style.removeProperty(prop); else el.style.setProperty(prop, v); if (!el.getAttribute("style")) el.removeAttribute("style"); }
  function px(v){ v = String(v).trim(); return v === "" ? "" : /^-?[\d.]+$/.test(v) ? v + "px" : v; }
  function refreshInspector(){ refreshers.forEach(function(f){ f(); }); }
  function fontList(fd){ var s = {}; ["Geist", "Inter", "Helvetica Neue", "Arial", "Georgia", "Times New Roman", "SF Pro Display", "Menlo"].forEach(function(f){ s[f] = 1; }); try { fd.fonts.forEach(function(f){ s[f.family.replace(/^["']|["']$/g, "")] = 1; }); } catch (e) {} return Object.keys(s); }
  function renderInspector(){
    insp.innerHTML = ""; refreshers = [];
    if (!doc) return;
    if (!sel || !abOf(sel.ab)) {
      var s0 = sec("Design");
      var hint = h("div", "cv-hint"); hint.textContent = "Click an artboard or any element on it to edit it. Changes are saved into the design file as you go, so the agent sees them too.";
      s0.appendChild(hint);
      var keys = h("div", "cv-keys");
      [["V", "Select and move"], ["R", "Rectangle"], ["T", "Text"], ["Space", "Hold to pan"], ["Esc", "Select parent"], ["Enter", "Select child, edit text"], ["Del", "Delete"], ["Alt drag", "Duplicate"], ["[ ]", "Send back, bring forward"], ["Arrows", "Nudge, shift for 10"], ["Cmd Z", "Undo, shift to redo"], ["\\", "Hide panels"]].forEach(function(k){ keys.appendChild(h("kbd", "", k[0])); keys.appendChild(h("span", "", k[1])); });
      hint.appendChild(keys);
      return;
    }
    var id = sel.ab, a = abOf(id), b = boards[id], fd = fdocOf(id);
    if (!sel.el) { artboardInspector(id, a, b, fd); return; }
    var el = sel.el, c = cs(el), svg = isSvg(el), svgChild = isSvgChild(el), o = { ab: id, target: el };
    var hd = sec(layerName(el)), hh0 = hd.querySelector(".cv-sec-h"); hh0.appendChild(h("span", "cv-kind", "<" + el.localName + ">"));
    refreshers.push(function(){ hh0.firstChild.nodeValue = layerName(el); });
    var g = h("div", "cv-grid"); hd.appendChild(g);
    var rect = function(){ return elRect(el); };
    var setR = function(k){ return function(v){ var n = parseFloat(v); if (!isFinite(n)) return; var st = boxState(el), t = { x: st.rect.x, y: st.rect.y, w: st.rect.w, h: st.rect.h }; t[k] = k === "w" || k === "h" ? Math.max(0, n) : n; applyBox(st, t); }; };
    ["x", "y", "w", "h"].forEach(function(k){ field(g, k.toUpperCase(), function(){ return fmt(rect()[k]); }, setR(k), { ab: id, target: el, scrub: 1, min: k === "w" || k === "h" ? 0 : null }); });
    field(g, "Op", function(){ return fmt(parseFloat(c.opacity) * 100); }, function(v){ var n = parseFloat(v); setStyle(el, "opacity", isFinite(n) ? String(Math.max(0, Math.min(100, n)) / 100) : ""); }, { ab: id, target: el, scrub: 1, min: 0 });
    if (!svg) field(g, "R", function(){ return fmt(parseFloat(c.borderTopLeftRadius) || 0); }, function(v){ setStyle(el, "border-radius", px(v)); }, { ab: id, target: el, scrub: 1, min: 0 });
    else if (el.localName === "rect") field(g, "R", function(){ return el.getAttribute("rx") || "0"; }, function(v){ if (v === "" || v === "0") { el.removeAttribute("rx"); el.removeAttribute("ry"); } else { el.setAttribute("rx", v); el.setAttribute("ry", v); } }, { ab: id, target: el, scrub: 1, min: 0 });
    if (!svg) field(g, "Rot", function(){ var m = /(-?[\d.]+)deg/.exec(el.style.rotate || c.rotate || ""); return m ? m[1] : "0"; }, function(v){ var n = parseFloat(v); setStyle(el, "rotate", isFinite(n) && n ? n + "deg" : ""); }, { ab: id, target: el, scrub: 1 });
    if (!svg) field(g, "Z", function(){ return c.zIndex === "auto" ? "" : c.zIndex; }, function(v){ setStyle(el, "z-index", v); }, { ab: id, target: el, scrub: 1, placeholder: "auto" });

    // Fill
    var fs = sec("Fill");
    var fillGet, fillSet;
    if (svg) { fillGet = function(){ return nice(el.style.fill || el.getAttribute("fill") || c.fill); }; fillSet = function(v){ setStyle(el, "fill", v); }; }
    else { fillGet = function(){ var v = c.backgroundColor; return v === "rgba(0, 0, 0, 0)" ? "" : (toHex(v) && alphaOf(v) === 1 ? toHex(v) : v); }; fillSet = function(v){ setStyle(el, "background-color", v); }; }
    colorField(fs, "", fillGet, fillSet, o).placeholder = "none";
    if (!svg) { var bg = h("div", "cv-stack"); bg.style.marginTop = "8px"; fs.appendChild(bg); field(bg, "Img", function(){ return c.backgroundImage === "none" ? "" : c.backgroundImage; }, function(v){ setStyle(el, "background-image", v); }, { ab: id, target: el, full: true, placeholder: "gradient or url()" }); }
    gradientStops(fs, id, fd, svg ? fillGet() : c.backgroundImage);

    // Stroke
    var ss = sec("Stroke"), sg = h("div", "cv-grid"); ss.appendChild(sg);
    if (svg) {
      colorField(sg, "", function(){ return nice(el.style.stroke || el.getAttribute("stroke") || c.stroke); }, function(v){ setStyle(el, "stroke", v); }, o).placeholder = "none";
      field(sg, "W", function(){ return fmt(parseFloat(c.strokeWidth) || 0); }, function(v){ setStyle(el, "stroke-width", px(v)); }, { ab: id, target: el, scrub: 0.5, min: 0 });
      gradientStops(ss, id, fd, el.style.stroke || el.getAttribute("stroke") || c.stroke);
    } else {
      colorField(sg, "", function(){ return parseFloat(c.borderTopWidth) ? (toHex(c.borderTopColor) && alphaOf(c.borderTopColor) === 1 ? toHex(c.borderTopColor) : c.borderTopColor) : ""; }, function(v){ if (!parseFloat(cs(el).borderTopWidth)) { setStyle(el, "border-style", "solid"); setStyle(el, "border-width", "1px"); } setStyle(el, "border-color", v); }, o).placeholder = "none";
      field(sg, "W", function(){ return fmt(parseFloat(c.borderTopWidth) || 0); }, function(v){ var n = parseFloat(v); if (!n) setStyle(el, "border", ""); else { if (cs(el).borderTopStyle === "none") setStyle(el, "border-style", "solid"); setStyle(el, "border-width", n + "px"); } }, { ab: id, target: el, scrub: 1, min: 0 });
    }

    // Text
    if (texty(el) || /^(text|tspan|textPath)$/.test(el.localName) || (!svg && el.querySelector && el.children.length === 0)) {
      var ts = sec("Text"), tg = h("div", "cv-grid"); ts.appendChild(tg);
      var dl = h("datalist"); dl.id = "cv-fonts"; fontList(fd).forEach(function(f){ var op = h("option"); op.value = f; dl.appendChild(op); }); ts.appendChild(dl);
      field(tg, "", function(){ return c.fontFamily.split(",")[0].replace(/^["']|["']$/g, ""); }, function(v){ setStyle(el, "font-family", /[\s"',]/.test(v) && !/[,"']/.test(v) ? '"' + v + '"' : v); }, { ab: id, target: el, full: true, list: "cv-fonts", placeholder: "Font family" });
      field(tg, "", function(){ return String(Math.round(parseFloat(c.fontWeight) || 400)); }, function(v){ setStyle(el, "font-weight", v); }, { ab: id, target: el, options: [["100","Thin"],["200","Extra light"],["300","Light"],["400","Regular"],["500","Medium"],["600","Semibold"],["700","Bold"],["800","Extra bold"],["900","Black"]] });
      field(tg, "Size", function(){ return fmt(parseFloat(c.fontSize) || 0); }, function(v){ setStyle(el, "font-size", px(v)); }, { ab: id, target: el, scrub: 1, min: 1 });
      if (!svg) field(tg, "LH", function(){ return c.lineHeight === "normal" ? "" : fmt(parseFloat(c.lineHeight) / (parseFloat(c.fontSize) || 16)); }, function(v){ setStyle(el, "line-height", v); }, { ab: id, target: el, scrub: 0.05, placeholder: "auto" });
      field(tg, "LS", function(){ return c.letterSpacing === "normal" ? "0" : fmt(parseFloat(c.letterSpacing)); }, function(v){ setStyle(el, "letter-spacing", px(v)); }, { ab: id, target: el, scrub: 0.1 });
      if (!svg) field(tg, "", function(){ return c.textAlign === "start" ? "left" : c.textAlign; }, function(v){ setStyle(el, "text-align", v); }, { ab: id, target: el, options: [["left","Align left"],["center","Center"],["right","Align right"],["justify","Justify"]] });
      else field(tg, "", function(){ return c.textAnchor; }, function(v){ setStyle(el, "text-anchor", v); }, { ab: id, target: el, options: [["start","Anchor start"],["middle","Middle"],["end","Anchor end"]] });
      if (!svg) colorField(tg, "", function(){ return toHex(c.color) && alphaOf(c.color) === 1 ? toHex(c.color) : c.color; }, function(v){ setStyle(el, "color", v); }, o);
      if (!svg) field(tg, "", function(){ return c.textTransform; }, function(v){ setStyle(el, "text-transform", v === "none" ? "" : v); }, { ab: id, target: el, options: [["none","As typed"],["uppercase","Uppercase"],["lowercase","Lowercase"],["capitalize","Title case"]] });
      if (!svg) field(tg, "", function(){ return c.fontStyle; }, function(v){ setStyle(el, "font-style", v === "normal" ? "" : v); }, { ab: id, target: el, options: [["normal","Upright"],["italic","Italic"]] });
      if (el.children.length === 0) field(ts, "", function(){ return el.textContent; }, function(v){ el.textContent = v; }, { ab: id, target: el, textarea: true, full: true }).parentNode.style.marginTop = "8px";
    }

    if (!svg) {
      var es = sec("Effects"), eg = h("div", "cv-stack"); es.appendChild(eg);
      field(eg, "Shadow", function(){ return c.boxShadow === "none" ? "" : c.boxShadow; }, function(v){ setStyle(el, "box-shadow", v); }, { ab: id, target: el, full: true, placeholder: "none" });
      field(eg, "Blur", function(){ var m = /blur\(([\d.]+)px\)/.exec(c.filter); return m ? m[1] : "0"; }, function(v){ var n = parseFloat(v); setStyle(el, "filter", n ? "blur(" + n + "px)" : ""); }, { ab: id, target: el, scrub: 1, min: 0 });
    }
    if (svgChild && el.hasAttribute("d")) { var ps = sec("Path"); field(ps, "", function(){ return el.getAttribute("d"); }, function(v){ el.setAttribute("d", v); }, { ab: id, target: el, textarea: true, full: true }); }
    if (el.localName === "img" || el.localName === "image") { var is = sec("Image"); field(is, "Src", function(){ var v = el.getAttribute(el.localName === "img" ? "src" : "href") || ""; return v.length > 200 ? v.slice(0, 60) + "..." : v; }, function(v){ if (v.indexOf("...") > 0) return; el.setAttribute(el.localName === "img" ? "src" : "href", v); }, { ab: id, target: el, full: true }); }

    var as = sec("Layer"), btns = h("div", "cv-btns"); as.appendChild(btns);
    [["Select parent", function(){ var p = el.parentElement; select(id, isRoot(p) ? null : p); }], ["Duplicate", duplicateSel], ["Bring forward", function(){ restack(1); }], ["Send back", function(){ restack(-1); }],
     [el.style.visibility === "hidden" ? "Show" : "Hide", function(){ toggleHidden(id, el); }], [el.hasAttribute("data-locked") ? "Unlock" : "Lock", function(){ toggleLock(id, el); }], ["Delete", deleteSel]].forEach(function(x){
      var bt = h("button", "cv-btn" + (x[0] === "Delete" ? " danger" : ""), x[0]); bt.onclick = x[1]; btns.appendChild(bt); });
  }
  function gradientStops(parent, id, fd, v){
    var m = /url\(\s*["']?#([^"')]+)["']?\s*\)/.exec(String(v || "")); if (!m || !fd) return;
    var gr = fd.getElementById(m[1]); if (!gr || !/Gradient$/.test(gr.localName)) return;
    var stops = gr.querySelectorAll("stop"); if (!stops.length) return;
    parent.appendChild(h("div", "cv-lbl", "Gradient #" + m[1]));
    var st = h("div", "cv-stack"); st.style.marginTop = "6px"; parent.appendChild(st);
    Array.prototype.forEach.call(stops, function(s){
      colorField(st, fmt((parseFloat(s.getAttribute("offset")) || 0) * (String(s.getAttribute("offset")).indexOf("%") > 0 ? 1 : 100)) + "%", function(){ return nice(s.style.stopColor || s.getAttribute("stop-color") || cs(s).stopColor); }, function(v){ if (s.style.stopColor) setStyle(s, "stop-color", v); else s.setAttribute("stop-color", v); }, { ab: id, target: s });
    });
  }
  function artboardInspector(id, a, b, fd){
    var s = sec("Artboard"), g = h("div", "cv-grid"); s.appendChild(g);
    var geo = function(k){ return function(v){ var n = k === "name" ? v : parseFloat(v); if (k !== "name" && !isFinite(n)) return; var g0 = geomOf(a), nx = geomOf(a); nx[k] = n; setAbGeom(id, nx); push({ kind: "abGeom", id: id, before: g0, after: geomOf(a) }); drawOverlay(); } };
    var plain = function(inp, k){ inp.addEventListener("change", function(){ geo(k)(inp.value); }); inp.addEventListener("keydown", function(e){ e.stopPropagation(); if (e.key === "Enter") inp.blur(); }); };
    var mk = function(label, k, full){ var f = h("div", "cv-f" + (full ? " full" : "")); if (label) f.appendChild(h("label", "", label)); var inp = h("input"); inp.type = "text"; inp.value = String(a[k]); f.appendChild(inp); g.appendChild(f); plain(inp, k); refreshers.push(function(){ if (document.activeElement !== inp) inp.value = String(a[k]); }); };
    mk("", "name", true); mk("X", "x"); mk("Y", "y"); mk("W", "width"); mk("H", "height");
    var pres = h("div", "cv-f full"), sel2 = h("select"); [["", "Preset size"], ["1440x900", "Desktop 1440 x 900"], ["1280x800", "Laptop 1280 x 800"], ["390x844", "iPhone 390 x 844"], ["834x1194", "iPad 834 x 1194"], ["1080x1080", "Square 1080"], ["1080x1920", "Story 1080 x 1920"], ["1200x630", "Social card 1200 x 630"], ["512x512", "Icon 512"]].forEach(function(o){ var op = h("option", "", o[1]); op.value = o[0]; sel2.appendChild(op); });
    sel2.onchange = function(){ sel2.blur(); if (!sel2.value) return; var p = sel2.value.split("x").map(Number), g0 = geomOf(a); setAbGeom(id, { x: a.x, y: a.y, width: p[0], height: p[1], name: a.name }); push({ kind: "abGeom", id: id, before: g0, after: geomOf(a) }); afterChange(); };
    pres.appendChild(sel2); g.appendChild(pres);
    if (!b.editable) { var nt = sec("View only"); nt.appendChild(h("div", "cv-hint", "This artboard runs scripts, so it cannot be edited by hand here. Double click it to interact with it.")); }
    else if (fd) {
      var bs = sec("Background"), body = fd.body;
      colorField(bs, "", function(){ var v = cs(body).backgroundColor; return v === "rgba(0, 0, 0, 0)" ? "" : (toHex(v) && alphaOf(v) === 1 ? toHex(v) : v); }, function(v){ setStyle(body, "background-color", v); }, { ab: id, target: body }).placeholder = "none";
      var html = serialize(id) || "", cols = docColors(html);
      var cs2 = sec("Colors", cols.length + " in use");
      var all = h("label", "cv-chk"), chk = h("input"); chk.type = "checkbox"; all.appendChild(chk); all.appendChild(document.createTextNode("Replace on every artboard on this page"));
      var grid = h("div", "cv-colors"); cs2.appendChild(grid);
      cols.slice(0, 60).forEach(function(col){
        var row = h("div", "cv-col"), sw = h("span", "cv-sw"), pick = h("input"); pick.type = "color"; pick.value = col.c.slice(0, 7);
        sw.style.background = col.c; sw.appendChild(pick); row.appendChild(sw); row.appendChild(h("code", "", col.c)); row.appendChild(h("span", "", String(col.n)));
        pick.addEventListener("input", function(){ sw.style.background = pick.value; });
        pick.addEventListener("change", function(){
          var to = pick.value + (col.c.length === 9 ? col.c.slice(7) : "");
          var ids = chk.checked ? visible(doc.artboards).map(function(x){ return x.id; }).filter(function(x){ return fdocOf(x); }) : [id];
          var ops = [];
          ids.forEach(function(x){ var before = serialize(x); if (before == null) return; var after = replaceColor(before, col.c, to); if (after !== before) { ops.push({ kind: "html", ab: x, before: before, after: after }); loadFrame(boards[x], after, true, true); markDirty(x); } });
          if (ops.length) push(ops.length === 1 ? ops[0] : { kind: "batch", ops: ops });
          pick.blur();
        });
        grid.appendChild(row);
      });
      cs2.appendChild(all);
      if (!cols.length) cs2.appendChild(h("div", "cv-hint", "No literal colors in this artboard."));
    }
    var as = sec("Artboard actions"), btns = h("div", "cv-btns"); as.appendChild(btns);
    [["Duplicate", duplicateSel], ["Zoom to fit", function(){ fit([a]); }], b.editable ? ["Interact", function(){ b.el.classList.add("live"); status("Interacting with " + a.name + ". Click outside it to edit again"); }] : null, ["Delete", deleteSel]].filter(Boolean).forEach(function(x){ var bt = h("button", "cv-btn" + (x[0] === "Delete" ? " danger" : ""), x[0]); bt.onclick = x[1]; btns.appendChild(bt); });
  }

  // ---------- tools, bar, keys ----------
  function setTool(t){ tool = t; document.body.classList.toggle("tool-rect", t === "rect"); document.body.classList.toggle("tool-text", t === "text"); ["move", "rect", "text"].forEach(function(k){ $("t-" + k).classList.toggle("on", k === t); }); if (t !== "move") setHover(null); }
  function updateBar(){ $("undo").disabled = !undoStack.length; $("redo").disabled = !redoStack.length; }
  function togglePanels(){
    var full = !document.body.classList.contains("nopanels") && !document.body.classList.contains("nolayers");
    panelPref = full ? "0" : "1"; try { localStorage.setItem("relay.canvas.panels", panelPref); } catch (e) {}
    autoPanels(); drawOverlay();
  }
  $("t-move").onclick = function(){ setTool("move"); };
  $("t-rect").onclick = function(){ setTool("rect"); };
  $("t-text").onclick = function(){ setTool("text"); };
  $("undo").onclick = undo; $("redo").onclick = redo;
  $("panels").onclick = togglePanels;
  $("pg").onclick = function(e){ e.stopPropagation(); var m = $("pgmenu"); m.hidden = !m.hidden; };
  addEventListener("mousedown", function(e){ var m = $("pgmenu"); if (!m.hidden && !m.contains(e.target) && !$("pg").contains(e.target)) m.hidden = true; });
  $("fit").onclick = function(){ fit(sel && boards[sel.ab] ? [abOf(sel.ab)] : null); };
  $("one").onclick = function(){ zoomAt(innerWidth/2, innerHeight/2, 1); };
  $("zin").onclick = function(){ step(1.25); };
  $("zout").onclick = function(){ step(0.8); };

  board.addEventListener("mousedown", function(e){
    endText(); commitEdit();
    var onShield = e.target.closest && e.target.closest(".ab-shield");
    if (!onShield && !spaceDown && e.button === 0) { if (sel) select(null); }
    if (e.button !== 0 && e.button !== 1) return;
    var sx = e.clientX, sy = e.clientY, ox = view.x, oy = view.y;
    board.classList.add("panning");
    function mv(ev){ view.x = ox + ev.clientX - sx; view.y = oy + ev.clientY - sy; apply(); }
    function up(){ board.classList.remove("panning"); removeEventListener("mousemove", mv); removeEventListener("mouseup", up); }
    addEventListener("mousemove", mv); addEventListener("mouseup", up);
  });
  board.addEventListener("wheel", function(e){
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) zoomAt(e.clientX, e.clientY, view.k * Math.exp(-e.deltaY * 0.01));
    else { view.x -= e.deltaX; view.y -= e.deltaY; apply(); }
  }, { passive: false });
  board.addEventListener("dragover", function(e){ if (e.dataTransfer && Array.prototype.some.call(e.dataTransfer.items || [], function(i){ return i.kind === "file"; })) e.preventDefault(); });
  board.addEventListener("drop", function(e){
    var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]; if (!f || !/^image\//.test(f.type)) return;
    e.preventDefault();
    var id = null; visible(doc.artboards).forEach(function(a){ var r = frameRect(a.id); if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) id = a.id; });
    if (!id || !fdocOf(id)) return;
    var at = toFrame(id, e.clientX, e.clientY), rd = new FileReader(); rd.onload = function(){ select(id, null); insertImage(id, String(rd.result), at); }; rd.readAsDataURL(f);
  });
  function typingTarget(t){ return t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable); }
  addEventListener("keydown", function(e){
    var typing = typingTarget(e.target), mod = e.metaKey || e.ctrlKey;
    if (mod && (e.key === "z" || e.key === "Z") && !typing) { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
    if (mod && e.key === "y" && !typing) { e.preventDefault(); redo(); return; }
    if (typing) return;
    if (e.key === " " && !spaceDown) { spaceDown = true; document.body.classList.add("space"); setHover(null); e.preventDefault(); return; }
    if (mod || e.altKey) return;
    var k = e.key;
    if (k === "Escape") { if (tool !== "move") setTool("move"); else if (sel && sel.el) { var p = sel.el.parentElement; select(sel.ab, isRoot(p) ? null : p); } else if (sel) { boards[sel.ab] && boards[sel.ab].el.classList.remove("live"); select(null); } }
    else if (k === "Enter" && sel) { e.preventDefault(); if (sel.el && !isSvg(sel.el) && leafText(sel.el)) startText(sel.ab, sel.el, true); else { var fd = fdocOf(sel.ab), base = sel.el || (fd && fd.body), ch = base && kids(base)[0]; if (ch) select(sel.ab, ch); } }
    else if (k === "Delete" || k === "Backspace") { e.preventDefault(); deleteSel(); }
    else if (k.indexOf("Arrow") === 0 && sel) { e.preventDefault(); var d = e.shiftKey ? 10 : 1; nudge(k === "ArrowLeft" ? -d : k === "ArrowRight" ? d : 0, k === "ArrowUp" ? -d : k === "ArrowDown" ? d : 0); }
    else if (k === "]" || k === "}") restack(1, e.shiftKey || k === "}");
    else if (k === "[" || k === "{") restack(-1, e.shiftKey || k === "{");
    else if (k === "v" || k === "V") setTool("move");
    else if (k === "r" || k === "R") setTool("rect");
    else if (k === "t" || k === "T") setTool("text");
    else if (k === "\\") togglePanels();
    else if (k === "0") fit(); else if (k === "1") zoomAt(innerWidth/2, innerHeight/2, 1);
    else if (k === "+" || k === "=") step(1.25); else if (k === "-") step(0.8);
  });
  addEventListener("keyup", function(e){ if (e.key === " ") { spaceDown = false; document.body.classList.remove("space"); } });
  addEventListener("blur", function(){ spaceDown = false; document.body.classList.remove("space"); });
  document.addEventListener("copy", function(e){ if (typingTarget(e.target) || !sel || !sel.el) return; e.preventDefault(); clip = sel.el.outerHTML; e.clipboardData.setData("text/plain", clip); });
  document.addEventListener("cut", function(e){ if (typingTarget(e.target) || !sel || !sel.el) return; e.preventDefault(); clip = sel.el.outerHTML; e.clipboardData.setData("text/plain", clip); deleteSel(); });
  document.addEventListener("paste", function(e){
    if (typingTarget(e.target) || !sel) return;
    var items = e.clipboardData && e.clipboardData.items, img = null;
    if (items) for (var i = 0; i < items.length; i++) if (items[i].kind === "file" && /^image\//.test(items[i].type)) img = items[i].getAsFile();
    if (img) { e.preventDefault(); var id = sel.ab, rd = new FileReader(); rd.onload = function(){ insertImage(id, String(rd.result), null); }; rd.readAsDataURL(img); return; }
    var text = (e.clipboardData && e.clipboardData.getData("text/plain")) || "";
    if (/^\s*</.test(text) && pasteMarkup(text)) { e.preventDefault(); return; }
    if (text.trim() && sel.el && !isSvg(sel.el) && leafText(sel.el)) { e.preventDefault(); beginEdit(sel.ab, sel.el); sel.el.textContent = text; commitEdit(); afterChange(); }
  });
  addEventListener("resize", function(){ autoPanels(); drawOverlay(); });
  addEventListener("beforeunload", function(){ if (Object.keys(dirty).length || Object.keys(geomDirty).length || struct.length) flush(); });

  function showErr(msg){ var d = $("err"); d.textContent = msg || ""; d.style.display = msg ? "flex" : "none"; }
  async function tick(){
    if (!saving && !texting) {
      try {
        var m = await (await fetch("relay://preview/mtime?f=" + encodeURIComponent(FILE), { cache: "no-store" })).text();
        if (m !== last && !saving) {
          var r = await fetch("relay://preview/file?f=" + encodeURIComponent(FILE), { cache: "no-store" });
          if (!r.ok) throw new Error("This design file does not exist yet.");
          var data = JSON.parse(await r.text());
          if (!saving) { showErr(""); sync(data); last = m; }
        }
      } catch (e) { if (!doc) showErr(String(e && e.message || e)); }
    }
    setTimeout(tick, 800);
  }
  setTool("move"); updateBar(); status("Saved"); apply(); tick();
})();`;

const icon = {
  move: '<svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor"><path d="M3 1.5l8.5 5.2-3.9.8 2.2 3.9-1.5.8-2.2-3.9L3 11z"/></svg>',
  rect: '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="2" y="2" width="10" height="10" rx="1"/></svg>',
  text: '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2 3.5V2h10v1.5M7 2v10M5 12h4"/></svg>',
  undo: '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M4.5 2.5L2 5l2.5 2.5"/><path d="M2 5h6.5a3.5 3.5 0 010 7H6"/></svg>',
  redo: '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M9.5 2.5L12 5 9.5 7.5"/><path d="M12 5H5.5a3.5 3.5 0 000 7H8"/></svg>',
  panels: '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.3"><rect x="1.5" y="2" width="11" height="10" rx="1.5"/><path d="M5 2v10M9 2v10"/></svg>',
};

export function canvasPage(file: string, name: string): string {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(name)}</title><style>${css}</style></head>
<body>
<div id="board"><div id="stage"></div></div>
<div id="ovl"></div>
<aside class="cv-panel cv-left" id="left">
  <div class="cv-head"><b id="ttl2">${esc(name)}</b><span id="st"></span></div>
  <div class="cv-sub">Pages</div>
  <div class="cv-pages" id="pages"></div>
  <div class="cv-sub">Layers</div>
  <div class="cv-lyr" id="lyr"></div>
</aside>
<aside class="cv-panel cv-right" id="insp"></aside>
<div class="title"><button class="pg" id="pg" style="display:none"><span id="pgn"></span><svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2 3.5l3 3 3-3"/></svg></button><b id="ttl">${esc(name)}</b><span id="cnt"></span><span id="cnt2"></span></div>
<div class="pgmenu" id="pgmenu" hidden></div>
<div class="bar">
  <button id="t-move" title="Move (V)">${icon.move}</button><button id="t-rect" title="Rectangle (R)">${icon.rect}</button><button id="t-text" title="Text (T)">${icon.text}</button>
  <span class="sep"></span>
  <button id="undo" title="Undo (Cmd Z)">${icon.undo}</button><button id="redo" title="Redo (Shift Cmd Z)">${icon.redo}</button>
  <span class="sep"></span>
  <button id="zout" title="Zoom out (-)">-</button><span class="zoom" id="zoom">100%</span><button id="zin" title="Zoom in (+)">+</button>
  <button id="fit" title="Fit all, or the selected artboard (0)">Fit</button><button id="one" title="Actual size (1)">100%</button>
  <span class="sep"></span>
  <button id="panels" title="Show or hide panels (\\)">${icon.panels}</button>
</div>
<div class="err" id="err" style="display:none"></div>
<script>${script.replace("__FILE__", () => JSON.stringify(file).replace(/</g, "\\u003c")).replace("__TOKEN__", () => JSON.stringify(canvasToken))}</script>
</body></html>`;
}
