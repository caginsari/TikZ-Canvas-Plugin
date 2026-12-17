// v0.8.0 §4.3/§4.5: edge stroke patterns + arrowheads (model → canvas preview
// → TikZ export) and the Link-tool style dropdown that replaces the old
// separate eBGP / solid-link buttons.
import { describe, it, expect } from 'vitest';
import { bootView, docKeyDown, registry, fire, exportedModel, toolbarBtns, svgEl } from './canvasHarness';
import { generateTikz, edgeLineStyle, edgeArrow } from '../src/tikzGen';

type El = any;

function toolBtn(name: string): El { return toolbarBtns.find((b) => b.dataset.tool === name); }

function nodeEl(id: string): El {
	const svg = registry['canvas'] as El;
	const viewport = svg.children.find((c: El) => c._attrs && c._attrs.id === 'viewport');
	const nodes = viewport.children.find((c: El) => c._attrs && c._attrs.id === 'nodes');
	return nodes.children.find((c: El) => c.dataset && c.dataset.id === id);
}

function flush(): Promise<void> {
	return new Promise((r) => setTimeout(r, 0));
}

const INIT = {
	figures: [
		{
			label: 'Fig 1', hadModel: true,
			model: {
				nodes: [
					{ id: 'a', type: 'router', x: 0, y: 0, label: 'A' },
					{ id: 'b', type: 'router', x: 6, y: 0, label: 'B' },
				],
				// All edge fields at once: this boot also proves makeFigure no longer
				// drops colour/width/style/arrow on reopen (the v0.2.0 stripping bug).
				edges: [{ from: 'a', to: 'b', label: '', lineStyle: 'dashdot', arrow: 'both', color: '#e91e63', width: 2.5 }],
			},
		},
	],
	initialTab: 0,
};

function edgeGroup(): El {
	// Layers are created via ensureLayer (attribute id, not the .id setter), so
	// they are not in the registry — walk svg ▸ viewport  edges instead.
	const svg = registry['canvas'] as El;
	const viewport = svg.children.find((c: El) => c._attrs && c._attrs.id === 'viewport');
	// v0.9.1: merged content layer — links are the .edge-class <g>s in it.
	const layer = viewport.children.find((c: El) => c._attrs && c._attrs.id === 'nodes');
	return layer.children.filter((c: El) => c._classes.has('edge'))[0];
}

function arrowHeads(g: El): El[] {
	return g.children.filter((c: El) => c._classes && c._classes.has('glyph-arrowhead'));
}

describe('edge line styles + arrowheads (v0.8.0)', () => {
	it('TikZ export emits dash patterns and arrow tips', () => {
		const model = {
			nodes: [{ id: 'a', type: 'router', x: 0, y: 0, label: 'A' }, { id: 'b', type: 'router', x: 5, y: 0, label: 'B' }],
			edges: [
				{ from: 'a', to: 'b', lineStyle: 'dashdot', arrow: 'both' },
				{ from: 'b', to: 'a', dashed: true, arrow: 'end' }, // legacy fallback
				{ from: 'a', to: 'b' }, // historical plain link
			],
		} as any;
		const code = generateTikz(model, []);
		expect(code).toContain('\\draw[link, dash dot, <->]');
		expect(code).toContain('\\draw[link, dashed, ->]');
		expect(code).toContain('\\draw[link] (a) -- (b);');
	});

	it('legacy dashed edges keep their pattern; absent fields mean solid/none', () => {
		expect(edgeLineStyle({ from: 'a', to: 'b', dashed: true } as any)).toBe('dashed');
		expect(edgeLineStyle({ from: 'a', to: 'b' } as any)).toBe('solid');
		expect(edgeArrow({ from: 'a', to: 'b' } as any)).toBe('none');
		expect(edgeArrow({ from: 'a', to: 'b', arrow: 'both' } as any)).toBe('both');
	});

	it('canvas previews dash-dot + both arrowheads; format row mirrors the edge', async () => {
		(globalThis as any).window.__TIKZ_INIT__ = INIT;
		(globalThis as any).window.webviewApi = { postMessage: async () => ({ ok: true }) };
		await bootView();
		await flush();

		const g = edgeGroup();
		expect(g._classes.has('edge-dashdot')).toBe(true);
		expect(arrowHeads(g).length).toBe(2);
		// colour + width survived makeFigure and paint inline on the stroke/heads
		const fg = g.children.find((c: El) => c._classes && c._classes.has('edge-line'));
		expect(fg.style.stroke).toBe('#e91e63');
		expect(fg.style.strokeWidth).toBe('2.5');
		expect(arrowHeads(g)[0].style.fill).toBe('#e91e63');

		// select the link → inspector controls wake up with its values
		const hit = g.children.find((c: El) => c._classes && c._classes.has('edge-hit'));
		fire(hit, 'click', {});
		await flush();
		const styleDd = registry['edgeStyleDd'] as El;
		const arrowDd = registry['edgeArrowDd'] as El;
		expect(styleDd.disabled).toBe(false);
		expect(styleDd.value).toBe('dashdot');
		expect(arrowDd.value).toBe('both');

		// switch to solid → pattern class gone, model field cleared
		styleDd.value = 'solid';
		fire(styleDd, 'change', {});
		await flush();
		const g2 = edgeGroup();
		expect(g2._classes.has('edge-dashdot')).toBe(false);
		expect(registry['edgeStyleDd'].value).toBe('solid');

		// arrowheads down to one end
		arrowDd.value = 'end';
		fire(arrowDd, 'change', {});
		await flush();
		expect(arrowHeads(edgeGroup()).length).toBe(1);
	});

	it('Link tool carries a split-caret pattern picker (no separate dropdown, eBGP button gone)', async () => {
		(globalThis as any).window.__TIKZ_INIT__ = INIT;
		(globalThis as any).window.webviewApi = { postMessage: async () => ({ ok: true }) };
		await bootView();
		await flush();

		expect(registry['tool-edgeDashed']).toBeFalsy(); // redundant button removed (§4.5)
		expect(registry['linkStyleSel']).toBeFalsy();    // the stray separate <select> is gone (v0.8.1)
		const caret = registry['linkStyleBtn'] as El;
		expect(caret).toBeTruthy();
		// v0.8.6: the gallery edits a SELECTED link or arms new-link defaults —
		// drop any leftover selection from earlier phases so this phase tests
		// the arming path.
		docKeyDown({ key: 'Escape' });
		// The caret rides right after the Link button — one attached control.
		fire(caret, 'click', {});
		await flush();
		const pop = registry['linkStylePop'] as El;
		expect(pop).toBeTruthy();
		expect(pop.hidden).toBe(false);
		// v0.8.6 gallery: a pattern chip row over a 4×3 routing × arrowhead grid.
		const patRow = pop.children[0] as El;
		const grid = pop.children[1] as El;
		expect(patRow.className).toContain('ls-pat-row');
		expect(patRow.children.map((c: El) => c.textContent)).toEqual(['Solid', 'Dashed', 'Dotted', 'Dash-dot']);
		expect(grid.className).toContain('ls-grid');
		expect(grid.children.length).toBe(12); // 4 routes × 3 arrowhead states
		// Picking Dash-dot closes the popup and arms it for new links.
		const dd = patRow.children.find((c: El) => c.textContent === 'Dash-dot') as El;
		fire(dd, 'click', {});
		await flush();
		expect(pop.hidden).toBe(true);
		expect(registry['stHint'].textContent).toContain('dash-dot');

		// A link created now carries the picked pattern end-to-end. (The view
		// IIFE is shared per file — earlier tests mutated the model, so count
		// relative to what exists before this scenario.)
		const before = exportedModel().edges.length;
		const ids = exportedModel().nodes.map((n: any) => n.id);
		fire(toolBtn('edge'), 'click', {});
		fire(nodeEl(ids[0]), 'pointerdown', { clientX: 450, clientY: 350 });
		fire(nodeEl(ids[1]), 'pointerdown', { clientX: 750, clientY: 350 });
		await flush();
		const edges = exportedModel().edges;
		expect(edges).toHaveLength(before + 1);
		expect(edges[edges.length - 1].lineStyle).toBe('dashdot');
	});

	it('creating a link lands in Select mode with the new link selected (Inspector wakes up)', async () => {
		(globalThis as any).window.__TIKZ_INIT__ = INIT;
		(globalThis as any).window.webviewApi = { postMessage: async () => ({ ok: true }) };
		await bootView();
		await flush();

		const before = exportedModel().edges.length;
		const ids = exportedModel().nodes.map((n: any) => n.id);
		fire(toolBtn('edge'), 'click', {});
		// Drag-to-connect (the drag flow lands in Select with the new link
		// selected; click-click stays armed for multi-link drawing).
		fire(nodeEl(ids[0]), 'pointerdown', { clientX: 450, clientY: 350 });
		// Screen point of node b (6 cm) through the live viewport transform.
		const vp = (registry['canvas'] as El).children.find((c: El) => c._attrs && c._attrs.id === 'viewport');
		const tm = /translate\((-?[\d.]+),(-?[\d.]+)\) scale\(([\d.]+)\)/.exec(vp._attrs.transform || '');
		const bx = 6 * 45 * Number(tm![3]) + Number(tm![1]);
		const by = Number(tm![2]);
		fire(svgEl, 'pointermove', { clientX: bx - 60, clientY: by });
		fire(svgEl, 'pointerup', { clientX: bx, clientY: by });
		await flush();

		// Tool auto-returned to Select and the fresh link is the selection:
		// the format-row link controls are live and the Inspector shows Edge.
		expect((registry['tool-select'] as El).classList.contains('active')).toBe(true);
		expect((registry['edgeStyleDd'] as El).disabled).toBe(false);
		expect(registry['inspectorBody']._innerHTML).toContain('Link ·');

		// The Edge inspector edits the NEW link (it is the selection): Graphic
		// Styles tip controls, label, and delete — all relative to the shared
		// per-file model. v0.8.4: the panel writes EXPLICIT start/end tips
		// (arrows.meta syntax) and supersedes the legacy `arrow` mirror.
		const ss = registry['gsStartStyle'] as El;
		ss.value = 'none';
		fire(ss, 'change', {});
		await flush();
		const ar = registry['gsEndStyle'] as El;
		ar.value = 'arrow';
		fire(ar, 'change', {});
		await flush();
		expect(exportedModel().edges[before].startArrow).toBe('none');
		expect(exportedModel().edges[before].endArrow).toBe('arrow');
		expect(exportedModel().edges[before].arrow).toBeUndefined();
		const lb = registry['inspEdgeLabel'] as El;
		lb.value = 'peer';
		fire(lb, 'change', {});
		await flush();
		expect(exportedModel().edges[before].label).toBe('peer');

		fire(registry['inspEdgeDelete'] as El, 'click', {});
		await flush();
		expect(exportedModel().edges).toHaveLength(before);
	});

	it('the Link caret shares ONE stretching box with the Link button (equal heights)', async () => {
		(globalThis as any).window.__TIKZ_INIT__ = INIT;
		await bootView();
		await flush();
		const linkBtn = registry['tool-edge'] as El;
		const caret = registry['linkStyleBtn'] as El;
		expect(caret).toBeTruthy();
		// Same .split-btn wrapper → align-items:stretch gives both faces one height.
		expect(linkBtn.parentNode).toBe(caret.parentNode);
		expect((linkBtn.parentNode as El)._classes.has('split-btn')).toBe(true);
	});
});
