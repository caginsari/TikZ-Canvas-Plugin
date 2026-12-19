# Scientific Figure Tab — brainstorm & implementation plan

> **Status:** Phase 1 (MVP) implemented on branch `scientific-figure` (v0.9.9): scientific tab kind + "+" kind/template menu, Scientific palette (Axes, Function plot), serif typography (export Roman / canvas serif), 0.1 cm snap, axes object, y=f(x) plot with safe evaluator and sampled `plot coordinates` export, templates. Phases 2-4 pending.

## Concept
A new figure-tab kind: "+" → "Network / Basic figure" or "Scientific figure".
Same canvas + TikZ engine, different palette/defaults: scientific library,
serif+math typography (Latin Modern Roman, paper-figure look), 0.1 cm snap,
templates. Everything else (undo, z-order, groups, export, background/region,
math labels, imported images) is inherited.

## Brainstorm — what to add
A. Axes & plotting: axes object (ranges, major/minor ticks, labels+units, grid/box/arrows,
   explicit cm size); y=f(x) plots (safe expression, domain, samples, style, legend label);
   parametric curves; data plots (paste x y [yerr], line/markers, error bars); auto legend;
   log axes later.
B. Geometry & measurement: dot/point marker; dimension line (auto distance label, cm/mm);
   angle arc (auto theta); vector length labels; callouts (1),(2)...; right-angle marks.
C. Scientific symbol library (pics like network icons): circuits (R, C, L, diode, BJT, MOS,
   op-amp, sources, battery, ground, switch, transformer, antenna); optics (lens, mirror,
   prism, beam splitter, laser, detector, aperture); mechanics (mass, spring, damper, pulley,
   pendulum, support, incline); control blocks (gain, summing junction, pickoff, integrator).
D. Typography: serif body font for sci tabs (export preamble skips sfdefault; canvas preview
   serif); first-class Equation item (display math).
E. Templates: empty axes, function demo, vector diagram, free-body, optics bench, simple
   circuit, block diagram.
F. Workspace: optional light "paper" canvas theme for sci tabs; finer snap.

## How (mapped to the architecture)
- Model: CanvasModel.kind='sci'; new CANVAS_TYPES: axes, plot, scatter, dimline, angle, dot,
  symbol — with per-type fields; all persisted in the tikz-canvas:v1 comment.
  IMPORTANT: extend makeFigure/mapNode reopen whitelists for every new field (B46/B47 lesson).
- Canvas: drawGlyph/nodeExtents per type; plot stores axesId -> data-to-world via the axes rect
  (moving axes moves plots); safe expression parser (tokenizer + recursive descent, whitelist
  identifiers only — no eval/Function); Inspector parameter forms per type.
- Export: plain TikZ only (no pgfplots). Plots export the SAME JS-sampled points as
  \draw plot coordinates {...} -> pixel parity. Scatter: plotmarks library (added only when
  needed) + manual error bars. Axes: computed ticks/labels. Symbols: PIC_SPEC pics + canvas
  glyphs. kind='sci' skips the sfdefault override in the wrapper.
- Tabs/palette: "+" menu with kinds + templates; CANVAS_LIBRARY 'sci' categories; sci tabs
  show Scientific sections, network icons hidden.

## Phases
1. MVP: kind plumbing, sci palette, serif typography, snap 0.1, axes object, y=f(x) plot
   (evaluator + sampled export), 2 templates, tests (evaluator, export pins, reopen, tectonic).
2. Data & measurement: scatter+error bars, dot, dimline, angle, legend box, parametric.
3. Symbol library: circuit/optics/mechanics/control pic sets + palette.
4. Polish: log axes, minor ticks, number formatting, callouts, paper theme, more templates.

## Open decisions
1. Symbol priority order? 2. Serif default OK? 3. Light paper canvas theme? 4. Auto legend
early? 5. Log axes early or phase 4?
