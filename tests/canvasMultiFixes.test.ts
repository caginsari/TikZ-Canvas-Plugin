import { describe, it, expect } from 'vitest';
import { bootView, exportedModel, fire, docKeyDown, registry, svgEl } from './canvasHarness';

type El = any;

(globalThis as any).window.__TIKZ_INIT__ = {
	isNew: true,
	hadModel: false,
	model: { nodes: [], edges: [] },
};

const findEditor = () => registry['canvasWrap'].children.find((c: any) => c._classes && c._classes.has('label-input'));

// Round-19 fixes, verified against a real headless Chromium (probe19.js) with
// CDP Input.dispatchMouseEvent + the Ctrl modifier before landing here:
//  1. ctrl+clicking the PRIMARY used to be a no-op — you could never toggle it
//     off; now it drops and promotes the first member (a primary always stays).
//  2. rapid ctrl+clicks on the SAME node fell into the double-press rename
//     window and opened the label editor instead of toggling; modifier gestures
//     are now selection-only (both the pointerdown window AND the <g> dblclick
//     listener ignore them).
// A separate FILE because the view IIFE runs once per module: tests in one file
// share a booted view (see canvasFigures.test.ts), so phases clean up after
// themselves instead of assuming a fresh canvas.
describe('ctrl+click multi-select fixes (round 19)', () => {
	it('primary toggles off with promotion; rapid ctrl+clicks never rename', async () => {
		await bootView();
		const layer = svgEl.children[1].children.find((c: El) => c._attrs && c._attrs.id === 'nodes'); // viewport > nodes
		const drop = (x: number, y: number) => fire(registry['canvasWrap'] as El, 'drop', { clientX: x, clientY: y, dataTransfer: { getData: () => 'router' } });

		// --- phase 1: ctrl+click on the primary toggles it off, promoting a member ---
		drop(300, 300); drop(900, 300); drop(600, 500);
		const m = exportedModel();
		expect(m.nodes).toHaveLength(3);
		const g = (id: string) => layer.children.find((c: El) => c.dataset.id === id);
		const gA = g(m.nodes[0].id), gB = g(m.nodes[1].id), gC = g(m.nodes[2].id);

		fire(gA as El, 'pointerdown', { button: 0, pointerId: 30, clientX: 300, clientY: 300 });
		fire(registry['canvas'] as El, 'pointerup', {});
		fire(gB as El, 'pointerdown', { button: 0, pointerId: 31, clientX: 900, clientY: 300, ctrlKey: true });
		fire(gC as El, 'pointerdown', { button: 0, pointerId: 32, clientX: 600, clientY: 500, ctrlKey: true });
		expect((registry['stSel'] as El).textContent).toBe('Sel: 3');

		// Ctrl+click the primary (A) — no wait needed: modifier gestures never
		// enter the rename window. A drops out, B is promoted.
		fire(gA as El, 'pointerdown', { button: 0, pointerId: 33, clientX: 300, clientY: 300, ctrlKey: true });
		expect((registry['stSel'] as El).textContent).toBe('Sel: 2');

		// Delete removes the new primary (B) + member (C); A survives — proves the
		// promotion really happened, not just a counter change.
		docKeyDown({ key: 'Delete' });
		const afterDel = exportedModel();
		expect(afterDel.nodes).toHaveLength(1);
		expect(afterDel.nodes[0].id).toBe(m.nodes[0].id);

		// Cleanup: remove A (re-looked-up — render() rebuilt the node layer). Wait
		// out the double-press window first: the last press on this id was the
		// ctrl+click above, and a plain press inside the window would rename.
		await new Promise((r) => setTimeout(r, 500));
		const gA2 = g(m.nodes[0].id);
		fire(gA2 as El, 'pointerdown', { button: 0, pointerId: 34, clientX: 300, clientY: 300 });
		docKeyDown({ key: 'Delete' });
		expect(exportedModel().nodes).toHaveLength(0);

		// --- phase 2: rapid ctrl+clicks on one node must never open rename ---
		drop(600, 350);
		const m2 = exportedModel();
		const gD = layer.children.find((c: El) => c.dataset.id === m2.nodes[0].id);

		fire(gD as El, 'pointerdown', { button: 0, pointerId: 40, clientX: 600, clientY: 350, ctrlKey: true });
		expect((registry['stSel'] as El).textContent).toBe('Sel: 1');

		// A dblclick EVENT with the modifier held must not rename either (the <g>
		// listener fires whenever no pointer capture retargeted the sequence).
		fire(gD as El, 'dblclick', { ctrlKey: true });
		expect(findEditor()).toBeFalsy();

		// Immediately ctrl+press the same node again — inside the old double-press
		// window. Must toggle (no-op here: primary without members), never rename.
		fire(gD as El, 'pointerdown', { button: 0, pointerId: 41, clientX: 600, clientY: 350, ctrlKey: true });
		expect(findEditor()).toBeFalsy();
		expect((registry['stSel'] as El).textContent).toBe('Sel: 1');

		// Close the double-press window; a PLAIN double-press still renames.
		await new Promise((r) => setTimeout(r, 500));
		fire(gD as El, 'pointerdown', { button: 0, pointerId: 42, clientX: 600, clientY: 350 });
		fire(registry['canvas'] as El, 'pointerup', {});
		fire(gD as El, 'pointerdown', { button: 0, pointerId: 43, clientX: 600, clientY: 350 });
		expect(findEditor()).toBeTruthy();

		// --- phase 3: ctrl+click arriving as an ALTERNATE button code must still
		// toggle. macOS delivers ctrl+click as a secondary click (button 2); some
		// touchpad/WM configs deliver it as middle-click (button 1). Both used to
		// fall through to `return` / startPan — multi-select silently failed and
		// the stray pan read as "the canvas froze for a moment".
		const editor = findEditor();
		fire(editor as El, 'keydown', { key: 'Enter' }); // commit (unchanged) to close
		drop(900, 350); // second router E
		const m3 = exportedModel();
		expect(m3.nodes).toHaveLength(2);
		const gE = layer.children.find((c: El) => c.dataset.id === m3.nodes[1].id);
		// render() rebuilt the layer — re-look-up D (the stale ref is detached).
		const gD2 = layer.children.find((c: El) => c.dataset.id === m2.nodes[0].id);
		// placeNode() selects what it drops, so E is the primary right now.

		// ctrl+RIGHT (button 2) on D -> joins the selection (E primary + D member)
		fire(gD2 as El, 'pointerdown', { button: 2, pointerId: 50, clientX: 600, clientY: 350, ctrlKey: true });
		expect((registry['stSel'] as El).textContent).toBe('Sel: 2');

		// ctrl+MIDDLE (button 1) on E -> toggles the primary off, D promoted
		fire(gE as El, 'pointerdown', { button: 1, pointerId: 51, clientX: 900, clientY: 350, ctrlKey: true });
		expect((registry['stSel'] as El).textContent).toBe('Sel: 1');

		// Delete removes the promoted primary (D); E survives.
		docKeyDown({ key: 'Delete' });
		const after3 = exportedModel();
		expect(after3.nodes).toHaveLength(1);
		expect(after3.nodes[0].id).toBe(m3.nodes[1].id);
	});
});
