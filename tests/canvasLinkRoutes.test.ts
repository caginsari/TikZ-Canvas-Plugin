import { describe, it, expect } from 'vitest';
import { generateTikz, parseCanvasSource, edgeRouteBends } from '../src/tikzGen';

// v0.8.6: routed links (elbow / zigzag / curve) — export syntax, source
// round-trip, the Link caret gallery, library removal and the select-all
// hardening all get regressions here.

const SVG_A = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#fff"/></svg>';

(globalThis as any).window.__TIKZ_INIT__ = {
	libraries: [
		{ id: 'lib-a', name: 'Alpha Logos', items: [{ id: 'ia', label: 'alpha', src: SVG_A }] },
	],
	isNew: true,
	hadModel: false,
	model: {
		nodes: [
			{ id: 'n-img', type: 'image', x: -3, y: 2, label: 'alpha', imageId: 'ia', scaleX: 1, scaleY: 1, rotation: 0 },
		],
		edges: [],
	},
};

const posted: any[] = [];
(globalThis as any).window.webviewApi = {
	postMessage: (m: any) => {
		posted.push(m);
		if (m.type === 'tikzCanvas:removeLibrary') {
			return Promise.resolve({ ok: true, libraries: [], removed: { id: m.id, name: 'Alpha Logos', items: 1 } });
		}
		return Promise.resolve({ ok: true });
	},
};

import { bootView, docKeyDown, exportedModel, fire, registry, toolbarBtns } from './canvasHarness';

type El = any;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const drop = (x: number, y: number) => fire(registry['canvasWrap'] as El, 'drop', { clientX: x, clientY: y, dataTransfer: { getData: () => 'router' } });

function modelWith(route?: string): any {
	return {
		nodes: [
			{ id: 'n0', type: 'rect', x: 0, y: 0, label: 'a' },
			{ id: 'n1', type: 'rect', x: 4, y: 2, label: 'b' },
		],
		edges: [{ from: 'n0', to: 'n1', label: '', dashed: false, ...(route ? { route } : {}) }],
	};
}

describe('routed links — export + round-trip (v0.8.6)', () => {
	it('elbow emits a |- / -| path, zigzag numeric bends, curve controls', () => {
		const elbow = generateTikz(modelWith('elbow'));
		// Horizontal-dominant chord (4cm vs 2cm) → horizontal-first operator.
		expect(elbow).toContain(') -| (');
		const vert = generateTikz({
			nodes: [
				{ id: 'n0', type: 'rect', x: 0, y: 0, label: 'a' },
				{ id: 'n1', type: 'rect', x: 1, y: 5, label: 'b' },
			],
			edges: [{ from: 'n0', to: 'n1', label: '', dashed: false, route: 'elbow' }],
		});
		expect(vert).toContain(') |- (');

		const zig = generateTikz(modelWith('zigzag'));
		expect(/-- \(-?[\d.]+,-?[\d.]+\) -- \(-?[\d.]+,-?[\d.]+\) -- \(/.test(zig)).toBe(true);

		const curve = generateTikz(modelWith('curve'));
		expect(curve).toContain('.. controls (');
		expect(curve).toContain(') .. (');

		// Straight stays the historical chord byte-for-byte.
		expect(generateTikz(modelWith())).toContain('(n0) -- (n1)');
	});

	it('parses every route back off the generated source', () => {
		for (const route of ['elbow', 'zigzag', 'curve'] as const) {
			const back = parseCanvasSource(generateTikz(modelWith(route)));
			expect(back).toBeTruthy();
			expect(back!.edges[0].route).toBe(route);
			expect(back!.edges[0].from).toBe('n0');
			expect(back!.edges[0].to).toBe('n1');
		}
		const straight = parseCanvasSource(generateTikz(modelWith()));
		expect(straight!.edges[0].route).toBeUndefined();
	});

	it('edgeRouteBends follows the documented axis rules', () => {
		const h = edgeRouteBends('elbow', 0, 0, 4, 1); // horizontal-dominant
		expect(h.op).toBe('-|');
		expect(h.bends).toEqual([[4, 0]]);
		const v = edgeRouteBends('elbow', 0, 0, 1, 4); // vertical-dominant
		expect(v.op).toBe('|-');
		expect(v.bends).toEqual([[0, 4]]);
		const z = edgeRouteBends('zigzag', 0, 0, 4, 2);
		expect(z.bends).toEqual([[2, 0], [2, 2]]);
		const c = edgeRouteBends('curve', 0, 0, 4, 0); // horizontal chord: ctrl above/below mid
		expect(c.ctrl![0]).toBeCloseTo(2);
		expect(Math.abs(c.ctrl![1])).toBeCloseTo(1); // quarter of the 4cm chord
	});
});

describe('Link caret gallery + library removal (view)', () => {
	it('gallery shows 12 presets; picking one arms new links end-to-end', async () => {
		await bootView();
		const caret = registry['linkStyleBtn'] as El;
		fire(caret, 'click', {});
		await flush0();
		const pop = registry['linkStylePop'] as El;
		expect(pop.hidden).toBe(false);
		const grid = pop.children[1];
		expect(grid.children.length).toBe(12);
		const preset = grid.children.find((c: El) => c.dataset.route === 'elbow' && c.dataset.tips === 'both');
		expect(preset).toBeTruthy();
		expect(preset.classList.contains('on')).toBe(false);
		fire(preset, 'click', {});
		await flush0();
		expect(pop.hidden).toBe(true);
		expect(registry['stHint'].textContent).toContain('elbow');

		drop(300, 300); drop(900, 300); // two routers to link
		const ids = exportedModel().nodes.map((n: any) => n.id).filter((id: string) => id !== 'n-img');
		expect(ids).toHaveLength(2);
		fire(toolBtn('edge'), 'click', {});
		fire(nodeEl(ids[0]), 'pointerdown', { clientX: 450, clientY: 350 });
		fire(nodeEl(ids[1]), 'pointerdown', { clientX: 750, clientY: 350 });
		await flush0();
		const edges = exportedModel().edges;
		expect(edges).toHaveLength(1);
		expect(edges[0].route).toBe('elbow');
		expect(edges[0].arrow).toBe('both');

		// The routed link paints a real path (not the chord) and stays selectable.
		const layer = edgeLayer();
		const g = layer.children.find((c: El) => c._classes && c._classes.has('edge'));
		const hit = g.children.find((c: El) => c._classes && c._classes.has('edge-hit'));
		expect(String(hit.tagName).toLowerCase()).toBe('path');
		fire(toolBtn('select'), 'click', {});
		fire(hit, 'click', {});
		await flush0();
		// With the link selected the gallery edits it: straight + no arrows.
		fire(caret, 'click', {});
		await flush0();
		const grid2 = registry['linkStylePop'].children[1];
		expect(grid2.children.find((c: El) => c.dataset.route === 'elbow' && c.dataset.tips === 'both').classList.contains('on')).toBe(true);
		fire(grid2.children.find((c: El) => c.dataset.route === 'straight' && c.dataset.tips === 'none'), 'click', {});
		await flush0();
		const e2 = exportedModel().edges[0];
		expect(e2.route).toBeUndefined();
		expect(e2.arrow).toBeUndefined();
		expect(registry['edgeRouteDd'].value).toBe('straight');
	});

	it('the ✕ on an imported section removes the library and inlines placed artwork', async () => {
		const wrap = registry['libraryWrap'] as El;
		const sections = () => wrap.children.filter((c: El) => c._classes && c._classes.has('lib-imported-section'));
		expect(sections()).toHaveLength(1);
		const title = sections()[0].children[0];
		const removeBtn = title.children.find((c: El) => c.className && String(c.className).indexOf('lib-remove') !== -1);
		expect(removeBtn).toBeTruthy();

		// Cancel leaves everything untouched.
		fire(removeBtn, 'click', {});
		await flush0();
		const card = registry['libConfirm'] as El;
		expect(card).toBeTruthy();
		const rowOf = (el: El) => el.children[0].children.find((c: El) => c.className && String(c.className).indexOf('tkz-confirm-row') !== -1);
		const cancel = rowOf(card).children.find((c: El) => c.textContent === 'Cancel');
		fire(cancel, 'click', {});
		await flush0();
		// The registry keeps the id reference; what matters is that the card left
		// the document.
		expect(card.parentNode).toBeFalsy();
		expect(sections()).toHaveLength(1);

		// Confirm posts the removal; placed nodes keep an inline copy.
		fire(removeBtn, 'click', {});
		await flush0();
		const card2 = registry['libConfirm'] as El;
		const ok = rowOf(card2).children.find((c: El) => c.textContent === 'Remove library');
		fire(ok, 'click', {});
		await flush0();
		const req = posted.filter((m) => m.type === 'tikzCanvas:removeLibrary');
		expect(req).toHaveLength(1);
		expect(req[0].id).toBe('lib-a');
		expect(sections()).toHaveLength(0);
		const imgNode = exportedModel().nodes.find((n: any) => n.id === 'n-img');
		expect(imgNode.imgSrc).toBe(SVG_A);
	});

	it('selecting every node (marquee over all) stays sane and keeps the page intact', async () => {
		const bodyBefore = document.body.children.length;
		await sleep(500); // out of the background double-click window
		fire(toolBtn('select'), 'click', {}); // marquee only arms in select mode
		drop(300, 300); drop(900, 300); drop(600, 520); drop(450, 180);
		const c = registry['canvas'] as El;
		fire(c, 'pointerdown', { button: 0, pointerId: 71, clientX: 60, clientY: 40 });
		fire(c, 'pointermove', { button: 0, pointerId: 71, clientX: 600, clientY: 350 });
		fire(c, 'pointerup', { button: 0, pointerId: 71, clientX: 1140, clientY: 660 });
		await flush0();
		// The commit trace is the contract; the bar keeps the marquee message
		// (v0.8.6 stopped syncPanels from stomping it with the image explainer).
		const logs = posted.filter((m) => m.type === 'tikzCanvas:log').map((m) => m.msg).join(' | ');
		expect(logs).toContain('marquee commit:');
		expect(registry['stSel'].textContent).toBe('Sel: 7');
		expect(registry['stHint'].textContent).toContain('Marquee selected');
		expect(document.body.children.length).toBe(bodyBefore); // no stray overlays
		// The selection is real: Delete carries every node away.
		docKeyDown({ key: 'Delete' });
		await flush0();
		expect(exportedModel().nodes).toHaveLength(0);
	});
});

// ---- tiny helpers mirroring the other canvas suites -----------------------
function flush0(): Promise<void> { return new Promise((r) => setTimeout(r, 0)); }
function toolBtn(name: string): El { return toolbarBtns.find((b: El) => b.dataset.tool === name); }
function nodeEl(id: string): El {
	const svg = registry['canvas'] as El;
	const viewport = svg.children.find((c: El) => c._attrs && c._attrs.id === 'viewport');
	const nodes = viewport.children.find((c: El) => c._attrs && c._attrs.id === 'nodes');
	return nodes.children.find((c: El) => c.dataset && c.dataset.id === id);
}
function edgeLayer(): El {
	const svg = registry['canvas'] as El;
	const viewport = svg.children.find((c: El) => c._attrs && c._attrs.id === 'viewport');
	// v0.9.1: merged content layer (nodes + links interleaved by global z).
	return viewport.children.find((c: El) => c._attrs && c._attrs.id === 'nodes');
}
