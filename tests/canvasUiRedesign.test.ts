import { describe, it, expect } from 'vitest';
import { bootView, exportedModel, fire, pickColor, registry, svgEl, toolbarBtns } from './canvasHarness';

type El = any;

// ---------------------------------------------------------------------------
// UI re-design (mockup): the formatting row's REAL mappings (B/I ↔ fontWeight,
// text color ↔ textColor, ▤ ↔ Inspector tab, ▦ ↔ grid visibility), the footer
// zoom mirror, tbtn tool buttons, and dark-canvas label contrast (on-paper).
// ---------------------------------------------------------------------------

describe('UI re-design (mockup)', () => {
	it('wires formatting row, footer mirror, grid/style toggles, and label contrast', async () => {
		await bootView();

		// Tool buttons carry the mockup's tbtn class
		expect(toolbarBtns.length).toBeGreaterThan(0);
		expect(toolbarBtns[0]._classes.has('tbtn')).toBe(true);

		// Place a rect — selected on placement, so B/I have a target
		fire(registry['canvasWrap'] as El, 'drop', {
			clientX: 600, clientY: 350,
			dataTransfer: { getData: () => 'rect' },
		});
		expect(exportedModel().nodes).toHaveLength(1);

		// B toggles bold on the selection (model domain: fontWeight), and off again
		const boldBtn = registry['boldBtn'] as El;
		const italicBtn = registry['italicBtn'] as El;
		fire(boldBtn, 'click', {});
		expect(exportedModel().nodes[0].fontWeight).toBe('bold');
		expect(boldBtn._classes.has('active')).toBe(true);
		fire(boldBtn, 'click', {});
		expect(exportedModel().nodes[0].fontWeight).toBeUndefined();
		expect(boldBtn._classes.has('active')).toBe(false);

		// I toggles italic (mutually exclusive with bold in the model)
		fire(italicBtn, 'click', {});
		expect(exportedModel().nodes[0].fontWeight).toBe('italic');
		fire(italicBtn, 'click', {});
		expect(exportedModel().nodes[0].fontWeight).toBeUndefined();

		// Text color select → textColor, swatch mirrors it, Inspector stays in sync
		pickColor('fmtTextColorBtn', 'red');
		expect(exportedModel().nodes[0].textColor).toBe('red');
		expect((registry['textColorSwatch'] as El).style.background).toBe('#e05252');
		// The Inspector toggle mirrors the selection (custom dropdown, v0.3.9).
		expect((registry['inspColorBtn'] as El).textContent).toBe('Red');

		// ▦ Grid toggles gridLayer visibility + its own active class
		const gridLayer = svgEl.children[0]; // ensureLayer(gridLayer, svg, 0)
		const gridBtn = registry['gridBtn'] as El;
		expect(gridBtn._classes.has('active')).toBe(true); // visible by default
		fire(gridBtn, 'click', {});
		expect(gridLayer.style.display).toBe('none');
		expect(gridBtn._classes.has('active')).toBe(false);
		fire(gridBtn, 'click', {});
		expect(gridLayer.style.display).toBe('');
		expect(gridBtn._classes.has('active')).toBe(true);

		// Footer zoom mirrors the toolbar readout
		fire(registry['zoomIn'] as El, 'click', {});
		const fz = (registry['footerZoom'] as El).textContent;
		expect(fz).toBe((registry['zoomPct'] as El).textContent);
		expect(fz).not.toBe('100%');

		// ▤ style toggle switches the right panel to the Inspector tab and back
		const styleBtn = registry['styleToggleBtn'] as El;
		fire(styleBtn, 'click', {});
		expect((registry['inspectorBody'] as El).hidden).toBe(false);
		expect((registry['libraryWrap'] as El).hidden).toBe(true);
		expect(styleBtn._classes.has('active')).toBe(true);
		fire(styleBtn, 'click', {});
		expect((registry['libraryWrap'] as El).hidden).toBe(false);
		expect((registry['inspectorBody'] as El).hidden).toBe(true);
		expect(styleBtn._classes.has('active')).toBe(false);

		// Label contrast: rect label renders INSIDE a light paper body → on-paper
		// (dark text); an icon label sits BELOW the glyph on the dark canvas →
		// plain node-label (light text).
		const nodeLayer = svgEl.children[1].children.find((c: El) => c._attrs && c._attrs.id === 'nodes'); // viewport > nodes
		const rectG = nodeLayer.children.find((c: El) => c.dataset.id === exportedModel().nodes[0].id);
		const rectText = rectG.children.find((c: El) => c.tagName === 'TEXT');
		expect(rectText._classes.has('node-label')).toBe(true);
		expect(rectText._classes.has('on-paper')).toBe(true);

		fire(registry['canvasWrap'] as El, 'drop', {
			clientX: 400, clientY: 300,
			dataTransfer: { getData: () => 'firewall' },
		});
		const fwG = nodeLayer.children.find((c: El) => c.dataset.id === exportedModel().nodes[1].id);
		const fwText = fwG.children.find((c: El) => c.tagName === 'TEXT');
		expect(fwText._classes.has('node-label')).toBe(true);
		expect(fwText._classes.has('on-paper')).toBe(false);
	});
});
