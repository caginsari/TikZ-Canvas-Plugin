# UI & Library Improvement Plan

Companion to `TEXTBOX_PLAN.md`. Written after wiring the format-row style controls
(fill / stroke / line width / canvas background / text colour) and making the
default library categories collapsible.

## Shipped in this pass (2026-12)

- **Text colour** now paints the canvas label (it used to export but render stuck
  white — inline `style.fill` beats the `.node-label` CSS).
- **Fill colour / stroke colour / line width**: native pickers + dropdown in the
  format row → `fillColor`/`strokeColor`/`lineWidth` model fields → canvas body
  overrides (inline style) → TikZ export via generated `\definecolor{tk…}{HTML}{…}`
  + `fill=`/`draw=`/`line width=` node options. Undoable, synced with the selection.
- **Canvas background**: per-figure `background` model field → svg root paint +
  export `\fill[tk…]` replacing the hardcoded white rectangle.
- **Library categories collapse** (Network / Basic) like the imported sections —
  title click toggles, session-only state; new static categories inherit it.
- **Pic recolouring — DONE** (superseded the old scope limit): styled network
  icons emit an extra variant `.pic` def with the colours baked in
  (`routerv_tkcc0000_def_w0/.pic={…}`); default pics stay byte-identical.
  Verified against the bundled Tectonic. Canvas paints `.glyph-silhouette`
  inline to match. Only imported raster icons keep their artwork colours.

## Object Style dropdown (`objStyleDd`) — plan

Currently a disabled mockup (Default Shape / Network Device / Basic Shape / Label).
**Recommended: preset style bundles** applied to the selection in one click,
composing fields that already exist:

| Preset | Effect |
|---|---|
| Default Shape | clear all overrides (fill/stroke/width/font) back to type defaults |
| Network Device | sffamily, small label, default body — matches the Cisco icon look |
| Basic Shape | sans + large label + light fill (`#f2f3f5`) + 2 pt stroke |
| Label | no-body emphasis: bigger text, transparent fill (annotation use) |

Implementation: ~40 lines reusing `applyRowStyle`/`applyRowFont` + one `recordStep`
per preset; presets are a static table in canvasView.js. Alternatives considered:
shape-family quick-switcher (redundant with the Inspector's Shape select) and
figure-wide themes (bigger model change — revisit if bundles prove too narrow).

## New library icons & categories — roadmap

Proposed categories, priority order (each icon needs: canvas glyph in `drawGlyph`,
TikZ pic in the style header, export/import round-trip tests, shape-options entry):

1. **Storage**: database cylinder, disk, tape, NAS.
2. **Security**: lock, shield, key, VPN.
3. **Cloud/Internet**: globe, CDN, load balancer, DNS.
4. **People/Org**: user, group, building.
5. **Flow arrows**: bidirectional, curved variants, start/end markers.
6. **Wireless**: AP, antenna, satellite link.

Two implementation routes:

- **(a) Hand-drawn TikZ pics** (recommended for the core set): consistent with the
  existing Cisco-style header, zero licensing risk, ~30–60 min per icon incl. tests.
- **(b) Bundled default import**: reuse the SVG-library pipeline (`svg-library.json`)
  with a curated CC0 pack — fast to add many icons, but visual style varies and
  every source needs a licence check.

Hybrid suggested: (a) for categories 1–3, (b) as a user-extension mechanism.
Note: new *static* dialog sections get the collapse binding automatically; any
dynamically added section must re-bind after render.

## Known limitations / follow-ups

- ~~Pic recolouring~~ — done via variant `.pic` defs (see above).
- ~~Edge stroke colours/widths~~ — done: `CanvasEdge.color/.width` →
  `\draw[link, draw=tk…, line width=…pt]`; canvas paints `.edge-line` inline;
  format row targets the selected edge.
- **Inspector fields** for fill/stroke/width: format row covers it today; adding
  them to the style section is cosmetic parity work.
- Background is per-figure and survives undo (model snapshot) but the picker only
  offers hex — a "default/dark/light" trio could come later.
