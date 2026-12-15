// Injected into a page to highlight elements under the cursor and report a click back.
// Communication is a console.log with a marker, which works regardless of the page's CSP.
export const inspectScript = (on: boolean) => `(() => {
  const ON = ${on ? "true" : "false"};
  if (window.__relayInspect) { window.__relayInspect.set(ON); return; }
  const ov = document.createElement("div");
  ov.style.cssText = "position:fixed;z-index:2147483647;pointer-events:none;border:1.5px solid #0A84FF;background:rgba(10,132,255,.08);border-radius:2px;display:none;box-sizing:border-box;transition:all .05s";
  const lb = document.createElement("div");
  lb.style.cssText = "position:absolute;left:-1.5px;top:-24px;background:#0A84FF;color:#fff;font:11px/1 -apple-system,Helvetica,Arial,sans-serif;padding:5px 7px;border-radius:4px;white-space:nowrap;max-width:60vw;overflow:hidden;text-overflow:ellipsis";
  ov.appendChild(lb);
  let active = false, cur = null;
  const short = (el) => {
    let s = el.tagName.toLowerCase();
    if (el.id) s += "#" + el.id;
    const cls = [...el.classList].filter((c) => c.length < 40).slice(0, 3);
    if (cls.length) s += "." + cls.join(".");
    return s;
  };
  const path = (el) => {
    const parts = [];
    let e = el;
    while (e && e.nodeType === 1 && parts.length < 5 && e !== document.body) {
      let s = e.tagName.toLowerCase();
      if (e.id) { parts.unshift(s + "#" + e.id); break; }
      const cls = [...e.classList].filter((c) => c.length < 40).slice(0, 2);
      if (cls.length) s += "." + cls.join(".");
      const sib = e.parentElement ? [...e.parentElement.children].filter((x) => x.tagName === e.tagName) : [];
      if (sib.length > 1) s += ":nth-of-type(" + (sib.indexOf(e) + 1) + ")";
      parts.unshift(s);
      e = e.parentElement;
    }
    return parts.join(" > ");
  };
  const react = (el) => {
    const key = Object.keys(el).find((k) => k.startsWith("__reactFiber$"));
    if (!key) return null;
    let f = el[key];
    const components = [];
    let source = null;
    while (f && components.length < 5) {
      const t = f.type;
      if (t && (typeof t === "function" || typeof t === "object")) {
        const n = t.displayName || t.name || (t.render && (t.render.displayName || t.render.name)) || (t.type && t.type.name);
        if (n && !/^[a-z]/.test(n)) components.push(n);
      }
      if (!source && f._debugSource) source = f._debugSource.fileName + ":" + f._debugSource.lineNumber;
      f = f.return;
    }
    return { components, source };
  };
  const place = (el) => {
    const r = el.getBoundingClientRect();
    ov.style.display = "block";
    ov.style.left = r.left + "px"; ov.style.top = r.top + "px";
    ov.style.width = r.width + "px"; ov.style.height = r.height + "px";
    lb.style.top = r.top < 28 ? "auto" : "-24px";
    lb.style.bottom = r.top < 28 ? "-24px" : "auto";
    lb.textContent = short(el) + "  " + Math.round(r.width) + " × " + Math.round(r.height);
  };
  const onMove = (e) => {
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (!el || el === ov || ov.contains(el)) return;
    cur = el; place(el);
  };
  const onClick = (e) => {
    e.preventDefault(); e.stopPropagation();
    const el = cur || document.elementFromPoint(e.clientX, e.clientY);
    if (!el) return;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const info = {
      selector: path(el), short: short(el), tag: el.tagName.toLowerCase(),
      text: (el.innerText || el.textContent || "").trim().slice(0, 400),
      html: el.outerHTML.slice(0, 3000),
      rect: { x: r.left, y: r.top, width: r.width, height: r.height },
      styles: { display: cs.display, position: cs.position, font: cs.font, color: cs.color, background: cs.backgroundColor, padding: cs.padding, margin: cs.margin, borderRadius: cs.borderRadius },
      attrs: [...el.attributes].filter((a) => a.name !== "style" && a.name !== "class").slice(0, 12).map((a) => a.name + "=" + JSON.stringify(a.value.slice(0, 120))),
      react: react(el),
      url: location.href, title: document.title,
    };
    set(false);
    console.log("__RELAY_PICK__" + JSON.stringify(info));
  };
  const onKey = (e) => { if (e.key === "Escape") { set(false); console.log("__RELAY_PICK__CANCEL"); } };
  const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
  function set(on) {
    if (on === active) return;
    active = on;
    if (on) {
      document.documentElement.appendChild(ov);
      document.addEventListener("mousemove", onMove, true);
      document.addEventListener("click", onClick, true);
      document.addEventListener("mousedown", stop, true);
      document.addEventListener("mouseup", stop, true);
      document.addEventListener("keydown", onKey, true);
      document.documentElement.style.cursor = "crosshair";
    } else {
      ov.remove(); ov.style.display = "none"; cur = null;
      document.removeEventListener("mousemove", onMove, true);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("mousedown", stop, true);
      document.removeEventListener("mouseup", stop, true);
      document.removeEventListener("keydown", onKey, true);
      document.documentElement.style.cursor = "";
    }
  }
  window.__relayInspect = { set };
  set(ON);
})();`;
