import { describe, it, expect } from 'vitest';
import { bootView, exportedModel, fire, registry, toolbarBtns } from './canvasHarness';
type El = any;

(globalThis as any).window.__TIKZ_INIT__ = { isNew: true, hadModel: false, model: { nodes: [], edges: [] } };

function toolBtn(name: string): El { return toolbarBtns.find((b) => b.dataset.tool === name); }
function editors(): El[] { return (registry['canvasWrap'] as El).children.filter((c: El) => c._classes.has('label-input')); }

/** Place + commit a text box at a fixed screen x; returns its world x. */
function placeTextAt(pid: number, clientX: number): number {
	fire(toolBtn('text') as El, 'click', {});
	fire(registry['canvas'] as El, 'pointerdown', { button: 0, pointerId: pid, clientX, clientY: 300 });
	fire(registry['canvas'] as El, 'pointerup', {});
	const ed = editors()[editors().length - 1] as El;
	ed.value = 'probe';
	fire(ed, 'keydown', { key: 'Enter', ctrlKey: true }); // commit → one-shot returns to the select tool
	const id = exportedModel().nodes[exportedModel().nodes.length - 1].id;
	return exportedModel().nodes.find((n: any) => n.id === id).x;
}

// v0.8.7 regression — the background double-click Fit used `lastBgDown = 0` as
// its "no press pending" sentinel, but performance.now() starts near zero: a
// SINGLE select-mode background press inside the first DBL_CLICK_MS after boot
// counted as the second half of a double-click and fired an unexpected Fit
// (surprise zoom on fast opens; poisoned every zoom=1 assumption in tests).
describe('background Fit — lastBgDown sentinel collision', () => {
	it('a single select-mode background press right after boot never triggers Fit', async () => {
		await bootView();
		const xA = placeTextAt(301, 400);

		// Deterministic "boot-early" clock: the view reads global performance
		// per press, so stub it instead of racing real process time.
		const realPerf = (globalThis as any).performance;
		(globalThis as any).performance = { now: () => 120 };
		try {
			fire(registry['canvas'] as El, 'pointerdown', { button: 0, pointerId: 302, clientX: 700, clientY: 500 });
			fire(registry['canvas'] as El, 'pointerup', {});
		} finally {
			(globalThis as any).performance = realPerf;
		}

		// Same screen x again: unchanged view transform → identical world x.
		expect(placeTextAt(303, 400)).toBe(xA);
	});

	it('two genuine background presses within the window STILL fit (behaviour kept)', async () => {
		await bootView();
		const xA = placeTextAt(311, 400);

		const realPerf = (globalThis as any).performance;
		let clock = 100;
		(globalThis as any).performance = { now: () => clock };
		try {
			fire(registry['canvas'] as El, 'pointerdown', { button: 0, pointerId: 312, clientX: 700, clientY: 500 });
			fire(registry['canvas'] as El, 'pointerup', {});
			clock = 200; // < DBL_CLICK_MS (450) after the first press
			fire(registry['canvas'] as El, 'pointerdown', { button: 0, pointerId: 313, clientX: 750, clientY: 500 });
			fire(registry['canvas'] as El, 'pointerup', {});
		} finally {
			(globalThis as any).performance = realPerf;
		}

		// The Fit re-centres/re-zooms on the one node → the same screen x now
		// maps to a different world x.
		expect(placeTextAt(314, 400)).not.toBe(xA);
	});
});
