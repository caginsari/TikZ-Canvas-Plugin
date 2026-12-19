import { describe, it, expect } from 'vitest';
import { bootView, exportedModel, exportedState, fire, docKeyDown, registry, svgEl } from './canvasHarness';

// ---------------------------------------------------------------------------
// Phase 8c: multi-figure tabs. Boots the real view with a two-figure init
// payload (the same shape the plugin sends) and verifies per-figure model +
// undo/redo isolation, tab switching, "+" figures and the v2 return state.
// ---------------------------------------------------------------------------

type El = any;

function dropNode(type: string, clientX: number, clientY: number): void {
	fire(registry['canvasWrap'], 'drop', {
		clientX, clientY,
		dataTransfer: { getData: () => type },
	});
}

const INIT = {
	figures: [
		{ label: 'Fig 1', hadModel: true, model: { nodes: [{ id: 'n0', type: 'router', x: 0, y: 0, label: 'R1' }], edges: [] } },
		{ label: 'Fig 2', hadModel: true, model: { nodes: [{ id: 'n0', type: 'rect', x: 5, y: 5, label: '' }], edges: [] } },
	],
	initialTab: 0,
};

describe('multi-figure tabs (phase 8c)', () => {
	it('tab bar, per-figure models and isolated undo history', async () => {
		(globalThis as any).window.__TIKZ_INIT__ = INIT;
		await bootView();

		const bar = registry['figureTabs']!;
		expect(bar.children.length).toBe(3); // two tabs + the "+" button
		expect(bar.children[0].textContent).toBe('Fig 1');
		expect(bar.children[1].textContent).toBe('Fig 2');
		expect(bar.children[2]._classes.has('fig-add')).toBe(true);

		// Active figure is Fig 1 (initialTab 0).
		expect(exportedModel().nodes.map((n: any) => n.type)).toEqual(['router']);

		// Switch to Fig 2 and edit it.
		fire(bar.children[1], 'click', {});
		expect(exportedModel().nodes.map((n: any) => n.type)).toEqual(['rect']);
		dropNode('box', 450, 350);
		expect(exportedModel().nodes.length).toBe(2);

		// Fig 1 is untouched by the switch/edit.
		fire(bar.children[0], 'click', {});
		expect(exportedModel().nodes.map((n: any) => n.type)).toEqual(['router']);

		// Undo history is per-figure: two drops on Fig 1, undo one…
		dropNode('box', 450, 350);
		dropNode('box', 750, 350);
		expect(exportedModel().nodes.length).toBe(3);
		docKeyDown({ key: 'z', ctrlKey: true });
		expect(exportedModel().nodes.length).toBe(2);

		// …and the NEXT undo still belongs to Fig 1 after a round-trip through Fig 2.
		fire(bar.children[1], 'click', {});
		fire(bar.children[0], 'click', {});
		docKeyDown({ key: 'z', ctrlKey: true });
		expect(exportedModel().nodes.length).toBe(1);

		const st = exportedState();
		expect(st.v).toBe(2);
		expect(st.active).toBe(0);
		expect(st.figures.map((f: any) => f.dirty)).toEqual([true, true]);
	});

	it('the "+" button appends a new figure tab', async () => {
		await bootView(); // same booted view — the IIFE runs once per module
		const bar = registry['figureTabs']!;
		fire(bar.children[bar.children.length - 1], 'click', {}); // the "+" button opens the kind menu
		const menu = registry['menuLayer'] as any;
		const entry = menu.children.find((c: any) => c._classes && c._classes.has('menu-entry') && String(c.textContent).indexOf('Network / Basic') !== -1);
		expect(entry, 'kind menu entry').toBeTruthy();
		fire(entry, 'click', {});

		expect(exportedModel()).toEqual({ nodes: [], edges: [] });
		const st = exportedState();
		expect(st.active).toBe(2);
		expect(st.figures.length).toBe(3);
		expect(st.figures[2].dirty).toBe(false); // a fresh figure is clean until edited
	});
});
