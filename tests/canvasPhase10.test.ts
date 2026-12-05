import { describe, it, expect } from 'vitest';
import { bootView, exportedModel, exportedState, fire, registry } from './canvasHarness';

type El = any;

// Generated before bootView() — per-file boots read window.__TIKZ_INIT__.
const TEST_LIBRARIES = [
	{
		id: 'lib-a', name: 'Icons A',
		items: [
			{ id: 'ia1', label: 'alpha-mark', src: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><circle cx="4" cy="4" r="3"/></svg>' },
			{ id: 'ia2', label: 'beta-badge', src: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8"/></svg>' },
		],
	},
	{
		id: 'lib-b', name: 'Icons B',
		items: [
			{ id: 'ib1', label: 'gamma-glyph', src: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><circle cx="4" cy="4" r="2"/></svg>' },
		],
	},
];
(globalThis as any).window.__TIKZ_INIT__ = {
	libraries: TEST_LIBRARIES,
	isNew: true,
	hadModel: false,
	model: { nodes: [], edges: [] },
};

// ---------------------------------------------------------------------------
// Phase 10: library search, menubar menus, help overlay, top-bar Apply/Cancel,
// exports relocated into File ▸ Export.
// ---------------------------------------------------------------------------

describe('phase 10 (library search, menus, help, apply/cancel)', () => {
	it('search filters cards and collapses empty sections', async () => {
		await bootView();

		const wrap = registry['libraryWrap'] as El;
		const sections = wrap.children.filter((c: El) => c._classes && c._classes.has('lib-imported-section'));
		expect(sections).toHaveLength(2);

		const grid1 = sections[0].children.find((c: El) => c._classes.has('lib-grid'));
		const cards1 = grid1.children.filter((c: El) => c._classes.has('lib-card'));
		expect(cards1).toHaveLength(2);

		const search = registry['libSearch'] as El;
		// "beta" matches only the second card of the first library
		search.value = 'beta';
		fire(search, 'input', {});
		expect(cards1[0]._classes.has('filtered-out')).toBe(true);
		expect(cards1[1]._classes.has('filtered-out')).toBe(false);
		// its section still has one visible card → stays visible
		expect(sections[0]._classes.has('filtered-out')).toBe(false);
		// the other library has no matches → whole section hidden
		expect(sections[1]._classes.has('filtered-out')).toBe(true);

		// clearing restores everything
		search.value = '';
		fire(search, 'input', {});
		expect(cards1[0]._classes.has('filtered-out')).toBe(false);
		expect(sections[1]._classes.has('filtered-out')).toBe(false);

		// no match at all → every section hidden
		search.value = 'zzz-no-match';
		fire(search, 'input', {});
		expect(sections[0]._classes.has('filtered-out')).toBe(true);
		expect(sections[1]._classes.has('filtered-out')).toBe(true);
		search.value = '';
		fire(search, 'input', {});
	});

	it('opens menus, runs Undo from Edit, applies a color from Format ▸ Text color', async () => {
		await bootView();

		// place + then delete a node so undo has something to restore
		fire(registry['canvasWrap'] as El, 'drop', {
			clientX: 600, clientY: 350,
			dataTransfer: { getData: () => 'rect' },
		});
		expect(exportedModel().nodes).toHaveLength(1);
		fire(registry['canvasWrap'] as El, 'drop', {
			clientX: 500, clientY: 300,
			dataTransfer: { getData: () => 'circle' },
		});
		expect(exportedModel().nodes).toHaveLength(2);
		// the circle is selected; delete it via the Edit menu path target state
		const menuLayer = registry['menuLayer'] as El;

		// File menu opens with Export submenu + Close
		fire(registry['menuFile'] as El, 'click', {});
		expect(menuLayer.hidden).toBe(false);
		const fileEntries = menuLayer.children.filter((c: El) => c._classes.has('menu-entry'));
		expect(fileEntries.length).toBeGreaterThanOrEqual(2);
		expect(fileEntries[0].textContent).toContain('Export');
		// submenu exists, initially hidden; clicking Export toggles it
		const sub = menuLayer.children.find((c: El) => c._classes.has('menu-sub'));
		expect(sub.hidden).toBe(true);
		fire(fileEntries[0], 'click', {});
		expect(sub.hidden).toBe(false);
		const subEntries = sub.children.filter((c: El) => c._classes.has('menu-entry'));
		expect(subEntries.map((e: El) => e.textContent)).toEqual(
			expect.arrayContaining([expect.stringContaining('TikZ'), expect.stringContaining('SVG'), expect.stringContaining('PNG')]),
		);
		// clicking the same menu button again closes the menu
		fire(registry['menuFile'] as El, 'click', {});
		expect(menuLayer.hidden).toBe(true);

		// Edit menu: Undo reverts the last placement (2 nodes → 1)
		fire(registry['menuEdit'] as El, 'click', {});
		const editEntries = menuLayer.children.filter((c: El) => c._classes.has('menu-entry'));
		expect(editEntries[0].textContent).toBe('Undo');
		fire(editEntries[0], 'click', {});
		expect(menuLayer.hidden).toBe(true); // menu closed after action
		expect(exportedModel().nodes).toHaveLength(1); // circle placement undone

		// Re-place an element (selected on placement) for the color step
		fire(registry['canvasWrap'] as El, 'drop', {
			clientX: 450, clientY: 320,
			dataTransfer: { getData: () => 'circle' },
		});
		expect(exportedModel().nodes).toHaveLength(2);

		// Format ▸ Text color: applies to the selected node
		const fmtColor = registry['fmtTextColor'] as El;
		fmtColor.value = '';
		fire(registry['menuFormat'] as El, 'click', {});
		const formatEntries = menuLayer.children.filter((c: El) => c._classes.has('menu-entry'));
		const colorEntry = formatEntries.find((e: El) => e.textContent.indexOf('Text color') !== -1);
		expect(colorEntry).toBeTruthy();
		fire(colorEntry, 'click', {});
		const colorSub = menuLayer.children.find((c: El) => c._classes.has('menu-sub'));
		expect(colorSub.hidden).toBe(false);
		const redEntry = colorSub.children.filter((c: El) => c._classes.has('menu-entry')).find((e: El) => e.textContent === 'Red');
		expect(redEntry).toBeTruthy();
		fire(redEntry, 'click', {});
		expect(exportedModel().nodes[1].textColor).toBe('red');
	});

	it('help overlay opens from the Help menu and closes', async () => {
		await bootView();
		const helpOverlay = registry['helpOverlay'] as El;
		expect(helpOverlay.hidden).toBe(true);

		fire(registry['menuHelp'] as El, 'click', {});
		const entries = (registry['menuLayer'] as El).children.filter((c: El) => c._classes.has('menu-entry'));
		expect(entries.length).toBe(7);
		fire(entries[0], 'click', {}); // Getting started
		expect(helpOverlay.hidden).toBe(false);

		fire(registry['helpCloseBtn'] as El, 'click', {});
		expect(helpOverlay.hidden).toBe(true);
	});

	it('Cancel sets the cancel flag; Apply clears it; exports are hidden in the toolbar', async () => {
		await bootView();
		const cancelFlag = registry['canvasCancel'] as El;

		fire(registry['cancelBtn'] as El, 'click', {});
		expect(cancelFlag.value).toBe('1');

		fire(registry['applyBtn'] as El, 'click', {});
		expect(cancelFlag.value).toBe('');

		// Exports moved into File ▸ Export: still present, but hidden in the bar
		expect((registry['exportSvgBtn'] as El).hidden).toBe(true);
		expect((registry['exportPngBtn'] as El).hidden).toBe(true);
		expect((registry['exportTikzBtn'] as El).hidden).toBe(true);
		expect((registry['insertBtn'] as El).hidden).toBe(true);
	});

	it('state stays v2 after menu actions', async () => {
		await bootView();
		fire(registry['menuEdit'] as El, 'click', {});
		const entries = (registry['menuLayer'] as El).children.filter((c: El) => c._classes.has('menu-entry'));
		fire(entries[3], 'click', {}); // Duplicate selection (no selection → no-op)
		const state = exportedState();
		expect(state.v).toBe(2);
	});
});
