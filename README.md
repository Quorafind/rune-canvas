<p align="center">
  <img src="docs/logo.svg" alt="Rune Canvas Logo" width="96" />
</p>

<h1 align="center">Rune Canvas</h1>

<p align="center">
  <strong>English</strong> | <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <a href="https://github.com/Quorafind/rune-canvas/actions/workflows/ci.yml"><img src="https://github.com/Quorafind/rune-canvas/actions/workflows/ci.yml/badge.svg" alt="Obsidian Plugin CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT" /></a>
</p>

A high-performance infinite canvas built with **Rust 2024** and **Rune**, targeting **Obsidian (Desktop & Mobile)**, **Morz (Native SDK v1.30)**, **Web**, and **native Windows**.

- **Web & Obsidian**: Uses Rune WASM on a WebGPU surface (with automatic Rune CPU fallback) to render cards, groups, selection outlines, and Bézier connectors, paired with viewport virtualization and a WebGL2 image atlas that batches static images across video cards without breaking occlusion order.
- **Native Live Preview (Zero `iframe`)**: In Obsidian, Markdown cards mount Obsidian's native CodeMirror 6.18+ Live Preview directly without `iframe` overhead, backed by managed draft buffering and undo history.
- **Windows Native App**: Runs natively in a Rune desktop window with full Obsidian-style Live Preview rendering, configurable attachment lookup roots (`--root` / `--assets`), and native media playback.

![LaTeX formulas, Mermaid diagram, and cropped PDF pages on Rune Canvas](docs/embeds.png)

> Benchmarks & notes: [Obsidian Built-in Canvas Comparison](docs/paired-report.html) · [Test Methodology](docs/obdev-comparison.md) · [QA & Performance Bounds](docs/qa-03.md)

---

## Key Features

- **Bidirectional MindMap Side-Flip Drag, Responsive Zoom, Zen UI Toggle (`Ctrl+\`) & Unified Tabbed Settings Modal (All Platforms)**:
  - **Bidirectional MindMap (`BI`) Drag-to-Flip**: Drag any branch across its root in Bidirectional MindMap mode with live side-flip preview (`Ctrl/Cmd+Drag` to reparent/switch sides on the same root), atomic single-step undo, and side-preserving Tidy layout across Rust desktop, Web, Obsidian, and Morz.
  - **Responsive First-Order Zoom**: Upgraded camera zoom on both Rust desktop and Web/Obsidian/Morz to a crisp first-order exponential response (`rate = 44`) with zero-latency pinch/high-precision trackpad passthrough, widened wheel curve ceiling, and calibrated wheel sensitivity.
  - **Distraction-Free UI Toggle (`Ctrl+\` / `Cmd+\`)**: Instantly hide/restore all floating toolbars, mode pill, minimap, and panels (also supports Chinese `、` and `Backslash` key code), with a subtle corner restore button and automatic UI restore when invoking a panel.
  - **Unified Fixed-Height 5-Tab Settings Modal**: Quick Settings now opens as a centered, fixed-height 5-tab modal across all platforms — built with Obsidian's native `Modal` and `Setting` APIs (including visual theme preview cards) in Obsidian, matching Web, Morz, and native Rust desktop with zero height jump between tabs.
- **Native Multi-Tab Desktop, Tabbed Preferences & Cascading Submenus (All Platforms)**:
  - **Integrated Titlebar Multi-Tab Sessions (Desktop)**: Open multiple canvases in one native Rune window with O(1) active-slot tab switching, background autosave polling, path deduplication, middle-click close, and unsaved-close protection (`Ctrl+T` / `Ctrl+W`).
  - **Centered Tabbed Settings & Persistent Preferences**: Unified cross-platform preference persistence on desktop (format, autosave/blur/close-save, note folder rules, 8 themes, 5 grid textures, 8-way resize mode, group-delete contents, smart folder drop, and MindMap defaults) with expandable dropdown menus instead of blind click-cycling.
  - **Cascading Document & Context Submenus + File Reveal (`Ctrl+Shift+R`)**: Two/three-level floating document & context menus and partitioned selection sub-bars across desktop, Web, Obsidian, and Morz, with one-click file-manager reveal/open and clean path display/copy (stripping Windows `\\?\` verbatim prefixes).
  - **Snug MindMap Collapse Toggles & On-Demand Card Scrollbars**: Desktop MindMap collapse pills sit snug (`4 px`) against node edges with hover-bridge retention so moving the pointer to click never dismisses them; Obsidian, Web, and Morz cards strip spurious CM6/baker inline bottom padding so fitted cards never show false scrollbars, and overflowed cards keep scrollbars hidden until actively scrolling.
- **20,000-Card 60 FPS Performance Engine (All Platforms)**:
  - **WebGPU & Native Rust Desktop**: Far-zoom single-shape miniature card batching, sub-pixel micro-edge simplification, `1024`-grid edge spatial indexing with far-zoom SVG edge LOD, spatial viewport culling, on-demand visible Markdown parsing, and a 2× supersampled offscreen `MinimapCache` keeping 20,000-card boards at **52–60 FPS** (up from 0.26–7.9 FPS).
  - **Obsidian & Morz Lightweight GPU Canvas 2D Surface (`canvas2d-gpu`)**: A `< 4 KB` hardware-accelerated Canvas 2D surface keeps plugin bundles around `1.5 MiB` while enabling full far-zoom 0-DOM LOD and far-zoom edge LOD inside Obsidian and Morz.
  - **Obsidian Frozen CM6 HTML Snapshot + Offscreen LRU Cache**: A shared offscreen CodeMirror 6 Live Preview baker produces identical `.cm-editor` HTML snapshots (0 live CM6 instances while browsing) with a 1,200-card detached DOM LRU cache, zero-reflow `scrollTop` guarding, velocity-aware fresh card baking, and instant single-card live CM6 wakeup (`0.0 px` line-height shift).
  - **Virtualized Layers Panel (`Alt+L`)**: Fixed-row virtual scrolling on Web/Obsidian/Morz (opening 20k-node trees in ~70 ms with 99.9% fewer DOM elements) and paginated loading on Rust desktop.
- **Persistent Minimap & Zoom-In Performance Engine (All Platforms)**: An always-on Minimap opens by default via the leftmost button in the bottom-right zoom dock (click to collapse/expand, click to jump, drag to pan, wheel to zoom, with automatic selection-bar avoidance). Zooming in stays razor-sharp with zero `.rc-navigating` layer blur, snappy spring convergence (`rate=32`), single-step target-tier PDF crispness, pooled SVG edges, desktop edge/label viewport culling, and a uniform `512` spatial grid index across Web/Obsidian/Morz and Rust desktop.
- **8 Built-in Color Themes & 5 Canvas Background Textures**: Choose from 8 dual-mode (light/dark) palettes (`Default`, `Parchment`, `Morandi`, `Nord`, `Blueprint`, `Botanical`, `Sakura`, `Minimal`) globally or per canvas (`runeTheme`) without altering JSON Canvas `1`–`6` color values, and switch between 5 grid-aligned background textures (`dots`, `lines`, `blueprint`, `cross`, `ruled`) with softened contrast and matching PNG region capture export.
- **Smart Folder / Batch Drop, Auto-Link & Layout Optimizer**: Drop a vault folder or multiple files onto the canvas to choose filtered insertion (all notes / all images / all supported files) with configurable auto-arrange, auto-grouping, and wikilink auto-connecting via the Rust/WASM `smart_drop` obstacle-avoiding router; run **Optimize Layout** directly from the Arrange panel or commands to resolve overlaps and re-route edges cleanly around cards.
- **Configurable New Note Folder & Partitioned Selection Controls**: Configure where new notes are created (`obsidian-default`, `canvas-folder`, `canvas-subfolder` with `{canvas}`, or a fixed vault folder); choose 8-direction edge/corner free resize or bottom-right-only resize (`resizeMode`); enjoy a cleanly partitioned floating selection bar with flyout sub-bars, configurable group deletion (`deleteGroupContents`), and a dedicated Backlinks panel (`Alt+B`).
- **Layers Panel, Visibility & Persistent Group Folding**: Dedicated left-side Layers panel (`Alt+L`) with nested group/ink tree, search & filter pills, per-element hide persistence (`runeHidden` / `hidden`), and persistent group folding (`runeGroupFolded`) into a compact 40px header bar with wavy dashed cross-group proxy connectors.
- **Borderless Ink Grouping & Flexible Connectors**: Group/ungroup freehand ink strokes logically (`groupId`) without wrapping them in a visible Group box; double-click any connector to edit labels inline; customize 4 connector shapes (`curve` / `straight` / `elbow` / `wavy`) and 3 dash styles (`solid` / `dashed` / `dotted`) persisted in `runeStyle`.
- **Precision Interactions & Unified Modifier Algebra**: Center-axis snapping guides with midpoint dots, hover-to-reveal connection ports on unselected cards, `Shift / Ctrl(Cmd)` additive multi-select & toggle, `Alt` mid-marquee contain/intersect inversion, `Shift+Drag` orthogonal axis lock (and aspect-locked corner resize), `Alt+Drag` duplicate-on-drag (`Alt+Shift+Drag` orthogonal duplicate), `Ctrl/Cmd+Drag` proximity auto-linking, `Ctrl/Cmd+Shift+Drag` edge detaching, `Ctrl/Cmd+Alt+Drag` temporary snap bypass (and single-parent move without subtree in MindMap mode), 3-mode mouse wheel (`auto` / `zoom` / `pan`), 3-mode `Enter` key customization while editing cards, vault folder autocomplete on Save As, and Obsidian `editor-paste` attachment bridge.
- **MindMap Mode & Mode-Aware Shortcuts (All Platforms)**: Full native mind-mapping engine with 5 directions (`LR` / `RL` / `BI` / `TB` / `BT`), subtree collapse badges (`−` / `+N`, compatible with `node.collapsed`), automatic branch color inheritance, multi-level Markdown heading splitting (`#`–`######`), and Markdown outline export. In Free Canvas mode, `Enter` always edits the selected card, `Ctrl/Cmd+Shift+Arrows` always align edges, and `Tab` creates a linked child card; when MindMap mode (`Alt+M`) is enabled, dragging carries the downstream subtree by default, `Enter`/`Shift+Enter` creates siblings (or a child from a root), `Ctrl/Cmd+Shift+Arrows` creates directional children, alongside `Space` (tap) / `F2` edit, `Ctrl+Arrows` floating node, `Alt+Arrows` navigate, `Alt+Shift+Arrows` reorder, and `Ctrl+/` collapse subtree.
- **Canvas Power Kit (Rust/WASM `canvas-kit`)**: Full-board fuzzy search & jump (`Ctrl+F`), single-card folding (`runeFolded`), adaptive resize-to-fit & collision push-apart, 8-side wikilink auto-linking & quick connect (`Ctrl+Shift+K`), connected-edge focus highlight, and continuous color painting.
- **Nested Sub-Canvas Preview, Draft Return & Cross-Boundary Transfer**: Zoom up to **5 levels** deep into `.canvas` sub-boards with crisp `100%×100%` previews, progressive zoom-in preview hint (`Keep zooming to enter ↗`) with accidental-entry guard, draft-preserving return to parent canvases with cascaded save across modified sub-canvases, and direct card/stroke movement or copy across sub-canvas boundaries (`Ctrl/Cmd+Alt+Drag` to move with auto-save, `Ctrl/Cmd+Alt+Shift+Drag` to copy; long-press on touch).
- **Multi-Select Grab Cursors & Collision-Free Card Corners**: In Web, Obsidian, and Morz, hovering unselected/multi-selected cards (including floating Live Preview editors) shows a grab hand (`grab` / `grabbing` / `copy` on `Alt+Drag`), reserving the text I-beam solely for a single selected editable card; top-right action buttons cleanly yield to collapse chevrons and `.base` `YAML` badges across all card types.
- **Redesigned Workspace Chrome & Mobile Touch Gestures**: Independent top-center `[ Canvas | MindMap ]` mode capsule, 3-island floating bottom dock, plus full touch & stylus ergonomics — single-finger smooth pan on blank space or unselected cards, two-stage long-press to arm drag/marquee/menu, pinch-to-zoom with lazy pan handoff, two-finger tap undo, three-finger tap redo, and palm/pen rejection.
- **JSON Canvas & Excalidraw Interchange**: Open, edit, and save across `.canvas` ([JSON Canvas 1.0](https://jsoncanvas.org/spec/1.0/)), `.excalidraw`, and Obsidian `.excalidraw.md` (`json` and LZ-String `compressed-json` fences), preserving YAML frontmatter, surrounding notes, element links, and custom metadata.
- **Rich Embeds & Offline Rendering**: Double-click **LaTeX** formulas or **Mermaid** diagrams to edit source with live preview; double-click **PDF** cards to switch pages and crop regions interactively. Everything renders offline using bundled KaTeX, Mermaid, and PDF.js.
- **Obsidian Native Integration**:
  - Zero-`iframe` CodeMirror 6 Live Preview powered by a shared offscreen baker + frozen CM6 HTML snapshots (0 live browsing editors, 1,200-card LRU DOM reuse) and on-demand single-card `Compartment` wakeup for 100% zero-shift alignment between preview and edit states, delegated task-checkbox / wikilink / code-copy interactions, single-click line entry on selected cards, preserved scroll position, hierarchical native Obsidian document menu, view-scoped hotkey handling (preventing global `Ctrl+G` capture), and full host editor shortcut/command pass-through.
  - Native **Obsidian Bases** (`.base`) database card embeds and **Base-driven dynamic cards** powered by Obsidian `Templater` syntax (`<% %>` / `<%* %>`, delegating directly to `templater-obsidian`'s WASM parser when enabled with a built-in fallback), live row-click binding, and one-click static freeze.
  - Optional **"Open .canvas files with Rune Canvas by default"** setting with loop-free handoff back to Obsidian's built-in Canvas.
  - Read-only Rune canvas previews for `![[board.canvas]]` inside regular Markdown notes.
  - Up to **5 levels** of zoom-in nested `.canvas` sub-boards.
- **Drawing, Shapes & Arrangement**: Pen (`P`), pencil (`B`), highlighter (`M`), eraser (`E`), shapes (`R`/`O`/`D`/`A`/`L`), grouping (`Ctrl+G`), and **21 arrangement/layout modes** (`Ctrl+Shift+L` — align, distribute, match size, grid, masonry, radial, and edge-aware flow).
- **Autosave (2 s Idle by Default) & Version History (All Platforms)**:
  - Idle autosave is enabled by default (`2 s` after stopping edits, configurable `2–120 s`) via the top-right Quick Settings gear (plus blur/manual modes in Obsidian/Morz global settings and native Windows desktop).
  - Built-in **Version History** panel (top-right clock icon) storing up to 30 deduplicated snapshots per canvas with manual checkpoints, automatic pre-restore backup, and undoable rollback (`Ctrl+Z`) that restores canvas layout/ink without overwriting external `.md` notes.

![Freehand ink, shapes, and color palette](docs/pen.png)

---

## Installation

Download the latest release assets from [GitHub Releases](https://github.com/Quorafind/rune-canvas/releases):

### Obsidian Plugin (Desktop & Mobile, Obsidian >= 1.7.2)
1. **Manual**: Download `main.js`, `manifest.json`, and `styles.css` from the latest release into `<your-vault>/.obsidian/plugins/rune-canvas/`, then enable **Rune Canvas** in **Settings → Community plugins**.
2. **BRAT**: Add `Quorafind/rune-canvas` in the [BRAT](https://github.com/TfTHacker/obsidian42-brat) plugin.
3. Right-click any `.canvas`, `.excalidraw`, or `.excalidraw.md` file in your vault and choose **Open in Rune Canvas** (existing file associations for built-in Canvas and Excalidraw remain intact). See [obsidian/README.md](obsidian/README.md) for full plugin details.

### Morz Plugin (Native SDK v1.30, Morz >= 0.3.21)
1. **Community Registry (Recommended)**: Search **Rune Canvas** directly in Morz's Community Plugin Marketplace (indexed automatically from [`Quorafind/rune-canvas-morz`](https://github.com/Quorafind/rune-canvas-morz) via the `morz-plugin` topic).
2. **Manual**: Download `Rune-Canvas-Morz.zip` from [GitHub Releases](https://github.com/Quorafind/rune-canvas/releases) (or build locally with `npm run build:morz` into `dist/morz/rune-canvas/`), then install via **Settings → Third-party plugins → Install from local folder**.
3. Click any `.canvas`, `.excalidraw`, or `.excalidraw.md` file in the file tree, embed them via `![[board.canvas]]`, or drag files/text directly onto the canvas.

### Standalone Web App
- Build locally (`bun tools/build.mjs`) and open `dist/web/index.html`, or run `node tools/serve.mjs` and visit `http://127.0.0.1:4179/` (`#embeds`, `#arrange`, or `#nested` for built-in demos).

### Windows Standalone App
- Build from source with Cargo (`cargo run --locked --release`) or unpack the portable Windows release and run `rune-canvas.exe`. Pass `--root <vault-dir>` (or choose a lookup directory from the document menu) to resolve vault-relative attachments. See [docs/windows.md](docs/windows.md).

---

## Controls & Shortcuts

| Action | Shortcut / Gesture |
| --- | --- |
| Pan / Zoom | Space + Drag, Middle/Right Drag, Wheel / Pinch, `H` Hand, `V` Select |
| Fit / 100% Zoom | `F` Fit to window, `0` Reset zoom |
| Create Text / Group / Link | Double-click canvas or `T` Text, `G` Group, `Ctrl+K` Link |
| Freehand & Eraser | `P` Pen, `B` Pencil, `M` Highlighter, `E` Eraser (`Shift` erases whole stroke), `C` Palette |
| Shapes & Connectors | `R` Rectangle, `O` Ellipse, `D` Diamond, `A` Arrow, `L` Line; drag edge handles to connect |
| Arrange, Layers & Grouping | `Alt+L` Layers panel, `Ctrl+G` Group (or borderless ink group), `Ctrl+Shift+G` Ungroup, `Ctrl+Shift+L` Arrange panel |
| Multi-select, Marquee & Drag Modifiers | `Shift/Ctrl+Click` Multi-select, `Alt` (mid-marquee) invert contain/intersect, `Shift+Drag` Axis lock / Aspect resize, `Alt+Drag` Duplicate (`Alt+Shift` orthogonal), `Ctrl+Drag` Auto-link, `Ctrl+Shift+Drag` Detach edges, `Ctrl+Alt+Drag` Sub-canvas transfer / Bypass snap |
| Clipboard / Save / Undo | `Ctrl+X/C/V/D` Cut / Copy / Paste / Duplicate, `Ctrl+S` Save, `Ctrl+Shift+S` Save As, `Ctrl+Shift+M` Save as `.excalidraw.md`, `Ctrl+Z` / `Ctrl+Shift+Z` Undo / Redo |
| MindMap Mode & Navigation | `Alt+M` Toggle MindMap Mode, `Tab` Child, `Enter` / `Shift+Enter` Sibling (MindMap; Root creates Child; Free Canvas edits), `Space` (tap) / `F2` Edit (`Ctrl+Enter` finish), `Ctrl+Arrow` Floating, `Ctrl+Shift+Arrow` Directional Child (MindMap) / Align (Free Canvas), `Alt+Arrow` Navigate, `Alt+Shift+Arrow` Reorder, `Ctrl+/` Collapse Subtree |
| Media, Zen UI & Help | `Ctrl+I` or drag-and-drop attachments, `Ctrl+\` Toggle UI, `?` Help overlay |

*(On macOS, use `Cmd` in place of `Ctrl`.)*

---

## Architecture

Powered by a pinned revision of [anomalyco/rune](https://github.com/anomalyco/rune/tree/1639ef325b95073acc3ce4ea7971635aa06a8c1a) across desktop UI and Markdown parsing:

- [`crates/canvas-schema`](crates/canvas-schema/src/lib.rs): JSON Canvas 1.0 schema, validation, and round-trip preservation of unknown extensions and node order.
- [`crates/animation`](crates/animation/src/lib.rs): Double-precision world coordinates, critically damped spring camera, and screen-space hit tolerances.
- [`crates/scene`](crates/scene/src/lib.rs) & [`crates/ink`](crates/ink/src/lib.rs): Selection, grouping, port routing, pressure/velocity-sensitive freehand ink, and unified undo stacks.
- [`crates/exchange`](crates/exchange/src/lib.rs): Bidirectional conversion between JSON Canvas, `.excalidraw`, and `.excalidraw.md` (with LZ-String compression).
- [`crates/editor`](crates/editor/src/lib.rs) & [`crates/arrange`](crates/arrange/src/lib.rs): Background Markdown Live Preview parsing (`PreviewPool`) and 21 deterministic layout algorithms.
- [`crates/web-core`](crates/web-core/src/lib.rs) & [`crates/rune-surface`](crates/rune-surface/src/lib.rs): Offline WASM bindings shared by Web ([`web/studio.js`](web/studio.js)) and Obsidian ([`obsidian/main.js`](obsidian/main.js)).
- [`crates/app-ui`](crates/app-ui/src/main.rs), [`crates/media-engine`](crates/media-engine/src/engine.rs), [`crates/pdf-engine`](crates/pdf-engine/src/lib.rs), [`crates/recorder`](crates/recorder/src/lib.rs): Native Windows desktop application, video/PDF engines, atomic file I/O, and audio recording.

---

## Building from Source

Requires Rust (`rust-toolchain.toml` pins `1.100.1` + `wasm32-unknown-unknown`), `wasm-bindgen-cli` matching `crates/web-core/Cargo.toml`, **Bun**, and **Node.js 22+**.

```bash
# 1. Install JS dependencies
npm ci --no-audit --no-fund

# 2. Build offline WASM modules (only needed when modifying Rust WASM crates)
bun tools/build-core.mjs
bun tools/build-surface.mjs

# 3. Build Obsidian, Morz, and Web bundles (dist/obsidian, dist/morz, dist/web)
npm run build:all

# 4. Run Obsidian official ESLint CI, unit tests, and bundle smoke test
npm run lint
npm test
bun obsidian/smoke.mjs --bundle

# 5. Run native desktop app & Rust workspace tests
cargo test --locked --workspace
cargo run --locked --release
```

---

## License

Licensed under the [MIT License](LICENSE). Third-party notices and font licenses are documented in [docs/THIRD-PARTY.txt](docs/THIRD-PARTY.txt).
