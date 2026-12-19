# TikZ Renderer — Joplin plugin

![TikZ Renderer logo](assets/logo.svg)

Render [TikZ/PGF](https://pgf-tikz.github.io/) diagrams in your Joplin notes
to crisp, theme-friendly **SVG** images — locally, with no external service.

The plugin ships a self-contained toolchain per platform:

- **[Tectonic](https://tectonic-typesetting.github.io/)** (MIT) — a modern
  XeTeX engine that fetches its own TeX packages on first use;
- **[mutool](https://mupdf.com/)** (AGPL, see `THIRD-PARTY.md`) — converts the
  compiled PDF to SVG (text → vector paths, so diagrams look identical on
  every device).

**Desktop only** (Linux, Windows, macOS; x64 and Apple Silicon). Requires
Joplin ≥ 3.7 and the **Markdown (CodeMirror 6) editor** — the default.

## What you get

- **A visual diagram editor** — a Writer-style canvas dialog (*TikZ Canvas…*)
  with network, basic-shape, electrical & electronic, physics and antenna
  libraries, drag & drop, snapping, multi-select,
  alignment and per-figure undo.
- **Real TikZ output** — every edit is written back as plain ` ```tikz ` code;
  nothing proprietary. Hand-written blocks can be opened in the canvas too.
- **Local rendering** — a bundled Tectonic + MuPDF toolchain compiles each
  block to SVG inside Joplin: no server, offline after the first run.
- **Figure tabs** — several diagrams per note: renameable, closable tabs;
  Apply rewrites only the figures you changed.
- **Your own icons** — import any folder of SVGs as a reusable library.
- **Export** — copy the TikZ source, or save the current figure as SVG or a
  300 dpi PNG.

![Example network diagram built with the canvas](examples/network-demo.png)

## Installation

1. Go to the [Releases](../../releases) page and download the `.jpl` matching
   your OS/architecture (e.g. `joplin-tikz-linux-x64.jpl`).
2. In Joplin: **Tools → Options → Plugins → (gear icon) → Install from file**
   and pick the downloaded `.jpl`.
3. Restart Joplin.

Supported builds: `linux-x64`, `win32-x64`, `darwin-arm64` (Apple Silicon).
Intel Macs are not offered: GitHub retired the x64 macOS CI runners and we do
not cross-compile MuPDF for them. The first render needs internet once, while
Tectonic fetches its resource bundle; later renders work offline.

## Usage

Write a TikZ block anywhere in a note:

    ```tikz
    \begin{tikzpicture}
      \draw[thick,->] (0,0) -- (2,1) node[right] {merhaba dünya};
    \end{tikzpicture}
    ```

Then click the **Render TikZ** button in the editor toolbar. The plugin
compiles every ` ```tikz ` block in the note and inserts a marked image right
after each block:

    <!-- tikz-local:v1 r=<resourceId> -->
    ![](:/<resourceId>)
    <!-- /tikz-local:v1 -->

Re-rendering later (after editing the diagram) **replaces** the image in
place and cleans up the old attachment. The markers are invisible in the
rendered note — don't delete them if you want updates to land in the same
spot. (To stop tracking an image, delete the two marker lines.)

Notes:

- The **first render ever** downloads Tectonic's TeX package bundle and can
  take around a minute (a toast tells you this is happening). After that,
  rendering is typically 2–6 s per block. The plugin also pre-warms the
  package cache in the background on startup.
- Diagrams are plain Joplin resources, so they **sync** like any other
  attachment and render in the note preview, including on mobile.
- The rendered SVG scales with Joplin's theme zoom; text is vector outlines.

## Visual canvas (TikZ Canvas…)

Open it from the editor toolbar or **Tools → TikZ Canvas…** (Markdown editor
required). Everything below is also documented in-app under **Help**.

- **Library** — five built-in sets: **Network** (16 detailed icons: router,
  switch, firewall, server with per-rack LEDs, host with power button, cloud
  with upload/download arrows, box, database, laptop, phone, printer, access
  point, internet globe, modem, VPN padlock, monitor), **Basic** shapes,
  **Electrical & Electronic** (24 circuit symbols: resistor IEC/US, capacitor,
  polar capacitor, inductor, transformer, diode, LED, battery, ground, AC / DC /
  current sources, switch, NPN, NMOS, op-amp, AND / OR / NOT / NAND / XOR
  gates, IC chip, motor), **Physics** (14: axes, mass block, pulley, spring,
  pendulum, inclined plane, projectile, wave, convex/concave lens, prism,
  mirror, atom, orbit) and **EM & Antenna** (13: dipole, monopole, loop, patch,
  horn, parabolic dish, Yagi, phased array, lens antenna, waveguide, coax, EM
  wave, radiation pattern) — plus imported SVG libraries; the search box
  filters everything, section titles collapse.
- **Tools** — select/move/resize/rotate, Link & eBGP connectors, Line/Arrow/
  Curve strokes, a freehand **Pen** (smoothed, exported as `plot[smooth]`),
  text and LaTeX equation labels (KaTeX preview on the canvas, real math in
  the note after rendering).
- **Curve vertex editing** — selecting a drawn stroke shows its vertices:
  square endpoint handles and, on curves, round control handles with dashed
  arms for free-form bends (S-curves, loops). Shift while drawing flips the
  bend side; endpoints re-magnet onto other elements.
- **Smart guides & z-order** — moving an element magnetises its edges/centres
  onto other elements' alignment lines (pink guides); Inspector **Front**/
  **Back** buttons control draw order.
- **Canvas settings** — File ▸ *Canvas settings…* remembers icon-only toolbar,
  grid and snap prefs per machine; the toolbar scrolls horizontally instead of
  clipping on narrow windows.
- **New window (undock) & collapsed panels** — File ▸ *Open in new window*
  (or F11) moves the canvas into a real OS window: resize it freely, put it on
  a second monitor, press F11 there for native fullscreen. The dialog closes;
  unsaved edits travel with the canvas and Apply from the new window inserts
  into your note as usual. *Availability:* undocking needs Joplin's Electron
  remote module enabled for plugin dialog windows; on some setups (notably
  certain Linux AppImage builds) it is not, and the menu item then explains
  why in the status bar — the canvas simply stays in the dialog. Source and
  Library start collapsed (shipped collapsed in the markup, so they never
  flash open) and the «/» strips bring them back.
- **Formatting row & Inspector** — fonts, a named TikZ colour palette with
  real chips, fill/stroke/width, alignment, equal-spacing distribute for 3+
  selected elements, layer order, canvas background.
- **Figure tabs** — double-click a tab to rename it (names persist across
  reopens), × closes it after a confirmation; Apply updates only changed
  figures and inserts new ones at the cursor.
- **Source panel** — live TikZ preview with an edit mode (Ctrl+Enter applies,
  Esc discards) for hand-tweaked code.
- **Help** — built-in reference: getting started, canvas, tabs, text & math,
  source, library, formatting, export, rendering, tips, troubleshooting and
  the full shortcut list.

### Keyboard shortcuts (canvas)

| Keys | Action |
|---|---|
| `V` `M` `N` `B` `L` `A` `C` `P` `T` `X` | Switch tool: select, equation, link, eBGP, line, arrow, curve, pen, text, delete |
| `Del` / `Ctrl+D` | Delete / duplicate the selection |
| `Ctrl+Z` / `Ctrl+Shift+Z` (`Ctrl+Y`) | Undo / redo — history is per figure |
| Arrow keys (+`Shift`) | Nudge the selection (coarse step with Shift) |
| `Space`+drag · middle-drag · wheel · double-click background | Pan · pan · zoom · fit to window |
| `Esc` | Cancel the current gesture; closes menus, help and dialogs |

## Settings (Tools → Options → TikZ Renderer)

| Setting | Meaning |
|---|---|
| **Extra LaTeX packages** | One per line; inserted after `\usepackage{tikz}`. Either a bare name (`pgfplots`) or a full `\usepackage{...}` line. |
| **Fixed preamble** | Raw lines inserted before `\begin{document}` (e.g. `\usetikzlibrary{arrows.meta}`). |
| **Compile timeout** | Seconds before a stuck compile is killed (default 60). |

## Known limitations

- **Shading/gradients are not rendered.** Tectonic is XeTeX-only and PGF's
  XeTeX driver has no shading support: `\shade`, `shading=…`,
  `top color=…` etc. produce unfilled shapes. The plugin detects these
  constructs and warns you. (Roadmap: optional "system TeX engine" mode using
  your own pdfLaTeX/LuaLaTeX.)
- **Encoding/fonts:** do **not** add `inputenc`/`fontenc` — XeTeX doesn't
  need them and the EC font set lacks Turkish glyphs (`ş ğ İ ı`). Tectonic's
  default fonts render Unicode (Turkish, math, …) correctly out of the box.
  Custom fonts are limited to those in Tectonic's bundle.
- **Rich-text (WYSIWYG) notes are not supported** — use the Markdown editor.
- Rendering uses the **live editor contents** (unsaved edits included); the
  cursor position is not yet used — every block in the note is rendered.
  (Roadmap: "render block at cursor".)

## Security

- Compiles run with Tectonic's shell escape disabled (verified) plus
  `--untrusted`, a restricted `PATH` (only the plugin's own bin dir), a fresh
  temp working directory, and a timeout.
- This is still **a TeX compiler**: a malicious note could `\input{...}` local
  files into the rendered document. Only render notes you trust — the same
  rule as compiling any TeX file. See `toolchain.md` §4.

## Developing / building from source

```bash
npm install
node build/download-binaries.mjs          # pinned Tectonic → src/bin/<platform>/
bash build/build-mutool.sh                # pinned MuPDF → src/bin/<platform>/mutool
npm test                                  # vitest unit tests
npm run dist                              # → publish/com.cagin.joplin-tikz.jpl
```

Windows: `powershell -ExecutionPolicy Bypass -File build\build-mutool.ps1`
instead of the shell script (needs MSBuild on PATH).

Tagged releases are built per-platform by
[`.github/workflows/release.yml`](.github/workflows/release.yml).

See [`DEVELOPMENT.md`](DEVELOPMENT.md) for the canvas architecture,
the module map and the extension directives that keep the dialog,
the TikZ generator and the tests in sync.

## Links

- `DEVELOPMENT.md` — canvas architecture, module map and extension directives.
- `toolchain.md` — pinned toolchain, measured performance, and the full
  fidelity/security test matrix behind the decisions above.
- `THIRD-PARTY.md` — licenses and AGPL compliance notes for the bundled
  binaries.
