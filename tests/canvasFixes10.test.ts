import { describe, it, expect } from 'vitest';
import { bootView, exportedModel, fire, registry, svgEl } from './canvasHarness';

type El = any;

// ---------------------------------------------------------------------------
// Fixes reported against the REAL dialog (round 10), in one sequential flow
// (the harness boots the view once per file, so state accumulates like a real
// session): double-click rename via consecutive pointerdowns (pointer capture
// re-targets dblclick events in real browsers), source-edit of an icon's
// label, model-comment stripping, imageId preservation across round-trips.
// ---------------------------------------------------------------------------

(globalThis as any).window.__TIKZ_INIT__ = {
	isNew: true,
	hadModel: false,
	model: { nodes: [], edges: [] },
	libraries: [{ id: 'lib-x', name: 'Icons', items: [
		{ id: 'item-x', label: 'acme', src: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><circle cx="4" cy="4" r="3"/></svg>' },
	] }],
};

describe('real-dialog fixes (rename, source edit, comment strip)', () => {
	it('rename by double-press, source-edit rename, imageId round-trip, read-only hint', async () => {
		// Record plugin messages: the view hides Joplin's native button bar
		// after boot and restores the forwarder during Apply/Cancel.
		const posted: any[] = [];
		(globalThis as any).window.webviewApi = {
			postMessage: (m: any) => {
				posted.push(m);
				if (m.type === 'tikzCanvas:getInit') return Promise.resolve((globalThis as any).window.__TIKZ_INIT__);
				return Promise.resolve({ ok: true });
			},
		};
		await bootView();
		expect(posted.some((m: any) => m.type === 'tikzCanvas:hideDialogButtons')).toBe(true);

		// --- 1) place a router; double-press opens the label editor ---
		fire(registry['canvasWrap'] as El, 'drop', {
			clientX: 600, clientY: 350,
			dataTransfer: { getData: () => 'router' },
		});
		expect(exportedModel().nodes).toHaveLength(1);
		const nodeId = exportedModel().nodes[0].id;
		const nodeLayer = svgEl.children[1].children.find((c: El) => c._attrs && c._attrs.id === 'nodes'); // viewport > nodes
		const nodeG = nodeLayer.children.find((c: El) => c.dataset.id === nodeId);
		expect(nodeG).toBeTruthy();

		// Two consecutive press-downs within the double-click window. The
		// pointerup between them must not clear the tracker (no drag).
		fire(nodeG as El, 'pointerdown', { button: 0, pointerId: 1, clientX: 600, clientY: 350 });
		fire(registry['canvas'] as El, 'pointerup', { button: 0, pointerId: 1, clientX: 600, clientY: 350 });
		fire(nodeG as El, 'pointerdown', { button: 0, pointerId: 1, clientX: 600, clientY: 350 });

		const editor = registry['canvasWrap'].children.find((c: any) => c._classes && c._classes.has('label-input'));
		expect(editor).toBeTruthy();
		expect(editor.value).toBe('R1');

		editor.value = 'CORE-1';
		fire(editor as El, 'keydown', { key: 'Enter' });
		expect(exportedModel().nodes[0].label).toBe('CORE-1');

		// --- 2) the reported source-edit flow: rename via the code block ---
		fire(registry['srcEditBtn'] as El, 'click', {});
		const ta = registry['sourceEdit'] as El;
		expect(ta).toBeTruthy();

		// The model comment must NOT be in the panel (editing it does nothing —
		// the reported trap). The visible label lives in the icon's label node.
		expect(ta.value).not.toContain('tikz-canvas:v1');
		expect(ta.value).toContain('{CORE-1}');

		// Type the edit (input event like a real user) then Ctrl+Enter.
		ta.value = ta.value.replace('{CORE-1}', '{R2}');
		fire(ta as El, 'input', {});
		fire(ta as El, 'keydown', { key: 'Enter', ctrlKey: true, stopPropagation: () => {}, preventDefault: () => {} });

		expect(exportedModel().nodes[0].label).toBe('R2');
		const editorSibs = (registry['sourceView'] as El).parentNode.children.filter((c: any) => c.id === 'sourceEdit');
		expect(editorSibs).toHaveLength(0); // editor closed → commit succeeded
		// The regenerated panel source keeps the comment hidden.
		expect((registry['sourceView'] as El).innerHTML).not.toContain('tikz-canvas:v1');

		// --- 3) imageId survives a source round-trip ---
		fire(registry['canvasWrap'] as El, 'drop', {
			clientX: 480, clientY: 320,
			dataTransfer: { getData: () => 'img:item-x' },
		});
		let last = exportedModel().nodes[exportedModel().nodes.length - 1];
		expect(last.type).toBe('image');
		expect(last.imageId).toBe('item-x');

		fire(registry['srcEditBtn'] as El, 'click', {});
		const ta2 = registry['sourceEdit'] as El;
		ta2.value = ta2.value.replace('{acme}', '{Renamed Icon}'); // the image's label is the item label
		fire(ta2 as El, 'input', {});
		fire(ta2 as El, 'keydown', { key: 'Enter', ctrlKey: true, stopPropagation: () => {}, preventDefault: () => {} });

		last = exportedModel().nodes[exportedModel().nodes.length - 1];
		expect(last.type).toBe('image');
		expect(last.imageId).toBe('item-x');
		expect(last.label).toBe('Renamed Icon');

		// --- 4) the read-only source panel hints at the ✎ Edit button ---
		fire(registry['sourceView'] as El, 'click', {});
		expect((registry['stHint'] as El).textContent).toContain('Read-only');

		// --- 5) Apply/Cancel restore the forwarder before submitting ---
		const restores = () => posted.filter((m: any) => m.type === 'tikzCanvas:restoreDialogButtons').length;
		const beforeRestores = restores();
		const cancelFlag = registry['canvasCancel'] as El;
		fire(registry['cancelBtn'] as El, 'click', {});
		await new Promise((r) => setTimeout(r, 0)); // restore ack → then submit
		expect(restores()).toBe(beforeRestores + 1);
		expect(cancelFlag.value).toBe('1');
		fire(registry['applyBtn'] as El, 'click', {});
		await new Promise((r) => setTimeout(r, 0));
		expect(restores()).toBe(beforeRestores + 2);
		expect(cancelFlag.value).toBe('');
	});
});
