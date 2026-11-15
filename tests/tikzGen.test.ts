import { describe, it, expect } from 'vitest';
import {
	parseCanvasModel,
	generateTikz,
	escapeLatex,
	CANVAS_MODEL_PREFIX,
	CanvasModel,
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
		expect(out).toContain('\\node[router] (n0) at (2,3) {R1};');
		expect(out).toContain('\\node[switch] (n1) at (6,3) {SW1};');
		expect(out).toContain('\\draw[link] (n0) -- (n1) node[midway, above, font=\\scriptsize] {eBGP};');
		expect(out).toContain('\\draw[link, dashed] (n1) -- (n2);');
		expect(out).toContain('\\fill[white]');
		expect(out).toContain(CANVAS_MODEL_PREFIX);
		expect(out.trim().endsWith('\\end{tikzpicture}')).toBe(true);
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
});
