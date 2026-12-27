// The Markdown subset shown in chats and worker reports. It also runs on every frame of a reply that is still
// streaming, so it has to finish on any prefix of any text.
import { mermaidBlock, svgBlock } from "./artifacts";
import { esc } from "./types";

export function md(src: string): string {
  const out: string[] = [];
  const lines = src.split("\n");
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (l.startsWith("```")) {
      const lang = l.slice(3).trim().toLowerCase();
      const buf: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith("```")) buf.push(lines[i++]);
      i++;
      const code = buf.join("\n");
      const isSvg = lang === "svg" || (lang === "xml" && /^\s*<svg[\s>]/.test(code));
      out.push(lang === "mermaid" ? mermaidBlock(code) : isSvg ? svgBlock(code) : `<pre><code>${esc(code)}</code></pre>`);
      continue;
    }
    const head = /^(#{1,6})\s+(.+?)\s*#*$/.exec(l);
    if (head) {
      const n = Math.min(head[1].length + 2, 5);
      out.push(`<h${n}>${inline(head[2])}</h${n}>`);
      i++;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) {
      out.push("<hr>");
      i++;
      continue;
    }
    if (isRow(l) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1]) && lines[i + 1].includes("|")) {
      const cells = (r: string) => r.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
      const align = cells(lines[i + 1]).map((c) => (c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : ""));
      const cell = (tag: string, c: string, k: number) => `<${tag}${align[k] ? ` style="text-align:${align[k]}"` : ""}>${inline(c)}</${tag}>`;
      const header = cells(l).map((c, k) => cell("th", c, k)).join("");
      i += 2;
      const rows: string[] = [];
      while (i < lines.length && isRow(lines[i])) rows.push(`<tr>${cells(lines[i++]).map((c, k) => cell("td", c, k)).join("")}</tr>`);
      out.push(`<div class="md-table"><table><thead><tr>${header}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`);
      continue;
    }
    if (l.startsWith(">")) {
      const buf: string[] = [];
      while (i < lines.length && lines[i].startsWith(">")) buf.push(lines[i++].replace(/^>\s?/, ""));
      out.push(`<blockquote>${inline(buf.join(" "))}</blockquote>`);
      continue;
    }
    if (/^\s*[-*] /.test(l)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*] /.test(lines[i])) items.push(lines[i++].replace(/^\s*[-*] /, ""));
      out.push(`<ul>${items.map((x) => `<li>${inline(x)}</li>`).join("")}</ul>`);
      continue;
    }
    if (/^\s*\d+\. /.test(l)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\. /.test(lines[i])) items.push(lines[i++].replace(/^\s*\d+\. /, ""));
      out.push(`<ol>${items.map((x) => `<li>${inline(x)}</li>`).join("")}</ol>`);
      continue;
    }
    if (l.trim() === "") {
      i++;
      continue;
    }
    // The first line is always taken. One that looks like the start of a block but is not one yet, such as "## "
    // or a half streamed table divider, would otherwise never be consumed and the loop would not end.
    const buf: string[] = [lines[i++]];
    while (i < lines.length && lines[i].trim() !== "" && !lines[i].startsWith("```") && !/^\s*([-*]|\d+\.) /.test(lines[i]) && !/^#{1,6}\s/.test(lines[i]) && !lines[i].startsWith(">") && !(isRow(lines[i]) && /^\s*\|?\s*:?-{2,}:?\s*\|/.test(lines[i + 1] || ""))) buf.push(lines[i++]);
    out.push(`<p>${inline(buf.join(" "))}</p>`);
  }
  return out.join("");
}
const isRow = (l: string) => l.includes("|") && l.trim() !== "";
// Markdown images become a placeholder that linkFiles points at the real file once it knows the project folder.
// Code and web addresses are set aside while the rest is formatted, so a * or _ inside them stays as it is.
function inline(s: string): string {
  const kept: string[] = [];
  const keep = (html: string) => `\u0000${kept.push(html) - 1}\u0000`;
  return esc(s.replace(/\u0000/g, ""))
    .replace(/!\[([^\]]*)\]\(\s*([^)\s]+)\s*\)/g, (_m, alt, p) => `<img class="md-img" alt="${alt}" data-p="${p}">`)
    .replace(/`([^`]+)`/g, (_m, code) => keep(`<code>${code}</code>`))
    .replace(/\[([^\[\]]+)\]\(\s*(https?:\/\/(?:[^\s()]|\([^\s()]*\))+)\s*\)/g, (_m, label, url) => `${keep(`<span class="flink" role="link" tabindex="0" data-url="${url}" title="${url}">`)}${label}</span>`)
    .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
    .replace(/(^|[^*\w])\*([^*\s][^*]*?)\*(?![*\w])/g, "$1<i>$2</i>")
    .replace(/\u0000(\d+)\u0000/g, (_m, n) => kept[Number(n)]);
}
