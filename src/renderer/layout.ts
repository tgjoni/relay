import { Kind, Leaf, Node, Split, Tab, uid } from "./types";

export const tab = (kind: Kind, extra: Partial<Tab> = {}): Tab => ({ id: uid(), kind, ...extra });
export const leaf = (tabs: Tab[] = []): Leaf => ({ t: "leaf", id: uid(), tabs, active: tabs[0]?.id || null });

export function leaves(n: Node): Leaf[] {
  return n.t === "leaf" ? [n] : [...leaves(n.a), ...leaves(n.b)];
}
export function findLeaf(root: Node, id: string): Leaf | undefined {
  return leaves(root).find((l) => l.id === id);
}
export function leafOfTab(root: Node, tabId: string): Leaf | undefined {
  return leaves(root).find((l) => l.tabs.some((t) => t.id === tabId));
}
export function parentOf(root: Node, leafId: string): Split | undefined {
  if (root.t === "leaf") return undefined;
  if ((root.a.t === "leaf" && root.a.id === leafId) || (root.b.t === "leaf" && root.b.id === leafId)) return root;
  return parentOf(root.a, leafId) || parentOf(root.b, leafId);
}
// A pane can fold to the side when its own split is side by side. Left or right is the side it sits on.
export function tuckSide(root: Node, leafId: string): "left" | "right" | null {
  const p = parentOf(root, leafId);
  if (!p || p.dir !== "row") return null;
  return p.a.t === "leaf" && p.a.id === leafId ? "left" : "right";
}
export function splitLeaf(root: Node, leafId: string, dir: "row" | "col", created: Leaf): Node {
  const walk = (n: Node): Node => {
    if (n.t === "leaf") return n.id === leafId ? ({ t: "split", dir, ratio: 0.5, a: n, b: created } as Split) : n;
    return { ...n, a: walk(n.a), b: walk(n.b) };
  };
  return walk(root);
}
export function removeLeaf(root: Node, leafId: string): Node | null {
  if (root.t === "leaf") return root.id === leafId ? null : root;
  const a = removeLeaf(root.a, leafId);
  const b = removeLeaf(root.b, leafId);
  if (!a) return b;
  if (!b) return a;
  return { ...root, a, b };
}
export function defaultLayout(url: string): Node {
  return { t: "split", dir: "row", ratio: 0.5, a: leaf([tab("browser", { url })]), b: leaf([tab("agent")]) };
}
// Move a tab into another leaf at index. The source leaf is removed if it empties and is not the last one.
export function moveTab(root: Node, tabId: string, toLeafId: string, index: number): Node | null {
  const from = leafOfTab(root, tabId);
  const to = findLeaf(root, toLeafId);
  if (!from || !to) return null;
  const i = from.tabs.findIndex((t) => t.id === tabId);
  const t = from.tabs[i];
  if (from === to) {
    from.tabs.splice(i, 1);
    if (index > i) index--;
    from.tabs.splice(Math.max(0, Math.min(index, from.tabs.length)), 0, t);
    from.active = tabId;
    return root;
  }
  from.tabs.splice(i, 1);
  if (from.active === tabId) from.active = from.tabs[Math.min(i, from.tabs.length - 1)]?.id || null;
  to.tabs.splice(Math.max(0, Math.min(index, to.tabs.length)), 0, t);
  to.active = tabId;
  if (!from.tabs.length && leaves(root).length > 1) return removeLeaf(root, from.id) || root;
  return root;
}
