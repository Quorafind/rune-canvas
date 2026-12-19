# Rune Canvas

**English** | [简体中文](README.zh-CN.md)

[![Obsidian Plugin CI](https://github.com/Quorafind/rune-canvas/actions/workflows/ci.yml/badge.svg)](https://github.com/Quorafind/rune-canvas/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

A high-performance infinite canvas built with **Rust 2024** and **Rune**, targeting **Obsidian (Desktop)**, **Web**, and **native Windows**.

- **Web & Obsidian**: Uses Rune WASM on a WebGPU surface (with automatic Rune CPU fallback) to render cards, groups, selection outlines, and Bézier connectors, paired with viewport virtualization and a WebGL2 image atlas that batches static images across video cards without breaking occlusion order.
- **Native Live Preview (Zero `iframe`)**: In Obsidian, Markdown cards mount Obsidian's native CodeMirror 6.18+ Live Preview directly without `iframe` overhead, backed by managed draft buffering and undo history.
- **Windows Native App**: Runs natively in a Rune desktop window with full Obsidian-style Live Preview rendering, configurable attachment lookup roots (`--root` / `--assets`), and native media playback.

![LaTeX formulas, Mermaid diagram, and cropped PDF pages on Rune Canvas](docs/embeds.png)

> Benchmarks & notes: [Obsidian Built-in Canvas Comparison](docs/paired-report.html) · [Test Methodology](docs/obdev-comparison.md) · [QA & Performance Bounds](docs/qa-03.md)

---

## Key Features

- **JSON Canvas & Excalidraw Interchange**: Open, edit, and save across `.canvas` ([JSON Canvas 1.0](https://jsoncanvas.org/spec/1.0/)), `.excalidraw`, and Obsidian `.excalidraw.md` (`json` and LZ-String `compressed-json` fences), preserving YAML frontmatter, surrounding notes, element links, and custom metadata.
- **Rich Embeds & Offline Rendering**: Double-click **LaTeX** formulas or **Mermaid** diagrams to edit source with live preview; double-click **PDF** cards to switch pages and crop regions interactively. Everything renders offline using bundled KaTeX, Mermaid, and PDF.js.
- **Obsidian Native Integration**:
  - Zero-`iframe` native CodeMirror Live Preview on text and `.md` file cards.
  - Native **Obsidian Bases** (`.base`) database card embeds.
  - Read-only Rune canvas previews for `![[board.canvas]]` inside regular Markdown notes.
  - Up to **5 levels** of zoom-in nested `.canvas` sub-boards.
- **Drawing, Shapes & Arrangement**: Pen (`P`), pencil (`B`), highlighter (`M`), eraser (`E`), shapes (`R`/`O`/`D`/`A`/`L`), grouping (`Ctrl+G`), and **21 arrangement/layout modes** (`Ctrl+Shift+L` — align, distribute, match size, grid, masonry, radial, and edge-aware flow).
- **Autosave & Version History (All Platforms)**:
  - Configurable idle autosave (`2–120 s`) via the top-right Quick Settings gear (plus blur/idle modes in Obsidian global settings).
  - Built-in **Version History** panel (top-right clock icon) storing up to 30 deduplicated snapshots per canvas with manual checkpoints, automatic pre-restore backup, and undoable rollback (`Ctrl+Z`) that restores canvas layout/ink without overwriting external `.md` notes.

![Freehand ink, shapes, and color palette](docs/pen.png)

---

## Installation

Download the latest release assets from [GitHub Releases](https://github.com/Quorafind/rune-canvas/releases):

### Obsidian Plugin (Desktop, Obsidian >= 1.7.2)
1. **Manual**: Download `main.js`, `manifest.json`, and `styles.css` from the latest release into `<your-vault>/.obsidian/plugins/rune-canvas/`, then enable **Rune Canvas** in **Settings → Community plugins**.
2. **BRAT**: Add `Quorafind/rune-canvas` in the [BRAT](https://github.com/TfTHacker/obsidian42-brat) plugin.
3. Right-click any `.canvas`, `.excalidraw`, or `.excalidraw.md` file in your vault and choose **Open in Rune Canvas** (existing file associations for built-in Canvas and Excalidraw remain intact). See [obsidian/README.md](obsidian/README.md) for full plugin details.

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
| Arrange & Grouping | `Ctrl+G` Group, `Ctrl+Shift+G` Ungroup, `Ctrl+Shift+L` Arrange panel |
| Save / Save As / Undo | `Ctrl+S` Save, `Ctrl+Shift+S` Save As, `Ctrl+Shift+M` Save as `.excalidraw.md`, `Ctrl+Z` / `Ctrl+Shift+Z` Undo / Redo |
| Media & Help | `Ctrl+I` or drag-and-drop attachments, `?` Help overlay |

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

# 3. Build Web & Obsidian plugin bundles (dist/web and dist/obsidian/rune-canvas)
bun tools/build.mjs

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
