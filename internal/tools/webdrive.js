// Lets an AI see what can be pressed on a page being recorded, and find one of those again to press it. Runs in the
// page and changes nothing in it but where it is scrolled to.
(() => {
  const ACTS = __FMC_ACTS__;
  const words = (s) => String(s || "").replace(/\s+/g, " ").trim().slice(0, 60);
  const field = (e) => e.matches("textarea, [contenteditable=''], [contenteditable=true], input:not([type=button]):not([type=submit]):not([type=image]):not([type=checkbox]):not([type=radio]):not([type=hidden]):not([type=file])");
  const off = (e) => e.disabled || e.getAttribute("aria-disabled") === "true";
  const kind = (e) => (e.tagName === "INPUT" && e.type === "password" ? "password" : field(e) ? "field"
    : e.getAttribute("role") || { A: "link", BUTTON: "button", SELECT: "select", SUMMARY: "button", LABEL: "label" }[e.tagName] || (e.tagName === "INPUT" ? e.type : "clickable")) + (off(e) ? " (disabled)" : "");
  const label = (e) => words(e.getAttribute("aria-label") || (e.labels && e.labels[0] && e.labels[0].innerText) || (e.tagName === "SELECT" ? "" : e.innerText) || e.placeholder || e.title
    || (e.querySelector("img[alt]") || {}).alt || e.name || (e.tagName === "INPUT" && !field(e) && e.value) || "") || "(no words) " + words(e.id || e.getAttribute("class"));
  const shown = (e) => {
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && (!e.checkVisibility || e.checkVisibility({ checkVisibilityCSS: true, checkOpacity: false }));
  };
  // Under something else (a dialog over the page): not to be pressed. Only what is in the window can be told.
  const covered = (e) => {
    const r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return false;
    const top = document.elementFromPoint(x, y);
    if (!top || e.contains(top)) return false;
    for (let p = e; p; p = p.parentNode || p.host) if (p === top) return false;
    return true;
  };
  // What can be pressed or typed in, in the order of the page: links, buttons, fields, and plain boxes that show the hand.
  const list = () => {
    const found = [];
    (function all(root) {
      for (const e of root.querySelectorAll("*")) {
        if (e.shadowRoot) all(e.shadowRoot);
        if (e.id === "__fmc_pill" || !(e.matches(ACTS) || field(e) || (getComputedStyle(e).cursor === "pointer" && !(e.parentElement && getComputedStyle(e.parentElement).cursor === "pointer") && !e.closest(ACTS)))) continue;
        if (e.tagName === "LABEL" && e.control && shown(e.control)) continue; // its field is listed
        if (shown(e) && !covered(e)) found.push(e);
      }
    })(document);
    // A link round a button of the same words is one thing: the inner one.
    return found.filter((a) => !found.some((b) => b !== a && a.contains(b) && label(a) === label(b)));
  };
  const value = (e) => (e.tagName === "SELECT" ? words((e.selectedOptions[0] || {}).text) : e.type === "checkbox" || e.type === "radio" ? (e.checked ? "checked" : "") : e.type === "password" ? "•".repeat(e.value.length) : field(e) ? words(e.isContentEditable ? e.innerText : e.value) : "");
  return {
    // Waits until the page has loaded and stood still for a moment, then says what is on it.
    async look() {
      const pill = document.getElementById("__fmc_pill");
      await new Promise((done) => {
        let t = 0;
        const end = () => { o.disconnect(); done(); }, arm = () => { clearTimeout(t); t = setTimeout(() => (document.readyState === "complete" ? end() : arm()), 500); };
        const o = new MutationObserver((l) => { if (l.some((m) => m.target !== pill && m.attributeName !== "data-fmc-l")) arm(); });
        o.observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
        arm();
        setTimeout(end, 8000);
      });
      const all = list(), says = [];
      for (const e of document.querySelectorAll("[role=alert], [role=status], [aria-live=assertive], [aria-live=polite]")) if (shown(e) && words(e.innerText) && says.length < 6) says.push(words(e.innerText));
      const box = [...document.querySelectorAll("[role=dialog], dialog[open]")].filter(shown).pop();
      return {
        title: document.title, url: location.href, says, dialog: box ? words(box.getAttribute("aria-label") || (box.querySelector("h1, h2, h3, [class*=title]") || {}).innerText) || true : undefined,
        more: Math.max(0, all.length - 200),
        controls: all.slice(0, 200).map((e, i) => { const v = value(e); return Object.assign({ n: i + 1, kind: kind(e), text: label(e) }, v && { value: v }); }),
      };
    },
    // The nth of those, brought into the window: where its middle is, to press it there.
    at(n) {
      const e = list()[n - 1];
      if (!e) return null;
      e.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      const r = e.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, text: label(e), kind: kind(e), field: field(e), covered: covered(e) };
    },
    // Marks all that is in the field the press went to: what is typed next takes its place. Says whether it is a field.
    select() {
      let e = document.activeElement;
      while (e && e.shadowRoot && e.shadowRoot.activeElement) e = e.shadowRoot.activeElement;
      if (!e || !field(e)) return false;
      if (e.select) e.select(); else getSelection().selectAllChildren(e);
      return true;
    },
  };
})()
