# TikZ Renderer — development notes

Architecture and extension directives for the canvas plugin. User-facing
documentation lives in `README.md`; toolchain details in `toolchain.md`.
Historical design plans (UI overhaul, text boxes, Windows port) live in
`docs/plans/`.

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
- **Library categories** — `CANVAS_CATEGORIES` in `src/tikzGen.ts` lists the
  sidebar sections in display order (`network`, `basic`, `electrical`).
  `canvasDialog.ts` builds one `.lib-section` per category and the view's
  Inspector shape dropdown groups by the same list — a new category is a
  one-line addition there plus its `CanvasCategory` member.
- **Connection points (ports)** — `ICON_PORTS` in `src/tikzGen.ts` gives an
  icon its logical terminals in glyph-local mm (y up, same coords as the pic):
  e.g. `resistor: [{1,-5.5,0},{2,5.5,0}]`, `opamp: [IN+, IN-, OUT]`,
  `chip: 8 pins`. `pickIconPort()`/`portWorldCm()` are shared by the export
  (edge endpoints become `([xshift=..mm,yshift=..mm]n0.center)` — core TikZ,
  no calc library; routed bends use the resolved endpoints) and the canvas
  view (`nodeAnchor()` replaces `clipToBoundary()` for wires, connect preview
  and stroke-end snapping; `paintNodeG` paints `.glyph-port` dots at the pins).
  Nodes without an `ICON_PORTS` row keep the historical ellipse/box clipping.
- **Icon glyphs (pics)** — the built-in icon families (Network, Electrical &
  Electronic) are TikZ `\pic` definitions in `STYLE_HEADER`; each type also
  carries an `ICON_PICS` entry (pic name, carrier w/h, label offset), a
  `PIC_SPEC` entry (style-override variant: `fillbody` | `borderbody` |
  `nodeshape` | `strokes`) and a `PIC_TO_TYPE` row for the source round-trip.
  The variant is what the fill/stroke/line-width controls emit — `strokes`
  symbols (most circuit symbols) recolour their strokes only and never take a
  fill, and the canvas view mirrors that via `iconStyleKind()`. The canvas
  glyph itself is a `drawGlyph` branch drawn at 4.5 px/mm (y flipped) with the
  `.glyph-whitebody` / `.glyph-silhouette` / `.glyph-arc` classes so canvas and
  compiled note agree.
- **Toolbar tools** — the `TOOLS` table in `src/canvasView.js`. Buttons are
  built from it at boot into `#toolButtons` in the dialog HTML; `section`
  controls the separators. Adding/removing a tool = editing the table (plus
  its behavior branch in the pointer handlers / `setTool`).
- **Library cards** — `CANVAS_LIBRARY` in `src/tikzGen.ts`: one entry per card
  (`label`, `category`, `kind: 'node' | 'edge'`, and the TikZ `preview` body
  that gets compiled to the thumbnail). Cards are generated from it by
  `canvasDialog.ts` (icon cards via `iconPreview(type, label)`); a test asserts
  node-kind entries match `CANVAS_TYPES`.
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

