// Ad and tracker blocking for browser tabs, built on Ghostery's Electron blocker (MPL-2.0), which uses
// the same filter lists as uBlock Origin (EasyList, EasyPrivacy and friends).
//
// Ghostery wires itself into the session: network requests through webRequest.onBeforeRequest and
// onHeadersReceived, and cosmetic filters (hiding empty ad boxes) through a frame preload that asks the
// main process over IPC. Relay wraps the request hook and the cosmetic IPC handler so that blocking
// can be turned off per site, never touches local development servers or Relay's own pages, and
// counts what it blocked in each tab for the shield button.
import { ElectronBlocker } from "@ghostery/adblocker-electron";
import { ipcMain, webContents, type Session } from "electron";
import { promises as fs, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { parse as parseDomain } from "tldts-experimental";

type Settings = { enabled: boolean; allow: string[] };
export type ShieldState = "on" | "off" | "none";

const WEEK = 7 * 24 * 3600 * 1000;
const COSMETIC_CHANNEL = "@ghostery/adblocker/inject-cosmetic-filters";

export function siteOf(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return u.hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

// Pages that are never filtered: Relay's own pages, files, and anything served from this machine.
function isLocal(host: string) {
  return host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host === "[::1]" || /^127\.|^10\.|^192\.168\.|^172\.(1[6-9]|2\d|3[01])\./.test(host) || host === "0.0.0.0";
}

export function createAdblock(stateDir: string, onBlocked: (wcId: number) => void) {
  const settingsPath = path.join(stateDir, "adblock.json");
  const enginePath = path.join(stateDir, "adblock-engine.bin");
  let settings: Settings = { enabled: true, allow: [] };
  try { settings = { ...settings, ...JSON.parse(readFileSync(settingsPath, "utf8")) }; } catch {}
  const save = () => { try { writeFileSync(settingsPath, JSON.stringify(settings, null, 2)); } catch {} };
  const counts = new Map<number, number>();
  let blocker: ElectronBlocker | null = null;

  // The site whose tab made the request. Subresources and iframes are judged by the tab's page, so
  // allowing a site also lets its embedded players and widgets load.
  const pageSite = (wcId: number | undefined) => {
    if (wcId == null) return null;
    const wc = webContents.fromId(wcId);
    return wc && !wc.isDestroyed() ? siteOf(wc.getURL()) : null;
  };
  const filters = (site: string | null) => settings.enabled && !!site && !isLocal(site) && !settings.allow.includes(site);

  function state(url: string): ShieldState {
    const site = siteOf(url);
    if (!blocker || !site || isLocal(site)) return "none";
    return filters(site) ? "on" : "off";
  }

  async function start(session: Session) {
    // The compiled filter lists are cached for a week, then fetched fresh from Ghostery's CDN.
    try { if (Date.now() - statSync(enginePath).mtimeMs > WEEK) unlinkSync(enginePath); } catch {}
    try {
      blocker = await ElectronBlocker.fromPrebuiltAdsAndTracking(fetch, { path: enginePath, read: fs.readFile, write: fs.writeFile });
    } catch (err) {
      console.error("[adblock] could not load filter lists, browsing without blocking:", (err as Error).message);
      return;
    }
    const b = blocker;
    b.enableBlockingInSession(session);
    // Replace Ghostery's request hook with one that checks the site first and counts blocks.
    session.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, (details, cb) => {
      if (!filters(pageSite(details.webContentsId))) return cb({});
      b.onBeforeRequest(details, (res) => {
        if ((res.cancel || res.redirectURL) && details.webContentsId != null) {
          counts.set(details.webContentsId, (counts.get(details.webContentsId) || 0) + 1);
          onBlocked(details.webContentsId);
        }
        cb(res);
      });
    });
    session.webRequest.onHeadersReceived({ urls: ["<all_urls>"] }, (details, cb) => {
      if (!filters(pageSite(details.webContentsId))) return cb({});
      b.onHeadersReceived(details, cb);
    });
    ipcMain.removeHandler(COSMETIC_CHANNEL);
    ipcMain.handle(COSMETIC_CHANNEL, (event, url: string, msg: any) => {
      if (!filters(siteOf(event.sender.getURL()))) return;
      return b.onInjectCosmeticFilters(event, url, msg);
    });
  }

  // Scriptlets (uBlock style +js rules) have to run before the page's own scripts. On YouTube they
  // strip the ad slots out of the player data, which the page reads as soon as it loads. Ghostery's
  // preload asks for them over async IPC, which arrives after that, so the ads played anyway. Relay
  // registers them with CDP Page.addScriptToEvaluateOnNewDocument instead, per navigation. Each one runs
  // in its own function so a broken rule cannot stop the others, and only in frames of the same host.
  function pageScript(url: string): string | null {
    const site = siteOf(url);
    if (!blocker || !filters(site)) return null;
    const { hostname, domain } = parseDomain(url);
    if (!hostname) return null;
    const { scripts } = blocker.getCosmeticsFilters({
      url, hostname, domain: domain || "",
      getBaseRules: false, getInjectionRules: true, getExtendedRules: false, getRulesFromHostname: true, getRulesFromDOM: false,
    });
    if (!scripts.length) return null;
    const each = scripts.map((src) => `try { (function () {\n${src}\n})(); } catch (e) {}`).join("\n");
    return `(function () {\nif (location.hostname !== ${JSON.stringify(hostname)}) return;\n${each}\n})();`;
  }

  return {
    start,
    state,
    pageScript,
    blocked: (wcId: number) => counts.get(wcId) || 0,
    // A new page starts its count from zero.
    reset: (wcId: number) => counts.delete(wcId),
    // Turns blocking off for the site of `url` if it is on, and back on if it is off.
    toggle(url: string) {
      const site = siteOf(url);
      if (!site || isLocal(site)) return;
      settings.allow = settings.allow.includes(site) ? settings.allow.filter((s) => s !== site) : [...settings.allow, site];
      save();
    },
  };
}
