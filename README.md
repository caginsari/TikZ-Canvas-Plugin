# TikZ Renderer — Joplin plugin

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

### Extending the canvas (development directives)

The canvas editor is deliberately registry-driven so that adding or removing a
piece of UI is a one-table edit:

- **Node types** — `CANVAS_TYPES` in `src/tikzGen.ts` is the single source of
  truth for a type's label, library/inspector group (`category`), auto-label
  prefix and default glyph half-extents. The view derives its per-type tables
  (`NODE_DEFS`, auto-labels, Inspector shape list) from it. To add a type:
  one entry in `CANVAS_TYPES`, a glyph case in `drawGlyph` (canvasView.js), a
  snippet case in `nodeSnippet` (tikzGen.ts) and a parse pattern in
  `parseElementSnippet` (tikzgen.ts). Remove the same four places to remove it.
- **Toolbar tools** — the `TOOLS` table in `src/canvasView.js`. Buttons are
  built from it at boot into `#toolButtons` in the dialog HTML; `section`
  controls the separators. Adding/removing a tool = editing the table (plus
  its behavior branch in the pointer handlers / `setTool`).
- **Library cards** — `CANVAS_LIBRARY` in `src/tikzGen.ts`: one entry per card
  (`label`, `category`, `kind: 'node' | 'edge'`, and the TikZ `preview` body
  that gets compiled to the thumbnail). Cards are generated from it by
  `canvasDialog.ts`; a test asserts node-kind entries match `CANVAS_TYPES`.
- **Drawing tools** (line/arrow/curve/text) — behavior branches in the pointer
  handlers of `src/canvasView.js`; geometry lives on the element as `pts`
  (cm, y-up, relative to the chord midpoint), endpoints snap to node
  boundaries via `drawDragPoints`, and curve control points come from
  `tikzGen.curveControls` so canvas preview and exported TikZ always agree.
- **Figure tabs** (phase 8c) — the dialog init payload is
  `{figures: [{label, model, hadModel}], initialTab}`; every tikz block with a
  canvas model becomes a tab (a hand-written block under the cursor opens as a
  warned tab). Each figure owns its model, undo/redo history and pan/zoom/
  selection — in `canvasView.js` the closure vars `model`/`history` always
  alias the active figure's slot. The state handed back through the hidden
  `canvasState` field is v2: `{v:2, active, figures:[{model, dirty}]}`; the
  plugin rewrites only DIRTY existing blocks (tab i ↔ block
  `figures[i].targetBlock`) and inserts "+" tabs as new fenced blocks after the
  last tikz block in the note.
- **Grid snap** (phase 8e) — the toolbar 🧲 Snap button toggles `snapEnabled`.
  Every snap-aware path (library placements, node moves, text placement, drawn
  free-end commits) funnels through `toCm()`/`snapCmPt()`, which read the flag
  live, so the toggle covers them all. Coordinates are always rounded to the
  2-decimal export precision (the model must match the exported TikZ);
  snapping to the 0.25 cm grid is conditional on the flag.
- **TikZ export** — the ⇩ TikZ toolbar button copies the active figure's
  generated source to the clipboard (same source the Source panel shows —
  paste-able directly into a note or doc that renders it). Plain copy, no
  file dialog, no compile step.
- **SVG library import** (phase 9) — the ＋ Import button in the Library panel
  opens an import bar (name input + 📁 folder / 📄 files / Cancel). Files are
  picked by the plugin (`showOpenDialog`), stored in the plugin's dataDir as a
  JSON registry (`svg-library.json`), and rendered as dynamically-built
  `.lib-imported-section` panels appended below the built-in sections.
  Click or drag creates a node of type `image` with an `imageId` back-reference.
  At render time each imported icon is rasterized to a 300 dpi PNG (bundled
  `mutool convert`, alpha preserved) and embedded via `\includegraphics`
  sized to the node box — so notes show the real icon, not a stand-in. Icons
  that fail to convert (or whose library entry is missing) fall back to the
  legacy dashed placeholder box for that node only; one broken icon never
  fails a whole render. Renders created before this change are re-rendered
  once automatically (the render fingerprint carries a format version),
  upgrading old placeholder boxes to embedded icons. The export source never
  embeds raw SVG markup. Content-dedupe is global
  by SVG source across all libraries (re-importing the same file anywhere is a
  no-op, reported as skipped); an import that adds nothing and finds nothing
  leaves the library empty, which is dropped from the registry. Libraries
  persist across sessions (dataDir) and support inline rename (the ✎ button —
  the Ungrouped bucket is reserved and cannot be renamed), refused on name
  collision with another library. Each imported section is **collapsible**:
  click its title row (▼/▶ caret, item count in the name) to hide/show the
  cards — collapse state is per-dialog-session. On the canvas, `image` nodes
  render **borderless** (the SVG exactly as authored; a transparent hit rect
  keeps the whole element box grabbable — selection visuals come from the
  overlay, not a body frame).
- **Export** (phase 8d) — the ⇩ SVG/⇩ PNG toolbar buttons message the plugin
  (`tikzCanvas:exportImage`) with the active figure's label + model; the
  plugin (index.ts owns the shared CompilerService) compiles that TikZ source
  via the same pipeline as note rendering, then writes the file into a folder
  the user picks in a native directory picker. `SvgConverter.ts` handles the
  PDF→image conversion for both formats (SVG is produced by the render itself —
  vector, resolution-independent — and PNG is rasterised from the same PDF at
  300 dpi, the standard print quality).

- **Math equations (round 11)** — a text element whose label is `$$…$$` is a
  LaTeX math equation: the canvas shows the TeX source styled as math, and the
  compiled note renders the real equation (math inside a TikZ node is emitted
  verbatim, never escaped). Insert ▸ Add equations arms a placement tool that
  drops an equation and opens the editor with the caret between the `$$`
  markers. Label typography is user-controlled: font family
  (rmfamily/sffamily/ttfamily) and size (large/Large/huge) via the formatting
  row and the Inspector, composed into one `font=…` switch and round-tripped.
  Icon/image labels never transform with their element: the TikZ export keeps
  `transform shape` off label nodes (per-node on the icon carrier and the
  image placeholder so edges/boxes still follow the scale), and the canvas
  applies the inverse transform to label glyphs — text dimensions change only
  through the font controls. The formatting bar's alignment buttons align the
  selection to the visible canvas (left/center/right/top/middle, snapped) and
  ↑/↓ move the selection one step in draw order. `svg.setPointerCapture` is
  best-effort (a refused capture must not kill the gesture path).
- **Current build v0.2.4** — shows in the dialog's footer (`stBuild`). KaTeX
  (js/css/fonts) ships in the `.jpl`; the footer confirms the installed build.
- **Equation interaction (round 14)** — after placing an equation the tool
  returns to select (one-shot placement) so the element is immediately
  clickable/movable/editable/linkable; and the math node's SVG label is kept
  as a transparent pointer target under the KaTeX overlay (the overlay layer
  is pointer-events:none), so the node stays hit-testable. Equations were
  previously pinned to the canvas corner by a composed-helper NaN (fixed with
  inline position math, round 13).
- **Equation drag / link anchor / resize (round 15)** — the KaTeX fraction is
  centered on the node anchor (`translate(-50%,-50%)`) and an invisible hit
  rect (sized from the equation's own extents) sits behind the raw-TeX label,
  so pressing anywhere on the fraction selects/drags the node — previously
  the thin raw-TeX bbox was the only target and the fraction hung below it.
  Edge endpoints clip to the same math extents, so links attach at the
  fraction's edge instead of floating off it. Resize handles now scale the
  equation: the overlay's font-size follows the node scale (and the zoom),
  and the export keeps `transform shape` on scaled text nodes, so the
  equation grows in the compiled note too. `capturePointer` really captures
  now (it had been calling itself recursively — drags froze whenever the
  pointer left the canvas). The first Ctrl+click promotes the clicked node
  to the primary selection, so multi-selecting works even when nothing was
  selected before (previously the group rendered no boxes and "Sel: 0").
- **Math rendering & multi-select (round 12)** — LaTeX math labels
  (`$$…$$`) now render as REAL math on the canvas via KaTeX (shipped as
  `katex.min.js`/`.css` + the `fonts/` directory, loaded through
  `addScript`): the canvas shows a rendered fraction instead of raw TeX, and
  the compiled note still renders the same math. If KaTeX is absent (older
  installed build) it falls back to the styled raw-TeX label. Ctrl/Cmd+click
  now toggles a node into a multi-selection: the group moves and nudges
  together, Delete removes the whole group, the status bar shows the count,
  members get a lighter dashed overlay box, and the alignment buttons align
  the GROUP to each other (left/right/top edges, horizontal/vertical centre)
  instead of just single elements.
- **Dialog UI (Writer-style dark theme)** — the dialog carries its OWN
  self-contained dark palette (CSS variables in the dialog stylesheet,
  independent of the Joplin theme): decorative menubar, two toolbar rows
  (standard: tools/zoom/undo-redo/exports/Insert; formatting: ▤ style-panel
  toggle, object style + label font/size dropdowns, B/I/U, text/fill/stroke
  color chips, stroke width, alignment ×5, layer order ×2, canvas background,
  ⊞ Snap, ▦ Grid), and a footer status strip (Ln/Col of the source editor,
  UTF-8, zoom mirror, status spans). Joplin renders Apply & insert / Cancel
  natively below the webview — the footer does not duplicate them. REAL
  mappings in the formatting row: B/I ↔ the selected node's `fontWeight`
  (model domain `''|bold|italic` — mutually exclusive, same as the Inspector
  select), Text color ↔ `textColor` (named TikZ colors, two-way synced with
  the Inspector), ▤ ↔ the Inspector tab (expands the right panel if
  collapsed), ▦ Grid ↔ `gridLayer` visibility (session state). Everything
  else in the formatting row is a disabled mockup placeholder ("not wired
  yet" in its tooltip). Canvas glyphs keep their paper palette (they mirror
  the compiled TikZ output); labels/edges that sit directly on the dark
  canvas are light, and rect/circle/diamond labels carry `.on-paper` (dark
  text inside their light bodies). Figure tabs stay ABOVE the toolbars
  (phase 8c), and the ⇩ TikZ / 100% zoom buttons are retained next to the
  mockup's layout (existing features, not in the mockup drawing).
- **Menus, search, help & top-bar actions (phase 10)** — the menubar is now
  functional: File (Export ▸ TikZ/SVG/PNG — the toolbar export buttons moved
  here and are hidden in place — plus Close), Edit (Undo/Redo/Duplicate/
  Delete), View (zoom, grid, snap, panel toggles), Insert (new figure tab),
  Format (Bold/Italic + Text color for the selection), Tools (import bar) and
  Help, which opens an in-dialog help overlay (7 articles: getting started,
  canvas gestures incl. double-click rename, source editing, library/import,
  export, formatting row, shortcuts). The Library panel has a search box
  filtering built-in and imported cards (non-matching sections collapse).
  Imported-card grids use `minmax(0,1fr)` so long labels ellipsize instead of
  forcing one card per row. Apply & insert / Cancel live in the menubar's top
  right: they submit the dialog form with a `canvasCancel` flag the plugin
  reads to distinguish cancel; Joplin's native bottom buttons are reduced to
  blank one-space-titled forwarders (the form-submit mechanism requires the
  submit/cancel ids to exist in the dialog's button list). Menu actions reuse
  the toolbar handlers (clickBtn), so there is one implementation of every
  behavior; Escape closes menus/help before canvas gestures.
- **Real-dialog fixes (round 10)** — double-click rename is detected by
  consecutive pointer presses (`svg.setPointerCapture` re-targets click/dblclick
  to the SVG in real browsers, so the node's own dblclick listener never
  fires — the harness cannot see this). The Source panel hides the
  `%% tikz-canvas:v1:` model comment (it is plugin plumbing; editing it does
  nothing and read as "source edits broken") and the ✎ button reads
  "✎ Edit"; clicking the read-only code explains itself in the status bar.
  A source commit re-attaches `imageId` from the live model by node id, and
  `parseElementSnippet` recognizes both imported-SVG forms (the `\includegraphics`
  embed and the legacy dashed placeholder) so image nodes round-trip as images
  instead of degrading to snippet boxes. Guard
  rails around Joplin's host page (which submits the dialog on Enter in any
  text input): the Library search box and every Inspector field stop
  Enter/Escape propagation; the dialog's own Apply/Cancel submit the form
  with a `canvasCancel` flag the plugin reads. Joplin's dialog API has no
  close method — its form-forwarding close mechanism needs a submit-id
  button in the dialog's button list — so the view asks the plugin to EMPTY
  that list right after boot (the native bar and its margin strip
  disappear entirely) and to restore one blank forwarder only for the
  instant of the Apply/Cancel handshake (`tikzCanvas:hideDialogButtons` /
  `restoreDialogButtons`).
- **Dialog hosting gotcha (scroll fix)** — Joplin does NOT render the dialog
  HTML as a page: `UserWebviewIndex.html` injects it via `innerHTML` into
  `#joplin-plugin-content` > `#joplin-plugin-content-root` wrapper divs whose
  host `html` is `overflow:hidden` and whose wrappers have auto height. The
  dialog CSS therefore bounds those host wrappers to the viewport
  (`height:100% !important; min-height:0 !important`) — without that rule the
  whole layout grows past the viewport, gets silently clipped, and the
  Library/Source panels never overflow internally (no scrollbars, no wheel
  scroll, and focus jumps scroll the clipped host with no way back). Do not
  remove it. Standalone/harness contexts don't have these ids, so the rule is
  inert there.

Acceptance tests drive the *real* view through a fake DOM
(`tests/canvasHarness.ts`): `canvasDrawingTools.test.ts` (free-draw commits,
labels, undo, source round-trip), `canvasDrawSnap.test.ts` (node-boundary
snapping + toolbar registry), `canvasFigures.test.ts` (per-figure model/history
isolation, tab switching, "+" figures, v2 state), `canvasExport.test.ts` (webview↔plugin contract for SVG/PNG export), `canvasSnap.test.ts` (snap toggle across placement + line-commit paths), `canvasImport.test.ts`
(imported-library rendering, click-to-place, image-node icon embedding, placement glyph),
`svgToPng.test.ts` (real bundled-mutool rasterization: PNG magic bytes, scratch cleanup, garbage-input and missing-binary rejection),
`svgLibrary.test.ts` (storage module: folder/file import, persistence, global content dedupe,
rename + collision refusal), `canvasUiRedesign.test.ts` (formatting-row mappings, footer zoom
mirror, grid/style toggles, tbtn tool buttons, on-paper label contrast),
`canvasPhase10.test.ts` (library search filter, File/Edit/Format menu actions,
Export submenu, help overlay, Apply/Cancel cancel-flag round trip),
`canvasFixes10.test.ts` (double-press rename via pointerdown timing, the exact
reported router R1→R2 source-edit flow, model-comment stripping, imageId
preservation, read-only click hint), `canvasSourceState.test.ts` (empty-canvas source panel + graceful
empty commit + TikZ-export copy) and `tikzGen.test.ts` (snippet/parse invariants).

## Links

- `toolchain.md` — pinned toolchain, measured performance, and the full
  fidelity/security test matrix behind the decisions above.
- `THIRD-PARTY.md` — licenses and AGPL compliance notes for the bundled
  binaries.
