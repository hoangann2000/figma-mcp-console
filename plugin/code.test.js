// Runs plugin/code.js against a stubbed `figma` to check the read handlers
// (overrides, token names, text segments) and the read-only switch.
// Usage: node plugin/code.test.js
const fs = require("fs"), assert = require("assert");
const src = fs.readFileSync(require("path").join(__dirname, "code.js"), "utf8");
const posted = [], store = {}, notes = [];
const mixed = Symbol("mixed");
const box = (x, y, w, h) => ({ x, y, width: w, height: h });
// tiny fake tree: Screen (clips) > [Card > [Title text overflowing, Icon sticking out], Footer partly outside Screen], Price truncated
const title = { id: "1:3", name: "Title", type: "TEXT", visible: true, fontSize: 16, textAutoResize: "NONE", textTruncation: "DISABLED",
  absoluteBoundingBox: box(10, 10, 100, 20), absoluteRenderBounds: box(10, 10, 100, 60) };
const icon = { id: "1:4", name: "Icon", type: "VECTOR", visible: true, absoluteBoundingBox: box(195, 10, 20, 20) };
const card = { id: "1:2", name: "Card", type: "FRAME", visible: true, clipsContent: false, absoluteBoundingBox: box(0, 0, 200, 100), children: [title, icon] };
const footer = { id: "1:5", name: "Footer", type: "FRAME", visible: true, clipsContent: false, absoluteBoundingBox: box(0, 380, 360, 60), children: [] };
const gone = { id: "1:7", name: "Gone", type: "RECTANGLE", visible: true, absoluteBoundingBox: box(500, 0, 10, 10) };
const hidden = { id: "1:8", name: "Hidden", type: "RECTANGLE", visible: false, absoluteBoundingBox: box(900, 0, 10, 10) };
const price = { id: "1:6", name: "Price", type: "TEXT", visible: true, fontSize: 14, textTruncation: "ENDING", maxLines: 1,
  absoluteBoundingBox: box(0, 200, 80, 20), absoluteRenderBounds: box(0, 200, 80, 20),
  fontName: mixed, characters: "Giá 100k",
  getStyledTextSegments: () => [
    { characters: "Giá ", fontName: { family: "Inter", style: "Regular" }, fontSize: 14, fills: [{ type: "SOLID", color: { r: 0, g: 0, b: 0 } }], textDecoration: "NONE" },
    { characters: "100k", fontName: { family: "Inter", style: "Bold" }, fontSize: 18, fills: [{ type: "SOLID", color: { r: 1, g: 0, b: 0 } }], textDecoration: "STRIKETHROUGH" }] };
const screen = { id: "1:1", name: "Screen", type: "FRAME", visible: true, clipsContent: true, absoluteBoundingBox: box(0, 0, 360, 400),
  children: [card, footer, price, gone, hidden], boundVariables: { fills: [{ type: "VARIABLE_ALIAS", id: "V1" }] }, fillStyleId: "S1",
  findAllWithCriteria: () => [price] };
for (const c of [card, footer, price, gone, hidden]) c.parent = screen;
for (const c of [title, icon]) c.parent = card;
const nodes = { "1:1": screen, "1:6": price };
global.__html__ = "";
const onEvents = {};
global.figma = {
  mixed, fileKey: "K", root: { name: "F" }, currentPage: { selection: [], name: "Page", on() {}, off() {} },
  showUI() {}, on: (ev, f) => (onEvents[ev] = f), ui: { postMessage: (m) => posted.push(m), resize() {} },
  notify: (m) => notes.push(m),
  clientStorage: { getAsync: async (k) => store[k], setAsync: async (k, v) => (store[k] = v) },
  getNodeByIdAsync: async (id) => nodes[id] || null,
  getStyleByIdAsync: async (id) => (id === "S1" ? { name: "Surface/White" } : null),
  variables: { getVariableByIdAsync: async (id) => (id === "V1" ? { name: "color/bg" } : null) },
};
eval(src + "\nglobalThis.__h = handlers; globalThis.__resolve = resolveRefs; globalThis.__ser = serialize; globalThis.__layout = layoutFlow; globalThis.__mermaid = parseMermaidFlow; globalThis.__presets = DIAGRAM_PRESETS; globalThis.__clean = cleanStyleChoice; globalThis.__style = resolveDiagramStyle; globalThis.__types = DIAGRAM_TYPES; globalThis.__samples = DIAGRAM_SAMPLES; globalThis.__guess = guessText; globalThis.__spec = diagramSpec; globalThis.__ends = erdEnds; globalThis.__route = routeBetween; globalThis.__reroute = rerouteDiagram; globalThis.__join = erdJoin; globalThis.__model = modelWarnings; globalThis.__lanes = sceneLanes; globalThis.__tree = sceneTree; globalThis.__webLayout = webLayout; globalThis.__webFont = webFont; globalThis.__webGrad = webGradientTransform; globalThis.__webColour = webColourName; globalThis.__flowPlan = webFlowPlan; globalThis.__webFit = webFit; globalThis.__webGradient = webGradient; globalThis.__watch = watchPage; globalThis.__flowNo = webFlowNumbers;");
(async () => {
  const ctx = await __resolve(__ser(screen, 1, true, false));
  console.log(ctx.boundVariables, ctx.fillStyle, ctx.children.find((c) => c.name === "Price").segments);
  assert.deepStrictEqual(ctx.boundVariables, { fills: ["color/bg"] });
  assert.strictEqual(ctx.fillStyle, "Surface/White");
  assert.ok(!("fillStyleId" in ctx));
  assert.strictEqual(screen.boundVariables.fills[0].type, "VARIABLE_ALIAS", "source node must not be mutated");
  const seg = ctx.children.find((c) => c.name === "Price").segments;
  assert.strictEqual(seg[1].decoration, "STRIKETHROUGH");

  // read-only: a write is refused, a read passes, both logged
  // read-only is on before the user ever ticks it
  await figma.ui.onmessage({ id: "a", command: "remove_nodes", params: { node_ids: ["1:7"] } });
  await figma.ui.onmessage({ id: "b", command: "get_design_context", params: { node_id: "1:1" } });
  const res = posted.filter((m) => m.id), acts = posted.filter((m) => m.activity).map((m) => m.activity);
  assert.match(res.find((m) => m.id === "a").error, /blocked: read-only/);
  assert.strictEqual(notes.length, 1, "a blocked edit must tell the user");
  assert.match(notes[0], /remove_nodes/);
  assert.ok(res.find((m) => m.id === "b").result);
  assert.deepStrictEqual(acts.map((x) => [x.command, x.write, !!x.error]), [["remove_nodes", true, true], ["get_design_context", false, false]]);
  // unticked: a write goes through (same name, so later checks still see "Screen"), and nothing is stored
  const regs = () => posted.filter((m) => m.register).map((m) => m.register.read_only);
  assert.deepStrictEqual(regs(), [true], "the file registers as read-only from the start");
  await figma.ui.onmessage({ setReadOnly: false });
  assert.deepStrictEqual(regs(), [true, false], "unticking re-registers so list_files shows it");
  await figma.ui.onmessage({ id: "c", command: "rename_nodes", params: { items: [{ node_id: "1:1", name: "Screen" }] } });
  assert.ok(posted.find((m) => m.id === "c").result, posted.find((m) => m.id === "c").error);
  assert.deepStrictEqual(store, {});
  // overrides on an instance: which layer, which fields
  const set = { id: "9:1", name: "Button", type: "COMPONENT_SET", componentPropertyDefinitions: { State: { type: "VARIANT", variantOptions: ["Default", "Disabled"] } } };
  const main = { id: "9:2", name: "State=Disabled", parent: set, remote: false };
  const label = { id: "I5:1;9:3", name: "Label" };
  const inst = { id: "5:1", name: "Btn", type: "INSTANCE", visible: true, variantProperties: { State: "Disabled" },
    getMainComponentAsync: async () => main, overrides: [{ id: "5:1", overriddenFields: ["fills"] }, { id: "I5:1;9:3", overriddenFields: ["characters"] }] };
  nodes["9:9"] = { id: "9:9", name: "Form", type: "FRAME", findAllWithCriteria: () => [inst] };
  nodes["I5:1;9:3"] = label;
  const st = await __h.get_component_states({ node_id: "9:9" });
  console.log(JSON.stringify(st[0].overrides));
  assert.strictEqual(st[0].overridden, 1);
  assert.deepStrictEqual(st[0].overrides[0].layers, [{ layer: "Btn", fields: ["fills"] }, { layer: "Label", fields: ["characters"] }]);

  // audit_design: findings only, straight off the fixture tree above
  title.fills = [{ type: "SOLID", color: { r: 0.6, g: 0.6, b: 0.6 } }];
  title.characters = "Hello"; title.fontName = { family: "Inter", style: "Regular" };
  card.fills = [{ type: "SOLID", color: { r: 1, g: 1, b: 1 } }];
  icon.name = "Icon button"; icon.reactions = [{}]; // wired in the prototype, so it is a control
  const au = await __h.audit_design({ node_id: "1:1", min_touch: 44 });
  const found = au.issues.map((i) => i.name + ":" + i.issue).sort();
  console.log(found);
  assert.deepStrictEqual(found, [
    "Footer:clipped",              // sticks out of the clipping Screen
    "Gone:hidden_by_clip",         // entirely outside it
    "Icon button:overflows_parent",// out of Card, which does not clip
    "Icon button:small_touch_target",
    "Title:low_contrast",          // #999 on white is 2.85:1
    "Title:text_overflows_box",    // glyphs taller than the fixed box
  ]);
  assert.ok(!found.some((f) => f.startsWith("Hidden")), "invisible layers are not audited");
  assert.strictEqual(au.issues.find((i) => i.issue === "low_contrast").ratio, 2.85);
  assert.deepStrictEqual(au.issues.find((i) => i.name === "Footer").cutOff, { bottom: 40 });
  // inside an instance only contrast and touch are checked: its geometry belongs to the component
  const inner = { id: "I2:1;3:1", name: "Glyph", type: "VECTOR", visible: true, absoluteBoundingBox: box(150, 0, 40, 10) };
  const badge = { id: "2:1", name: "Badge", type: "INSTANCE", visible: true, clipsContent: true, absoluteBoundingBox: box(100, 300, 60, 20), children: [inner] };
  inner.parent = badge; badge.parent = screen;
  const nearly = { id: "2:2", name: "Nearly", type: "RECTANGLE", visible: true, absoluteBoundingBox: box(-0.8, 100, 10, 10), parent: screen };
  screen.children.push(badge, nearly);
  const au2 = await __h.audit_design({ node_id: "1:1" });
  assert.ok(!au2.issues.some((i) => i.name === "Glyph"), "no layout findings inside an instance");
  assert.ok(!au2.issues.some((i) => i.name === "Nearly"), "under a pixel is noise");
  assert.match(au2.layoutNotChecked, /^1 layers inside instances/);
  screen.children.splice(-2);

  // a disabled button's label is exempt from contrast, an enabled one is not
  const mkBtn = (id, state) => {
    const lbl = { id: id + "t", name: "Label", type: "TEXT", visible: true, characters: "Send", fontSize: 14,
      fontName: { family: "Inter", style: "Regular" }, fills: [{ type: "SOLID", color: { r: 0.6, g: 0.6, b: 0.6 } }],
      textAutoResize: "WIDTH_AND_HEIGHT", absoluteBoundingBox: box(10, 330, 40, 16) };
    const btn = { id, name: "Button", type: "INSTANCE", visible: true, variantProperties: { State: state },
      fills: [{ type: "SOLID", color: { r: 1, g: 1, b: 1 } }], absoluteBoundingBox: box(0, 320, 100, 40), children: [lbl], parent: screen };
    lbl.parent = btn;
    return btn;
  };
  screen.children.push(mkBtn("3:1", "Disable"), mkBtn("3:2", "Default"));
  const au3 = await __h.audit_design({ node_id: "1:1", checks: ["contrast"] });
  const lows = au3.issues.filter((i) => i.issue === "low_contrast").map((i) => i.id);
  assert.ok(lows.includes("3:2t") && !lows.includes("3:1t"), JSON.stringify(lows));
  assert.match(au3.contrastSkippedDisabled, /^1 text layers/);
  screen.children.splice(-2);

  // it is a read: allowed while read-only is on
  await figma.ui.onmessage({ setReadOnly: true });
  await figma.ui.onmessage({ id: "d", command: "audit_design", params: { node_id: "1:1" } });
  assert.ok(posted.find((m) => m.id === "d").result);
  // batch is a write: refused whole while read-only
  await figma.ui.onmessage({ id: "e", command: "batch", params: { ops: [{ command: "rename_nodes", params: { items: [] } }] } });
  assert.match(posted.find((m) => m.id === "e").error, /blocked: read-only/);
  await figma.ui.onmessage({ setReadOnly: false });

  // batch: later ops reach earlier results with "$n", a failure stays in its slot
  const made = [];
  const page = { type: "PAGE", children: [{ x: 0, y: 50, width: 300, height: 100 }], appendChild(n) { n.parent = this; this.children.push(n); } };
  figma.currentPage = Object.assign(page, { selection: [], name: "Page" });
  figma.createFrame = () => {
    const f = { id: "N" + (made.length + 1), type: "FRAME", name: "Frame", fills: ["white"], children: [],
      resize(w, h) { this.width = w; this.height = h; }, appendChild(n) { n.parent = this; this.children.push(n); } };
    made.push(f); nodes[f.id] = f;
    return f;
  };
  const b = await __h.batch({ ops: [
    { command: "create_frame", params: { name: "Screen", width: 360, height: 640 } },
    { command: "create_frame", params: { name: "Row", parent_id: "$0", width: 100, height: 40 } },
    { command: "rename_nodes", params: { items: [{ node_id: "nope", name: "x" }] } },
    { command: "get_screenshot", params: {} },
    { command: "rename_nodes", params: { items: [{ node_id: "$1", name: "Header" }] } },
  ] });
  console.log(JSON.stringify(b.results.map((r) => r.error || "ok")));
  assert.deepStrictEqual([b.ok, b.ran, b.failed], [false, 5, 2]);
  assert.match(b.results[2].error, /node not found: nope/);
  assert.match(b.results[3].error, /cannot run inside batch/);
  assert.strictEqual(made[1].parent, made[0], "$0 resolved to the first op's frame");
  assert.strictEqual(made[1].name, "Header");
  // safe defaults: a screen keeps Figma's white and lands beside existing work; a nested frame has no fill
  assert.deepStrictEqual([made[0].fills, made[0].x, made[0].y], [["white"], 400, 50]);
  assert.deepStrictEqual(made[1].fills, []);
  assert.deepStrictEqual((await __h.batch({ stop_on_error: true, ops: [{ command: "nope" }, { command: "list_pages" }] })).skipped, 1);

  // import_image with SVG: vector layers, recolored, scaled as a whole
  const glyph = { type: "VECTOR", fills: [], strokes: [{ type: "SOLID", color: { r: 0, g: 0, b: 0 }, opacity: 0.5 }] };
  let scaled = null;
  const svgFrame = { id: "S1", type: "FRAME", name: "svg", width: 24, height: 24, fills: ["white"],
    findAll: () => [glyph], rescale(k) { scaled = k; this.width *= k; this.height *= k; } };
  figma.createNodeFromSvg = (src) => { assert.match(src, /<svg/); return svgFrame; };
  const svgNode = await __h.import_image({ svg: "<svg/>", name: "arrow-left", color: "#2563eb", width: 16, x: 8, y: 4 });
  assert.deepStrictEqual([svgNode.name, svgFrame.fills, scaled, svgFrame.x, svgFrame.y], ["arrow-left", [], 16 / 24, 8, 4]);
  assert.strictEqual(glyph.strokes[0].opacity, 0.5, "recolor keeps opacity");
  assert.strictEqual(Math.round(glyph.strokes[0].color.b * 255), 0xeb);
  assert.strictEqual(svgFrame.parent, figma.currentPage);
  await assert.rejects(__h.import_image({ svg: "<svg/>", node_id: "1:1" }), /becomes layers, not a fill/);

  // remove_variables / remove_variable_collection
  const gone = [];
  figma.variables.getVariableByIdAsync = async (id) => (id === "V1" ? { id, name: "color/bg", remove: () => gone.push(id) } : null);
  figma.variables.getVariableCollectionByIdAsync = async (id) => (id === "C1" ? { id, name: "theme", variableIds: ["V1", "V2"], remove: () => gone.push(id) } : null);
  assert.deepStrictEqual(await __h.remove_variables({ variable_ids: ["V1"] }), { removed: [{ id: "V1", name: "color/bg" }] });
  await assert.rejects(__h.remove_variables({ variable_ids: ["V9"] }), /variable not found: V9/);
  assert.deepStrictEqual((await __h.remove_variable_collection({ collection_id: "C1" })).removed, { id: "C1", name: "theme", variables: 2 });
  assert.deepStrictEqual(gone, ["V1", "C1"]);

  {
    // set_prototype_links: items for one node become its single set of reactions
    const got = {};
    const btn = { id: "7:1", name: "Btn", type: "INSTANCE", setReactionsAsync: async (r) => (got.r = r) };
    nodes["7:1"] = btn; nodes["7:2"] = { id: "7:2", name: "Detail", type: "FRAME" };
    await __h.set_prototype_links({ items: [
      { node_id: "7:1", destination_id: "7:2", transition: "smart_animate" },
      { node_id: "7:1", trigger: "ON_HOVER", navigation: "BACK" },
    ] });
    assert.strictEqual(got.r.length, 2, "both links on one node land in one call");
    assert.deepStrictEqual(got.r[0].actions[0].destinationId, "7:2");
    assert.strictEqual(got.r[0].actions[0].transition.type, "SMART_ANIMATE");
    assert.ok(!("direction" in got.r[0].actions[0].transition), "smart animate takes no direction");
    assert.deepStrictEqual(got.r[1], { trigger: { type: "ON_HOVER" }, actions: [{ type: "BACK" }] });
    await assert.rejects(__h.set_prototype_links({ items: [{ node_id: "7:1" }] }), /destination_id is required for NAVIGATE/);
    await assert.rejects(__h.set_prototype_links({ items: [{ node_id: "7:1", destination_id: "7:2", trigger: "ON_WINK" }] }), /unsupported trigger/);
    await assert.rejects(__h.set_prototype_links({ items: [{ node_id: "7:1", destination_id: "7:2", transition: "FLIP" }] }), /unsupported transition/);

    // combine_as_variants: Figma stacks variants; the handler lays them out and sizes the set
    const v1 = { id: "8:1", type: "COMPONENT", width: 100, height: 40 }, v2 = { id: "8:2", type: "COMPONENT", width: 120, height: 60 };
    nodes["8:1"] = v1; nodes["8:2"] = v2; nodes["8:3"] = { id: "8:3", type: "FRAME" };
    let size;
    figma.combineAsVariants = (list, parent) => ({ id: "8:9", name: "Set", type: "COMPONENT_SET", layoutMode: "NONE", children: list, parent, resize: (w, h) => (size = [w, h]) });
    v1.parent = { id: "8:0", type: "FRAME" };
    const set = await __h.combine_as_variants({ node_ids: ["8:1", "8:2"], name: "Button" });
    assert.deepStrictEqual([v1.y, v2.y, size, set.name], [0, 72, [120, 132], "Button"]);
    await assert.rejects(__h.combine_as_variants({ node_ids: ["8:1", "8:3"] }), /is FRAME, not a COMPONENT/);

    // set_bound_variable: paints are bound through setBoundVariableForPaint, other fields directly
    const card2 = { id: "9:5", type: "FRAME", fills: [{ type: "SOLID", color: { r: 1, g: 1, b: 1 } }], setBoundVariable(f, v) { this.bound = [f, v.id]; } };
    nodes["9:5"] = card2;
    figma.variables.getVariableByIdAsync = async (id) => (id === "VAR1" ? { id, name: "color/bg" } : null);
    figma.variables.setBoundVariableForPaint = (paint, field, v) => Object.assign({}, paint, { boundVariables: { [field]: v.id } });
    await __h.set_bound_variable({ node_id: "9:5", field: "fills", variable_id: "VAR1" });
    assert.deepStrictEqual(card2.fills[0].boundVariables, { color: "VAR1" });
    await __h.set_bound_variable({ node_id: "9:5", field: "width", variable_id: "VAR1" });
    assert.deepStrictEqual(card2.bound, ["width", "VAR1"]);
    await assert.rejects(__h.set_bound_variable({ node_id: "9:5", field: "fills", variable_id: "NOPE" }), /variable not found/);

    // find_nodes: style filters, chosen fields, named scope
    const red = [{ type: "SOLID", color: { r: 1, g: 0, b: 0 } }];
    const pool = [
      { id: "f1", name: "Title", type: "TEXT", characters: "Hello", fontSize: 14, fontName: { family: "Inter", style: "Bold" }, fills: red },
      { id: "f2", name: "Box", type: "RECTANGLE", fills: red },
      { id: "f3", name: "Body", type: "TEXT", characters: "World", fontSize: 16, fontName: { family: "Inter", style: "Regular" }, fills: [] },
    ];
    nodes["9:6"] = { id: "9:6", name: "Screen", type: "FRAME", parent: { type: "PAGE", name: "Home" }, findAll: (fn) => pool.filter(fn) };
    const ids = async (q) => (await __h.find_nodes(Object.assign({ node_id: "9:6" }, q))).nodes.map((n) => n.id);
    assert.deepStrictEqual(await ids({ fill: "FF0000" }), ["f1", "f2"]);
    assert.deepStrictEqual(await ids({ fill: "#ff0000", types: ["TEXT"] }), ["f1"]);
    assert.deepStrictEqual(await ids({ font_size: 16 }), ["f3"]);
    assert.deepStrictEqual(await ids({ font_style: "bold" }), ["f1"]);
    assert.deepStrictEqual(await ids({ text: "WOR" }), ["f3"]);
    const fr = await __h.find_nodes({ node_id: "9:6", name: "title", fields: ["fills", "characters"] });
    assert.deepStrictEqual([fr.scope, fr.nodes[0].fills, fr.nodes[0].characters], ["Screen (page Home)", ["#ff0000"], "Hello"]);

    // add_component_property: creates the property and binds it to the child layer
    const lbl = { id: "9:8", componentPropertyReferences: { visible: "Show#1:1" } };
    const comp = { id: "9:7", type: "COMPONENT", addComponentProperty: (n, t, d) => { comp.added = [n, t, d]; return n + "#9:1"; } };
    nodes["9:7"] = comp; nodes["9:8"] = lbl;
    const prop = await __h.add_component_property({ component_id: "9:7", name: "Label", default_value: "OK", bind_node_id: "9:8" });
    assert.deepStrictEqual([prop.key, lbl.componentPropertyReferences], ["Label#9:1", { visible: "Show#1:1", characters: "Label#9:1" }]);
    await __h.add_component_property({ component_id: "9:7", name: "Icon", type: "boolean" });
    assert.deepStrictEqual(comp.added, ["Icon", "BOOLEAN", false], "a missing BOOLEAN default becomes false");
    await assert.rejects(__h.add_component_property({ component_id: "9:5", name: "X" }), /not a COMPONENT or COMPONENT_SET/);

    // pages: create at an index, rename, remove the open page (its neighbour opens), refuse the last one
    const mk = (id, name) => ({ id, name, type: "PAGE", children: [], loadAsync: async () => {},
      remove() { figma.root.children.splice(figma.root.children.indexOf(this), 1); } });
    const home = mk("0:1", "Home"), draft = mk("0:2", "Draft");
    figma.root.children = [home, draft];
    figma.root.insertChild = (i, pg) => { const a = figma.root.children; a.splice(a.indexOf(pg), 1); a.splice(i, 0, pg); };
    figma.createPage = () => { const pg = mk("0:9", "Page 3"); figma.root.children.push(pg); return pg; };
    figma.setCurrentPageAsync = async (pg) => { figma.currentPage = pg; };
    figma.currentPage = draft;
    assert.deepStrictEqual(await __h.create_page({ name: "MCP Test", index: 0 }), { id: "0:9", name: "MCP Test", index: 0 });
    assert.deepStrictEqual((await __h.rename_page({ page: "mcp", name: "Scratch" })).from, "MCP Test");
    const rm = await __h.remove_page({ page: "Draft" });
    assert.deepStrictEqual([rm.removed.name, rm.currentPage, figma.root.children.map((x) => x.name)], ["Draft", "Home", ["Scratch", "Home"]]);
    await __h.remove_page({ page: "Scratch" });
    await assert.rejects(__h.remove_page({ page: "Home" }), /only page/);

    // read-only: the page tools are writes, list_pages stays a read
    await figma.ui.onmessage({ setReadOnly: true });
    await figma.ui.onmessage({ id: "p1", command: "create_page", params: { name: "X" } });
    await figma.ui.onmessage({ id: "p2", command: "list_pages", params: {} });
    assert.match(posted.find((m) => m.id === "p1").error, /blocked: read-only/);
    assert.ok(posted.find((m) => m.id === "p2").result);

    // Figma's "Unable to establish connection" gets a hint that is not about the network
    const keep = figma.getNodeByIdAsync;
    figma.getNodeByIdAsync = async () => { throw new Error("Unable to establish connection to Figma after 10 seconds. Please check your internet connection."); };
    await figma.ui.onmessage({ id: "p3", command: "get_design_context", params: { node_id: "1:1" } });
    figma.getNodeByIdAsync = keep;
    assert.match(posted.find((m) => m.id === "p3").error, /could not load the data for this request; the network is usually fine/);
    await figma.ui.onmessage({ setReadOnly: false });
  }

  {
    // set_layout_child: FILL needs an auto-layout parent, HUG an auto-layout frame or text
    const row = { id: "L:0", name: "Row", type: "FRAME", layoutMode: "HORIZONTAL" };
    const plain = { id: "L:9", name: "Canvas", type: "FRAME", layoutMode: "NONE" };
    const kid = { id: "L:1", type: "RECTANGLE", parent: row, constraints: { horizontal: "MIN", vertical: "MIN" } };
    const loose = { id: "L:2", type: "RECTANGLE", parent: plain, constraints: { horizontal: "MIN", vertical: "MIN" } };
    const label = { id: "L:3", type: "TEXT", parent: row };
    Object.assign(nodes, { "L:1": kid, "L:2": loose, "L:3": label });
    await __h.set_layout_child({ node_id: "L:1", sizing_horizontal: "FILL", min_width: 120, max_width: 0, positioning: "ABSOLUTE" });
    assert.deepStrictEqual([kid.layoutSizingHorizontal, kid.minWidth, kid.maxWidth, kid.layoutPositioning], ["FILL", 120, null, "ABSOLUTE"]);
    await __h.set_layout_child({ node_id: "L:3", sizing_horizontal: "HUG" });
    await assert.rejects(__h.set_layout_child({ node_id: "L:2", sizing_horizontal: "FILL" }), /cannot FILL: its parent Canvas has no auto layout/);
    await assert.rejects(__h.set_layout_child({ node_id: "L:1", sizing_vertical: "HUG" }), /cannot HUG/);
    await assert.rejects(__h.set_layout_child({ node_id: "L:2", min_width: 10 }), /min\/max sizes apply/);
    await __h.set_layout_child({ node_id: "L:2", constraint_horizontal: "STRETCH" });
    assert.deepStrictEqual(loose.constraints, { horizontal: "STRETCH", vertical: "MIN" }, "the other axis is kept");

    // set_node_properties: false and 0 are values, not "not given"
    const box2 = { id: "L:4", type: "FRAME", visible: true, locked: false, opacity: 1, rotation: 0, clipsContent: true };
    nodes["L:4"] = box2;
    await __h.set_node_properties({ node_id: "L:4", visible: false, opacity: 0, clips_content: false, rotation: 90, locked: true });
    assert.deepStrictEqual([box2.visible, box2.opacity, box2.clipsContent, box2.rotation, box2.locked], [false, 0, false, 90, true]);
    await assert.rejects(__h.set_node_properties({ node_id: "L:4" }), /at least one of/);
    await assert.rejects(__h.set_node_properties({ node_id: "L:4", opacity: 40 }), /opacity is 0\.\.1/);
    await assert.rejects(__h.set_node_properties({ node_id: "L:1", clips_content: true }), /only frames and components clip/);

    // set_auto_layout: wrap and the row gap
    const grid = { id: "L:5", type: "FRAME", layoutMode: "NONE", layoutWrap: "NO_WRAP" };
    nodes["L:5"] = grid;
    await __h.set_auto_layout({ node_id: "L:5", layout_mode: "HORIZONTAL", layout_wrap: "WRAP", counter_axis_spacing: 16 });
    assert.deepStrictEqual([grid.layoutWrap, grid.counterAxisSpacing], ["WRAP", 16]);
    await assert.rejects(__h.set_auto_layout({ node_id: "L:5", layout_mode: "VERTICAL", layout_wrap: "WRAP" }), /needs layout_mode HORIZONTAL/);
    const a1 = { id: "L:6", type: "FRAME", layoutMode: "NONE" }, a2 = { id: "L:7", type: "FRAME", layoutMode: "NONE" };
    nodes["L:6"] = a1; nodes["L:7"] = a2;
    const al = await __h.set_auto_layout({ node_ids: ["L:6", "L:7"], layout_mode: "VERTICAL", padding: 8 });
    assert.deepStrictEqual([al.ids, a1.layoutMode, a2.paddingLeft], [["L:6", "L:7"], "VERTICAL", 8], "one call, many frames");
  }

  {
    // update_style: only the fields of the style's own type; remove_styles
    const styles = {
      P: { id: "P", name: "color/primary", type: "PAINT", paints: [{ type: "SOLID", color: { r: 0, g: 0, b: 0 }, opacity: 0.5 }], remove() { this.gone = true; } },
      T: { id: "T", name: "text/body", type: "TEXT", fontName: { family: "Inter", style: "Regular" }, fontSize: 14 },
    };
    figma.getStyleByIdAsync = async (id) => styles[id] || null;
    const loaded = [];
    figma.loadFontAsync = async (f) => { loaded.push(f.family + " " + f.style); };
    await __h.update_style({ style_id: "P", color: "#ff0000", name: "color/brand", description: "" });
    assert.deepStrictEqual([styles.P.name, styles.P.paints[0].color.r, styles.P.paints[0].opacity, styles.P.description], ["color/brand", 1, 0.5, ""]);
    await __h.update_style({ style_id: "T", font_style: "Bold", font_size: 16 });
    assert.deepStrictEqual([styles.T.fontName, styles.T.fontSize, loaded], [{ family: "Inter", style: "Bold" }, 16, ["Inter Bold"]]);
    await assert.rejects(__h.update_style({ style_id: "T", color: "#fff" }), /color applies to PAINT styles; text\/body is a TEXT style/);
    assert.deepStrictEqual((await __h.remove_styles({ style_ids: ["P"] })).removed[0].name, "color/brand");
    assert.ok(styles.P.gone);
    await assert.rejects(__h.remove_styles({ style_ids: ["Z"] }), /style not found: Z/);

    // create_section: only on a page or section; free space when no position is given
    const pg = { id: "0:5", type: "PAGE", name: "P", selection: [], children: [{ x: 0, y: 20, width: 500, height: 100 }], appendChild(n) { n.parent = this; this.children.push(n); } };
    figma.currentPage = pg;
    figma.createSection = () => ({ id: "SEC", type: "SECTION", name: "Section", width: 100, height: 100, resizeWithoutConstraints(w, h) { this.width = w; this.height = h; } });
    const sec = await __h.create_section({ name: "Login", width: 2000, height: 1200 });
    assert.deepStrictEqual([sec.name, sec.x, sec.y, sec.width], ["Login", 600, 20, 2000]);
    nodes["L:0x"] = { id: "L:0x", type: "FRAME", appendChild() {} };
    await assert.rejects(__h.create_section({ parent_id: "L:0x" }), /goes on a page or inside another section/);

    // text decoration and case; component description
    const tx = { id: "TX", type: "TEXT", characters: "", fontName: { family: "Inter", style: "Regular" } };
    nodes.TX = tx;
    await __h.set_text_properties({ node_id: "TX", text_decoration: "UNDERLINE", text_case: "UPPER" });
    assert.deepStrictEqual([tx.textDecoration, tx.textCase], ["UNDERLINE", "UPPER"]);
    nodes.CMP = { id: "CMP", type: "COMPONENT" };
    await __h.set_node_properties({ node_id: "CMP", description: "Primary action" });
    assert.strictEqual(nodes.CMP.description, "Primary action");
    await assert.rejects(__h.set_node_properties({ node_id: "TX", description: "x" }), /only components and component sets/);
  }

  {
    // touch targets: the outermost control counts, action icons count on their own, padded wrappers are fine
    const B = (x, y, w, h) => ({ x, y, width: w, height: h });
    const mkI = (id, name, w, parent) => ({ id, name, type: "INSTANCE", visible: true, absoluteBoundingBox: B(0, 0, w, w), parent });
    const scr = { id: "T:0", name: "Scr", type: "FRAME", visible: true, absoluteBoundingBox: B(0, 0, 400, 400), children: [] };
    const btn = { id: "T:1", name: "Button", type: "INSTANCE", visible: true, absoluteBoundingBox: B(0, 0, 120, 48), parent: scr, children: [] };
    btn.children = [mkI("T:2", "vuesax/linear/trash", 20, btn)];              // inside a button: the button is the target
    const field = { id: "T:3", name: "Input Area", type: "FRAME", visible: true, absoluteBoundingBox: B(0, 60, 300, 48), parent: scr, children: [] };
    field.children = [mkI("T:4", "vuesax/linear/eye-slash", 20, field), mkI("T:5", "vuesax/linear/tick-circle", 18, field)];
    const pad = { id: "T:6", name: "hit", type: "FRAME", visible: true, absoluteBoundingBox: B(0, 120, 44, 44), parent: scr, children: [] };
    pad.children = [mkI("T:7", "x-close", 16, pad)];                           // 44px wrapper holding only the icon
    const item = { id: "T:8", name: "menu-item", type: "FRAME", visible: true, absoluteBoundingBox: B(0, 180, 200, 40), parent: scr, children: [] };
    item.children = [mkI("T:9", "vuesax/linear/calendar-2", 20, item)];
    scr.children = [btn, field, pad, item];
    nodes["T:0"] = scr;
    const tt = await __h.audit_design({ node_id: "T:0", checks: ["layout"], min_touch: 44 });
    assert.deepStrictEqual(tt.issues.filter((i) => i.issue === "small_touch_target").map((i) => i.id + " " + i.because),
      ["T:4 action icon", "T:8 name"]);

    // measure_text: a copy is measured and always removed; skipped under Read-only
    let copies = 0, removed = 0;
    const mkText = (id, need) => ({ id, name: id, type: "TEXT", visible: true, characters: "Some label", fontSize: 14, textAutoResize: "NONE", textTruncation: "ENDING",
      absoluteBoundingBox: B(0, 0, 100, 20), absoluteRenderBounds: B(0, 0, 100, 20), parent: scr,
      getRangeAllFontNames: () => [{ family: "Inter", style: "Regular" }],
      clone() { copies++; return { height: need, remove() { removed++; } }; } });
    const cut = mkText("M:1", 40), fits = mkText("M:2", 20);
    const bad = mkText("M:3", 40); bad.clone = () => { copies++; return { get height() { throw new Error("boom"); }, remove() { removed++; } }; };
    scr.children = [cut, fits, bad];
    const mt = await __h.audit_design({ node_id: "T:0", checks: ["layout"], measure_text: true });
    assert.deepStrictEqual(mt.issues.map((i) => [i.id, i.issue, i.needsHeight, i.measured]), [["M:1", "text_truncated", 40, true]]);
    assert.deepStrictEqual([copies, removed], [3, 3], "every copy is removed, also when measuring throws");
    assert.match(mt.textNotMeasured, /^1 text layers could not be measured/);
    await figma.ui.onmessage({ setReadOnly: true });
    await figma.ui.onmessage({ id: "m1", command: "audit_design", params: { node_id: "T:0", checks: ["layout"], measure_text: true } });
    const ro = posted.find((m) => m.id === "m1").result;
    assert.deepStrictEqual([copies, ro.issues.length], [3, 0], "no copies under Read-only; the estimate finds nothing here");
    assert.match(ro.textNotMeasured, /Read-only is on/);
    await figma.ui.onmessage({ setReadOnly: false });
  }

  // create_diagram: a login flow with a branch, a loop back and an edge that skips columns
  {
    const N = [["start", "start"], ["login"], ["ok", "decision"], ["err"], ["otp"], ["home"], ["end", "end"]];
    const Ed = [["start", "login"], ["login", "ok", "Sign in"], ["ok", "otp", "Yes"], ["ok", "err", "No"], ["err", "login", "Retry"], ["otp", "home"], ["home", "end"], ["start", "home", "Signed in"], ["otp", "otp", "Resend"]];
    const sized = N.map(([id, kind]) => ({ id, w: kind === "decision" ? 180 : 120, h: kind === "decision" ? 72 : 54, diamond: kind === "decision" }));
    const lay = __layout(sized, Ed.map(([from, to, l]) => ({ from, to, labelW: l ? 50 : 0, labelH: l ? 16 : 0 })));
    assert.deepStrictEqual(lay.edges.map((e) => e.kind), ["direct", "direct", "direct", "direct", "bottom", "direct", "direct", "top", "bottom"]);
    const B = lay.boxes, hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    for (let i = 0; i < B.length; i++) for (let j = i + 1; j < B.length; j++) assert.ok(!hit(B[i], B[j]), "boxes " + N[i][0] + " and " + N[j][0] + " overlap");
    assert.ok(B[0].x < B[1].x && B[1].x < B[2].x && B[2].x < B[4].x, "the flow reads left to right");
    // no line runs through a box: every segment stays outside every box it does not start or end at
    lay.edges.forEach((e, k) => {
      for (let p = 1; p < e.points.length; p++) {
        const [x1, y1] = e.points[p - 1], [x2, y2] = e.points[p];
        assert.ok(x1 === x2 || y1 === y2, "segments are level or upright");
        const seg = { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
        B.forEach((b, i) => {
          if (N[i][0] === Ed[k][0] || N[i][0] === Ed[k][1]) return;
          assert.ok(!hit({ x: seg.x - 1, y: seg.y - 1, w: seg.w + 2, h: seg.h + 2 }, b), "edge " + Ed[k].join(">") + " crosses box " + N[i][0]);
        });
      }
      // it starts on its source's right side and ends on its target's left side
      const s = B[N.findIndex((n) => n[0] === Ed[k][0])], t = B[N.findIndex((n) => n[0] === Ed[k][1])], last = e.points[e.points.length - 1];
      assert.ok(e.points[0][0] <= s.x + s.w + 1 && e.points[0][0] >= s.x + s.w / 2, "edge " + Ed[k].join(">") + " leaves on the right");
      assert.ok(last[0] >= t.x - 1 && last[0] <= t.x + t.w / 2, "edge " + Ed[k].join(">") + " enters on the left");
    });
    assert.ok(Math.min(...B.map((b) => b.x), ...lay.edges.flatMap((e) => e.points.map((p) => p[0]))) === 0, "the drawing starts at x 0");

    // a bad diagram is refused before anything is drawn
    let created = 0;
    figma.createFrame = () => (created++, {});
    await assert.rejects(__h.create_diagram({ nodes: [] }), /nodes is required/);
    await assert.rejects(__h.create_diagram({ type: "pie", nodes: [{ id: "a", label: "A" }] }), /type "pie" is not known; use userflow, activity, bpmn/);
    await assert.rejects(__h.create_diagram({ nodes: [{ id: "a", label: "A" }, { id: "a", label: "B" }] }), /used twice/);
    await assert.rejects(__h.create_diagram({ nodes: [{ id: "a", label: "A", kind: "box" }] }), /kind "box"; in a userflow diagram use step, start, end, decision/);
    await assert.rejects(__h.create_diagram({ nodes: [{ id: "a", label: "A" }], edges: [{ from: "a", to: "b" }] }), /"b", which is not a node id/);
    assert.strictEqual(created, 0);

    // drawing: every layer lands inside one frame, lines under boxes, and the frame remembers the flow
    let seq = 0;
    const made = {};
    const layer = (type, extra) => (made["D:" + (seq + 1)] = Object.assign({ id: "D:" + ++seq, type, name: type, x: 0, y: 0, width: 100, height: 100, children: [], data: {},
      remove() { this.parent.children.splice(this.parent.children.indexOf(this), 1); delete made[this.id]; },
      getPluginData(k) { return this.data[k] || ""; },
      appendChild(c) { c.parent = this; this.children.push(c); if (this.layoutMode && c.type === "TEXT") { this.width = Math.max(this.minWidth || 0, c.width + 40); this.height = Math.max(this.minHeight || 0, c.height + 24); } },
      insertChild(i, c) { c.parent = this; this.children.splice(i, 0, c); },
      resize(w, h) { this.width = w; this.height = h; },
      setPluginData(k, v) { this.data[k] = v; },
      async setVectorNetworkAsync(n) { this.network = n; } }, extra));
    figma.getNodeByIdAsync = async (id) => made[id] || null;
    figma.createFrame = () => layer("FRAME");
    figma.createPolygon = () => layer("POLYGON");
    figma.createEllipse = () => layer("ELLIPSE");
    figma.createVector = () => layer("VECTOR");
    figma.createText = () => layer("TEXT", { height: 20, set characters(v) { this.chars = v; this.width = v.length * 8; }, get characters() { return this.chars; } });
    figma.loadFontAsync = async () => {};
    const page = layer("PAGE", { selection: [] });
    page.appendChild(Object.assign(layer("FRAME"), { x: 0, y: 50, width: 400, height: 300 }));
    figma.currentPage = page;
    let shown;
    figma.viewport = { scrollAndZoomIntoView: (n) => (shown = n) };
    const out = await __h.create_diagram({ title: "Login", direction: "right", nodes: N.map(([id, kind]) => ({ id, label: "Step " + id, kind })), edges: Ed.map(([from, to, label]) => ({ from, to, label })) });
    const frame = page.children[1];
    assert.strictEqual(out.id, frame.id);
    assert.deepStrictEqual([frame.x, frame.y], [500, 50], "placed beside what is already on the page");
    assert.strictEqual(shown[0], frame);
    assert.deepStrictEqual(Object.keys(out.nodes), N.map((n) => n[0]));
    const kinds = frame.children.map((c) => c.type);
    assert.strictEqual(kinds.lastIndexOf("VECTOR"), Ed.length - 1, "all lines sit under the boxes and labels");
    for (const c of frame.children) assert.ok(c.x >= 0 && c.y >= 0 && c.x + c.width <= frame.width + 1 && c.y <= frame.height, c.name + " is inside the frame");
    const line = frame.children.find((c) => c.name === "ok → err").network;
    assert.deepStrictEqual(line.vertices.map((v) => v.strokeCap).filter((c) => c !== "NONE"), ["ARROW_EQUILATERAL"], "one arrowhead");
    assert.strictEqual(line.vertices[line.vertices.length - 1].strokeCap, "ARROW_EQUILATERAL", "and it is at the target");
    // of a decision's two branches, the first listed goes straight on and the other turns off at a tip: down from it first
    assert.strictEqual(line.vertices[0].x, line.vertices[1].x);
    const ahead = frame.children.find((c) => c.name === "ok → otp").network.vertices;
    assert.ok(ahead.every((v) => v.y === ahead[0].y), "the first branch runs straight on, its box level with the decision");
    // the way back is dashed, the way forward is not
    assert.deepStrictEqual(frame.children.find((c) => c.name === "err → login").dashPattern, [6, 4]);
    assert.strictEqual(frame.children.find((c) => c.name === "login → ok").dashPattern, undefined);
    assert.strictEqual(out.warnings, undefined, "a complete flow has no warnings");

    // holes in the flow come back as warnings, and the diagram is still drawn
    const holes = await __h.create_diagram({ nodes: [{ id: "a", label: "Cart" }, { id: "q", label: "Paid?", kind: "decision" }, { id: "b", label: "Receipt", tone: "main" }, { id: "x", label: "Orphan" }],
      edges: [{ from: "a", to: "q" }, { from: "q", to: "b", label: "Yes" }] });
    assert.deepStrictEqual(holes.warnings, [
      'Decision "Paid?" has 1 way out; a question needs at least two answers',
      '"Receipt" leads nowhere: where does the user go next, or is it an end?',
      '"Orphan" leads nowhere: where does the user go next, or is it an end?',
      '"Orphan" cannot be reached: no arrow points at it',
      "No start: mark where the user enters the flow",
      "No end: mark where the flow is finished",
    ]);
    await assert.rejects(__h.create_diagram({ nodes: [{ id: "a", label: "A", tone: "happy" }] }), /tone "happy"; use main, error, warning/);

    // get_diagram: the stored flow, with wording the user retyped on the canvas
    frame.children.find((c) => c.name === "Step err").children.find((c) => c.type === "TEXT").characters = "Wrong password";
    const got = await __h.get_diagram({ node_id: frame.id });
    assert.strictEqual(got.title, "Login");
    assert.deepStrictEqual(got.nodes[3], { id: "err", label: "Wrong password", kind: "step" });
    assert.deepStrictEqual(got.edges[4], { from: "err", to: "login", label: "Retry" });
    await assert.rejects(__h.get_diagram({ node_id: page.children[0].id }), /is not a diagram drawn by create_diagram/);

    // update_diagram: same frame, same place; only what changes is passed
    frame.x = 900;
    const before = frame.id;
    const up = await __h.update_diagram({ node_id: frame.id, nodes: [{ id: "lock", label: "Locked", tone: "error" }, { id: "otp", tone: "main" }],
      edges: [{ from: "otp", to: "lock", label: "3 wrong" }, { from: "lock", to: "end" }, { from: "otp", to: "home", label: "Right" }], remove_edges: [{ from: "otp", to: "otp" }] });
    assert.deepStrictEqual([up.id, frame.x, page.children.length], [before, 900, 3], "redrawn in the frame it was in");
    const now = await __h.get_diagram({ node_id: frame.id });
    assert.strictEqual(now.nodes.length, N.length + 1);
    assert.deepStrictEqual(now.nodes.find((n) => n.id === "otp"), { id: "otp", label: "Step otp", kind: "step", tone: "main" });
    assert.strictEqual(now.nodes.find((n) => n.id === "err").label, "Wrong password", "the user's wording survives the redraw");
    assert.ok(!now.edges.some((e) => e.from === "otp" && e.to === "otp"));
    assert.deepStrictEqual(now.edges.find((e) => e.from === "otp" && e.to === "home"), { from: "otp", to: "home", label: "Right" });
    assert.strictEqual(frame.children.filter((c) => c.type === "VECTOR").length, now.edges.length, "no layer of the old drawing is left behind");
    // removing a step takes its arrows with it; a bad change leaves the drawing alone
    const count = frame.children.length;
    await assert.rejects(__h.update_diagram({ node_id: frame.id, remove_nodes: ["nope"] }), /"nope", which is not in this diagram/);
    await assert.rejects(__h.update_diagram({ node_id: frame.id, edges: [{ from: "otp", to: "ghost" }] }), /"ghost", which is not a node id/);
    assert.strictEqual(frame.children.length, count);
    const cut = await __h.update_diagram({ node_id: frame.id, remove_nodes: ["lock"], nodes: [{ id: "otp", tone: "none" }], title: "Login v2" });
    const after = await __h.get_diagram({ node_id: frame.id });
    assert.ok(!after.edges.some((e) => e.from === "lock" || e.to === "lock"));
    assert.deepStrictEqual([after.title, frame.name, after.nodes.find((n) => n.id === "otp").tone], ["Login v2", "Login v2", undefined]);
    assert.strictEqual(cut.warnings, undefined);

    // style: drawn with the colours the server hands over, and kept through an update until another is passed
    const dark = { id: "dark", bg: "#17181C", line: "#9BA1AE", back: "#5E6370", label: "#C5C9D3", title: "#F2F3F5", pillStroke: "#33363F", lineWeight: 2, font: "Inter",
      tones: { main: { fill: "#16263D", stroke: "#4C8DF6", text: "#EAF1FF" }, error: { fill: "#3A1A1A", stroke: "#F26D6D" }, warning: { fill: "#3A2E12", stroke: "#E5B341" } },
      kinds: { start: { fill: "#F2F3F5", text: "#17181C", radius: 999 }, end: { fill: "#17181C", text: "#F2F3F5", stroke: "#F2F3F5", weight: 2, radius: 999 },
        step: { fill: "#22242A", text: "#F2F3F5", stroke: "#4A4E59", weight: 1, radius: 10 }, decision: { fill: "#2B2620", text: "#F7E7C6", stroke: "#C9A24B", weight: 1, radius: 4 } } };
    const hexOf = (n) => "#" + ["r", "g", "b"].map((k) => Math.round(n.fills[0].color[k] * 255).toString(16).padStart(2, "0")).join("").toUpperCase();
    const styled = await __h.create_diagram({ style_def: dark, nodes: [{ id: "a", label: "A", kind: "start" }, { id: "b", label: "B", tone: "main" }, { id: "c", label: "C", kind: "end" }], edges: [{ from: "a", to: "b" }, { from: "b", to: "c" }] });
    const sf = made[styled.id];
    assert.deepStrictEqual([hexOf(sf), hexOf(sf.children.find((c) => c.name === "B")), sf.children.find((c) => c.type === "VECTOR").strokeWeight], ["#17181C", "#16263D", 2]);
    await __h.update_diagram({ node_id: styled.id, nodes: [{ id: "b", label: "B2" }] });
    assert.strictEqual(hexOf(sf), "#17181C", "an update keeps the diagram's look");
    assert.strictEqual((await __h.get_diagram({ node_id: styled.id })).nodes[1].label, "B2");
    await __h.update_diagram({ node_id: styled.id, style_def: Object.assign({}, dark, { id: "x", bg: "#FFFFFF" }) });
    assert.strictEqual(hexOf(sf), "#FFFFFF");

    // style tab: the plugin's presets are the server's, so a named style and a picked one look the same
    assert.deepStrictEqual(__presets, JSON.parse(require("fs").readFileSync(require("path").join(__dirname, "../internal/tools/styles.json"), "utf8")));
    // a choice from the window is cut down to what the tab offers
    assert.deepStrictEqual(__clean({ preset: "neon", custom: { size: "xl", line: "bold", font: " Roboto ", colors: { error: "red", main: "#00aa00" }, x: 1 } }),
      { custom: { line: "bold", font: "Roboto", colors: { main: "#00AA00" } } });
    const look = __style({ preset: "dark", custom: { size: "l", spacing: "tight", corner: "square", line: "bold", colors: { error: "#FF0000", normal: "#000000" } } });
    assert.deepStrictEqual([look.id, look.bg, look.scale, look.gap, look.kinds.step.radius, look.lineWeight, look.tones.error.stroke, look.kinds.step.text, look.custom],
      ["dark", "#0D1117", 1.15, 0.75, 2, 2.5, "#FF0000", "#FFFFFF", true]);
    assert.strictEqual(__presets[3].def.kinds.step.radius, 8, "resolving a choice leaves the preset alone");
    // spacing reaches the layout: tighter gaps, narrower drawing
    const two = [{ id: "a", w: 100, h: 40 }, { id: "b", w: 100, h: 40 }], link = [{ from: "a", to: "b", labelW: 0, labelH: 0 }];
    assert.ok(__layout(two, link, 0.75).width < __layout(two, link).width && __layout(two, link).width < __layout(two, link, 1.35).width);

    // the window picks a look: saved on this computer, used for new diagrams, and applied to a selected one on request
    const flow = { nodes: [{ id: "a", label: "A", kind: "start" }, { id: "b", label: "B" }], edges: [{ from: "a", to: "b" }] };
    const lastStyle = () => posted.filter((m) => m.diagramStyle).pop().diagramStyle;
    await figma.ui.onmessage({ diagramStyle: { get: true } });
    assert.deepStrictEqual([lastStyle().presets.length, lastStyle().def.id, lastStyle().choice], [5, "clean", {}]);
    figma.listAvailableFontsAsync = async () => ["Regular", "Medium", "SemiBold"].map((style) => ({ fontName: { family: "Noto Sans JP", style } }))
      .concat(["Regular", "Medium", "Semi Bold"].map((style) => ({ fontName: { family: "Inter", style } })));
    await figma.ui.onmessage({ diagramStyle: { set: { preset: "dark", custom: { font: "Comic Nope" } } } });
    assert.deepStrictEqual([lastStyle().error, store.diagramStyle], ["font", undefined], "a font Figma does not have is refused and nothing is saved");
    await figma.ui.onmessage({ diagramStyle: { set: { preset: "dark", custom: { size: "l" } } } });
    assert.deepStrictEqual(store.diagramStyle, { preset: "dark", custom: { size: "l" } });
    const picked = made[(await __h.create_diagram(flow)).id];
    assert.deepStrictEqual([hexOf(picked), picked.children.find((c) => c.name === "B").children[0].fontSize], ["#0D1117", 16], "a new diagram takes the picked look");
    const named = made[(await __h.create_diagram(Object.assign({ style_def: __presets[1].def, style_fallback: __presets[2].def }, flow))).id];
    assert.strictEqual(hexOf(named), "#FFFFFF", "a style the caller names wins over the picked one");
    // apply: needs one diagram selected; works while Read-only is on, since it is the user's click
    const n0 = notes.length;
    await figma.ui.onmessage({ setReadOnly: true });
    figma.currentPage.selection = [];
    await figma.ui.onmessage({ diagramStyle: { apply: true } });
    assert.match(notes[n0], /Select one diagram/);
    figma.currentPage.selection = [named];
    await figma.ui.onmessage({ setLang: "vi" });
    await figma.ui.onmessage({ diagramStyle: { apply: true } });
    assert.deepStrictEqual([hexOf(named), notes[n0 + 1], store.lang], ["#0D1117", "Đã vẽ lại sơ đồ theo kiểu này.", "vi"]);
    await figma.ui.onmessage({ setLang: "en" });
    await figma.ui.onmessage({ setReadOnly: false });
    // selecting a diagram shows its type; deselecting goes back to the type the user picked
    await figma.ui.onmessage({ diagramStyle: { type: "usecase" } });
    onEvents.selectionchange();
    assert.strictEqual(lastStyle().type, "userflow");
    figma.currentPage.selection = [];
    onEvents.selectionchange();
    assert.strictEqual(lastStyle().type, "usecase", "deselecting restores the picked type");
    await figma.ui.onmessage({ diagramStyle: { type: "activity" } });
    const pickedOut = await __h.create_diagram(flow);
    assert.strictEqual(JSON.parse(made[pickedOut.id].getPluginData("diagram")).type, "activity", "a request naming no type draws the picked one");
    assert.strictEqual(posted.filter((m) => m.register).pop().register.diagram_type, "activity", "the picked type is reported for list_files");
    const namedType = await __h.create_diagram(Object.assign({}, flow, { type: "userflow" }));
    assert.strictEqual(JSON.parse(made[namedType.id].getPluginData("diagram")).type, "userflow", "a type the request names wins over the picked one");
    assert.deepStrictEqual([pickedOut.x, pickedOut.y], [made[pickedOut.id].x, made[pickedOut.id].y], "the result says where the frame was placed");
    await figma.ui.onmessage({ diagramStyle: { type: "userflow" } });
    // nothing picked: the look saved by the desktop app is used
    await figma.ui.onmessage({ diagramStyle: { set: {} } });
    assert.strictEqual(hexOf(made[(await __h.create_diagram(Object.assign({ style_fallback: __presets[3].def }, flow))).id]), "#0D1117");
    // Japanese labels get a Japanese font, in the weights that family has; a font the user fixed is kept
    const fontsOf = (f) => f.children.filter((c) => c.type === "FRAME").map((c) => c.children[c.children.length - 1].fontName);
    const jp = made[(await __h.create_diagram({ title: "ログイン", nodes: [{ id: "a", label: "ログイン" }] })).id];
    assert.deepStrictEqual([fontsOf(jp)[0], jp.children.find((c) => c.type === "TEXT").fontName], [{ family: "Noto Sans JP", style: "Medium" }, { family: "Noto Sans JP", style: "SemiBold" }]);
    await figma.ui.onmessage({ diagramStyle: { set: { custom: { font: "Inter" } } } });
    assert.deepStrictEqual(fontsOf(made[(await __h.create_diagram({ nodes: [{ id: "a", label: "ログイン" }] })).id])[0], { family: "Inter", style: "Medium" });
    await figma.ui.onmessage({ diagramStyle: { set: {} } });

    // mermaid: boxes, questions, ends, labelled arrows in both spellings, chains; the unreadable is reported
    const mm = __mermaid(`flowchart TD
      %% login
      A([Open app]) --> B[Sign in]
      B -->|Submit| C{Valid?}
      C -- Yes --> D["Home"]:::main
      C -.->|No| E[Error<br/>message] --> B
      D --> F([Done]); B --> G
      classDef main fill:#fff
      class E error
      E ~~~ what`);
    assert.deepStrictEqual(mm.nodes, [
      { id: "A", label: "Open app", kind: "start" }, { id: "B", label: "Sign in", kind: "step" }, { id: "C", label: "Valid?", kind: "decision" },
      { id: "D", label: "Home", kind: "step", tone: "main" }, { id: "E", label: "Error message", kind: "step", tone: "error" },
      { id: "F", label: "Done", kind: "end" }, { id: "G", label: "G", kind: "step" }]);
    assert.deepStrictEqual(mm.edges, [{ from: "A", to: "B" }, { from: "B", to: "C", label: "Submit" }, { from: "C", to: "D", label: "Yes" },
      { from: "C", to: "E", label: "No" }, { from: "E", to: "B" }, { from: "D", to: "F" }, { from: "B", to: "G" }]);
    assert.deepStrictEqual(mm.notes, ["Mermaid line 10 was not understood and is not in the drawing: E ~~~ what"]);
    const drawn = await __h.create_diagram({ title: "From Mermaid", mermaid: "graph LR\n  a([Start]) --> b{Ok?}\n  b -->|yes| c([End])\n  b -->|no| a" });
    assert.deepStrictEqual(Object.keys(drawn.nodes), ["a", "b", "c"]);
    assert.strictEqual(drawn.warnings, undefined);
    await assert.rejects(__h.create_diagram({ mermaid: "graph LR\n a-->b", nodes: [{ id: "a", label: "A" }] }), /either mermaid or nodes and edges/);
    const saved = JSON.parse(frame.data.diagram);
    assert.deepStrictEqual(saved.edges[4], { from: "err", to: "login", label: "Retry", node: frame.children.find((c) => c.name === "err → login").id, labelNode: frame.children.find((c) => c.name === "Retry").id });
    assert.strictEqual(saved.nodes[2].kind, "decision");
  }

  // The dragged window size is saved within limits.
  await figma.ui.onmessage({ winSize: { w: 5000, h: 10 } });
  assert.deepStrictEqual(store.winSize, { w: 1200, h: 60 });

  // Every other diagram type: laid out in numbers, then painted.
  const SAMPLES = Object.assign({}, __samples);
  delete SAMPLES.userflow;
  {
    const m = __guess;
    assert.deepStrictEqual(Object.keys(SAMPLES).concat("userflow").sort(), Object.keys(__types).sort()); // a sample for every type
    for (const type in SAMPLES) {
      const spec = __spec(Object.assign({ type }, SAMPLES[type])), scene = __types[type].scene(spec);
      const sc = scene(spec, __presets[0].def, m);
      assert.ok(sc.w > 0 && sc.h > 0 && sc.items.length >= spec.nodes.length, type);
      for (const it of sc.items) {
        const nums = it.pts ? it.pts.flat() : [it.x, it.y, it.w, it.h];
        assert.ok(nums.every((v) => Number.isFinite(v) && v >= -0.5), type + ": " + JSON.stringify(it)); // nothing off the frame
        if (!it.pts) assert.ok(it.x + it.w <= sc.w + 1 && it.y + it.h <= sc.h + 1, type + ": " + JSON.stringify(it));
      }
      for (const n of spec.nodes) assert.ok(sc.items.some((it) => it.g === "n:" + n.id), type + ": node " + n.id + " is drawn");
      assert.deepStrictEqual(sc.warnings, [], type);
    }
    // top to bottom: each arrow of the main path goes down, boxes keep their own sizes and do not overlap
    {
      const nodes = [["a", 120, 44], ["q", 160, 70, true], ["b", 200, 44], ["c", 96, 44], ["z", 96, 44]].map(([id, w, h, diamond]) => ({ id, w, h, diamond }));
      const edges = [["a", "q"], ["q", "b", 30], ["q", "c", 30], ["b", "z"], ["c", "z"], ["c", "a", 40]].map(([from, to, lw]) => ({ from, to, labelW: lw || 0, labelH: lw ? 18 : 0 }));
      const down = __layout(nodes, edges, 1, true), right = __layout(nodes, edges, 1);
      const B = down.boxes, y = (id) => B[nodes.findIndex((n) => n.id === id)].y;
      assert.ok(y("a") < y("q") && y("q") < y("b") && y("b") < y("z") && y("b") === y("c"));
      assert.deepStrictEqual(B.map((b) => [b.w, b.h]), nodes.map((n) => [n.w, n.h]));
      for (let i = 0; i < B.length; i++) for (let j = i + 1; j < B.length; j++) assert.ok(B[i].x + B[i].w <= B[j].x || B[j].x + B[j].w <= B[i].x || B[i].y + B[i].h <= B[j].y || B[j].y + B[j].h <= B[i].y, "boxes " + i + " and " + j + " overlap");
      const first = down.edges[0].points;
      assert.ok(first[first.length - 1][1] > first[0][1] && down.edges[5].kind === "bottom"); // forward goes down; the way back is still told apart
      assert.ok(down.height > down.width && right.width > right.height);
    }
    // a flow runs down unless asked otherwise; Mermaid's own direction is kept; an old drawing stays as it was
    assert.deepStrictEqual([__spec({ nodes: [{ id: "a", label: "A" }] }).direction, __spec({ mermaid: "flowchart LR\n a[A] --> b[B]" }).direction, __spec({ mermaid: "graph TD\n a[A] --> b[B]" }).direction], ["", "right", "down"]);
    assert.throws(() => __spec({ direction: "up", nodes: [{ id: "a", label: "A" }] }), /use down or right/);
    // an activity without lanes is a plain flow; with them it gets the lane layout
    assert.strictEqual(__types.activity.scene({ nodes: [{ id: "a", label: "A" }] }), null);
    // what each type refuses
    assert.throws(() => __spec({ type: "sitemap", nodes: [{ id: "a", label: "A" }, { id: "b", label: "B" }], edges: [] }), /exactly one root/);
    assert.throws(() => __spec({ type: "mindmap", nodes: [{ id: "a", label: "A" }, { id: "b", label: "B" }, { id: "c", label: "C" }], edges: [{ from: "a", to: "c" }, { from: "b", to: "c" }] }), /two parents/);
    assert.throws(() => __spec({ type: "erd", nodes: [{ id: "a", label: "A", kind: "step" }], edges: [] }), /erd diagram has no kinds, leave it out/);
    assert.throws(() => __spec({ type: "state", mermaid: "a-->b" }), /starts with flowchart, not a state/);
    assert.ok(__spec({ type: "state", nodes: [{ id: "s", kind: "start" }], edges: [] })); // a start dot needs no label

    // painted for real: one frame, a group per node, the model kept on the frame for get and update
    let seq = 0;
    const made = {};
    const layer = (type, extra) => (made["S:" + (seq + 1)] = Object.assign({ id: "S:" + ++seq, type, name: type, x: 0, y: 0, width: 100, height: 20, children: [], data: {},
      remove() { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1); delete made[this.id]; },
      getPluginData(k) { return this.data[k] || ""; }, setPluginData(k, v) { this.data[k] = v; },
      appendChild(c) { c.parent = this; this.children.push(c); }, insertChild(i, c) { c.parent = this; this.children.splice(i, 0, c); }, resize(w, h) { this.width = w; this.height = h; },
      async setVectorNetworkAsync(n) { this.network = n; } }, extra));
    figma.getNodeByIdAsync = async (id) => made[id] || null;
    for (const t of ["Frame", "Polygon", "Vector", "Ellipse", "Rectangle"]) figma["create" + t] = () => layer(t.toUpperCase());
    figma.createText = () => layer("TEXT");
    figma.group = (parts, parent, index) => { const g = layer("GROUP"); parts.forEach((c) => { c.remove(); made[c.id] = c; g.appendChild(c); }); if (index === undefined) parent.appendChild(g); else parent.insertChild(index, g); return g; };
    figma.loadFontAsync = async () => {};
    figma.currentPage = layer("PAGE", { selection: [] });
    figma.viewport = { scrollAndZoomIntoView() {} };
    for (const type in SAMPLES) {
      const out = await __h.create_diagram(Object.assign({ type }, SAMPLES[type]));
      const frame = made[out.id], nodes = SAMPLES[type].nodes;
      assert.strictEqual(out.diagram || "activity-flow", type === "activity" ? "activity" : type);
      assert.deepStrictEqual(Object.keys(out.nodes).sort(), nodes.map((n) => n.id).sort(), type);
      for (const id in out.nodes) assert.strictEqual(made[out.nodes[id]].parent, frame, type + ": " + id + " is one layer in the frame");
      assert.ok(frame.width > 80 && frame.height > 80 && !frame.children.some((c) => c.type === "TEXT" && !c.characters), type);
      const got = await __h.get_diagram({ node_id: out.id });
      assert.deepStrictEqual([got.type, got.nodes.length, got.edges.length], [type, nodes.length, SAMPLES[type].edges.length]);
    }
    // update keeps the type and the rest of the model; a sequence takes a new message list whole
    const seqOut = await __h.create_diagram(Object.assign({ type: "sequence" }, SAMPLES.sequence));
    await __h.update_diagram({ node_id: seqOut.id, nodes: [{ id: "web", label: "Browser" }], edges: [{ from: "u", to: "web", label: "Open" }, { from: "u", to: "web", label: "Open again" }] });
    const after = await __h.get_diagram({ node_id: seqOut.id });
    assert.deepStrictEqual([after.type, after.nodes[1], after.edges.map((e) => e.label)], ["sequence", { id: "web", label: "Browser" }, ["Open", "Open again"]]);
    // a drawing becomes another type of its family; kinds are translated, and other families are refused
    const flowOut = await __h.create_diagram(Object.assign({ type: "bpmn" }, SAMPLES.bpmn));
    await __h.update_diagram({ node_id: flowOut.id, type: "state" });
    const asState = await __h.get_diagram({ node_id: flowOut.id });
    assert.deepStrictEqual([asState.type, asState.nodes.map((n) => n.kind || "-").join(" "), asState.nodes[5].label], ["state", "start step - step step - step end", "?"]);
    await __h.update_diagram({ node_id: flowOut.id, type: "userflow" });
    assert.strictEqual((await __h.get_diagram({ node_id: flowOut.id })).type, "userflow");
    await assert.rejects(__h.update_diagram({ node_id: flowOut.id, type: "erd" }), /a userflow diagram cannot be redrawn as erd.*It can become activity, bpmn, state/);
    // a look picked in the tab while a diagram is selected is drawn on it at once; nothing selected, nothing redrawn
    const liveOut = await __h.create_diagram(Object.assign({ type: "mindmap" }, SAMPLES.mindmap));
    const lookOf = () => (JSON.parse(made[liveOut.id].data.diagram).style || {}).id;
    await figma.ui.onmessage({ diagramStyle: { set: { preset: "pastel" } } });
    const idle = lookOf();
    figma.currentPage.selection = [made[liveOut.id]];
    await figma.ui.onmessage({ diagramStyle: { set: { preset: "dark" } } });
    assert.deepStrictEqual([idle === "pastel", lookOf(), posted[posted.length - 1].diagramStyle.live], [false, "dark", true]);
    figma.currentPage.selection = [];
    await figma.ui.onmessage({ diagramStyle: { set: {} } });
    const erdOut = await __h.create_diagram(Object.assign({ type: "erd" }, SAMPLES.erd));
    await __h.update_diagram({ node_id: erdOut.id, remove_nodes: ["product"], nodes: [{ id: "user", fields: [{ name: "id", type: "uuid", key: "pk" }] }] });
    const erd = await __h.get_diagram({ node_id: erdOut.id });
    assert.deepStrictEqual([erd.type, erd.nodes.map((n) => n.id), erd.nodes[0].label, erd.nodes[0].fields.length, erd.edges.length], ["erd", ["user", "order", "item"], "users", 1, 2]);

    // ERD cardinality: each end of "a : b" becomes crow's feet; other words stay written
    assert.deepStrictEqual(__ends("1 : N"), { from: "one", to: "many", rest: "" });
    assert.deepStrictEqual(__ends("0..1 : 1..N (≤2)"), { from: "zeroOne", to: "oneMany", rest: "(≤2)" });
    assert.deepStrictEqual([__ends("0..* : 1").from, __ends("has"), __ends("")], ["zeroMany", null, null]);
    // a relation joins the key of one table to the column of the other that names it
    assert.deepStrictEqual(__join({ label: "users", fields: [{ name: "id", key: "pk" }] }, { fields: [{ name: "id", key: "pk" }, { name: "user_id", key: "fk" }] }), { a: 0, b: 1 });
    assert.deepStrictEqual(__join({ label: "categories", fields: [] }, { fields: [{ name: "parent_category_id", key: "fk" }] }), { a: -1, b: 0 });
    // holes in the model come back as warnings, per type
    const S0 = __samples;
    assert.deepStrictEqual(["erd", "bpmn", "state", "usecase", "activity"].map((t) => __model(t, S0[t].nodes, S0[t].edges).length), [0, 0, 0, 0, 0], "the samples are sound");
    const nokey = S0.erd.nodes.map((n) => Object.assign({}, n, { fields: n.fields.filter((f) => f.key !== "pk") }));
    assert.match(__model("erd", nokey, [{ from: "user", to: "order", label: "has" }]).join("\n"), /"users" has no primary key[\s\S]*no cardinality/);
    const par = S0.bpmn.nodes.map((n) => (n.id === "join" ? Object.assign({}, n, { kind: "parallel" }) : n));
    assert.match(__model("bpmn", par, S0.bpmn.edges).join("\n"), /Parallel gateway "join" waits for branches of exclusive gateway "More than 3 days\?"/);
    assert.match(__model("state", [{ id: "s", kind: "start" }, { id: "a", label: "A" }], [{ from: "s", to: "a" }]).join("\n"), /Nothing leaves state "A"/);
    assert.match(__model("usecase", [{ id: "u", label: "Lone" }], []).join("\n"), /"Lone" has no actor/);
    // a table nothing leads into stands in the column next to the one it joins, not in the first
    const tbl = ["a", "b", "c", "p"].map((id) => ({ id, w: 100, h: 60 })), rel = [["a", "b"], ["b", "c"], ["p", "c"]].map(([from, to]) => ({ from, to }));
    const pulled = __layout(tbl, rel, 1, false, true);
    assert.deepStrictEqual([pulled.boxes[3].x, pulled.edges.map((e) => e.kind)], [pulled.boxes[1].x, ["direct", "direct", "direct"]]);
    // a route leaves and enters through the facing sides; boxes level with each other get one straight line
    assert.deepStrictEqual(__route([0, 0, 100, 50], [300, 10, 100, 50]), [[100, 30], [300, 30]]);
    assert.deepStrictEqual(__route([0, 0, 100, 50], [300, 200, 100, 50]), [[100, 25], [200, 25], [200, 225], [300, 225]]);
    assert.deepStrictEqual(__route([0, 300, 100, 50], [0, 0, 100, 50]), [[50, 300], [50, 50]]);
    const crowOut = await __h.create_diagram(Object.assign({ type: "erd" }, SAMPLES.erd));
    const crow = made[crowOut.id], kept = () => JSON.parse(crow.data.diagram).layers;
    assert.ok(crow.children.some((c) => c.name === "Cardinality") && !crow.children.some((c) => c.characters === "1 : N"), "1 : N is drawn as crow's feet, not written");
    // dragging a table redraws only the lines that meet it, and records where it now is
    assert.strictEqual(await __reroute(crow), false, "nothing moved, nothing redrawn");
    const before = kept(), userLayer = made[crowOut.nodes.user];
    userLayer.x += 400;
    assert.strictEqual(await __reroute(crow), true);
    const after2 = kept();
    assert.ok(before.edges[0].ids.every((id) => !made[id]) && after2.edges[0].ids.every((id) => made[id] && made[id].parent === crow), "the users → orders line is new");
    assert.deepStrictEqual([after2.edges[1].ids, after2.boxes.user[0]], [before.edges[1].ids, before.boxes.user[0] + 400], "orders → order_items is untouched");
    assert.strictEqual(await __reroute(crow), false);

    // a diagram redrawn bigger pushes the one beside it along, keeping the gap; one above or far below stays put
    const grow1 = await __h.create_diagram({ type: "erd", nodes: [{ id: "a", label: "a", fields: [{ name: "id", key: "pk" }] }], edges: [] });
    const grow2 = await __h.create_diagram({ type: "erd", nodes: [{ id: "b", label: "b", fields: [{ name: "id", key: "pk" }] }], edges: [] });
    const G1 = made[grow1.id], G2 = made[grow2.id], gap0 = G2.x - (G1.x + G1.width), far = Object.assign(figma.createFrame(), { x: G1.x, y: G1.y - 5000, width: 100, height: 100 });
    figma.currentPage.appendChild(far);
    const w0 = G1.width, x0 = G2.x;
    await __h.update_diagram({ node_id: grow1.id, nodes: [{ id: "c", label: "a much longer table name", fields: [{ name: "id", key: "pk" }] }], edges: [{ from: "a", to: "c", label: "1 : N" }] });
    assert.ok(G1.width > w0 && G2.x > x0 && G2.x - (G1.x + G1.width) === gap0 && far.y === G1.y - 5000, "the neighbour moved by as much as the diagram grew");

    // wording retyped on the canvas is kept: a table's name in its group, a column, the title, a line's label
    const texts = (n, out = []) => { if (n.type === "TEXT") out.push(n); (n.children || []).forEach((c) => texts(c, out)); return out; };
    const retype = (from, to) => { const t = texts(crow).find((x) => x.name === from); assert.ok(t, from + " is drawn"); t.characters = to; };
    retype("users", "accounts"); retype("email", "email_address"); retype("Shop data", "Shop schema");
    const back = await __h.get_diagram({ node_id: crowOut.id });
    assert.deepStrictEqual([back.title, back.nodes[0].label, back.nodes[0].fields[1].name, back.nodes[1].label], ["Shop schema", "accounts", "email_address", "orders"]);
    await __h.update_diagram({ node_id: crowOut.id, nodes: [{ id: "product", label: "items_for_sale" }] });
    const again = await __h.get_diagram({ node_id: crowOut.id });
    assert.deepStrictEqual([again.title, again.nodes[0].label, again.nodes[3].label], ["Shop schema", "accounts", "items_for_sale"], "an update keeps what was retyped");

    // Mermaid: the first word sets the type; each reader keeps what the type draws and reports the rest
    const mSeq = __spec({ mermaid: "sequenceDiagram\n  actor U as User\n  participant API\n  U->>+API: POST /login\n  alt bad password\n  API-->>-U: 401\n  end\n  Note right of U: hi" });
    assert.deepStrictEqual([mSeq.type, mSeq.nodes, mSeq.edges], ["sequence", [{ id: "U", label: "User", kind: "actor" }, { id: "API", label: "API" }],
      [{ from: "U", to: "API", label: "POST /login" }, { from: "API", to: "U", label: "401", kind: "reply" }]]);
    assert.match(mSeq.notes.join("\n"), /line 8 is a note/);
    assert.deepStrictEqual(mSeq.fragments, [{ kind: "alt", label: "bad password", first: 1, last: 1 }], "an alt block becomes a fragment round its messages");
    // fragments: nested blocks with else cases; a fragment that half overlaps another, or points past the messages, is refused
    const frag = __spec({ mermaid: "sequenceDiagram\n A->>B: 1\n alt ok\n B->>A: 2\n opt again\n A->>B: 3\n end\n else no\n B-->>A: 4\n end\n loop\n end" });
    assert.deepStrictEqual(frag.fragments, [{ kind: "alt", label: "ok", first: 1, last: 3, else: [{ at: 3, label: "no" }] }, { kind: "opt", label: "again", first: 2, last: 2 }]);
    assert.match(frag.notes.join("\n"), /loop block at Mermaid line 11 holds no message/);
    const msgs = [{ from: "a", to: "b" }, { from: "b", to: "a" }, { from: "a", to: "b" }], who = [{ id: "a", label: "A" }, { id: "b", label: "B" }];
    assert.throws(() => __spec({ type: "sequence", nodes: who, edges: msgs, fragments: [{ kind: "alt", first: 0, last: 1 }, { kind: "opt", first: 1, last: 2 }] }), /overlap/);
    assert.throws(() => __spec({ type: "sequence", nodes: who, edges: msgs, fragments: [{ kind: "loop", first: 0, last: 3 }] }), /message indexes, 0 to 2/);
    assert.throws(() => __spec({ type: "sequence", nodes: who, edges: msgs, fragments: [{ kind: "alt", first: 0, last: 2, else: [{ at: 0 }] }] }), /an else starts at a message inside/);
    assert.throws(() => __spec({ type: "state", nodes: who, edges: [], fragments: [{ kind: "opt", first: 0, last: 0 }] }), /belong to a sequence diagram/);
    const seqSc = __types.sequence.scene()(__spec(Object.assign({ type: "sequence" }, frag)), __style({ preset: "clean" }), __guess).items;
    const box = (n) => seqSc.find((it) => it.t === "rect" && it.name === n);
    const alt = box("alt [ok]"), opt = box("opt [again]");
    assert.ok(alt && opt && opt.x > alt.x && opt.y > alt.y && opt.x + opt.w < alt.x + alt.w && opt.y + opt.h < alt.y + alt.h, "the opt frame sits inside the alt frame");
    assert.ok(seqSc.some((it) => it.name === "Else" && it.dash) && seqSc.some((it) => it.text === "[no]"), "an else case is a dashed line with its guard");
    const mSt = __spec({ mermaid: "stateDiagram-v2\n  direction LR\n  [*] --> New\n  state \"Paid in full\" as Paid\n  New --> Paid : pay\n  Paid --> [*]" });
    assert.deepStrictEqual([mSt.type, mSt.direction, mSt.nodes.map((n) => n.kind || n.label), mSt.edges.map((e) => e.from + ">" + e.to + (e.label ? ":" + e.label : ""))],
      ["state", "right", ["start", "New", "Paid in full", "end"], ["__start>New", "New>Paid:pay", "Paid>__end"]]);
    const mEr = __spec({ mermaid: "erDiagram\n  CUSTOMER ||--o{ ORDER : places\n  ORDER {\n    uuid id PK\n    uuid customer_id FK \"who\"\n  }\n  ORDER }|..|{ ITEM : has" });
    assert.deepStrictEqual([mEr.type, mEr.edges.map((e) => e.label), mEr.nodes.find((n) => n.id === "ORDER").fields], ["erd", ["1 : 0..N places", "1..N : 1..N has"],
      [{ name: "id", type: "uuid", key: "pk" }, { name: "customer_id", type: "uuid", key: "fk" }]]);
    assert.strictEqual(__spec({ type: "activity", mermaid: "flowchart LR\n A([Go]) --> B[Do] --> C([Stop])" }).type, "activity");
    assert.throws(() => __spec({ type: "state", mermaid: "erDiagram\n A ||--|| B : x" }), /starts with erd, not a state/);
    assert.throws(() => __spec({ mermaid: "pie\n \"a\": 1" }), /starts with pie/);

    // BPMN: lanes sit in a pool, named after the diagram unless the nodes name one; an edge between pools is a message flow
    const lay = (d) => __lanes(__spec(d), __style({ preset: "clean" }), __guess);
    const onePool = lay(Object.assign({ type: "bpmn" }, SAMPLES.bpmn));
    assert.ok(onePool.items.some((it) => it.name === "Pool Leave request") && onePool.items.some((it) => it.rot && it.text === "Leave request"), "one pool, its name upright");
    const two = { type: "bpmn", title: "Order", nodes: [{ id: "s", kind: "start", pool: "Customer" }, { id: "o", kind: "send", label: "Order", pool: "Customer" }, { id: "e", kind: "end", pool: "Customer" },
      { id: "r", kind: "start", pool: "Shop" }, { id: "p", kind: "user", label: "Pack", pool: "Shop" }, { id: "x", kind: "end", pool: "Shop" }],
      edges: [{ from: "s", to: "o" }, { from: "o", to: "e" }, { from: "o", to: "r", label: "order" }, { from: "r", to: "p" }, { from: "p", to: "x" }] };
    const twoSc = lay(two), msg = twoSc.items.filter((it) => it.name === "o → r");
    assert.deepStrictEqual([twoSc.items.filter((it) => /^Pool /.test(it.name) && it.name !== "Pool name").map((it) => it.name), msg.length, msg[0].dash, twoSc.items.some((it) => it.name === "Message start"), twoSc.items.some((it) => it.name === "Message head")],
      [["Pool Customer", "Pool Shop"], 1, true, true, true]);
    assert.deepStrictEqual(__model("bpmn", two.nodes, two.edges), [], "a message flow is not a step of either pool's process");
    assert.match(__model("bpmn", two.nodes.concat([{ id: "g", kind: "gateway", pool: "Shop" }]), two.edges.concat([{ from: "o", to: "g" }, { from: "g", to: "x" }])).join("\n"), /touches a gateway/);

    // a mind map gives each branch its own colour, its lines too; a look without colour keeps them grey
    const mm = (preset) => __tree(__spec(Object.assign({ type: "mindmap" }, SAMPLES.mindmap)), __style({ preset }), __guess).items;
    const strokeOf = (items, label) => items.find((it) => it.t === "rect" && it.name === label).stroke;
    const mmClean = mm("clean");
    assert.deepStrictEqual([strokeOf(mmClean, "Marketing"), strokeOf(mmClean, "Landing page"), mmClean.find((it) => it.name === "a → a1").color, strokeOf(mmClean, "Engineering")], ["#0969DA", "#0969DA", "#0969DA", "#BC4C00"]);
    assert.ok(new Set(["Marketing", "Engineering", "Support", "Legal"].map((l) => strokeOf(mm("mono"), l))).size === 1, "mono stays grey");

    // a screen flow draws each screen as its picture, named after the frame unless a label is given; a missing one is drawn blank and said
    made["9:1"] = { id: "9:1", name: "Login", width: 390, height: 1200, exportAsync: async (o) => [o.constraint.value] };
    figma.createImage = (bytes) => ({ hash: "img" + bytes[0] });
    const scrOut = await __h.create_diagram({ type: "screenflow", nodes: [{ id: "in", screen: "9:1" }, { id: "home", label: "Home", screen: "9:404" }], edges: [{ from: "in", to: "home", label: "Sign in" }] });
    const pics = [];
    const walk = (n) => { if (n.fills && n.fills[0] && n.fills[0].type === "IMAGE") pics.push(n); (n.children || []).forEach(walk); };
    walk(made[scrOut.id]);
    assert.deepStrictEqual([pics.length, pics[0].fills[0].imageHash, pics[0].height, pics[0].fills[0].imageTransform[1][1].toFixed(3)], [1, "img400", 440, (440 / (200 * 1200 / 390)).toFixed(3)], "one picture, exported at 2x, its top part when tall");
    assert.ok(made[scrOut.id].children.some((c) => c.name === "Login"), "the frame's name is the label");
    assert.match(scrOut.warnings.join("\n"), /Screen "9:404" of node "home" is not in this file/);
    assert.ok(!JSON.parse(made[scrOut.id].getPluginData("diagram")).nodes.some((n) => n.thumb), "the picture is not stored in the model");

    // a line from a screen starts at the button whose prototype link leads to the next screen, ringed on the picture
    made["9:2"] = { id: "9:2", name: "Home", width: 390, height: 844, absoluteBoundingBox: { x: 500, y: 0, width: 390, height: 844 }, exportAsync: async () => [1] };
    const btn = { absoluteBoundingBox: { x: 20, y: 600, width: 350, height: 48 }, reactions: [{ trigger: { type: "ON_CLICK" }, actions: [{ type: "NODE", destinationId: "9:2" }] }] };
    Object.assign(made["9:1"], { absoluteBoundingBox: { x: 0, y: 0, width: 390, height: 1200 }, findAll: (f) => [btn, { reactions: [] }].filter(f) });
    const hotOut = await __h.create_diagram({ type: "screenflow", nodes: [{ id: "a", screen: "9:1" }, { id: "b", screen: "9:2" }], edges: [{ from: "a", to: "b", label: "Sign in" }] });
    const hotFrame = made[hotOut.id], ring = hotFrame.children.find((c) => c.name === "Hotspot");
    assert.ok(ring, "the button is ringed");
    const k = 200 / 390, line = hotFrame.children.find((c) => c.name === "a → b"), first = line.network.vertices[0];
    assert.ok(Math.abs(ring.width - (350 * k + 4)) < 1 && Math.abs(line.x + first.x - ring.x - (350 * k + 2)) < 1.5, "the line leaves from the button's right edge");

    // web: auto layout only where it puts every child exactly where the browser did
    const row = [{ x: 24, y: 10, w: 120, h: 60 }, { x: 160, y: 10, w: 120, h: 60 }, { x: 296, y: 25, w: 80, h: 40 }];
    assert.strictEqual(__webLayout(row, 400, 80, "row"), null, "the third box sits lower: no single alignment");
    row[2].y = 10;
    assert.deepStrictEqual(__webLayout(row, 400, 80, "row"), { mode: "HORIZONTAL", gap: 16, left: 24, right: 0, top: 10, bottom: 10, align: "MIN", justify: "MIN", hugMain: false, hugCross: true, fill: [], grow: [] });
    const col = [{ x: 50, y: 0, w: 100, h: 20 }, { x: 40, y: 28, w: 120, h: 20 }];
    assert.deepStrictEqual(__webLayout(col, 200, 60, ""), { mode: "VERTICAL", gap: 8, top: 0, bottom: 0, left: 40, right: 40, align: "CENTER", justify: "MIN", hugMain: false, hugCross: true, fill: [], grow: [] }, "a block stacks down; centred children");
    assert.strictEqual(__webLayout([{ x: 0, y: 0, w: 10, h: 10 }, { x: 0, y: 30, w: 10, h: 10 }, { x: 0, y: 45, w: 10, h: 10 }], 10, 60, ""), null, "uneven gaps");
    assert.strictEqual(__webLayout([{ x: 0, y: 0, w: 10, h: 10, abs: true }, { x: 0, y: 20, w: 10, h: 10 }], 10, 40, ""), null, "one child left in the flow of a box that draws nothing");
    // a button: one word inside its padding hugs it both ways
    const btnLay = __webLayout([{ x: 16, y: 10, w: 60, h: 20 }], 92, 40, "row", { pad: [10, 16, 10, 16], one: true });
    assert.deepStrictEqual([btnLay.mode, btnLay.left, btnLay.right, btnLay.top, btnLay.bottom, btnLay.hugMain, btnLay.hugCross], ["HORIZONTAL", 16, 16, 10, 10, true, true]);
    assert.strictEqual(__webLayout([{ x: 16, y: 10, w: 60, h: 20 }], 92, 40, "row"), null, "a lone child of a box that draws nothing is handed up instead");
    // a card: a positioned badge stays out of the flow; full-width children fill across, so the card does not hug it
    const card = __webLayout([{ x: 300, y: 4, w: 20, h: 20, abs: true }, { x: 16, y: 16, w: 288, h: 100, fill: true }, { x: 16, y: 132, w: 288, h: 40, fill: true }, { x: 16, y: 188, w: 80, h: 20 }], 320, 224, "", { pad: [16, 16, 16, 16], one: true });
    assert.deepStrictEqual([card.mode, card.gap, card.fill, card.hugMain, card.hugCross, card.left, card.right], ["VERTICAL", 16, [1, 2], true, false, 16, 16]);
    // justify-content: space-between keeps the ends apart, center keeps the middle; a growing child fills along
    const nav = __webLayout([{ x: 24, y: 20, w: 100, h: 24 }, { x: 1316, y: 20, w: 100, h: 24 }], 1440, 64, "row", { pad: [0, 24, 0, 24], justify: "space-between" });
    assert.deepStrictEqual([nav.justify, nav.gap, nav.left, nav.right, nav.align, nav.hugMain], ["SPACE_BETWEEN", 1192, 24, 24, "CENTER", false]);
    const mid = __webLayout([{ x: 612, y: 0, w: 100, h: 40 }, { x: 728, y: 0, w: 100, h: 40 }], 1440, 40, "row", { justify: "center" });
    assert.deepStrictEqual([mid.justify, mid.left, mid.right], ["CENTER", 0, 0]);
    const grown = __webLayout([{ x: 0, y: 0, w: 40, h: 40 }, { x: 48, y: 0, w: 352, h: 40, grow: 1 }], 400, 40, "row");
    assert.deepStrictEqual([grown.grow, grown.hugMain], [[1], false]);
    const chat = __webLayout([{ x: 0, y: 6, w: 386, h: 358, grow: 1 }, { x: 0, y: 367, w: 386, h: 94 }], 386, 470, "column");
    assert.deepStrictEqual([chat.top, chat.bottom], [6, 9], "a growing child fills only the room it had: the end is kept");
    const send = __webLayout([{ x: 6, y: 6, w: 14, h: 14 }], 26, 26, "row", { pad: [7, 7, 7, 7], one: true });
    assert.deepStrictEqual([send.left, send.right, send.top, send.bottom, send.hugMain], [6, 6, 6, 6, true], "padding is where the child is, not the stylesheet's rounding of it");
    // web: fonts are matched by family and weight, missing ones replaced and named; Japanese falls back to a Japanese font
    const fonts = new Map([["inter", ["Inter", ["Regular", "Medium", "Semi Bold", "Bold", "Italic"]]], ["noto sans jp", ["Noto Sans JP", ["Regular", "Bold"]]]]);
    assert.deepStrictEqual(__webFont(fonts, '"Inter", sans-serif', 600, false, "Hi"), { family: "Inter", style: "Semi Bold", missing: null });
    assert.deepStrictEqual(__webFont(fonts, "Manrope, sans-serif", 700, false, "Hi"), { family: "Inter", style: "Bold", missing: "Manrope" });
    assert.deepStrictEqual(__webFont(fonts, "Manrope", 400, false, "ログイン"), { family: "Noto Sans JP", style: "Regular", missing: "Manrope" });
    assert.deepStrictEqual(__webFont(fonts, "Inter", 400, true, "x").style, "Italic");
    assert.deepStrictEqual(__webFont(fonts, 'sohne-var, "Inter", sans-serif', 400, false, "Hi"), { family: "Inter", style: "Regular", missing: "sohne-var" }, "a stand-in further down the stack is used, and the page's own font is named");
    // web: 90deg runs left to right, which is Figma's untransformed gradient
    assert.deepStrictEqual(__webGrad(90).map((r) => r.map((v) => Math.round(v * 1000) / 1000 + 0)), [[1, 0, 0], [0, 1, 0]]);
    // web: a captured page becomes a frame of layers; a box that draws nothing hands its children up
    figma.listAvailableFontsAsync = async () => [{ fontName: { family: "Inter", style: "Regular" } }, { fontName: { family: "Inter", style: "Bold" } }];
    figma.base64Decode = (s) => [s.length];
    figma.createImage = (bytes) => ({ hash: "web" + bytes[0] });
    figma.createRectangle = () => layer("RECTANGLE");
    figma.createNodeFromSvg = () => layer("FRAME");
    figma.viewport = { scrollAndZoomIntoView() {} };
    const leaf = (k, extra) => Object.assign({ k, x: 0, y: 0, w: 10, h: 10 }, extra);
    const pageTree = { title: "Sign in", w: 400, h: 300, bg: [255, 255, 255, 1], root: { k: "box", x: 0, y: 0, w: 400, h: 300, kids: [
      { k: "box", tag: "div", name: "row", dir: "row", x: 0, y: 0, w: 400, h: 80, kids: [
        { k: "box", name: "card", x: 24, y: 10, w: 120, h: 60, bg: [255, 255, 255, 1], border: { w: [1, 1, 1, 1], c: [208, 213, 221, 1] }, radius: [8, 8, 8, 8], shadow: [{ c: [0, 0, 0, 0.1], x: 0, y: 1, blur: 2, spread: 0, inset: false }], kids: [] },
        { k: "box", name: "btn", x: 160, y: 10, w: 120, h: 60, bgi: [{ angle: 90, stops: [{ c: [255, 51, 102, 1], at: 0 }, { c: [255, 119, 153, 1], at: 1 }] }], kids: [
          { k: "text", text: "Log in", x: 190, y: 30, w: 60, h: 20, lines: 1, color: [255, 255, 255, 1], font: { family: "Inter", weight: 700, size: 14, lh: 20, ls: 0, align: "center" } }] }] },
      { k: "box", name: "plain", x: 0, y: 100, w: 400, h: 40, kids: [leaf("img", { src: "http://x/a.png", x: 10, y: 110 }), leaf("img", { src: "http://x/gone.png", x: 30, y: 110 }), leaf("svg", { svg: "<svg/>", x: 50, y: 110, pos: "absolute" })] }] } };
    const webOut = await __h.import_web({ url: "http://x", shots: [{ width: 400, page: pageTree, images: { "http://x/a.png": "AAAA" }, failed: ["http://x/gone.png"] }] });
    const webFrame = made[webOut.frames[0].id], kidsOf = (n) => n.children.map((c) => c.name);
    assert.strictEqual(webFrame.name, "Sign in · 400");
    assert.deepStrictEqual(kidsOf(webFrame), ["row", "plain"]);
    const plainF = webFrame.children[1];
    assert.deepStrictEqual([plainF.layoutMode, plainF.children[2].layoutPositioning], ["HORIZONTAL", "ABSOLUTE"], "two pictures in a row lay out; the positioned icon stays where it was, out of the flow");
    const rowF = webFrame.children[0], btnF = rowF.children[1];
    assert.deepStrictEqual([rowF.layoutMode, rowF.itemSpacing, rowF.paddingLeft, webOut.autoLayout, btnF.layoutMode], ["HORIZONTAL", 16, 24, 3, "VERTICAL"], "the row, the button around its word, the two pictures");
    assert.deepStrictEqual([btnF.fills[0].type, rowF.children[0].strokeWeight, rowF.children[0].effects[0].type, btnF.children[0].fontName.style], ["GRADIENT_LINEAR", 1, "DROP_SHADOW", "Bold"]);
    assert.deepStrictEqual([plainF.children[0].fills[0].type, plainF.children[1].fills[0].color.r < 1], ["IMAGE", true], "a picture that could not be fetched is grey");
    assert.match(webOut.warnings.join("\n"), /1 picture\(s\) could not be fetched/);
    // web: a grain texture blends and tiles at its CSS size; words that start after a bold run start that far in
    figma.createImage = (bytes) => ({ hash: "web" + bytes[0], getSizeAsync: async () => ({ width: 512, height: 512 }) });
    const grainOut = await __h.import_web({ url: "http://x", shots: [{ width: 400, images: { "http://x/n.png": "AAAA" }, page: { title: "G", w: 400, h: 300, root: { k: "box", x: 0, y: 0, w: 400, h: 300, kids: [
      { k: "box", name: "grain", x: 0, y: 0, w: 400, h: 200, opacity: 0.6, blend: "overlay", bgi: [{ url: "http://x/n.png" }], bgSize: "256px 256px", bgRepeat: "repeat", kids: [] },
      { k: "text", text: "Purpose-built for teams", x: 10, y: 210, w: 300, h: 40, lines: 2, indent: 120, color: [0, 0, 0, 1], font: { family: "Inter", weight: 400, size: 16, lh: 20 } },
      { k: "box", name: "loose", x: 0, y: 250, w: 400, h: 50, kids: [leaf("img", { name: "A", x: 0, y: 250 }), leaf("img", { name: "B", x: 100, y: 270, w: 30 })] }] } } }] });
    const [grain, runOn] = made[grainOut.frames[0].id].children;
    assert.deepStrictEqual(kidsOf(made[grainOut.frames[0].id]).slice(2), ["A", "B"], "a box that draws nothing and lays nothing out is gone, its children are the page's");
    // web: a see-through header casts its shadow from its box, over the banner after it; a centred row keeps the box that gives an icon its room
    const icon = { k: "box", name: "slot", dir: "row", justify: "center", x: 30, y: 62, w: 36, h: 36, kids: [leaf("img", { src: "http://x/a.png", x: 37, y: 69, w: 22, h: 22 })] };
    const headOut = await __h.import_web({ url: "http://x", shots: [{ width: 400, images: { "http://x/a.png": "AAAA" }, page: { title: "N", w: 400, h: 100, root: { k: "box", x: 0, y: 0, w: 400, h: 100, kids: [
      { k: "box", name: "page", x: 0, y: 0, w: 400, h: 100, bg: [250, 250, 250, 1], kids: [
        { k: "box", name: "nav", pos: "relative", x: 0, y: 0, w: 400, h: 60, shadow: [{ c: [0, 0, 0, 0.06], x: 0, y: 6, blur: 6, spread: 0, inset: false }], kids: [] },
        { k: "box", name: "banner", dir: "row", justify: "center", x: 0, y: 60, w: 400, h: 40, bg: [238, 77, 45, 1], kids: [icon, leaf("img", { src: "http://x/a.png", x: 66, y: 70, w: 304, h: 20 })] }] }] } } }] });
    const sheet = made[headOut.frames[0].id].children[0], [navF, bannerF] = sheet.children;
    assert.deepStrictEqual([sheet.itemReverseZIndex, Math.round(navF.fills[0].color.r * 255), bannerF.children[0].name, bannerF.primaryAxisAlignItems, bannerF.paddingLeft], [true, 250, "slot", "CENTER", 0]);
    // web: parts that repeat become one component beside the page, each use an instance keeping its own words
    const copyOf = (n) => { const c = layer(n.type); for (const k in n) if (!["id", "children", "parent", "data"].includes(k) && typeof n[k] !== "function") c[k] = n[k]; (n.children || []).forEach((k) => c.appendChild(copyOf(k))); c.clone = function () { return copyOf(this); }; return c; };
    const frameMaker = figma.createFrame;
    figma.createFrame = () => Object.assign(frameMaker(), { clone() { return copyOf(this); } });
    figma.createComponentFromNode = (n) => Object.assign(n, { type: "COMPONENT", createInstance() { return Object.assign(copyOf(this), { type: "INSTANCE" }); } });
    const pill = (x, word) => ({ k: "box", name: "Button · " + word, x, y: 10, w: 80, h: 32, bg: [0, 0, 0, 1], radius: [16, 16, 16, 16], pad: [6, 12, 6, 12], kids: [
      { k: "text", text: word, x: x + 12, y: 16, w: 56, h: 20, lines: 1, color: [255, 255, 255, 1], font: { family: "Inter", weight: 400, size: 14, lh: 20 } }] });
    const pillOut = await __h.import_web({ url: "http://x", shots: [{ width: 400, page: { title: "P", w: 400, h: 60, root: { k: "box", x: 0, y: 0, w: 400, h: 60, kids: [
      { k: "box", name: "bar", dir: "row", x: 0, y: 0, w: 400, h: 52, kids: [pill(10, "One"), pill(100, "Two"), pill(190, "Three")] }] } } }] });
    const bar = made[pillOut.frames[0].id].children[0], comps = made[pillOut.componentsFrame];
    assert.deepStrictEqual([pillOut.components, pillOut.instances, comps.name, comps.children.map((c) => [c.type, c.name])], [1, 3, "Components · P", [["COMPONENT", "Button"]]]);
    assert.deepStrictEqual(bar.children.map((c) => [c.type, c.name, c.children[0].characters]), [["INSTANCE", "Button · One", "One"], ["INSTANCE", "Button · Two", "Two"], ["INSTANCE", "Button · Three", "Three"]], "each use keeps its words, in its place");
    // web: a kind made twice in two looks is one set, its variants named by what differs
    figma.combineAsVariants = (list, parent, index) => { const set = layer("COMPONENT_SET"); list.forEach((c) => { parent.children.splice(parent.children.indexOf(c), 1); set.appendChild(c); }); parent.insertChild(index, set); return set; };
    const tone = (x, word, bg) => Object.assign(pill(x, word), { bg });
    const twoOut = await __h.import_web({ url: "http://x", shots: [{ width: 400, page: { title: "Q", w: 400, h: 60, root: { k: "box", x: 0, y: 0, w: 400, h: 60, kids: [
      { k: "box", name: "bar", dir: "row", x: 0, y: 0, w: 400, h: 52, kids: [tone(10, "A", [0, 0, 0, 1]), tone(100, "B", [0, 0, 0, 1]), tone(190, "C", [250, 250, 250, 1]), tone(280, "D", [250, 250, 250, 1])] }] } } }] });
    const setBox = made[twoOut.componentsFrame];
    assert.deepStrictEqual([twoOut.components, twoOut.variantSets, setBox.children.map((c) => [c.type, c.name]), setBox.children[0].children.map((c) => c.name)],
      [2, 1, [["COMPONENT_SET", "Button"]], ["Style=Filled Black", "Style=Filled White"]]);
    assert.strictEqual(__webColour({ r: 0.94, g: 0.75, b: 0 }), "Yellow");
    // a part fixed on the screen (a chat button) is the frame's top child, fixed when scrolling in Present
    const fixOut = await __h.import_web({ url: "http://x", components: false, shots: [{ width: 400, page: { title: "F", w: 400, h: 2000, root: { k: "box", x: 0, y: 0, w: 400, h: 2000, kids: [
      { k: "box", name: "chat", pos: "fixed", x: 340, y: 600, w: 40, h: 40, bg: [0, 0, 255, 1] }, { k: "box", name: "body", x: 0, y: 0, w: 400, h: 1800, bg: [250, 250, 250, 1] }] } } }] });
    const fixF = made[fixOut.frames[0].id];
    assert.deepStrictEqual([fixF.children[fixF.children.length - 1].name, fixF.numberOfFixedChildren], ["chat", 1]);
    // several pages: side by side, a wider gap where the next starts
    const plain = (title, w, h) => ({ title, w, h, root: { k: "box", x: 0, y: 0, w, h, kids: [] } });
    const rowsOut = await __h.import_web({ url: "http://x", components: false, shots: [{ width: 400, page: plain("A", 400, 100) }, { width: 200, page: plain("A", 200, 300) }, { width: 400, row: 1, page: plain("B", 400, 50) }] });
    const [a1, a2, b1] = rowsOut.frames.map((f) => made[f.id]);
    assert.deepStrictEqual([a2.x - a1.x, a2.y - a1.y, b1.x - a2.x, b1.y - a1.y, rowsOut.componentsFrame], [500, 0, 600, 0, undefined]);
    // the same part on the desktop and the phone page is one set, told apart by breakpoint
    const tall = (x, word) => Object.assign(pill(x, word), { h: 40 });
    const pageOf = (kids) => ({ title: "R", w: 400, h: 60, root: { k: "box", x: 0, y: 0, w: 400, h: 60, kids: [{ k: "box", name: "bar", dir: "row", x: 0, y: 0, w: 400, h: 52, kids }] } });
    const bpOut = await __h.import_web({ url: "http://x", shots: [{ width: 400, page: pageOf([pill(10, "A"), pill(100, "B")]) }, { width: 300, page: Object.assign(pageOf([tall(10, "A"), tall(100, "B")]), { w: 300 }) }] });
    assert.deepStrictEqual(made[bpOut.componentsFrame].children[0].children.map((c) => c.name), ["Breakpoint=400, Size=Small", "Breakpoint=300, Size=Large"]);
    // web: links open their address; a part that changes under the pointer gets a Hover state its default changes to
    const reactive = (o) => Object.assign(o, { async setReactionsAsync(r) { this.reactions = r; } });
    figma.createFrame = () => reactive(Object.assign(frameMaker(), { clone() { return reactive(copyOf(this)); } }));
    figma.createComponentFromNode = (n) => reactive(Object.assign(n, { type: "COMPONENT", clone() { return reactive(copyOf(this)); }, createInstance() { return reactive(Object.assign(copyOf(this), { type: "INSTANCE" })); } }));
    const hov = { bg: [255, 0, 0, 1], color: [255, 255, 255, 1], from: [255, 255, 255, 1] };
    const navLink = (x, word) => Object.assign(pill(x, word), { href: "https://x/" + word.toLowerCase(), hover: hov });
    const hoverOut = await __h.import_web({ url: "http://x", shots: [{ width: 400, page: { title: "H", w: 400, h: 120, root: { k: "box", x: 0, y: 0, w: 400, h: 120, kids: [
      { k: "box", name: "bar", dir: "row", x: 0, y: 0, w: 400, h: 52, kids: [navLink(10, "Docs"), navLink(100, "Blog")] },
      Object.assign(pill(10, "Buy"), { y: 70, kids: [{ k: "text", text: "Buy", x: 22, y: 76, w: 56, h: 20, lines: 1, color: [255, 255, 255, 1], font: { family: "Inter", weight: 400, size: 14, lh: 20 } }], hover: { opacity: 0.8 } })] } } }] });
    const hoverSets = made[hoverOut.componentsFrame].children;
    // the links and the button are one kind (Button): one set, each look with its Default and Hover
    assert.deepStrictEqual([hoverOut.hoverStates, hoverOut.links, hoverSets.map((c) => [c.type, c.children.map((v) => v.name)])],
      [2, 2, [["COMPONENT_SET", ["Variant=Docs, State=Default", "Variant=Buy, State=Default", "Variant=Docs, State=Hover", "Variant=Buy, State=Hover"]]]]);
    const state = (nm) => hoverSets[0].children.find((v) => v.name === nm), def = state("Variant=Docs, State=Default"), over = state("Variant=Docs, State=Hover");
    assert.deepStrictEqual([def.reactions[0].trigger.type, def.reactions[0].actions[0].destinationId === over.id, over.fills[0].color.r], ["ON_HOVER", true, 1], "the default turns red under the pointer");
    const navInst = made[hoverOut.frames[0].id].children[0].children;
    assert.deepStrictEqual(navInst.map((i) => [i.reactions[0].actions[0].url, i.reactions[1].trigger.type]), [["https://x/docs", "ON_HOVER"], ["https://x/blog", "ON_HOVER"]], "each link goes to its own address and still changes under the pointer");
    // several pages: a link to another of them goes to its frame; a font chosen is used for every word
    const linkTo = (url) => ({ k: "box", x: 0, y: 0, w: 100, h: 40, href: url, bg: [0, 0, 0, 1], kids: [{ k: "text", text: "Next", x: 0, y: 0, w: 100, h: 20, lines: 1, color: [0, 0, 0, 1], font: { family: "Times", weight: 400, size: 14, lh: 20 } }] });
    const pg = (title, url, kids) => ({ title, url, w: 400, h: 100, root: { k: "box", x: 0, y: 0, w: 400, h: 100, kids } });
    const navOut = await __h.import_web({ url: "file:///p/a.html", components: false, look: { font: "Inter", diagram: true }, shots: [
      { width: 400, page: pg("A", "file:///p/a.html", [linkTo("file:///p/b.html#top"), Object.assign(linkTo("https://elsewhere/"), { y: 50 })]) },
      { width: 400, row: 1, page: pg("B", "file:///p/b.html", []) }] });
    const [fa, fb] = navOut.frames.map((f) => made[f.id]), [go, out] = fa.children;
    assert.deepStrictEqual([go.reactions[0].actions[0].destinationId === fb.id, out.reactions[0].actions[0].url, go.children[0].fontName.family, navOut.links],
      [true, "https://elsewhere/", "Inter", 2], "a link to a page drawn here goes to its frame; the font chosen is used");
    assert.ok(navOut.diagram && !navOut.warnings, "a screen flow of the pages is drawn");
    assert.strictEqual(state("Variant=Buy, State=Hover").opacity, 0.8, "a button used once gets its Hover state too");
    // web: a sharp ring shadow (0 0 0 1px) is the box's border, drawn outside; under the pointer it takes the hover ring
    const ringOut = await __h.import_web({ url: "http://x", shots: [{ width: 400, page: { title: "C", w: 400, h: 60, root: { k: "box", x: 0, y: 0, w: 400, h: 60, kids: [
      Object.assign(pill(10, "Accept"), { shadow: [{ c: [212, 222, 233, 1], x: 0, y: 0, blur: 0, spread: 1, inset: false }, { c: [0, 0, 0, 0.1], x: 0, y: 2, blur: 4, spread: 0, inset: false }], hover: { shadow: [{ c: [149, 164, 186, 1], x: 0, y: 0, blur: 0, spread: 1, inset: false }] } })] } } }] });
    const [ringDef, ringOver] = made[ringOut.componentsFrame].children[0].children;
    assert.deepStrictEqual([ringDef.strokeAlign, ringDef.strokeWeight, Math.round(ringDef.strokes[0].color.r * 255), ringDef.effects.length, ringDef.effects[0].showShadowBehindNode, Math.round(ringOver.strokes[0].color.r * 255), ringOver.effects.length], ["OUTSIDE", 1, 212, 1, false, 149, 0], "a shadow never shows through the box, as in CSS");
    // web: a round gradient: its centre lands on the middle of Figma's, its edge on the side
    const round = __webGradient({ radial: [0.25, 0.5, 0.5, 1], stops: [{ c: [0, 0, 0, 1], at: 0 }, { c: [255, 255, 255, 1], at: 1 }] }), to = (x, y) => round.gradientTransform.map((m) => m[0] * x + m[1] * y + m[2]);
    assert.deepStrictEqual([round.type, to(0.25, 0.5), to(0.75, 0.5)], ["GRADIENT_RADIAL", [0.5, 0.5], [1, 0.5]]);
    // web: a site's own name for a known font; another font keeps the line's length and the number of lines
    const have = new Map(["Inter", "Roboto Mono", "Helvetica"].map((f) => [f.toLowerCase(), [f, ["Light", "Regular", "Bold"]]]));
    const pick = (stack, w) => { const f = __webFont(have, stack, w || 400, false, "a"); return [f.family, f.style, f.missing, !!f.near]; };
    assert.deepStrictEqual([pick("Shopify-Inter, Helvetica", 330), pick("__Roboto_Mono_a1b2c3, x"), pick("Brandon, Helvetica"), pick("Helvetica")],
      [["Inter", "Light", null, true], ["Roboto Mono", "Regular", null, true], ["Helvetica", "Regular", "Brandon", false], ["Helvetica", "Regular", null, false]]);
    const typed = (per, wide) => ({ letterSpacing: { value: 0 }, get width() { return 40 * (per + this.letterSpacing.value); }, get height() { return 20 * Math.ceil((40 * (per + this.letterSpacing.value)) / wide); } });
    const one = typed(10.5, 1e9), para = typed(10.5, 200), tooWide = typed(30, 200), words40 = "x".repeat(40);
    __webFit(one, { text: words40, lines: 1, w: 400, font: { size: 20, lh: 20 } });
    __webFit(para, { text: words40, lines: 2, w: 200, font: { size: 20, lh: 20 } });
    __webFit(tooWide, { text: words40, lines: 1, w: 400, font: { size: 20, lh: 20 } });
    assert.deepStrictEqual([Math.round(one.width), para.height, +tooWide.letterSpacing.value.toFixed(2)], [400, 40, -1.4], "as long, as many lines, never squeezed past reading");
    // web: a recorded flow: numbered screens, pictures shared, the clicked layer opens the screen it led to; a part without a layer gets a hotspot
    const spotMaker = figma.createRectangle;
    figma.createRectangle = () => reactive(spotMaker());
    // As Figma does: a screen that gets a link starts a flow by itself, and the same screen twice is refused.
    let starts = [];
    Object.defineProperty(figma.currentPage, "flowStartingPoints", { configurable: true, get: () => starts.length || !figma.currentPage.children ? starts : figma.currentPage.children.filter((c) => /^0\d /.test(c.name)).map((c) => ({ nodeId: c.id, name: "Flow 1" })),
      set: (v) => { if (new Set(v.map((p) => p.nodeId)).size < v.length) throw new Error("in set_flowStartingPoints: Found duplicate input nodeIds"); starts = v; } });
    const screenOf = (title, kids) => ({ width: 400, page: { title, w: 400, h: 200, root: { k: "box", x: 0, y: 0, w: 400, h: 200, kids } } });
    const tourOut = await __h.import_web({ url: "http://x", look: { diagram: true }, images: { "http://x/a.png": "AAAA" }, flow: { links: [{ from: 0, to: 1, x: 10, y: 10, w: 80, h: 32 }, { from: 1, to: 0, x: 200, y: 150, w: 60, h: 20, label: "Back" }] },
      shots: [screenOf("List", [Object.assign(pill(10, "Open"), { href: "https://x/open", hover: hov })]), screenOf("Detail", [leaf("img", { src: "http://x/a.png" })])] });
    const [listF, detailF] = tourOut.frames.map((f) => made[f.id]), spot = detailF.children[1];
    assert.deepStrictEqual([listF.name, detailF.name, tourOut.flowLinks, detailF.children[0].fills[0].type, figma.currentPage.flowStartingPoints], ["01 List · 400", "02 Detail · 400", 2, "IMAGE", [{ nodeId: listF.id, name: "List · 400" }]]);
    assert.deepStrictEqual(listF.children[0].reactions.map((r) => [r.trigger.type, r.actions[0].type, r.actions[0].navigation]), [["ON_CLICK", "NODE", "NAVIGATE"], ["ON_HOVER", "NODE", "CHANGE_TO"]], "the click opens the screen, not the address; the hover stays");
    assert.deepStrictEqual([spot.name, spot.x, spot.y, spot.reactions[0].actions[0].destinationId], ["Hotspot · Back", 200, 150, listF.id]);
    const mapG = figma.currentPage.children.find((c) => c.name === "Flow arrows");
    assert.ok(tourOut.diagram && !tourOut.warnings, "a userflow of the recorded screens is drawn");
    assert.deepStrictEqual(JSON.parse(made[tourOut.diagram].getPluginData("diagram")).edges.map((e) => [e.from, e.to]), [["start", "p0"], ["p0", "p1"], ["p1", "p0"]]);
    const gapOut = await __h.import_web({ url: "http://x", look: { diagram: true }, flow: { links: [{ from: 0, to: 1, x: 10, y: 10, w: 80, h: 32 }] }, shots: [screenOf("A", []), screenOf("B", []), screenOf("C", [])] });
    const gapD = JSON.parse(made[gapOut.diagram].getPluginData("diagram"));
    assert.deepStrictEqual(gapD.edges.map((e) => [e.from, e.to]), [["start", "p0"], ["p0", "p1"], ["p1", "p2"]], "a screen reached with no press seen follows the one before");
    assert.deepStrictEqual(mapG.children.map((c) => c.name), ["01 → 02", "“Back” → 01"], "a step on gets an arrow, the way back a note");
    // the plan: 0 → 1 → 2, 0 → 3 further on, 4 and 5 are states of 1, 6 is reached from state 4
    const lk = (from, to, y) => ({ from, to, x: 10, y, w: 80, h: 20 }), of7 = [-1, -1, -1, -1, 1, 1, -1], size7 = of7.map(() => [1440, 900]);
    const links7 = [lk(0, 1, 100), lk(1, 2, 100), lk(0, 3, 110), lk(1, 4, 300), lk(1, 5, 400), lk(4, 6, 50), lk(2, 0, 20)], p7 = __flowPlan(size7, links7, of7, 1);
    assert.deepStrictEqual(__flowNo(of7), ["01", "02", "03", "04", "02.1", "02.2", "05"]);
    const [A, B, C, D, E, F, G] = p7.at;
    assert.ok([A, B, C, D, G].every((p) => p[1] === 0) && A[0] < B[0] && B[0] < C[0] && C[0] < D[0] && D[0] < G[0] && E[0] === B[0] && E[1] > B[1] + 900 && F[1] > E[1] + 900, "one row in the order reached, states under their screen");
    assert.ok(p7.arrows.every((a) => a.pts.every(([, y]) => y <= 900 * 3 + 160 * 3)), "arrows stay by the row, not below the longest page");
    for (let i = 0; i < 7; i++) for (let k = 0; k < i; k++) assert.ok(Math.abs(p7.at[i][0] - p7.at[k][0]) >= 1440 || Math.abs(p7.at[i][1] - p7.at[k][1]) >= 900, "no screen over another");
    assert.deepStrictEqual([p7.arrows.map((a) => a.link).sort(), p7.notes.map((n) => n.link)], [[0, 1, 2, 3, 4, 5], [6]]);
    for (const a of p7.arrows) for (let k = 1; k < a.pts.length; k++) for (const [x, y] of p7.at) {
      const [p, q] = [a.pts[k - 1], a.pts[k]], over = (i, lo, size) => Math.min(Math.max(p[i], q[i]), lo + size) - Math.max(Math.min(p[i], q[i]), lo);
      assert.ok(!(over(0, x, 1440) >= 0 && over(1, y, 900) >= 0) || over(0, x, 1440) <= 0, "no arrow runs over a screen");
    }
    assert.ok(Math.abs(p7.arrows.find((a) => a.link === 0).label[1] - p7.arrows.find((a) => a.link === 2).label[1]) >= 72, "words of two presses side by side stay apart");
    // it is drawn on a page of its own, which goes again when the drawing fails
    const home = figma.currentPage, pagesMade = [];
    figma.createPage = () => { const pg = layer("PAGE"); pagesMade.push(pg); const gone = pg.remove; pg.remove = function () { this.gone = true; if (gone && this.parent) gone.call(this); }; return pg; };
    figma.setCurrentPageAsync = async (pg) => { figma.currentPage = pg; };
    const ownOut = await __h.import_web({ url: "http://x", flow: { links: [], page: "Flow · x" }, shots: [screenOf("List", [pill(10, "A")])] });
    assert.deepStrictEqual([figma.currentPage.name, figma.currentPage === pagesMade[0], made[ownOut.frames[0].id].parent === pagesMade[0]], ["Flow · x", true, true]);
    figma.currentPage = home;
    await assert.rejects(__h.import_web({ url: "http://x", flow: { links: [], page: "Flow · y" }, shots: [{ width: 400, page: "{" }] }));
    assert.deepStrictEqual([figma.currentPage === home, pagesMade[1].gone], [true, true]);
    figma.createRectangle = spotMaker;
    figma.createFrame = frameMaker;
    assert.deepStrictEqual([grain.blendMode, grain.opacity, grain.fills[0].scaleMode, grain.fills[0].scalingFactor, runOn.paragraphIndent], ["OVERLAY", 0.6, "TILE", 0.5, 120]);

    // notations: UML writes multiplicities, C4 colours the architecture; an unknown one is refused
    const notate = (notation, type, base) => __types[type].scene(__spec(Object.assign({ type, notation }, base)))(__spec(Object.assign({ type, notation }, base)), __style({ preset: "clean" }), __guess).items;
    const uml = notate("uml", "erd", SAMPLES.erd);
    assert.ok(uml.some((it) => it.text === "0..*") && uml.some((it) => it.text === "1..*") && !uml.some((it) => it.name === "Cardinality"), "UML: 0..* and 1..* written, no crow's feet");
    const c4 = notate("c4", "architecture", SAMPLES.architecture);
    assert.deepStrictEqual([c4.find((it) => it.name === "Postgres").fill, c4.find((it) => it.name === "Customer" && it.t === "rect").fill, c4.find((it) => it.name === "web → api").dash], ["#438DD5", "#08427B", true]);
    assert.throws(() => __spec(Object.assign({ type: "erd", notation: "c4" }, SAMPLES.erd)), /notation "c4" is not known for erd; use crowsfoot, uml/);
    assert.throws(() => __spec(Object.assign({ type: "state", notation: "uml" }, SAMPLES.state)), /only erd and architecture have notations/);

    // standards: an async message has an open head, a non-identifying relation is dashed, an event shows its trigger
    const asy = __spec({ mermaid: "sequenceDiagram\n A->>B: call\n A-)B: event\n B-->>A: answer" });
    assert.deepStrictEqual(asy.edges.map((e) => e.kind), [undefined, "async", "reply"]);
    const asyItems = __types.sequence.scene()(asy, __style({ preset: "clean" }), __guess).items;
    assert.deepStrictEqual(["call", "event", "answer"].map((n) => asyItems.find((it) => it.name === n).arrow), [true, "open", "open"]);
    const weak = __spec({ mermaid: "erDiagram\n A ||..o{ B : has" });
    assert.deepStrictEqual([weak.edges[0].kind, __types.erd.scene()(weak, __style({ preset: "clean" }), __guess).items.find((it) => it.name === "A → B").dash], ["non-identifying", true]);
    const trig = { type: "bpmn", nodes: [{ id: "s", kind: "start", trigger: "timer" }, { id: "e", kind: "end", trigger: "message" }], edges: [{ from: "s", to: "e" }] };
    assert.ok(__lanes(__spec(trig), __style({ preset: "clean" }), __guess).items.filter((it) => it.name === "Trigger").length >= 4, "a clock and an envelope");
    assert.throws(() => __spec(Object.assign({}, trig, { nodes: [{ id: "s", kind: "start" }, { id: "e", kind: "end", trigger: "timer" }] })), /cannot end with a timer/);
    assert.throws(() => __spec(Object.assign({}, trig, { nodes: [{ id: "s", kind: "start", trigger: "error" }, { id: "e", kind: "end" }] })), /cannot start on an error/);
    assert.throws(() => __spec({ type: "bpmn", nodes: [{ id: "t", label: "Do", trigger: "timer" }], edges: [] }), /only a bpmn start, event or end has one/);

    // lanes in colour when the style says so; a sitemap grows right with direction right
    const laned = __types.activity.scene(__spec(Object.assign({ type: "activity" }, SAMPLES.activity)))(__spec(Object.assign({ type: "activity" }, SAMPLES.activity)), __style({ preset: "clean", custom: { lanes: "colour" } }), __guess).items;
    assert.ok(new Set(laned.filter((it) => it.name === "Lane name").map((it) => it.fill)).size === 3, "three lanes, three colours");
    const right = __types.sitemap.scene()(__spec(Object.assign({ type: "sitemap", direction: "right" }, SAMPLES.sitemap)), __style({ preset: "clean" }), __guess).items;
    const xOf = (l) => right.find((it) => it.t === "rect" && it.name === l).x;
    assert.ok(xOf("Home") < xOf("Products") && xOf("Products") < xOf("List") && xOf("Products") === xOf("About"), "parents left, children right");
  }

  // a page deleted while it was open: the next one is watched all the same
  {
    const was = figma.currentPage, dead = { on() {}, off() { throw new Error("in off: The node does not exist"); } }, heard = [];
    figma.currentPage = dead;
    __watch();
    dead.removed = true;
    figma.currentPage = { on: (ev) => heard.push(ev), off() {} };
    __watch();
    assert.deepStrictEqual(heard, ["nodechange"]);
    figma.currentPage = was;
  }

  console.log("ALL OK");
})().catch((e) => { console.error(e); process.exit(1); });
