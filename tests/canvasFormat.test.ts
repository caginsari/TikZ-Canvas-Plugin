import { describe, it, expect } from 'vitest';
import { bootView, exportedModel, fire, registry, svgEl, toolbarBtns } from './canvasHarness';
type El = any;

(globalThis as any).window.__TIKZ_INIT__ = { isNew: true, hadModel: false, model: { nodes: [], edges: [] } };

function toolBtn(name: string): El { return toolbarBtns.find((b) => b.dataset.tool === name); }

// B/I/U label formatting. Before the fix the bold/italic buttons only wrote
// model fields that reached the TikZ export — the canvas <text> never got
// font-weight/font-style/text-decoration, so "B" looked like a no-op on
// screen, and underline was not wired at all (disabled mockup button). These
// tests pin BOTH halves: the model field AND the rendered attribute.

describe('B/I/U label formatting', () => {
	it('bold/italic/underline style the model and the rendered label, and toggle off', async () => {
		await bootView();
		fire(registry['canvasWrap'] as El, 'drop', { clientX: 300, clientY: 300, dataTransfer: { getData: () => 'rect' } });
		const id = exportedModel().nodes[0].id;
		const layer = svgEl.children[1].children.find((c: El) => c._attrs && c._attrs.id === 'nodes');
		const gOf = () => layer.children.find((c: El) => c.dataset.id === id);
		const labelOf = () => gOf().children.find((c: El) => c.tagName === 'TEXT');

		fire(gOf() as El, 'pointerdown', { button: 0, pointerId: 50, clientX: 300, clientY: 300 });
		fire(registry['canvas'] as El, 'pointerup', {});

		fire(registry['boldBtn'] as El, 'click', {});
		expect(exportedModel().nodes[0].fontWeight).toBe('bold');
		expect(labelOf().getAttribute('font-weight')).toBe('bold');

		fire(registry['underlineBtn'] as El, 'click', {});
		expect(exportedModel().nodes[0].underline).toBe(true);
		expect(labelOf().getAttribute('text-decoration')).toBe('underline');

		// v0.8.5: B and I are independent — italic ADDS to bold ('bolditalic');
		// underline is independent and stays on
		fire(registry['italicBtn'] as El, 'click', {});
		const n1 = exportedModel().nodes[0];
		expect(n1.fontWeight).toBe('bolditalic');
		expect(n1.underline).toBe(true);
		expect(labelOf().getAttribute('font-style')).toBe('italic');
		expect(labelOf().getAttribute('font-weight')).toBe('bold');

		// toggling the active formats off clears model field + attributes
		fire(registry['italicBtn'] as El, 'click', {});
		expect(exportedModel().nodes[0].fontWeight).toBe('bold'); // bold survives
		fire(registry['boldBtn'] as El, 'click', {});
		fire(registry['underlineBtn'] as El, 'click', {});
		const n2 = exportedModel().nodes[0];
		expect(n2.fontWeight).toBeUndefined();
		expect(n2.underline).toBeUndefined();
		expect(labelOf().getAttribute('font-style')).toBeNull();
		expect(labelOf().getAttribute('font-weight')).toBeNull();
		expect(labelOf().getAttribute('text-decoration')).toBeNull();
	});

	it('the Inspector checkbox drives the same underline flag', async () => {
		await bootView();
		fire(registry['canvasWrap'] as El, 'drop', { clientX: 300, clientY: 300, dataTransfer: { getData: () => 'rect' } });
		const m = exportedModel();
		const id = m.nodes[m.nodes.length - 1].id; // test 1's node may still exist (cached module)
		const layer = svgEl.children[1].children.find((c: El) => c._attrs && c._attrs.id === 'nodes');
		const g = layer.children.find((c: El) => c.dataset.id === id);
		fire(g as El, 'pointerdown', { button: 0, pointerId: 51, clientX: 300, clientY: 300 });
		fire(registry['canvas'] as El, 'pointerup', {});

		const u = registry['inspUnderline'] as El;
		expect(u).toBeTruthy(); // the inspector rendered the checkbox for this node
		u.checked = true;
		fire(u, 'change', {});
		const m2 = exportedModel();
		const n = m2.nodes[m2.nodes.length - 1];
		expect(n.underline).toBe(true);
	});

	it('free-text (text box) labels are formatted through the same path', async () => {
		await bootView();
		fire(toolBtn('text') as El, 'click', {});
		fire(registry['canvas'] as El, 'pointerdown', { button: 0, pointerId: 60, clientX: 400, clientY: 400 });
		fire(registry['canvas'] as El, 'pointerup', {});
		const m = exportedModel();
		const tn = m.nodes[m.nodes.length - 1];
		expect(tn.type).toBe('text');

		// placeTextAt already selects the new node — bold applies directly
		fire(registry['boldBtn'] as El, 'click', {});
		const m2 = exportedModel();
		const tn2 = m2.nodes[m2.nodes.length - 1];
		expect(tn2.fontWeight).toBe('bold');
		const layer = svgEl.children[1].children.find((c: El) => c._attrs && c._attrs.id === 'nodes');
		const g = layer.children.find((c: El) => c.dataset.id === tn2.id);
		const tEl = g.children.find((c: El) => c.tagName === 'TEXT');
		expect(tEl.getAttribute('font-weight')).toBe('bold');
	});
});
