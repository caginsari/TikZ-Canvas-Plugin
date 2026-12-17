// v0.8.4 Graphic Styles: the yEd-style Inspector panel (Line Properties /
// Corner and Cap Styles / Arrow Styles), explicit start/end arrow tips via
// arrows.meta, the dotted pattern, transparency + cap/join emission — plus the
// B16 regression (a press on a link must not fall through to the marquee's
// pointer-capture path, which retargeted the click away from the hit line).
import { describe, it, expect } from 'vitest';
import { bootView, registry, fire, exportedModel } from './canvasHarness';
import { generateTikz, parseCanvasSource, parseTipPair, edgeTipOption, effEdgeTips, needsArrowsMeta } from '../src/tikzGen';

type El = any;

function flush(): Promise<void> { return new Promise((r) => setTimeout(r, 0)); }

const NODES = [
	{ id: 'a', type: 'router', x: 0, y: 0, label: 'A' },
	{ id: 'b', type: 'router', x: 6, y: 0, label: 'B' },
];

function edgeGroups(): El[] {
	const svg = registry['canvas'] as El;
	const viewport = svg.children.find((c: El) => c._attrs && c._attrs.id === 'viewport');
	// v0.9.1: merged content layer — links are the .edge-class <g>s in it.
	const layer = viewport.children.find((c: El) => c._attrs && c._attrs.id === 'nodes');
	return layer.children.filter((c: El) => c._classes.has('edge'));
}

function nodeEl(id: string): El {
	const svg = registry['canvas'] as El;
	const viewport = svg.children.find((c: El) => c._attrs && c._attrs.id === 'viewport');
	const nodes = viewport.children.find((c: El) => c._attrs && c._attrs.id === 'nodes');
	return nodes.children.find((c: El) => c.dataset && c.dataset.id === id);
}

describe('Graphic Styles — TikZ emission (v0.8.4)', () => {
	it('explicit tip styles emit arrows.meta pairs; widths become length options', () => {
		const model = { nodes: NODES, edges: [
			{ from: 'a', to: 'b', startArrow: 'none', endArrow: 'open' },
			{ from: 'a', to: 'b', startArrow: 'stealth', endArrow: 'bar', endArrowW: 2.5 },
			{ from: 'a', to: 'b', startArrow: 'arrow', endArrow: 'none', startArrowW: 3 },
		] } as any;
		const code = generateTikz(model, []);
		expect(code).toContain('-{To}');
		expect(code).toContain('{Stealth}-{Bar[length=2.5mm]}');
		expect(code).toContain('{Triangle[length=3mm]}-');
		expect(code).toContain('arrows.meta'); // the header picks the library up
	});

	it('legacy edges stay byte-identical and the header keeps no arrows.meta', () => {
		const model = { nodes: NODES, edges: [
			{ from: 'a', to: 'b', arrow: 'end' },
			{ from: 'a', to: 'b', arrow: 'both', lineStyle: 'dashdot' },
			{ from: 'a', to: 'b' },
		] } as any;
		const code = generateTikz(model, []);
		expect(code).toContain('\\draw[link, ->]');
		expect(code).toContain('\\draw[link, dash dot, <->]');
		expect(code).toContain('\\draw[link] (a) -- (b);');
		expect(code).not.toContain('arrows.meta');
	});

	it('dotted pattern + cap/join/transparency emit the verified TikZ keys', () => {
		const model = { nodes: NODES, edges: [
			{ from: 'a', to: 'b', lineStyle: 'dotted', lineCap: 'round', lineJoin: 'round', opacity: 40 },
		] } as any;
		const code = generateTikz(model, []);
		expect(code).toContain('link, dotted');
		expect(code).toContain('line cap=round');
		expect(code).toContain('line join=round');
		expect(code).toContain('draw opacity=0.6, fill opacity=0.6');
	});

	it('drawn arrows keep -latex by default; explicit tips replace the prefix', () => {
		const model = { nodes: [
			{ id: 'ar1', type: 'arrow', x: 0, y: 0, label: '', pts: [[-1, 0], [1, 0]] },
			{ id: 'ar2', type: 'arrow', x: 3, y: 0, label: '', pts: [[-1, 0], [1, 0]], startArrow: 'none', endArrow: 'bar' },
			{ id: 'ln1', type: 'line', x: 6, y: 0, label: '', pts: [[-1, 0], [1, 0]], lineStyle: 'dashed', opacity: 50 },
		], edges: [] } as any;
		const code = generateTikz(model, []);
		expect(code).toContain('\\draw[-latex, thick]');
		expect(code).toContain('-{Bar}, thick]');
		expect(code).toContain('draw opacity=0.5'); // stroke transparency (no fill opacity)
		expect(code).toContain(', dashed]');
	});

	it('needsArrowsMeta + effEdgeTips derive correctly', () => {
		const legacy = { nodes: [], edges: [{ from: 'a', to: 'b', arrow: 'both' }] } as any;
		expect(needsArrowsMeta(legacy)).toBe(false);
		expect(effEdgeTips(legacy.edges[0])).toEqual({ start: 'arrow', end: 'arrow' });
		const styled = { nodes: [], edges: [{ from: 'a', to: 'b', startArrow: 'none', endArrow: 'open' }] } as any;
		expect(needsArrowsMeta(styled)).toBe(true);
		expect(edgeTipOption('none', undefined, 'open', undefined)).toBe('-{To}');
		expect(edgeTipOption('none', undefined, 'none', 2)).toBeNull();
	});

	it('parseTipPair recovers every emitted form and rejects legacy tips', () => {
		expect(parseTipPair(', -{To}')).toEqual({ end: 'open' });
		expect(parseTipPair(', {Stealth}-{Bar[length=2.5mm]}')).toEqual({ start: 'stealth', end: 'bar', endW: 2.5 });
		expect(parseTipPair(', {Triangle[length=3mm]}-')).toEqual({ start: 'arrow', startW: 3 });
		expect(parseTipPair(', ->')).toBeNull();
		expect(parseTipPair(', draw=tk1, line width=2pt')).toBeNull();
	});
});

describe('Graphic Styles — source round-trip (v0.8.4)', () => {
	it('styled edges survive a parse: dotted/tips/widths/cap/join/opacity', () => {
		const model = { nodes: NODES, edges: [
			{ from: 'a', to: 'b', lineStyle: 'dotted', startArrow: 'none', endArrow: 'open', opacity: 30, lineCap: 'round', lineJoin: 'round' },
			{ from: 'b', to: 'a', startArrow: 'stealth', endArrow: 'bar', startArrowW: 2, endArrowW: 3.5, label: 'x' },
		] } as any;
		const back = parseCanvasSource(generateTikz(model, []))!;
		const e0 = back.edges.find((e) => e.from === 'a')!;
		expect(e0.lineStyle).toBe('dotted');
		// The end-only form `-{To}` doesn't encode start:none — effEdgeTips
		// derives it, so the model stays minimal.
		expect(e0.startArrow).toBeUndefined();
		expect(e0.endArrow).toBe('open');
		expect(e0.opacity).toBe(30); // 30% transparency → draw opacity 0.7 → back to 30
		expect(e0.lineCap).toBe('round');
		expect(e0.lineJoin).toBe('round');
		const e1 = back.edges.find((e) => e.from === 'b')!;
		expect(e1.startArrow).toBe('stealth');
		expect(e1.endArrow).toBe('bar');
		expect(e1.startArrowW).toBe(2);
		expect(e1.endArrowW).toBe(3.5);
		expect(e1.label).toBe('x');
	});

	it('drawn arrows with explicit tips re-parse as arrows with tip fields', () => {
		const model = { nodes: [
			{ id: 'ar1', type: 'arrow', x: 0, y: 0, label: '', pts: [[-1, 0], [1, 0]], startArrow: 'none', endArrow: 'bar' },
		], edges: [] } as any;
		const back = parseCanvasSource(generateTikz(model, []))!;
		expect(back.nodes[0].type).toBe('arrow');
		// `-{Bar}` end-only form: start stays absent = derived 'none'.
		expect(back.nodes[0].startArrow).toBeUndefined();
		expect(back.nodes[0].endArrow).toBe('bar');
	});

	it('legacy edges still parse to the `arrow` mirror (no regression)', () => {
		const model = { nodes: NODES, edges: [{ from: 'a', to: 'b', arrow: 'both', lineStyle: 'dashdot' }] } as any;
		const back = parseCanvasSource(generateTikz(model, []))!;
		expect(back.edges[0].arrow).toBe('both');
		expect(back.edges[0].lineStyle).toBe('dashdot');
		expect(back.edges[0].startArrow).toBeUndefined();
	});
});

describe('Graphic Styles — canvas + B16 regression (v0.8.4)', () => {
	const INIT = {
		figures: [{
			label: 'Fig 1', hadModel: true,
			model: {
				nodes: NODES,
				edges: [{ from: 'a', to: 'b', label: '', startArrow: 'none', endArrow: 'open', lineStyle: 'dotted' }],
			},
		}],
		initialTab: 0,
	};

	it('B16: a press on the link stops propagation (marquee/capture never starts) and click selects it', async () => {
		(globalThis as any).window.__TIKZ_INIT__ = INIT;
		(globalThis as any).window.webviewApi = { postMessage: async () => ({ ok: true }) };
		await bootView();
		await flush();
		const g = edgeGroups()[0];
		const hit = g.children.find((c: El) => c._classes && c._classes.has('edge-hit'));
		let stopped = false;
		fire(hit, 'pointerdown', { button: 0, stopPropagation: () => { stopped = true; } });
		expect(stopped).toBe(true); // the press can no longer reach the marquee branch
		fire(hit, 'click', {});
		await flush();
		expect(registry['inspectorBody']._innerHTML).toContain('Link ·');
	});

	it('open tips draw V-stroke heads; dotted edges carry the dotted class', async () => {
		(globalThis as any).window.__TIKZ_INIT__ = INIT;
		(globalThis as any).window.webviewApi = { postMessage: async () => ({ ok: true }) };
		await bootView();
		await flush();
		const g = edgeGroups()[0];
		expect(g._classes.has('edge-dotted')).toBe(true);
		const opens = g.children.filter((c: El) => c._classes && c._classes.has('gs-head-open'));
		expect(opens).toHaveLength(2); // the V is two strokes — no filled polygon
		expect(g.children.filter((c: El) => c._classes && c._classes.has('glyph-arrowhead'))).toHaveLength(0);
	});

	it('the link panel exposes every Graphic Styles control and edits write the model', async () => {
		(globalThis as any).window.__TIKZ_INIT__ = INIT;
		(globalThis as any).window.webviewApi = { postMessage: async () => ({ ok: true }) };
		await bootView();
		await flush();
		const g = edgeGroups()[0];
		const hit = g.children.find((c: El) => c._classes && c._classes.has('edge-hit'));
		fire(hit, 'click', {});
		await flush();
		const body = registry['inspectorBody']._innerHTML as string;
		for (const sec of ['Line Properties', 'Corner and Cap Styles', 'Arrow Styles']) {
			expect(body).toContain(sec);
		}
		for (const id of ['gsStyle', 'gsColor', 'gsThick', 'gsTransp', 'gsCorner', 'gsCap', 'gsStartStyle', 'gsEndStyle', 'gsSync']) {
			expect(registry[id], id).toBeTruthy();
		}

		// Thickness: 0.5 mm → 1.42 pt (the model keeps pt).
		const th = registry['gsThick'] as El;
		th.value = '0.5';
		fire(th, 'change', {});
		await flush();
		expect(exportedModel().edges[0].width).toBeCloseTo(1.42, 1);

		// Transparency + corner + cap.
		const tr = registry['gsTransp'] as El;
		tr.value = '30';
		fire(tr, 'change', {});
		await flush();
		expect(exportedModel().edges[0].opacity).toBe(30);
		const co = registry['gsCorner'] as El;
		co.value = 'round';
		fire(co, 'change', {});
		await flush();
		expect(exportedModel().edges[0].lineJoin).toBe('round');
		const cp = registry['gsCap'] as El;
		cp.value = 'round';
		fire(cp, 'change', {});
		await flush();
		expect(exportedModel().edges[0].lineCap).toBe('round');

		// Synchronize ends: with the box checked, editing START mirrors onto END.
		const sy = registry['gsSync'] as El;
		sy.checked = true;
		const ss = registry['gsStartStyle'] as El;
		ss.value = 'bar';
		fire(ss, 'change', {});
		await flush();
		const e0 = exportedModel().edges[0];
		expect(e0.startArrow).toBe('bar');
		expect(e0.endArrow).toBe('bar'); // mirrored from start
	});
});
