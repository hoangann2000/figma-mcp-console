// Runs inside the page (Runtime.evaluate) and returns the page as a tree of
// boxes, texts, images and SVGs with the computed look of each, in page
// pixels. The plugin turns it into layers. Kept to what Figma can draw.
(() => {
  const MAX = 5000; // nodes: a page past this is cut, and says so
  let count = 0, cut = false, marks = 0;
  const px = (v) => parseFloat(v) || 0;
  // Every colour through a 1x1 canvas, so oklch(), color-mix() and names all come back as RGBA.
  const cv = document.createElement("canvas");
  cv.width = cv.height = 1;
  const cx = cv.getContext("2d", { willReadFrequently: true });
  const known = new Map();
  const rgba = (c) => {
    if (!c || c === "transparent") return null;
    if (known.has(c)) return known.get(c);
    cx.clearRect(0, 0, 1, 1);
    cx.fillStyle = "#000";
    cx.fillStyle = c;
    cx.fillRect(0, 0, 1, 1);
    const d = cx.getImageData(0, 0, 1, 1).data, v = d[3] === 0 ? null : [d[0], d[1], d[2], +(d[3] / 255).toFixed(3)];
    known.set(c, v);
    return v;
  };
  const box = (r) => ({ x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height });
  // Split a computed list at its top-level commas: "rgb(0, 0, 0) 0px 1px, rgb(...) ..." -> parts.
  const parts = (s) => {
    const out = [];
    let depth = 0, cur = "";
    for (const ch of s) {
      if (ch === "(") depth++;
      if (ch === ")") depth--;
      if (ch === "," && !depth) { out.push(cur.trim()); cur = ""; } else cur += ch;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  };
  const shadows = (s) => (!s || s === "none" ? [] : parts(s).map((p) => {
    const col = /^(rgba?\([^)]*\)|#\w+|\w+\([^)]*\))/.exec(p), rest = (col ? p.slice(col[0].length) : p).trim();
    const n = rest.replace("inset", "").trim().split(/\s+/).map(px);
    return { c: rgba(col ? col[0] : "rgb(0,0,0)"), x: n[0] || 0, y: n[1] || 0, blur: n[2] || 0, spread: n[3] || 0, inset: /inset/.test(p) };
  }).filter((s) => s.c));
  // linear-gradient(angle, stop, stop...) and url(...) layers of background-image.
  // Gives the stops of a gradient their colours; a see-through one has its neighbour's, as a browser fades it. False
  // when there is nothing to see.
  const faded = (stops) => {
    for (const t of stops) t.c = rgba(t.s);
    const seen = stops.map((t) => t.c);
    for (let i = stops.length - 1; i >= 0; i--) {
      const c = seen[i] || seen.slice(0, i).reverse().find(Boolean) || seen.slice(i).find(Boolean);
      if (/^-?[\d.]+(%|px)?$/.test(stops[i].s)) stops.splice(i, 1); // a hint of where the middle is, no colour
      else { if (!seen[i] && c) stops[i].c = [c[0], c[1], c[2], 0]; delete stops[i].s; }
    }
    return stops.length > 1 && seen.some(Boolean);
  };
  // radial-gradient() in a box of w by h: its centre and radii, as parts of the box.
  const radial = (args, w, h) => {
    let cx = w / 2, cy = h / 2, rx = 0, ry = 0, size = "farthest-corner", circle = false;
    if (/^(circle|ellipse|closest|farthest|at |-?[\d.]+(px|%))/.test(args[0])) {
      const [shape, at] = (" " + args.shift()).split(" at "), len = (v, of) => (/%$/.test(v) ? (parseFloat(v) / 100) * of : parseFloat(v));
      if (/calc|min|max/.test(shape + at)) return null;
      if (at) { const p = at.trim().split(/\s+/); cx = len(p[0], w); cy = len(p[1] || "50%", h); }
      const l = shape.match(/[\d.]+(px|%)/g) || [];
      circle = /circle/.test(shape) || l.length === 1;
      size = (/(closest|farthest)-(side|corner)/.exec(shape) || [size])[0];
      if (l.length) { rx = len(l[0], w); ry = l[1] ? len(l[1], h) : rx; }
    }
    if (!rx) {
      const pick = /closest/.test(size) ? Math.min : Math.max, dx = pick(Math.abs(cx), Math.abs(w - cx)), dy = pick(Math.abs(cy), Math.abs(h - cy));
      if (circle) rx = ry = /corner/.test(size) ? Math.hypot(dx, dy) : pick(dx, dy);
      else { const k = /corner/.test(size) ? Math.SQRT2 : 1; rx = dx * k; ry = dy * k; }
    }
    if (!(rx > 0 && ry > 0 && w > 0 && h > 0)) return null;
    const stops = args.map((a, i) => {
      const m = /^(.*?)\s+(-?[\d.]+)(%|px)$/.exec(a);
      return { s: m ? m[1] : a, at: m ? +m[2] / (m[3] === "%" ? 100 : rx) : args.length > 1 ? i / (args.length - 1) : 0 };
    });
    return faded(stops) ? { radial: [cx / w, cy / h, rx / w, ry / h], stops } : null;
  };
  const backgrounds = (s, w, h) => (!s || s === "none" ? [] : parts(s).map((p) => {
    const u = /^url\("?(.*?)"?\)$/.exec(p);
    if (u) return { url: new URL(u[1], location.href).href };
    const o = /^radial-gradient\((.*)\)$/.exec(p);
    if (o) return radial(parts(o[1]), w, h);
    const g = /^(repeating-)?linear-gradient\((.*)\)$/.exec(p);
    if (!g || g[1]) return null;
    const args = parts(g[2]);
    let angle = 180;
    const dir = { "to top": 0, "to right": 90, "to bottom": 180, "to left": 270, "to top right": 45, "to right top": 45, "to bottom right": 135, "to right bottom": 135, "to bottom left": 225, "to left bottom": 225, "to top left": 315, "to left top": 315 };
    if (/^-?[\d.]+(deg|turn|rad)$/.test(args[0])) {
      const a = args.shift(), v = parseFloat(a);
      angle = /turn/.test(a) ? v * 360 : /rad/.test(a) ? (v * 180) / Math.PI : v;
    } else if (dir[args[0]] !== undefined) angle = dir[args.shift()];
    const stops = args.map((a, i) => {
      const m = /^(.*?)\s+(-?[\d.]+)%$/.exec(a);
      return { s: m ? m[1] : a, at: m ? +m[2] / 100 : args.length > 1 ? i / (args.length - 1) : 0 };
    });
    return faded(stops) ? { angle, stops } : null;
  }).filter(Boolean));
  const radius = (cs, w, h) => ["borderTopLeftRadius", "borderTopRightRadius", "borderBottomRightRadius", "borderBottomLeftRadius"].map((k) => {
    const v = cs[k];
    return Math.min(/%/.test(v) ? (px(v) / 100) * Math.min(w, h) : px(v), Math.min(w, h) / 2);
  });
  const font = (cs) => ({
    family: cs.fontFamily, weight: +cs.fontWeight || 400, size: px(cs.fontSize), italic: cs.fontStyle === "italic",
    lh: cs.lineHeight === "normal" ? 0 : px(cs.lineHeight), ls: cs.letterSpacing === "normal" ? 0 : px(cs.letterSpacing),
    transform: cs.textTransform, deco: cs.textDecorationLine, align: cs.textAlign,
  });
  // A layer name a person can read: what the element says it is, not a generated id or a utility class.
  const UTILITY = /^(-?(flex|inline|grid|block|hidden|contents|relative|absolute|fixed|sticky|static|w|h|min|max|p|px|py|pt|pr|pb|pl|m|mx|my|mt|mr|mb|ml|gap|space|text|font|leading|tracking|bg|border|rounded|shadow|opacity|z|top|left|right|bottom|inset|items|justify|self|place|content|overflow|order|col|row|basis|grow|shrink|transition|duration|ease|cursor|select|pointer|sr|whitespace|truncate|break|object|aspect|ring|outline|fill|stroke|translate|scale|rotate)(-|$))|[:[\]/]/;
  const GENERATED = /^(_?[Rr]_|radix-|:r|headlessui-|sc-|css-|sx-)|\d{4,}/;
  // A short mixed-case run that is not camelCase words ("cnYfOl", "kplFfU"; not "topBar", "Header"): a build's hash.
  const hashy = (c) => /^[A-Za-z0-9]{5,8}$/.test(c) && /[A-Z]/.test(c) && /[a-z]/.test(c) && !/^[A-Z]?[a-z]+([A-Z][a-z]{2,})*$/.test(c);
  // CSS modules: "WS84WW_background" and "Header_root__aB3dE" read as "background" and "Header_root".
  const unhash = (c) => (/__[\w-]{5}$/.test(c) ? c.slice(0, -7) : c.replace(/^_?(?=[A-Za-z0-9-]*[0-9A-Z-])[A-Za-z0-9-]{5,7}_(?=[a-z])/, ""));
  const TAGS = { header: "Header", nav: "Nav", main: "Main", footer: "Footer", section: "Section", form: "Form", aside: "Aside", ul: "List", ol: "List", li: "Item", h1: "Heading", h2: "Heading", h3: "Heading", h4: "Heading", label: "Label", table: "Table" };
  const short = (s) => (s || "").replace(/\s+/g, " ").trim().slice(0, 30);
  const nameOf = (el) => {
    const tag = el.tagName.toLowerCase(), aria = el.getAttribute("aria-label");
    if (aria) return short(aria);
    if (tag === "img") return short(el.alt) || "Image";
    if (tag === "input" || tag === "textarea" || tag === "select") return "Input" + (el.placeholder || el.name ? " · " + short(el.placeholder || el.name) : "");
    if (tag === "button" || el.getAttribute("role") === "button" || /btn|button/i.test(typeof el.className === "string" ? el.className : "")) return "Button" + (short(el.innerText) ? " · " + short(el.innerText) : "");
    if (tag === "a") return "Link" + (short(el.innerText) ? " · " + short(el.innerText) : "");
    if (TAGS[tag]) return TAGS[tag];
    if (el.id && !GENERATED.test(el.id)) return el.id;
    const cls = typeof el.className === "string" ? el.className.split(/\s+/).map(unhash).find((c) => c && !UTILITY.test(c) && !GENERATED.test(c) && !hashy(c)) : null;
    if (cls) return cls;
    const words = short(el.innerText);
    return words ? words : tag === "svg" ? "Icon" : "Box";
  };
  const clipsText = (cs) => /text/.test(cs.backgroundClip || "") || /text/.test(cs.webkitBackgroundClip || "");
  // Wholly left or right of the page (a carousel's other slides, a closed menu): the frame would clip it away.
  const W = document.documentElement.clientWidth, off = (q) => q.x >= W || q.x + q.w <= 0;
  const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "HEAD", "META", "LINK", "TITLE", "BR"]);

  const text = (t, cs) => {
    const s = /pre/.test(cs.whiteSpace) ? t.data : t.data.replace(/\s+/g, " ");
    if (!s.trim()) return null;
    const r = document.createRange();
    r.selectNodeContents(t);
    // The spaces around the words are left out of the text, so of its box too: "&" after a link starts at the "&".
    if (!/pre/.test(cs.whiteSpace)) { r.setStart(t, t.data.search(/\S/)); r.setEnd(t, t.data.trimEnd().length); }
    const b = r.getBoundingClientRect();
    if (!b.width || !b.height) return null;
    count++;
    const rects = r.getClientRects(), f = font(cs);
    // Inside a transform: scale() the words are drawn that much smaller (or larger) than their font size says.
    // Measured on the longer side, where rounding of the layout size matters least.
    const pe = t.parentElement, pr = pe && pe.getBoundingClientRect();
    const k = !pe || !pe.offsetWidth || !pe.offsetHeight ? 1 : Math.round((pe.offsetWidth >= pe.offsetHeight ? pr.width / pe.offsetWidth : pr.height / pe.offsetHeight) * 100) / 100;
    if (Math.abs(k - 1) > 0.05) { f.size *= k; f.lh *= k; f.ls *= k; }
    const n = Object.assign({ k: "text", text: /pre/.test(cs.whiteSpace) ? s : s.trim(), color: rgba(cs.color), font: f, lines: rects.length }, box(b));
    // Wrapped words alone in a block get the block's width, not their longest line's: a font drawn a hair wider
    // in Figma would break that line early.
    // shortcut: a float beside the block narrows its lines, which this does not see; measure the lines if it matters.
    // Lines evened out (text-wrap: balance) break where they do because the box is just that narrow: it stays so.
    if (rects.length > 1 && /balance/.test(cs.textWrapStyle || cs.textWrap || "")) n.snug = true;
    else if (rects.length > 1 && k === 1 && /block|flow-root|list-item|table-cell/.test(cs.display) && pe.childNodes.length === 1) {
      n.x = pr.left + scrollX + px(cs.borderLeftWidth) + px(cs.paddingLeft);
      n.w = pr.width - px(cs.borderLeftWidth) - px(cs.paddingLeft) - px(cs.borderRightWidth) - px(cs.paddingRight);
    }
    // Words that run on after something else on their first line (bold, a link) start that far in.
    if (rects.length > 1 && rects[0].left - b.left > 0.5) n.indent = rects[0].left - b.left;
    // Text painted by its box's gradient (background-clip: text): the gradient is the words' colour.
    if (clipsText(cs)) { const g = backgrounds(cs.backgroundImage, pr.width, pr.height).find((l) => l.stops); if (g) n.grad = g; }
    // Centred or right-aligned words that share a line with others (a link that wraps) do not line up in one box
    // of their own: each line is its own text, where the browser put it.
    const edge = /center/.test(f.align) ? (q) => (q.left + q.right) / 2 : /right|end/.test(f.align) ? (q) => q.right : null;
    if (!edge || rects.length < 2 || ![...rects].some((q) => Math.abs(edge(q) - edge(b)) > 1)) return n;
    const lines = [];
    for (let i = 0; i < t.length; i++) {
      r.setStart(t, i); r.setEnd(t, i + 1);
      const q = r.getBoundingClientRect(), l = lines[lines.length - 1];
      if (!q.width) continue;
      if (l && Math.abs(l.top - q.top) < q.height / 2) l.end = i + 1; else lines.push({ top: q.top, start: i, end: i + 1 });
    }
    return lines.map((l) => {
      r.setStart(t, l.start); r.setEnd(t, l.end);
      const one = Object.assign({}, n, { text: t.data.slice(l.start, l.end).replace(/\s+/g, " ").trim(), lines: 1 }, box(r.getBoundingClientRect()));
      delete one.indent;
      return one;
    }).filter((l) => l.text);
  };

  // An icon written as text: a word ("clear") or a private character that the page's icon font draws as a picture.
  const iconText = (el, cs) => el.childNodes.length && [...el.childNodes].every((c) => c.nodeType === 3) && el.textContent.trim() &&
    (/icon|symbols|awesome|glyph/i.test(cs.fontFamily.split(",")[0]) || /^[\ue000-\uf8ff\s]+$/.test(el.textContent));
  // An element that shows what its ::before or ::after draws in the flow, where no script can measure it: an icon
  // font's <i>, a logo, the bars of a menu button. It holds nothing else, or is small and holds no words or pictures.
  const bare = (el) => !el.childNodes.length || (el.offsetWidth <= 96 && el.offsetHeight <= 96 && !el.textContent.trim() && !el.shadowRoot && !el.querySelector("img, svg, input, canvas, video, picture, select, textarea"));
  const iconBox = (el) => bare(el) && ["::before", "::after"].some((w) => {
    const p = getComputedStyle(el, w);
    if (p.content === "none" || p.content === "normal" || p.display === "none" || p.visibility === "hidden" || +p.opacity === 0 || p.position === "absolute") return false;
    return !/^(""|'')$/.test(p.content) || p.backgroundImage !== "none" || (p.maskImage || "none") !== "none" || (px(p.width) > 0 && px(p.height) > 0 && !!rgba(p.backgroundColor));
  });

  // ::before and ::after placed by position: absolute (a tick, a bubble's arrow, an overlay). A plain colour is a
  // box; anything else is photographed alone, like a canvas.
  // shortcut: only absolute ones in a positioned, untransformed element; those in the text flow need measuring another way.
  const pseudo = (el, cs, b, which) => {
    const p = getComputedStyle(el, "::" + which);
    if (p.content === "none" || p.content === "normal" || p.position !== "absolute" || cs.position === "static" || cs.transform !== "none") return null;
    if (p.display === "none" || p.visibility === "hidden" || +p.opacity === 0) return null;
    const bg = rgba(p.backgroundColor), sides = ["Top", "Right", "Bottom", "Left"];
    const lined = sides.some((s) => px(p["border" + s + "Width"]) && rgba(p["border" + s + "Color"]));
    const words = !/^(""|'')$/.test(p.content), pic = p.backgroundImage !== "none";
    if (!bg && !lined && !words && !pic && p.boxShadow === "none") return null;
    const extra = (a, z) => (p.boxSizing === "border-box" ? 0 : px(p["padding" + a]) + px(p["padding" + z]) + px(p["border" + a + "Width"]) + px(p["border" + z + "Width"]));
    const w = px(p.width) + extra("Left", "Right"), h = px(p.height) + extra("Top", "Bottom");
    const x = b.x + px(cs.borderLeftWidth) + px(p.left) + px(p.marginLeft), y = b.y + px(cs.borderTopWidth) + px(p.top) + px(p.marginTop);
    const [ox, oy] = p.transformOrigin.split(" ").map(px), m = new DOMMatrix(p.transform === "none" ? "" : p.transform);
    const at = [[0, 0], [w, 0], [0, h], [w, h]].map(([cx2, cy]) => m.transformPoint(new DOMPoint(cx2 - ox, cy - oy)));
    const xs = at.map((q) => q.x + x + ox), ys = at.map((q) => q.y + y + oy), left = Math.min(...xs), top = Math.min(...ys);
    const n = { k: "box", name: which, pos: "absolute", z: p.zIndex === "auto" ? 0 : +p.zIndex, x: left, y: top, w: Math.max(...xs) - left, h: Math.max(...ys) - top, kids: [] };
    if (n.w < 1 || n.h < 1) return null;
    count++;
    if (p.transform === "none" && bg && !lined && !words && !pic && p.boxShadow === "none") {
      n.bg = bg;
      const r = radius(p, w, h);
      if (r.some((v) => v > 0)) n.radius = r;
      if (+p.opacity < 1) n.opacity = +p.opacity;
      return n;
    }
    n.k = "shot";
    n.mark = ++marks;
    el.setAttribute("data-fmc-" + which, n.mark);
    n.sel = "[data-fmc-" + which + '="' + n.mark + '"]::' + which;
    return n;
  };

  const visit = (el) => {
    if (count >= MAX) { cut = true; return null; }
    if (SKIP.has(el.tagName)) return null;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || +cs.opacity === 0) return null;
    // Inside a closed <details> everything keeps its size and says it is visible; only this tells. A box-less
    // (display: contents) element answers no as well, so its children are asked instead.
    if (cs.display !== "contents" && el.checkVisibility && !el.checkVisibility()) return null;
    const b = box(el.getBoundingClientRect());
    // Pinned below the window, with all it holds: no scrolling brings it in sight.
    if (cs.position === "fixed" && !el.shadowRoot && [el, ...el.querySelectorAll("*")].every((e) => e.getBoundingClientRect().top >= innerHeight)) return null;
    count++;
    const n = Object.assign({ k: "box", tag: el.tagName.toLowerCase(), name: nameOf(el), pos: cs.position, z: cs.zIndex === "auto" ? 0 : +cs.zIndex, dir: /flex/.test(cs.display) ? cs.flexDirection : "", kids: [] }, b);
    // A background clipped to the text colours the words, not the box (see text()).
    const bg = clipsText(cs) ? null : rgba(cs.backgroundColor);
    if (bg) n.bg = bg;
    const layers = clipsText(cs) ? [] : backgrounds(cs.backgroundImage, b.w, b.h);
    if (layers.length) { n.bgi = layers; n.bgSize = cs.backgroundSize; n.bgRepeat = cs.backgroundRepeat; }
    if (cs.mixBlendMode !== "normal") n.blend = cs.mixBlendMode;
    // Only the sides that show: a transparent border takes room but draws nothing.
    const sides = ["Top", "Right", "Bottom", "Left"], bc = sides.map((s) => rgba(cs["border" + s + "Color"]));
    const bw = sides.map((s, i) => (cs["border" + s + "Style"] === "none" || !bc[i] ? 0 : px(cs["border" + s + "Width"])));
    if (bw.some((w) => w > 0)) n.border = { w: bw, c: bc[bw.findIndex((w) => w > 0)] };
    const r = radius(cs, b.w, b.h);
    if (r.some((v) => v > 0)) n.radius = r;
    const sh = shadows(cs.boxShadow);
    if (sh.length) n.shadow = sh;
    if (+cs.opacity < 1) n.opacity = +cs.opacity;
    if (cs.overflowX !== "visible" || cs.overflowY !== "visible") n.clip = true;
    // What lays the children out, for auto layout: padding inside the border (a transparent one takes room too),
    // how the main axis is spread, and whether this child grows into the room its flex parent leaves.
    const pad = sides.map((s) => px(cs["padding" + s]) + px(cs["border" + s + "Width"]));
    if (pad.some((v) => v)) n.pad = pad;
    if (/flex|grid/.test(cs.display) && !/normal|start|left|stretch/.test(cs.justifyContent)) n.justify = cs.justifyContent;
    if (+cs.flexGrow > 0) n.grow = 1;
    // A link opens its address; a link or button that looks different under the pointer says how (see readHovers).
    const href = el.tagName === "A" && el.getAttribute("href");
    if (href && !/^(#|javascript:)/i.test(href)) n.href = el.href;
    const hv = el.dataset && el.dataset.fmcH !== undefined && (window.__fmcHover || {})[el.dataset.fmcH];
    if (hv) {
      const h = {};
      if ("bg" in hv) h.bg = rgba(hv.bg) || [0, 0, 0, 0];
      if (hv.color) { h.color = rgba(hv.color); h.from = rgba(hv.from); }
      if (hv.bc) h.border = rgba(hv.bc);
      if (hv.op) h.opacity = +hv.op;
      if ("sh" in hv) h.shadow = shadows(hv.sh);
      if (hv.deco) h.deco = hv.deco;
      if (Object.keys(h).length) n.hover = h;
    }
    if (b.w === 0 && b.h === 0 && !el.children.length && cs.display !== "contents") return null;
    if (n.clip && b.w <= 1 && b.h <= 1) return null; // visually hidden, for screen readers only
    const tag = el.tagName;
    // Replaced content: drawn as a picture, nothing inside it is read.
    // A picture the page has not loaded shows nothing there: drawing it grey would cover what is behind it.
    if (tag === "IMG" && (!(el.currentSrc || el.src) || (el.complete && el.naturalWidth === 0))) return null;
    if (tag === "IMG") { n.k = "img"; n.src = el.currentSrc || el.src; n.fit = cs.objectFit;
      if (!n.pad) return n;
      // Padding keeps the picture off its box's edges: the box is drawn, the picture inside it.
      const [pt, pr, pb, pl] = n.pad, pic = { k: "img", name: n.name, src: n.src, fit: n.fit, x: b.x + pl, y: b.y + pt, w: b.w - pl - pr, h: b.h - pt - pb };
      delete n.src;
      return Object.assign(n, { k: "box", kids: [pic] });
    }
    if (tag === "svg" || el instanceof SVGSVGElement) {
      if (!b.w || !b.h) return null; // holds shapes for others to use
      const c = el.cloneNode(true);
      // Colours set by the page's stylesheet stay behind when the SVG is copied out: write the computed ones on.
      const src = [el, ...el.querySelectorAll("*")], dst = [c, ...c.querySelectorAll("*")];
      src.forEach((s, i) => {
        const k = getComputedStyle(s);
        for (const p of ["fill", "stroke", "stroke-width", "fill-opacity", "stroke-opacity", "opacity"]) {
          const v = k.getPropertyValue(p);
          if (v && !/url\(/.test(v) && !/url\(/.test(dst[i].getAttribute(p) || "")) dst[i].setAttribute(p, v);
        }
      });
      // <use href="#id"> draws a shape kept elsewhere in the page (an icon sprite): bring a copy in, or it draws nothing.
      for (const u of [...c.querySelectorAll("use")]) {
        const ref = (u.getAttribute("href") || u.getAttribute("xlink:href") || "").trim(), def = ref.startsWith("#") && document.getElementById(ref.slice(1));
        if (!def) continue;
        const sym = def.tagName.toLowerCase() === "symbol", g = document.createElementNS("http://www.w3.org/2000/svg", sym ? "svg" : "g");
        for (const a of [...u.attributes]) if (!/^(href|xlink:href|x|y|width|height)$/.test(a.name)) g.setAttribute(a.name, a.value);
        const x = u.getAttribute("x") || 0, y = u.getAttribute("y") || 0;
        if (sym) {
          for (const k of ["viewBox", "preserveAspectRatio"]) if (def.getAttribute(k)) g.setAttribute(k, def.getAttribute(k));
          g.setAttribute("x", x); g.setAttribute("y", y);
          g.setAttribute("width", u.getAttribute("width") || "100%"); g.setAttribute("height", u.getAttribute("height") || "100%");
          for (const k of def.childNodes) g.appendChild(k.cloneNode(true));
        } else {
          g.setAttribute("transform", (u.getAttribute("transform") || "") + " translate(" + x + " " + y + ")");
          g.appendChild(def.cloneNode(true)).removeAttribute("id");
        }
        u.replaceWith(g);
      }
      // Figma draws an SVG inside an SVG at its full size, whatever its viewBox says: the scale is written out instead.
      const ports = new Map(), vb = (s) => (s.getAttribute("viewBox") || "").trim().split(/[\s,]+/).map(Number);
      const port = (v, w, h) => (v.length === 4 && v[2] > 0 && v[3] > 0 ? [v[2], v[3]] : [w, h]);
      ports.set(c, port(vb(c), b.w, b.h));
      for (const s of [...c.querySelectorAll("svg")]) {
        let up = s.parentNode;
        while (!ports.has(up)) up = up.parentNode;
        const [W, H] = ports.get(up), v = vb(s), ratio = s.getAttribute("preserveAspectRatio") || "";
        const len = (k, of, none) => { const a = s.getAttribute(k) || "", x = parseFloat(a); return isNaN(x) ? none : /%$/.test(a) ? (x / 100) * of : x; };
        const x = len("x", W, 0), y = len("y", H, 0), w = len("width", W, W), h = len("height", H, H), [vw, vh] = port(v, w, h);
        let kx = w / vw, ky = h / vh;
        if (!/none/.test(ratio)) kx = ky = /slice/.test(ratio) ? Math.max(kx, ky) : Math.min(kx, ky);
        const at = (min, max, room) => (max ? room : min ? 0 : room / 2);
        const none = /none/.test(ratio), dx = none ? 0 : at(/xMin/.test(ratio), /xMax/.test(ratio), w - vw * kx), dy = none ? 0 : at(/YMin/.test(ratio), /YMax/.test(ratio), h - vh * ky);
        const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
        for (const a of [...s.attributes]) if (!/^(x|y|width|height|viewBox|preserveAspectRatio|transform|xmlns.*)$/.test(a.name)) g.setAttribute(a.name, a.value);
        g.setAttribute("transform", `${s.getAttribute("transform") || ""} translate(${x + dx - (v.length === 4 ? v[0] * kx : 0)} ${y + dy - (v.length === 4 ? v[1] * ky : 0)}) scale(${kx} ${ky})`.trim());
        g.append(...s.childNodes);
        s.replaceWith(g);
        ports.set(g, [vw, vh]);
      }
      c.setAttribute("width", b.w);
      c.setAttribute("height", b.h);
      c.setAttribute("xmlns", "http://www.w3.org/2000/svg");
      n.k = "svg";
      n.svg = c.outerHTML.replace(/currentColor/g, cs.color);
      return n;
    }
    // Photographed later, alone (see captureOne): marked so everything else can be hidden while it is.
    const shoot = () => { n.k = "shot"; n.mark = ++marks; el.setAttribute("data-fmc-s", n.mark); return n; };
    if (tag === "CANVAS" || tag === "VIDEO" || tag === "IFRAME") return shoot();
    // Icons from a font, and one picture out of a sheet of many (a sprite) or an image-set(): Figma has not the font,
    // and its fills cannot place the picture, so they are photographed.
    // A mask (an icon cut out of its background colour) Figma cannot draw either: alone, its box is a solid square.
    if ((cs.maskImage || cs.webkitMaskImage || "none") !== "none" || iconText(el, cs) || (tag !== "INPUT" && tag !== "TEXTAREA" && iconBox(el)) || !el.childNodes.length && !el.shadowRoot && !clipsText(cs) && /url\(/.test(cs.backgroundImage) &&
        (/image-set\(/.test(cs.backgroundImage) || (!/cover|contain/.test(cs.backgroundSize) && (/%/.test(cs.backgroundSize) || !/^0(%|px) 0(%|px)$/.test(cs.backgroundPosition))))) {
      const { href, hover, bgi, ...pic } = shoot();
      return href || hover ? Object.assign({ k: "box", tag: n.tag, name: n.name, pos: n.pos, z: n.z, kids: [Object.assign(pic, { pos: "static", z: 0 })] }, b, href && { href }, hover && { hover }) : pic;
    }
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
      const type = (el.type || "").toLowerCase();
      if (type === "hidden") return null;
      if (type === "checkbox" || type === "radio") return shoot();
      const value = tag === "SELECT" ? (el.selectedOptions[0] || {}).text || "" : el.value;
      const shown = value ? (type === "password" ? "•".repeat(value.length) : value) : el.placeholder || "";
      if (shown) {
        const ph = !value, pcs = ph ? getComputedStyle(el, "::placeholder") : cs;
        const left = b.x + px(cs.borderLeftWidth) + px(cs.paddingLeft) + (ph ? px(pcs.paddingLeft) : 0), right = b.x + b.w - px(cs.borderRightWidth) - px(cs.paddingRight);
        const lh = cs.lineHeight === "normal" ? px(cs.fontSize) * 1.25 : px(cs.lineHeight);
        const top = tag === "TEXTAREA" ? b.y + px(cs.borderTopWidth) + px(cs.paddingTop) : b.y + (b.h - lh) / 2;
        count++;
        n.kids.push({ k: "text", text: shown, color: rgba(pcs.color) || rgba(cs.color), font: Object.assign(font(cs), { lh }), x: left, y: top, w: Math.max(1, right - left), h: tag === "TEXTAREA" ? b.h - (top - b.y) : lh, lines: tag === "TEXTAREA" ? 2 : 1, input: true });
      }
      return n;
    }
    // A component shows what its shadow root holds, and what it was given where that has a <slot>, in the slot's style.
    const given = tag === "SLOT" ? el.assignedNodes() : [];
    for (const c of el.shadowRoot ? el.shadowRoot.childNodes : given.length ? given : el.childNodes) {
      if (c.nodeType === 3 && tag === "DETAILS" && !el.open) continue;
      if (c.nodeType === 3) n.kids.push(...[].concat(text(c, cs) || []).filter((t) => !off(t)));
      else if (c.nodeType === 1) { const k = visit(c); if (k && !(off(k) && !(k.kids && k.kids.length))) n.kids.push(k); }
    }
    const before = pseudo(el, cs, b, "before"), after = pseudo(el, cs, b, "after");
    // ::before lies over the plain children and under the positioned ones that follow it.
    if (before) { const i = n.kids.findIndex((k) => k.pos && k.pos !== "static"); n.kids.splice(i < 0 ? n.kids.length : i, 0, before); }
    if (after) n.kids.push(after);
    // Positioned children with a z-index come after the rest, as the browser paints them.
    n.kids.sort((a, b2) => (a.z || 0) - (b2.z || 0));
    return n;
  };
  const root = visit(document.body);
  const html = getComputedStyle(document.documentElement), body = getComputedStyle(document.body);
  return {
    title: document.title, url: location.href,
    w: W, h: Math.max(innerHeight, document.documentElement.scrollHeight),
    bg: rgba(body.backgroundColor) || rgba(html.backgroundColor) || [255, 255, 255, 1],
    root, cut, count,
  };
})()
