import { describe, it, expect } from 'vitest';
import {
	parseCanvasModel,
	parseCanvasSource,
	parseElementSnippet,
	nodeSnippet,
	generateTikz,
	escapeLatex,
	unescapeLatex,
	CANVAS_MODEL_PREFIX,
	curveControls,
	CANVAS_LIBRARY,
	imageBoxMm,
	imageCarrierMm,
	downgradeImageNode,
	upgradeImageNode,
	imagePlaceholderSnippet,
	cropSvgViewBox,
	canvasType,
	CanvasModel,
	CanvasNode,
} from '../src/tikzGen';

const MODEL: CanvasModel = {
	nodes: [
		{ id: 'n0', type: 'router', x: 2, y: 3, label: 'R1' },
		{ id: 'n1', type: 'switch', x: 6, y: 3, label: 'SW1' },
		{ id: 'n2', type: 'host', x: 6, y: 1, label: 'PC1' },
	],
	edges: [
		{ from: 'n0', to: 'n1', label: 'eBGP' },
		{ from: 'n1', to: 'n2', dashed: true },
	],
};

describe('generateTikz', () => {
	it('emits styles, white background, nodes, edges, and the model comment', () => {
		const out = generateTikz(MODEL);
		expect(out).toContain('\\begin{tikzpicture}');
		expect(out).toContain('router/.pic=');
		expect(out).toContain('\\begin{scope}[shift={(2,3)}]');
		expect(out).toContain('\\node[transform shape, minimum width=11mm, minimum height=7mm] (n0) at (0,0) {};');
		expect(out).toContain('\\pic at (0,0) {router};');
		expect(out).toContain('\\node[font=\\fontsize{8.25}{11.55}\\selectfont] at (0,-6mm) {R1};');
		expect(out).toContain('\\pic at (0,0) {switch};');
		expect(out).toContain('\\draw[link] (n0) -- (n1) node[midway, above, font=\\fontsize{6.75}{9.45}\\selectfont] {eBGP};');
		expect(out).toContain('\\draw[link, dashed] (n1) -- (n2);');
		expect(out).toContain('\\fill[white]');
		expect(out).toContain(CANVAS_MODEL_PREFIX);
		expect(out.trim().endsWith('\\end{tikzpicture}')).toBe(true);
	});

	it('wraps scaled/rotated nodes in transforming scopes', () => {
		const m: CanvasModel = {
			nodes: [
				{ id: 'n0', type: 'router', x: 5, y: 0, label: 'R1', scaleX: 2, scaleY: 2 },
				{ id: 'n1', type: 'box', x: 0, y: 0, label: 'B1', scaleX: 2, scaleY: 0.5, rotation: 45 },
			],
			edges: [],
		};
		const out = generateTikz(m);
		// transform shape is per-node now (labels must stay upright at any scale)
		expect(out).toContain('\\begin{scope}[shift={(5,0)}, scale={2}]');
		expect(out).toContain('\\node[transform shape, minimum width=11mm, minimum height=7mm] (n1) at (0,0) {};');
		// box = icon family: the carrier transforms per-node, the label stays upright
		expect(out).toContain('\\begin{scope}[shift={(0,0)}, xscale={2}, yscale={0.5}, rotate={45}]');
		expect(out).toContain('\\node[transform shape, minimum width=11mm, minimum height=7mm] (n1) at (0,0) {};');
		expect(parseCanvasModel(out)).toEqual(m);
	});

	it('text nodes (equations) transform with the node — resize scales the equation in the note', () => {
		const m: CanvasModel = {
			nodes: [{ id: 't0', type: 'text', x: 0, y: 0, label: '$$\\frac{a}{b}$$', scaleX: 2, scaleY: 2 }],
			edges: [],
		};
		const out = generateTikz(m);
		// v0.9.1: a label's size belongs to its font size ALONE — the scope scales
		// the body but never `transform shape`s the text (the canvas counter-scales
		// its labels for exactly this reason, so both surfaces agree).
		expect(out).toContain('\\begin{scope}[shift={(0,0)}, scale={2}]');
		expect(out).not.toContain('transform shape');
		expect(out).toContain('\\node[font=\\fontsize{10.5}{14.7}\\selectfont] (t0) at (0,0) {$\\frac{a}{b}$};');
		// upright text stays upright: an unscaled text node has no transform shape
		const plain = generateTikz({ nodes: [{ id: 't1', type: 'text', x: 0, y: 0, label: 'hi' }], edges: [] });
		expect(plain).not.toContain('transform shape');
		expect(parseCanvasModel(out)).toEqual(m);
	});

	it('emits basic shape snippets and the tikzlibrary header', () => {
		const m: CanvasModel = {
			nodes: [
				{ id: 'n0', type: 'rect', x: 0, y: 0, label: 'A' },
				{ id: 'n1', type: 'diamond', x: 2, y: 0, label: 'B' },
				{ id: 'n2', type: 'arrow', x: 4, y: 0, label: '' },
				{ id: 'n3', type: 'text', x: 6, y: 0, label: 'hello' },
			],
			edges: [],
		};
		const out = generateTikz(m);
		expect(out).toContain('\\usetikzlibrary{shapes.geometric,shapes.symbols}');
		expect(out).toContain('\\node[brect] (n0) at (0,0) {A};');
		expect(out).toContain('\\node[bdiamond] (n1) at (0,0) {B};');
		expect(out).toContain('\\draw[-latex, thick] (-7.5mm,0) -- (7.5mm,0);');
		expect(out).toContain('\\node[font=\\fontsize{8.25}{11.55}\\selectfont] (n3) at (0,0) {hello};');
		expect(parseCanvasModel(out)).toEqual(m);
	});

	it('round-trips through parseCanvasModel', () => {
		const out = generateTikz(MODEL);
		expect(parseCanvasModel(out)).toEqual(MODEL);
	});

	it('handles an empty model', () => {
		const out = generateTikz({ nodes: [], edges: [] });
		expect(out).toContain('\\fill[white] (0,0) rectangle (10,6);');
		expect(parseCanvasModel(out)).toEqual({ nodes: [], edges: [] });
	});

	it('escapes LaTeX specials in labels', () => {
		const m: CanvasModel = {
			nodes: [{ id: 'n0', type: 'box', x: 0, y: 0, label: 'VLAN_10 & DMZ #2 (100%)' }],
			edges: [],
		};
		const out = generateTikz(m);
		expect(out).toContain('VLAN\\_10 \\& DMZ \\#2 (100\\%)');
		// The model comment itself is JSON (unescaped) and must round-trip:
		expect(parseCanvasModel(out)).toEqual(m);
	});
});

describe('parseCanvasModel', () => {
	it('returns null for hand-written blocks', () => {
		expect(parseCanvasModel('\\begin{tikzpicture}\n\\draw (0,0);\n\\end{tikzpicture}')).toBeNull();
	});
	it('returns null for malformed model lines', () => {
		expect(parseCanvasModel(CANVAS_MODEL_PREFIX + '{not json')).toBeNull();
		expect(parseCanvasModel(CANVAS_MODEL_PREFIX + '{"a":1}')).toBeNull();
	});
	it('finds the model line among other content', () => {
		const content = '\\begin{tikzpicture}\n\\draw (0,0);\n  ' + CANVAS_MODEL_PREFIX + JSON.stringify(MODEL) + '\n\\end{tikzpicture}';
		expect(parseCanvasModel(content)).toEqual(MODEL);
	});
});

describe('escapeLatex', () => {
	it('escapes special characters', () => {
		expect(escapeLatex('a_b%c&d#e$f')).toBe('a\\_b\\%c\\&d\\#e\\$f');
		expect(escapeLatex('{x}')).toBe('\\{x\\}');
		expect(escapeLatex('a\\b')).toBe('a\\textbackslash{}b');
	});
	it('leaves Unicode and plain text alone', () => {
		expect(escapeLatex('Kurumsal Ağ — 100/30')).toBe('Kurumsal Ağ — 100/30');
	});
	it('round-trips through unescapeLatex', () => {
		for (const s of ['a_b%c&d#e$f', '{x}', 'a\\b', 'tilda~hat^', 'plain text ü']) {
			expect(unescapeLatex(escapeLatex(s))).toBe(s);
		}
	});
});

describe('parseElementSnippet / snippet override', () => {
	it('parses known element bodies', () => {
		expect(parseElementSnippet('\\node[transform shape, minimum width=11mm, minimum height=7mm] (n0) at (0,0) {};\n\\pic at (0,0) {router};\n\\node[font=\\fontsize{8.25}{11.55}\\selectfont] at (0,-6mm) {R1};'))
			.toEqual({ type: 'router', label: 'R1' });
		expect(parseElementSnippet('\\node[brect] (n0) at (0,0) {A};')).toEqual({ type: 'rect', label: 'A' });
		expect(parseElementSnippet('\\coordinate (n0) at (0,0);\n\\draw[-latex, thick] (-7.5mm,0) -- (7.5mm,0);'))
			.toEqual({ type: 'arrow', label: '' });
		expect(parseElementSnippet('\\draw (0,0) circle (3mm);')).toBeNull();
	});

	it('exports a raw snippet override verbatim and parses it back', () => {
		const custom = '\\coordinate (n0) at (0,0);\n\\draw[thick, red] (0,0) circle (3mm);';
		const m: CanvasModel = {
			nodes: [{ id: 'n0', type: 'box', x: 2, y: 1, label: '', snippet: custom }],
			edges: [],
		};
		const out = generateTikz(m);
		expect(out).toContain(custom.split('\n')[1]);
		expect(nodeSnippet(m.nodes[0])).toBe(custom);
		const parsed = parseCanvasSource(out)!;
		expect(parsed.nodes[0]).toMatchObject({ id: 'n0', type: 'box', snippet: custom });
	});
});

describe('parseCanvasSource', () => {
	it('parses generated code back into the model', () => {
		const m: CanvasModel = {
			nodes: [
				{ id: 'n0', type: 'router', x: 2, y: 3, label: 'R1' },
				{ id: 'n1', type: 'box', x: 6, y: 3, label: 'B_1', scaleX: 2, scaleY: 0.5, rotation: 45 },
				{ id: 'n2', type: 'arrow', x: 6, y: 1, label: '' },
				{ id: 'n3', type: 'text', x: 0, y: 0, label: 'hello' },
			],
			edges: [{ from: 'n0', to: 'n1', label: 'eBGP', dashed: true }],
		};
		expect(parseCanvasSource(generateTikz(m))).toEqual(m);
	});
	it('returns null for hand-written code', () => {
		expect(parseCanvasSource('\\begin{tikzpicture}\n\\draw (0,0);\n\\end{tikzpicture}')).toBeNull();
	});
	it('tolerates user edits to coordinates and labels', () => {
		const out = generateTikz(MODEL).replace('shift={(2,3)}', 'shift={(5,0)}').replace('{R1}', '{Core}');
		const parsed = parseCanvasSource(out)!;
		expect(parsed.nodes[0]).toMatchObject({ id: 'n0', type: 'router', x: 5, y: 0, label: 'Core' });
		expect(parsed.edges).toHaveLength(2);
	});
});

describe('inspector v2 style options (phase 8a)', () => {
	const styledRect: CanvasNode = { id: 'n0', type: 'rect', x: 1, y: 2, label: 'A', innerSep: 3, minW: 24, minH: 16, align: 'left', fontWeight: 'bold', textColor: 'red' };
	const styledRouter: CanvasNode = { id: 'n1', type: 'router', x: 5, y: 0, label: 'R1', minW: 15, textColor: 'blue' };
	const styledArrow: CanvasNode = { id: 'n2', type: 'arrow', x: 8, y: 2, label: 'go', fontWeight: 'italic', align: 'right' };
	const styledText: CanvasNode = { id: 'n3', type: 'text', x: 0, y: -1, label: 'hi', fontWeight: 'bold', innerSep: 2 };

	it('emits the options as plain node options, in canonical order, per family', () => {
		expect(nodeSnippet(styledRect)).toBe(
			'\\node[brect, inner sep=3mm, minimum width=24mm, minimum height=16mm, align=left, font=\\bfseries\\fontsize{8.25}{11.55}\\selectfont, text=red] (n0) at (0,0) {A};');
		expect(nodeSnippet(styledRouter)).toBe(
			'\\node[transform shape, minimum width=15mm, minimum height=7mm] (n1) at (0,0) {};\n' +
			'\\pic at (0,0) {router};\n' +
			'\\node[font=\\fontsize{8.25}{11.55}\\selectfont, text=blue] at (0,-6mm) {R1};');
		expect(nodeSnippet(styledArrow)).toBe(
			'\\coordinate (n2) at (0,0);\n' +
			'\\draw[-latex, thick] (-7.5mm,0) -- (7.5mm,0) node[midway, above, font=\\itshape\\fontsize{6.75}{9.45}\\selectfont, align=right] {go};');
		expect(nodeSnippet(styledText)).toBe(
			'\\node[font=\\bfseries\\fontsize{8.25}{11.55}\\selectfont, inner sep=2mm] (n3) at (0,0) {hi};');
	});

	it('leaves unstyled snippets byte-identical to the historical format', () => {
		expect(nodeSnippet({ id: 'n0', type: 'rect', x: 0, y: 0, label: 'A' })).toBe('\\node[brect] (n0) at (0,0) {A};');
		expect(nodeSnippet({ id: 'n1', type: 'router', x: 0, y: 0, label: 'R1' })).toBe(
			'\\node[transform shape, minimum width=11mm, minimum height=7mm] (n1) at (0,0) {};\n\\pic at (0,0) {router};\n\\node[font=\\fontsize{8.25}{11.55}\\selectfont] at (0,-6mm) {R1};');
		expect(nodeSnippet({ id: 'n2', type: 'arrow', x: 0, y: 0, label: 'go' })).toBe(
			'\\coordinate (n2) at (0,0);\n\\draw[-latex, thick] (-7.5mm,0) -- (7.5mm,0) node[midway, above, font=\\fontsize{6.75}{9.45}\\selectfont] {go};');
		expect(nodeSnippet({ id: 'n3', type: 'text', x: 0, y: 0, label: 'hi' })).toBe('\\node[font=\\fontsize{8.25}{11.55}\\selectfont] (n3) at (0,0) {hi};');
	});

	it('emits math labels verbatim and round-trips them', () => {
		const m: CanvasModel = { nodes: [{ id: 'n0', type: 'text', x: 0, y: 0, label: '$$\\frac{a}{b}$$' }], edges: [] };
		const out = generateTikz(m);
		expect(out).toContain('{$\\frac{a}{b}$}'); // inline math (display $$ dies under standalone), not escaped
		const back = parseCanvasSource(out);
		expect(back!.nodes[0].label).toBe('$$\\frac{a}{b}$$');
	});

	it('composes font family/size/weight into one font switch and round-trips it', () => {
		const node: CanvasNode = { id: 'n0', type: 'text', x: 0, y: 0, label: 'hi', fontFamily: 'sffamily', fontSize: 11.25, fontWeight: 'bold' };
		const snippet = nodeSnippet(node);
		expect(snippet).toContain('font=\\bfseries\\sffamily\\fontsize{11.25}{15.75}\\selectfont'); // weight, family, size
		// a legacy tier NAME maps to the same numeric emission (old docs upgrade)
		const legacy = nodeSnippet({ ...node, fontSize: 'Large' as any });
		expect(legacy).toContain('font=\\bfseries\\sffamily\\fontsize{11.25}{15.75}\\selectfont');
		const back = parseCanvasSource(generateTikz({ nodes: [node], edges: [] }))!;
		expect(back!.nodes[0].fontFamily).toBe('sffamily');
		expect(back!.nodes[0].fontSize).toBe(11.25);
		expect(back!.nodes[0].fontWeight).toBe('bold');
	});

	it('image nodes embed the rasterized icon and round-trip', () => {
		const node: CanvasNode = { id: 'n0', type: 'image', x: 1, y: 2, label: 'Icon', imageId: 'x', scaleX: 1.65, rotation: 45 };
		const out = generateTikz({ nodes: [node], edges: [] });
		expect(out).toContain('\\begin{scope}[shift={(1,2)}, xscale={1.65}, yscale={1}, rotate={45}]'); // NO transform shape on the scope
		expect(out).toContain('\\node[transform shape, inner sep=0, minimum width=24mm, minimum height=15mm] (n0) at (0,0) {\\includegraphics[width=24mm, height=15mm, keepaspectratio]{tikzimg_n0.png}};');
		expect(out).not.toContain('draw, dashed'); // the phase-9 stopgap box is gone
		expect(out).toContain('imageId'); // the model comment carries it for the note round-trip
		// Round 19: the label below the icon uses the standard labelTextOptions —
		// identical to router/icon labels. The old forced `text=gray` + scriptsize
		// made imported-icon labels look pale next to R1/R2-style labels.
		expect(out).toContain('\\node[font=\\fontsize{8.25}{11.55}\\selectfont] at (0,-10.5mm) {Icon};');
		expect(out).not.toContain('text=gray');
		const back = parseCanvasSource(out)!;
		expect(back!.nodes[0].type).toBe('image'); // stays an image (not a snippet box)
		expect(back!.nodes[0].scaleX).toBe(1.65);
		expect(back!.nodes[0].rotation).toBe(45);
		// Gray is no longer stripped as a "default": an explicit text=gray in a
		// hand-written source is a real choice and survives the round-trip.
		// (target the LABEL node — `font=\small` also appears as the global
		// tikzpicture option, which must not be touched)
		const graySrc = out.replace('\\node[font=\\fontsize{8.25}{11.55}\\selectfont] at (0,-10.5mm)', '\\node[font=\\fontsize{8.25}{11.55}\\selectfont, text=gray] at (0,-10.5mm)');
		expect(parseCanvasSource(graySrc)!.nodes[0].textColor).toBe('gray');
	});

	it('model comment carries the imageId that source parsing cannot recover', () => {
		// Regression guard for the renderNote staging bug: parseCanvasSource
		// recovers type/size from the TikZ snippet but NOT imageId (it is not
		// expressible in TikZ), so library lookups must go through the JSON
		// model comment (parseCanvasModel) or every icon stays unresolved.
		const node: CanvasNode = { id: 'n0', type: 'image', x: 0, y: 0, label: 'I', imageId: 'item-1' };
		const src = generateTikz({ nodes: [node], edges: [] });
		expect(parseCanvasSource(src)!.nodes[0].type).toBe('image');
		expect(parseCanvasSource(src)!.nodes[0].imageId).toBeUndefined();
		expect(parseCanvasModel(src)!.nodes[0].imageId).toBe('item-1');
	});

	it('unresolved image nodes fall back to the dashed placeholder box', () => {
		const node: CanvasNode = { id: 'n0', type: 'image', x: 0, y: 0, label: 'Icon', imageId: 'missing' };
		const out = generateTikz({ nodes: [node], edges: [] }, ['n0']);
		expect(out).toContain('\\node[draw, dashed, transform shape, inner sep=0, minimum width=24mm, minimum height=15mm] (n0) at (0,0) {};');
		expect(out).not.toContain('includegraphics');
		// The legacy placeholder form still parses back as an image node.
		const back = parseCanvasSource(out)!;
		expect(back!.nodes[0].type).toBe('image');
	});

	it('round-trips style fields through parseCanvasSource for every snippet family', () => {
		const m: CanvasModel = {
			nodes: [styledRect, styledRouter, styledArrow, styledText],
			edges: [{ from: 'n0', to: 'n1', label: '', dashed: false }],
		};
		expect(parseCanvasSource(generateTikz(m))).toEqual(m);
	});

	it('generate → parse → generate is stable with style options', () => {
		const m: CanvasModel = {
			nodes: [styledRect, styledRouter, styledArrow, styledText],
			edges: [{ from: 'n0', to: 'n1', label: '', dashed: false }],
		};
		// Compare the diagram itself; the trailing model comment is JSON and
		// may legitimately reorder keys.
		const strip = (s: string) => s.replace(/%% tikz-canvas:v1:[^\n]*\n/, '');
		const once = generateTikz(m);
		expect(strip(generateTikz(parseCanvasSource(once)!))).toBe(strip(once));
	});

	it('treats icon min sizes equal to the type default as unset on parse', () => {
		const defM: CanvasModel = { nodes: [{ id: 'n0', type: 'router', x: 0, y: 0, label: 'R1' }], edges: [] };
		const setM: CanvasModel = { nodes: [{ id: 'n0', type: 'router', x: 0, y: 0, label: 'R1', minW: 11, minH: 7 }], edges: [] };
		expect(nodeSnippet(setM.nodes[0])).toBe(nodeSnippet(defM.nodes[0])); // same export…
		const parsed = parseCanvasSource(generateTikz(setM))!;
		expect(parsed.nodes[0].minW).toBeUndefined(); // …and no phantom model field
		expect(parsed.nodes[0].minH).toBeUndefined();
	});
});

describe('drawing tools (phase 8b)', () => {
	const lineNode: CanvasNode = { id: 'n0', type: 'line', x: 1, y: 2, label: '', pts: [[-1, 0], [1, 0]] };
	const drawnArrow: CanvasNode = { id: 'n1', type: 'arrow', x: 4, y: 0, label: 'go', pts: [[-0.75, 0], [0.75, 0]] };
	const curveNode: CanvasNode = { id: 'n2', type: 'curve', x: 0, y: 1, label: '', pts: [[-1, 0], [-0.5, 1.2], [0.5, 1.2], [1, 0]] };

	it('emits line / drawn-arrow / curve snippets with free endpoints', () => {
		expect(nodeSnippet(lineNode)).toBe('\\coordinate (n0) at (0,0);\n\\draw[thick] (-1,0) -- (1,0);');
		expect(nodeSnippet(drawnArrow)).toBe(
			'\\coordinate (n1) at (0,0);\n\\draw[-latex, thick] (-0.75,0) -- (0.75,0) node[midway, above, font=\\fontsize{6.75}{9.45}\\selectfont] {go};');
		expect(nodeSnippet(curveNode)).toBe(
			'\\coordinate (n2) at (0,0);\n\\draw[thick] (-1,0) .. controls (-0.5,1.2) and (0.5,1.2) .. (1,0);');
	});

	it('keeps the fixed 15mm arrow byte-identical when pts is absent', () => {
		expect(nodeSnippet({ id: 'n0', type: 'arrow', x: 0, y: 0, label: '' })).toBe(
			'\\coordinate (n0) at (0,0);\n\\draw[-latex, thick] (-7.5mm,0) -- (7.5mm,0);');
	});

	it('round-trips stroke geometry through parseCanvasSource', () => {
		const m: CanvasModel = { nodes: [lineNode, drawnArrow, curveNode], edges: [] };
		expect(parseCanvasSource(generateTikz(m))).toEqual(m);
	});

	it('generate → parse → generate is stable for strokes', () => {
		const m: CanvasModel = { nodes: [lineNode, drawnArrow, curveNode], edges: [] };
		const strip = (s: string) => s.replace(/%% tikz-canvas:v1:[^\n]*\n/, '');
		const once = generateTikz(m);
		expect(strip(generateTikz(parseCanvasSource(once)!))).toBe(strip(once));
	});

	it('curveControls places controls at 1/3 and 2/3 of the chord, offset perpendicular', () => {
		const [c1, c2] = curveControls([-1.5, 0], [1.5, 0]);
		expect(c1[0]).toBeCloseTo(-0.5, 10); expect(c1[1]).toBeCloseTo(1.2, 10);
		expect(c2[0]).toBeCloseTo(0.5, 10); expect(c2[1]).toBeCloseTo(1.2, 10);
	});

	it('library node items stay consistent with the type registry', () => {
		CANVAS_LIBRARY.filter((i) => i.kind === 'node').forEach((item) => {
			const def = canvasType(item.id);
			expect(def).toBeDefined();
			expect(def!.label).toBe(item.label);
			expect(def!.category).toBe(item.category);
		});
	});
});

describe('underline formatting', () => {
	it('exports underline as \\underline{…} around the escaped label body', () => {
		const out = nodeSnippet({ id: 'n0', type: 'rect', x: 0, y: 0, label: 'Hi', underline: true });
		expect(out).toContain('\\node[brect] (n0) at (0,0) {\\underline{Hi}};');
	});

	it('combines weight and underline in one node', () => {
		const out = nodeSnippet({ id: 'n0', type: 'rect', x: 0, y: 0, label: 'Hi', fontWeight: 'bold', underline: true });
		expect(out).toContain('font=\\bfseries');
		expect(out).toContain('{\\underline{Hi}}');
	});

	it('stroke labels carry the underline wrapper too', () => {
		const out = nodeSnippet({ id: 'n0', type: 'arrow', x: 0, y: 0, label: 'go', underline: true });
		expect(out).toContain('{\\underline{go}}');
	});

	it('never wraps math labels — they stay verbatim', () => {
		const out = nodeSnippet({ id: 't0', type: 'text', x: 0, y: 0, label: '$$\\frac{a}{b}$$', underline: true });
		expect(out).toContain('{$\\frac{a}{b}$}');
		expect(out).not.toContain('\\underline{');
	});

	it('parses \\underline{…} back into the style flag (round-trip)', () => {
		const p = parseElementSnippet('\\node[brect, font=\\bfseries\\fontsize{8.25}{11.55}\\selectfont] (n0) at (0,0) {\\underline{Hi}};');
		expect(p && p.label).toBe('Hi');
		expect(p && p.style).toMatchObject({ fontWeight: 'bold', underline: true });
	});

	it('parses an underlined stroke label back with the flag', () => {
		const p = parseElementSnippet('\\coordinate (n0) at (0,0);\n\\draw[-latex, thick] (-7.5mm,0) -- (7.5mm,0) node[midway, above, font=\\fontsize{6.75}{9.45}\\selectfont] {\\underline{go}};');
		expect(p && p.type).toBe('arrow');
		expect(p && p.label).toBe('go');
		expect(p && p.style && p.style.underline).toBe(true);
	});

	it('text boxes export minW as text width= (wrapping), rects keep minimum width', () => {
		const t = nodeSnippet({ id: 't0', type: 'text', x: 0, y: 0, label: 'Hello world', minW: 20 });
		expect(t).toContain('text width=20mm');
		expect(t).not.toContain('minimum width');
		const r = nodeSnippet({ id: 'n0', type: 'rect', x: 0, y: 0, label: 'A', minW: 24 });
		expect(r).toContain('minimum width=24mm');
	});

	it('hard line breaks export as LaTeX \\ and parse back to newlines', () => {
		const out = nodeSnippet({ id: 't0', type: 'text', x: 0, y: 0, label: 'first\nsecond' });
		expect(out).toContain('first\\\\second');
		const p = parseElementSnippet('\\node[font=\\fontsize{8.25}{11.55}\\selectfont] (t0) at (0,0) {first\\\\second};');
		expect(p && p.label).toBe('first\nsecond');
	});

	it('round-trips text width back into minW', () => {
		const p = parseElementSnippet('\\node[font=\\fontsize{8.25}{11.55}\\selectfont, text width=20mm, align=left] (t0) at (0,0) {Hello world};');
		expect(p && p.style).toMatchObject({ minW: 20, align: 'left' });
	});

	it('unescapeLatex maps LaTeX \\ to a newline but keeps escaped backslashes', () => {
		expect(unescapeLatex('a\\\\b')).toBe('a\nb');
		expect(unescapeLatex('a\\textbackslash{}b')).toBe('a\\b');
	});

	it('math bodies with nested braces now parse at all (BRACED bare-group fix)', () => {
		// Pre-existing limitation: the one-level BRACED capture could not read a
		// body containing bare `{…}` groups, so `$$\frac{a}{b}$$` text nodes
		// never parsed back from source. The bare-group alternative fixes both.
		const p = parseElementSnippet('\\node[font=\\fontsize{8.25}{11.55}\\selectfont] (t0) at (0,0) {$$\\frac{a}{b}$$};');
		expect(p && p.type).toBe('text');
		expect(p && p.label).toBe('$$\\frac{a}{b}$$');
	});
});

describe('text-box 4:3 default export parity', () => {
	it('minW/minH on a text node compile to text width + minimum height', () => {
		const out = generateTikz({ nodes: [{ id: 't0', type: 'text', x: 0, y: 0, label: 'note', minW: 40, minH: 30 }], edges: [] });
		expect(out).toContain('text width=40mm');
		expect(out).toContain('minimum height=30mm');
	});
});

describe('style overrides export', () => {
	it('fill/stroke/lineWidth become definecolor + node options', () => {
		const out = generateTikz({ nodes: [{ id: 'r0', type: 'rect', x: 0, y: 0, label: 'R', fillColor: '#2f6fed', strokeColor: '#f0b429', lineWidth: 3 }], edges: [] });
		expect(out).toContain('\\definecolor{tk2f6fed}{HTML}{2F6FED}');
		expect(out).toContain('\\definecolor{tkf0b429}{HTML}{F0B429}');
		expect(out).toContain('fill=tk2f6fed');
		expect(out).toContain('draw=tkf0b429');
		expect(out).toContain('line width=3pt');
	});
	it('figure background replaces the white fill', () => {
		const out = generateTikz({ nodes: [], edges: [], background: '#191b1f' });
		expect(out).toContain('\\definecolor{tk191b1f}{HTML}{191B1F}');
		expect(out).toContain('\\fill[tk191b1f]');
	});
	// Probe20 round: the canvas paints these families inline — the export must
	// honour the same fields or canvas and note disagree ("the button does nothing").
	it('text box frame carries fill/draw/line width', () => {
		const out = generateTikz({ nodes: [{ id: 't1', type: 'text', x: 0, y: 0, label: 'hi', fillColor: '#ffcc00', strokeColor: '#00aaff', lineWidth: 2.5 }], edges: [] });
		expect(out).toContain('\\definecolor{tkffcc00}{HTML}{FFCC00}');
		expect(out).toContain('fill=tkffcc00');
		expect(out).toContain('draw=tk00aaff');
		expect(out).toContain('line width=2.5pt');
	});
	it('stroke families (line/arrow) honour colour + width, never fill', () => {
		const out = generateTikz({ nodes: [
			{ id: 'l1', type: 'line', x: 0, y: 0, label: '', strokeColor: '#ff8800' },
			{ id: 'a1', type: 'arrow', x: 0, y: 2, label: '', lineWidth: 3 },
		], edges: [] });
		expect(out).toContain('\\draw[thick, draw=tkff8800]');
		expect(out).toContain('\\draw[-latex, thick, line width=3pt]');
		// The node's own stroke lines carry no fill option (strokes have no fill).
		// Scoped to those lines: the style header legitimately contains fill= in
		// .style defs and image-placeholder frames.
		const lineDraw = out.split('\n').find((l) => l.indexOf('draw=tkff8800') !== -1) || '';
		const arrowDraw = out.split('\n').find((l) => l.indexOf('line width=3pt') !== -1) || '';
		expect(lineDraw).not.toContain('fill=');
		expect(arrowDraw).not.toContain('fill=');
	});
	// Pic style-override variants: the default pics stay byte-identical and an
	// extra .pic def bakes the colours in (verified against bundled Tectonic).
	it('pic variants bake fill/stroke/width into extra .pic defs', () => {
		const out = generateTikz({ nodes: [{ id: 'r1', type: 'router', x: 0, y: 0, label: 'R', fillColor: '#cc0000' }], edges: [] });
		expect(out).toContain('routerv_tkcc0000_def_w0/.pic={');
		expect(out).toContain('\\fill[tkcc0000] (-5mm,1mm)');
		expect(out).toContain('\\pic at (0,0) {routerv_tkcc0000_def_w0};');
		expect(out).toContain('router/.pic={'); // defaults still defined for unstyled nodes
	});
	it('edge colour + width reach the \\draw options', () => {
		const out = generateTikz({ nodes: [], edges: [{ from: 'a', to: 'b', color: '#ff0000', width: 3 }] });
		expect(out).toContain('\\definecolor{tkff0000}{HTML}{FF0000}');
		expect(out).toContain('\\draw[link, draw=tkff0000, line width=3pt] (a) -- (b);');
	});
	it('imageBoxMm shrinks the carrier to the visible glyph', () => {
		const sq = imageBoxMm({ id: 'i', type: 'image', x: 0, y: 0, label: '', imgAspect: 1 });
		expect(sq.w).toBeCloseTo(15); expect(sq.h).toBeCloseTo(15); // height-bound in 24×15
		const wide = imageBoxMm({ id: 'i', type: 'image', x: 0, y: 0, label: '', imgAspect: 2 });
		expect(wide.w).toBeCloseTo(24); expect(wide.h).toBeCloseTo(12); // width-bound
		const none = imageBoxMm({ id: 'i', type: 'image', x: 0, y: 0, label: '' });
		expect(none.w).toBe(24); expect(none.h).toBe(15); // no aspect → old behaviour
	});

	// Fortinet icons letterbox to 15×15mm but the artwork only fills ~87.5%×73.5%
	// of the viewBox — measured ink fractions must shrink the carrier further so
	// edge tips land on the glyph (the "lines don't come close to R3" report).
	const FORTINET_INK = { l: 0.0625, t: 0.1325, r: 0.9375, b: 0.8675 };
	it('imageCarrierMm hugs the measured ink box inside the letterbox', () => {
		const c = imageCarrierMm({ id: 'i', type: 'image', x: 0, y: 0, label: '', imgAspect: 1, imgInk: FORTINET_INK });
		expect(c.w).toBeCloseTo(15 * (FORTINET_INK.r - FORTINET_INK.l)); // ≈13.13mm
		expect(c.h).toBeCloseTo(15 * (FORTINET_INK.b - FORTINET_INK.t)); // ≈11.03mm
	});
	it('imageCarrierMm falls back to imageBoxMm without valid ink', () => {
		const base: CanvasNode = { id: 'i', type: 'image', x: 0, y: 0, label: '', imgAspect: 1 };
		expect(imageCarrierMm(base)).toEqual(imageBoxMm(base));
		expect(imageCarrierMm({ ...base, imgInk: { l: 0.5, t: 0.5, r: 0.5, b: 0.5 } })).toEqual(imageBoxMm(base)); // degenerate
		expect(imageCarrierMm({ ...base, imgInk: FORTINET_INK }).w).toBeLessThan(imageBoxMm(base).w);
	});
	it('cropSvgViewBox rewrites the viewBox to the ink rect', () => {
		const src = '<svg viewBox="0 0 192 192"><path d="M0 0"/></svg>';
		const out = cropSvgViewBox(src, FORTINET_INK);
		expect(out).toContain('viewBox="12 25.44 168 141.12"');
		expect(out).toContain('<path d="M0 0"/></svg>'); // artwork untouched
	});
	it('cropSvgViewBox honours a non-zero viewBox origin and passes through bad input', () => {
		const src = '<svg viewBox="10 20 100 50"><rect/></svg>';
		expect(cropSvgViewBox(src, { l: 0.5, t: 0.5, r: 1, b: 1 })).toContain('viewBox="60 45 50 25"');
		expect(cropSvgViewBox(src, undefined)).toBe(src);
		expect(cropSvgViewBox('<svg><rect/></svg>', FORTINET_INK)).toBe('<svg><rect/></svg>'); // no viewBox
	});
	it('generated embed snippet uses the ink carrier so edges clip onto the glyph', () => {
		const out = generateTikz({
			nodes: [{ id: 'r3', type: 'image', x: 0, y: 0, label: 'R3', imageId: 'atk', imgAspect: 1, imgInk: FORTINET_INK }],
			edges: [],
		});
		expect(out).toContain('minimum width=13.13mm');
		expect(out).toContain('minimum height=11.03mm');
		expect(out).toContain('\\includegraphics[width=13.13mm, height=11.03mm, keepaspectratio]{tikzimg_r3.png}');
	});
});

// v0.3.7: the renderNote downgrade used an exact-string match against the
// CURRENT snippet format — blocks generated by older plugin versions (drifted
// carrier sizes) silently kept a dangling \includegraphics{tikzimg_<id>.png}
// and failed the whole compile with "Unable to load picture". These pin the
// drift-tolerant replacement.
describe('downgradeImageNode / upgradeImageNode (format-drift tolerant)', () => {
	const node = { id: 'n2', type: 'image', x: 0, y: 0, label: 'FW' } as CanvasNode;

	it('exact-string path: current-format embed becomes the dashed placeholder', () => {
		const content = generateTikz({ nodes: [node], edges: [] });
		expect(content).toContain('tikzimg_n2.png'); // sanity: embed form
		const out = downgradeImageNode(content, node);
		expect(out).not.toContain('tikzimg_n2.png');
		expect(out).toContain('\\node[draw, dashed,');
	});

	it('drifted embed (old-version carrier sizes) is replaced via the id+png regex', () => {
		// Same block as an older release would have written: different carrier size.
		const drifted = [
			'\\begin{scope}[shift={(0,0)}]',
			'    \\node[transform shape, inner sep=0, minimum width=30mm, minimum height=18mm] (n2) at (0,0) {\\includegraphics[width=30mm, height=18mm, keepaspectratio]{tikzimg_n2.png}};',
			'    \\node[font=\\fontsize{8.25}{11.55}\\selectfont] at (0,-12mm) {FW};',
			'  \\end{scope}',
		].join('\n');
		const out = downgradeImageNode(drifted, node);
		expect(out).not.toContain('tikzimg_n2.png'); // no dangling reference survives
		expect(out).toContain('\\node[draw, dashed, transform shape');
		expect(out).toContain('(0,-12mm) {FW};'); // label line untouched
	});

	it('last resort: strips a bare includegraphics even when the carrier regex misses', () => {
		const odd = '\\node (n2) at (0,0) {\\includegraphics{tikzimg_n2.png}};';
		const out = downgradeImageNode(odd, node);
		expect(out).not.toContain('tikzimg_n2.png');
		expect(out).toContain('(n2) at (0,0) {};'); // empty node still compiles
	});

	it('upgrade: drifted placeholder carrier becomes the embedded-icon form', () => {
		const drifted = '\\node[draw, dashed, transform shape, inner sep=0, minimum width=31mm, minimum height=19mm] (n2) at (0,0) {};';
		const out = upgradeImageNode(drifted, node);
		expect(out).toContain('\\includegraphics[');
		expect(out).toContain('{tikzimg_n2.png}');
		expect(out).not.toContain('draw, dashed');
	});

	it('upgrade: exact placeholder and already-embedded content pass through', () => {
		const ph = upgradeImageNode(imagePlaceholderSnippet(node), node);
		expect(ph).toContain('tikzimg_n2.png');
		const emb = generateTikz({ nodes: [node], edges: [] });
		expect(upgradeImageNode(emb, node)).toBe(emb); // nothing to upgrade
	});
});
