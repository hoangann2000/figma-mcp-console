# Figma MCP Console

[![npm](https://img.shields.io/npm/v/figma-mcp-console?color=cb3837&logo=npm)](https://www.npmjs.com/package/figma-mcp-console)
[![MCP](https://img.shields.io/badge/MCP-Compatible-blue)](https://modelcontextprotocol.io/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://github.com/hoangann2000/figma-mcp-console/blob/main/LICENSE)

> **Let your AI assistant read and design in Figma — no API token, no rate limits.**
> Works with Claude Code · Claude Desktop · Codex · VS Code · Cursor · Antigravity · any MCP client.

## ✨ What it does

| | |
|---|---|
| 🖥️ **Figma → code** | Paste a frame's link; the AI builds that screen in your project, with the design's own icons and images |
| 🎨 **Requirement → Figma** | Describe a screen; the AI draws it, screenshots it and fixes what is off |
| 🗺️ **Diagrams** | 11 kinds (userflow, BPMN, ERD, sequence, C4…) in their standard notation, as editable layers. [↓](#-diagrams) |
| 🧬 **Web → Figma** | Draw a web page as editable layers, or record a flow through a site as screens joined by arrows. [↓](#-web--figma) |
| 🔁 **Design tokens** | Figma variables to CSS or JSON, and back |
| ✅ **Checks** | Cut-off text, low contrast, small tap targets; what changed since a checkpoint |
| 🔒 **Read-only by default** | The AI only reads until you untick **Read-only** in the plugin |

---

## ⚡ Quick start

You need [Node.js](https://nodejs.org) 18+ and the **Figma Desktop** app (the web app cannot run development plugins).

### 1. Add the server to your AI tool

`npx` downloads and runs it; nothing to install. Pick your tool:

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

### 2. Install the Figma plugin

1. Download **[plugin.zip](https://github.com/hoangann2000/figma-mcp-console/releases/latest)** and unzip it (or run `npx figma-mcp-console install-plugin`, which saves it and opens the folder).
2. Figma Desktop: **Plugins → Development → Import plugin from manifest…** → pick `manifest.json`. Once.
3. Run **Plugins → Development → Figma MCP Console** and keep its window open. 🟢 = connected.
4. Untick **Read-only** when you want the AI to change the file.

Working in several files? Run the plugin in each one; the AI picks the file you name.

### 3. Try it

```text
Implement this Figma frame in our project: <link>. Export its icons and images,
then screenshot the frame and compare.
```

```text
Design a pricing page in Figma at 1440: three plans and an FAQ. Use auto layout,
then screenshot it and fix what is off.
```

```text
Draw the sign-up userflow from this spec: <spec>. Ask me what it does not say.
```

> 🔄 **Updating:** after updating the server, re-import the plugin from the same release's `plugin.zip`. The plugin window says *Plugin outdated* or *Server outdated* when they differ.

---

## 🧭 Plugin or prompt

Every feature can be asked for in plain words. Some also have a button in the plugin window, which needs no AI and spends no tokens.

| To… | In the plugin | Or ask the AI |
|---|---|---|
| Draw a web page | **Import web** → address or HTML files → **Draw page** | *"Draw https://… in Figma at 1440 and 390"* |
| Record a flow | **Import web** → address → **Record flow** → use the site → **Finish and draw** | *"Walk the sign-up flow of https://… and draw it"* |
| Draw a diagram | **Diagram style**: pick the type and look the AI uses | *"Draw the checkout as a userflow"* |
| Restyle a diagram | Select it → **Diagram style** → **Apply to selection** | *"Redraw the selected diagram in the Dark look"* |
| Build a screen in code | Select a frame → **Copy link** | *"Implement this frame: \<link\>"* |
| Export icons | Select them → **Copy SVG** | *"Export the icons in this frame into public/icons"* |
| See what changed | Select a frame → **Save checkpoint**, later **What changed?** | *"What changed in Checkout since the checkpoint?"* |
| Check a design | — | *"Run audit_design on Home and fix what it finds"* |
| Sync tokens | — | *"Export our Figma variables to src/tokens.css"* · *"Import src/tokens.json into Figma"* |
| Edit in bulk | — | *"Rename the layers in this page after their text"* |

The activity log at the bottom of the plugin window shows every command the AI sent.

---

## 🧬 Web → Figma

Uses the **Google Chrome** on your computer. Your AI client must be running, as its server opens Chrome.

### Draw page

A page, `localhost`, or your own HTML files, drawn as frames, text, pictures and SVG icons with auto layout, at each width you pick. Tick **Components** to turn repeated parts (buttons, cards) into components with variants and hover states.

<p><img src="assets/readme/draw-page.png" alt="A book page drawn at 1440 and 390 wide, with its components beside it" width="100%"></p>

- **Plugin:** **Import web** tab → paste the address, or choose up to 10 HTML files with their CSS and pictures (or drop the folder) → pick **Widths** → **Draw page**.
- **Prompt:** *"Draw http://localhost:3000/pricing in Figma at 1440 and 390, with components."*

Links open in Present; a side bar or chat button that stays on screen while scrolling stays put in Present too. A page behind a sign-in needs **Record flow**.

### Record flow

Every screen you reach, in one row, joined by arrows naming what was pressed, linked for Present, with a userflow diagram beside it.

<p><img src="assets/readme/record-flow.png" alt="Three screens of a book shop in a row, arrows naming what was pressed, and the userflow diagram" width="100%"></p>

- **Plugin:** paste the address → **Record flow**. A Chrome window of its own opens: sign in there, then use the site; each screen is added by itself. **Capture now** (⌥S) keeps an open menu or a filled form; **Leave out step** drops one. Tick **Flow diagram**, then **Finish and draw**.
- **Prompt:** the AI walks the site in that window itself:

  ```text
  Open https://app.example.com/sessions; I will sign in. Then walk the flow that
  creates a session, up to the confirmation step, and draw it.
  ```

  It **never types a password** (you sign in yourself) and does not press what saves, sends, deletes or pays unless you asked for that step.

---

## 🗺 Diagrams

Describe it, paste a spec, or paste Mermaid. The AI asks what the source leaves out, then draws it as ordinary layers with right-angle lines; `update_diagram` changes it in place, keeping words you retyped on the canvas.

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

- **Mermaid:** `flowchart`, `sequenceDiagram`, `stateDiagram` and `erDiagram` are read as they are; lines it cannot draw come back as warnings.
- **Warnings, not guesses:** a decision with one answer, a step leading nowhere or a table without a key is reported, and the AI asks you instead of inventing.

<img src="assets/readme/style-tab.png" alt="The plugin's Diagram style tab: type picker, preview, five looks, customise options" width="320" align="right">

**Diagram style tab**

- **Type:** drawn when your request names none.
- **Look:** Clean, Mono, Pastel, Dark or High contrast, all meeting WCAG 3 : 1 for lines.
- **Customise:** font, size, corners, line weight, spacing, colours.
- **Apply to selection:** redraws the selected diagram in that look, or as that type when it fits (userflow ↔ activity ↔ BPMN ↔ state, sitemap ↔ mind map).

```text
Draw the checkout as BPMN: the customer and the shop are separate pools,
the warehouse is a lane in the shop.
```

<br clear="right">

---

## 🧠 Tips

**Several files and projects.** All AI sessions and Figma files share one local bridge (port 2000); nothing to configure. With several files open, name the one you mean: *"copy the primary colour from **Design System** into the button in **Landing Page**"*.

**Tell the AI once where assets go**, in your project's rules file (`CLAUDE.md`, `AGENTS.md`, `.cursorrules`, `.github/copilot-instructions.md` or `.windsurfrules`):

```markdown
## Figma asset rules
- Icons: SVG into public/icons/. Images: PNG into public/images/.
- File names: kebab-case English (arrow-left.svg, hero-banner.png).
- Read design tokens with get_variable_defs; map them to our theme config.
- After building a screen, screenshot and fix issues before finishing.
```

---

## 🔧 Troubleshooting

| Problem | Fix |
|---|---|
| "no Figma plugin is connected" | Open the plugin in that file and keep its window open |
| Plugin says "Searching for MCP server…" | Start your AI client; click the status line to retry |
| "N Figma files are connected" | Name the file you mean, or close the other plugin windows |
| The server does not appear in your AI tool | Check Node.js 18+ (`node -v`) |
| Exported files land in the wrong folder | Register the server per project, or give the AI the path |
| Font errors | The file uses a font not installed here; the error names it |
| "… read-only mode is on" | Untick **Read-only** in the plugin window |
| "Plugin outdated" / "Server outdated" | Re-import `plugin.zip` from the same release / restart your AI client |
| The plugin will not run in a file | Figma runs plugins only for editors: duplicate the file to your drafts |
| Import web: "needs a sign-in" | Use **Record flow** and sign in in its window |

## 🔢 Versions

Server (npm) and plugin (`plugin.zip`) share one version; use them together. From 1.0, [semantic versioning](https://semver.org): removing or renaming a tool or parameter only in a **major** version. To stay on one version, use `figma-mcp-console@1.0.0` instead of `@latest`. Release notes: [CHANGELOG.md](CHANGELOG.md).

## 🛠 Contributing

See **[CONTRIBUTING.md](CONTRIBUTING.md)**.

## 📄 License

[MIT](https://github.com/hoangann2000/figma-mcp-console/blob/main/LICENSE) — © [Hoang Le Thien An](https://github.com/hoangann2000)

> An independent community project, not affiliated with or endorsed by Figma, Inc. "Figma" is a trademark of Figma, Inc.
