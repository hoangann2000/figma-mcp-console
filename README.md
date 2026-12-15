# Figma MCP Console

[![npm](https://img.shields.io/npm/v/figma-mcp-console?color=cb3837&logo=npm)](https://www.npmjs.com/package/figma-mcp-console)
[![MCP](https://img.shields.io/badge/MCP-Compatible-blue)](https://modelcontextprotocol.io/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://github.com/hoangann2000/figma-mcp-console/blob/main/LICENSE)

> **Let your AI assistant design in Figma — no API token, no rate limits.**
> Works with Claude CLI · Claude Desktop · Codex · VS Code · Cursor · Antigravity · any MCP client.

## ✨ What can it do?

- 🖥️ **Figma → Code** — paste a link to a Figma frame, and the AI implements that exact screen in your codebase, exporting the design's icons and images into your project instead of inventing its own
- 🎨 **Requirement → Figma** — paste a requirement, and the AI draws the screen in Figma, then screenshots its own work and fixes what's off
- 🗺️ **Diagrams** — 11 kinds, from userflow and BPMN to ERD, sequence and C4 architecture, drawn to their standard notation as editable layers, from a spec, a list of steps or pasted Mermaid. [See the diagrams ↓](#-diagrams)
- 🧬 **Web → Figma** — draw a live page, `localhost` or your HTML files as editable layers with auto layout; or record a flow through a site (you use it, or the AI walks it for you) and get every screen joined by arrows, prototype links and a userflow diagram. [How ↓](#-web--figma)
- 🔁 **Token sync** — export Figma variables to CSS or design-tokens JSON (`export_tokens`), and import them back from your code (`import_tokens`), updating what changed instead of duplicating
- ✅ **Design checks** — `audit_design` lists layers that are cut off or overflow, text that spills or is truncated, text below WCAG contrast, and tap targets that are too small
- 🔍 **What changed in the design** — `diff_design` compares a frame with a checkpoint you save from the plugin window; `get_component_states` lists every state a screen's components define
- ✏️ **Bulk editing** — rename layers, replace text across a page, reorganize frames; `batch` runs many steps in one call
- 🎯 **Icons** — import SVG icons as editable vectors, resized and recolored, from your file's own components or an icon library
- 🔒 **Read-only by default** — the AI can read a file but not change it until you untick **Read-only** in the plugin window

---

## ⚡ Quick start

**Prerequisites**

- [ ] [Node.js](https://nodejs.org) 18+ — check with `node --version`
- [ ] **Figma Desktop** app (the web app can't run development plugins)

### Step 1 — Add the server to your AI tool

No install needed — `npx` downloads and runs everything automatically.

<details>
<summary><b>Claude CLI</b></summary>

For one project — run inside that project (registers it there only):

```sh
claude mcp add figma-console -- npx -y figma-mcp-console@latest
```

For all your projects at once — add it globally instead:

```sh
claude mcp add --scope user figma-console -- npx -y figma-mcp-console@latest
```

Both work the same at runtime: each Claude session starts its own server instance in that project's directory (so exported assets land in the right project), and all instances share one local bridge to Figma automatically.

Or add to the project's `.mcp.json`:

```json
{
  "mcpServers": {
    "figma-console": {
      "command": "npx",
      "args": ["-y", "figma-mcp-console@latest"]
    }
  }
}
```

</details>

<details>
<summary><b>Claude Desktop</b></summary>

**Settings → Developer → Edit Config** (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "figma-console": {
      "command": "npx",
      "args": ["-y", "figma-mcp-console@latest"]
    }
  }
}
```

Restart Claude Desktop. On Windows use `"command": "cmd"`, `"args": ["/c", "npx", "-y", "figma-mcp-console@latest"]`.

</details>

<details>
<summary><b>Codex CLI</b></summary>

```sh
codex mcp add figma-console -- npx -y figma-mcp-console@latest
```

Or in `~/.codex/config.toml`:

```toml
[mcp_servers.figma-console]
command = "npx"
args = ["-y", "figma-mcp-console@latest"]
```

</details>

<details>
<summary><b>VS Code (GitHub Copilot)</b></summary>

Create `.vscode/mcp.json` (or **Command Palette → "MCP: Add Server"**):

```json
{
  "servers": {
    "figma-console": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "figma-mcp-console@latest"],
      "cwd": "${workspaceFolder}"
    }
  }
}
```

Use it from Copilot Chat in **Agent** mode.

</details>

<details>
<summary><b>Cursor</b></summary>

Create `.cursor/mcp.json` (or **Settings → MCP → Add new MCP server**):

```json
{
  "mcpServers": {
    "figma-console": {
      "command": "npx",
      "args": ["-y", "figma-mcp-console@latest"]
    }
  }
}
```

</details>

<details>
<summary><b>Antigravity</b></summary>

Agent panel → **MCP Servers → Manage MCP servers → View raw config** (`mcp_config.json`):

```json
{
  "mcpServers": {
    "figma-console": {
      "command": "npx",
      "args": ["-y", "figma-mcp-console@latest"]
    }
  }
}
```

Click **Refresh** after saving.

</details>

<details>
<summary><b>Other MCP clients (opencode, Windsurf, Cline, Gemini CLI, Zed, …)</b></summary>

Standard MCP stdio transport — any client works. Set the command to `npx` with args `["-y", "figma-mcp-console@latest"]`.

</details>

### Step 2 — Install the Figma plugin

First, get the plugin folder onto your machine — **pick either option:**

**📦 Option A — Download from GitHub (recommended)**

> 1. Download **[plugin.zip](https://github.com/hoangann2000/figma-mcp-console/releases/latest)** → **unzip it**

**⌨️ Option B — Get it via command** *(if the download doesn't work)*

> 1. Run **`npx figma-mcp-console install-plugin`**
> 2. It saves the plugin to a folder and **opens it automatically** so you can see `manifest.json`

Then, in both cases:

2. In **Figma Desktop**: **Plugins → Development → Import plugin from manifest…** → select `manifest.json` *(one-time step)*
3. Run it: **Plugins → Development → Figma MCP Console** — and **keep the plugin window open** while you work. 🟢 Green dot = connected
4. **Untick Read-only** in the plugin window when you want the AI to change the design. It is ticked every time the plugin opens, so a file you only want read stays safe; reading, screenshots, exports and checks work either way
5. Working with several Figma files at once? Run the plugin in **each** file — every window connects to the same local bridge, and the AI picks the right file per call

### Step 3 — Try it

**Figma → code** — right-click a frame → **Copy link to selection**, then:

```text
Implement this Figma page in our project: <paste link>. Match layout, spacing,
type and colors; export its icons/images into the project; screenshot the frame
and compare when done.
```

**Requirement → Figma:**

```text
Design a SaaS landing page in Figma (desktop, 1440px): hero + CTA, three feature
cards, pricing with three plans, footer. Light theme, use auto-layout, then
screenshot and fix anything off.
```

**Requirement → diagram:**

```text
Draw the sign-up userflow from this spec in Figma: <paste spec>. Ask me about
anything the spec does not say before drawing.
```

> 🎯 Asking the AI to **run `audit_design`, then screenshot and compare** at the end makes it check its own work instead of guessing.

### Updating

When you update the server (`figma-mcp-console@<version>`), **re-import the plugin** from that release's `plugin.zip`: a hand-installed plugin cannot update itself. The plugin window says *Plugin outdated* or *Server outdated* when the two do not match. Release notes: [CHANGELOG.md](CHANGELOG.md).

---

## 🧭 Every feature: from the plugin or by prompt

Some features have a button in the plugin window; all of them can be asked for in plain words. The plugin buttons need no AI and spend no tokens.

| Feature | In the plugin window | By prompt (the tool the AI uses) |
|---|---|---|
| Let the AI change the file | Untick **Read-only** (ticked each time the plugin opens) | — |
| Draw a web page | **Import web** tab → address or HTML files → **Draw page** | *"Draw https://example.com in Figma at 1440 and 390"* (`import_web`) |
| Record a flow | **Import web** tab → address → **Record flow**, use the site, **Finish and draw** | *"Walk the sign-up flow of https://… and draw it"* (`record_flow`) |
| Diagram | **Diagram style** tab: pick the type and the look the AI will use | *"Draw the checkout as a userflow"* (`create_diagram`, `update_diagram`) |
| Restyle a diagram | Select it → **Diagram style** → **Apply to selection** | *"Redraw the selected diagram in the Dark look"* |
| Figma → code | Select a layer → **Copy link** in the selection panel | *"Implement this frame in our project: \<link\>"* (`get_design_context`, `download_assets`) |
| Requirement → Figma | — | *"Design a pricing page in Figma from this spec: …"* |
| Export icons as SVG | Select layers → **Copy SVG** in the selection panel | *"Export the icons in this frame into public/icons"* (`download_assets`) |
| What changed | Select a frame → **Save checkpoint**, later **What changed?** | *"What changed in the Checkout frame since the checkpoint?"* (`diff_design`) |
| Design checks | — | *"Run audit_design on the Home frame and fix what it finds"* |
| Design tokens | — | *"Export our Figma variables to src/tokens.css"* (`export_tokens`), *"Import src/tokens.json into Figma"* (`import_tokens`) |
| Bulk edits | — | *"Rename every layer called Frame 12 in this page after its text"* (`rename_nodes`, `batch`) |
| See what the AI did | The activity log at the bottom of the plugin window | — |

## 🧬 Web → Figma

Uses the **Google Chrome** installed on your computer; the AI client must be running, since its server opens Chrome.

**Draw page** — one page or several, as editable frames, text, pictures and SVG icons, with auto layout where the page's own layout allows it exactly.

- **From the plugin:** open the **Import web** tab, paste an address (`https://…`, `localhost:3000`, or the path of an HTML file), or press the file button to choose up to 10 HTML files with their CSS and pictures (or drop the folder on the tab). Pick one or more **Widths** (1440, 768, 390…) and press **Draw page**. Tick **Components** to turn parts that repeat (buttons, cards, menu items) into components with variants.
- **By prompt:**

  ```text
  Draw http://localhost:3000/pricing in Figma at 1440 and 390, with components.
  ```

- Links open their address in Present; links and buttons that change under the pointer get a hover state; what stays on the screen while the page scrolls (a side bar, a chat button) stays put in Present too.
- A page behind a sign-in cannot be drawn this way: use **Record flow**.

**Record flow** — every screen you reach in a site, drawn in one row in the order you reached it, joined by arrows that name what was pressed, linked for Present, with a userflow diagram beside them.

<p><img src="assets/readme/record-flow.png" alt="A recorded flow: three screens of a book shop in a row, arrows naming what was pressed, and the userflow diagram beside them" width="100%"></p>

- **From the plugin:** paste the address, press **Record flow**. A Chrome window of its own opens (a fresh profile: sign in there yourself). Use the site as usual; each screen you reach is added to the list by itself. **Capture now** (or ⌥S) adds the screen as it is, such as an open menu or a filled form; **Leave out step** drops one. Tick **Flow diagram** for the diagram, then press **Finish and draw** (in the plugin or on the bar in Chrome). Closing Chrome draws nothing until you press Finish.
- **By prompt:** the AI walks the site itself in that window, one press or one field at a time:

  ```text
  Open https://app.example.com/sessions, I will sign in. Then walk the flow
  that creates a session up to the confirmation step, and draw it.
  ```

  The AI **never types a password**: it asks you to sign in in the recording window. It does not press what saves, sends, deletes or pays unless you asked for that very step.

---

## 🗺 Diagrams

Ask for a diagram in plain words, or paste a spec or Mermaid: the AI asks what the source does not say, then `create_diagram` lays it out, routes every line at right angles around the boxes, and draws it as ordinary Figma layers you can edit. `update_diagram` changes it in place, keeping any wording you retyped on the canvas.

<p>
  <img src="assets/readme/bpmn.png" alt="BPMN: two pools with lanes, message flows, a timer and a message start event" width="100%">
</p>
<p>
  <img src="assets/readme/sequence.png" alt="Sequence diagram with alt, opt and an async message" width="49%">
  <img src="assets/readme/c4.png" alt="Architecture in the C4 model's colours" width="49%">
</p>
<p>
  <img src="assets/readme/erd.png" alt="ERD with crow's feet" width="49%">
  <img src="assets/readme/mindmap.png" alt="Mind map, one colour per branch" width="49%">
</p>
<p>
  <img src="assets/readme/activity.png" alt="Activity diagram with swimlanes" width="100%">
</p>

| Type | Drawn as |
|---|---|
| **userflow** | Screens and decisions top to bottom (ISO 5807); Yes/No on every branch, the main answer straight on, ways back dashed |
| **activity** | UML activity with swimlanes: start dot, end bullseye, decisions, hand-offs between lanes |
| **bpmn** | BPMN 2.0: pools and lanes, typed tasks (user, service, send, receive), gateways, events with a trigger (message, timer, error, signal), message flows between pools |
| **state** | UML state machine, left to right, the event on each transition |
| **erd** | Tables with PK / FK; crow's feet, or UML multiplicities (`notation: "uml"`); non-identifying relations dashed |
| **sequence** | Lifelines, activation bars, replies dashed, async messages with an open head, and `alt` / `opt` / `loop` / `par` frames |
| **usecase** | Actors, the system boundary, «include» and «extend» |
| **sitemap**, **mindmap** | A page tree (down, or right with `direction: "right"`); a mind map with one colour per branch |
| **architecture** | Tiers of services, databases and outside systems, with a key; the C4 model's colours with `notation: "c4"` |
| **screenflow** | The file's own screens as pictures, joined by what the user does; a line starts at the button whose prototype link leads on |

**Paste Mermaid** — a `flowchart`, `sequenceDiagram`, `stateDiagram` or `erDiagram` is read as it is (the first word sets the type), and anything it cannot draw comes back as a warning instead of being dropped.

**Warnings, not guesses** — the tool reports holes in the model itself: a decision with one answer, a step that leads nowhere, a table without a primary key, a gateway branch without a condition. The AI takes them back to you instead of inventing an answer.

<img src="assets/readme/style-tab.png" alt="The plugin's Diagram style tab: type picker, preview, five looks, customise options" width="360" align="right">

**The Diagram style tab** in the plugin window:

- **Type picker** — the preview shows a sample of the type in the current look. When your request does not name a type, the AI draws this one.
- **Five looks** — Clean, Mono, Pastel, Dark and High contrast. Every line and outline stands out from the background at 3 : 1 or more (WCAG 1.4.11).
- **Customise** — font, text size, corners, line weight, spacing, a colour per lane, and the colours that carry meaning (main path, error, warning).
- **Apply to selection** — redraws the selected diagram in the chosen look, or as the chosen type when the two hold the same things (userflow ↔ activity ↔ BPMN ↔ state, sitemap ↔ mind map).

```text
Draw the checkout as a BPMN diagram: the customer and the shop are separate
pools, the warehouse is a lane in the shop. Ask me about anything unclear.
```

```text
Here is our schema in Mermaid, draw it as an ERD in UML notation: <paste>
```

```text
Draw a screen flow of the sign-in screens in the "Auth" section, following
their prototype links.
```

<br clear="right">

---

## 🗂 Multiple files, multiple projects

All AI sessions and all Figma files share **one local bridge** on port 2000 — the first MCP server to start owns it, later ones join it automatically, and if the owner exits another session takes over within a second. Nothing to configure.

- **Several Figma files**: run the plugin in each file (its window shows *Connected · \<file name\>*). With more than one file connected, every tool accepts a `file` parameter (file name, case-insensitive), and `list_files` shows what's connected — so you can say things like *"copy the primary color from **Design System** into the CTA button in **Landing Page**"* in a single session. With one file connected, nothing changes.
- **Several code projects**: each AI session (one per project) reaches every connected file through the shared bridge. State which file you mean in the prompt and each session works with the right one.

## 🧠 Teach your AI what to export, and where

Exports follow the file extension the AI picks (`.svg` for vector, `.png`/`.jpg` for bitmap, with an optional 0.5–4x scale). It decides based on what you ask — so put your preferences in the project rules file once, and stop repeating yourself:

| AI tool | Rules file |
|---|---|
| Claude CLI / Claude Desktop | `CLAUDE.md` |
| Codex / opencode | `AGENTS.md` |
| Cursor | `.cursorrules` |
| VS Code Copilot | `.github/copilot-instructions.md` |
| Windsurf | `.windsurfrules` |

> **📋 Copy-paste rules** (adjust paths — this fits Next.js):

```markdown
## Figma asset rules
- Icons: SVG into public/icons/. Images: PNG into public/images/.
- File names: kebab-case English (arrow-left.svg, hero-banner.png).
- Read design tokens with get_variable_defs; map them to our theme config.
- After building a screen, screenshot and fix issues before finishing.
```

## 🔧 Troubleshooting

| Problem | Fix |
|---|---|
| ❌ "no Figma plugin is connected" | Open the plugin in Figma Desktop (**Plugins → Development → Figma MCP Console**) and keep its window open — in every file you want the AI to touch |
| 🕐 Plugin says "Searching for MCP server…" | Normal before your AI client connects — the server starts automatically with it. If it never connects, click the status line to retry, or restart your AI client |
| 🗂 "N Figma files are connected; pass the file parameter" | More than one plugin window is open — tell the AI which file you mean (or close the extra plugin windows) |
| 🚫 The MCP server doesn't appear in your AI tool | Check Node.js 18+ is installed (`node -v`) |
| 📁 Exported files end up in the wrong folder | Exports are written relative to where the server runs. Register it in the project-level config, or tell the AI an explicit export path |
| 🔤 Font errors when creating text | The Figma file uses a font not installed on your machine — the error message names it |
| 🔒 "… was blocked: read-only mode is on" | **Read-only** is ticked in that file's plugin window (it is, every time the plugin opens). Untick it if the edit is intended |
| ⚠ "Plugin outdated" / "the plugin … is outdated" | Re-import the plugin from the latest release's `plugin.zip` and run it again |
| ⚠ "Server outdated" | Restart your AI client, or update the version in its MCP config |
| 👁 The plugin will not run in a file | Figma runs plugins only for people who can edit the file. Duplicate it to your drafts, or copy the frames into a file you can edit |

## 🔢 Versions

- The **server** (npm) and the **plugin** (`plugin.zip`) are released together under one version. Use the plugin from the same release as the server; the plugin window warns when they differ.
- From 1.0, versions follow [semantic versioning](https://semver.org): a tool or parameter is removed or renamed, or a default changes what a call does, only in a new **major** version. New tools and new optional parameters come in **minor** versions; fixes in **patch** versions.
- A release that changes the plugin protocol says so under "Upgrading" in the [changelog](CHANGELOG.md); only those need the plugin re-imported.
- To stay on a known version, pin it in your MCP config: `figma-mcp-console@1.0.0` instead of `@latest`.

## 🛠 Contributing

Setup, how to add a tool, and the gotchas that cost time: **[CONTRIBUTING.md](CONTRIBUTING.md)**.

## 📄 License

[MIT](https://github.com/hoangann2000/figma-mcp-console/blob/main/LICENSE) — © [Hoang Le Thien An](https://github.com/hoangann2000)

> This is an independent community project, not affiliated with or endorsed by Figma, Inc. "Figma" is a trademark of Figma, Inc.
