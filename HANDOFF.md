# Handoff report — 2026-12-17 (read this first in the next chat)

Repo: `/home/cagin/Documents/Certifications/Joplin_TikZPlugin` · Joplin TikZ Canvas plugin.
State at handoff: **v0.9.0 tagged & pushed; CI publishes the per-platform `.jpl` assets**
(logo E-final shipped in
`0509fe4`, user-report fixes in `a870394`, no-fill + z-order in `440ddaa`, label placement
+ bug-hunt cycles 6–10; CI triage commits followed; release notes in v0.9.0.md).
Feature set now includes: label placement above/below/left/right on every node type
(inspector "Label" select; TikZ `label=pos:{…}` / midway directions, round-trips through
the Source panel), no-fill sentinel (`fill=none`, transparent-but-clickable bodies),
z-order bring/send front/back carrying attached links, Ctrl+C/V copy-paste, Esc that
cancels drags and clears both selections, imported-library previews on the batched hop.
Logo: `assets/logo.svg` (E-final dark: CM Sigma on dot grid, switch node, red accents) +
`assets/logo-light.svg` companion. Earlier startup-speed pass (v0.8.7–v0.8.9) record
unchanged: metadata-only init, batched image fetches, bar hidden at first statement;
debug.log (`openTikzCanvas:` / `[view]` lines) stays the source of truth for slowness.
`tsc` clean; **vitest OOMs on this host even for untouched files** — local gate is
`tsc` + `node smoke-labelpos.cjs` + generator probes; CI (`npm test`) is the real gate.

## 0. Resume checklist (next chat)
1. Read this file, then `git log --oneline -8` and `npm test`.
2. **One thing waits on the user:** B17 marquee-select-all retest on his Fedora machine
   (diagnostics land in debug.log). The logo verdict is DONE — E-final shipped with red
   accents, CM Sigma and darker paper-tile dots (`0509fe4`).
2b. Local test gate: vitest workers OOM here (sandbox-infra breakage, not repo code) —
   use `node smoke-labelpos.cjs` (view-level: label select / no-fill / z-order / image
   exclusion) and the generator probe pattern in `tests/canvasLabelPos.test.ts` bundled
   via esbuild (`npx esbuild src/tikzGen.ts --bundle --platform=node --format=cjs`).
   Rebuild `smoke-harness.cjs` after any canvasView/harness edit:
   `npx esbuild tests/canvasHarness.ts --bundle --platform=node --format=cjs --outfile=smoke-harness.cjs --alias:vitest=./smoke-vitest-stub.cjs`.
3. If the canvas still feels slow after v0.8.9, ask for debug.log again and read the
   timestamped stage lines; the two attributed culprits (8 MB init payload from embedded
   base64 image srcs; 22-message preview storm behind the bar hide) are fixed.
4. Release flow: bump `package.json` + `src/manifest.json` versions together, commit,
   `git tag vX.Y.Z`, push branch + tags. CI builds the release; never hand-build `.jpl`.

## 1. What the plugin is / current feature state
TikZ canvas editor inside Joplin: draw nodes/edges/curves/pen strokes, SVG library with
collapsible sidebars (Source, Library), inspector tab, Tools menu (Import SVG Library…),
toolbar strips to restore collapsed panels, F11 / File ▸ Full screen canvas (in-dialog
fullscreen — pins the dialog page to the viewport). Logo: `assets/logo.svg` (E-final dark
tile: Computer Modern Σ over a dot grid, switch node, red accents) + `assets/logo-light.svg`
paper companion + 18 px menubar mark. Version files that must stay in
sync: `package.json`, `src/manifest.json` (the build copies manifest into `publish/`).

## 2. Undock / real-OS-window saga — COMPLETE technical record
Goal: open the canvas in a resizable, movable OS window (true fullscreen via native F11).

History:
- v0.6.x: shipped in-dialog fullscreen as fallback; built `src/undock.ts` on top of
  `@electron/remote`'s `BrowserWindow`, loading Joplin's own copy from app.asar.
- Audit fixes (commit `e964406`): missing `outbox/` dir made every bridge request/response
  silently time out (incl. Apply in the undocked window) → `ensureBridgeDirs()`; heartbeat
  sweeper race could destroy a freshly opened undocked window before its HTML loaded →
  birth-time grace period; `isNew` edge case; dead code removed (`setZoom`,
  `clearMultiSelection`, `closeAllUndocked`). Clean elsewhere: no TODO/FIXME/console.log.
- v0.7.2: diagnostics — exact discovery-failure reason in hint + `debug.log`; probe3
  stack-trace scan for app.asar frames.
- User's Linux AppImage result (v0.7.2): probes 1–3 all failed. Hint verbatim key parts:
  probe1 path miss under `…/app.asar/services/plugins/plugin_index.html/node_modules/…`;
  probe2: **"@electron/remote is disabled for this WebContents. Call require(
  "@electron/remote/main").enable(webContents) to enable it."**; probe3: no app.asar frame.
- **Root cause established (this session, from extracted source):** the gate lives in the
  MAIN process — `app.asar/node_modules/@electron/remote/dist/src/main/server.js:318`
  rejects every IPC call whose sender webContents was not `enable()`d. Joplin enables it
  only on its main window, never on plugin dialog windows. Therefore NO renderer-side
  bypass exists; probes 1–3 can never succeed on a dialog window. The remote route is a
  confirmed dead end — do not retry it.
- v0.7.3 (this commit): **probe4** in `src/undock.ts` (`probePopupWindow()`): on the
  failure path, tries `window.open('about:blank')`, injects a one-line script that
  postMessages back, waits ≤2 s, closes it; result string appended to the hint + debug.log.
  This empirically tests the ONLY remaining route to a real OS window.

Decision tree for the next chat:
- Hint says **"probe4: popup window OK"** → implement option B: write an `undock-ui.html`
  (self-contained canvas UI, no node/fs) into the bridge dir; parent opens it via
  window.open and syncs state over postMessage (WindowProxy ref + targetOrigin '*').
  The fs-based bridge stays on the parent side only; child must not touch fs.
- Hint says **probe4 blocked / handshake failed** → option C: in-dialog fullscreen is the
  ceiling; document it in README and stop pursuing OS windows.
- Unknowns to record: Windows behaviour of undock was never tested (user's earlier note
  about Windows concerned load lag, not undock); Joplin version on user machine = AppImage
  extract path `/tmp/appimage_extracted_ebd2375cf8c92f2c8448b34d25dfec20/resources/app.asar`.

## 3. Priority-1 audit — DONE (see §2 history for the two critical fixes)
Remaining known nit, documented not fixed: `STYLE_KEYS` looks dead to a `.ts`-only scan
but is consumed by canvasView through the bundle — keep it.

## 4. Priority-2 backlog (in user's order; 4.3 and 4.7 partially done)
1. **Marquee selection**: left-button drag rubber band in `src/canvasView.ts`; all objects
   fully/interior to the rect get selected — wire into the existing multi-selection machinery.
2. **Linux initial load ~20 s, laggy, panels open-then-close at ~5 s**: suspects, in order:
   (a) per-icon Tectonic preview compilation blocking first paint — defer library thumbnail
   compilation off the critical path; (b) panel collapse happens at view boot instead of in
   the HTML template — pre-collapse declaratively so they never flash open; (c) native
   button-bar contour flash from the hide-buttons round-trip; (d) instrument load phases and
   read `debug.log` timings from the Linux machine before optimising blind.
3. ~~Import SVG Library auto-expands collapsed sidebar~~ **DONE** (commit `a770fde`, tested).
4. **Edge inspector**: arrowheads on BOTH ends + line style (solid/dashed/dash-dot) via
   SVG `stroke-dasharray` for preview and TikZ dash/ar patterns on export; inspector tab UI.
5. **Line-tool dropdown** with selectable line types; REMOVE the redundant "dashed bgp link"
   and "solid link" toolbar buttons (same capability as 4/5).
6. ~~Pen icon is a pencil~~ **DONE**. Remaining: **design pass** — produce multiple logo/UI
   mockups, show them in chat, iterate on user feedback before shipping.

## 5. Environment facts (user's machine)
Linux AppImage (extract path above); plugin realm has nodeIntegration (fs works) but the
dialog webContents lacks @electron/remote enable; initial canvas load ~20 s and laggy
(Windows does not show the cancel-button contour issue); user is on methylphenidate/
antidepressant per profile — irrelevant here, noted only so future chats don't re-derive.

## 6. Key files
`src/undock.ts` (probes 1–4, `openUndockedCanvas`, bridge dirs), `src/canvasView.ts`
(canvas UI: draw tools, panels, inspector hooks), `tests/*.test.ts` (incl.
`canvasDrawOffset.test.ts`, `canvasStartupUi.test.ts` — keep rect-nonzero geometry in
harnesses; a zero rect hides coordinate bugs), `assets/logo.svg`, `publish/` (build output).


## 7. Deferred: real-OS-window fullscreen / undock (user note, 2026-12-13)

User deliberately parked this and may come back to it later. In-dialog fullscreen
(F11 / File ▸ Full screen canvas) stays as-is for now. The `@electron/remote` route is
confirmed dead in this build (see the probe log in §2), so if we resume: re-run probe 4, then
try option B (`window.open` + postMessage bridge) or accept option C. Do not re-open this
topic during unrelated work.

## 8. RESOLVED (diagnosis 2026-12-13): rendered output black & white — root cause found

User exported `TikZrender20261213213924.svg` (debug.log: written by `renderNote` at that exact
timestamp) from a coloured diagram. Verified end-to-end with the bundled toolchain
(tectonic 0.17 + mutool 1.28, linux-x64):

* **tikzGen is NOT the bug.** A model with fillColor/strokeColor/textColor/edge.color/background
generates `\definecolor{tk…}{HTML}{…}` + `fill=`/`draw=` options; the compiled PDF keeps them;
  `mutool draw -F svg` emits coloured strokes/fills and **vector** glyph paths (`#font_4_*` are
  `<path>` outlines — the earlier "bitmap Type-3 glyphs" reading was wrong; the `<mask>`+PNG
  pairs in the user's file belong to the ICONS, not the text).
* **The bug is icon rasterisation.** The user's diagram is 12 `image` nodes (Fortinet library
  icons). Those SVGs carry their colours as CSS classes inside `<style>` blocks
  (`.cls-2{fill:#d9291c}`). Browsers (the canvas) apply them; **MuPDF's SVG parser ignores
  class rules in `<style>`**, so `svgToPng` produced pure-black bitmaps — verified: the red
  Fortinet flame rasterises to 100% `(0,0,0)` pixels with the bundled mutool. Hence "coloured
  on canvas, B&W everywhere rendered/exported".
* **Fix:** inline CSS class rules into `style="…"` attributes before rasterising
  (`inlineSvgCss()` in tikzGen.ts, applied in `stageImageAssets` — the single hook shared by
  renderNote and exportFigure). Covered by tests/svgInlineCss.test.ts.
* **Parity nit:** canvas labels are UI sans; LaTeX default is serif. buildWrapper now pins
  `\renewcommand{\familydefault}{\sfdefault}` (+ lmodern) for canvas-generated blocks only
  (gated on the model comment), leaving hand-written TikZ untouched.

## 9. v0.8.0 todo list (work order; tick as done)

1. [x] §4.1 marquee selection (commit efffc1a)
2. [x] §4.2 Linux load fixes (commit 51e7b56)
3. [x] **Render colour fix** (§8): `inlineSvgCss` + font pinning + tests (33ceb0f)
4. [x] **PDF export**: File ▸ Export  PDF ships the compile's main.pdf (8dcc5ce)
5. [x] **§4.3 edge inspector**: stroke pattern + arrowheads none/end/both, dasharray
   preview, TikZ `dashed`/`dash dot` + `->`/`<->` export, format-row UI (67e1709)
6. [x] **§4.5 line-tool dropdown**: Link tool style selector; eBGP button and the
   redundant library link/BGP entries removed (67e1709)
7. [x] **Snapping line ends**: stroke-end snap markers + exact attach within 12 px
   on both drag ends, raw pointer position tested (f573d9b, c9a4009)
8. [x] **Grouping**: right-click ▸ Group/Ungroup/Clone/Export; member click selects the
   whole group (disjoint multi-selection invariant); clone remaps inter-member edges
   (fe73487)
9. [x] **Insert images** (png/svg/jpg): Insert ▸ Add image + clipboard paste; rasters
   wrapped in an SVG carrier so the whole library pipeline applies; persisted in the
   reserved "Inserted images" library; placed like a drop → connectable (81b5e22)
10. [~] §4.6 design pass — mockups delivered (A–D contact sheet + direction E combo in
   design-pass/); AWAITING user pick; nothing ships without his sign-off.
11. Release: bump package.json + src/manifest.json to 0.8.0, write v0.8.0.md notes, tag,
    push branch+tags, watch the release pipeline (build matrix → .jpl assets → GitHub Release).
12. [x] **Rendering-style option relocated** (user request 2026-12-14): the colour / B&W switch
    now lives in File ▸ Canvas settings… ▸ **Export settings** (two radios in the canvas dialog,
    both transports). The `iconRenderMode` plugin setting became `public: false` — it is the
    hidden store, edited through the new `tikzCanvas:setRenderStyle` message (dialog + undock
    bridge); Tools → Options no longer shows it. Help text updated.
13. [x] **Link-creation selection semantics**: click-click stays armed and selects nothing
    (multi-link flow; restores the phase-7 desync contract in canvasUndoRedo); the DRAG flow
    still lands in Select mode with the new link selected (edge-styles test now drives drag).
14. [x] **Right-click menu items dead + Link caret height** (user report 2026-12-14):
    Group/Clone/Export did nothing in real Joplin because the capture-phase pointerdown on
    canvasWrap removed the open ctx menu mid-gesture, killing the item click (harness fired
    click directly and never saw it) — presses inside the menu are now ignored by that handler
    (regression test drives press-then-click). The Link split-caret came out shorter than the
    button face (padding-only height); main face + caret now share one `.split-btn` flex box
    with align-items:stretch, so heights match exactly (structure test added).

15. [x] **Editing-freedom pass** (user report 2026-12-16: "I don't have that much freedom
    in editing even with the things that I can select"): Label textarea per element; Fill
    section (swatch + Default) for shapes/text/icons; dash patterns for shape frames;
    Corner radius (mm) → `rounded corners=` for rect/text; B+I independent
    (`'bolditalic'`); font tiers Normal/Larger+/Huge+; custom hex text colour via a
    swatch row in both dropdowns. **Fixed en route:** hard-break labels concatenated into
    one word unless aligned — multi-line labels now inject `align=center` (tectonic-verified).
    314 tests green; released as v0.8.5 (23d30f6 + release commit).

16. [x] **v0.8.6 link-options + removal pass** (user report 2026-12-16): Link caret is
    now a connector gallery — 4 routings (straight / elbow `|-`·`-|` / zigzag numeric
    bends / curve `.. controls ..`) × 3 arrowhead states = 12 presets + pattern row;
    edits the selected link or arms new-link defaults; rubber-band preview follows the
    picked routing; format-row **Routing** dropdown mirrors it. Canvas and export share
    `tikzGen.edgeRouteBends()` so bends agree; edge parser widened for all four routes
    (label capture moved to m[3]); makeFigure whitelist keeps `route`; clone deep-copies
    carry it free. **Library removal**: ✕ per imported section → confirm card →
    `tikzCanvas:removeLibrary` (router + dialog + undock deps) → svgLibrary.removeLibrary;
    placed nodes inline-copy `imgSrc` (view lookups + stageImageAssets fallback).
    **Select-all glitch (B17, Fedora/KDE)**: hardened blind — render() try/catch with
    `RENDER-ERR:` trace, marquee commit logs view size/dpr; if transparency recurs read
    those debug.log lines. **B18 fixed**: syncPanels' non-styleable explainer fired every
    render and stomped fresher hints — gated on selection change + once-only skip for
    gesture commits. 320 tests green (56 files); tsc clean; routed syntax compile-verified
    with bundled tectonic + rasterised (elbow/zigzag/curve all draw as designed).
    Released as v0.8.6.

17. [x] **v0.8.7 startup-speed pass + Fit sentinel fix** (user report 2026-12-16:
    "first start of the canvas got really slow and it also gets little laggy"):
    dialog HTML no longer embeds ~30 compiled preview SVGs or the multi-MB init
    payload — cards ship as `.lib-pending` shimmer boxes and stream thumbnails over
    `tikzCanvas:getPreview` after first paint (the view's fetch pass accepts both
    `lib-pending` and legacy `lib-noprev`); undock keeps the inline init literal
    (`buildHtml(initJson, embedInit)`) as its shim-failure fallback. debug.log now
    prints real html/initJson KB (old line logged a function's arity). The dead
    "Object style" format-row placeholder was removed per user request. **Fixed en
    route:** the background double-click→Fit gesture's `lastBgDown = 0` sentinel
    collided with `performance.now()`≈0 early after boot — a SINGLE select-mode
    background press within 450 ms fired an unexpected Fit (surprise zoom; also the
    poisoner behind the failing canvasTextBox "in-place editor matches the box"
    test, found by bisecting describes with prefix/pair variants). Guard is now
    `lastBgDown > 0 && …`; two deterministic-clock regressions in
    tests/canvasBgFitSentinel.test.ts pin both directions (single press never fits;
    genuine double press still fits). Suite: 316 green / 57 files under the sandbox
    runner (vitest itself can't run here — host wasm constraint, see
    vitest.sandbox.config.ts); tsc clean. Released as v0.8.7.

18. [x] **v0.8.8 startup attribution + dialog pre-warm** (user report 2026-12-17:
    "canvas takes 25 seconds to fully start from the first click on the canvas button
    until the cancel button contour disappears from the lower right corner"; v0.8.7's
    payload removal did not fix it). Findings from Joplin sources (UserWebviewDialog.tsx
    / UserWebview.tsx): the dialog is an <iframe> loading services/plugins/UserWebviewIndex.html,
    mounted when the dialog opens; with no buttons set Joplin would show default
    [OK][Cancel] — our blank forwarder pill is what the user sees bottom-right, and it
    hides only when the view's first `hideDialogButtons` message lands, i.e. the 25 s
    ends at VIEW SCRIPT EVAL + IPC, not at any plugin-side step we log. CompilerService
    is single-flight (preview compiles serialize; they cannot block the bar). Changes:
    `warmCanvasDialog()` export + onStart setTimeout(25 s) pre-create of the dialog view;
    debug.log now brackets every stage — ensureCanvasDialog ms, "calling dialogs.open()
    now", view's first-statement trace `view: script-eval-start`, `view: first-render-done
    dt=…ms` at the end of start(), and `setDialogButtons(hide) done in Nms`. Next step:
    user's debug.log from a slow open attributes the 25 s (iframe spawn vs our boot);
    if it is Joplin-side iframe cold spawn, plugin options are limited (pre-warm is the
    main lever).
    **Verification on this host:** vitest is BROKEN post-reset — every worker dies in
    V8 GC (~3.8 GB heap OOM: "Scavenger: semi-space copy Allocation failed") even for
    untouched pure-logic tests (logParser/svgInlineCss), under system node 22.23.4 AND
    standalone node 22.14.0, with and without the wasm shim → sandbox-infra breakage,
    not repo code; CI (`npm test` on ubuntu-latest) stays the real gate. Verified here
    instead: `tsc --noEmit` clean; `node --check src/canvasView.js`; esbuild-bundled
    harness boot smoke (committed: smoke-boot.cjs + smoke-vitest-stub.cjs — bundles
    tests/canvasHarness.ts with 'vitest' aliased to a no-op stub, boots the REAL view,
    fake webviewApi captures traces): script-eval-start fires first, getInit round-trips,
    first-render-done dt=4ms, exportedModel reads back. Released as v0.8.8.

19. [x] **v0.8.9 startup fix — attributed and removed** (user debug.log 2026-12-17,
    v0.8.8 session): the iframe half is FAST (dialogs.open → script-eval-start = 102 ms,
    pre-warm works). The waits were plugin-side: (a) getInit round-trip 3.6 s (earlier
    sessions: 6.4/10.4 s) because initJson embedded every imported item's base64 `src`
    (8250 KB with the user's photo inserts); (b) setDialogButtons(hide) took 8.1 s,
    landing behind a 22-message per-id preview storm requested right after boot. Fixes:
    init/getInit/undock-init now ship `libraryMeta()` metadata only; new batched router
    messages `tikzCanvas:getLibraryImages` (view pulls bytes on demand: figure-used ids
    first, palette thumbnails in chunks of 24 at +1.5 s; nodes repaint via a `viewRepaint`
    hook because render() lives inside start()) and `tikzCanvas:getPreviews` (one hop,
    per-id fallback); native bar hidden at the view's FIRST statement (earlyHide IIFE —
    postPluginMessage is nested-scope, not hoisted to IIFE top; Escape still cancels if
    boot dies). Scope traps hit and fixed: resolveSrc/requestLibImages/refreshLibImageCards
    must stay at IIFE TOP level (bootStart calls them) while render/svgDataUri/importedLibraries
    are INSIDE start() — hence the viewRepaint hook + duplicated data-URI formula.
    Verification: tsc --noEmit clean; node --check; esbuild harness smoke-boot.cjs extended
    (hide-before-getInit ordering, getLibraryImages batch for a metadata-only init item,
    'lib-images … cached' trace) — SMOKE PASS. vitest still host-broken → CI gate.
    Released v0.8.9 (tag pushed). Next: user re-test; if still slow the log names the stage.

20. [x] **v0.9.1 — label-size ownership, numeric pt, imported previews, true z-order**
    (user reports 2026-12-17 after v0.9.0 testing). B25: labels scaled with the node
    (giant "RECT1") — canvas counter-scales every label inside the node transform and
    tikzGen drops `transform shape` from scopes; KaTeX overlay lost its scaleX factor.
    B26: fontSize is a point NUMBER now (`FONT_PT_LEGACY` maps old tier names to pt;
    canvas px = pt×96/72 reproduces the old table exactly; export emits
    `\fontsize{N}{1.2N}\selectfont`; parser reads it back, excluding the `\small` base
    switch so untouched docs don't get stamped). Inspector + format row are numeric
    inputs; `applyNumOpt` applies on bare `change` too (tests/programmatic sets).
    B27: imported previews stuck on shimmer — rebuilt cards paint from libSrcCache,
    getLibraryImages answers under a 1.5 MB budget with view-side re-request of the
    remainder, drain timer re-checks webviewApi at fire time. B28 (links hidden under
    sent-to-back shapes AND white-bg compile ≠ canvas): ONE global paint order —
    `tikzGen.drawOrderTokens(nodes, edges)` shared by renderer and export; z-order ops
    write dense `z` over the merged token list (node + attached links move together);
    legacy docs keep shapes-first byte-identical compiles. Canvas renders into a single
    merged layer (keeps id 'nodes'; live previews ride a new 'preview' layer above it);
    lightRender swaps affected edge `<g>`s and scale/rotation-changed node `<g>`s in
    place (data-sig signature; harness gained replaceChild). Gates: tsc clean; shim
    runner (.mv/, gitignored) 330/330 incl. new tests/canvasV091.test.ts; undock suite
    19/19. Released v0.9.1 (tag pushed); CI release workflow publishes the .jpl assets.

21. [x] **v0.9.3 — imported previews root-caused (B30–B34) + cycle 13** (user report
    2026-12-18: "still 3rd party imported icon preview is not available ... many bugs").
    THE root cause of previews never showing: `refreshLibImageCards` gated on
    `id.indexOf('img:') !== 4` — indexOf returns 0, so every imported card was skipped
    since v0.8.9; the harness masked it (cards were string stubs, libraryWrap not in
    the harness body). Also: pending-flag never cleared for budget-capped ids (retry
    was a no-op) → cleared for whole batch + progress-aware stall cap (3 zero-progress
    hops stop an undeliverable id); imported previews now render as inline sanitized
    SVG (importedPreviewInline: strips script/foreignObject/on*/javascript:) + join the
    getPreviews hop as fallback leg + shimmer placeholder class; boot-time .lib-card
    binder double-bound imported cards (one click placed TWO image nodes) → skip
    data-imported; getPreviewDep img: ids consult in-memory libraries first.
    Harness parity: dataset↔data-* sync, lib-card/lib-preview innerHTML child
    materialization, libraryWrap appended to bodyEl. Tests: new tests/canvasBugHunt13.test.ts
    (real routeCanvasMessage router, partial drain, fallback, sanitizer, z DOM, drag swap);
    full sweep green (tsc + all suites). Version metadata fixed (0.9.2 tag shipped 0.9.1
    strings) → 0.9.3. Released v0.9.3. cm-dimension shape sizing (width/height cm replacing
    scale) still queued as the next feature.

22. [x] **v0.9.4 — bug-hunt cycle 14** (user: "continue with the bug hunting"). New
    gesture-level suite tests/canvasBugHunt14.test.ts: resize-handle drag with the
    g-swap (geometry from sel-box — first visit fits content, zoom≠1), select+drag
    after swap, undo move/resize, z-order undo/redo, export order vs drawOrderTokens,
    inspSize input→17pt→22.67px, format-row change→13pt, text minW re-wrap. Found
    B35: Inspector/format-row font-size fields showed blank for legacy string
    fontSize — fontSizeFieldValue maps via tikzGen.fontPtOf. Harness lesson: second
    press on same node <450ms opens label editor whose typing guard eats Ctrl+Z.
    Full sweep green (tsc + all suites). Released v0.9.4.

23. [x] **v0.9.5 — canvas↔render parity (tectonic-measured) + render output freedom**
    (user report 2026-12-18: "rendered image is different from the canvas ... freedom
    for background and render region"). Parity bugs: B36 `\usetikzlibrary` in the BODY
    leaked ~1cm/library into the bbox (page ~2cm wider, content shifted right) → buildWrapper
    hoists lib lines into the preamble (blank lines kept for log alignment; verified
    104×64mm = content bounds). B37 diamond had no min size (7×3.7mm empty vs canvas 14×7)
    → minimum width=14mm height=7mm. B38 stroke widths: brect/bcirc/bdiamond line width=1.05pt
    (canvas 1.4px), link very thick (canvas 1.6px). B39 base fonts: \fontsize{8.25}{11.55}
    labels, {6.75}{9.45} edge labels, {10.5}{14.7} math (canvas 11/9/14px, leading 1.4×);
    parser ignores base-value \fontsize; canvas math overlay follows fontSize. B40 undo
    snapshot now includes render fields. Feature: model.renderBg (white|dark|transparent|#hex;
    dark flips default links + background labels to light ink #e8eaed via DARK_RENDER flag)
    + renderRegion (content|custom|a4|a4l|letter|letterl|16:9|4:3; page fixed with
    \useasboundingbox; page presets centre the diagram) + regionX/Y/W/H; UI in
    File ▸ Canvas settings ▸ "Render output — background & region (this figure)"; harness
    registered the 8 new ids. Tests: tests/canvasRenderOutput.test.ts (emission + wrapper
    hoist + dialog wiring + undo). Full sweep green; tsc clean. Released v0.9.5.

24. [x] **v0.9.6 — shape dimensions in cm replace scale (queued fix from 2026-12-18)**.
    Model: CanvasNode/ParsedStyle widthCm/heightCm (+ STYLE_KEYS); export emits
    `minimum width=Ncm, minimum height=Ncm` on rect/circle/diamond and scopeOptions
    skips scale when dims are set; parser reads cm dims (not mm minW/minH);
    shapeDimsCm(node) in tikzGen mirrored in canvasView. Canvas: nodeExtents returns
    dim half-extents; drawGlyph rect/circle(ellipse if W≠H)/diamond use nodeExtents;
    applyResize shape branch writes widthCm/heightCm (corner proportional, circle
    round, deletes scaleX/Y); Inspector shows inspWidth/inspHeight (cm) for shapes
    instead of inspSX/inspSY; mapNode migrates legacy scaled shapes (uses
    tikzGen.CANVAS_TYPES + PX_PER_CM||45 because NODE_DEFS isn't populated and
    PX_PER_CM unassigned when the first figures load); sigOf includes dims so
    lightRender swaps the g on Width typing. Tests: canvasRenderOutput (dims export/
    parse/migration), canvasV091 + canvasBugHunt14 updated to dims semantics. Full
    sweep green, tsc clean, tectonic-verified sizes. Released v0.9.6.

25. [x] **v0.9.7 — content bounds cover enlarged shapes (B44) + shapeDimsCm unit slip (B45)**
    (user report 2026-12-18: enlarged no-fill blue dashed rect → "white square in the middle
    of the rectangle" in the note). Cause: background/content bounds = node centres ±
    1.2·max(scale); after v0.9.6 dims replaced scale so the bg rect stayed 2.4cm and showed
    as a white patch inside the shape on a dark note. Fix: tikzGen.nodeHalfExtentsCm(node)
    (shape dims, CANVAS_TYPES rx/ry ÷45, imageCarrierMm ÷20, stroke pts, text estimate,
    rotation → AABB) + 1.2cm margin in generateTikz; canvas fitToContent uses nodeExtents.
    B45: shapeDimsCm default branch divided by 4.5 instead of 45 → partial dims gave a 10×
    default on the other axis; fixed ÷45. Tests: canvasRenderOutput updated (a4/16:9 centres
    shift to extents-based: (-6.45,-12.85)..(14.55,16.85) / (-11.95,-7)..(20.05,11)) + new
    bigOut/wOnly assertions; full sweep green, tsc clean; tectonic: page 64×49mm, rect
    stroked dashed without fill. Released v0.9.7.

26. [x] **v0.9.8 — reopen keeps render settings + deep-hunt whitelist audit (B46–B49)**
    (user report 2026-12-18: transparent→white round trip after reopen said "no change").
    Root cause: makeFigure rebuilt the model from nodes/edges + label only — dropped
    renderBg/renderRegion/region*/background on reopen (the reopened canvas thought white
    was already set → switching to white was a no-op; later applies would erase render
    settings). Fixed makeFigure to copy them; same audit found mapNode/edge whitelist
    dropping z (z-order lost on reopen) and imgSrc/imgAspect/imgInk; undo snapshot lacked
    `background`. New tests/canvasReopenState.test.ts (reopen values, settings dialog
    values, dirty flag, generateTikz fill[white], editsFromState edit, DOM z order, undo
    background). Full sweep green, tsc clean. Released v0.9.8 (pushed; did not wait for CI
    per user).

27. [x] **v0.9.9 (branch `scientific-figure`) — scientific figure tab, PHASE 1 (MVP)**.
    Model: `CanvasModel.kind='sci'` (makeFigure whitelist, reopen-tested). "+" button opens a
    kind/template menu (Network/Basic, Scientific, Scientific — empty axes / function demo);
    canvasFigures + canvasTabsManage tests updated to pick the menu entry. Palette: Scientific
    section (axes, plot) with previews + miniGlyph. Typography: wrapper skips \sfdefault for
    kind sci (lmodern only); canvas toggles `svg.sci-mode` (CSS serif labels). Snap 0.1 cm in
    sci tabs (gridSnap). New node types `axes` + `plot` in CANVAS_TYPES (rx 225/135): axes
    fields xMin/xMax/yMin/yMax/tickX/tickY/grid/box/arrows/xLabel/yLabel (+widthCm/heightCm);
    plot fields axesId/expr/x0/x1/samples (+ strokeColor/lineWidth/lineStyle reuse). tikzGen:
    `sciCompile` safe recursive-descent evaluator (no eval), `axesSpec`/`axesTicks`/`fmtTick`,
    `sciPlotRuns` (shared sampling → canvas polyline AND export `\draw[...] plot coordinates`
    = pixel parity), `axesSnippet` (axgrid/axframe/axtick/axticklbl/axlabel styles in
    STYLE_HEADER), `plotSnippet` (default colour SCI_PLOT_COLOR #3b82f6 → customHexes);
    nodeSnippet(node, axes) + emitNode axes lookup. canvasView: drawAxesGlyph/drawPlotGlyph,
    nodeExtents (axes dims; plot = its axes frame), sigOf (+axes/plot sig incl. axes frame),
    lightRender axes→plots sync, applyResize (axes dims, plot no-op), plot drag guard,
    Inspector sections (axes params; plot axes select/expr/samples/x0/x1), placeNode defaults
    (plot auto-creates an axes), mapNode/whitelist for the new fields. Tests:
    tests/canvasSciTab.test.ts (evaluator, helpers, export pins, wrapper serif, reopen, canvas
    glyphs, Inspector edits, "+" template, palette drop). Tectonic probe of the demo template
    compiles (lmodern, no sfdefault, 2 plot-coordinates runs). Full sweep green, tsc clean.
    On branch scientific-figure — main stays at v0.9.8, no release tagged.
