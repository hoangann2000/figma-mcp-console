// Carries over to a copy of a page what its HTML does not say. mark and unmark run in the user's page and change nothing
// to be seen in it; restore and settle run in the copy.
(() => {
  const all = (root, f) => { for (const e of root.querySelectorAll("*")) { f(e); if (e.shadowRoot) all(e.shadowRoot, f); } };
  const is = (e, sel) => { try { return e.matches(sel); } catch (err) { return false; } };
  const marked = () => { const m = []; all(document, (e) => { if (e.hasAttribute("data-fmc-l")) m[e.getAttribute("data-fmc-l")] = e; }); return m; };
  const box = (r, x, y) => [r.left + x, r.top + y, r.width, r.height];
  return {
    mark(acts, asked) {
      const marks = [], hands = new Set();
      all(document, (e) => {
        if (e.id === "__fmc_pill") return;
        const d = {}, tag = e.tagName;
        if (tag === "INPUT" && /^(checkbox|radio)$/.test(e.type)) d.checked = e.checked;
        else if (tag === "INPUT" && e.type === "password") d.value = "x".repeat(e.value.length); // drawn as dots: the password stays here
        else if ((tag === "INPUT" && !/^(file|hidden)$/.test(e.type)) || tag === "TEXTAREA") d.value = e.value;
        else if (tag === "SELECT") d.index = e.selectedIndex;
        else if (tag === "DIALOG" && is(e, ":modal")) d.modal = true;
        else if (tag === "CANVAS" || tag === "VIDEO") try {
          let c = e;
          if (tag === "VIDEO" && e.readyState < 2) c = null; // nothing of it loaded: its poster stands
          else if (tag === "VIDEO") { c = document.createElement("canvas"); c.width = e.videoWidth; c.height = e.videoHeight; c.getContext("2d").drawImage(e, 0, 0); }
          if (c) d.pic = c.toDataURL();
        } catch (err) {} // drawn from another site: not ours to read
        if (e.shadowRoot) { // a copy leaves out the styles in a shadow root
          const sheets = [...e.shadowRoot.styleSheets, ...e.shadowRoot.adoptedStyleSheets].filter((s) => !s.disabled);
          d.css = sheets.filter((s) => s.href).map((s) => "@import " + JSON.stringify(s.href) + ";").concat(sheets.filter((s) => !s.href).flatMap((s) => [...s.cssRules].map((r) => r.cssText))).join("\n");
        }
        if (is(e, ":popover-open")) d.popover = true;
        if ((e.scrollTop || e.scrollLeft) && e !== document.scrollingElement) d.scroll = [e.scrollLeft, e.scrollTop];
        const on = [];
        if (is(e, ":focus-within")) on.push("focus-within");
        if (asked && e === document.activeElement && e !== document.body) on.push("focus");
        if (asked && is(e, ":hover")) on.push("hover");
        if (on.length) d.on = on.join(" ");
        const r = e.getBoundingClientRect();
        if (r.width && r.height) {
          const hand = getComputedStyle(e).cursor === "pointer";
          if (hand) hands.add(e);
          if (is(e, acts) || (hand && !hands.has(e.parentElement))) {
            let fixed = false;
            for (let p = e; p && !fixed; p = p.parentElement) fixed = getComputedStyle(p).position === "fixed";
            d.box = fixed ? box(r, 0, 0) : box(r, scrollX, scrollY);
          }
        }
        if (Object.keys(d).length) marks.push([e, d]);
      });
      marks.forEach(([e], i) => e.setAttribute("data-fmc-l", i));
      const bar = document.getElementById("__fmc_pill");
      return { k: (bar && bar.dataset.k) || "", at: { w: innerWidth, h: innerHeight, dark: matchMedia("(prefers-color-scheme: dark)").matches, href: location.href, title: document.title }, marks: marks.map((m) => m[1]),
        // The order of the style sheets: a copy puts the <style>s first, which turns the order of their @layers round.
        sheets: [...document.styleSheets].map((s) => (s.ownerNode && s.ownerNode.tagName === "LINK" && s.href) || null) };
    },
    unmark() { for (const e of marked()) if (e) e.removeAttribute("data-fmc-l"); },
    async restore(marks, sheets) {
      document.getElementById("__fmc_pill")?.remove();
      // The style sheets back in the order the page had them: its own files by address, the rest (its <style>s, as the
      // copy keeps them) in turn. A <link> moved loads again, from the copy.
      if (sheets && sheets.length) {
        const real = new Map(), rest = [];
        for (const s of document.styleSheets) {
          const n = s.ownerNode;
          if (!n) continue;
          if (n.tagName === "LINK" && s.href && !s.href.startsWith("https://copy.invalid/")) real.set(s.href, n); else rest.push(n);
        }
        let k = 0;
        const order = sheets.map((h) => (h ? real.get(h) : rest[k++])).filter(Boolean);
        const wrong = order.some((n, i) => i && n.compareDocumentPosition(order[i - 1]) & Node.DOCUMENT_POSITION_FOLLOWING);
        if (wrong) {
          const loads = [];
          for (const n of order) {
            if (n.tagName === "LINK") loads.push(new Promise((done) => { n.addEventListener("load", done, { once: true }); n.addEventListener("error", done, { once: true }); setTimeout(done, 3000); }));
            document.head.append(n);
          }
          await Promise.all(loads);
        }
      }
      const els = marked(), states = new Set();
      for (const [i, d] of marks.entries()) {
        const e = els[i];
        if (e) try {
          if (d.css) { const s = document.createElement("style"); s.textContent = d.css + "\n*, *::before, *::after { transition: none !important; }"; e.shadowRoot.append(s); }
          if ("checked" in d) e.checked = d.checked;
          if ("value" in d) e.value = d.value;
          if ("index" in d) e.selectedIndex = d.index;
          if (d.modal) { e.removeAttribute("open"); e.showModal(); }
          if (d.popover) e.showPopover();
          if (d.on) { e.setAttribute("data-fmc-f", d.on); states.add(d.on); }
          if (d.pic && e.tagName === "VIDEO") e.poster = d.pic;
          else if (d.pic) { const img = new Image(); img.src = d.pic; await img.decode(); e.getContext("2d").drawImage(img, 0, 0); }
        } catch (err) {}
      }
      if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
      return [...states];
    },
    async settle(marks) {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      await Promise.race([document.fonts.ready, wait(5000)]);
      await wait(60);
      for (const a of document.getAnimations()) try { a.finish(); } catch (e) {}
      const els = marked();
      marks.forEach((d, i) => { if (d.scroll && els[i]) els[i].scrollTo({ left: d.scroll[0], top: d.scroll[1], behavior: "instant" }); });
      scrollTo(0, 0);
      await wait(60);
      return marks.flatMap((d, i) => (d.box && els[i] ? [{ live: d.box, drawn: box(els[i].getBoundingClientRect(), 0, 0) }] : []));
    },
  };
})()
