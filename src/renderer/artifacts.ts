// Inline artifacts for the Claude transcript: image files the agent mentions or writes, and
// Mermaid diagrams from fenced code blocks. Images are shown as thumbnails under the message
// or tool call; a file that does not exist simply never loads and its figure removes itself.
import { esc, PREVIEW_ICON } from "./types";

const IMG_RE = /(?<![\w:./@-])((?:\/|\.\.?\/)?[\w@%+.\-/]+\.(?:png|jpe?g|gif|webp|svg))(?![\w])/gi;
const MAX_PER_SCAN = 4;

// Full-size viewer, handled by the shell. Either an image source or a live node (a diagram) to clone.
export const requestZoom = (detail: { src?: string; node?: Node; url?: string }) => document.dispatchEvent(new CustomEvent("relay:zoom", { detail }));

function resolve(p: string, cwd: string): string {
  const parts = (p.startsWith("/") ? p : `${cwd}/${p}`).split("/");
  const out: string[] = [];
  for (const seg of parts) {
    if (seg === "..") out.pop();
    else if (seg && seg !== ".") out.push(seg);
  }
  return "/" + out.join("/");
}

export function imagePaths(text: string, cwd: string): string[] {
  const found = new Set<string>();
  for (const m of text.slice(0, 20000).matchAll(IMG_RE)) {
    found.add(resolve(m[1], cwd));
    if (found.size >= MAX_PER_SCAN) break;
  }
  return [...found];
}

const fileUrl = (abs: string) => "file://" + encodeURI(abs);

// Directories worth trying when a reply names a bare filename: `cd brand`, a `brand/` mention,
// or the folder of any full path seen so far. Remembered across the session.
export function collectDirs(text: string, cwd: string, dirs: Set<string>) {
  const t = text.slice(0, 20000);
  for (const m of t.matchAll(/\bcd\s+["']?([\w@%+.\-/]+)/g)) dirs.add(resolve(m[1], cwd));
  for (const m of t.matchAll(/(?<![\w:./@-])([\w@%+.\-]+)\/(?![\w@%+.\-])/g)) dirs.add(resolve(m[1], cwd));
  for (const p of imagePaths(t, cwd)) dirs.add(p.slice(0, p.lastIndexOf("/")) || "/");
  while (dirs.size > 24) dirs.delete(dirs.values().next().value as string);
}

// Shows each path under `anchor`. A path shown before in this transcript is refreshed in place
// instead of duplicated, so regenerating logo.png updates the existing thumbnail.
export function showImages(anchor: HTMLElement, paths: string[], shown: Map<string, HTMLImageElement>, cwd: string, dirs: Set<string>) {
  let wrap: HTMLElement | null = null;
  for (const abs of paths) {
    const url = fileUrl(abs);
    const old = shown.get(abs);
    if (old && old.isConnected) {
      old.src = `${url}?t=${Date.now()}`;
      continue;
    }
    // Collapsed by default: a chip that appears once the file is known to exist, and a thumbnail on click.
    const fig = document.createElement("div");
    fig.className = "img-chip";
    fig.hidden = true;
    const base = abs.split("/").pop() || "";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "img-toggle";
    btn.innerHTML = `${PREVIEW_ICON}<span>${esc(base)}</span>`;
    const img = document.createElement("img");
    img.alt = base;
    img.title = abs;
    img.hidden = true;
    btn.onclick = () => {
      img.hidden = !img.hidden;
      fig.classList.toggle("open", !img.hidden);
    };
    // A bare filename resolved against the project root may really live in a folder named nearby.
    const tries = abs === `${cwd}/${base}` ? [...dirs].filter((d) => d !== cwd).map((d) => `${d}/${base}`) : [];
    let current = abs;
    img.onload = () => {
      fig.hidden = false;
    };
    img.onerror = () => {
      const next = tries.shift();
      if (next) {
        current = next;
        img.title = next;
        img.src = `${fileUrl(next)}?t=${Date.now()}`;
        return;
      }
      fig.remove();
      shown.delete(abs);
      if (wrap && !wrap.childElementCount) wrap.remove();
    };
    img.onclick = () => requestZoom({ src: img.src, url: fileUrl(current) });
    img.src = `${url}?t=${Date.now()}`;
    fig.append(btn, img);
    if (!wrap) {
      wrap = document.createElement("div");
      wrap.className = "artifacts";
      anchor.after(wrap);
    }
    wrap.append(fig);
    shown.set(abs, img);
  }
}

// ---- Mermaid: bundled separately (dist/mermaid.js) and loaded the first time a diagram appears ----
let mermaidReady: Promise<any> | null = null;
function loadMermaid(): Promise<any> {
  return (mermaidReady ||= new Promise((ok, fail) => {
    const s = document.createElement("script");
    s.src = "mermaid.js";
    s.onload = () => {
      const m = (window as any).__mermaid;
      const css = getComputedStyle(document.documentElement);
      const v = (name: string) => css.getPropertyValue(name).trim();
      m.initialize({
        startOnLoad: false,
        securityLevel: "strict",
        theme: "base",
        fontFamily: v("--sans"),
        themeVariables: {
          background: v("--panel"),
          primaryColor: v("--acc-soft"),
          primaryBorderColor: v("--acc"),
          primaryTextColor: v("--ink"),
          secondaryColor: v("--panel-2"),
          tertiaryColor: v("--panel"),
          lineColor: v("--mut"),
          textColor: v("--ink"),
        },
      });
      ok(m);
    };
    s.onerror = () => {
      mermaidReady = null;
      fail(new Error("mermaid failed to load"));
    };
    document.head.append(s);
  }));
}

let diagramSeq = 0;
// A ```svg block is drawn through <img>, which never runs scripts, so model-written markup is safe.
export const svgBlock = (src: string) =>
  `<figure class="artifact-img svg"><img alt="svg" src="data:image/svg+xml;charset=utf-8,${encodeURIComponent(src)}"><details><summary>source</summary><pre><code>${esc(src)}</code></pre></details></figure>`;
export const mermaidBlock = (src: string) => `<div class="diagram" data-src="${esc(src)}"></div>`;

export async function hydrateDiagrams(root: HTMLElement) {
  for (const box of root.querySelectorAll<HTMLElement>(".diagram[data-src]")) {
    const src = box.dataset.src || "";
    box.removeAttribute("data-src");
    const id = `relay-diagram-${++diagramSeq}`;
    try {
      const m = await loadMermaid();
      const { svg } = await m.render(id, src);
      box.innerHTML = svg;
    } catch (e: any) {
      document.getElementById(`d${id}`)?.remove();
      box.classList.add("failed");
      box.innerHTML = `<pre><code>${esc(src)}</code></pre><div class="diagram-err">${esc(String(e?.message || e).split("\n")[0])}</div>`;
    }
  }
}
