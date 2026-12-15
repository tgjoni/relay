import { EditorState, Compartment } from "@codemirror/state";
import { EditorView, keymap, lineNumbers, highlightActiveLine, drawSelection, highlightSpecialChars } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { search, searchKeymap, highlightSelectionMatches } from "@codemirror/search";
import { syntaxHighlighting, HighlightStyle, bracketMatching, indentOnInput, LanguageSupport } from "@codemirror/language";
import { tags as t } from "@lezer/highlight";
import { javascript } from "@codemirror/lang-javascript";
import { python } from "@codemirror/lang-python";
import { markdown } from "@codemirror/lang-markdown";
import { json } from "@codemirror/lang-json";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { Task, View, previewable } from "../types";

// Syntax colours come from the --syn-* tokens in styles.css, so the editor follows the light and dark themes.
const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.operatorKeyword, t.modifier, t.controlKeyword], color: "var(--syn-kw)" },
  { tag: [t.name, t.deleted, t.character, t.macroName, t.definition(t.name), t.separator], color: "var(--ink)" },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.labelName], color: "var(--syn-fn)" },
  { tag: [t.propertyName, t.attributeName], color: "var(--syn-prop)" },
  { tag: [t.color, t.constant(t.name), t.standard(t.name), t.number, t.atom, t.bool, t.special(t.variableName)], color: "var(--syn-num)" },
  { tag: [t.typeName, t.className, t.changed, t.annotation, t.self, t.namespace], color: "var(--syn-type)" },
  { tag: [t.operator, t.url, t.escape, t.regexp, t.link], color: "var(--syn-kw)" },
  { tag: t.special(t.string), color: "var(--syn-str)" },
  { tag: [t.meta, t.comment], color: "var(--syn-com)", fontStyle: "italic" },
  { tag: t.strong, fontWeight: "bold" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.heading, fontWeight: "bold", color: "var(--syn-fn)" },
  { tag: [t.tagName], color: "var(--syn-tag)" },
  { tag: [t.processingInstruction, t.string, t.inserted], color: "var(--syn-str)" },
  { tag: t.invalid, color: "var(--syn-bad)" },
]);
const theme = EditorView.theme({
  "&": { backgroundColor: "var(--panel)", color: "var(--ink)", height: "100%" },
  ".cm-content": { caretColor: "var(--acc)", padding: "8px 0" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--acc)", borderLeftWidth: "2px" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, ::selection": { backgroundColor: "var(--acc-line)" },
  ".cm-activeLine": { backgroundColor: "var(--hover)" },
  ".cm-gutters": { backgroundColor: "var(--panel)", color: "var(--mut)", border: "none", paddingLeft: "8px", opacity: ".7" },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 12px 0 4px", minWidth: "32px" },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--ink)" },
  ".cm-matchingBracket": { backgroundColor: "var(--acc-soft)", outline: "1px solid var(--acc-line)" },
  ".cm-selectionMatch": { backgroundColor: "var(--panel-2)" },
  "&.cm-focused": { outline: "none" },
});
// Friendlier labels for the find bar than CodeMirror's lowercase defaults.
const phrases = EditorState.phrases.of({ Find: "Find", Replace: "Replace with", next: "Next", previous: "Previous", all: "All", "match case": "Match case", regexp: "Regex", "by word": "Whole word", replace: "Replace", "replace all": "Replace all", close: "Close" });
const langComp = new Compartment();
function langFor(file: string): LanguageSupport | [] {
  const ext = file.split(".").pop()?.toLowerCase() || "";
  if (["js", "jsx", "mjs", "cjs"].includes(ext)) return javascript({ jsx: true });
  if (["ts", "tsx", "mts"].includes(ext)) return javascript({ jsx: ext === "tsx", typescript: true });
  if (ext === "py") return python();
  if (["md", "mdx"].includes(ext)) return markdown();
  if (ext === "json") return json();
  if (["css", "scss"].includes(ext)) return css();
  if (["html", "htm", "vue", "svelte"].includes(ext)) return html();
  return [];
}

export class EditorTab implements View {
  readonly kind = "editor" as const;
  readonly el = document.createElement("div");
  private view: EditorView;
  dirty = false;
  onTitle: () => void = () => {};
  constructor(private task: Task, readonly file: string) {
    this.el.className = "editor-host";
    if (previewable(file)) {
      // Files that render (pages, markdown, svg, designs) get a Preview and Edit switch above the source.
      const bar = document.createElement("div");
      bar.className = "ed-bar";
      bar.innerHTML = `<span class="ed-path"></span><div class="pvseg"><button type="button" class="pv-prev" title="Show the rendered output">Preview</button><button type="button" class="pv-edit on" title="Edit the source file">Edit</button></div>`;
      bar.querySelector(".ed-path")!.textContent = this.rel();
      bar.querySelector<HTMLButtonElement>(".pv-prev")!.onclick = async () => {
        if (this.dirty) await this.save();
        document.dispatchEvent(new CustomEvent("relay:swapview", { detail: { el: this.el, to: "preview", file: this.file } }));
      };
      this.el.appendChild(bar);
    }
    this.view = new EditorView({ state: EditorState.create({ doc: "", extensions: this.exts() }), parent: this.el });
    relay.fs.read(file).then((text: string) => {
      this.view.setState(EditorState.create({ doc: text, extensions: this.exts() }));
      this.dirty = false;
      this.onTitle();
    });
  }
  private exts() {
    return [
      lineNumbers(), highlightActiveLine(), highlightSpecialChars(), drawSelection(), history(), bracketMatching(), indentOnInput(),
      highlightSelectionMatches(), search({ top: true }), phrases, syntaxHighlighting(highlight), theme, langComp.of(langFor(this.file)),
      keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
      EditorView.updateListener.of((u) => {
        if (u.docChanged && !this.dirty) {
          this.dirty = true;
          this.onTitle();
        }
      }),
    ];
  }
  async save() {
    await relay.fs.write(this.file, this.view.state.doc.toString());
    this.dirty = false;
    this.onTitle();
  }
  rel() {
    return this.file.startsWith(this.task.cwd + "/") ? this.file.slice(this.task.cwd.length + 1) : this.file;
  }
  title() {
    return `${this.rel().split("/").pop()}${this.dirty ? " •" : ""}`;
  }
  focus() {
    this.view.focus();
  }
  dispose() {
    this.view.destroy();
  }
}
