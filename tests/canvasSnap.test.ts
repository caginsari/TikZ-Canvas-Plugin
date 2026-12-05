import { describe, it, expect } from 'vitest';
import { bootView, exportedModel, registry, fire, svgEl, toolbarBtns } from './canvasHarness';

// ---------------------------------------------------------------------------
// Phase 8e: the grid-snap toggle. The toolbar button flips snapEnabled; every
// snap-aware path (library drop, node-move, text placement, draw commits)
// reads the flag live, so the test exercises the drop path AND the
// line-commit path across the toggle.
// ---------------------------------------------------------------------------

type El = any;

function dropNode(type: string, clientX: number, clientY: number): void {
	fire(registry['canvasWrap'] as El, 'drop', {
		clientX, clientY,
		dataTransfer: { getData: () => type },
	});
}

function lastNode(): any {
	const n = exportedModel().nodes;
	return n[n.length - 1];
}

function toolBtn(name: string): El { return toolbarBtns.find((b) => b.dataset.tool === name); }

describe('grid snap toggle (phase 8e)', () => {
	it('toggles between grid-snapped and exact coordinates across paths', async () => {
		await bootView();
		const snapBtn = registry['snapBtn'] as El;
		const hint = registry['stHint'] as El;

		// 1. default: snap on — the button shows active and the hint is hidden
		expect(snapBtn.classList.contains('active')).toBe(true);

		// 2. drop: placements land on the grid (675,365) → world (75,15) → cm (1.67,-0.33)
		dropNode('box', 675, 365);
		expect(lastNode().x).toBe(1.75);
		expect(lastNode().y).toBe(-0.25);

		// 3. toggle off: exact 2-decimal coordinates
		fire(snapBtn, 'click', {});
		expect(snapBtn.classList.contains('active')).toBe(false);
		expect(hint.textContent).toContain('Snap off');
		dropNode('box', 675, 365);
		expect(lastNode().x).toBe(1.67);
		expect(lastNode().y).toBe(-0.33);

		// 4. the line-commit free-end path follows the same toggle — line drag
		//    (600,320)→(400,320), both ends in verified empty space (world
		//    (0,-30)→(-200,-30) → raw cm (0,0.67)→(-4.44,0.67), no magnets)
		fire(toolBtn('line'), 'click', {});
		fire(svgEl as El, 'pointerdown', { clientX: 600, clientY: 320 });
		fire(svgEl as El, 'pointermove', { clientX: 400, clientY: 320 });
		fire(svgEl as El, 'pointerup', { clientX: 400, clientY: 320 });
		const line = lastNode();
		expect(line.type).toBe('line');
		expect(line.x).toBe(-2.22);
		expect(line.pts).toEqual([[2.22, 0], [-2.22, 0]]);

		// 5. toggle back on: placements snap again
		fire(snapBtn, 'click', {});
		expect(snapBtn.classList.contains('active')).toBe(true);
		expect(hint.textContent).toContain('Snap on');
		dropNode('box', 675, 365);
		expect(lastNode().x).toBe(1.75);
		expect(lastNode().y).toBe(-0.25);

		// 6. final toggle leaves the saved model intact (snap off, nothing re-placed)
		fire(snapBtn, 'click', {});
		expect(snapBtn.classList.contains('active')).toBe(false);
		expect(exportedModel().nodes.length).toBe(4);
	});
});
