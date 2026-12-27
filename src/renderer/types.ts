export type Task = { id: string; name: string; cwd: string; url: string; sessionId?: string; createdAt: number };
export type Kind = "browser" | "editor" | "terminal" | "agent" | "files";
// name and at: the tab's last title and address, so it can be told apart before its page or conversation loads.
export type Tab = { id: string; kind: Kind; file?: string; url?: string; conv?: string; name?: string; at?: string };
// tucked: the pane is folded into a thin strip on its edge of a side by side split.
export type Leaf = { t: "leaf"; id: string; tabs: Tab[]; active: string | null; tucked?: boolean };
export type Split = { t: "split"; dir: "row" | "col"; ratio: number; a: Node; b: Node };
export type Node = Leaf | Split;

export interface View {
  readonly kind: Kind;
  readonly el: HTMLElement;
  focus(): void;
  title(): string;
  icon?(): string;
  address?(): string;
  onShow?(): void;
  onHide?(): void;
  // The user closed the tab, as opposed to the view being rebuilt (a layout reset) or its project going away.
  onClose?(): void;
  dispose(): void;
}

// Feature flags. stats hides the machine stats page. editor only hides the "Open a file" entries; editor tabs
// still open from file links, the Files tab and the preview Edit switch.
export const FEATURES = { editor: false, stats: false };
export const KIND_LABEL: Record<Kind, string> = { browser: "Browser", editor: "Editor", terminal: "Terminal", agent: "Agent", files: "Files" };
export const ICONS: Record<Kind, string> = {
  browser: '<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="8" cy="8" r="6"/><path d="M2 8h12M8 2c2 2 2 10 0 12M8 2c-2 2-2 10 0 12"/></svg>',
  editor: '<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M5 3L2 8l3 5M11 3l3 5-3 5"/></svg>',
  terminal: '<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M3 4l4 4-4 4M8 12h5"/></svg>',
  agent: '<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M8 2l1.8 4.2L14 8l-4.2 1.8L8 14l-1.8-4.2L2 8l4.2-1.8z"/></svg>',
  files: '<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2 4.5V12a1 1 0 001 1h10a1 1 0 001-1V6a1 1 0 00-1-1H8L6.5 3.5H3a1 1 0 00-1 1z"/></svg>',
};
export const PREVIEW_ICON = '<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/></svg>';
export const PREVIEW_EXTS = ["md", "mdx", "markdown", "html", "htm", "svg", "png", "jpg", "jpeg", "gif", "webp", "pdf", "mp4", "m4v", "mov", "webm"];
export const previewable = (file: string) => /\.design\.json$/i.test(file) || PREVIEW_EXTS.includes(file.split(".").pop()?.toLowerCase() || "");
// How sure we are that typed or pasted text is a file path rather than a search.
// "strong": starts with /, ~, ./ or file://. "weak": a single token with a slash in it, like src/main.ts or src/views.
export function pathLikeness(raw: string): "strong" | "weak" | null {
  const s = raw.trim().replace(/^['"]|['"]$/g, "");
  if (!s || /\n/.test(s)) return null;
  if (/^(~(\/|$)|\/|\.{1,2}\/|file:\/\/)/.test(s)) return "strong";
  if (s.includes("/") && !/\s/.test(s.replace(/\\ /g, ""))) return "weak";
  return null;
}
export const looksLikePath = (s: string) => pathLikeness(s) !== null;
// PDFs open fit to width with the thumbnail sidebar closed, which suits a pane beside the chat.
export const previewUrl = (file: string) => `relay://preview/?f=${encodeURIComponent(file)}${/\.pdf$/i.test(file) ? "#navpanes=0&view=FitH" : ""}`;
// Any view can ask the shell to open a preview tab for a file by dispatching this event on document.
export const requestPreview = (file: string) => document.dispatchEvent(new CustomEvent("relay:preview", { detail: { file } }));
export const TIME_ICON = '<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="8" cy="8" r="6"/><path d="M8 4.5V8l2.5 1.5"/></svg>';
export const STATS_ICON = '<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2 13V9M6 13V5M10 13V8M14 13V3"/></svg>';

declare global {
  const relay: any;
}
export const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
export const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
export const uid = () => Math.random().toString(36).slice(2, 8);
