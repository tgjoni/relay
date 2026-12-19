// relay://time, the time page: a week of project time (you and the agent, per project) and a day drill in.
// Runs in a sandboxed tab without a preload; data comes from relay://time/api/* guarded by a per launch token.
// The script is plain JavaScript with no template literals, so it can sit in this String.raw template untouched.
export const timePage = (token: string) => String.raw`<!doctype html><html><head><meta charset="utf-8"><title>Time</title>
<style>
:root{--bg:#F7F7F7;--panel:#FFFFFF;--p2:#F0F0F0;--line:#E8E8E8;--line2:#D8D8D8;--ink:#111111;--mut:#737373;--faint:#A8A8A8;--acc:#0A84FF;--hover:rgba(0,0,0,.045);--grid:rgba(0,0,0,.06);--shadow:0 12px 32px rgba(0,0,0,.12);
--c0:#257de0;--c1:#f47230;--c2:#00b894;--c3:#f2a600;--c4:#ee7fac;--c5:#008a17;--c6:#6a4ce2;--c7:#ec4647;--cx:#A8A8A8;color-scheme:light}
@media (prefers-color-scheme: dark){:root{--bg:#141414;--panel:#1B1B1B;--p2:#262626;--line:#2A2A2A;--line2:#3A3A3A;--ink:#E6E6E6;--mut:#8A8A8A;--faint:#5A5A5A;--acc:#4C9EFF;--hover:rgba(255,255,255,.06);--grid:rgba(255,255,255,.06);--shadow:0 12px 32px rgba(0,0,0,.5);
--c0:#338ced;--c1:#e76624;--c2:#00a888;--c3:#d28e05;--c4:#e24d8b;--c5:#0aac23;--c6:#9887ef;--c7:#eb6263;--cx:#5A5A5A;color-scheme:dark}}
*{box-sizing:border-box;margin:0;padding:0}
html,body{background:var(--panel);color:var(--ink);font:13px/1.5 "Geist",-apple-system,"Helvetica Neue",sans-serif;-webkit-font-smoothing:antialiased;letter-spacing:-.005em}
button{font:inherit;color:inherit;background:none;border:0;cursor:pointer}
.mono{font-family:"Geist Mono","SF Mono",Menlo,monospace;font-variant-numeric:tabular-nums}
.page{max-width:1320px;margin:0 auto;padding:26px 32px 40px;display:flex;flex-direction:column;gap:20px}
.head{display:flex;align-items:center;gap:14px;flex-wrap:wrap}
.head h1{font-size:20px;font-weight:600;letter-spacing:-.02em}
.head .sub{color:var(--mut)}
.seg{display:flex;padding:2px;border-radius:8px;background:var(--p2);font-size:12px}
.seg button{padding:4px 12px;border-radius:6px;color:var(--mut)}
.seg button.on{background:var(--panel);color:var(--ink);box-shadow:0 1px 2px rgba(0,0,0,.15)}
.nav{display:flex;align-items:center;gap:6px;margin-left:auto;font-size:12.5px}
.nb{width:26px;height:26px;display:grid;place-items:center;border-radius:7px;border:1px solid var(--line);color:var(--mut)}
.nb:hover,.btn:hover{color:var(--ink);border-color:var(--line2)}
.nav .lbl{padding:0 8px;font-weight:500}
.btn{height:28px;display:inline-flex;align-items:center;gap:6px;padding:0 11px;border-radius:7px;border:1px solid var(--line);color:var(--mut);font-size:12px}
.btn.on{color:var(--ink);background:var(--hover)}
.kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}
.kpi{border:1px solid var(--line);border-radius:12px;padding:14px 16px 13px}
.kpi .k{font-size:11.5px;color:var(--mut);display:flex;align-items:center;gap:7px}
.kpi .v{font-size:26px;font-weight:600;letter-spacing:-.03em;margin-top:4px}
.kpi .s{font-size:11.5px;color:var(--mut);margin-top:2px}
.sw{width:14px;height:8px;border-radius:2px;flex:none;display:inline-block}
.sw.you{background:var(--ink)}
.sw.agent{background:repeating-linear-gradient(135deg,var(--mut) 0 2px,transparent 2px 4px);box-shadow:inset 0 0 0 1px var(--mut)}
.sw.solo{box-shadow:inset 0 0 0 1px var(--mut);background:repeating-linear-gradient(135deg,var(--faint) 0 1px,transparent 1px 5px)}
.dot{width:8px;height:8px;border-radius:50%;flex:none;display:inline-block}
.grid2{display:grid;grid-template-columns:1fr 300px;gap:16px;align-items:start}
.card{border:1px solid var(--line);border-radius:12px;min-width:0}
.ch{display:flex;align-items:center;gap:14px;padding:12px 16px;border-bottom:1px solid var(--line);font-size:12px;color:var(--mut);flex-wrap:wrap}
.ch b{color:var(--ink);font-weight:600;font-size:13px}
.ch .sp{flex:1}
.lg{display:inline-flex;align-items:center;gap:6px}
.tl{padding:30px 10px 8px}
.axis{position:relative;height:0}
.axis .t{position:absolute;top:-22px;width:30px;margin-left:-15px;text-align:center;font-size:10.5px;color:var(--mut)}
.row{display:flex;align-items:center;height:40px;border-radius:8px;cursor:pointer}
.row:hover{background:var(--hover)}
.row.today .dl{color:var(--ink);font-weight:600}
.dl{width:76px;padding-left:10px;font-size:12px;color:var(--mut);flex:none}
.dl .mono{font-size:11px;font-weight:400;color:var(--mut)}
.plot{position:relative;flex:1;height:100%}
.gl{position:absolute;top:0;bottom:0;border-left:1px solid var(--grid)}
.dt{width:70px;text-align:right;padding-right:10px;font-size:12px;flex:none}
.bar{position:absolute;height:10px;border-radius:3px}
.now{position:absolute;top:2px;bottom:2px;border-left:1.5px solid var(--acc)}
.foot{padding:4px 16px 14px 96px;font-size:11.5px;color:var(--mut)}
.pr{display:grid;grid-template-columns:1fr auto;gap:6px 10px;padding:12px 16px;border-top:1px solid var(--line)}
.pr:first-of-type{border-top:0}
.pr .n{display:flex;align-items:center;gap:8px;font-weight:500;min-width:0}
.pr .n span:last-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pr .m{font-size:11.5px;color:var(--mut)}
.spk{display:flex;align-items:flex-end;gap:2px;height:22px;justify-self:end}
.spk div{width:7px;border-radius:2px 2px 0 0}
.share{grid-column:1/3;height:4px;border-radius:2px;background:var(--p2);overflow:hidden}
.share div{height:100%;border-radius:2px}
.empty{padding:28px 16px;color:var(--mut);font-size:12.5px;text-align:center}
.lane{display:flex;align-items:center;height:58px;border-bottom:1px solid var(--line)}
.lane:last-child{border-bottom:0}
.lane .ln{width:150px;display:flex;align-items:center;gap:8px;font-weight:500;flex:none;min-width:0;padding-left:6px}
.lane .ln span:last-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lane .bar{height:14px;border-radius:4px}
.ses{display:grid;grid-template-columns:160px 150px 1fr 90px;align-items:center;gap:14px;padding:12px 18px;border-top:1px solid var(--line)}
.ses:first-of-type{border-top:0}
.big{display:flex;gap:36px;align-items:baseline;flex-wrap:wrap}
.big .v{font-size:30px;font-weight:600;letter-spacing:-.03em}
.big .facts{font-size:12.5px;color:var(--mut);display:flex;gap:22px;flex-wrap:wrap}
.big .facts b{color:var(--ink);font-weight:500}
.tip{position:fixed;pointer-events:none;background:var(--p2);border:1px solid var(--line2);border-radius:10px;box-shadow:var(--shadow);padding:10px 12px;font-size:12px;z-index:10;min-width:200px}
.tip .tg{display:grid;grid-template-columns:1fr auto;gap:2px 14px;margin-top:6px;color:var(--mut)}
.tip .tg span:nth-child(2n){color:var(--ink)}
.set{display:flex;flex-direction:column}
.set .it{display:flex;align-items:center;gap:16px;padding:12px 16px;border-top:1px solid var(--line)}
.set .it:first-child{border-top:0}
.set .it .tx{flex:1}
.set .it .tx div:last-child{font-size:11.5px;color:var(--mut)}
.set select{font:inherit;font-size:12px;padding:3px 8px;border:1px solid var(--line2);border-radius:6px;background:var(--panel);color:var(--ink)}
.tog{width:30px;height:18px;border-radius:9px;background:var(--line2);position:relative;flex:none}
.tog::after{content:"";position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:#F2F2F2;transition:left .12s}
.tog.on{background:var(--acc)}
.tog.on::after{left:14px}
.paused{padding:9px 14px;border-radius:9px;background:var(--hover);color:var(--mut);font-size:12.5px}
@media (max-width:980px){.grid2{grid-template-columns:1fr}.kpis{grid-template-columns:repeat(2,1fr)}}
</style></head><body><div class="page" id="app"></div><div class="tip" id="tip" hidden></div>
<script>
(function () {
  var TOKEN = "${token}";
  var DAY = 86400000;
  var view = (location.hash.match(/view=(\w+)/) || [])[1] || "week";
  var anchor = Number((location.hash.match(/at=(\d+)/) || [])[1]) || Date.now();
  var showSettings = false;
  var data = null;

  function api(p, body) {
    return fetch("relay://time/api/" + p + (p.indexOf("?") < 0 ? "?" : "&") + "t=" + TOKEN, body ? { method: "POST", body: JSON.stringify(body) } : {}).then(function (r) { return r.json(); });
  }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function startOfDay(t) { var d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); }
  function addDays(t, n) { var d = new Date(t); d.setDate(d.getDate() + n); return d.getTime(); }
  function startOfWeek(t) { var d = new Date(startOfDay(t)); var wd = (d.getDay() + 6) % 7; return addDays(d.getTime(), -wd); }
  function fmt(ms) { var m = Math.round(ms / 60000); if (m < 60) return m + "m"; var h = Math.floor(m / 60); var r = m % 60; return h + "h " + (r < 10 ? "0" : "") + r + "m"; }
  function clock(t) { var d = new Date(t); return (d.getHours() < 10 ? "0" : "") + d.getHours() + ":" + (d.getMinutes() < 10 ? "0" : "") + d.getMinutes(); }
  var MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  var WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  var WDL = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  function union(list) {
    var iv = list.map(function (g) { return [g.s, g.e]; }).sort(function (a, b) { return a[0] - b[0]; });
    var tot = 0, cs = -1, ce = -1;
    iv.forEach(function (x) { if (x[0] > ce) { if (ce > cs) tot += ce - cs; cs = x[0]; ce = x[1]; } else ce = Math.max(ce, x[1]); });
    if (ce > cs) tot += ce - cs;
    return tot;
  }
  function color(p) { var pr = data.projects[p]; return pr && pr.color < 8 ? "var(--c" + pr.color + ")" : "var(--cx)"; }
  function pname(p) { var pr = data.projects[p]; return pr ? pr.name : "Removed project"; }
  function barStyle(p, k) {
    var c = color(p);
    if (k === "you") return "background:" + c;
    if (k === "agent") return "background:repeating-linear-gradient(135deg," + c + " 0 2px,color-mix(in srgb," + c + " 30%,transparent) 2px 4px)";
    return "background:repeating-linear-gradient(135deg,color-mix(in srgb," + c + " 55%,transparent) 0 1px,transparent 1px 5px);box-shadow:inset 0 0 0 1px color-mix(in srgb," + c + " 60%,transparent)";
  }
  function setHash() { history.replaceState(null, "", "#view=" + view + "&at=" + anchor); }

  function range() {
    if (view === "day") { var s = startOfDay(anchor); return [s, addDays(s, 1)]; }
    var w = startOfWeek(anchor); return [w, addDays(w, 7)];
  }
  function load() {
    var r = range();
    return api("range?from=" + r[0] + "&to=" + r[1]).then(function (d) { data = d; render(); });
  }

  // Hours shown: the span with any activity, padded, at least 10 hours, defaulting to 08 to 20.
  function hourSpan(segs, base) {
    var lo = 8, hi = 20;
    segs.forEach(function (g) {
      var d0 = startOfDay(g.s);
      lo = Math.min(lo, Math.floor((g.s - d0) / 3600000));
      hi = Math.max(hi, Math.ceil((g.e - d0) / 3600000));
    });
    hi = Math.min(24, hi); lo = Math.max(0, lo);
    if (hi - lo < 10) hi = Math.min(24, lo + 10);
    return [lo, hi];
  }

  function totals(segs) {
    var byP = {}, you = [], solo = 0;
    segs.forEach(function (g) {
      (byP[g.p] = byP[g.p] || { you: [], agent: [], all: [] });
      if (g.k === "you") { byP[g.p].you.push(g); you.push(g); } else byP[g.p].agent.push(g);
      if (g.k === "solo") solo += g.e - g.s;
      byP[g.p].all.push(g);
    });
    var proj = Object.keys(byP).map(function (p) { return { p: p, you: union(byP[p].you), agent: union(byP[p].agent), all: union(byP[p].all), segs: byP[p].all }; });
    proj.sort(function (a, b) { return b.all - a.all; });
    return {
      you: union(you),
      agent: proj.reduce(function (n, x) { return n + x.agent; }, 0),
      all: proj.reduce(function (n, x) { return n + x.all; }, 0),
      solo: solo,
      proj: proj,
    };
  }

  function header() {
    var r = range(), label;
    if (view === "day") {
      var d = new Date(r[0]);
      label = WDL[d.getDay()] + ", " + MON[d.getMonth()] + " " + d.getDate();
    } else {
      var a = new Date(r[0]), b = new Date(r[1] - 1);
      label = MON[a.getMonth()] + " " + a.getDate() + " to " + (a.getMonth() === b.getMonth() ? "" : MON[b.getMonth()] + " ") + b.getDate() + ", " + b.getFullYear();
    }
    var isNow = Date.now() >= r[0] && Date.now() < r[1];
    return '<div class="head"><h1>' + (view === "day" ? esc(label) : "Time") + '</h1>' + (view === "day" && isNow ? '<span class="sub">Today</span>' : "") +
      '<div class="seg"><button data-view="day" class="' + (view === "day" ? "on" : "") + '">Day</button><button data-view="week" class="' + (view === "week" ? "on" : "") + '">Week</button></div>' +
      '<div class="nav"><button class="nb" data-nav="-1" title="Previous">&#8249;</button>' + (view === "week" ? '<span class="lbl">' + esc(label) + "</span>" : "") +
      '<button class="nb" data-nav="1" title="Next">&#8250;</button>' + (isNow ? "" : '<button class="btn" data-nav="0">Today</button>') +
      '<button class="btn' + (showSettings ? " on" : "") + '" data-settings>Settings</button></div></div>' +
      (data.settings.paused ? '<div class="paused">Tracking is paused. Turn it back on in Settings.</div>' : "") +
      (showSettings ? settingsCard() : "");
  }

  function settingsCard() {
    var s = data.settings;
    var opt = [3, 5, 10, 15].map(function (m) { return '<option value="' + m + '"' + (m === s.idleMin ? " selected" : "") + ">" + m + " min</option>"; }).join("");
    return '<div class="card set">' +
      '<div class="it"><div class="tx"><div>Idle after</div><div>No keyboard, mouse or scroll in Relay for this long ends your time, trimmed back to a minute after your last action.</div></div><select data-idle>' + opt + "</select></div>" +
      '<div class="it"><div class="tx"><div>Count the agent on its own</div><div>Agent time while Relay is not in front or the screen is locked. Shown hatched and outlined.</div></div><button class="tog' + (s.countSolo ? " on" : "") + '" data-tog="countSolo"></button></div>' +
      '<div class="it"><div class="tx"><div>Pause tracking</div><div>Nothing is recorded until you turn it back on.</div></div><button class="tog' + (s.paused ? " on" : "") + '" data-tog="paused"></button></div>' +
      '<div class="it"><div class="tx"><div>Not tracked</div><div>The Home project. Everything is stored on this Mac in ~/.relay/time.</div></div></div></div>';
  }

  function kpis(t) {
    return '<div class="kpis">' +
      '<div class="kpi"><div class="k"><span class="sw you"></span>You, at the keys</div><div class="v mono">' + fmt(t.you) + '</div><div class="s">Real hours, never double counted</div></div>' +
      '<div class="kpi"><div class="k"><span class="sw agent"></span>Agent working</div><div class="v mono">' + fmt(t.agent) + '</div><div class="s">Across projects, can run in parallel</div></div>' +
      '<div class="kpi"><div class="k"><span class="dot" style="background:var(--c0)"></span>Project time</div><div class="v mono">' + fmt(t.all) + '</div><div class="s">You or the agent active, per project</div></div>' +
      '<div class="kpi"><div class="k"><span class="sw solo"></span>Agent on its own</div><div class="v mono">' + fmt(t.solo) + '</div><div class="s">' + (data.settings.countSolo ? "Ran while you were away, included" : "Not counted, see Settings") + "</div></div></div>";
  }

  function legend(t) {
    return t.proj.slice(0, 8).map(function (x) { return '<span class="lg"><span class="dot" style="background:' + color(x.p) + '"></span>' + esc(pname(x.p)) + "</span>"; }).join("") +
      '<span class="lg"><span class="sw you"></span>You</span><span class="lg"><span class="sw agent"></span>Agent</span>' + (data.settings.countSolo ? '<span class="lg"><span class="sw solo"></span>On its own</span>' : "");
  }

  function bar(g, base, lo, hi, top, h) {
    var span = (hi - lo) * 3600000, x0 = base + lo * 3600000;
    var l = Math.max(0, (g.s - x0) / span * 100), w = Math.max(0.15, (g.e - g.s) / span * 100);
    return '<div class="bar" data-tip="' + [g.p, g.k, g.s, g.e].join("|") + '" style="left:' + l + "%;width:calc(" + w + "% - 1px);top:" + top + "px;" + (h ? "height:" + h + "px;" : "") + barStyle(g.p, g.k) + '"></div>';
  }
  function grid(lo, hi, step) {
    var out = "";
    for (var h = lo; h <= hi; h += step) out += '<div class="gl" style="left:' + ((h - lo) / (hi - lo) * 100) + '%"></div>';
    return out;
  }
  function axis(lo, hi, step, pad, right) {
    var out = '<div class="axis" style="margin-left:' + pad + "px;margin-right:" + right + 'px">';
    for (var h = lo; h <= hi; h += step) out += '<div class="t mono" style="left:' + ((h - lo) / (hi - lo) * 100) + '%">' + (h % 24 < 10 ? "0" : "") + (h % 24) + "</div>";
    return out + "</div>";
  }
  function nowLine(base, lo, hi) {
    var n = Date.now();
    if (n < base || n >= base + DAY) return "";
    var x = (n - base - lo * 3600000) / ((hi - lo) * 3600000) * 100;
    return x >= 0 && x <= 100 ? '<div class="now" style="left:' + x + '%"></div>' : "";
  }

  function weekView() {
    var r = range(), t = totals(data.segs), span = hourSpan(data.segs), lo = span[0], hi = span[1];
    var step = hi - lo > 12 ? 3 : 2;
    var rows = "";
    var days = [];
    for (var i = 0; i < 7; i++) {
      var base = addDays(r[0], i), end = addDays(r[0], i + 1), d = new Date(base);
      var segs = data.segs.filter(function (g) { return g.s >= base && g.s < end; });
      days.push(segs);
      var byP = {};
      segs.forEach(function (g) { (byP[g.p] = byP[g.p] || []).push(g); });
      var tot = Object.keys(byP).reduce(function (n, p) { return n + union(byP[p]); }, 0);
      var isToday = Date.now() >= base && Date.now() < end;
      rows += '<div class="row' + (isToday ? " today" : "") + '" data-day="' + base + '"><div class="dl">' + WD[d.getDay()] + ' <span class="mono">' + d.getDate() + "</span></div>" +
        '<div class="plot">' + grid(lo, hi, step) + segs.map(function (g) { return bar(g, base, lo, hi, g.k === "you" ? 9 : 21); }).join("") + nowLine(base, lo, hi) + "</div>" +
        '<div class="dt mono"' + (segs.length ? "" : ' style="color:var(--faint)"') + ">" + (segs.length ? fmt(tot) : "-") + "</div></div>";
    }
    var plist = t.proj.map(function (x) {
      var perDay = days.map(function (segs) { return union(segs.filter(function (g) { return g.p === x.p; })); });
      var mx = Math.max.apply(null, perDay.concat([1]));
      return '<div class="pr"><div class="n"><span class="dot" style="background:' + color(x.p) + '"></span><span>' + esc(pname(x.p)) + '</span></div><div class="mono" style="font-weight:500">' + fmt(x.all) + "</div>" +
        '<div class="m">You ' + fmt(x.you) + " &middot; Agent " + fmt(x.agent) + '</div><div class="spk">' + perDay.map(function (v) { return '<div style="height:' + Math.max(2, v / mx * 22) + "px;background:" + (v ? color(x.p) : "var(--line)") + '"></div>'; }).join("") + "</div>" +
        '<div class="share"><div style="width:' + (t.all ? x.all / t.all * 100 : 0) + "%;background:" + color(x.p) + '"></div></div></div>';
    }).join("");
    return kpis(t) + '<div class="grid2"><div class="card"><div class="ch"><b>Timeline</b><span class="sp"></span>' + legend(t) + "</div>" +
      '<div class="tl">' + axis(lo, hi, step, 76, 70) + rows + "</div>" +
      '<div class="foot">Top lane is you, bottom lane is the agent. Gaps are idle: waiting on you, away, or in another app. Click a day for detail.</div></div>' +
      '<div class="card"><div class="ch"><b>Projects</b><span class="sp"></span><span>Mon to Sun</span></div>' + (plist || '<div class="empty">Nothing tracked this week yet.</div>') + "</div></div>";
  }

  // Sessions: per project, segments of any kind joined while the gaps between them stay under the idle threshold.
  function sessions(segs) {
    var gap = data.settings.idleMin * 60000, out = [];
    var byP = {};
    segs.forEach(function (g) { (byP[g.p] = byP[g.p] || []).push(g); });
    Object.keys(byP).forEach(function (p) {
      var list = byP[p].sort(function (a, b) { return a.s - b.s; }), cur = null;
      list.forEach(function (g) {
        if (cur && g.s - cur.e <= gap) { cur.segs.push(g); cur.e = Math.max(cur.e, g.e); }
        else { cur = { p: p, s: g.s, e: g.e, segs: [g] }; out.push(cur); }
      });
    });
    return out.sort(function (a, b) { return a.s - b.s; });
  }

  function dayView() {
    var r = range(), base = r[0], t = totals(data.segs), span = hourSpan(data.segs), lo = span[0], hi = span[1];
    var step = hi - lo > 14 ? 2 : 1;
    var ses = sessions(data.segs);
    var first = data.segs.length ? Math.min.apply(null, data.segs.map(function (g) { return g.s; })) : 0;
    var last = data.segs.length ? Math.max.apply(null, data.segs.map(function (g) { return g.e; })) : 0;
    var idle = data.segs.length ? Math.max(0, (Math.min(last, Date.now()) - first) - union(data.segs)) : 0;
    var lanes = t.proj.map(function (x) {
      return '<div class="lane"><div class="ln"><span class="dot" style="background:' + color(x.p) + '"></span><span>' + esc(pname(x.p)) + '</span></div><div class="plot">' + grid(lo, hi, step) +
        x.segs.map(function (g) { return bar(g, base, lo, hi, g.k === "you" ? 12 : 32, 14); }).join("") + nowLine(base, lo, hi) + "</div></div>";
    }).join("");
    var live = Date.now() - 60000;
    var srows = ses.map(function (s) {
      var you = union(s.segs.filter(function (g) { return g.k === "you"; })), ag = union(s.segs.filter(function (g) { return g.k !== "you"; }));
      return '<div class="ses"><div class="n" style="display:flex;align-items:center;gap:8px;font-weight:500;min-width:0"><span class="dot" style="background:' + color(s.p) + '"></span><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(pname(s.p)) + "</span></div>" +
        '<div class="mono" style="color:var(--mut);font-size:12px">' + clock(s.s) + " to " + (s.e >= live ? "now" : clock(s.e)) + "</div>" +
        '<div style="font-size:12px;color:var(--mut)">You ' + fmt(you) + " &middot; Agent " + fmt(ag) + '</div><div class="mono" style="text-align:right;font-weight:500">' + fmt(union(s.segs)) + "</div></div>";
    }).join("");
    return '<div class="big"><div><div class="v mono">' + fmt(t.all) + '</div><div style="font-size:12px;color:var(--mut)">project time</div></div><div class="facts">' +
      '<span><span class="sw you" style="margin-right:6px"></span>You <b class="mono">' + fmt(t.you) + "</b></span>" +
      '<span><span class="sw agent" style="margin-right:6px"></span>Agent <b class="mono">' + fmt(t.agent) + "</b></span>" +
      "<span>Idle, not counted <b class=\"mono\">" + fmt(idle) + "</b></span>" +
      (first ? "<span>First active <b class=\"mono\">" + clock(first) + "</b></span>" : "") + "</div></div>" +
      '<div class="card"><div class="ch"><b>Timeline</b><span class="sp"></span>' + legend(t) + "</div>" +
      (lanes ? '<div class="tl" style="padding:34px 18px 14px">' + axis(lo, hi, step, 150, 0) + lanes + "</div>" : '<div class="empty">Nothing tracked this day.</div>') + "</div>" +
      '<div class="card"><div class="ch"><b>Sessions</b><span>A session ends after ' + data.settings.idleMin + " minutes with nothing going on</span></div>" + (srows || '<div class="empty">No sessions.</div>') + "</div>";
  }

  function render() {
    var app = document.getElementById("app");
    app.innerHTML = header() + (view === "day" ? dayView() : weekView());
    document.title = view === "day" ? "Time, day" : "Time";
  }

  document.addEventListener("click", function (e) {
    var el = e.target.closest("[data-view],[data-nav],[data-settings],[data-tog],.row[data-day]");
    if (!el) return;
    if (el.dataset.view) { view = el.dataset.view; }
    else if (el.dataset.nav !== undefined) {
      var n = Number(el.dataset.nav);
      anchor = n === 0 ? Date.now() : addDays(anchor, n * (view === "day" ? 1 : 7));
    } else if (el.hasAttribute("data-settings")) { showSettings = !showSettings; render(); return; }
    else if (el.dataset.tog) {
      var body = {}; body[el.dataset.tog] = !data.settings[el.dataset.tog];
      api("settings", body).then(load);
      return;
    } else if (el.dataset.day) { view = "day"; anchor = Number(el.dataset.day); }
    setHash(); load();
  });
  document.addEventListener("change", function (e) {
    if (e.target.matches("[data-idle]")) api("settings", { idleMin: Number(e.target.value) }).then(load);
  });
  var tip = document.getElementById("tip");
  document.addEventListener("mousemove", function (e) {
    var b = e.target.closest && e.target.closest("[data-tip]");
    if (!b) { tip.hidden = true; return; }
    var f = b.dataset.tip.split("|"), s = Number(f[2]), en = Number(f[3]);
    var kind = f[1] === "you" ? "You" : f[1] === "agent" ? "Agent" : "Agent on its own";
    tip.innerHTML = '<div style="display:flex;align-items:center;gap:8px;font-weight:600"><span class="dot" style="background:' + color(f[0]) + '"></span>' + esc(pname(f[0])) + '</div><div class="tg"><span>' + kind + '</span><span class="mono">' + fmt(en - s) + '</span><span>From</span><span class="mono">' + clock(s) + " to " + clock(en) + "</span></div>";
    tip.hidden = false;
    var x = Math.min(e.clientX + 14, innerWidth - tip.offsetWidth - 8), y = e.clientY + 16;
    if (y + tip.offsetHeight > innerHeight - 8) y = e.clientY - tip.offsetHeight - 10;
    tip.style.left = x + "px"; tip.style.top = y + "px";
  });
  document.addEventListener("keydown", function (e) {
    if (e.target.matches && e.target.matches("select,input")) return;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") { anchor = addDays(anchor, (e.key === "ArrowLeft" ? -1 : 1) * (view === "day" ? 1 : 7)); setHash(); load(); }
  });
  load();
  setInterval(function () { if (!document.hidden) load(); }, 30000);
  document.addEventListener("visibilitychange", function () { if (!document.hidden) load(); });
})();
</script></body></html>`;
