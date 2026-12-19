// Pure functions for the TikZ Canvas feature: the visual editor's model,
// (de)serialization, and TikZ code generation. No Joplin/Node imports.
//
// Round-trip convention (proven by TikZiT): the visual model is stored as a
// LaTeX comment line inside the TikZ block, so it survives compilation,
// syncing, and manual code edits around it:
//
//   %% tikz-canvas:v1:{"nodes":[...],"edges":[...]}

export type CanvasNodeType =
	| 'router' | 'switch' | 'firewall' | 'server' | 'host' | 'cloud' | 'box'
	| 'database' | 'laptop' | 'mobile' | 'printer' | 'ap' | 'internet'
	| 'modem' | 'vpn' | 'monitor'
	// Electrical & electronic symbols (library: Electrical & Electronic)
	| 'resistor' | 'reszig' | 'capacitor' | 'ecap' | 'inductor' | 'transformer'
	| 'diode' | 'led' | 'battery' | 'ground' | 'acsource' | 'vsource'
	| 'isource' | 'spst' | 'npn' | 'nmos' | 'opamp' | 'andgate' | 'orgate'
	| 'notgate' | 'nandgate' | 'xorgate' | 'chip' | 'motor'
	// Legacy (v0.9.9 Physics / EM & Antenna sets, removed from the library in
	// v0.9.10 — kept parseable so notes made with v0.9.9 still render)
	| 'axes' | 'mass' | 'pulley' | 'spring' | 'pendulum' | 'incline'
	| 'projectile' | 'wave' | 'lensconvex' | 'lensconcave' | 'prism'
	| 'mirror' | 'atom' | 'orbit'
	| 'dipole' | 'monopole' | 'loop' | 'patch' | 'horn' | 'dish' | 'yagi'
	| 'array' | 'lensant' | 'waveguide' | 'coax' | 'emwave' | 'pattern'
	| 'rect' | 'circle' | 'diamond' | 'arrow' | 'bentarrow' | 'text'
	| 'line' | 'curve' | 'ink' | 'image';

export interface CanvasNode {
	id: string;
	type: CanvasNodeType;
	/** Position in TikZ centimetres (y up). */
	x: number;
	y: number;
	label: string;
	/** Horizontal scale factor (default 1). */
	scaleX?: number;
	/** Vertical scale factor (default 1). */
	scaleY?: number;
	/** v0.9.6: shape dimensions in cm (rect/circle/diamond) — they REPLACE scale
	 *  for shapes so the stroke width never grows with the body (TikZ scale=
	 *  multiplies line width). Absent = the type's default size. */
	widthCm?: number;
	heightCm?: number;
	/** Rotation in degrees, TikZ convention (counterclockwise, y up; default 0). */
	rotation?: number;
	/**
	 * Stroke geometry in cm (y up), relative to the element origin (the chord
	 * midpoint): line and drawn arrows are [start, end]; curves are
	 * [start, ctrl1, ctrl2, end]; ink strokes are the freehand polyline
	 * (any length ≥ 2). Absent = the type's fixed glyph.
	 */
	pts?: [number, number][];
	/** Group membership (v0.8.0): nodes sharing an id move/select/clone together. */
	group?: string;
	/** Imported-SVG back-reference (phase 9). Set by the view; carried through the model comment. */
	imageId?: string;
	/** sha256 of the placed artwork — id-miss fallback after library re-imports. */
	imageHash?: string;
	/** Inline copy of the artwork src (v0.8.6): written when the library that
	 *  owned the item was removed, so placed nodes keep rendering/exporting.
	 *  Only consulted after the id and hash lookups miss. */
	imgSrc?: string;
	/** Label font family as a LaTeX family command ('rmfamily'|'sffamily'|'ttfamily'). Absent = document default. */
	fontFamily?: string;
	/** v0.9.1: label size in POINTS (number) — the canvas renders it at pt×96/72 px
	 *  and the export emits \fontsize{N}{1.2N}\selectfont, so both surfaces agree.
	 *  Legacy documents may still carry a LaTeX size NAME ('large', 'Huge'…); those
	 *  are mapped through FONT_PT_LEGACY everywhere they are read. Absent = base. */
	fontSize?: number | string;
	/** v0.9.1: global paint order — written by the canvas z-order operations.
	 *  Nodes AND links interleave by it on canvas and export alike, so sending a
	 *  shape to the back really puts it behind its links. Absent = legacy layering
	 *  (links under the shapes). */
	z?: number;
	/** v0.9.0: explicit label placement relative to the body — 'above'|'below'|'left'|'right'.
	 *  Absent = the type default (shapes/text inside, icons below, strokes above). */
	labelPos?: 'above' | 'below' | 'left' | 'right';
	/**
	 * Raw TikZ body override. When set, it is exported verbatim inside the
	 * element's scope instead of the generated snippet (custom hand-edits the
	 * canvas cannot decompose into type/label). The canvas glyph/bbox still
	 * follows `type`.
	 */
	snippet?: string;

	// ---- Inspector v2 style options (phase 8a) ----------------------------
	// All optional; absent = the historical default. They are emitted as plain
	// TikZ node options inside the element's generated snippet, so they only
	// ever appear on library elements (never on raw `snippet` overrides).
	/** Padding around the content in mm (`inner sep`). */
	innerSep?: number;
	/** Minimum body width in mm (overrides the type's natural minimum). */
	minW?: number;
	/** Minimum body height in mm. */
	minH?: number;
	/** Corner radius of the body in mm (rect + text boxes): TikZ
	 *  `rounded corners=`. Absent/0 = sharp corners (the historical look). */
	cornerRadius?: number;
	/** Label alignment; default is center. */
	align?: 'center' | 'left' | 'right';
	/** Label font weight; default is normal. v0.8.5: bold and italic are
	 *  independent — 'bolditalic' emits both switches (`\bfseries\itshape`). */
	fontWeight?: 'normal' | 'bold' | 'italic' | 'bolditalic';
	/** Underline the label — independent of weight, exported as `\underline{…}`. */
	underline?: boolean;
	/** Label color — a built-in PGF color name (no xcolor needed). */
	textColor?: string;
	/** Body fill color — CSS hex (#rrggbb); exported via a generated \definecolor. */
	fillColor?: string;
	/** Body stroke/outline color — CSS hex; exported via a generated \definecolor. */
	strokeColor?: string;
	/** Outline width in pt (TikZ `line width`); absent = the type's default. */
	lineWidth?: number;
	// ---- Graphic Styles (v0.8.4) — the inspector's yEd-style panel ----
	/** Transparency 0–100 (%); 0/absent = opaque. Exported as draw/fill
	 *  opacity; the canvas paints it as a group-opacity attribute. */
	opacity?: number;
	/** Cap style: 'butt' (Flat) | 'round'. Absent = TikZ default. */
	lineCap?: 'butt' | 'round';
	/** Corner/join style: 'miter' (Mitered) | 'round'. Absent = TikZ default. */
	lineJoin?: 'miter' | 'round';
	/** Stroke pattern of drawn strokes (line/curve/ink/arrow/bentarrow). */
	lineStyle?: 'solid' | 'dashed' | 'dotted' | 'dashdot';
	/** Explicit start/end arrow tips (arrow/bentarrow only). Absent = the
	 *  historical single `-latex` tip at the end point. */
	startArrow?: ArrowTipStyle;
	endArrow?: ArrowTipStyle;
	/** Tip length in mm (arrows.meta `length=`); absent = the tip's default. */
	startArrowW?: number;
	endArrowW?: number;
	/** Intrinsic width/height of an imported SVG (viewBox ratio) — image nodes
	    only. Lets canvas and export shrink the carrier box to the VISIBLE glyph
	    so edge clipping lands on the artwork, not an oversized rectangle. */
	imgAspect?: number;
	/** Ink bounding box of an imported SVG as fractions {l,t,r,b} (0..1) of the
	    viewBox — image nodes only. Library icons (e.g. Fortinet) carry transparent
	    padding INSIDE their viewBox, so even a viewBox-sized carrier left a visible
	    gap between edge tips and the artwork. The canvas measures this at placement
	    /self-heal time; the export crops the rasterized PNG to it, so both views
	    hug the ink and edges clip onto the glyph itself. */
	imgInk?: { l: number; t: number; r: number; b: number };
}

export interface CanvasEdge {
	from: string;
	to: string;
	/** Pin (ICON_PORTS name) the link attaches to on the `from` / `to` node —
	 *  recorded from the gesture (the pin the user pressed / released on).
	 *  Absent = nearest pin to the other node's centre (v0.9.10 heuristic). */
	fromPort?: string;
	toPort?: string;
	label?: string;
	dashed?: boolean;
	/**
	 * Stroke pattern (v0.8.0; dotted added v0.8.4): solid | dashed | dotted |
	 * dash-dot. Supersedes `dashed` (kept for round-trip with older builds);
	 * absent = derived from it.
	 */
	lineStyle?: 'solid' | 'dashed' | 'dotted' | 'dashdot';
	/**
	 * Routing geometry (v0.8.6): straight (the historical `--` chord) | elbow
	 * (one right-angle bend, `|-` / `-|`) | zigzag (three axis-aligned segments
	 * through explicit bend coordinates) | curve (a cubic whose two controls
	 * coincide, i.e. a quadratic bend). Absent = straight; the canvas preview
	 * and the export share edgeRouteBends() so they never disagree.
	 */
	route?: 'straight' | 'elbow' | 'zigzag' | 'curve';
	/**
	 * Arrowheads (v0.8.0): none | end | both — `end` is the `to` node, `both`
	 * adds the `from` one. Absent = none (the historical link look).
	 */
	arrow?: 'none' | 'end' | 'both';
	/** v0.9.1: global paint order — see CanvasNode.z. Links interleave with nodes. */
	z?: number;
	/** Stroke colour (CSS hex) — the link's \draw option. */
	color?: string;
	/** Stroke width in pt — overrides `link/.style={thick}`. */
	width?: number;
	// ---- Graphic Styles (v0.8.4) — explicit arrow tips + paint options ----
	/** Explicit start/end tip styles; present = arrows.meta syntax, superseding
	 *  the legacy `arrow` mirror above. */
	startArrow?: ArrowTipStyle;
	endArrow?: ArrowTipStyle;
	/** Tip length in mm (arrows.meta `length=`); absent = the tip's default. */
	startArrowW?: number;
	endArrowW?: number;
	/** Transparency 0–100 (%); 0/absent = opaque → draw/fill opacity options. */
	opacity?: number;
	/** Cap style: 'butt' (Flat) | 'round'. Absent = TikZ default. */
	lineCap?: 'butt' | 'round';
	/** Corner/join style: 'miter' (Mitered) | 'round'. Absent = TikZ default. */
	lineJoin?: 'miter' | 'round';
}

/**
 * Wrap a raster data URL (PNG/JPG) in an SVG carrier so inserted images flow
 * through the ENTIRE existing image pipeline unchanged: library item src is SVG,
 * the canvas previews it inline, cropSvgViewBox/ink measurement apply, and
 * stageImageAssets rasterises it back to PNG for \includegraphics. v0.8.0.
 */
export function rasterToSvgWrapper(dataUrl: string, w: number, h: number): string {
	const W = Math.max(1, Math.round(w)), H = Math.max(1, Math.round(h));
	// Bug-hunt cycle 1 (B2): a raw quote inside the data URL would terminate the
	// attribute and corrupt the SVG. Base64 URLs never contain quotes; this only
	// guards anomalous inputs so the document still parses.
	const href = dataUrl.indexOf('"') === -1 ? dataUrl : dataUrl.replace(/"/g, '%22');
	return '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '"><image x="0" y="0" width="' + W + '" height="' + H + '" preserveAspectRatio="none" xlink:href="' + href + '"/></svg>';
}

/** Effective stroke pattern of an edge, with the legacy `dashed` fallback. */
export function edgeLineStyle(e: CanvasEdge): 'solid' | 'dashed' | 'dotted' | 'dashdot' {
	if (e.lineStyle === 'solid' || e.lineStyle === 'dashed' || e.lineStyle === 'dotted' || e.lineStyle === 'dashdot') return e.lineStyle;
	return e.dashed ? 'dashed' : 'solid';
}

/** Effective arrowhead mode of an edge (absent = none, historical look). */
export function edgeArrow(e: CanvasEdge): 'none' | 'end' | 'both' {
	return e.arrow === 'end' || e.arrow === 'both' ? e.arrow : 'none';
}

/**
 * Routing geometry of an edge in WORLD cm (y up), shared by the export and the
 * canvas preview so a routed link looks identical on both sides.
 *
 * - `elbow`: one right-angle bend. Horizontal-first when the chord is wider
 *   than tall (bend under the target), vertical-first otherwise.
 * - `zigzag`: three axis-aligned segments through two explicit bends —
 *   H-V-H when horizontal-dominant, V-H-V otherwise.
 * - `curve`: a single control point offset perpendicular to the chord by a
 *   quarter of its length; the export emits it as a cubic with coincident
 *   controls (a quadratic bend), which is exactly what the canvas draws.
 *
 * Straight edges need no geometry — callers keep the plain `(a) -- (b)` path.
 */
export function edgeRouteBends(
	route: 'straight' | 'elbow' | 'zigzag' | 'curve',
	ax: number, ay: number, bx: number, by: number,
): { op: '--' | '-|' | '|-'; bends: Array<[number, number]>; ctrl: [number, number] | null } {
	const dx = bx - ax;
	const dy = by - ay;
	const horizFirst = Math.abs(dx) >= Math.abs(dy);
	if (route === 'elbow') {
		return { op: horizFirst ? '-|' : '|-', bends: [[horizFirst ? bx : ax, horizFirst ? ay : by]], ctrl: null };
	}
	if (route === 'zigzag') {
		const mx = (ax + bx) / 2;
		const my = (ay + by) / 2;
		return {
			op: '--',
			bends: horizFirst ? [[mx, ay], [mx, by]] : [[ax, my], [bx, my]],
			ctrl: null,
		};
	}
	// curve: perpendicular offset of a quarter chord length (quadratic bend).
	const len = Math.sqrt(dx * dx + dy * dy) || 1;
	const px = -dy / len;
	const py = dx / len;
	return {
		op: '--',
		bends: [],
		ctrl: [(ax + bx) / 2 + px * len * 0.25, (ay + by) / 2 + py * len * 0.25],
	};
}

// ---- Graphic Styles (v0.8.4) ---------------------------------------------
// yEd-style arrow-tip vocabulary shared by the inspector, the canvas and the
// export. Every non-none tip is an arrows.meta name, so diagrams that use one
// get `arrows.meta` in the library header — untouched diagrams keep the
// historical header and byte-identical output.

export type ArrowTipStyle = 'none' | 'arrow' | 'open' | 'stealth' | 'bar';

/** Tip style → arrows.meta tip name (verified against the bundled tectonic). */
const TIP_NAMES: Record<Exclude<ArrowTipStyle, 'none'>, string> = {
	arrow: 'Triangle', open: 'To', stealth: 'Stealth', bar: 'Bar',
};
/** Reverse map for the source round-trip. */
const NAME_TO_TIP: Record<string, ArrowTipStyle> = { Triangle: 'arrow', To: 'open', Stealth: 'stealth', Bar: 'bar' };

export interface EdgeTips { start: ArrowTipStyle; end: ArrowTipStyle }

/** Effective tip styles of an edge: explicit v0.8.4 fields win; otherwise the
 *  legacy `arrow` mode derives them (end → filled tip at `to`, both → two). */
export function effEdgeTips(e: CanvasEdge): EdgeTips {
	if (e.startArrow !== undefined || e.endArrow !== undefined) {
		return { start: e.startArrow || 'none', end: e.endArrow || 'none' };
	}
	const ar = edgeArrow(e);
	return { start: ar === 'both' ? 'arrow' : 'none', end: ar === 'none' ? 'none' : 'arrow' };
}

/** Effective tips of a drawn arrow node: explicit fields win; the default is
 *  the historical single `-latex` tip at the end point. */
export function effNodeTips(n: CanvasNode): EdgeTips {
	if (n.startArrow !== undefined || n.endArrow !== undefined) {
		return { start: n.startArrow || 'none', end: n.endArrow || 'none' };
	}
	return { start: 'none', end: 'arrow' };
}

/** True when the edge carries explicit (v0.8.4) tip fields — those switch the
 *  export to arrows.meta syntax and supersede the legacy `arrow` mirror. */
export function edgeHasExplicitTips(e: CanvasEdge): boolean {
	return e.startArrow !== undefined || e.endArrow !== undefined;
}

/** One arrows.meta tip option: `Bar` or `Triangle[length=2mm]`. Length only —
 *  keeps the emitted option comma-free so the source parsers stay simple. */
function tipOpt(style: ArrowTipStyle, wMm?: number): string {
	if (style === 'none') return '';
	const name = TIP_NAMES[style];
	return wMm !== undefined && wMm > 0 ? `${name}[length=${round2(wMm)}mm]` : name;
}

/** The \draw tip option for explicit start/end styles, or null when both are
 *  none. Emitted forms (parsed back by parseTipPair): `{S}-{E}`, `{S}-`, `-{E}`. */
export function edgeTipOption(start: ArrowTipStyle, startW: number | undefined, end: ArrowTipStyle, endW: number | undefined): string | null {
	const s = tipOpt(start, startW), e = tipOpt(end, endW);
	if (!s && !e) return null;
	if (s && e) return `{${s}}-{${e}}`;
	if (s) return `{${s}}-`;
	return `-{${e}}`;
}

/** Recover explicit tips from an emitted option string (edges + drawn arrows).
 *  Pair form first, then start-only (`{S}-`, not followed by `{`), then the
 *  end-only `-{E}`. Unknown tip names never match (NAME_TO_TIP guard). */
export function parseTipPair(opts: string): { start?: ArrowTipStyle; end?: ArrowTipStyle; startW?: number; endW?: number } | null {
	const N = String.raw`\{(\w+)(?:\[length=([\d.]+)mm\])?\}`;
	let m = new RegExp(N + '-' + N).exec(opts);
	if (m && NAME_TO_TIP[m[1]] && NAME_TO_TIP[m[3]]) {
		return { start: NAME_TO_TIP[m[1]], end: NAME_TO_TIP[m[3]], startW: m[2] ? parseFloat(m[2]) : undefined, endW: m[4] ? parseFloat(m[4]) : undefined };
	}
	m = /\{(\w+)(?:\[length=([\d.]+)mm\])?\}-(?!\{)/.exec(opts);
	if (m && NAME_TO_TIP[m[1]]) return { start: NAME_TO_TIP[m[1]], startW: m[2] ? parseFloat(m[2]) : undefined };
	m = /-\{(\w+)(?:\[length=([\d.]+)mm\])?\}/.exec(opts);
	if (m && NAME_TO_TIP[m[1]]) return { end: NAME_TO_TIP[m[1]], endW: m[2] ? parseFloat(m[2]) : undefined };
	return null;
}

/** Does the model need `\usetikzlibrary{arrows.meta}`? Only when a non-none
 *  tip is emitted in meta syntax — untouched diagrams keep the old header. */
export function needsArrowsMeta(model: CanvasModel): boolean {
	for (const e of model.edges) {
		if (!edgeHasExplicitTips(e)) continue;
		const t = effEdgeTips(e);
		if (t.start !== 'none' || t.end !== 'none') return true;
	}
	for (const n of model.nodes) {
		if ((n.type === 'arrow' || n.type === 'bentarrow') && (n.startArrow !== undefined || n.endArrow !== undefined)) {
			const t = effNodeTips(n);
			if (t.start !== 'none' || t.end !== 'none') return true;
		}
	}
	return false;
}

export interface CanvasModel {
	nodes: CanvasNode[];
	edges: CanvasEdge[];
	/** Figure background — CSS hex; the export fills the diagram rectangle with it. */
	background?: string;
	/** v0.9.5: render background — 'white' (default) | 'dark' | 'transparent' | '#rrggbb'.
	 *  Absent = legacy rule (the figure `background` hex if set, else white). */
	renderBg?: string;
	/** v0.9.5: render region — 'content' (default bbox + margin) | 'custom' |
	 *  page presets ('a4', 'a4l', 'letter', 'letterl', '16:9', '4:3'). */
	renderRegion?: string;
	/** v0.9.5: custom render region rectangle in cm (renderRegion === 'custom'). */
	regionX?: number;
	regionY?: number;
	regionW?: number;
	regionH?: number;
	/** Optional figure name (canvas tab label) — round-trips through the model
	 *  comment so renamed tabs keep their names across Apply → note → reopen. */
	label?: string;
}

/** v0.9.5: page preset sizes in cm (portrait; the l suffix = landscape). */
const PAGE_CM: Record<string, [number, number]> = {
	a4: [21, 29.7], a4l: [29.7, 21],
	letter: [21.59, 27.94], letterl: [27.94, 21.59],
	'16:9': [32, 18], '4:3': [28, 21],
};
/** v0.9.5: the dark render background and the light ink used on it (the canvas
 *  text/link colour) — labels sitting on the background and default links flip
 *  to LIGHT_INK so they stay visible on a dark page. Shapes keep dark text on
 *  their light paper body. */
const DARK_BG_HEX = '#1a1d21';
const LIGHT_INK_HEX = '#e8eaed';
/** True while generateTikz emits a dark-background render. */
let DARK_RENDER = false;

function isDarkHex(hex: string): boolean {
	if (!HEX_RE.test(hex)) return false;
	const r = parseInt(hex.slice(1, 3), 16), g = parseInt(hex.slice(3, 5), 16), b = parseInt(hex.slice(5, 7), 16);
	return (0.299 * r + 0.587 * g + 0.114 * b) < 128;
}

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

/** Stable TikZ color name for a CSS hex, e.g. #2f6fed → tk2f6fed. */
export function customColorName(hex: string): string {
	return 'tk' + String(hex).replace(/[^0-9a-fA-F]/g, '').toLowerCase();
}

export const CANVAS_MODEL_PREFIX = '%% tikz-canvas:v1:';

/**
 * Extracts the canvas model embedded in a TikZ block's content, or null if
 * there is none (hand-written block) or it is malformed.
 */
export function parseCanvasModel(content: string): CanvasModel | null {
	for (const line of content.split('\n')) {
		const trimmed = line.trim();
		if (!trimmed.startsWith(CANVAS_MODEL_PREFIX)) continue;
		try {
			const parsed = JSON.parse(trimmed.slice(CANVAS_MODEL_PREFIX.length));
			if (!parsed || !Array.isArray(parsed.nodes) || !Array.isArray(parsed.edges)) return null;
			return parsed as CanvasModel;
		} catch {
			return null;
		}
	}
	return null;
}

/**
 * Minimal LaTeX escaping for user-provided labels (Turkish and other Unicode
 * passes through untouched — XeTeX handles it). Single pass so replacements
 * never re-escape their own output.
 */
export function escapeLatex(s: string): string {
	return s.replace(/[\\%&#_${}~^]/g, (ch) => {
		switch (ch) {
			case '\\': return '\\textbackslash{}';
			case '{': return '\\{';
			case '}': return '\\}';
			case '~': return '\\textasciitilde{}';
			case '^': return '\\textasciicircum{}';
			default: return '\\' + ch; // % & # _ $
		}
	});
}

function round2(n: number): string {
	return (Math.round(n * 100) / 100).toString();
}

/**
 * The style header shared by all canvas-generated diagrams. Network elements
 * are Cisco-style icons drawn as TikZ pics (plain TikZ, verified against the
 * bundled Tectonic); basic shapes are node styles.
 */
/**
 * Legacy glyph pic bodies (v0.9.9 Physics / EM & Antenna sets). They are NOT in
 * STYLE_HEADER any more — generateTikz() splices in only the definitions a
 * model actually references, so normal diagrams stay lean while notes made
 * with v0.9.9 keep compiling.
 */
const LEGACY_PIC_DEFS: Record<string, string> = {
	axes: `  \\draw[thick, ->] (-2.2mm,-2.2mm) -- (2mm,-2.2mm);
  \\draw[thick, ->] (-2.2mm,-2.2mm) -- (-2.2mm,2mm);
  \\node[font=\\scriptsize] at (2.5mm,-2.6mm) {$x$};
  \\node[font=\\scriptsize] at (-2.6mm,2.5mm) {$y$};`,
	mass: `  \\draw[thick, fill=white] (-2.2mm,-1.5mm) rectangle (2.2mm,2.3mm);
  \\draw[thick] (-4.5mm,-1.5mm) -- (4.5mm,-1.5mm);
  \\draw[thin] (-4.2mm,-2.3mm) -- (-3.4mm,-1.5mm);
  \\draw[thin] (-3mm,-2.3mm) -- (-2.2mm,-1.5mm);
  \\draw[thin] (-1.8mm,-2.3mm) -- (-1mm,-1.5mm);
  \\draw[thin] (-0.6mm,-2.3mm) -- (0.2mm,-1.5mm);
  \\draw[thin] (0.6mm,-2.3mm) -- (1.4mm,-1.5mm);
  \\draw[thin] (1.8mm,-2.3mm) -- (2.6mm,-1.5mm);
  \\draw[thin] (3mm,-2.3mm) -- (3.8mm,-1.5mm);`,
	pulley: `  \\draw[thick] (-2.2mm,2.8mm) -- (2.2mm,2.8mm);
  \\draw[thick] (0mm,2.8mm) -- (0mm,1.6mm);
  \\draw[thick, fill=white] (0mm,0.2mm) circle (1.4mm);
  \\fill (0mm,0.2mm) circle (0.3mm);
  \\draw[thick] (-1.4mm,0.2mm) -- (-1.4mm,-1.4mm);
  \\draw[thick, fill=white] (-2.2mm,-1.4mm) rectangle (-0.6mm,-2.8mm);
  \\draw[thick] (1.4mm,0.2mm) -- (1.4mm,-1.2mm);`,
	spring: `  \\draw[thick] (-5.5mm,0mm) -- (-3.8mm,0mm) -- (-3.1mm,1.3mm) -- (-1.7mm,-1.3mm) -- (-0.3mm,1.3mm) -- (1.1mm,-1.3mm) -- (2.5mm,1.3mm) -- (3.8mm,0mm) -- (5.5mm,0mm);`,
	pendulum: `  \\draw[thick] (-2mm,2.6mm) -- (0.4mm,2.6mm);
  \\draw[thick] (-0.8mm,2.6mm) -- (1.3mm,-1.8mm);
  \\fill (1.3mm,-1.8mm) circle (0.75mm);
  \\draw[dashed] (-0.8mm,2.6mm) -- (-0.8mm,-1.8mm);`,
	incline: `  \\draw[thick, fill=white] (-3.5mm,-1.8mm) -- (3.5mm,-1.8mm) -- (3.5mm,1.8mm) -- cycle;
  \\draw[thick] (2.1mm,-1.8mm) arc (180:152.8:1.4mm);`,
	projectile: `  \\draw[thick] (-4.5mm,-1.4mm) -- (4.5mm,-1.4mm);
  \\draw[thick, ->] (-3.6mm,-1.4mm) .. controls (-1.6mm,2.4mm) and (1.6mm,2.4mm) .. (3.6mm,-1.4mm);
  \\fill (-1.91mm,0.74mm) circle (0.3mm);
  \\fill (0mm,1.45mm) circle (0.3mm);
  \\fill (1.91mm,0.74mm) circle (0.3mm);`,
	wave: `  \\draw[thick] (-5mm,0mm) -- (5mm,0mm);
  \\draw[thick] (-5mm,0mm) sin (-3.75mm,1.6mm) cos (-2.5mm,0mm) sin (-1.25mm,-1.6mm) cos (0mm,0mm) sin (1.25mm,1.6mm) cos (2.5mm,0mm) sin (3.75mm,-1.6mm) cos (5mm,0mm);`,
	lensconvex: `  \\draw[thick, fill=white] (0mm,2.8mm) arc (90:270:1.2mm and 2.8mm) arc (270:90:1.2mm and 2.8mm);
  \\draw[dashed] (-5mm,0mm) -- (5mm,0mm);
  \\fill (-2.8mm,0mm) circle (0.28mm);
  \\fill (2.8mm,0mm) circle (0.28mm);`,
	lensconcave: `  \\draw[thick, fill=white] (-1mm,2.8mm) -- (1mm,2.8mm) .. controls (0.3mm,0.9mm) and (0.3mm,-0.9mm) .. (1mm,-2.8mm) -- (-1mm,-2.8mm) .. controls (-0.3mm,-0.9mm) and (-0.3mm,0.9mm) .. (-1mm,2.8mm);
  \\draw[dashed] (-5mm,0mm) -- (5mm,0mm);
  \\fill (-2.8mm,0mm) circle (0.28mm);
  \\fill (2.8mm,0mm) circle (0.28mm);`,
	prism: `  \\draw[thick, fill=white] (-2.2mm,-2mm) -- (2.2mm,-2mm) -- (0mm,2mm) -- cycle;
  \\draw[thick, ->] (-4.8mm,-0.5mm) -- (-1.05mm,0.1mm);
  \\draw[thick] (-1.05mm,0.1mm) -- (1.7mm,-1.1mm);
  \\draw[thick, ->] (1.7mm,-1.1mm) -- (4.8mm,-1.1mm);`,
	mirror: `  \\draw[thick] (-0.95mm,2.6mm) arc (60:-60:3mm);
  \\draw[thin] (0.2mm,0.35mm) -- (1mm,-0.45mm);
  \\draw[thin] (-1mm,1.85mm) -- (-0.2mm,1.05mm);
  \\draw[thin] (-1mm,-1.15mm) -- (-0.2mm,-1.95mm);`,
	atom: `  \\fill (0mm,0mm) circle (0.6mm);
  \\draw[thick] (0mm,0mm) ellipse (3mm and 1.1mm);
  \\draw[thick, rotate=60] (0mm,0mm) ellipse (3mm and 1.1mm);
  \\draw[thick, rotate=120] (0mm,0mm) ellipse (3mm and 1.1mm);
  \\fill (3mm,0mm) circle (0.3mm);`,
	orbit: `  \\draw[thick] (0mm,0mm) ellipse (4mm and 2.2mm);
  \\fill (0mm,0mm) circle (0.9mm);
  \\fill (4mm,0mm) circle (0.45mm);`,
	dipole: `  \\draw[thick] (-4.6mm,1.5mm) -- (-0.5mm,1.5mm);
  \\draw[thick] (0.5mm,1.5mm) -- (4.6mm,1.5mm);
  \\draw[thick] (-0.5mm,1.5mm) -- (-0.5mm,-0.57mm);
  \\draw[thick] (0.5mm,1.5mm) -- (0.5mm,-0.57mm);
  \\draw[thick, fill=white] (0mm,-0.9mm) circle (0.6mm);`,
	monopole: `  \\draw[thick] (0mm,2.2mm) -- (0mm,-1.4mm);
  \\draw[thick] (-3mm,-1.4mm) -- (3mm,-1.4mm);
  \\draw[thin] (-2.6mm,-2.2mm) -- (-1.8mm,-1.4mm);
  \\draw[thin] (-1.4mm,-2.2mm) -- (-0.6mm,-1.4mm);
  \\draw[thin] (-0.2mm,-2.2mm) -- (0.6mm,-1.4mm);
  \\draw[thin] (1mm,-2.2mm) -- (1.8mm,-1.4mm);
  \\draw[thin] (2.2mm,-2.2mm) -- (3mm,-1.4mm);`,
	loop: `  \\draw[thick] (0mm,0.4mm) circle (2.6mm);
  \\draw[thick] (-0.5mm,-2.15mm) -- (-0.5mm,-3mm);
  \\draw[thick] (0.5mm,-2.15mm) -- (0.5mm,-3mm);`,
	patch: `  \\draw[thick, fill=white] (-4mm,-0.5mm) rectangle (4mm,1.5mm);
  \\draw[very thick] (-4mm,-0.5mm) -- (4mm,-0.5mm);
  \\draw[thick] (-2.6mm,1.5mm) -- (2.6mm,1.5mm);
  \\draw[thick] (0mm,-0.5mm) -- (0mm,1.5mm);
  \\draw[thick] (0mm,-0.5mm) -- (0mm,-1.5mm);
  \\fill (0mm,-1.5mm) circle (0.35mm);`,
	horn: `  \\draw[thick, fill=white] (-4.6mm,-0.9mm) rectangle (-2mm,0.9mm);
  \\draw[thick, fill=white] (-2mm,0.9mm) -- (4.2mm,2.6mm) -- (4.2mm,-2.6mm) -- (-2mm,-0.9mm) -- cycle;`,
	dish: `  \\draw[thick] (1.4mm,2.8mm) .. controls (-2.1mm,1.3mm) and (-2.1mm,-1.3mm) .. (1.4mm,-2.8mm);
  \\draw[thick] (1.4mm,2.8mm) -- (-0.7mm,0mm);
  \\draw[thick] (1.4mm,-2.8mm) -- (-0.7mm,0mm);
  \\fill (-0.7mm,0mm) circle (0.45mm);`,
	yagi: `  \\draw[thick] (-4mm,0mm) -- (4mm,0mm);
  \\draw[thick] (-4mm,-2.2mm) -- (-4mm,2.2mm);
  \\draw[thick] (-1.6mm,-1.8mm) -- (-1.6mm,-0.25mm);
  \\draw[thick] (-1.6mm,0.25mm) -- (-1.6mm,1.8mm);
  \\draw[thick] (0.6mm,-1.5mm) -- (0.6mm,1.5mm);
  \\draw[thick] (2.4mm,-1.3mm) -- (2.4mm,1.3mm);
  \\draw[thick] (4mm,-1.1mm) -- (4mm,1.1mm);`,
	array: `  \\draw[thick, fill=white] (-4.4mm,-1.6mm) rectangle (4.4mm,1.6mm);
  \\fill (-4mm,-0.7mm) rectangle (-2.6mm,0.7mm);
  \\fill (-1.8mm,-0.7mm) rectangle (-0.4mm,0.7mm);
  \\fill (0.4mm,-0.7mm) rectangle (1.8mm,0.7mm);
  \\fill (2.6mm,-0.7mm) rectangle (4mm,0.7mm);`,
	lensant: `  \\draw[thick, fill=white] (-4.9mm,0.7mm) -- (-4.9mm,-0.7mm) -- (-3.6mm,0mm) -- cycle;
  \\draw[thick, fill=white] (0mm,2.6mm) arc (90:270:1mm and 2.6mm) arc (270:90:1mm and 2.6mm);
  \\draw[thick] (-3.6mm,0mm) -- (-0.84mm,1.4mm);
  \\draw[thick] (-3.6mm,0mm) -- (-0.84mm,-1.4mm);
  \\draw[thick, ->] (0.84mm,1.4mm) -- (4.6mm,1.4mm);
  \\draw[thick, ->] (0.84mm,-1.4mm) -- (4.6mm,-1.4mm);`,
	waveguide: `  \\draw[thick, fill=white] (-3.6mm,-2.3mm) rectangle (1.2mm,1.3mm);
  \\draw[thick, fill=white] (-3.6mm,1.3mm) -- (-1.4mm,2.3mm) -- (3.4mm,2.3mm) -- (1.2mm,1.3mm) -- cycle;
  \\draw[thick, fill=white] (1.2mm,-2.3mm) -- (3.4mm,-1.3mm) -- (3.4mm,2.3mm) -- (1.2mm,1.3mm) -- cycle;`,
	coax: `  \\draw[thick, fill=white] (0mm,0mm) circle (2.8mm);
  \\draw[thick] (0mm,0mm) circle (1.6mm);
  \\fill (0mm,0mm) circle (0.5mm);`,
	emwave: `  \\draw[thick] (-4mm,0mm) sin (-2.67mm,1.8mm) cos (-1.33mm,0mm) sin (0mm,-1.8mm) cos (1.33mm,0mm) sin (2.67mm,1.8mm) cos (4mm,0mm) [cm={1,0,0.7,-0.5,(0,0)}] (-4mm,0mm) sin (-2.67mm,1.5mm) cos (-1.33mm,0mm) sin (0mm,-1.5mm) cos (1.33mm,0mm) sin (2.67mm,1.5mm) cos (4mm,0mm);
  \\draw[thick, ->] (-5mm,0mm) -- (5mm,0mm);`,
	pattern: `  \\draw[thick, fill=white] (-1.8mm,0mm) .. controls (-0.4mm,0.78mm) and (1.6mm,0.62mm) .. (2.6mm,0mm) .. controls (1.6mm,-0.62mm) and (-0.4mm,-0.78mm) .. (-1.8mm,0mm) .. controls (-1.8mm,0.62mm) and (-1.38mm,1.15mm) .. (-1.01mm,1.27mm) .. controls (-0.98mm,0.92mm) and (-1.24mm,0.28mm) .. (-1.8mm,0mm) .. controls (-1.24mm,-0.28mm) and (-0.98mm,-0.92mm) .. (-1.01mm,-1.27mm) .. controls (-1.38mm,-1.15mm) and (-1.8mm,-0.62mm) .. (-1.8mm,0mm) .. controls (-1.9mm,0.32mm) and (-2.35mm,0.22mm) .. (-2.6mm,0mm) .. controls (-2.35mm,-0.22mm) and (-1.9mm,-0.32mm) .. (-1.8mm,0mm);`,
};

const STYLE_HEADER = String.raw`\begin{tikzpicture}[
  font=\fontsize{8.25}{11.55}\selectfont,
  router/.pic={
    \fill (-5mm,1mm) -- (-5mm,-1mm) arc (180:360:5mm and 2mm) -- (5mm,1mm) arc (0:180:5mm and 2mm) -- cycle;
    \draw[white, ->] (-0.8mm,2.1mm) -- (-3.6mm,2.1mm);
    \draw[white, ->] (0.8mm,2.1mm) -- (3.6mm,2.1mm);
    \draw[white, ->] (-3.6mm,0.6mm) -- (-0.8mm,0.6mm);
    \draw[white, ->] (3.6mm,0.6mm) -- (0.8mm,0.6mm);
  },
  switch/.pic={
    \fill (-5mm,-2.5mm) rectangle (5mm,2.5mm);
    \draw[white, ->] (-4mm,1.2mm) -- (-0.8mm,1.2mm);
    \draw[white, ->] (0.8mm,1.2mm) -- (4mm,1.2mm);
    \draw[white, ->] (4mm,-1.2mm) -- (0.8mm,-1.2mm);
    \draw[white, ->] (-0.8mm,-1.2mm) -- (-4mm,-1.2mm);
  },
  firewall/.pic={
    \draw[thick, fill=white] (-3.5mm,-5mm) rectangle (3.5mm,5mm);
    \draw (-3.5mm,-2.5mm) -- (3.5mm,-2.5mm);
    \draw (-3.5mm,0mm) -- (3.5mm,0mm);
    \draw (-3.5mm,2.5mm) -- (3.5mm,2.5mm);
    \draw (0mm,2.5mm) -- (0mm,5mm);
    \draw (-1.75mm,0mm) -- (-1.75mm,2.5mm);
    \draw (1.75mm,0mm) -- (1.75mm,2.5mm);
    \draw (0mm,-2.5mm) -- (0mm,0mm);
    \draw (-1.75mm,-5mm) -- (-1.75mm,-2.5mm);
    \draw (1.75mm,-5mm) -- (1.75mm,-2.5mm);
  },
  server/.pic={
    \fill (-2.5mm,-5mm) rectangle (2.5mm,5mm);
    \fill (-2.5mm,5mm) -- (-1.2mm,6.6mm) -- (3.8mm,6.6mm) -- (2.5mm,5mm) -- cycle;
    \fill (2.5mm,5mm) -- (3.8mm,6.6mm) -- (3.8mm,-3.4mm) -- (2.5mm,-5mm) -- cycle;
    \draw[white] (-1.5mm,2.5mm) -- (1.5mm,2.5mm);
    \draw[white] (-1.5mm,1mm) -- (1.5mm,1mm);
    \draw[white] (-1.5mm,-0.5mm) -- (1.5mm,-0.5mm);
    \fill[white] (1.9mm,2.5mm) circle (0.3mm);
    \fill[white] (1.9mm,1mm) circle (0.3mm);
    \fill[white] (1.9mm,-0.5mm) circle (0.3mm);
    \fill[white] (0mm,-2.5mm) circle (0.4mm);
  },
  host/.pic={
    \fill (-4mm,-2.5mm) rectangle (4mm,2.5mm);
    \fill (-4mm,2.5mm) -- (-2mm,4.5mm) -- (6mm,4.5mm) -- (4mm,2.5mm) -- cycle;
    \fill (4mm,2.5mm) -- (6mm,4.5mm) -- (6mm,-0.5mm) -- (4mm,-2.5mm) -- cycle;
    \draw[white] (-3mm,1.2mm) -- (3mm,1.2mm);
    \draw[white] (-3mm,-0.2mm) -- (3mm,-0.2mm);
    \fill[white] (-2.8mm,-1.5mm) circle (0.35mm);
    \draw[white] (0.5mm,-1.5mm) -- (2.8mm,-1.5mm);
  },
  cloudicon/.pic={
    \node[cloud, draw, fill=white, minimum width=20mm, minimum height=12mm, cloud puffs=10] {};
    \draw[->, thick] (-1.6mm,-2.2mm) -- (-1.6mm,1.8mm);
    \draw[->, thick] (1.6mm,1.8mm) -- (1.6mm,-2.2mm);
  },
  modem/.pic={
    \fill (-3.2mm,-2.2mm) rectangle (3.2mm,0.6mm);
    \draw[thick] (2.2mm,0.6mm) -- (3mm,3.4mm);
    \fill (3mm,3.4mm) circle (0.35mm);
    \fill[white] (-2.1mm,-0.8mm) circle (0.3mm);
    \fill[white] (-0.7mm,-0.8mm) circle (0.3mm);
    \fill[white] (0.7mm,-0.8mm) circle (0.3mm);
    \fill[white] (2.1mm,-0.8mm) circle (0.3mm);
  },
  padlock/.pic={
    \draw[thick] (1.6mm,0.8mm) -- (1.6mm,2.2mm) arc (0:180:1.6mm) -- (-1.6mm,0.8mm);
    \fill (-2.6mm,-3.4mm) rectangle (2.6mm,0.8mm);
    \fill[white] (0mm,-1mm) circle (0.55mm);
    \draw[white] (0mm,-1.4mm) -- (0mm,-2.6mm);
  },
  monitor/.pic={
    \fill (-4mm,-0.5mm) rectangle (4mm,3.5mm);
    \fill (-0.6mm,-2mm) rectangle (0.6mm,-0.5mm);
    \fill (-2.2mm,-2.8mm) -- (2.2mm,-2.8mm) -- (1.4mm,-2mm) -- (-1.4mm,-2mm) -- cycle;
    \draw[white] (-3.2mm,0.3mm) rectangle (3.2mm,2.7mm);
  },
  boxicon/.pic={
    \draw[thick, fill=white] (-5mm,-3mm) rectangle (5mm,3mm);
  },
  database/.pic={
    \fill (-3.2mm,2.6mm) -- (-3.2mm,-2.6mm) arc (180:360:3.2mm and 1.4mm) -- (3.2mm,2.6mm) arc (0:180:3.2mm and 1.4mm) -- cycle;
    \draw[white] (-3.2mm,1.9mm) arc (180:360:3.2mm and 1.2mm);
    \draw[white] (-3.2mm,-0.5mm) arc (180:360:3.2mm and 1.2mm);
  },
  laptop/.pic={
    \fill (-3.6mm,-0.2mm) rectangle (3.6mm,3.8mm);
    \fill (-4.8mm,-1.6mm) -- (4.8mm,-1.6mm) -- (3.6mm,-0.2mm) -- (-3.6mm,-0.2mm) -- cycle;
    \draw[white] (-2.7mm,0.7mm) rectangle (2.7mm,2.9mm);
  },
  mobile/.pic={
    \fill (-2mm,-4mm) rectangle (2mm,4mm);
    \draw[white] (-1.1mm,3.1mm) -- (1.1mm,3.1mm);
    \fill[white] (0mm,-3.2mm) circle (0.4mm);
  },
  printer/.pic={
    \fill (-4mm,-3mm) rectangle (4mm,1mm);
    \fill (-2.5mm,1mm) rectangle (2.5mm,3.4mm);
    \draw[white] (-2.6mm,-0.9mm) -- (2.6mm,-0.9mm);
    \fill[white] (2.9mm,-1.9mm) circle (0.4mm);
  },
  wifiap/.pic={
    \fill (-2.6mm,-4.6mm) rectangle (2.6mm,-2.6mm);
    \fill (0mm,-1.5mm) circle (0.5mm);
    \draw[thick] (1.53mm,-0.21mm) arc (40:140:2mm);
    \draw[thick] (2.55mm,1.05mm) arc (45:135:3.6mm);
  },
  globe/.pic={
    \draw[thick, fill=white] (4mm,0mm) arc (0:360:4mm);
    \draw (0mm,4mm) arc (90:270:1.6mm and 4mm);
    \draw (0mm,-4mm) arc (270:450:1.6mm and 4mm);
    \draw (-4mm,0mm) arc (180:360:4mm and 1.3mm);
  },
  resistor/.pic={
  \draw[thick, fill=white] (-2.5mm,-1mm) rectangle (2.5mm,1mm);
  \draw[thick] (-5.5mm,0mm) -- (-2.5mm,0mm);
  \draw[thick] (2.5mm,0mm) -- (5.5mm,0mm);
  },
  reszig/.pic={
  \draw[thick] (-5.5mm,0mm) -- (-3.5mm,0mm) -- (-2.92mm,1.2mm) -- (-1.75mm,-1.2mm) -- (-0.58mm,1.2mm) -- (0.58mm,-1.2mm) -- (1.75mm,1.2mm) -- (2.92mm,-1.2mm) -- (3.5mm,0mm) -- (5.5mm,0mm);
  },
  capacitor/.pic={
  \draw[thick] (-5.5mm,0mm) -- (-0.7mm,0mm);
  \draw[thick] (-0.7mm,-2.2mm) -- (-0.7mm,2.2mm);
  \draw[thick] (0.7mm,-2.2mm) -- (0.7mm,2.2mm);
  \draw[thick] (0.7mm,0mm) -- (5.5mm,0mm);
  },
  ecap/.pic={
  \draw[thick] (-5.5mm,0mm) -- (-0.7mm,0mm);
  \draw[thick] (-0.7mm,-2.2mm) -- (-0.7mm,2.2mm);
  \draw[thick] (1.1mm,-2.2mm) .. controls (2mm,0mm) and (2mm,0mm) .. (1.1mm,2.2mm);
  \draw[thick] (1.78mm,0mm) -- (5.5mm,0mm);
  \draw[thick] (-2.7mm,1.5mm) -- (-1.7mm,1.5mm);
  \draw[thick] (-2.2mm,1mm) -- (-2.2mm,2mm);
  },
  inductor/.pic={
  \draw[thick] (-5.5mm,-0.44mm) -- (-3.5mm,-0.44mm) arc (180:0:0.875mm) arc (180:0:0.875mm) arc (180:0:0.875mm) arc (180:0:0.875mm) -- (5.5mm,-0.44mm);
  },
  transformer/.pic={
  \draw[thick] (-1mm,-2.4mm) arc (-90:90:0.8mm) arc (-90:90:0.8mm) arc (-90:90:0.8mm);
  \draw[thick] (1mm,-2.4mm) arc (-90:-270:0.8mm) arc (-90:-270:0.8mm) arc (-90:-270:0.8mm);
  \draw[thick] (-0.3mm,-2.4mm) -- (-0.3mm,2.4mm);
  \draw[thick] (0.3mm,-2.4mm) -- (0.3mm,2.4mm);
  },
  diode/.pic={
  \fill (-1.5mm,1.5mm) -- (1.5mm,0mm) -- (-1.5mm,-1.5mm) -- cycle;
  \draw[thick] (1.5mm,-1.5mm) -- (1.5mm,1.5mm);
  \draw[thick] (-5.5mm,0mm) -- (-1.5mm,0mm);
  \draw[thick] (1.5mm,0mm) -- (5.5mm,0mm);
  },
  led/.pic={
  \fill (-1.5mm,0.9mm) -- (1.5mm,-0.6mm) -- (-1.5mm,-2.1mm) -- cycle;
  \draw[thick] (1.5mm,-2.1mm) -- (1.5mm,0.9mm);
  \draw[thick] (-5.5mm,-0.6mm) -- (-1.5mm,-0.6mm);
  \draw[thick] (1.5mm,-0.6mm) -- (5.5mm,-0.6mm);
  \draw[thick, ->] (0.2mm,1.1mm) -- (1.2mm,2.1mm);
  \draw[thick, ->] (1mm,0.8mm) -- (2mm,1.8mm);
  },
  battery/.pic={
  \draw[thick] (-5.5mm,0mm) -- (-1.2mm,0mm);
  \draw[thick] (-1.2mm,-2.2mm) -- (-1.2mm,2.2mm);
  \draw[thick] (-0.4mm,-1.1mm) -- (-0.4mm,1.1mm);
  \draw[thick] (0.4mm,-2.2mm) -- (0.4mm,2.2mm);
  \draw[thick] (1.2mm,-1.1mm) -- (1.2mm,1.1mm);
  \draw[thick] (1.2mm,0mm) -- (5.5mm,0mm);
  },
  ground/.pic={
  \draw[thick] (0mm,1.6mm) -- (0mm,0mm);
  \draw[thick] (-1.7mm,0mm) -- (1.7mm,0mm);
  \draw[thick] (-1.05mm,-0.8mm) -- (1.05mm,-0.8mm);
  \draw[thick] (-0.5mm,-1.6mm) -- (0.5mm,-1.6mm);
  },
  acsource/.pic={
  \draw[thick, fill=white] (0mm,0mm) circle (2.6mm);
  \draw[thick] (-1.4mm,0mm) sin (-0.7mm,0.9mm) cos (0mm,0mm) sin (0.7mm,-0.9mm) cos (1.4mm,0mm);
  \draw[thick] (-5.5mm,0mm) -- (-2.6mm,0mm);
  \draw[thick] (2.6mm,0mm) -- (5.5mm,0mm);
  },
  vsource/.pic={
  \draw[thick, fill=white] (0mm,0mm) circle (2.6mm);
  \draw[thick] (-0.8mm,1.1mm) -- (0.8mm,1.1mm);
  \draw[thick] (0mm,0.3mm) -- (0mm,1.9mm);
  \draw[thick] (-0.8mm,-1.1mm) -- (0.8mm,-1.1mm);
  \draw[thick] (-5.5mm,0mm) -- (-2.6mm,0mm);
  \draw[thick] (2.6mm,0mm) -- (5.5mm,0mm);
  },
  isource/.pic={
  \draw[thick, fill=white] (0mm,0mm) circle (2.6mm);
  \draw[thick, ->] (0mm,-1.4mm) -- (0mm,1.4mm);
  \draw[thick] (-5.5mm,0mm) -- (-2.6mm,0mm);
  \draw[thick] (2.6mm,0mm) -- (5.5mm,0mm);
  },
  spst/.pic={
  \draw[thick] (-5.5mm,-0.7mm) -- (-2.2mm,-0.7mm);
  \draw[thick] (-2.2mm,-0.7mm) -- (1.8mm,1.1mm);
  \draw[thick] (2.2mm,-0.7mm) -- (5.5mm,-0.7mm);
  \fill (-2.2mm,-0.7mm) circle (0.35mm);
  \fill (2.2mm,-0.7mm) circle (0.35mm);
  },
  npn/.pic={
  \draw[thick] (0.7mm,-1.8mm) -- (0.7mm,1.8mm);
  \draw[thick] (-3.1mm,0mm) -- (0.7mm,0mm);
  \draw[thick] (0.7mm,0.9mm) -- (3.1mm,2.4mm) -- (3.1mm,3.2mm);
  \draw[thick, ->] (0.7mm,-0.9mm) -- (3.1mm,-2.4mm);
  \draw[thick] (3.1mm,-2.4mm) -- (3.1mm,-3.2mm);
  },
  nmos/.pic={
  \draw[thick] (-2.8mm,0mm) -- (-0.5mm,0mm);
  \draw[thick] (-0.5mm,-1.6mm) -- (-0.5mm,1.6mm);
  \draw[thick] (0.1mm,0.9mm) -- (0.1mm,1.8mm);
  \draw[thick] (0.1mm,-0.45mm) -- (0.1mm,0.45mm);
  \draw[thick] (0.1mm,-1.8mm) -- (0.1mm,-0.9mm);
  \draw[thick] (0.1mm,1.35mm) -- (2.8mm,1.35mm) -- (2.8mm,3.2mm);
  \draw[thick] (0.1mm,-1.35mm) -- (2.8mm,-1.35mm) -- (2.8mm,-3.2mm);
  \draw[thick] (2.8mm,0mm) -- (2.8mm,-1.35mm);
  \draw[thick, ->] (2.8mm,0mm) -- (0.1mm,0mm);
  },
  opamp/.pic={
  \draw[thick, fill=white] (-2.4mm,3.2mm) -- (-2.4mm,-3.2mm) -- (3.2mm,0mm) -- cycle;
  \draw[thick] (-5.5mm,1.6mm) -- (-2.4mm,1.6mm);
  \draw[thick] (-5.5mm,-1.6mm) -- (-2.4mm,-1.6mm);
  \draw[thick] (3.2mm,0mm) -- (5.5mm,0mm);
  \draw[thick] (-2.05mm,1.6mm) -- (-1.25mm,1.6mm);
  \draw[thick] (-1.65mm,1.2mm) -- (-1.65mm,2mm);
  \draw[thick] (-2.05mm,-1.6mm) -- (-1.25mm,-1.6mm);
  },
  andgate/.pic={
  \draw[thick, fill=white] (-2.6mm,2.4mm) -- (0mm,2.4mm) arc (90:-90:2.4mm) -- (-2.6mm,-2.4mm) -- cycle;
  \draw[thick] (-5.5mm,1.2mm) -- (-2.6mm,1.2mm);
  \draw[thick] (-5.5mm,-1.2mm) -- (-2.6mm,-1.2mm);
  \draw[thick] (2.4mm,0mm) -- (5.5mm,0mm);
  },
  orgate/.pic={
  \draw[thick, fill=white] (-3mm,2.4mm) .. controls (-2mm,0.8mm) and (-2mm,-0.8mm) .. (-3mm,-2.4mm) .. controls (0mm,-2.4mm) and (1.6mm,-1.2mm) .. (2.6mm,0mm) .. controls (1.6mm,1.2mm) and (0mm,2.4mm) .. (-3mm,2.4mm);
  \draw[thick] (-5.5mm,1.2mm) -- (-2.45mm,1.2mm);
  \draw[thick] (-5.5mm,-1.2mm) -- (-2.45mm,-1.2mm);
  \draw[thick] (2.6mm,0mm) -- (5.5mm,0mm);
  },
  notgate/.pic={
  \draw[thick, fill=white] (-2.4mm,2.2mm) -- (-2.4mm,-2.2mm) -- (1.4mm,0mm) -- cycle;
  \draw[thick, fill=white] (2mm,0mm) circle (0.6mm);
  \draw[thick] (-5.5mm,0mm) -- (-2.4mm,0mm);
  \draw[thick] (2.6mm,0mm) -- (5.5mm,0mm);
  },
  nandgate/.pic={
  \draw[thick, fill=white] (-2.6mm,2.4mm) -- (0mm,2.4mm) arc (90:-90:2.4mm) -- (-2.6mm,-2.4mm) -- cycle;
  \draw[thick, fill=white] (3mm,0mm) circle (0.6mm);
  \draw[thick] (-5.5mm,1.2mm) -- (-2.6mm,1.2mm);
  \draw[thick] (-5.5mm,-1.2mm) -- (-2.6mm,-1.2mm);
  \draw[thick] (3.6mm,0mm) -- (5.5mm,0mm);
  },
  xorgate/.pic={
  \draw[thick, fill=white] (-2.6mm,2.4mm) .. controls (-1.7mm,0.8mm) and (-1.7mm,-0.8mm) .. (-2.6mm,-2.4mm) .. controls (0.4mm,-2.4mm) and (2mm,-1.2mm) .. (3mm,0mm) .. controls (2mm,1.2mm) and (0.4mm,2.4mm) .. (-2.6mm,2.4mm);
  \draw[thick] (-3.4mm,2.4mm) .. controls (-2.5mm,0.8mm) and (-2.5mm,-0.8mm) .. (-3.4mm,-2.4mm);
  \draw[thick] (-5.5mm,1.2mm) -- (-2.9mm,1.2mm);
  \draw[thick] (-5.5mm,-1.2mm) -- (-2.9mm,-1.2mm);
  \draw[thick] (3mm,0mm) -- (5.5mm,0mm);
  },
  chip/.pic={
  \draw[thick, fill=white] (-3mm,-2.6mm) rectangle (3mm,2.6mm);
  \draw[thick] (-5.5mm,-1.8mm) -- (-3mm,-1.8mm);
  \draw[thick] (-5.5mm,-0.6mm) -- (-3mm,-0.6mm);
  \draw[thick] (-5.5mm,0.6mm) -- (-3mm,0.6mm);
  \draw[thick] (-5.5mm,1.8mm) -- (-3mm,1.8mm);
  \draw[thick] (3mm,-1.8mm) -- (5.5mm,-1.8mm);
  \draw[thick] (3mm,-0.6mm) -- (5.5mm,-0.6mm);
  \draw[thick] (3mm,0.6mm) -- (5.5mm,0.6mm);
  \draw[thick] (3mm,1.8mm) -- (5.5mm,1.8mm);
  \fill (-2.1mm,1.7mm) circle (0.35mm);
  },
  motor/.pic={
  \draw[thick, fill=white] (0mm,0mm) circle (2.6mm);
  \draw[thick] (-1mm,-0.9mm) -- (-1mm,0.9mm) -- (0mm,0mm) -- (1mm,0.9mm) -- (1mm,-0.9mm);
  \draw[thick] (-5.5mm,0mm) -- (-2.6mm,0mm);
  \draw[thick] (2.6mm,0mm) -- (5.5mm,0mm);
  },
  brect/.style={rectangle, draw, line width=1.05pt, fill=black!4, minimum width=12mm, minimum height=8mm},
  bcirc/.style={circle, draw, line width=1.05pt, fill=black!4, minimum size=8mm},
  bdiamond/.style={diamond, draw, line width=1.05pt, fill=black!4, aspect=2, minimum width=14mm, minimum height=7mm},
  link/.style={very thick}
]`;

/** Libraries the canvas styles rely on (diamond + cloud node shapes). */
const LIBRARY_HEADER = '\\usetikzlibrary{shapes.geometric,shapes.symbols}';

/**
 * Pic style-override variants (user report: "stroke colour/width do nothing"
 * on network icons). The default pics in STYLE_HEADER stay byte-identical;
 * when a node carries fill/stroke/lineWidth we emit an EXTRA pic definition
 * with the colours baked in and reference that instead. Path data mirrors
 * STYLE_HEADER — keep the two in sync (a unit test pins the defaults).
 */
interface PicSpec {
	kind: 'fillbody' | 'borderbody' | 'nodeshape' | 'strokes';
	faces?: string[];          // fillbody: silhouette faces, filled by default
	path?: string;             // borderbody/strokes: the drawn path (strokes: optional)
	details?: string[];        // detail marks (white arrows etc.), verbatim
	tip?: string;              // strokes: arrow-tip option kept on the variant path (e.g. '->')
}
const PIC_SPEC: Partial<Record<CanvasNodeType, PicSpec>> = {
	router: { kind: 'fillbody', faces: ['(-5mm,1mm) -- (-5mm,-1mm) arc (180:360:5mm and 2mm) -- (5mm,1mm) arc (0:180:5mm and 2mm) -- cycle'], details: ['\\draw[white, ->] (-0.8mm,2.1mm) -- (-3.6mm,2.1mm);', '\\draw[white, ->] (0.8mm,2.1mm) -- (3.6mm,2.1mm);', '\\draw[white, ->] (-3.6mm,0.6mm) -- (-0.8mm,0.6mm);', '\\draw[white, ->] (3.6mm,0.6mm) -- (-0.8mm,0.6mm);'] },
	switch: { kind: 'fillbody', faces: ['(-5mm,-2.5mm) rectangle (5mm,2.5mm)'], details: ['\\draw[white, ->] (-4mm,1.2mm) -- (-0.8mm,1.2mm);', '\\draw[white, ->] (0.8mm,1.2mm) -- (4mm,1.2mm);', '\\draw[white, ->] (4mm,-1.2mm) -- (0.8mm,-1.2mm);', '\\draw[white, ->] (-0.8mm,-1.2mm) -- (-4mm,-1.2mm);'] },
	firewall: { kind: 'borderbody', path: '(-3.5mm,-5mm) rectangle (3.5mm,5mm)', details: ['\\draw (-3.5mm,-2.5mm) -- (3.5mm,-2.5mm);', '\\draw (-3.5mm,0mm) -- (3.5mm,0mm);', '\\draw (-3.5mm,2.5mm) -- (3.5mm,2.5mm);', '\\draw (0mm,2.5mm) -- (0mm,5mm);', '\\draw (-1.75mm,0mm) -- (-1.75mm,2.5mm);', '\\draw (1.75mm,0mm) -- (1.75mm,2.5mm);', '\\draw (0mm,-2.5mm) -- (0mm,0mm);', '\\draw (-1.75mm,-5mm) -- (-1.75mm,-2.5mm);', '\\draw (1.75mm,-5mm) -- (1.75mm,-2.5mm);'] },
	server: { kind: 'fillbody', faces: ['(-2.5mm,-5mm) rectangle (2.5mm,5mm)', '(-2.5mm,5mm) -- (-1.2mm,6.6mm) -- (3.8mm,6.6mm) -- (2.5mm,5mm) -- cycle', '(2.5mm,5mm) -- (3.8mm,6.6mm) -- (3.8mm,-3.4mm) -- (2.5mm,-5mm) -- cycle'], details: ['\\draw[white] (-1.5mm,2.5mm) -- (1.5mm,2.5mm);', '\\draw[white] (-1.5mm,1mm) -- (1.5mm,1mm);', '\\draw[white] (-1.5mm,-0.5mm) -- (1.5mm,-0.5mm);', '\\fill[white] (1.9mm,2.5mm) circle (0.3mm);', '\\fill[white] (1.9mm,1mm) circle (0.3mm);', '\\fill[white] (1.9mm,-0.5mm) circle (0.3mm);', '\\fill[white] (0mm,-2.5mm) circle (0.4mm);'] },
	host: { kind: 'fillbody', faces: ['(-4mm,-2.5mm) rectangle (4mm,2.5mm)', '(-4mm,2.5mm) -- (-2mm,4.5mm) -- (6mm,4.5mm) -- (4mm,2.5mm) -- cycle', '(4mm,2.5mm) -- (6mm,4.5mm) -- (6mm,-0.5mm) -- (4mm,-2.5mm) -- cycle'], details: ['\\draw[white] (-3mm,1.2mm) -- (3mm,1.2mm);', '\\draw[white] (-3mm,-0.2mm) -- (3mm,-0.2mm);', '\\fill[white] (-2.8mm,-1.5mm) circle (0.35mm);', '\\draw[white] (0.5mm,-1.5mm) -- (2.8mm,-1.5mm);'] },
	cloud: { kind: 'nodeshape', details: ['\\draw[->, thick] (-1.6mm,-2.2mm) -- (-1.6mm,1.8mm);', '\\draw[->, thick] (1.6mm,1.8mm) -- (1.6mm,-2.2mm);'] },
	box: { kind: 'borderbody', path: '(-5mm,-3mm) rectangle (5mm,3mm)' },
	database: { kind: 'fillbody', faces: ['(-3.2mm,2.6mm) -- (-3.2mm,-2.6mm) arc (180:360:3.2mm and 1.4mm) -- (3.2mm,2.6mm) arc (0:180:3.2mm and 1.4mm) -- cycle'], details: ['\\draw[white] (-3.2mm,1.9mm) arc (180:360:3.2mm and 1.2mm);', '\\draw[white] (-3.2mm,-0.5mm) arc (180:360:3.2mm and 1.2mm);'] },
	laptop: { kind: 'fillbody', faces: ['(-3.6mm,-0.2mm) rectangle (3.6mm,3.8mm)', '(-4.8mm,-1.6mm) -- (4.8mm,-1.6mm) -- (3.6mm,-0.2mm) -- (-3.6mm,-0.2mm) -- cycle'], details: ['\\draw[white] (-2.7mm,0.7mm) rectangle (2.7mm,2.9mm);'] },
	mobile: { kind: 'fillbody', faces: ['(-2mm,-4mm) rectangle (2mm,4mm)'], details: ['\\draw[white] (-1.1mm,3.1mm) -- (1.1mm,3.1mm);', '\\fill[white] (0mm,-3.2mm) circle (0.4mm);'] },
	printer: { kind: 'fillbody', faces: ['(-4mm,-3mm) rectangle (4mm,1mm)', '(-2.5mm,1mm) rectangle (2.5mm,3.4mm)'], details: ['\\draw[white] (-2.6mm,-0.9mm) -- (2.6mm,-0.9mm);', '\\fill[white] (2.9mm,-1.9mm) circle (0.4mm);'] },
	// The AP's wifi arcs sit OUTSIDE the body on the paper background, so they
	// are plain \draw marks (black on paper) rather than white details — white
	// would vanish against the page. Same for the canvas glyph (.glyph-arc).
	ap: { kind: 'fillbody', faces: ['(-2.6mm,-4.6mm) rectangle (2.6mm,-2.6mm)'], details: ['\\fill (0mm,-1.5mm) circle (0.5mm);', '\\draw[thick] (1.53mm,-0.21mm) arc (40:140:2mm);', '\\draw[thick] (2.55mm,1.05mm) arc (45:135:3.6mm);'] },
	internet: { kind: 'borderbody', path: '(4mm,0mm) arc (0:360:4mm)', details: ['\\draw (0mm,4mm) arc (90:270:1.6mm and 4mm);', '\\draw (0mm,-4mm) arc (270:450:1.6mm and 4mm);', '\\draw (-4mm,0mm) arc (180:360:4mm and 1.3mm);'] },
	modem: { kind: 'fillbody', faces: ['(-3.2mm,-2.2mm) rectangle (3.2mm,0.6mm)'], details: ['\\draw[thick] (2.2mm,0.6mm) -- (3mm,3.4mm);', '\\fill (3mm,3.4mm) circle (0.35mm);', '\\fill[white] (-2.1mm,-0.8mm) circle (0.3mm);', '\\fill[white] (-0.7mm,-0.8mm) circle (0.3mm);', '\\fill[white] (0.7mm,-0.8mm) circle (0.3mm);', '\\fill[white] (2.1mm,-0.8mm) circle (0.3mm);'] },
	vpn: { kind: 'fillbody', faces: ['(-2.6mm,-3.4mm) rectangle (2.6mm,0.8mm)'], details: ['\\draw[thick] (1.6mm,0.8mm) -- (1.6mm,2.2mm) arc (0:180:1.6mm) -- (-1.6mm,0.8mm);', '\\fill[white] (0mm,-1mm) circle (0.55mm);', '\\draw[white] (0mm,-1.4mm) -- (0mm,-2.6mm);'] },
	monitor: { kind: 'fillbody', faces: ['(-4mm,-0.5mm) rectangle (4mm,3.5mm)', '(-0.6mm,-2mm) rectangle (0.6mm,-0.5mm)', '(-2.2mm,-2.8mm) -- (2.2mm,-2.8mm) -- (1.4mm,-2mm) -- (-1.4mm,-2mm) -- cycle'], details: ['\\draw[white] (-3.2mm,0.3mm) rectangle (3.2mm,2.7mm);'] },
	resistor: { kind: 'borderbody', path: '(-2.5mm,-1mm) rectangle (2.5mm,1mm)', details: ['\\draw[thick] (-5.5mm,0mm) -- (-2.5mm,0mm);', '\\draw[thick] (2.5mm,0mm) -- (5.5mm,0mm);'] },
	reszig: { kind: 'strokes', path: '(-5.5mm,0mm) -- (-3.5mm,0mm) -- (-2.92mm,1.2mm) -- (-1.75mm,-1.2mm) -- (-0.58mm,1.2mm) -- (0.58mm,-1.2mm) -- (1.75mm,1.2mm) -- (2.92mm,-1.2mm) -- (3.5mm,0mm) -- (5.5mm,0mm)' },
	capacitor: { kind: 'strokes', path: '(-5.5mm,0mm) -- (-0.7mm,0mm) (-0.7mm,-2.2mm) -- (-0.7mm,2.2mm) (0.7mm,-2.2mm) -- (0.7mm,2.2mm) (0.7mm,0mm) -- (5.5mm,0mm)' },
	ecap: { kind: 'strokes', path: '(-5.5mm,0mm) -- (-0.7mm,0mm) (-0.7mm,-2.2mm) -- (-0.7mm,2.2mm) (1.1mm,-2.2mm) .. controls (2mm,0mm) and (2mm,0mm) .. (1.1mm,2.2mm) (1.78mm,0mm) -- (5.5mm,0mm)', details: ['\\draw[thick] (-2.7mm,1.5mm) -- (-1.7mm,1.5mm);', '\\draw[thick] (-2.2mm,1mm) -- (-2.2mm,2mm);'] },
	inductor: { kind: 'strokes', path: '(-5.5mm,-0.44mm) -- (-3.5mm,-0.44mm) arc (180:0:0.875mm) arc (180:0:0.875mm) arc (180:0:0.875mm) arc (180:0:0.875mm) -- (5.5mm,-0.44mm)' },
	transformer: { kind: 'strokes', path: '(-1mm,-2.4mm) arc (-90:90:0.8mm) arc (-90:90:0.8mm) arc (-90:90:0.8mm) (1mm,-2.4mm) arc (-90:-270:0.8mm) arc (-90:-270:0.8mm) arc (-90:-270:0.8mm) (-0.3mm,-2.4mm) -- (-0.3mm,2.4mm) (0.3mm,-2.4mm) -- (0.3mm,2.4mm)' },
	diode: { kind: 'fillbody', faces: ['(-1.5mm,1.5mm) -- (1.5mm,0mm) -- (-1.5mm,-1.5mm) -- cycle'], details: ['\\draw[thick] (1.5mm,-1.5mm) -- (1.5mm,1.5mm);', '\\draw[thick] (-5.5mm,0mm) -- (-1.5mm,0mm);', '\\draw[thick] (1.5mm,0mm) -- (5.5mm,0mm);'] },
	led: { kind: 'fillbody', faces: ['(-1.5mm,0.9mm) -- (1.5mm,-0.6mm) -- (-1.5mm,-2.1mm) -- cycle'], details: ['\\draw[thick] (1.5mm,-2.1mm) -- (1.5mm,0.9mm);', '\\draw[thick] (-5.5mm,-0.6mm) -- (-1.5mm,-0.6mm);', '\\draw[thick] (1.5mm,-0.6mm) -- (5.5mm,-0.6mm);', '\\draw[thick, ->] (0.2mm,1.1mm) -- (1.2mm,2.1mm);', '\\draw[thick, ->] (1mm,0.8mm) -- (2mm,1.8mm);'] },
	battery: { kind: 'strokes', path: '(-5.5mm,0mm) -- (-1.2mm,0mm) (-1.2mm,-2.2mm) -- (-1.2mm,2.2mm) (-0.4mm,-1.1mm) -- (-0.4mm,1.1mm) (0.4mm,-2.2mm) -- (0.4mm,2.2mm) (1.2mm,-1.1mm) -- (1.2mm,1.1mm) (1.2mm,0mm) -- (5.5mm,0mm)' },
	ground: { kind: 'strokes', path: '(0mm,1.6mm) -- (0mm,0mm) (-1.7mm,0mm) -- (1.7mm,0mm) (-1.05mm,-0.8mm) -- (1.05mm,-0.8mm) (-0.5mm,-1.6mm) -- (0.5mm,-1.6mm)' },
	acsource: { kind: 'borderbody', path: '(0mm,0mm) circle (2.6mm)', details: ['\\draw[thick] (-1.4mm,0mm) sin (-0.7mm,0.9mm) cos (0mm,0mm) sin (0.7mm,-0.9mm) cos (1.4mm,0mm);', '\\draw[thick] (-5.5mm,0mm) -- (-2.6mm,0mm);', '\\draw[thick] (2.6mm,0mm) -- (5.5mm,0mm);'] },
	vsource: { kind: 'borderbody', path: '(0mm,0mm) circle (2.6mm)', details: ['\\draw[thick] (-0.8mm,1.1mm) -- (0.8mm,1.1mm);', '\\draw[thick] (0mm,0.3mm) -- (0mm,1.9mm);', '\\draw[thick] (-0.8mm,-1.1mm) -- (0.8mm,-1.1mm);', '\\draw[thick] (-5.5mm,0mm) -- (-2.6mm,0mm);', '\\draw[thick] (2.6mm,0mm) -- (5.5mm,0mm);'] },
	isource: { kind: 'borderbody', path: '(0mm,0mm) circle (2.6mm)', details: ['\\draw[thick, ->] (0mm,-1.4mm) -- (0mm,1.4mm);', '\\draw[thick] (-5.5mm,0mm) -- (-2.6mm,0mm);', '\\draw[thick] (2.6mm,0mm) -- (5.5mm,0mm);'] },
	spst: { kind: 'strokes', path: '(-5.5mm,-0.7mm) -- (-2.2mm,-0.7mm) -- (1.8mm,1.1mm) (2.2mm,-0.7mm) -- (5.5mm,-0.7mm)', details: ['\\fill (-2.2mm,-0.7mm) circle (0.35mm);', '\\fill (2.2mm,-0.7mm) circle (0.35mm);'] },
	npn: { kind: 'strokes', path: '(0.7mm,-1.8mm) -- (0.7mm,1.8mm) (-3.1mm,0mm) -- (0.7mm,0mm) (0.7mm,0.9mm) -- (3.1mm,2.4mm) -- (3.1mm,3.2mm)', details: ['\\draw[thick, ->] (0.7mm,-0.9mm) -- (3.1mm,-2.4mm);', '\\draw[thick] (3.1mm,-2.4mm) -- (3.1mm,-3.2mm);'] },
	nmos: { kind: 'strokes', path: '(-2.8mm,0mm) -- (-0.5mm,0mm) (-0.5mm,-1.6mm) -- (-0.5mm,1.6mm) (0.1mm,0.9mm) -- (0.1mm,1.8mm) (0.1mm,-0.45mm) -- (0.1mm,0.45mm) (0.1mm,-1.8mm) -- (0.1mm,-0.9mm) (0.1mm,1.35mm) -- (2.8mm,1.35mm) -- (2.8mm,3.2mm) (0.1mm,-1.35mm) -- (2.8mm,-1.35mm) -- (2.8mm,-3.2mm) (2.8mm,0mm) -- (2.8mm,-1.35mm)', details: ['\\draw[thick, ->] (2.8mm,0mm) -- (0.1mm,0mm);'] },
	opamp: { kind: 'borderbody', path: '(-2.4mm,3.2mm) -- (-2.4mm,-3.2mm) -- (3.2mm,0mm) -- cycle', details: ['\\draw[thick] (-5.5mm,1.6mm) -- (-2.4mm,1.6mm);', '\\draw[thick] (-5.5mm,-1.6mm) -- (-2.4mm,-1.6mm);', '\\draw[thick] (3.2mm,0mm) -- (5.5mm,0mm);', '\\draw[thick] (-2.05mm,1.6mm) -- (-1.25mm,1.6mm);', '\\draw[thick] (-1.65mm,1.2mm) -- (-1.65mm,2mm);', '\\draw[thick] (-2.05mm,-1.6mm) -- (-1.25mm,-1.6mm);'] },
	andgate: { kind: 'borderbody', path: '(-2.6mm,2.4mm) -- (0mm,2.4mm) arc (90:-90:2.4mm) -- (-2.6mm,-2.4mm) -- cycle', details: ['\\draw[thick] (-5.5mm,1.2mm) -- (-2.6mm,1.2mm);', '\\draw[thick] (-5.5mm,-1.2mm) -- (-2.6mm,-1.2mm);', '\\draw[thick] (2.4mm,0mm) -- (5.5mm,0mm);'] },
	orgate: { kind: 'borderbody', path: '(-3mm,2.4mm) .. controls (-2mm,0.8mm) and (-2mm,-0.8mm) .. (-3mm,-2.4mm) .. controls (0mm,-2.4mm) and (1.6mm,-1.2mm) .. (2.6mm,0mm) .. controls (1.6mm,1.2mm) and (0mm,2.4mm) .. (-3mm,2.4mm)', details: ['\\draw[thick] (-5.5mm,1.2mm) -- (-2.45mm,1.2mm);', '\\draw[thick] (-5.5mm,-1.2mm) -- (-2.45mm,-1.2mm);', '\\draw[thick] (2.6mm,0mm) -- (5.5mm,0mm);'] },
	notgate: { kind: 'borderbody', path: '(-2.4mm,2.2mm) -- (-2.4mm,-2.2mm) -- (1.4mm,0mm) -- cycle (2mm,0mm) circle (0.6mm)', details: ['\\draw[thick] (-5.5mm,0mm) -- (-2.4mm,0mm);', '\\draw[thick] (2.6mm,0mm) -- (5.5mm,0mm);'] },
	nandgate: { kind: 'borderbody', path: '(-2.6mm,2.4mm) -- (0mm,2.4mm) arc (90:-90:2.4mm) -- (-2.6mm,-2.4mm) -- cycle (3mm,0mm) circle (0.6mm)', details: ['\\draw[thick] (-5.5mm,1.2mm) -- (-2.6mm,1.2mm);', '\\draw[thick] (-5.5mm,-1.2mm) -- (-2.6mm,-1.2mm);', '\\draw[thick] (3.6mm,0mm) -- (5.5mm,0mm);'] },
	xorgate: { kind: 'borderbody', path: '(-2.6mm,2.4mm) .. controls (-1.7mm,0.8mm) and (-1.7mm,-0.8mm) .. (-2.6mm,-2.4mm) .. controls (0.4mm,-2.4mm) and (2mm,-1.2mm) .. (3mm,0mm) .. controls (2mm,1.2mm) and (0.4mm,2.4mm) .. (-2.6mm,2.4mm) (-3.4mm,2.4mm) .. controls (-2.5mm,0.8mm) and (-2.5mm,-0.8mm) .. (-3.4mm,-2.4mm)', details: ['\\draw[thick] (-5.5mm,1.2mm) -- (-2.9mm,1.2mm);', '\\draw[thick] (-5.5mm,-1.2mm) -- (-2.9mm,-1.2mm);', '\\draw[thick] (3mm,0mm) -- (5.5mm,0mm);'] },
	chip: { kind: 'borderbody', path: '(-3mm,-2.6mm) rectangle (3mm,2.6mm)', details: ['\\draw[thick] (-5.5mm,-1.8mm) -- (-3mm,-1.8mm);', '\\draw[thick] (-5.5mm,-0.6mm) -- (-3mm,-0.6mm);', '\\draw[thick] (-5.5mm,0.6mm) -- (-3mm,0.6mm);', '\\draw[thick] (-5.5mm,1.8mm) -- (-3mm,1.8mm);', '\\draw[thick] (3mm,-1.8mm) -- (5.5mm,-1.8mm);', '\\draw[thick] (3mm,-0.6mm) -- (5.5mm,-0.6mm);', '\\draw[thick] (3mm,0.6mm) -- (5.5mm,0.6mm);', '\\draw[thick] (3mm,1.8mm) -- (5.5mm,1.8mm);', '\\fill (-2.1mm,1.7mm) circle (0.35mm);'] },
	motor: { kind: 'borderbody', path: '(0mm,0mm) circle (2.6mm)', details: ['\\draw[thick] (-1mm,-0.9mm) -- (-1mm,0.9mm) -- (0mm,0mm) -- (1mm,0.9mm) -- (1mm,-0.9mm);', '\\draw[thick] (-5.5mm,0mm) -- (-2.6mm,0mm);', '\\draw[thick] (2.6mm,0mm) -- (5.5mm,0mm);'] },
	// Legacy glyphs (v0.9.9 Physics / EM) — see LEGACY_PIC_DEFS.
	axes: { kind: 'strokes', details: ['\\draw[thick, ->] (-2.2mm,-2.2mm) -- (2mm,-2.2mm);', '\\draw[thick, ->] (-2.2mm,-2.2mm) -- (-2.2mm,2mm);', '\\node[font=\\scriptsize] at (2.5mm,-2.6mm) {$x$};', '\\node[font=\\scriptsize] at (-2.6mm,2.5mm) {$y$};'] },
	mass: { kind: 'borderbody', path: '(-2.2mm,-1.5mm) rectangle (2.2mm,2.3mm)', details: ['\\draw[thick] (-4.5mm,-1.5mm) -- (4.5mm,-1.5mm);', '\\draw[thin] (-4.2mm,-2.3mm) -- (-3.4mm,-1.5mm);', '\\draw[thin] (-3mm,-2.3mm) -- (-2.2mm,-1.5mm);', '\\draw[thin] (-1.8mm,-2.3mm) -- (-1mm,-1.5mm);', '\\draw[thin] (-0.6mm,-2.3mm) -- (0.2mm,-1.5mm);', '\\draw[thin] (0.6mm,-2.3mm) -- (1.4mm,-1.5mm);', '\\draw[thin] (1.8mm,-2.3mm) -- (2.6mm,-1.5mm);', '\\draw[thin] (3mm,-2.3mm) -- (3.8mm,-1.5mm);'] },
	pulley: { kind: 'borderbody', path: '(0mm,0.2mm) circle (1.4mm) (-2.2mm,-1.4mm) rectangle (-0.6mm,-2.8mm)', details: ['\\draw[thick] (-2.2mm,2.8mm) -- (2.2mm,2.8mm);', '\\draw[thick] (0mm,2.8mm) -- (0mm,1.6mm);', '\\fill (0mm,0.2mm) circle (0.3mm);', '\\draw[thick] (-1.4mm,0.2mm) -- (-1.4mm,-1.4mm);', '\\draw[thick] (1.4mm,0.2mm) -- (1.4mm,-1.2mm);'] },
	spring: { kind: 'strokes', path: '(-5.5mm,0mm) -- (-3.8mm,0mm) -- (-3.1mm,1.3mm) -- (-1.7mm,-1.3mm) -- (-0.3mm,1.3mm) -- (1.1mm,-1.3mm) -- (2.5mm,1.3mm) -- (3.8mm,0mm) -- (5.5mm,0mm)' },
	pendulum: { kind: 'fillbody', faces: ['(1.3mm,-1.8mm) circle (0.75mm)'], details: ['\\draw[thick] (-2mm,2.6mm) -- (0.4mm,2.6mm);', '\\draw[thick] (-0.8mm,2.6mm) -- (1.3mm,-1.8mm);', '\\draw[dashed] (-0.8mm,2.6mm) -- (-0.8mm,-1.8mm);'] },
	incline: { kind: 'borderbody', path: '(-3.5mm,-1.8mm) -- (3.5mm,-1.8mm) -- (3.5mm,1.8mm) -- cycle', details: ['\\draw[thick] (2.1mm,-1.8mm) arc (180:152.8:1.4mm);'] },
	projectile: { kind: 'strokes', path: '(-4.5mm,-1.4mm) -- (4.5mm,-1.4mm) (-3.6mm,-1.4mm) .. controls (-1.6mm,2.4mm) and (1.6mm,2.4mm) .. (3.6mm,-1.4mm)', details: ['\\fill (-1.91mm,0.74mm) circle (0.3mm);', '\\fill (0mm,1.45mm) circle (0.3mm);', '\\fill (1.91mm,0.74mm) circle (0.3mm);'] },
	wave: { kind: 'strokes', path: '(-5mm,0mm) -- (5mm,0mm) (-5mm,0mm) sin (-3.75mm,1.6mm) cos (-2.5mm,0mm) sin (-1.25mm,-1.6mm) cos (0mm,0mm) sin (1.25mm,1.6mm) cos (2.5mm,0mm) sin (3.75mm,-1.6mm) cos (5mm,0mm)' },
	lensconvex: { kind: 'borderbody', path: '(0mm,2.8mm) arc (90:270:1.2mm and 2.8mm) arc (270:90:1.2mm and 2.8mm)', details: ['\\draw[dashed] (-5mm,0mm) -- (5mm,0mm);', '\\fill (-2.8mm,0mm) circle (0.28mm);', '\\fill (2.8mm,0mm) circle (0.28mm);'] },
	lensconcave: { kind: 'borderbody', path: '(-1mm,2.8mm) -- (1mm,2.8mm) .. controls (0.3mm,0.9mm) and (0.3mm,-0.9mm) .. (1mm,-2.8mm) -- (-1mm,-2.8mm) .. controls (-0.3mm,-0.9mm) and (-0.3mm,0.9mm) .. (-1mm,2.8mm)', details: ['\\draw[dashed] (-5mm,0mm) -- (5mm,0mm);', '\\fill (-2.8mm,0mm) circle (0.28mm);', '\\fill (2.8mm,0mm) circle (0.28mm);'] },
	prism: { kind: 'borderbody', path: '(-2.2mm,-2mm) -- (2.2mm,-2mm) -- (0mm,2mm) -- cycle', details: ['\\draw[thick, ->] (-4.8mm,-0.5mm) -- (-1.05mm,0.1mm);', '\\draw[thick] (-1.05mm,0.1mm) -- (1.7mm,-1.1mm);', '\\draw[thick, ->] (1.7mm,-1.1mm) -- (4.8mm,-1.1mm);'] },
	mirror: { kind: 'strokes', path: '(-0.95mm,2.6mm) arc (60:-60:3mm)', details: ['\\draw[thin] (0.2mm,0.35mm) -- (1mm,-0.45mm);', '\\draw[thin] (-1mm,1.85mm) -- (-0.2mm,1.05mm);', '\\draw[thin] (-1mm,-1.15mm) -- (-0.2mm,-1.95mm);'] },
	atom: { kind: 'strokes', path: '(0mm,0mm) ellipse (3mm and 1.1mm) [rotate=60] (0mm,0mm) ellipse (3mm and 1.1mm) [rotate=-60] [rotate=120] (0mm,0mm) ellipse (3mm and 1.1mm)', details: ['\\fill (0mm,0mm) circle (0.6mm);', '\\fill (3mm,0mm) circle (0.3mm);'] },
	orbit: { kind: 'borderbody', path: '(0mm,0mm) ellipse (4mm and 2.2mm)', details: ['\\fill (0mm,0mm) circle (0.9mm);', '\\fill (4mm,0mm) circle (0.45mm);'] },
	dipole: { kind: 'strokes', path: '(-4.6mm,1.5mm) -- (-0.5mm,1.5mm) (0.5mm,1.5mm) -- (4.6mm,1.5mm) (-0.5mm,1.5mm) -- (-0.5mm,-0.57mm) (0.5mm,1.5mm) -- (0.5mm,-0.57mm)', details: ['\\draw[thick, fill=white] (0mm,-0.9mm) circle (0.6mm);'] },
	monopole: { kind: 'strokes', path: '(0mm,2.2mm) -- (0mm,-1.4mm) (-3mm,-1.4mm) -- (3mm,-1.4mm)', details: ['\\draw[thin] (-2.6mm,-2.2mm) -- (-1.8mm,-1.4mm);', '\\draw[thin] (-1.4mm,-2.2mm) -- (-0.6mm,-1.4mm);', '\\draw[thin] (-0.2mm,-2.2mm) -- (0.6mm,-1.4mm);', '\\draw[thin] (1mm,-2.2mm) -- (1.8mm,-1.4mm);', '\\draw[thin] (2.2mm,-2.2mm) -- (3mm,-1.4mm);'] },
	loop: { kind: 'strokes', path: '(0mm,0.4mm) circle (2.6mm) (-0.5mm,-2.15mm) -- (-0.5mm,-3mm) (0.5mm,-2.15mm) -- (0.5mm,-3mm)' },
	patch: { kind: 'borderbody', path: '(-4mm,-0.5mm) rectangle (4mm,1.5mm)', details: ['\\draw[very thick] (-4mm,-0.5mm) -- (4mm,-0.5mm);', '\\draw[thick] (-2.6mm,1.5mm) -- (2.6mm,1.5mm);', '\\draw[thick] (0mm,-0.5mm) -- (0mm,1.5mm);', '\\draw[thick] (0mm,-0.5mm) -- (0mm,-1.5mm);', '\\fill (0mm,-1.5mm) circle (0.35mm);'] },
	horn: { kind: 'borderbody', path: '(-4.6mm,-0.9mm) rectangle (-2mm,0.9mm) (-2mm,0.9mm) -- (4.2mm,2.6mm) -- (4.2mm,-2.6mm) -- (-2mm,-0.9mm) -- cycle' },
	dish: { kind: 'strokes', path: '(1.4mm,2.8mm) .. controls (-2.1mm,1.3mm) and (-2.1mm,-1.3mm) .. (1.4mm,-2.8mm)', details: ['\\draw[thick] (1.4mm,2.8mm) -- (-0.7mm,0mm);', '\\draw[thick] (1.4mm,-2.8mm) -- (-0.7mm,0mm);', '\\fill (-0.7mm,0mm) circle (0.45mm);'] },
	yagi: { kind: 'strokes', path: '(-4mm,0mm) -- (4mm,0mm) (-4mm,-2.2mm) -- (-4mm,2.2mm) (-1.6mm,-1.8mm) -- (-1.6mm,-0.25mm) (-1.6mm,0.25mm) -- (-1.6mm,1.8mm) (0.6mm,-1.5mm) -- (0.6mm,1.5mm) (2.4mm,-1.3mm) -- (2.4mm,1.3mm) (4mm,-1.1mm) -- (4mm,1.1mm)' },
	array: { kind: 'borderbody', path: '(-4.4mm,-1.6mm) rectangle (4.4mm,1.6mm)', details: ['\\fill (-4mm,-0.7mm) rectangle (-2.6mm,0.7mm);', '\\fill (-1.8mm,-0.7mm) rectangle (-0.4mm,0.7mm);', '\\fill (0.4mm,-0.7mm) rectangle (1.8mm,0.7mm);', '\\fill (2.6mm,-0.7mm) rectangle (4mm,0.7mm);'] },
	lensant: { kind: 'borderbody', path: '(-4.9mm,0.7mm) -- (-4.9mm,-0.7mm) -- (-3.6mm,0mm) -- cycle (0mm,2.6mm) arc (90:270:1mm and 2.6mm) arc (270:90:1mm and 2.6mm)', details: ['\\draw[thick] (-3.6mm,0mm) -- (-0.84mm,1.4mm);', '\\draw[thick] (-3.6mm,0mm) -- (-0.84mm,-1.4mm);', '\\draw[thick, ->] (0.84mm,1.4mm) -- (4.6mm,1.4mm);', '\\draw[thick, ->] (0.84mm,-1.4mm) -- (4.6mm,-1.4mm);'] },
	waveguide: { kind: 'borderbody', path: '(-3.6mm,-2.3mm) rectangle (1.2mm,1.3mm) (-3.6mm,1.3mm) -- (-1.4mm,2.3mm) -- (3.4mm,2.3mm) -- (1.2mm,1.3mm) -- cycle (1.2mm,-2.3mm) -- (3.4mm,-1.3mm) -- (3.4mm,2.3mm) -- (1.2mm,1.3mm) -- cycle' },
	coax: { kind: 'borderbody', path: '(0mm,0mm) circle (2.8mm) (0mm,0mm) circle (1.6mm)', details: ['\\fill (0mm,0mm) circle (0.5mm);'] },
	emwave: { kind: 'strokes', path: '(-4mm,0mm) sin (-2.67mm,1.8mm) cos (-1.33mm,0mm) sin (0mm,-1.8mm) cos (1.33mm,0mm) sin (2.67mm,1.8mm) cos (4mm,0mm) [cm={1,0,0.7,-0.5,(0,0)}] (-4mm,0mm) sin (-2.67mm,1.5mm) cos (-1.33mm,0mm) sin (0mm,-1.5mm) cos (1.33mm,0mm) sin (2.67mm,1.5mm) cos (4mm,0mm)', details: ['\\draw[thick, ->] (-5mm,0mm) -- (5mm,0mm);'] },
	pattern: { kind: 'borderbody', path: '(-1.8mm,0mm) .. controls (-0.4mm,0.78mm) and (1.6mm,0.62mm) .. (2.6mm,0mm) .. controls (1.6mm,-0.62mm) and (-0.4mm,-0.78mm) .. (-1.8mm,0mm) .. controls (-1.8mm,0.62mm) and (-1.38mm,1.15mm) .. (-1.01mm,1.27mm) .. controls (-0.98mm,0.92mm) and (-1.24mm,0.28mm) .. (-1.8mm,0mm) .. controls (-1.24mm,-0.28mm) and (-0.98mm,-0.92mm) .. (-1.01mm,-1.27mm) .. controls (-1.38mm,-1.15mm) and (-1.8mm,-0.62mm) .. (-1.8mm,0mm) .. controls (-1.9mm,0.32mm) and (-2.35mm,0.22mm) .. (-2.6mm,0mm) .. controls (-2.35mm,-0.22mm) and (-1.9mm,-0.32mm) .. (-1.8mm,0mm)' },
};

function hasStyleOverrides(node: CanvasNode): boolean {
	// v0.9.0 (cycle-7 hunt): the 'none' fill sentinel is NOT an override for
	// pic-exported icons — their art carries fixed Cisco colours, so treating it
	// as one would emit a pointless def-def variant and silently drop the
	// sentinel on the round-trip.
	const fill = node.fillColor && node.fillColor !== 'none' ? node.fillColor : undefined;
	return !!(fill || node.strokeColor || node.lineWidth !== undefined);
}

/** \draw tip option for drawn arrow nodes: the historical `-latex`, or the
 *  explicit v0.8.4 tip pair; '' when the user set both styles to none. */
function nodeTipPrefix(node: CanvasNode): string {
	if (node.startArrow === undefined && node.endArrow === undefined) return '-latex';
	const t = effNodeTips(node);
	return edgeTipOption(t.start, node.startArrowW, t.end, node.endArrowW) || '';
}

/** Deterministic variant pic name from a node's override trio. */
export function picVariantName(type: string, fill?: string, stroke?: string, lw?: number): string {
	const f = HEX_RE.test(fill || '') ? customColorName(fill!) : 'def';
	const st = HEX_RE.test(stroke || '') ? customColorName(stroke!) : 'def';
	const w = lw !== undefined ? 'l' + String(round2(lw)).replace('.', '_') : 'w0';
	return `${type}v_${f}_${st}_${w}`;
}

/** One variant pic definition, indented for the STYLE_HEADER [ ... ] list. */
function variantPicDef(name: string, node: CanvasNode): string {
	const spec = PIC_SPEC[node.type];
	if (!spec) return '';
	const fC = HEX_RE.test(node.fillColor || '') ? customColorName(node.fillColor!) : null;
	const sC = HEX_RE.test(node.strokeColor || '') ? customColorName(node.strokeColor!) : null;
	const lwOpt = node.lineWidth !== undefined ? `line width=${round2(node.lineWidth)}pt` : null;
	const body: string[] = [];
	if (spec.kind === 'fillbody') {
		(spec.faces || []).forEach((f) => body.push(`\\fill${fC ? '[' + fC + ']' : ''} ${f};`));
		if (sC || lwOpt) {
			(spec.faces || []).forEach((f) => body.push(`\\draw[${[sC, lwOpt].filter(Boolean).join(', ')}] ${f};`));
		}
		(spec.details || []).forEach((d) => body.push(d));
	} else if (spec.kind === 'borderbody') {
		const opts: string[] = [];
		if (sC) opts.push(sC);
		if (lwOpt) opts.push(lwOpt); else opts.push('thick');
		opts.push(`fill=${fC || 'white'}`);
		body.push(`\\draw[${opts.join(', ')}] ${spec.path};`);
		(spec.details || []).forEach((d) => body.push(d));
	} else if (spec.kind === 'strokes') {
		// Circuit/physics symbols: pure strokes — recolour + re-width only, the
		// fill control never applies (there is no filled body to paint).
		const opts = [sC, lwOpt || 'thick', spec.tip].filter(Boolean);
		if (spec.path) body.push(`\\draw[${opts.join(', ')}] ${spec.path};`);
		(spec.details || []).forEach((d) => body.push(d));
	} else {
		// nodeshape (cloud): \node[cloud, draw, ...] — colours as node options.
		const o = ['cloud'];
		o.push(sC ? `draw=${sC}` : 'draw');
		if (lwOpt) o.push(lwOpt);
		if (fC) o.push(`fill=${fC}`);
		o.push('minimum width=20mm', 'minimum height=12mm', 'cloud puffs=10');
		body.push(`\\node[${o.join(', ')}] {};`);
		// nodeshape details (the cloud's up/down arrows) survive recolouring
		(spec.details || []).forEach((d) => body.push(d));
	}
	return `  ${name}/.pic={\n    ${body.join('\n    ')}\n  },`;
}

/**
 * Style-override kind of an icon pic (PIC_SPEC). The canvas view reads this to
 * keep its inline fill/stroke painting in step with what the export emits —
 * 'strokes' symbols have no fill at all.
 */
export function iconStyleKind(type: CanvasNodeType): PicSpec['kind'] | undefined {
	return PIC_SPEC[type]?.kind;
}

/** All variant pic defs the model needs (deduped, deterministic order). */
export function collectPicVariants(model: CanvasModel): string[] {
	const seen: Record<string, true> = {};
	const defs: string[] = [];
	for (const n of model.nodes) {
		if (!ICON_PICS[n.type] || !hasStyleOverrides(n)) continue;
		const name = picVariantName(n.type, n.fillColor, n.strokeColor, n.lineWidth);
		if (seen[name]) continue;
		seen[name] = true;
		defs.push(variantPicDef(name, n));
	}
	return defs.filter(Boolean);
}

/** STYLE_HEADER with variant pic defs spliced in before the shape styles. */
export function buildStyleHeader(variants: string[]): string {
	if (!variants.length) return STYLE_HEADER;
	const i = STYLE_HEADER.indexOf('  brect/.style=');
	return STYLE_HEADER.slice(0, i) + variants.join('\n') + '\n' + STYLE_HEADER.slice(i);
}

/**
 * Pic definitions for legacy glyphs (v0.9.9 Physics / EM) that a model
 * actually references — either as a node type or inside a raw snippet
 * override. Deduped, deterministic order (table order).
 */
function legacyPicDefs(model: CanvasModel): string[] {
	const used: Record<string, true> = {};
	for (const n of model.nodes) {
		if (LEGACY_PIC_DEFS[n.type]) used[n.type] = true;
		const m = n.snippet ? /\\pic at \(0,0\) \{(\w+)\};/.exec(n.snippet) : null;
		if (m && LEGACY_PIC_DEFS[m[1]]) used[m[1]] = true;
	}
	return Object.keys(LEGACY_PIC_DEFS).filter((k) => used[k])
		.map((k) => `  ${k}/.pic={\n${LEGACY_PIC_DEFS[k]}\n  },`);
}

/** Scale/rotation defaults for a node (fields optional for older v1 models). */
function nodeTransform(node: CanvasNode): { sx: number; sy: number; rot: number } {
	return { sx: node.scaleX ?? 1, sy: node.scaleY ?? 1, rot: node.rotation ?? 0 };
}

/** v0.9.6: resolved shape dimensions in cm (defaults = the type's base size).
 *  Circle keeps its roundness: one dimension mirrors the other. */
export function shapeDimsCm(node: CanvasNode): { w: number; h: number } {
	const def = canvasType(node.type);
	const bw = def ? (def.rx * 2) / 45 : 1.2; // CANVAS px per cm = 45 → 2·rx/45
	const bh = def ? (def.ry * 2) / 45 : 0.8;
	if (node.type === 'circle') {
		const w = node.widthCm !== undefined ? node.widthCm : (node.heightCm !== undefined ? node.heightCm : bw);
		const h = node.heightCm !== undefined ? node.heightCm : w;
		return { w, h };
	}
	return {
		w: node.widthCm !== undefined ? node.widthCm : bw,
		h: node.heightCm !== undefined ? node.heightCm : bh,
	};
}

/**
 * v0.9.7: half-extents of one element in cm — the export-side mirror of the
 * canvas nodeExtents, used by the content bounding box (background fill and
 * the 'content' render region). The old rule was node CENTRES ± 1.2·scale:
 * once dimensions replaced scale on shapes the margin no longer grew with an
 * enlarged shape, so a no-fill rectangle poked out of the white background —
 * on a dark note that showed up as a WHITE SQUARE in the middle of the shape
 * (user report 2026-12-18). Rotation is folded into the AABB so a turned
 * shape stays covered too.
 */
export function nodeHalfExtentsCm(node: CanvasNode): { hx: number; hy: number } {
	const { sx, sy, rot } = nodeTransform(node);
	let hx: number, hy: number;
	if (Array.isArray(node.pts) && node.pts.length) {
		// drawn strokes: the geometry itself (cm, relative to the origin)
		hx = 0; hy = 0;
		for (const p of node.pts) { hx = Math.max(hx, Math.abs(p[0])); hy = Math.max(hy, Math.abs(p[1])); }
		hx *= sx; hy *= sy;
	} else if (node.type === 'rect' || node.type === 'circle' || node.type === 'diamond') {
		const d = shapeDimsCm(node);
		hx = (d.w / 2) * sx; hy = (d.h / 2) * sy;
	} else if (node.type === 'image') {
		const c = imageCarrierMm(node);
		hx = (c.w / 20) * sx; hy = (c.h / 20) * sy; // mm → cm half-extents
	} else if (node.type === 'text') {
		// text boxes: minW/minH (mm) when set, otherwise a label-size estimate
		const pt = fontPtOf(node) ?? 8.25;
		const cmPerPt = 2.54 / 72;
		const lines = String(node.label || '').split('\n');
		let w = node.minW !== undefined ? node.minW / 10 : 0;
		let h = node.minH !== undefined ? node.minH / 10 : 0;
		if (!w) w = Math.max(0.4, ...lines.map((l) => l.length * pt * 0.55 * cmPerPt));
		if (!h) h = Math.max(0.3, lines.length * pt * 1.4 * cmPerPt);
		hx = (w / 2) * sx; hy = (h / 2) * sy;
	} else {
		// icons + generic types: registry half extents (canvas px / 45 = cm)
		const def = canvasType(node.type);
		hx = ((def ? def.rx : 22.5) / 45) * sx;
		hy = ((def ? def.ry : 22.5) / 45) * sy;
	}
	if (rot) {
		const a = (rot * Math.PI) / 180;
		const ca = Math.abs(Math.cos(a)), sa = Math.abs(Math.sin(a));
		const rx2 = hx * ca + hy * sa;
		const ry2 = hx * sa + hy * ca;
		hx = rx2; hy = ry2;
	}
	return { hx, hy };
}

/**
 * The scope options wrapping one element: shift (always) plus
 * scale/xscale+yscale and rotate (only when non-identity). `transform shape`
 * is deliberately NOT set on the scope — it would stretch/rotate label text
 * along with the element. v0.9.1 removed the last per-family exception: a
 * label's size is now owned by its font size alone (a point number), never by
 * the node's scale, so NO family transforms its text anymore. Nodes that need
 * the transform for geometry (the invisible icon carrier so edges clip to the
 * scaled glyph, the image placeholder box) carry it as a per-node option.
 */
function scopeOptions(node: CanvasNode): string {
	const { sx, sy, rot } = nodeTransform(node);
	const opts = [`shift={(${round2(node.x)},${round2(node.y)})}`];
	// v0.9.6: a shape with explicit cm dimensions must NOT also carry scale=
	// (the dimensions already size the body; scale would multiply the stroke).
	const hasDims = (node.type === 'rect' || node.type === 'circle' || node.type === 'diamond') &&
		(node.widthCm !== undefined || node.heightCm !== undefined);
	if (!hasDims && (sx !== 1 || sy !== 1)) {
		if (sx === sy) opts.push(`scale={${round2(sx)}}`);
		else opts.push(`xscale={${round2(sx)}}`, `yscale={${round2(sy)}}`);
	}
	if (rot !== 0) {
		opts.push(`rotate={${round2(rot)}}`);
	}
	return opts.join(', ');
}

/**
 * v0.9.1: legacy LaTeX size NAME → points. The old four/seven-tier table was a
 * canvas-pixel map; these are the same tiers converted to pt (px × 0.75) so an
 * untouched document keeps its exact rendered size on both surfaces while every
 * new write stores a plain number.
 */
export const FONT_PT_LEGACY: Record<string, number> = {
	small: 7.5, normalsize: 8.25, large: 9.75, Large: 11.25, LARGE: 12.75, huge: 13.5, Huge: 15.75,
};

/** The point size of a node's label, legacy names mapped; null = element base. */
export function fontPtOf(node: { fontSize?: number | string }): number | null {
	if (typeof node.fontSize === 'number' && isFinite(node.fontSize)) return node.fontSize;
	if (typeof node.fontSize === 'string' && FONT_PT_LEGACY[node.fontSize]) return FONT_PT_LEGACY[node.fontSize];
	return null;
}

/**
 * v0.9.5 parity: base font sizes are POINTS matching the canvas pixels (px × 0.75):
 * label text 11px → 8.25pt, edge labels 9px → 6.75pt, equations 14px → 10.5pt.
 * The leading is 1.4 × size — the canvas line height (textBoxMetrics lineH).
 */
const BASE_PT: Record<string, number> = { small: 8.25, scriptsize: 6.75, math: 10.5 };

/**
 * The size switch inside a `font=…` option: a numeric point size becomes the
 * explicit \fontsize sequence (canvas and PDF then agree to the decimal), a
 * legacy name is mapped through FONT_PT_LEGACY first, and absence falls back to
 * the element's base size.
 */
function fontSizeSwitch(node: CanvasNode, base: string): string {
	const pt = fontPtOf(node) ?? BASE_PT[base] ?? BASE_PT.small;
	return `\\fontsize{${round2(pt)}}{${round2(pt * 1.4)}}\\selectfont`;
}

/** One entry of the global paint order: which item, from which array. */
export interface DrawToken { kind: 'node' | 'edge'; index: number; }

/**
 * v0.9.1: THE draw order, shared by the canvas renderer and the TikZ export so
 * the two surfaces can never disagree about what covers what (the user's
 * "rendered image is much more different than the canvas" report was exactly
 * this gap: links painted over shapes in the compile, under them on canvas).
 *
 * Once any item carries an explicit `z` (written by the canvas z-order moves),
 * nodes and links interleave by it — send-to-back really puts a shape behind
 * its links. Items without `z` paint last (newest on top). With no `z` anywhere
 * the historical order is kept: shapes first, links painted over them — the
 * sequence the TikZ export has always emitted, so an untouched document
 * compiles byte-identically and a container-like shape never swallows its
 * links on either surface.
 */
export function drawOrderTokens(nodes: CanvasNode[], edges: CanvasEdge[]): DrawToken[] {
	const hasZ = nodes.some((n) => typeof n.z === 'number') || edges.some((e) => typeof e.z === 'number');
	if (!hasZ) {
		const toks: DrawToken[] = [];
		nodes.forEach((_, i) => toks.push({ kind: 'node', index: i }));
		edges.forEach((_, i) => toks.push({ kind: 'edge', index: i }));
		return toks;
	}
	const TOP = Number.MAX_SAFE_INTEGER;
	const scored: Array<DrawToken & { z: number; tie: number }> = [];
	nodes.forEach((n, i) => scored.push({ kind: 'node', index: i, z: typeof n.z === 'number' ? n.z : TOP, tie: i }));
	edges.forEach((e, i) => scored.push({ kind: 'edge', index: i, z: typeof e.z === 'number' ? e.z : TOP, tie: nodes.length + i }));
	scored.sort((a, b) => (a.z - b.z) || (a.tie - b.tie));
	return scored.map((t) => ({ kind: t.kind, index: t.index }));
}

/**
 * Generates complete TikZ block content (styles + background + nodes + edges
 * + embedded model comment) from a canvas model. Every node is wrapped in a
 * scope carrying its position/scale/rotation, so the visual model maps 1:1
 * onto the exported code.
 */
/**
 * Network elements: icon pic + carrier node + label placement (mm).
 * `w`/`h` size the invisible carrier node that edges clip to; `labelYmm` is
 * the label offset below the icon, Cisco-style.
 */
const ICON_PICS: Partial<Record<CanvasNodeType, { pic: string; w: number; h: number; labelYmm: number }>> = {
	router:   { pic: 'router',    w: 11, h: 7,  labelYmm: -6 },
	switch:   { pic: 'switch',    w: 11, h: 6,  labelYmm: -6 },
	firewall: { pic: 'firewall',  w: 8,  h: 11, labelYmm: -8 },
	server:   { pic: 'server',    w: 9,  h: 12, labelYmm: -9 },
	host:     { pic: 'host',      w: 13, h: 10, labelYmm: -8 },
	cloud:    { pic: 'cloudicon', w: 21, h: 13, labelYmm: -9.5 },
	box:      { pic: 'boxicon',   w: 11, h: 7,  labelYmm: -6 },
	database: { pic: 'database',  w: 8,  h: 10, labelYmm: -7 },
	laptop:   { pic: 'laptop',    w: 11, h: 7,  labelYmm: -5 },
	mobile:   { pic: 'mobile',    w: 5,  h: 9,  labelYmm: -7 },
	printer:  { pic: 'printer',   w: 10, h: 8,  labelYmm: -6 },
	ap:       { pic: 'wifiap',    w: 7,  h: 9,  labelYmm: -7 },
	internet: { pic: 'globe',     w: 10, h: 10, labelYmm: -7 },
	modem:   { pic: 'modem',     w: 8,  h: 8,  labelYmm: -5 },
	vpn:     { pic: 'padlock',   w: 7,  h: 9,  labelYmm: -6 },
	monitor: { pic: 'monitor',   w: 10, h: 8,  labelYmm: -6 },
	resistor: { pic: 'resistor', w: 12, h: 3, labelYmm: -4 },
	reszig: { pic: 'reszig', w: 12, h: 3.5, labelYmm: -4.2 },
	capacitor: { pic: 'capacitor', w: 12, h: 5, labelYmm: -5.2 },
	ecap: { pic: 'ecap', w: 12, h: 5, labelYmm: -5.2 },
	inductor: { pic: 'inductor', w: 12, h: 2, labelYmm: -3.5 },
	transformer: { pic: 'transformer', w: 4.5, h: 6, labelYmm: -5.4 },
	diode: { pic: 'diode', w: 12, h: 4, labelYmm: -4.5 },
	led: { pic: 'led', w: 12, h: 5.5, labelYmm: -5.1 },
	battery: { pic: 'battery', w: 12, h: 5, labelYmm: -5.2 },
	ground: { pic: 'ground', w: 4.5, h: 4.5, labelYmm: -4.6 },
	acsource: { pic: 'acsource', w: 12, h: 6, labelYmm: -5.6 },
	vsource: { pic: 'vsource', w: 12, h: 6, labelYmm: -5.6 },
	isource: { pic: 'isource', w: 12, h: 6, labelYmm: -5.6 },
	spst: { pic: 'spst', w: 12, h: 3.5, labelYmm: -4.1 },
	npn: { pic: 'npn', w: 7, h: 7.5, labelYmm: -6.2 },
	nmos: { pic: 'nmos', w: 6.5, h: 7.5, labelYmm: -6.2 },
	opamp: { pic: 'opamp', w: 12, h: 7.5, labelYmm: -6.2 },
	andgate: { pic: 'andgate', w: 12, h: 6, labelYmm: -5.4 },
	orgate: { pic: 'orgate', w: 12, h: 6, labelYmm: -5.4 },
	notgate: { pic: 'notgate', w: 12, h: 5, labelYmm: -5.2 },
	nandgate: { pic: 'nandgate', w: 12, h: 6, labelYmm: -5.4 },
	xorgate: { pic: 'xorgate', w: 12, h: 6, labelYmm: -5.4 },
	chip: { pic: 'chip', w: 12, h: 6, labelYmm: -5.6 },
	motor: { pic: 'motor', w: 12, h: 6, labelYmm: -5.6 },
	// Legacy glyphs (v0.9.9 Physics / EM) — no library cards, see CANVAS_TYPES.
	axes: { pic: 'axes', w: 6.5, h: 6.5, labelYmm: -5.8 },
	mass: { pic: 'mass', w: 10, h: 5.5, labelYmm: -5.35 },
	pulley: { pic: 'pulley', w: 5, h: 6.5, labelYmm: -5.8 },
	spring: { pic: 'spring', w: 12, h: 3.5, labelYmm: -4.3 },
	pendulum: { pic: 'pendulum', w: 5, h: 6, labelYmm: -5.6 },
	incline: { pic: 'incline', w: 8, h: 4.5, labelYmm: -4.8 },
	projectile: { pic: 'projectile', w: 10, h: 4, labelYmm: -4.5 },
	wave: { pic: 'wave', w: 11, h: 4.5, labelYmm: -4.6 },
	lensconvex: { pic: 'lensconvex', w: 11, h: 6.5, labelYmm: -5.8 },
	lensconcave: { pic: 'lensconcave', w: 11, h: 6.5, labelYmm: -5.8 },
	prism: { pic: 'prism', w: 10.5, h: 5, labelYmm: -5 },
	mirror: { pic: 'mirror', w: 3, h: 6, labelYmm: -5.6 },
	atom: { pic: 'atom', w: 7, h: 7, labelYmm: -6 },
	orbit: { pic: 'orbit', w: 9.5, h: 5, labelYmm: -5.2 },
	dipole: { pic: 'dipole', w: 10, h: 4, labelYmm: -4.5 },
	monopole: { pic: 'monopole', w: 7, h: 5, labelYmm: -5.2 },
	loop: { pic: 'loop', w: 6, h: 7, labelYmm: -6 },
	patch: { pic: 'patch', w: 9, h: 4, labelYmm: -4.5 },
	horn: { pic: 'horn', w: 10, h: 6, labelYmm: -5.6 },
	dish: { pic: 'dish', w: 3.5, h: 6.5, labelYmm: -5.8 },
	yagi: { pic: 'yagi', w: 9, h: 5, labelYmm: -5.2 },
	array: { pic: 'array', w: 10, h: 4, labelYmm: -4.6 },
	lensant: { pic: 'lensant', w: 10.5, h: 6, labelYmm: -5.6 },
	waveguide: { pic: 'waveguide', w: 8, h: 5.5, labelYmm: -5.3 },
	coax: { pic: 'coax', w: 6.5, h: 6.5, labelYmm: -5.8 },
	emwave: { pic: 'emwave', w: 11, h: 4.5, labelYmm: -4.8 },
	pattern: { pic: 'pattern', w: 6, h: 3.5, labelYmm: -4.3 },
};

/**
 * Logical connection points (terminals / pins) of an icon, in glyph-local mm
 * (the same coordinate system as the pic in STYLE_HEADER, y up). Wires and
 * stroke ends attach to the nearest port instead of clipping to the bounding
 * ellipse — an op-amp has in+, in− and out, a resistor one port per lead end.
 */
export interface IconPort {
	name: string;
	x: number;
	y: number;
}

export const ICON_PORTS: Partial<Record<CanvasNodeType, IconPort[]>> = {
	resistor:   [{ name: '1', x: -5.5, y: 0 }, { name: '2', x: 5.5, y: 0 }],
	reszig:     [{ name: '1', x: -5.5, y: 0 }, { name: '2', x: 5.5, y: 0 }],
	capacitor:  [{ name: '1', x: -5.5, y: 0 }, { name: '2', x: 5.5, y: 0 }],
	ecap:       [{ name: '+', x: -5.5, y: 0 }, { name: '-', x: 5.5, y: 0 }],
	inductor:   [{ name: '1', x: -5.5, y: -0.44 }, { name: '2', x: 5.5, y: -0.44 }],
	transformer: [
		{ name: 'P1', x: -1, y: 2.4 }, { name: 'P2', x: -1, y: -2.4 },
		{ name: 'S1', x: 1, y: 2.4 }, { name: 'S2', x: 1, y: -2.4 },
	],
	diode:      [{ name: 'A', x: -5.5, y: 0 }, { name: 'K', x: 5.5, y: 0 }],
	led:        [{ name: 'A', x: -5.5, y: -0.6 }, { name: 'K', x: 5.5, y: -0.6 }],
	battery:    [{ name: '+', x: -5.5, y: 0 }, { name: '-', x: 5.5, y: 0 }],
	ground:     [{ name: 'G', x: 0, y: 1.6 }],
	acsource:   [{ name: '1', x: -5.5, y: 0 }, { name: '2', x: 5.5, y: 0 }],
	vsource:    [{ name: '+', x: -5.5, y: 0 }, { name: '-', x: 5.5, y: 0 }],
	isource:    [{ name: '1', x: -5.5, y: 0 }, { name: '2', x: 5.5, y: 0 }],
	spst:       [{ name: '1', x: -5.5, y: -0.7 }, { name: '2', x: 5.5, y: -0.7 }],
	npn:        [{ name: 'B', x: -3.1, y: 0 }, { name: 'C', x: 3.1, y: 3.2 }, { name: 'E', x: 3.1, y: -3.2 }],
	nmos:       [{ name: 'G', x: -2.8, y: 0 }, { name: 'D', x: 2.8, y: 3.2 }, { name: 'S', x: 2.8, y: -3.2 }],
	opamp:      [{ name: 'IN+', x: -5.5, y: 1.6 }, { name: 'IN-', x: -5.5, y: -1.6 }, { name: 'OUT', x: 5.5, y: 0 }],
	andgate:    [{ name: 'A', x: -5.5, y: 1.2 }, { name: 'B', x: -5.5, y: -1.2 }, { name: 'Y', x: 5.5, y: 0 }],
	orgate:     [{ name: 'A', x: -5.5, y: 1.2 }, { name: 'B', x: -5.5, y: -1.2 }, { name: 'Y', x: 5.5, y: 0 }],
	notgate:    [{ name: 'A', x: -5.5, y: 0 }, { name: 'Y', x: 5.5, y: 0 }],
	nandgate:   [{ name: 'A', x: -5.5, y: 1.2 }, { name: 'B', x: -5.5, y: -1.2 }, { name: 'Y', x: 5.5, y: 0 }],
	xorgate:    [{ name: 'A', x: -5.5, y: 1.2 }, { name: 'B', x: -5.5, y: -1.2 }, { name: 'Y', x: 5.5, y: 0 }],
	chip: [
		{ name: '1', x: -5.5, y: 1.8 }, { name: '2', x: -5.5, y: 0.6 },
		{ name: '3', x: -5.5, y: -0.6 }, { name: '4', x: -5.5, y: -1.8 },
		{ name: '5', x: 5.5, y: -1.8 }, { name: '6', x: 5.5, y: -0.6 },
		{ name: '7', x: 5.5, y: 0.6 }, { name: '8', x: 5.5, y: 1.8 },
	],
	motor:      [{ name: '1', x: -5.5, y: 0 }, { name: '2', x: 5.5, y: 0 }],
};

/** World cm position of one port of a node (scale + rotation applied). */
export function portWorldCm(node: CanvasNode, port: IconPort): [number, number] {
	const sx = node.scaleX ?? 1, sy = node.scaleY ?? 1, rot = node.rotation ?? 0;
	let x = (port.x / 10) * sx, y = (port.y / 10) * sy; // mm → cm, then scale
	if (rot) {
		const a = (rot * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
		[x, y] = [x * c - y * s, x * s + y * c];
	}
	return [node.x + x, node.y + y];
}

/** Find a pin by name on a node type (null when the type has no such pin). */
export function findIconPort(type: CanvasNodeType, name: string): IconPort | null {
	const ports = ICON_PORTS[type];
	if (!ports || !name) return null;
	for (const p of ports) if (p.name === name) return p;
	return null;
}

/**
 * The port of `node` nearest to a world-cm point (tx, ty), or null for nodes
 * without ports. Shared by the export (aimed at the other node's centre) and
 * the canvas view (aimed at the other anchor / cursor) so both agree on which
 * pin a wire lands on.
 */
export function pickIconPort(node: CanvasNode, tx: number, ty: number): IconPort | null {
	const ports = ICON_PORTS[node.type];
	if (!ports || !ports.length) return null;
	let best: IconPort | null = null, bestD = Infinity;
	for (const p of ports) {
		const w = portWorldCm(node, p);
		const d = (w[0] - tx) * (w[0] - tx) + (w[1] - ty) * (w[1] - ty);
		if (d < bestD) { best = p; bestD = d; }
	}
	return best;
}

/**
 * The `font=...` option for a label: family (rm/sf/tt), user size or the
 * element's base size, and weight — a legal LaTeX font switch sequence, e.g.
 * `font=\sffamily\Large\bfseries`.
 */
function fontOption(node: CanvasNode, base: 'small' | 'scriptsize' | 'math' = 'small'): string {
	const parts: string[] = [];
	// v0.8.5: bold and italic are independent switches — 'bolditalic' emits
	// both (`\bfseries\itshape`), the way yEd's B/I toggles combine.
	const fw = node.fontWeight || '';
	if (fw === 'bold' || fw === 'bolditalic') parts.push('\\bfseries');
	if (fw === 'italic' || fw === 'bolditalic') parts.push('\\itshape');
	if (node.fontFamily) parts.push('\\' + node.fontFamily);
	parts.push(fontSizeSwitch(node, base));
	return 'font=' + parts.join('');
}

/**
 * Label body for emission: math passes through verbatim, everything else is
 * escaped — and a set `underline` flag wraps it in `\underline{…}`, the only
 * way TikZ expresses underline (there is no font switch for it). The import
 * side unwraps it back into the style flag (parseBodyLabel).
 */
function labelText(node: CanvasNode): string {
	// Math stays verbatim — never wrapped: `\underline{$$\frac{a}{b}$$}` would
	// nest braces the snippet parser's one-level BRACED capture cannot read back.
	if (isMathLabel(node.label)) return inlineMath(node.label);
	// Hard line breaks (`\n` in the model) become LaTeX `\\`: a literal newline
	// inside a TikZ node body is just a space, so multi-line text boxes would
	// silently collapse to one line in the compiled note.
	const body = escapeLatex(node.label).replace(/\n/g, '\\\\');
	return node.underline ? `\\underline{${body}}` : body;
}

/** `$$…$$` labels are LaTeX math: emitted verbatim, never escaped. */
export function isMathLabel(label: string): boolean {
	const t = label.trim();
	return /^\$\$[\s\S]+\$\$$/.test(t) && t.length > 4;
}

/**
 * Display math (`$$…$$`) inside a TikZ NODE body is display math inside an
 * LR box: under the standalone class (the wrapper CompilerService emits)
 * TeX interrupts the display and dies with "Missing $ inserted" — which
 * kills the WHOLE figure, so one equation node made every other element
 * vanish (user report 2026-12-18). Node text is horizontal mode anyway,
 * so the compile-correct form of a node label is inline `$…$`: same glyphs,
 * same size inside the node, and it compiles under standalone AND article.
 * The MODEL keeps `$$…$$` (the canvas/KaTeX contract); only the export
 * converts. Labels whose interior still contains `$$` (nested/odd input)
 * stay verbatim rather than risk mangling.
 */
function inlineMath(label: string): string {
	const t = label.trim();
	const inner = t.slice(2, t.length - 2).trim();
	if (!inner || /\$\$/.test(inner)) return t;
	return `$${inner}$`;
}

/**
 * Body options in canonical order: inner sep, min width, min height, align.
 * `wrapMinW` (text boxes): minW is the WRAPPING width — emitted as
 * `text width=` so the compiled note wraps inside the box like the canvas,
 * instead of merely stretching a minimum.
 */
/**
 * Fill / stroke / line-width overrides as TikZ node options. Shared by the
 * basic shapes (rect/circle/diamond), text boxes and plain boxes so every
 * styleable family emits identical options — and the canvas view paints the
 * same values inline, keeping canvas and compiled note in agreement.
 */
function styleOverrideOpts(node: CanvasNode): string[] {
	const parts: string[] = [];
	// v0.8.10: the 'none' sentinel exports as an explicit fill=none so a
	// no-fill shape round-trips instead of silently regaining its default body.
	if (node.fillColor === 'none') parts.push('fill=none');
	else if (HEX_RE.test(node.fillColor || '')) parts.push(`fill=${customColorName(node.fillColor!)}`);
	if (HEX_RE.test(node.strokeColor || '')) parts.push(`draw=${customColorName(node.strokeColor!)}`);
	if (node.lineWidth !== undefined) parts.push(`line width=${round2(node.lineWidth)}pt`);
	// Graphic Styles (v0.8.4): cap/join + transparency — verified against the
	// bundled tectonic on \node frames as well as \draw paths.
	if (node.lineCap) parts.push(`line cap=${node.lineCap}`);
	if (node.lineJoin) parts.push(`line join=${node.lineJoin}`);
	if (node.opacity !== undefined && node.opacity > 0) {
		const a = Math.round((1 - node.opacity / 100) * 100) / 100;
		parts.push(`draw opacity=${a}`, `fill opacity=${a}`);
	}
	// v0.8.5: the dash pattern now lives here so EVERY styleable family emits it
	// — shape frames (rect/circle/diamond/text) get `dashed` & friends styling
	// their border path, exactly like the strokes already did via
	// strokeOverrideOpts (which used to append the patterns itself; the option
	// order for strokes is unchanged). `rounded corners=` only acts on the
	// rect/text-box bodies — the field is gated here so a stray value never
	// leaks into other families' options.
	if (node.lineStyle === 'dashed') parts.push('dashed');
	else if (node.lineStyle === 'dotted') parts.push('dotted');
	else if (node.lineStyle === 'dashdot') parts.push('dash dot');
	if ((node.type === 'rect' || node.type === 'text') && node.cornerRadius !== undefined && node.cornerRadius > 0) {
		parts.push(`rounded corners=${round2(node.cornerRadius)}mm`);
	}
	return parts;
}

/** \draw option suffix for stroke families: colour + width + pattern (no fill
 *  — strokes). Graphic Styles v0.8.4 adds the dash patterns; fill-opacity is
 *  dropped because a stroke has no fill to make transparent. */
function strokeOverrideOpts(node: CanvasNode): string {
	// v0.8.5: the dash patterns moved INTO styleOverrideOpts (so shape frames
	// emit them too) — the fill filter stays, and the emitted option order for
	// strokes is byte-identical to before.
	const parts = styleOverrideOpts(node).filter((o) => !o.startsWith('fill=') && !o.startsWith('fill opacity='));
	return parts.length ? ', ' + parts.join(', ') : '';
}

function bodyStyleOptions(node: CanvasNode, wrapMinW = false): string[] {
	const parts: string[] = [];
	if (node.innerSep !== undefined) parts.push(`inner sep=${round2(node.innerSep)}mm`);
	if (node.minW !== undefined) parts.push(`${wrapMinW ? 'text width' : 'minimum width'}=${round2(node.minW)}mm`);
	if (node.minH !== undefined) parts.push(`minimum height=${round2(node.minH)}mm`);
	if (node.align && node.align !== 'center') parts.push(`align=${node.align}`);
	return parts;
}

/** v0.8.5: hard-break labels (`\n` → `\\`) only break lines inside an aligned
 *  node — TikZ concatenates them in plain inline text ("Core\\router" rendered
 *  as ONE word, verified against tectonic). A multi-line label therefore
 *  carries `align=center` unless alignment is already implied: an explicit
 *  left/right, or a text width (parbox mode breaks lines on its own). */
function labelBreakAlign(node: CanvasNode, hasWidth = false): string | null {
	if (!/\n/.test(node.label || '')) return null;
	if (node.align && node.align !== 'center') return null;
	if (hasWidth) return null;
	return 'align=center';
}

/** `text=` option for the label colour: named TikZ colours pass through
 *  verbatim; a CSS hex (v0.8.5) becomes its generated \definecolor name so
 *  ANY colour works for labels, not just the built-in palette. v0.9.5: labels
 *  sitting ON the render background (`onBackground`) flip to light ink when
 *  the background is dark — the canvas already paints them light. */
function textColorOption(node: CanvasNode, onBackground = false): string | null {
	if (node.textColor) return `text=${HEX_RE.test(node.textColor) ? customColorName(node.textColor) : node.textColor}`;
	if (onBackground && DARK_RENDER) return `text=${customColorName(LIGHT_INK_HEX)}`;
	return null;
}

/** Label options in canonical order: font (always), align, text color. */
function labelTextOptions(node: CanvasNode, base: 'small' | 'scriptsize' = 'small'): string[] {
	const parts = [fontOption(node, base)];
	if (node.align && node.align !== 'center') parts.push(`align=${node.align}`);
	// v0.8.5: icon labels + stroke midway labels get the same break fix —
	// `\\` concatenates in plain inline text unless an align option is present.
	else if (/\n/.test(node.label || '')) parts.push('align=center');
	const tc = textColorOption(node, true);
	if (tc) parts.push(tc);
	return parts;
}

/** One (x,y) pair as a TikZ coordinate in cm. */
function fmtPt(p: [number, number]): string {
	return `(${round2(p[0])},${round2(p[1])})`;
}

/** Midway label for drawn strokes (line / curve / drawn arrow), like arrows.
 *  v0.9.0: the placement follows `labelPos` when set — TikZ's midway accepts the
 *  same four directions, so canvas and note agree on which side the text sits. */
function strokeLabelPart(node: CanvasNode): string {
	return node.label
		? ` node[midway, ${node.labelPos || 'above'}, ${labelTextOptions(node, 'scriptsize').join(', ')}] {${labelText(node)}}`
		: '';
}

/** v0.9.0: the `label=pos:{…}` option that carries an explicitly placed label.
 *  The body node is empty once the label moves outside, so node-level options
 *  (font=, text=) would apply to nothing — the switches travel INSIDE the braces
 *  instead. Parse strips them back off (labelFromOpt); `text=` is still emitted
 *  on the node so the colour round-trips through the document palette. */
function outsideLabelOption(node: CanvasNode, base: 'small' | 'scriptsize' = 'small'): string | null {
	const lbl = labelText(node);
	// Math labels stay inside the body: their nested braces cannot be read back
	// through the label= option's one-level capture. Test the RAW label —
	// labelText() has already folded `$$…$$` to inline `$…$`, which the strict
	// math test would no longer recognise (v0.9.2 regression guard).
	if (!node.labelPos || !lbl || isMathLabel(node.label)) return null;
	const sw: string[] = [];
	const fw = node.fontWeight || '';
	if (fw === 'bold' || fw === 'italic' || fw === 'bolditalic') sw.push(fw === 'bold' ? '\\bfseries' : fw === 'italic' ? '\\itshape' : '\\bfseries\\itshape');
	if (node.fontFamily) sw.push('\\' + node.fontFamily);
	sw.push(fontSizeSwitch(node, base));
	const tc = textColorOption(node, true);
	if (tc) sw.push(`\\color{${tc.slice('text='.length)}}`);
	// The separator space is load-bearing: LaTeX control words swallow letters,
	// so `\smallCore` would compile as ONE command named \smallCore.
	return `label=${node.labelPos}:{${sw.join('')} ${lbl}}`;
}

/** v0.9.0: inverse of outsideLabelOption — the plain label text out of a
 *  `label=pos:{…}` option, with the embedded font/colour switches stripped. */
function labelFromOpt(opts: string): string | null {
	const m = /label=(?:above|below|left|right):\{((?:[^{}]|\\[\{\}]|\{[^{}]*\})*)\}/.exec(opts);
	if (!m) return null;
	let t = m[1].replace(/\\color\{[\w]+\}/g, '');
	// Switch sequence + its separator space come off together; without the \s*
	// a hand-written `\smallCore` (no space) would strip to nothing. v0.9.1:
	// brace groups ride along so a numeric `\fontsize{N}{M}\selectfont` strips
	// back to the plain label text.
	t = t.replace(/^((?:\\[a-zA-Z]+(?:\{[^{}]*\})*)+)\s*/, '');
	return unescapeLatex(t);
}

/**
 * Cubic Bézier control points for a chord a→b: both sit on the perpendicular
 * through 1/3 and 2/3 of the chord, offset by 40% of its length — the auto
 * bend used when a curve is drawn with a single drag. `sign` flips the bend
 * side (Shift while drawing): +1 = CCW perpendicular, −1 = CW.
 */
export function curveControls(a: [number, number], b: [number, number], sign = 1): [[number, number], [number, number]] {
	const vx = b[0] - a[0], vy = b[1] - a[1];
	const len = Math.hypot(vx, vy) || 1;
	const k = sign * 0.4 * len;
	const px = -vy / len, py = vx / len; // CCW unit perpendicular
	return [
		[a[0] + vx / 3 + px * k, a[1] + vy / 3 + py * k],
		[a[0] + 2 * vx / 3 + px * k, a[1] + 2 * vy / 3 + py * k],
	];
}

/** The curve's four points (start, ctrl1, ctrl2, end); derived from the chord when absent. */
function curvePts(node: CanvasNode): [[number, number], [number, number], [number, number], [number, number]] {
	if (node.pts && node.pts.length === 4) return node.pts as [[number, number], [number, number], [number, number], [number, number]];
	const a: [number, number] = node.pts && node.pts.length >= 2 ? node.pts[0] : [-1.5, 0];
	const b: [number, number] = node.pts && node.pts.length >= 2 ? node.pts[node.pts.length - 1] : [1.5, 0];
	const [c1, c2] = curveControls(a, b);
	return [a, c1, c2, b];
}

/**
 * The standalone TikZ body of one element, drawn around the element origin
 * (the scope wrapping it supplies shift/scale/rotation). Network elements
 * are an invisible carrier node (edges clip to it) + icon pic + label below;
 * basic shapes are nodes or strokes depending on the kind.
 *
 * Inspector v2 style options land where they act: body size/sep options on
 * the node that forms the body (the icon's carrier for network elements),
 * text options on the label (below the icon, midway on arrows). With no
 * style fields set this emits exactly the historical snippets.
 */
export function nodeSnippet(node: CanvasNode): string {
	if (node.snippet) return node.snippet;
	// `$$…$$` labels are LaTeX math — emit them verbatim (escaping would
	// destroy the TeX). They render as real math in the compiled note.
	const label = labelText(node);
	const icon = ICON_PICS[node.type];
	if (icon) {
		const w = node.minW !== undefined ? round2(node.minW) : String(icon.w);
		const h = node.minH !== undefined ? round2(node.minH) : String(icon.h);
		const carrierOpts = [`minimum width=${w}mm`, `minimum height=${h}mm`];
		if (node.innerSep !== undefined) carrierOpts.push(`inner sep=${round2(node.innerSep)}mm`);
		// v0.9.0: an explicitly placed label rides on the carrier as a
		// `label=pos:{…}` option; the separate below-node is only for auto.
		const outLab = outsideLabelOption(node);
		if (outLab) carrierOpts.push(outLab);
		const tcIcon = textColorOption(node);
		if (outLab && tcIcon) carrierOpts.push(tcIcon);
		const lines = [
			// transform shape: the invisible carrier must follow the scale so
			// edge endpoints keep clipping to the glyph's visual boundary.
			`\\node[transform shape, ${carrierOpts.join(', ')}] (${node.id}) at (0,0) {};`,
			`\\pic at (0,0) {${hasStyleOverrides(node) ? picVariantName(node.type, node.fillColor, node.strokeColor, node.lineWidth) : icon.pic}};`,
		];
		if (!outLab) lines.push(`\\node[${labelTextOptions(node).join(', ')}] at (0,${icon.labelYmm}mm) {${label}};`);
		return lines.join('\n');
	}
	switch (node.type) {
		case 'rect':
		case 'circle':
		case 'diamond': {
			const style = node.type === 'rect' ? 'brect' : node.type === 'circle' ? 'bcirc' : 'bdiamond';
			const opts = bodyStyleOptions(node);
			// v0.8.5: multi-line labels need an align option or `\\` concatenates.
			const baBody = labelBreakAlign(node);
			if (baBody) opts.push(baBody);
			const mathBody = isMathLabel(node.label);
			if (node.fontWeight || node.fontFamily || node.fontSize || mathBody) opts.push(fontOption(node, mathBody ? 'math' : 'small'));
			// v0.9.6: explicit shape dimensions in cm replace the scope scale — the
			// body is sized by minimum width/height so the stroke width stays fixed.
			if (node.widthCm !== undefined || node.heightCm !== undefined) {
				const dims = shapeDimsCm(node);
				opts.push(`minimum width=${round2(dims.w)}cm`, `minimum height=${round2(dims.h)}cm`);
			}
			const tcBody = textColorOption(node);
			if (tcBody) opts.push(tcBody);
			// Style overrides — node options come after the brect/bcirc/bdiamond
			// style, so fill/draw/line width win over its defaults.
			opts.push(...styleOverrideOpts(node));
			// v0.9.0: explicit placement moves the label out of the body — the
			// node keeps its frame options and carries `label=pos:{…}` instead.
			const outLab = outsideLabelOption(node);
			if (outLab) opts.push(outLab);
			return `\\node[${style}${opts.length ? ', ' + opts.join(', ') : ''}] (${node.id}) at (0,0) {${outLab ? '' : label}};`;
		}
		case 'arrow':
		case 'bentarrow':
		case 'line':
		case 'curve':
		case 'ink': {
			// Stroke overrides (colour/width) apply to every drawn stroke family —
			// the canvas paints .glyph-fg/.glyph-arrowhead inline with the same
			// values, so canvas and note agree.
			const so = strokeOverrideOpts(node);
			// Graphic Styles (v0.8.4): drawn arrows carry the explicit tip pair
			// when set; absent = the historical `-latex` end tip. Both-none emits
			// no tip option at all (a plain line).
			const tp = nodeTipPrefix(node);
			const tipPart = tp ? tp + ', ' : '';
			if (node.type === 'line') {
				const p: [number, number][] = (node.pts && node.pts.length >= 2) ? node.pts : [[-1.5, 0], [1.5, 0]];
				return `\\coordinate (${node.id}) at (0,0);\n\\draw[thick${so}] ${fmtPt(p[0])} -- ${fmtPt(p[p.length - 1])}${strokeLabelPart(node)};`;
			}
			if (node.type === 'curve') {
				const p = curvePts(node);
				return `\\coordinate (${node.id}) at (0,0);\n\\draw[thick${so}] ${fmtPt(p[0])} .. controls ${fmtPt(p[1])} and ${fmtPt(p[2])} .. ${fmtPt(p[3])}${strokeLabelPart(node)};`;
			}
			if (node.type === 'ink') {
				// Freehand stroke (v0.4.0): the sampled polyline as a smooth TikZ
				// plot — `plot[smooth]` interpolates a Catmull-Rom-style spline
				// through every coordinate, so the note renders the drawn curve.
				const pts = (node.pts && node.pts.length >= 2) ? node.pts : [[-1.5, 0], [1.5, 0]];
				const coords = pts.map(fmtPt).join(' ');
				return `\\coordinate (${node.id}) at (0,0);\n\\draw[thick${so}] plot[smooth, tension=0.5] coordinates {${coords}}${strokeLabelPart(node)};`;
			}
			if (node.type === 'arrow' && node.pts && node.pts.length >= 2) {
				const p = node.pts;
				return `\\coordinate (${node.id}) at (0,0);\n\\draw[${tipPart}thick${so}] ${fmtPt(p[0])} -- ${fmtPt(p[p.length - 1])}${strokeLabelPart(node)};`;
			}
			const stroke = node.type === 'arrow'
				? `\\draw[${tipPart}thick${so}] (-7.5mm,0) -- (7.5mm,0)`
				: `\\draw[${tipPart}thick${so}, rounded corners=1mm] (-7.5mm,-3mm) |- (7.5mm,3mm)`;
			const labelPart = label
				? ` node[midway, ${node.labelPos || (node.type === 'arrow' ? 'above' : 'above left')}, ${labelTextOptions(node, 'scriptsize').join(', ')}] {${label}}`
				: '';
			return `\\coordinate (${node.id}) at (0,0);\n${stroke}${labelPart};`;
		}
		case 'text': {
			const opts = [fontOption(node, isMathLabel(node.label) ? 'math' : 'small')];
			opts.push(...bodyStyleOptions(node, true));
			// v0.8.5: multi-line labels break only inside aligned nodes — a text
			// width (parbox) already breaks lines on its own, so it suppresses this.
			const baText = labelBreakAlign(node, node.minW !== undefined);
			if (baText) opts.push(baText);
			const tcText = textColorOption(node, true);
			if (tcText) opts.push(tcText);
			// Text-box frame styling: fill = box background, draw = frame colour,
			// line width = frame thickness — mirrors the canvas dashed-frame paint.
			opts.push(...styleOverrideOpts(node));
			const outLabT = outsideLabelOption(node);
			if (outLabT) opts.push(outLabT);
			return `\\node[${opts.join(', ')}] (${node.id}) at (0,0) {${outLabT ? '' : label}};`;
		}
		case 'image':
			return imageEmbedSnippet(node);
		default:
			return `\\node[${node.type}] (${node.id}) at (0,0) {${label}};`;
	}
}

/** Deterministic PNG filename for a rasterized imported-icon asset. */
export function imagePngName(nodeId: string): string {
	return `tikzimg_${nodeId}.png`;
}

/** Shared label computation for the image snippet builders (math passes through). */
function imageLabel(node: CanvasNode): string {
	return labelText(node);
}

/** Default carrier box (mm) for an imported icon when the Inspector didn't override it. */
export function imageBoxMm(node: CanvasNode): { w: number; h: number } {
	const bw = node.minW !== undefined ? node.minW : 24;
	const bh = node.minH !== undefined ? node.minH : 15;
	// Imported icons letterbox inside the carrier box (preserveAspectRatio
	// meet). When the SVG aspect is known, shrink the box to the VISIBLE glyph
	// size so TikZ edge clipping lands on the artwork instead of an oversized
	// invisible rectangle — the canvas view mirrors this exact computation.
	const a = node.imgAspect;
	if (!a || a <= 0) return { w: bw, h: bh };
	if (bw / bh > a) return { w: bh * a, h: bh };
	return { w: bw, h: bw / a };
}

/** Ink-fraction sanity check — malformed/empty boxes fall back to "no ink info". */
function validInk(ink?: { l: number; t: number; r: number; b: number }): boolean {
	return !!ink && ink.r - ink.l > 0.001 && ink.b - ink.t > 0.001;
}

/**
 * The node's real footprint (mm): the letterboxed viewBox box shrunk further to
 * the INK bounding box when the canvas measured one. Edges clip to this and
 * \includegraphics fills it — with the raster cropped to the same ink rect, line
 * tips land ON the artwork instead of stopping at its transparent padding.
 * Without imgInk this equals imageBoxMm (old behaviour, byte-identical output).
 */
export function imageCarrierMm(node: CanvasNode): { w: number; h: number } {
	const full = imageBoxMm(node);
	if (!validInk(node.imgInk)) return full;
	const ink = node.imgInk!;
	return { w: full.w * Math.min(1, ink.r - ink.l), h: full.h * Math.min(1, ink.b - ink.t) };
}

/**
 * Rewrites an SVG's viewBox to its ink sub-rectangle so a rasterizer produces a
 * PNG containing ONLY the artwork (aspect == carrier aspect). Used by the export
 * pipeline before mutool; canvasView.js mirrors this for on-screen drawing. The
 * source is returned unchanged when there is no viewBox or no valid ink box.
 */
export function cropSvgViewBox(src: string, ink?: { l: number; t: number; r: number; b: number }): string {
	if (!src || !validInk(ink)) return src;
	const m = /viewBox\s*=\s*["']\s*([-+0-9.eE]+)\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)\s*["']/.exec(src);
	if (!m) return src;
	const x = parseFloat(m[1]), y = parseFloat(m[2]), w = parseFloat(m[3]), h = parseFloat(m[4]);
	if (!(w > 0 && h > 0)) return src;
	const f = (v: number) => Math.round(v * 1e4) / 1e4;
	const nx = x + ink!.l * w, ny = y + ink!.t * h;
	const nw = (ink!.r - ink!.l) * w, nh = (ink!.b - ink!.t) * h;
	if (!(nw > 0 && nh > 0)) return src;
	return src.replace(/viewBox\s*=\s*["'][^"']*["']/i, `viewBox="${f(nx)} ${f(ny)} ${f(nw)} ${f(nh)}"`);
}

/**
 * Inline CSS class/element rules from `<style>` blocks into `style="…"`
 * attributes (v0.8.0 render-colour fix).
 *
 * Why: library SVGs (Fortinet & co.) carry their colours as CSS classes inside
 * `<style>` blocks — `.cls-2{fill:#d9291c}`. Browsers apply them (the canvas
 * shows coloured icons), but MuPDF's SVG parser IGNORES class rules in
 * `<style>`, so `svgToPng` rasterised every icon pure black: "coloured on the
 * canvas, B&W in every render/export" (user report 2026-12-13, verified with
 * the bundled mutool: the red flame icon came out 100% (0,0,0)).
 *
 * Scope is deliberately pragmatic — machine-generated icon SVGs only:
 * simple selectors (`.cls`, `tag`, `#id`), grouped selector lists,
 * declarations copied verbatim. At-rules (@media…), pseudo/child/attribute
 * selectors are skipped rather than mis-applied. Existing inline `style`
 * wins over inlined rules (CSS cascade: inline beats stylesheet). Elements
 * without a matching rule and documents without `<style>` pass through
 * byte-identical.
 */
export function inlineSvgCss(src: string): string {
	if (!src || !/<style[\s>]/i.test(src)) return src;
	// 1. Collect rules in document order from every <style> block.
	const rules: Array<{ sel: string; decl: string }> = [];
	const withoutStyles = src.replace(/<style[^>]*>([\s\S]*?)<\/style>/gi, (_m, css: string) => {
		for (const rm of String(css).replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
			const decl = rm[2].trim();
			if (decl) rules.push({ sel: rm[1], decl });
		}
		return '';
	});
	if (!rules.length) return withoutStyles;
	// 2. Match each element against the rules and merge into its style attr.
	return withoutStyles.replace(
		/<([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/g,
		(tagFull: string, tagName: string, attrs: string, selfClose: string) => {
			if (tagName === 'style') return tagFull;
			const clsM = /\sclass\s*=\s*"([^"]*)"|\sclass\s*=\s*'([^']*)'/.exec(attrs);
			const idM = /\sid\s*=\s*"([^"]*)"|\sid\s*=\s*'([^']*)'/.exec(attrs);
			const classes = (clsM ? (clsM[1] ?? clsM[2]) || '' : '').split(/\s+/).filter(Boolean);
			const id = idM ? (idM[1] ?? idM[2]) || '' : '';
			let merged = '';
			for (const rule of rules) {
				// A grouped selector list counts once per rule, not once per match.
				let hit = false;
				for (const rawSel of rule.sel.split(',')) {
					const sel = rawSel.trim();
					// Only simple selectors are supported; anything else (pseudo,
					// child/attribute, at-rules…) is skipped rather than mis-applied.
					if (/^\.[\w-]+$/.test(sel)) hit = classes.includes(sel.slice(1));
					else if (/^#[\w-]+$/.test(sel)) hit = id === sel.slice(1);
					else if (/^[a-zA-Z][\w-]*$/.test(sel)) hit = tagName.toLowerCase() === sel.toLowerCase();
					if (hit) break;
				}
				if (hit) merged += (merged ? ';' : '') + rule.decl;
			}
			if (!merged) return tagFull;
			const inlineM = /\sstyle\s*=\s*"([^"]*)"|\sstyle\s*=\s*'([^']*)'/.exec(attrs);
			// Cascade: inlined rules first, the element's own inline style last
			// (inline beats stylesheet), so pre-existing styles win.
			const finalStyle = inlineM ? `${merged};${(inlineM[1] ?? inlineM[2]) || ''}` : merged;
			// Rebuild: drop any existing style attr (its content is already merged
			// in, last so the cascade keeps it winning), append the merged one.
			const outAttrs = attrs.replace(/\sstyle\s*=\s*("[^"]*"|'[^']*')/, '');
			const q = finalStyle.includes('"') ? "'" : '"';
			return `<${tagName}${outAttrs} style=${q}${finalStyle}${q}${selfClose}>`;
		},
	);
}

/**
 * Black & white mode (v0.8.1): strip every `<style>` block so MuPDF sees no CSS
 * at all — class-coloured library icons then rasterise as solid black silhouettes,
 * byte-identical to the pre-v0.8.0 ("old version") rendering the user preferred.
 * Presentation attributes (fill="…" in the markup) are kept, exactly like MuPDF
 * always honoured them. Documents without <style> pass through unchanged.
 */
export function stripSvgCss(src: string): string {
	if (!src || !/<style[\s>]/i.test(src)) return src;
	return src.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '');
}

/**
 * Imported-SVG icon, embedded (phase 9b). The render pipeline rasterizes the
 * library SVG to a transparent PNG (mutool, 300 dpi) and stages it in the
 * compile dir; \includegraphics letterboxes it into exactly the same carrier
 * box the canvas view draws (`preserveAspectRatio=xMidYMid meet`), so what
 * the user sees on the canvas is what lands in the note. The label below the
 * box uses the standard labelTextOptions styling — identical to router/icon
 * labels and to the canvas view (no forced gray, which read as "pale").
 */
export function imageEmbedSnippet(node: CanvasNode): string {
	// Carrier == ink box when measured (the staged PNG is cropped to the same
	// rect, so \includegraphics fills it exactly and edge tips touch the glyph).
	const { w, h } = imageCarrierMm(node);
	const labelBelow = h / 2 + 3;
	return [
		// inner sep=0: TikZ's default inner sep (~0.8mm/side at \small) inflates the
		// node's clip border past minimum width/height, so \draw tips stopped ~1mm
		// OUTSIDE the ink box even with a perfectly hugged carrier.
		`\\node[transform shape, inner sep=0, minimum width=${round2(w)}mm, minimum height=${round2(h)}mm] (${node.id}) at (0,0) {\\includegraphics[width=${round2(w)}mm, height=${round2(h)}mm, keepaspectratio]{${imagePngName(node.id)}}};`,
		`\\node[${labelTextOptions(node).join(', ')}] at (0,-${round2(labelBelow)}mm) {${imageLabel(node)}};`,
	].join('\n');
}

/**
 * Dashed placeholder box — the pre-9b export form for imported icons. Kept
 * as a fallback for icons whose SVG fails to rasterize (and still parsed on
 * round-trip so old notes keep working).
 */
export function imagePlaceholderSnippet(node: CanvasNode): string {
	const { w, h } = imageCarrierMm(node);
	const labelBelow = h / 2 + 3;
	return [
		`\\node[draw, dashed, transform shape, inner sep=0, minimum width=${round2(w)}mm, minimum height=${round2(h)}mm] (${node.id}) at (0,0) {};`,
		`\\node[${labelTextOptions(node).join(', ')}] at (0,-${round2(labelBelow)}mm) {${imageLabel(node)}};`,
	].join('\n');
}

function escapeRegExpLiteral(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Replace an unresolved icon's carrier in a note block with its dashed
 * placeholder box. The exact-string match against imageEmbedSnippet is the
 * fast path; when it misses — a block generated by an OLDER plugin version,
 * where carrier sizes/label options drift between releases — key on what
 * never changes: the node id and the staged PNG filename. The last resort
 * strips any remaining \includegraphics reference so XeTeX can never fail on
 * a missing file (v0.3.x Windows reports: a silent downgrade miss left a
 * dangling tikzimg_<id>.png reference that failed the whole compile).
 */
export function downgradeImageNode(content: string, node: CanvasNode): string {
	// Carrier lines only — generateTikz prefixes every snippet line with 4 spaces,
	// so whole-snippet includes() never matches real block content; single-line
	// substring matching is indentation-agnostic by construction.
	const phCarrier = imagePlaceholderSnippet(node).split('\n')[0];
	const embCarrier = imageEmbedSnippet(node).split('\n')[0];
	if (content.includes(embCarrier)) return content.replace(embCarrier, phCarrier);
	const id = escapeRegExpLiteral(node.id);
	const png = escapeRegExpLiteral(imagePngName(node.id));
	// \s* between ] and (id): the snippet emits "] (n2)" with a space.
	const carrierRe = new RegExp(`\\\\node\\[[^\\]]*\\]\\s*\\(${id}\\)\\s*at\\s*\\(0,0\\)\\s*\\{\\\\includegraphics(?:\\[[^\\]]*\\])?\\{${png}\\}\\};`);
	if (carrierRe.test(content)) return content.replace(carrierRe, phCarrier);
	return content.replace(new RegExp(`\\\\includegraphics(?:\\[[^\\]]*\\])?\\{${png}\\}`, 'g'), '');
}

/**
 * Replace an old dashed-placeholder carrier with the embedded-icon form.
 * Same drift tolerance as downgradeImageNode, mirrored direction.
 */
export function upgradeImageNode(content: string, node: CanvasNode): string {
	const phCarrier = imagePlaceholderSnippet(node).split('\n')[0];
	const embCarrier = imageEmbedSnippet(node).split('\n')[0];
	if (content.includes(phCarrier)) return content.replace(phCarrier, embCarrier);
	const id = escapeRegExpLiteral(node.id);
	const carrierRe = new RegExp(`\\\\node\\[draw, dashed,[^\\]]*\\]\\s*\\(${id}\\)\\s*at\\s*\\(0,0\\)\\s*\\{\\};`);
	if (carrierRe.test(content)) return content.replace(carrierRe, embCarrier);
	return content;
}

export function generateTikz(model: CanvasModel, unresolvedImageNodeIds?: string[]): string {
	// arrows.meta joins the library header only when a diagram actually emits
	// meta tip syntax (Graphic Styles v0.8.4) — untouched output stays identical.
	// Legacy glyphs (v0.9.9 Physics / EM): splice in only the pic definitions the
	// model actually references, so untouched diagrams stay byte-identical and
	// notes from v0.9.9 keep compiling after the library removal.
	const extraPics = collectPicVariants(model).concat(legacyPicDefs(model));
	const lines: string[] = [needsArrowsMeta(model) ? LIBRARY_HEADER + ',arrows.meta' : LIBRARY_HEADER, buildStyleHeader(extraPics)];

	// Custom colors (background / fill / stroke hexes) become named TikZ colors
	// right after the headers — xcolor ships with TikZ, so \definecolor always
	// compiles. Names are deterministic (customColorName), so canvas and export
	// can never disagree.
	const customHexes: string[] = [];
	if (HEX_RE.test(model.background || '')) customHexes.push(model.background!);
	// v0.9.5: resolve the render background early — its hex needs a \definecolor
	// and its luminance decides whether background labels/links flip to light ink.
	const rbRaw = model.renderBg || '';
	const renderTransparent = rbRaw === 'transparent';
	let bgHex = '';
	if (rbRaw === 'dark') bgHex = DARK_BG_HEX;
	else if (HEX_RE.test(rbRaw)) bgHex = rbRaw;
	else if (!rbRaw && HEX_RE.test(model.background || '')) bgHex = model.background!;
	DARK_RENDER = !!bgHex && isDarkHex(bgHex);
	if (bgHex) customHexes.push(bgHex);
	if (DARK_RENDER) customHexes.push(LIGHT_INK_HEX);
	model.nodes.forEach((n) => {
		if (HEX_RE.test(n.fillColor || '')) customHexes.push(n.fillColor!);
		if (HEX_RE.test(n.strokeColor || '')) customHexes.push(n.strokeColor!);
		// v0.8.5: a hex label colour needs its \definecolor too — `text=` only
		// accepts colour NAMES, and the generated name is deterministic.
		if (HEX_RE.test(n.textColor || '')) customHexes.push(n.textColor!);
	});
	model.edges.forEach((e) => {
		if (HEX_RE.test(e.color || '')) customHexes.push(e.color!);
	});
	const seenNames: string[] = [];
	customHexes.forEach((hex) => {
		const name = customColorName(hex);
		if (seenNames.indexOf(name) !== -1) return;
		seenNames.push(name);
		lines.push(`\\definecolor{${name}}{HTML}{${hex.slice(1).toUpperCase()}}`);
	});

	// Background covering the diagram (or a default area when empty) — white by
	// default, the figure's custom color when set.
	// v0.9.7: bounds come from each element's REAL half-extents (dimensions,
	// scaled icons, image carriers, stroke points, rotation) + 1.2 cm margin —
	// the old centre ± 1.2·scale rule let an enlarged shape poke out of the
	// background (white patch inside a no-fill shape on a dark note).
	let minX = 0, minY = 0, maxX = 10, maxY = 6;
	if (model.nodes.length > 0) {
		let bx0 = Infinity, bx1 = -Infinity, by0 = Infinity, by1 = -Infinity;
		for (const n of model.nodes) {
			const e = nodeHalfExtentsCm(n);
			bx0 = Math.min(bx0, n.x - e.hx); bx1 = Math.max(bx1, n.x + e.hx);
			by0 = Math.min(by0, n.y - e.hy); by1 = Math.max(by1, n.y + e.hy);
		}
		const margin = 1.2;
		minX = bx0 - margin; maxX = bx1 + margin;
		minY = by0 - margin; maxY = by1 + margin;
	}
	// v0.9.5: render region — a custom rectangle or a page preset overrides the
	// content bbox; the page preset centres the diagram inside the page.
	const regionMode = model.renderRegion || 'content';
	if (regionMode === 'custom' && typeof model.regionW === 'number' && typeof model.regionH === 'number' && model.regionW > 0 && model.regionH > 0) {
		minX = typeof model.regionX === 'number' ? model.regionX : 0;
		minY = typeof model.regionY === 'number' ? model.regionY : 0;
		maxX = minX + model.regionW;
		maxY = minY + model.regionH;
	} else if (PAGE_CM[regionMode]) {
		const [pw, ph] = PAGE_CM[regionMode];
		const ccx = (minX + maxX) / 2, ccy = (minY + maxY) / 2;
		minX = ccx - pw / 2; maxX = ccx + pw / 2;
		minY = ccy - ph / 2; maxY = ccy + ph / 2;
	}
	// Custom/page regions FIX the page to the region (\useasboundingbox) even if
	// content overflows it; a transparent background skips the fill entirely.
	if (regionMode !== 'content' || renderTransparent) {
		lines.push(`  \\useasboundingbox (${round2(minX)},${round2(minY)}) rectangle (${round2(maxX)},${round2(maxY)});`);
	}
	if (!renderTransparent) {
		const bgColor = bgHex ? customColorName(bgHex) : 'white';
		lines.push(`  \\fill[${bgColor}] (${round2(minX)},${round2(minY)}) rectangle (${round2(maxX)},${round2(maxY)});`);
	}

	const emitNode = (node: CanvasNode) => {
		// Image nodes whose PNG could not be staged fall back to the dashed box
		// instead of referencing a missing file (which would fail the compile).
		const snippet = node.type === 'image' && !node.snippet && unresolvedImageNodeIds?.includes(node.id)
			? imagePlaceholderSnippet(node)
			: nodeSnippet(node);
		lines.push(`  \\begin{scope}[${scopeOptions(node)}]`);
		// Bug-hunt cycle 4 (B9): group membership as a comment — invisible to the
		// compiler, recovered by parseScopeNode so source edits keep groups.
		if (node.group) lines.push(`  % tikz-group:${node.group}`);
		for (const l of snippet.split('\n')) lines.push(`    ${l}`);
		lines.push('  \\end{scope}');
	};

	const emitEdge = (edge: CanvasEdge) => {
		let style = 'link';
		// Stroke pattern: TikZ's own dash patterns mirror the canvas preview
		// (stroke-dasharray 6 4 ↔ dashed, 9 3 2 3 ↔ dash dot).
		const ls = edgeLineStyle(edge);
		if (ls === 'dashed') style += ', dashed';
		else if (ls === 'dotted') style += ', dotted';
		else if (ls === 'dashdot') style += ', dash dot';
		// Arrowheads: explicit v0.8.4 tip styles emit arrows.meta syntax; the
		// legacy `arrow` mode keeps the historical -> / <-> output so untouched
		// diagrams stay byte-identical.
		if (edgeHasExplicitTips(edge)) {
			const t = effEdgeTips(edge);
			const tipOptStr = edgeTipOption(t.start, edge.startArrowW, t.end, edge.endArrowW);
			if (tipOptStr) style += ', ' + tipOptStr;
		} else {
			const ar = edgeArrow(edge);
			if (ar === 'end') style += ', ->';
			else if (ar === 'both') style += ', <->';
		}
		if (HEX_RE.test(edge.color || '')) style += `, draw=${customColorName(edge.color!)}`;
		if (edge.width !== undefined) style += `, line width=${round2(edge.width)}pt`;
		// Graphic Styles (v0.8.4): cap/join + transparency — both key sets are
		// verified against the bundled tectonic on \draw paths.
		if (edge.lineCap) style += `, line cap=${edge.lineCap}`;
		if (edge.lineJoin) style += `, line join=${edge.lineJoin}`;
		if (edge.opacity !== undefined && edge.opacity > 0) {
			const a = Math.round((1 - edge.opacity / 100) * 100) / 100;
			style += `, draw opacity=${a}, fill opacity=${a}`;
		}
		// v0.9.5: on a dark render background a default (uncoloured) link draws in
		// the canvas light ink so it stays visible; an explicit edge colour wins.
		if (DARK_RENDER && !edge.color) style += `, draw=${customColorName(LIGHT_INK_HEX)}`;
		const labelPart = edge.label
			? ` node[midway, above, font=\\fontsize{6.75}{9.45}\\selectfont${DARK_RENDER ? `, text=${customColorName(LIGHT_INK_HEX)}` : ''}] {${escapeLatex(edge.label)}}`
			: '';
		// Routing (v0.8.6): elbow / zigzag / curve replace the plain chord. The
		// geometry comes from edgeRouteBends() — the same helper the canvas
		// preview uses — and node centres are read off the live model, so a link
		// bends exactly where the user saw it bend.
		// Connection points: icons with logical ports (the electrical symbols)
		// land their wires exactly on the nearest pin instead of TikZ's carrier-box
		// clip. `([xshift=..mm,yshift=..mm]n0.center)` is core TikZ (no calc
		// library) and keeps the node reference, so the path still follows the
		// node. Nodes without ports keep the historical `(from) -- (to)` form.
		const na = model.nodes.find((n) => n.id === edge.from);
		const nb = model.nodes.find((n) => n.id === edge.to);
		// v0.9.11: a pin recorded from the gesture wins (the user pressed/released
		// on that exact pin); absent/stale names fall back to the nearest pin to
		// the other node's centre.
		const portA = na && nb ? (edge.fromPort ? findIconPort(na.type, edge.fromPort) : null) || pickIconPort(na, nb.x, nb.y) : null;
		const portB = nb && na ? (edge.toPort ? findIconPort(nb.type, edge.toPort) : null) || pickIconPort(nb, na.x, na.y) : null;
		const endRef = (id: string, n: CanvasNode | undefined, port: IconPort | null): string => {
			if (!n || !port) return `(${id})`;
			const w = portWorldCm(n, port);
			return `([xshift=${round2((w[0] - n.x) * 10)}mm,yshift=${round2((w[1] - n.y) * 10)}mm]${id}.center)`;
		};
		const endCm = (n: CanvasNode, port: IconPort | null): [number, number] =>
			port ? portWorldCm(n, port) : [n.x, n.y];
		const fromRef = endRef(edge.from, na, portA);
		const toRef = endRef(edge.to, nb, portB);
		let pathPart = `${fromRef} -- ${toRef}`;
		if (edge.route && edge.route !== 'straight' && na && nb) {
			// Bends are computed from the resolved endpoints (ports when the icon
			// has them) — the canvas preview uses the same points, so a routed
			// link bends exactly where the user saw it bend.
			const A = endCm(na, portA), B = endCm(nb, portB);
			const g = edgeRouteBends(edge.route, A[0], A[1], B[0], B[1]);
			if (edge.route === 'elbow') {
				pathPart = `${fromRef} ${g.op} ${toRef}`;
			} else if (edge.route === 'zigzag') {
				pathPart = `${fromRef} -- (${round2(g.bends[0][0])},${round2(g.bends[0][1])}) -- (${round2(g.bends[1][0])},${round2(g.bends[1][1])}) -- ${toRef}`;
			} else if (g.ctrl) {
				pathPart = `${fromRef} .. controls (${round2(g.ctrl[0])},${round2(g.ctrl[1])}) and (${round2(g.ctrl[0])},${round2(g.ctrl[1])}) .. ${toRef}`;
			}
		}
		lines.push(`  \\draw[${style}] ${pathPart}${labelPart};`);
	};

	// v0.9.1: ONE global paint order for both surfaces (see drawOrderTokens).
	for (const tok of drawOrderTokens(model.nodes, model.edges)) {
		if (tok.kind === 'node') emitNode(model.nodes[tok.index]);
		else emitEdge(model.edges[tok.index]);
	}

	lines.push(`  ${CANVAS_MODEL_PREFIX}${JSON.stringify(model)}`);
	lines.push('\\end{tikzpicture}');
	DARK_RENDER = false;
	return lines.join('\n');
}

/**
 * Per-type metadata shared by the generator and the canvas view. This is the
 * single source of truth for a node type's display label, library/inspector
 * group, auto-label prefix and default glyph half-extents (world px).
 *
 * Adding a node type = one entry here, plus a glyph case in canvasView.js
 * (drawGlyph), a snippet case (nodeSnippet) and a parse pattern
 * (parseElementSnippet). See README → "Extending the canvas".
 */
/**
 * Library section id: one sidebar section per category, in CANVAS_CATEGORIES
 * order, and the Inspector's shape dropdown groups by the same ids.
 */
/**
 * Library section id. `legacy` is not listed in CANVAS_CATEGORIES: v0.9.9's
 * Physics / EM & Antenna sets were removed from the library in v0.9.10, but
 * their types stay parseable and renderable (hidden from the sidebar and the
 * Inspector shape list) so notes made with v0.9.9 keep compiling.
 */
export type CanvasCategory = 'network' | 'basic' | 'electrical' | 'legacy';

/** Library sections in display order (dialog sidebar + inspector shape groups). */
export const CANVAS_CATEGORIES: Array<{ id: CanvasCategory; label: string }> = [
	{ id: 'network', label: 'Network' },
	{ id: 'basic', label: 'Basic' },
	{ id: 'electrical', label: 'Electrical & Electronic' },
];

export interface CanvasTypeDef {
	type: CanvasNodeType;
	label: string;
	category: CanvasCategory;
	/** Auto-label prefix ('' = none). */
	autoPrefix: string;
	rx: number;
	ry: number;
}

export const CANVAS_TYPES: CanvasTypeDef[] = [
	{ type: 'router', label: 'Router', category: 'network', autoPrefix: 'R', rx: 22.5, ry: 13.5 }, // puck 10 × 6mm
	{ type: 'switch', label: 'Switch', category: 'network', autoPrefix: 'SW', rx: 22.5, ry: 11.25 }, // box 10 × 5mm
	{ type: 'firewall', label: 'Firewall', category: 'network', autoPrefix: 'FW', rx: 15.75, ry: 22.5 }, // wall 7 × 10mm
	{ type: 'server', label: 'Server', category: 'network', autoPrefix: 'SRV', rx: 17.1, ry: 29.7 }, // tower + 3D top/side
	{ type: 'host', label: 'Host', category: 'network', autoPrefix: 'PC', rx: 27, ry: 20.25 }, // 3D box 12 × 9mm
	{ type: 'cloud', label: 'Cloud', category: 'network', autoPrefix: 'NET', rx: 45, ry: 27 }, // 20 × 12mm
	{ type: 'box', label: 'Box', category: 'network', autoPrefix: 'BOX', rx: 22.5, ry: 13.5 }, // 10 × 6mm
	{ type: 'database', label: 'Database', category: 'network', autoPrefix: 'DB', rx: 15, ry: 19 }, // cylinder 6.4 × 8mm
	{ type: 'laptop', label: 'Laptop', category: 'network', autoPrefix: 'LAP', rx: 22, ry: 18 }, // 9.6 × 5.4mm
	{ type: 'mobile', label: 'Phone', category: 'network', autoPrefix: 'MOB', rx: 9, ry: 18 }, // 4 × 8mm
	{ type: 'printer', label: 'Printer', category: 'network', autoPrefix: 'PRN', rx: 18, ry: 16 }, // 8 × 6.4mm
	{ type: 'ap', label: 'Access point', category: 'network', autoPrefix: 'AP', rx: 13, ry: 21 }, // wifi box + arcs
	{ type: 'internet', label: 'Internet', category: 'network', autoPrefix: 'INT', rx: 19, ry: 19 }, // globe ⌀8mm
	{ type: 'modem', label: 'Modem', category: 'network', autoPrefix: 'MDM', rx: 15, ry: 17 }, // box+antenna ~6.4 × 6mm
	{ type: 'vpn', label: 'VPN', category: 'network', autoPrefix: 'VPN', rx: 12, ry: 18 }, // padlock ~5.2 × 7.2mm
	{ type: 'monitor', label: 'Monitor', category: 'network', autoPrefix: 'MON', rx: 18, ry: 16 }, // screen+stand 8 × 6.3mm
	{ type: 'resistor', label: 'Resistor', category: 'electrical', autoPrefix: 'R', rx: 24.75, ry: 4.5 },
	{ type: 'reszig', label: 'Resistor (US)', category: 'electrical', autoPrefix: 'R', rx: 24.75, ry: 5.4 },
	{ type: 'capacitor', label: 'Capacitor', category: 'electrical', autoPrefix: 'C', rx: 24.75, ry: 9.9 },
	{ type: 'ecap', label: 'Capacitor (polar)', category: 'electrical', autoPrefix: 'C', rx: 24.75, ry: 9.9 },
	{ type: 'inductor', label: 'Inductor', category: 'electrical', autoPrefix: 'L', rx: 24.75, ry: 2 },
	{ type: 'transformer', label: 'Transformer', category: 'electrical', autoPrefix: 'T', rx: 8.1, ry: 10.8 },
	{ type: 'diode', label: 'Diode', category: 'electrical', autoPrefix: 'D', rx: 24.75, ry: 6.75 },
	{ type: 'led', label: 'LED', category: 'electrical', autoPrefix: 'LED', rx: 24.75, ry: 9.45 },
	{ type: 'battery', label: 'Battery', category: 'electrical', autoPrefix: 'BT', rx: 24.75, ry: 9.9 },
	{ type: 'ground', label: 'Ground', category: 'electrical', autoPrefix: 'GND', rx: 7.65, ry: 7.2 },
	{ type: 'acsource', label: 'AC source', category: 'electrical', autoPrefix: 'V', rx: 24.75, ry: 11.7 },
	{ type: 'vsource', label: 'DC source', category: 'electrical', autoPrefix: 'V', rx: 24.75, ry: 11.7 },
	{ type: 'isource', label: 'Current source', category: 'electrical', autoPrefix: 'I', rx: 24.75, ry: 11.7 },
	{ type: 'spst', label: 'Switch', category: 'electrical', autoPrefix: 'S', rx: 24.75, ry: 5 },
	{ type: 'npn', label: 'BJT (NPN)', category: 'electrical', autoPrefix: 'Q', rx: 13.95, ry: 14.4 },
	{ type: 'nmos', label: 'MOSFET (N)', category: 'electrical', autoPrefix: 'Q', rx: 12.6, ry: 14.4 },
	{ type: 'opamp', label: 'Op-amp', category: 'electrical', autoPrefix: 'U', rx: 24.75, ry: 14.4 },
	{ type: 'andgate', label: 'AND gate', category: 'electrical', autoPrefix: 'U', rx: 24.75, ry: 10.8 },
	{ type: 'orgate', label: 'OR gate', category: 'electrical', autoPrefix: 'U', rx: 24.75, ry: 10.8 },
	{ type: 'notgate', label: 'NOT gate', category: 'electrical', autoPrefix: 'U', rx: 24.75, ry: 9.9 },
	{ type: 'nandgate', label: 'NAND gate', category: 'electrical', autoPrefix: 'U', rx: 24.75, ry: 10.8 },
	{ type: 'xorgate', label: 'XOR gate', category: 'electrical', autoPrefix: 'U', rx: 24.75, ry: 10.8 },
	{ type: 'chip', label: 'IC chip', category: 'electrical', autoPrefix: 'IC', rx: 24.75, ry: 11.7 },
	{ type: 'motor', label: 'Motor', category: 'electrical', autoPrefix: 'M', rx: 24.75, ry: 11.7 },
	// Legacy: v0.9.9 Physics / EM sets — not in CANVAS_CATEGORIES, so no library
	// cards and no Inspector entries; parsed + exported for old notes.
	{ type: 'axes', label: 'Axes', category: 'legacy', autoPrefix: 'AX', rx: 12.6, ry: 12.6 },
	{ type: 'mass', label: 'Mass block', category: 'legacy', autoPrefix: 'm', rx: 20.25, ry: 10.35 },
	{ type: 'pulley', label: 'Pulley', category: 'legacy', autoPrefix: 'PUL', rx: 9.9, ry: 12.6 },
	{ type: 'spring', label: 'Spring', category: 'legacy', autoPrefix: 'SPR', rx: 24.75, ry: 5.85 },
	{ type: 'pendulum', label: 'Pendulum', category: 'legacy', autoPrefix: 'PEN', rx: 9.2, ry: 11.7 },
	{ type: 'incline', label: 'Inclined plane', category: 'legacy', autoPrefix: 'INC', rx: 15.75, ry: 8.1 },
	{ type: 'projectile', label: 'Projectile', category: 'legacy', autoPrefix: 'PRJ', rx: 20.25, ry: 6.53 },
	{ type: 'wave', label: 'Wave', category: 'legacy', autoPrefix: 'W', rx: 22.5, ry: 7.2 },
	{ type: 'lensconvex', label: 'Convex lens', category: 'legacy', autoPrefix: 'LENS', rx: 22.5, ry: 12.6 },
	{ type: 'lensconcave', label: 'Concave lens', category: 'legacy', autoPrefix: 'LENS', rx: 22.5, ry: 12.6 },
	{ type: 'prism', label: 'Prism', category: 'legacy', autoPrefix: 'PRISM', rx: 21.6, ry: 9 },
	{ type: 'mirror', label: 'Concave mirror', category: 'legacy', autoPrefix: 'MIR', rx: 4.5, ry: 11.7 },
	{ type: 'atom', label: 'Atom', category: 'legacy', autoPrefix: 'AT', rx: 13.5, ry: 13.5 },
	{ type: 'orbit', label: 'Orbit', category: 'legacy', autoPrefix: 'ORB', rx: 20, ry: 9.9 },
	{ type: 'dipole', label: 'Dipole', category: 'legacy', autoPrefix: 'DIP', rx: 20.7, ry: 6.75 },
	{ type: 'monopole', label: 'Monopole', category: 'legacy', autoPrefix: 'MON', rx: 13.5, ry: 9.9 },
	{ type: 'loop', label: 'Loop antenna', category: 'legacy', autoPrefix: 'LOOP', rx: 11.7, ry: 13.5 },
	{ type: 'patch', label: 'Patch antenna', category: 'legacy', autoPrefix: 'PAT', rx: 18, ry: 6.75 },
	{ type: 'horn', label: 'Horn antenna', category: 'legacy', autoPrefix: 'HORN', rx: 19.8, ry: 11.7 },
	{ type: 'dish', label: 'Parabolic dish', category: 'legacy', autoPrefix: 'DISH', rx: 6.3, ry: 12.6 },
	{ type: 'yagi', label: 'Yagi antenna', category: 'legacy', autoPrefix: 'YAGI', rx: 18, ry: 9.9 },
	{ type: 'array', label: 'Phased array', category: 'legacy', autoPrefix: 'ARRY', rx: 19.8, ry: 7.2 },
	{ type: 'lensant', label: 'Lens antenna', category: 'legacy', autoPrefix: 'LENS', rx: 21.4, ry: 11.7 },
	{ type: 'waveguide', label: 'Waveguide', category: 'legacy', autoPrefix: 'WG', rx: 15.75, ry: 10.35 },
	{ type: 'coax', label: 'Coax', category: 'legacy', autoPrefix: 'COAX', rx: 12.6, ry: 12.6 },
	{ type: 'emwave', label: 'EM wave', category: 'legacy', autoPrefix: 'EM', rx: 22.5, ry: 8.1 },
	{ type: 'pattern', label: 'Radiation pattern', category: 'legacy', autoPrefix: 'PAT', rx: 11.7, ry: 5.7 },
	{ type: 'rect', label: 'Rectangle', category: 'basic', autoPrefix: 'RECT', rx: 27, ry: 18 }, // brect 12 × 8mm
	{ type: 'circle', label: 'Circle', category: 'basic', autoPrefix: 'CIRC', rx: 18, ry: 18 }, // bcirc 8mm
	{ type: 'diamond', label: 'Diamond', category: 'basic', autoPrefix: 'DIA', rx: 31.5, ry: 15.75 }, // bdiamond ~14 × 7mm
	{ type: 'arrow', label: 'Arrow', category: 'basic', autoPrefix: 'ARR', rx: 33.75, ry: 4 }, // 15mm stroke
	{ type: 'bentarrow', label: 'Bent arrow', category: 'basic', autoPrefix: 'BARR', rx: 33.75, ry: 13.5 }, // 15 × 6mm
	{ type: 'line', label: 'Line', category: 'basic', autoPrefix: 'LINE', rx: 33.75, ry: 4 }, // fallback; real extents come from pts
	{ type: 'curve', label: 'Curve', category: 'basic', autoPrefix: 'CURV', rx: 33.75, ry: 13.5 },
	{ type: 'ink', label: 'Freehand', category: 'basic', autoPrefix: '', rx: 33.75, ry: 13.5 }, // fallback; real extents come from pts
	{ type: 'text', label: 'Text', category: 'basic', autoPrefix: 'TXT', rx: 12, ry: 6 },
];

export function canvasType(type: string): CanvasTypeDef | undefined {
	return CANVAS_TYPES.find((t) => t.type === type);
}

/** One entry in the editor's element library. */
export interface LibraryItem {
	/** Node type for placeable elements, or the tool id for connectors. */
	id: string;
	label: string;
	category: CanvasCategory;
	/** 'node' = places an element; 'edge' = activates the connect tool. */
	kind: 'node' | 'edge';
	/** For kind='edge': dashed (BGP-style) connector. */
	dashed?: boolean;
	/** TikZ body rendered as the item's live preview (inside STYLE_HEADER). */
	preview: string;
}

/** Preview body for an icon element (same structure as the export snippet). */
function iconPreview(type: CanvasNodeType, label: string): string {
	const icon = ICON_PICS[type]!;
	return [
		`\\node[minimum width=${icon.w}mm, minimum height=${icon.h}mm] (x) at (0,0) {};`,
		`\\pic at (0,0) {${icon.pic}};`,
		`\\node[font=\\small] at (0,${icon.labelYmm}mm) {${label}};`,
	].join('\n');
}

/**
 * The element library: network elements first, then basic drawing shapes.
 * `preview` snippets are compiled by the plugin (same Tectonic+mutool
 * pipeline as note rendering) and shown as live thumbnails in the dialog.
 */
export const CANVAS_LIBRARY: LibraryItem[] = [
	{ id: 'router', label: 'Router', category: 'network', kind: 'node', preview: iconPreview('router', 'R1') },
	{ id: 'switch', label: 'Switch', category: 'network', kind: 'node', preview: iconPreview('switch', 'SW1') },
	{ id: 'firewall', label: 'Firewall', category: 'network', kind: 'node', preview: iconPreview('firewall', 'FW1') },
	{ id: 'server', label: 'Server', category: 'network', kind: 'node', preview: iconPreview('server', 'SRV1') },
	{ id: 'host', label: 'Host', category: 'network', kind: 'node', preview: iconPreview('host', 'PC1') },
	{ id: 'cloud', label: 'Cloud', category: 'network', kind: 'node', preview: iconPreview('cloud', 'NET1') },
	{ id: 'box', label: 'Box', category: 'network', kind: 'node', preview: iconPreview('box', 'BOX1') },
	{ id: 'database', label: 'Database', category: 'network', kind: 'node', preview: iconPreview('database', 'DB1') },
	{ id: 'laptop', label: 'Laptop', category: 'network', kind: 'node', preview: iconPreview('laptop', 'LAP1') },
	{ id: 'mobile', label: 'Phone', category: 'network', kind: 'node', preview: iconPreview('mobile', 'MOB1') },
	{ id: 'printer', label: 'Printer', category: 'network', kind: 'node', preview: iconPreview('printer', 'PRN1') },
	{ id: 'ap', label: 'Access point', category: 'network', kind: 'node', preview: iconPreview('ap', 'AP1') },
	{ id: 'internet', label: 'Internet', category: 'network', kind: 'node', preview: iconPreview('internet', 'INT1') },
	{ id: 'modem', label: 'Modem', category: 'network', kind: 'node', preview: iconPreview('modem', 'MDM1') },
	{ id: 'vpn', label: 'VPN', category: 'network', kind: 'node', preview: iconPreview('vpn', 'VPN1') },
	{ id: 'monitor', label: 'Monitor', category: 'network', kind: 'node', preview: iconPreview('monitor', 'MON1') },
	{ id: 'resistor', label: 'Resistor', category: 'electrical', kind: 'node', preview: iconPreview('resistor', 'R1') },
	{ id: 'reszig', label: 'Resistor (US)', category: 'electrical', kind: 'node', preview: iconPreview('reszig', 'R2') },
	{ id: 'capacitor', label: 'Capacitor', category: 'electrical', kind: 'node', preview: iconPreview('capacitor', 'C1') },
	{ id: 'ecap', label: 'Capacitor (polar)', category: 'electrical', kind: 'node', preview: iconPreview('ecap', 'C2') },
	{ id: 'inductor', label: 'Inductor', category: 'electrical', kind: 'node', preview: iconPreview('inductor', 'L1') },
	{ id: 'transformer', label: 'Transformer', category: 'electrical', kind: 'node', preview: iconPreview('transformer', 'T1') },
	{ id: 'diode', label: 'Diode', category: 'electrical', kind: 'node', preview: iconPreview('diode', 'D1') },
	{ id: 'led', label: 'LED', category: 'electrical', kind: 'node', preview: iconPreview('led', 'LED1') },
	{ id: 'battery', label: 'Battery', category: 'electrical', kind: 'node', preview: iconPreview('battery', 'BT1') },
	{ id: 'ground', label: 'Ground', category: 'electrical', kind: 'node', preview: iconPreview('ground', 'GND') },
	{ id: 'acsource', label: 'AC source', category: 'electrical', kind: 'node', preview: iconPreview('acsource', 'V1') },
	{ id: 'vsource', label: 'DC source', category: 'electrical', kind: 'node', preview: iconPreview('vsource', 'V2') },
	{ id: 'isource', label: 'Current source', category: 'electrical', kind: 'node', preview: iconPreview('isource', 'I1') },
	{ id: 'spst', label: 'Switch', category: 'electrical', kind: 'node', preview: iconPreview('spst', 'S1') },
	{ id: 'npn', label: 'BJT (NPN)', category: 'electrical', kind: 'node', preview: iconPreview('npn', 'Q1') },
	{ id: 'nmos', label: 'MOSFET (N)', category: 'electrical', kind: 'node', preview: iconPreview('nmos', 'Q2') },
	{ id: 'opamp', label: 'Op-amp', category: 'electrical', kind: 'node', preview: iconPreview('opamp', 'U1') },
	{ id: 'andgate', label: 'AND gate', category: 'electrical', kind: 'node', preview: iconPreview('andgate', 'U2') },
	{ id: 'orgate', label: 'OR gate', category: 'electrical', kind: 'node', preview: iconPreview('orgate', 'U3') },
	{ id: 'notgate', label: 'NOT gate', category: 'electrical', kind: 'node', preview: iconPreview('notgate', 'U4') },
	{ id: 'nandgate', label: 'NAND gate', category: 'electrical', kind: 'node', preview: iconPreview('nandgate', 'U5') },
	{ id: 'xorgate', label: 'XOR gate', category: 'electrical', kind: 'node', preview: iconPreview('xorgate', 'U6') },
	{ id: 'chip', label: 'IC chip', category: 'electrical', kind: 'node', preview: iconPreview('chip', 'IC1') },
	{ id: 'motor', label: 'Motor', category: 'electrical', kind: 'node', preview: iconPreview('motor', 'M1') },
	{ id: 'rect', label: 'Rectangle', category: 'basic', kind: 'node', preview: '\\node[brect] (x) at (0,0) {};' },
	{ id: 'circle', label: 'Circle', category: 'basic', kind: 'node', preview: '\\node[bcirc] (x) at (0,0) {};' },
	{ id: 'diamond', label: 'Diamond', category: 'basic', kind: 'node', preview: '\\node[bdiamond] (x) at (0,0) {};' },
	{ id: 'arrow', label: 'Arrow', category: 'basic', kind: 'node', preview: '\\draw[-latex, thick] (-7.5mm,0) -- (7.5mm,0);' },
	{ id: 'bentarrow', label: 'Bent arrow', category: 'basic', kind: 'node', preview: '\\draw[-latex, thick, rounded corners=1mm] (-7.5mm,-3mm) |- (7.5mm,3mm);' },
	{ id: 'text', label: 'Text', category: 'basic', kind: 'node', preview: '\\node[font=\\small] (x) at (0,0) {Text};' },
];

/** The full TikZ block content used to render one library item's preview. */
export function libraryPreviewSource(preview: string): string {
	return [LIBRARY_HEADER, STYLE_HEADER, `  ${preview}`, '\\end{tikzpicture}'].join('\n');
}

/** Inverse of escapeLatex (for parsing user-edited source back to labels). */
export function unescapeLatex(s: string): string {
	return s
		.replace(/\\textbackslash\{\}/g, '\u0001')
		// LaTeX hard line break → model newline. Runs AFTER the backslash
		// sentinel so user-typed `\` (exported as \textbackslash{}) is safe.
		.replace(/\\\\/g, '\n')
		.replace(/\\textasciitilde\{\}/g, '~')
		.replace(/\\textasciicircum\{\}/g, '^')
		.replace(/\\([%&#_${}])/g, '$1')
		.replace(/\u0001/g, '\\');
}

const PIC_TO_TYPE: Record<string, CanvasNodeType> = {
	router: 'router', switch: 'switch', firewall: 'firewall', server: 'server', host: 'host',
	cloudicon: 'cloud', boxicon: 'box', database: 'database', laptop: 'laptop', mobile: 'mobile',
	printer: 'printer', wifiap: 'ap', globe: 'internet', modem: 'modem', padlock: 'vpn',
	monitor: 'monitor', resistor: 'resistor', reszig: 'reszig', capacitor: 'capacitor', ecap: 'ecap',
	inductor: 'inductor', transformer: 'transformer', diode: 'diode', led: 'led', battery: 'battery',
	ground: 'ground', acsource: 'acsource', vsource: 'vsource', isource: 'isource', spst: 'spst',
	npn: 'npn', nmos: 'nmos', opamp: 'opamp', andgate: 'andgate', orgate: 'orgate',
	notgate: 'notgate', nandgate: 'nandgate', xorgate: 'xorgate', chip: 'chip', motor: 'motor',
	axes: 'axes', mass: 'mass', pulley: 'pulley', spring: 'spring', pendulum: 'pendulum',
	incline: 'incline', projectile: 'projectile', wave: 'wave', lensconvex: 'lensconvex',
	lensconcave: 'lensconcave', prism: 'prism', mirror: 'mirror', atom: 'atom', orbit: 'orbit',
	dipole: 'dipole', monopole: 'monopole', loop: 'loop', patch: 'patch', horn: 'horn', dish: 'dish',
	yagi: 'yagi', array: 'array', lensant: 'lensant', waveguide: 'waveguide', coax: 'coax',
	emwave: 'emwave', pattern: 'pattern',
};

const LEGACY_STYLE_TO_TYPE: Record<string, CanvasNodeType> = {
	router: 'router', switch: 'switch', firewall: 'firewall', server: 'server',
	host: 'host', cloud: 'cloud', box: 'box',
	brect: 'rect', bcirc: 'circle', bdiamond: 'diamond',
};

// One level of brace nesting: escaped `\{ … \}` pairs (user labels) AND bare
// `{…}` groups — generated bodies carry the latter (`\underline{…}` wraps,
// `$$\frac{a}{b}$$` math has them). Without the bare-group alternative the
// capture regexes simply fail on those bodies and the snippet never parses.
const BRACED = '((?:[^{}]|\\{[^{}]*\\}|{[^{}]*})*)';

/** Style fields recovered from a snippet body (absent key = default). */
export interface ParsedStyle {
	innerSep?: number;
	minW?: number;
	minH?: number;
	/** v0.9.6: shape dimensions in cm (minimum width/height=Ncm on shapes). */
	widthCm?: number;
	heightCm?: number;
	align?: 'center' | 'left' | 'right';
	fontWeight?: 'normal' | 'bold' | 'italic' | 'bolditalic';
	underline?: boolean;
	textColor?: string;
	fontFamily?: string;
	fontSize?: number | string;
	/** v0.8.5: recovered from `rounded corners=…mm` (rect/text bodies). */
	cornerRadius?: number;
	/** v0.9.0: outside-label placement — recovered from a `label=pos:{…}` option
	 *  (shapes/text/icons) or a midway placement token on strokes. */
	labelPos?: 'above' | 'below' | 'left' | 'right';
	/** Bug-hunt cycle 4 (B10/B13): style overrides the source round-trip used
	 *  to drop. Recovered from `fill=`/`draw=` (via the document's own
	 *  \definecolor palette) or from a variant pic name; absent = default. */
	fillColor?: string;
	strokeColor?: string;
	lineWidth?: number;
	/** Graphic Styles (v0.8.4) round-trip recovery — see CanvasEdge/CanvasNode. */
	lineStyle?: 'solid' | 'dashed' | 'dotted' | 'dashdot';
	lineCap?: 'butt' | 'round';
	lineJoin?: 'miter' | 'round';
	opacity?: number;
	startArrow?: ArrowTipStyle;
	endArrow?: ArrowTipStyle;
	startArrowW?: number;
	endArrowW?: number;
}

// The style keys, in model order — consumed by canvasView.js (bundled together) to walk inspector style options.
export const STYLE_KEYS: Array<keyof ParsedStyle> = ['innerSep', 'minW', 'minH', 'widthCm', 'heightCm', 'cornerRadius', 'align', 'fontWeight', 'underline', 'textColor', 'fontFamily', 'fontSize',
	// Cycle-4 style overrides + Graphic Styles (v0.8.4): a snippet edit applies
	// or clears these too, so the textarea stays the source of truth for them.
	'fillColor', 'strokeColor', 'lineWidth', 'lineStyle', 'lineCap', 'lineJoin', 'opacity',
	'startArrow', 'endArrow', 'startArrowW', 'endArrowW',
	// v0.9.0: label placement survives snippet edits / reopen like every other field.
	'labelPos'];

/** Extracts the Inspector v2 options from one node-option list.
 *  `colorMap` (name → CSS hex, built from the document's \definecolor lines)
 *  lets cycle-4 recovery translate generated colour names back to hex; without
 *  it, fill/draw overrides are left unrecovered rather than guessed. */
function parseStyleOptions(opts: string, colorMap?: Record<string, string>): ParsedStyle {
	const style: ParsedStyle = {};
	const sep = /inner sep=([\d.]+)mm/.exec(opts);
	if (sep) style.innerSep = parseFloat(sep[1]);
	const mw = /minimum width=([\d.]+)mm/.exec(opts);
	if (mw) style.minW = parseFloat(mw[1]);
	// `text width=` is the text-box wrapping width — it maps back to minW so a
	// round-trip keeps the box dimensions (the export writes one or the other).
	const tw = /text width=([\d.]+)mm/.exec(opts);
	if (tw) style.minW = parseFloat(tw[1]);
	const mh = /minimum height=([\d.]+)mm/.exec(opts);
	if (mh) style.minH = parseFloat(mh[1]);
	// v0.9.6: shape dimensions in cm — the export writes minimum width/height=Ncm
	// for rect/circle/diamond instead of a scope scale (stroke width stays fixed).
	const wcm = /minimum width=([\d.]+)cm/.exec(opts);
	if (wcm) style.widthCm = parseFloat(wcm[1]);
	const hcm = /minimum height=([\d.]+)cm/.exec(opts);
	if (hcm) style.heightCm = parseFloat(hcm[1]);
	const al = /align=(center|left|right)/.exec(opts);
	if (al && al[1] !== 'center') style.align = al[1] as 'left' | 'right';
	// The font value is a LaTeX switch sequence, e.g. `\sffamily\Large\bfseries`
	// (older exports are just `\small` / `\bfseries\small`) — decompose it.
	// v0.9.1: the capture tolerates brace groups so `\fontsize{N}{M}` survives
	// (the old control-word-only capture stopped at the first `{`).
	const fv = /font=((?:\\[a-zA-Z]+(?:\{[^{}]*\})*)+)/.exec(opts);
	if (fv) {
		const v = fv[1];
		// v0.8.5: B and I are independent — a sequence carrying both switches
		// recovers as 'bolditalic' instead of losing one of them.
		const hasB = /\\bfseries/.test(v), hasI = /\\itshape/.test(v);
		if (hasB && hasI) style.fontWeight = 'bolditalic';
		else if (hasB) style.fontWeight = 'bold';
		else if (hasI) style.fontWeight = 'italic';
		if (/\\rmfamily/.test(v)) style.fontFamily = 'rmfamily';
		else if (/\\sffamily/.test(v)) style.fontFamily = 'sffamily';
		else if (/\\ttfamily/.test(v)) style.fontFamily = 'ttfamily';
		// small/scriptsize are the label BASE sizes, not user choices — a user
		// size is one of the larger commands. The v0.8.5 tiers (normalsize/
		// LARGE/Huge) recover too; \LARGE and \Large are case-distinct so the
		// tests cannot collide.
		// v0.9.1: sizes are points now — `\fontsize{N}{M}` reads back as N, and a
		// legacy size command is mapped to the same point value so a round-trip
		// through the parser upgrades an old document instead of freezing it.
		const fszM = /\\fontsize\{([\d.]+)\}\{[\d.]+\}/.exec(v);
		if (fszM) {
			// v0.9.5: base sizes are emitted as explicit \fontsize now (8.25 label /
			// 6.75 edge / 10.5 math) — a value equal to one of them is the BASE, not a
			// user choice: stamping it as fontSize would put an explicit size on
			// every parsed node and break the round-trip of untouched documents.
			const fpt = parseFloat(fszM[1]);
			const isBase = Object.keys(BASE_PT).some((k) => Math.abs(BASE_PT[k] - fpt) < 0.01);
			if (!isBase) style.fontSize = fpt;
		}
		else {
			// The base switch (\small) is what every generated label already
			// carries — mapping it would stamp a fontSize onto every parsed node.
			// Only an EXPLICIT larger tier upgrades one. (Trade-off: a hand-written
			// `font=\small` on a stroke, whose base is \scriptsize, reads back as
			// the base — visually one step, and canvas can still set 7.5 numerically.)
			for (const legacy of Object.keys(FONT_PT_LEGACY)) {
				if (legacy === 'small') continue;
				if (v.includes('\\' + legacy)) { style.fontSize = FONT_PT_LEGACY[legacy]; break; }
			}
		}
	}
	// v0.8.5: `[\w]+` so generated hex colour names (tk…) survive the capture;
	// a name the document \definecolor'd maps back to its hex via colorMap —
	// built-in names (red, blue, …) are not in the map and pass through.
	const tc = /(^|,)\s*text=([\w]+)/.exec(opts);
	if (tc) style.textColor = (colorMap && colorMap[tc[2]]) || tc[2];
	// Bug-hunt cycle 4 (B10): fill/stroke/line-width overrides. Only colours the
	// document itself \definecolor'd are translated back — a hand-written
	// `fill=red` is left alone rather than mis-mapped.
	// v0.8.10: explicit no-fill round-trips as the 'none' sentinel.
	if (/(^|,)\s*fill=none\b/.exec(opts)) style.fillColor = 'none';
	if (colorMap) {
		const fc = /(^|,)\s*fill=([\w]+)/.exec(opts);
		if (fc && colorMap[fc[2]] && fc[2] !== 'none') style.fillColor = colorMap[fc[2]];
		const dc = /(^|,)\s*draw=([\w]+)/.exec(opts);
		if (dc && colorMap[dc[2]]) style.strokeColor = colorMap[dc[2]];
	}
	// v0.9.0 label placement: outside labels ship as `label=pos:{…}` on the body
	// node; stroke midway labels carry a bare direction token after `midway`.
	// The pair form (`above left`, legacy bentarrow) is deliberately NOT matched —
	// it predates labelPos and must keep parsing as auto.
	const lpM = /label=(above|below|left|right):/.exec(opts);
	if (lpM) style.labelPos = lpM[1] as ParsedStyle['labelPos'];
	else {
		// Stroke midway tokens: 'above' IS the stroke default, so recovering it
		// would pin every auto-placed stroke label with an explicit field and
		// break model-equality round-trips (tikzGen.test.ts). The other three
		// directions are real choices and recover.
		const mwM = /midway\s*,\s*(above|below|left|right)(?=\s*(?:,|$))/.exec(opts);
		if (mwM && mwM[1] !== 'above') style.labelPos = mwM[1] as ParsedStyle['labelPos'];
	}
	const lw = /line width=([\d.]+)pt/.exec(opts);
	if (lw) style.lineWidth = parseFloat(lw[1]);
	// v0.8.5: corner radius round-trip (rect/text bodies).
	const rcM = /,\s*rounded corners=([\d.]+)mm\b/.exec(opts);
	if (rcM) style.cornerRadius = parseFloat(rcM[1]);
	// Graphic Styles (v0.8.4): dash pattern, cap/join, transparency. 'dash dot'
	// is tested first so the three patterns stay mutually exclusive.
	if (/,\s*dash dot\b/.test(opts)) style.lineStyle = 'dashdot';
	else if (/,\s*dotted\b/.test(opts)) style.lineStyle = 'dotted';
	else if (/,\s*dashed\b/.test(opts)) style.lineStyle = 'dashed';
	const capM = /,\s*line cap=(butt|round)\b/.exec(opts);
	if (capM) style.lineCap = capM[1] as 'butt' | 'round';
	const joinM = /,\s*line join=(miter|round)\b/.exec(opts);
	if (joinM) style.lineJoin = joinM[1] as 'miter' | 'round';
	const opM = /,\s*draw opacity=([\d.]+)/.exec(opts);
	if (opM) style.opacity = Math.round((1 - parseFloat(opM[1])) * 100);
	return style;
}

function withStyle(style: ParsedStyle): ParsedStyle | undefined {
	return Object.keys(style).length ? style : undefined;
}

/**
 * arrows.meta tip option as nodeTipPrefix emits it — `{S}-{E}`, `{S}-` or
 * `-{E}` (length-only brackets keep the option comma-free). Non-capturing so
 * the stroke regexes below keep their group numbering.
 */
const META_TIP = String.raw`\{\w+(?:\[length=[\d.]+mm\])?\}(?:-\{\w+(?:\[length=[\d.]+mm\])?\}|-)` + String.raw`|-\{\w+(?:\[length=[\d.]+mm\])?\}`;

/** Copy recovered tips (parseTipPair) into a ParsedStyle — undefined fields
 *  stay absent so the model keeps its minimal shape. */
function assignTips(tips: { start?: ArrowTipStyle; end?: ArrowTipStyle; startW?: number; endW?: number } | null, style: ParsedStyle): void {
	if (!tips) return;
	if (tips.start !== undefined) style.startArrow = tips.start;
	if (tips.end !== undefined) style.endArrow = tips.end;
	if (tips.startW !== undefined) style.startArrowW = tips.startW;
	if (tips.endW !== undefined) style.endArrowW = tips.endW;
}

/**
 * Label body from a snippet: strips a generated `\underline{…}` wrapper back
 * into the style flag (the model stores underline separately, so the wrapper
 * must not remain in the label text), then unescapes the inner text. `style`
 * receives `underline: true` when the wrapper was present.
 */
function parseBodyLabel(raw: string | undefined, style: ParsedStyle): string {
	if (!raw) return '';
	const m = /^\\underline\{((?:[^{}]|\\[\{\}]|{[^{}]*})*)\}$/.exec(raw.trim());
	if (m) {
		style.underline = true;
		return unescapeLatex(m[1]);
	}
	const out = unescapeLatex(raw);
	// v0.9.2 round-trip: the exporter folds display math to inline `$…$`
	// (display `$$` dies under the standalone wrapper), so restore the model's
	// `$$…$$` contract here — otherwise a re-imported equation would lose its
	// math identity and render as escaped literal text on the canvas.
	const t = out.trim();
	if (/^\$(?!\$)[^$]+\$$/.test(t)) return `$$${t.slice(1, -1)}$$`;
	return out;
}

/**
 * Decomposes one element's TikZ body (the content of its scope) back into
 * the canvas-facing (type, label[, style]) triple — the inverse of
 * nodeSnippet. Returns null when the body is not one of the known shapes
 * (caller may then treat it as a raw snippet override).
 */
export function parseElementSnippet(body: string, colorMap?: Record<string, string>): { type: CanvasNodeType; label: string; style?: ParsedStyle; pts?: [number, number][] } | null {
	const picM = /\\pic at \(0,0\) \{(\w+)\};/.exec(body);
	if (picM) {
		let type: CanvasNodeType | undefined = PIC_TO_TYPE[picM[1]];
		// Bug-hunt cycle 4 (B13): style-override variant pics — the NAME itself
		// (`routerv_tkff0000_def_l2_5`) encodes type + fill/stroke/width. These
		// used to fall through to the snippet-override path, so every source
		// commit silently turned styled network icons into opaque snippets.
		const variantStyle: ParsedStyle = {};
		if (!type) {
			const varM = /^([a-z]+)v_(tk[0-9a-f]{6}|def)_(tk[0-9a-f]{6}|def)_(l[\d_]+|w0)$/.exec(picM[1]);
			if (varM && ICON_PICS[varM[1] as CanvasNodeType]) {
				type = varM[1] as CanvasNodeType;
				if (varM[2] !== 'def') variantStyle.fillColor = '#' + varM[2].slice(2);
				if (varM[3] !== 'def') variantStyle.strokeColor = '#' + varM[3].slice(2);
				if (varM[4] !== 'w0') variantStyle.lineWidth = parseFloat(varM[4].slice(1).replace(/_/g, '.'));
			}
		}
		if (type) {
			const carrierM = /\\node\[([^\]]*)\] \([\w-]+\) at \(0,0\) \{\};/.exec(body);
			const labM = new RegExp(`\\\\node\\[([^\\]]*)\\] at \\(\\s*0\\s*,\\s*[-\\d.]+mm\\s*\\) \\{${BRACED}\\};`).exec(body);
			const style: ParsedStyle = Object.assign({}, variantStyle);
			if (carrierM) Object.assign(style, parseStyleOptions(carrierM[1], colorMap));
			if (labM) Object.assign(style, parseStyleOptions(labM[1], colorMap));
			// v0.9.0: an explicitly placed icon label rides on the carrier —
			// recover its text from there instead of the below-node.
			const optLab = carrierM && style.labelPos ? labelFromOpt(carrierM[1]) : null;
			// The carrier always carries minimum width/height; values equal to
			// this icon's defaults are the generated default → unset.
			const def = ICON_PICS[type]!;
			if (style.minW === def.w) delete style.minW;
			if (style.minH === def.h) delete style.minH;
			return { type, label: optLab !== null ? optLab : parseBodyLabel(labM ? labM[2] : undefined, style), style: withStyle(style) };
		}
	}
	// Imported-SVG element (phase 9): either an embedded \includegraphics
	// carrier (9b — the icon rasterized to PNG by the render pipeline) or the
	// legacy dashed placeholder box, each with a gray scriptsize label below.
	// Recognized so a source round-trip keeps the element an image (the view
	// re-attaches imageId from the live model by node id).
	// `inner sep=0` is optional in the pattern: handwritten sources may omit it,
	// generated ones always carry it (without it TikZ's default inner sep pushes
	// edge clipping ~1mm outside the carrier box).
	const embM = /\\node\[transform shape,(?: inner sep=[^,\]]*,)? minimum width=([\d.]+)mm, minimum height=([\d.]+)mm\] \(([\w-]+)\) at \(0,0\) \{\\includegraphics\[[^\]]*\]\{tikzimg_[\w.-]+\.png\}\};/.exec(body);
	const imgM = embM ? null : /\\node\[draw, dashed, transform shape,(?: inner sep=[^,\]]*,)? minimum width=([\d.]+)mm, minimum height=([\d.]+)mm\] \(([\w-]+)\) at \(0,0\) \{\};/.exec(body);
	const imgMatch = embM || imgM;
	if (imgMatch) {
		const style: ParsedStyle = { minW: parseFloat(imgMatch[1]), minH: parseFloat(imgMatch[2]) };
		if (style.minW === 24) delete style.minW; // generated defaults
		if (style.minH === 15) delete style.minH;
		const labM = new RegExp(`\\\\node\\[(font=[^\\]]*)\\] at \\(\\s*0\\s*,\\s*[-\\d.]+mm\\s*\\) \\{${BRACED}\\};`).exec(body);
		if (labM) Object.assign(style, parseStyleOptions(labM[1], colorMap));
		// No gray stripping: the image-label default is now plain (no color), so
		// an explicit text=gray in a hand-written source is a real choice and
		// must survive the round-trip.
		return { type: 'image', label: parseBodyLabel(labM ? labM[2] : undefined, style), style: withStyle(style) };
	}
	const nodeM = new RegExp(`\\\\node\\[([^\\]]*)\\] \\(([\\w-]+)\\) at \\(0,0\\) \\{${BRACED}\\};`).exec(body);
	if (nodeM) {
		const firstOpt = nodeM[1].split(',')[0].trim();
		let type: CanvasNodeType | null = LEGACY_STYLE_TO_TYPE[firstOpt] || null;
		// A font-first node is a free-standing text element (shape bodies start
		// with their style key). The font value may compose family/size/weight.
		if (!type && /^font=\\/.test(firstOpt)) type = 'text';
		if (!type) return null;
		const style = parseStyleOptions(nodeM[1], colorMap);
		// v0.9.0: empty body + `label=pos:{…}` option = an outside-placed label.
		const optLabN = labelFromOpt(nodeM[1]);
		return { type, label: optLabN !== null ? optLabN : parseBodyLabel(nodeM[3], style), style: withStyle(style) };
	}
	const strokeLab = new RegExp(`node\\[([^\\]]*)\\] \\{${BRACED}\\};`);
	// Bug-hunt cycle 4 (B10): every stroke pattern below tolerates the extra
	// `draw=`/`line width=` options styleOverrideOpts appends — they used to be
	// matched literally (`\draw[thick]`), so any recoloured/resized stroke fell
	// through to the snippet-override path and lost its identity on reparse.
	// Graphic Styles (v0.8.4): the tip prefix is `-latex` OR an explicit meta
	// pair — recovered into startArrow/endArrow below. (An arrow whose styles
	// are BOTH none emits a bare `\draw[thick…]`, which re-parses as a line —
	// semantically exactly what it is.)
	const legacyArrowM = new RegExp(`\\\\draw\\[(?:-latex|${META_TIP}), thick((?:,\\s*[^\\]]*)?)\\] \\(-7\\.5mm,0\\) -- \\(7\\.5mm,0\\)`).exec(body);
	if (legacyArrowM) {
		const labM = strokeLab.exec(body);
		const style: ParsedStyle = labM ? parseStyleOptions(labM[1], colorMap) : {};
		Object.assign(style, parseStyleOptions(legacyArrowM[1], colorMap));
		assignTips(parseTipPair(legacyArrowM[0]), style);
		return { type: 'arrow', label: parseBodyLabel(labM ? labM[2] : undefined, style), style: withStyle(style) };
	}
	// Drawn strokes (phase 8b): free endpoints in cm relative to the element
	// origin — the inverse of the nodeSnippet forms above. The legacy fixed
	// arrow uses mm units, so it never matches these bare-number patterns.
	const dArrow = new RegExp(`\\\\draw\\[(?:-latex|${META_TIP}), thick((?:,\\s*[^\\]]*)?)\\] \\(([-\\d.]+),([-\\d.]+)\\) -- \\(([-\\d.]+),([-\\d.]+)\\)`).exec(body);
	if (dArrow) {
		const labM = strokeLab.exec(body);
		const style: ParsedStyle = labM ? parseStyleOptions(labM[1], colorMap) : {};
		Object.assign(style, parseStyleOptions(dArrow[1], colorMap));
		assignTips(parseTipPair(dArrow[0]), style);
		return {
			type: 'arrow', label: parseBodyLabel(labM ? labM[2] : undefined, style),
			style: withStyle(style),
			pts: [[parseFloat(dArrow[2]), parseFloat(dArrow[3])], [parseFloat(dArrow[4]), parseFloat(dArrow[5])]],
		};
	}
	const lineM = /\\draw\[thick((?:,\s*[^\]]*)?)\] \(([-\d.]+),([-\d.]+)\) -- \(([-\d.]+),([-\d.]+)\)/.exec(body);
	if (lineM) {
		const labM = strokeLab.exec(body);
		const style: ParsedStyle = labM ? parseStyleOptions(labM[1], colorMap) : {};
		Object.assign(style, parseStyleOptions(lineM[1], colorMap));
		return {
			type: 'line', label: parseBodyLabel(labM ? labM[2] : undefined, style),
			style: withStyle(style),
			pts: [[parseFloat(lineM[2]), parseFloat(lineM[3])], [parseFloat(lineM[4]), parseFloat(lineM[5])]],
		};
	}
	const curveM = /\\draw\[thick((?:,\s*[^\]]*)?)\] \(([-\d.]+),([-\d.]+)\) .. controls \(([-\d.]+),([-\d.]+)\) and \(([-\d.]+),([-\d.]+)\) .. \(([-\d.]+),([-\d.]+)\)/.exec(body);
	if (curveM) {
		const labM = strokeLab.exec(body);
		const style: ParsedStyle = labM ? parseStyleOptions(labM[1], colorMap) : {};
		Object.assign(style, parseStyleOptions(curveM[1], colorMap));
		return {
			type: 'curve', label: parseBodyLabel(labM ? labM[2] : undefined, style),
			style: withStyle(style),
			pts: [[parseFloat(curveM[2]), parseFloat(curveM[3])], [parseFloat(curveM[4]), parseFloat(curveM[5])],
				[parseFloat(curveM[6]), parseFloat(curveM[7])], [parseFloat(curveM[8]), parseFloat(curveM[9])]],
		};
	}
	// Freehand ink (v0.4.0): the smooth-plot form nodeSnippet emits — every
	// coordinate pair recovered as the polyline pts.
	const inkM = /\\draw\[thick((?:,\s*[^\]]*)?)\] plot\[smooth, tension=0\.5\] coordinates \{((?:\([-,\d.]+\)\s*)+)\}/.exec(body);
	if (inkM) {
		const labM = strokeLab.exec(body);
		const style: ParsedStyle = labM ? parseStyleOptions(labM[1], colorMap) : {};
		Object.assign(style, parseStyleOptions(inkM[1], colorMap));
		const pts: [number, number][] = [];
		const pairRe = /\(([-\d.]+),([-\d.]+)\)/g;
		let pm: RegExpExecArray | null;
		while ((pm = pairRe.exec(inkM[2]))) pts.push([parseFloat(pm[1]), parseFloat(pm[2])]);
		if (pts.length >= 2) {
			return { type: 'ink', label: parseBodyLabel(labM ? labM[2] : undefined, style), style: withStyle(style), pts };
		}
	}
	const bentM = new RegExp(`\\\\draw\\[(?:-latex|${META_TIP}), thick((?:,\\s*[^\\]]*)?), rounded corners=1mm\\]`).exec(body);
	if (bentM) {
		const labM = strokeLab.exec(body);
		const style: ParsedStyle = labM ? parseStyleOptions(labM[1], colorMap) : {};
		Object.assign(style, parseStyleOptions(bentM[1], colorMap));
		assignTips(parseTipPair(bentM[0]), style);
		return { type: 'bentarrow', label: parseBodyLabel(labM ? labM[2] : undefined, style), style: withStyle(style) };
	}
	return null;
}

function parseScopeNode(opts: string, body: string, colorMap?: Record<string, string>): CanvasNode | null {
	const shift = new RegExp(`shift=\\{\\(([-\\d.]+),([-\\d.]+)\\)\\}`).exec(opts);
	if (!shift) return null;
	const idM = /\\node\[[^\]]*\] \(([\w-]+)\) at \(0,0\)/.exec(body) || /\\coordinate \(([\w-]+)\) at \(0,0\);/.exec(body);
	if (!idM) return null;

	const parsed = parseElementSnippet(body, colorMap);
	const type: CanvasNodeType = parsed ? parsed.type : 'box';
	const label = parsed ? parsed.label : '';
	// Unknown but element-shaped body: keep it as a raw snippet override so
	// hand-written customizations round-trip (re-indented one level per line,
	// since the scope body carries the export's indentation).
	const snippetOverride = parsed
		? undefined
		: body.split('\n').map((l) => l.trim()).filter((l) => l.length > 0).join('\n');

	const node: CanvasNode = {
		id: idM[1], type,
		x: parseFloat(shift[1]), y: parseFloat(shift[2]),
		label,
	};
	if (snippetOverride) node.snippet = snippetOverride;
	if (parsed && parsed.style) {
		const s = parsed.style;
		if (s.innerSep !== undefined) node.innerSep = s.innerSep;
		if (s.minW !== undefined) node.minW = s.minW;
		if (s.minH !== undefined) node.minH = s.minH;
		// v0.8.5: corner radius rides the round-trip like the other body options.
		if (s.cornerRadius !== undefined) node.cornerRadius = s.cornerRadius;
		if (s.align !== undefined) node.align = s.align;
		if (s.fontWeight !== undefined) node.fontWeight = s.fontWeight;
		if (s.textColor !== undefined) node.textColor = s.textColor;
		if (s.fontFamily !== undefined) node.fontFamily = s.fontFamily;
		if (s.fontSize !== undefined) node.fontSize = s.fontSize;
		// v0.9.0: outside-label placement rides the round-trip like every other field.
		if (s.labelPos !== undefined) node.labelPos = s.labelPos;
		// Bug-hunt cycle 4 (B10/B13): style overrides survive the round-trip.
		if (s.fillColor !== undefined) node.fillColor = s.fillColor;
		if (s.strokeColor !== undefined) node.strokeColor = s.strokeColor;
		if (s.lineWidth !== undefined) node.lineWidth = s.lineWidth;
		// Graphic Styles (v0.8.4): pattern/cap/join/transparency + explicit tips.
		if (s.lineStyle !== undefined) node.lineStyle = s.lineStyle;
		if (s.lineCap !== undefined) node.lineCap = s.lineCap;
		if (s.lineJoin !== undefined) node.lineJoin = s.lineJoin;
		if (s.opacity !== undefined) node.opacity = s.opacity;
		if (s.startArrow !== undefined) node.startArrow = s.startArrow;
		if (s.endArrow !== undefined) node.endArrow = s.endArrow;
		if (s.startArrowW !== undefined) node.startArrowW = s.startArrowW;
		if (s.endArrowW !== undefined) node.endArrowW = s.endArrowW;
	}
	// Bug-hunt cycle 4 (B9): group membership rides along as a compile-invisible
	// LaTeX comment after \begin{scope} (generateTikz emits it), so a source
	// commit no longer silently dissolves every group in the figure.
	const grp = /%\s*tikz-group:([\w-]+)/.exec(body);
	if (grp) node.group = grp[1];
	if (parsed && parsed.pts) node.pts = parsed.pts;
	const sc = /(?<![xy])scale=\{([-\d.]+)\}/.exec(opts);
	const xs = /xscale=\{([-\d.]+)\}/.exec(opts);
	const ys = /yscale=\{([-\d.]+)\}/.exec(opts);
	const rot = /rotate=\{([-\d.]+)\}/.exec(opts);
	const sx = xs ? parseFloat(xs[1]) : sc ? parseFloat(sc[1]) : 1;
	const sy = ys ? parseFloat(ys[1]) : sc ? parseFloat(sc[1]) : 1;
	if (sx !== 1) node.scaleX = sx;
	if (sy !== 1) node.scaleY = sy;
	if (rot && parseFloat(rot[1]) !== 0) node.rotation = parseFloat(rot[1]);
	return node;
}

/**
 * Parses TikZ block content in the canvas-generated format back into a
 * canvas model — the inverse of generateTikz, used when the user edits the
 * Source panel by hand. Tolerant: unparseable scopes are skipped; edges
 * referencing unknown nodes are dropped. Returns null when the content has
 * no scopes at all (i.e. it is not a canvas-generated diagram).
 */
export function parseCanvasSource(source: string): CanvasModel | null {
	const nodes: CanvasNode[] = [];
	const edges: CanvasEdge[] = [];
	let scopes = 0;

	// Bug-hunt cycle 4 (B8/B10): the document's own \definecolor palette maps
	// generated colour names (tk…) back to CSS hex for edge/node colour recovery.
	const colorMap: Record<string, string> = {};
	const defRe = /\\definecolor\{(\w+)\}\{HTML\}\{([0-9A-Fa-f]{6})\}/g;
	let dm: RegExpExecArray | null;
	// Lowercase normalization: \definecolor emits upper-case hex, customColorName
	// lower-cases — restoring lowercase keeps round-trips deterministic.
	while ((dm = defRe.exec(source))) colorMap[dm[1]] = '#' + dm[2].toLowerCase();

	const scopeRe = /\\begin\{scope\}\[([^\]]*)\]([\s\S]*?)\\end\{scope\}/g;
	let m: RegExpExecArray | null;
	while ((m = scopeRe.exec(source))) {
		scopes++;
		const node = parseScopeNode(m[1], m[2], colorMap);
		if (node) nodes.push(node);
	}

	// Bug-hunt cycle 4 (B8): tolerant edge options. generateTikz appends dash
	// pattern, arrowheads, colour and width after `link`; the old regex accepted
	// only bare [link]/[link, dashed] and SILENTLY DROPPED every styled edge on
	// a source commit (Ctrl+Enter or even blur). The option list is recovered
	// back into lineStyle/arrow/color/width below.
	// v0.8.6: routed links changed the path shape (elbow `|-`, zigzag numeric
	// bends, curve `.. controls ..`), so the WHOLE path after the option list is
	// captured and decomposed below instead of assuming `(from) -- (to)`.
	// v0.9.10: port-anchored endpoints carry an option prefix —
	// `([xshift=5.5mm,yshift=0mm]n0.center)` — so the first coordinate group
	// accepts any non-`)` content; nodeRef() strips the prefix back to the id.
	const edgeRe = new RegExp(`\\\\draw\\[(link[\\s\\S]*?)\\]\\s*(\\([^)]*\\)[\\s\\S]*?)(?:\\s*node\\[[^\\]]*\\]\\s*\\{${BRACED}\\})?\\s*;`, 'g');
	while ((m = edgeRe.exec(source))) {
		// v0.8.4: the option list can now contain arrows.meta tip pairs with
		// bracketed length options, so the capture is lazy up to the
		// `] (from) -- (to)` anchor instead of a bracket-free character class.
		const opts = (m[1] || '').replace(/^link/, '');
		const pathPart = m[2] || '';
		const coords = (pathPart.match(/\(([^)]*)\)/g) || []).map((s) => s.slice(1, -1).trim());
		if (coords.length < 2) continue; // defensive: never emit a half edge
		// Port-anchored endpoints: strip the `[xshift=..,yshift=..]` option prefix
		// and the `.center` anchor back to the bare node id.
		const nodeRef = (c: string): string => c.replace(/^\[[^\]]*\]\s*/, '').replace(/\.center$/, '').trim();
		const NUMC = /^-?[\d.]+,\s*-?[\d.]+$/;
		let route: 'straight' | 'elbow' | 'zigzag' | 'curve' = 'straight';
		if (/controls/.test(pathPart)) route = 'curve';
		else if (pathPart.replace(/--/g, '').indexOf('|') !== -1) route = 'elbow';
		else if (coords.length >= 3 && coords.slice(1, -1).some((c) => NUMC.test(c))) route = 'zigzag';
		// Legacy normalization kept: every parsed edge carries `dashed` + `label`
		// (consumers/tests expect the keys; absent lineStyle/arrow/color/width
		// stay absent = defaults).
		const edge: CanvasEdge = { from: nodeRef(coords[0]), to: nodeRef(coords[coords.length - 1]), dashed: false, label: '' };
		if (route !== 'straight') edge.route = route;
		// v0.9.11: recover the pin from the emitted shift — the endpoint form is
		// `([xshift=Xmm,yshift=Ymm]n0.center)`, and X/Y is the pin's world offset
		// from the node centre (scale + rotation folded in), so matching it
		// against ICON_PORTS gives the pin name back. Nodes are already parsed.
		const portFromCoord = (raw: string, nodeId: string): string | undefined => {
			const sm = /^\[xshift=(-?[\d.]+)mm,\s*yshift=(-?[\d.]+)mm\]/.exec(raw);
			if (!sm) return undefined;
			const node = nodes.find((n) => n.id === nodeId);
			const ports = node ? ICON_PORTS[node.type] : undefined;
			if (!node || !ports) return undefined;
			const dx = parseFloat(sm[1]), dy = parseFloat(sm[2]);
			for (const p of ports) {
				const w = portWorldCm(node, p);
				if (Math.abs((w[0] - node.x) * 10 - dx) < 0.02 && Math.abs((w[1] - node.y) * 10 - dy) < 0.02) return p.name;
			}
			return undefined;
		};
		const fp = portFromCoord(coords[0], edge.from);
		const tp = portFromCoord(coords[coords.length - 1], edge.to);
		if (fp !== undefined) edge.fromPort = fp;
		if (tp !== undefined) edge.toPort = tp;
		// Dash-dot/dotted need `lineStyle` (the legacy flag can't express it);
		// plain dashed stays `{dashed:true}` exactly as before — edgeLineStyle()
		// derives the pattern from the fallback, so round-trips stay identical.
		if (/,\s*dash dot\b/.test(opts)) edge.lineStyle = 'dashdot';
		else if (/,\s*dotted\b/.test(opts)) edge.lineStyle = 'dotted';
		else if (/,\s*dashed\b/.test(opts)) edge.dashed = true;
		// Explicit v0.8.4 tips first — they supersede the legacy arrow mirror.
		const tips = parseTipPair(opts);
		if (tips) {
			if (tips.start !== undefined) edge.startArrow = tips.start;
			if (tips.end !== undefined) edge.endArrow = tips.end;
			if (tips.startW !== undefined) edge.startArrowW = tips.startW;
			if (tips.endW !== undefined) edge.endArrowW = tips.endW;
		} else if (/,\s*<->/.test(opts)) edge.arrow = 'both';
		// `<->` first — it contains `->`, and the else-if keeps them exclusive.
		else if (/,\s*->/.test(opts)) edge.arrow = 'end';
		const cm = /,\s*draw=([\w]+)/.exec(opts);
		if (cm && colorMap[cm[1]]) edge.color = colorMap[cm[1]];
		const wm = /,\s*line width=([\d.]+)pt/.exec(opts);
		if (wm) edge.width = parseFloat(wm[1]);
		// Graphic Styles (v0.8.4): cap/join/transparency recovery.
		const capM = /,\s*line cap=(butt|round)\b/.exec(opts);
		if (capM) edge.lineCap = capM[1] as 'butt' | 'round';
		const joinM = /,\s*line join=(miter|round)\b/.exec(opts);
		if (joinM) edge.lineJoin = joinM[1] as 'miter' | 'round';
		const opM = /,\s*draw opacity=([\d.]+)/.exec(opts);
		if (opM) edge.opacity = Math.round((1 - parseFloat(opM[1])) * 100);
		// v0.8.6: the path capture took over group 2, so the label BRACED moved
		// from m[4] to m[3].
		if (m[3]) edge.label = unescapeLatex(m[3]);
		edges.push(edge);
	}

	if (scopes === 0) return null;
	const ids = new Set(nodes.map((n) => n.id));
	return { nodes, edges: edges.filter((e) => ids.has(e.from) && ids.has(e.to)) };
}
