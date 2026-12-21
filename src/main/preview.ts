// relay://preview?f=<absolute path>: renders a markdown file as a page, or serves an HTML
// artifact as is. The page polls for changes so it follows the file while Claude edits it.
import { promises as fs } from "node:fs";
import * as path from "node:path";
import { marked } from "marked";
import { isDesign, canvasPage } from "./canvas";
import { saveDesign } from "./canvas-save";

export const PREVIEW_EXTS = ["md", "mdx", "markdown", "html", "htm", "svg", "png", "jpg", "jpeg", "gif", "webp", "pdf", "mp4", "m4v", "mov", "webm"];
export const previewable = (file: string) => isDesign(file) || PREVIEW_EXTS.includes(file.split(".").pop()?.toLowerCase() || "");
// PDFs open fit to width with the thumbnail sidebar closed, which suits a pane beside the chat.
export const previewUrl = (file: string) => `relay://preview/?f=${encodeURIComponent(file)}${/\.pdf$/i.test(file) ? "#navpanes=0&view=FitH" : ""}`;

const IMAGE_TYPES: Record<string, string> = { svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" };
const imageType = (file: string) => IMAGE_TYPES[file.split(".").pop()?.toLowerCase() || ""];
const VIDEO_TYPES: Record<string, string> = { mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", webm: "video/webm" };
const videoType = (file: string) => VIDEO_TYPES[file.split(".").pop()?.toLowerCase() || ""];

// Serves a video with byte range support, so the player can seek without reading the whole file.
async function videoFile(file: string, type: string, req?: Request): Promise<Response> {
  let size: number;
  try {
    size = (await fs.stat(file)).size;
  } catch {
    return new Response("Not found", { status: 404 });
  }
  const m = /^bytes=(\d*)-(\d*)$/.exec(req?.headers.get("range") || "");
  let start = 0, end = size - 1, status = 200;
  if (m && (m[1] || m[2])) {
    if (m[1]) {
      start = Number(m[1]);
      if (m[2]) end = Math.min(Number(m[2]), size - 1);
    } else start = Math.max(0, size - Number(m[2]));
    // Cap each chunk so a long video is never read into memory at once.
    end = Math.min(end, start + 8 * 1024 * 1024 - 1);
    if (start >= size || start > end) return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
    status = 206;
  } else end = Math.min(end, 8 * 1024 * 1024 - 1);
  const fh = await fs.open(file, "r");
  try {
    const buf = Buffer.alloc(end - start + 1);
    await fh.read(buf, 0, buf.length, start);
    const headers: Record<string, string> = { "content-type": type, "accept-ranges": "bytes", "content-length": String(buf.length), "cache-control": "no-store" };
    if (status === 206 || buf.length < size) {
      status = 206;
      headers["content-range"] = `bytes ${start}-${end}/${size}`;
    }
    return new Response(buf, { status, headers });
  } finally {
    await fh.close();
  }
}
// Polls the file's modified time and reloads the page when it changes.
const mtimeScript = (file: string) => `<script>(function(){var last=null;async function tick(){try{var r=await fetch("relay://preview/mtime?f="+encodeURIComponent(${jsStr(file)}),{cache:"no-store"});var t=await r.text();if(last!==null&&t!==last){location.reload();return;}last=t;}catch(e){}setTimeout(tick,1000);}tick();})();</script>`;
// A string literal that is safe inside an inline <script>: "<" is escaped so the value cannot close the tag.
const jsStr = (s: string) => JSON.stringify(s).replace(/</g, "\\u003c");
const isHtml = (file: string) => /\.(html?|htm)$/i.test(file);
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));

const css = `
  :root{--bg:#FFFFFF;--ink:#111111;--mut:#737373;--line:#E4E4E4;--panel-2:#F2F2F2;--acc:#0A84FF;
    --sans:"Geist",-apple-system,"Helvetica Neue",Arial,sans-serif;--mono:"Geist Mono","SF Mono",Menlo,monospace}
  html{background:var(--bg);color:var(--ink);font-family:var(--sans);font-size:15px;line-height:1.6;-webkit-font-smoothing:antialiased}
  body{margin:0;padding:40px 24px 80px}
  main{max-width:760px;margin:0 auto}
  h1,h2,h3,h4{line-height:1.25;letter-spacing:-.01em;margin:1.6em 0 .5em}
  h1{font-size:2em;margin-top:0}h2{font-size:1.5em;border-bottom:1px solid var(--line);padding-bottom:.3em}h3{font-size:1.2em}
  p,ul,ol,blockquote,pre,table{margin:0 0 1em}
  a{color:var(--acc);text-decoration:none}a:hover{text-decoration:underline}
  code{font-family:var(--mono);font-size:.88em;background:var(--panel-2);padding:2px 6px;border-radius:4px}
  pre{background:var(--panel-2);border-radius:8px;padding:14px 16px;overflow:auto}pre code{background:none;padding:0}
  blockquote{border-left:3px solid var(--line);margin-left:0;padding-left:16px;color:var(--mut)}
  table{border-collapse:collapse;width:100%;font-size:.94em}th,td{border:1px solid var(--line);padding:6px 10px;text-align:left}th{background:var(--panel-2)}
  img{max-width:100%}hr{border:0;border-top:1px solid var(--line);margin:2em 0}
  input[type=checkbox]{margin-right:6px}
  .meta{position:fixed;top:0;left:0;right:0;padding:6px 16px;font-family:var(--mono);font-size:11px;color:var(--mut);background:var(--bg);border-bottom:1px solid var(--line);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .missing{color:var(--mut);font-family:var(--mono);font-size:13px}
`;

async function renderMarkdown(file: string): Promise<string> {
  const text = await fs.readFile(file, "utf8");
  return marked.parse(text, { gfm: true, breaks: false, async: false }) as string;
}

// Watches through polling: fs.watch on macOS misses atomic saves from editors and agents.
const reloadScript = (file: string) => `
  (function(){
    var last = null;
    async function tick(){
      try{
        var r = await fetch("relay://preview/raw?f=" + encodeURIComponent(${jsStr(file)}), {cache:"no-store"});
        var t = await r.text();
        if (last !== null && t !== last) { var y = scrollY; document.querySelector("main").innerHTML = t; scrollTo(0, y); }
        last = t;
      }catch(e){}
      setTimeout(tick, 1000);
    }
    tick();
  })();`;

export async function previewResponse(u: URL, req?: Request): Promise<Response> {
  const file = u.searchParams.get("f") || "";
  if (!file || !path.isAbsolute(file) || !previewable(file)) return new Response("Not previewable", { status: 400 });
  const html = (body: string, status = 200) => new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8" } });
  if (u.pathname === "/mtime") {
    try {
      return new Response(String((await fs.stat(file)).mtimeMs), { headers: { "content-type": "text/plain" } });
    } catch {
      return new Response("missing", { headers: { "content-type": "text/plain" } });
    }
  }
  if (isDesign(file)) {
    if (u.pathname === "/save") return req ? saveDesign(file, req) : new Response("Bad request", { status: 400 });
    if (u.pathname === "/file") {
      try {
        return new Response(await fs.readFile(file), { headers: { "content-type": "application/json", "cache-control": "no-store" } });
      } catch {
        return new Response("Not found", { status: 404 });
      }
    }
    return html(canvasPage(file, path.basename(file).replace(/\.design\.json$/i, "")));
  }
  const img = imageType(file);
  if (img && u.pathname === "/file") {
    try {
      return new Response(await fs.readFile(file), { headers: { "content-type": img, "cache-control": "no-store" } });
    } catch {
      return new Response("Not found", { status: 404 });
    }
  }
  if (img) {
    return html(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(path.basename(file))}</title><style>${css}
      body{display:flex;align-items:center;justify-content:center;min-height:100vh;padding:48px 24px 24px;box-sizing:border-box}
      img{max-width:100%;max-height:calc(100vh - 80px);background:#fff}</style></head>
<body><div class="meta">${esc(file)}</div><img src="relay://preview/file?f=${encodeURIComponent(file)}" alt="${esc(path.basename(file))}">${mtimeScript(file)}</body></html>`);
  }
  // A PDF is served as itself, so Chromium's viewer fills the tab with its own toolbar, zoom and search.
  if (/\.pdf$/i.test(file)) {
    try {
      return new Response(await fs.readFile(file), { headers: { "content-type": "application/pdf", "cache-control": "no-store" } });
    } catch {
      return html(`<!doctype html><style>${css}</style><main class="missing">${esc(file)} does not exist</main>`, 404);
    }
  }
  const vid = videoType(file);
  if (vid && u.pathname === "/file") return videoFile(file, vid, req);
  if (vid) {
    // A dark stage edge to edge, like a player: the video fits the tab and the path stays out of the way.
    return html(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(path.basename(file))}</title><style>${css}
      :root{--stage:#000000;--stage-ink:#8B9099}
      html,body{background:var(--stage);height:100%}
      body{margin:0;padding:0;display:flex;align-items:center;justify-content:center;overflow:hidden}
      video{width:100%;height:100%;object-fit:contain;background:var(--stage);outline:none}
      .name{position:fixed;top:10px;left:14px;font-family:var(--mono);font-size:11px;color:var(--stage-ink);opacity:0;transition:opacity .2s;pointer-events:none}
      body:hover .name{opacity:1}</style></head>
<body><div class="name">${esc(file)}</div><video src="relay://preview/file?f=${encodeURIComponent(file)}" controls autoplay playsinline></video>${mtimeScript(file)}</body></html>`);
  }
  if (isHtml(file)) {
    try {
      const src = await fs.readFile(file, "utf8");
      return html(/<\/body>/i.test(src) ? src.replace(/<\/body>(?![\s\S]*<\/body>)/i, mtimeScript(file) + "</body>") : src + mtimeScript(file));
    } catch {
      return html(`<!doctype html><style>${css}</style><main class="missing">${esc(file)} does not exist</main>`, 404);
    }
  }
  if (u.pathname === "/raw") {
    try {
      return html(await renderMarkdown(file));
    } catch {
      return html(`<p class="missing">${esc(file)} does not exist</p>`);
    }
  }
  let body: string;
  try {
    body = await renderMarkdown(file);
  } catch {
    body = `<p class="missing">${esc(file)} does not exist</p>`;
  }
  return html(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(path.basename(file))}</title><style>${css}</style></head>
<body><div class="meta">${esc(file)}</div><main>${body}</main><script>${reloadScript(file)}</script></body></html>`);
}
