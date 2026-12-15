import { safeStorage } from "electron";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { getDomain } from "tldts";

export type Login = { id: string; origin: string; username: string; password: string; note?: string; lastUsed?: number };

let cache: Login[] | null = null;
let file = "";
let ready: Promise<void> | null = null;
// Set when a vault exists on disk but could not be opened (Keychain denied, damaged file).
// It is then never written, so a failed read can not wipe the saved passwords.
let unreadable = false;
let writing: Promise<void> = Promise.resolve();

export function initLogins(dir: string) {
  file = path.join(dir, "logins.bin");
}
// Opens the vault with the macOS Keychain key. Call once the app is ready; the lookups below read the result.
export function loadLogins(): Promise<void> {
  return (ready ||= (async () => {
    if (!existsSync(file)) {
      cache = [];
      return;
    }
    const buf = readFileSync(file);
    try {
      if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error("encryption unavailable");
      const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(buf);
      cache = JSON.parse(result);
      // The Keychain key changed; store the vault again under the current one.
      if (shouldReEncrypt) save();
      return;
    } catch {}
    // Earlier builds wrote plain JSON when the Keychain was unavailable. Read it so the next save encrypts it.
    try {
      const plain = JSON.parse(buf.toString("utf8"));
      if (Array.isArray(plain)) {
        cache = plain;
        return;
      }
    } catch {}
    cache = [];
    unreadable = true;
  })());
}
function load(): Login[] {
  return cache || [];
}
// Writes are queued so they land in order. Passwords are only ever written encrypted: without the Keychain nothing is saved.
function save(): Promise<void> {
  if (unreadable || !cache) return writing;
  const json = JSON.stringify(cache);
  writing = writing
    .then(async () => {
      if (!(await safeStorage.isAsyncEncryptionAvailable())) return;
      writeFileSync(file, await safeStorage.encryptStringAsync(json), { mode: 0o600 });
    })
    .catch(() => {});
  return writing;
}
export function encrypted(): Promise<boolean> {
  return safeStorage.isAsyncEncryptionAvailable();
}
function originOf(u: string) {
  try {
    const url = new URL(/^[a-z]+:\/\//i.test(u) ? u : `https://${u}`);
    return url.origin.toLowerCase();
  } catch {
    return u.toLowerCase();
  }
}
function hostOf(origin: string) {
  try {
    return new URL(origin).hostname.replace(/^www\./, "");
  } catch {
    return origin;
  }
}
// The registrable domain (example.co.uk, user.github.io), so a login is never offered to a different
// owner on a shared suffix. Falls back to the host for IPs and localhost.
function siteOf(host: string) {
  return getDomain(host, { allowPrivateDomains: true }) || host;
}
// Whether two URLs belong to the same site, the rule for offering and filling a saved login.
export function sameSite(a: string, b: string) {
  const x = hostOf(originOf(a)), y = hostOf(originOf(b));
  return !!x && !!y && siteOf(x) === siteOf(y);
}
// RFC 4180-ish CSV parser: quotes, escaped quotes, newlines inside quotes.
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') (cell += '"', i++);
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ",") (row.push(cell), (cell = ""));
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      cell = "";
      if (row.some((x) => x !== "")) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x !== "")) rows.push(row);
  return rows;
}
// Firefox: url,username,password,httpRealm,formActionOrigin,guid,timeCreated,timeLastUsed,timePasswordChanged
// Chrome:  name,url,username,password,note
export async function importCsv(csvPath: string): Promise<{ added: number; updated: number; total: number }> {
  await loadLogins();
  if (unreadable) throw new Error("Your saved passwords could not be opened, so nothing was imported. Check that Relay can use the macOS Keychain.");
  if (!(await encrypted())) throw new Error("The macOS Keychain is not available, so passwords can not be stored safely. Nothing was imported.");
  const rows = parseCsv(readFileSync(csvPath, "utf8"));
  if (!rows.length) return { added: 0, updated: 0, total: load().length };
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const col = (n: string) => head.indexOf(n);
  const iu = col("url"), iun = col("username"), ipw = col("password"), inote = col("note"), ilu = col("timelastused");
  if (iu < 0 || ipw < 0) throw new Error("Unrecognized CSV. Expected columns url, username, password.");
  const list = load();
  let added = 0, updated = 0;
  for (const r of rows.slice(1)) {
    const origin = originOf(r[iu] || "");
    const username = iun >= 0 ? r[iun] || "" : "";
    const password = r[ipw] || "";
    if (!origin || !password) continue;
    const ex = list.find((l) => l.origin === origin && l.username === username);
    if (ex) {
      if (ex.password !== password) (ex.password = password, updated++);
    } else {
      list.push({ id: Math.random().toString(36).slice(2, 10), origin, username, password, note: inote >= 0 ? r[inote] : undefined, lastUsed: ilu >= 0 ? Number(r[ilu]) || undefined : undefined });
      added++;
    }
  }
  await save();
  return { added, updated, total: list.length };
}
export function loginsFor(url: string): { id: string; username: string; origin: string }[] {
  const origin = originOf(url);
  const host = hostOf(origin);
  return load()
    .filter((l) => sameSite(l.origin, origin))
    .sort((a, b) => (hostOf(b.origin) === host ? 1 : 0) - (hostOf(a.origin) === host ? 1 : 0) || (b.lastUsed || 0) - (a.lastUsed || 0))
    .map((l) => ({ id: l.id, username: l.username, origin: l.origin }));
}
export function loginById(id: string) {
  const l = load().find((x) => x.id === id);
  if (l) (l.lastUsed = Date.now(), save());
  return l;
}
export function count() {
  return load().length;
}
export const fillScript = (username: string, password: string) => `(() => {
  const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== "hidden"; };
  const setVal = (el, v) => {
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const d = Object.getOwnPropertyDescriptor(proto, "value");
    d && d.set ? d.set.call(el, v) : (el.value = v);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const all = [...document.querySelectorAll("input")].filter(vis);
  const active = document.activeElement && document.activeElement.tagName === "INPUT" ? document.activeElement : null;
  const pw = (active && active.type === "password") ? active : all.find((i) => i.type === "password");
  const userLike = (i) => ["text", "email", "tel", ""].includes(i.type) && !/search|captcha|otp|code/i.test(i.name + i.id + i.autocomplete);
  let user = null;
  if (active && active.type !== "password" && userLike(active)) user = active;
  else if (pw) { const before = all.slice(0, all.indexOf(pw)).filter(userLike); user = before[before.length - 1] || null; }
  else user = all.find((i) => userLike(i) && /user|email|login|account|phone|name|text|identifier/i.test(i.name + i.id + i.autocomplete + i.placeholder)) || all.find(userLike) || null;
  if (user && ${JSON.stringify(username)}) setVal(user, ${JSON.stringify(username)});
  if (pw) { setVal(pw, ${JSON.stringify(password)}); pw.focus(); }
  else if (user) user.focus();
  return { user: !!user, password: !!pw };
})();`;

// Injected into every page: watches login fields and shows an in-page dropdown of saved accounts.
export const autofillScript = `(() => {
  if (window.__relayAuto) return;
  window.__relayAuto = true;
  const isLogin = (el) => el && el.tagName === "INPUT" && (el.type === "password" ||
    (["text", "email", "tel", ""].includes(el.type) && !/search|captcha|otp|code|query/i.test(el.name + " " + el.id + " " + el.autocomplete) &&
     /user|email|login|account|phone|name|text|identifier/i.test(el.name + " " + el.id + " " + el.autocomplete + " " + el.placeholder + " " + (el.getAttribute("aria-label") || ""))));
  let box = null, field = null;
  const hide = () => { if (box) { box.remove(); box = null; } };
  window.__relayHideLogins = hide;
  window.__relayShowLogins = (list) => {
    hide();
    if (!field || !list.length || !document.contains(field)) return;
    const r = field.getBoundingClientRect();
    box = document.createElement("div");
    box.setAttribute("data-relay", "logins");
    box.style.cssText = "position:fixed;z-index:2147483647;left:" + r.left + "px;top:" + (r.bottom + 4) + "px;min-width:" + Math.max(220, r.width) + "px;max-width:360px;background:#fff;color:#111;border:1px solid #E4E4E4;border-radius:10px;box-shadow:0 12px 32px rgba(0,0,0,.14);padding:6px;font:13px/1.3 -apple-system,'Helvetica Neue',Arial,sans-serif;box-sizing:border-box";
    const head = document.createElement("div");
    head.textContent = "Saved in Relay";
    head.style.cssText = "font-size:11px;color:#737373;padding:4px 8px 6px";
    box.appendChild(head);
    for (const l of list) {
      const b = document.createElement("div");
      b.style.cssText = "display:flex;flex-direction:column;gap:2px;padding:7px 8px;border-radius:7px;cursor:default";
      const u = document.createElement("div"); u.textContent = l.username || "(no username)"; u.style.fontWeight = "500";
      const o = document.createElement("div"); o.textContent = l.origin.replace(/^https?:\\/\\//, ""); o.style.cssText = "font-size:11.5px;color:#737373";
      b.append(u, o);
      b.onmouseenter = () => (b.style.background = "#F2F2F2");
      b.onmouseleave = () => (b.style.background = "");
      b.onmousedown = (e) => { e.preventDefault(); e.stopPropagation(); hide(); console.log("__RELAY_LOGIN_PICK__" + l.id); };
      box.appendChild(b);
    }
    box.onmousedown = (e) => e.preventDefault();
    document.documentElement.appendChild(box);
  };
  document.addEventListener("focusin", (e) => {
    const el = e.target;
    if (!isLogin(el)) return;
    field = el;
    console.log("__RELAY_LOGIN_FOCUS__");
  }, true);
  document.addEventListener("focusout", () => setTimeout(() => { if (!isLogin(document.activeElement)) hide(); }, 120), true);
  document.addEventListener("input", (e) => { if (e.target === field) hide(); }, true);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") hide(); }, true);
  window.addEventListener("scroll", hide, true);
  window.addEventListener("resize", hide);
  if (isLogin(document.activeElement)) { field = document.activeElement; console.log("__RELAY_LOGIN_FOCUS__"); }
})();`;
