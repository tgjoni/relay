# Relay

Relay is a macOS desktop app: a Chromium browser, a Claude Code agent and a terminal in one window. Electron, TypeScript, no UI framework. You are probably running inside the installed copy at /Applications/Relay.app while editing this repo, which is the dev copy.

## Layout

- `src/main/main.ts` Electron main process. Projects (called tasks in code), browser tabs as WebContentsViews, ptys, the Claude Code spawn, the `relay://` internal pages.
- `src/main/browser-tools.ts` the tools Claude gets to act in the browser tab, served over a local HTTP bridge. `src/mcp/server.ts` is the tiny MCP stdio server that forwards to it.
- `src/main/logins.ts` encrypted password vault, CSV import, autofill script. `src/main/inspect.ts` the element picker injected into pages.
- `src/renderer/renderer.ts` the shell: pane tree, tabs, project switcher, cmd K, keys. `src/renderer/layout.ts` the pane tree model. `src/renderer/views/` one file per tab type: browser, agent, terminal, editor.
- `src/main/canvas.ts` the design canvas served for `*.design.json` files: pages, artboards, notes, pan and zoom, plus a Figma style editor (layers from each artboard's DOM, inspector, move and resize, rect and text tools, color swaps, undo). Editable artboards load in `sandbox="allow-same-origin"` frames without scripts so the page can reach in; artboards with scripts stay view only. `src/main/canvas-save.ts` writes hand edits back into the file as small ops guarded by a per launch token, with a per artboard hash so an agent rewrite in between wins. The agent prompt in `main.ts` makes it the default for any design, logo or mockup request. Preview URLs are `relay://preview/?f=<path>`.
- `src/main/swarm.ts` workers: a lead conversation starts them with the `swarm_*` tools, or Compare Builds has several models build one request. A research panel (Compare, Research mode, `swarm-panel.ts`) has no lead at all: Relay sends the user's question word for word to several models, has each check the others' reports with the names removed, picks one at random to lay out where they agree and disagree, and saves the page in `~/.relay/research/`. Its workers are web only: an empty folder, no MCP servers, a lean environment, and for Cursor a sandbox that shuts the home folder (`panelProfile`) plus a settings folder of their own, so never give them the project folder, a tool or the user's connectors. Research workers (`swarm_research`) only read, run in the project folder itself without git, and end with an answer instead of a commit; never run git, `endLeftovers` or `dropCopy` for them. `swarm-git.ts` gives each its own worktree in `<repo>.worktrees/` and combines them, `swarm-run.ts` runs checks and test copies, `swarm-prompts.ts` has the prompts and tool definitions, `views/crew.ts` is the panel above the composer. Agents can never commit, merge or push while a swarm is active: `swarm-guard.ts` wraps them in a macOS sandbox and a Claude Code hook (`swarm-guard-hook.ts`, `swarm-rules.ts`). Those three only happen in the `swarm:do` handler, from a click by the user. Never give an agent a tool for them. `swarm-chart.ts` draws what the lead and each worker did when (Chart in the panel): `swarm.ts` notes turns, steps and tokens in a `Trace` per agent, and the page is saved in `~/.relay/swarm/charts/` when a swarm ends, where it outlives the swarm. Older Claude workers are read from their session files. State is in `~/.relay/swarm/`, with a patch of any work that was discarded. Tests: `npm run test:swarm`.
- `src/main/procs.ts` ending what agents leave running (dev servers, watchers). Every agent process is spawned with `ownerEnv(key)`, a `RELAY_OWNER=<launch token>:<conversation>` mark its children inherit. `endConversation` in `main.ts` (project delete, closing a conversation's tab, /clear) and quitting end everything with the mark; `stopAgent` alone must not, since the session carries on (model switch, idle drop, Stop). A launch that was force quit is cleaned up by the next one (`~/.relay/owners/`). Terminals are never marked. Give any new agent spawn `ownerEnv`. Tests: `npm run test:procs`.
- `src/main/ask.ts` the `ask_user` tool: an agent's questions arrive as a card with options instead of numbered prose. The tool returns at once and the answers go back as the user's next message. Main keeps no state for it: `views/ask.ts` builds the card above the composer from the tool call in the transcript, so a replayed conversation shows it again until the next user message. Lead conversations only (Claude Code and Cursor), never workers.
- `src/renderer/markdown.ts` the Markdown shown in chats and worker reports. It renders half streamed text on every frame, so it must finish on any input. Tests: `npm run test:markdown`.
- `src/renderer/styles.css` all styling. Light and dark themes (system, light or dark via the button in the top bar, `src/renderer/theme.ts`), Geist and Geist Mono, neutral greys, accent #0A84FF, amber #F5A623 for "your turn".
- `src/renderer/models.ts` the model lists. They come live from Claude Code and the Cursor CLI (`agent:models` in main), so never hard code model names in the menus.
- `src/renderer/types.ts` shared types and the `FEATURES` flags (editor and machine stats are off).
- Logo: the official Relay logo is the Hypercube comet (a tesseract nucleus with a wake). Master files are in `build/logo/`, the icon source is `build/icon.svg` (render with `npm run icon`), and the previous R icon is kept in `build/icon-v1/` and `build/icon-previous/`. `tools/export-svgs.js <dir>` renders every SVG in a folder to a 1024px PNG.
- State: `~/.relay/state.json`. Per project layout: localStorage key `relay.layout.<taskId>`.

## Build and run

- `nvm use 24` first. Node 18 is the system default and will not work.
- `npm run build` bundles to `dist/` with esbuild. Always run it after editing, and fix any error it prints.
- `npm run typecheck` runs `tsc` in strict mode (esbuild does not check types). Keep it clean.
- `npm run dev` starts a dev instance that rebuilds and restarts itself on every change. Use this to see your work. It is a separate process from the installed app.
- `npm run install-app` packages and replaces /Applications/Relay.app. Only do this when asked.
- Never kill processes matching `Relay.app`. That is the app the user is driving you from. The dev instance is `Electron` under `node_modules`.

## Verifying changes

The dev instance exposes the Chrome DevTools Protocol when started with `--remote-debugging-port=9333` (electronmon passes args through: `npx electronmon . --remote-debugging-port=9333`). List targets with `curl -s 127.0.0.1:9333/json`. The shell page is the `file:///.../dist/index.html` target. Evaluate JavaScript in it to inspect the DOM. `window.relay` there is the preload bridge, usable for driving the app (`relay.tasks.list()`, `relay.term.write(...)`, and so on).

Renderer console errors are echoed to the dev instance's stdout prefixed with `[renderer]`.

## Rules

- No emojis in code.
- No em dashes anywhere, in code, copy or comments.
- Keep all colors in the tokens at the top of styles.css (`:root` for light, `:root[data-theme="dark"]` for dark). Do not hard code colors elsewhere; the terminal theme in views/terminal.ts is the one exception.
- Native browser views float above the DOM. Any new overlay, menu or modal must call `setOverlay(true)` while open and `setOverlay(false)` on close, or it renders underneath the page.
- Anything injected into a web page (inspect, autofill, browser tools) must be self contained JavaScript in a template string, must not assume a framework, and must communicate back only through `console.log` markers prefixed `__RELAY_`.
- Passwords: never log them, never write them unencrypted, never send them to the agent.
