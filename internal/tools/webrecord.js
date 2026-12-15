// Runs in every page of a recording, in a world of its own: the page can neither see it nor call it. It shows the
// bar with Capture and Finish, tells the server what is clicked, and when the page has come to rest after it: that is
// when the next screen is captured.
(() => {
  if (window.top !== window || window.__fmcBar) return;
  window.__fmcBar = true;
  const T = __FMC_TEXT__;
  const send = (m) => { try { __fmcSend(JSON.stringify(m)); } catch (e) {} };

  const host = document.createElement("div");
  host.id = "__fmc_pill";
  host.style.cssText = "all:initial;position:fixed;left:50%;bottom:20px;transform:translateX(-50%);z-index:2147483647";
  const root = host.attachShadow({ mode: "closed" }), css = new CSSStyleSheet();
  css.replaceSync(`
    .bar { display: flex; align-items: center; gap: 2px; padding: 5px; border-radius: 999px; background: rgba(24,24,27,.92); color: #fafafa; font: 500 13px/1 system-ui, -apple-system, sans-serif; box-shadow: 0 10px 30px rgba(0,0,0,.28), 0 0 0 1px rgba(255,255,255,.10) inset; backdrop-filter: blur(12px) saturate(1.4); -webkit-backdrop-filter: blur(12px) saturate(1.4); white-space: nowrap; user-select: none; }
    .rec { display: flex; align-items: center; gap: 8px; height: 34px; padding: 0 12px 0 10px; cursor: grab; }
    .rec:active { cursor: grabbing; }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: #ef4444; box-shadow: 0 0 0 0 rgba(239,68,68,.6); animation: pulse 1.6s ease-out infinite; }
    @keyframes pulse { 70% { box-shadow: 0 0 0 7px rgba(239,68,68,0); } 100% { box-shadow: 0 0 0 0 rgba(239,68,68,0); } }
    .n { font-variant-numeric: tabular-nums; color: #a1a1aa; } .n b { color: #fafafa; font-weight: 600; }
    .n.bump b { animation: bump .45s ease-out; } @keyframes bump { 40% { color: #fb923c; } }
    .sep { width: 1px; height: 18px; background: rgba(255,255,255,.14); margin: 0 4px; }
    button { all: unset; box-sizing: border-box; height: 34px; padding: 0 14px; border-radius: 999px; display: flex; align-items: center; gap: 7px; cursor: pointer; font-weight: 600; transition: background .15s, transform .1s; }
    button:hover { background: rgba(255,255,255,.10); }
    button:active { transform: scale(.96); }
    button:focus-visible { outline: 2px solid #fafafa; outline-offset: 1px; }
    button svg { width: 16px; height: 16px; flex: none; }
    #cap { background: #ea580c; } #cap:hover { background: #f97316; }
    kbd { font: 500 11px/1 system-ui, sans-serif; padding: 3px 5px; border-radius: 5px; background: rgba(0,0,0,.22); color: rgba(255,255,255,.85); }
    .busy button { opacity: .5; pointer-events: none; }
    .busy .dot { background: #f59e0b; animation: none; }
    @media (prefers-reduced-motion: reduce) { .dot, .n.bump b { animation: none; } }`);
  root.adoptedStyleSheets = [css];
  // Built node by node: a page with Trusted Types refuses innerHTML.
  const el = (tag, cls, ...kids) => { const e = document.createElement(tag); if (cls) e.className = cls; e.append(...kids); return e; };
  const icon = (...shapes) => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    for (const [k, v] of Object.entries({ viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", "stroke-width": "1.6", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) svg.setAttribute(k, v);
    for (const [tag, at] of shapes) { const s = document.createElementNS("http://www.w3.org/2000/svg", tag); for (const k in at) s.setAttribute(k, at[k]); svg.append(s); }
    return svg;
  };
  const n = el("span", "n"), rec = el("div", "rec", el("span", "dot"), n);
  const cap = el("button", "", icon(["path", { d: "M2.500 5.500a1 1 0 0 1 1-1h1.800l1.200-1.500h3l1.200 1.500h1.800a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z" }], ["circle", { cx: "8", cy: "8.300", r: "2.200" }]), el("span", "", T.capture || ""), el("kbd", "", /Mac/.test(navigator.platform) ? "⌥ S" : "Alt S"));
  const fin = el("button", "", icon(["path", { d: "M3.500 8.500l3 3 6-7" }]), el("span", "", T.finish || ""));
  const bar = el("div", "bar");
  rec.title = T.move || "";
  cap.id = "cap";
  cap.title = "Alt+S";
  fin.id = "fin";
  const count = (k) => n.replaceChildren(el("b", "", k), " " + (T.screens || ""));
  count("0");
  bar.append(rec, el("span", "sep"), cap, fin);
  root.append(bar);
  // Dragged by its left end, out of the way of what is to be pressed under it. Started from the press handler below,
  // which keeps every press on the bar from the page.
  const drag = (e) => {
    const r = host.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
    const move = (m) => {
      m.stopImmediatePropagation();
      const x = Math.min(Math.max(0, m.clientX - dx), innerWidth - r.width), y = Math.min(Math.max(0, m.clientY - dy), innerHeight - r.height);
      Object.assign(host.style, { left: x + "px", top: y + "px", bottom: "auto", transform: "none" });
    };
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", () => window.removeEventListener("pointermove", move, true), { capture: true, once: true });
  };
  // The server writes the count and whether it is busy on the host; it has no other way into this world.
  new MutationObserver(() => {
    const k = host.dataset.n || "0";
    if (n.firstChild.textContent !== k) { count(k); n.classList.remove("bump"); void n.offsetWidth; n.classList.add("bump"); }
    if (host.dataset.again !== again) { again = host.dataset.again; settle(again.split(":")[0]); }
    bar.className = "bar" + (host.dataset.busy ? " busy" : "");
  }).observe(host, { attributes: true });
  // At rest: loaded, and nothing changed for a while. A page that never rests (a carousel) is taken after a few seconds.
  let again, why = null, since = 0, timer = 0;
  // Copying the page holds it up for a moment, which somebody typing would feel: what they type is copied once they
  // reach for the mouse, leave the window, or have stopped for long.
  let typing = false, unsaved = false, from = null, changed = false, presses = 0;
  const arm = () => { clearTimeout(timer); timer = setTimeout(rest, why === "typed" && typing ? 5000 : 600); };
  const flush = () => { typing = false; if (why === "typed") { clearTimeout(timer); rest(); } };
  // Says which page this is, and what was pressed on it last: a copy taken too late shows another.
  const stamp = () => { host.dataset.k = performance.timeOrigin + ":" + presses; return host.dataset.k; };
  // The first copy is taken soon after a press, however much is still to come: the user may be gone by then. It is taken
  // again when the page is at rest. Not while they type, who would feel it.
  let soon = 0;
  const early = () => {
    if (why !== "moved" || document.visibilityState !== "visible") return;
    if (document.readyState === "loading") { soon = setTimeout(early, 200); return; }
    send({ t: "settled", why, k: stamp(), early: true });
  };
  const rest = () => {
    if (document.readyState !== "complete" && Date.now() - since < 10000) return arm();
    const w = why;
    why = null;
    clearTimeout(soon);
    if (w && document.visibilityState === "visible") { changed = false; send({ t: "settled", why: w, k: stamp() }); }
  };
  // What typing changes belongs to the screen it is typed on; anything else may lead to another.
  const settle = (w) => {
    if (!/^http/.test(location.protocol)) return;
    if (!why) since = Date.now();
    if (w === "moved") { clearTimeout(soon); soon = setTimeout(early, 700); }
    why = !why || why === w ? w : "moved+typed";
    arm();
  };
  new MutationObserver((l) => { if (!l.some((m) => m.target !== host && m.attributeName !== "data-fmc-l")) return; changed = true; if (why && Date.now() - since < 4000) arm(); }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
  // What a page turns into with nothing done is the same screen, loading on or sent on to another address; after this it
  // may be another.
  const acted = () => { presses++; send({ t: "act", k: stamp() }); };
  // Chrome's Back button and its address bar are out of sight: the page they open tells.
  const nav = performance.getEntriesByType("navigation")[0];
  if (!document.referrer || (nav && nav.type === "back_forward")) acted();
  settle("moved");
  const moved = () => { acted(); settle("moved"); };
  window.addEventListener("popstate", moved);
  window.addEventListener("pageshow", (e) => { if (e.persisted) moved(); });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") moved(); });
  window.addEventListener("input", (e) => { if (e.isTrusted) { typing = unsaved = true; from = null; settle("typed"); } }, true);
  window.addEventListener("pointermove", (e) => {
    if (!typing || !e.isTrusted) return;
    from = from || [e.screenX, e.screenY];
    if (Math.hypot(e.screenX - from[0], e.screenY - from[1]) > 4) flush(); // more than a knock on the desk
  }, { capture: true, passive: true });
  window.addEventListener("blur", (e) => { if (e.target === window) flush(); });
  // A press or Enter may take the page away before it is copied: the words in its fields are sent at once. The fields
  // are those that mark, in webcopy.js, gives a value, in the same order.
  const save = () => {
    if (!unsaved) return;
    unsaved = false;
    const values = [];
    (function all(root) {
      for (const e of root.querySelectorAll("*")) {
        if (e.tagName === "TEXTAREA" || (e.tagName === "INPUT" && !/^(checkbox|radio|file|hidden)$/.test(e.type))) values.push(e.type === "password" ? "x".repeat(e.value.length) : e.value);
        if (e.shadowRoot) all(e.shadowRoot);
      }
    })(document);
    send({ t: "fields", k: stamp(), values });
  };
  window.addEventListener("pointerdown", (e) => { if (e.isTrusted) save(); }, true);
  // Beside <body>, not in it: the capture reads <body> only. Put back when a page rebuilds itself.
  const put = () => { if (document.body && !host.isConnected) { document.documentElement.append(host); send({ t: "hello" }); } };
  document.addEventListener("DOMContentLoaded", put);
  setInterval(put, 1000);
  put();

  const press = (id) => {
    if (host.dataset.busy) return;
    if (id !== "cap" && why) send({ t: "settled", why, k: stamp(), early: true }); // the last screen, if still to be taken
    send({ t: id === "cap" ? "capture" : "finish" });
  };
  // The page must not hear a press on the bar: an open menu would close before it is captured.
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "touchstart", "touchend", "click"])
    window.addEventListener(type, (e) => {
      if (e.target !== host) return;
      e.stopImmediatePropagation();
      if (type === "mousedown") e.preventDefault(); // the focus stays where it is
      if (type === "pointerdown" && e.isTrusted) { const at = root.elementFromPoint(e.clientX, e.clientY); if (at && at.closest && at.closest(".rec")) drag(e); }
      if (type !== "click" || !e.isTrusted) return;
      const b = e.detail ? root.elementFromPoint(e.clientX, e.clientY) : root.activeElement; // detail 0: the keyboard
      const btn = b && b.closest && b.closest("button"); // the press may land on its icon or words
      if (btn && btn.id) press(btn.id);
    }, { capture: true, passive: false });

  const ACTS = __FMC_ACTS__;
  const acting = (el) => {
    if (!el || !el.closest) return null;
    const a = el.closest(ACTS);
    if (a || el.matches("input, textarea, [contenteditable]")) return a;
    // A plain box with a click handler shows the hand: the outermost one that does.
    let hand = null;
    for (let p = el; p && p !== document.body; p = p.parentElement) if (getComputedStyle(p).cursor === "pointer") hand = p;
    return hand;
  };
  const clicked = (el) => {
    if (!el) return;
    typing = false;
    const r = el.getBoundingClientRect();
    let fixed = false, sticky = false; // a sticky bar is drawn where it is before any scrolling
    for (let p = el; p; p = p.parentElement) { const at = getComputedStyle(p).position; fixed = fixed || at === "fixed"; sticky = sticky || at === "sticky"; }
    send({ t: "click", stuck: fixed || sticky, top: r.top, url: location.href, x: r.left + (fixed ? 0 : scrollX), y: r.top + (fixed ? 0 : scrollY), w: r.width, h: r.height,
      label: (el.value && el.matches("input") ? el.value : el.getAttribute("aria-label") || el.innerText.trim() || el.title || (el.querySelector("img[alt]") || {}).alt || "").replace(/\s+/g, " ").trim().slice(0, 40) });
  };
  window.addEventListener("click", (e) => {
    if (!e.isTrusted || e.target === host) return;
    const el = acting(e.composedPath()[0]);
    clicked(el);
    if (el) return moved();
    // A press on anything else, such as a field about to be typed in, leads nowhere, but may close a menu.
    setTimeout(() => { if (changed && !why) { moved(); clearTimeout(timer); rest(); } }, 150);
  }, true);
  window.addEventListener("keydown", (e) => {
    if (!e.isTrusted) return;
    if (e.altKey && e.code === "KeyS") { e.preventDefault(); e.stopImmediatePropagation(); return press("cap"); }
    if (e.key === "Enter") save();
    // Enter in a field sends its form, as its button would.
    const form = e.key === "Enter" && e.target.matches && e.target.matches("input") && e.target.form;
    if (form) clicked(form.querySelector("[type=submit], button:not([type=button])"));
    if ((e.key === "Enter" && !(e.target.matches && e.target.matches("textarea, [contenteditable]"))) || e.key === "Escape") moved();
  }, true);
})();
