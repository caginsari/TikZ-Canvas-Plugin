import { describe, it, expect } from 'vitest';
import { bootView, exportedModel, fire, registry, svgEl, toolbarBtns } from './canvasHarness';

// ---------------------------------------------------------------------------
// Phase 8b follow-up: drawing tools snap their endpoints to node boundaries, so
// a curve/line can be started on one node and released on another (like links).
// Also verifies the toolbar is built by the view from its TOOLS registry.
// ---------------------------------------------------------------------------

type El = any;

function toolBtn(name: string): El { return toolbarBtns.find((b) => b.dataset.tool === name); }

function dropNode(type: string, clientX: number, clientY: number): void {
	fire(registry['canvasWrap'], 'drop', {
		clientX, clientY,
		dataTransfer: { getData: () => type },
	});
}

describe('draw tools snap to node boundaries (phase 8b)', () => {
	it('curve started on one node and released on another attaches to both', async () => {
		await bootView();

		// Two library nodes via drag-and-drop: router at (−3.25,0), box at (3.25,0).
		dropNode('router', 450, 350);
		dropNode('box', 750, 350);
		expect(exportedModel().nodes.map((n: any) => [n.type, n.x, n.y])).toEqual([
			['router', -3.25, 0], ['box', 3.25, 0],
		]);

		// Drag a curve from the router's center to the box's center.
		fire(toolBtn('curve'), 'click', {});
		fire(svgEl, 'pointerdown', { clientX: 453.75, clientY: 350 }); // world (−146.25,0) = router center
		fire(svgEl, 'pointermove', { clientX: 746.25, clientY: 350 }); // box center
		fire(svgEl, 'pointerup', { clientX: 746.25, clientY: 350 });

		const cur = exportedModel().nodes[2];
		expect(cur.type).toBe('curve');
		// Both ends on the node boundaries (ellipse rx=22.5): chord −2.75 → 2.75 cm.
		expect(cur.x).toBe(0); expect(cur.y).toBe(0);
		expect(cur.pts[0]).toEqual([-2.75, 0]);
		expect(cur.pts[3]).toEqual([2.75, 0]);
		// Auto controls: 40% of the 5.5 cm chord, perpendicular (2-decimal export precision).
		expect(cur.pts[1]).toEqual([-0.92, 2.2]);
		expect(cur.pts[2]).toEqual([0.92, 2.2]);

		const src = registry['sourceView'].innerHTML.replace(/<[^>]*>/g, '');
		expect(src).toContain('\\draw[thick] (-2.75,0) .. controls (-0.92,2.2) and (0.92,2.2) .. (2.75,0);');
	});

	it('toolbar buttons are built by the view from its TOOLS registry', async () => {
		await bootView(); // same booted view — the IIFE runs once per module
		expect(toolbarBtns.map((b) => b.dataset.tool)).toEqual(
			['select', 'equation', 'edge', 'edgeDashed', 'line', 'arrow', 'curve', 'pen', 'text', 'delete']);
	});
});
