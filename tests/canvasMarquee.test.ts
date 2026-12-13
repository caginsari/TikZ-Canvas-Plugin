import { describe, it, expect } from 'vitest';
import { bootView, exportedModel, fire, docKeyDown, registry, svgEl } from './canvasHarness';

type El = any;

(globalThis as any).window.__TIKZ_INIT__ = {
	isNew: true,
	hadModel: false,
	model: { nodes: [], edges: [] },
};

// Marquee selection (handoff §4.1): a left-drag on empty canvas in select mode
// bands every node whose FULL screen box lies inside the rect into the existing
// multi-selection (primary + members). Edges follow implicitly (they reference
// node ids) — Delete proves that wiring.
//
// Geometry: the harness svg is 1200x700, initial pan (600,350), PX_PER_CM=45,
// grid snap 0.25cm — a node dropped at screen (x,y) lands within ~11px of it.
// Bands below keep ≥25px of margin from every box edge so icon-extent details
// cannot flip a result. The capture-phase background handler treats two presses
// <450ms apart as a double-click → fitToContent, which would move everything:
// every new band therefore waits that window out first (same trick as
// canvasMultiFixes.test.ts). Phases share one booted view and clean up after
// themselves.
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const drop = (x: number, y: number) => fire(registry['canvasWrap'] as El, 'drop', { clientX: x, clientY: y, dataTransfer: { getData: () => 'router' } });
const selText = () => (registry['stSel'] as El).textContent;
async function band(x0: number, y0: number, x1: number, y1: number): Promise<void> {
	await sleep(500); // out of the background double-click window (see above)
	const c = registry['canvas'] as El;
	fire(c, 'pointerdown', { button: 0, pointerId: 50, clientX: x0, clientY: y0 });
	fire(c, 'pointermove', { button: 0, pointerId: 50, clientX: (x0 + x1) / 2, clientY: (y0 + y1) / 2 });
	fire(c, 'pointerup', { button: 0, pointerId: 50, clientX: x1, clientY: y1 });
}

describe('marquee selection (§4.1)', () => {
	it('band selects fully-contained nodes only; Delete carries their edges', async () => {
		await bootView();
		drop(300, 300); drop(900, 300); drop(600, 520); // A, B on top; C well below
		const m = exportedModel();
		expect(m.nodes).toHaveLength(3);

		await band(180, 160, 1020, 420); // covers A+B, stops far above C
		expect(selText()).toBe('Sel: 2');

		docKeyDown({ key: 'Delete' });
		const after = exportedModel();
		expect(after.nodes).toHaveLength(1);
		expect(after.nodes[0].id).toBe(m.nodes[2].id); // only C survived
	});

	it('the rubber band is live during the drag and gone after commit', async () => {
		const c = registry['canvas'] as El;
		// The overlay layer is created via setAttribute('id', …), which the fake
		// DOM does NOT mirror into the id registry — find it in the svg tree.
		const overlay = (svgEl.children.find((ch: El) => ch._attrs && ch._attrs.id === 'overlay') || svgEl.children[2]) as El;
		await sleep(500);
		fire(c, 'pointerdown', { button: 0, pointerId: 51, clientX: 200, clientY: 200 });
		fire(c, 'pointermove', { button: 0, pointerId: 51, clientX: 400, clientY: 300 });
		expect(overlay.children.some((ch: El) => ch._classes.has('marquee-band'))).toBe(true);
		fire(c, 'pointerup', { button: 0, pointerId: 51, clientX: 600, clientY: 400 });
		// The band covered empty space (C sits far below it) → selection stays
		// clear and the commit render removed the band.
		expect(overlay.children.every((ch: El) => !ch._classes.has('marquee-band'))).toBe(true);
		expect(selText()).toBe('Sel: 0');
	});

	it('sub-threshold movement never selects (stays a plain click)', async () => {
		const c = registry['canvas'] as El;
		await sleep(500);
		fire(c, 'pointerdown', { button: 0, pointerId: 52, clientX: 300, clientY: 600 });
		fire(c, 'pointermove', { button: 0, pointerId: 52, clientX: 302, clientY: 602 }); // ~2.8px < 4px
		fire(c, 'pointerup', { button: 0, pointerId: 52, clientX: 302, clientY: 602 });
		expect(selText()).toBe('Sel: 0'); // selection untouched
		expect(exportedModel().nodes).toHaveLength(1); // C still on the canvas
	});

	it('a band around one node selects it; an empty band clears without deleting', async () => {
		await band(500, 430, 700, 610); // C sits at screen ~(600, 519)
		expect(selText()).toBe('Sel: 1');
		docKeyDown({ key: 'Delete' });
		expect(exportedModel().nodes).toHaveLength(0);

		drop(600, 300); // D at screen ~(600, 305)
		await band(500, 230, 700, 370);
		expect(selText()).toBe('Sel: 1');
		await band(50, 50, 150, 150); // empty corner
		expect(selText()).toBe('Sel: 0');
		expect(exportedModel().nodes).toHaveLength(1); // D survives — clearing ≠ deleting
	});

	it('Escape cancels a band in progress without touching the selection', async () => {
		const c = registry['canvas'] as El;
		await sleep(500);
		fire(c, 'pointerdown', { button: 0, pointerId: 53, clientX: 200, clientY: 200 });
		fire(c, 'pointermove', { button: 0, pointerId: 53, clientX: 400, clientY: 300 });
		docKeyDown({ key: 'Escape' }); // cancel mid-drag
		fire(c, 'pointerup', { button: 0, pointerId: 53, clientX: 600, clientY: 400 });
		expect(selText()).toBe('Sel: 0');
		expect(exportedModel().nodes).toHaveLength(1); // D untouched
	});
});
