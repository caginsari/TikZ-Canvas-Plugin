import { describe, it, expect } from 'vitest';
import {
	nodeSnippet, parseElementSnippet, generateTikz, parseCanvasSource,
	CANVAS_TYPES, CANVAS_LIBRARY, CANVAS_CATEGORIES, ICON_PORTS, pickIconPort, portWorldCm,
	iconStyleKind, libraryPreviewSource,
} from '../src/tikzGen';
import { buildHtml } from '../src/canvasDialog';
import { bootView, exportedModel, fire, registry, svgEl, toolbarBtns } from './canvasHarness';

type El = any;

(globalThis as any).window.__TIKZ_INIT__ = { isNew: true, hadModel: false, model: { nodes: [], edges: [] } };

// ---------------------------------------------------------------------------
// v0.9.10: the Electrical & Electronic library (24 circuit symbols) with
// logical connection points (pins), and the removal of v0.9.9's Physics and
// EM & Antenna sets (their types stay parseable as 'legacy' so old notes
// still render — B51).
// ---------------------------------------------------------------------------

const ELEC = CANVAS_LIBRARY.filter((i) => i.category === 'electrical');

describe('electrical library (registry contract)', () => {
	it('CANVAS_CATEGORIES lists the three visible sections in display order', () => {
		expect(CANVAS_CATEGORIES.map((c) => c.id)).toEqual(['network', 'basic', 'electrical']);
		expect(CANVAS_CATEGORIES.find((c) => c.id === 'electrical')!.label).toBe('Electrical & Electronic');
	});

	it('24 electrical cards, each matching its CANVAS_TYPES entry', () => {
		expect(ELEC.length).toBe(24);
		for (const item of ELEC) {
			expect(item.kind, item.id).toBe('node');
			const def = CANVAS_TYPES.find((t) => t.type === item.id);
			expect(def, `${item.id} missing from CANVAS_TYPES`).toBeTruthy();
			expect(def!.label).toBe(item.label);
			expect(def!.category).toBe('electrical');
			expect(def!.rx, item.id).toBeGreaterThan(0);
			expect(def!.ry, item.id).toBeGreaterThan(0);
		}
	});

	it('Physics and EM sets are gone from the library (no cards, no categories)', () => {
		for (const t of ['axes', 'pendulum', 'wave', 'atom', 'dipole', 'yagi', 'patch', 'pattern', 'lensant']) {
			expect(CANVAS_LIBRARY.some((i) => i.id === t), t).toBe(false);
			const def = CANVAS_TYPES.find((d) => d.type === t);
			expect(def, t).toBeTruthy(); // legacy type stays registered for old notes
			expect(def!.category, t).toBe('legacy');
		}
		expect(CANVAS_CATEGORIES.map((c) => String(c.id))).not.toContain('physics');
		expect(CANVAS_CATEGORIES.map((c) => String(c.id))).not.toContain('em');
	});

	it('snippets emit the icon pic and parse back to type + label', () => {
		for (const item of ELEC) {
			const snip = nodeSnippet({ id: 'X1', type: item.id as any, x: 0, y: 0, label: 'L1' });
			expect(snip, item.id).toContain(`\\pic at (0,0) {${item.id}};`);
			const parsed = parseElementSnippet(snip);
			expect(parsed, `${item.id} snippet did not parse`).toBeTruthy();
			expect(parsed!.type).toBe(item.id);
			expect(parsed!.label).toBe('L1');
		}
	});

	it('style overrides swap in a variant pic that parses back to the style trio', () => {
		for (const item of ELEC) {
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
			{ id: 'P1', type: 'chip', x: 8, y: 0, label: 'U1', fillColor: '#336699' },
		], edges: [] } as any);
		expect(out).toContain('resistor/.pic={');
		expect(out).toContain('chip/.pic={');
		expect(out).toContain('\\pic at (0,0) {resistor};');
		expect(out).toContain('capacitorv_def_tkcc0000_w0/.pic={');
		expect(out).toContain('chipv_tk336699_def_w0/.pic={');
		expect(out.indexOf('capacitorv_def_tkcc0000_w0/.pic=')).toBeLessThan(out.indexOf('brect/.style='));
		const back = parseCanvasSource(out)!;
		expect(back.nodes.map((n: any) => n.type)).toEqual(['resistor', 'capacitor', 'chip']);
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
	});

	it('every electrical preview compiles against its own pic definition', () => {
		for (const item of ELEC) {
			const src = libraryPreviewSource(item.preview);
			expect(src, item.id).toContain(`\\pic at (0,0) {${item.id}};`);
			expect(src, item.id).toContain(`  ${item.id}/.pic={`);
			expect(src, item.id).toContain('\\end{tikzpicture}');
		}
	});

	it('dialog HTML ships the Electrical section and no Physics / EM sections', () => {
		const html = buildHtml('{}', false);
		expect(html).toContain('<div class="section-title">Electrical &amp; Electronic</div>');
		expect(html).not.toContain('<div class="section-title">Physics</div>');
		expect(html).not.toContain('EM &amp; Antenna</div>');
		for (const id of ['resistor', 'opamp', 'chip', 'motor']) expect(html, id).toContain(`data-lib="${id}"`);
	});
});

describe('connection points (pins)', () => {
	it('every electrical symbol has ports; counts follow the symbol function', () => {
		for (const item of ELEC) expect(ICON_PORTS[item.id], item.id).toBeTruthy();
		expect(ICON_PORTS.resistor!.length).toBe(2);
		expect(ICON_PORTS.opamp!.map((p) => p.name)).toEqual(['IN+', 'IN-', 'OUT']);
		expect(ICON_PORTS.chip!.length).toBe(8);
		expect(ICON_PORTS.npn!.map((p) => p.name)).toEqual(['B', 'C', 'E']);
		expect(ICON_PORTS.andgate!.map((p) => p.name)).toEqual(['A', 'B', 'Y']);
		expect(ICON_PORTS.ground!.length).toBe(1);
		expect(ICON_PORTS.transformer!.length).toBe(4);
	});

	it('ports sit inside the glyph extents', () => {
		for (const item of ELEC) {
			const def = CANVAS_TYPES.find((t) => t.type === item.id)!;
			const halfW = def.rx / 4.5, halfH = def.ry / 4.5; // px → mm
			for (const p of ICON_PORTS[item.id]!) {
				expect(Math.abs(p.x), `${item.id}.${p.name}`).toBeLessThanOrEqual(halfW + 0.01);
				expect(Math.abs(p.y), `${item.id}.${p.name}`).toBeLessThanOrEqual(halfH + 0.01);
			}
		}
	});

	it('edges between electrical symbols land on the nearest pins in the export', () => {
		const m: any = {
			nodes: [
				{ id: 'n0', type: 'resistor', x: 0, y: 0, label: 'R1' },
				{ id: 'n1', type: 'opamp', x: 4, y: 0, label: 'U1' },
			],
			edges: [{ from: 'n0', to: 'n1' }],
		};
		const out = generateTikz(m);
		expect(out).toContain('\\draw[link] ([xshift=5.5mm,yshift=0mm]n0.center) -- ([xshift=-5.5mm,yshift=1.6mm]n1.center);');
		const back = parseCanvasSource(out)!;
		expect(back.edges.map((e: any) => ({ from: e.from, to: e.to }))).toEqual([{ from: 'n0', to: 'n1' }]);
		const strip = (s: string) => s.replace(/%% tikz-canvas:v1:[^\n]*\n/, '');
		expect(strip(generateTikz(back))).toBe(strip(out));
	});

	it('every route round-trips with port-anchored endpoints', () => {
		for (const route of ['straight', 'elbow', 'zigzag', 'curve']) {
			const m: any = {
				nodes: [
					{ id: 'n0', type: 'resistor', x: 0, y: 0, label: 'R1' },
					{ id: 'n1', type: 'opamp', x: 4, y: 1, label: 'U1' },
				],
				edges: [{ from: 'n0', to: 'n1', route, label: 'sig' }],
			};
			const out = generateTikz(m);
			expect(out, route).toContain('([xshift=5.5mm,yshift=0mm]n0.center)');
			const back = parseCanvasSource(out)!;
			expect(back.edges[0].from, route).toBe('n0');
			expect(back.edges[0].to, route).toBe('n1');
			expect(back.edges[0].label, route).toBe('sig');
			expect(back.edges[0].route || 'straight', route).toBe(route);
		}
	});

	it('scaled and rotated nodes shift their pins correctly', () => {
		const m: any = {
			nodes: [
				{ id: 'n0', type: 'resistor', x: 0, y: 0, label: '', scaleX: 2, scaleY: 2 },
				{ id: 'n1', type: 'andgate', x: 6, y: 0, label: '', rotation: 90 },
			],
			edges: [{ from: 'n0', to: 'n1' }],
		};
		expect(generateTikz(m)).toContain('([xshift=11mm,yshift=0mm]n0.center) -- ([xshift=-1.2mm,yshift=-5.5mm]n1.center)');
		const n1 = m.nodes[1];
		const p = pickIconPort(n1, 0, 0)!;
		const w = portWorldCm(n1, p);
		expect(Math.round((w[0] - n1.x) * 100) / 100).toBe(-0.12);
		expect(Math.round((w[1] - n1.y) * 100) / 100).toBe(-0.55);
	});

	it('nodes without ports keep the historical (from) -- (to) export', () => {
		const m: any = {
			nodes: [
				{ id: 'n0', type: 'router', x: 0, y: 0, label: 'R1' },
				{ id: 'n1', type: 'switch', x: 4, y: 0, label: 'SW1' },
			],
			edges: [{ from: 'n0', to: 'n1' }],
		};
		expect(generateTikz(m)).toContain('\\draw[link] (n0) -- (n1);');
	});

	it('a pin recorded on the edge wins over the nearest-centre heuristic (v0.9.11)', () => {
		// The reported bug: pressing the resistor's LEFT lead and releasing on the
		// op-amp's IN− still produced right-pin → IN+ because the pin was chosen
		// by "nearest to the other node's centre". The gesture's pins are stored
		// on the edge (fromPort/toPort) and drive both surfaces.
		const m: any = {
			nodes: [
				{ id: 'n0', type: 'resistor', x: 0, y: 0, label: 'R1' },
				{ id: 'n1', type: 'opamp', x: 4, y: 0, label: 'U1' },
			],
			edges: [{ from: 'n0', to: 'n1', fromPort: '1', toPort: 'IN-' }],
		};
		const out = generateTikz(m);
		expect(out).toContain('\\draw[link] ([xshift=-5.5mm,yshift=0mm]n0.center) -- ([xshift=-5.5mm,yshift=-1.6mm]n1.center);');
		// the pins survive the source round-trip
		const back = parseCanvasSource(out)!;
		expect(back.edges[0].fromPort).toBe('1');
		expect(back.edges[0].toPort).toBe('IN-');
		const strip = (s: string) => s.replace(/%% tikz-canvas:v1:[^\n]*\n/, '');
		expect(strip(generateTikz(back))).toBe(strip(out));
	});

	it('a stale pin name (symbol changed) falls back to the nearest pin', () => {
		const m: any = {
			nodes: [
				{ id: 'n0', type: 'diode', x: 0, y: 0, label: '' },
				{ id: 'n1', type: 'resistor', x: 4, y: 0, label: '' },
			],
			edges: [{ from: 'n0', to: 'n1', fromPort: 'NOPE' }],
		};
		expect(generateTikz(m)).toContain('\\draw[link] ([xshift=5.5mm,yshift=0mm]n0.center) -- ([xshift=-5.5mm,yshift=0mm]n1.center);');
	});
});

describe('legacy types (v0.9.9 Physics / EM) stay renderable (B51)', () => {
	it('a v0.9.9 source with a legacy pic parses back to its type + label', () => {
		const oldSrc = [
			'\\begin{tikzpicture}[font=\\small, pendulum/.pic={\\draw[thick] (0,0) -- (0,-1);}, dummy/.style={}]',
			'  \\begin{scope}[shift={(0,0)}]',
			'    \\node[transform shape, minimum width=5mm, minimum height=6mm] (n0) at (0,0) {};',
			'    \\pic at (0,0) {pendulum};',
			'    \\node[font=\\small] at (0,-5.6mm) {P1};',
			'  \\end{scope}',
			'\\end{tikzpicture}',
		].join('\n');
		const p = parseCanvasSource(oldSrc)!;
		expect(p.nodes.map((n: any) => n.type)).toEqual(['pendulum']);
		expect(p.nodes[0].label).toBe('P1');
	});

	it('generateTikz emits a legacy pic definition only when the model uses it', () => {
		const plain = generateTikz({ nodes: [{ id: 'n0', type: 'resistor', x: 0, y: 0, label: 'R1' }], edges: [] } as any);
		expect(plain).not.toContain('pendulum/.pic=');
		const withLegacy = generateTikz({ nodes: [{ id: 'n0', type: 'pendulum', x: 0, y: 0, label: 'P1' }], edges: [] } as any);
		expect(withLegacy).toContain('pendulum/.pic={');
		expect(withLegacy).toContain('\\pic at (0,0) {pendulum};');
		const back = parseCanvasSource(withLegacy)!;
		expect(back.nodes[0].type).toBe('pendulum');
		expect(back.nodes[0].label).toBe('P1');
	});
});

describe('electrical library in the canvas view', () => {
	function nodesLayer(): El {
		const viewport = svgEl.children.find((c: El) => c._attrs && c._attrs.id === 'viewport');
		return viewport.children.find((c: El) => c._attrs && c._attrs.id === 'nodes');
	}
	function edgesLayer(): El {
		// v0.9.1: merged content layer (nodes + links interleaved by global z).
		const viewport = svgEl.children.find((c: El) => c._attrs && c._attrs.id === 'viewport');
		return viewport.children.find((c: El) => c._attrs && c._attrs.id === 'nodes');
	}
	function nodeG(id: string): El {
		return nodesLayer().children.find((c: El) => c.dataset && c.dataset.id === id);
	}
	function toolBtn(name: string): El { return toolbarBtns.find((b: El) => b.dataset.tool === name); }
	function select(id: string, pointerId: number): void {
		const g = nodeG(id);
		fire(g as El, 'pointerdown', { button: 0, pointerId, clientX: 300, clientY: 300 });
		fire(registry['canvas'] as El, 'pointerup', { clientX: 300, clientY: 300 });
	}

	it('drops electrical icons with a hit rect + pin dots, and lists only the electrical group', async () => {
		await bootView();
		const base = exportedModel().nodes.length;
		fire(registry['canvasWrap'] as El, 'drop', { clientX: 500, clientY: 400, dataTransfer: { getData: () => 'resistor' } });
		fire(registry['canvasWrap'] as El, 'drop', { clientX: 600, clientY: 400, dataTransfer: { getData: () => 'opamp' } });
		const nodes = exportedModel().nodes.slice(base);
		expect(nodes.map((n: any) => n.type)).toEqual(['resistor', 'opamp']);
		expect(nodes[0].label).toMatch(/^R\d+$/);
		expect(nodes[1].label).toMatch(/^U\d+$/);
		// B50 regression (user report: "hard to move newly created icons"): the
		// stroke-only glyphs have no clickable body, so every electrical icon
		// carries a transparent hit rect (first child = behind the glyph) and one
		// pin dot per connection point.
		for (const n of nodes) {
			const g = nodeG(n.id);
			const hit = g.children.find((c: El) => c._classes && c._classes.has('glyph-hitbox'));
			expect(hit, n.id + ' hitbox').toBeTruthy();
			expect(Number(hit._attrs.width), n.id).toBeGreaterThan(0);
			expect(Number(hit._attrs.height), n.id).toBeGreaterThan(0);
			expect(g.children[0], n.id + ' hitbox first').toBe(hit);
			const dots = g.children.filter((c: El) => c._classes && c._classes.has('glyph-port'));
			expect(dots.length, n.id + ' pins').toBe(ICON_PORTS[n.type]!.length);
		}
		// Inspector: electrical group present, Physics/EM groups gone
		const insp = registry['inspectorBody']!.innerHTML;
		expect(insp).toContain('<optgroup label="Electrical &amp; Electronic">');
		expect(insp).not.toContain('<optgroup label="Physics">');
		expect(insp).not.toContain('<optgroup label="EM &amp; Antenna">');
		expect(insp).toContain('value="opamp"');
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

	it('a link between two electrical icons is drawn between the nearest pins', async () => {
		await bootView();
		const base = exportedModel().nodes.length;
		fire(registry['canvasWrap'] as El, 'drop', { clientX: 300, clientY: 300, dataTransfer: { getData: () => 'resistor' } });
		fire(registry['canvasWrap'] as El, 'drop', { clientX: 600, clientY: 300, dataTransfer: { getData: () => 'opamp' } });
		const nodes = exportedModel().nodes.slice(base);
		fire(toolBtn('edge'), 'click', {});
		fire(nodeG(nodes[0].id), 'pointerdown', { clientX: 300, clientY: 300 });
		fire(nodeG(nodes[1].id), 'pointerdown', { clientX: 600, clientY: 300 });
		expect(exportedModel().edges.length).toBe(1);
		const g = edgesLayer().children.find((c: El) => c._classes && c._classes.has('edge'));
		const line = g.children.find((c: El) => c._classes && c._classes.has('edge-line'));
		const m = /^M(-?[\d.]+),(-?[\d.]+) L(-?[\d.]+),(-?[\d.]+)$/.exec(String(line._attrs.d));
		expect(m, String(line._attrs.d)).toBeTruthy();
		const [x1, y1, x2, y2] = [Number(m![1]), Number(m![2]), Number(m![3]), Number(m![4])];
		const r = nodes[0], u = nodes[1];
		expect(x1).toBeCloseTo(r.x * 45 + 24.75, 0);  // resistor right pin (+5.5mm)
		expect(y1).toBeCloseTo(-r.y * 45, 0);
		expect(x2).toBeCloseTo(u.x * 45 - 24.75, 0);  // op-amp input pin (−5.5mm)
		expect(y2).toBeCloseTo(-u.y * 45 - 7.2, 0);   // IN+ row (+1.6mm → −7.2px on screen)
	});

	it('link pins follow the gesture: pressing the resistor LEFT lead + IN− lands on those pins (v0.9.11)', async () => {
		await bootView();
		const base = exportedModel().nodes.length;
		fire(registry['canvasWrap'] as El, 'drop', { clientX: 400, clientY: 350, dataTransfer: { getData: () => 'resistor' } });
		fire(registry['canvasWrap'] as El, 'drop', { clientX: 800, clientY: 350, dataTransfer: { getData: () => 'opamp' } });
		const [r, u] = exportedModel().nodes.slice(base);
		const eBase = exportedModel().edges.length;
		// harness boot transform: zoom 1, pan = (clientWidth/2, clientHeight/2) = (600, 350)
		const scr = (wx: number, wy: number) => [wx + 600, wy + 350] as [number, number];
		const rLeft = scr(r.x * 45 - 24.75, -r.y * 45);        // resistor pin '1' (−5.5mm)
		const uInMinus = scr(u.x * 45 - 24.75, -u.y * 45 + 7.2); // op-amp IN− (−5.5mm, −1.6mm)
		fire(toolBtn('edge'), 'click', {});
		fire(nodeG(r.id), 'pointerdown', { clientX: rLeft[0], clientY: rLeft[1] });
		fire(nodeG(u.id), 'pointerdown', { clientX: uInMinus[0], clientY: uInMinus[1] });
		const e = exportedModel().edges[eBase];
		expect(e.from).toBe(r.id);
		expect(e.to).toBe(u.id);
		expect(e.fromPort).toBe('1');   // LEFT lead end, although the op-amp is to the right
		expect(e.toPort).toBe('IN-');   // negative input
		// the drawn path starts at the resistor's left pin and ends on IN−
		const g = edgesLayer().children.find((c: El) => c._attrs && c._attrs['data-eidx'] === String(eBase));
		const line = g.children.find((c: El) => c._classes && c._classes.has('edge-line'));
		const m = /^M(-?[\d.]+),(-?[\d.]+) L(-?[\d.]+),(-?[\d.]+)$/.exec(String(line._attrs.d));
		expect(m, String(line._attrs.d)).toBeTruthy();
		expect(Number(m![1])).toBeCloseTo(r.x * 45 - 24.75, 0);
		expect(Number(m![3])).toBeCloseTo(u.x * 45 - 24.75, 0);
		expect(Number(m![4])).toBeCloseTo(-u.y * 45 + 7.2, 0);
		// and the export lands on the same pins
		const out = generateTikz(exportedModel());
		expect(out).toContain(`([xshift=-5.5mm,yshift=0mm]${r.id}.center) -- ([xshift=-5.5mm,yshift=-1.6mm]${u.id}.center);`);
	});
});
