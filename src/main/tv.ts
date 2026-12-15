import { promises as fs, mkdirSync } from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import * as dgram from "node:dgram";
import * as net from "node:net";
import { execFile } from "node:child_process";
import WebSocket from "ws";

// Send the current page to a TV on the local network.
// Discovery: SSDP (UPnP) multicast, then each answer's device description is read to keep only TVs.
// Sending: LG webOS over the SSAP websocket (wss on port 3001, self signed cert). The first send shows a
// pairing prompt on the TV; the client key it returns is kept in tv.json so later sends are silent.
// Other TV brands are found and listed, but cannot be sent to yet.

export type TvBrand = "lg" | "samsung" | "sony" | "roku" | "android" | "other";
export type Tv = {
  id: string;          // UPnP UDN without the "uuid:" prefix, or "ip:<addr>" until one is known
  name: string;
  ip: string;
  brand: TvBrand;
  model?: string;
  mac?: string;        // learnt from the ARP table, used to wake the TV with Wake-on-LAN
  key?: string;        // SSAP client key, LG only
  lastUsed?: number;
};
export type TvListItem = Omit<Tv, "key"> & { paired: boolean; supported: boolean; online: boolean; saved: boolean };
type TvConfig = { tvs: Tv[] };
export type TvResult = { ok: true; app: string; target: string; tv: string; note?: string } | { ok: false; error: string; needsPick?: boolean };
export type TvStatus = (msg: string) => void;

const PERMISSIONS = ["LAUNCH", "LAUNCH_WEBAPP", "CONTROL_POWER", "READ_INSTALLED_APPS", "READ_RUNNING_APPS"];
const SSDP_ADDR = "239.255.255.250";
const SSDP_PORT = 1900;
// LG's own search target first; the generic ones find the other brands so they can be listed.
const SEARCH_TARGETS = [
  "urn:lge-com:service:webos-second-screen:1",
  "urn:dial-multiscreen-org:service:dial:1",
  "urn:schemas-upnp-org:device:MediaRenderer:1",
  "urn:samsung.com:device:RemoteControlReceiver:1",
  "roku:ecp",
];

// ---------- config ----------

const cfgFile = (stateDir: string) => path.join(stateDir, "tv.json");

async function loadConfig(stateDir: string): Promise<TvConfig> {
  try {
    const c = JSON.parse(await fs.readFile(cfgFile(stateDir), "utf8"));
    if (Array.isArray(c.tvs)) return { tvs: c.tvs.filter((t: any) => t && typeof t.ip === "string" && typeof t.id === "string") };
    // Version 1 kept one LG TV as { ip, key }. Keep its key so the TV does not ask to pair again.
    if (typeof c.ip === "string") return { tvs: [{ id: `ip:${c.ip}`, name: "LG TV", ip: c.ip, brand: "lg", key: c.key }] };
  } catch { /* no file yet */ }
  return { tvs: [] };
}

async function saveConfig(stateDir: string, c: TvConfig) {
  mkdirSync(stateDir, { recursive: true });
  // `ip` and `key` at the top are the version 1 format, kept so an older Relay build still finds the last LG TV.
  const last = c.tvs.filter((t) => t.brand === "lg" && t.key).sort((a, b) => (b.lastUsed || 0) - (a.lastUsed || 0))[0];
  const out = last ? { ip: last.ip, key: last.key, tvs: c.tvs } : { tvs: c.tvs };
  await fs.writeFile(cfgFile(stateDir), JSON.stringify(out, null, 2), { mode: 0o600 });
}

// ---------- discovery ----------

// A TV answers as several UPnP devices, each with its own id, and a scan can miss some of them.
// `ids` keeps them all so a saved TV matches whichever one answered this time.
type Found = { id: string; ids: string[]; name: string; ip: string; brand: TvBrand; model?: string; supported: boolean };

function tag(xml: string, name: string): string {
  const m = xml.match(new RegExp(`<${name}>([^<]*)</${name}>`, "i"));
  return m ? m[1].replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").trim() : "";
}

async function fetchText(url: string, ms: number): Promise<string> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    return r.ok ? await r.text() : "";
  } catch {
    return "";
  } finally {
    clearTimeout(t);
  }
}

// Decide from an SSDP answer and its device description whether this is a TV, and which kind.
// Speakers, routers, printers, NAS boxes and plain Chromecasts are dropped.
export function classify(st: string, server: string, xml: string): { brand: TvBrand; supported: boolean } | null {
  const maker = tag(xml, "manufacturer");
  const model = tag(xml, "modelName");
  const type = tag(xml, "deviceType");
  const fname = tag(xml, "friendlyName");
  const all = `${st} ${server} ${maker} ${model} ${type} ${fname}`;
  // Makers of speakers and AV gear never make the TV itself, even when the room is named "TV".
  if (/sonos|bose|denon|marantz|yamaha|onkyo|harman|bang\s?&?\s?olufsen|bluesound|heos|plex|synology|qnap|philips hue|signify/i.test(maker)) return null;
  // Model names are trusted over the friendly name, which people often set to the room.
  if (/speaker|soundbar|audio|\breceiver|\bavr|amplifier|home mini|nest|google home|chromecast|eureka|router|gateway|printer|\bnas\b|media server/i.test(`${model} ${type}`) && !/\btv\b|television/i.test(`${model} ${type}`)) return null;
  if (/webos-second-screen/i.test(st) || /web\s?os/i.test(server) || (/^lg/i.test(maker) && /tv|webos|oled|nanocell|qned/i.test(all))) return { brand: "lg", supported: true };
  // Roku TVs only; Roku sticks and boxes are players, not TVs.
  if (/roku/i.test(all)) return /\btv\b/i.test(`${model} ${fname}`) ? { brand: "roku", supported: false } : null;
  if (/samsung/i.test(maker) && (/tv|remotecontrolreceiver|tizen/i.test(all))) return { brand: "samsung", supported: false };
  if (/sony/i.test(maker) && /bravia|tv/i.test(all)) return { brand: "sony", supported: false };
  if (/android\s?tv|google\s?tv|bravia|shield/i.test(all)) return { brand: "android", supported: false };
  if (/\btv\b|television|tvdevice|smart\s?tv|hisense|tcl|vizio|philips|panasonic|sharp|toshiba|vidaa/i.test(all)) return { brand: "other", supported: false };
  return null;
}

// One SSDP search. Answers are unicast back to our socket. Each target is asked twice because UDP drops packets.
function ssdp(timeoutMs: number, unicastTo?: string): Promise<Map<string, { st: string; server: string; location: string; usn: string; ip: string }>> {
  return new Promise((resolve) => {
    const out = new Map<string, { st: string; server: string; location: string; usn: string; ip: string }>();
    let sock: dgram.Socket;
    try { sock = dgram.createSocket({ type: "udp4", reuseAddr: true }); } catch { return resolve(out); }
    const done = () => { try { sock.close(); } catch { /* closed */ } resolve(out); };
    sock.on("error", done);
    sock.on("message", (buf, rinfo) => {
      const text = buf.toString("utf8");
      const h: Record<string, string> = {};
      for (const line of text.split(/\r?\n/)) {
        const i = line.indexOf(":");
        if (i > 0) h[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
      }
      if (!h.location) return;
      const key = `${rinfo.address}|${h.location}`;
      const prev = out.get(key);
      // Keep the LG specific answer when a device answers several targets.
      if (!prev || /webos-second-screen/i.test(h.st || "")) out.set(key, { st: h.st || h.nt || "", server: h.server || "", location: h.location, usn: h.usn || "", ip: rinfo.address });
    });
    sock.bind(0, () => {
      try { sock.setMulticastTTL(4); } catch { /* not fatal */ }
      const send = () => {
        for (const st of SEARCH_TARGETS) {
          const msg = Buffer.from(`M-SEARCH * HTTP/1.1\r\nHOST: ${SSDP_ADDR}:${SSDP_PORT}\r\nMAN: "ssdp:discover"\r\nMX: 1\r\nST: ${st}\r\n\r\n`);
          sock.send(msg, SSDP_PORT, unicastTo || SSDP_ADDR, () => {});
        }
      };
      send();
      setTimeout(send, 350);
      setTimeout(send, 1000);
      setTimeout(done, timeoutMs);
    });
  });
}

// Inside Electron the scan runs in a utility process. The macOS firewall decides per executable whether
// incoming packets get through, and it lets them through to the helper executable that utility processes
// run in, while the main process can be refused. SSDP answers are incoming UDP, so they are lost in main.
export async function discover(timeoutMs = 2200, unicastTo?: string): Promise<Found[]> {
  const found = (process as any).type === "browser" ? await discoverInUtility(timeoutMs, unicastTo) : await discoverHere(timeoutMs, unicastTo);
  if (unicastTo || found.some((f) => f.supported)) return found;
  // Some networks drop multicast (mesh and guest Wi-Fi often do). Fall back to looking for the
  // webOS port on every address of the subnet, which needs only outgoing connections.
  const extra = (await sweep(3001)).filter((ip) => !found.some((f) => f.ip === ip));
  // An open port alone proves nothing (3001 is a common dev server port), so each one must also answer
  // a direct description request as an LG TV before it is listed.
  await Promise.all(extra.map(async (ip) => {
    const [f] = (await discover(1500, ip)).filter((x) => x.ip === ip && x.supported);
    if (f) found.push(f);
  }));
  return found;
}

function discoverInUtility(timeoutMs: number, unicastTo?: string): Promise<Found[]> {
  // Loaded lazily so this file still works under plain Node for testing.
  const { utilityProcess } = require("electron");
  return new Promise((resolve) => {
    const child = utilityProcess.fork(path.join(__dirname, "tv-scan.js"), [], { serviceName: "Relay TV scan" });
    let done = false;
    const finish = (r: Found[]) => { if (done) return; done = true; clearTimeout(t); try { child.kill(); } catch { /* gone */ } resolve(r); };
    const t = setTimeout(() => finish([]), timeoutMs + 6000);
    child.on("message", (m: any) => finish(Array.isArray(m) ? m : []));
    child.on("exit", () => finish([]));
    child.postMessage({ timeoutMs, unicastTo });
  });
}

// Every address on the Mac's local subnets (at most a /24 each) that accepts a connection on `port`.
function sweep(port: number, ms = 600): Promise<string[]> {
  const hosts: string[] = [];
  // Wi-Fi and Ethernet only ("en*" on macOS), never VPN tunnels or virtual bridges.
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    if (!/^en\d/.test(name)) continue;
    for (const ni of list || []) {
      if (ni.family !== "IPv4" || ni.internal || !/^(10|172|192)\./.test(ni.address)) continue;
      const mask = Math.max(ipNum(ni.netmask), ipNum("255.255.255.0")) >>> 0;
      const base = (ipNum(ni.address) & mask) >>> 0;
      const size = (~mask >>> 0) + 1;
      for (let i = 1; i < size - 1; i++) {
        const n = (base + i) >>> 0;
        const ip = [24, 16, 8, 0].map((s) => (n >>> s) & 255).join(".");
        if (ip !== ni.address) hosts.push(ip);
      }
    }
  }
  return Promise.all(hosts.map(async (ip) => ((await portOpen(ip, port, ms)) ? ip : null))).then((r) => r.filter((x): x is string => !!x));
}

function portOpen(host: string, port: number, ms: number): Promise<boolean> {
  return new Promise((res) => {
    const s = net.connect({ host, port });
    const end = (ok: boolean) => { s.destroy(); res(ok); };
    s.setTimeout(ms, () => end(false));
    s.on("connect", () => end(true));
    s.on("error", () => end(false));
  });
}

export async function discoverHere(timeoutMs = 2200, unicastTo?: string): Promise<Found[]> {
  const answers = await ssdp(timeoutMs, unicastTo);
  // Several answers per device (one per service), so read each description once.
  const byLoc = new Map<string, { st: string; server: string; usn: string; ip: string }>();
  for (const a of answers.values()) {
    const p = byLoc.get(a.location);
    if (!p || /webos-second-screen/i.test(a.st)) byLoc.set(a.location, a);
  }
  // Group every answer by address: one address is one TV.
  const byIp = new Map<string, { ids: Set<string>; names: string[]; models: string[]; best: { brand: TvBrand; supported: boolean } | null }>();
  await Promise.all([...byLoc.entries()].map(async ([loc, a]) => {
    let xml = "";
    if (/^https?:\/\//i.test(loc)) xml = await fetchText(loc, 1800);
    const g = byIp.get(a.ip) || { ids: new Set<string>(), names: [], models: [], best: null };
    byIp.set(a.ip, g);
    const udn = (tag(xml, "UDN") || a.usn.split("::")[0] || "").replace(/^uuid:/i, "");
    if (udn) g.ids.add(udn);
    const name = tag(xml, "friendlyName");
    if (name) g.names.push(name);
    const model = tag(xml, "modelName");
    if (model) g.models.push(model);
    const c = classify(a.st, a.server, xml);
    // Prefer the identity Relay can send to.
    if (c && (!g.best || (c.supported && !g.best.supported))) g.best = c;
  }));
  const out: Found[] = [];
  for (const [ip, g] of byIp) {
    if (!g.best) continue;
    const ids = [...g.ids].sort();
    const name = (g.names[0] || "TV").replace(/^\[LG\]\s*/i, "LG ").trim();
    // The most specific model name is the one with a model number in it.
    const model = g.models.find((m) => /\d/.test(m)) || g.models[0] || undefined;
    out.push({ id: ids[0] || `ip:${ip}`, ids: ids.length ? ids : [`ip:${ip}`], name, ip, brand: g.best.brand, model, supported: g.best.supported });
  }
  return out;
}

// ---------- network helpers ----------

function macFor(ip: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile("/usr/sbin/arp", ["-n", ip], { timeout: 2000 }, (err, stdout) => {
      if (err) return resolve(undefined);
      const m = String(stdout).match(/ at ([0-9a-f]{1,2}(?::[0-9a-f]{1,2}){5})/i);
      // macOS drops leading zeros ("a8:3:..."), so pad each part.
      resolve(m ? m[1].split(":").map((p) => p.padStart(2, "0")).join(":").toLowerCase() : undefined);
    });
  });
}

const ipNum = (ip: string) => ip.split(".").reduce((n, p) => (n << 8) + (Number(p) & 255), 0) >>> 0;

// The Mac's address on the same subnet as the TV, so a localhost page can be reached from the TV.
function localAddressFor(tvIp: string): { address: string; broadcast: string } | null {
  let fallback: { address: string; broadcast: string } | null = null;
  for (const list of Object.values(os.networkInterfaces())) {
    for (const ni of list || []) {
      if (ni.family !== "IPv4" || ni.internal) continue;
      const mask = ipNum(ni.netmask);
      const bc = ((ipNum(ni.address) & mask) | (~mask >>> 0)) >>> 0;
      const entry = { address: ni.address, broadcast: [24, 16, 8, 0].map((s) => (bc >>> s) & 255).join(".") };
      if (((ipNum(ni.address) & mask) >>> 0) === ((ipNum(tvIp) & mask) >>> 0)) return entry;
      fallback ||= entry;
    }
  }
  return fallback;
}

function wake(mac: string, tvIp: string): Promise<void> {
  return new Promise((resolve) => {
    const hex = mac.replace(/[^0-9a-f]/gi, "");
    if (hex.length !== 12) return resolve();
    const packet = Buffer.concat([Buffer.alloc(6, 0xff), ...Array(16).fill(Buffer.from(hex, "hex"))]);
    const sock = dgram.createSocket("udp4");
    sock.on("error", () => { try { sock.close(); } catch { /* closed */ } resolve(); });
    sock.bind(0, () => {
      sock.setBroadcast(true);
      const targets = new Set(["255.255.255.255", localAddressFor(tvIp)?.broadcast || "255.255.255.255"]);
      let left = targets.size * 2 * 3;
      const sent = () => { if (--left === 0) { try { sock.close(); } catch { /* closed */ } resolve(); } };
      // Send a few times; a sleeping network chip can miss the first one.
      for (let round = 0; round < 3; round++) {
        setTimeout(() => {
          for (const t of targets) for (const port of [9, 7]) sock.send(packet, port, t, sent);
        }, round * 250);
      }
    });
  });
}

// ---------- SSAP session ----------

class Unreachable extends Error {}
class PairRejected extends Error {}

type Session = { request: (uri: string, payload: any) => Promise<any>; close: () => void };

function session(ip: string, key: string | undefined, onKey: (k: string) => void, status: TvStatus, openTimeoutMs = 5000): Promise<Session> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`wss://${ip}:3001`, { rejectUnauthorized: false, handshakeTimeout: openTimeoutMs });
    const pending = new Map<string, { res: (v: any) => void; rej: (e: Error) => void; timer: NodeJS.Timeout }>();
    let seq = 0;
    let settled = false;
    let opened = false;
    let timer: NodeJS.Timeout | null = null;
    const arm = (ms: number, msg: string) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        fail(opened ? new Error(msg) : new Unreachable(msg));
        try { ws.terminate(); } catch { /* closed */ }
      }, ms);
    };
    const fail = (e: Error) => {
      if (timer) clearTimeout(timer);
      if (!settled) { settled = true; reject(e); }
      for (const p of pending.values()) { clearTimeout(p.timer); p.rej(e); }
      pending.clear();
    };
    arm(openTimeoutMs + 1000, `Cannot reach the TV at ${ip}`);
    ws.on("error", () => fail(opened ? new Error("Lost the connection to the TV") : new Unreachable(`Cannot reach the TV at ${ip}`)));
    ws.on("close", () => fail(new Error("The TV closed the connection")));
    ws.on("open", () => {
      opened = true;
      // A known key normally registers at once; without one the TV shows a prompt, so wait for a person.
      arm(key ? 8000 : 60000, "No answer on the TV. Press OK on the pairing prompt and try again.");
      ws.send(JSON.stringify({
        type: "register",
        id: "register_0",
        payload: { forcePairing: false, pairingType: "PROMPT", "client-key": key, manifest: { manifestVersion: 1, permissions: PERMISSIONS } },
      }));
    });
    ws.on("message", (data) => {
      let m: any;
      try { m = JSON.parse(String(data)); } catch { return; }
      if (m.id === "register_0") {
        if (m.type === "response" && m.payload?.pairingType === "PROMPT") {
          // The TV is showing its prompt. This also happens when a saved key was revoked, so give the person time.
          status("Press OK on the TV to allow Relay");
          arm(60000, "The pairing prompt on the TV was not accepted in time");
          return;
        }
        if (m.type === "error") {
          fail(/denied|reject|cancel/i.test(String(m.error)) ? new PairRejected("The TV declined the pairing") : new PairRejected(m.error || "The TV refused to pair"));
          try { ws.close(); } catch { /* closed */ }
          return;
        }
        if (m.type === "registered") {
          if (timer) clearTimeout(timer);
          const k = m.payload && m.payload["client-key"];
          if (k) onKey(k);
          settled = true;
          resolve({
            request: (uri, payload) => new Promise((res, rej) => {
              const id = `req_${++seq}`;
              const t = setTimeout(() => { if (pending.delete(id)) rej(new Error("The TV did not answer")); }, 8000);
              pending.set(id, { res, rej, timer: t });
              ws.send(JSON.stringify({ type: "request", id, uri, payload }));
            }),
            close: () => { try { ws.close(); } catch { /* closed */ } },
          });
        }
        return;
      }
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.type === "error") p.rej(new Error(m.error || "The TV rejected the request"));
      else p.res(m.payload);
    });
  });
}

// ---------- public API ----------

const isLocalHost = (h: string) => /^(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1?\]|::1)$/i.test(h) || h.endsWith(".localhost");

export type Prepared = { target: string; app: string; appLabel: string; note?: string } | { error: string };

// Turn the page URL into what the TV should open. `seconds` is where a video is up to, so it continues there.
export function prepare(raw: string, tvIp: string, seconds?: number | null): Prepared {
  let u: URL;
  try { u = new URL(raw); } catch { return { error: "This page has no address the TV can open" }; }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    if (u.protocol === "relay:") return { error: "Relay pages only exist inside Relay, so the TV cannot open them" };
    if (u.protocol === "file:") return { error: "Local files cannot be opened on the TV. Serve them over http first" };
    return { error: "Only web pages can be sent to the TV" };
  }
  const vid = youtubeId(raw);
  if (vid) {
    const q = new URLSearchParams({ v: vid });
    const list = u.searchParams.get("list");
    if (list) q.set("list", list);
    const t = seconds && seconds > 3 ? Math.floor(seconds) : timeParam(u.searchParams.get("t"));
    if (t) q.set("t", `${t}s`);
    return { target: `https://www.youtube.com/watch?${q}`, app: "youtube.leanback.v4", appLabel: "YouTube" };
  }
  let note: string | undefined;
  if (isLocalHost(u.hostname)) {
    const local = localAddressFor(tvIp);
    if (!local) return { error: "This page runs on this Mac, and the Mac has no network address the TV can reach" };
    u.hostname = local.address;
    note = `Opened as ${u.host}. The dev server must listen on the network (for Vite: --host)`;
  }
  return { target: u.toString(), app: "com.webos.app.browser", appLabel: "the TV browser", note };
}

function timeParam(t: string | null): number | null {
  if (!t) return null;
  if (/^\d+$/.test(t)) return Number(t);
  const m = t.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
  return m ? (Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0)) || null : null;
}

export function youtubeId(raw: string): string | null {
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  const host = u.hostname.replace(/^www\.|^m\.|^music\./, "");
  if (host === "youtu.be") return u.pathname.slice(1).split("/")[0] || null;
  if (host !== "youtube.com") return null;
  const v = u.searchParams.get("v");
  if (v) return v;
  const m = u.pathname.match(/^\/(?:shorts|embed|live)\/([\w-]{6,})/);
  return m ? m[1] : null;
}

// Saved TVs merged with what is on the network right now. Saved ones first, most recently used on top.
// The last scan, so sending to a TV that was just listed does not scan again.
let lastScan: { at: number; found: Found[] } | null = null;
const recentScan = () => (lastScan && Date.now() - lastScan.at < 60000 ? lastScan.found : null);

export async function listTvs(stateDir: string, scan: boolean): Promise<TvListItem[]> {
  const cfg = await loadConfig(stateDir);
  const found = scan ? await discover() : [];
  if (scan) lastScan = { at: Date.now(), found };
  const changed = adopt(cfg, found);
  if (changed) await saveConfig(stateDir, cfg);
  const items: TvListItem[] = cfg.tvs
    .sort((a, b) => (b.lastUsed || 0) - (a.lastUsed || 0))
    .map(({ key, ...t }) => ({ ...t, paired: !!key, supported: t.brand === "lg", online: found.some((f) => sameTv(f, t)), saved: true }));
  for (const f of found) {
    if (cfg.tvs.some((t) => sameTv(f, t))) continue;
    items.push({ id: f.id, name: f.name, ip: f.ip, brand: f.brand, model: f.model, paired: false, supported: f.supported, online: true, saved: false });
  }
  return items;
}

// A TV from a scan is a saved one if any of its ids match, or, when it was found only by address, if the address does.
const sameTv = (f: Found, t: Tv) => f.ids.includes(t.id) || (f.id.startsWith("ip:") && f.ip === t.ip);

// Fold a scan into the saved list: new addresses for known TVs, real ids for TVs saved by address.
function adopt(cfg: TvConfig, found: Found[]): boolean {
  let changed = false;
  for (const f of found) {
    // Found only by address, with no description: nothing new to learn about it.
    if (f.id.startsWith("ip:")) continue;
    const byId = cfg.tvs.find((t) => f.ids.includes(t.id));
    // A saved TV known only by address takes the real id once one answers there.
    const byIp = !byId ? cfg.tvs.find((t) => t.id.startsWith("ip:") && t.ip === f.ip) : undefined;
    const t = byId || byIp;
    if (!t) continue;
    if (t.ip !== f.ip) { t.ip = f.ip; changed = true; }
    if (byIp) { t.id = f.id; changed = true; }
    if (f.name && t.name !== f.name) { t.name = f.name; changed = true; }
    if (f.model && t.model !== f.model) { t.model = f.model; changed = true; }
  }
  return changed;
}

export async function forgetTv(stateDir: string, id: string) {
  const cfg = await loadConfig(stateDir);
  cfg.tvs = cfg.tvs.filter((t) => t.id !== id);
  await saveConfig(stateDir, cfg);
}

// Add a TV by address, for networks that block multicast. Asks it directly for its description.
export async function addTvByIp(stateDir: string, ip: string): Promise<TvListItem | { error: string }> {
  ip = ip.trim();
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return { error: "Enter an address like 192.168.1.20" };
  const cfg = await loadConfig(stateDir);
  const [f] = (await discover(1500, ip)).filter((x) => x.ip === ip);
  if (!f && !(await portOpen(ip, 3001, 1500))) return { error: `No LG TV answered at ${ip}. Is it on and on this network?` };
  if (f && !f.supported) return { error: `${f.name} is not an LG webOS TV. Only those are supported for now` };
  let tv = cfg.tvs.find((t) => t.ip === ip || (f && f.ids.includes(t.id)));
  if (tv) {
    if (f) adopt(cfg, [f]);
  } else {
    tv = f ? { id: f.id, name: f.name, ip, brand: f.brand, model: f.model } : { id: `ip:${ip}`, name: `TV at ${ip}`, ip, brand: "lg" };
    cfg.tvs.push(tv);
  }
  await saveConfig(stateDir, cfg);
  const { key, ...rest } = tv;
  return { ...rest, paired: !!key, supported: tv.brand === "lg", online: !!f, saved: true };
}

// Send a page to a TV: find it (even if its address changed), wake it if it is off, pair if needed, launch.
// `page.seconds` is asked late so a video's position is read as close to the switch as possible.
export async function sendToTv(
  stateDir: string,
  tvId: string | null,
  page: { url: string; seconds: () => Promise<number | null> },
  status: TvStatus,
): Promise<TvResult> {
  const cfg = await loadConfig(stateDir);
  let tv = tvId ? cfg.tvs.find((t) => t.id === tvId) : [...cfg.tvs].filter((t) => t.brand === "lg").sort((a, b) => (b.lastUsed || 0) - (a.lastUsed || 0))[0];
  let found: Found[] | null = null;
  if (!tv) {
    found = recentScan();
    if (!found || (tvId && !found.some((x) => x.ids.includes(tvId)))) {
      status("Looking for TVs");
      found = await discover();
    }
    adopt(cfg, found);
    const f = tvId ? found.find((x) => x.ids.includes(tvId)) : undefined;
    const lgs = found.filter((x) => x.supported);
    const pick = f || (!tvId && lgs.length === 1 ? lgs[0] : undefined);
    if (!pick) return { ok: false, needsPick: true, error: lgs.length ? "Pick a TV" : found.length ? "Only LG webOS TVs can be sent to for now" : "No TV found on this network" };
    if (!pick.supported) return { ok: false, error: `${pick.name} is not an LG webOS TV. Only those are supported for now` };
    tv = cfg.tvs.find((t) => sameTv(pick, t));
    if (!tv) {
      tv = { id: pick.id, name: pick.name, ip: pick.ip, brand: pick.brand, model: pick.model };
      cfg.tvs.push(tv);
    }
  }
  if (tv.brand !== "lg") return { ok: false, error: `${tv.name} is not an LG webOS TV. Only those are supported for now` };
  // Pages the TV can never open fail here, before waking or pairing anything.
  const early = prepare(page.url, tv.ip);
  if ("error" in early) return { ok: false, error: early.error };
  const target = tv;
  const persist = () => saveConfig(stateDir, cfg).catch(() => {});
  const onKey = (k: string) => { if (k !== target.key) { target.key = k; persist(); } };

  const connect = async (): Promise<Session> => {
    status(`Connecting to ${target.name}`);
    try {
      return await session(target.ip, target.key, onKey, status, 3000);
    } catch (e) {
      if (!(e instanceof Unreachable)) throw e;
    }
    // Not answering at the saved address: it may have a new one, or be off.
    status("Looking for the TV on the network");
    found = await discover();
    if (adopt(cfg, found)) persist();
    const here = found.find((f) => sameTv(f, target));
    if (here) return session(target.ip, target.key, onKey, status);
    if (!target.mac) throw new Unreachable(`${target.name} is not answering. Is it on and on this network?`);
    status(`Turning on ${target.name}`);
    const until = Date.now() + 25000;
    while (Date.now() < until) {
      await wake(target.mac, target.ip);
      try {
        return await session(target.ip, target.key, onKey, status, 2500);
      } catch (e) {
        if (!(e instanceof Unreachable)) throw e;
      }
    }
    throw new Unreachable(`${target.name} did not wake up. On the TV, turn on "Turn on via Wi-Fi" (or Mobile TV On) in the connection settings`);
  };

  let s: Session;
  try {
    try {
      s = await connect();
    } catch (e) {
      // A saved key the TV no longer accepts: forget it and ask to pair again once.
      if (!(e instanceof PairRejected) || !target.key || /declined/.test((e as Error).message)) throw e;
      target.key = undefined;
      persist();
      s = await connect();
    }
  } catch (e: any) {
    return { ok: false, error: e?.message || String(e) };
  }
  try {
    const prep = prepare(page.url, target.ip, await page.seconds().catch(() => null));
    if ("error" in prep) return { ok: false, error: prep.error };
    status(`Opening on ${target.name}`);
    await s.request("ssap://system.launcher/launch", { id: prep.app, contentTarget: prep.target, params: { contentTarget: prep.target } });
    target.lastUsed = Date.now();
    // The TV is awake and answering, so the ARP table has its hardware address for waking it next time.
    const mac = await macFor(target.ip);
    if (mac && mac !== target.mac) target.mac = mac;
    await persist();
    return { ok: true, app: prep.appLabel, target: prep.target, tv: target.name, note: prep.note };
  } catch (e: any) {
    return { ok: false, error: e?.message || String(e) };
  } finally {
    s.close();
  }
}
