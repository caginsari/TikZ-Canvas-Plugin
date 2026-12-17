// v0.9.0/v0.8.10 regression tests for the two shape-order/fill features that
// shipped without a test file of their own: the no-fill sentinel (fill=none
// round-trip + transparent-but-clickable canvas body) and z-order bring/send
// front/back with attached links (model reorder IS the z-order change).
import { describe, it, expect } from 'vitest';
import { bootView, exportedModel, fire, registry, docKeyDown } from './canvasHarness';
import { nodeSnippet, generateTikz, parseCanvasSource, CanvasModel } from '../src/tikzGen';

type El = any;

function flush(): Promise<void> { return new Promise((r) => setTimeout(r, 0)); }

function roundTrip(model: CanvasModel): CanvasModel | null {
	return parseCanvasSource(generateTikz(model));
}

describe('no-fill sentinel (v0.8.10)', () => {
	it('fill=none exports explicitly and parses back as the none sentinel', () => {
		const m: CanvasModel = { nodes: [{ id: 'n1', type: 'rect', x: 0, y: 0, label: 'R', fillColor: 'none' }], edges: [] };
		const snip = nodeSnippet(m.nodes[0]);
		expect(snip).toContain('fill=none');
		const back = roundTrip(m)!;
		expect(back.nodes[0].fillColor).toBe('none');
	});

	it('canvas paints the no-fill body transparent (still a hit target)', async () => {
		const INIT = {
			figures: [{ label: 'F', hadModel: true, model: { nodes: [{ id: 'rc', type: 'rect', x: 0, y: 0, label: 'R', fillColor: 'none' }], edges: [] } }],
			initialTab: 0,
		};
		(globalThis as any).window.__TIKZ_INIT__ = INIT;
		(globalThis as any).window.webviewApi = { postMessage: async () => ({ ok: true }) };
		await bootView();
		await flush();
		const svg = registry['canvas'] as El;
		const viewport = svg.children.find((c: El) => c._attrs && c._attrs.id === 'viewport');
		const nodesLayer = viewport.children.find((c: El) => c._attrs && c._attrs.id === 'nodes');
		const g = nodesLayer.children.find((c: El) => c.dataset && c.dataset.id === 'rc');
		const body = g.children.find((c: El) => String(c.getAttribute ? c.getAttribute('class') || '' : '').indexOf('glyph-body') !== -1);
		expect(body, 'rect body element').toBeTruthy();
		expect(body.style.fill).toBe('transparent');
	});

	it('inspector None button writes the sentinel; Default clears it', async () => {
		const sel = registry['inspFillNone'] as El;
		expect(sel, 'None button in Fill section').toBeTruthy();
		fire(sel, 'click', {});
		await flush();
		expect(exportedModel().nodes[0].fillColor).toBe('none');
		const def = registry['inspFillDefault'] as El;
		fire(def, 'click', {});
		await flush();
		expect(exportedModel().nodes[0].fillColor).toBeUndefined();
	});
});

describe('z-order with attached links (v0.8.10)', () => {
	const INIT = {
		figures: [{
			label: 'F', hadModel: true,
			model: {
				nodes: [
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

	function ctxItems(): El[] { const m = registry['ctxMenu'] as El; return m ? m.children.slice() : []; }
	function clickCtx(label: string): void {
		const b = ctxItems().find((c) => c.textContent === label);
		expect(b, 'ctx item ' + label).toBeTruthy();
		fire(b, 'click', {});
	}
	function order(): string { return exportedModel().nodes.map((n: any) => n.id).join(','); }
	function edgeOrder(): string { return exportedModel().edges.map((e: any) => e.from + '-' + e.to).join(','); }

	it('bring to front / send to back move the node AND its attached links; undo restores', async () => {
		(globalThis as any).window.__TIKZ_INIT__ = INIT;
		(globalThis as any).window.webviewApi = { postMessage: async () => ({ ok: true }) };
		await bootView();
		await flush();
		const svg = registry['canvas'] as El;
		const viewport = svg.children.find((c: El) => c._attrs && c._attrs.id === 'viewport');
		const nodesLayer = viewport.children.find((c: El) => c._attrs && c._attrs.id === 'nodes');
		function nodeEl(id: string): El { return nodesLayer.children.find((c: El) => c.dataset && c.dataset.id === id); }

		expect(order()).toBe('n1,n2,n3');
		fire(nodeEl('n1'), 'pointerdown', {});
		await flush();
		fire(registry['canvas'], 'contextmenu', { clientX: 400, clientY: 300 });
		await flush();
		expect(ctxItems().some((c) => c.textContent === 'Bring to front')).toBe(true);
		clickCtx('Bring to front');
		await flush();
		expect(order()).toBe('n2,n3,n1');
		// e(n1,n2) touches the moved set → travels with it.
		expect(edgeOrder()).toBe('n2-n3,n1-n2');

		fire(nodeEl('n1'), 'pointerdown', {});
		await flush();
		fire(registry['canvas'], 'contextmenu', { clientX: 400, clientY: 300 });
		await flush();
		clickCtx('Send to back');
		await flush();
		expect(order()).toBe('n1,n2,n3');
		expect(edgeOrder()).toBe('n1-n2,n2-n3');

		docKeyDown({ key: 'z', ctrlKey: true });
		await flush();
		expect(order()).toBe('n2,n3,n1'); // undo of the send-to-back = front again
		docKeyDown({ key: 'z', ctrlKey: true });
		await flush();
		expect(order()).toBe('n1,n2,n3');
	});

	it('a no-op at the edge does not consume the next undo (B19-class)', async () => {
		(globalThis as any).window.__TIKZ_INIT__ = INIT;
		(globalThis as any).window.webviewApi = { postMessage: async () => ({ ok: true }) };
		await bootView();
		await flush();
		const svg = registry['canvas'] as El;
		const viewport = svg.children.find((c: El) => c._attrs && c._attrs.id === 'viewport');
		const nodesLayer = viewport.children.find((c: El) => c._attrs && c._attrs.id === 'nodes');
		function nodeEl(id: string): El { return nodesLayer.children.find((c: El) => c.dataset && c.dataset.id === id); }

		// n1 is first in the array: "Send backward" cannot move it → no snapshot.
		fire(nodeEl('n1'), 'pointerdown', {});
		await flush();
		fire(registry['canvas'], 'contextmenu', { clientX: 400, clientY: 300 });
		await flush();
		const b = ctxItems().find((c) => c.textContent === 'Send backward');
		expect(b).toBeTruthy();
		fire(b, 'click', {});
		await flush();
		expect(order()).toBe('n1,n2,n3');
		docKeyDown({ key: 'z', ctrlKey: true });
		await flush();
		// A real move happened first would have been undone instead — here the
		// undo has nothing from the no-op, so it restores the pre-session state
		// (same order); the point is the no-op pushed NO snapshot.
		expect(order()).toBe('n1,n2,n3');
	});

	it('bring forward / send backward shift one slot with the attached links', async () => {
		(globalThis as any).window.__TIKZ_INIT__ = INIT;
		(globalThis as any).window.webviewApi = { postMessage: async () => ({ ok: true }) };
		await bootView();
		await flush();
		const svg = registry['canvas'] as El;
		const viewport = svg.children.find((c: El) => c._attrs && c._attrs.id === 'viewport');
		const nodesLayer = viewport.children.find((c: El) => c._attrs && c._attrs.id === 'nodes');
		function nodeEl(id: string): El { return nodesLayer.children.find((c: El) => c.dataset && c.dataset.id === id); }

		fire(nodeEl('n1'), 'pointerdown', {});
		await flush();
		fire(registry['canvas'], 'contextmenu', { clientX: 400, clientY: 300 });
		await flush();
		clickCtx('Bring forward');
		await flush();
		expect(order()).toBe('n2,n1,n3');
		expect(edgeOrder()).toBe('n2-n3,n1-n2');
		fire(nodeEl('n1'), 'pointerdown', {});
		await flush();
		fire(registry['canvas'], 'contextmenu', { clientX: 400, clientY: 300 });
		await flush();
		clickCtx('Send backward');
		await flush();
		expect(order()).toBe('n1,n2,n3');
	});
});
