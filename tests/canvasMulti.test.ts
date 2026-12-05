import { describe, it, expect } from 'vitest';
import { bootView, exportedModel, fire, registry, svgEl, docKeyDown } from './canvasHarness';

type El = any;

// ---------------------------------------------------------------------------
// Ctrl+click multi-selection: toggling members, group move, group align,
// group delete. NOTE: the pointerdown double-press window (rename feature)
// means the primary must NOT be re-pressed within 450 ms — the primary stays
// selected across ctrl-clicks, so no re-click is needed.
// ---------------------------------------------------------------------------

(globalThis as any).window.__TIKZ_INIT__ = {
	isNew: true,
	hadModel: false,
	model: { nodes: [], edges: [] },
};

describe('ctrl+click multi-selection', () => {
	it('toggles members, moves the group, aligns the group, deletes all', async () => {
		await bootView();

		fire(registry['canvasWrap'] as El, 'drop', { clientX: 300, clientY: 300, dataTransfer: { getData: () => 'router' } });
		fire(registry['canvasWrap'] as El, 'drop', { clientX: 900, clientY: 300, dataTransfer: { getData: () => 'switch' } });
		fire(registry['canvasWrap'] as El, 'drop', { clientX: 600, clientY: 500, dataTransfer: { getData: () => 'firewall' } });
		const m = exportedModel();
		expect(m.nodes).toHaveLength(3);
		const layer = svgEl.children[1].children[1];
		const g0 = layer.children.find((c: El) => c.dataset.id === m.nodes[0].id);
		const g1 = layer.children.find((c: El) => c.dataset.id === m.nodes[1].id);
		const g2 = layer.children.find((c: El) => c.dataset.id === m.nodes[2].id);
		expect(g0 && g1 && g2).toBeTruthy();

		// plain press on node0 (primary); up ends the gesture but keeps selection
		fire(g0 as El, 'pointerdown', { button: 0, pointerId: 20, clientX: 300, clientY: 300 });
		fire(registry['canvas'] as El, 'pointerup', {});
		// ctrl+press toggles node1 and node2 into the group
		fire(g1 as El, 'pointerdown', { button: 0, pointerId: 21, clientX: 900, clientY: 300, ctrlKey: true });
		fire(g2 as El, 'pointerdown', { button: 0, pointerId: 22, clientX: 600, clientY: 500, ctrlKey: true });

		// status bar counts the whole group
		expect((registry['stSel'] as El).textContent).toBe('Sel: 3');

		// overlay: one lighter dashed box per member (2 members + the primary's full set)
		const overlay = svgEl.children[2];
		const memberBoxes = overlay.children.filter((c: El) => c._classes.has('sel-box') && c.getAttribute('opacity') === '0.85');
		expect(memberBoxes).toHaveLength(2);

		// --- group move: press the primary once and drag; all three shift 1 cm ---
		const before = exportedModel();
		const p0 = before.nodes[0], p1 = before.nodes[1], p2 = before.nodes[2];
		fire(g0 as El, 'pointerdown', { button: 0, pointerId: 24, clientX: 300, clientY: 300 });
		fire(registry['canvas'] as El, 'pointermove', { clientX: 345, clientY: 345 });
		fire(registry['canvas'] as El, 'pointerup', {});
		const after = exportedModel();
		// the canvas is y-up: dragging DOWN moves the group's y by -1
		expect(after.nodes[0].x).toBeCloseTo(p0.x + 1, 2);
		expect(after.nodes[0].y).toBeCloseTo(p0.y - 1, 2);
		expect(after.nodes[1].x).toBeCloseTo(p1.x + 1, 2);
		expect(after.nodes[1].y).toBeCloseTo(p1.y - 1, 2);
		expect(after.nodes[2].x).toBeCloseTo(p2.x + 1, 2);
		expect(after.nodes[2].y).toBeCloseTo(p2.y - 1, 2);

		// --- group align: the group's left edges line up ---
		fire(registry['alignLeftBtn'] as El, 'click', {});
		const aligned = exportedModel();
		const lefts = aligned.nodes.map((n: any) => {
			const half = (n.type === 'router' ? 22.5 : n.type === 'switch' ? 22.5 : 15.75) * (n.scaleX || 1);
			return n.x - half;
		});
		expect(lefts[0]).toBeCloseTo(lefts[1], 2);
		expect(lefts[1]).toBeCloseTo(lefts[2], 2);

		// --- group delete: the group from the align step is still active
		// (ctrl+click is a TOGGLE — the members are already in it), so one
		// Delete key removes primary + members ---
		await new Promise((r) => setTimeout(r, 500)); // close the double-press window
		fire(g0 as El, 'pointerdown', { button: 0, pointerId: 25, clientX: 300, clientY: 300 });
		docKeyDown({ key: 'Delete' });
		expect(exportedModel().nodes).toHaveLength(0);
		expect((registry['stSel'] as El).textContent).toBe('Sel: 0');
	});
});
