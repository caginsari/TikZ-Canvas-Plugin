// v0.9.0/v0.8.10 regression tests for the no-fill sentinel (fill=none round-trip
// + transparent-but-clickable canvas body) and z-order bring/send front/back with
// attached links (model reorder IS the z-order change). ONE boot per file: the
// view module boots once per test file, so every check below runs inside a single
// `it` against one shared model — a second bootView() in this file would be a
// no-op import and see the stale model (the mistake CI caught here).
import { describe, it, expect } from 'vitest';
import { bootView, exportedModel, fire, registry, docKeyDown } from './canvasHarness';

type El = any;

function flush(): Promise<void> { return new Promise((r) => setTimeout(r, 0)); }

const INIT = {
	figures: [{
		label: 'F', hadModel: true,
		model: {
			nodes: [
				{ id: 'rc', type: 'rect', x: -4, y: 0, label: 'RECT1', fillColor: 'none' },
				{ id: 'n1', type: 'rect', x: -2, y: 0, label: 'A' },
				{ id: 'n2', type: 'rect', x: 0, y: 0, label: 'B' },
				{ id: 'n3', type: 'rect', x: 2, y: 0, label: 'C' },
			],
			edges: [
				{ from: 'n1', to: 'n2', label: '', dashed: false },
				{ from: 'n2', to: 'n3', label: '', dashed: false },
			],
		},
	}],
	initialTab: 0,
};

describe('no-fill sentinel + z-order with attached links (v0.8.10)', () => {
	it('none paints transparent; None/Default write+clear; z moves carry links; no-op eats no undo', async () => {
		(globalThis as any).window.__TIKZ_INIT__ = INIT;
		(globalThis as any).window.webviewApi = { postMessage: async () => ({ ok: true }) };
		await bootView();
		await flush();

		const svg = registry['canvas'] as El;
		const viewport = svg.children.find((c: El) => c._attrs && c._attrs.id === 'viewport');
		const nodesLayer = viewport.children.find((c: El) => c._attrs && c._attrs.id === 'nodes');
		function nodeEl(id: string): El { return nodesLayer.children.find((c: El) => c.dataset && c.dataset.id === id); }
		// The view counts two presses on the same node inside 450 ms as a
		// double-click and opens the in-place label editor — whose `typing`
		// guard then swallows Ctrl+Z. Real users get that behaviour by design;
		// this suite re-selects nodes fast, so keep presses on one node apart.
		let lastDown = { id: '', t: 0 };
		async function sel(id: string): Promise<void> {
			const now = Date.now();
			if (lastDown.id === id && now - lastDown.t < 500) await new Promise((r) => setTimeout(r, 500 - (now - lastDown.t)));
			lastDown = { id: id, t: Date.now() };
			fire(nodeEl(id), 'pointerdown', {});
			fire(registry['canvas'], 'pointerup', { clientX: 400, clientY: 300 });
			await flush();
		}
		function bodyOf(id: string): El {
			return nodeEl(id).children.find((c: El) => String(c.getAttribute ? c.getAttribute('class') || '' : '').indexOf('glyph-body') !== -1);
		}
		const model = () => exportedModel();
		const order = () => model().nodes.map((n: any) => n.id).join(',');
		const edgeOrder = () => model().edges.map((e: any) => e.from + '-' + e.to).join(',');
		function ctx(label: string): El {
			fire(registry['canvas'], 'contextmenu', { clientX: 400, clientY: 300 });
			const m = registry['ctxMenu'] as El;
			const b = (m ? m.children.slice() : []).find((c) => c.textContent === label);
			expect(b, 'ctx item ' + label).toBeTruthy();
			fire(b, 'click', {});
		}

		// --- no-fill sentinel -------------------------------------------------
		expect(model().nodes[0].fillColor).toBe('none'); // init carries it
		expect(bodyOf('rc').style.fill).toBe('transparent'); // clickable, not none
		await sel('rc');
		const def = registry['inspFillDefault'] as El;
		expect(def, 'Fill section Default button').toBeTruthy();
		fire(def, 'click', {});
		await flush();
		expect(model().nodes[0].fillColor).toBeUndefined();
		const noneBtn = registry['inspFillNone'] as El;
		expect(noneBtn, 'Fill section None button').toBeTruthy();
		fire(noneBtn, 'click', {});
		await flush();
		expect(model().nodes[0].fillColor).toBe('none');
		expect(bodyOf('rc').style.fill).toBe('transparent');

		// --- z-order: front pins last, attached link travels ------------------
		expect(order()).toBe('rc,n1,n2,n3');
		await sel('n1');
		ctx('Bring to front');
		await flush();
		expect(order()).toBe('rc,n2,n3,n1');
		expect(edgeOrder()).toBe('n2-n3,n1-n2'); // e(n1,n2) touches the moved set

		// --- back pins first ---------------------------------------------------
		await sel('n1');
		ctx('Send to back');
		await flush();
		expect(order()).toBe('n1,rc,n2,n3');
		expect(edgeOrder()).toBe('n1-n2,n2-n3');

		// --- forward swaps one slot --------------------------------------------
		await sel('n1');
		ctx('Bring forward');
		await flush();
		expect(order()).toBe('rc,n1,n2,n3');
		expect(edgeOrder()).toBe('n2-n3,n1-n2');

		// --- a no-op at the edge pushes NO undo snapshot (B22) -----------------
		// n3 is last: "Bring forward" cannot move it.
		await sel('n3');
		const before = order();
		fire(registry['canvas'], 'contextmenu', { clientX: 400, clientY: 300 });
		await flush();
		const m = registry['ctxMenu'] as El;
		const b = (m ? m.children.slice() : []).find((c) => c.textContent === 'Bring forward');
		expect(b).toBeTruthy();
		fire(b, 'click', {});
		await flush();
		expect(order()).toBe(before); // nothing moved…
		// …so the next Ctrl+Z must undo a REAL move, not be swallowed: make one.
		await sel('n2');
		ctx('Bring to front');
		await flush();
		expect(order()).toBe('rc,n1,n3,n2');
		docKeyDown({ key: 'z', ctrlKey: true });
		await flush();
		expect(order()).toBe(before); // the no-op consumed nothing
	});
});
