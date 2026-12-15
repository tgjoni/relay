export type ThemeMode = "system" | "light" | "dark";
const KEY = "relay.theme";
const mq = window.matchMedia("(prefers-color-scheme: dark)");
let mode: ThemeMode = (localStorage.getItem(KEY) as ThemeMode) || "system";

export const themeMode = () => mode;
export const isDark = () => document.documentElement.dataset.theme === "dark";

function apply() {
  const dark = mode === "dark" || (mode === "system" && mq.matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  (window as any).relay?.theme?.set(mode);
  document.dispatchEvent(new CustomEvent("relay:theme", { detail: { dark } }));
}
export function setTheme(next: ThemeMode) {
  mode = next;
  localStorage.setItem(KEY, next);
  apply();
}
export function cycleTheme(): ThemeMode {
  setTheme(mode === "system" ? "light" : mode === "light" ? "dark" : "system");
  return mode;
}
mq.addEventListener("change", () => mode === "system" && apply());
document.documentElement.dataset.theme = mode === "dark" || (mode === "system" && mq.matches) ? "dark" : "light";
apply();
