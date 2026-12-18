import { describe, it, expect } from 'vitest';
import { bootView, exportedModel, fire, docKeyDown, registry, svgEl, toolbarBtns } from './canvasHarness';

// ---------------------------------------------------------------------------
// Phase 8b acceptance test: drives the REAL canvasView.js through the new
// drawing tools — line/arrow/curve drag-to-draw and click-to-place text —
// asserting the exported model geometry (pts), the generated snippets, and
// undo/redo + Source-commit round-trips.
// ---------------------------------------------------------------------------

type El = any;

function toolBtn(name: string): El { return toolbarBtns.find((b) => b.dataset.tool === name); }

describe('drawing tools (phase 8b)', () => {
	it('line/arrow/curve drags commit elements with pts; text click places + edits', async () => {
		await bootView();

		const sourceEl = registry['sourceView']!;
		function state(): any { return exportedModel(); }
		function sourceText(): string { return sourceEl.innerHTML.replace(/<[^>]*>/g, ''); }

		// --- line: drag (450,350)→(720,350): cm −3.25 → 2.75 ⇒ midpoint −0.25, pts ±1.5
		fire(toolBtn('line'), 'click', {});
		fire(svgEl, 'pointerdown', { clientX: 450, clientY: 350 });
		fire(svgEl, 'pointermove', { clientX: 720, clientY: 350 });
		fire(svgEl, 'pointerup', { clientX: 720, clientY: 350 });
		expect(state().nodes[0]).toMatchObject({ id: 'n0', type: 'line', x: -0.25, y: 0, label: '' });
		expect(state().nodes[0].pts).toEqual([[-3, 0], [3, 0]]); // chord −3.25 → 2.75 cm, rel. midpoint
		expect(sourceText()).toContain('\\draw[thick] (-3,0) -- (3,0);');

		// --- arrow: drag (600,290)→(802.5,410): cm (0,1.25) → (4.5,−1.25)
		fire(toolBtn('arrow'), 'click', {});
		fire(svgEl, 'pointerdown', { clientX: 600, clientY: 290 });
		fire(svgEl, 'pointermove', { clientX: 802.5, clientY: 410 });
		fire(svgEl, 'pointerup', { clientX: 802.5, clientY: 410 });
		const arr = state().nodes[1];
		expect(arr).toMatchObject({ id: 'n1', type: 'arrow', x: 2.25, y: 0, label: 'ARR1' });
		expect(arr.pts).toEqual([[-2.25, 1.25], [2.25, -1.25]]);
		expect(sourceText()).toContain(
			'\\draw[-latex, thick] (-2.25,1.25) -- (2.25,-1.25) node[midway, above, font=\\fontsize{6.75}{9.45}\\selectfont] {ARR1};');

		// --- curve: drag (450,410)→(720,410), on empty space (the line from
		// step 1 would otherwise magnet the start point): chord ±3, auto controls
		fire(toolBtn('curve'), 'click', {});
		fire(svgEl, 'pointerdown', { clientX: 450, clientY: 410 });
		fire(svgEl, 'pointermove', { clientX: 720, clientY: 410 });
		fire(svgEl, 'pointerup', { clientX: 720, clientY: 410 });
		const cur = state().nodes[2];
		expect(cur).toMatchObject({ id: 'n2', type: 'curve', x: -0.25, y: -1.25, label: '' });
		expect(cur.pts[0]).toEqual([-3, 0]);
		expect(cur.pts[3]).toEqual([3, 0]);
		expect(cur.pts[1]).toEqual([-1, 2.4]);
		expect(cur.pts[2]).toEqual([1, 2.4]);

		// --- text: click (600,350) → placed at the origin + label editor opens
		fire(toolBtn('text'), 'click', {});
		fire(svgEl, 'pointerdown', { clientX: 600, clientY: 350 });
		expect(state().nodes[3]).toMatchObject({ id: 'n3', type: 'text', x: 0, y: 0, label: '' });
		// Text boxes open a MULTI-LINE textarea (Enter = newline); Ctrl+Enter applies.
		const labelInput = registry['canvasWrap'].children.find((c: El) => c.tagName === 'TEXTAREA');
		labelInput.value = 'note';
		fire(labelInput, 'keydown', { key: 'Enter', ctrlKey: true });
		expect(state().nodes[3].label).toBe('note');

		// --- undo through all 5 operations (4 placements + the label commit)
		docKeyDown({ key: 'Escape' }); // exit the text tool first (no history step)
		for (let k = 0; k < 5; k++) docKeyDown({ key: 'z', ctrlKey: true });
		expect(state()).toEqual({ nodes: [], edges: [] });
	});

	it('source commit recovers stroke geometry', async () => {
		// Continues in the same booted view (empty after the undo pass).
		fire(toolBtn('line'), 'click', {});
		fire(svgEl, 'pointerdown', { clientX: 450, clientY: 350 });
		fire(svgEl, 'pointermove', { clientX: 720, clientY: 350 });
		fire(svgEl, 'pointerup', { clientX: 720, clientY: 350 });

		fire(registry['srcEditBtn'], 'click', {});
		fire(registry['sourceEdit']!, 'keydown', { key: 'Enter', ctrlKey: true });
		const n = exportedModel().nodes[0];
		expect(n.type).toBe('line');
		expect(n.pts).toEqual([[-3, 0], [3, 0]]);
	});
});
