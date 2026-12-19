import { describe, it, expect } from 'vitest';
import {
	nodeSnippet, parseElementSnippet, generateTikz, parseCanvasSource,
	CANVAS_TYPES, CANVAS_LIBRARY, CANVAS_CATEGORIES, iconStyleKind, libraryPreviewSource,
} from '../src/tikzGen';
import { buildHtml } from '../src/canvasDialog';
import { bootView, exportedModel, fire, registry, svgEl } from './canvasHarness';

type El = any;

(globalThis as any).window.__TIKZ_INIT__ = { isNew: true, hadModel: false, model: { nodes: [], edges: [] } };

// ---------------------------------------------------------------------------
// v0.8.7: the three new built-in libraries — Electrical & Electronic,
// Physics, and EM & Antenna. They follow the same registry contract as the
// Network set: CANVAS_TYPES entry + CANVAS_LIBRARY card + a TikZ \pic in the
// style header + PIC_SPEC style-override variant + a canvas glyph.
// ---------------------------------------------------------------------------

const NEW_CATS = ['electrical', 'physics', 'em'];
const NEW_ITEMS = CANVAS_LIBRARY.filter((i) => NEW_CATS.indexOf(i.category) !== -1);

describe('new built-in libraries (electrical / physics / em)', () => {
	it('CANVAS_CATEGORIES lists the five library sections in display order', () => {
		expect(CANVAS_CATEGORIES.map((c) => c.id)).toEqual(['network', 'basic', 'electrical', 'physics', 'em']);
		expect(CANVAS_CATEGORIES.find((c) => c.id === 'electrical')!.label).toBe('Electrical & Electronic');
		expect(CANVAS_CATEGORIES.find((c) => c.id === 'physics')!.label).toBe('Physics');
		expect(CANVAS_CATEGORIES.find((c) => c.id === 'em')!.label).toBe('EM & Antenna');
	});

	it('every new category ships a full set of node cards', () => {
		const count = (cat: string) => NEW_ITEMS.filter((i) => i.category === cat).length;
		expect(count('electrical')).toBeGreaterThanOrEqual(20);
		expect(count('physics')).toBeGreaterThanOrEqual(12);
		expect(count('em')).toBeGreaterThanOrEqual(12);
	});

	it('every new card matches its CANVAS_TYPES entry (label, category, extents)', () => {
		for (const item of NEW_ITEMS) {
			expect(item.kind, item.id).toBe('node');
			const def = CANVAS_TYPES.find((t) => t.type === item.id);
			expect(def, `${item.id} missing from CANVAS_TYPES`).toBeTruthy();
			expect(def!.label).toBe(item.label);
			expect(def!.category).toBe(item.category);
			expect(CANVAS_CATEGORIES.some((c) => c.id === item.category), item.id).toBe(true);
			expect(def!.rx, item.id).toBeGreaterThan(0);
			expect(def!.ry, item.id).toBeGreaterThan(0);
		}
	});

	it('snippets emit the icon pic and parse back to type + label', () => {
		for (const item of NEW_ITEMS) {
			const snip = nodeSnippet({ id: 'X1', type: item.id as any, x: 0, y: 0, label: 'L1' });
			expect(snip, item.id).toContain(`\\pic at (0,0) {${item.id}};`);
			const parsed = parseElementSnippet(snip);
			expect(parsed, `${item.id} snippet did not parse`).toBeTruthy();
			expect(parsed!.type).toBe(item.id);
			expect(parsed!.label).toBe('L1');
		}
	});

	it('style overrides swap in a variant pic that parses back to the style trio', () => {
		for (const item of NEW_ITEMS) {
			const snip = nodeSnippet({ id: 'S1', type: item.id as any, x: 0, y: 0, label: '', fillColor: '#336699', strokeColor: '#cc0000', lineWidth: 2.5 });
			expect(snip, item.id).toContain(`\\pic at (0,0) {${item.id}v_tk336699_tkcc0000_l2_5};`);
			const parsed = parseElementSnippet(snip);
			expect(parsed, `${item.id} variant snippet did not parse`).toBeTruthy();
			expect(parsed!.type).toBe(item.id);
			expect(parsed!.style).toMatchObject({ fillColor: '#336699', strokeColor: '#cc0000', lineWidth: 2.5 });
		}
	});

	it('generateTikz defines the new pics and emits variant defs before the shape styles', () => {
		const out = generateTikz({ nodes: [
			{ id: 'R1', type: 'resistor', x: 0, y: 0, label: 'R1' },
			{ id: 'C1', type: 'capacitor', x: 4, y: 0, label: 'C1', strokeColor: '#cc0000' },
			{ id: 'P1', type: 'patch', x: 8, y: 0, label: 'P1', fillColor: '#336699' },
		], edges: [] } as any);
		expect(out).toContain('resistor/.pic={');
		expect(out).toContain('pattern/.pic={');
		expect(out).toContain('\\pic at (0,0) {resistor};');
		expect(out).toContain('capacitorv_def_tkcc0000_w0/.pic={');
		expect(out).toContain('patchv_tk336699_def_w0/.pic={');
		// variant pic defs must land inside the tikzpicture option list, before the shape styles
		expect(out.indexOf('capacitorv_def_tkcc0000_w0/.pic=')).toBeLessThan(out.indexOf('brect/.style='));
		const back = parseCanvasSource(out)!;
		expect(back.nodes.map((n: any) => n.type)).toEqual(['resistor', 'capacitor', 'patch']);
	});

	it('stroke-only symbols never emit a fill in their variant pic; border/fill bodies do', () => {
		expect(iconStyleKind('capacitor')).toBe('strokes');
		expect(iconStyleKind('resistor')).toBe('borderbody');
		expect(iconStyleKind('diode')).toBe('fillbody');
		expect(iconStyleKind('router')).toBe('fillbody');

		const variantDef = (type: string): string => {
			const out = generateTikz({ nodes: [{ id: 'N1', type, x: 0, y: 0, label: '', fillColor: '#ffcc00', strokeColor: '#336699' }], edges: [] } as any);
			const i = out.indexOf(`${type}v_`);
			expect(i, `${type} variant missing`).toBeGreaterThan(-1);
			return out.slice(i, out.indexOf('},', i));
		};
		const cap = variantDef('capacitor');
		expect(cap).toContain('\\draw[');
		expect(cap).not.toContain('fill=');
		expect(variantDef('resistor')).toContain('fill=tkffcc00');
		expect(variantDef('diode')).toContain('\\fill[tkffcc00]');
		// the projectile's trajectory arrowhead survives the recolour (PIC_SPEC tip)
		expect(variantDef('projectile')).toContain('->');
	});

	it('every new preview compiles against its own pic definition', () => {
		for (const item of NEW_ITEMS) {
			const src = libraryPreviewSource(item.preview);
			expect(src, item.id).toContain(`\\pic at (0,0) {${item.id}};`);
			expect(src, item.id).toContain(`  ${item.id}/.pic={`);
			expect(src, item.id).toContain('\\end{tikzpicture}');
		}
	});

	it('dialog HTML ships one collapsible section per category with its cards', () => {
		const html = buildHtml('{}', false);
		expect(html).toContain('<div class="section-title">Electrical &amp; Electronic</div>');
		expect(html).toContain('<div class="section-title">Physics</div>');
		expect(html).toContain('<div class="section-title">EM &amp; Antenna</div>');
		for (const id of ['resistor', 'opamp', 'pendulum', 'atom', 'lensant', 'pattern']) {
			expect(html, id).toContain(`data-lib="${id}"`);
		}
	});
});

describe('new libraries in the canvas view', () => {
	function nodesLayer(): El {
		const viewport = svgEl.children.find((c: El) => c._attrs && c._attrs.id === 'viewport');
		return viewport.children.find((c: El) => c._attrs && c._attrs.id === 'nodes');
	}
	function nodeG(id: string): El {
		return nodesLayer().children.find((c: El) => c.dataset && c.dataset.id === id);
	}
	function select(id: string, pointerId: number): void {
		const g = nodeG(id);
		fire(g as El, 'pointerdown', { button: 0, pointerId, clientX: 300, clientY: 300 });
		fire(registry['canvas'] as El, 'pointerup', { clientX: 300, clientY: 300 });
	}

	it('drops one glyph per new category, draws it and lists the groups in the Inspector', async () => {
		await bootView();
		const base = exportedModel().nodes.length;
		for (const t of ['resistor', 'pendulum', 'lensant']) {
			fire(registry['canvasWrap'] as El, 'drop', { clientX: 500, clientY: 400, dataTransfer: { getData: () => t } });
		}
		const nodes = exportedModel().nodes.slice(base);
		expect(nodes.map((n: any) => n.type)).toEqual(['resistor', 'pendulum', 'lensant']);
		expect(nodes[0].label).toMatch(/^R\d+$/); // autoPrefix from CANVAS_TYPES
		expect(nodes[1].label).toMatch(/^PEN\d+$/);
		expect(nodes[2].label).toMatch(/^LENS\d+$/);
		// every placed icon painted a real glyph (not an empty group)
		for (const n of nodes) expect(nodeG(n.id).children.length, n.id).toBeGreaterThan(0);

		// the Inspector's shape dropdown now groups by all five categories
		const insp = registry['inspectorBody']!.innerHTML;
		expect(insp).toContain('<optgroup label="Electrical &amp; Electronic">');
		expect(insp).toContain('<optgroup label="Physics">');
		expect(insp).toContain('<optgroup label="EM &amp; Antenna">');
		expect(insp).toContain('value="lensant"');
	});

	it('stroke-only glyphs take stroke colour but no fill; white bodies and silhouettes take both', async () => {
		await bootView();
		const base = exportedModel().nodes.length;
		fire(registry['canvasWrap'] as El, 'drop', { clientX: 400, clientY: 300, dataTransfer: { getData: () => 'capacitor' } });
		fire(registry['canvasWrap'] as El, 'drop', { clientX: 600, clientY: 300, dataTransfer: { getData: () => 'resistor' } });
		fire(registry['canvasWrap'] as El, 'drop', { clientX: 800, clientY: 300, dataTransfer: { getData: () => 'diode' } });
		const nodes = exportedModel().nodes.slice(base);
		expect(nodes.map((n: any) => n.type)).toEqual(['capacitor', 'resistor', 'diode']);
		const fill = registry['fillColorInput'] as El;
		const stroke = registry['strokeColorInput'] as El;
		for (let i = 0; i < nodes.length; i++) {
			select(nodes[i].id, 40 + i);
			fill.value = '#ff0000';
			fire(fill, 'change', {});
			stroke.value = '#00ff00';
			fire(stroke, 'change', {});
		}
		const bodyOf = (g: El): El => g.children.find((c: El) => String(c.getAttribute('class') || '').indexOf('glyph-body') !== -1);
		const capBody = bodyOf(nodeG(nodes[0].id));
		expect(capBody.style.stroke).toBe('#00ff00');
		expect(capBody.style.fill).toBeUndefined(); // strokes kind: no fill painted
		expect(bodyOf(nodeG(nodes[1].id)).style.fill).toBe('#ff0000'); // resistor body
		expect(bodyOf(nodeG(nodes[2].id)).style.fill).toBe('#ff0000'); // diode silhouette
	});
});
