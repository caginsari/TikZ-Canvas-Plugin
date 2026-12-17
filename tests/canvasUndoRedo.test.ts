import { describe, it, expect } from 'vitest';
import { bootView, exportedModel, fire, docKeyDown, registry, svgEl, toolbarBtns } from './canvasHarness';

// ---------------------------------------------------------------------------
// Phase 7 acceptance test: drives the REAL canvasView.js (the exact module the
// dialog webview runs) through 10 random operations — add ×2, move, resize,
// rotate, nudge, duplicate, delete, link, label edit — then undoes and redoes
// all of them, asserting at every step that canvas, Source panel and Inspector
// are all derived from the same model (never desync).
//
// The view boots against the shared fake-DOM harness (tests/canvasHarness.ts)
// exactly like it does in Joplin's dialog webview (no webviewApi → inline
// fallback init). State is read back through the same hidden form field
// ("canvasState") that Joplin uses when Apply is clicked.
// ---------------------------------------------------------------------------

type El = any;

describe('canvas undo/redo (phase 7 acceptance)', () => {
	it('10 random ops then undo/redo through all of them — canvas, Inspector and Source never desync', async () => {
		await bootView();

		const sourceEl = registry['sourceView']!;
		const inspBody = registry['inspectorBody']!;
		const emptyState = registry['emptyState']!;
		const undoBtn = registry['undoBtn']!;
		const redoBtn = registry['redoBtn']!;
		const nodeLayer = svgEl.children[1].children.find((c: El) => c._attrs && c._attrs.id === 'nodes'); // viewport > nodes
		const edgeLayer = svgEl.children[1].children[0]; // viewport > edges

		function state(): any { return exportedModel(); }
		function nodeEl(id: string): El { return nodeLayer.querySelector(`g.node[data-id="${id}"]`); }
		function screenOf(n: any): [number, number] { // zoom=1, pan=(600,350), 45px/cm
			return [n.x * 45 + 600, -n.y * 45 + 350];
		}
		// The desync check: canvas node/edge counts, Source scope count and the
		// Inspector content must all agree with the exported model + selection.
		function assertSynced(expectedSelected: string | null): void {
			const m = state();
			expect(nodeLayer.children.filter((c) => c._classes.has('node')).length).toBe(m.nodes.length);
			expect(edgeLayer.children.filter((c) => c._classes.has('edge')).length).toBe(m.edges.length);
			// The highlighter wraps \begin in a span: <span class="tk-cmd">\begin</span>{scope}
			expect(sourceEl.innerHTML.split('tk-cmd">\\begin</span>{scope}').length - 1).toBe(m.nodes.length);
			if (expectedSelected) expect(inspBody.innerHTML).toContain('inspX');
			else expect(inspBody.innerHTML).toContain('Nothing selected');
		}

		const snapshots: any[] = []; // S_i = exported state after op i
		const record = (expectedSelected: string | null) => { snapshots.push(state()); assertSynced(expectedSelected); };

		function drop(type: string, x: number, y: number): void {
			fire(registry['canvasWrap'], 'drop', { clientX: x, clientY: y, dataTransfer: { getData: () => type } });
		}

		// --- op 1+2: add router and switch by library drop -------------------
		drop('router', 225, 350);   // → (-8.25, 0)
		record('n0');
		drop('switch', 825, 350);   // → (5, 0)
		record('n1');

		// --- op 3: drag-move n0 by +90px (= +2cm) ----------------------------
		let m = state();
		let [sx, sy] = screenOf(m.nodes[0]);
		fire(nodeEl('n0'), 'pointerdown', { clientX: sx, clientY: sy });
		fire(svgEl, 'pointermove', { clientX: sx + 90, clientY: sy });
		fire(svgEl, 'pointerup', {});
		expect(state().nodes[0].x).toBe(-6.25); // -8.25 + 2cm
		record('n0');

		// --- op 4: corner-resize n0 to scale 3 --------------------------------
		m = state();
		sx = m.nodes[0].x * 45 + 600; sy = -m.nodes[0].y * 45 + 350;
		const nwHandle = svgEl.children[2].children.find((c: El) => c._classes.has('sel-handle') && c.style.cursor === 'nwse-resize');
		fire(nwHandle, 'pointerdown', {});
		fire(svgEl, 'pointermove', { clientX: sx - 67.5, clientY: sy - 40.5 }); // 3× the glyph half-extents
		fire(svgEl, 'pointerup', {});
		expect(state().nodes[0].scaleX).toBe(3);
		expect(state().nodes[0].scaleY).toBe(3);
		record('n0');

		// --- op 5: rotate n0 to 45° ------------------------------------------
		const rotHandle = svgEl.children[2].children.find((c: El) => c._classes.has('sel-rot'));
		fire(rotHandle, 'pointerdown', {});
		fire(svgEl, 'pointermove', { clientX: sx - 100, clientY: sy - 100 }); // 135° screen angle → 45° TikZ
		fire(svgEl, 'pointerup', {});
		expect(state().nodes[0].rotation).toBe(45);
		record('n0');

		// --- op 6: arrow-key nudge (1px) --------------------------------------
		docKeyDown({ key: 'ArrowRight' });
		expect(state().nodes[0].x).toBe(-6.228); // -6.25 + 1/45cm, rounded to 3 decimals
		record('n0');

		// --- op 7: Ctrl+D duplicate -------------------------------------------
		docKeyDown({ key: 'd', ctrlKey: true });
		expect(state().nodes.length).toBe(3);
		expect(state().nodes[2].x).toBeCloseTo(-5.728, 6);
		record('n2');

		// --- op 8: Delete key removes the duplicate ---------------------------
		docKeyDown({ key: 'Delete' });
		expect(state().nodes.length).toBe(2);
		record(null);

		// --- op 9: link n0 → n1 (edge tool, click-click) -----------------------
		fire(toolbarBtns.find((b) => b.dataset.tool === 'edge'), 'click', {}); // edge tool (clears selection)
		sx = state().nodes[0].x * 45 + 600; sy = -state().nodes[0].y * 45 + 350;
		fire(nodeEl('n0'), 'pointerdown', { clientX: sx, clientY: sy });
		fire(svgEl, 'pointerup', {}); // stays armed (no drag)
		sx = state().nodes[1].x * 45 + 600; sy = -state().nodes[1].y * 45 + 350;
		fire(nodeEl('n1'), 'pointerdown', { clientX: sx, clientY: sy });
		expect(state().edges).toEqual([{ from: 'n0', to: 'n1', label: '', dashed: false }]);
		record(null);

		// --- op 10: double-click label edit on n0 -----------------------------
		fire(nodeEl('n0'), 'dblclick', {});
		const labelInput = registry['canvasWrap'].children.find((c: El) => c.tagName === 'INPUT');
		labelInput.value = 'R-X';
		fire(labelInput, 'keydown', { key: 'Enter' });
		expect(state().nodes[0].label).toBe('R-X');
		record(null);

		const finalState = state();

		// --- undo through all 10 operations ------------------------------------
		// S9,S8,S7(n2),S6..S3(n0),S2(n1),S1(n0),S0(empty) — selection restored
		// with each snapshot when its element still exists.
		const undoSel: Array<string | null> = [null, null, 'n2', 'n0', 'n0', 'n0', 'n0', 'n1', 'n0', null];
		for (let k = 1; k <= 10; k++) {
			docKeyDown({ key: 'z', ctrlKey: true });
			if (k < 10) expect(state()).toEqual(snapshots[9 - k]);
			else expect(state()).toEqual({ nodes: [], edges: [] });
			assertSynced(undoSel[k - 1]);
		}
		expect(undoBtn.disabled).toBe(true);
		expect(emptyState.style.display).toBe(''); // empty state reappears

		// --- redo through all 10 operations ------------------------------------
		const redoSel: Array<string | null> = ['n0', 'n1', 'n0', 'n0', 'n0', 'n0', 'n2', null, null, null];
		for (let k = 1; k <= 10; k++) {
			docKeyDown({ key: 'z', ctrlKey: true, shiftKey: true });
			assertSynced(redoSel[k - 1]);
		}
		expect(state()).toEqual(finalState);
		expect(redoBtn.disabled).toBe(true);
		expect(emptyState.style.display).toBe('none');

		// --- a fresh op after redo truncates the redo stack ---------------------
		docKeyDown({ key: 'z', ctrlKey: true }); // back one step (S9)
		drop('box', 225, 350);                    // new op → pending redo must vanish
		expect(redoBtn.disabled).toBe(true);
		docKeyDown({ key: 'z', ctrlKey: true }); // undoes the drop, not a stale redo
		expect(state().nodes.length).toBe(2);
	});
});
