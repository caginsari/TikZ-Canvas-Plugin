import { describe, it, expect } from 'vitest';
import { bootView, exportedModel, fire, docKeyDown, pickColor, registry, svgEl } from './canvasHarness';
import { nodeSnippet } from '../src/tikzGen';

// ---------------------------------------------------------------------------
// Phase 8a acceptance test: drives the REAL canvasView.js through the new
// Inspector v2 style controls (library elements only) — min width/height,
// inner sep, text align, font weight, text color, and a shape change — then
// undoes and redoes all of them, asserting at every step that canvas, Source
// panel and Inspector stay in sync with the exported model. Also commits the
// Source editor (no-op) to prove parseCanvasSource recovers the style fields.
// ---------------------------------------------------------------------------

type El = any;

function state(): any { return exportedModel(); }

describe('inspector v2 style controls (phase 8a)', () => {
	it('style edits + shape change, source commit, then undo/redo through all of them', async () => {
		await bootView();

		const sourceEl = registry['sourceView']!;
		const inspBody = registry['inspectorBody']!;
		const emptyState = registry['emptyState']!;
		const undoBtn = registry['undoBtn']!;
		const redoBtn = registry['redoBtn']!;
		const nodeLayer = svgEl.children[1].children.find((c: El) => c._attrs && c._attrs.id === 'nodes'); // viewport > nodes

		function sourceText(): string { return sourceEl.innerHTML.replace(/<[^>]*>/g, ''); }
		function assertSynced(expectedSelected: string | null): void {
			const m = state();
			expect(nodeLayer.children.filter((c) => c._classes.has('node')).length).toBe(m.nodes.length);
			// The highlighter wraps \begin in a span: <span class="tk-cmd">\begin</span>{scope}
			expect(sourceEl.innerHTML.split('tk-cmd">\\begin</span>{scope}').length - 1).toBe(m.nodes.length);
			if (expectedSelected) expect(inspBody.innerHTML).toContain('inspX');
			else expect(inspBody.innerHTML).toContain('Nothing selected');
		}

		const snapshots: any[] = []; // S_i = exported state after op i
		const record = (expectedSelected: string | null) => { snapshots.push(state()); assertSynced(expectedSelected); };

		// One undo step per focus session, like the real inspector.
		function setNum(id: string, v: string): void {
			fire(registry[id]!, 'focus', {});
			registry[id]!.value = v;
			fire(registry[id]!, 'input', {});
			fire(registry[id]!, 'change', {}); // element may have been rebuilt by lightRender
		}
		// One undo step per committed selection.
		function setSelect(id: string, v: string): void {
			registry[id]!.value = v;
			fire(registry[id]!, 'change', {});
		}

		// --- op 1: place a rect at the canvas center --------------------------
		fire(registry['canvasWrap'], 'drop', { clientX: 600, clientY: 350, dataTransfer: { getData: () => 'rect' } });
		expect(state().nodes[0]).toMatchObject({ id: 'n0', type: 'rect', x: 0, y: 0, label: 'RECT1' });
		// The Style section is present for library elements…
		for (const id of ['inspShape', 'inspSep', 'inspMinW', 'inspMinH', 'inspAlign', 'inspBold', 'inspItalic', 'inspColorBtn']) {
			expect(inspBody.innerHTML).toContain('id="' + id + '"');
		}
		record('n0');

		// --- ops 2–4: body size fields ----------------------------------------
		setNum('inspMinW', '24');
		expect(state().nodes[0].minW).toBe(24);
		record('n0');
		setNum('inspMinH', '16');
		expect(state().nodes[0].minH).toBe(16);
		record('n0');
		setNum('inspSep', '3');
		expect(state().nodes[0].innerSep).toBe(3);
		record('n0');

		// --- ops 5–7: text options --------------------------------------------
		setSelect('inspAlign', 'left');
		expect(state().nodes[0].align).toBe('left');
		record('n0');
		// v0.8.5: B/I are checkboxes — checking Bold writes fontWeight 'bold'.
		const boldCb = registry['inspBold'] as El;
		boldCb.checked = true;
		fire(boldCb, 'change', {});
		expect(state().nodes[0].fontWeight).toBe('bold');
		record('n0');
		pickColor('inspColorBtn', 'red');
		expect(state().nodes[0].textColor).toBe('red');
		record('n0');

		// The generated snippet carries the options as plain node options, in
		// canonical order — and the Source panel shows them.
		expect(nodeSnippet(state().nodes[0])).toBe(
			'\\node[brect, inner sep=3mm, minimum width=24mm, minimum height=16mm, align=left, font=\\bfseries\\fontsize{8.25}{11.55}\\selectfont, text=red] (n0) at (0,0) {RECT1};');
		expect(sourceText()).toContain('inner sep=3mm, minimum width=24mm, minimum height=16mm, align=left');

		// --- op 8: shape change rect → circle -----------------------------------
		setSelect('inspShape', 'circle');
		expect(state().nodes[0].type).toBe('circle');
		expect(nodeSnippet(state().nodes[0])).toBe(
			'\\node[bcirc, inner sep=3mm, minimum width=24mm, minimum height=16mm, align=left, font=\\bfseries\\fontsize{8.25}{11.55}\\selectfont, text=red] (n0) at (0,0) {RECT1};');
		record('n0');

		// --- op 9: source commit (no changes) — parseCanvasSource must recover
		// the style fields from the generated snippets -------------------------
		fire(registry['srcEditBtn'], 'click', {});
		// v0.8.10: an UNTOUCHED source commit is a deliberate no-op (the Esc-rescales-
		// icons fix) — make this commit real so the round-trip still exercises the
		// parser and pushes its undo step like the chain below expects.
		const ta9 = registry['sourceEdit']!;
		ta9.value = String(ta9.value).replace('RECT1', 'RECT2');
		fire(ta9, 'keydown', { key: 'Enter', ctrlKey: true });
		expect(state().nodes[0]).toMatchObject({
			id: 'n0', type: 'circle', label: 'RECT2', // op-9 commits a REAL change now (v0.8.10 no-op guard)
			innerSep: 3, minW: 24, minH: 16, align: 'left', fontWeight: 'bold', textColor: 'red',
		}); // everything survived the round trip
		record(null); // committing source clears the selection (existing behavior)

		const finalState = state();

		// --- undo through all 9 operations -------------------------------------
		for (let k = 1; k <= 9; k++) {
			docKeyDown({ key: 'z', ctrlKey: true });
			if (k < 9) expect(state()).toEqual(snapshots[8 - k]);
			else expect(state()).toEqual({ nodes: [], edges: [] });
			assertSynced(k < 9 ? 'n0' : null);
		}
		expect(undoBtn.disabled).toBe(true);
		expect(emptyState.style.display).toBe(''); // empty state reappears

		// --- redo through all 9 operations -------------------------------------
		const redoSel: Array<string | null> = ['n0', 'n0', 'n0', 'n0', 'n0', 'n0', 'n0', 'n0', null];
		for (let k = 1; k <= 9; k++) {
			docKeyDown({ key: 'z', ctrlKey: true, shiftKey: true });
			assertSynced(redoSel[k - 1]);
		}
		expect(state()).toEqual(finalState);
		expect(redoBtn.disabled).toBe(true);
	});

	it('empty size fields reset to the default; raw-snippet nodes get no Style section', async () => {
		// Continues in the same booted view: n0 is the styled circle, nothing selected.
		const nodeLayer = svgEl.children[1].children.find((c: El) => c._attrs && c._attrs.id === 'nodes');
		expect(state().nodes[0].type).toBe('circle');

		// Select n0 (plain click — no drag, so no undo step), then reset min
		// width by clearing the field: the option goes back to the default.
		const nodeEl0 = nodeLayer.querySelector('g.node[data-id="n0"]') as El;
		fire(nodeEl0, 'pointerdown', {});
		fire(svgEl, 'pointerup', {});
		fire(registry['inspMinW']!, 'focus', {});
		registry['inspMinW']!.value = '';
		fire(registry['inspMinW']!, 'input', {});
		fire(registry['inspMinW']!, 'change', {});
		expect(state().nodes[0].minW).toBeUndefined();
		expect(nodeSnippet(state().nodes[0])).not.toContain('minimum width');

		// A raw snippet override is not a library element: no v2 controls…
		const ta = registry['inspSnippet']!;
		ta.value = '\\draw (0,0) circle (5mm);';
		fire(ta, 'input', {});
		await new Promise((r) => setTimeout(r, 400)); // debounced commit (~300ms)
		expect(state().nodes[0].snippet).toBe('\\draw (0,0) circle (5mm);');
		expect(registry['inspectorBody']!.innerHTML).not.toContain('id="inspShape"');

		// …and the raw snippet exports verbatim.
		expect(nodeSnippet(state().nodes[0])).toBe('\\draw (0,0) circle (5mm);');
	});
});
