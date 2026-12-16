import { describe, it, expect } from 'vitest';
import { bootView, exportedModel, fire, registry } from './canvasHarness';
import { generateTikz, parseCanvasSource, CanvasModel } from '../src/tikzGen';

type El = any;

// Bug-hunt cycle 4 regressions (see BUGS.md): the Source-panel round-trip used
// to be lossy — styled edges were dropped outright, groups dissolved, style
// overrides and variant pics degraded. B12: group export lost the background.

function flush(): Promise<void> { return new Promise((r) => setTimeout(r, 0)); }

describe('bug-hunt cycle 4 regressions', () => {
	it('B8: styled edges (dash-dot, arrows, colour, width, label) survive parseCanvasSource', () => {
		const m: CanvasModel = {
			nodes: [
				{ id: 'n0', type: 'router', x: 0, y: 0, label: 'R1' },
				{ id: 'n1', type: 'box', x: 5, y: 0, label: 'B1' },
			],
			edges: [
				{ from: 'n0', to: 'n1', label: 'peering', lineStyle: 'dashdot', arrow: 'both', color: '#e91e63', width: 2.5 },
				{ from: 'n1', to: 'n0', label: '', arrow: 'end' },
				{ from: 'n0', to: 'n0', label: '' }, // self-loop, bare link
			],
		};
		const back = parseCanvasSource(generateTikz(m))!;
		expect(back.edges).toHaveLength(3); // the old regex DROPPED edges 1-2 entirely
		const e0 = back.edges[0];
		expect(e0.from).toBe('n0');
		expect(e0.to).toBe('n1');
		expect(e0.lineStyle).toBe('dashdot');
		expect(e0.arrow).toBe('both');
		expect(e0.color).toBe('#e91e63'); // \definecolor upper-cases; parse normalises to lower
		expect(e0.width).toBe(2.5);
		expect(e0.label).toBe('peering');
		const e1 = back.edges[1];
		expect(e1.arrow).toBe('end');
		expect(e1.dashed).toBe(false); // legacy normalization: key always present
		expect(e1.label).toBe('');
	});

	it('B8b: bare [link] and [link, dashed] keep their historical parsed shape', () => {
		const m: CanvasModel = {
			nodes: [
				{ id: 'n0', type: 'router', x: 0, y: 0, label: 'R1' },
				{ id: 'n1', type: 'box', x: 5, y: 0, label: 'B1' },
			],
			edges: [{ from: 'n0', to: 'n1', label: '', dashed: true }],
		};
		const back = parseCanvasSource(generateTikz(m))!;
		expect(back.edges).toEqual([{ from: 'n0', to: 'n1', dashed: true, label: '' }]);
	});

	it('B9: group membership rides the source as a comment and is recovered', () => {
		const m: CanvasModel = {
			nodes: [
				{ id: 'n0', type: 'router', x: 0, y: 0, label: 'A', group: 'gX' },
				{ id: 'n1', type: 'router', x: 4, y: 0, label: 'B', group: 'gX' },
				{ id: 'n2', type: 'box', x: 8, y: 0, label: 'C' },
			],
			edges: [],
		};
		const src = generateTikz(m);
		expect(src).toContain('% tikz-group:gX'); // compile-invisible carrier
		const back = parseCanvasSource(src)!;
		expect(back.nodes[0].group).toBe('gX');
		expect(back.nodes[1].group).toBe('gX');
		expect(back.nodes[2].group).toBeUndefined();
	});

	it('B10: node fill/stroke/line-width overrides survive via the definecolor palette', () => {
		const m: CanvasModel = {
			nodes: [{ id: 'n0', type: 'rect', x: 0, y: 0, label: 'A', fillColor: '#ff0000', strokeColor: '#00ff00', lineWidth: 2.5 }],
			edges: [],
		};
		const back = parseCanvasSource(generateTikz(m))!;
		expect(back.nodes[0].snippet).toBeUndefined(); // must stay a rect, not an opaque snippet
		expect(back.nodes[0]).toMatchObject({ type: 'rect', fillColor: '#ff0000', strokeColor: '#00ff00', lineWidth: 2.5 });
	});

	it('B10b: drawn strokes with colour/width keep their type, pts and overrides', () => {
		const m: CanvasModel = {
			nodes: [{ id: 'n0', type: 'line', x: 0, y: 0, label: '', pts: [[-1.5, 0], [1.5, 2]], strokeColor: '#123456', lineWidth: 3 }],
			edges: [],
		};
		const back = parseCanvasSource(generateTikz(m))!;
		expect(back.nodes[0].snippet).toBeUndefined(); // strict \draw[thick] used to miss these
		expect(back.nodes[0]).toMatchObject({ type: 'line', strokeColor: '#123456', lineWidth: 3 });
		expect(back.nodes[0].pts).toEqual([[-1.5, 0], [1.5, 2]]);
	});

	it('B13: styled variant pics recover type + overrides instead of degrading to snippets', () => {
		const m: CanvasModel = {
			nodes: [{ id: 'n0', type: 'router', x: 0, y: 0, label: 'R1', fillColor: '#ff0000', lineWidth: 2.5 }],
			edges: [],
		};
		const src = generateTikz(m);
		expect(src).toContain('routerv_tkff0000_def_l2_5'); // the variant pic name
		const back = parseCanvasSource(src)!;
		expect(back.nodes[0].type).toBe('router');
		expect(back.nodes[0].snippet).toBeUndefined();
		expect(back.nodes[0]).toMatchObject({ fillColor: '#ff0000', lineWidth: 2.5 });
	});

	it('B8+B9 end-to-end: committing the Source panel keeps groups and styled edges', async () => {
		const INIT = {
			figures: [{ label: 'Fig 1', hadModel: true, model: {
				nodes: [
					{ id: 'n0', type: 'router', x: -4, y: 0, label: 'R1', group: 'gX' },
					{ id: 'n1', type: 'box', x: 4, y: 0, label: 'B1', group: 'gX' },
				],
				edges: [{ from: 'n0', to: 'n1', label: 'x', lineStyle: 'dashdot', arrow: 'both', color: '#e91e63', width: 2 }],
			} }],
			initialTab: 0,
		};
		(globalThis as any).window.__TIKZ_INIT__ = INIT;
		await bootView();
		await flush();

		fire(registry['srcEditBtn'] as El, 'click', {}); // open the source editor
		await flush();
		const ta = registry['sourceEdit'] as El;
		expect(ta).toBeTruthy();
		fire(ta, 'keydown', { key: 'Enter', ctrlKey: true }); // commit unchanged
		await flush();

		const m = exportedModel();
		expect(m.nodes[0].group).toBe('gX'); // B9 — used to dissolve on any commit
		expect(m.nodes[1].group).toBe('gX');
		expect(m.edges).toHaveLength(1); // B8 — used to be dropped outright
		expect(m.edges[0]).toMatchObject({ from: 'n0', to: 'n1', label: 'x', lineStyle: 'dashdot', arrow: 'both', color: '#e91e63', width: 2 });
	});

	it('B12: group export carries the figure background', async () => {
		// The view booted with the FIRST test's INIT (module cache — one boot per
		// file), so the tint is set through the real UI control instead of INIT.
		const msgs: any[] = [];
		(globalThis as any).window.webviewApi = {
			postMessage: async (msg: any) => { if (msg.type === 'tikzCanvas:exportImage') msgs.push(msg); return { ok: true, filePath: '/tmp/g.svg' }; },
		};
		await bootView();
		await flush();

		// Tint the canvas via File-style background control → model.background.
		const bg = registry['bgColorInput'] as El;
		expect(bg).toBeTruthy();
		bg.value = '#eef3f8';
		fire(bg, 'change', {});
		await flush();

		const drop = (type: string, x: number): void => {
			fire(registry['canvasWrap'] as El, 'drop', { clientX: x, clientY: 350, dataTransfer: { getData: () => type } });
		};
		drop('router', 450);
		drop('router', 750);
		// The view boots once per test file and shares one mutable model (cycle-3
		// lesson) — earlier tests may have left nodes behind, so work off the two
		// FRESH drops rather than assuming a pristine canvas.
		const allIds = exportedModel().nodes.map((n: any) => n.id);
		const ids = allIds.slice(-2);
		expect(ids).toHaveLength(2);

		const svg = registry['canvas'] as El;
		const viewport = svg.children.find((c: El) => c._attrs && c._attrs.id === 'viewport');
		const nodesLayer = viewport.children.find((c: El) => c._attrs && c._attrs.id === 'nodes');
		const nodeEl = (id: string): El => nodesLayer.children.find((c: El) => c.dataset && c.dataset.id === id);

		// Multi-select both, right-click ▸ Export… — the shipped sub-model must
		// include the model-level background (B12), not just nodes+edges.
		fire(nodeEl(ids[0]), 'pointerdown', { clientX: 450, clientY: 350 });
		fire(nodeEl(ids[1]), 'pointerdown', { clientX: 750, clientY: 350, ctrlKey: true });
		expect(registry['stSel']!.textContent).toBe('Sel: 2');
		fire(svg, 'contextmenu', { clientX: 400, clientY: 300 });
		const menu = registry['ctxMenu'] as El;
		const exportItem = menu.children.find((c: El) => c.textContent === 'Export…');
		expect(exportItem).toBeTruthy();
		fire(exportItem, 'click', {});
		await flush();

		expect(msgs).toHaveLength(1);
		expect(msgs[0].model.background).toBe('#eef3f8');
		expect(msgs[0].model.nodes).toHaveLength(2);
	});
});
