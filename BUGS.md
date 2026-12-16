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
