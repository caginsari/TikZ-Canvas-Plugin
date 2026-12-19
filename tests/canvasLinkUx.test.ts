import { describe, it, expect } from 'vitest';
import { buildHtml } from '../src/canvasDialog';
import { bootView, exportedModel, fire, registry, svgEl, toolbarBtns } from './canvasHarness';

type El = any;

(globalThis as any).window.__TIKZ_INIT__ = { isNew: true, hadModel: false, model: { nodes: [], edges: [] } };

// ---------------------------------------------------------------------------
// Cycle 21 (v0.9.12) — link-creation UX bugs from the user report
// ("linking the nodes to each other is really hard. I need to click many
// times … sometimes clicking the text of other nodes gets selected and ESC
// doesn't help"):
//   B57 jittery click on the source cancels the armed link
//   B58 trailing browser click clears the just-created link's selection
//   B59 native text selection / drag on canvas labels
//   B60 no pointercancel handling → stuck gesture after an interrupted drag
// ---------------------------------------------------------------------------

describe('link creation UX (cycle 21)', () => {
	function viewport(): El { return svgEl.children.find((c: El) => c._attrs && c._attrs.id === 'viewport'); }
	function nodeG(id: string): El {
		return viewport().children.find((c: El) => c._attrs && c._attrs.id === 'nodes')
			.children.find((c: El) => c.dataset && c.dataset.id === id);
	}
	function toolBtn(name: string): El { return toolbarBtns.find((b: El) => b.dataset.tool === name); }
	function drop(id: string, x: number, y: number): void {
		fire(registry['canvasWrap'] as El, 'drop', { clientX: x, clientY: y, dataTransfer: { getData: () => id } });
	}

	it('a jittery click on the source node keeps the link armed (B57)', async () => {
		await bootView();
		const n0 = exportedModel().nodes.length, e0 = exportedModel().edges.length;
		drop('resistor', 300, 300); drop('opamp', 700, 300);
		const [a, b] = exportedModel().nodes.slice(n0);
		fire(toolBtn('edge'), 'click', {});
		// press, 5 px of pointer jitter, release still on the source node
		fire(nodeG(a.id), 'pointerdown', { clientX: 300, clientY: 300, pointerId: 21 });
		fire(registry['canvas'] as El, 'pointermove', { clientX: 305, clientY: 302, pointerId: 21 });
		fire(registry['canvas'] as El, 'pointerup', { clientX: 305, clientY: 302, pointerId: 21 });
		expect(registry['stHint'].textContent).toContain('Link armed from ' + a.id);
		// one click on the target now creates the link
		fire(nodeG(b.id), 'pointerdown', { clientX: 700, clientY: 300, pointerId: 22 });
		fire(registry['canvas'] as El, 'pointerup', { clientX: 700, clientY: 300, pointerId: 22 });
		expect(exportedModel().edges.length).toBe(e0 + 1);
		expect(exportedModel().edges[e0]).toMatchObject({ from: a.id, to: b.id });
	});

	it('a drag link keeps its selection after the trailing browser click (B58)', async () => {
		await bootView();
		const n0 = exportedModel().nodes.length, e0 = exportedModel().edges.length;
		drop('resistor', 300, 500); drop('opamp', 700, 500);
		const [a, b] = exportedModel().nodes.slice(n0);
		fire(toolBtn('edge'), 'click', {});
		fire(nodeG(a.id), 'pointerdown', { clientX: 300, clientY: 500, pointerId: 23 });
		fire(registry['canvas'] as El, 'pointermove', { clientX: 700, clientY: 500, pointerId: 23 });
		fire(registry['canvas'] as El, 'pointerup', { clientX: 700, clientY: 500, pointerId: 23 });
		expect(exportedModel().edges.length).toBe(e0 + 1);
		expect(registry['inspectorBody']!.innerHTML).toContain('Link ·');
		// the click the browser dispatches after pointerup (pointer capture → svg)
		fire(registry['canvas'] as El, 'click', { clientX: 700, clientY: 500 });
		expect(registry['inspectorBody']!.innerHTML).toContain('Link ·'); // still selected
	});

	it('pointercancel aborts an in-flight drag and reverts the move (B60)', async () => {
		await bootView();
		const n0 = exportedModel().nodes.length;
		drop('resistor', 300, 600);
		const a = exportedModel().nodes[n0];
		fire(toolBtn('select'), 'click', {});
		fire(nodeG(a.id), 'pointerdown', { button: 0, clientX: 300, clientY: 600, pointerId: 24 });
		fire(registry['canvas'] as El, 'pointermove', { clientX: 360, clientY: 640, pointerId: 24 });
		fire(registry['canvas'] as El, 'pointercancel', { pointerId: 24 });
		const back = exportedModel().nodes.find((n: any) => n.id === a.id);
		expect(back.x).toBe(a.x);
		expect(back.y).toBe(a.y);
		// a stale pointermove after the cancel must not move the node
		fire(registry['canvas'] as El, 'pointermove', { clientX: 500, clientY: 700, pointerId: 24 });
		expect(exportedModel().nodes.find((n: any) => n.id === a.id).x).toBe(a.x);
	});

	it('canvas text is not natively selectable and native drags are cancelled (B59)', () => {
		const html = buildHtml('{}', false);
		expect(html).toMatch(/#canvas \{[^}]*user-select:none/);
		let prevented = false;
		fire(svgEl, 'dragstart', { preventDefault: () => { prevented = true; } });
		expect(prevented).toBe(true);
	});
});
