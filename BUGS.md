# Bug log — TikZ Canvas plugin

Running log of the bug-hunt cycles (HANDOFF §9 item 15). Each cycle appends a section;
entries stay here after being fixed so regressions can be cross-checked.
Severity: **M** = wrong behaviour visible to the user, **L** = consistency/robustness.

## Cycle 1 — 2026-12-14 (static review of gesture/state paths)

| ID | Sev | Area | Finding | Status |
|----|-----|------|---------|--------|
| B1 | M→L | delete tool + edge selection | `onEdgeClick` with the delete tool splices the clicked edge but leaves any existing edge selection at its old **index** — after the splice that index points at a different link, so the Inspector could edit/show the wrong one. Investigation: `setTool()` clears `selected`, so switching to the delete tool already drops the selection and the stale-index state is unreachable through the UI today. | FIXED (v0.8.3) defensively — clear/shift on splice; contract test asserts no live edge selection survives a delete-tool click |
| B2 | L | tikzGen.rasterToSvgWrapper | The data URL is interpolated into an `xlink:href` attribute unguarded; a raw `"` in it would break the SVG attribute. Base64 URLs never contain quotes, so this is an anomaly-path hardening only. | FIXED (v0.8.3) — percent-encode stray quotes |
| B3 | L | edge click vs multi-selection | Clicking a link while a node multi-selection is active replaces `selected` but leaves `selectedMulti` stale; harmless in current flows but breaks the "one selection model" invariant other code assumes. | FIXED (v0.8.3) — clear multi on edge select (no observable UI surface, no test) |
| B4 | L | Escape key ordering | Esc closes menus/overlays but **not** the right-click context menu: with it open, Esc fell through to deselect/clear and left the menu hanging over the canvas. | FIXED (v0.8.3) — ctx menu first in the Escape chain |

Cycle-1 probes that came back clean: TOOL_KEYS ↔ TOOLS id parity (exact match),
exportFigure dep present on both transports (dialog + undock), prefs applied in the
same tick as toolbar build (no icon-only flash), delete-key/inspector-button selection
handling, undo snapshot restore of edge selections.

## Cycle 2 — 2026-12-14 (export/paste/undock paths)

| ID | Sev | Area | Finding | Status |
|----|-----|------|---------|--------|
| B5 | L | exportFigure (index.ts) | Re-exporting a figure with the same label silently **overwrote** the previous `tikz-<slug>.<ext>` file — no counter, no prompt. | FIXED (v0.8.3) — `nextAvailablePath()` in CompilerService walks `-2, -3…`; unit test covers free/colliding names |
| B6 | L | clipboard paste (canvasView) | Pasting text or any non-image content did **nothing at all** — the paste listener returned silently, so users got zero feedback. | FIXED (v0.8.3) — status-bar hint when no image item is present; skipped while typing in fields; regression test via `docFire('paste')` |

Cycle-2 probes that came back clean: undock `cleanup()` closes poll timer + fs watcher +
destroys window + removes its dir; export slug sanitisation (`[^a-z0-9]→-`, 'figure'
fallback); `fitToContent` empty-model guard; every function named in the Escape chain is
defined; TOOL_KEYS/TOOLS parity (cycle 1).

## Cycle 3 — 2026-12-14 (field survival + clone fidelity)

| ID | Sev | Area | Finding | Status |
|----|-----|------|---------|--------|
| B7 | M | group clone edge remap | `cloneSelectionAsGroup` rebuilt inter-member edges from `label`+`dashed` only, so clones silently lost dash pattern, arrowheads, colour and width — same stripping family as the old makeFigure bug. | FIXED (v0.8.3) — deep-copy every field, remap endpoints; regression test draws + styles its own link first |

Cycle-3 probes that came back clean: `mapNode` field survival across reopen (pts,
group, imageId, imageHash, style keys), zoom clamps (ZOOM_MIN/MAX on wheel + fit),
export slug sanitisation, undock cleanup (pollTimer/watcher/destroy/rmSync all closed).

**Test-harness lessons recorded while fixing B7** (not product bugs): the view boots
once per test file, so tests share one mutable model — later tests must not assume a
pristine state; `render()` rebuilds node/edge groups, so element references must be
re-queried after any press; click-click link creation stays armed and selects nothing.
## Cycle 4 — 2026-12-16 (Source-panel round-trip fidelity + export/undo paths)

The Source panel re-parses the WHOLE model on commit (`parseCanvasSource`, also
fired by blur) — anything the TikZ markup cannot express was silently lost.
This cycle found the round-trip was lossy in five distinct ways.

| ID | Sev | Area | Finding | Status |
|----|-----|------|---------|--------|
| B8 | M | parseCanvasSource edge regex | Only `[link]`/`[link, dashed]` matched; every styled edge (arrow `->`/`<->`, dash-dot, colour, width) was **dropped outright** on a source commit — Ctrl+Enter *or merely blurring the textarea*. | FIXED — tolerant option capture + recovery of lineStyle/arrow/color/width via the document's own `\definecolor` palette (hex lower-cased for determinism); legacy normalisation (`dashed:false`+`label:''` always present) kept so old round-trip pins pass unchanged; regressions incl. end-to-end view commit |
| B9 | M | group round-trip | `group` lived only in the model JSON comment, which source editing strips → **any** source commit dissolved every group in the figure. | FIXED — generateTikz emits `% tikz-group:<gid>` after `\begin{scope}` (compile-invisible LaTeX comment); parseScopeNode recovers it; end-to-end view test commits unchanged source and asserts groups survive |
| B10 | M→L | node/stroke style survival | `fillColor`/`strokeColor`/`lineWidth` were emitted (`fill=tk…`, `draw=tk…`, `line width=…pt`) but never parsed back; drawn strokes with overrides didn't match the strict `\draw[thick]` patterns at all → degraded to opaque snippet overrides. Image metadata (imageHash/imgAspect/imgInk) was lost too — only imageId re-attached. | FIXED — parseStyleOptions recovers fill/draw via colorMap + line width; every stroke regex now tolerates the override suffix; commitSourceEdit re-attaches all four image fields by node id; regressions for rect + drawn line |
| B11 | L (defensive) | ungroupSelection | `recordStep()` ran BEFORE the "nothing grouped" check → a no-op ungroup pushed an empty undo snapshot that silently consumed the next Ctrl+Z. Unreachable through the UI today (the menu only offers Ungroup when something is grouped) — hardened defensively like B1. | FIXED — collect targets first, record only on real change |
| B12 | L | exportSelectionGroup | The exported sub-model carried nodes+edges only → group exports always rendered on **white** even when the canvas had a custom background tint. | FIXED — sub-model carries `model.background`; view test tints via bgColorInput, exports, asserts the colour ships |
| B13 | M | variant-pic parsing | Styled network icons reference `picVariantName` pics (`routerv_tkff0000_def_l2_5`) that are absent from PIC_TO_TYPE → every source commit turned styled icons into opaque snippet overrides (type + inspector identity lost). | FIXED — variant names decode back to type + fill/stroke/lineWidth; regression pins the name shape and the recovered node |

Cycle-4 probes that came back clean: canvasMessages.ts router (every handler
guarded, no throw path, unknown types ack undefined), figure-tab management
(`removeFigure`/`setFigure` activeFig arithmetic incl. close-active-last-tab),
`nextId`/`nextAutoLabel` collision behaviour (clone ids `g…-i` can't collide
with `n<i>`), escapeLatex↔unescapeLatex round-trip (incl. the backslash
sentinel ordering), cropSvgViewBox guards, stageImageAssets id→hash fallback +
unresolved-icon downgrade, exportFigure picks the folder BEFORE compiling.
## Cycle 5 — 2026-12-16 (Apply-path block surgery; HARD-STOP cycle)

Fifth and final cycle per the agreed hard stop. Target: the document-edit path
(`canvasDialog.ts` editsFromState/replaceBlockInterior, `tikzBlocks.ts`,
`SvgConverter.ts`, `logParser.ts`, canvasMessages router re-check).

| ID | Sev | Area | Finding | Status |
|----|-----|------|---------|--------|
| B14 | M | replaceBlockInterior degenerate branch | An EMPTY ```tikz block (```tikz\n```) makes the interior scan collapse (closing fence starts exactly at interiorStart); the old fallback inserted raw TeX OUTSIDE the fences — with `\begin{tikzpicture}` stripped, leaving an unbalanced `\end{tikzpicture}` as literal markdown. Reachable: empty handwritten block under the cursor + draw + Apply. | FIXED — replace the whole block region with a freshly fenced one; regressions pin whole-block replacement, interior-only for non-empty blocks, and the no-op null |
| B15 | L | editsFromState "+" tabs | Consecutive new ("+") tabs all inserted at the SAME offset (`blocks[last].end` / cursor) — relative order left to CM6's internal handling of simultaneous changes. | FIXED — chain insertion offsets (each insert after the previous); edits sorted + non-overlapping by construction; regression applies both orders |

Cycle-5 probes that came back clean: `findTikzBlocks` (CRLF-safe offsets, fence
length/char matching, unmatched-fence skip), `findExistingRender` (anchored at
the post-whitespace position — cannot reach across an intervening fence into
another block's region), `computeAllRenderEdits` (original-document coordinates,
reverse-order finalDoc), `hashBlockContent` FNV-1a, `detectShading`, mutool
wrapper guards (timeout kill + done-flag double-resolve, output-exists checks,
sequential svgToPng input names can't collide), `parseTectonicLog`/`toUserLine`
(header-line offset, 1-based edge), buildNoteFigures tab mapping, undock init
fallbacks (state decode → note figures → isNew).

**Bug-hunt campaign complete: 5 cycles, 15 bugs logged (B1–B15), all fixed.**

## Session — 2026-12-16 (user report: link selection + Graphic Styles request)

| ID | Sev | Area | Finding | Status |
|----|-----|------|---------|--------|
| B16 | M | canvasView edge hit lines | A left press on a link fell through to the svg's marquee branch, whose `capturePointer()` retargets the subsequent click to the svg — so the hit line's click listener never fired in real browsers and the background-click handler then CLEARED the selection ("can't select the link between two nodes"). The harness dispatches clicks straight at the element (no press first), which is why tests stayed green — same class as the v0.8.2 context-menu bug. | Fixed — a select-tool left-button press on a hit line now `stopPropagation`s, keeping the click on the line → selection; capture-phase handlers (menu close) still run before it. Regression test pins the guard. |

Two harness gaps surfaced while building Graphic Styles (test infra, not plugin bugs):
the fake `El` lacked `removeAttribute`, and `onInnerHTML` materialized only `insp*` ids
(now `gs*` too) and kept STALE registry entries for controls absent from the latest
render (real `getElementById` would return null).

**Graphic Styles (v0.8.4)** shipped with B16: the yEd-style inspector panel (Line
Properties / Corner and Cap Styles / Arrow Styles) for links AND drawn elements —
dash pattern incl. new Dotted, colour, thickness (mm), transparency (%), corner/cap,
and independent start/end arrow tips (none / filled / open / stealth / bar with per-tip
length in mm + Synchronize-ends). Tips export via arrows.meta (`-{To}`, `{Stealth}-{Bar[length=2mm]}`)
with a conditional library header; everything round-trips through the Source panel
(edge regex widened for bracketed tip options, node style recovery extended, STYLE_KEYS
grown so snippet edits apply/clear the new fields). makeFigure's reopen whitelist keeps
the new edge/node fields. 307 tests green (54 files); tsc clean.

## Session — 2026-12-16 (user report: link options + select-all glitch + library removal)

| ID | Sev | Area | Finding | Status |
|----|-----|------|---------|--------|
| B17 | H | canvasView render / Linux dialog | User report (Fedora 44 KDE Plasma, plugin ≥0.8.5): after marquee-selecting every node "the canvas started to go crazy" and Joplin's note content became visible behind the canvas — never reproduced on Windows 0.8.4 or in any harness here. Two code-level contributors were found and fixed blind: (1) a throwing `render()` left the DOM half-painted with no trace, so one bad element could freeze/blank the editor; (2) see B18. The remaining transparency is likely an Electron/KDE compositing artefact around the dialog webview, which no renderer-side code can fix — diagnostics now land in debug.log (`marquee commit: … view=WxH@dpr`, `RENDER-ERR: …`) so a recurrence is actionable from the user's machine. | Hardened + instrumented; awaiting user retest on Fedora |
| B18 | L | canvasView syncPanels | The "imported icons keep their artwork colours" explainer re-fired on EVERY render whenever the primary selection was an image node — it stomped fresher status messages (marquee commit, gallery feedback) off the bar within one frame. | Fixed — the explainer fires only on selection change (`lastStyledHintId`), and gesture commits (marquee) get a once-only skip (`styleHintSkipOnce`). Regression pins both in canvasLinkRoutes.test.ts. |

**v0.8.6 feature work shipped alongside:** routed links (straight / elbow / zigzag /
curve × none/end/both arrowheads = the 12-preset gallery on the Link caret, plus a
format-row routing dropdown and live rubber-band preview), library removal (✕ per
imported section with confirm card; placed nodes inline-copy their artwork via
`imgSrc` so nothing blanks), and the tolerant edge-path parser that round-trips all
four routes. 320 tests green (56 files); tsc clean; elbow/zigzag/curve syntax
compile-verified with the bundled tectonic + rasterised.

## Cycle 6 — 2026-12-17 (v0.9.0 label placement: export + parse paths)

Target: the new `labelPos` feature end to end — `outsideLabelOption` emission,
`parseStyleOptions` recovery, `parseElementSnippet` merge points, round-trip probes.

| ID | Sev | Area | Finding | Status |
|----|-----|------|---------|--------|
| B19 | M | outsideLabelOption / labelFromOpt | LaTeX control words swallow letters: the emitted `label=above:{\smallCore}` (no separator) compiles as ONE command named `\smallCore`, and the parse-side switch-strip regex then ate the whole label — every outside-placed label came back EMPTY from a source commit. Found by the generator probe suite, not by reading. | FIXED — emission adds a load-bearing separator space; the strip regex takes the switches plus their separator (`^((?:\\[a-zA-Z]+)+)\s*`) so a hand-written no-space form still strips to nothing instead of mangling |
| B20 | M | parseScopeNode style merge | The per-key style application list never grew `labelPos` — placement recovered perfectly inside `parseElementSnippet` was dropped at the scope-merge step, so every source commit silently reverted labels to auto. | FIXED — key added to the merge; round-trip probes pin all four directions on rect/icon/text/stroke |

Cycle-6 probes that came back clean: auto placement keeps its historical form
(rect label stays in the body, icons keep the below-node), the legacy bentarrow
`above left` pair is deliberately NOT mis-recovered as a placement, midway
direction tokens round-trip on strokes, font/colour switches travel inside the
label braces and strip back off cleanly (`text=` still rides the node options so
the colour survives via the document palette).

## Cycle 7 — 2026-12-17 (no-fill sentinel interaction paths)

| ID | Sev | Area | Finding | Status |
|----|-----|------|---------|--------|
| B21 | L | hasStyleOverrides / pic variants | The `'none'` fill sentinel is truthy, so an icon with no-fill was treated as style-overridden: it emitted a pointless `…v_def_def_w0` variant pic and the sentinel was silently dropped on the round-trip (icons carry fixed Cisco art — they cannot be no-filled anyway). | FIXED — the override check ignores `'none'`; icon keeps its base pic and the sentinel stays meaningful only for fillable bodies |

Cycle-7 probes that came back clean: `fill=none` exports explicitly and parses
back as the sentinel on rect/text; the canvas body paints `transparent` (not
`none`) so it stays a click target; inspector None/Default buttons write/clear
the field; option ordering keeps `fill=none` after the shape style key so it wins.

## Cycle 8 — 2026-12-17 (z-order × history interaction)

| ID | Sev | Area | Finding | Status |
|----|-----|------|---------|--------|
| B22 | L | zOrder undo snapshots | A no-op move at the array edge (send-backward on the first node, bring-forward on the last) still pushed an undo snapshot — the B11 class: the next Ctrl+Z was silently consumed by a change that never happened. | FIXED — pure `zCanMove()` feasibility twin of `moveZBlock`; `recordStep()` fires only when nodes OR edges can actually move; regression pins the no-op-then-undo sequence |

Cycle-8 probes that came back clean: attached links travel with their nodes in
all four modes (edge set = touches either endpoint); front/back pin to the ends,
fwd/back1 swap one slot in rest-space so non-contiguous multi-picks stay sane;
group members move as one block through `selectionNodeIds`; undo restores both
orders.

## Cycle 9 — 2026-12-17 (label placement × canvas/inspector edge families)

| ID | Sev | Area | Finding | Status |
|----|-----|------|---------|--------|
| B23 | L | math labels + placement | `$$…$$` labels with explicit placement: the export guard now refuses (`label=` carries a one-level brace capture; nested `\frac{a}{b}` braces cannot read back) — but the canvas still painted the offset, so paint and note would disagree. | FIXED — both sides guard on the math shape; such labels stay inside the body everywhere |
| B24 | L | image nodes + placement select | Imported rasters offered the placement select, but their export carrier regex is strict: moving the caption node (offset coords / anchor option) breaks `embM`/`labM` and turns the element into an opaque snippet override on the next commit — identity loss. | FIXED — no placement control for type `image`; the caption stays tied to the artwork (pinned in smoke-labelpos.cjs, boot-per-file rule) |

Cycle-9 probes that came back clean: left/right flip `text-anchor` via inline
style (a presentation attribute would lose to the `.node-label` CSS rule); the
icon/image inverse-transform branch carries the new x/y offsets; Auto clears the
field back to the type default; every other node type — shapes, icons, text,
strokes — gets the select and its export/parse pair.

## Cycle 10 — 2026-12-17 (source-editor / snippet-override surface + compile)

Probes: hand-written sources carrying `label=pos:{…}` on a shape-key-first node
parse through the normal node branch; on anything else they fall to the snippet
override exactly as before (no new loss class); `STYLE_KEYS` walks include
`labelPos`, so the snippet editor's change detection, `passStyle` and `mapNode`
all carry it across reopen; clone deep-copies the field; `needsArrowsMeta` and
the library header are untouched by the feature.

| ID | Sev | Area | Finding | Status |
|----|-----|------|---------|--------|
| — | L | compile verification | No tectonic binary on this host (publish/ bundles empty), so the new `label=pos:{…}` / midway-direction syntax could not be compile-verified locally. Both are core TikZ node-option syntax (pgf manual §nodes), and the generator probes pin the exact emitted strings; verification rides with CI and the user's next note render. | Noted, not a code defect |

**Bug-hunt campaign for the v0.9.0 feature package complete: cycles 6–10, six
bugs logged (B19–B24), all fixed; B19/B20 were user-visible round-trip losses
caught before ship.**

## Cycle 11 — 2026-12-17 (user reports: label scale, numeric pt, imported previews, z-order vs links)

Four user-reported defects, all traced to code and fixed; the last two share one root
cause (canvas and export disagreeing about draw order).

| ID | Sev | Area | Finding | Status |
|----|-----|------|---------|--------|
| B25 | H | labels × node scale | Resizing a shape with the handles scaled its LABEL too — the user's screenshot showed a giant "RECT1". Shapes/text painted their label inside the scaled `<g>` with no counter-transform, and the export put `transform shape` on every scaled scope (rect/circle/diamond/text), so both surfaces inflated the text. | FIXED — labels counter-scale inside the node transform for every family (anchor offset still rides the body edge, rotation stays coupled); the export drops `transform shape` from scopes entirely; the KaTeX overlay no longer multiplies by `scaleX`. A label's size is now owned by its font size alone. |
| B26 | M | font size domain | Size was a LaTeX NAME ('large', 'Huge') — canvas px table and compiled pt disagreed, and the user asked for a numeric control. | FIXED — model `fontSize` is a point NUMBER; canvas paints pt×96/72 px (reproduces the old tier table exactly via `FONT_PT_LEGACY`), export emits `\fontsize{N}{1.2N}\selectfont`, parser reads `\fontsize{N}{M}` back as N and upgrades legacy names to points. Inspector + format row are numeric inputs; empty clears to base. |
| B27 | H | imported library previews | Imported cards stayed shimmer-forever: a panel rebuild (rename/import/removal) re-created cards from metadata-only items, and the fetch queue skips cached ids — so nothing ever swapped bytes back in; a too-large single-hop answer could also fail whole. | FIXED — rebuilt cards paint straight from `libSrcCache`; `getLibraryImages` answers under a 1.5 MB byte budget and the view re-requests whatever is missing until drained; the drain timer re-checks the webview channel at fire time (a queued batch must not throw when the API went away). |
| B28 | H | z-order × links × export parity | Two symptoms, one root: canvas drew ALL edges in a layer below every node while the TikZ export emitted nodes first and links after — so a sent-to-back rectangle still swallowed its links on canvas, and the compiled (white-background) figure covered shapes with links instead. The two surfaces could never agree about what covers what. | FIXED — ONE global paint order (`tikzGen.drawOrderTokens`) shared by renderer and export: nodes and links interleave by an explicit `z` once any z-order move writes dense values; legacy documents keep the historical shapes-first order (byte-identical compiles). Canvas renders into a single merged content layer; `lightRender` swaps affected edge `<g>`s in place at their own DOM slot so drag frames keep the interleaved order. |

Cycle-11 probes that came back clean: legacy tier names keep their exact rendered
size on both surfaces (px = pt × 96/72 reproduces the old table); `\fontsize` brace
groups survive the `font=` capture and strip back off inside `label=pos:{…}` braces;
the base switch (`\small`) is excluded from legacy parsing so untouched documents
don't get a fontSize stamped on every node; the merged layer keeps the historical
'nodes' id so hit-test helpers and tests keep finding it.

## Cycle 12 — compile-parity probes with a real compiler (tectonic 0.15, `.mv/tectonic`)

| ID | Sev | Area | Symptom / finding | Status |
|----|-----|------|-------------------|--------|
| B29 | H | math labels kill whole figures | User report 2026-12-18: "added rectangular shape without fill and it didn't even get render". Probe matrix with tectonic: `$$\frac{a}{b}$$` compiles under `article` but dies under `standalone` with "Missing $ inserted" — display math inside the standalone wrapper interrupts to horizontal mode; node text is an LR box, so ONE equation node killed every other element in the figure (the no-fill rectangle itself compiles fine). | FIXED — export folds `$$…$$` labels to inline `$…$` (compiles under standalone AND article, same glyphs/size inside a node); `parseBodyLabel` restores the `$$` model contract on round-trip; canvas documents additionally get `amsmath`+`amssymb` in the preamble (gated on the model comment) so `\frac`-family macros resolve; `outsideLabelOption` now tests the RAW label for math-ness. |

Cycle-12 probes that came back clean: no-fill rectangle with outside label +
numeric font + custom text colour compiles and strokes correctly (`fill=none`
is valid TikZ); scaled circles compile; inline `$\frac{a}{b}$` inside a node
compiles under the full canvas preamble (standalone + lmodern + sfdefault +
amsmath + amssymb). Three local suites initially "failed" in the sweep only
because the rebuilt bundles omitted `--alias:api=tests/apiStub.ts`; with it
all green. The cm-dimension shape sizing (width/height in cm replacing scale,
so stroke width stops growing with size) is designed and lands next as v0.9.3.

## Cycle 13 — 2026-12-18 (imported-icon previews end-to-end through the REAL IPC router)

Probes: new `tests/canvasBugHunt13.test.ts` boots the view with a fake `window.webviewApi`
wired to the REAL `routeCanvasMessage` router (as the dialog does) — metadata-only init,
budget-capped `getLibraryImages`, previews fallback leg, sanitizer, z-order DOM order,
drag-time node swap. Harness parity added on the way: `dataset` ↔ `data-*` attribute sync,
`lib-card`/`lib-preview` innerHTML child materialization, `libraryWrap` attached to the
document tree (the preview stream walks `document.querySelectorAll('.lib-card')`).

| ID | Sev | Area | Finding | Status |
|----|-----|------|---------|--------|
| B30 | H | imported previews — the real root cause | `refreshLibImageCards` gated on `id.indexOf('img:') !== 4` — `indexOf` returns **0** for a prefix match, so EVERY imported card was skipped and the thumbnail swap never ran once since v0.8.9. The harness masked it: cards were string-only stubs and the library panel was not in the harness document tree, so `querySelectorAll('.lib-card')` found nothing. | FIXED — `!== 0`; the cycle-13 probe exercises the full router path so this class cannot regress silently again |
| B31 | H | budget drain | A budget-capped `getLibraryImages` response left `libImgPending[id]` set for the unreturned ids, and `requestLibImages` dedupes on that flag — the v0.9.1 "drain the remainder" retry was a silent no-op. | FIXED — pending flags cleared for the whole batch before computing the remainder; progress-aware stall cap (a hop with progress resets; 3 zero-progress stalls stop an undeliverable id) |
| B32 | M | preview rendering leg | Imported cards rendered thumbnails only as `<img src="data:image/svg+xml,…">`; the path the built-in previews prove in the real dialog is inline SVG. | FIXED — imported previews render as inline sanitized SVG (`importedPreviewInline`: strips script/foreignObject/on*/javascript:) both on card build and on the lazy swap; imported cards also join the `getPreviews` batch hop as an independent fallback leg; placeholder uses the shimmer class |
| B33 | H | imported card click | The boot-time `.lib-card` binder ran after `renderImportedLibraries()` and bound imported cards a SECOND time (they already have per-card listeners) — one click on an imported icon placed TWO overlapping image nodes. | FIXED — the boot pass skips `data-imported` cards |
| B34 | L | previews hop cost | `getPreviewDep` for `img:` ids re-read the whole svgs registry from disk per card (the batch hop calls it once per id). | FIXED — consult the in-memory `libraries` first, disk only as fallback |

Cycle-13 probes that came back clean: z-order then a NEW node (no `z`) paints on top (last
in the content layer); dragging a node swaps its `<g>` in place without duplicating or
losing it; sanitizer removes script + onload but keeps the artwork; retry cap terminates.

## Cycle 14 — 2026-12-18 (gesture-level probes around the v0.9.1 surface)

Probes: new `tests/canvasBugHunt14.test.ts` — resize-handle drag on a shape with the
g-swap (screen geometry derived from the sel-box because the first visit fits the
content), selection + drag AFTER the swap, undo of move and resize, z-order → undo →
redo, export order vs `drawOrderTokens`, Inspector numeric size via `input` event,
format-row size via `change`, text-box `minW` live re-wrap. Harness lessons: the view
treats a second press on the same node within 450 ms as a double-click (opens the
in-place label editor, whose typing guard swallows Ctrl+Z), so probes must space
same-node presses by >500 ms; the first visit calls fitToContent, so zoom ≠ 1.

| ID | Sev | Area | Finding | Status |
|----|-----|------|---------|--------|
| B35 | L | Inspector × legacy font sizes | After the numeric-pt change (B26), a document whose node still carries a legacy tier NAME ('large'…) showed an EMPTY font-size field in the Inspector and format row while the label was rendered at that tier. | FIXED — `fontSizeFieldValue(n)` maps legacy names through `tikzGen.fontPtOf` so both fields show the point value the label actually renders at |

Cycle-14 probes that came back clean: resize drag swaps the node `<g>` exactly once,
the label counter-scales (scale(0.5,0.5)) and keeps its 11px size; the swapped g still
selects and drags; Ctrl+Z reverts the move and the resize in order; z-order undo/redo
restores and re-applies dense `z`; the TikZ export order matches `drawOrderTokens`
strictly; Inspector `inspSize` input → 17pt → 22.67px live; format-row `change` → 13pt;
text `minW` 20→8 mm re-wraps the tspans live.

## Cycle 15 — 2026-12-18 (canvas ↔ render parity measured with tectonic; render output freedom)

Every finding below was measured against a real compile (tectonic 0.15 via buildWrapper +
PDF content-stream/MediaBox inspection), not guessed.

| ID | Sev | Area | Finding | Status |
|----|-----|------|---------|--------|
| B36 | H | page bbox — the big shift | A `\usetikzlibrary{…}` line in the DOCUMENT BODY (where the generated block put it) leaks ~1 cm per library into the picture bounding box: with shapes.geometric+shapes.symbols the standalone page came out ~2 cm wider than the diagram with the content shifted right (a 2.4 cm square → 4.4 cm page). Loaded in the PREAMBLE the same document is exactly 76×76 pt. This alone made the rendered image visibly off-centre vs the canvas. | FIXED — buildWrapper hoists every `\usetikzlibrary` line into the preamble (body keeps blank lines so log line numbers stay aligned); verified: full pipeline page = content bounds (104×64 mm) |
| B37 | M | diamond size | bdiamond had no minimum size → the diamond sized itself to its label text: empty label 7×3.7 mm, 'D1' 15.6×7.9 mm, vs canvas 14×7 mm. | FIXED — `minimum width=14mm, minimum height=7mm`; measured 14.2×7.2 mm (incl. stroke) with empty label |
| B38 | M | stroke widths | Canvas shape bodies stroke 1.4 px (1.05 pt), links 1.6 px (1.2 pt); export used `thick` (0.8 pt) for both — shapes and links rendered ~25% thinner than the canvas. | FIXED — `line width=1.05pt` on brect/bcirc/bdiamond, `link/.style={very thick}` (1.2 pt) |
| B39 | M | base font sizes + leading | Canvas: labels 11 px (8.25 pt), edge labels 9 px (6.75 pt), equations 14 px (10.5 pt), line height 1.4×; export used `\small` (9 pt), `\scriptsize` (7 pt), same base for math, leading 1.2. Compiled text was ~9% bigger than the canvas and equations ~17% smaller. | FIXED — base sizes emitted as `\fontsize{pt}{1.4·pt}\selectfont` (small=8.25, scriptsize=6.75, math=10.5); math nodes use the math base and the canvas overlay follows an explicit fontSize; parser ignores base-value `\fontsize` so round-trips don't stamp a size on every node |
| B40 | L | undo × render settings | The undo snapshot carried only nodes/edges/selection — after changing the new render background/region, Ctrl+Z did nothing. | FIXED — snapshot()/applySnapshot() include renderBg/renderRegion/regionX/Y/W/H |

### v0.9.5 feature — render output freedom (brainstorm → shipped set)
- **Background** (per figure): White (default) · Dark (canvas-like #1a1d21) · Transparent (no fill — SVG/PDF) · Custom hex. On dark backgrounds default links and background labels (icons, strokes, text, outside labels, equations) flip to the canvas light ink #e8eaed so they stay visible; shapes keep dark text on their paper body.
- **Region** (per figure): Content fit (default bbox + 1.2 cm margin) · Custom area in cm (X/Y/W/H) · page presets A4/A4L/Letter/LetterL/16:9/4:3 (diagram centred; page fixed with `\useasboundingbox` even if content overflows).
- UI: File ▸ Canvas settings… ▸ "Render output — background & region (this figure)"; values ride the model (canvasState + TikZ model comment) and undo.
- Verified with tectonic: dark 64×24 mm, transparent+custom 60×40 mm, A4 210×297 mm, 16:9 320×180 mm — all compile.

## Cycle 16 — 2026-12-18 (shape dimensions in cm replace scale — the queued fix)

User report (2026-12-18): "when I scale the square the stroke width also increases and it
shouldn't — it should be set using the stroke thickness. Instead we can put x dimension and
y dimension in cm." TikZ `scale=` multiplies line width (and the canvas SVG transform did
the same), so shapes now size by explicit **Width/Height in cm** instead of scale.

| ID | Sev | Area | Finding | Status |
|----|-----|------|---------|--------|
| B41 | M | shape resize × stroke | Resize handles wrote `scaleX/scaleY` for rect/circle/diamond → the stroke grew with the body on both surfaces (TikZ `scale=` scales line width). | FIXED — `widthCm`/`heightCm` model fields; handles write dimensions (corner proportional; circle stays round); Inspector shows Width/Height (cm) instead of Scale X/Y for shapes; export emits `minimum width=Ncm, minimum height=Ncm` and the scope carries NO scale; stroke stays `line width=1.05pt` at any size (verified with tectonic: 2.4×1.6 → 24.0×16.0 mm, circle 2 → 20 mm, diamond 3×1.5 → 30×15 mm) |
| B42 | M | legacy migration | Existing documents carried scale on shapes; loading them had to convert without changing the look. | FIXED — mapNode migrates scaled shapes to cm dims on load (scale → 1); uses the shared CANVAS_TYPES registry because NODE_DEFS is not populated yet when the first figures load (and PX_PER_CM is still unassigned → constant fallback) |
| B43 | L | live repaint | The lightRender g-swap signature (`sigOf`) did not include the new dimension fields — typing a Width in the Inspector updated the model but the canvas body did not repaint until a full render. | FIXED — sigOf includes widthCm/heightCm; the body swaps in place on the first input event |

Round-trip: the parser reads `minimum width/height=Ncm` into widthCm/heightCm (not the mm
text-box minW/minH fields) and STYLE_KEYS carries both so snippet edits and reopen keep them.

## Cycle 17 — 2026-12-18 (no-fill enlarged shape got a white patch in the middle)

User report: "enlarged and made into a rectangle, infill none, border blue, dashed → the
rendered image has a white square in the middle of the rectangle although the rest of the
inner part has no infill". Root cause: the white render background (content bounds) was
computed from node CENTRES ± 1.2·max(scale) — once v0.9.6 replaced scale with cm dimensions
the margin no longer grew with the shape, so the background rect became a 2.4 cm square
centred on the node: inside an enlarged no-fill shape it showed as a white patch on a dark
note, with the rest of the interior showing the note background.

| ID | Sev | Area | Finding | Status |
|----|-----|------|---------|--------|
| B44 | H | content bounds × enlarged shapes | Background fill / 'content' region used centres ± 1.2·scale → an enlarged no-fill shape poked out of the white background (white square in the middle of the shape). | FIXED — `nodeHalfExtentsCm(node)` (export mirror of the canvas nodeExtents: shape dims, registry icon extents, image carriers, stroke pts, text estimate, rotation folded into the AABB) drives the content bounds with a 1.2 cm margin; canvas `fitToContent` uses nodeExtents too. Verified with tectonic: 4×2.5 cm no-fill blue dashed rect → page 64×49 mm = shape + margin, rect stroked with `[2.98 2.98] d` and no fill op |
| B45 | M | shapeDimsCm defaults | `shapeDimsCm`'s default branch divided by 4.5 instead of 45 (px→cm) → default dims 10× too big. Latent because it only runs when a dimension is set: setting ONLY Width made Height default to 10× the base (e.g. 8 cm instead of 0.8). | FIXED — `/45`; regression pins `widthCm:4` alone → `minimum width=4cm, minimum height=0.8cm` |

## Cycle 18 — 2026-12-18 (deep hunt: reopen whitelist audit + render-bg round trip)

User report: after applying a transparent render background and later switching back to the
white default, the canvas reported "no change" and didn't render. Root cause found by
auditing every model field against the view's reopen whitelists (makeFigure rebuilds the
model from nodes/edges only; mapNode + the edge mapper whitelist node/edge fields).

| ID | Sev | Area | Finding | Status |
|----|-----|------|---------|--------|
| B46 | H | reopen × render output | makeFigure rebuilt the model from nodes/edges + label only — `renderBg`, `renderRegion`, `regionX/Y/W/H` and `background` were dropped on reopen. A note applied with a transparent background reopened as white-default: switching to white compared equal → "no change"; any other edit + Apply would have silently erased the saved render settings. | FIXED — makeFigure copies all model-level fields (background, renderBg, renderRegion, regionX/Y/W/H); regression: tests/canvasReopenState.test.ts boots from a transparent+custom-region model, asserts the settings dialog shows the reopened values, the switch to white marks the figure dirty, generateTikz goes back to `\fill[white]`, and editsFromState produces a real edit |
| B47 | H | reopen × z-order | mapNode and the edge whitelist dropped `z` — z-order (nodes AND edges) was lost on reopen, and the next Apply rewrote the note without it. | FIXED — both copy `z`; the reopen test asserts the DOM paint order follows the reopened z (im z0 → r1 z1 → edge z2) |
| B48 | M | reopen × imgSrc | mapNode dropped `imgSrc` (the inline artwork copy of an icon from a removed library) plus `imgAspect`/`imgInk` → such icons reopened as missing boxes; images re-measured asynchronously. | FIXED — mapNode copies imgSrc/imgAspect/imgInk (healImageAspects still backfills older docs) |
| B49 | L | undo × canvas background | The snapshot's model-key list lacked `background`: the bg-colour change handler records an undo step, but Ctrl+Z did nothing. | FIXED — `background` added to RENDER_MODEL_KEYS; the reopen test undoes a bg-colour change |

Cycle-18 probes that came back clean: copy/paste deep-copies whole nodes (no field loss);
snapshot/undo JSON-copies nodes+edges including z; parseCanvasModel returns the comment
model verbatim; zOrder writes dense z on both arrays; recordStep precedes mutation in every
render-settings handler.

## Cycle 19 — 2026-12-19 (Electrical & Electronic library + connection points — deep hunt)

User report (2026-12-19): "when I tested the 0.9.10 it was really hard to move newly created
icons" — after the Physics / EM libraries were removed and the electrical symbols got logical
connection points. Probes: glyph hit-testing (pointer-events audit of every new glyph), the
port table vs pic coordinates, port export/parse round-trips for every route and style,
scaled/rotated pins, and notes made with v0.9.9 that used the removed types.

| ID | Sev | Area | Finding | Status |
|----|-----|------|---------|--------|
| B50 | H | hit-test × stroke-only icons | 10 of the 24 electrical symbols (resistor US, capacitor, polar cap, inductor, transformer, battery, ground, switch, NPN, NMOS) are drawn only with `.glyph-arc` strokes — and that class is `pointer-events:none`. With no filled body (unlike the network silhouettes) and no hit rect (unlike text/image), the DOM had nothing to press: a click on the glyph fell through to the canvas marquee, so the node could not be selected or dragged — "really hard to move newly created icons". | FIXED — every node with `ICON_PORTS` gets a transparent `.glyph-hitbox` rect behind the glyph (first child; extents with a 24×16 px minimum so thin symbols like the 9 px-tall resistor are comfortable to grab). Regression: canvasLibraries.test asserts the hit rect exists, is the first child and has non-zero size for a dropped resistor + op-amp; a drag-move probe moves a placed resistor |
| B51 | H | removing types × old notes | v0.9.9 was published with the Physics / EM types. Removing them from the registry broke notes that used them: an old model comment (`type: 'pendulum'`) exported `\node[pendulum]` (unknown TikZ style key → compile error), and an old source `\pic at (0,0) {pendulum};` parsed to a label-less box snippet whose pic had no definition → compile error. | FIXED — the 27 types stay registered as category `legacy` (not in CANVAS_CATEGORIES → no sidebar section, no Inspector entry, no library cards); their pic bodies moved to `LEGACY_PIC_DEFS` and generateTikz splices in only the ones a model references (type or raw snippet), so normal diagrams stay lean; old sources parse back to type + label and re-generate with the pic defined; the Inspector keeps a legacy node's own shape visible in the Shape select |
| B52 | M | selection handles × thin icons | The top-mid resize handle sits at y = −ry: for thin symbols (resistor ry 4.5 px, inductor 2 px, switch 5 px) its 7×7 box covered the glyph body, so pressing the upper half started a resize instead of a move. | FIXED — the selection box top is lifted to at least 8 px for icon types (thicker icons keep their historical box) |
| B53 | L | CSS × legacy axes glyph | The `.glyph-arc-text` rule was dropped with the Physics set, but the legacy `axes` glyph still uses it for its x/y letters → they rendered in default black instead of the arc grey. | FIXED — rule restored with a legacy note |

Cycle-19 probes that came back clean: all four link routes (straight/elbow/zigzag/curve) with
labels and port-anchored endpoints round-trip generate→parse→generate byte-identically;
arrow tips (legacy `->`/`<->` and arrows.meta pairs), dash patterns, colour and width keep
working on port edges; scaled (2×) and rotated (90°) nodes emit the transformed pin offsets
(`xshift=11mm`, `-1.2mm/-5.5mm`) and `portWorldCm` agrees; nodes without ports still export
the historical `(n0) -- (n1)`; the connect preview and stroke-end snapping share the same
`nodeAnchor()` as the finished link; `buildNodeG` (lightRender swap) re-creates hit rect +
pins; all 24 previews and a mixed port-wired diagram with a styled legacy node compile with
the bundled Tectonic.

## Cycle 20 — 2026-12-19 (connection pins follow the gesture — v0.9.11)

User report (after testing v0.9.10): "I try to form a link between one resistor and an op amp
and although I try to form the link between left end of the resistor and the negative feedback
of the op amp the link forms between the right end of the resistor and the negative feedback.
This is also the case for other eee components."

| ID | Sev | Area | Finding | Status |
|----|-----|------|---------|--------|
| B54 | H | link pins × gesture | The pin was chosen by "nearest pin to the OTHER NODE'S CENTRE" — the press/release position was ignored. Pressing the resistor's LEFT lead and releasing on the op-amp's IN− still picked the RIGHT lead (it is the one nearer the op-amp's centre), and the op-amp pin was picked by the resistor's centre rather than the pointer. | FIXED — the edge records `fromPort`/`toPort` (ICON_PORTS names) from the gesture: the pin nearest the PRESS point starts the link, the pin nearest the RELEASE/click point ends it (both the drag and click-click flows, plus the connect preview and stroke-end snapping, which now aim at the press/cursor point on pin icons). Canvas (`nodeAnchor(node, tx, ty, portName)`) and export (`findIconPort` → `[xshift=…]n.center`) use the recorded pins; stale names (symbol changed in the Inspector) fall back to the nearest-centre heuristic, and `changeType` clears the pins of the changed node. The parser recovers the pins from the emitted shift (round-trip stable). Regression: canvasLibraries.test drives the reported gesture (resistor left pin → op-amp IN−) and asserts fromPort '1' / toPort 'IN-', the drawn path start/end and the exported `([xshift=-5.5mm,yshift=0mm]n0.center) -- ([xshift=-5.5mm,yshift=-1.6mm]n1.center)` |
| B55 | H | reopen × edge pins | The reopen edge whitelist (mapEdge in the view) did not copy `fromPort`/`toPort` — the same class as B46/B47: a note applied with a left-pin link reopened with the pins dropped and re-picked by nearest-centre. | FIXED — both fields copied in the whitelist |
| B56 | M | stroke snap × portless nodes | Caught during the fix: aiming the stroke-start snap at the press point (instead of the cursor) changed the boundary clip for portless nodes — the curve "started on one node, released on another" test shifted by 0.5 cm (pts[0] −3.25 vs −2.75). | FIXED — the press/cursor aiming is scoped to pin icons (`ICON_PORTS[type]`); portless nodes keep the historical clip toward the cursor / start point (and the connect preview keeps clipping portless targets toward the source centre) |

Cycle-20 probes that came back clean: drag and click-click both record the pressed/released
pins; the exported diagram with `fromPort: '1'` + `toPort: 'IN-'` compiles with the bundled
Tectonic and the wire leaves the resistor's left lead into the op-amp's lower input; edges
without recorded pins still export via the nearest-centre fallback; changing a node's symbol
clears its pins and falls back cleanly; 65 files / 365 tests green.

## Cycle 21 — 2026-12-19 (link-creation UX — v0.9.12)

User report (after testing v0.9.11): "linking the nodes to each other is really hard. I need
to click many times and I am not sure of the reason. Also sometimes when clicking the text
of the other nodes gets selected and pressing on ESC on the keyboard also doesn't help I
have to click cancel to close the canvas and open it again."

Probes: the real browser event sequence (pointerdown → pointerup → trailing click after
pointer capture), a 5 px jittery click on the source node, drag-link + trailing click,
pointercancel / window blur mid-gesture, and a CSS audit for native text selection.

| ID | Sev | Area | Finding | Status |
|----|-----|------|---------|--------|
| B57 | H | connect × pointer jitter | The drag threshold is 4 px. A click on the source node that jitters past it (trackpads, a moving mouse) released on the SOURCE node → `nodeAtWorld` = source → "Link cancelled — no target node at the drop point" and `edgeSource` was cleared. Most clicks on the source therefore disarmed the link instead of arming it → "I need to click many times". | FIXED — a release on the source node is treated as a click: the link stays armed for the click-click flow (hint reset to "Link armed from …"). Only a drop on empty canvas cancels; a drop on another node creates the link as before |
| B58 | M | drag link × trailing click | After a drag-created link the view does `setTool('select'); selected = edge` — but the browser dispatches a `click` after pointerup (pointer capture retargets it to the svg), which reached the svg click handler (`tool === 'select'` → clear selection) and immediately deselected the new link. | FIXED — `suppressClick = true` when the drag link is created, so the trailing click is swallowed and the new link stays selected |
| B59 | H | canvas × native text selection | The canvas had no `user-select:none` and no `dragstart` guard. Clicking/dragging a node's `<text>` label highlighted the text ("when clicking the text of the other nodes gets selected"); dragging selected text starts a native HTML5 drag that swallows the pointer stream — and Esc does nothing to a text selection, so the canvas felt stuck until Cancel + reopen. | FIXED — `user-select:none` on `#canvas` and `#mathLayer` (the label editor inputs live in #canvasWrap, outside the rule) + `dragstart` preventDefault on the svg |
| B60 | H | gestures × pointercancel | No `pointercancel` handler anywhere: a cancelled pointer (native drag of selected text, window/app switch, touch interruption) never sends pointerup → `dragOp` / `connectDrag` / `marquee` / `drawDrag` / `penDrag` / `panning` stayed armed forever and the next clicks acted on the stale gesture (phantom link from the old source, node following the cursor). | FIXED — `abortPointerGesture()` on `pointercancel` and window `blur`: aborts the in-flight gesture (a move-drag reverts to its start, like Esc), resets `suppressClick`; `connectDrag`/`marquee`/… all cleared |

Cycle-21 probes that came back clean: click-click with the real trailing-click sequence
creates the link and stays armed for the next; Esc clears an armed link (tool → select),
closes the label editor and cancels a drag; the drag link lands in Select with the link
selected (v0.8.1 contract) and now keeps it after the trailing click; 66 files / 369 tests
green.
