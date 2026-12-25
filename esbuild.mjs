import * as esbuild from "esbuild";
import { cpSync, mkdirSync } from "node:fs";

const watch = process.argv.includes("--watch");
mkdirSync("dist", { recursive: true });

const main = {
  entryPoints: ["src/main/main.ts", "src/main/preload.ts", { in: "src/mcp/server.ts", out: "mcp-server" }, { in: "src/main/tv-scan.ts", out: "tv-scan" }, "src/main/swarm-guard-hook.ts"],
  outdir: "dist",
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  external: ["electron", "node-pty", "@ghostery/adblocker-electron"],
  sourcemap: true,
};
const renderer = {
  entryPoints: ["src/renderer/renderer.ts"],
  outdir: "dist",
  bundle: true,
  platform: "browser",
  format: "iife",
  target: "chrome130",
  sourcemap: true,
  loader: { ".css": "text" },
};

// Mermaid is large, so it is its own bundle that the transcript loads on first use.
const mermaid = {
  entryPoints: [{ in: "src/renderer/mermaid-entry.ts", out: "mermaid" }],
  outdir: "dist",
  bundle: true,
  platform: "browser",
  format: "iife",
  target: "chrome130",
  minify: true,
};

// The start page (relay://start) runs in a sandboxed browser tab, so it is its own browser bundle.
const start = {
  entryPoints: [{ in: "src/start/page.ts", out: "start" }],
  outdir: "dist",
  bundle: true,
  platform: "browser",
  format: "iife",
  target: "chrome130",
  minify: true,
  loader: { ".css": "text" },
};

function copyStatic() {
  cpSync("src/renderer/index.html", "dist/index.html");
  cpSync("src/renderer/styles.css", "dist/styles.css");
  cpSync("node_modules/@xterm/xterm/css/xterm.css", "dist/xterm.css");
}

if (watch) {
  const a = await esbuild.context(main);
  const b = await esbuild.context(renderer);
  const c = await esbuild.context(mermaid);
  const d = await esbuild.context(start);
  copyStatic();
  await Promise.all([a.watch(), b.watch(), c.watch(), d.watch()]);
  console.log("watching");
} else {
  await Promise.all([esbuild.build(main), esbuild.build(renderer), esbuild.build(mermaid), esbuild.build(start)]);
  copyStatic();
  console.log("built");
}
