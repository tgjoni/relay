# Relay

[![CI](https://github.com/tgjoni/relay/actions/workflows/ci.yml/badge.svg)](https://github.com/tgjoni/relay/actions/workflows/ci.yml)
[![CodeQL](https://github.com/tgjoni/relay/actions/workflows/codeql.yml/badge.svg)](https://github.com/tgjoni/relay/actions/workflows/codeql.yml)

**An Agentic Development Environment (ADE) for macOS.**

IDEs were built for writing code by hand. Relay is built for the job that replaced it: directing agents that write the code, and judging what they ship. A Chromium browser, Claude Code agents and a terminal share one window, and the agents can see and drive the browser tab next to them, so they check the page they are building instead of asking you to.

- **Run many agents at once.** Every project is a folder, optionally on its own git worktree and branch, with its own agents. Start several and let them work side by side.
- **See progress at a glance.** A dot on each project shows whether its agent is working (blue) or waiting for you (amber). Subagents show up as live cards with what each one is doing right now.
- **Step in only when judgment is needed.** Amber means your turn. Everything else keeps running.
- **Share and branch context.** Fork a conversation from any reply into a new agent, on any model, without touching the original.
- **Review outcomes, not diffs.** The agent tests its work in a real, signed in browser. Inspect any element to point at what is wrong. Designs land on an editable canvas.
- **Watch the budget.** Context, tokens, cost and plan limits per session in the top bar, and time tracked per project.

Electron and TypeScript, no UI framework.

## Requirements

- macOS
- Node 24 (`nvm use 24`)
- The [Claude Code](https://docs.claude.com/en/docs/claude-code) CLI (`claude`) on your PATH, signed in
- Optional: the Cursor CLI (`agent`), to run Cursor models in the same chat

## Run it

```
nvm use 24
npm install
npm start
```

`.nvmrc` pins Node 24. For development, `npm run dev` rebuilds and restarts on every change. `npm run typecheck` runs the TypeScript compiler. `npm run package` builds `release/Relay-darwin-x64/Relay.app`.

## What it does

- **Projects.** Each project is a folder, optionally on its own git worktree and branch. Projects sit on the left edge, and a dot shows whether the agent is working (blue) or waiting for you (amber).
- **Panes and tabs.** By default a browser sits on the left and the agent on the right. Every pane holds tabs: browser, agent, terminal or files. Split with cmd D (right) or cmd shift D (down), drag the divider to resize, and press cmd 0 to reset the layout.
- **Agent with browser tools.** Claude Code runs headless in the project folder, with an MCP server (`src/mcp/server.ts`) that lets it snapshot, click, type, fill, scroll and screenshot in your browser tabs. It can also open new tabs.
- **Fork a conversation.** Hover a finished reply and choose Fork from here, or select words in it and choose Fork with this. A new tab continues from that reply, knows nothing after it, and leaves the original untouched. Pick any model for the fork: Claude Code to Claude Code copies the session (`--resume-session-at` with `--fork-session`); a fork into or out of Cursor starts with the earlier conversation as text.
- **Comment on a reply.** Select words anywhere in a conversation and choose Comment. The words and your comment wait above the chat box, as many as you like, and go out with your next message in the same conversation.
- **Inspect.** Use the toolbar button or cmd shift C, then click any element on a page. The element is attached to your next message with its selector, text, React component and source file when they are available.
- **Design canvas.** Ask for a design, mockup or logo and the agent writes a `design/*.design.json` file. Relay opens it as a pannable, zoomable board of HTML artboards. You can edit it by hand, Figma style, with layers, an inspector, move, resize, rectangle and text tools, and undo. Edits are saved back into the same file.
- **Previews.** Markdown, HTML, SVG and images open in a live preview tab (`relay://preview`) that reloads as the file changes.
- **Start page.** The new tab page shows your bookmarks plus a small markets watchlist. The first time it opens, it imports bookmarks from Brave and Firefox, and reads their history to rank bookmarks by visit count. All of this stays on your machine.
- **Passwords.** Press cmd K, choose Import passwords, and pick a CSV exported from Chrome or Firefox. Logins are stored in `~/.relay/logins.bin`, encrypted with the macOS keychain. Logins are only filled on the site they belong to. Relay never puts them in the agent's prompt, but once a password is filled into a page, the agent's browser tools can read that page. Delete the CSV after importing.
- **Ad blocking.** Uses Ghostery's adblocker and can be turned off per site.
- **cmd K** lists actions, projects and files.

## Security model

Relay is built for one person on their own machine, and it trusts the agent a lot:

- Claude Code runs with `--permission-mode bypassPermissions`, and Cursor with `--force`. The agent can run any command in the project folder without asking.
- With "Sees the browser tab" on, the text of the active page goes into the prompt. A malicious page can try prompt injection: hidden text that asks the agent to do something you did not ask for. The browser tools can act in signed-in tabs. Keep this in mind before you point the agent at pages you do not trust.
- A fork that moves to the other agent (into or out of Cursor) sends it the conversation up to the fork point, including tool output, and says so before you send. Credentials it recognises (private keys, common token formats, passwords in URLs, `KEY=value` pairs named like secrets) are redacted first, and tool output is marked as data rather than instructions. Redaction is pattern based, so it is a safety net, not a guarantee.
- The browser tools are served on a `127.0.0.1` HTTP bridge, protected by a random token that is created at each launch.

## Tests

- `npm run test:handoff` checks fork handoff redaction and fencing. No model calls; runs in CI.
- `npm run eval:fork` checks the Claude Code fork primitive (what a fork knows, tool turns, forks of forks, a busy parent, another model, compaction). Needs a signed in `claude`.
- `npm run e2e:fork` drives a dev instance through the real UI with throwaway state and checks forking end to end, including Cursor handoffs when the Cursor CLI is installed. Needs a signed in `claude`.
- `node tools/smoke-test.mjs release/Relay-darwin-x64/Relay.app` launches a packaged build; CI runs it.

The eval and end to end test make real model calls, so they are not part of CI.

## Layout

```
src/main/main.ts           Electron main: projects, browser tabs (WebContentsView), ptys, agent processes, relay:// pages
src/main/browser-tools.ts  The agent's browser tools, served over the local HTTP bridge
src/mcp/server.ts          Tiny MCP stdio server that forwards tool calls to that bridge
src/main/canvas.ts         The design canvas and its editor; canvas-save.ts writes hand edits back
src/main/preview.ts        relay://preview for markdown, HTML and images
src/main/start.ts          relay://start, the start page backend (src/start/ is its frontend)
src/main/handoff.ts        What a fork sends to another agent: redaction and fencing of the earlier conversation
src/main/logins.ts         Encrypted password vault, CSV import, autofill
src/main/inspect.ts        Element picker injected into pages
src/main/adblock.ts        Ad and tracker blocking
src/main/tv.ts             Send the current page to an LG webOS TV on the local network
src/renderer/renderer.ts   The shell: pane tree, tabs, projects, cmd K, keys
src/renderer/layout.ts     Pane tree model
src/renderer/views/        One file per tab type
src/renderer/styles.css    All styling, light and dark themes
```

State lives in `~/.relay/` (`state.json`, transcripts, logins). Pane layout is kept per project in localStorage.

The code editor tab and the machine stats page exist but are turned off with the `FEATURES` flags in `src/renderer/types.ts`.

## License

MIT. See [LICENSE](LICENSE).
