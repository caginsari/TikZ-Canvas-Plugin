import { describe, it, expect } from 'vitest';

// Generated before bootView() — the view reads window.__TIKZ_INIT__ as its fallback init.
const TEST_LIBRARIES = [
	{
		id: 'lib-test',
		name: 'Test Logos',
		items: [
			{ id: 'item-a', label: 'acme-mark', src: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#fff"/></svg>' },
			{ id: 'item-b', label: 'beta-badge', src: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><circle cx="4" cy="4" r="3" fill="#000"/></svg>' },
		],
	},
	{
		id: 'lib-ungrouped',
		name: 'Ungrouped',
		items: [
			{ id: 'item-c', label: 'stray-icon', src: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 6 6"><rect width="6" height="6"/></svg>' },
		],
	},
];

(globalThis as any).window.__TIKZ_INIT__ = {
	libraries: TEST_LIBRARIES,
	isNew: true,
	hadModel: false,
	model: { nodes: [], edges: [] },
};

import { bootView, exportedModel, fire, registry, svgEl } from './canvasHarness';
import { generateTikz } from '../src/tikzGen';

type El = any;

describe('imported SVG library (phase 9)', () => {
	it('renders imported sections, places an image node, and embeds the rasterized icon', async () => {
		await bootView();

		// Imported sections rendered into the library panel
		const wrap = registry['libraryWrap'] as El;
		const sections = wrap.children.filter((c: El) => c._classes && c._classes.has('lib-imported-section'));
		expect(sections).toHaveLength(2);

		// First section = "Test Logos" with 2 cards
		const grid1 = sections[0].children.find((c: El) => c.className === 'lib-grid' || (c._classes && c._classes.has('lib-grid')));
		const cards1 = grid1.children.filter((c: El) => c._classes && c._classes.has('lib-card'));
		expect(cards1).toHaveLength(2);
		expect(cards1[0].dataset.lib).toBe('img:item-a');

		// Section title is a collapse toggle (▼/▶) and shows the item count
		const title0 = sections[0].children[0];
		const titleLeft0 = title0.children[0];
		const caret0 = titleLeft0.children[0];
		expect(caret0.textContent).toBe('▼');
		expect(titleLeft0.children[1].textContent).toBe('Test Logos (2)');
		fire(title0 as El, 'click', {});
		expect(grid1.hidden).toBe(true);
		expect(caret0.textContent).toBe('▶');
		fire(title0 as El, 'click', {});
		expect(grid1.hidden).toBe(false);
		expect(caret0.textContent).toBe('▼');

		// Clicking a card places an image node that embeds the rasterized icon
		fire(cards1[0] as El, 'click', {});
		const nodes = exportedModel().nodes;
		expect(nodes).toHaveLength(1);
		expect(nodes[0].type).toBe('image');
		expect(nodes[0].imageId).toBe('item-a');
		expect(nodes[0].label).toBe('acme-mark');

		// The generated source embeds the rasterized icon (phase 9b), never a raw SVG paste
		const sourceText = (registry['sourceView'] as El).innerHTML.replace(/<[^>]*>/g, '');
		expect(sourceText).toContain('\\includegraphics');
		expect(sourceText).toContain('tikzimg_');
		expect(sourceText).not.toContain('<svg');

		// Dropping an imported card onto the canvas also creates the node
		fire(registry['canvasWrap'] as El, 'drop', {
			clientX: 600, clientY: 350,
			dataTransfer: { getData: () => 'img:item-b' },
		});
		expect(exportedModel().nodes.map((n: El) => n.imageId)).toContain('item-b');

		// The image node renders a glyph with a nested <image> (scriptless data URI)
		// v0.9.1: merged content layer (nodes + links) — look it up by id, not slot.
		const nodeLayer = svgEl.children[1].children.find((c: El) => c._attrs && c._attrs.id === 'nodes');
		const imageGs = nodeLayer.children.filter((c: El) => c._classes && c._classes.has('node') && c.dataset.id).map((c: El) => c.dataset.id);
		expect(imageGs.length).toBeGreaterThan(0);
		const imageNodeG = nodeLayer.children.find((c: El) => c._classes && c._classes.has('node') && c.dataset.id === exportedModel().nodes[0].id);
		const imageTags = imageNodeG ? imageNodeG.children.filter((c: El) => c.tagName === 'IMAGE') : [];
		expect(imageTags.length).toBe(1);
		expect(imageTags[0].getAttribute('href')).toContain('data:image/svg+xml');

		// generateTikz embeds the icon via \includegraphics (never raw SVG)
		const exportedSource = generateTikz(exportedModel());
		expect(exportedSource).toContain('\\includegraphics');
		expect(exportedSource).not.toContain('<svg');

		// The Ungrouped section is present and contains item-c
		const grid2 = sections[1].children.find((c: El) => c.className === 'lib-grid' || (c._classes && c._classes.has('lib-grid')));
		const cards2 = grid2.children.filter((c: El) => c._classes && c._classes.has('lib-card'));
		expect(cards2).toHaveLength(1);
		expect(cards2[0].dataset.lib).toBe('img:item-c');

		// Rename closure guard: ✎ on the FIRST section must target the FIRST
		// library (a past var-closure bug made every ✎ rename the LAST one).
		const posted: any[] = [];
		(globalThis as any).window.webviewApi = {
			postMessage: (m: any) => { posted.push(m); return Promise.resolve({ ok: true, libraries: TEST_LIBRARIES }); },
		};
		const renameBtn0 = sections[0].children[0].children[1];
		fire(renameBtn0 as El, 'click', {});
		// titleLeft was swapped for the rename input inside the title row
		const renameInput = sections[0].children[0].children[0];
		expect(renameInput._classes.has('lib-rename-input')).toBe(true);
		renameInput.value = 'Renamed Logos';
		fire(renameInput as El, 'keydown', { key: 'Enter' });
		expect(posted).toHaveLength(1);
		expect(posted[0]).toEqual({ type: 'tikzCanvas:renameLibrary', id: 'lib-test', name: 'Renamed Logos' });
		await new Promise((r) => setTimeout(r, 0)); // let the .then re-render settle
	});
});
