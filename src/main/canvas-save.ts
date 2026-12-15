// Writes edits made by hand in the design canvas back into the *.design.json file.
// The canvas posts a list of small ops (set an artboard's html or geometry, add or remove an artboard,
// move a note, rename a page). They are applied to the raw JSON so keys the viewer does not know about
// survive. Each html edit carries the hash of the html it was based on; if the agent rewrote that
// artboard in the meantime the edit is refused for that artboard only and reported as a conflict.
import { promises as fs } from "node:fs";
import * as path from "node:path";
import { isDesign, canvasToken } from "./canvas";

// FNV-1a over UTF-16 code units. The canvas page computes the same hash in the browser.
export const designHash = (s: string) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
};

type Op =
  | { type: "set"; id: string; html?: string; prevHash?: string; x?: number; y?: number; width?: number; height?: number; name?: string }
  | { type: "add"; artboard: Record<string, unknown>; after?: string }
  | { type: "remove"; id: string }
  | { type: "note"; id: string; x?: number; y?: number }
  | { type: "page"; id: string; name: string };

const locks = new Map<string, Promise<unknown>>();
const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const num = (v: unknown) => (typeof v === "number" && isFinite(v) ? Math.round(v) : undefined);

export async function saveDesign(file: string, req: Request): Promise<Response> {
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  // Writes need a token minted per launch and baked into the canvas page. Web pages cannot read it, and the
  // custom header forces a CORS preflight this handler never answers. It is not a wall against other
  // relay://preview pages (a previewed .html file runs scripts on that origin), only against the web.
  if (req.headers.get("x-relay-canvas") !== canvasToken) return json({ error: "Forbidden" }, 403);
  if (!(req.headers.get("content-type") || "").startsWith("application/json")) return json({ error: "Expected JSON" }, 415);
  if (!path.isAbsolute(file) || !isDesign(file)) return json({ error: "Not a design file" }, 400);
  let body: { ops?: Op[] };
  try {
    body = await req.json();
  } catch {
    return json({ error: "Bad JSON" }, 400);
  }
  const ops = Array.isArray(body?.ops) ? body.ops : [];
  const run = () => apply(file, ops);
  const p = (locks.get(file) || Promise.resolve()).then(run, run);
  locks.set(file, p.catch(() => {}));
  return p;
}

async function apply(file: string, ops: Op[]): Promise<Response> {
  let text: string;
  try {
    text = await fs.readFile(file, "utf8");
  } catch {
    return json({ error: "The design file no longer exists." }, 404);
  }
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {
    return json({ error: "The design file is not valid JSON right now." }, 409);
  }
  if (!data || typeof data !== "object") return json({ error: "Unexpected design file" }, 409);
  if (!Array.isArray(data.artboards)) data.artboards = [];
  const arts: any[] = data.artboards;
  // Same id derivation as the canvas page, so artboards without an explicit id still match.
  const idOf = (a: any, i: number) => String(a?.id || a?.name || `artboard-${i + 1}`);
  const find = (id: string) => arts.findIndex((a, i) => idOf(a, i) === id);
  const conflicts: string[] = [];
  for (const op of ops) {
    if (!op || typeof op !== "object") continue;
    if (op.type === "set") {
      const i = find(String(op.id));
      if (i < 0) continue;
      const a = arts[i];
      if (!a.id) a.id = idOf(a, i);
      if (typeof op.html === "string") {
        if (op.prevHash && designHash(String(a.html || "")) !== op.prevHash) conflicts.push(String(op.id));
        else a.html = op.html;
      }
      for (const k of ["x", "y"] as const) if (num(op[k]) !== undefined) a[k] = num(op[k]);
      if (num(op.width) !== undefined) a["w" in a && !("width" in a) ? "w" : "width"] = num(op.width);
      if (num(op.height) !== undefined) a["h" in a && !("height" in a) ? "h" : "height"] = num(op.height);
      if (typeof op.name === "string") a["title" in a && !("name" in a) ? "title" : "name"] = op.name;
    } else if (op.type === "add") {
      const src = op.artboard || {};
      let id = String(src.id || "artboard");
      while (find(id) >= 0) id += "-copy";
      const a: any = { id, name: String(src.name || id) };
      if (src.page != null) a.page = String(src.page);
      a.x = num(src.x) ?? 0;
      a.y = num(src.y) ?? 0;
      a.width = num(src.width) ?? 1280;
      a.height = num(src.height) ?? 800;
      a.html = String(src.html || "");
      const at = op.after != null ? find(String(op.after)) : -1;
      arts.splice(at >= 0 ? at + 1 : arts.length, 0, a);
    } else if (op.type === "remove") {
      const i = find(String(op.id));
      if (i >= 0) arts.splice(i, 1);
    } else if (op.type === "note") {
      const list: any[] = Array.isArray(data.notes) ? data.notes : Array.isArray(data.annotations) ? data.annotations : [];
      const n = list.find((n, i) => "note:" + String(n?.id || i) === String(op.id));
      if (!n) continue;
      if (num(op.x) !== undefined) n.x = num(op.x);
      if (num(op.y) !== undefined) n.y = num(op.y);
    } else if (op.type === "page") {
      if (!Array.isArray(data.pages)) data.pages = [{ id: "main", name: "Design" }];
      const p = data.pages.find((p: any, i: number) => String(p?.id || `page-${i + 1}`) === String(op.id));
      if (p && typeof op.name === "string" && op.name.trim()) p.name = op.name.trim();
    }
  }
  // Keep the file's own formatting style: indented files stay indented, one line files stay one line.
  const indent = /^\{\s*\n([ \t]+)"/.exec(text)?.[1];
  const out = indent ? JSON.stringify(data, null, indent) : JSON.stringify(data);
  const tmp = `${file}.relay-${process.pid}-${Date.now()}.tmp`;
  try {
    await fs.writeFile(tmp, out + (text.endsWith("\n") ? "\n" : ""), "utf8");
    await fs.rename(tmp, file);
  } catch (e) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    return json({ error: "Could not write the design file: " + String((e as Error).message || e) }, 500);
  }
  const st = await fs.stat(file);
  return json({ mtime: String(st.mtimeMs), conflicts });
}
