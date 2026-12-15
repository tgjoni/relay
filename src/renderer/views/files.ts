import { Task, View, esc, looksLikePath, pathLikeness } from "../types";

type Dir = { name: string; path: string; dirs: Map<string, Dir>; files: string[] };

const CHEVRON = '<svg class="ico chev" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M6 4l4 4-4 4"/></svg>';
const FOLDER = '<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2 4.5V12a1 1 0 001 1h10a1 1 0 001-1V6a1 1 0 00-1-1H8L6.5 3.5H3a1 1 0 00-1 1z"/></svg>';
const FILE = '<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M4 2h5l3 3v8a1 1 0 01-1 1H4a1 1 0 01-1-1V3a1 1 0 011-1z"/><path d="M9 2v3h3"/></svg>';

// A small coloured badge per file type. Colours are the --ft-* tokens in styles.css.
const badge = (cls: string, label: string) =>
  `<svg class="fi ${cls}" viewBox="0 0 16 16"><rect x="1" y="3" width="14" height="10" rx="2.5"/><text x="8" y="10.4" text-anchor="middle">${label}</text></svg>`;
const glyph = (cls: string, d: string) => `<svg class="fi glyph ${cls}" viewBox="0 0 16 16" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const IMG = '<rect x="2" y="3" width="12" height="10" rx="2" style="fill:none"/><circle cx="6" cy="6.5" r="1.2"/><path d="M3 12l3.5-3.5 2.5 2.5 2-2 2 2"/>';
const LOCK = '<rect x="3.5" y="7" width="9" height="6.5" rx="1.5" style="fill:none"/><path d="M5.5 7V5.5a2.5 2.5 0 015 0V7"/>';
const GIT = '<circle cx="5" cy="4" r="1.4"/><circle cx="5" cy="12" r="1.4"/><circle cx="11" cy="7" r="1.4"/><path d="M5 5.4v5.2M11 8.4c0 2-2.5 2-5 2.6"/>';
const CANVAS = '<rect x="2" y="2.5" width="5" height="5" rx="1" style="fill:none"/><rect x="9" y="2.5" width="5" height="7" rx="1" style="fill:none"/><rect x="2" y="9.5" width="5" height="4" rx="1" style="fill:none"/>';
export function fileIcon(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : "";
  if (name.endsWith(".design.json")) return glyph("design", CANVAS);
  if (name === "package.json") return badge("npm", "npm");
  if (/^(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb|cargo\.lock|poetry\.lock)$/.test(name)) return glyph("lock", LOCK);
  if (name.startsWith(".git")) return glyph("git", GIT);
  if (name === "dockerfile") return badge("cfg", "DK");
  if (name.startsWith(".env")) return badge("cfg", "ENV");
  switch (ext) {
    case "ts": case "tsx": case "mts": case "cts": return badge("ts", "TS");
    case "js": case "jsx": case "mjs": case "cjs": return badge("js", "JS");
    case "json": case "jsonc": return badge("json", "{ }");
    case "md": case "mdx": case "markdown": return badge("md", "MD");
    case "html": case "htm": return badge("html", "&lt;&gt;");
    case "css": case "scss": case "sass": case "less": return badge("css", "#");
    case "py": return badge("py", "PY");
    case "sh": case "bash": case "zsh": return badge("sh", "$_");
    case "yml": case "yaml": case "toml": case "ini": case "conf": return badge("cfg", "CFG");
    case "svg": return badge("svg", "SVG");
    case "png": case "jpg": case "jpeg": case "gif": case "webp": case "ico": case "icns": return glyph("img", IMG);
    case "txt": case "log": return badge("other", "TXT");
  }
  return FILE.replace('class="ico"', 'class="ico fi other"');
}

function build(paths: string[]): Dir {
  const root: Dir = { name: "", path: "", dirs: new Map(), files: [] };
  for (const p of paths) {
    const parts = p.split("/");
    let d = root;
    for (let i = 0; i < parts.length - 1; i++) {
      let n = d.dirs.get(parts[i]);
      if (!n) {
        n = { name: parts[i], path: parts.slice(0, i + 1).join("/"), dirs: new Map(), files: [] };
        d.dirs.set(parts[i], n);
      }
      d = n;
    }
    d.files.push(p);
  }
  return root;
}

// A project file tree. Click a folder to open or close it, click a file to open it in the next pane.
export class FilesTab implements View {
  readonly kind = "files" as const;
  readonly el = document.createElement("div");
  private list: HTMLElement;
  private filter: HTMLInputElement;
  private open = new Set<string>();
  private paths: string[] = [];
  private selected = "";
  onTitle: () => void = () => {};
  constructor(private task: Task) {
    this.el.className = "files-host";
    this.el.innerHTML = `
      <div class="files-bar">
        <input class="files-filter" placeholder="Filter files, or paste a path" spellcheck="false">
        <button type="button" class="txt files-refresh" title="Reload the file list">Refresh</button>
      </div>
      <div class="files-list" tabindex="0"></div>`;
    this.list = this.el.querySelector(".files-list")!;
    this.filter = this.el.querySelector(".files-filter")!;
    this.filter.oninput = () => this.render();
    // Paste a path, or type one and press Enter, to open that file directly.
    this.filter.addEventListener("paste", (e) => {
      const text = e.clipboardData?.getData("text") || "";
      const how = pathLikeness(text);
      if (!how) return;
      e.preventDefault();
      this.filter.value = text.trim();
      this.openTyped(how === "weak");
    });
    this.filter.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && looksLikePath(this.filter.value)) {
        e.preventDefault();
        this.openTyped(pathLikeness(this.filter.value) === "weak");
      } else if (e.key === "Enter") {
        const first = this.list.querySelector<HTMLElement>(".frow");
        if (first) (e.preventDefault(), this.activate(first));
      }
    });
    this.el.querySelector<HTMLButtonElement>(".files-refresh")!.onclick = () => this.load();
    this.list.addEventListener("click", (e) => {
      const row = (e.target as Element).closest<HTMLElement>(".frow");
      if (row) this.activate(row);
    });
    this.list.addEventListener("keydown", (e) => this.key(e));
    this.load();
  }
  private async load() {
    this.paths = (await relay.fs.list(this.task.cwd)) || [];
    this.render();
  }
  private render() {
    const q = this.filter.value.trim().toLowerCase();
    const keep = this.list.scrollTop;
    const out: string[] = [];
    const row = (kind: "dir" | "file", p: string, name: string, depth: number, open = false) =>
      `<div class="frow ${kind}${p === this.selected ? " sel" : ""}${open ? " open" : ""}" data-kind="${kind}" data-path="${esc(p)}" style="padding-left:${10 + depth * 14}px">${kind === "dir" ? CHEVRON + FOLDER : '<span class="chev-gap"></span>' + fileIcon(p)}<span class="fname">${esc(name)}</span></div>`;
    if (q) {
      // Filtering shows a flat list of matches, which is faster to scan than an expanded tree.
      const hits = this.paths.filter((p) => p.toLowerCase().includes(q)).slice(0, 300);
      for (const p of hits) {
        const i = p.lastIndexOf("/");
        out.push(row("file", p, p.slice(i + 1), 0).replace("</div>", `<span class="fdir">${esc(i > 0 ? p.slice(0, i) : "")}</span></div>`));
      }
      if (!hits.length) out.push('<div class="files-empty">No files match</div>');
    } else {
      const walk = (d: Dir, depth: number) => {
        for (const sub of [...d.dirs.values()].sort((a, b) => a.name.localeCompare(b.name))) {
          const isOpen = this.open.has(sub.path);
          out.push(row("dir", sub.path, sub.name, depth, isOpen));
          if (isOpen) walk(sub, depth + 1);
        }
        for (const f of d.files.sort((a, b) => a.localeCompare(b))) out.push(row("file", f, f.slice(f.lastIndexOf("/") + 1), depth));
      };
      walk(build(this.paths), 0);
      if (!this.paths.length) out.push('<div class="files-empty">No files found</div>');
    }
    this.list.innerHTML = out.join("");
    this.list.scrollTop = keep;
  }
  // A weak guess that does not exist just stays as filter text, so pasting "src/views" still filters.
  private async openTyped(weak = false) {
    const r = await relay.fs.resolve(this.filter.value, this.task.cwd);
    if (!r || !r.kind) return weak ? this.render() : this.note(`No file at ${this.filter.value.trim()}`);
    const rel = r.path.startsWith(this.task.cwd + "/") ? r.path.slice(this.task.cwd.length + 1) : "";
    if (r.kind === "dir") {
      if (!rel) return this.note("That folder is outside this project");
      // Open every folder down to it and show it in the tree.
      const parts = rel.split("/");
      for (let i = 1; i <= parts.length; i++) this.open.add(parts.slice(0, i).join("/"));
      this.selected = rel;
      this.filter.value = "";
      this.render();
      this.list.querySelector(".frow.sel")?.scrollIntoView({ block: "center" });
      return;
    }
    if (rel) {
      const parts = rel.split("/");
      for (let i = 1; i < parts.length; i++) this.open.add(parts.slice(0, i).join("/"));
      this.selected = rel;
    }
    this.filter.value = "";
    this.render();
    this.list.querySelector(".frow.sel")?.scrollIntoView({ block: "center" });
    document.dispatchEvent(new CustomEvent("relay:openfile", { detail: { file: r.path, el: this.el } }));
  }
  private note(msg: string) {
    let n = this.el.querySelector<HTMLElement>(".files-note");
    if (!n) {
      n = document.createElement("div");
      n.className = "files-note";
      this.el.querySelector(".files-bar")!.after(n);
    }
    n.textContent = msg;
    clearTimeout((n as any)._t);
    (n as any)._t = setTimeout(() => n!.remove(), 3000);
  }
  private activate(row: HTMLElement) {
    const p = row.dataset.path!;
    this.selected = p;
    if (row.dataset.kind === "dir") {
      if (this.open.has(p)) this.open.delete(p);
      else this.open.add(p);
      this.render();
    } else {
      this.list.querySelectorAll(".frow.sel").forEach((r) => r.classList.remove("sel"));
      row.classList.add("sel");
      document.dispatchEvent(new CustomEvent("relay:openfile", { detail: { file: `${this.task.cwd}/${p}`, el: this.el } }));
    }
  }
  private key(e: KeyboardEvent) {
    const rows = [...this.list.querySelectorAll<HTMLElement>(".frow")];
    if (!rows.length) return;
    const i = Math.max(0, rows.findIndex((r) => r.dataset.path === this.selected));
    const select = (n: number) => {
      const r = rows[Math.max(0, Math.min(rows.length - 1, n))];
      this.selected = r.dataset.path!;
      this.list.querySelectorAll(".frow.sel").forEach((x) => x.classList.remove("sel"));
      r.classList.add("sel");
      r.scrollIntoView({ block: "nearest" });
    };
    const cur = rows[i];
    if (e.key === "ArrowDown") (e.preventDefault(), select(this.selected ? i + 1 : 0));
    else if (e.key === "ArrowUp") (e.preventDefault(), select(i - 1));
    else if (e.key === "Enter" && this.selected) (e.preventDefault(), this.activate(cur));
    else if (e.key === "ArrowRight" && cur?.dataset.kind === "dir" && !this.open.has(this.selected)) (e.preventDefault(), this.activate(cur));
    else if (e.key === "ArrowLeft" && cur?.dataset.kind === "dir" && this.open.has(this.selected)) (e.preventDefault(), this.activate(cur));
  }
  onShow() {
    this.load();
  }
  title() {
    return "Files";
  }
  focus() {
    this.list.focus();
  }
  dispose() {}
}
