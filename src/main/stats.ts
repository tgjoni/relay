import { execFile } from "node:child_process";
import * as os from "node:os";

function sh(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve) => execFile(cmd, args, { maxBuffer: 8 * 1024 * 1024 }, (_e, out) => resolve(out || "")));
}

type CpuTimes = { idle: number; total: number }[];
let prevCpu: CpuTimes | null = null;
let prevNet: { t: number; rx: number; tx: number } | null = null;
let staticInfo: { gpuName: string; vram: string } | null = null;

function cpuTimes(): CpuTimes {
  return os.cpus().map((c) => {
    const t = c.times;
    const total = t.user + t.nice + t.sys + t.idle + t.irq;
    return { idle: t.idle, total };
  });
}

async function staticGpu() {
  if (staticInfo) return staticInfo;
  const out = await sh("system_profiler", ["SPDisplaysDataType"]);
  const name = /Chipset Model:\s*(.+)/.exec(out)?.[1]?.trim() || "GPU";
  const vram = /VRAM[^:]*:\s*(.+)/.exec(out)?.[1]?.trim() || "";
  staticInfo = { gpuName: name, vram };
  return staticInfo;
}

export async function sample() {
  const now = Date.now();
  const [vm, ioreg, netstat, df, batt, therm, ps, gpu] = await Promise.all([
    sh("vm_stat", []),
    sh("ioreg", ["-r", "-d", "1", "-c", "IOAccelerator"]),
    sh("netstat", ["-ibn"]),
    sh("df", ["-k", "/"]),
    sh("pmset", ["-g", "batt"]),
    sh("pmset", ["-g", "therm"]),
    sh("ps", ["-Aro", "pid,pcpu,pmem,comm", "-c"]),
    staticGpu(),
  ]);

  // CPU
  const cur = cpuTimes();
  const cores = cur.map((c, i) => {
    const p = prevCpu?.[i];
    if (!p) return 0;
    const dt = c.total - p.total;
    const di = c.idle - p.idle;
    return dt > 0 ? Math.max(0, Math.min(100, (1 - di / dt) * 100)) : 0;
  });
  prevCpu = cur;
  const cpuPct = cores.length ? cores.reduce((a, b) => a + b, 0) / cores.length : 0;

  // Memory (vm_stat pages)
  const pageSize = Number(/page size of (\d+)/.exec(vm)?.[1] || 4096);
  const pg = (k: string) => Number(new RegExp(`${k}:\\s+(\\d+)`).exec(vm)?.[1] || 0) * pageSize;
  const wired = pg("Pages wired down");
  const active = pg("Pages active");
  const inactive = pg("Pages inactive");
  const compressed = pg("Pages occupied by compressor");
  const free = pg("Pages free") + pg("Pages speculative");
  const total = os.totalmem();
  const used = wired + active + compressed;
  const swapIn = Number(/Swapins:\s+(\d+)/.exec(vm)?.[1] || 0);
  const swapOut = Number(/Swapouts:\s+(\d+)/.exec(vm)?.[1] || 0);

  // GPU
  const util = Number(/"Device Utilization %"=(\d+)/.exec(ioreg)?.[1] ?? /"GPU Activity\(%\)"=(\d+)/.exec(ioreg)?.[1] ?? NaN);
  const gpuUsed = Number(/"inUseSysMemoryBytes"=(\d+)/.exec(ioreg)?.[1] || 0) + Number(/"inUseVidMemoryBytes"=(\d+)/.exec(ioreg)?.[1] || 0);

  // Network: sum bytes over physical interfaces (Link rows only)
  let rx = 0;
  let tx = 0;
  const ifaces: { name: string; rx: number; tx: number }[] = [];
  for (const line of netstat.split("\n").slice(1)) {
    const c = line.trim().split(/\s+/);
    if (c.length < 10 || !c[2].startsWith("<Link")) continue;
    if (c[0].startsWith("lo")) continue;
    const r = Number(c[6]);
    const t = Number(c[9]);
    if (!Number.isFinite(r) || !Number.isFinite(t)) continue;
    rx += r;
    tx += t;
    if (r || t) ifaces.push({ name: c[0], rx: r, tx: t });
  }
  let rxRate = 0;
  let txRate = 0;
  if (prevNet) {
    const dt = (now - prevNet.t) / 1000;
    if (dt > 0) {
      rxRate = Math.max(0, (rx - prevNet.rx) / dt);
      txRate = Math.max(0, (tx - prevNet.tx) / dt);
    }
  }
  prevNet = { t: now, rx, tx };
  const addrs = Object.entries(os.networkInterfaces())
    .flatMap(([name, list]) => (list || []).filter((a) => a.family === "IPv4" && !a.internal).map((a) => ({ name, address: a.address })));

  // Disk
  const dfc = df.split("\n")[1]?.trim().split(/\s+/) || [];
  const diskTotal = Number(dfc[1] || 0) * 1024;
  const diskUsed = Number(dfc[2] || 0) * 1024;

  // Battery and thermal
  const battPct = Number(/(\d+)%/.exec(batt)?.[1] || NaN);
  const battState = /;\s*([^;]+);/.exec(batt)?.[1]?.trim() || "";
  const onAc = /AC Power/.test(batt);
  const cpuLimit = Number(/CPU_Scheduler_Limit\s*=\s*(\d+)/.exec(therm)?.[1] || 100);
  const speedLimit = Number(/CPU_Speed_Limit\s*=\s*(\d+)/.exec(therm)?.[1] || 100);

  // Processes
  const procs = ps
    .split("\n")
    .slice(1, 9)
    .map((l) => {
      const m = /^\s*(\d+)\s+([\d.]+)\s+([\d.]+)\s+(.+)$/.exec(l);
      return m ? { pid: Number(m[1]), cpu: Number(m[2]), mem: Number(m[3]), name: m[4].trim() } : null;
    })
    .filter(Boolean);

  return {
    t: now,
    host: { name: os.hostname(), cpu: os.cpus()[0]?.model || "", cores: cores.length, uptime: os.uptime(), arch: os.arch(), release: os.release() },
    cpu: { pct: cpuPct, cores, load: os.loadavg(), schedulerLimit: cpuLimit, speedLimit },
    mem: { total, used, wired, active, inactive, compressed, free, swapIn, swapOut },
    gpu: { name: gpu.gpuName, vram: gpu.vram, pct: Number.isFinite(util) ? util : null, used: gpuUsed },
    net: { rxRate, txRate, rxTotal: rx, txTotal: tx, ifaces, addrs },
    disk: { total: diskTotal, used: diskUsed },
    power: { battery: Number.isFinite(battPct) ? battPct : null, state: battState, onAc },
    procs,
  };
}

export const statsPage = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Stats</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600&family=Geist+Mono:wght@400;500&display=swap">
<style>
:root{--bg:#F7F7F7;--panel:#FFFFFF;--line:#E4E4E4;--ink:#111111;--dim:#737373;--accent:#0A84FF;--up:#F5A623;--ok:#1A7F37;--warn:#F5A623;--bad:#D0312D;
--sans:"Geist",-apple-system,"Helvetica Neue",Arial,sans-serif;--mono:"Geist Mono","SF Mono",Menlo,monospace}
*{box-sizing:border-box;margin:0;padding:0}
body{background:var(--bg);color:var(--ink);font-family:var(--sans);font-size:13px;padding:22px 24px 40px;-webkit-font-smoothing:antialiased}
h1{font-size:18px;font-weight:600;letter-spacing:-.01em}
.sub{font-family:var(--mono);font-size:11px;color:var(--dim);margin:4px 0 18px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:12px}
.tile{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:14px 16px;min-width:0}
.tile.wide{grid-column:1 / -1}
.k{font-family:var(--mono);font-size:10.5px;letter-spacing:.08em;text-transform:uppercase;color:var(--dim);display:flex;justify-content:space-between;gap:8px}
.k span:last-child{letter-spacing:0;text-transform:none;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.big{font-size:30px;font-weight:600;font-variant-numeric:tabular-nums;letter-spacing:-.02em;margin:6px 0 2px;line-height:1.1}
.big small{font-size:13px;font-weight:400;color:var(--dim);margin-left:4px}
.row{display:flex;gap:14px;align-items:baseline}
.meta{font-family:var(--mono);font-size:11px;color:var(--dim);font-variant-numeric:tabular-nums;margin-top:6px}
canvas{display:block;width:100%;height:56px;margin-top:8px}
.cores{display:grid;grid-template-columns:repeat(auto-fill,minmax(22px,1fr));gap:3px;height:36px;margin-top:10px;align-items:end}
.cores div{background:#F2F2F2;border-radius:2px 2px 0 0;position:relative;height:100%}
.cores div i{position:absolute;left:0;right:0;bottom:0;background:var(--accent);border-radius:2px 2px 0 0;display:block}
.bar{height:8px;background:#F2F2F2;border-radius:4px;overflow:hidden;display:flex;margin-top:10px;gap:2px}
.bar i{display:block;height:100%}
.legend{display:flex;flex-wrap:wrap;gap:4px 14px;font-family:var(--mono);font-size:10.5px;color:var(--dim);margin-top:8px}
.legend b{display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:6px;vertical-align:-1px}
table{width:100%;border-collapse:collapse;font-family:var(--mono);font-size:11.5px;font-variant-numeric:tabular-nums;margin-top:8px}
td,th{text-align:left;padding:4px 6px 4px 0;border-bottom:1px solid var(--line);white-space:nowrap}
th{color:var(--dim);font-weight:400;font-size:10.5px;letter-spacing:.06em;text-transform:uppercase}
td.n,th.n{text-align:right}
td.name{max-width:0;width:60%;overflow:hidden;text-overflow:ellipsis}
.tip{position:fixed;pointer-events:none;background:#111111;color:#fff;border:1px solid #111;border-radius:4px;padding:4px 8px;font-family:var(--mono);font-size:10.5px;color:var(--ink);display:none;z-index:5;white-space:nowrap}
.chip{font-family:var(--mono);font-size:10.5px;padding:1px 7px;border:1px solid var(--line);border-radius:3px;color:var(--dim)}
.chip.ok{color:var(--ok);border-color:var(--ok)}.chip.warn{color:var(--warn);border-color:var(--warn)}
</style></head><body>
<h1 id="host">This Mac</h1>
<div class="sub" id="sub">sampling</div>
<div class="grid">
  <div class="tile"><div class="k"><span>CPU</span><span id="cpuName"></span></div>
    <div class="big" id="cpuPct">0<small>%</small></div>
    <canvas id="cpuChart" data-series="cpu" data-unit="%"></canvas>
    <div class="cores" id="cores"></div>
    <div class="meta" id="cpuMeta"></div></div>
  <div class="tile"><div class="k"><span>Memory</span><span id="memTotal"></span></div>
    <div class="big" id="memUsed">0<small>GB used</small></div>
    <canvas id="memChart" data-series="mem" data-unit="GB"></canvas>
    <div class="bar" id="memBar"></div>
    <div class="legend"><span><b style="background:#0A84FF"></b>wired</span><span><b style="background:#5FAAFF"></b>active</span><span><b style="background:#A9CFFF"></b>compressed</span><span><b style="background:#E4E4E4"></b>inactive</span></div>
    <div class="meta" id="memMeta"></div></div>
  <div class="tile"><div class="k"><span>GPU</span><span id="gpuName"></span></div>
    <div class="big" id="gpuPct">0<small>%</small></div>
    <canvas id="gpuChart" data-series="gpu" data-unit="%"></canvas>
    <div class="meta" id="gpuMeta"></div></div>
  <div class="tile"><div class="k"><span>Network</span><span id="netIf"></span></div>
    <div class="row"><div class="big" id="netDown">0<small>down</small></div><div class="big" id="netUp">0<small>up</small></div></div>
    <canvas id="netChart" data-series="net" data-unit="/s"></canvas>
    <div class="legend"><span><b style="background:#0A84FF"></b>download</span><span><b style="background:#F5A623"></b>upload</span></div>
    <div class="meta" id="netMeta"></div></div>
  <div class="tile"><div class="k"><span>Disk</span><span>/</span></div>
    <div class="big" id="diskUsed">0<small>GB used</small></div>
    <div class="bar" id="diskBar"></div><div class="meta" id="diskMeta"></div></div>
  <div class="tile"><div class="k"><span>Power and thermal</span><span id="powerState"></span></div>
    <div class="big" id="batt">--<small>%</small></div>
    <div class="meta" id="thermMeta"></div></div>
  <div class="tile wide"><div class="k"><span>Top processes by CPU</span><span>refreshes every second</span></div>
    <table><thead><tr><th>Process</th><th class="n">PID</th><th class="n">CPU %</th><th class="n">MEM %</th></tr></thead><tbody id="procs"></tbody></table></div>
</div>
<div class="tip" id="tip"></div>
<script>
const N = 90;
const hist = { cpu: [], mem: [], gpu: [], net: [] };
const fmtB = (b) => b < 1024 ? b.toFixed(0) + " B" : b < 1048576 ? (b/1024).toFixed(1) + " KB" : b < 1073741824 ? (b/1048576).toFixed(1) + " MB" : (b/1073741824).toFixed(2) + " GB";
const gb = (b) => (b/1073741824).toFixed(1);
const dur = (s) => { const d = Math.floor(s/86400), h = Math.floor(s%86400/3600), m = Math.floor(s%3600/60); return (d? d+"d ":"") + h + "h " + m + "m"; };
const tip = document.getElementById("tip");
function draw(canvas, series, colors, max) {
  const dpr = devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (canvas.width !== w*dpr || canvas.height !== h*dpr) { canvas.width = w*dpr; canvas.height = h*dpr; }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr,0,0,dpr,0,0);
  ctx.clearRect(0,0,w,h);
  ctx.strokeStyle = "#E4E4E4"; ctx.lineWidth = 1;
  for (const f of [0.5, 1]) { const y = Math.round(h - 4 - (h-8)*f) + .5; ctx.beginPath(); ctx.moveTo(0,y); ctx.lineTo(w,y); ctx.stroke(); }
  const m = max || Math.max(1, ...series.flat());
  series.forEach((s, si) => {
    if (!s.length) return;
    const step = w / (N - 1);
    const x = (i) => w - (s.length - 1 - i) * step;
    const y = (v) => h - 4 - (h - 8) * Math.min(1, v / m);
    ctx.beginPath();
    s.forEach((v, i) => i ? ctx.lineTo(x(i), y(v)) : ctx.moveTo(x(i), y(v)));
    ctx.strokeStyle = colors[si]; ctx.lineWidth = 2; ctx.lineJoin = "round"; ctx.stroke();
    if (si === 0) { ctx.lineTo(x(s.length-1), h); ctx.lineTo(x(0), h); ctx.closePath(); ctx.fillStyle = colors[si] + "22"; ctx.fill(); }
    const lx = x(s.length-1), ly = y(s[s.length-1]);
    ctx.beginPath(); ctx.arc(lx, ly, 3, 0, Math.PI*2); ctx.fillStyle = colors[si]; ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = "#FFFFFF"; ctx.stroke();
  });
  canvas._series = series; canvas._max = m;
}
for (const c of document.querySelectorAll("canvas")) {
  c.addEventListener("mousemove", (e) => {
    const s = c._series; if (!s || !s[0].length) return;
    const r = c.getBoundingClientRect();
    const step = r.width / (N - 1);
    const i = Math.round((e.clientX - r.left - (r.width - (s[0].length-1)*step)) / step);
    if (i < 0 || i >= s[0].length) { tip.style.display = "none"; return; }
    const unit = c.dataset.unit;
    const vals = s.map((x) => x[i]);
    tip.textContent = (s.length > 1 ? "down " + fmtB(vals[0]) + "/s  up " + fmtB(vals[1]) + "/s" : unit === "GB" ? vals[0].toFixed(2) + " GB" : vals[0].toFixed(0) + unit) + "  ·  " + (s[0].length-1-i) + "s ago";
    tip.style.display = "block"; tip.style.left = (e.clientX + 12) + "px"; tip.style.top = (e.clientY - 28) + "px";
  });
  c.addEventListener("mouseleave", () => tip.style.display = "none");
}
function push(k, v) { hist[k].push(v); if (hist[k].length > N) hist[k].shift(); }
async function tick() {
  let d;
  try { d = await (await fetch("relay://stats/api")).json(); } catch (e) { document.getElementById("sub").textContent = "sampling failed: " + e; return; }
  document.getElementById("host").textContent = d.host.name;
  document.getElementById("sub").textContent = d.host.cpu + "  ·  " + d.host.cores + " cores  ·  macOS " + d.host.release + "  ·  up " + dur(d.host.uptime);
  push("cpu", d.cpu.pct); push("mem", d.mem.used/1073741824); push("gpu", d.gpu.pct ?? 0); push("net", [d.net.rxRate, d.net.txRate]);
  document.getElementById("cpuPct").innerHTML = d.cpu.pct.toFixed(0) + "<small>%</small>";
  document.getElementById("cpuName").textContent = d.host.cpu.replace(/\\(R\\)|\\(TM\\)|CPU/g, "").replace(/\\s+/g," ").trim();
  draw(document.getElementById("cpuChart"), [hist.cpu], ["#0A84FF"], 100);
  const cores = document.getElementById("cores");
  if (cores.children.length !== d.cpu.cores.length) cores.innerHTML = d.cpu.cores.map(() => "<div><i></i></div>").join("");
  d.cpu.cores.forEach((p, i) => { const el = cores.children[i].firstChild; el.style.height = Math.max(2, p) + "%"; el.style.background = p > 85 ? "#D0312D" : "#0A84FF"; cores.children[i].title = "core " + i + ": " + p.toFixed(0) + "%"; });
  document.getElementById("cpuMeta").textContent = "load " + d.cpu.load.map((x) => x.toFixed(2)).join(" / ") + (d.cpu.schedulerLimit < 100 ? "  ·  throttled to " + d.cpu.schedulerLimit + "%" : "");
  document.getElementById("memUsed").innerHTML = gb(d.mem.used) + "<small>GB used</small>";
  document.getElementById("memTotal").textContent = gb(d.mem.total) + " GB total";
  draw(document.getElementById("memChart"), [hist.mem], ["#0A84FF"], d.mem.total/1073741824);
  const segs = [["wired", d.mem.wired, "#0A84FF"], ["active", d.mem.active, "#4F6AC2"], ["compressed", d.mem.compressed, "#2E3F78"], ["inactive", d.mem.inactive, "#3A4250"]];
  document.getElementById("memBar").innerHTML = segs.map(([n, v, c]) => "<i title='" + n + " " + gb(v) + " GB' style='width:" + (v/d.mem.total*100) + "%;background:" + c + "'></i>").join("");
  document.getElementById("memMeta").textContent = "free " + gb(d.mem.free) + " GB  ·  compressed " + gb(d.mem.compressed) + " GB  ·  swap in/out " + d.mem.swapIn + " / " + d.mem.swapOut;
  document.getElementById("gpuName").textContent = d.gpu.name + (d.gpu.vram ? "  ·  " + d.gpu.vram : "");
  document.getElementById("gpuPct").innerHTML = (d.gpu.pct == null ? "--" : d.gpu.pct.toFixed(0)) + "<small>%</small>";
  draw(document.getElementById("gpuChart"), [hist.gpu], ["#0A84FF"], 100);
  document.getElementById("gpuMeta").textContent = d.gpu.pct == null ? "utilization not exposed by this GPU driver" : "GPU memory in use " + fmtB(d.gpu.used);
  document.getElementById("netDown").innerHTML = fmtB(d.net.rxRate) + "<small>/s down</small>";
  document.getElementById("netUp").innerHTML = fmtB(d.net.txRate) + "<small>/s up</small>";
  draw(document.getElementById("netChart"), [hist.net.map((x) => x[0]), hist.net.map((x) => x[1])], ["#0A84FF", "#F5A623"]);
  document.getElementById("netIf").textContent = d.net.addrs.map((a) => a.name + " " + a.address).join("  ·  ") || "offline";
  document.getElementById("netMeta").textContent = "since boot  ·  received " + fmtB(d.net.rxTotal) + "  ·  sent " + fmtB(d.net.txTotal);
  document.getElementById("diskUsed").innerHTML = gb(d.disk.used) + "<small>GB used</small>";
  document.getElementById("diskBar").innerHTML = "<i style='width:" + (d.disk.used/d.disk.total*100) + "%;background:" + (d.disk.used/d.disk.total > .9 ? "#D0312D" : "#0A84FF") + "'></i>";
  document.getElementById("diskMeta").textContent = gb(d.disk.total - d.disk.used) + " GB free of " + gb(d.disk.total) + " GB";
  document.getElementById("batt").innerHTML = (d.power.battery == null ? "--" : d.power.battery) + "<small>%</small>";
  document.getElementById("powerState").innerHTML = "<span class='chip " + (d.power.onAc ? "ok" : "warn") + "'>" + (d.power.onAc ? "on AC" : "on battery") + "</span>";
  document.getElementById("thermMeta").textContent = (d.power.state || "") + "  ·  CPU scheduler limit " + d.cpu.schedulerLimit + "%  ·  speed limit " + d.cpu.speedLimit + "%";
  document.getElementById("procs").innerHTML = d.procs.map((p) => "<tr><td class='name'>" + p.name.replace(/</g,"&lt;") + "</td><td class='n'>" + p.pid + "</td><td class='n'>" + p.cpu.toFixed(1) + "</td><td class='n'>" + p.mem.toFixed(1) + "</td></tr>").join("");
}
tick(); setInterval(tick, 1000);
</script></body></html>`;
