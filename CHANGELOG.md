# Changelog

All notable changes to this project are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow
`npm/package.json`.

## [1.0.0] - 2026-12-15

### Upgrading

Re-import the Figma plugin: protocol 6 → 7.

### Added

- **Clone a web page** (`import_web`, and the plugin's new **Import web**
  tab):
  a page is opened in the Chrome installed on this computer, headless, at
  each width asked for (390, 768, 1280, 1440…), and drawn as editable layers: frames with fills, gradients, borders, corners
  and shadows; text in the nearest installed font (missing ones listed);
  pictures, SVG icons and form fields. Auto layout is used only where it puts
  every child exactly where the browser did, and then behaves like the page:
  a button hugs its words, a full-width child fills, a flex-grow child grows,
  space-between and centred rows stay so when resized, and positioned
  children (badges, glows) stay where they are, out of the flow. Parts that
  repeat (buttons, menu items, cards, icons) become components in a
  "Components" frame beside the page; every use is an instance with its own
  words and pictures, and a card made of buttons holds button instances.
  Components of one kind (the same button in two looks or sizes, the same
  icon in two colours) are variants of one set, named by what differs:
  Style (Filled Grey, Outline Blue, Gradient…), Size (Small, Large…) and
  Breakpoint. Links open their address in Present; a link or button that
  changes under the pointer (read with a forced :hover, past its
  transition) gets a State=Hover variant, shown while the pointer is on it.
  A canvas or video is photographed alone, so words over it are not drawn
  twice; a sharp ring shadow (0 0 0 1px) is drawn as the border it stands
  for; and a page font replaced by a stand-in further down its stack is named
  in the warnings. Layers are named after what
  they are (Button · Log in, Input · Email), not after generated classes. No
  AI work: the plugin's button runs it on its own. A page that sends its
  visitor to a sign-in, or shows a password form in place of its content,
  is not drawn: the tab, or the call, says it needs a sign-in (a /login or
  /signup page asked for by name is drawn). Blend modes and tiled textures
  are kept; parts wholly outside the page (other carousel slides, closed
  menus) and screen-reader-only text are left out. Pictures in formats Figma cannot open
  (WebP, AVIF) are converted by Chrome; pictures come from what the page
  itself loaded, so image hosts that refuse a second download still work.
  Sprites, `image-set()` backgrounds and drawn `::before`/`::after` (ticks,
  arrows) are photographed, and an address can be typed without `http://`.
  A closed `<details>` shows its question alone. A site's own name for a known
  font (`Shopify-Inter`, Next.js's `__Roboto_Mono_…`) finds that font, and a
  font that stands in for another keeps each line's length.
  Round gradients, colours that fade to nothing, icons from a sprite and the
  words inside web components are drawn as the page shows them.
  HTML files on your computer can be imported: type a path, choose up to 10
  pages with their CSS and pictures, or drop them or their folder on the tab;
  all are read side by side and drawn in one go, side by side.
- Import web: a link to another page drawn in the same go leads to its frame in
  Present; other links open their address, with or without components. A
  userflow diagram of the pages (or of a recorded flow) can be drawn under
  them. An × clears the field. The tab is laid out more compactly.
- **An AI can walk a flow itself** (`record_flow`): it opens the site in the
  Record a flow window, is told what can be pressed on each page, presses
  and types there by number, and the flow is drawn as when a person records
  it. It never types a password (you sign in yourself in the window), and is
  told not to press what saves, sends or deletes unless asked.
- Record a flow: the screens are laid out in one row in the order reached,
  their states under them, the arrows in the gaps and above the row; a long
  page no longer pushes the rest far down. Closing Chrome keeps what was
  captured, drawn when Finish and draw is pressed.
- Record a flow: a page's style sheets keep their order in the copy read
  from, so @layers (Tailwind with Ant Design) cascade as on the page: fields
  and buttons keep their borders and rounded corners.
- Record a flow: a press on a picture-only link (a product photo, a logo) is
  named by the picture's alt text, and a press on a screen first copied while
  its styles were still loading is known, so its arrow is drawn with its name.
- Import web: what is fixed on the screen (a sticky chat button, a side bar)
  is fixed when scrolling in Present, as on the page. The flow diagram is an
  option of Record a flow only; Draw page offers components alone. A diagram's
  frame is as wide as its title.
- Import web: an icon cut out by a CSS mask is photographed, not drawn as a
  solid square.
- Record a flow: the bar in Chrome shows a recording dot and the count, its
  buttons have icons, and it can be dragged out of the way by its left end. Components of repeated parts are made
  only when the tab's checkbox asks for them (the AI tool still makes them by
  default).
- **Record a flow** (the plugin's **Import web** tab): opens a Chrome window
  you drive yourself, so pages behind a sign-in, open menus and dialogs can be
  captured too. Just use the site: each screen you reach is added by itself
  once it has loaded, typing updates the screen you type on, and coming back to
  a screen links to it instead of adding it twice. The page is copied and read
  in a hidden Chrome, so the one you are using does not flicker. Leave out the steps you do
  not want, or press Capture (Alt+S) for what only shows under the pointer.
  Finish draws a flow on a page of its own: the way on runs right, another way
  starts a row below, and a menu, dialog or error stands under the screen it
  belongs to (02.1, 02.2). What you pressed has an arrow that says so to the
  screen it led to, and is linked to it, ready for Present. The window has a profile of its own,
  deleted when the recording ends: nothing is read from your own Chrome, and
  no sign-in is kept.
- ERD: a cardinality label such as `1 : N` or `0..1 : 1..N` is drawn as
  crow's feet at the two ends of the line; any further words stay written.
- State and ERD diagrams: drag a box and the lines that meet it are redrawn to
  follow, while the plugin window is open.
- Plugin window: drag the bottom-right corner to resize it; double-click the corner to fit the content again. The size is remembered.
- Diagram style tab, tidied: presets are one row of swatches, the customise
  options are folded away until opened, the action stays at the bottom of
  the tab, and the footer stays at the bottom of the window at any size.
- Diagram style tab: a **Diagram type** picker. The preview shows a sample of
  the chosen type in the current look, and **Apply to selection** redraws a
  selected diagram as that type when the two hold the same things. **Apply
  to selection** is greyed out until a diagram is selected on the canvas.
- `list_files` reports `diagram_type`, the type picked in the Diagram style
  tab, and `create_diagram` draws that type when the request does not name
  one; a type the request names wins.
- `update_diagram` takes `type` to redraw a diagram as another type that holds
  the same things: userflow, activity, bpmn and state convert into each other,
  as do sitemap and mindmap. **Apply to selection** in the style tab does the
  same with the type shown there.
- **Mermaid for more types**: `create_diagram` and `update_diagram` read a
  pasted `sequenceDiagram`, `stateDiagram` and `erDiagram` as well as a
  flowchart, and the first word sets the type. Participants and actors,
  answers (`-->>`), `[*]` starts and ends, `state "…" as`, entity attributes
  with `PK` / `FK`, and crow's-foot relations (`||--o{`) are drawn; what is
  not drawn (notes, the states inside a composite one) comes back as a
  warning.
- **Notations**: `notation` on `create_diagram` and `update_diagram`. An ERD
  can be drawn with crow's feet (the default) or in `uml` (the multiplicity
  written at each end: `1`, `0..1`, `1..*`, `0..*`). An architecture diagram can be drawn in the C4 model's colours
  (`c4`): people dark blue, the system's parts blue, outside systems grey,
  white words, dashed relationships, and a matching key.
- **BPMN event triggers**: `trigger` on a start, intermediate event or end
  draws what sets it off inside its circle: an envelope (`message`), a clock
  (`timer`), a lightning bolt (`error`) or a triangle (`signal`), filled on
  an end, which throws. A timer cannot end a process, nor an error start one.
- Sequence: `kind: "async"` (Mermaid `-)`) is a message the sender does not
  wait on, drawn with an open arrowhead as UML draws it.
- ERD: `kind: "non-identifying"` (Mermaid `..`) is drawn dashed, as ERwin and
  MySQL Workbench draw a relation that is not part of the child's key.
- Diagram style tab: **Lanes: By lane** gives each lane of an activity or
  BPMN diagram a colour of its own, so whose step it is shows at a glance.
- A sitemap grows to the right with `direction: "right"`: parents on the
  left, children on the right.
- Screen flow: a line to the next screen starts at the button whose
  prototype link leads there, ringed on the picture.
- **Screen flow** (`type: "screenflow"`): the file's own screens, drawn as
  pictures left to right (a phone screen 200 wide, a wide one 280), joined by
  what the user does to get from one to the next. Each node's `screen` is a frame id, and the frame's name is the label
  unless one is given. A tall page shows its top part; a screen that cannot
  be found is drawn blank and reported. `update_diagram` takes fresh pictures.
- **Sequence fragments**: `fragments` puts a UML frame round a run of
  messages, named by its operator (`alt` with `else` cases, `opt`, `loop`,
  `par`, `break`, `critical`) and its guard. Fragments nest. Mermaid's `alt`,
  `opt`, `loop`, `par`, `break` and `critical` blocks are read into them.
  `update_diagram` takes `fragments` to replace them; `[]` removes them.
- In lanes and tiers, an arrow that skips a column or a tier goes round the
  boxes in between instead of across them: along the edge of a lane, under a
  row, or through the nearest gap.
- **BPMN pools**: lanes sit inside a pool, its name read upwards in a band
  on the left. A node's `pool` names the party whose process it is; an edge
  between two pools is drawn as a message flow, dashed from a small open
  circle to an open arrowhead, across the space between them, and each
  pool's own flow is checked on its own.
- **Mind map branches in colour**: each branch from the middle has its own
  colour, its lines and boxes too, at 3 : 1 or more against the background.
  The mono look keeps them grey.
- **Flows run top to bottom.** userflow and activity without lanes are
  drawn downwards by default, so a chain of checks stays one column wide
  instead of one very long row; `direction: "right"` gives the old
  left-to-right drawing, which stays the default for erd and state. A Mermaid
  flowchart keeps its own direction (`LR`, `TD`). `update_diagram` takes
  `direction` too.
- **`get_diagram_guide`**: what to find out, and what to ask the user instead
  of inventing, before drawing each type. The first `create_diagram` of a
  type in a session returns that guide instead of drawing.
- **Ten more diagram types** for `create_diagram`, chosen with `type`:
  `activity` (with lanes), `bpmn`, `state`, `erd`, `sequence`, `usecase`,
  `sitemap`, `mindmap`, `architecture` and `screenflow`.
  They take the same `nodes` and `edges` as a userflow, with a few more
  fields per node (`group`, `note`, `fields`, `pool`, `screen`), are
  drawn in the look chosen in the Diagram style tab, and work with
  `get_diagram` and `update_diagram`. Each node is one group of layers.
  Wording retyped on the canvas (a name, a column, a lane, a line's label,
  the title) is read back by `get_diagram` and kept by `update_diagram`.
- **`create_diagram`** draws a whole userflow in one call. The caller lists the
  steps (`start`, `end`, `step`, `decision`) and the arrows between them, with
  no positions, or passes a Mermaid flowchart (`mermaid`). The tool lays the
  flow out left to right, routes the arrows at right angles through the gaps
  between columns so none crosses a box, and draws it as ordinary editable
  layers in one frame beside the page's content:
  - a step can carry a `tone` (`main`, `error`, `warning`), shown by its
    colour; an arrow into an error step takes the error colour;
  - an arrow that goes back to an earlier step is found by the tool and drawn
    dashed, around the bottom; one that skips columns goes over the top;
  - the branches of a decision leave from the diamond's tips, and arrows to
    the next column are drawn straight wherever the two boxes allow;
  - the result carries `warnings` about the flow itself: a decision with one
    way out or an unlabelled branch, a step that leads nowhere or cannot be
    reached, no start, no end, and any Mermaid line that could not be read.
- **`get_diagram`** returns the flow behind such a frame, including wording
  the user retyped on the canvas.
- **`update_diagram`** changes a drawn flow and redraws it in the same frame
  and place: pass only the steps and arrows to add, change or remove. Wording
  retyped on the canvas is kept; positions moved by hand are not.

- **Diagram styles.** A diagram is drawn in one of five looks (`clean`,
  `mono`, `pastel`, `dark`, `contrast`): the one the caller names in `style`,
  else the one saved in `settings.json` in the user's config folder (the
  desktop app writes it), else `clean`. A diagram keeps its look through
  `update_diagram` until another is passed. `figma-mcp -styles` prints the
  styles as JSON.
- **Diagram style tab in the plugin window.** The window now has two tabs,
  Connection (what it showed before) and Diagram style: pick one of the five
  presets and, on top of it, the font, text size, corners, line weight,
  spacing and the colour of each meaning (main path, error, warning,
  decision, normal step), with a preview that follows. The choice is kept per
  user on this computer and used for every new diagram unless the caller
  names a `style`; "Apply to selected diagram" redraws a drawn one in it.
  A style saved by the desktop app is now only the fallback when nothing is
  picked here.
- **Japanese labels.** A diagram whose labels contain kana or kanji is
  written in a Japanese font Figma has (Noto Sans JP first) unless a font was
  picked in the style tab; weights are matched to what the family offers.
- **English / Vietnamese** switch in the window's footer, English by default,
  kept per user. It changes the window and the notice Figma shows when
  Read-only blocks the AI; errors returned to the AI stay English.
- **For the desktop app.** The session that owns the bridge answers
  `GET /status` on the bridge port (local programs only, as with `/peer`)
  with the connected files and the number of sessions, and every diagram
  drawn or changed is appended to `history.jsonl` in the user's config folder.

- **ERD lines meet their columns.** A relation leaves the key of one table
  and meets the column of the other that points back at it
  (`users.id` → `orders.user_id`), also when a box is dragged; a table nothing
  leads into stands next to the table it joins instead of in the first
  column, so its line no longer goes over the top.
- **Warnings for more types.** `create_diagram` and `update_diagram` report
  holes in the model of activity, bpmn, state, erd and usecase diagrams too:
  a table with no primary key, a relation with no cardinality, a gateway
  branch with no condition, a parallel gateway waiting for branches of an
  exclusive one (the process would stop there), a state nothing leaves, a
  use case nobody starts.

- **BPMN as the specification draws it**: line only, no colour of its own
  (BPMN 2.0 prescribes none): a start event a thin circle, an intermediate
  one a double circle, an end event a thick one, gateways a diamond with
  their marker; colour only where the caller gives a tone. A task done by a
  person is kind `user`, by software `service`, and one that sends or waits
  for a message `send` or `receive`, each with its mark; a task's `note` is a
  second line under its name. A line into another lane leaves or enters a
  gateway by its top or bottom tip, and a gateway's question sits above it,
  clear of the lines.
- **Sequence diagrams show activation**: a participant is drawn busy from the
  call it gets until its reply (a white bar, as UML has it), and messages
  start and end at that bar.
- **Each type keeps its standard shapes**, whatever look is picked: a
  flowchart process is a rectangle (ISO 5807), a UML state or action a
  rounded rectangle, a BPMN task rounded, an ERD table, a lifeline head and
  a sitemap page near square. Corners picked in the style tab still win, and
  the tab shows the type's own as the default.
- **UML arrowheads**: state transitions, activity flows, replies and
  «include» / «extend» end in an open arrowhead; flowchart and BPMN sequence
  flows keep the filled one. Include and extend are written in guillemets.
- Activity diagrams start at a filled dot and end at a bullseye, as UML
  draws them: with lanes the name sits underneath, without lanes beside it on
  the side no line uses, so lines meet the dot itself.
- A line that skips columns to a box lower than where it starts goes under
  the boxes instead of over them, so it no longer comes down through the
  lines into the boxes above it (a state diagram's "cancel" crossed "ship").
- A use case diagram's system box carries the system's name at its top
  left; an architecture diagram has a key of the kinds of part it shows (C4
  asks for one on every diagram).
- **The five looks, reworked for accessibility**: Clean and Dark follow
  GitHub Primer, Pastel Tailwind's 100 fills with 600 strokes, High contrast
  black on white with Okabe–Ito accents (safe for colour-blind readers), Mono
  greys only. Each uses colour for meaning alone (main path, error, warning)
  with at most four hues; decisions and ordinary steps stay neutral; every
  line and outline reaches 3 : 1 against the background.

### Changed

- **Lines are square and darker.** Every bend is a right angle (mind maps
  keep their curves), lines are a darker grey in the clean, pastel and dark
  looks, and the Yes / No on a line is written in the title colour.
- **A decision's first branch goes straight on.** Of a decision's two
  branches, the one listed first leaves from the far tip in a straight line
  to a box set level with the decision, and the other turns off at a side
  tip with a single bend, instead of both turning with a jog.
- State diagrams run left to right by default.

### Fixed

- Architecture: a tier's name moves to the right when a line passes where it
  stood, instead of being crossed.
- The BPMN sample joined the two branches of an exclusive gateway with a
  parallel one, which BPMN reads as waiting forever; it joins them with an
  exclusive gateway now. The ERD sample's join table has a primary key.
- Style tab preview: wrapped text breaks between words, not inside one.
- A line's label is no longer hidden under a box drawn before it: each
  box's layers are grouped where they were drawn, not on top. Two
  «include» / «extend» lines around the same side of a use case diagram each
  get their own lane instead of running on top of each other.
- Pastel look: the start dot and end bullseye of state and activity
  diagrams are drawn in the dark green of its start outline; its pale fill
  left them nearly invisible.
- A diagram that `update_diagram` redraws bigger pushes what stood beside it
  to the right, and what stood under it down, by as much as it grew, instead
  of covering it.
- `create_diagram` with no `type` draws the type picked in the Diagram style
  tab even through a server too old to report `diagram_type`, and its result
  gives the frame's real position instead of `0, 0`.
- Diagram colours: every line, outline and box edge in the five looks now
  stands out from the background at 3 : 1 or more (WCAG 1.4.11); pastel
  outlines and the dashed way-back line were the faintest. A decision is
  drawn in neutral colours, so its diamond no longer looks like a warning
  step; colour is left to meaning (main path, error, warning).
- Diagram style tab: the userflow preview draws arrowheads and labels the
  decision's branches Yes and No, as a real diagram does.
- Diagram style tab: after a selected diagram is deselected, the tab shows the
  diagram type you picked again, instead of keeping the deselected diagram's
  type while `list_files` still reported your pick.

## [0.10.1] - 2026-11-22

No plugin protocol change, but the plugin code changed: re-import it to get
this.

### Fixed

- The plugin window no longer scrolls as a whole, with a second scrollbar next
  to the activity log's own, when a selection and the open log together are
  taller than the window's 640 px limit: the log gets shorter instead.

## [0.10.0] - 2026-11-22

No plugin protocol change, but the plugin code changed: re-import it to get
these.

### Changed

- **New plugin window.** 320 px wide, larger type, one heading per block:
  - the header shows the file, the open page and the state in one word
    (Connected, Editing while a write runs, Searching, Outdated), with a
    button to collapse the window to that header;
  - Read-only is a switch with a line saying what it means;
  - when Read-only blocks the AI, the window says which command and offers
    "Allow edits"; a version mismatch names the side to update and links to
    the latest plugin;
  - selected layers and the activity log are lists of rows, the log in plain
    words with the layer's name, 20 entries deep;
  - it follows Figma's light or dark theme, and a button in the footer
    switches it by hand; the choice is kept.
- `set_auto_layout` takes `node_ids` like the other `set_*` tools, so a list
  of frames gets the same layout in one call. `node_id` works as before.
- **`audit_design` touch targets** (`min_touch`): the outermost control is the
  tap target, so icons inside a button or menu item are no longer candidates;
  icons that act on their own (close, trash, edit, eye, copy, calendar, …)
  now are, unless a wrapper of the required size holds only that icon. Each
  finding says why the layer counts (`because`: prototype link, name, action
  icon). On a real password screen this reports the two 20 px eye icons and
  none of the decorative ticks.
- **`audit_design` `measure_text`**: measures fixed-size text exactly by
  letting a copy grow to the height it needs, then removing the copy in the
  same step. It is a write, so it only runs with Read-only off; otherwise the
  estimate is used and the result says so.

## [0.9.0] - 2026-11-21

### Upgrading from 0.8.x

Re-import the Figma plugin: protocol 5 → 6.

### Added

- **`set_layout_child`** — how layers size and sit in their parent: `FILL` /
  `HUG` / `FIXED` per axis, min and max sizes, `ABSOLUTE` positioning inside
  auto layout, and constraints for frames without it. Until now the AI could
  build auto layout but not make a child stretch with it. Errors say why a
  value does not apply (FILL without an auto-layout parent, HUG on a shape).
- **`set_node_properties`** — visibility, opacity, rotation, lock, and a
  frame's clipping.
- `set_auto_layout`: `layout_wrap` and `counter_axis_spacing` for rows that wrap.
- **`create_section`**, placed in free space when no position is given.
- **`update_style`** and **`remove_styles`**: edit a style's name,
  description, color, font or effects in place, or delete it.
- `set_text_properties`: `text_decoration` (underline, strikethrough) and
  `text_case`.
- `set_node_properties`: `description` for components and component sets.
- Tool count: 65 → 70.

## [0.8.1] - 2026-11-21

No plugin re-import needed: the protocol is unchanged.

### Security

- Paths the tools read or write (`download_assets`, `out`, `import_tokens`,
  `import_image`, `diff_design` baselines) are now checked after resolving
  symlinks: a symlinked folder or file inside the project that points outside
  it is refused. Before, only the path's text was checked.

## [0.8.0] - 2026-11-21

### Upgrading from 0.7.x

Re-import the Figma plugin: protocol 4 → 5, for the page tools.
`import_image` now fetches only public `https` URLs (see Security).

### Added

- **`create_page`**, **`rename_page`**, **`remove_page`**. Removing the open
  page opens its neighbour first; the file's only page cannot be removed. All
  three are writes, so Read-only blocks them; `list_pages` and
  `set_current_page` still work while it is on.
- Figma's "Unable to establish connection to Figma … check your internet
  connection" now comes with what it usually means: data for a page not yet
  opened in this session, or a node id that does not exist.
- README: Read-only, the design checks, token sync, icons, updating the
  plugin, and troubleshooting rows for "blocked: read-only", "Plugin
  outdated", "Server outdated" and files you cannot edit.

### Changed

- Tool definitions are about 1,250 tokens smaller: the `file` parameter,
  repeated in 61 tools, has a shorter description.
- CI and release use `actions/checkout@v7`, `setup-go@v7`, `setup-node@v7`
  (Node 24); the release job never restores a package cache.

### Security

- **`import_image` fetches only public `https` addresses.** `http://` URLs,
  this machine, private and link-local networks (including cloud metadata at
  169.254.169.254) and carrier-grade NAT are refused where the connection is
  made, so a redirect or a DNS name pointing inward is refused too;
  redirects are limited to 5 and must stay on https; proxy settings from the
  environment are ignored. The AI chooses the URL, and text it reads (a spec,
  a design) could otherwise steer the server at local services.

### Tests

- Plugin tests now cover prototype links, variant layout, variable binding,
  `find_nodes` filters, component properties, the page tools, Read-only on
  them, and the new error hint; each was checked to fail when the code it
  covers is broken.
- Tool count: 62 → 65.

## [0.7.0] - 2026-11-21

### Upgrading from 0.6.x

Re-import the Figma plugin: protocol 3 → 4. An 0.6 plugin keeps working for
everything it knew; SVG import and the two `remove_*` tools need the new one,
and errors from the old one say so.

### Added

- **`import_tokens`** — creates or updates variables from CSS custom properties
  (`:root` = default mode, `[data-theme="x"]` or `.x` = mode x) or a
  design-tokens JSON tree. It reads what `export_tokens` writes, so the two
  keep code and Figma in sync: variables are matched by name or by the CSS
  name `export_tokens` gave them and updated in place, equal values are left
  alone (a second run changes nothing), and `var(--x)` / `{a.b}` become
  aliases, also to variables created in the same run. Colors become COLOR,
  numbers and `px` FLOAT, `true`/`false` BOOLEAN, anything else STRING.
  Missing modes are added; when the Figma plan allows fewer modes, those values
  are skipped and listed. `dry_run` reports the plan without writing. All
  writes go out as one `batch`.
- **`remove_variables`** and **`remove_variable_collection`**. Nodes bound to
  a removed variable are detached and keep the value they showed.
- **`import_image` takes SVG**: it becomes editable vector layers (Figma's
  image fills take only PNG, JPG and GIF), scaled proportionally to
  `width`/`height` with stroke widths kept in proportion, and `color`
  recolors every solid fill and stroke. The tool description points at icon
  libraries by URL with a pinned version, e.g.
  `https://unpkg.com/lucide-static@<version>/icons/<name>.svg`, after checking
  the file's own icon components first.

### Notes

- Tool count: 59 → 62.

## [0.6.0] - 2026-11-21

### Upgrading from 0.5.x

**Re-import the Figma plugin** from this release's `plugin.zip` (or
`npx figma-mcp-console install-plugin`), then run it again in every file.
The server and plugin protocol went from 1 to 3. An old plugin still connects
and the tools it knew keep working, but the 13 commands added since 0.5.4
answer `unknown command`; the server now adds a "re-import the plugin" hint
to those errors so the AI can tell you what to do.

The plugin now opens with **Read-only ticked**: untick it in the plugin
window before asking the AI to change a design.

### Added

- **Read-only switch** in the plugin window, on every time it opens: while
  ticked, every command that would change the file is refused and Figma shows
  a notice. `list_files` reports `read_only` per file.
- **`diff_design`** — what changed in a frame since a snapshot (a project file,
  or a checkpoint the user saves from the plugin window): layers added,
  removed, or changed in text, color, size, position, font, padding,
  visibility or component state.
- **`get_component_states`** — every component used in a frame, the states its
  variants define, the state each instance is in, and hand-made overrides.
- **Pages:** `list_pages`, `set_current_page`; `find_nodes` takes `page` and
  names the scope it searched.
- **Bulk editing:** `node_ids[]` on every mutating tool, with `{ok, ids}`
  results unless `verbose`; `rename_nodes`, `set_text_properties`.
- **Components:** `combine_as_variants` (lays variants out and sizes the set),
  `add_component_property`, `set_instance_properties`.
- **Prototyping:** `set_prototype_links`, `get_prototype_links`,
  `set_flow_starting_point`.
- `get_design_context`: `compact` (hex colors, defaults omitted), `out` to save
  to a file, `visible_only`, and the variable/style names behind values,
  annotations, variant values and mixed-style text runs.
- `find_nodes` filters on fill, font size and font style and returns chosen
  `fields`; `get_screenshot` reports the scale it applied and takes
  `max_dimension`; `get_selection` returns figma.com links.
- **`audit_design`** — checks a frame and returns only the findings, so the AI
  verifies its work with data instead of reading a screenshot:
  - `clipped` / `hidden_by_clip`: layers cut off or fully hidden by a clipping ancestor
  - `overflows_parent`: layers sticking out of a parent that does not clip
  - `text_overflows_box` / `text_truncated`: text spilling out of, or cut short in, a fixed-size box
  - `low_contrast`: text below WCAG AA (4.5:1, or 3:1 for large text), measured
    against the fill actually behind it (an ancestor, or a sibling drawn underneath)
  - `small_touch_target`: controls smaller than `min_touch` (opt-in, e.g. 44 for mobile)

  It is a read: it never changes the file and works while Read-only is ticked.
  Overflow under 1 px is ignored, and layout inside instances is not checked
  (it belongs to the main component; the result counts those layers under
  `layoutNotChecked`). Contrast and touch size are still checked there. Both
  rules came from a run on a real admin-UI file, where every layout finding was
  0.5 px of icon-vector noise inside instances. Text inside an instance whose
  variant marks it disabled (`State=Disabled`, `Style=Disable`, `Disabled=true`)
  is skipped for contrast, as WCAG exempts inactive controls, and counted under
  `contrastSkippedDisabled`.
  Text on an image, gradient or translucent fill cannot be measured and is
  counted under `contrastNotMeasured` rather than guessed.
- **`batch`** — runs several commands in one call. `"$N"` in an argument stands
  for the id of the node op N created, so a frame and its contents fit in one
  batch. Each op reports its own result or error; a failure does not stop or
  undo the others unless `stop_on_error` is set. `get_screenshot`,
  `download_assets` and `import_image` are refused inside a batch. A batch
  counts as a write and is blocked whole while Read-only is ticked.
- **`export_tokens`** — exports the file's variables as CSS custom properties
  (default mode under `:root`, other modes under `[data-theme="<mode>"]`) or as
  a W3C design-tokens JSON tree, with aliases kept as references. `out` saves
  the result into the project. Numbers are exported without units.
- `create_frame`: `x` and `y` are now optional. A top-level frame created
  without them is placed 100 px to the right of the existing content instead
  of at 0,0 on top of it.
- `design_workflow` prompt: uses `batch`, free-space placement, and
  `audit_design` before the screenshot step.
- The plugin reports its protocol when it connects. Errors from a plugin older
  than the server end with a hint to re-import it, instead of a bare
  `unknown command`.
- Releases publish to npm from CI (`release.yml`, npm Trusted Publishing over
  OIDC) when a `vX.Y.Z` tag on `main` is pushed; the GitHub Release notes are
  taken from this file.

### Changed

- Commands run one at a time per Figma file; the wait for a turn does not count
  against a call's timeout, and timeout and disconnect errors say how to recover.
- `/ws` rejects connections from web pages (by `Origin`), and `/peer` rejects
  any request carrying an `Origin`, so a browser tab cannot drive Figma.
- **`create_frame` no longer fills nested frames white.** A frame created
  inside another frame, component or group now has no fill unless `fill_color`
  is given; top-level frames (on a page or section) are still white. Layout
  wrappers were turning into white slabs over the design. To get the old
  behaviour pass `fill_color: "#FFFFFF"`.
- `create_rectangle` / `create_ellipse`: `x` and `y` default to 0 when omitted
  (they were required).

### Notes

- Tool count: 44 in 0.5.4 → 59.
- Considered and left out: merging the `create_*` / `set_*` tools into fewer,
  larger ones (breaks every existing prompt), arbitrary script execution
  (`run_script` was tried on `dev` and removed before release), and a token on
  `/peer` (same-user processes could read it anyway; browsers are refused by
  the Origin check).
