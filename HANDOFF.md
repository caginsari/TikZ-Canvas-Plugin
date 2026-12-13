# Handoff report — 2026-12-13 (read this first in the next chat)

Repo: `/home/cagin/Documents/Certifications/Joplin_TikZPlugin` · Joplin TikZ Canvas plugin.
State at handoff: **v0.7.3** tagged & pushed; CI publishes per-platform `.jpl` assets
(`joplin-tikz-{linux-x64,win32-x64,darwin-arm64}.jpl`). Last full test run before this
commit: 38 files / 207 tests green; `tsc` clean. CI-on-main green since the node-22 bump.

## 0. Resume checklist (next chat)
1. Read this file, then `git log --oneline -8` and `npm test`.
2. **Ask the user for the new F11 hint text** from v0.7.3 on their Linux machine (see §2).
   Everything about the undock roadmap branches on what probe4 says.
3. Then work the Priority-2 backlog in §4 order; design mockups (§4.6) last, with a
   feedback loop (user explicitly wants to approve designs before they ship).
4. Release flow: bump `package.json` + `src/manifest.json` versions together, commit,
   `git tag vX.Y.Z`, push branch + tags. CI builds the release; never hand-build `.jpl`.

## 1. What the plugin is / current feature state
TikZ canvas editor inside Joplin: draw nodes/edges/curves/pen strokes, SVG library with
collapsible sidebars (Source, Library), inspector tab, Tools menu (Import SVG Library…),
toolbar strips to restore collapsed panels, F11 / File ▸ Full screen canvas (in-dialog
fullscreen — pins the dialog page to the viewport). Logo: `assets/logo.svg` (dark tile,
three joined nodes, pink pen stroke) + 18 px menubar mark. Version files that must stay in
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
