// The chat's Markdown renderer has to finish on anything, including a reply cut off at any character.
import assert from "node:assert/strict";
import vm from "node:vm";
import { build } from "esbuild";

const out = await build({ entryPoints: ["src/renderer/markdown.ts"], bundle: true, write: false, format: "iife", globalName: "markdown", logLevel: "error" });
const sandbox = {};
vm.createContext(sandbox);
vm.runInContext(out.outputFiles[0].text, sandbox);

// A timeout turns an endless loop into a failure instead of a hung test run.
function render(text) {
  sandbox.text = text;
  try {
    return vm.runInContext("markdown.md(text)", sandbox, { timeout: 500 });
  } catch (e) {
    throw new Error(`md() did not finish on ${JSON.stringify(text)}: ${e.message}`);
  }
}

// Lines that look like the start of a block without being one.
for (const text of ["# ", "## ", "### \n", "text\n\n## ", "| a | b |\n|---|-", "| a | b |\n|---|:", "| a | b |\n| --- | - |"]) render(text);

// Every prefix of a reply that uses each construct, as streaming would deliver it.
const reply = "# Title\n\nSome **bold** and `code` text.\n\n## Next ##\n\n| a | b |\n|:--|--:|\n| 1 | 2 |\n\n- one\n- two\n\n1. first\n\n> quoted\n\n---\n\n```mermaid\nflowchart TD\n```\n\nThe last line.";
for (let i = 0; i <= reply.length; i++) render(reply.slice(0, i));

// Every short string over the characters that start blocks.
const alphabet = ["#", "|", "-", ":", " ", "\n", ">", "`", "*", "1", ".", "a"];
let strings = [""];
let count = 0;
for (let length = 1; length <= 5; length++) {
  strings = strings.flatMap((s) => alphabet.map((c) => s + c));
  sandbox.batch = strings;
  vm.runInContext("for (const s of batch) markdown.md(s)", sandbox, { timeout: 60000 });
  count += strings.length;
}

// Nothing is dropped.
assert.equal(render("## "), "<p>## </p>");
assert.match(render(reply), /<h3>Title<\/h3>.*<table>.*<ul>.*<ol>.*<blockquote>.*<hr>.*The last line\.<\/p>$/s);

console.log(`markdown: ok (${count} short strings, ${reply.length} prefixes)`);
