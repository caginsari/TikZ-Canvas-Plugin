import { describe, it, expect } from 'vitest';
import { bootView, exportedModel, exportedState, fire, registry } from './canvasHarness';

// ---------------------------------------------------------------------------
// v0.3.9: figure-tab management — per-tab close button with an in-dialog
// confirmation, and double-click rename that persists into the model comment.
// ---------------------------------------------------------------------------

type El = any;

const INIT = {
	figures: [
		{ label: 'Fig 1', hadModel: true, model: { nodes: [{ id: 'n0', type: 'router', x: 0, y: 0, label: 'R1' }], edges: [] } },
		{ label: 'Fig 2', hadModel: true, model: { nodes: [{ id: 'n0', type: 'rect', x: 5, y: 5, label: '' }], edges: [] } },
	],
	initialTab: 0,
	isNew: false,
	hadModel: true,
};

function tabs(): El[] {
	return registry['figureTabs']!.children.filter((c: El) => c.dataset && c.dataset.fig !== undefined);
}
function plusBtn(): El {
	const kids = registry['figureTabs']!.children;
	return kids[kids.length - 1];
}
function closeOf(tab: El): El | null {
	return tab.children.find((c: El) => c._classes.has('fig-close')) || null;
}
// v0.9.9: "+" opens a kind/template menu — pick the plain network/basic figure.
function addViaMenu(): void {
	fire(plusBtn(), 'click', {});
	const menu = registry['menuLayer'] as El;
	const entry = menu.children.find((c: El) => c._classes && c._classes.has('menu-entry') && String(c.textContent).indexOf('Network / Basic') !== -1);
	fire(entry, 'click', {});
}

describe('figure tab management (v0.3.9)', () => {
	it('tabs carry a close button once more than one exists', async () => {
		(globalThis as any).window.__TIKZ_INIT__ = INIT;
		await bootView();
		expect(tabs().length).toBe(2);
		expect(closeOf(tabs()[0])).toBeTruthy();
		expect(closeOf(tabs()[1])).toBeTruthy();

		addViaMenu(); // third figure (via the "+" kind menu)
		expect(tabs().length).toBe(3);
		expect(closeOf(tabs()[2])).toBeTruthy();
	});

	it('closing the active tab asks first — Cancel keeps it, Close removes and switches', async () => {
		const confirmEl = registry['tabConfirm']!;
		expect(confirmEl.hidden).toBe(true);

		// Make the active ("New") figure dirty so the warning text is exercised.
		fire(registry['canvasWrap'], 'drop', { clientX: 450, clientY: 350, dataTransfer: { getData: () => 'box' } });

		fire(closeOf(tabs()[2]), 'click', {}); // x on the active tab
		expect(confirmEl.hidden).toBe(false);
		expect((registry['tabConfirmSub'] as El).textContent).toContain('unapplied changes');

		fire(registry['tabConfirmCancel']!, 'click', {});
		expect(confirmEl.hidden).toBe(true);
		expect(tabs().length).toBe(3);
		expect(exportedModel().nodes.length).toBe(1); // the dropped box survives Cancel

		fire(closeOf(tabs()[2]), 'click', {});
		fire(registry['tabConfirmOk']!, 'click', {});
		expect(confirmEl.hidden).toBe(true);
		expect(tabs().length).toBe(2);
		// Active falls back to the neighbour (Fig 2 — the rect figure).
		expect(exportedModel().nodes.map((n: any) => n.type)).toEqual(['rect']);
		expect(exportedState().active).toBe(1);
	});

	it('double-click renames a tab and persists the label into the model; Esc cancels', async () => {
		fire(tabs()[0], 'dblclick', {});
		const inp = tabs()[0].children.find((c: El) => c._classes.has('fig-rename'));
		expect(inp).toBeTruthy();
		(inp as El).value = 'Topo A';
		fire(inp as El, 'keydown', { key: 'Enter' });
		expect(tabs()[0].textContent).toBe('Topo A');
		expect(exportedState().figures[0].model.label).toBe('Topo A');

		// Esc leaves the old name in place.
		fire(tabs()[1], 'dblclick', {});
		const inp2 = tabs()[1].children.find((c: El) => c._classes.has('fig-rename'));
		expect(inp2).toBeTruthy();
		(inp2 as El).value = 'Nope';
		fire(inp2 as El, 'keydown', { key: 'Escape' });
		expect(tabs()[1].textContent).toBe('Fig 2');
		expect(exportedState().figures[1].model.label).toBeUndefined();
	});

	it('closing a non-active tab keeps the current figure; the last tab loses its x', async () => {
		fire(closeOf(tabs()[0]), 'click', {}); // close "Topo A" while Fig 2 is active
		expect(registry['tabConfirm'].hidden).toBe(false);
		fire(registry['tabConfirmOk']!, 'click', {});
		expect(tabs().length).toBe(1);
		expect(tabs()[0].textContent).toBe('Fig 2');
		expect(closeOf(tabs()[0])).toBeNull(); // a canvas always keeps one tab
		expect(exportedState().active).toBe(0);
		expect(exportedModel().nodes.map((n: any) => n.type)).toEqual(['rect']);
	});
});
