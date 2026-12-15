// Native browser views float above the DOM. Anything that opens over them asks main to hide them
// while it is open. Several things can be open at once, so this counts rather than toggles.
let depth = 0;
const watchers = new Set<() => void>();
export const overlayOpen = () => depth > 0;
export const onOverlayChange = (cb: () => void) => watchers.add(cb);
export function setOverlay(on: boolean) {
  depth = Math.max(0, depth + (on ? 1 : -1));
  relay.browser.overlay(depth > 0);
  watchers.forEach((f) => f());
}
