# Text Box Improvement Plan

Status legend: ✅ shipped · 🔜 next up · 💭 backlog
Last updated: 2026-12-05 (after the B/I/U + text-box wrapping pass)

## Phase 1 — Multi-line editing & real wrapping ✅ SHIPPED

| Feature | Detail |
|---|---|
| Multi-line editor | Text boxes open a **textarea**: `Enter` = new line, `Ctrl+Enter` or clicking away applies, `Esc` cancels. All other labels (nodes, edges, equations) keep the single-line input with Enter-to-apply. |
| Word wrap | Inspector → **Text width (mm)** (was "Min width") sets the wrapping width. The label wraps inside it on canvas (tspans) — measured with real font metrics in the browser, deterministic approximation in tests. |
| Box frame | A subtle dashed frame shows the box dimensions whenever a text width is set; empty boxes keep the old dashed placeholder. |
| Content-fitted extents | Selection/resize boxes and edge attachment now follow the actual wrapped text block instead of a fixed guess (`nodeExtents` → `textBoxMetrics`). |
| TikZ parity | Export: text-box width becomes `text width=…mm` (real wrapping in the compiled note); hard line breaks become `\`; import maps both back (`text width` → minW, `\\` → newline). Rects keep `minimum width` semantics. Math labels stay verbatim/single-line. |

Known limits of Phase 1 (addressed by later phases):
- Wrap width commits on blur/Enter-away, not live while typing the number.
- Corner/edge resize handles still scale the font (scaleX/scaleY) instead of changing the wrap width.
- A word longer than the box overflows (no hyphenation yet).

## Phase 2 — Direct manipulation on canvas 🔜 NEXT

1. ✅ **Drag-to-resize the wrap width** *(shipped)*: side handles set `minW`, top/bottom handles set `minH` (canvas box + hit area respect it, TikZ `minimum height` parity); leftover font-stretch scale is cleared so canvas and export agree. Equation (`$$…$$`) labels keep the classic proportional scale-resize.
2. ✅ **Live wrap preview** *(shipped)*: text nodes repaint in place inside `lightRender`, so Inspector typing AND drag-resize reflow live without a full render (no focus loss).
3. ✅ **Inline caret editing** *(shipped)*: text boxes edit **in place** — the textarea lands exactly over the box (zoom-scaled font/line metrics, rotates with the node), the canvas copy hides while editing, and `updateView` keeps it glued across pan/zoom. Commit/cancel both restore the label. Equations and all other labels keep the popup. Placement opens the in-place editor too.
4. 🔶 Editor niceties: auto-grow rows while typing ✅; word-level double-click selection ✅ (native textarea behaviour); `Tab`/`Shift+Tab` indent — deferred (low value for note text).

## Phase 3 — Rich formatting per segment 💭 (the "edit individual texts" endgame)

Today B/I/U/color apply to the **whole** label. Full rich text means:
- Model change: `label` stays a string for compat; add optional `segments: [{text, bold?, italic?, underline?, color?}]`. Plain labels keep working everywhere (passStyle/export already treat missing segments as one plain run).
- Editor: select part of the text → B/I/U/color buttons apply **only to that range**; unselected formatting = whole label.
- TikZ export: per-segment `\textbf{…}`, `\textit{…}`, `\underline{…}`, `\color{x}{…}`; import parses them back into segments (the BRACED capture already handles one nesting level).
- Canvas: tspans carry the formatting attributes per run.
This is the biggest single item — worth doing after Phase 2's inline editing, since both touch the same editor.

## Phase 4 — Box appearance & layout 💭

- Background fill + border (color/width/radius) for text boxes → TikZ `fill=`, `draw=`, `rounded corners=`; canvas frame becomes a real box style instead of the dashed guide.
- Padding via the existing `inner sep` (wire it into canvas metrics too, currently export-only).
- Vertical alignment inside `minH`: top/middle/bottom (canvas tspans + TikZ `anchor=`/`align=`).
- Auto-height toggle: box grows with content vs fixed height.

## Phase 5 — Typography quality 💭

- Hyphenation / soft-wrap for overlong words; non-breaking spaces (`~` already round-trips).
- Monospace mode: preserve tabs/spaces exactly (export `\ttfamily`, canvas `white-space:pre` on tspans via `xml:space`).
- Letter/line spacing options; per-box font preview in the editor.

## Phase 6 — Workflow 💭

- `Ctrl+B/I/U` keyboard shortcuts while an editor is focused (whole label now, segment-scoped after Phase 3).
- Copy/paste text between boxes; "convert long label → text box" action.
- Align/distribute already works on multi-selection — verify it uses the new content-fitted extents.

## Suggested order

Phase 2 items 1–3 ✅ shipped → next: **Phase 3 per-segment rich formatting** (model `segments`, range-scoped B/I/U, export/import round-trip) → Phase 4 → Phases 5–6 as polish.
