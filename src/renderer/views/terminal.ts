import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { Task, View } from "../types";
import { isDark } from "../theme";

const css = (n: string) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const termTheme = () =>
  isDark()
    ? {
        background: css("--panel"), foreground: css("--ink"), cursor: css("--acc"), selectionBackground: "#23446B",
        black: "#1B1B1B", brightBlack: "#6B6B6B", red: "#F2605C", brightRed: "#FF7B77", green: "#4CC26B", brightGreen: "#6FD88A",
        yellow: "#E5B25D", brightYellow: "#F0C77D", blue: "#4C9EFF", brightBlue: "#7DB8FF", magenta: "#C586E0", brightMagenta: "#D8A6EC",
        cyan: "#4DC4D6", brightCyan: "#7DD8E6", white: "#CFCFCF", brightWhite: "#FFFFFF",
      }
    : {
        background: css("--panel"), foreground: "#111111", cursor: "#0A84FF", selectionBackground: "#D6E8FF",
        black: "#111111", brightBlack: "#737373", red: "#D0312D", brightRed: "#D0312D", green: "#1A7F37", brightGreen: "#1A7F37",
        yellow: "#B35C00", brightYellow: "#B35C00", blue: "#0A84FF", brightBlue: "#0A84FF", magenta: "#A626A4", brightMagenta: "#A626A4",
        cyan: "#0B7285", brightCyan: "#0B7285", white: "#E4E4E4", brightWhite: "#FFFFFF",
      };

const registry = new Map<string, TerminalTab>();
relay.term.onData(({ key, data }: any) => registry.get(key)?.term.write(data));
relay.term.onExit(({ key }: any) => registry.get(key)?.term.write("\r\n\x1b[90m[shell exited]  press enter to restart\x1b[0m\r\n"));

export class TerminalTab implements View {
  readonly kind = "terminal" as const;
  readonly el = document.createElement("div");
  readonly term: Terminal;
  private fit: FitAddon;
  private ro: ResizeObserver;
  private key: string;
  private onTheme = () => (this.term.options.theme = termTheme());
  constructor(task: Task, tabId: string) {
    this.key = `${task.id}:${tabId}`;
    this.el.className = "term-host";
    this.term = new Terminal({
      fontFamily: '"Geist Mono", "SF Mono", Menlo, monospace',
      fontSize: 12.5,
      lineHeight: 1.3,
      cursorBlink: true,
      cursorStyle: "bar",
      scrollback: 20000,
      allowProposedApi: true,
      allowTransparency: true,
      macOptionIsMeta: true,
      theme: termTheme(),
    });
    document.addEventListener("relay:theme", this.onTheme);
    this.fit = new FitAddon();
    this.term.loadAddon(this.fit);
    this.term.open(this.el);
    try {
      this.term.loadAddon(new WebglAddon());
    } catch {}
    this.term.onData((d) => {
      relay.term.write(this.key, d);
      relay.term.open(this.key, task.id, this.term.cols, this.term.rows);
    });
    this.term.onResize(({ cols, rows }) => relay.term.resize(this.key, cols, rows));
    registry.set(this.key, this);
    this.ro = new ResizeObserver(() => this.refit());
    this.ro.observe(this.el);
    requestAnimationFrame(() => {
      this.refit();
      relay.term.open(this.key, task.id, this.term.cols, this.term.rows);
    });
  }
  refit() {
    if (this.el.clientWidth > 0 && this.el.clientHeight > 0) this.fit.fit();
  }
  onShow() {
    requestAnimationFrame(() => this.refit());
  }
  focus() {
    this.term.focus();
  }
  title() {
    return "Terminal";
  }
  dispose() {
    document.removeEventListener("relay:theme", this.onTheme);
    this.ro.disconnect();
    registry.delete(this.key);
    this.term.dispose();
    relay.term.close(this.key);
  }
}
