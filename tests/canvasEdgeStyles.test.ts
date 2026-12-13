// v0.8.0 §4.3/§4.5: edge stroke patterns + arrowheads (model → canvas preview
// → TikZ export) and the Link-tool style dropdown that replaces the old
// separate eBGP / solid-link buttons.
import { describe, it, expect } from 'vitest';
import { bootView, registry, fire } from './canvasHarness';
import { generateTikz, edgeLineStyle, edgeArrow } from '../src/tikzGen';

type El = any;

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
	const edges = viewport.children.find((c: El) => c._attrs && c._attrs.id === 'edges');
	return edges.children[0];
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

	it('Link tool carries a stroke-pattern dropdown for new links (eBGP button gone)', async () => {
		(globalThis as any).window.__TIKZ_INIT__ = INIT;
		(globalThis as any).window.webviewApi = { postMessage: async () => ({ ok: true }) };
		await bootView();
		await flush();

		expect(registry['tool-edgeDashed']).toBeFalsy(); // redundant button removed (§4.5)
		const sel = registry['linkStyleSel'] as El;
		expect(sel).toBeTruthy();
		expect(sel.children.map((o: El) => o.textContent)).toEqual(['Solid', 'Dashed', 'Dash-dot']);
		sel.value = 'dashdot';
		fire(sel, 'change', {});
		await flush();
		expect(registry['stHint'].textContent).toContain('dash-dot');
	});
});