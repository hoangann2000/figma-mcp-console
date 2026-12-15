// Figma MCP Console — plugin main thread.
// Receives {id, command, params} from the Go bridge (relayed through ui.html),
// executes it against the Figma Plugin API, and replies {id, result|error}.

// themeColors puts figma-light / figma-dark on the UI's <html>, so the window
// follows the user's Figma theme.
figma.showUI(__html__, { width: 320, height: 120, themeColors: true });

// Tell the UI which file this plugin window runs in; the UI forwards it to
// the bridge on every (re)connect so calls can be routed per file when
// several files run the plugin at once. figma.fileKey needs
// enablePrivatePluginApi in the manifest, so the file name stays the fallback.
// readOnly rides along so AI sees it in list_files before it plans an edit;
// so does the diagram type the user picked in the style tab, if they picked one.
let pickedType = "";
const register = () =>
  figma.ui.postMessage({ register: { key: figma.fileKey || undefined, name: figma.root.name, read_only: readOnly, diagram_type: pickedType || undefined } });

// ---------- helpers ----------

function hexToRGB(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) throw new Error("invalid hex color: " + hex + " (expected #RRGGBB)");
  const v = parseInt(m[1], 16);
  return { r: ((v >> 16) & 255) / 255, g: ((v >> 8) & 255) / 255, b: (v & 255) / 255 };
}

async function node(id) {
  const n = await figma.getNodeByIdAsync(id);
  if (!n) throw new Error("node not found: " + id);
  return n;
}

// Pages are addressed by id or name. With documentAccess "dynamic-page" a
// page's children are unreachable until it is loaded, so load it here.
async function resolvePage(ref) {
  const want = String(ref);
  const lower = want.toLowerCase();
  const pages = figma.root.children;
  let p = pages.find((x) => x.id === want) || pages.find((x) => x.name.toLowerCase() === lower);
  if (!p) {
    const partial = pages.filter((x) => x.name.toLowerCase().indexOf(lower) !== -1);
    if (partial.length > 1) {
      throw new Error("page " + ref + " is ambiguous: " + partial.map((x) => x.name).join(", "));
    }
    p = partial[0];
  }
  if (!p) throw new Error("page not found: " + ref + " (see list_pages)");
  await p.loadAsync();
  return p;
}

// Figma stacks newly combined variants on top of each other and never grows
// the set to fit them, so the extras are invisible and clipped. Lay them out.
function arrangeVariants(set) {
  if (set.layoutMode && set.layoutMode !== "NONE") return;
  const gap = 32;
  let y = 0;
  let w = 0;
  for (const v of set.children) {
    v.x = 0;
    v.y = y;
    y += v.height + gap;
    w = Math.max(w, v.width);
  }
  if (y > 0) set.resize(Math.max(w, 1), Math.max(y - gap, 1));
}

// Mutating commands accept one node_id or many node_ids so a bulk edit costs
// one call instead of one per node.
async function targets(params) {
  const ids = params.node_ids && params.node_ids.length
    ? params.node_ids
    : params.node_id ? [params.node_id] : [];
  if (!ids.length) throw new Error("node_id or node_ids is required");
  const out = [];
  for (const id of ids) out.push(await node(id));
  return out;
}

// Result of a mutating command. Echoing a full summary per node drowns the
// caller's context on a 50-node batch, so default to ids and let the caller
// ask for the rest with verbose.
function done(params, nodes, extra) {
  const list = Array.isArray(nodes) ? nodes : [nodes];
  const out = params.verbose
    ? { nodes: list.map(summarize) }
    : { ok: true, ids: list.map((n) => n.id) };
  return Object.assign(out, extra || {});
}

// Mixed values (figma.mixed) are Symbols, which postMessage cannot clone.
function val(x) {
  return x === figma.mixed ? "mixed" : x;
}

function rgbToHex(c) {
  const h = (v) => ("0" + Math.round(v * 255).toString(16)).slice(-2);
  return "#" + h(c.r) + h(c.g) + h(c.b);
}

// A full PaintObject is ~20 lines of JSON (17-digit float channels, complete
// gradientTransform); compact callers only ever need the color.
function paintBrief(p) {
  if (p.visible === false) return "hidden";
  if (p.type !== "SOLID") return p.type;
  const hex = rgbToHex(p.color);
  return p.opacity === undefined || p.opacity === 1 ? hex : hex + "@" + p.opacity;
}

// First visible solid fill as hex, for find_nodes' fill filter.
function solidFillHex(n) {
  if (!("fills" in n) || !Array.isArray(n.fills)) return null;
  for (const p of n.fills) {
    if (p.type === "SOLID" && p.visible !== false) return rgbToHex(p.color);
  }
  return null;
}

function summarize(n) {
  const s = { id: n.id, name: n.name, type: n.type };
  if (n.parent) s.parentId = n.parent.id;
  if ("x" in n) { s.x = n.x; s.y = n.y; }
  if ("width" in n) { s.width = n.width; s.height = n.height; }
  if (n.type === "TEXT") s.text = n.characters;
  return s;
}

// The file key needed to build share links. Development plugins only get
// figma.fileKey because the manifest sets enablePrivatePluginApi.
const fileKey = figma.fileKey || "";

// nodeLink builds a shareable figma.com URL that jumps straight to a node (the
// same link as Figma's "Copy link to selection"). Returns null when no file
// key is known yet, so callers simply omit the link.
function nodeLink(id) {
  if (!fileKey) return null;
  return (
    "https://www.figma.com/design/" +
    fileKey +
    "/" +
    encodeURIComponent(figma.root.name) +
    "?node-id=" +
    id.replace(/:/g, "-")
  );
}

// compact drops defaults (visible, full opacity, empty fills) and renders
// paints as hex: depth 1 on a 27-child frame is ~15k tokens otherwise.
// visibleOnly drops hidden layers (and their subtrees): QC scripts would
// otherwise report them as missing on the web.
function serialize(n, depth, compact, visibleOnly) {
  const s = summarize(n);
  if (compact) {
    for (const k of ["x", "y", "width", "height"]) {
      if (typeof s[k] === "number") s[k] = Math.round(s[k] * 100) / 100;
    }
  }
  if ("visible" in n && (!compact || !n.visible)) s.visible = n.visible;
  if ("opacity" in n && (!compact || n.opacity !== 1)) s.opacity = n.opacity;
  if ("fills" in n && Array.isArray(n.fills) && (!compact || n.fills.length)) {
    s.fills = compact ? n.fills.map(paintBrief) : n.fills;
  }
  if ("strokes" in n && n.strokes.length) {
    s.strokes = compact ? n.strokes.map(paintBrief) : n.strokes;
    if (!compact || val(n.strokeWeight) !== 1) s.strokeWeight = val(n.strokeWeight);
  }
  if ("effects" in n && n.effects.length) {
    s.effects = compact ? n.effects.map((e) => e.type) : n.effects;
  }
  if ("cornerRadius" in n && n.cornerRadius !== 0) s.cornerRadius = val(n.cornerRadius);
  if (n.type === "TEXT") {
    s.fontSize = val(n.fontSize);
    s.fontName = val(n.fontName);
  }
  if ("layoutMode" in n && n.layoutMode !== "NONE") {
    s.layoutMode = n.layoutMode;
    s.itemSpacing = n.itemSpacing;
    s.padding = {
      top: n.paddingTop, right: n.paddingRight,
      bottom: n.paddingBottom, left: n.paddingLeft,
    };
    s.primaryAxisAlignItems = n.primaryAxisAlignItems;
    s.counterAxisAlignItems = n.counterAxisAlignItems;
  }
  // Sizes auto layout computes (fill, hug) and layers pinned outside the flow,
  // so diff_design reports only what the designer set. FIXED is the default, left out.
  try {
    if (n.layoutSizingHorizontal && n.layoutSizingHorizontal !== "FIXED") s.layoutSizingHorizontal = n.layoutSizingHorizontal;
    if (n.layoutSizingVertical && n.layoutSizingVertical !== "FIXED") s.layoutSizingVertical = n.layoutSizingVertical;
    if (n.layoutPositioning === "ABSOLUTE") s.layoutPositioning = "ABSOLUTE";
  } catch (e) {}
  // Designer notes and variant values; each getter can throw on node types or
  // plans that lack it, which must not sink the whole tree.
  try {
    if ("annotations" in n && n.annotations.length) {
      s.annotations = n.annotations.map((a) => ({
        label: a.labelMarkdown || a.label || "",
        properties: (a.properties || []).map((p) => p.type),
      }));
    }
  } catch (e) {}
  try {
    if ((n.type === "INSTANCE" || n.type === "COMPONENT") && n.variantProperties) {
      s.variant = n.variantProperties;
    }
  } catch (e) {}
  if (n.type === "COMPONENT_SET") {
    const opts = variantOptions(n);
    if (opts) s.variantOptions = opts;
  }
  // Dashed vs solid borders, and the tokens/styles behind the raw values: ids
  // here, swapped for names by resolveRefs once the (sync) walk is done.
  if ("dashPattern" in n && n.dashPattern.length) s.dashPattern = n.dashPattern;
  try {
    if (n.boundVariables && Object.keys(n.boundVariables).length) s.boundVariables = Object.assign({}, n.boundVariables); // a copy: resolveRefs rewrites it
  } catch (e) {}
  for (const k of STYLE_KEYS) {
    if (k in n && typeof n[k] === "string" && n[k]) s[k] = n[k];
  }
  // Text mixing fonts, sizes or colors (one bold word, a red asterisk) reads
  // as "mixed" above; list the runs so nothing hides behind it.
  if (n.type === "TEXT" && [n.fontName, n.fontSize, n.fills, n.textDecoration].includes(figma.mixed)) {
    try {
      s.segments = n.getStyledTextSegments(["fontName", "fontSize", "fills", "textDecoration"]).map((g) => {
        const seg = { text: g.characters, font: g.fontName.family + " " + g.fontName.style, size: g.fontSize, fill: g.fills.map(paintBrief).join(", ") };
        if (g.textDecoration !== "NONE") seg.decoration = g.textDecoration;
        return seg;
      });
    } catch (e) {}
  }
  if ("children" in n) {
    const kids = visibleOnly ? n.children.filter((c) => c.visible !== false) : n.children;
    if (!compact || kids.length) {
      s.childCount = kids.length;
      if (depth > 0) s.children = kids.map((c) => serialize(c, depth - 1, compact, visibleOnly));
    }
  }
  return s;
}

const STYLE_KEYS = ["fillStyleId", "strokeStyleId", "textStyleId", "effectStyleId"];

// Replace variable and style ids in a serialized tree with their names
// ("color/primary/500", "Heading/H1"), so a reader can match them to tokens.
async function resolveRefs(root) {
  const cache = new Map();
  const name = async (id, style) => {
    if (!cache.has(id)) {
      let x = null;
      try {
        x = style ? await figma.getStyleByIdAsync(id) : await figma.variables.getVariableByIdAsync(id);
      } catch (e) {}
      cache.set(id, x ? x.name : id);
    }
    return cache.get(id);
  };
  const alias = async (v) =>
    Array.isArray(v) ? Promise.all(v.map(alias)) : v && v.type === "VARIABLE_ALIAS" ? name(v.id) : v;
  const walk = async (s) => {
    if (s.boundVariables) {
      for (const k of Object.keys(s.boundVariables)) s.boundVariables[k] = await alias(s.boundVariables[k]);
    }
    for (const k of STYLE_KEYS) {
      if (s[k]) {
        s[k.slice(0, -2)] = await name(s[k], true); // fillStyleId -> fillStyle
        delete s[k];
      }
    }
    if (s.children) for (const c of s.children) await walk(c);
  };
  await walk(root);
  return root;
}

// {property: [values]} for a component set's variant properties, or null.
function variantOptions(set) {
  try {
    const out = {};
    for (const [k, d] of Object.entries(set.componentPropertyDefinitions)) {
      if (d.type === "VARIANT") out[k.replace(/#.*$/, "")] = d.variantOptions || [];
    }
    return Object.keys(out).length ? out : null;
  } catch (e) {
    return null;
  }
}

async function parentOf(params) {
  if (params.parent_id) {
    const p = await node(params.parent_id);
    if (!("appendChild" in p)) throw new Error("node " + params.parent_id + " cannot have children");
    return p;
  }
  return figma.currentPage;
}

// Builds a GradientPaint; the transform rotates the gradient around the
// node's center by `angle` degrees (0 = left-to-right).
function buildGradient(g) {
  const stops = (g.stops || []).map((s) => {
    const c = hexToRGB(s.color);
    return {
      position: s.position,
      color: { r: c.r, g: c.g, b: c.b, a: s.opacity === undefined || s.opacity === null ? 1 : s.opacity },
    };
  });
  if (stops.length < 2) throw new Error("gradient needs at least 2 stops");
  const rad = ((g.angle || 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return {
    type: (g.type || "LINEAR").toUpperCase() === "RADIAL" ? "GRADIENT_RADIAL" : "GRADIENT_LINEAR",
    gradientTransform: [
      [cos, sin, 0.5 - 0.5 * cos - 0.5 * sin],
      [-sin, cos, 0.5 + 0.5 * sin - 0.5 * cos],
    ],
    gradientStops: stops,
  };
}

// COLOR variables take {r,g,b,a}; accept hex strings for convenience.
function variableValue(v, value) {
  if (v.resolvedType === "COLOR" && typeof value === "string") {
    const c = hexToRGB(value);
    return { r: c.r, g: c.g, b: c.b, a: 1 };
  }
  return value;
}

function buildEffects(list) {
  return (list || []).map((e) => {
    const type = e.type;
    if (type === "LAYER_BLUR" || type === "BACKGROUND_BLUR") {
      return { type, radius: e.radius || 0, visible: true };
    }
    if (type !== "DROP_SHADOW" && type !== "INNER_SHADOW") {
      throw new Error("unsupported effect type: " + type);
    }
    const color = hexToRGB(e.color || "#000000");
    color.a = e.color_opacity === undefined ? 0.25 : e.color_opacity;
    return {
      type,
      color,
      offset: { x: e.offset_x || 0, y: e.offset_y || 0 },
      radius: e.radius || 0,
      spread: e.spread || 0,
      visible: true,
      blendMode: "NORMAL",
    };
  });
}

function applyShapeParams(n, params) {
  n.x = params.x || 0;
  n.y = params.y || 0;
  if (params.width > 0 && params.height > 0) n.resize(params.width, params.height);
  if (params.name) n.name = params.name;
  if (params.fill_color && params.fill_color !== "none") {
    n.fills = [{ type: "SOLID", color: hexToRGB(params.fill_color) }];
  }
}

// Optional extras find_nodes can attach per node, so callers can filter on
// style without a get_design_context round-trip per hit.
const FIELD_GETTERS = {
  fills: (n) => ("fills" in n && Array.isArray(n.fills) ? n.fills.map(paintBrief) : undefined),
  strokes: (n) => ("strokes" in n && Array.isArray(n.strokes) && n.strokes.length ? n.strokes.map(paintBrief) : undefined),
  fontSize: (n) => (n.type === "TEXT" ? val(n.fontSize) : undefined),
  fontName: (n) => (n.type === "TEXT" ? val(n.fontName) : undefined),
  cornerRadius: (n) => ("cornerRadius" in n ? val(n.cornerRadius) : undefined),
  effects: (n) => ("effects" in n && n.effects.length ? n.effects.map((e) => e.type) : undefined),
  opacity: (n) => ("opacity" in n ? n.opacity : undefined),
  characters: (n) => (n.type === "TEXT" ? n.characters : undefined),
};

// ---------- prototyping ----------

const TRIGGERS = ["ON_CLICK", "ON_HOVER", "ON_PRESS", "ON_DRAG"];
const NAVIGATIONS = ["NAVIGATE", "SWAP", "OVERLAY", "BACK", "CLOSE"];
// Directional transitions carry a direction; the rest only easing/duration.
const DIRECTIONAL_TRANSITIONS = ["MOVE_IN", "MOVE_OUT", "PUSH", "SLIDE_IN", "SLIDE_OUT"];
const SIMPLE_TRANSITIONS = ["DISSOLVE", "SMART_ANIMATE", "SCROLL_ANIMATE"];

function buildTransition(item) {
  const type = (item.transition || "").toUpperCase();
  if (!type || type === "NONE" || type === "INSTANT") return null;
  const directional = DIRECTIONAL_TRANSITIONS.indexOf(type) !== -1;
  if (!directional && SIMPLE_TRANSITIONS.indexOf(type) === -1) {
    throw new Error(
      "unsupported transition: " + type + " (use " +
      SIMPLE_TRANSITIONS.concat(DIRECTIONAL_TRANSITIONS).join(", ") + ")",
    );
  }
  const t = {
    type,
    easing: { type: (item.easing || "EASE_OUT").toUpperCase() },
    duration: item.duration === undefined || item.duration === null ? 0.3 : item.duration,
  };
  if (directional) {
    t.direction = (item.direction || "LEFT").toUpperCase();
    t.matchLayers = false;
  }
  return t;
}

async function buildReaction(item) {
  const trigger = (item.trigger || "ON_CLICK").toUpperCase();
  if (TRIGGERS.indexOf(trigger) === -1) {
    throw new Error("unsupported trigger: " + trigger + " (use " + TRIGGERS.join(", ") + ")");
  }
  const navigation = (item.navigation || "NAVIGATE").toUpperCase();
  if (NAVIGATIONS.indexOf(navigation) === -1) {
    throw new Error("unsupported navigation: " + navigation + " (use " + NAVIGATIONS.join(", ") + ")");
  }
  const needsDestination = navigation !== "BACK" && navigation !== "CLOSE";
  if (needsDestination && !item.destination_id) {
    throw new Error("destination_id is required for " + navigation + "; only BACK and CLOSE take none");
  }
  // BACK and CLOSE are action types of their own, not navigations of a NODE
  // action; sending them as a navigation fails validation.
  if (!needsDestination) {
    return { trigger: { type: trigger }, actions: [{ type: navigation }] };
  }
  // Resolve the destination here so a stale id fails by name, not as an
  // opaque setReactionsAsync rejection.
  await node(item.destination_id);
  return {
    trigger: { type: trigger },
    actions: [{
      type: "NODE",
      destinationId: item.destination_id,
      navigation,
      transition: buildTransition(item),
      preserveScrollPosition: false,
    }],
  };
}

// The page owning a node; flowStartingPoints lives on the page, which is not
// necessarily the open one.
function pageOf(n) {
  while (n && n.type !== "PAGE") n = n.parent;
  if (!n) throw new Error("node is not on a page");
  return n;
}


// Right of everything already on the page, top-aligned with it.
function placeInFreeSpace(n, page) {
  const others = page.children.filter((c) => c !== n && "width" in c);
  if (!others.length) return;
  n.x = Math.max.apply(null, others.map((c) => c.x + c.width)) + 100;
  n.y = Math.min.apply(null, others.map((c) => c.y));
}

// A frame redrawn bigger in place pushes aside what stood next to it: whatever began beyond its old right edge, level
// with it, moves right by as much as it grew; whatever began below its old bottom, under it, moves down. The gaps
// between them stay as they were.
function makeRoom(frame, was) {
  const parent = frame.parent;
  if (!parent || !parent.children) return;
  const dw = frame.width - was.w, dh = frame.height - was.h, others = parent.children.filter((c) => c !== frame && "width" in c && !c.removed);
  const across = (c, a0, a1, b0, b1) => c[a0] < b1 && c[a0] + c[a1] > b0;
  if (dw > 0) for (const c of others) if (c.x >= was.x + was.w - 1 && across(c, "y", "height", frame.y, frame.y + frame.height)) c.x += dw;
  if (dh > 0) for (const c of others) if (c.y >= was.y + was.h - 1 && across(c, "x", "width", frame.x, frame.x + frame.width)) c.y += dh;
}

// ---------- diagrams ----------

// Layered layout of a flow, in pure numbers so it can be tested without
// Figma. nodes: [{id, w, h, diamond}], edges: [{from, to, labelW, labelH}].
// Returns a box per node, a polyline per edge (the arrow sits on its last
// point), where each edge's label goes, and the total size. It is worked out
// left to right; down = true gives the same flow from top to bottom.
// pull: a box nothing leads into sits in the column just before the boxes it leads to, not in the first one (ERD tables).
function layoutFlow(nodes, edges, gap, down, pull) {
  if (down) {
    // Top to bottom is the same layout turned a quarter: swap the two axes going in and coming out.
    const t = layoutFlow(nodes.map((n) => Object.assign({}, n, { w: n.h, h: n.w })), edges.map((e) => Object.assign({}, e, { labelW: e.labelH, labelH: e.labelW })), gap, false, pull);
    return {
      width: t.height, height: t.width,
      boxes: t.boxes.map((b) => ({ x: b.y, y: b.x, w: b.h, h: b.w })),
      edges: t.edges.map((e) => ({ kind: e.kind, points: e.points.map((q) => [q[1], q[0]]), label: { x: e.label.y, y: e.label.x } })),
    };
  }
  const g = gap || 1, GAP_Y = Math.round(32 * g), GAP_X = Math.round(72 * g), LANE = 24, LANE0 = 28, CHANNEL = 12, TIP = 10;
  const at = new Map(nodes.map((n, i) => [n.id, i]));
  const E = edges.map((e) => ({ u: at.get(e.from), v: at.get(e.to), lw: e.labelW || 0, lh: e.labelH || 0 }));
  const out = nodes.map(() => []), inn = nodes.map(() => []);
  for (const e of E) { out[e.u].push(e); inn[e.v].push(e); }

  // An edge that closes a loop must not rank the flow: it goes around the bottom.
  const seen = nodes.map(() => 0), order = [];
  const visit = (u) => {
    seen[u] = 1;
    order.push(u);
    for (const e of out[u]) {
      if (seen[e.v] === 1) e.kind = "bottom";
      else if (!seen[e.v]) visit(e.v);
    }
    seen[u] = 2;
  };
  nodes.forEach((n, u) => seen[u] || visit(u));

  // Column = the longest way there. An edge to the next column runs straight
  // across the gap; one that skips columns goes over the top, clear of the boxes between.
  const rank = nodes.map(() => -1);
  const rankOf = (v) => {
    if (rank[v] < 0) rank[v] = inn[v].reduce((r, e) => (e.kind ? r : Math.max(r, rankOf(e.u) + 1)), 0);
    return rank[v];
  };
  nodes.forEach((n, v) => rankOf(v));
  if (pull) {
    const sources = nodes.map((n, v) => v).filter((v) => !inn[v].some((e) => !e.kind) && out[v].some((e) => !e.kind));
    for (const v of sources.sort((a, b) => rank[b] - rank[a])) rank[v] = Math.max(rank[v], Math.min(...out[v].filter((e) => !e.kind).map((e) => rank[e.v])) - 1);
  }
  for (const e of E) if (!e.kind) e.kind = rank[e.v] - rank[e.u] === 1 ? "direct" : "top";
  const layers = [];
  for (const u of order) (layers[rank[u]] = layers[rank[u]] || []).push(u);
  const direct = (e) => e.kind === "direct";
  const prev = (u) => inn[u].filter(direct).map((e) => e.u), next = (u) => out[u].filter(direct).map((e) => e.v);
  const mean = (list, f, fallback) => (list.length ? list.reduce((a, b) => a + f(b), 0) / list.length : fallback);

  // Order inside a column: next to the boxes it connects to, to cut crossings.
  const pos = nodes.map(() => 0);
  const index = () => layers.forEach((l) => l.forEach((u, k) => (pos[u] = k)));
  const sortBy = (l, near) => {
    const key = new Map(l.map((u) => [u, mean(near(u), (w) => pos[w], pos[u])]));
    l.sort((a, b) => key.get(a) - key.get(b));
    index();
  };
  index();
  for (let k = 0; k < 2; k++) {
    for (let r = 1; r < layers.length; r++) sortBy(layers[r], prev);
    for (let r = layers.length - 2; r >= 0; r--) sortBy(layers[r], next);
  }

  // Height in a column: level with what it connects to. Pushing overlaps down
  // and pushing them up both keep the boxes apart, so their average does too,
  // and it leaves a parent centered on its children.
  const y = nodes.map(() => 0);
  for (const l of layers) l.reduce((t, u) => ((y[u] = t), t + nodes[u].h + GAP_Y), 0);
  const mid = (u) => y[u] + nodes[u].h / 2;
  const settle = (l, near) => {
    const want = l.map((u) => mean(near(u), mid, mid(u)) - nodes[u].h / 2);
    const down = want.slice(), up = want.slice();
    for (let k = 1; k < l.length; k++) down[k] = Math.max(down[k], down[k - 1] + nodes[l[k - 1]].h + GAP_Y);
    for (let k = l.length - 2; k >= 0; k--) up[k] = Math.min(up[k], up[k + 1] - nodes[l[k]].h - GAP_Y);
    l.forEach((u, k) => (y[u] = (down[k] + up[k]) / 2));
  };
  for (let r = 1; r < layers.length; r++) settle(layers[r], prev);
  for (let r = layers.length - 2; r >= 0; r--) settle(layers[r], next);
  for (let r = 1; r < layers.length; r++) settle(layers[r], prev);
  // A decision's first answer goes straight on: its box moves level with the decision, and the boxes beside it make room.
  nodes.forEach((n, u) => {
    const first = out[u][0];
    if (!n.diamond || out[u].length !== 2 || !direct(first)) return;
    const l = layers[rank[first.v]], k = l.indexOf(first.v);
    y[first.v] = mid(u) - nodes[first.v].h / 2;
    for (let j = k + 1; j < l.length; j++) y[l[j]] = Math.max(y[l[j]], y[l[j - 1]] + nodes[l[j - 1]].h + GAP_Y);
    for (let j = k - 1; j >= 0; j--) y[l[j]] = Math.min(y[l[j]], y[l[j + 1]] - nodes[l[j]].h - GAP_Y);
  });

  // An edge that skips columns to a box lower than where it starts goes under the boxes instead of over them:
  // over the top it would have to come down through the lines into the boxes above its own.
  for (const e of E) if (e.kind === "top" && mid(e.v) > mid(e.u) + 1) e.kind = "under";

  // Every edge leaves a box on its right and enters on its left, and the
  // edges on one side share it evenly: over-the-top ones uppermost, loops
  // lowest, the rest ordered by where they lead.
  const bias = { top: -1e6, direct: 0, under: 1e6, bottom: 1e6 };
  const share = (list, key, u, set) => list.slice().sort((a, c) => key(a) - key(c))
    .forEach((e, k) => set(e, y[u] + (nodes[u].h * (k + 1)) / (list.length + 1)));
  nodes.forEach((n, u) => {
    share(out[u], (e) => bias[e.kind] + mid(e.v), u, (e, py) => (e.sy = py));
    share(inn[u], (e) => bias[e.kind] + mid(e.u), u, (e, py) => (e.ty = py));
  });
  // The branches of a decision leave from its tips, the way a flowchart is
  // read: up, straight on, down. Up and down turn right in the free strip
  // between two boxes of the column (TIP is under half of GAP_Y, so the strip
  // below one diamond and the strip above the next never share a line).
  nodes.forEach((n, u) => {
    const branches = out[u].slice().sort((a, c) => a.sy - c.sy);
    if (!n.diamond || branches.length < 2 || branches.length > 3) return;
    // Of two, the one listed first (the main answer) goes straight on; the other turns off at the tip on its side.
    const ahead = branches.length === 2 ? branches.indexOf(out[u][0]) : 1;
    branches.forEach((e, k) => {
      const tip = k === ahead ? 0 : k < ahead ? -1 : 1;
      e.sy = mid(u) + tip * (n.h / 2 + TIP);
      if (tip) e.tip = y[u] + (tip < 0 ? 0 : n.h);
    });
  });
  // Straighten: an edge to the next column moves its two ends to one height
  // where both boxes allow it. Loops and over-the-top edges have no height to
  // match, so they pack against the top or bottom of the side and leave the
  // middle to the edges that do. A side with a label on it needs room for the
  // label between two lines; the entering side has no labels and packs tighter.
  const EDGE = 8;
  const straighten = (u, list, mine, theirs, gap) => {
    const mids = list.filter(direct).sort((a, c) => a[theirs] - c[theirs]);
    if (!mids.length) return; // only loops here: the even split already centres them
    const tops = list.filter((e) => e.kind === "top").sort((a, c) => a[mine] - c[mine]);
    const bots = list.filter((e) => e.kind === "bottom" || e.kind === "under").sort((a, c) => a[mine] - c[mine]);
    // Into a diamond, an edge aims near the left tip: further up or down it would end on a slope.
    const inset = nodes[u].diamond && mine === "ty" ? nodes[u].h / 3 : EDGE;
    const lo = y[u] + inset + tops.length * gap, hi = y[u] + nodes[u].h - inset - bots.length * gap;
    const at = mids.map((e) => e[theirs]);
    for (let k = 0; k < at.length; k++) at[k] = Math.max(at[k], k ? at[k - 1] + gap : lo);
    for (let k = at.length - 1; k >= 0; k--) at[k] = Math.min(at[k], k < at.length - 1 ? at[k + 1] - gap : hi);
    if (at[0] < lo - 0.5) return; // too many for this side: keep the even split
    tops.forEach((e, k) => (e[mine] = y[u] + EDGE + k * gap));
    bots.forEach((e, k) => (e[mine] = y[u] + nodes[u].h - EDGE - (bots.length - 1 - k) * gap));
    mids.forEach((e, k) => (e[mine] = at[k]));
  };
  for (let round = 0; round < 3; round++) {
    nodes.forEach((n, u) => {
      // Two labels one above the other need a label's height between their lines; one label needs half of it.
      const labels = out[u].filter((e) => e.lw).length;
      if (!out[u].some((e) => e.tip !== undefined)) straighten(u, out[u], "sy", "ty", labels > 1 ? 20 : labels ? 14 : 12);
      straighten(u, inn[u], "ty", "sy", 12);
    });
  }
  for (const e of E) if (direct(e) && e.tip === undefined && Math.abs(e.sy - e.ty) < 6) e.ty = e.sy; // near-level is drawn level, not with a 3px jog
  // A branch from a tip whose box lies beyond the tip runs out to that box's level and straight in: one bend, no jog,
  // unless a box above or below the decision is in the way.
  for (const e of E) {
    if (!direct(e) || e.tip === undefined || !(e.sy < e.tip ? e.ty < e.tip - 4 : e.ty > e.tip + 4)) continue;
    if (!layers[rank[e.u]].some((w) => w !== e.u && e.ty > y[w] - 4 && e.ty < y[w] + nodes[w].h + 4)) e.sy = e.ty;
  }

  // Vertical runs live in the gaps between columns, never inside one, so no
  // line crosses a box. Gap g is left of column g; the last is the right margin.
  // Each run gets its own channel: leaving loops first, entering ones last.
  const gaps = layers.concat([0]).map(() => ({ label: 0, n: 0 }));
  // A label starts beside its box. On a branch from a diamond's tip it starts
  // at the tip instead, over the diamond's own half, and so needs little or no gap.
  const overhang = (e) => (!e.lw ? 0 : e.tip === undefined ? e.lw : Math.max(0, e.lw - nodes[e.u].w / 2));
  for (const e of E) gaps[rank[e.u] + 1].label = Math.max(gaps[rank[e.u] + 1].label, overhang(e));
  for (const e of E) if (!direct(e)) e.c1 = gaps[rank[e.u] + 1].n++;
  for (const e of E.filter(direct).sort((a, c) => a.sy - c.sy)) if (e.sy !== e.ty) e.c1 = gaps[rank[e.u] + 1].n++;
  for (const e of E) if (!direct(e)) e.c2 = gaps[rank[e.v]].n++;
  const colW = layers.map((l) => Math.max.apply(null, l.map((u) => nodes[u].w)));
  const room = (g) => (g.label ? g.label + 16 : 0);
  const colX = [0];
  for (let r = 1; r < layers.length; r++) {
    colX.push(colX[r - 1] + colW[r - 1] + Math.max(GAP_X, room(gaps[r]) + CHANNEL * (gaps[r].n + 1) + 20));
  }
  const channel = (g, k) => (g ? colX[g - 1] + colW[g - 1] + room(gaps[g]) : -CHANNEL * (gaps[0].n + 1) - 12) + CHANNEL * (k + 1);
  const box = nodes.map((n, u) => ({ x: colX[rank[u]] + (colW[rank[u]] - n.w) / 2, y: y[u], w: n.w, h: n.h }));
  // Where a level line meets the outline: a diamond narrows away from its middle.
  const sideX = (u, py, dir) => {
    const b = box[u], reach = nodes[u].diamond ? 1 - Math.abs((2 * (py - b.y)) / b.h - 1) : 1;
    return b.x + b.w / 2 + dir * (b.w / 2) * reach;
  };
  const top = Math.min.apply(null, y), bottom = Math.max.apply(null, nodes.map((n, u) => y[u] + n.h));
  // The shortest hop takes the nearest lane, so longer ones wrap around it.
  const lanes = { top: 0, bottom: 0 }, span = (e) => Math.abs(rank[e.u] - rank[e.v]);
  for (const e of E.slice().sort((a, c) => span(a) - span(c))) {
    const b = box[e.u], cx = b.x + b.w / 2, t = [sideX(e.v, e.ty, -1), e.ty];
    const s = e.tip === undefined ? [[sideX(e.u, e.sy, 1), e.sy]] : [[cx, e.tip], [cx, e.sy]];
    if (direct(e)) {
      const c = e.c1 === undefined ? null : channel(rank[e.v], e.c1);
      e.points = c === null ? s.concat([t]) : s.concat([[c, e.sy], [c, e.ty], t]);
    } else {
      const c1 = channel(rank[e.u] + 1, e.c1), c2 = channel(rank[e.v], e.c2);
      const lane = e.kind === "top" ? top - LANE0 - LANE * lanes.top++ : bottom + LANE0 + LANE * lanes.bottom++;
      e.points = s.concat([[c1, e.sy], [c1, lane], [c2, lane], [c2, e.ty], t]);
    }
    e.label = { x: (e.tip === undefined ? b.x + b.w : cx) + 8, y: e.sy - e.lh / 2 };
  }

  // Shift everything so the drawing starts at 0,0, on whole pixels.
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const grow = (x, y2) => { minX = Math.min(minX, x); minY = Math.min(minY, y2); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y2); };
  for (const b of box) { grow(b.x, b.y); grow(b.x + b.w, b.y + b.h); }
  for (const e of E) {
    for (const p of e.points) grow(p[0], p[1]);
    if (e.lw) { grow(e.label.x, e.label.y); grow(e.label.x + e.lw, e.label.y + e.lh); }
  }
  const px = (v) => Math.round(v - minX), py = (v) => Math.round(v - minY);
  return {
    width: px(maxX), height: py(maxY),
    boxes: box.map((b) => ({ x: px(b.x), y: py(b.y), w: b.w, h: b.h })),
    edges: E.map((e) => ({ kind: e.kind, points: e.points.map((p) => [px(p[0]), py(p[1])]), label: { x: px(e.label.x), y: py(e.label.y) } })),
  };
}

// The looks a diagram can be drawn in. The same list as internal/tools/styles.json
// (a test compares them): the server needs it for callers that name a style,
// the plugin for the style tab, which works with no server connected.
const DIAGRAM_PRESETS = [
  {"id": "clean", "name": "Clean", "def": {"font": "Inter", "bg": "#FFFFFF", "line": "#59636E", "back": "#818B98", "label": "#59636E", "title": "#1F2328", "pillStroke": "#D1D9E0", "lineWeight": 1.5, "tones": {"main": {"fill": "#DDF4FF", "stroke": "#0969DA"}, "error": {"fill": "#FFEBE9", "stroke": "#D1242F"}, "warning": {"fill": "#FFF8C5", "stroke": "#9A6700"}}, "kinds": {"start": {"fill": "#1F2328", "text": "#FFFFFF", "radius": 999}, "end": {"fill": "#FFFFFF", "text": "#1F2328", "stroke": "#1F2328", "weight": 2, "radius": 999}, "step": {"fill": "#FFFFFF", "text": "#1F2328", "stroke": "#818B98", "weight": 1, "radius": 8}, "decision": {"fill": "#F6F8FA", "text": "#1F2328", "stroke": "#59636E", "weight": 1, "radius": 4}}}},
  {"id": "mono", "name": "Mono", "def": {"font": "Inter", "bg": "#FFFFFF", "line": "#3D3D3D", "back": "#6E6E6E", "label": "#6E6E6E", "title": "#111111", "pillStroke": "#D9D9D9", "lineWeight": 1.5, "tones": {"main": {"fill": "#F2F2F2", "stroke": "#111111", "weight": 2}, "error": {"fill": "#D9D9D9", "stroke": "#111111"}, "warning": {"fill": "#F2F2F2", "stroke": "#6E6E6E"}}, "kinds": {"start": {"fill": "#111111", "text": "#FFFFFF", "radius": 999}, "end": {"fill": "#FFFFFF", "text": "#111111", "stroke": "#111111", "weight": 2, "radius": 999}, "step": {"fill": "#FFFFFF", "text": "#111111", "stroke": "#3D3D3D", "weight": 1, "radius": 2}, "decision": {"fill": "#FFFFFF", "text": "#111111", "stroke": "#3D3D3D", "weight": 1, "radius": 0}}}},
  {"id": "pastel", "name": "Pastel", "def": {"font": "Inter", "bg": "#FFFDF8", "line": "#475569", "back": "#64748B", "label": "#475569", "title": "#0F172A", "pillStroke": "#E2E8F0", "lineWeight": 1.5, "tones": {"main": {"fill": "#DBEAFE", "stroke": "#2563EB"}, "error": {"fill": "#FEE2E2", "stroke": "#DC2626"}, "warning": {"fill": "#FEF3C7", "stroke": "#B45309"}}, "kinds": {"start": {"fill": "#DCFCE7", "text": "#14532D", "stroke": "#15803D", "weight": 1.5, "radius": 999}, "end": {"fill": "#DCFCE7", "text": "#14532D", "stroke": "#15803D", "weight": 2.5, "radius": 999}, "step": {"fill": "#FFFFFF", "text": "#0F172A", "stroke": "#64748B", "weight": 1, "radius": 12}, "decision": {"fill": "#F1F5F9", "text": "#0F172A", "stroke": "#475569", "weight": 1, "radius": 6}}}},
  {"id": "dark", "name": "Dark", "def": {"font": "Inter", "bg": "#0D1117", "line": "#9198A1", "back": "#656C76", "label": "#9198A1", "title": "#F0F6FC", "pillStroke": "#3D444D", "lineWeight": 1.5, "tones": {"main": {"fill": "#12233D", "stroke": "#4493F8", "text": "#F0F6FC"}, "error": {"fill": "#2E1A1E", "stroke": "#F85149", "text": "#F0F6FC"}, "warning": {"fill": "#2B2317", "stroke": "#D29922", "text": "#F0F6FC"}}, "kinds": {"start": {"fill": "#F0F6FC", "text": "#0D1117", "radius": 999}, "end": {"fill": "#0D1117", "text": "#F0F6FC", "stroke": "#F0F6FC", "weight": 2, "radius": 999}, "step": {"fill": "#151B23", "text": "#F0F6FC", "stroke": "#656C76", "weight": 1, "radius": 8}, "decision": {"fill": "#151B23", "text": "#F0F6FC", "stroke": "#9198A1", "weight": 1, "radius": 4}}}},
  {"id": "contrast", "name": "High contrast", "def": {"font": "Inter", "bg": "#FFFFFF", "line": "#000000", "back": "#4D4D4D", "label": "#000000", "title": "#000000", "pillStroke": "#000000", "lineWeight": 2, "tones": {"main": {"fill": "#D6EAF5", "stroke": "#0072B2"}, "error": {"fill": "#FBE3D3", "stroke": "#D55E00"}, "warning": {"fill": "#F0E442", "stroke": "#000000"}}, "kinds": {"start": {"fill": "#000000", "text": "#FFFFFF", "radius": 999}, "end": {"fill": "#FFFFFF", "text": "#000000", "stroke": "#000000", "weight": 3, "radius": 999}, "step": {"fill": "#FFFFFF", "text": "#000000", "stroke": "#000000", "weight": 2, "radius": 4}, "decision": {"fill": "#FFFFFF", "text": "#000000", "stroke": "#000000", "weight": 2, "radius": 2}}}}
];
const DIAGRAM_STYLE = DIAGRAM_PRESETS[0].def;

// What the style tab can change on top of a preset.
const STYLE_OPTS = {
  size: { s: 0.9, m: 1, l: 1.15 },
  corner: { square: 2, soft: 10, round: 18 },
  line: { thin: 1, medium: 1.5, bold: 2.5 },
  spacing: { tight: 0.75, normal: 1, airy: 1.35 },
  lanes: { plain: 0, colour: 1 },
};
const STYLE_COLORS = ["main", "error", "warning", "decision", "normal"];
const HEX6 = /^#[0-9a-fA-F]{6}$/;

// UML's start dot and end bullseye are solid and dark: a look whose start is a pale pill with an outline (pastel) gives its outline.
const dotColor = (S) => S.kinds.start.stroke || S.kinds.start.fill || S.line;
function mixHex(a, b, t) {
  const x = hexToRGB(a), y = hexToRGB(b);
  return "#" + ["r", "g", "b"].map((k) => Math.round((x[k] * t + y[k] * (1 - t)) * 255).toString(16).padStart(2, "0")).join("").toUpperCase();
}

// One colour per mind map branch (GitHub Primer's scale, its dark-mode steps on a dark background), each kept at
// 3 : 1 or more against the background (WCAG 1.4.11). A look without colour (mono) gets none: its branches stay grey.
const BRANCH_HUES = { light: ["#0969DA", "#BC4C00", "#1A7F37", "#8250DF", "#BF3989", "#1B7C83"], dark: ["#4493F8", "#DB6D28", "#3FB950", "#AB7DF8", "#DB61A2", "#39C5CF"] };
function branchHues(S) {
  const main = hexToRGB((S.tones.main || {}).stroke || S.line), bg = hexToRGB(S.bg);
  if (Math.abs(main.r - main.g) < 0.02 && Math.abs(main.g - main.b) < 0.02) return [];
  return BRANCH_HUES[luminance(bg) < 0.2 ? "dark" : "light"].map((h) => {
    for (let t = 0.9; contrastRatio(hexToRGB(h), bg) < 3 && t > 0; t -= 0.1) h = mixHex(h, S.title, t);
    return h;
  });
}

// Each type's standard shape for its ordinary node, over the look's: ISO 5807 draws a process as a rectangle, UML a
// state or an action with rounded corners, BPMN a task rounded; an ERD table, a lifeline head and a page are near square.
// A look sets the colours; corners the user picked in the style tab win over these.
const TYPE_CORNER = { userflow: 4, activity: 12, bpmn: 10, state: 12, erd: 4, sequence: 2, sitemap: 2 };
function lookFor(type, S) {
  if (!S || !S.kinds || TYPE_CORNER[type] === undefined || (S.customKeys || []).includes("corner")) return S;
  return Object.assign({}, S, { kinds: Object.assign({}, S.kinds, { step: Object.assign({}, S.kinds.step, { radius: TYPE_CORNER[type] }) }) });
}

// Keeps only what the style tab may store: the choice comes from the window.
function cleanStyleChoice(c) {
  const out = {}, u = (c && c.custom) || {}, custom = {};
  if (c && DIAGRAM_PRESETS.some((p) => p.id === c.preset)) out.preset = c.preset;
  for (const k in STYLE_OPTS) if (STYLE_OPTS[k][u[k]] !== undefined) custom[k] = u[k];
  if (typeof u.font === "string" && u.font.trim() && u.font !== "auto") custom.font = u.font.trim().slice(0, 100);
  const colors = {};
  for (const k of STYLE_COLORS) if (u.colors && HEX6.test(u.colors[k] || "")) colors[k] = u.colors[k].toUpperCase();
  if (Object.keys(colors).length) custom.colors = colors;
  if (Object.keys(custom).length) out.custom = custom;
  return out;
}

// The colours and sizes to draw with for a choice made in the style tab: its
// preset, with each customised value laid over it.
function resolveDiagramStyle(choice) {
  const c = cleanStyleChoice(choice), u = c.custom || {};
  const preset = DIAGRAM_PRESETS.find((p) => p.id === c.preset) || DIAGRAM_PRESETS[0];
  const d = JSON.parse(JSON.stringify(preset.def));
  d.id = preset.id;
  if (u.font) { d.font = u.font; d.fontFixed = true; }
  if (u.size) d.scale = STYLE_OPTS.size[u.size];
  if (u.spacing) d.gap = STYLE_OPTS.spacing[u.spacing];
  if (u.lanes === "colour") d.laneColors = true;
  if (u.corner) d.kinds.step.radius = STYLE_OPTS.corner[u.corner];
  if (u.line) {
    d.lineWeight = STYLE_OPTS.line[u.line];
    d.kinds.step.weight = d.kinds.decision.weight = u.line === "bold" ? 2 : 1;
  }
  const col = u.colors || {}, tint = (hex) => mixHex(hex, d.bg, 0.14);
  for (const k of ["main", "error", "warning"]) if (col[k]) d.tones[k] = { fill: tint(col[k]), stroke: col[k] };
  if (col.decision) Object.assign(d.kinds.decision, { fill: tint(col.decision), stroke: col.decision });
  if (col.normal) {
    const c0 = hexToRGB(col.normal), dark = 0.299 * c0.r + 0.587 * c0.g + 0.114 * c0.b < 0.55;
    Object.assign(d.kinds.step, { fill: col.normal, text: dark ? "#FFFFFF" : "#101828" });
  }
  if (c.custom) { d.custom = true; d.customKeys = Object.keys(u); }
  return d;
}

// The style tab's choice, kept per user on this computer like the theme.
let diagramChoice = {};
const choiceReady = figma.clientStorage.getAsync("diagramStyle").then((c) => { diagramChoice = cleanStyleChoice(c); }, () => {});
const chosenStyle = () => (diagramChoice.preset || diagramChoice.custom ? resolveDiagramStyle(diagramChoice) : null);

// Fonts to write a diagram in. A preset's font has no Japanese letters, so
// labels with kana or kanji get a Japanese font unless the user fixed one.
// Weights are matched to what the family really has ("SemiBold" / "Semi Bold").
const JP_FONTS = ["Noto Sans JP", "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Yu Gothic", "Meiryo"];
async function diagramFonts(S, texts) {
  let all = [];
  try { all = await figma.listAvailableFontsAsync(); } catch (e) {} // then: the preset font, as named
  const stylesOf = (family) => all.filter((f) => f.fontName.family === family).map((f) => f.fontName.style);
  let family = S.font;
  if (!S.fontFixed && texts.some((t) => /[\u3040-\u30ff\u3400-\u9fff\uff66-\uff9f]/.test(t))) family = JP_FONTS.find((f) => stylesOf(f).length) || family;
  const have = stylesOf(family), norm = (x) => x.toLowerCase().replace(/\s/g, "");
  const pick = (want) => ({ family, style: want.map((w) => have.find((h) => norm(h) === norm(w))).find(Boolean) || have[0] || want[0] });
  return { text: pick(["Medium", "Regular"]), label: pick(["Regular", "Medium"]), title: pick(["Semi Bold", "Bold", "Medium", "Regular"]) };
}

// Checks a diagram before anything is drawn, so a bad one leaves no half-made frame.
function checkDiagram(params) {
  const type = params.type || "userflow", T = DIAGRAM_TYPES[type];
  if (!T) throw new Error('type "' + type + '" is not known; use ' + Object.keys(DIAGRAM_TYPES).join(", "));
  const nodes = params.nodes || [], edges = params.edges || [];
  if (!nodes.length) throw new Error("nodes is required: at least one {id, label}");
  if (nodes.length > 200) throw new Error("too many nodes (" + nodes.length + "); split the flow into diagrams of at most 200");
  const ids = new Set();
  for (const n of nodes) {
    if (!n.id || (!n.label && !(DOT_TYPES[type] && DOT_KINDS[n.kind]) && !(type === "screenflow" && n.screen))) throw new Error("every node needs an id and a label" + (type === "screenflow" ? ", or a screen" : ""));
    if (ids.has(n.id)) throw new Error('node id "' + n.id + '" is used twice');
    if (n.kind && !T.kinds.includes(n.kind)) throw new Error('node "' + n.id + '" has kind "' + n.kind + '"; ' + (T.kinds.length ? "in a " + type + " diagram use " + T.kinds.join(", ") : "a " + type + " diagram has no kinds, leave it out"));
    if (n.tone && !DIAGRAM_STYLE.tones[n.tone]) throw new Error('node "' + n.id + '" has tone "' + n.tone + '"; use ' + Object.keys(DIAGRAM_STYLE.tones).join(", ") + ", or leave it out");
    ids.add(n.id);
  }
  for (const e of edges) {
    for (const end of [e.from, e.to]) if (!ids.has(end)) throw new Error('edge ' + e.from + " → " + e.to + ' names "' + end + '", which is not a node id');
  }
  checkDiagramType(type, nodes, edges);
  return { type, nodes, edges };
}

// Holes in the flow itself, for the caller to take back to whoever owns the
// flow. They are about the model, not the drawing: nothing here is fixed by
// moving a box.
function diagramWarnings(nodes, edges) {
  const w = [], name = (n) => '"' + n.label + '"';
  const outs = (n) => edges.filter((e) => e.from === n.id), ins = (n) => edges.filter((e) => e.to === n.id && e.from !== n.id);
  for (const n of nodes) {
    const kind = n.kind || "step", o = outs(n);
    if (kind === "decision") {
      if (o.length < 2) w.push("Decision " + name(n) + " has " + o.length + " way" + (o.length === 1 ? "" : "s") + " out; a question needs at least two answers");
      else if (o.some((e) => !e.label)) w.push("Decision " + name(n) + " has a branch with no label, so the reader cannot tell which answer it is");
    } else if (kind === "end") {
      if (o.length) w.push("End " + name(n) + " has an arrow leaving it");
    } else if (!o.length) w.push(name(n) + " leads nowhere: where does the user go next, or is it an end?");
    if (kind !== "start" && !ins(n).length && n !== nodes[0]) w.push(name(n) + " cannot be reached: no arrow points at it");
  }
  if (!nodes.some((n) => n.kind === "start")) w.push("No start: mark where the user enters the flow");
  if (!nodes.some((n) => n.kind === "end")) w.push("No end: mark where the flow is finished");
  return w;
}

// The model behind create_diagram, from whichever form the caller used.
function diagramSpec(params) {
  let p = params;
  if (params.mermaid) {
    if ((params.nodes && params.nodes.length) || (params.edges && params.edges.length)) throw new Error("pass either mermaid or nodes and edges, not both");
    // The diagram's first word says what it is; a flowchart can be drawn as a userflow or an activity.
    const head = mermaidKind(params.mermaid), flow = head === "flowchart", type = params.type || (flow ? "userflow" : head);
    const ok = flow ? type === "userflow" || type === "activity" : type === head;
    if (!MERMAID_READ[head] || !ok) throw new Error("mermaid is read as a flowchart (userflow, activity), sequenceDiagram (sequence), stateDiagram (state) or erDiagram (erd); this one starts with " + (head || "nothing known") + (params.type ? ", not a " + params.type : ""));
    p = Object.assign({}, params, { type }, MERMAID_READ[head](params.mermaid));
  }
  // tone "none" is how an update takes a tone away again
  p = Object.assign({}, p, { nodes: (p.nodes || []).map((n) => (n.tone === "none" ? Object.assign({}, n, { tone: undefined }) : n)) });
  const { type, nodes, edges } = checkDiagram(p);
  // style_def comes from the server: the look the caller or the user chose, as the colours to draw with
  if (p.direction && p.direction !== "down" && p.direction !== "right") throw new Error('direction "' + p.direction + '" is not known; use down or right');
  const fragments = checkFragments(type, p.fragments || [], edges), notation = p.notation || "";
  if (notation && !(NOTATIONS[type] || []).includes(notation)) throw new Error('notation "' + notation + '" is not known for ' + type + (NOTATIONS[type] ? "; use " + NOTATIONS[type].join(", ") : ": only erd and architecture have notations"));
  return { type, title: p.title || "", nodes, edges, fragments, notation, notes: p.notes || [], style: p.style_def || null, direction: p.direction || p.mermaidDirection || "" };
}

// The drawing conventions a type can follow. erd: crow's feet (default), UML multiplicities written at the ends, or
// architecture: plain, or the C4 model's colours.
const NOTATIONS = { erd: ["crowsfoot", "uml"], architecture: ["plain", "c4"] };

// A sequence diagram's combined fragments (UML 2.5 §17.6): a box round a run of messages, its operator in the corner.
// first and last are message indexes (0-based, inclusive); else starts another operand at a message, with its guard.
const FRAGMENT_KINDS = ["alt", "opt", "loop", "par", "break", "critical"];
function checkFragments(type, list, edges) {
  if (!list.length) return [];
  if (type !== "sequence") throw new Error("fragments belong to a sequence diagram; a " + type + " diagram has none");
  const out = list.map((f, i) => {
    const name = 'fragment ' + i + ' (' + (f.kind || "?") + ')';
    if (!FRAGMENT_KINDS.includes(f.kind)) throw new Error(name + ": kind is one of " + FRAGMENT_KINDS.join(", "));
    if (!(Number.isInteger(f.first) && Number.isInteger(f.last) && f.first >= 0 && f.last >= f.first && f.last < edges.length))
      throw new Error(name + ": first and last are message indexes, 0 to " + (edges.length - 1) + ", first not after last");
    const ops = (f.else || []).map((o) => {
      if (!(Number.isInteger(o.at) && o.at > f.first && o.at <= f.last)) throw new Error(name + ": an else starts at a message inside the fragment, after its first (" + (f.first + 1) + " to " + f.last + ")");
      return o.label ? { at: o.at, label: o.label } : { at: o.at };
    }).sort((a, b) => a.at - b.at);
    const g = { kind: f.kind, first: f.first, last: f.last };
    if (f.label) g.label = f.label;
    if (ops.length) g.else = ops;
    return g;
  });
  // Two fragments either nest or stay apart: one cannot start inside another and end outside it.
  for (const a of out) for (const b of out) if (a !== b && a.first < b.first && b.first <= a.last && b.last > a.last)
    throw new Error("fragments " + a.kind + " (" + a.first + "-" + a.last + ") and " + b.kind + " (" + b.first + "-" + b.last + ") overlap; one must lie inside the other or after it");
  return out;
}

// Reads a Mermaid flowchart into nodes and edges. It takes what a flow needs
// (boxes, questions, ends, arrows with labels) and reports every line it
// could not read instead of dropping it; colours and layout hints are skipped,
// since the drawing has its own.
function parseMermaidFlow(source) {
  const ID = "[\\w\\u00C0-\\uFFFF]+";
  const nodeRe = new RegExp("\\s*(" + ID + ")\\s*(?:\\(\\[([^\\]]*)\\]\\)|\\(\\(([^)]*)\\)\\)|\\[\\[([^\\]]*)\\]\\]|\\[([^\\]]*)\\]|\\{([^}]*)\\}|\\(([^)]*)\\))?(?::::([\\w-]+))?", "y");
  const edgeRe = /\s*(?:(?:-->|---|-\.->|==>|--o|--x)|(?:--|-\.|==)\s*([^|>]*?)\s*(?:-->|\.->|==>))\s*(?:\|([^|]*)\|)?/y;
  const clean = (t) => t.trim().replace(/^"(.*)"$/, "$1").replace(/<br\s*\/?>/gi, " ").trim();
  const nodes = new Map(), edges = [], notes = [];
  const readNode = (line, at) => {
    nodeRe.lastIndex = at;
    const m = nodeRe.exec(line);
    if (!m) return null;
    const label = [m[2], m[3], m[4], m[5], m[6], m[7]].find((t) => t !== undefined);
    const n = nodes.get(m[1]) || { id: m[1], label: m[1] };
    if (label !== undefined) {
      n.label = clean(label) || m[1];
      n.shape = m[6] !== undefined ? "decision" : m[2] !== undefined || m[3] !== undefined ? "terminal" : "step";
    }
    if (m[8] && DIAGRAM_STYLE.tones[m[8]]) n.tone = m[8];
    nodes.set(m[1], n);
    return { id: m[1], end: nodeRe.lastIndex };
  };
  source.split("\n").forEach((whole, i) => whole.replace(/%%.*$/, "").split(";").forEach((raw) => {
    const line = raw.trim();
    if (!line || /^(flowchart|graph|classDef|style|linkStyle|subgraph|end|direction|click)\b/.test(line)) return;
    const cls = /^class\s+([^\s].*?)\s+([\w-]+)$/.exec(line);
    if (cls) {
      if (DIAGRAM_STYLE.tones[cls[2]]) for (const id of cls[1].split(",")) if (nodes.has(id.trim())) nodes.get(id.trim()).tone = cls[2];
      return;
    }
    let from = readNode(line, 0), at = from ? from.end : 0;
    while (from) {
      edgeRe.lastIndex = at;
      const e = edgeRe.exec(line);
      if (!e || e[0].trim() === "") break;
      const to = readNode(line, edgeRe.lastIndex);
      if (!to) break;
      const label = clean(e[2] || e[1] || "");
      edges.push(label ? { from: from.id, to: to.id, label } : { from: from.id, to: to.id });
      from = to;
      at = to.end;
    }
    if (!from || line.slice(at).trim()) notes.push("Mermaid line " + (i + 1) + " was not understood and is not in the drawing: " + line);
  }));
  // Mermaid has one rounded shape for both ends of a flow: which end it is shows in the arrows.
  const list = Array.from(nodes.values()).map((n) => {
    // One the flow leaves from is a start, also when a later step loops back to it.
    const kind = n.shape === "decision" ? "decision" : n.shape !== "terminal" ? "step" : edges.some((e) => e.from === n.id) ? "start" : "end";
    return n.tone ? { id: n.id, label: n.label, kind, tone: n.tone } : { id: n.id, label: n.label, kind };
  });
  // The flowchart's own direction is kept, unless the caller asks for one.
  const dir = /^\s*(?:flowchart|graph)\s+(TD|TB|BT|LR|RL)\b/m.exec(source);
  return { nodes: list, edges, notes, mermaidDirection: dir ? (dir[1] === "LR" || dir[1] === "RL" ? "right" : "down") : "" };
}

// The kind of a Mermaid diagram, from its first line that is not a comment or a front-matter block.
function mermaidKind(source) {
  const line = source.replace(/^\s*---[\s\S]*?\n---\s*\n/, "").split("\n").map((l) => l.replace(/%%.*$/, "").trim()).find(Boolean) || "";
  const w = (/^[\w-]+/.exec(line) || [""])[0];
  // A flowchart pasted without its first line still reads as one: it starts with an arrow between two boxes.
  return w === "flowchart" || w === "graph" || (/--|==|-\./.test(line) && !/^[A-Za-z]+Diagram/.test(w)) ? "flowchart" : w === "sequenceDiagram" ? "sequence" : /^stateDiagram/.test(w) ? "state" : w === "erDiagram" ? "erd" : w;
}
const MERMAID_READ = { flowchart: (s) => parseMermaidFlow(s), sequence: (s) => parseMermaidSequence(s), state: (s) => parseMermaidState(s), erd: (s) => parseMermaidER(s) };
// The lines of a Mermaid source with what every reader skips taken out: comments, the header, the front matter.
const mermaidLines = (source) => source.replace(/^\s*---[\s\S]*?\n---\s*\n/, "").split("\n").map((l, i) => ({ i: i + 1, line: l.replace(/%%.*$/, "").trim() })).filter((x) => x.line).slice(1);
const unquote = (t) => (t || "").trim().replace(/^"(.*)"$/, "$1").replace(/<br\s*\/?>/gi, " ").trim();

// A Mermaid sequenceDiagram: participants and actors in order, messages top to bottom. A dashed arrow (-->>, --), --x)
// is an answer. alt, opt, loop, par, break and critical become fragments; rect and box only colour, and are skipped.
function parseMermaidSequence(source) {
  const nodes = new Map(), edges = [], notes = [], fragments = [], open = [];
  const who = (id, label, kind) => {
    const n = nodes.get(id) || { id, label: id };
    if (label) n.label = label;
    if (kind === "actor") n.kind = "actor";
    nodes.set(id, n);
    return id;
  };
  for (const { i, line } of mermaidLines(source)) {
    let m;
    if ((m = /^(participant|actor)\s+(.+?)(?:\s+as\s+(.+))?$/.exec(line))) { who(m[2].trim(), unquote(m[3]), m[1]); continue; }
    if ((m = /^([^\s:+\-<>]+?)\s*(--?>>|--?>|--?x|--?\)|<<--?>>)\s*([+-]?)\s*([^\s:+\-]+?)\s*(?::\s*(.*))?$/.exec(line))) {
      const e = { from: who(m[1]), to: who(m[4]), label: unquote(m[5]) };
      if (!e.label) delete e.label;
      if (m[2].startsWith("--")) e.kind = "reply";
      else if (m[2] === "-)") e.kind = "async";
      edges.push(e);
      continue;
    }
    if ((m = /^(alt|opt|loop|par|critical|break|rect|box)\b\s*(.*)$/.exec(line))) {
      open.push(FRAGMENT_KINDS.includes(m[1]) ? { kind: m[1], label: unquote(m[2]), first: edges.length, else: [], line: i } : { line: i });
      continue;
    }
    if ((m = /^(else|and|option)\b\s*(.*)$/.exec(line))) {
      const f = open[open.length - 1];
      if (f && f.kind) f.else.push({ at: edges.length, label: unquote(m[2]) });
      else notes.push("Mermaid line " + i + " has " + m[1] + " outside alt, par or critical and is skipped");
      continue;
    }
    if (/^end\b/.test(line)) {
      const f = open.pop();
      if (f && f.kind) {
        const g = { kind: f.kind, first: f.first, last: edges.length - 1 };
        if (f.label) g.label = f.label;
        const ops = f.else.filter((o) => o.at > f.first && o.at < edges.length).map((o) => (o.label ? o : { at: o.at }));
        if (ops.length) g.else = ops;
        if (g.last >= g.first) fragments.push(g);
        else notes.push("The " + f.kind + " block at Mermaid line " + f.line + " holds no message and is not drawn");
      }
      continue;
    }
    if (/^(autonumber|activate|deactivate|title|create|destroy|links?)\b/.test(line)) continue;
    if (/^note\b/i.test(line)) { notes.push("Mermaid line " + i + " is a note, which a sequence diagram here does not draw: " + line); continue; }
    notes.push("Mermaid line " + i + " was not understood and is not in the drawing: " + line);
  }
  if (open.length) notes.push("A block opened at Mermaid line " + open[open.length - 1].line + " has no end and is not drawn");
  // Outer fragments first, so a frame is drawn under the ones inside it.
  fragments.sort((a, b) => a.first - b.first || b.last - a.last);
  return { nodes: Array.from(nodes.values()), edges, notes, fragments };
}

// A Mermaid stateDiagram: [*] is the start where it leads out and the end where it is led into. A state inside a
// composite state is drawn beside the others, and a note says so.
function parseMermaidState(source) {
  const nodes = new Map(), edges = [], notes = [], nested = [];
  let depth = 0, dir = "";
  const state = (id) => {
    if (id === "[*]") return null;
    if (!nodes.has(id)) nodes.set(id, { id, label: id });
    return id;
  };
  for (const { i, line } of mermaidLines(source)) {
    let m;
    if ((m = /^direction\s+(TB|TD|BT|LR|RL)$/.exec(line))) { if (!depth) dir = /LR|RL/.test(m[1]) ? "right" : "down"; continue; }
    if ((m = /^state\s+"([^"]*)"\s+as\s+(\S+?)\s*(\{)?$/.exec(line))) { state(m[2]); nodes.get(m[2]).label = m[1]; if (m[3]) { depth++; nested.push(m[2]); } continue; }
    if ((m = /^state\s+(\S+?)\s*(<<\w+>>)?\s*(\{)?$/.exec(line))) { state(m[1]); if (m[3]) { depth++; nested.push(m[1]); } continue; }
    if (line === "}") { depth = Math.max(0, depth - 1); continue; }
    if ((m = /^(\[\*\]|[^\s:-]+)\s*-->\s*(\[\*\]|[^\s:]+)\s*(?::\s*(.*))?$/.exec(line))) {
      const from = m[1] === "[*]" ? (nodes.has("__start") || nodes.set("__start", { id: "__start", kind: "start" }), "__start") : state(m[1]);
      const to = m[2] === "[*]" ? (nodes.has("__end") || nodes.set("__end", { id: "__end", kind: "end" }), "__end") : state(m[2]);
      edges.push(m[3] ? { from, to, label: m[3].trim() } : { from, to });
      continue;
    }
    if ((m = /^([^\s:]+)\s*:\s*(.+)$/.exec(line))) { state(m[1]); nodes.get(m[1]).label = m[2].trim(); continue; }
    if (/^(note|end note|classDef|class|style|click|---)\b/.test(line) || line === "--") continue;
    notes.push("Mermaid line " + i + " was not understood and is not in the drawing: " + line);
  }
  if (nested.length) notes.push("Composite state" + (nested.length > 1 ? "s " : " ") + nested.join(", ") + " is drawn as a plain state, with the states inside it beside it");
  // The start first and the end last, so the drawing reads from one to the other.
  const list = Array.from(nodes.values()).sort((a, b) => (a.kind === "start" ? -1 : b.kind === "start" ? 1 : a.kind === "end" ? 1 : b.kind === "end" ? -1 : 0));
  return { nodes: list, edges, notes, mermaidDirection: dir };
}

// A Mermaid erDiagram: entities with their attributes, and relations whose crow's feet become the cardinality.
const ER_LEFT = { "||": "1", "|o": "0..1", "o|": "0..1", "}|": "1..N", "|{": "1..N", "}o": "0..N", "o{": "0..N" };
function parseMermaidER(source) {
  const nodes = new Map(), edges = [], notes = [];
  let open = null;
  const table = (id, label) => {
    if (!nodes.has(id)) nodes.set(id, { id, label: id, fields: [] });
    if (label) nodes.get(id).label = label;
    return nodes.get(id);
  };
  const name = (t) => { const m = /^([\w-]+|"[^"]+")(?:\[([^\]]+)\])?$/.exec(t.trim()); return m && { id: unquote(m[1]), label: m[2] && unquote(m[2]) }; };
  for (const { i, line } of mermaidLines(source)) {
    let m;
    if (open) {
      if (line === "}") { open = null; continue; }
      if ((m = /^([\w(),\[\]-]+)\s+([\w-]+)((?:\s+(?:PK|FK|UK)\s*,?)*)\s*(?:"[^"]*")?$/.exec(line))) {
        const f = { name: m[2], type: m[1] }, keys = m[3].toUpperCase();
        if (/PK/.test(keys)) f.key = "pk"; else if (/FK/.test(keys)) f.key = "fk";
        open.fields.push(f);
      } else notes.push("Mermaid line " + i + " is not an attribute (type name PK|FK) and is not in the drawing: " + line);
      continue;
    }
    if ((m = /^(.+?)\s*\{$/.exec(line)) && name(m[1])) { const n = name(m[1]); open = table(n.id, n.label); continue; }
    if ((m = /^(\S+)\s+([|}o][|o])(--|\.\.)([|o][|{o])\s+(\S+)\s*(?::\s*(.*))?$/.exec(line)) && name(m[1]) && name(m[5])) {
      const a = name(m[1]), b = name(m[5]), words = unquote(m[6]);
      table(a.id, a.label);
      table(b.id, b.label);
      edges.push(Object.assign({ from: a.id, to: b.id, label: ER_LEFT[m[2]] + " : " + ER_LEFT[m[4]] + (words ? " " + words : "") }, m[3] === ".." ? { kind: "non-identifying" } : null));
      continue;
    }
    if ((m = /^([\w-]+)$/.exec(line))) { table(m[1]); continue; }
    if (/^(direction|style|classDef|class)\b/.test(line)) continue;
    notes.push("Mermaid line " + i + " was not understood and is not in the drawing: " + line);
  }
  return { nodes: Array.from(nodes.values()).map((n) => (n.fields.length ? n : { id: n.id, label: n.label })), edges, notes };
}

// What a diagram frame remembers about its flow. Text the user retyped on
// the canvas wins over what was stored: the picture is what they approved.
async function loadDiagram(frame) {
  let d = null;
  try {
    d = JSON.parse(frame.getPluginData("diagram"));
  } catch (e) {}
  if (!d || !d.nodes) throw new Error("node " + frame.id + ' is not a diagram drawn by create_diagram (pass the frame id it returned)');
  if (d.scene) return retyped(frame, { type: d.type, title: d.title || "", nodes: d.nodes, edges: d.edges, fragments: d.fragments || [], notation: d.notation || "", style: d.style || null, direction: d.direction || "" }, d.nodeLayers || (d.layers && d.layers.nodes) || {});
  const shown = async (id, fallback) => {
    const layer = id ? await figma.getNodeByIdAsync(id) : null;
    const t = layer && layer.children && layer.children.find((c) => c.type === "TEXT");
    return t && t.characters ? t.characters : fallback;
  };
  const nodes = [], edges = [];
  for (const n of d.nodes) {
    const one = { id: n.id, label: await shown(n.node, n.label), kind: n.kind };
    if (n.tone) one.tone = n.tone;
    nodes.push(one);
  }
  for (const e of d.edges) {
    const label = await shown(e.labelNode, e.label);
    edges.push(label ? { from: e.from, to: e.to, label } : { from: e.from, to: e.to });
  }
  // A flow drawn before directions existed ran left to right, and keeps doing so.
  return { type: d.type || "userflow", title: d.title || "", nodes, edges, style: d.style || null, direction: d.direction === undefined ? "right" : d.direction };
}

// Wording the user retyped on the canvas, taken into the model so a redraw keeps it. Each text layer is named after
// what was drawn, and Figma leaves a name alone when the words change: a name that differs from the words is an edit.
// A text inside a node's group belongs to that node; the rest (title, lane and tier names, line labels, guards) is
// matched by its old wording across the diagram. «include» and [guard] are matched without their marks.
async function retyped(frame, d, nodeLayers) {
  const owner = new Map(Object.keys(nodeLayers).map((id) => [nodeLayers[id], id])), edits = [];
  const walk = (n, who) => {
    const mine = owner.has(n.id) ? owner.get(n.id) : who;
    if (n.type === "TEXT" && n.name && n.characters !== undefined && n.characters !== n.name && n.characters.trim()) edits.push({ node: mine, from: n.name, to: n.characters });
    for (const c of n.children || []) walk(c, mine);
  };
  for (const c of frame.children || []) walk(c, null);
  if (!edits.length) return d;
  const swap = (v, from, to) => {
    if (typeof v !== "string" || !v) return v;
    if (v === from) return to;
    for (const [a, b] of [["«", "»"], ["[", "]"]]) {
      if (from.startsWith(a) && from.endsWith(b) && v === from.slice(a.length, -b.length)) return to.replace(new RegExp("^\\" + a + "|\\" + b + "$", "g"), "").trim();
    }
    // An ERD line shows only the words after its cardinality.
    return v.endsWith(" " + from) && erdEnds(v) ? v.slice(0, v.length - from.length) + to : v;
  };
  const nodes = d.nodes.map((n) => Object.assign({}, n, n.fields ? { fields: n.fields.map((f) => Object.assign({}, f)) } : null)), edges = d.edges.map((e) => Object.assign({}, e));
  const fragments = (d.fragments || []).map((f) => Object.assign({}, f, f.else ? { else: f.else.map((o) => Object.assign({}, o)) } : null));
  let title = d.title;
  for (const { node, from, to } of edits) {
    if (node) {
      const n = nodes.find((x) => x.id === node);
      if (!n) continue;
      if (n.label === undefined && n.screen) n.label = to; // a screen named after its frame, renamed on the canvas
      for (const key of ["label", "note"]) n[key] = swap(n[key], from, to);
      for (const f of n.fields || []) for (const key of ["name", "type", "text"]) f[key] = swap(f[key], from, to);
    } else {
      title = swap(title, from, to);
      for (const n of nodes) for (const key of ["group", "pool"]) n[key] = swap(n[key], from, to);
      for (const e of edges) e.label = swap(e.label, from, to);
      for (const f of fragments) { f.label = swap(f.label, from, to); for (const o of f.else || []) o.label = swap(o.label, from, to); }
    }
  }
  const clean = (o) => { for (const k in o) if (o[k] === undefined) delete o[k]; return o; };
  return Object.assign({}, d, { title, nodes: nodes.map(clean), edges: edges.map(clean), fragments: fragments.map(clean) });
}

// Draws a checked flow into frame, which is empty: new, or cleared for a redraw.
async function drawDiagram(frame, spec) {
  const scene = DIAGRAM_TYPES[spec.type].scene && DIAGRAM_TYPES[spec.type].scene(spec);
  if (scene) return drawScene(frame, spec, scene);
  const { nodes, edges, title } = spec;
  const S = lookFor(spec.type, spec.style && spec.style.kinds && spec.style.tones ? spec.style : DIAGRAM_STYLE), PAD = 40;
  const fonts = await diagramFonts(S, nodes.map((n) => n.label).concat(edges.map((e) => e.label || ""), title));
  for (const k in fonts) await figma.loadFontAsync(fonts[k]);
  const px = (n) => Math.round(n * (S.scale || 1));
  const solid = (hex) => [{ type: "SOLID", color: hexToRGB(hex) }];
  const text = (chars, font, size, color, maxWidth) => {
    const t = figma.createText();
    t.fontName = font;
    t.fontSize = size;
    t.characters = chars;
    t.fills = solid(color);
    if (maxWidth && t.width > maxWidth) {
      t.textAlignHorizontal = "CENTER";
      t.textAutoResize = "HEIGHT";
      t.resize(maxWidth, t.height);
    }
    return t;
  };
  frame.name = title || DIAGRAM_TYPES[spec.type].name;
  frame.fills = solid(S.bg);
  frame.cornerRadius = 16;

  const down = flowsDown(spec);
  // UML's initial node (a filled dot) and final node (a bullseye), named beside it on the side no line uses:
  // before a start (lines leave after it), after an end (lines arrive before it). Lines meet the dot itself.
  const umlTerminal = (n, kind) => {
    const f = figma.createFrame(), dark = dotColor(S);
    f.name = n.label || kind;
    f.layoutMode = down ? "VERTICAL" : "HORIZONTAL";
    f.primaryAxisSizingMode = f.counterAxisSizingMode = "AUTO";
    f.counterAxisAlignItems = "CENTER";
    f.itemSpacing = 6;
    f.fills = [];
    const dot = figma.createFrame();
    dot.name = kind === "start" ? "Initial" : "Final";
    dot.resize(24, 24);
    dot.fills = [];
    const ring = figma.createEllipse();
    ring.resize(24, 24);
    if (kind === "start") ring.fills = solid(dark);
    else {
      ring.fills = solid(S.bg);
      ring.strokes = solid(dark);
      ring.strokeWeight = 2;
      const core = figma.createEllipse();
      core.resize(12, 12);
      core.fills = solid(dark);
      dot.appendChild(ring);
      dot.appendChild(core);
      core.x = core.y = 6;
    }
    if (kind === "start") dot.appendChild(ring);
    const parts = n.label ? [text(n.label, fonts.text, px(12), S.label, px(160)), dot] : [dot];
    (kind === "start" ? parts : parts.reverse()).forEach((c) => f.appendChild(c));
    frame.appendChild(f);
    return f;
  };
  // Boxes first: the layout needs their real sizes, which only Figma knows.
  const degree = (id) => Math.max(edges.filter((e) => e.from === id).length, edges.filter((e) => e.to === id).length);
  const made = nodes.map((n) => {
    const kind = n.kind || "step", k = Object.assign({}, S.kinds[kind], kind === "step" || kind === "decision" ? S.tones[n.tone] : null);
    if (spec.type === "activity" && (kind === "start" || kind === "end")) return umlTerminal(n, kind);
    const label = text(n.label, fonts.text, px(14), k.text, px(200));
    const room = 18 * (degree(n.id) + 1); // every edge on a side gets its own spot, with space for a label
    const roomW = down ? room : 0, roomH = down ? 0 : room; // edges share the top and bottom when the flow runs down
    const f = figma.createFrame();
    f.name = n.label;
    f.layoutMode = "HORIZONTAL";
    f.primaryAxisSizingMode = f.counterAxisSizingMode = "AUTO"; // hug the text
    f.primaryAxisAlignItems = "CENTER";
    f.counterAxisAlignItems = "CENTER";
    if (kind === "decision") {
      // The text has to fit inside the diamond, which is half the area of its box.
      const h = Math.max(2 * label.height + 24, roomH), w = Math.max(96, roomW, Math.ceil(label.width / (1 - label.height / h)) + 16);
      f.primaryAxisSizingMode = "FIXED";
      f.counterAxisSizingMode = "FIXED";
      f.resize(w, h);
      f.fills = [];
      const d = figma.createPolygon();
      d.pointCount = 4;
      d.name = "Diamond";
      d.resize(w, h);
      d.fills = solid(k.fill);
      d.strokes = solid(k.stroke);
      d.cornerRadius = k.radius;
      f.appendChild(d);
      d.layoutPositioning = "ABSOLUTE";
      d.x = 0;
      d.y = 0;
      d.constraints = { horizontal: "SCALE", vertical: "SCALE" };
    } else {
      f.paddingLeft = f.paddingRight = 20;
      f.paddingTop = f.paddingBottom = 12;
      f.minWidth = Math.max(96, roomW);
      if (roomH) f.minHeight = roomH;
      f.fills = solid(k.fill);
      f.cornerRadius = k.radius;
      if (k.stroke) {
        f.strokes = solid(k.stroke);
        f.strokeWeight = k.weight;
      }
    }
    f.appendChild(label);
    frame.appendChild(f);
    return f;
  });
  // A label sits on its line, on a patch of background so the line does not run through the words.
  const labels = edges.map((e) => {
    if (!e.label) return null;
    const f = figma.createFrame();
    f.name = e.label;
    f.layoutMode = "HORIZONTAL";
    f.primaryAxisSizingMode = f.counterAxisSizingMode = "AUTO";
    f.paddingLeft = f.paddingRight = 8;
    f.paddingTop = f.paddingBottom = 2;
    f.cornerRadius = 999;
    f.fills = solid(S.bg);
    f.strokes = solid(S.pillStroke || "#EAECF0");
    f.appendChild(text(e.label, fonts.label, px(12), S.title));
    frame.appendChild(f);
    return f;
  });

  const lay = layoutFlow(
    nodes.map((n, i) => ({ id: n.id, w: made[i].width, h: made[i].height, diamond: n.kind === "decision" })),
    edges.map((e, i) => ({ from: e.from, to: e.to, labelW: labels[i] ? labels[i].width : 0, labelH: labels[i] ? labels[i].height : 0 })),
    S.gap, down,
  );
  let top = PAD, titleW = 0;
  if (title) {
    const t = text(title, fonts.title, px(18), S.title);
    frame.appendChild(t);
    t.x = PAD;
    t.y = PAD;
    top += t.height + 24;
    titleW = t.width;
  }
  made.forEach((f, i) => { f.x = PAD + lay.boxes[i].x; f.y = top + lay.boxes[i].y; });
  const lines = [];
  for (let i = 0; i < edges.length; i++) {
    const pts = lay.edges[i].points, x0 = Math.min.apply(null, pts.map((p) => p[0])), y0 = Math.min.apply(null, pts.map((p) => p[1]));
    const v = figma.createVector();
    v.name = edges[i].from + " → " + edges[i].to;
    frame.insertChild(0, v); // under the boxes and labels
    await v.setVectorNetworkAsync({
      vertices: pts.map((p, k) => ({ x: p[0] - x0, y: p[1] - y0, strokeCap: k === pts.length - 1 ? "ARROW_EQUILATERAL" : "NONE", cornerRadius: 0 })),
      segments: pts.slice(1).map((p, k) => ({ start: k, end: k + 1 })),
      regions: [],
    });
    v.x = PAD + x0;
    v.y = top + y0;
    // A way back is dashed and paler, so the way forward reads first; a way into an error is the error's colour.
    const back = lay.edges[i].kind === "bottom", target = nodes.find((n) => n.id === edges[i].to);
    v.strokes = solid(target.tone === "error" ? S.tones.error.stroke : back ? S.back : S.line);
    v.strokeWeight = S.lineWeight || 1.5;
    if (back) v.dashPattern = [6, 4];
    v.fills = [];
    lines.push(v);
    if (labels[i]) { labels[i].x = PAD + lay.edges[i].label.x; labels[i].y = top + lay.edges[i].label.y; }
  }
  frame.resize(Math.max(lay.width, titleW, 1) + 2 * PAD, lay.height + top + PAD); // a long title is not cut off
  // What connects to what, kept on the frame: the layers alone do not say it.
  frame.setPluginData("diagram", JSON.stringify({
    type: spec.type, title, style: spec.style, direction: spec.direction,
    nodes: nodes.map((n, i) => ({ id: n.id, label: n.label, kind: n.kind || "step", tone: n.tone || "", node: made[i].id })),
    edges: edges.map((e, i) => ({ from: e.from, to: e.to, label: e.label || "", node: lines[i].id, labelNode: labels[i] ? labels[i].id : "" })),
  }));
  const ids = {};
  nodes.forEach((n, i) => (ids[n.id] = made[i].id));
  const out = Object.assign(summarize(frame), { nodes: ids, edges: edges.length });
  const warnings = spec.notes.concat(diagramWarnings(nodes, edges));
  if (warnings.length) out.warnings = warnings;
  return out;
}

// ---------- more diagram types ----------
//
// Every type but the plain flow is laid out in numbers first: a "scene", a
// list of boxes, texts and lines with their positions. The scene functions
// never touch Figma (text sizes come from the measure function m), so they
// run in tests and can be drawn elsewhere; drawScene then paints one.

// What each type accepts. kinds: the node kinds it knows, the first being the
// default. scene: who lays it out (none: the flow layout of drawDiagram).
const DIAGRAM_TYPES = {
  userflow: { name: "Userflow", kinds: ["step", "start", "end", "decision"], down: true },
  activity: { name: "Activity", kinds: ["step", "start", "end", "decision"], down: true, scene: (d) => (d.nodes.some((n) => n.group) ? sceneLanes : null) },
  bpmn: { name: "BPMN", kinds: ["task", "user", "service", "send", "receive", "start", "end", "event", "gateway", "parallel"], scene: () => sceneLanes },
  state: { name: "State", kinds: ["step", "start", "end"], scene: () => sceneGraph },
  erd: { name: "ERD", kinds: [], scene: () => sceneGraph },
  sequence: { name: "Sequence", kinds: ["participant", "actor"], scene: () => sceneSequence },
  usecase: { name: "Use case", kinds: ["usecase", "actor"], scene: () => sceneUsecase },
  sitemap: { name: "Sitemap", kinds: [], tree: true, scene: () => sceneTree },
  mindmap: { name: "Mindmap", kinds: [], tree: true, scene: () => sceneTree },
  architecture: { name: "Architecture", kinds: ["service", "database", "user", "external"], scene: () => sceneTiers },
  screenflow: { name: "Screen flow", kinds: [], scene: () => sceneGraph },
};
// Flows read from top to bottom unless asked otherwise: a chain of checks stays one column wide.
const flowsDown = (spec) => (spec.direction ? spec.direction === "down" : !!DIAGRAM_TYPES[spec.type].down);
// Drawn as a dot or a symbol in these types, so they may go without a label.
const DOT_TYPES = { state: 1, bpmn: 1 }, DOT_KINDS = { start: 1, end: 1, event: 1, gateway: 1, parallel: 1 };

// A small example of every type: what the style tab previews and can draw on the canvas, and what the tests lay out.
const DIAGRAM_SAMPLES = {
  userflow: { title: "Sign in", nodes: [{ id: "s", label: "Open the app", kind: "start" }, { id: "form", label: "Sign-in form", tone: "main" }, { id: "ok", label: "Details correct?", kind: "decision" },
    { id: "err", label: "Show the error", tone: "error" }, { id: "e", label: "Home", kind: "end" }],
    edges: [{ from: "s", to: "form" }, { from: "form", to: "ok" }, { from: "ok", to: "e", label: "Yes" }, { from: "ok", to: "err", label: "No" }, { from: "err", to: "form", label: "Retry" }] },
  activity: { title: "Order handling", nodes: [
    { id: "s", label: "Order placed", kind: "start", group: "Customer" }, { id: "pay", label: "Pay", group: "Customer" },
    { id: "ok", label: "Payment ok?", kind: "decision", group: "Shop" }, { id: "pack", label: "Pack the order", group: "Shop", tone: "main" },
    { id: "ship", label: "Ship", group: "Carrier" }, { id: "e", label: "Delivered", kind: "end", group: "Customer" }],
    edges: [{ from: "s", to: "pay" }, { from: "pay", to: "ok" }, { from: "ok", to: "pack", label: "Yes" }, { from: "ok", to: "pay", label: "No" }, { from: "pack", to: "ship" }, { from: "ship", to: "e" }] },
  bpmn: { title: "Leave request", nodes: [
    { id: "s", kind: "start", label: "Request", group: "Employee" }, { id: "fill", kind: "user", label: "Fill in the form", group: "Employee" },
    { id: "gw", kind: "gateway", label: "More than 3 days?", group: "Manager" }, { id: "appr", kind: "user", label: "Approve", group: "Manager" }, { id: "hr", kind: "user", label: "HR review", note: "checks the balance", group: "HR" },
    { id: "join", kind: "gateway", group: "HR" }, { id: "mail", kind: "send", label: "Notify the employee", group: "HR" }, { id: "e", kind: "end", label: "Done", group: "Employee" }],
    edges: [{ from: "s", to: "fill" }, { from: "fill", to: "gw" }, { from: "gw", to: "appr", label: "No" }, { from: "gw", to: "hr", label: "Yes" }, { from: "appr", to: "join" }, { from: "hr", to: "join" }, { from: "join", to: "mail" }, { from: "mail", to: "e" }] },
  state: { title: "Order states", nodes: [{ id: "s", kind: "start" }, { id: "new", label: "New" }, { id: "paid", label: "Paid", tone: "main" }, { id: "sent", label: "Shipped" }, { id: "x", label: "Cancelled", tone: "error" }, { id: "e", kind: "end" }],
    edges: [{ from: "s", to: "new" }, { from: "new", to: "paid", label: "pay" }, { from: "new", to: "x", label: "cancel" }, { from: "paid", to: "sent", label: "ship" }, { from: "paid", to: "x", label: "refund" }, { from: "sent", to: "e" }, { from: "x", to: "e" }] },
  erd: { title: "Shop data", nodes: [
    { id: "user", label: "users", fields: [{ name: "id", type: "uuid", key: "pk" }, { name: "email", type: "varchar" }, { name: "created_at", type: "timestamp" }] },
    { id: "order", label: "orders", fields: [{ name: "id", type: "uuid", key: "pk" }, { name: "user_id", type: "uuid", key: "fk" }, { name: "total", type: "numeric" }] },
    { id: "item", label: "order_items", fields: [{ name: "id", type: "uuid", key: "pk" }, { name: "order_id", type: "uuid", key: "fk" }, { name: "product_id", type: "uuid", key: "fk" }, { name: "qty", type: "int" }] },
    { id: "product", label: "products", fields: [{ name: "id", type: "uuid", key: "pk" }, { name: "name", type: "varchar" }] }],
    edges: [{ from: "user", to: "order", label: "1 : 0..N" }, { from: "order", to: "item", label: "1 : 1..N" }, { from: "product", to: "item", label: "1 : 0..N" }] },
  sequence: { title: "Login", nodes: [{ id: "u", label: "User", kind: "actor" }, { id: "web", label: "Web app" }, { id: "api", label: "Auth API" }, { id: "db", label: "Database" }],
    edges: [{ from: "u", to: "web", label: "Enter email and password" }, { from: "web", to: "api", label: "POST /login" }, { from: "api", to: "db", label: "Find user" }, { from: "db", to: "api", label: "User row", kind: "reply" },
      { from: "api", to: "api", label: "Check password" }, { from: "api", to: "web", label: "Token", kind: "reply" }, { from: "web", to: "u", label: "Home page", kind: "reply" }] },
  usecase: { title: "Library", nodes: [{ id: "m", label: "Member", kind: "actor" }, { id: "l", label: "Librarian", kind: "actor" }, { id: "pay", label: "Payment service", kind: "actor" },
    { id: "search", label: "Search books" }, { id: "borrow", label: "Borrow a book" }, { id: "login", label: "Log in" }, { id: "fine", label: "Pay a fine" }, { id: "add", label: "Add a book" }],
    edges: [{ from: "m", to: "search" }, { from: "m", to: "borrow" }, { from: "m", to: "fine" }, { from: "l", to: "add" }, { from: "borrow", to: "login", label: "include" }, { from: "fine", to: "pay" }, { from: "fine", to: "borrow", label: "extend" }] },
  sitemap: { title: "Site", nodes: [{ id: "home", label: "Home" }, { id: "prod", label: "Products" }, { id: "about", label: "About" }, { id: "list", label: "List" }, { id: "detail", label: "Detail" }, { id: "cart", label: "Cart" }, { id: "team", label: "Team" }],
    edges: [{ from: "home", to: "prod" }, { from: "home", to: "about" }, { from: "home", to: "cart" }, { from: "prod", to: "list" }, { from: "prod", to: "detail" }, { from: "about", to: "team" }] },
  mindmap: { title: "Launch", nodes: [{ id: "r", label: "Product launch" }, { id: "a", label: "Marketing" }, { id: "b", label: "Engineering" }, { id: "c", label: "Support" }, { id: "d", label: "Legal" },
    { id: "a1", label: "Landing page" }, { id: "a2", label: "Email campaign" }, { id: "b1", label: "Load test" }, { id: "b2", label: "Feature flags" }, { id: "c1", label: "Help articles" }],
    edges: [{ from: "r", to: "a" }, { from: "r", to: "b" }, { from: "r", to: "c" }, { from: "r", to: "d" }, { from: "a", to: "a1" }, { from: "a", to: "a2" }, { from: "b", to: "b1" }, { from: "b", to: "b2" }, { from: "c", to: "c1" }] },
  screenflow: { title: "Sign in", nodes: [{ id: "in", label: "Sign in" }, { id: "err", label: "Wrong password" }, { id: "home", label: "Home" }],
    edges: [{ from: "in", to: "home", label: "Sign in" }, { from: "in", to: "err", label: "Wrong password" }, { from: "err", to: "in", label: "Try again" }] },
  architecture: { title: "System", nodes: [
    { id: "u", label: "Customer", kind: "user", group: "Clients" }, { id: "web", label: "Web app", note: "Next.js", group: "Clients" },
    { id: "api", label: "API", note: "Go", group: "Services", tone: "main" }, { id: "worker", label: "Worker", group: "Services" }, { id: "mail", label: "Mail provider", kind: "external", group: "Services" },
    { id: "db", label: "Postgres", kind: "database", group: "Data" }, { id: "cache", label: "Redis", kind: "database", group: "Data" }],
    edges: [{ from: "u", to: "web" }, { from: "web", to: "api", label: "HTTPS" }, { from: "api", to: "db" }, { from: "api", to: "cache" }, { from: "api", to: "worker", label: "jobs" }, { from: "worker", to: "mail" }] },
};
// Text sizes without Figma, close enough for a preview and for tests.
const guessText = (str, size, bold, max) => {
  const lines = str.split("\n"), w = Math.max.apply(null, lines.map((l) => l.length)) * size * (bold ? 0.58 : 0.54);
  return max && w > max ? { w: max, h: Math.ceil(w / max) * lines.length * size * 1.35 } : { w, h: lines.length * size * 1.35 };
};

// Types that hold the same kind of thing, so a drawing of one can be redrawn as another.
const DIAGRAM_FAMILIES = [["userflow", "activity", "bpmn", "state"], ["sitemap", "mindmap"]];
// The nodes of a diagram, as another type of the same family wants them.
function convertDiagram(from, to, nodes) {
  if (!DIAGRAM_TYPES[to]) throw new Error('type "' + to + '" is not known; use ' + Object.keys(DIAGRAM_TYPES).join(", "));
  const family = DIAGRAM_FAMILIES.find((f) => f.includes(from));
  if (!family || !family.includes(to)) {
    throw new Error("a " + from + " diagram cannot be redrawn as " + to + ": they hold different things. " + (family ? "It can become " + family.filter((t) => t !== from).join(", ") : "Draw a new " + to + " diagram instead") + ".");
  }
  const plain = { task: "step", user: "step", service: "step", send: "step", receive: "step", gateway: "decision", parallel: "decision", event: "step" }, bpmn = { step: "task", decision: "gateway" };
  return nodes.map((n) => {
    let kind = plain[n.kind] || n.kind || "step";
    if (to === "bpmn") kind = bpmn[kind] || kind;
    const next = Object.assign({}, n, { kind: DIAGRAM_TYPES[to].kinds.includes(kind) ? kind : undefined });
    if (to !== "bpmn") delete next.trigger; // what sets off an event is BPMN's alone
    // A symbol that went without a label is a box now, and a box needs one.
    if (!next.label && !(DOT_TYPES[to] && DOT_KINDS[next.kind])) next.label = n.kind === "start" ? "Start" : n.kind === "end" ? "End" : "?";
    return next;
  });
}

// What a type asks of its model beyond ids that exist.
function checkDiagramType(type, nodes, edges) {
  for (const n of nodes) if (n.trigger) {
    const kind = n.kind || "task";
    if (type !== "bpmn" || !["start", "event", "end"].includes(kind)) throw new Error('node "' + n.id + '" has a trigger; only a bpmn start, event or end has one');
    if (!BPMN_TRIGGERS.includes(n.trigger)) throw new Error('node "' + n.id + '" has trigger "' + n.trigger + '"; use ' + BPMN_TRIGGERS.join(", "));
    if (n.trigger === "timer" && kind === "end") throw new Error('end "' + n.id + '" has a timer: a process cannot end with a timer, only wait for one (an event) or start on one');
    if (n.trigger === "error" && kind === "start") throw new Error('start "' + n.id + '" has an error trigger: a process cannot start on an error; catch it with an event after the task that fails');
  }
  if (DIAGRAM_TYPES[type].tree) {
    const parents = new Map();
    for (const e of edges) {
      if (parents.has(e.to)) throw new Error('"' + e.to + '" has two parents (' + parents.get(e.to) + " and " + e.from + "); in a " + type + " every node hangs under one");
      parents.set(e.to, e.from);
    }
    const roots = nodes.filter((n) => !parents.has(n.id));
    if (roots.length !== 1) throw new Error("a " + type + " needs exactly one root (a node no edge points at); found " + roots.length + (roots.length ? ": " + roots.map((n) => n.id).join(", ") : ", so the edges form a loop"));
    const seen = new Set([roots[0].id]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const e of edges) if (seen.has(e.from) && !seen.has(e.to)) { seen.add(e.to); grew = true; }
    }
    if (seen.size !== nodes.length) throw new Error("the edges form a loop: " + nodes.filter((n) => !seen.has(n.id)).map((n) => n.id).join(", ") + " cannot be reached from the root");
  }
}

// The pieces every scene is built from, in the colours of style S.
function sceneKit(S, m) {
  const items = [], scale = S.scale || 1, px = (n) => Math.round(n * scale), K = S.kinds;
  const k = {
    items, px, K, gap: S.gap || 1,
    main: Object.assign({}, K.step, S.tones.main),
    look: (n) => Object.assign({}, K.step, S.tones[n.tone]),
    size: (str, o) => m(str, (o && o.size) || px(14), !!(o && o.bold), o && o.max),
    shape: (t, x, y, w, h, look, o) => items.push(Object.assign({ t, x, y, w, h, fill: look.fill, stroke: look.stroke, weight: look.weight || 1, radius: look.radius }, o)),
    // Text with its top-left at x, y; cx and cy centre it on that point instead.
    text: (str, x, y, o) => {
      o = o || {};
      const size = o.size || px(14), z = m(str, size, !!o.bold, o.max);
      // rot: read upwards, centred on x, y; its box is z turned on its side
      if (o.rot) return items.push({ t: "text", rot: 90, text: str, x: x - z.h / 2, y: y - z.w / 2, w: z.w, h: z.h, size, bold: !!o.bold, color: o.color || K.step.text, align: "CENTER", g: o.g }), z;
      items.push({ t: "text", text: str, x: o.cx ? x - z.w / 2 : o.right ? x - z.w : x, y: o.cy ? y - z.h / 2 : y, w: z.w, h: z.h, size, bold: !!o.bold, color: o.color || K.step.text, align: o.cx ? "CENTER" : o.right ? "RIGHT" : "LEFT", g: o.g, e: o.e });
      return z;
    },
    line: (pts, o) => items.push(Object.assign({ t: "line", pts, color: S.line, weight: S.lineWeight || 1.5, arrow: true, radius: 0 }, o)),
    // An edge's label, on a patch of background so the line does not run through the words.
    tagSize: (str) => { const z = m(str, px(12), false); return { w: z.w + 16, h: z.h + 4 }; },
    tag: (str, cx, cy, o) => {
      const z = k.tagSize(str);
      items.push(Object.assign({ t: "rect", x: cx - z.w / 2, y: cy - z.h / 2, w: z.w, h: z.h, fill: S.bg, stroke: S.pillStroke || "#EAECF0", weight: 1, radius: 999, name: str }, o));
      k.text(str, cx, cy, Object.assign({ cx: 1, cy: 1, size: px(12), color: S.title }, o));
    },
    boxSize: (str) => { const z = m(str, px(14), false, px(200)); return { w: Math.max(96, z.w + 40), h: Math.max(44, z.h + 24) }; },
    // A box with its label in the middle: what most types are made of.
    box: (n, x, y, w, h, look, o) => {
      k.shape("rect", x, y, w, h, look, Object.assign({ g: "n:" + n.id, name: n.label }, o));
      k.text(n.label, x + w / 2, y + h / 2, { cx: 1, cy: 1, max: w - 16, color: look.text, g: "n:" + n.id });
    },
    diamond: (n, x, y, w, h, inside) => {
      k.shape("diamond", x, y, w, h, K.decision, { g: "n:" + n.id, name: n.label || "Gateway" });
      if (inside) k.text(inside, x + w / 2, y + h / 2, { cx: 1, cy: 1, max: w * 0.7, color: K.decision.text, g: "n:" + n.id, bold: inside.length === 1, size: inside.length === 1 ? px(18) : px(14) });
    },
    // A stick figure with its name under it; x is its middle, y its top.
    actorSize: (str) => { const z = m(str, px(13), false, px(140)); return { w: Math.max(40, z.w), h: 50 + z.h }; },
    actor: (n, cx, y) => {
      const g = "n:" + n.id, c = S.line, part = (pts) => k.line(pts, { arrow: false, color: c, g, radius: 0, name: "Figure" });
      items.push({ t: "ellipse", x: cx - 8, y, w: 16, h: 16, fill: S.bg, stroke: c, weight: S.lineWeight || 1.5, g, name: n.label });
      part([[cx, y + 16], [cx, y + 32]]);
      part([[cx - 12, y + 22], [cx + 12, y + 22]]);
      part([[cx, y + 32], [cx - 10, y + 46]]);
      part([[cx, y + 32], [cx + 10, y + 46]]);
      k.text(n.label, cx, y + 50, { cx: 1, size: px(13), max: px(140), color: S.title, g });
    },
    // Everything moved so the drawing starts at 0, 0, with its size.
    done: (warnings) => {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      const see = (x, y) => { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); };
      for (const it of items) {
        if (it.pts) it.pts.forEach((p) => see(p[0], p[1]));
        else { see(it.x, it.y); see(it.x + (it.rot ? it.h : it.w), it.y + (it.rot ? it.w : it.h)); }
      }
      for (const it of items) {
        if (it.pts) it.pts = it.pts.map((p) => [p[0] - x0, p[1] - y0]);
        else { it.x -= x0; it.y -= y0; }
      }
      return { w: Math.ceil(x1 - x0), h: Math.ceil(y1 - y0), items, warnings: warnings || [] };
    },
  };
  return k;
}

// Which column each node of a flow belongs in: one past its furthest
// predecessor. Edges that close a loop are set aside (back) so the rest is a
// plain left-to-right order.
function flowRanks(nodes, edges) {
  const at = new Map(nodes.map((n, i) => [n.id, i])), out = nodes.map(() => []), state = nodes.map(() => 0), back = new Set();
  edges.forEach((e, i) => out[at.get(e.from)].push([at.get(e.to), i]));
  const visit = (v) => {
    state[v] = 1;
    for (const [w, i] of out[v]) {
      if (state[w] === 1) back.add(i);
      else if (!state[w]) visit(w);
    }
    state[v] = 2;
  };
  nodes.forEach((_, v) => { if (!state[v]) visit(v); });
  const rank = nodes.map(() => 0);
  for (let pass = 0, moved = true; moved && pass <= nodes.length; pass++) {
    moved = false;
    edges.forEach((e, i) => {
      const a = at.get(e.from), b = at.get(e.to);
      if (!back.has(i) && rank[b] < rank[a] + 1) { rank[b] = rank[a] + 1; moved = true; }
    });
  }
  return { rank, back };
}

// An ERD edge labelled "1 : N", "0..1 : 1..N"…: one end each, drawn as crow's feet; what follows stays written.
const ERD_END = "(0\\.\\.1|[01]\\.\\.[NnMm*]|1|[NnMm*])";
function erdEnds(label) {
  const r = new RegExp("^\\s*" + ERD_END + "\\s*:\\s*" + ERD_END + "\\s*(.*)$").exec(label || "");
  const end = (t) => (t === "1" ? "one" : t === "0..1" ? "zeroOne" : t[0] === "0" && t[1] === "." ? "zeroMany" : t[0] === "1" ? "oneMany" : "many");
  return r && { from: end(r[1]), to: end(r[2]), rest: r[3].trim() };
}
const graphTag = (erd, e) => { const c = erd && erdEnds(e.label); return c ? c.rest : e.label || ""; };


// One edge of a state machine or ERD: its line, its crow's feet, its label at mid. o.e ties every layer to the edge.
function graphEdge(k, S, erd, e, i, pts, back, mid) {
  const o = { e: i }, color = back ? S.back : S.line, px = k.px;
  // An ERD relation that is not part of the child's key (non-identifying) is dashed, as ERwin and Workbench draw it.
  k.line(pts, Object.assign({ arrow: erd ? false : "open", color, dash: erd ? e.kind === "non-identifying" : back, back, name: e.from + " → " + e.to }, o));
  const ends = erd && erdEnds(e.label);
  if (ends && k.notation === "uml") {
    // UML: the multiplicity written beside each end, off the line.
    const mult = { one: "1", zeroOne: "0..1", oneMany: "1..*", zeroMany: "0..*", many: "*" };
    [["from", pts[0], pts[1]], ["to", pts[pts.length - 1], pts[pts.length - 2]]].forEach(([side, p, q]) => {
      const len = Math.hypot(p[0] - q[0], p[1] - q[1]) || 1, u = [(p[0] - q[0]) / len, (p[1] - q[1]) / len], v = [-u[1], u[0]];
      const z = k.size(mult[ends[side]], { size: px(12) }), c = [p[0] - u[0] * (z.w / 2 + 8) + v[0] * 10, p[1] - u[1] * (z.h / 2 + 6) + v[1] * 10];
      k.text(mult[ends[side]], c[0], c[1], Object.assign({ cx: 1, cy: 1, size: px(12), color: S.title, name: "Multiplicity" }, o));
    });
  } else if (ends) {
    [["from", pts[0], pts[1]], ["to", pts[pts.length - 1], pts[pts.length - 2]]].forEach(([side, p, q]) => {
      const len = Math.hypot(p[0] - q[0], p[1] - q[1]) || 1, u = [(p[0] - q[0]) / len, (p[1] - q[1]) / len], v = [-u[1], u[0]], s = px(7);
      const at = (t, w) => [p[0] - u[0] * px(t) + v[0] * w, p[1] - u[1] * px(t) + v[1] * w];
      const mark = (pts2) => k.line(pts2, Object.assign({ arrow: false, color, radius: 0, name: "Cardinality" }, o));
      const bar = (t) => mark([at(t, s), at(t, -s)]);
      const ring = (t) => { const c = at(t, 0), r = px(4); k.items.push(Object.assign({ t: "ellipse", x: c[0] - r, y: c[1] - r, w: 2 * r, h: 2 * r, fill: S.bg, stroke: color, weight: S.lineWeight || 1.5, name: "Cardinality" }, o)); };
      const foot = () => { mark([at(12, 0), at(0, s)]); mark([at(12, 0), at(0, -s)]); };
      const kind = ends[side];
      if (kind === "one") { bar(8); bar(13); }
      if (kind === "zeroOne") { bar(8); ring(19); }
      if (kind === "many" || kind === "oneMany" || kind === "zeroMany") foot();
      if (kind === "oneMany") bar(17);
      if (kind === "zeroMany") ring(21);
    });
  }
  const tag = graphTag(erd, e);
  if (tag) k.tag(tag, mid[0], mid[1], o);
}

// The columns an ERD relation joins, as row numbers: the key of the "from" table, and the column of the
// "to" table that points back at it (users -> orders.user_id). -1 where none is found: that end stays mid-table.
function erdJoin(from, to) {
  const base = String(from.label || from.id).toLowerCase().replace(/ies$/, "y").replace(/s$/, ""), t = to.fields || [];
  let b = t.findIndex((x) => x.key === "fk" && String(x.name).toLowerCase() === base + "_id");
  if (b < 0) b = t.findIndex((x) => x.key === "fk" && String(x.name).toLowerCase().includes(base));
  return { a: (from.fields || []).findIndex((x) => x.key === "pk"), b };
}
// Where row r of an ERD table sits, from the table's top; a table drawn without fields is joined at its middle.
const erdRowY = (px, r, h) => (r < 0 ? h / 2 : px(26) * (r + 1) + 4 + px(26) / 2);

// An ERD relation from one column to the other when the tables stand side by side; else the plain route between the boxes.
// mid: the x of the vertical run, when the layout reserved one; else halfway across the gap.
function routeRows(a, b, ya, yb, mid) {
  const right = b[0] >= a[0] + a[2], left = a[0] >= b[0] + b[2];
  if (!right && !left) return routeBetween(a, b);
  const p1 = right ? a[0] + a[2] : a[0], p2 = right ? b[0] : b[0] + b[2], y1 = Math.round(a[1] + ya), y2 = Math.round(b[1] + yb);
  const m = Math.round(mid !== undefined ? mid : (p1 + p2) / 2);
  return y1 === y2 ? [[p1, y1], [p2, y2]] : [[p1, y1], [m, y1], [m, y2], [p2, y2]];
}

// A path of right angles from box a to box b ([x, y, w, h]), through the sides that face each other.
function routeBetween(a, b) {
  const across = (a0, a1, b0, b1) => b0 >= a1 || a0 >= b1 ? null : (Math.max(a0, b0) + Math.min(a1, b1)) / 2;
  const gapX = Math.max(b[0] - a[0] - a[2], a[0] - b[0] - b[2]), gapY = Math.max(b[1] - a[1] - a[3], a[1] - b[1] - b[3]);
  const flat = gapX >= gapY, i = flat ? 0 : 1, j = 1 - i; // i: the axis the line crosses the gap along
  const fwd = b[i] > a[i], p1 = fwd ? a[i] + a[2 + i] : a[i], p2 = fwd ? b[i] : b[i] + b[2 + i];
  const shared = across(a[j], a[j] + a[2 + j], b[j], b[j] + b[2 + j]);
  const q1 = shared !== null && Math.min(a[j] + a[2 + j], b[j] + b[2 + j]) - Math.max(a[j], b[j]) > 16 ? shared : a[j] + a[2 + j] / 2;
  const q2 = q1 === shared ? shared : b[j] + b[2 + j] / 2, m = Math.round((p1 + p2) / 2);
  const pt = (pi, qj) => (flat ? [Math.round(pi), Math.round(qj)] : [Math.round(qj), Math.round(pi)]);
  return q1 === q2 ? [pt(p1, q1), pt(p2, q2)] : [pt(p1, q1), pt(m, q1), pt(m, q2), pt(p2, q2)];
}

// State machines and ERDs: boxes placed by the same layout as a userflow.
function sceneGraph(d, S, m) {
  const k = sceneKit(S, m), px = k.px, erd = d.type === "erd", screens = d.type === "screenflow", rowH = px(26);
  k.notation = d.notation;
  const dot = (n) => n.kind === "start" || n.kind === "end";
  // A screen: its picture (or a blank phone where there is none, as in the style tab), its name under it.
  const shot = (n) => n.thumb || { w: px(120), h: px(210) }, nameH = (n) => k.size(n.label, { size: px(13), bold: 1, max: shot(n).w }).h;
  const size = d.nodes.map((n) => {
    if (dot(n)) return { w: 24, h: 24 };
    if (screens) return { w: shot(n).w, h: shot(n).h + 2 * (8 + nameH(n)) }; // as much room above as the name takes below: lines meet the picture's middle
    if (!erd) return k.boxSize(n.label);
    const f = n.fields || [];
    const nameW = Math.max(0, ...f.map((x) => k.size(x.name).w)) + (f.some((x) => x.key) ? px(30) : 0), typeW = Math.max(0, ...f.map((x) => (x.type ? k.size(x.type, { size: px(12) }).w : 0)));
    return { w: Math.max(px(150), k.size(n.label, { bold: 1 }).w + 32, nameW + typeW + 44), h: rowH * (f.length + 1) + (f.length ? 8 : 0) };
  });
  const tags = d.edges.map((e) => (graphTag(erd, e) ? k.tagSize(graphTag(erd, e)) : { w: 0, h: 0 }));
  const lay = layoutFlow(d.nodes.map((n, i) => ({ id: n.id, w: size[i].w, h: size[i].h })), d.edges.map((e, i) => ({ from: e.from, to: e.to, labelW: tags[i].w, labelH: tags[i].h })), S.gap, flowsDown(d), erd);
  const at = new Map(d.nodes.map((n, i) => [n.id, i])), rect = (i) => [lay.boxes[i].x, lay.boxes[i].y, lay.boxes[i].w, lay.boxes[i].h], rings = [];
  d.edges.forEach((e, i) => {
    const L = lay.edges[i];
    if (erd && L.kind === "direct" && !flowsDown(d)) {
      // A relation joins two columns: the line leaves the key's row and meets the row that points back at it.
      const u = at.get(e.from), v = at.get(e.to), j = erdJoin(d.nodes[u], d.nodes[v]);
      const pts = routeRows(rect(u), rect(v), erdRowY(px, j.a, lay.boxes[u].h), erdRowY(px, j.b, lay.boxes[v].h), L.points.length > 2 ? L.points[1][0] : undefined);
      const seg = Math.floor((pts.length - 1) / 2);
      return graphEdge(k, S, erd, e, i, pts, false, [(pts[seg][0] + pts[seg + 1][0]) / 2, (pts[seg][1] + pts[seg + 1][1]) / 2 - tags[i].h]);
    }
    let pts = L.points;
    const from = d.nodes[at.get(e.from)], to = d.nodes[at.get(e.to)], spot = screens && from.thumb && from.thumb.hot && to.screen && from.thumb.hot[to.screen];
    if (spot && Math.abs(pts[0][0] - (lay.boxes[at.get(e.from)].x + lay.boxes[at.get(e.from)].w)) < 1) {
      // From the button that leads there: ringed on the picture, the line leaving it to the right and joining the route.
      const b = lay.boxes[at.get(e.from)], top = b.y + 8 + nameH(from), sx = b.x + spot.x + spot.w, sy = top + spot.y + spot.h / 2, xg = b.x + b.w + px(10);
      rings.push({ t: "rect", x: b.x + spot.x - 2, y: top + spot.y - 2, w: spot.w + 4, h: spot.h + 4, stroke: S.line, weight: 1.5, radius: 4, e: i, name: "Hotspot" });
      pts = [[sx, sy], [xg, sy]].concat(Math.abs(pts[0][1] - sy) < 1 ? pts.slice(1) : [[xg, pts[0][1]]].concat(pts.slice(1)));
    }
    if (screens) {
      // A line meets a screen on its picture, never beside its name: an end that the layout put lower or higher on the
      // side moves onto the picture, with the level run into it.
      const fit = (q, near, n, b) => {
        if (!q || Math.abs(q[0] - b.x) > 1 && Math.abs(q[0] - b.x - b.w) > 1) return;
        const top = b.y + 8 + nameH(n) + 10, bot = b.y + 8 + nameH(n) + shot(n).h - 10, y2 = Math.min(Math.max(q[1], top), bot);
        if (y2 !== q[1] && near && Math.abs(near[1] - q[1]) < 1) near[1] = y2;
        q[1] = y2;
      };
      pts = pts.map((q) => q.slice());
      fit(pts[pts.length - 1], pts[pts.length - 2], to, lay.boxes[at.get(e.to)]);
      if (!spot) fit(pts[0], pts[1], from, lay.boxes[at.get(e.from)]);
      // Its label sits on the line's longest level run, wherever the ends moved to.
      let best = -1, mid = null;
      for (let j = 1; j < pts.length; j++) if (Math.abs(pts[j][1] - pts[j - 1][1]) < 1 && Math.abs(pts[j][0] - pts[j - 1][0]) > best) { best = Math.abs(pts[j][0] - pts[j - 1][0]); mid = [(pts[j][0] + pts[j - 1][0]) / 2, pts[j][1]]; }
      if (mid) return graphEdge(k, S, erd, e, i, pts, L.kind === "bottom", mid);
    }
    graphEdge(k, S, erd, e, i, pts, L.kind === "bottom", [L.label.x + tags[i].w / 2, L.label.y + tags[i].h / 2]);
  });
  d.nodes.forEach((n, i) => {
    let b = lay.boxes[i];
    const g = "n:" + n.id, dark = dotColor(S);
    if (dot(n)) {
      if (n.kind === "start") k.items.push({ t: "ellipse", x: b.x + 2, y: b.y + 2, w: 20, h: 20, fill: dark, g, name: n.label || "Start" });
      else {
        k.items.push({ t: "ellipse", x: b.x, y: b.y, w: 24, h: 24, fill: S.bg, stroke: dark, weight: 2, g, name: n.label || "End" });
        k.items.push({ t: "ellipse", x: b.x + 6, y: b.y + 6, w: 12, h: 12, fill: dark, g });
      }
      if (n.label) k.text(n.label, b.x + 12, b.y + 28, { cx: 1, size: px(12), color: S.label, g });
    } else if (screens) {
      const t = shot(n), look = n.tone ? k.look(n) : null;
      b = Object.assign({}, b, { y: b.y + 8 + nameH(n) });
      if (t.hash) k.items.push({ t: "rect", x: b.x, y: b.y, w: t.w, h: t.h, image: t.hash, crop: t.crop, stroke: look ? look.stroke : S.pillStroke || S.back, weight: look ? 2 : 1, radius: 6, g, name: n.label });
      else {
        k.items.push({ t: "rect", x: b.x, y: b.y, w: t.w, h: t.h, fill: k.K.decision.fill || S.bg, stroke: look ? look.stroke : S.back, weight: look ? 2 : 1, radius: 10, g, name: n.label });
        [[0.12, 0.5], [0.22, 0.76], [0.3, 0.6]].forEach(([fy, fw]) => k.items.push({ t: "rect", x: b.x + 12, y: b.y + t.h * fy, w: (t.w - 24) * fw, h: 6, fill: S.pillStroke || S.back, radius: 3, g, name: "Placeholder" }));
      }
      k.text(n.label, b.x + t.w / 2, b.y + t.h + 8, { cx: 1, size: px(13), bold: 1, max: t.w, color: look ? look.stroke : S.title, g });
    } else if (!erd) k.box(n, b.x, b.y, b.w, b.h, k.look(n));
    else {
      const head = k.K.start, key = k.main.stroke;
      k.shape("rect", b.x, b.y, b.w, b.h, k.K.step, { g, name: n.label });
      k.items.push({ t: "rect", x: b.x, y: b.y, w: b.w, h: rowH, fill: head.fill, radii: [8, 8, 0, 0], g, name: "Header" });
      k.text(n.label, b.x + 16, b.y + rowH / 2, { cy: 1, bold: 1, color: head.text, g });
      (n.fields || []).forEach((f, r) => {
        const y = b.y + rowH * (r + 1) + 4 + rowH / 2;
        if (f.key) k.text(String(f.key).toUpperCase(), b.x + 12, y, { cy: 1, size: px(10), bold: 1, color: key, g });
        k.text(f.name, b.x + 12 + (n.fields.some((x) => x.key) ? px(30) : 0), y, { cy: 1, g }); // names line up, key or not
        if (f.type) k.text(f.type, b.x + b.w - 12, y, { cy: 1, right: 1, size: px(12), color: S.label, g });
      });
    }
  });
  k.items.push(...rings); // over the pictures they ring
  return k.done();
}

// Activity with lanes, and BPMN: columns by order in the flow, rows by lane.
function sceneLanes(d, S, m) {
  const k = sceneKit(S, m), px = k.px, K = k.K, bpmn = d.type === "bpmn", nodes = d.nodes, edges = d.edges;
  const kindOf = (n) => n.kind || (bpmn ? "task" : "step");
  const size = nodes.map((n) => {
    const kind = kindOf(n);
    if (bpmn && (kind === "start" || kind === "end" || kind === "event")) return { w: 36, h: 36 };
    if (!bpmn && (kind === "start" || kind === "end")) return { w: 26, h: 26 }; // UML: a dot and a bullseye, named underneath
    if (kind === "gateway" || kind === "parallel") return { w: 44, h: 44 };
    if (bpmn && !["start", "end", "event", "gateway", "parallel"].includes(kind)) {
      // Room for the type's mark at the top left, on both sides so the label stays centred.
      const b = k.boxSize(n.label), z = n.note ? k.size(n.note, { size: px(12), max: px(200) }) : { w: 0, h: 0 }, mark = kind === "task" ? 0 : 36;
      return { w: Math.max(b.w + mark, z.w + 40), h: b.h + (n.note ? z.h + 2 : 0), noteH: z.h };
    }
    if (kind !== "decision") return k.boxSize(n.label);
    // The text has to fit inside the diamond, which is half the area of its box.
    const z = k.size(n.label, { max: px(160) }), h = Math.max(2 * z.h + 24, 56);
    return { w: Math.max(96, Math.ceil(z.w / (1 - z.h / h)) + 16), h };
  });
  // BPMN: lanes sit inside a pool, the participant whose process it is. Named lanes with no pool get one, named after the
  // diagram, since BPMN draws lanes only inside a pool; nodes given different pools are separate participants.
  const poolOf = (n) => (bpmn ? n.pool || "" : ""), laneOf = (n) => poolOf(n) + "\u0001" + (n.group || "");
  const pooled = bpmn && nodes.some((n) => n.pool || n.group), pools = [], lanes = [];
  nodes.forEach((n) => { if (!pools.includes(poolOf(n))) pools.push(poolOf(n)); });
  pools.forEach((pl) => nodes.forEach((n) => { if (poolOf(n) === pl && !lanes.includes(laneOf(n))) lanes.push(laneOf(n)); }));
  const laneName = (l) => l.slice(l.indexOf("\u0001") + 1), poolName = (pl) => pl || d.title || "Process";
  const { rank, back } = flowRanks(nodes, edges), at = new Map(nodes.map((n, i) => [n.id, i]));
  const R = px(44), P = px(30), G = Math.max(px(64), ...edges.map((e) => (e.label ? k.tagSize(e.label).w + 40 : 0))) * k.gap;
  const cols = Math.max(...rank) + 1, colW = Array(cols).fill(0), colX = [];
  nodes.forEach((n, i) => (colW[rank[i]] = Math.max(colW[rank[i]], size[i].w)));
  const named = lanes.some(laneName), headW = named ? Math.max(...lanes.map((l) => k.size(laneName(l) || " ", { bold: 1, size: px(13), max: px(120) }).w)) + 24 : 0;
  const PW = pooled ? px(32) : 0, X0 = PW, PG = px(40); // the pool's name band, and the space between two pools
  let x = X0 + headW + G / 2;
  for (let r = 0; r < cols; r++) { colX[r] = x; x += colW[r] + G; }
  const width = x - G / 2, pos = [];
  let y = 0, poolTop = 0;
  const poolBox = {}, laneBox = {}, laneHues = S.laneColors ? branchHues(S) : [];
  lanes.forEach((lane, li) => {
    const pool = lane.slice(0, lane.indexOf("\u0001")), first = !li || !lanes[li - 1].startsWith(pool + "\u0001"), last = li === lanes.length - 1 || !lanes[li + 1].startsWith(pool + "\u0001");
    if (first && li) y += PG;
    if (first) poolTop = y;
    const cells = Array.from({ length: cols }, () => []);
    nodes.forEach((n, i) => { if (laneOf(n) === lane) cells[rank[i]].push(i); });
    const tall = (c) => c.reduce((s, i) => s + size[i].h, 0) + R * Math.max(0, c.length - 1);
    const H = Math.max(px(56), ...cells.map(tall)) + 2 * P;
    if (named && lanes.some((l) => l.startsWith(pool + "\u0001") && laneName(l))) {
      // By lane: each lane a pale wash of its own hue and its name band a stronger one, so whose step it is shows at a glance.
      const hue = laneHues.length ? laneHues[li % laneHues.length] : null;
      k.items.push({ t: "rect", x: X0, y, w: width - X0, h: H, fill: hue ? mixHex(hue, S.bg, 0.06) : S.bg, stroke: S.pillStroke || "#EAECF0", weight: 1, name: laneName(lane) || "Lane" });
      k.items.push({ t: "rect", x: X0, y, w: headW, h: H, fill: hue ? mixHex(hue, S.bg, 0.18) : k.main.fill, stroke: S.pillStroke || "#EAECF0", weight: 1, name: "Lane name" });
      if (laneName(lane)) k.text(laneName(lane), X0 + headW / 2, y + H / 2, { cx: 1, cy: 1, bold: 1, size: px(13), max: px(120), color: hue ? S.title : k.main.text });
    }
    if (pooled && last) {
      // The pool: an outline round its lanes, its name read upwards in a band on the left (BPMN 2.0, Figure 7.9).
      const h = y + H - poolTop, nm = poolName(pool);
      poolBox[pool] = { top: poolTop, bottom: poolTop + h };
      k.items.push({ t: "rect", x: 0, y: poolTop, w: width, h, fill: named ? undefined : S.bg, stroke: S.line, weight: 1.5, name: "Pool " + nm });
      k.items.push({ t: "rect", x: 0, y: poolTop, w: PW, h, fill: K.decision.fill || S.bg, stroke: S.line, weight: 1.5, name: "Pool name" });
      k.text(nm, PW / 2, poolTop + h / 2, { rot: 1, bold: 1, size: px(13), max: Math.max(h - 16, px(40)), color: S.title });
    }
    laneBox[lane] = { top: y, bottom: y + H };
    cells.forEach((c, r) => {
      let cy = y + (H - tall(c)) / 2;
      c.forEach((i) => { pos[i] = { x: colX[r] + (colW[r] - size[i].w) / 2, y: cy, w: size[i].w, h: size[i].h }; cy += size[i].h + R; });
    });
    y += H;
  });
  // A message flow, between two pools: dashed, from a small open circle to an open triangle (BPMN 2.0, Table 7.3).
  const messageFlow = (pts, name) => {
    const n = pts.length - 1, q = pts[n], p = pts[n - 1], dx = Math.sign(q[0] - p[0]), dy = Math.sign(q[1] - p[1]), L = 10, W = 5;
    const base = [q[0] - dx * L, q[1] - dy * L];
    k.line(pts.slice(0, n).concat([base]), { arrow: false, dash: true, name });
    k.line([[base[0] - dy * W, base[1] - dx * W], q, [base[0] + dy * W, base[1] + dx * W], [base[0] - dy * W, base[1] - dx * W]], { arrow: false, name: "Message head" });
    k.items.push({ t: "ellipse", x: pts[0][0] - 4, y: pts[0][1] - 4, w: 8, h: 8, fill: S.bg, stroke: S.line, weight: 1.5, name: "Message start" });
  };
  const tags = [];
  let loops = 0, msgs = 0, skips = 0;
  edges.forEach((e, i) => {
    const ia = at.get(e.from), ib = at.get(e.to), a = pos[ia], b = pos[ib];
    const ax = a.x + a.w / 2, ay = a.y + a.h / 2, bx = b.x + b.w / 2, by = b.y + b.h / 2;
    let pts, tag, isBack = false;
    const pa = poolOf(nodes[ia]), pb = poolOf(nodes[ib]);
    // A message leaves its box by the side facing the other pool and crosses in the space between the two.
    const down = poolBox[pb] && poolBox[pa] && poolBox[pb].top > poolBox[pa].top, gapY = pa !== pb && (down ? poolBox[pa].bottom + PG / 2 : poolBox[pa].top - PG / 2) + 6 * (msgs % 3 - 1);
    const msg = pa !== pb && [[ax, down ? a.y + a.h : a.y], [ax, gapY], [bx, gapY], [bx, down ? b.y : b.y + b.h]];
    if (msg && !pos.some((r, j) => j !== ia && j !== ib && msg.slice(1).some((c, s2) => crosses(msg[s2], c, r)))) {
      msgs++;
      pts = ax === bx ? [msg[0], msg[3]] : msg;
      tag = [ax === bx ? ax : (ax + bx) / 2, gapY];
    } else if (ia === ib) {
      pts = [[a.x + a.w, ay - 8], [a.x + a.w + 20, ay - 8], [a.x + a.w + 20, a.y + a.h + 14], [ax, a.y + a.h + 14], [ax, a.y + a.h]];
      tag = [a.x + a.w + 20, a.y + a.h + 14];
    } else if (back.has(i) || rank[ib] < rank[ia]) {
      // A way back runs under the boxes, each on its own level so two of them stay apart.
      const yb = Math.max(a.y + a.h, b.y + b.h) + 14 + 6 * (loops++ % 3);
      pts = [[ax, a.y + a.h], [ax, yb], [bx, yb], [bx, b.y + b.h]];
      tag = [(ax + bx) / 2, yb];
      isBack = true;
    } else if (rank[ib] === rank[ia]) {
      const down = b.y > a.y;
      pts = [[ax, down ? a.y + a.h : a.y], [bx, down ? b.y : b.y + b.h]];
      tag = [ax, (pts[0][1] + pts[1][1]) / 2];
    } else {
      const mx = colX[rank[ib]] - G / 2, diamond = (n) => ["gateway", "parallel", "decision"].includes(kindOf(n));
      // Into another lane, a diamond is left by its top or bottom tip, and entered by one: one bend, not two.
      const outTip = diamond(nodes[ia]) && ay !== by ? [[ax, by < ay ? a.y : a.y + a.h], [ax, by], [b.x, by]] : null;
      const inTip = diamond(nodes[ib]) && ay !== by ? [[a.x + a.w, ay], [bx, ay], [bx, by < ay ? b.y + b.h : b.y]] : null;
      const clear = (q) => q && !pos.some((r, j) => j !== ia && j !== ib && q.slice(1).some((c, s2) => crosses(q[s2], c, r)));
      if (clear(outTip)) { pts = outTip; tag = [ax, (outTip[0][1] + by) / 2]; }
      else if (clear(inTip)) { pts = inTip; tag = [(a.x + a.w + bx) / 2, ay]; }
      else {
        pts = ay === by ? [[a.x + a.w, ay], [b.x, by]] : [[a.x + a.w, ay], [mx, ay], [mx, by], [b.x, by]];
        tag = ay === by ? [(a.x + a.w + b.x) / 2, ay] : [(mx + b.x) / 2, by];
        if (!clear(pts)) {
          // A box stands in the way: step into the gap after the first box, run along the edge of the target's lane,
          // where the lane's padding keeps boxes away, and drop into the gap before the target.
          const m1 = colX[rank[ia] + 1] - G / 2, lb = laneBox[laneOf(nodes[ib])], up = by < ay;
          const cy = (up ? lb.bottom - P / 2 : lb.top + P / 2) + (up ? -1 : 1) * 6 * (skips++ % 3);
          pts = [[a.x + a.w, ay], [m1, ay], [m1, cy], [mx, cy], [mx, by], [b.x, by]];
          tag = [(m1 + mx) / 2, cy];
        }
      }
    }
    if (poolOf(nodes[ia]) !== poolOf(nodes[ib])) messageFlow(pts, e.from + " → " + e.to);
    else k.line(pts, { arrow: bpmn ? true : "open", color: isBack ? S.back : S.line, dash: isBack, name: e.from + " → " + e.to }); // UML control flow: open head; BPMN sequence flow: filled
    if (e.label) tags.push([e.label, tag]);
  });
  tags.forEach(([label, p]) => k.tag(label, p[0], p[1]));
  nodes.forEach((n, i) => {
    const p = pos[i], kind = kindOf(n), g = "n:" + n.id, under = () => { if (n.label) k.text(n.label, p.x + p.w / 2, p.y + p.h + 4, { cx: 1, size: px(12), max: px(120), color: S.label, g }); };
    // BPMN 2.0 prescribes no colour, only lines: a start a thin circle, an intermediate event a double one, an end a thick
    // one, a gateway a diamond with its marker. Colour is left to a tone the caller gives (the happy path, an error).
    const ink = S.line;
    if (bpmn && (kind === "start" || kind === "end" || kind === "event")) {
      k.items.push({ t: "ellipse", x: p.x, y: p.y, w: p.w, h: p.h, fill: S.bg, stroke: ink, weight: kind === "end" ? 3.5 : 1.5, g, name: n.label || kind });
      if (kind === "event") k.items.push({ t: "ellipse", x: p.x + 4, y: p.y + 4, w: p.w - 8, h: p.h - 8, fill: S.bg, stroke: ink, weight: 1.5, g });
      if (n.trigger) eventMark(k, n.trigger, p.x + p.w / 2, p.y + p.h / 2, ink, S.bg, kind === "end", g);
      under();
    } else if (!bpmn && (kind === "start" || kind === "end")) {
      // UML: the initial node a filled dot, the final node a bullseye.
      const dark = dotColor(S);
      if (kind === "start") k.items.push({ t: "ellipse", x: p.x + 2, y: p.y + 2, w: p.w - 4, h: p.h - 4, fill: dark, g, name: n.label || "Start" });
      else {
        k.items.push({ t: "ellipse", x: p.x, y: p.y, w: p.w, h: p.h, fill: S.bg, stroke: dark, weight: 2, g, name: n.label || "End" });
        k.items.push({ t: "ellipse", x: p.x + 6, y: p.y + 6, w: p.w - 12, h: p.h - 12, fill: dark, g });
      }
      under();
    } else if (kind === "gateway" || kind === "parallel") {
      if (bpmn) {
        k.shape("diamond", p.x, p.y, p.w, p.h, { fill: S.bg, stroke: ink, weight: 1.5 }, { g, name: n.label || "Gateway" });
        k.text(kind === "parallel" ? "+" : "×", p.x + p.w / 2, p.y + p.h / 2, { cx: 1, cy: 1, bold: 1, size: px(20), color: ink, g });
        // Its question above and to the left, where no line runs: lines use the tips.
        if (n.label) {
          const z = k.size(n.label, { size: px(12), max: px(140) });
          k.text(n.label, p.x + p.w * 0.3, p.y + p.h * 0.3 - z.h, { right: 1, size: px(12), max: px(140), color: S.label, g });
        }
      } else { k.diamond(n, p.x, p.y, p.w, p.h, kind === "parallel" ? "+" : "×"); under(); }
    } else if (bpmn) {
      // A task: the main colour, its type as a small mark at the top left, and its note as a second line.
      const look = Object.assign({}, K.step, { stroke: ink, weight: 1.5 }, S.tones[n.tone]), c = look.stroke, ix = p.x + 8, iy = p.y + 7;
      k.shape("rect", p.x, p.y, p.w, p.h, look, { g, name: n.label });
      bpmnMark(k, kind, ix, iy, c, look.fill, g);
      const noteH = n.note ? size[i].noteH + 2 : 0;
      k.text(n.label, p.x + p.w / 2, p.y + (p.h - noteH) / 2, { cx: 1, cy: 1, max: p.w - 16, color: look.text || K.step.text, g });
      if (n.note) k.text(n.note, p.x + p.w / 2, p.y + p.h - noteH - 8, { cx: 1, size: px(12), max: p.w - 16, color: S.label, g });
    } else if (kind === "decision") k.diamond(n, p.x, p.y, p.w, p.h, n.label);
    else k.box(n, p.x, p.y, p.w, p.h, kind === "start" ? K.start : kind === "end" ? K.end : k.look(n));
  });
  return k.done();
}

// Whether the level or upright segment p-q runs through box r ({x, y, w, h}), with a few pixels to spare.
function crosses(p, q, r) {
  const x0 = Math.min(p[0], q[0]), x1 = Math.max(p[0], q[0]), y0 = Math.min(p[1], q[1]), y1 = Math.max(p[1], q[1]);
  return x0 < r.x + r.w + 4 && x1 > r.x - 4 && y0 < r.y + r.h + 4 && y1 > r.y - 4;
}

// What sets off a BPMN event, inside its circle (BPMN 2.0, Table 10.93): an envelope (message), a clock (timer), a
// lightning bolt (error), a triangle (signal). An end event throws, so its mark is filled; a start or catching one is open.
const BPMN_TRIGGERS = ["message", "timer", "error", "signal"];
function eventMark(k, trigger, cx, cy, c, bg, filled, g) {
  const ln = (pts) => k.line(pts, { arrow: false, color: c, weight: filled ? 2 : 1.2, g, name: "Trigger" });
  if (trigger === "message") {
    k.items.push({ t: "rect", x: cx - 8, y: cy - 5.5, w: 16, h: 11, fill: filled ? c : bg, stroke: c, weight: 1.2, g, name: "Trigger" });
    k.line([[cx - 8, cy - 5.5], [cx, cy + 0.5], [cx + 8, cy - 5.5]], { arrow: false, color: filled ? bg : c, weight: 1.2, g, name: "Trigger" });
  } else if (trigger === "timer") {
    k.items.push({ t: "ellipse", x: cx - 8, y: cy - 8, w: 16, h: 16, fill: bg, stroke: c, weight: 1.2, g, name: "Trigger" });
    ln([[cx, cy - 5], [cx, cy], [cx + 4, cy + 2]]);
  } else if (trigger === "error") ln([[cx - 7, cy + 7], [cx - 3, cy - 6], [cx + 1, cy + 2], [cx + 7, cy - 7], [cx + 3, cy + 6], [cx - 1, cy - 2], [cx - 7, cy + 7]]);
  else if (trigger === "signal") ln([[cx, cy - 7], [cx + 7, cy + 5], [cx - 7, cy + 5], [cx, cy - 7]]);
}

// The mark of a BPMN task's type, 14px square at x, y: a person, a cog, a filled (send) or an open (receive) envelope.
function bpmnMark(k, kind, x, y, c, bg, g) {
  const ln = (pts) => k.line(pts, { arrow: false, color: c, weight: 1.2, g, name: "Type" });
  if (kind === "user") {
    k.items.push({ t: "ellipse", x: x + 4, y, w: 6, h: 6, fill: bg, stroke: c, weight: 1.2, g, name: "Type" });
    ln([[x + 1, y + 14], [x + 2, y + 9], [x + 12, y + 9], [x + 13, y + 14], [x + 1, y + 14]]);
  } else if (kind === "service") {
    k.items.push({ t: "ellipse", x, y, w: 14, h: 14, fill: bg, stroke: c, weight: 1.2, g, name: "Type" });
    k.items.push({ t: "ellipse", x: x + 4.5, y: y + 4.5, w: 5, h: 5, fill: c, g, name: "Type" });
  } else if (kind === "send" || kind === "receive") {
    k.items.push({ t: "rect", x, y: y + 2, w: 14, h: 10, fill: kind === "send" ? c : bg, stroke: c, weight: 1.2, g, name: "Type" });
    k.line([[x, y + 2], [x + 7, y + 7], [x + 14, y + 2]], { arrow: false, color: kind === "send" ? bg : c, weight: 1.2, g, name: "Type" });
  }
}

// Architecture: one row per group (a tier), top to bottom in the order given.
// C4 model colours (Simon Brown, c4model.com): a person dark blue, the parts of the system lighter blue, a system
// someone else owns grey, all with white words; relationships dashed.
const C4 = { user: "#08427B", service: "#438DD5", database: "#438DD5", external: "#999999" };
function sceneTiers(d, S, m) {
  const k = sceneKit(S, m), px = k.px, nodes = d.nodes, c4 = d.notation === "c4";
  const c4Look = (n) => ({ fill: C4[n.kind || "service"], stroke: mixHex(C4[n.kind || "service"], "#000000", 0.75), text: "#FFFFFF", weight: 1, radius: k.K.step.radius });
  const size = nodes.map((n) => {
    if (n.kind === "user" && !c4) return k.actorSize(n.label);
    const b = k.boxSize(n.label), note = n.note ? k.size(n.note, { size: px(12), max: px(200) }) : { w: 0, h: 0 };
    return { w: Math.max(b.w, note.w + 40), h: b.h + (n.note ? note.h + 2 : 0) + (n.kind === "database" ? 14 : 0) + (n.kind === "user" ? 22 : 0), noteH: note.h };
  });
  const tiers = [];
  nodes.forEach((n) => { if (!tiers.includes(n.group || "")) tiers.push(n.group || ""); });
  const at = new Map(nodes.map((n, i) => [n.id, i])), sameTier = (e) => (nodes[at.get(e.from)].group || "") === (nodes[at.get(e.to)].group || "");
  // Neighbours stand far enough apart for the label of an arrow between them.
  const GX = Math.max(px(48), ...d.edges.map((e) => (e.label && sameTier(e) ? k.tagSize(e.label).w + 44 : 0))) * k.gap, GY = px(76) * k.gap, P = px(20);
  const rows = tiers.map((t) => nodes.map((n, i) => i).filter((i) => (nodes[i].group || "") === t));
  const rowW = rows.map((r) => r.reduce((s, i) => s + size[i].w, 0) + GX * (r.length - 1));
  const width = Math.max(...rowW) + 2 * P, pos = [], tier = [], top = [], names = [];
  let y = 0;
  rows.forEach((r, ti) => {
    const name = tiers[ti], nameH = name ? k.size(name, { bold: 1, size: px(12) }).h + 8 : 0, H = Math.max(...r.map((i) => size[i].h));
    top[ti] = y;
    if (name) {
      k.items.push({ t: "rect", x: 0, y, w: width, h: nameH + H + 2 * P, stroke: S.back, weight: 1, dash: true, radius: 12, name });
      names.push({ ti, name, y: y + P - 6 });
    }
    let x = (width - rowW[ti]) / 2;
    r.forEach((i) => { pos[i] = { x, y: y + P + nameH + (H - size[i].h) / 2, w: size[i].w, h: size[i].h }; tier[i] = ti; x += size[i].w + GX; });
    y += nameH + H + 2 * P + GY;
  });
  // A tier's name goes top left, unless a line comes in or goes out through there: then top right.
  const crossTier = d.edges.filter((e) => e.from !== e.to && tier[at.get(e.from)] !== tier[at.get(e.to)]);
  names.forEach(({ ti, name, y: ny }) => {
    const w = k.size(name, { bold: 1, size: px(12) }).w, xs = crossTier.flatMap((e) => [at.get(e.from), at.get(e.to)]).filter((i) => tier[i] === ti).map((i) => pos[i].x + pos[i].w / 2);
    const right = xs.some((x) => x > P - 8 && x < P + w + 8);
    k.text(name, right ? width - P - w : P, ny, { bold: 1, size: px(12), color: S.label });
  });
  const tags = [];
  let under = 0;
  d.edges.forEach((e) => {
    const ia = at.get(e.from), ib = at.get(e.to), a = pos[ia], b = pos[ib];
    if (ia === ib) return;
    const ax = a.x + a.w / 2, bx = b.x + b.w / 2, ay = a.y + a.h / 2;
    let pts, tag;
    const clear = (q) => !pos.some((r, j) => j !== ia && j !== ib && q.slice(1).some((c, s2) => crosses(q[s2], c, r)));
    if (tier[ia] === tier[ib]) {
      const right = b.x > a.x;
      pts = [[right ? a.x + a.w : a.x, ay], [right ? b.x : b.x + b.w, b.y + b.h / 2]];
      tag = [(pts[0][0] + pts[1][0]) / 2, ay];
      if (!clear(pts)) {
        // A box between them: under the row instead, in the tier's bottom padding.
        const cy = Math.max(a.y + a.h, ...pos.filter((r, j) => tier[j] === tier[ia]).map((r) => r.y + r.h)) + P / 2 + 6 * (under++ % 2);
        pts = [[ax, a.y + a.h], [ax, cy], [bx, cy], [bx, b.y + b.h]];
        tag = [(ax + bx) / 2, cy];
      }
    } else {
      const down = tier[ib] > tier[ia], mid = top[down ? tier[ib] : tier[ia]] - GY / 2;
      pts = ax === bx ? [[ax, down ? a.y + a.h : a.y], [bx, down ? b.y : b.y + b.h]] : [[ax, down ? a.y + a.h : a.y], [ax, mid], [bx, mid], [bx, down ? b.y : b.y + b.h]];
      tag = ax === bx ? [ax, (pts[0][1] + pts[1][1]) / 2] : [(ax + bx) / 2, mid];
      if (!clear(pts)) {
        // It skips a tier with a box in the way: cross the tiers between where nothing stands, the gap nearest
        // to it between two boxes, or else the tiers' own margin.
        const near = top[down ? tier[ia] + 1 : tier[ia]] - GY / 2, ya = down ? a.y + a.h : a.y, yb = down ? b.y : b.y + b.h;
        const gaps = pos.flatMap((r) => [r.x - GX / 2, r.x + r.w + GX / 2]).concat([P / 2, width - P / 2]).sort((u, v) => Math.abs(u - ax) - Math.abs(v - ax));
        const cx = [ax, bx].concat(gaps).find((x) => clear([[x, near], [x, mid]])), q = [[ax, ya], [ax, near], [cx, near], [cx, mid], [bx, mid], [bx, yb]];
        pts = q.filter((p2, i2) => i2 === 0 || p2[0] !== q[i2 - 1][0] || p2[1] !== q[i2 - 1][1]);
        tag = cx === bx ? [bx, (mid + yb) / 2] : [(cx + bx) / 2, mid];
      }
    }
    k.line(pts, { dash: c4, name: e.from + " → " + e.to }); // C4 draws relationships dashed
    if (e.label) tags.push([e.label, tag]);
  });
  tags.forEach(([label, p]) => k.tag(label, p[0], p[1]));
  nodes.forEach((n, i) => {
    const p = pos[i], g = "n:" + n.id, look = c4 ? c4Look(n) : k.look(n);
    if (n.kind === "user" && !c4) return k.actor(n, p.x + p.w / 2, p.y);
    let ty = p.y + p.h / 2;
    if (n.kind === "user") {
      // C4's person: a round head over a rounded body, the name inside the body.
      k.items.push({ t: "ellipse", x: p.x + p.w / 2 - 20, y: p.y, w: 40, h: 40, fill: look.fill, stroke: look.stroke, weight: 1, g, name: "Head" });
      k.shape("rect", p.x, p.y + 30, p.w, p.h - 30, Object.assign({}, look, { radius: 18 }), { g, name: n.label });
      ty = p.y + 30 + (p.h - 30) / 2;
    } else
    if (n.kind === "database") {
      // A cylinder: a lid, a body and the bottom curve showing under it.
      const e = 14, side = { arrow: false, color: look.stroke, weight: look.weight || 1, g, radius: 0, name: "Side" };
      k.shape("ellipse", p.x, p.y + p.h - e, p.w, e, look, { g, radius: 0, name: "Bottom" });
      k.items.push({ t: "rect", x: p.x, y: p.y + e / 2, w: p.w, h: p.h - e, fill: look.fill, g, name: n.label });
      k.line([[p.x, p.y + e / 2], [p.x, p.y + p.h - e / 2]], side);
      k.line([[p.x + p.w, p.y + e / 2], [p.x + p.w, p.y + p.h - e / 2]], side);
      k.shape("ellipse", p.x, p.y, p.w, e, look, { g, radius: 0, name: "Lid" });
      ty += e / 4;
    } else k.shape("rect", p.x, p.y, p.w, p.h, look, { g, name: n.label, dash: n.kind === "external" && !c4 });
    const noteH = n.note ? size[i].noteH + 2 : 0;
    k.text(n.label, p.x + p.w / 2, ty - noteH / 2, { cx: 1, cy: 1, max: p.w - 16, color: look.text, bold: c4, g });
    if (n.note) k.text(c4 ? "[" + n.note + "]" : n.note, p.x + p.w / 2, ty - noteH / 2 + k.size(n.label, { max: p.w - 16 }).h / 2 + 2, { cx: 1, size: px(12), max: p.w - 16, color: c4 ? "#FFFFFF" : S.label, g });
  });
  // C4: every diagram has a key. One entry per kind of part drawn, under the diagram.
  const kinds = ["user", "service", "database", "external"].filter((kd) => nodes.some((n) => (n.kind || "service") === kd));
  const keyName = { user: "Person", service: "Service", database: "Database", external: "External system" };
  let lx = 0, ly = Math.max(...pos.map((q) => q.y + q.h)) + P + px(24);
  if (tiers.some(Boolean)) ly = Math.max(ly, y - GY + px(24));
  for (const kd of kinds) {
    const look = c4 ? c4Look({ kind: kd }) : k.K.step, c = S.line, part = { arrow: false, color: c, weight: 1.2, name: "Key" };
    if (kd === "user" && c4) {
      k.items.push({ t: "ellipse", x: lx + 4, y: ly - 1, w: 8, h: 8, fill: look.fill, name: "Key" });
      k.items.push({ t: "rect", x: lx, y: ly + 6, w: 16, h: 10, fill: look.fill, radius: 4, name: "Key" });
    } else if (kd === "user") {
      k.items.push({ t: "ellipse", x: lx + 4, y: ly, w: 8, h: 8, fill: S.bg, stroke: c, weight: 1.2, name: "Key" });
      k.line([[lx + 1, ly + 16], [lx + 2, ly + 10], [lx + 14, ly + 10], [lx + 15, ly + 16]], part);
    } else if (kd === "database") {
      k.items.push({ t: "rect", x: lx, y: ly + 3, w: 16, h: 12, fill: look.fill, stroke: look.stroke, weight: 1, name: "Key" });
      k.items.push({ t: "ellipse", x: lx, y: ly, w: 16, h: 6, fill: look.fill, stroke: look.stroke, weight: 1, name: "Key" });
    } else k.items.push({ t: "rect", x: lx, y: ly + 1, w: 16, h: 14, fill: look.fill, stroke: look.stroke, weight: 1, radius: 3, dash: kd === "external" && !c4, name: "Key" });
    lx += 22 + k.text(keyName[kd], lx + 22, ly + 8, { cy: 1, size: px(12), color: S.label }).w + px(20);
  }
  return k.done();
}

// Sitemap (the tree grows down) and mindmap (it grows out to both sides).
function sceneTree(d, S, m) {
  // A sitemap grows down, or right with direction right (Slickplan's horizontal view): parents left, children right.
  const k = sceneKit(S, m), px = k.px, mind = d.type === "mindmap", wide = mind || d.direction === "right";
  const kids = new Map(d.nodes.map((n) => [n.id, []])), child = new Set();
  d.edges.forEach((e) => { kids.get(e.from).push(e.to); child.add(e.to); });
  const root = d.nodes.find((n) => !child.has(n.id)).id, depth = new Map(), size = new Map(d.nodes.map((n) => [n.id, k.boxSize(n.label)]));
  const walk = (id, dp) => { depth.set(id, dp); kids.get(id).forEach((c) => walk(c, dp + 1)); };
  walk(root, 0);
  // "along" runs away from the root, "across" is the other way.
  const along = (id) => (wide ? size.get(id).w : size.get(id).h), across = (id) => (wide ? size.get(id).h : size.get(id).w);
  const GA = px(wide ? 56 : 48) * k.gap, GC = px(wide ? 14 : 24) * k.gap, level = [], off = [];
  d.nodes.forEach((n) => { const dp = depth.get(n.id); level[dp] = Math.max(level[dp] || 0, along(n.id)); });
  level.reduce((s, v, i) => ((off[i] = s), s + v + GA), 0);
  const span = new Map(), sum = (list) => list.reduce((s, c) => s + span.get(c), 0) + GC * Math.max(0, list.length - 1);
  const measure = (id) => { kids.get(id).forEach(measure); span.set(id, Math.max(across(id), sum(kids.get(id)))); };
  const pos = new Map();
  const place = (id, from, side) => {
    const c = kids.get(id), a = off[depth.get(id)], b = from + (span.get(id) - across(id)) / 2, z = size.get(id);
    pos.set(id, wide ? { x: side > 0 ? a : -a - z.w, y: b } : { x: b, y: a });
    let next = from + (span.get(id) - sum(c)) / 2;
    c.forEach((x) => { place(x, next, side); next += span.get(x) + GC; });
  };
  measure(root);
  if (!mind) place(root, 0, 1);
  else {
    // Half of the branches go right, the rest left, so the map stays balanced.
    const all = kids.get(root), half = Math.ceil(all.length / 2), z = size.get(root);
    pos.set(root, { x: -z.w / 2, y: -z.h / 2 });
    [all.slice(0, half), all.slice(half)].forEach((list, s) => {
      let next = -sum(list) / 2;
      list.forEach((x) => { place(x, next, s ? -1 : 1); next += span.get(x) + GC; });
    });
    // The sides were measured from the root's level; they start beside the root itself.
    const shift = z.w / 2 + GA - off[1];
    pos.forEach((p, id) => { if (id !== root) p.x += (p.x >= 0 ? 1 : -1) * shift; });
  }
  // A mind map colours each branch from the root, its line and its boxes, so the eye follows one topic.
  const hues = mind ? branchHues(S) : [], hue = new Map();
  if (hues.length) kids.get(root).forEach((b, i) => { const paint = (id) => { hue.set(id, hues[i % hues.length]); kids.get(id).forEach(paint); }; paint(b); });
  d.edges.forEach((e) => {
    const a = pos.get(e.from), b = pos.get(e.to), za = size.get(e.from), zb = size.get(e.to);
    if (mind) {
      const right = b.x > a.x;
      k.line([[right ? a.x + za.w : a.x, a.y + za.h / 2], [right ? b.x : b.x + zb.w, b.y + zb.h / 2]], { arrow: false, curve: true, color: hue.get(e.to) || S.line, name: e.from + " → " + e.to });
    } else if (wide) {
      const ay = a.y + za.h / 2, by = b.y + zb.h / 2, mid = b.x - GA / 2;
      k.line(ay === by ? [[a.x + za.w, ay], [b.x, by]] : [[a.x + za.w, ay], [mid, ay], [mid, by], [b.x, by]], { arrow: false, name: e.from + " → " + e.to });
    } else {
      const ax = a.x + za.w / 2, bx = b.x + zb.w / 2, mid = b.y - GA / 2;
      k.line(ax === bx ? [[ax, a.y + za.h], [bx, b.y]] : [[ax, a.y + za.h], [ax, mid], [bx, mid], [bx, b.y]], { arrow: false, name: e.from + " → " + e.to });
    }
  });
  d.nodes.forEach((n) => {
    const p = pos.get(n.id), z = size.get(n.id), dp = depth.get(n.id);
    const h = hue.get(n.id), branch = h && Object.assign({}, k.K.step, { stroke: h, weight: dp === 1 ? 2 : 1.5 }, dp === 1 ? { fill: mixHex(h, S.bg, 0.14) } : null);
    k.box(n, p.x, p.y, z.w, z.h, n.tone ? k.look(n) : dp === 0 ? k.K.start : branch || (dp === 1 ? k.main : k.K.step));
  });
  return k.done(d.edges.some((e) => e.label) ? ["Labels on the edges of a " + d.type + " are not drawn"] : []);
}

// Sequence: who is involved across the top, messages in the order given, downwards.
function sceneSequence(d, S, m) {
  const k = sceneKit(S, m), px = k.px, P = d.nodes, at = new Map(P.map((p, i) => [p.id, i]));
  const head = P.map((p) => (p.kind === "actor" ? k.actorSize(p.label) : k.boxSize(p.label))), headH = Math.max(...head.map((h) => h.h));
  const lab = d.edges.map((e) => (e.label ? k.size(e.label, { size: px(12), max: px(260) }) : { w: 0, h: 0 }));
  // Columns are as far apart as their widest message needs.
  const step = Math.max(px(150), ...head.map((h) => h.w + 24), ...d.edges.map((e, i) => (lab[i].w + 32) / (Math.abs(at.get(e.from) - at.get(e.to)) || 1))) * k.gap;
  const cx = (i) => i * step;
  // Room for fragments: a band for each heading (or else line) above a message, a margin under each fragment's last one.
  const F = d.fragments || [], HEAD = px(26), FOOT = px(10);
  const above = d.edges.map((e, i) => HEAD * (F.filter((f) => f.first === i).length + F.reduce((n, f) => n + (f.else || []).filter((o) => o.at === i).length, 0)));
  const below = d.edges.map((e, i) => FOOT * F.filter((f) => f.last === i).length);
  let y = headH + 28;
  // A call to itself has its label beside the loop, so no room is kept above the line for one.
  const rows = d.edges.map((e, i) => { y += above[i]; const top = y, self = e.from === e.to, h = self ? Math.max(16, lab[i].h) + 30 : lab[i].h + 24; y += h + below[i]; return { top, self, end: top + h }; });
  P.forEach((p, i) => k.line([[cx(i), headH], [cx(i), y + 8]], { arrow: false, dash: true, color: S.back, radius: 0, name: "Lifeline" }));
  const Y = d.edges.map((e, i) => rows[i].top + (rows[i].self ? 8 : lab[i].h + 6));
  // Each fragment spans the lifelines its messages touch, wider by the fragments nested inside it, so frames never cross.
  const inside = (a, b) => a !== b && b.first >= a.first && b.last <= a.last && !(b.first === a.first && b.last === a.last && F.indexOf(b) < F.indexOf(a));
  const depth = (f) => Math.max(0, ...F.filter((g) => inside(f, g)).map((g) => depth(g) + 1));
  // The bands above message i, top to bottom: else lines first (outer fragment first), then fragments starting there.
  const band = (i, who) => {
    const elses = F.filter((f) => (f.else || []).some((o) => o.at === i)).sort((a, b) => depth(b) - depth(a)).map((f) => f.else.find((o) => o.at === i));
    const starts = F.filter((f) => f.first === i).sort((a, b) => depth(b) - depth(a));
    return elses.concat(starts).indexOf(who);
  };
  const frames = () => F.forEach((f) => {
    const run = d.edges.slice(f.first, f.last + 1), cols = run.flatMap((e) => [at.get(e.from), at.get(e.to)]);
    const pad = px(22) + px(10) * depth(f), selfW = run.some((e) => e.from === e.to) ? Math.max(...run.filter((e) => e.from === e.to).map((e) => 56 + k.size(e.label || "", { size: px(12) }).w)) : 0;
    const x0 = cx(Math.min(...cols)) - pad, x1 = Math.max(cx(Math.max(...cols)) + pad, cx(Math.max(...cols)) + selfW + px(10));
    // Its top is one of the bands kept above its first message, its bottom one of the margins under its last;
    // outer fragments take the outer band and margin.
    const y0 = rows[f.first].top - above[f.first] + HEAD * band(f.first, f) + px(2);
    const y1 = rows[f.last].end + FOOT * (F.filter((g) => g.last === f.last && depth(g) < depth(f)).length + 1) - px(4);
    // The operator in a pentagon at the top left, the guard beside it. Its patch of background goes first, so the
    // lifelines and bars run under the word while the frame's own edge stays drawn over the patch.
    const z = k.size(f.kind, { bold: 1, size: px(12) }), tw = z.w + 16, th = z.h + 8;
    k.items.push({ t: "rect", x: x0, y: y0, w: tw, h: th, fill: S.bg, name: "Operator" });
    k.items.push({ t: "rect", x: x0, y: y0, w: x1 - x0, h: y1 - y0, stroke: S.line, weight: 1, name: f.kind + (f.label ? " [" + f.label + "]" : "") });
    k.line([[x0, y0 + th], [x0 + tw - 6, y0 + th], [x0 + tw, y0 + th - 6], [x0 + tw, y0]], { arrow: false, color: S.line, weight: 1, name: "Operator" });
    k.text(f.kind, x0 + 8, y0 + 4, { bold: 1, size: px(12), color: S.title });
    // A guard on a patch of background, so no lifeline runs through its words.
    const guard = (str, gx, gy) => { const g = k.size(str, { size: px(12) }); k.items.push({ t: "rect", x: gx - 3, y: gy, w: g.w + 6, h: g.h, fill: S.bg, name: "Guard" }); k.text(str, gx, gy, { size: px(12), color: S.label }); };
    if (f.label) guard("[" + f.label + "]", x0 + tw + 8, y0 + 4);
    (f.else || []).forEach((o) => {
      const ly = rows[o.at].top - above[o.at] + HEAD * band(o.at, o) + px(4);
      k.line([[x0, ly], [x1, ly]], { arrow: false, dash: true, color: S.line, weight: 1, name: "Else" });
      guard("[" + (o.label || "else") + "]", x0 + 8, ly + 4);
    });
  });
  // Activation: a participant is busy from the call it gets until its reply to the caller.
  const BW = 10, bars = [];
  d.edges.forEach((e, i) => {
    if (e.kind === "reply" || e.from === e.to) return;
    const j = d.edges.findIndex((r, n) => n > i && r.kind === "reply" && r.from === e.to && r.to === e.from);
    if (j > 0) bars.push({ p: at.get(e.to), y0: Y[i], y1: Y[j] });
  });
  bars.forEach((b) => k.items.push({ t: "rect", x: cx(b.p) - BW / 2, y: b.y0, w: BW, h: b.y1 - b.y0, fill: S.bg, stroke: S.line, weight: 1, name: "Activation" }));
  frames(); // over the bars, under the messages
  // A message starts and ends at the edge of a bar its lifeline has at that height.
  const busy = (p, yy) => bars.some((b) => b.p === p && yy >= b.y0 - 0.5 && yy <= b.y1 + 0.5);
  const end = (p, yy, toward) => cx(p) + (busy(p, yy) ? Math.sign(toward - cx(p)) * BW / 2 : 0);
  d.edges.forEach((e, i) => {
    const pa = at.get(e.from), pb = at.get(e.to), ya = Y[i], reply = e.kind === "reply";
    const a = end(pa, ya, cx(pb)), b = end(pb, ya, cx(pa));
    if (rows[i].self) {
      const s = cx(pa) + (busy(pa, ya) ? BW / 2 : 0);
      k.line([[s, ya], [s + 40, ya], [s + 40, ya + 16], [s, ya + 16]], { name: e.label || "Message" });
      if (e.label) k.text(e.label, s + 48, ya + 8, { cy: 1, size: px(12), color: S.label });
    } else {
      // UML: a call the sender waits on has a filled head, one it does not wait on (async) an open head, an answer is dashed.
      k.line([[a, ya], [b, ya]], { arrow: reply || e.kind === "async" ? "open" : true, dash: reply, color: reply ? S.back : S.line, radius: 0, name: e.label || "Message" });
      if (e.label) k.text(e.label, (a + b) / 2, rows[i].top, { cx: 1, size: px(12), max: px(260), color: S.label });
    }
  });
  P.forEach((p, i) => {
    if (p.kind === "actor") k.actor(p, cx(i), headH - head[i].h);
    else k.box(p, cx(i) - head[i].w / 2, headH - head[i].h, head[i].w, head[i].h, k.look(p)); // a rectangle head, in colour only when the caller gives it a tone
  });
  return k.done(d.edges.length ? [] : ["No messages: a sequence diagram is about who calls whom"]);
}

// Use case: the system as a box of ovals, the people who start things on its
// left, the ones it calls on its right.
function sceneUsecase(d, S, m) {
  const k = sceneKit(S, m), px = k.px, actors = d.nodes.filter((n) => n.kind === "actor"), cases = d.nodes.filter((n) => n.kind !== "actor");
  const isRight = (a) => !d.edges.some((e) => e.from === a.id) && d.edges.some((e) => e.to === a.id);
  const sides = [actors.filter((a) => !isRight(a)), actors.filter(isRight)];
  const cz = cases.map((c) => { const z = k.size(c.label, { max: px(170) }); return { w: z.w + 56, h: Math.max(px(48), z.h + 28) }; });
  const nCols = cases.length > 6 ? 2 : 1, per = Math.ceil(cases.length / nCols) || 1, cw = Math.max(px(160), ...cz.map((z) => z.w));
  const GY = px(36) * k.gap, GX = px(64), P = px(28), AG = px(96);
  const colH = (c) => cz.slice(c * per, (c + 1) * per).reduce((s, z) => s + z.h + GY, -GY);
  const H = Math.max(px(120), colH(0), nCols > 1 ? colH(1) : 0) + 2 * P, W = nCols * cw + (nCols - 1) * GX + 2 * P;
  const az = sides.map((list) => list.map((a) => k.actorSize(a.label))), sideW = az.map((list) => (list.length ? Math.max(...list.map((z) => z.w)) : 0));
  const bx = sides[0].length ? sideW[0] + AG : 0, pos = new Map();
  k.items.push({ t: "rect", x: bx, y: 0, w: W, h: H, fill: S.bg, stroke: S.line, weight: 1, radius: 4, name: "System" });
  if (d.title) k.text(d.title, bx + 12, 8, { bold: 1, size: px(13), max: W - 24, color: S.title }); // UML: the subject's name, top left
  cases.forEach((c, i) => {
    const col = Math.floor(i / per), z = cz[i];
    const y = P + (H - 2 * P - colH(col)) / 2 + cz.slice(col * per, i).reduce((s, q) => s + q.h + GY, 0);
    pos.set(c.id, { x: bx + P + col * (cw + GX), y, w: cw, h: z.h, col, row: i - col * per });
  });
  sides.forEach((list, s) => list.forEach((a, i) => {
    const z = az[s][i], x = s ? bx + W + AG + sideW[1] / 2 : sideW[0] / 2;
    pos.set(a.id, { x: x - z.w / 2, y: (H * (i + 1)) / (list.length + 1) - z.h / 2, w: z.w, h: z.h, actor: true });
  }));
  const tags = [];
  let side = 0; // runs around the right of the column, each in its own lane
  d.edges.forEach((e) => {
    const a = pos.get(e.from), b = pos.get(e.to);
    if (e.from === e.to) return;
    const mid = (p) => [p.x + p.w / 2, p.y + (p.actor ? 24 : p.h / 2)], ma = mid(a), mb = mid(b);
    // Each end leaves from the side that faces the other.
    const edge = (p, c, to) => (p.actor ? [c[0] + (to[0] > c[0] ? 16 : -16), c[1]] : [to[0] > c[0] ? p.x + p.w : p.x, c[1]]);
    let pts;
    if (!a.actor && !b.actor && a.col === b.col) {
      const down = b.y > a.y;
      if (Math.abs(a.row - b.row) === 1) pts = [[ma[0], down ? a.y + a.h : a.y], [mb[0], down ? b.y : b.y + b.h]];
      else { const out = a.x + a.w + 6 + 8 * (side++ % 3); pts = [[a.x + a.w, ma[1]], [out, ma[1]], [out, mb[1]], [b.x + b.w, mb[1]]]; }
    } else pts = [edge(a, ma, mb), edge(b, mb, ma)];
    const link = a.actor || b.actor;
    k.line(pts, { arrow: link ? false : "open", dash: !link, name: e.from + " → " + e.to });
    // The label sits beside an upright line, not on it: the line is short.
    const upright = pts.length > 2 || pts[0][0] === pts[1][0], end = pts[pts.length - 1];
    // A run around the side carries its label on itself; a short upright line has it beside.
    // UML writes the two stereotypes in guillemets: «include», «extend».
    const tagText = /^(include|extend)$/i.test(e.label || "") ? "«" + e.label.toLowerCase() + "»" : e.label;
    if (e.label) tags.push([tagText, pts.length > 2 ? [pts[1][0], (pts[1][1] + pts[2][1]) / 2] : [(pts[0][0] + end[0]) / 2 + (upright ? k.tagSize(tagText).w / 2 + 8 : 0), (pts[0][1] + end[1]) / 2]]);
  });
  d.nodes.forEach((n) => {
    const p = pos.get(n.id), look = k.look(n);
    if (p.actor) return k.actor(n, p.x + p.w / 2, p.y);
    k.shape("ellipse", p.x, p.y, p.w, p.h, look, { g: "n:" + n.id, name: n.label, radius: 0 });
    k.text(n.label, p.x + p.w / 2, p.y + p.h / 2, { cx: 1, cy: 1, max: px(170), color: look.text, g: "n:" + n.id });
  });
  tags.forEach(([label, p]) => k.tag(label, p[0], p[1])); // over the ovals: a label beside a short run may reach onto one
  return k.done(actors.length ? [] : ["No actor: a use case diagram shows who uses the system"]);
}

// What a scene is painted with: text measured and written in the diagram's fonts, and one layer per item.
async function scenePainter(S, words) {
  const fonts = await diagramFonts(S, words);
  for (const f in fonts) await figma.loadFontAsync(fonts[f]);
  const solid = (hex) => [{ type: "SOLID", color: hexToRGB(hex) }];
  const write = (str, size, bold, max) => {
    const t = figma.createText();
    t.fontName = bold ? fonts.title : fonts.text;
    t.fontSize = size;
    t.characters = str;
    if (max && t.width > max) {
      t.textAutoResize = "HEIGHT";
      t.resize(max, t.height);
    }
    return t;
  };
  // Only Figma knows how big a text is: write it, read its size, take it away again.
  const known = new Map();
  const m = (str, size, bold, max) => {
    const key = [str, size, bold, max].join("\u0001");
    if (!known.has(key)) {
      const t = write(str, size, bold, max);
      known.set(key, { w: t.width, h: t.height });
      t.remove();
    }
    return known.get(key);
  };
  // The layer for one item, and the item's top-left in scene coordinates; the caller places it.
  const paint = async (it) => {
    let n, x = it.x, y = it.y;
    if (it.t === "text") {
      n = write(it.text, it.size, it.bold, it.w + 0.5);
      n.fills = solid(it.color);
      if (it.align !== "LEFT") n.textAlignHorizontal = it.align;
      n.name = it.text;
      // Turned about its top-left, it then runs upwards from there: that corner goes to the bottom of its box.
      if (it.rot) { n.rotation = it.rot; y = it.y + it.w; }
    } else if (it.t === "line") {
      const p = it.pts, last = p.length - 1;
      x = Math.min.apply(null, p.map((q) => q[0]));
      y = Math.min.apply(null, p.map((q) => q[1]));
      n = figma.createVector();
      const bend = it.curve && last === 1 ? (p[1][0] - p[0][0]) / 2 : 0;
      await n.setVectorNetworkAsync({
        vertices: p.map((q, i) => ({ x: q[0] - x, y: q[1] - y, strokeCap: it.arrow && i === last ? (it.arrow === "open" ? "ARROW_LINES" : "ARROW_EQUILATERAL") : "NONE", cornerRadius: i && i < last ? it.radius || 0 : 0 })),
        segments: p.slice(1).map((q, i) => (bend ? { start: i, end: i + 1, tangentStart: { x: bend, y: 0 }, tangentEnd: { x: -bend, y: 0 } } : { start: i, end: i + 1 })),
        regions: [],
      });
      n.strokes = solid(it.color);
      n.strokeWeight = it.weight;
      n.fills = [];
      if (it.dash) n.dashPattern = [6, 4];
      n.name = it.name || "Line";
    } else {
      n = it.t === "ellipse" ? figma.createEllipse() : it.t === "diamond" ? figma.createPolygon() : figma.createRectangle();
      if (it.t === "diamond") n.pointCount = 4;
      n.resize(Math.max(it.w, 1), Math.max(it.h, 1));
      n.fills = it.image ? [{ type: "IMAGE", imageHash: it.image, scaleMode: "CROP", imageTransform: [[1, 0, 0], [0, it.crop || 1, 0]] }] : it.fill ? solid(it.fill) : [];
      if (it.stroke) {
        n.strokes = solid(it.stroke);
        n.strokeWeight = it.weight || 1;
        if (it.dash) n.dashPattern = [6, 4];
      }
      if (it.radii) [n.topLeftRadius, n.topRightRadius, n.bottomRightRadius, n.bottomLeftRadius] = it.radii;
      else if (it.radius && it.t !== "ellipse") n.cornerRadius = Math.min(it.radius, Math.min(it.w, it.h) / 2);
      n.name = it.name || (it.t === "rect" ? "Box" : it.t === "ellipse" ? "Oval" : "Diamond");
    }
    return { n, x, y };
  };
  return { m, write, solid, paint };
}

// The layers of a diagram's nodes that still sit in its frame, and their boxes in the frame's coordinates.
async function layersOf(frame, ids) {
  const out = {};
  for (const id in ids) {
    const n = await figma.getNodeByIdAsync(ids[id]);
    if (n && !n.removed && n.parent === frame) out[id] = n;
  }
  return out;
}
const boxesOf = (layers) => {
  const out = {};
  for (const id in layers) out[id] = [layers[id].x, layers[id].y, layers[id].width, layers[id].height].map(Math.round);
  return out;
};

// Redraws the lines of a graph diagram (state, ERD) that meet a box the user moved or resized; true when it did.
async function rerouteDiagram(frame) {
  let d = null;
  try { d = JSON.parse(frame.getPluginData("diagram")); } catch (e) {}
  if (!d || !d.layers) return false;
  const L = d.layers, now = boxesOf(await layersOf(frame, L.nodes));
  const moved = new Set(Object.keys(now).filter((id) => String(now[id]) !== String(L.boxes[id])));
  if (!moved.size) return false;
  // shortcut: a loop on one box, and a box dragged out of the frame, keep their old lines; redraw the diagram for those.
  const todo = d.edges.map((e, i) => i).filter((i) => {
    const e = d.edges[i];
    return e.from !== e.to && now[e.from] && now[e.to] && (moved.has(e.from) || moved.has(e.to));
  });
  const S = lookFor(d.type, d.style && d.style.kinds && d.style.tones ? d.style : DIAGRAM_STYLE), erd = d.type === "erd";
  const { m, paint } = await scenePainter(S, todo.map((i) => d.edges[i].label || ""));
  let at = 0; // under the boxes, as when drawn
  for (const i of todo) {
    const e = d.edges[i];
    for (const id of L.edges[i].ids) {
      const old = await figma.getNodeByIdAsync(id);
      if (old && !old.removed) old.remove();
    }
    // shortcut: lines are not routed around other boxes, and several lines on one side meet at its middle. Upgrade if users ask.
    const k = sceneKit(S, m), node = (id) => d.nodes.find((n) => n.id === id), j = erd ? erdJoin(node(e.from), node(e.to)) : null;
    k.notation = d.notation;
    const pts = j ? routeRows(now[e.from], now[e.to], erdRowY(k.px, j.a, now[e.from][3]), erdRowY(k.px, j.b, now[e.to][3])) : routeBetween(now[e.from], now[e.to]);
    const seg = Math.floor((pts.length - 1) / 2), mid = [(pts[seg][0] + pts[seg + 1][0]) / 2, (pts[seg][1] + pts[seg + 1][1]) / 2];
    graphEdge(k, S, erd, e, i, pts, L.edges[i].back, mid);
    L.edges[i].ids = [];
    for (const it of k.items) {
      const { n, x, y } = await paint(it);
      frame.insertChild(at++, n);
      n.x = x;
      n.y = y;
      L.edges[i].ids.push(n.id);
    }
  }
  L.boxes = now;
  frame.setPluginData("diagram", JSON.stringify(d));
  return true;
}

// Paints a scene into frame, which is empty: new, or cleared for a redraw.
// A screen flow shows the frames themselves: each node's screen exported once, small, as an image. A tall page shows
// its top part. Screens that cannot be found are drawn blank, and said.
async function screenThumbs(nodes, px, warnings) {
  const MAX = px(440);
  return Promise.all(nodes.map(async (n) => {
    if (!n.screen) return n;
    const f = await figma.getNodeByIdAsync(n.screen);
    if (!f || !("exportAsync" in f) || !f.width) {
      warnings.push('Screen "' + n.screen + '" of node "' + n.id + '" is not in this file: it is drawn blank');
      return Object.assign({ label: n.id }, n);
    }
    // A phone screen 200 wide, a wide (desktop, tablet) one 280, so its words stay about as big.
    const W = f.width > f.height ? px(280) : px(200), full = W * f.height / f.width, h = Math.min(full, MAX);
    const bytes = await f.exportAsync({ format: "PNG", constraint: { type: "WIDTH", value: W * 2 } });
    // The layers that lead somewhere in the prototype, by where they lead, scaled onto the picture: a line to that
    // screen starts from the button itself. Only those in the part of the page the picture shows.
    const hot = {}, k = W / f.width, fb = f.absoluteBoundingBox;
    const linked = fb && f.findAll ? f.findAll((c) => Array.isArray(c.reactions) && c.reactions.length > 0) : [];
    for (const c of linked) {
      const b = c.absoluteBoundingBox;
      if (!b) continue;
      for (const r of c.reactions) for (const a of r.actions || (r.action ? [r.action] : [])) {
        if (!a || a.type !== "NODE" || !a.destinationId || hot[a.destinationId]) continue;
        const box = { x: (b.x - fb.x) * k, y: (b.y - fb.y) * k, w: b.width * k, h: b.height * k };
        if (box.y + box.h <= h) hot[a.destinationId] = box;
      }
    }
    return Object.assign({}, n, { label: n.label || f.name, thumb: { w: W, h, crop: h / full, hash: figma.createImage(bytes).hash, hot } });
  }));
}

async function drawScene(frame, spec, scene) {
  const shown = [];
  if (spec.type === "screenflow") spec = Object.assign({}, spec, { stored: spec.nodes, nodes: await screenThumbs(spec.nodes, (n) => Math.round(n * ((spec.style && spec.style.scale) || 1)), shown) });
  const { nodes, edges, title, type } = spec, PAD = 40;
  const S = lookFor(spec.type, spec.style && spec.style.kinds && spec.style.tones ? spec.style : DIAGRAM_STYLE);
  const words = [title];
  for (const n of nodes) {
    words.push(n.label || "", n.note || "", n.group || "");
    for (const f of n.fields || []) words.push(f.name || "", f.type || "", f.text || "");
  }
  const { m, write, solid, paint } = await scenePainter(S, words.concat(edges.map((e) => e.label || "")));
  const sc = scene(spec, S, m);
  frame.name = title || DIAGRAM_TYPES[type].name;
  frame.fills = solid(S.bg);
  frame.cornerRadius = 16;
  let top = PAD, wide = sc.w;
  if (title) {
    const t = write(title, Math.round(18 * (S.scale || 1)), true);
    t.fills = solid(S.title);
    t.name = title; // named as drawn, so a retyped title is seen
    frame.appendChild(t);
    t.x = PAD;
    t.y = PAD;
    top += t.height + 24;
    wide = Math.max(wide, t.width);
  }
  const groups = new Map(), edgeLayers = edges.map(() => []);
  for (const it of sc.items) {
    const { n, x, y } = await paint(it);
    frame.appendChild(n);
    n.x = PAD + x;
    n.y = top + y;
    if (it.g) groups.set(it.g, (groups.get(it.g) || []).concat(n));
    if (it.e !== undefined) edgeLayers[it.e].push(n.id);
  }
  // What belongs to one node moves as one: a group named after it.
  const ids = {};
  for (const n of nodes) {
    const parts = groups.get("n:" + n.id);
    if (!parts) continue;
    // Grouped where its first layer was, not on top: what was drawn after it (an edge's label) stays over it.
    const one = parts.length > 1 ? figma.group(parts, frame, frame.children.indexOf(parts[0])) : parts[0];
    one.name = n.label || n.kind || n.id;
    ids[n.id] = one.id;
  }
  frame.resize(Math.max(wide, 1) + 2 * PAD, sc.h + top + PAD);
  // The model is kept whole on the frame: the layers alone do not say what connects to what.
  // Graph types also keep which layers draw each node and edge, and where the boxes were, so dragging a box can redraw its lines.
  const layers = sc.items.some((it) => it.e !== undefined) ? {
    nodes: ids, boxes: boxesOf(await layersOf(frame, ids)),
    edges: edgeLayers.map((l, i) => ({ ids: l, back: sc.items.some((it) => it.e === i && it.back) })),
  } : undefined;
  frame.setPluginData("diagram", JSON.stringify({ type, title, style: spec.style, direction: spec.direction, scene: true, nodes: spec.stored || nodes, edges, fragments: spec.fragments.length ? spec.fragments : undefined, notation: spec.notation || undefined, nodeLayers: ids, layers }));
  const out = Object.assign(summarize(frame), { diagram: type, nodes: ids, edges: edges.length });
  const warnings = spec.notes.concat(shown, sc.warnings, modelWarnings(type, nodes, edges));
  if (warnings.length) out.warnings = warnings;
  return out;
}

// Holes in the model of the types drawn as a scene, as a userflow has diagramWarnings: things to ask the user, never to fill in.
function modelWarnings(type, nodes, edges) {
  const w = [], name = (n) => '"' + (n.label || n.id) + '"', byId = new Map(nodes.map((n) => [n.id, n]));
  const outs = (n) => edges.filter((e) => e.from === n.id && e.to !== n.id), ins = (n) => edges.filter((e) => e.to === n.id && e.from !== n.id);
  if (type === "activity") return diagramWarnings(nodes, edges);
  if (type === "erd") {
    for (const n of nodes) if ((n.fields || []).length && !n.fields.some((f) => f.key === "pk")) w.push("Table " + name(n) + " has no primary key (pk): which column, or columns, tell one row from another?");
    for (const e of edges) if (!erdEnds(e.label)) w.push("Relation " + name(byId.get(e.from)) + " → " + name(byId.get(e.to)) + " has no cardinality: is it 1 : 1, 1 : N or N : M?");
  }
  if (type === "bpmn") {
    // A flow between two pools is a message, not a step of either process: each pool's own flow is checked alone.
    const pool = (id) => (byId.get(id) || {}).pool || "", msgs = edges.filter((e) => pool(e.from) !== pool(e.to));
    edges = edges.filter((e) => pool(e.from) === pool(e.to));
    for (const e of msgs) for (const id of [e.from, e.to]) if (["gateway", "parallel"].includes(byId.get(id).kind))
      w.push("Message flow " + name(byId.get(e.from)) + " → " + name(byId.get(e.to)) + " touches a gateway; BPMN lets a message flow start or end only at a task or an event");
    for (const n of nodes) {
      const kind = n.kind || "task", o = outs(n);
      if (kind !== "end" && !o.length) w.push(name(n) + " leads nowhere: what happens next, or is it an end event?");
      if (kind !== "start" && !ins(n).length) w.push(name(n) + " cannot be reached: no flow leads into it");
      if (kind === "gateway" && o.length > 1 && o.some((e) => !e.label)) w.push("Gateway " + name(n) + " has a branch with no condition");
    }
    // Only one branch of an exclusive gateway runs, so a parallel gateway waiting for two of them waits forever.
    const reach = (from) => {
      const seen = new Set([from]);
      for (const todo = [from]; todo.length; ) {
        const u = todo.pop();
        for (const e of edges) if (e.from === u && !seen.has(e.to)) { seen.add(e.to); todo.push(e.to); }
      }
      return seen;
    };
    for (const g of nodes.filter((n) => n.kind === "gateway" && outs(n).length > 1)) {
      const branches = outs(g).map((e) => reach(e.to));
      for (const j of nodes.filter((n) => n.kind === "parallel" && ins(n).length > 1))
        if (branches.filter((r) => r.has(j.id)).length > 1) w.push("Parallel gateway " + name(j) + " waits for branches of exclusive gateway " + name(g) + ", of which only one runs: the process stops there. Join them with a gateway (kind gateway) instead");
    }
  }
  if (type === "state") {
    for (const n of nodes) {
      if (n.kind === "start" || n.kind === "end") continue;
      if (!outs(n).length) w.push("Nothing leaves state " + name(n) + ": is it a final state (an edge to an end)?");
      if (!ins(n).length) w.push("No transition leads into state " + name(n) + ": how does it begin?");
    }
    if (!nodes.some((n) => n.kind === "start")) w.push("No start: which state does it begin in?");
  }
  if (type === "usecase") {
    const actor = (id) => (byId.get(id) || {}).kind === "actor";
    for (const n of nodes) if (n.kind !== "actor" && !edges.some((e) => (e.from === n.id && (actor(e.to) || e.label)) || (e.to === n.id && (actor(e.from) || e.label))))
      w.push("Use case " + name(n) + " has no actor and is not included in or extending another: who starts it?");
  }
  return w;
}

// ---------- web → Figma ----------

// The auto layout that puts children exactly where the browser did, worked out from where they are: their order
// along the flow, one gap between all of them, and one alignment across it. null when no auto layout would: the
// children then keep their own places. boxes are the children's boxes in the frame, in order (abs: taken out of the
// flow; fill: may stretch across; grow: grows along); dir is the CSS flex direction ("" for a block, which stacks
// downwards, or sits in a row). css is the box's own: pad (inside the border, top right bottom left), justify, and
// one (a single child is enough: the box draws something around it).
// Where the page's padding and justify-content put the children where they are, those are used, so the frame
// keeps behaving like the page when it is edited: it hugs what it holds, children fill across or grow along.
function webLayout(boxes, W, H, dir, css) {
  css = css || {};
  const flow = boxes.map((b, i) => Object.assign({ i }, b)).filter((b) => !b.abs), pad = css.pad || [0, 0, 0, 0];
  if (/reverse/.test(dir) || flow.length < (css.one ? 1 : 2)) return null;
  const near = (a, b) => Math.abs(a - b) <= 1, same = (list) => list.every((v) => near(v, list[0]));
  const r = (v) => Math.max(0, Math.round(v * 100) / 100);
  const along = (row) => {
    const A = row ? "x" : "y", AL = row ? "w" : "h", C = row ? "y" : "x", CL = row ? "h" : "w", size = row ? W : H, cross = row ? H : W;
    const [pS, pE] = row ? [pad[3], pad[1]] : [pad[0], pad[2]];
    const gaps = flow.slice(1).map((b, i) => b[A] - (flow[i][A] + flow[i][AL]));
    if (gaps.some((g) => g < -0.5 || Math.abs(g - gaps[0]) > 1)) return null;
    const gap = gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : 0;
    const last = flow[flow.length - 1], start = flow[0][A], end = size - (last[A] + last[AL]);
    if (start < -0.5 || end < -0.5) return null;
    const grow = flow.filter((b) => b.grow).map((b) => b.i);
    // The page's padding and justify-content choose how the main axis behaves; the padding itself is always where the
    // children are, so nothing moves by the rounding between the two. A growing child needs the end kept too.
    let justify = "MIN", padS = start, padE = grow.length ? end : 0, hugMain = false;
    if (/space-between/.test(css.justify) && flow.length > 1 && near(start, pS) && near(end, pE)) [justify, padE] = ["SPACE_BETWEEN", end];
    else if (near(start, pS) && near(end, pE)) [padE, hugMain] = [end, !grow.length];
    else if (/center/.test(css.justify) && !grow.length && start >= pS - 0.5 && near(start - pS, end - pE)) [justify, padS, padE] = ["CENTER", pS, pE];
    else if (/end/.test(css.justify) && !grow.length && start >= pS - 0.5 && near(end, pE)) [justify, padS, padE] = ["MAX", Math.min(start, pS), end];
    const starts = flow.map((b) => b[C]), ends = flow.map((b) => cross - b[C] - b[CL]), mids = flow.map((b) => b[C] + b[CL] / 2 - cross / 2);
    let align, before, after;
    // Centred when every child sits in the middle (it stays there when one changes height), else by their starts or ends.
    if (same(mids) && Math.abs(mids[0]) <= 1) { align = "CENTER"; before = after = Math.max(0, Math.min(...starts, ...ends)); }
    else if (same(starts) && starts[0] >= -0.5) [align, before, after] = ["MIN", starts[0], Math.max(0, Math.min(...ends))];
    else if (same(ends) && ends[0] >= -0.5) [align, before, after] = ["MAX", Math.max(0, Math.min(...starts)), ends[0]];
    else return null;
    // Across: a frame or wrapping text as wide (tall) as the room is filling it; otherwise the frame may hug.
    const fill = flow.filter((b) => b.fill && near(b[CL], cross - before - after) && near(b[C], before)).map((b) => b.i);
    const hugCross = !fill.length && near(cross, Math.max(...flow.map((b) => b[CL])) + before + after);
    const [top, rgt, bot, lft] = row ? [before, padE, after, padS] : [padS, after, padE, before];
    return { mode: row ? "HORIZONTAL" : "VERTICAL", gap: r(gap), top: r(top), right: r(rgt), bottom: r(bot), left: r(lft), align, justify, hugMain, hugCross, fill, grow };
  };
  return along(dir === "row") || (dir === "" ? along(true) : null);
}

// Linear gradient from a CSS angle (0deg points up, 90deg right) as Figma's transform from the box to the gradient,
// which runs along x: the CSS gradient line through the centre, as long as a unit box's projection on it.
function webGradientTransform(deg) {
  const a = (deg * Math.PI) / 180, s = Math.sin(a), c = Math.cos(a), L = Math.abs(s) + Math.abs(c);
  return [[s / L, -c / L, 0.5 - (0.5 * (s - c)) / L], [c / L, s / L, 0.5 - (0.5 * (c + s)) / L]];
}

// A captured gradient as a fill. Figma's round one is centred in its unit box and reaches its sides.
function webGradient(g) {
  const r = g.radial, stops = g.stops.map((t) => ({ position: Math.min(1, Math.max(0, t.at)), color: { r: t.c[0] / 255, g: t.c[1] / 255, b: t.c[2] / 255, a: t.c[3] } }));
  if (!r) return { type: "GRADIENT_LINEAR", gradientTransform: webGradientTransform(g.angle), gradientStops: stops };
  const [cx, cy, rx, ry] = r;
  return { type: "GRADIENT_RADIAL", gradientTransform: [[0.5 / rx, 0, 0.5 - (0.5 * cx) / rx], [0, 0.5 / ry, 0.5 - (0.5 * cy) / ry]], gradientStops: stops };
}

const WEB_WEIGHTS = { 100: ["Thin", "Hairline"], 200: ["ExtraLight", "Extra Light", "UltraLight"], 300: ["Light"], 400: ["Regular", "Normal", "Book", "Roman"], 500: ["Medium"],
  600: ["SemiBold", "Semi Bold", "DemiBold", "Demi Bold"], 700: ["Bold"], 800: ["ExtraBold", "Extra Bold", "UltraBold"], 900: ["Black", "Heavy"] };
const WEB_GENERIC = { "sans-serif": "Inter", "system-ui": "Inter", "-apple-system": "Inter", blinkmacsystemfont: "Inter", "ui-sans-serif": "Inter", "segoe ui": "Inter", serif: "Georgia", "ui-serif": "Georgia", monospace: "Roboto Mono", "ui-monospace": "Roboto Mono" };

// The font Figma has that is nearest the page's: the first family of the stack this computer has, the style nearest
// the weight. fonts maps a lower-case family to [its name, its styles].
function webFont(fonts, stack, weight, italic, text) {
  const fams = String(stack || "").split(",").map((f) => f.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
  // A site serves a known font under a name of its own ("Shopify-Inter", Next.js's "__Roboto_Mono_a1b2c3"): that font
  // comes before the stand-ins further down the stack.
  let near = null;
  if (fams[0] && !fonts.has(fams[0].toLowerCase()) && !WEB_GENERIC[fams[0].toLowerCase()]) {
    const w = fams[0].toLowerCase().split(/[\s_-]+/).filter(Boolean);
    for (let n = w.length; n && !near; n--) for (let i = 0; i + n <= w.length && !near; i++) {
      const name = w.slice(i, i + n).join(" ");
      if (name.length > 3) near = fonts.get(name) || null;
    }
  }
  if (near) return Object.assign(webFont(fonts, near[0], weight, italic, text), { near: true });
  let fam = fams.map((f) => fonts.get(f.toLowerCase())).find(Boolean), missing = null;
  // The page's own font is the first of its stack (the browser loaded it); one further down is a stand-in, so say so.
  if (fams[0] && !fonts.has(fams[0].toLowerCase()) && !WEB_GENERIC[fams[0].toLowerCase()]) missing = fams[0];
  if (!fam) {
    const generic = fams.map((f) => WEB_GENERIC[f.toLowerCase()]).find(Boolean);
    missing = missing || fams.find((f) => !WEB_GENERIC[f.toLowerCase()]) || null;
    const cjk = /[\u3040-\u30ff\u3400-\u9fff]/.test(text || "");
    fam = (cjk && JP_FONTS.map((f) => fonts.get(f.toLowerCase())).find(Boolean)) || fonts.get((generic || "Inter").toLowerCase()) || fonts.get("inter");
  }
  if (!fam) return { family: "Inter", style: "Regular", missing };
  const [family, styles] = fam, w = Math.min(900, Math.max(100, Math.round(weight / 100) * 100));
  const order = Object.keys(WEB_WEIGHTS).map(Number).sort((a, b) => Math.abs(a - w) - Math.abs(b - w) || b - a);
  for (const it of italic ? [true, false] : [false]) for (const k of order) for (const n of WEB_WEIGHTS[k]) {
    const st = it ? (n === "Regular" ? "Italic" : n + " Italic") : n;
    if (styles.includes(st)) return { family, style: st, missing };
  }
  return { family, style: styles.includes("Regular") ? "Regular" : styles[0], missing };
}

// Another font than the page's is wider or narrower: the letters move a little closer or apart, so that a line is as
// long as it was, and a paragraph breaks into as many lines.
function webFit(t, n) {
  const size = n.font.size, ls = n.font.ls || 0, most = 0.07 * size, count = [...n.text].length;
  const space = (d) => { t.letterSpacing = { unit: "PIXELS", value: ls + d }; };
  if (n.lines <= 1) {
    const d = (n.w - t.width) / Math.max(1, count);
    if (Math.abs(n.w - t.width) > 1) space(Math.max(-most, Math.min(most, d)));
    return;
  }
  if (!n.font.lh) return;
  const lines = () => Math.round(t.height / n.font.lh), was = lines();
  if (was === n.lines) return;
  for (let k = 1; k <= 7; k++) {
    space(((was > n.lines ? -k : k) * size) / 100);
    if (was > n.lines ? lines() <= n.lines : lines() >= n.lines) return;
  }
  if (was < n.lines) space(0); // too few lines harm nothing; letters far apart do
}

// Draws what import_web captured: one frame per width, or per screen of a recorded flow, beside the page's content.
// CSS mix-blend-mode -> Figma's blendMode: the same fifteen modes.
const WEB_BLEND = { multiply: "MULTIPLY", screen: "SCREEN", overlay: "OVERLAY", darken: "DARKEN", lighten: "LIGHTEN", "color-dodge": "COLOR_DODGE", "color-burn": "COLOR_BURN", "hard-light": "HARD_LIGHT", "soft-light": "SOFT_LIGHT", difference: "DIFFERENCE", exclusion: "EXCLUSION", hue: "HUE", saturation: "SATURATION", color: "COLOR", luminosity: "LUMINOSITY" };

// Repeated parts of a cloned page become components: one main beside the page, and every use an instance that keeps
// its own words and pictures. Two parts repeat when they look and are built the same: the same layers, styles and
// layout, the same size where the size is fixed (a hugging or filling side may differ). Deepest first, so a card
// made of buttons holds button instances. svgOf maps an icon's node id to the SVG it was drawn from.
async function webComponents(frames, svgOf, title, bg, links, hovers) {
  const hash = (str) => { let a = 0x811c9dc5, b = 0x12345; for (let i = 0; i < str.length; i++) { const c = str.charCodeAt(i); a = Math.imul(a ^ c, 16777619); b = Math.imul(b ^ c, 2246822519); } return (a >>> 0).toString(36) + (b >>> 0).toString(36); };
  const plain = (v) => (typeof v === "symbol" ? "mixed" : v);
  const paints = (list) => (typeof list === "symbol" ? "mixed" : (list || []).map((f) => (f.type === "IMAGE" ? "IMAGE" + f.scaleMode : f)));
  const memo = new Map(), rich = new Map(), mainOf = new Map();
  const sig = (n) => {
    if (memo.has(n.id)) return memo.get(n.id);
    const H = n.layoutSizingHorizontal, V = n.layoutSizingVertical;
    const own = [n.type, /HUG|FILL/.test(H) ? "" : Math.round(n.width), /HUG|FILL/.test(V) ? "" : Math.round(n.height), n.layoutPositioning, n.opacity, n.blendMode];
    let rest;
    if (svgOf.has(n.id)) rest = ["svg", svgOf.get(n.id)];
    else if (mainOf.has(n.id)) rest = ["instance", mainOf.get(n.id)];
    else if (n.type === "TEXT") rest = [n.fontName, n.fontSize, n.lineHeight, n.letterSpacing, paints(n.fills), n.textCase, n.textDecoration, n.textAlignHorizontal, n.textAutoResize].map(plain);
    else {
      const flow = n.layoutMode && n.layoutMode !== "NONE";
      rest = [paints(n.fills), paints(n.strokes), plain(n.strokeWeight), n.strokeTopWeight, n.strokeRightWeight, n.strokeBottomWeight, n.strokeLeftWeight,
        n.topLeftRadius, n.topRightRadius, n.bottomRightRadius, n.bottomLeftRadius, n.effects, n.clipsContent, n.layoutMode, n.itemSpacing, n.paddingTop, n.paddingRight,
        n.paddingBottom, n.paddingLeft, n.primaryAxisAlignItems, n.counterAxisAlignItems,
        (n.children || []).map((c) => [flow && c.layoutPositioning !== "ABSOLUTE" ? "" : [Math.round(c.x), Math.round(c.y)], sig(c)])];
    }
    const v = hash(JSON.stringify(own.concat(rest)));
    memo.set(n.id, v);
    return v;
  };
  // Worth a component: it shows something (words, a picture, an icon), not an empty box.
  const shows = (n) => {
    if (!rich.has(n.id)) rich.set(n.id, n.type === "TEXT" || svgOf.has(n.id) || mainOf.has(n.id) || (Array.isArray(n.fills) && n.fills.some((f) => f.type === "IMAGE")) || (n.children || []).some(shows));
    return rich.get(n.id);
  };
  const levels = [];
  const shotOf = new Map(); // a part -> the width of the page it is on
  const walk = (n, d, w) => { for (const c of n.children || []) if (c.type === "FRAME") { (levels[d] = levels[d] || []).push(c); shotOf.set(c.id, w); if (!svgOf.has(c.id)) walk(c, d + 1, w); } };
  frames.forEach((f) => walk(f, 0, Math.round(f.width)));
  // Copy what makes one use differ from the main: its words, its pictures, where its links go.
  const own = (from, to) => {
    if (links.has(from)) links.set(to, links.get(from));
    if (from.type === "TEXT" && from.characters !== to.characters) to.characters = from.characters;
    if (from.type === "RECTANGLE" && JSON.stringify(from.fills) !== JSON.stringify(to.fills)) to.fills = from.fills;
    const a = from.children || [], b = to.children || [];
    if (a.length === b.length) a.forEach((c, i) => own(c, b[i]));
  };
  let box = null, made = 0, uses = 0;
  const names = new Map(), comps = [], baseOf = new Map(), gone = new Set();
  // One main from the first of list, beside the page; every one of list becomes its instance, in its place.
  const componentOf = (list) => {
    if (!box) {
      box = figma.createFrame();
      box.name = "Components · " + title;
      box.fills = [{ type: "SOLID", color: { r: bg[0] / 255, g: bg[1] / 255, b: bg[2] / 255 } }];
      Object.assign(box, { layoutMode: "HORIZONTAL", layoutWrap: "WRAP", itemSpacing: 40, counterAxisSpacing: 40, paddingTop: 40, paddingRight: 40, paddingBottom: 40, paddingLeft: 40 });
      box.resize(1440, 200);
      box.primaryAxisSizingMode = "FIXED";
      box.counterAxisSizingMode = "AUTO";
    }
    const first = list[0], copy = first.clone();
    // The main's own instances point where the first use's did.
    const twin = (a, b) => { if (mainOf.has(a.id)) mainOf.set(b.id, mainOf.get(a.id)); const x = a.children || [], y = b.children || []; if (x.length === y.length) x.forEach((c, i) => twin(c, y[i])); };
    twin(first, copy);
    box.appendChild(copy);
    const comp = figma.createComponentFromNode(copy);
    if (comp.layoutPositioning === "ABSOLUTE") comp.layoutPositioning = "AUTO";
    for (const k of ["layoutSizingHorizontal", "layoutSizingVertical"]) if (comp[k] === "FILL") comp[k] = "FIXED";
    // Filling the Components frame stretched it: back to the size it has on the page.
    const hug = [comp.layoutSizingHorizontal, comp.layoutSizingVertical];
    comp.resize(first.width, first.height);
    ["layoutSizingHorizontal", "layoutSizingVertical"].forEach((k, i) => { if (hug[i] === "HUG") comp[k] = "HUG"; });
    const base = first.name.split(" · ")[0] || "Part", seen = names.get(base) || 0;
    names.set(base, seen + 1);
    comp.name = seen ? base + " " + (seen + 1) : base;
    comps.push({ comp, base, svg: svgOf.get(first.id), shot: shotOf.get(first.id), hover: list.map((n) => hovers.get(n)).find(Boolean) });
    baseOf.set(comp.id, base);
    for (const n of list) {
      const p = n.parent, inst = comp.createInstance(), flow = p.layoutMode && p.layoutMode !== "NONE";
      p.insertChild(p.children.indexOf(n), inst);
      if (n.layoutPositioning === "ABSOLUTE") inst.layoutPositioning = "ABSOLUTE";
      inst.resize(n.width, n.height);
      for (const k of ["layoutSizingHorizontal", "layoutSizingVertical"]) if (flow && /HUG|FILL/.test(n[k] || "")) inst[k] = n[k];
      if (!flow || n.layoutPositioning === "ABSOLUTE") { inst.x = n.x; inst.y = n.y; }
      own(n, inst);
      inst.name = n.name;
      mainOf.set(inst.id, comp.id);
      gone.add(n);
      n.remove();
      uses++;
    }
    made++;
  };
  const alive = (n) => !n.removed && !gone.has(n) && n.parent;
  for (let d = levels.length - 1; d >= 0; d--) {
    const groups = new Map();
    for (const n of levels[d] || []) if (alive(n) && shows(n)) { const k = sig(n); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(n); }
    for (const list of groups.values()) if (list.length > 1) componentOf(list);
  }
  // A part that changes under the pointer needs a main to hold its Hover state, even when it is used once.
  for (const [n] of hovers) if (alive(n) && !mainOf.has(n.id)) componentOf([n]);
  const sets = webVariants(comps, hash, (n) => baseOf.get(mainOf.get(n.id)) || "");
  // Hover: a State=Hover variant beside each main that changes under the pointer, shown while the pointer is on it.
  const hoverOf = new Map();
  for (const it of comps) if (it.hover) hoverOf.set(it.comp.id, await webHoverVariant(it.comp, it.hover, it.base));
  if (box) { const last = frames[frames.length - 1]; box.x = last.x + last.width + 100; box.y = last.y; }
  return { box, made, uses, sets, hovers: hoverOf.size, hoverFor: (n) => hoverOf.get(mainOf.get(n.id)), alive };
}

// The look a part takes under the pointer: a copy of its main restyled by what changed (background, words' colour,
// border, shadow, opacity, underline), as State=Hover beside State=Default in one set, the default changing to it
// while the pointer is on it. Returns that reaction, for instances whose own reactions are set.
// CSS shadows as Figma effects, except a sharp ring (0 0 0 Npx, no blur): pages draw borders that way, and it is
// drawn as the border it is, outside the box. Sets node.effects, and node.strokes when there is a ring and no border.
function webShadows(node, list, hasBorder) {
  const ring = !hasBorder && list.find((s) => !s.inset && !s.x && !s.y && !s.blur && s.spread > 0 && s.c[3] > 0);
  if (ring) {
    node.strokes = [{ type: "SOLID", color: { r: ring.c[0] / 255, g: ring.c[1] / 255, b: ring.c[2] / 255 }, opacity: ring.c[3] }];
    node.strokeWeight = ring.spread;
    node.strokeAlign = "OUTSIDE";
  }
  // A CSS box shadow is drawn only outside the box: never under its see-through parts, as Figma would by default.
  node.effects = list.filter((s) => s !== ring).map((s) => Object.assign({ type: s.inset ? "INNER_SHADOW" : "DROP_SHADOW", color: { r: s.c[0] / 255, g: s.c[1] / 255, b: s.c[2] / 255, a: s.c[3] }, offset: { x: s.x, y: s.y }, radius: s.blur, spread: s.spread, visible: true, blendMode: "NORMAL" }, s.inset ? {} : { showShadowBehindNode: false }));
}

function webSetLook(set) {
  Object.assign(set, { layoutMode: "HORIZONTAL", layoutWrap: "WRAP", itemSpacing: 16, counterAxisSpacing: 16, paddingTop: 16, paddingRight: 16, paddingBottom: 16, paddingLeft: 16, primaryAxisSizingMode: "AUTO", counterAxisSizingMode: "AUTO" });
  set.strokes = [{ type: "SOLID", color: { r: 0.59, g: 0.28, b: 1 } }];
  set.dashPattern = [10, 5];
  set.cornerRadius = 5;
}

async function webHoverVariant(comp, h, base) {
  const solid = (c) => ({ type: "SOLID", color: { r: c[0] / 255, g: c[1] / 255, b: c[2] / 255 }, opacity: c[3] });
  const near = (a, b) => a && b && Math.abs(a.r * 255 - b[0]) < 2 && Math.abs(a.g * 255 - b[1]) < 2 && Math.abs(a.b * 255 - b[2]) < 2;
  const hv = comp.clone();
  if ("bg" in h) hv.fills = (h.bg[3] > 0 ? [solid(h.bg)] : []).concat((Array.isArray(hv.fills) ? hv.fills : []).filter((f) => f.type !== "SOLID"));
  // A real border takes the hover colour; a ring (an outside stroke from a shadow) follows the hover shadow instead.
  const border = Array.isArray(hv.strokes) && hv.strokes.length > 0 && hv.strokeAlign !== "OUTSIDE";
  if (h.border && border) hv.strokes = [solid(h.border)];
  if (h.opacity !== undefined) hv.opacity = h.opacity;
  if (h.shadow) { if (!border) hv.strokes = []; webShadows(hv, h.shadow, border); }
  const words = (n) => {
    if (n.type === "TEXT") {
      const f = Array.isArray(n.fills) && n.fills.find((p) => p.type === "SOLID");
      if (h.color && f && near(f.color, h.from)) n.fills = [solid(h.color)];
      if (h.deco && /underline/.test(h.deco)) n.textDecoration = "UNDERLINE";
    }
    (n.children || []).forEach(words);
  };
  words(hv);
  let set = comp.parent && comp.parent.type === "COMPONENT_SET" ? comp.parent : null;
  if (set) {
    set.appendChild(hv);
    for (const c of set.children) if (c !== hv && !/State=/.test(c.name)) c.name += ", State=Default";
    hv.name = comp.name.replace("State=Default", "State=Hover");
  } else {
    const p = comp.parent, at = p.children.indexOf(comp);
    p.insertChild(at + 1, hv);
    comp.name = "State=Default";
    hv.name = "State=Hover";
    set = figma.combineAsVariants([comp, hv], p, at);
    set.name = base;
    webSetLook(set);
  }
  const reaction = { trigger: { type: "ON_HOVER" }, actions: [{ type: "NODE", destinationId: hv.id, navigation: "CHANGE_TO", transition: null }] };
  await comp.setReactionsAsync([reaction]);
  return reaction;
}

// A colour's everyday name, for a variant: Grey, Blue... from its hue, lightness and saturation.
function webColourName(c) {
  const { r, g, b } = c, max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  if (d < 0.08) return l > 0.9 ? "White" : l < 0.12 ? "Black" : "Grey";
  let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = (h * 60 + 360) % 360;
  return h < 15 || h >= 340 ? "Red" : h < 40 ? "Orange" : h < 70 ? "Yellow" : h < 160 ? "Green" : h < 200 ? "Teal" : h < 250 ? "Blue" : h < 290 ? "Purple" : "Pink";
}

// Components of one kind become variants of one set: the same name (Button, Link, Icon) and the same make (layers
// for a part, the drawing for an icon), differing in look or size. Each variant is named by what differs: Style
// (Filled Grey, Outline Blue, Gradient, Plain White) and Size (Small, Medium, Large...); a number when that is not
// enough. Instances keep pointing at their own variant.
function webVariants(comps, hash, kindOf) {
  const make = (n) => (n.type === "TEXT" ? "T" : n.type === "INSTANCE" ? "I:" + kindOf(n) : n.type + "(" + (n.children || []).map(make).join(",") + ")");
  const kinds = new Map();
  for (const it of comps) {
    const key = it.base + "|" + (it.svg ? "svg" + hash(it.svg.replace(/^<svg[^>]*>/, "<svg>").replace(/\s(fill|stroke|stop-color|color|opacity|fill-opacity|stroke-opacity|style|class)="[^"]*"/g, "")) : make(it.comp));
    if (!kinds.has(key)) kinds.set(key, []);
    kinds.get(key).push(it);
  }
  const firstPaint = (n) => {
    for (const k of ["fills", "strokes"]) if (Array.isArray(n[k])) { const p = n[k].find((f) => f.visible !== false && f.type === "SOLID"); if (p) return p.color; }
    for (const c of n.children || []) { const p = firstPaint(c); if (p) return p; }
    return null;
  };
  const style = (n) => {
    // A box that only wraps one other shows that one's look.
    while (!(Array.isArray(n.fills) && n.fills.some((f) => f.visible !== false)) && !(Array.isArray(n.strokes) && n.strokes.length) && (n.children || []).length === 1 && n.children[0].type === "FRAME") n = n.children[0];
    const fills = Array.isArray(n.fills) ? n.fills.filter((f) => f.visible !== false) : [], strokes = Array.isArray(n.strokes) ? n.strokes.filter((f) => f.visible !== false) : [];
    if (fills.some((f) => /GRADIENT/.test(f.type))) return "Gradient";
    const solid = fills.find((f) => f.type === "SOLID");
    if (solid) return "Filled " + webColourName(solid.color);
    if (strokes.length && strokes[0].color) return "Outline " + webColourName(strokes[0].color);
    const inner = firstPaint(n);
    return inner ? "Plain " + webColourName(inner) : "Plain";
  };
  let sets = 0;
  for (const list of kinds.values()) {
    if (list.length < 2) continue;
    const heights = [...new Set(list.map((it) => Math.round(it.comp.height)))].sort((a, b) => a - b), SIZES = ["Small", "Medium", "Large", "XLarge"];
    const sizeOf = (it) => { const i = heights.indexOf(Math.round(it.comp.height)); return heights.length <= SIZES.length ? (heights.length === 2 && i === 1 ? "Large" : SIZES[i]) : Math.round(it.comp.height) + "px"; };
    const words = (n) => (n.type === "TEXT" ? n.characters : (n.children || []).map(words).find(Boolean) || "");
    const props = list.map((it) => ({ Breakpoint: String(it.shot || ""), Style: style(it.comp), Size: sizeOf(it) }));
    const keys = ["Breakpoint", "Style", "Size"].filter((k) => new Set(props.map((p) => p[k])).size > 1);
    let names = props.map((p) => keys.map((k) => k + "=" + p[k]).join(", "));
    // Still alike: told apart by their words when those differ, else by number.
    if (new Set(names).size < names.length) {
      const said = list.map((it) => words(it.comp).replace(/[=,]/g, " ").replace(/\s+/g, " ").trim().slice(0, 24));
      // Words where they are the only ones saying it; the same words twice, or none, get a number.
      const tell = said.map((w, i) => (!w ? String(i + 1) : said.filter((x) => x === w).length > 1 ? w + " " + (said.slice(0, i).filter((x) => x === w).length + 1) : w));
      names = names.map((nm, i) => (nm ? nm + ", " : "") + "Variant=" + tell[i]);
    }
    list.forEach((it, i) => { it.comp.name = names[i]; });
    const parent = list[0].comp.parent, set = figma.combineAsVariants(list.map((it) => it.comp), parent, parent.children.indexOf(list[0].comp));
    set.name = list[0].base;
    webSetLook(set);
    sets++;
  }
  return sets;
}

// Links the screens of a recorded flow: the layer that was clicked opens the screen it led to. A part with no layer
// of its own (a bare box with a click handler) gets a see-through hotspot. The first screen starts the flow.
async function webFlow(frames, links) {
  let made = 0;
  for (const l of links) {
    const from = frames[l.from], to = frames[l.to];
    if (!from || !to) continue;
    let best = null, score = 0.7;
    const walk = (n, x, y) => {
      for (const c of n.children || []) {
        const cx = x + c.x, cy = y + c.y, w = Math.min(cx + c.width, l.x + l.w) - Math.max(cx, l.x), h = Math.min(cy + c.height, l.y + l.h) - Math.max(cy, l.y);
        const both = w > 0 && h > 0 ? w * h : 0, s = both / (c.width * c.height + l.w * l.h - both || 1);
        if (s > score && "setReactionsAsync" in c) { best = c; score = s; }
        walk(c, cx, cy);
      }
    };
    walk(from, 0, 0);
    const go = { trigger: { type: "ON_CLICK" }, actions: [{ type: "NODE", destinationId: to.id, navigation: "NAVIGATE", transition: null }] };
    const set = async (n) => {
      // What it does under the pointer stays; a click now goes to the screen instead of the web address.
      const kept = (n.reactions || []).filter((r) => r.trigger && r.trigger.type !== "ON_CLICK" && r.actions).map((r) => ({ trigger: r.trigger, actions: r.actions }));
      await n.setReactionsAsync([go].concat(kept));
      made++;
    };
    try {
      if (!best) throw new Error("no layer");
      await set(best);
    } catch (e) {
      const spot = figma.createRectangle();
      spot.name = "Hotspot" + (l.label ? " · " + l.label : "");
      spot.fills = [];
      spot.resize(Math.max(1, l.w), Math.max(1, l.h));
      from.appendChild(spot);
      spot.x = l.x;
      spot.y = l.y;
      await set(spot);
    }
  }
  // Figma starts a flow by itself at a screen it sees linked, and refuses the same screen twice.
  const ids = new Set(frames.map((f) => f.id));
  figma.currentPage.flowStartingPoints = (figma.currentPage.flowStartingPoints || []).filter((p) => !ids.has(p.nodeId)).concat([{ nodeId: frames[0].id, name: frames[0].name.replace(/^\d+ /, "") }]);
  return made;
}

// Numbers the screens of a flow: 01, 02… and, for the states of one (a menu open, an error), 02.1, 02.2…
function webFlowNumbers(of) {
  const no = [], kids = {};
  let n = 0;
  of.forEach((p, i) => { no[i] = p < 0 ? String(++n).padStart(2, "0") : no[p] + "." + (kids[p] = (kids[p] || 0) + 1); });
  return no;
}

// Where everything in a recorded flow goes. The way on runs right; another way on from the same screen starts a row
// below; the states of a screen stand under it. Each step on gets an arrow, from the height of what was pressed. Ways
// back, and second ways to a screen, are only noted at the edge: their lines would cross everything.
// sizes: [w, h] of each screen; of: the screen each is a state of, or -1; u: the scale of the notes.
function webFlowPlan(sizes, links, of, u) {
  // One row, in the order the screens were reached; the states of a screen (a menu, a dialog) under it. A press that
  // leads on gets an arrow; one that leads back, a note. Arrows run only in the gaps and in a band above the row, so
  // however long a page is, none crosses a screen.
  const root = (i) => (of[i] < 0 ? i : of[i]), tops = sizes.map((_, i) => i).filter((i) => of[i] < 0), col = [];
  tops.forEach((i, c) => { col[i] = c; });
  const states = sizes.map((_, i) => of.reduce((a, p, k) => (p === i ? a.concat(k) : a), []));
  const wide = tops.map((i) => Math.max(...[i].concat(states[i]).map((k) => sizes[k][0]))), under = 160 * u;
  const own = (l) => of[l.to] >= 0 && of[l.to] === root(l.from) && l.to !== l.from;
  const on = (l) => l.from !== l.to && !own(l) && col[root(l.to)] > col[root(l.from)];
  const used = new Set();
  links.forEach((l, k) => { if (own(l) || on(l)) used.add(k); });
  // Lanes: in each gap, the arrows leaving the screen on its left, then those coming to the one on its right.
  const outs = tops.map(() => 0), ins = tops.map(() => 0), side = tops.map((i) => states[i].length);
  links.forEach((l, k) => { if (on(l)) { outs[col[root(l.from)]]++; if (col[root(l.to)] > col[root(l.from)] + 1 || of[l.to] >= 0) ins[col[root(l.to)]]++; } });
  const gap = Math.max(640, ...tops.map((_, c) => 440 + 28 * (outs[c] + (ins[c + 1] || 0)) + 24 * (side[c + 1] || 0))) * u;
  const colX = [];
  tops.forEach((i, c) => { colX[c] = c ? colX[c - 1] + wide[c - 1] + gap : 0; });
  const at = [];
  tops.forEach((i) => { let y = 0; for (const k of [i].concat(states[i])) { at[k] = [colX[col[i]], y]; y += sizes[k][1] + under; } });
  // What leaves each screen on its right, kept apart so that the words do not run into each other.
  const leave = [];
  sizes.forEach((_, i) => {
    let y = -Infinity;
    links.map((l, k) => k).filter((k) => links[k].from === i && !own(links[k])).sort((a, b) => links[a].y + links[a].h / 2 - links[b].y - links[b].h / 2)
      .forEach((k) => { y = Math.max(y + 72 * u, at[i][1] + links[k].y + links[k].h / 2); leave[k] = y; });
  });
  const arrows = [], notes = [], outN = tops.map(() => 0), inN = tops.map(() => 0);
  let band = 0;
  links.forEach((l, k) => {
    if (!on(l)) return;
    const c = col[root(l.from)], d = col[root(l.to)], x = at[l.from][0] + sizes[l.from][0], y = leave[k], [tx, ty] = at[l.to];
    const end = ty + Math.min(20 * u, sizes[l.to][1] / 2), gx = colX[c] + wide[c] + (60 + 28 * outN[c]++) * u;
    let pts;
    if (d === c + 1 && of[l.to] < 0) pts = Math.abs(y - end) < 1 ? [[x, y], [tx, y]] : [[x, y], [gx, y], [gx, end], [tx, end]];
    else {
      const lx = colX[d] - (60 + 24 * side[d] + 28 * inN[d]++) * u, top = -(120 + 48 * band++) * u;
      pts = [[x, y], [gx, y], [gx, top], [lx, top], [lx, end], [tx, end]];
    }
    arrows.push({ link: k, pts, label: [x + 16 * u, y - 48 * u] });
  });
  tops.forEach((i) => {
    states[i].forEach((s, n) => {
      const k = links.findIndex((l) => l.to === s && own(l));
      if (k < 0) return;
      const l = links[k], x = at[i][0], y = at[l.from][1] + l.y + l.h / 2, sx = x - (32 + 24 * n) * u, end = at[s][1] + Math.min(60 * u, sizes[s][1] / 2);
      arrows.push({ link: k, pts: [[x, y], [sx, y], [sx, end], [x, end]], label: [x, at[s][1] - 96 * u] });
    });
  });
  links.forEach((l, k) => { if (!arrows.some((a) => a.link === k)) notes.push({ link: k, at: [at[l.from][0] + sizes[l.from][0] + 16 * u, (leave[k] !== undefined ? leave[k] : at[l.from][1] + l.y) - 20 * u] }); });
  return { at, arrows, notes };
}

// Lays a recorded flow out and draws its arrows. They lie beside the screens, not in them: Present does not show them.
async function webFlowMap(frames, flow, of, no) {
  const links = (flow.links || []).filter((l) => frames[l.from] && frames[l.to]), u = Math.max(0.6, Math.min(1, frames[0].width / 1440));
  const [x0, y0] = [frames[0].x, frames[0].y], plan = webFlowPlan(frames.map((f) => [f.width, f.height]), links, of, u);
  frames.forEach((f, i) => { f.x = x0 + plan.at[i][0]; f.y = y0 + plan.at[i][1]; });
  if (!links.length) return null;
  const font = { family: "Inter", style: "Medium" }, ink = [{ type: "SOLID", color: { r: 232 / 255, g: 89 / 255, b: 12 / 255 } }], parts = [];
  await figma.loadFontAsync(font);
  const add = (n, name, x, y) => { n.name = name; figma.currentPage.appendChild(n); n.x = x0 + x; n.y = y0 + y; parts.push(n); };
  const says = (l) => { const w = [...(l.label || "")]; return w.length ? (flow.press || "“{x}”").replace("{x}", () => (w.length > 20 ? w.slice(0, 19).join("") + "…" : l.label)) : ""; };
  const write = (words, [x, y]) => {
    if (!words) return;
    const t = figma.createText();
    t.fontName = font;
    t.fontSize = 32 * u;
    t.characters = words;
    t.fills = ink;
    add(t, words, x, y);
  };
  for (const a of plan.arrows) {
    const l = links[a.link], v = figma.createVector(), x = Math.min(...a.pts.map((p) => p[0])), y = Math.min(...a.pts.map((p) => p[1])), end = a.pts.length - 1;
    await v.setVectorNetworkAsync({
      vertices: a.pts.map((p, i) => ({ x: p[0] - x, y: p[1] - y, strokeCap: i === end ? "ARROW_EQUILATERAL" : "NONE", cornerRadius: i && i < end ? 12 * u : 0 })),
      segments: a.pts.slice(1).map((_, i) => ({ start: i, end: i + 1 })),
      regions: [],
    });
    v.strokes = ink;
    v.strokeWeight = 3 * u;
    v.fills = [];
    add(v, no[l.from] + " → " + no[l.to], x, y);
    write(says(l), a.label);
  }
  for (const n of plan.notes) write((says(links[n.link]) + " → " + no[links[n.link].to]).trim(), n.at);
  const g = figma.group(parts, figma.currentPage);
  g.name = "Flow arrows";
  return g;
}

// A recorded flow gets a page of its own, taken away again if it cannot be drawn.
async function importWeb(params) {
  const back = figma.currentPage;
  let own = null;
  if (params.flow && params.flow.page) {
    // A free plan allows three pages: the flow is then drawn on the open one.
    try { own = figma.createPage(); own.name = params.flow.page; await figma.setCurrentPageAsync(own); } catch (e) { if (own) own.remove(); own = null; }
  }
  try { return await drawWebPages(params); } catch (e) {
    if (own) { await figma.setCurrentPageAsync(back); own.remove(); }
    throw e;
  }
}

async function drawWebPages(params) {
  const list = await figma.listAvailableFontsAsync(), fonts = new Map();
  for (const f of list) {
    const k = f.fontName.family.toLowerCase();
    if (!fonts.has(k)) fonts.set(k, [f.fontName.family, []]);
    fonts.get(k)[1].push(f.fontName.style);
  }
  const loaded = new Set(), missing = new Set(), warnings = [], frames = [];
  let auto = 0, prev = null, unread = 0;
  const rows = [], urls = [], titles = []; // the page each drawn frame is of, its address and its title
  const drawn = [], svgOf = new Map(), links = new Map(), hovers = new Map();
  const solid = (c) => ({ type: "SOLID", color: { r: c[0] / 255, g: c[1] / 255, b: c[2] / 255 }, opacity: c[3] });
  const of = params.flow ? (params.shots || []).map((_, i) => (params.flow.of && params.flow.of[i] >= 0 && params.flow.of[i] < i ? params.flow.of[i] : -1)) : [], no = webFlowNumbers(of);
  for (const shot of params.shots || []) {
    const page = typeof shot.page === "string" ? JSON.parse(shot.page) : shot.page, images = shot.images || params.images || {}, shots = shot.shots || {};
    const picture = (key) => {
      const v = images[key] !== undefined ? images[key] : shots[key];
      return v === undefined ? null : v;
    };
    const imageFill = (data, fit) => ({ type: "IMAGE", imageHash: figma.createImage(figma.base64Decode(data)).hash, scaleMode: fit === "contain" || fit === "scale-down" ? "FIT" : "FILL" });
    const text = async (n, parent, ox, oy) => {
      const f = webFont(fonts, (params.look && params.look.font) || n.font.family, n.font.weight, n.font.italic, n.text);
      if (f.missing) missing.add(f.missing);
      const key = f.family + "\u0001" + f.style;
      if (!loaded.has(key)) { await figma.loadFontAsync({ family: f.family, style: f.style }); loaded.add(key); }
      const t = figma.createText();
      t.fontName = { family: f.family, style: f.style };
      t.fontSize = Math.max(1, n.font.size);
      t.characters = n.text;
      t.name = n.text.slice(0, 60);
      if (n.font.lh) t.lineHeight = { unit: "PIXELS", value: n.font.lh };
      if (n.font.ls) t.letterSpacing = { unit: "PIXELS", value: n.font.ls };
      if (n.indent) t.paragraphIndent = n.indent;
      if (n.grad) t.fills = [webGradient(n.grad)];
      else if (n.color) t.fills = [solid(n.color)];
      const tc = { uppercase: "UPPER", lowercase: "LOWER", capitalize: "TITLE" }[n.font.transform];
      if (tc) t.textCase = tc;
      if (/underline/.test(n.font.deco || "")) t.textDecoration = "UNDERLINE";
      else if (/line-through/.test(n.font.deco || "")) t.textDecoration = "STRIKETHROUGH";
      const al = { center: "CENTER", right: "RIGHT", end: "RIGHT", justify: "JUSTIFIED" }[n.font.align];
      // One line keeps its own width, as the browser drew it, and never wraps (a field's placeholder runs on under
      // its clip, as in the browser); several lines wrap at the width they had.
      if (n.lines > 1) {
        t.textAutoResize = "HEIGHT";
        t.resize(Math.max(1, n.w + (n.input ? 0 : 1)), t.height);
        if (al) t.textAlignHorizontal = al;
      } else t.textAutoResize = "WIDTH_AND_HEIGHT";
      if ((f.missing || f.near) && !n.input) webFit(t, n);
      parent.appendChild(t);
      t.x = n.x - ox;
      t.y = n.y - oy + (n.h - t.height) / 2; // the browser's box is the glyphs', Figma's the line's: centre one on the other
      return [{ node: t, fill: n.lines > 1 && !n.snug }];
    };
    // up: what the box above says: under, the plain colour behind this one (null: a picture, or unknown); centred,
    // whether it centres its children along a row.
    // What stays put on the screen as the page scrolls (position: fixed): noted, to be fixed in Present too.
    let fixedNodes = [];
    const build = async (n, parent, ox, oy, up) => {
      const made = await buildOne(n, parent, ox, oy, up);
      if (n.pos === "fixed" && made) for (const m of made) if (m && m.node) fixedNodes.push(m.node);
      return made;
    };
    const buildOne = async (n, parent, ox, oy, up) => {
      if (n.k === "text") return text(n, parent, ox, oy);
      const abs = n.pos === "absolute" || n.pos === "fixed";
      const place = (node) => { parent.appendChild(node); node.x = n.x - ox; node.y = n.y - oy; if (WEB_BLEND[n.blend]) node.blendMode = WEB_BLEND[n.blend]; return [{ node, abs }]; };
      if (n.k === "svg") {
        try {
          const v = figma.createNodeFromSvg(n.svg);
          svgOf.set(v.id, n.svg);
          v.name = n.name || "Icon";
          v.resize(Math.max(0.01, n.w), Math.max(0.01, n.h));
          return place(v);
        } catch (e) { n.k = "img"; }
      }
      if (n.k === "img" || n.k === "shot") {
        const data = picture(n.k === "img" ? n.src : n.shot), r = figma.createRectangle();
        r.resize(Math.max(0.01, n.w), Math.max(0.01, n.h));
        r.name = n.name || "Image";
        if (data && data.startsWith("svg:")) {
          try { const v = figma.createNodeFromSvg(data.slice(4)); svgOf.set(v.id, data); v.resize(Math.max(0.01, n.w), Math.max(0.01, n.h)); v.name = r.name; r.remove(); return place(v); } catch (e) {}
        }
        if (data && !data.startsWith("svg:")) {
          try { r.fills = [imageFill(data, n.fit)]; } catch (e) { r.fills = [solid([229, 231, 235, 1])]; unread++; }
        } else r.fills = [solid([229, 231, 235, 1])];
        if (n.radius) [r.topLeftRadius, r.topRightRadius, r.bottomRightRadius, r.bottomLeftRadius] = n.radius;
        return place(r);
      }
      // A box: kept as a frame when it draws something, clips, or lays its children out; otherwise its children
      // go straight into the frame above, so the layers stay shallow.
      const fills = [];
      if (n.bg) fills.push(solid(n.bg));
      for (const l of (n.bgi || []).slice().reverse()) {
        if (l.url) {
          const d = picture(l.url), size = /^([\d.]+)px|^auto/.exec(n.bgSize || "");
          if (d && !d.startsWith("svg:")) try {
            // A repeating picture at a set size (a texture, a pattern) is tiled at that size, as the browser does.
            if (n.bgRepeat && !/no-repeat/.test(n.bgRepeat) && size) {
              const img = figma.createImage(figma.base64Decode(d)), { width } = await img.getSizeAsync();
              fills.push({ type: "IMAGE", imageHash: img.hash, scaleMode: "TILE", scalingFactor: size[1] && width ? +size[1] / width : 1 });
            } else fills.push(imageFill(d, /contain/.test(n.bgSize) ? "contain" : "cover"));
          } catch (e) {}
        }
        else if (l.stops) fills.push(webGradient(l));
      }
      const under = n.bgi || n.opacity !== undefined ? null : n.bg ? (n.bg[3] === 1 ? n.bg : null) : up.under;
      // CSS casts a shadow from the box even when it is see-through; Figma would cast it from the words inside.
      if (n.shadow && !fills.length && under && n.shadow.some((s) => !s.inset)) fills.push(solid(under));
      const draws = fills.length || n.border || n.shadow || n.clip || n.opacity !== undefined || WEB_BLEND[n.blend] || n.href || n.hover;
      const f = figma.createFrame();
      f.name = n.name || n.tag || "Box";
      if (n.href) links.set(f, n.href);
      if (n.hover) hovers.set(f, n.hover);
      f.fills = fills;
      f.clipsContent = !!n.clip;
      f.resize(Math.max(0.01, n.w), Math.max(0.01, n.h));
      parent.appendChild(f);
      f.x = n.x - ox;
      f.y = n.y - oy;
      const built = [];
      for (const k of n.kids || []) built.push(...(await build(k, f, n.x, n.y, { under, centred: n.dir === "row" && n.justify === "center" })));
      // A bare box wider than the one thing in it is kept where the row centres it: the room in it is part of the centring.
      const roomy = up.centred && built.length === 1 && f.width - built[0].node.width > 1;
      const lay = webLayout(built.map((b) => ({ x: b.node.x, y: b.node.y, w: b.node.width, h: b.node.height, abs: b.abs, fill: b.fill, grow: b.grow })), f.width, f.height, n.dir || "", { pad: n.pad, justify: n.justify, one: !!draws || roomy });
      if (!draws && !lay) {
        // Nothing of its own to show: hand its children to the parent, where they already stand.
        for (const b of built) { parent.appendChild(b.node); b.node.x += f.x; b.node.y += f.y; }
        f.remove();
        return built;
      }
      if (n.border) {
        f.strokes = [solid(n.border.c)];
        f.strokeAlign = "INSIDE";
        const [t, r, b, l] = n.border.w;
        if (t === r && r === b && b === l) f.strokeWeight = t;
        else Object.assign(f, { strokeTopWeight: t, strokeRightWeight: r, strokeBottomWeight: b, strokeLeftWeight: l });
      }
      if (n.radius) [f.topLeftRadius, f.topRightRadius, f.bottomRightRadius, f.bottomLeftRadius] = n.radius;
      if (n.shadow) webShadows(f, n.shadow, !!n.border);
      if (n.opacity !== undefined) f.opacity = n.opacity;
      if (WEB_BLEND[n.blend]) f.blendMode = WEB_BLEND[n.blend];
      if (lay) {
        const w = f.width, h = f.height, at = built.map((b) => [b.node.x, b.node.y]), row = lay.mode === "HORIZONTAL";
        f.layoutMode = lay.mode;
        f.primaryAxisSizingMode = "FIXED";
        f.counterAxisSizingMode = "FIXED";
        Object.assign(f, { itemSpacing: lay.gap, paddingLeft: lay.left, paddingRight: lay.right, paddingTop: lay.top, paddingBottom: lay.bottom, primaryAxisAlignItems: lay.justify, counterAxisAlignItems: lay.align });
        f.resize(w, h);
        built.forEach((b, i) => { if (b.abs) { b.node.layoutPositioning = "ABSOLUTE"; [b.node.x, b.node.y] = at[i]; } });
        for (const i of lay.fill) built[i].node[row ? "layoutSizingVertical" : "layoutSizingHorizontal"] = "FILL";
        for (const i of lay.grow) built[i].node[row ? "layoutSizingHorizontal" : "layoutSizingVertical"] = "FILL";
        if (lay.hugMain) f.primaryAxisSizingMode = "AUTO";
        if (lay.hugCross) f.counterAxisSizingMode = "AUTO";
        // A positioned child (a header) is painted over the plain ones after it, and so is its shadow.
        if (!built.some((b) => b.abs) && built.some((b, i) => b.casts && i < built.length - 1)) f.itemReverseZIndex = true;
        auto++;
      }
      return [{ node: f, abs, fill: true, grow: n.grow, casts: !!n.shadow && n.pos === "relative" }];
    };
    const frame = figma.createFrame();
    frame.name = (params.flow ? no[drawn.length] + " " : "") + (page.title || params.url) + (of[drawn.length] >= 0 && (params.flow.via || [])[drawn.length] ? " · " + params.flow.via[drawn.length] : "") + " · " + shot.width;
    frame.resize(Math.max(1, page.w), Math.max(1, page.h));
    frame.fills = [solid(page.bg || [255, 255, 255, 1])];
    frame.clipsContent = true;
    figma.currentPage.appendChild(frame);
    // Side by side; several pages: a wider gap where the next one starts.
    const row = shot.row || 0;
    if (prev) { frame.x = prev.x + prev.width + (row === rows[rows.length - 1] ? 100 : 400); frame.y = prev.y; } else placeInFreeSpace(frame, figma.currentPage);
    fixedNodes = [];
    for (const k of page.root.kids || []) await build(k, frame, 0, 0, { under: page.bg || [255, 255, 255, 1] });
    // Fixed parts become the frame's own top children, fixed when scrolling: in Present they stay where they are on
    // the screen, as on the page, instead of scrolling away with it. One inside another goes with it.
    const fixed = fixedNodes.filter((f) => !f.removed && !fixedNodes.some((g) => g !== f && !g.removed && "findOne" in g && g.findOne((c) => c === f)));
    for (const f of fixed) {
      try {
        let x = 0, y = 0;
        for (let p = f; p && p !== frame; p = p.parent) { x += p.x; y += p.y; }
        frame.appendChild(f);
        f.x = x;
        f.y = y;
      } catch (e) {}
    }
    const kept = fixed.filter((f) => !f.removed && f.parent === frame).length;
    if (kept) try { frame.numberOfFixedChildren = kept; } catch (e) {}
    if (page.cut) warnings.push(shot.width + " px: the page has more than " + page.count + " parts; the rest was left out");
    if (shot.failed && shot.failed.length) warnings.push(shot.width + " px: " + shot.failed.length + " picture(s) could not be fetched and are grey: " + shot.failed.slice(0, 3).join(", "));
    frames.push({ id: frame.id, name: frame.name, width: frame.width, height: frame.height });
    drawn.push(frame);
    rows.push(row);
    urls.push(String(page.url || "").replace(/#.*$/, ""));
    titles.push(page.title || params.url);
    prev = frame;
  }
  const parts = drawn.length && params.components !== false ? await webComponents(drawn, svgOf, drawn[0].name.replace(/ · [^·]*$/, "").replace(params.flow ? /^\d+ / : "", ""), (typeof params.shots[0].page === "string" ? JSON.parse(params.shots[0].page) : params.shots[0].page).bg || [255, 255, 255, 1], links, hovers) : { made: 0, uses: 0 };
  // Links: one to another page drawn here goes to its frame of the same width; any other opens its address. A part
  // made an instance keeps its main's hover as well.
  let linked = 0;
  const hop = new Map(); // "from page→to page" -> the words pressed, for the diagram
  const pageOf = (f) => (params.flow ? drawn.indexOf(f) : rows[drawn.indexOf(f)]);
  for (const [n, url] of links) {
    if (n.removed || (parts.alive && !parts.alive(n))) continue;
    let f = n;
    while (f && !drawn.includes(f)) f = f.parent;
    if (!f) continue; // a part made a main: its uses carry the link
    const to = f && drawn.find((d, i) => urls[i] === url.replace(/#.*$/, "") && d !== f && Math.round(d.width) === Math.round(f.width));
    const r = [{ trigger: { type: "ON_CLICK" }, actions: [to ? { type: "NODE", destinationId: to.id, navigation: "NAVIGATE", transition: null } : { type: "URL", url }] }], hv = parts.hoverFor && parts.hoverFor(n);
    if (hv) r.push(hv);
    try { await n.setReactionsAsync(r); linked++; } catch (e) { continue; }
    if (to && pageOf(to) !== pageOf(f) && !hop.has(pageOf(f) + "→" + pageOf(to))) {
      const t = n.type === "TEXT" ? n : "findOne" in n ? n.findOne((c) => c.type === "TEXT") : null;
      hop.set(pageOf(f) + "→" + pageOf(to), t ? t.characters.trim().slice(0, 30) : "");
    }
  }
  if (hop.size && !params.flow) {
    const ids = new Set(drawn.map((f) => f.id));
    figma.currentPage.flowStartingPoints = (figma.currentPage.flowStartingPoints || []).filter((p) => !ids.has(p.nodeId)).concat([{ nodeId: drawn[0].id, name: drawn[0].name }]);
  }
  const flowLinks = params.flow && drawn.length ? await webFlow(drawn, params.flow.links || []) : 0;
  const arrows = params.flow && drawn.length ? await webFlowMap(drawn, params.flow, of, no) : null;
  if ((params.flow || rows.some(Boolean)) && parts.box) { parts.box.x = drawn[0].x; parts.box.y = Math.max(...drawn.map((f) => f.y + f.height)) + 200; }
  // A diagram of the pages: each one's first frame, joined where a press leads from one to another.
  let chart = null;
  if (params.look && params.look.diagram && drawn.length) {
    try {
      const first = new Map(); // page -> its first frame
      drawn.forEach((f) => { if (!first.has(pageOf(f))) first.set(pageOf(f), f); });
      const cut = (w, n) => { const c = [...(w || "")]; return c.length > n ? c.slice(0, n - 1).join("").trim() + "…" : w || ""; };
      const edges = params.flow
        ? (params.flow.links || []).filter((l) => first.has(l.from) && first.has(l.to) && l.from !== l.to).map((l) => ({ from: "p" + l.from, to: "p" + l.to, label: cut(l.label, 24) }))
        : [...hop].map(([k, label]) => { const [a, b] = k.split("→"); return { from: "p" + a, to: "p" + b, label }; });
      // A state (a menu, a dialog) that came with no press of its own still hangs from its screen.
      if (params.flow) of.forEach((p, i) => { if (p >= 0 && first.has(i) && !edges.some((e) => e.to === "p" + i)) edges.push({ from: "p" + p, to: "p" + i, label: cut((params.flow.via || [])[i], 24) }); });
      // A screen reached with no press seen (typed in the address bar, a step the page did itself) follows the one before.
      if (params.flow) { let last = -1; of.forEach((p, i) => { if (p >= 0) return; if (last >= 0 && first.has(i) && !edges.some((e) => e.to === "p" + i)) edges.push({ from: "p" + last, to: "p" + i }); last = i; }); }
      const seen = new Set(), uniq = edges.filter((e) => { const k = e.from + "→" + e.to + "→" + e.label; return !seen.has(k) && seen.add(k); });
      await choiceReady;
      // A userflow: Start, then each page as a box named after it, the arrows saying what was pressed.
      // A box says the screen's number and the part of its title that tells it apart: not the site's name after " | ".
      const name = (i) => { const t = String(titles[i] || "").replace(/\s+[|–—]\s+[^|–—]*$/, ""); return (params.flow ? no[i] + " " : "") + cut(t, 32); };
      const press = (w) => (w && params.flow && params.flow.press ? params.flow.press.replace("{x}", () => w) : w);
      const pages = [...first].map(([p, f]) => ({ id: "p" + p, label: name(drawn.indexOf(f)) }));
      const spec = diagramSpec({ type: "userflow", title: (params.flow ? (params.flow.page || "").replace(/ · \d{4}-\d\d-\d\d.*$/, "") : drawn[0].name.replace(/ · [^·]*$/, "")) || "Flow",
        nodes: [{ id: "start", label: lang === "vi" ? "Bắt đầu" : "Start", kind: "start" }].concat(pages),
        edges: [{ from: "start", to: pages[0].id }].concat(uniq.map((e) => Object.assign(e, { label: press(e.label) }))), style_def: chosenStyle() || undefined });
      chart = figma.createFrame();
      figma.currentPage.appendChild(chart);
      await drawDiagram(chart, spec);
      // Beside the screens, at their top, where it is seen first: under them it would lie past the longest page.
      const all = drawn.concat(arrows ? [arrows] : []);
      chart.x = Math.max(...all.map((n) => n.x + n.width)) + 400;
      chart.y = Math.min(...drawn.map((n) => n.y));
    } catch (e) {
      if (chart) chart.remove();
      chart = null;
      warnings.push("The flow diagram could not be drawn: " + e.message);
    }
  }
  if (unread) warnings.push(unread + " picture(s) are in a format Figma cannot open and are grey");
  if (missing.size) warnings.push("Fonts not on this computer, replaced: " + [...missing].join(", ") + ". Install them and import again to match");
  if (drawn.length) figma.viewport.scrollAndZoomIntoView(drawn.concat(arrows ? [arrows] : [], chart ? [chart] : []));
  const out = { frames, autoLayout: auto };
  if (parts.made) Object.assign(out, { components: parts.made, instances: parts.uses, variantSets: parts.sets, hoverStates: parts.hovers, componentsFrame: parts.box.id });
  if (linked) out.links = linked;
  if (chart) out.diagram = chart.id;
  if (params.flow) out.flowLinks = flowLinks;
  if (warnings.length) out.warnings = warnings;
  return out;
}

// ---------- design audit ----------

const EPS = 1; // sub-pixel noise from auto layout, rotation and vector bounds: never visible

function intersect(a, b) {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  const r = Math.min(a.x + a.width, b.x + b.width), bt = Math.min(a.y + a.height, b.y + b.height);
  return { x, y, width: Math.max(0, r - x), height: Math.max(0, bt - y) };
}

// How far box a sticks out of box b, per side; null when it does not.
function spill(a, b) {
  const o = {
    left: b.x - a.x, top: b.y - a.y,
    right: a.x + a.width - (b.x + b.width), bottom: a.y + a.height - (b.y + b.height),
  };
  const out = {};
  for (const k in o) if (o[k] > EPS) out[k] = Math.round(o[k] * 10) / 10;
  return Object.keys(out).length ? out : null;
}

// Topmost visible paint: an {r,g,b} color when it is an opaque solid, "unknown"
// for images, gradients and translucent fills (no single color to measure
// against), null when the node paints nothing.
function topFill(n) {
  if (!("fills" in n) || !Array.isArray(n.fills)) return null;
  for (let i = n.fills.length - 1; i >= 0; i--) {
    const p = n.fills[i];
    if (p.visible === false) continue;
    if (p.type !== "SOLID" || (p.opacity !== undefined && p.opacity < 1) || ("opacity" in n && n.opacity < 1)) return "unknown";
    return p.color;
  }
  return null;
}

// What a text layer is drawn on: the nearest thing behind it that paints,
// either a sibling lower in the stack that covers it (the hand-drawn
// "rectangle as background") or an ancestor's own fill.
function backgroundOf(t) {
  const box = t.absoluteBoundingBox;
  for (let n = t; n.parent && n.parent.type !== "DOCUMENT"; n = n.parent) {
    const sibs = n.parent.children || [];
    for (let i = sibs.indexOf(n) - 1; i >= 0; i--) {
      const s = sibs[i];
      if (s.visible === false || !s.absoluteBoundingBox || spill(box, s.absoluteBoundingBox)) continue;
      const f = topFill(s);
      if (f) return f;
    }
    const f = n.parent.type === "PAGE" ? null : topFill(n.parent);
    if (f) return f;
  }
  return "unknown";
}

// WCAG 2.x relative luminance and contrast ratio.
function luminance(c) {
  const f = (v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
  return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
}

function contrastRatio(a, b) {
  const la = luminance(a), lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

// WCAG exempts inactive controls from contrast: text inside an instance whose
// variant says Disabled (State=Disabled, Disabled=true, ...) is not measured.
function inDisabledControl(n) {
  for (let p = n.parent; p && p.type !== "PAGE"; p = p.parent) {
    if (p.type !== "INSTANCE") continue;
    let v = null;
    try {
      v = p.variantProperties;
    } catch (e) {}
    for (const k in v || {}) {
      if (/^(disabled?|inactive)$/i.test(v[k]) || (/disabled/i.test(k) && /^(true|yes|on)$/i.test(v[k]))) return true;
    }
  }
  return false;
}

// Layers a finger is expected to hit: anything wired in the prototype, or
// named like a control.
const CONTROL_NAME = /\b(button|btn|link|tab|chip|checkbox|radio|switch|toggle|icon[-_ ]?button|menu[-_ ]?item|nav[-_ ]?item)\b/i;

// Icons that are a control by themselves when nothing bigger wraps them: the
// x on a tag, the eye in a password field, row actions in a table. Chosen from
// the small instances of a real product file; decorative icons (check-circle,
// arrows inside buttons, menu glyphs) are not on the list or sit in a control.
const ICON_ACTION = /(^|[\/\s_.-])(x|close|clear|trash|delete|remove|edit|eye|eye-slash|eye-off|copy|more|kebab|dots|menu|filter|sort|download|upload|refresh|settings|bell|notification|calendar|clock|search|back|arrow-left|chevron-left)([-_\s.]|icons?|$)/i;

// Why a layer counts as something to tap, or null.
function controlReason(n) {
  if ("reactions" in n && n.reactions && n.reactions.length) return "prototype link";
  if (n.type !== "INSTANCE" && n.type !== "FRAME" && n.type !== "COMPONENT") return null;
  if (CONTROL_NAME.test(n.name)) return "name";
  if (n.type === "INSTANCE" && ICON_ACTION.test(n.name)) return "action icon";
  return null;
}

// An icon in a wrapper that is big enough and holds nothing else already has
// its hit area: the wrapper.
function paddedHitArea(n, min) {
  const p = n.parent;
  if (!p || !p.absoluteBoundingBox || !p.children) return false;
  const b = p.absoluteBoundingBox;
  return b.width >= min - EPS && b.height >= min - EPS && p.children.filter((c) => c.visible !== false).length === 1;
}

// "$2" in a batch op's params stands for the id of the node op 2 produced,
// so a frame and its children can be created in one call.
function resolveBatchRefs(v, results) {
  if (Array.isArray(v)) return v.map((x) => resolveBatchRefs(x, results));
  if (v && typeof v === "object") {
    const out = {};
    for (const k in v) out[k] = resolveBatchRefs(v[k], results);
    return out;
  }
  const m = typeof v === "string" ? /^\$(\d+)$/.exec(v) : null;
  if (!m) return v;
  const r = results[+m[1]];
  if (!r) throw new Error(v + " refers to an op that has not run yet; refs only point backwards");
  const res = r.result || {};
  const id = res.id || (res.ids && res.ids[0]) || (res.nodes && res.nodes[0] && res.nodes[0].id);
  if (!id) throw new Error(v + " has no node id: op " + m[1] + (r.error ? " failed" : " did not return a node"));
  return id;
}

// These carry megabytes of base64 or need the server's filesystem/network, so
// they only work as their own tool call.
const NOT_BATCHABLE = ["batch", "download_assets", "import_image", "get_screenshot"];

// An SVG becomes editable vector layers (createImage takes only PNG, JPG and
// GIF), scaled as a whole so stroke widths keep their proportion, the way a
// designer scales an icon.
async function importSvg(params) {
  if (params.node_id) {
    throw new Error("an SVG becomes layers, not a fill: omit node_id, and pass parent_id to place it inside a node");
  }
  const n = figma.createNodeFromSvg(params.svg);
  n.fills = []; // the wrapper frame; the SVG's own shapes are its children
  if (params.name) n.name = params.name;
  if (params.color) {
    const c = hexToRGB(params.color);
    // Icons draw with fills or strokes (lucide uses strokes); recolor every
    // solid paint and keep its opacity.
    const recolor = (paints) => paints.map((p) => (p.type === "SOLID" ? Object.assign({}, p, { color: c }) : p));
    for (const d of n.findAll(() => true)) {
      if ("fills" in d && Array.isArray(d.fills) && d.fills.length) d.fills = recolor(d.fills);
      if ("strokes" in d && Array.isArray(d.strokes) && d.strokes.length) d.strokes = recolor(d.strokes);
    }
  }
  const w = params.width > 0 ? params.width / n.width : 0;
  const h = params.height > 0 ? params.height / n.height : 0;
  const scale = w && h ? Math.min(w, h) : w || h;
  if (scale && Math.abs(scale - 1) > 1e-6) n.rescale(scale);
  n.x = params.x || 0;
  n.y = params.y || 0;
  (await parentOf(params)).appendChild(n);
  return summarize(n);
}

// Figma's own wording for "could not load that data" blames the network,
// which sends people checking their connection. It shows up when a page that
// was never opened in this session is loaded, and for some ids that do not exist.
function explainError(message) {
  if (/Unable to establish connection to Figma/i.test(message)) {
    return message + " — Figma could not load the data for this request; the network is usually fine. " +
      "If it reads another page, open that page once in Figma (or reopen the file) and retry; " +
      "if it names a node id, check the id with find_nodes.";
  }
  return message;
}

function applyAutoLayout(n, params) {
  if (!("layoutMode" in n)) throw new Error("node " + n.id + " does not support auto-layout");
  n.layoutMode = params.layout_mode;
  if (params.layout_mode === "NONE") return;

  if (params.item_spacing !== undefined) n.itemSpacing = params.item_spacing;
  if (params.padding !== undefined) {
    n.paddingTop = n.paddingRight = n.paddingBottom = n.paddingLeft = params.padding;
  }
  if (params.padding_top !== undefined) n.paddingTop = params.padding_top;
  if (params.padding_right !== undefined) n.paddingRight = params.padding_right;
  if (params.padding_bottom !== undefined) n.paddingBottom = params.padding_bottom;
  if (params.padding_left !== undefined) n.paddingLeft = params.padding_left;
  if (params.primary_axis_align) n.primaryAxisAlignItems = params.primary_axis_align;
  if (params.counter_axis_align) n.counterAxisAlignItems = params.counter_axis_align;
  if (params.layout_wrap) {
    if (params.layout_wrap === "WRAP" && n.layoutMode !== "HORIZONTAL") throw new Error("layout_wrap WRAP needs layout_mode HORIZONTAL");
    n.layoutWrap = params.layout_wrap;
  }
  if (params.counter_axis_spacing !== undefined && params.counter_axis_spacing !== null) {
    if (n.layoutWrap !== "WRAP") throw new Error("counter_axis_spacing is the gap between wrapped rows: set layout_wrap WRAP first");
    n.counterAxisSpacing = params.counter_axis_spacing;
  }
  if (params.primary_axis_sizing) n.primaryAxisSizingMode = params.primary_axis_sizing;
  if (params.counter_axis_sizing) n.counterAxisSizingMode = params.counter_axis_sizing;
}

// ---------- command handlers (names match MCP tool names) ----------

const handlers = {
  async get_metadata() {
    return {
      file: figma.root.name,
      currentPage: { id: figma.currentPage.id, name: figma.currentPage.name },
      children: figma.currentPage.children.map(summarize),
    };
  },

  async list_pages() {
    return {
      currentPage: figma.currentPage.name,
      pages: figma.root.children.map((p) => ({
        id: p.id,
        name: p.name,
        current: p.id === figma.currentPage.id,
      })),
    };
  },

  async create_page(params) {
    if (!params.name) throw new Error("name is required");
    const p = figma.createPage();
    p.name = params.name;
    if (params.index !== undefined && params.index !== null) figma.root.insertChild(params.index, p);
    return { id: p.id, name: p.name, index: figma.root.children.indexOf(p) };
  },

  async rename_page(params) {
    if (!params.name) throw new Error("name is required");
    const p = await resolvePage(params.page);
    const from = p.name;
    p.name = params.name;
    return { id: p.id, from, name: p.name };
  },

  // Figma cannot remove the open page or the last one: open a neighbour first.
  async remove_page(params) {
    const p = await resolvePage(params.page);
    const pages = figma.root.children;
    if (pages.length === 1) throw new Error("page " + p.name + " is the file's only page and cannot be removed");
    if (p.id === figma.currentPage.id) {
      const i = pages.indexOf(p);
      await figma.setCurrentPageAsync(pages[i === 0 ? 1 : i - 1]);
    }
    const out = { removed: { id: p.id, name: p.name, layers: p.children.length }, currentPage: figma.currentPage.name };
    p.remove();
    return out;
  },

  async set_current_page(params) {
    const p = await resolvePage(params.page);
    await figma.setCurrentPageAsync(p);
    return { id: p.id, name: p.name, childCount: p.children.length };
  },

  async get_selection() {
    return figma.currentPage.selection.map((n) => {
      const s = summarize(n);
      const link = nodeLink(n.id);
      if (link) s.link = link;
      return s;
    });
  },

  async get_design_context(params) {
    const depth = params.depth === undefined ? 2 : params.depth;
    return resolveRefs(serialize(await node(params.node_id), depth, !!params.compact, !!params.visible_only));
  },

  // Every component used under node_id, grouped by component (set), with all
  // the states its set defines and the state each instance is in, so testers
  // can write a case per state. Library components resolve too when Figma
  // has their set loaded.
  async get_component_states(params) {
    const root = await node(params.node_id);
    const instances = "findAllWithCriteria" in root ? root.findAllWithCriteria({ types: ["INSTANCE"] }) : [];
    if (root.type === "INSTANCE") instances.unshift(root);
    const groups = new Map();
    for (const inst of instances) {
      if (!inst.visible) continue;
      const main = await inst.getMainComponentAsync();
      if (!main) continue;
      const set = main.parent && main.parent.type === "COMPONENT_SET" ? main.parent : null;
      const owner = set || main;
      let g = groups.get(owner.id);
      if (!g) {
        g = { component: owner.name, id: owner.id, library: !!main.remote, count: 0, used: [] };
        if (set) {
          const opts = variantOptions(set);
          if (opts) g.states = opts;
          else g.statesError = "variant list not readable";
        }
        groups.set(owner.id, g);
      }
      g.count++;
      let state = null;
      try {
        state = inst.variantProperties;
      } catch (e) {}
      if (state) {
        g.usedStates = g.usedStates || {};
        for (const [k, v] of Object.entries(state)) {
          const vals = (g.usedStates[k] = g.usedStates[k] || []);
          if (!vals.includes(v)) vals.push(v);
        }
      }
      if (g.used.length < 10) {
        const u = { id: inst.id, name: inst.name };
        if (state) u.state = state;
        g.used.push(u);
      }
      // Hand edits on top of the component (a "Disabled" button recolored by
      // hand) are what testers miss; list which layer and which fields.
      let ovs = [];
      try {
        ovs = inst.overrides || [];
      } catch (e) {}
      if (ovs.length) {
        g.overridden = (g.overridden || 0) + 1;
        g.overrides = g.overrides || [];
        if (g.overrides.length < 10) {
          const layers = [];
          for (const o of ovs) {
            const n = o.id === inst.id ? inst : await figma.getNodeByIdAsync(o.id);
            layers.push({ layer: n ? n.name : o.id, fields: o.overriddenFields });
          }
          g.overrides.push({ id: inst.id, name: inst.name, layers });
        }
      }
    }
    return [...groups.values()].sort((a, b) => b.count - a.count);
  },

  async create_frame(params) {
    const f = figma.createFrame();
    const parent = await parentOf(params);
    const topLevel = parent.type === "PAGE" || parent.type === "SECTION";
    // A frame inside another is almost always a layout wrapper, and Figma's
    // white default turns every wrapper into a white slab over the design.
    // Top-level frames are screens and keep it.
    if (params.fill_color === "none" || (!params.fill_color && !topLevel)) f.fills = [];
    applyShapeParams(f, params);
    parent.appendChild(f);
    // A screen created without a position goes beside the existing work
    // instead of on top of it at 0,0.
    if (parent.type === "PAGE" && params.x == null && params.y == null) placeInFreeSpace(f, parent);
    return summarize(f);
  },

  // Findings only: what a screenshot shows but a model reading it tends to
  // miss. Reads the rendered geometry, never changes the document.
  async audit_design(params) {
    const root = await node(params.node_id);
    if (!root.absoluteBoundingBox) throw new Error("node " + root.id + " is " + root.type + " and has no box to audit; pass a frame, section or component");
    const want = params.checks && params.checks.length ? params.checks : ["layout", "contrast"];
    for (const c of want) {
      if (["layout", "contrast"].indexOf(c) === -1) throw new Error("unknown check: " + c + " (use layout, contrast)");
    }
    const layout = want.indexOf("layout") !== -1, contrast = want.indexOf("contrast") !== -1;
    const minTouch = params.min_touch > 0 ? params.min_touch : 0;
    const max = params.max_results || 100;
    const issues = [], summary = {};
    let checked = 0, contrastUnknown = 0, disabledSkipped = 0;
    const report = (n, issue, detail) => {
      summary[issue] = (summary[issue] || 0) + 1;
      if (issues.length < max) issues.push(Object.assign({ id: n.id, name: n.name, issue }, detail));
    };
    let insideInstances = 0;
    // measure_text clones text layers to measure them, which is a write: it is
    // skipped, and said so, while Read-only is on.
    const measure = !!params.measure_text && !readOnly;
    const toMeasure = [];
    // clip: the visible window left by every clipping ancestor, or null.
    // inInstance: geometry inside an instance belongs to its component and
    // cannot be fixed on this screen (an icon's vector parts poking out of its
    // own frame), so only contrast and touch size are checked there.
    const walk = (n, clip, parentCut, inInstance, inControl) => {
      if (n.visible === false) return;
      const box = n.absoluteBoundingBox;
      if (!box) return;
      checked++;
      let cut = parentCut;
      if (inInstance) insideInstances++;
      if (layout && n !== root && !inInstance) {
        const seen = clip ? intersect(box, clip) : box;
        if (clip && !parentCut && (seen.width <= EPS || seen.height <= EPS)) {
          // Nothing of it shows, so nothing inside it is worth reporting.
          report(n, "hidden_by_clip", { clippedBy: clip.id });
          return;
        }
        const over = clip && !parentCut ? spill(box, clip) : null;
        if (over) {
          report(n, "clipped", { clippedBy: clip.id, cutOff: over });
          cut = true;
        } else if (n.parent && n.parent.absoluteBoundingBox && n.parent.type !== "GROUP" && !parentCut) {
          const out = spill(box, n.parent.absoluteBoundingBox);
          if (out) report(n, "overflows_parent", { parent: n.parent.id, by: out });
        }
      }
      if (n.type === "TEXT") {
        if (layout && !inInstance) {
          // A fixed-size text box does not grow with its content: the glyphs
          // either spill out of it or are cut with an ellipsis.
          const rb = n.absoluteRenderBounds;
          const fixed = n.textAutoResize === "NONE" || n.textAutoResize === "TRUNCATE";
          const out = fixed && rb ? spill(rb, box) : null;
          if (out && (out.right || out.bottom)) report(n, "text_overflows_box", { by: out });
          const size = typeof n.fontSize === "number" ? n.fontSize : 14;
          const lines = n.maxLines > 0 ? n.maxLines : Math.max(1, Math.floor(box.height / (size * 1.2)));
          // shortcut: half the font size per character is a lower bound on
          // width, so this only catches clear cases; measuring needs a clone,
          // and an audit must not touch the document.
          const truncates = n.textTruncation === "ENDING" || n.textAutoResize === "TRUNCATE";
          if (measure && (truncates || fixed) && (n.characters || "").length && toMeasure.length < 200) {
            toMeasure.push(n);
          } else if (truncates && (n.characters || "").length * size * 0.5 > box.width * lines) {
            report(n, "text_truncated", { text: n.characters.slice(0, 60) });
          }
        }
        if (contrast && (n.characters || "").trim()) {
          const fg = topFill(n), bg = fg && fg !== "unknown" ? backgroundOf(n) : "unknown";
          if (!fg || inDisabledControl(n)) {
            // paints nothing, or a disabled control's label: exempt
            if (fg) disabledSkipped++;
          } else if (fg === "unknown" || bg === "unknown") {
            contrastUnknown++;
          } else {
            const size = typeof n.fontSize === "number" ? n.fontSize : 0;
            const bold = n.fontName && n.fontName !== figma.mixed && /bold|black|heavy/i.test(n.fontName.style || "");
            // WCAG AA: 3:1 for large text (24px, or 18.66px bold), else 4.5:1.
            const need = size >= 24 || (bold && size >= 18.66) ? 3 : 4.5;
            const ratio = contrastRatio(fg, bg);
            if (ratio < need) {
              report(n, "low_contrast", { ratio: Math.round(ratio * 100) / 100, required: need, text: rgbToHex(fg), background: rgbToHex(bg) });
            }
          }
        }
      }
      // The outermost control is the tap target; what is inside it is not.
      const why = minTouch && !inControl ? controlReason(n) : null;
      if (why && (box.width < minTouch - EPS || box.height < minTouch - EPS) &&
          !(why === "action icon" && paddedHitArea(n, minTouch))) {
        report(n, "small_touch_target", { width: Math.round(box.width), height: Math.round(box.height), required: minTouch, because: why });
      }
      if (!("children" in n) || n.type === "BOOLEAN_OPERATION") return;
      let inner = clip;
      if (n.clipsContent) {
        inner = clip ? intersect(box, clip) : { x: box.x, y: box.y, width: box.width, height: box.height };
        inner.id = n.id;
      }
      const within = inControl || !!controlReason(n);
      for (const c of n.children) walk(c, inner, cut, inInstance || n.type === "INSTANCE", within);
    };
    walk(root, null, false, root.type === "INSTANCE", false);
    // Exact truncation: let a copy of the text grow to the height its content
    // needs at the same width, compare, and remove the copy in the same step.
    let unmeasured = 0;
    for (const n of toMeasure) {
      let copy = null;
      try {
        await Promise.all(n.getRangeAllFontNames(0, n.characters.length).map(figma.loadFontAsync));
        copy = n.clone();
        copy.textTruncation = "DISABLED";
        copy.textAutoResize = "HEIGHT";
        const need = copy.height, have = n.absoluteBoundingBox.height;
        if (need > have + EPS) {
          report(n, "text_truncated", { text: n.characters.slice(0, 60), needsHeight: Math.round(need), hasHeight: Math.round(have), measured: true });
        }
      } catch (e) {
        unmeasured++;
      } finally {
        if (copy) copy.remove();
      }
    }
    const total = Object.keys(summary).reduce((a, k) => a + summary[k], 0);
    const out = { scope: root.name, checks: want.concat(minTouch ? ["touch"] : []), nodesChecked: checked, total, summary, issues };
    if (total > issues.length) out.truncated = true;
    if (params.measure_text && !measure) out.textNotMeasured = "Read-only is on, so text was estimated, not measured (measure_text briefly adds and removes a copy of each text layer)";
    else if (unmeasured) out.textNotMeasured = unmeasured + " text layers could not be measured (missing font or locked parent)";
    if (layout && insideInstances) out.layoutNotChecked = insideInstances + " layers inside instances; audit their main component to check those";
    if (disabledSkipped) out.contrastSkippedDisabled = disabledSkipped + " text layers in disabled controls (WCAG exempts them)";
    if (contrastUnknown) out.contrastNotMeasured = contrastUnknown + " text layers sit on an image, gradient or translucent fill; check those by screenshot";
    return out;
  },

  // Several commands in one round-trip. A failed op is reported in place and
  // the rest still run: what already landed in the document stays there.
  async batch(params) {
    const ops = params.ops || [];
    if (!ops.length) throw new Error("ops is required");
    const results = [];
    let failed = 0;
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i] || {};
      try {
        if (NOT_BATCHABLE.indexOf(op.command) !== -1) throw new Error(op.command + " cannot run inside batch; call it as its own tool");
        const h = handlers[op.command];
        if (!h) throw new Error("unknown command: " + op.command + " (batch runs the same commands as the other tools, by tool name)");
        const r = await h(resolveBatchRefs(op.params || {}, results));
        results.push({ result: r === undefined ? null : r });
      } catch (e) {
        failed++;
        results.push({ error: String((e && e.message) || e) });
        if (params.stop_on_error) break;
      }
    }
    const out = { ok: failed === 0, ran: results.length, failed, results };
    if (results.length < ops.length) out.skipped = ops.length - results.length;
    return out;
  },

  // Sections sit on a page (or in another section) and group screens.
  async create_section(params) {
    const parent = await parentOf(params);
    if (parent.type !== "PAGE" && parent.type !== "SECTION") throw new Error("a section goes on a page or inside another section, not in " + parent.type);
    const s = figma.createSection();
    if (params.name) s.name = params.name;
    parent.appendChild(s);
    s.x = params.x || 0;
    s.y = params.y || 0;
    if (params.width > 0 && params.height > 0) s.resizeWithoutConstraints(params.width, params.height);
    if (parent.type === "PAGE" && params.x == null && params.y == null) placeInFreeSpace(s, parent);
    return summarize(s);
  },

  // A whole flow in one call: the caller says what connects to what, the
  // layout and the drawing happen here, as ordinary editable layers.
  async create_diagram(params) {
    // The look: the one the caller named, else the style tab's, else the one saved by the desktop app.
    await choiceReady;
    // No type named: the one picked in the style tab, here rather than only in list_files, which a
    // server older than the plugin drops. Mermaid names its own type in its first word.
    const type = params.type || (params.mermaid ? "" : pickedType);
    const spec = diagramSpec(Object.assign({}, params, type ? { type } : null, { style_def: params.style_def || chosenStyle() || params.style_fallback }));
    const frame = figma.createFrame();
    figma.currentPage.appendChild(frame);
    const out = await drawDiagram(frame, spec);
    placeInFreeSpace(frame, figma.currentPage);
    Object.assign(out, { x: frame.x, y: frame.y }); // drawn at 0,0, then moved clear of the page's content
    figma.viewport.scrollAndZoomIntoView([frame]);
    return out;
  },

  // The flow a diagram frame holds, as it stands now: what was drawn, plus any
  // wording the user has since changed on the canvas.
  async get_diagram(params) {
    const d = await loadDiagram(await node(params.node_id));
    return { id: params.node_id, type: d.type, title: d.title, direction: d.direction || undefined, nodes: d.nodes, edges: d.edges, fragments: d.fragments && d.fragments.length ? d.fragments : undefined, notation: d.notation || undefined };
  },

  // Change a drawn flow and draw it again in the same frame, in the same
  // place. The frame is the source: only what changes is passed.
  async update_diagram(params) {
    const frame = await node(params.node_id);
    const old = await loadDiagram(frame);
    let next;
    if (params.mermaid) next = { title: old.title, mermaid: params.mermaid };
    else {
      const gone = new Set(params.remove_nodes || []);
      for (const id of gone) if (!old.nodes.some((n) => n.id === id)) throw new Error('remove_nodes names "' + id + '", which is not in this diagram');
      const nodes = old.nodes.filter((n) => !gone.has(n.id));
      for (const n of params.nodes || []) {
        const i = nodes.findIndex((x) => x.id === n.id);
        if (i < 0) nodes.push(n);
        else nodes[i] = Object.assign({}, nodes[i], n);
      }
      const same = (a, b) => a.from === b.from && a.to === b.to;
      const cut = params.remove_edges || [];
      for (const e of cut) if (!old.edges.some((x) => same(x, e))) throw new Error("remove_edges names " + e.from + " → " + e.to + ", which is not in this diagram");
      let edges = old.edges.filter((e) => !gone.has(e.from) && !gone.has(e.to) && !cut.some((c) => same(c, e)));
      // Messages have an order and may repeat between the same two: a new list replaces the old one.
      if (old.type === "sequence" && params.edges) edges = [];
      for (const e of params.edges || []) {
        const i = old.type === "sequence" ? -1 : edges.findIndex((x) => same(x, e));
        if (i < 0) edges.push(e);
        else edges[i] = Object.assign({}, edges[i], e);
      }
      next = { title: old.title, nodes, edges };
      // Fragments point at messages by index: a new list of messages takes a new list of fragments, or none.
      if (old.type === "sequence") next.fragments = params.fragments || (params.edges ? [] : old.fragments);
      if (old.type === "sequence" && params.edges && !params.fragments && old.fragments.length) next.notes = ["The fragments went with the old messages; pass fragments with the new ones to draw them again"];
    }
    if (params.title !== undefined && params.title !== null) next.title = params.title;
    next.type = old.type;
    next.direction = params.direction || old.direction;
    next.notation = params.notation || old.notation;
    if (params.type && params.type !== old.type && !params.mermaid) {
      next.nodes = convertDiagram(old.type, params.type, next.nodes);
      next.type = params.type;
    }
    next.style_def = params.style_def || old.style; // a diagram keeps its look unless a new one is asked for
    const spec = diagramSpec(next); // checked before the old drawing is touched
    const was = { x: frame.x, y: frame.y, w: frame.width, h: frame.height };
    for (const c of frame.children.slice()) c.remove();
    const out = await drawDiagram(frame, spec);
    makeRoom(frame, was);
    return out;
  },


  async create_rectangle(params) {
    const r = figma.createRectangle();
    applyShapeParams(r, params);
    (await parentOf(params)).appendChild(r);
    return summarize(r);
  },

  async create_ellipse(params) {
    const e = figma.createEllipse();
    applyShapeParams(e, params);
    (await parentOf(params)).appendChild(e);
    return summarize(e);
  },

  async create_line(params) {
    const l = figma.createLine();
    l.x = params.x;
    l.y = params.y;
    l.resize(params.length > 0 ? params.length : 100, 0);
    l.strokes = [{ type: "SOLID", color: hexToRGB(params.stroke_color || "#000000") }];
    if (params.stroke_weight) l.strokeWeight = params.stroke_weight;
    if (params.rotation !== undefined && params.rotation !== null) l.rotation = params.rotation;
    if (params.name) l.name = params.name;
    (await parentOf(params)).appendChild(l);
    return summarize(l);
  },

  async import_web(params) {
    return importWeb(params);
  },

  async import_image(params) {
    if (params.svg !== undefined) return importSvg(params);
    const image = figma.createImage(figma.base64Decode(params.data));
    const paint = { type: "IMAGE", imageHash: image.hash, scaleMode: params.scale_mode || "FILL" };
    let n;
    if (params.node_id) {
      n = await node(params.node_id);
      if (!("fills" in n)) throw new Error("node " + params.node_id + " has no fills");
      n.fills = [paint];
    } else {
      const size = await image.getSizeAsync();
      n = figma.createRectangle();
      n.x = params.x || 0;
      n.y = params.y || 0;
      n.resize(params.width > 0 ? params.width : size.width, params.height > 0 ? params.height : size.height);
      if (params.name) n.name = params.name;
      n.fills = [paint];
      (await parentOf(params)).appendChild(n);
    }
    return summarize(n);
  },

  async create_text(params) {
    const font = { family: params.font_family || "Inter", style: params.font_style || "Regular" };
    await figma.loadFontAsync(font);
    const t = figma.createText();
    t.fontName = font;
    t.characters = params.text;
    t.x = params.x;
    t.y = params.y;
    if (params.font_size) t.fontSize = params.font_size;
    if (params.fill_color) t.fills = [{ type: "SOLID", color: hexToRGB(params.fill_color) }];
    if (params.line_height) t.lineHeight = { value: params.line_height, unit: "PIXELS" };
    if (params.letter_spacing !== undefined && params.letter_spacing !== null) {
      t.letterSpacing = { value: params.letter_spacing, unit: "PIXELS" };
    }
    if (params.text_align) t.textAlignHorizontal = params.text_align;
    if (params.max_width > 0) {
      t.textAutoResize = "HEIGHT";
      t.resize(params.max_width, t.height);
    }
    if (params.name) t.name = params.name;
    (await parentOf(params)).appendChild(t);
    return summarize(t);
  },

  async set_characters(params) {
    const nodes = await targets(params);
    for (const t of nodes) {
      if (t.type !== "TEXT") throw new Error("node " + t.id + " is " + t.type + ", not TEXT");
      if (t.characters.length > 0) {
        const fonts = t.getRangeAllFontNames(0, t.characters.length);
        await Promise.all(fonts.map(figma.loadFontAsync));
      } else {
        await figma.loadFontAsync(t.fontName);
      }
      t.characters = params.text;
    }
    return done(params, nodes);
  },

  async set_fills(params) {
    const nodes = await targets(params);
    const clear = params.color === "none" || params.color === null;
    let paint = null;
    if (!clear) {
      if (params.gradient) {
        paint = buildGradient(params.gradient);
      } else if (params.color) {
        paint = { type: "SOLID", color: hexToRGB(params.color) };
      } else {
        throw new Error('set_fills needs color, gradient, or color: "none" to clear');
      }
      if (params.opacity !== undefined && params.opacity !== null) paint.opacity = params.opacity;
    }
    for (const n of nodes) {
      if (!("fills" in n)) throw new Error("node " + n.id + " has no fills");
      n.fills = clear ? [] : [paint];
    }
    return done(params, nodes);
  },

  async move_nodes(params) {
    const out = [];
    for (const item of params.items) {
      const n = await node(item.node_id);
      if (!("x" in n)) throw new Error("node " + item.node_id + " cannot be moved");
      n.x = item.x;
      n.y = item.y;
      out.push(n);
    }
    return done(params, out);
  },

  async resize_nodes(params) {
    const out = [];
    for (const item of params.items) {
      const n = await node(item.node_id);
      if (!("resize" in n)) throw new Error("node " + item.node_id + " cannot be resized");
      n.resize(item.width, item.height);
      out.push(n);
    }
    return done(params, out);
  },

  async remove_nodes(params) {
    const deleted = [];
    for (const id of params.node_ids) {
      const n = await node(id);
      deleted.push({ id: n.id, name: n.name, type: n.type });
      n.remove();
    }
    return { deleted };
  },

  async set_auto_layout(params) {
    const nodes = await targets(params);
    for (const n of nodes) applyAutoLayout(n, params);
    return done(params, nodes);
  },

  // How a layer sizes and sits inside its parent. FILL and HUG only mean
  // something in auto layout, and Figma's own errors for that are opaque.
  async set_layout_child(params) {
    const nodes = await targets(params);
    const has = (k) => params[k] !== undefined && params[k] !== null && params[k] !== "";
    for (const n of nodes) {
      const inAuto = n.parent && "layoutMode" in n.parent && n.parent.layoutMode !== "NONE";
      const isAuto = "layoutMode" in n && n.layoutMode !== "NONE";
      for (const [k, prop] of [["sizing_horizontal", "layoutSizingHorizontal"], ["sizing_vertical", "layoutSizingVertical"]]) {
        if (!has(k)) continue;
        const v = params[k];
        if (v === "FILL" && !inAuto) throw new Error("node " + n.id + " cannot FILL: its parent " + (n.parent ? n.parent.name : "") + " has no auto layout (see set_auto_layout)");
        if (v === "HUG" && !isAuto && n.type !== "TEXT") throw new Error("node " + n.id + " cannot HUG: only auto-layout frames and text hug their content");
        n[prop] = v;
      }
      if (has("positioning")) {
        if (!inAuto) throw new Error("node " + n.id + ": positioning applies to children of an auto-layout frame");
        n.layoutPositioning = params.positioning;
      }
      for (const [k, prop] of [["min_width", "minWidth"], ["max_width", "maxWidth"], ["min_height", "minHeight"], ["max_height", "maxHeight"]]) {
        if (params[k] === undefined || params[k] === null) continue;
        if (!inAuto && !isAuto) throw new Error("node " + n.id + ": min/max sizes apply to auto-layout frames and their children");
        n[prop] = params[k] > 0 ? params[k] : null; // 0 clears the limit
      }
      if (has("constraint_horizontal") || has("constraint_vertical")) {
        if (!("constraints" in n)) throw new Error("node " + n.id + " is " + n.type + " and has no constraints");
        n.constraints = {
          horizontal: params.constraint_horizontal || n.constraints.horizontal,
          vertical: params.constraint_vertical || n.constraints.vertical,
        };
      }
    }
    return done(params, nodes);
  },

  async set_node_properties(params) {
    const nodes = await targets(params);
    const given = (k) => params[k] !== undefined && params[k] !== null;
    if (!["visible", "opacity", "rotation", "locked", "clips_content", "description"].some(given)) {
      throw new Error("pass at least one of visible, opacity, rotation, locked, clips_content, description");
    }
    for (const n of nodes) {
      if (given("description")) {
        if (n.type !== "COMPONENT" && n.type !== "COMPONENT_SET") throw new Error("node " + n.id + " is " + n.type + "; only components and component sets carry a description");
        n.description = params.description;
      }
      if (given("visible")) n.visible = params.visible;
      if (given("locked")) n.locked = params.locked;
      if (given("opacity")) {
        if (!("opacity" in n)) throw new Error("node " + n.id + " is " + n.type + " and has no opacity");
        if (params.opacity < 0 || params.opacity > 1) throw new Error("opacity is 0..1, got " + params.opacity);
        n.opacity = params.opacity;
      }
      if (given("rotation")) {
        if (!("rotation" in n)) throw new Error("node " + n.id + " is " + n.type + " and cannot rotate");
        n.rotation = params.rotation;
      }
      if (given("clips_content")) {
        if (!("clipsContent" in n)) throw new Error("node " + n.id + " is " + n.type + "; only frames and components clip their content");
        n.clipsContent = params.clips_content;
      }
    }
    return done(params, nodes);
  },

  async set_corner_radius(params) {
    const nodes = await targets(params);
    for (const n of nodes) {
      if (params.radius !== undefined) {
        if (!("cornerRadius" in n)) throw new Error("node " + n.id + " has no corner radius");
        n.cornerRadius = params.radius;
      }
      if (!("topLeftRadius" in n)) {
        if (params.radius === undefined) throw new Error("node " + n.id + " has no per-corner radius");
        continue;
      }
      if (params.top_left !== undefined) n.topLeftRadius = params.top_left;
      if (params.top_right !== undefined) n.topRightRadius = params.top_right;
      if (params.bottom_right !== undefined) n.bottomRightRadius = params.bottom_right;
      if (params.bottom_left !== undefined) n.bottomLeftRadius = params.bottom_left;
    }
    return done(params, nodes);
  },

  async set_strokes(params) {
    const nodes = await targets(params);
    for (const n of nodes) {
      if (!("strokes" in n)) throw new Error("node " + n.id + " has no strokes");
      if (params.color && params.color !== "none") {
        const paint = { type: "SOLID", color: hexToRGB(params.color) };
        if (params.opacity !== undefined && params.opacity !== null) paint.opacity = params.opacity;
        n.strokes = [paint];
      } else {
        n.strokes = [];
      }
      if (params.weight !== undefined && "strokeWeight" in n) n.strokeWeight = params.weight;
      if (params.align && "strokeAlign" in n) n.strokeAlign = params.align;
    }
    return done(params, nodes);
  },

  async set_effects(params) {
    const nodes = await targets(params);
    const effects = buildEffects(params.effects);
    for (const n of nodes) {
      if (!("effects" in n)) throw new Error("node " + n.id + " has no effects");
      n.effects = effects;
    }
    return done(params, nodes);
  },

  async rename_nodes(params) {
    const renamed = [];
    for (const item of params.items) {
      const n = await node(item.node_id);
      n.name = item.name;
      renamed.push(n);
    }
    return done(params, renamed);
  },

  // Restyle text in place. create_text sets the font once; variants (Bold vs
  // Regular of the same label) need this.
  async set_text_properties(params) {
    const nodes = await targets(params);
    for (const n of nodes) {
      if (n.type !== "TEXT") throw new Error("node " + n.id + " is " + n.type + ", not TEXT");
      // Every font already in the node must be loaded before any edit, and
      // the new one before it can be applied.
      const current = n.characters.length
        ? n.getRangeAllFontNames(0, n.characters.length)
        : [n.fontName];
      await Promise.all(current.filter((f) => f !== figma.mixed).map(figma.loadFontAsync));
      if (params.font_family || params.font_style) {
        const base = current[0] === figma.mixed ? { family: "Inter", style: "Regular" } : current[0];
        const font = {
          family: params.font_family || base.family,
          style: params.font_style || base.style,
        };
        await figma.loadFontAsync(font);
        n.fontName = font;
      }
      if (params.font_size) n.fontSize = params.font_size;
      if (params.line_height !== undefined && params.line_height !== null) {
        n.lineHeight = { value: params.line_height, unit: "PIXELS" };
      }
      if (params.letter_spacing !== undefined && params.letter_spacing !== null) {
        n.letterSpacing = { value: params.letter_spacing, unit: "PIXELS" };
      }
      if (params.text_align) n.textAlignHorizontal = params.text_align;
      if (params.text_decoration) n.textDecoration = params.text_decoration;
      if (params.text_case) n.textCase = params.text_case;
      if (params.fill_color) n.fills = [{ type: "SOLID", color: hexToRGB(params.fill_color) }];
    }
    return done(params, nodes);
  },

  async download_assets(params) {
    const out = [];
    // One bad item (stale node id, un-exportable type) must not sink the
    // whole batch — report it in place and keep exporting the rest.
    for (const item of params.items) {
      try {
        const target = await node(item.node_id);
        if (!("exportAsync" in target)) throw new Error("node " + item.node_id + " cannot be exported");
        const format = (item.format || "PNG").toUpperCase();
        let settings;
        if (format === "SVG") {
          settings = { format: "SVG" };
        } else if (format === "PNG" || format === "JPG") {
          let scale = item.scale || 1;
          scale = Math.max(0.5, Math.min(scale, 4));
          settings = { format, constraint: { type: "SCALE", value: scale } };
          if (item.exact) settings.useAbsoluteBounds = true;
        } else {
          throw new Error("unsupported format: " + format + " (use PNG, JPG or SVG)");
        }
        const bytes = await target.exportAsync(settings);
        out.push({
          data: figma.base64Encode(bytes),
          format,
          name: target.name,
          width: "width" in target ? target.width : 0,
          height: "height" in target ? target.height : 0,
        });
      } catch (e) {
        out.push({ error: String((e && e.message) || e) });
      }
    }
    return out;
  },

  async set_selection(params) {
    const nodes = await Promise.all(params.node_ids.map(node));
    figma.currentPage.selection = nodes;
    figma.viewport.scrollAndZoomIntoView(nodes);
    return nodes.map(summarize);
  },

  async find_nodes(params) {
    let scope;
    if (params.node_id) scope = await node(params.node_id);
    else if (params.page) scope = await resolvePage(params.page);
    else scope = figma.currentPage;
    if (!("findAll" in scope)) throw new Error("node " + scope.id + " has no children to search");
    const name = params.name ? params.name.toLowerCase() : null;
    const text = params.text ? params.text.toLowerCase() : null;
    const types = params.types && params.types.length ? params.types : null;
    // Style filters let callers target "every white card" directly instead of
    // guessing a node's role from its size.
    const fill = params.fill ? ("#" + params.fill.replace(/^#/, "")).toLowerCase() : null;
    const fontSize = params.font_size;
    const fontStyle = params.font_style ? params.font_style.toLowerCase() : null;
    const matches = scope.findAll((n) => {
      if (types && types.indexOf(n.type) === -1) return false;
      if (name && n.name.toLowerCase().indexOf(name) === -1) return false;
      if (text && (n.type !== "TEXT" || n.characters.toLowerCase().indexOf(text) === -1)) return false;
      if (fill) {
        const hex = solidFillHex(n);
        if (!hex || hex.toLowerCase() !== fill) return false;
      }
      if (fontSize !== undefined && fontSize !== null) {
        if (n.type !== "TEXT" || val(n.fontSize) !== fontSize) return false;
      }
      if (fontStyle) {
        if (n.type !== "TEXT") return false;
        const f = val(n.fontName);
        if (f === "mixed" || f.style.toLowerCase() !== fontStyle) return false;
      }
      return true;
    });
    const max = params.max_results || 50;
    const fields = params.fields && params.fields.length ? params.fields : null;
    // Name the scope: with no node_id or page this searches whatever page the
    // user happens to have open, which silently changes under a long session.
    const page = (function (n) {
      while (n && n.type !== "PAGE") n = n.parent;
      return n ? n.name : undefined;
    })(scope);
    return {
      scope: scope.type === "PAGE" ? "page " + scope.name : scope.name + " (page " + page + ")",
      total: matches.length,
      truncated: matches.length > max,
      nodes: matches.slice(0, max).map((n) => {
        const s = summarize(n);
        for (const f of fields || []) {
          const v = FIELD_GETTERS[f] ? FIELD_GETTERS[f](n) : undefined;
          if (v !== undefined) s[f] = v;
        }
        return s;
      }),
    };
  },

  async group_nodes(params) {
    const nodes = await Promise.all(params.node_ids.map(node));
    const group = figma.group(nodes, nodes[0].parent);
    if (params.name) group.name = params.name;
    return summarize(group);
  },

  async ungroup_nodes(params) {
    const released = [];
    for (const id of params.node_ids) {
      const n = await node(id);
      if (n.type !== "GROUP" && n.type !== "FRAME") {
        throw new Error("node " + id + " is " + n.type + ", not a GROUP or FRAME");
      }
      released.push(...figma.ungroup(n).map(summarize));
    }
    return { released };
  },

  async append_children(params) {
    const parent = await node(params.parent_id);
    if (!("appendChild" in parent)) throw new Error("node " + params.parent_id + " cannot have children");
    const moved = [];
    const warnings = [];
    let index = params.index;
    for (const id of params.node_ids) {
      const n = await node(id);
      // Figma silently pulls a variant out of its set and renames it
      // "<Set>/<Variant>" — easy to miss until the variants stop working.
      if (n.type === "COMPONENT" && n.parent && n.parent.type === "COMPONENT_SET") {
        warnings.push(
          "node " + n.id + " (" + n.name + ") left component set " + n.parent.name +
          "; Figma renames detached variants to <Set>/<Variant>",
        );
      }
      if (index === undefined || index === null) {
        parent.appendChild(n);
      } else {
        parent.insertChild(index++, n);
      }
      moved.push(n);
    }
    return done(params, moved, warnings.length ? { warnings } : null);
  },

  async clone_node(params) {
    const n = await node(params.node_id);
    if (!("clone" in n)) throw new Error("node " + params.node_id + " cannot be cloned");
    const copy = n.clone();
    if (params.parent_id) {
      const p = await node(params.parent_id);
      if (!("appendChild" in p)) throw new Error("node " + params.parent_id + " cannot have children");
      p.appendChild(copy);
    }
    if (params.x !== undefined) copy.x = params.x;
    if (params.y !== undefined) copy.y = params.y;
    if (params.name) copy.name = params.name;
    return summarize(copy);
  },

  async list_available_fonts(params) {
    const fonts = await figma.listAvailableFontsAsync();
    const filter = params.family ? params.family.toLowerCase() : null;
    const byFamily = {};
    const order = [];
    for (const f of fonts) {
      const fam = f.fontName.family;
      if (filter && fam.toLowerCase().indexOf(filter) === -1) continue;
      if (!byFamily[fam]) {
        byFamily[fam] = [];
        order.push(fam);
      }
      byFamily[fam].push(f.fontName.style);
    }
    const max = params.max_families || 50;
    return {
      total: order.length,
      truncated: order.length > max,
      families: order.slice(0, max).map((fam) => ({ family: fam, styles: byFamily[fam] })),
    };
  },

  // ---------- components ----------

  async create_component(params) {
    const n = await node(params.node_id);
    if (n.type !== "FRAME") throw new Error("node " + params.node_id + " is " + n.type + ", not a FRAME");
    return summarize(figma.createComponentFromNode(n));
  },

  async get_local_components() {
    await figma.loadAllPagesAsync();
    const comps = figma.root.findAllWithCriteria({ types: ["COMPONENT", "COMPONENT_SET"] });
    return comps.map((c) => ({
      id: c.id,
      name: c.name,
      type: c.type,
      description: c.description || "",
      page: c.parent && c.parent.type === "PAGE" ? c.parent.name : undefined,
    }));
  },

  async create_instance(params) {
    const c = await node(params.component_id);
    if (c.type !== "COMPONENT") throw new Error("node " + params.component_id + " is " + c.type + ", not a COMPONENT");
    const inst = c.createInstance();
    if (params.x !== undefined) inst.x = params.x;
    if (params.y !== undefined) inst.y = params.y;
    (await parentOf(params)).appendChild(inst);
    return summarize(inst);
  },

  async combine_as_variants(params) {
    if (!params.node_ids || !params.node_ids.length) throw new Error("node_ids is required");
    const nodes = await Promise.all(params.node_ids.map((id) => node(id)));
    for (const n of nodes) {
      if (n.type !== "COMPONENT") throw new Error("node " + n.id + " is " + n.type + ", not a COMPONENT");
    }
    const parent = params.parent_id ? await node(params.parent_id) : nodes[0].parent;
    const set = figma.combineAsVariants(nodes, parent);
    if (params.name) set.name = params.name;
    arrangeVariants(set);
    return summarize(set);
  },

  // Component properties live on the component (or set); binding the property
  // to a child layer is what makes it editable from the instance panel, so do
  // both in one call.
  async add_component_property(params) {
    const c = await node(params.component_id);
    if (c.type !== "COMPONENT" && c.type !== "COMPONENT_SET") {
      throw new Error("node " + c.id + " is " + c.type + ", not a COMPONENT or COMPONENT_SET");
    }
    const type = (params.type || "TEXT").toUpperCase();
    // Figma requires a default of the matching kind; pick the empty one
    // rather than failing a call that only omitted it.
    let def = params.default_value;
    if (def === undefined || def === null) def = type === "BOOLEAN" ? false : "";
    const t = params.bind_node_id ? await node(params.bind_node_id) : null;
    const key = c.addComponentProperty(params.name, type, def);
    if (t) {
      const field = type === "TEXT" ? "characters" : type === "BOOLEAN" ? "visible" : "mainComponent";
      const refs = {};
      for (const k in t.componentPropertyReferences || {}) refs[k] = t.componentPropertyReferences[k];
      refs[field] = key;
      t.componentPropertyReferences = refs;
    }
    return { key, name: params.name, type, boundTo: params.bind_node_id || null };
  },

  async set_instance_properties(params) {
    const inst = await node(params.instance_id);
    if (inst.type !== "INSTANCE") throw new Error("node " + params.instance_id + " is " + inst.type + ", not an INSTANCE");
    const known = Object.keys(inst.componentProperties || {});
    for (const k in params.properties) {
      if (known.indexOf(k) === -1) {
        throw new Error("unknown property " + k + "; this instance accepts: " + (known.join(", ") || "(none)"));
      }
    }
    inst.setProperties(params.properties);
    return { id: inst.id, properties: inst.componentProperties };
  },

  async swap_component(params) {
    const inst = await node(params.instance_id);
    if (inst.type !== "INSTANCE") throw new Error("node " + params.instance_id + " is " + inst.type + ", not an INSTANCE");
    const c = await node(params.component_id);
    if (c.type !== "COMPONENT") throw new Error("node " + params.component_id + " is " + c.type + ", not a COMPONENT");
    inst.swapComponent(c);
    return summarize(inst);
  },

  async detach_instance(params) {
    const inst = await node(params.instance_id);
    if (inst.type !== "INSTANCE") throw new Error("node " + params.instance_id + " is " + inst.type + ", not an INSTANCE");
    return summarize(inst.detachInstance());
  },

  // ---------- styles ----------

  async get_local_styles() {
    const [paint, text, effect, grid] = await Promise.all([
      figma.getLocalPaintStylesAsync(),
      figma.getLocalTextStylesAsync(),
      figma.getLocalEffectStylesAsync(),
      figma.getLocalGridStylesAsync(),
    ]);
    const brief = (s) => ({ id: s.id, name: s.name });
    return {
      paint: paint.map(brief),
      text: text.map(brief),
      effect: effect.map(brief),
      grid: grid.map(brief),
    };
  },

  async create_paint_style(params) {
    const s = figma.createPaintStyle();
    s.name = params.name;
    const paint = { type: "SOLID", color: hexToRGB(params.color) };
    if (params.opacity !== undefined && params.opacity !== null) paint.opacity = params.opacity;
    s.paints = [paint];
    return { id: s.id, name: s.name };
  },

  async create_text_style(params) {
    const font = { family: params.font_family || "Inter", style: params.font_style || "Regular" };
    await figma.loadFontAsync(font);
    const s = figma.createTextStyle();
    s.name = params.name;
    s.fontName = font;
    if (params.font_size) s.fontSize = params.font_size;
    return { id: s.id, name: s.name };
  },

  async create_effect_style(params) {
    const s = figma.createEffectStyle();
    s.name = params.name;
    s.effects = buildEffects(params.effects);
    return { id: s.id, name: s.name };
  },

  // Edits a style in place: every layer using it follows.
  async update_style(params) {
    const s = await figma.getStyleByIdAsync(params.style_id);
    if (!s) throw new Error("style not found: " + params.style_id + " (see get_local_styles)");
    const given = (k) => params[k] !== undefined && params[k] !== null && params[k] !== "";
    const wrong = (keys, kind) => {
      const k = keys.find(given);
      if (k) throw new Error(k + " applies to " + kind + " styles; " + s.name + " is a " + s.type + " style");
    };
    if (s.type !== "PAINT") wrong(["color", "opacity"], "PAINT");
    if (s.type !== "TEXT") wrong(["font_family", "font_style", "font_size"], "TEXT");
    if (s.type !== "EFFECT") wrong(["effects"], "EFFECT");
    if (given("name")) s.name = params.name;
    if (params.description !== undefined && params.description !== null) s.description = params.description;
    if (s.type === "PAINT" && (given("color") || given("opacity"))) {
      const cur = s.paints[0] && s.paints[0].type === "SOLID" ? s.paints[0] : { type: "SOLID", color: { r: 0, g: 0, b: 0 } };
      const paint = { type: "SOLID", color: given("color") ? hexToRGB(params.color) : cur.color };
      const op = given("opacity") ? params.opacity : cur.opacity;
      if (op !== undefined) paint.opacity = op;
      s.paints = [paint];
    }
    if (s.type === "TEXT") {
      if (given("font_family") || given("font_style")) {
        const font = { family: params.font_family || s.fontName.family, style: params.font_style || s.fontName.style };
        await figma.loadFontAsync(font);
        s.fontName = font;
      } else if (given("font_size")) {
        await figma.loadFontAsync(s.fontName);
      }
      if (given("font_size")) s.fontSize = params.font_size;
    }
    if (s.type === "EFFECT" && params.effects) s.effects = buildEffects(params.effects);
    return { id: s.id, name: s.name, type: s.type };
  },

  // Layers using a removed style keep the look it gave them.
  async remove_styles(params) {
    const removed = [];
    for (const id of params.style_ids || []) {
      const s = await figma.getStyleByIdAsync(id);
      if (!s) throw new Error("style not found: " + id + " (see get_local_styles)");
      removed.push({ id: s.id, name: s.name, type: s.type });
      s.remove();
    }
    if (!removed.length) throw new Error("style_ids is required");
    return { removed };
  },

  async apply_style(params) {
    const nodes = await targets(params);
    const style = await figma.getStyleByIdAsync(params.style_id);
    if (!style) throw new Error("style not found: " + params.style_id);
    if (style.type === "TEXT") await figma.loadFontAsync(style.fontName);
    for (const n of nodes) {
      if (style.type === "PAINT") {
        if (params.target === "stroke") {
          await n.setStrokeStyleIdAsync(style.id);
        } else {
          await n.setFillStyleIdAsync(style.id);
        }
      } else if (style.type === "TEXT") {
        if (n.type !== "TEXT") throw new Error("node " + n.id + " is " + n.type + ", not TEXT");
        await n.setTextStyleIdAsync(style.id);
      } else if (style.type === "EFFECT") {
        await n.setEffectStyleIdAsync(style.id);
      } else if (style.type === "GRID") {
        await n.setGridStyleIdAsync(style.id);
      } else {
        throw new Error("unsupported style type: " + style.type);
      }
    }
    return done(params, nodes);
  },

  // ---------- variables (design tokens) ----------

  async get_variable_defs() {
    const [collections, variables] = await Promise.all([
      figma.variables.getLocalVariableCollectionsAsync(),
      figma.variables.getLocalVariablesAsync(),
    ]);
    return {
      collections: collections.map((c) => ({
        id: c.id,
        name: c.name,
        defaultModeId: c.defaultModeId,
        modes: c.modes.map((m) => ({ modeId: m.modeId, name: m.name })),
      })),
      variables: variables.map((v) => ({
        id: v.id,
        name: v.name,
        resolvedType: v.resolvedType,
        collectionId: v.variableCollectionId,
        valuesByMode: v.valuesByMode,
      })),
    };
  },

  // Removing a variable detaches it from every node bound to it; those nodes
  // keep the value they showed.
  async remove_variables(params) {
    const removed = [];
    for (const id of params.variable_ids || []) {
      const v = await figma.variables.getVariableByIdAsync(id);
      if (!v) throw new Error("variable not found: " + id + " (see get_variable_defs)");
      removed.push({ id: v.id, name: v.name });
      v.remove();
    }
    if (!removed.length) throw new Error("variable_ids is required");
    return { removed };
  },

  async remove_variable_collection(params) {
    const c = await figma.variables.getVariableCollectionByIdAsync(params.collection_id);
    if (!c) throw new Error("variable collection not found: " + params.collection_id + " (see get_variable_defs)");
    const out = { removed: { id: c.id, name: c.name, variables: c.variableIds.length } };
    c.remove();
    return out;
  },

  async create_variable_collection(params) {
    const c = figma.variables.createVariableCollection(params.name);
    if (params.mode_name) c.renameMode(c.defaultModeId, params.mode_name);
    return {
      id: c.id,
      name: c.name,
      defaultModeId: c.defaultModeId,
      modes: c.modes.map((m) => ({ modeId: m.modeId, name: m.name })),
    };
  },

  async add_variable_mode(params) {
    const c = await figma.variables.getVariableCollectionByIdAsync(params.collection_id);
    if (!c) throw new Error("variable collection not found: " + params.collection_id);
    const modeId = c.addMode(params.name);
    return { collectionId: c.id, modeId, name: params.name };
  },

  async create_variable(params) {
    const c = await figma.variables.getVariableCollectionByIdAsync(params.collection_id);
    if (!c) throw new Error("variable collection not found: " + params.collection_id);
    const v = figma.variables.createVariable(params.name, c, params.type);
    if (params.value !== undefined && params.value !== null) {
      v.setValueForMode(c.defaultModeId, variableValue(v, params.value));
    }
    return { id: v.id, name: v.name, resolvedType: v.resolvedType, collectionId: c.id };
  },

  async set_variable_value(params) {
    const v = await figma.variables.getVariableByIdAsync(params.variable_id);
    if (!v) throw new Error("variable not found: " + params.variable_id);
    const c = await figma.variables.getVariableCollectionByIdAsync(v.variableCollectionId);
    const modeId = params.mode_id || c.defaultModeId;
    v.setValueForMode(modeId, variableValue(v, params.value));
    return { id: v.id, name: v.name, modeId, valuesByMode: v.valuesByMode };
  },

  async set_bound_variable(params) {
    const nodes = await targets(params);
    const v = await figma.variables.getVariableByIdAsync(params.variable_id);
    if (!v) throw new Error("variable not found: " + params.variable_id);
    const field = params.field;
    for (const n of nodes) {
      if (field === "fills" || field === "strokes") {
        if (!(field in n)) throw new Error("node " + n.id + " has no " + field);
        const paints = n[field].length ? n[field] : [{ type: "SOLID", color: { r: 0, g: 0, b: 0 } }];
        n[field] = [figma.variables.setBoundVariableForPaint(paints[0], "color", v)].concat(paints.slice(1));
      } else {
        n.setBoundVariable(field, v);
      }
    }
    return done(params, nodes);
  },

  // ---------- prototyping ----------

  // setReactionsAsync replaces a node's reactions wholesale, so items for the
  // same node are grouped and written once instead of overwriting each other.
  async set_prototype_links(params) {
    const items = params.items || [];
    if (!items.length) throw new Error("items is required");
    const order = [];
    const groups = {};
    for (const item of items) {
      if (!item.node_id) throw new Error("node_id is required for every item");
      if (!groups[item.node_id]) {
        groups[item.node_id] = [];
        order.push(item.node_id);
      }
      groups[item.node_id].push(await buildReaction(item));
    }
    const out = [];
    for (const id of order) {
      const n = await node(id);
      if (!("setReactionsAsync" in n)) {
        throw new Error("node " + id + " is " + n.type + " and cannot carry prototype reactions");
      }
      await n.setReactionsAsync(groups[id]);
      out.push(n);
    }
    return done(params, out);
  },

  async get_prototype_links(params) {
    const scope = params.node_id ? await node(params.node_id) : figma.currentPage;
    const withReactions = [];
    const has = (n) => "reactions" in n && n.reactions && n.reactions.length;
    if (has(scope)) withReactions.push(scope);
    if ("findAll" in scope) withReactions.push(...scope.findAll(has));
    const names = {};
    const nameOf = async (id) => {
      if (!(id in names)) {
        const d = await figma.getNodeByIdAsync(id);
        names[id] = d ? d.name : null;
      }
      return names[id];
    };
    const links = [];
    for (const n of withReactions) {
      for (const r of n.reactions) {
        for (const a of r.actions || []) {
          const link = { id: n.id, name: n.name, trigger: r.trigger ? r.trigger.type : null, action: a.type };
          if (a.navigation) link.navigation = a.navigation;
          if (a.url) link.url = a.url;
          if (a.destinationId) {
            link.destinationId = a.destinationId;
            const dn = await nameOf(a.destinationId);
            if (dn) link.destinationName = dn;
          }
          if (a.transition) link.transition = a.transition.type;
          links.push(link);
        }
      }
    }
    return {
      scope: scope.type === "PAGE" ? "page " + scope.name : scope.name,
      total: links.length,
      links,
    };
  },

  // flowStartingPoints is a page-level array, so read-modify-write it.
  async set_flow_starting_point(params) {
    const n = await node(params.node_id);
    const page = pageOf(n);
    const kept = page.flowStartingPoints.filter((p) => p.nodeId !== n.id);
    const changed = params.remove
      ? kept.length !== page.flowStartingPoints.length
      : true;
    page.flowStartingPoints = params.remove
      ? kept
      : kept.concat([{ nodeId: n.id, name: params.name || n.name }]);
    return {
      ok: true,
      id: n.id,
      page: page.name,
      changed,
      flowStartingPoints: page.flowStartingPoints.map((p) => ({ nodeId: p.nodeId, name: p.name })),
    };
  },

  async get_screenshot(params) {
    let target;
    if (params.node_id) {
      target = await node(params.node_id);
    } else if (figma.currentPage.selection.length === 1) {
      target = figma.currentPage.selection[0];
    } else {
      target = figma.currentPage;
    }
    if (!("exportAsync" in target)) throw new Error("node " + target.id + " cannot be exported");
    // With dynamic-page access a node can be reachable before its page is
    // loaded, and exporting then yields a blank image with no error.
    let owner = target;
    while (owner && owner.type !== "PAGE") owner = owner.parent;
    if (owner && typeof owner.loadAsync === "function") await owner.loadAsync();
    const requested = Math.max(0.5, Math.min(params.scale || 1, 4));
    let scale = requested;
    // Cap the output size: huge pages at high scale produce multi-MB base64
    // payloads that are slow to ship and waste the AI's context.
    const cap = params.max_dimension > 0 ? Math.min(params.max_dimension, 4096) : 2000;
    const maxDim = Math.max("width" in target ? target.width : 0, "height" in target ? target.height : 0);
    const clamped = maxDim * scale > cap;
    if (clamped) scale = cap / maxDim;
    const bytes = await target.exportAsync({ format: "PNG", constraint: { type: "SCALE", value: scale } });
    return {
      data: figma.base64Encode(bytes),
      width: ("width" in target ? target.width : 0) * scale,
      height: ("height" in target ? target.height : 0) * scale,
      scale,
      clamped,
      sourceHeight: "height" in target ? target.height : 0,
    };
  },
};

// ---------- live selection panel ----------
// Mirror the current selection into the plugin window so the user can grab a
// frame's name and shareable link without going through the AI. Refreshes on
// every selection change and resizes the window to fit the list.
// selectionGen guards against stale posts: SVG export is async, so a newer
// selection change may land while an older one is still exporting.
let selectionGen = 0;

async function postSelection() {
  const gen = ++selectionGen;
  const sel = figma.currentPage.selection;
  const items = [];
  for (const n of sel) {
    const item = { id: n.id, name: n.name, type: n.type, link: nodeLink(n.id) };
    if ("width" in n) { item.width = Math.round(n.width); item.height = Math.round(n.height); }
    // Frames are copied as links; every other element (vectors, instances, …)
    // is copied as SVG, so pre-export it now to keep the UI copy synchronous
    // (clipboard writes must happen inside the click gesture). Skip huge
    // selections to avoid stalling on a big export the user won't copy.
    if (n.type !== "FRAME" && sel.length <= 50 && typeof n.exportAsync === "function") {
      try {
        item.svg = await n.exportAsync({ format: "SVG_STRING" });
      } catch (e) {
        item.svgError = String((e && e.message) || e);
      }
      if (gen !== selectionGen) return; // superseded by a newer selection
    }
    items.push(item);
  }
  figma.ui.postMessage({ selection: items });
}
figma.on("selectionchange", postSelection);
// The window names the open page, which tools act on and the user can change.
figma.clientStorage.getAsync("theme").then((t) => t && figma.ui.postMessage({ theme: t }), () => {});
const clampSize = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(+v) || lo));
figma.clientStorage.getAsync("winSize").then((z) => z && z.w && z.h && figma.ui.postMessage({ winSize: z }), () => {});
let lang = "en"; // the window's language; errors sent to the AI stay English
figma.clientStorage.getAsync("lang").then((l) => { if (l === "vi") { lang = l; figma.ui.postMessage({ lang }); } }, () => {});
const say = (en, vi) => (lang === "vi" ? vi : en);

// ---------- style tab ----------

let previewType = "userflow"; // the type the style tab shows a sample of
// The one selected layer when it is a diagram drawn here, else null.
const selectedDiagram = () => {
  const sel = figma.currentPage.selection, n = sel.length === 1 ? sel[0] : null;
  return n && n.getPluginData && n.getPluginData("diagram") ? n : null;
};
// While a diagram is selected, a change of look in the tab is drawn on it at once. One redraw
// runs at a time; changes that arrive meanwhile (a colour being dragged) end in one more.
let applying = false, applyAgain = false, liveId = "";
async function liveApply() {
  const n = selectedDiagram();
  if (!n) return;
  if (applying) return void (applyAgain = true);
  applying = true;
  try {
    do {
      applyAgain = false;
      await handlers.update_diagram({ node_id: n.id, style_def: resolveDiagramStyle(diagramChoice) });
    } while (applyAgain);
  } catch (e) {} // the diagram was deleted meanwhile: nothing to redraw
  applying = false;
}
// Selecting a diagram shows its own type in the tab, so Apply does not turn it into another by accident.
figma.on("selectionchange", () => {
  const n = selectedDiagram(), id = n ? n.id : "";
  if (id === liveId) return;
  liveId = id;
  if (n) {
    try { previewType = JSON.parse(n.getPluginData("diagram")).type || "userflow"; } catch (e) {}
    if (!DIAGRAM_TYPES[previewType]) previewType = "userflow";
  } else if (pickedType) previewType = pickedType; // back to the user's pick, the type list_files reports
  postStyle();
});
const postStyle = (extra) => {
  const def = lookFor(previewType, resolveDiagramStyle(diagramChoice)), spec = diagramSpec(Object.assign({ type: previewType }, DIAGRAM_SAMPLES[previewType]));
  const scene = DIAGRAM_TYPES[previewType].scene && DIAGRAM_TYPES[previewType].scene(spec);
  // The sample is laid out here, by the code that draws the real thing; the window only paints it.
  figma.ui.postMessage({ diagramStyle: Object.assign({ choice: diagramChoice, def, type: previewType, live: !!selectedDiagram(), scene: scene ? scene(spec, def, guessText) : null }, extra) });
};
async function styleAction(a) {
  await choiceReady;
  if (a.get) return postStyle({ presets: DIAGRAM_PRESETS, types: Object.keys(DIAGRAM_TYPES).map((id) => ({ id, name: DIAGRAM_TYPES[id].name })) });
  if (a.type) {
    if (DIAGRAM_TYPES[a.type]) {
      previewType = pickedType = a.type;
      register(); // the AI reads the choice in list_files
    }
    return postStyle();
  }
  if (a.fonts) {
    const all = await figma.listAvailableFontsAsync();
    return figma.ui.postMessage({ diagramFonts: Array.from(new Set(all.map((f) => f.fontName.family))) });
  }
  if (a.set) {
    const next = cleanStyleChoice(a.set);
    if (next.custom && next.custom.font) {
      const all = await figma.listAvailableFontsAsync();
      if (!all.some((f) => f.fontName.family === next.custom.font)) return postStyle({ error: "font" });
    }
    diagramChoice = next;
    await figma.clientStorage.setAsync("diagramStyle", next).catch(() => {});
    postStyle();
    return liveApply();
  }
  if (a.apply) {
    // The user's own click, so Read-only (which holds back the AI) does not apply.
    const sel = [selectedDiagram()];
    if (!sel[0]) {
      return figma.notify(say("Select one diagram drawn by Figma MCP Console first.", "Hãy chọn một sơ đồ do Figma MCP Console vẽ."));
    }
    // The type shown in the tab is applied too, when the drawing can become it; else only the look.
    const was = JSON.parse(sel[0].getPluginData("diagram")).type || "userflow", family = DIAGRAM_FAMILIES.find((f) => f.includes(was));
    const turn = previewType !== was && family && family.includes(previewType);
    await handlers.update_diagram({ node_id: sel[0].id, style_def: resolveDiagramStyle(diagramChoice), type: turn ? previewType : undefined });
    const a = DIAGRAM_TYPES[was].name, b = DIAGRAM_TYPES[previewType].name;
    figma.notify(turn ? say("Redrawn as " + b + " in this style.", "Đã vẽ lại thành " + b + " theo kiểu này.")
      : previewType !== was ? say("Style applied. A " + a + " diagram cannot become " + b + ": they hold different things.", "Đã áp dụng kiểu. Sơ đồ " + a + " không đổi thành " + b + " được vì nội dung khác loại.")
      : say("Diagram redrawn in this style.", "Đã vẽ lại sơ đồ theo kiểu này."));
  }
}
const postPage = () => figma.ui.postMessage({ page: figma.currentPage.name });
figma.on("currentpagechange", postPage);

// Lines follow a box the user drags, while this window is open: Figma Design has no connectors.
let rerouting = false, watched = null;
const toReroute = new Set();
async function onNodeChange(ev) {
  for (const c of ev.nodeChanges) {
    const f = c.type === "PROPERTY_CHANGE" && !c.node.removed && c.node.parent;
    if (f && f.type === "FRAME" && c.properties.some((p) => ["x", "y", "width", "height", "relativeTransform"].includes(p)) && f.getPluginData("diagram")) toReroute.add(f.id);
  }
  if (rerouting) return; // the loop below picks these up
  rerouting = true;
  while (toReroute.size) {
    const id = toReroute.values().next().value;
    toReroute.delete(id);
    try {
      const f = await figma.getNodeByIdAsync(id);
      if (f && !f.removed) await rerouteDiagram(f);
    } catch (e) {} // a layer went away meanwhile: the next drag redraws
  }
  rerouting = false;
}
const watchPage = () => {
  if (watched && !watched.removed) watched.off("nodechange", onNodeChange); // a deleted page answers nothing but an error
  watched = figma.currentPage;
  watched.on("nodechange", onNodeChange);
};
figma.on("currentpagechange", watchPage);
watchPage();
postPage();
postSelection();

// ---------- activity log clicks ----------

async function uiAction(msg) {
  if (msg.uiAction !== "select") throw new Error("unknown action: " + msg.uiAction);
  const n = await node(msg.nodeId);
  figma.currentPage.selection = [n];
  figma.viewport.scrollAndZoomIntoView([n]);
  return null;
}

// ---------- read-only switch ----------
// Commands that leave the document as it is (selection and the open page are
// view state). With the switch on, everything else is refused, so a tester can
// let AI read a file it must not change. On at every start and never
// remembered, so AI edits only while the user has this window unlocked.
const READ_COMMANDS = /^(get_|list_|find_|audit_|download_assets$|set_selection$|set_current_page$)/;
let readOnly = true;
register();
// Checkpoint buttons are for people who can edit this file. Dev Mode and
// view-only windows (should the plugin ever run there) do not get them.
figma.ui.postMessage({ canEdit: figma.editorType === "figma" && figma.mode !== "inspect" });

// ---------- dispatch ----------

figma.ui.onmessage = async (msg) => {
  if (!msg) return;
  // The window measures its content after every render.
  if (msg.resize) {
    figma.ui.resize(clampSize(msg.width || 320, 260, 1200), clampSize(msg.resize, 60, 1600));
    return;
  }
  if (msg.winSize !== undefined) {
    // Saved for this user on this computer; 0 = back to fitting the content.
    const z = msg.winSize;
    await figma.clientStorage.setAsync("winSize", z ? { w: clampSize(z.w, 260, 1200), h: clampSize(z.h, 60, 1600) } : null).catch(() => {});
    return;
  }
  if (msg.uiAction) {
    // A log row whose layer was deleted since: nothing to select.
    await uiAction(msg).catch(() => {});
    return;
  }
  if (msg.setLang !== undefined) {
    lang = msg.setLang === "vi" ? "vi" : "en";
    await figma.clientStorage.setAsync("lang", lang).catch(() => {});
    return;
  }
  if (msg.diagramStyle) {
    await styleAction(msg.diagramStyle).catch((e) => figma.notify(String((e && e.message) || e), { error: true }));
    return;
  }
  if (msg.setTheme !== undefined) {
    // The window's light/dark choice outlives the session; "auto" follows Figma.
    await figma.clientStorage.setAsync("theme", msg.setTheme).catch(() => {});
    return;
  }
  if (msg.setReadOnly !== undefined) {
    readOnly = !!msg.setReadOnly;
    register();
    return;
  }
  if (!msg.id || !msg.command) return;
  const h = handlers[msg.command];
  const p = msg.params || {};
  const act = { command: msg.command, write: !READ_COMMANDS.test(msg.command), node: p.node_id || (p.node_ids && p.node_ids[0]) || null };
  try {
    if (!h) throw new Error("unknown command: " + msg.command);
    if (readOnly && act.write) {
      act.blocked = true;
      figma.notify(say("AI tried to edit this file (" + msg.command + ") and was blocked. Turn off Read-only in Figma MCP Console to allow edits.",
        "AI định sửa file này (" + msg.command + ") và đã bị chặn. Tắt Chỉ đọc trong Figma MCP Console để cho phép."), { timeout: 8000 });
      throw new Error(msg.command + " was blocked: read-only mode is on in this file's Figma MCP Console window. " +
        "Tell the user; they can turn it off there if the edit is intended.");
    }
    // Lets the window say "Editing" while a write runs, not only afterwards.
    if (act.write) figma.ui.postMessage({ working: msg.command });
    const result = await h(p);
    figma.ui.postMessage({ id: msg.id, result: result === undefined ? null : result });
  } catch (e) {
    act.error = explainError(String((e && e.message) || e));
    figma.ui.postMessage({ id: msg.id, error: act.error });
  }
  // The log names the layer, not just its id; a deleted one keeps the id only.
  if (act.node) {
    try {
      const n = await figma.getNodeByIdAsync(act.node);
      if (n) act.name = n.name;
    } catch (e) {}
  }
  figma.ui.postMessage({ activity: act });
};
