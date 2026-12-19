// v0.9.5 — render output freedom (background + region) and canvas↔render parity
// pins: library hoisting, base font sizes, stroke widths, diamond size.
import { describe, it, expect } from 'vitest';
import { generateTikz, parseElementSnippet, shapeDimsCm } from '../src/tikzGen';
import { buildWrapper } from '../src/CompilerService';

type El = any;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

(globalThis as any).window.__TIKZ_INIT__ = {
	isNew: false,
	initialTab: 0,
	figures: [{
		label: 'Figure', hadModel: false,
		model: {
			nodes: [
				{ id: 'rt', type: 'router', x: 2, y: 2, label: 'R1' },
				{ id: 'rc', type: 'rect', x: 6, y: 2, label: 'BOX' },
				{ id: 'rs', type: 'rect', x: 2, y: 6, label: 'S', scaleX: 2, scaleY: 2 }, // legacy scaled shape → migrates
			],
			edges: [{ from: 'rt', to: 'rc', label: 'e1' }],
		},
	}],
};

import { bootView, exportedModel, fire, registry, docKeyDown } from './canvasHarness';

describe('render output freedom (v0.9.5)', () => {
	it('background + region emit correctly in TikZ', () => {
		const base: any = {
			nodes: [{ id: 'rt', type: 'router', x: 2, y: 2, label: 'R1' }, { id: 'rc', type: 'rect', x: 6, y: 2, label: 'BOX' }],
			edges: [{ from: 'rt', to: 'rc', label: 'e1' }],
		};
		// dark background → dark fill + light ink for links and background labels
		const dark = generateTikz({ ...base, renderBg: 'dark' });
		expect(dark).toContain('\\definecolor{tk1a1d21}{HTML}{1A1D21}');
		expect(dark).toContain('\\definecolor{tke8eaed}{HTML}{E8EAED}');
		expect(dark).toContain('\\fill[tk1a1d21]');
		expect(dark).toMatch(/\\draw\[link[^\]]*draw=tke8eaed/);
		expect(dark).toContain('text=tke8eaed'); // icon label on the dark background
		// white (default) keeps plain black links, no light ink
		const white = generateTikz(base);
		expect(white).not.toContain('tke8eaed');
		expect(white).toContain('\\fill[white]');
		// transparent → no BACKGROUND fill (pic details still have \fill[white]), bbox fixed
		const tr = generateTikz({ ...base, renderBg: 'transparent' });
		expect(tr).not.toMatch(/^  \\fill\[/m);
		expect(tr).toContain('  \\useasboundingbox');
		// custom region → exact rectangle
		const cu = generateTikz({ ...base, renderRegion: 'custom', regionX: 1, regionY: 2, regionW: 5, regionH: 4 });
		expect(cu).toContain('\\useasboundingbox (1,2) rectangle (6,6);');
		expect(cu).toContain('\\fill[white] (1,2) rectangle (6,6);');
		// page preset: A4 centred on the content centre (content centre = (4,2))
		const a4 = generateTikz({ ...base, renderRegion: 'a4' });
		expect(a4).toContain('\\useasboundingbox (-6.45,-12.85) rectangle (14.55,16.85);');
		// 16:9 slide
		const s = generateTikz({ ...base, renderRegion: '16:9' });
		expect(s).toContain('\\useasboundingbox (-11.95,-7) rectangle (20.05,11);');
		// v0.9.6: shape dimensions in cm replace scale (stroke width stays fixed)
		const dimsOut = generateTikz({ nodes: [{ id: 'd1', type: 'rect', x: 0, y: 0, label: 'R', widthCm: 2.4, heightCm: 1.6 }], edges: [] } as any);
		expect(dimsOut).toContain('minimum width=2.4cm, minimum height=1.6cm');
		expect(dimsOut).not.toContain('scale={');
		const cOut = generateTikz({ nodes: [{ id: 'c1', type: 'circle', x: 0, y: 0, label: 'C', widthCm: 2 }], edges: [] } as any);
		expect(cOut).toContain('minimum width=2cm, minimum height=2cm'); // circle mirrors one dimension
		expect(shapeDimsCm({ id: 'x', type: 'circle', x: 0, y: 0, label: '', widthCm: 2 } as any)).toEqual({ w: 2, h: 2 });
		// v0.9.7: the content bounds must cover the ENLARGED shape — the old
		// centre±1.2·scale rule left a white patch inside a no-fill rectangle.
		const bigOut = generateTikz({ nodes: [{ id: 'b1', type: 'rect', x: 2, y: 2, label: 'B', widthCm: 4, heightCm: 2.5 }], edges: [] } as any);
		expect(bigOut).toContain('\\fill[white] (-1.2,-0.45) rectangle (5.2,4.45);');
		// B45: setting only ONE dimension keeps the other at the base size (not 10×)
		const wOnly = generateTikz({ nodes: [{ id: 'b2', type: 'rect', x: 0, y: 0, label: 'W', widthCm: 4 }], edges: [] } as any);
		expect(wOnly).toContain('minimum width=4cm, minimum height=0.8cm');
		const back = parseElementSnippet('\\node[brect, minimum width=2.4cm, minimum height=1.6cm] (n0) at (0,0) {R};');
		expect(back && back.style && back.style.widthCm).toBe(2.4);
		expect(back && back.style && back.style.heightCm).toBe(1.6);
		expect(back && back.style && back.style.minW).toBeUndefined(); // cm dims don't pollute the mm text-box fields
	});

	it('parity pins: library hoist, base fonts, stroke widths, diamond size', () => {
		const out = generateTikz({ nodes: [{ id: 'rc', type: 'rect', x: 0, y: 0, label: 'R' }], edges: [] } as any);
		expect(out).toContain('font=\\fontsize{8.25}{11.55}\\selectfont,');
		expect(out).toContain('brect/.style={rectangle, draw, line width=1.05pt, fill=black!4, minimum width=12mm, minimum height=8mm}');
		expect(out).toContain('bdiamond/.style={diamond, draw, line width=1.05pt, fill=black!4, aspect=2, minimum width=14mm, minimum height=7mm}');
		expect(out).toContain('link/.style={very thick}');
		// the wrapper hoists \usetikzlibrary into the preamble (body bbox leak fix)
		const w = buildWrapper(out, { iconRenderMode: 'color', extraPackages: [], fixedPreamble: '', timeoutSec: 60 } as any);
		const bodyStart = w.tex.indexOf('\\begin{document}');
		const libAt = w.tex.indexOf('\\usetikzlibrary');
		expect(libAt).toBeGreaterThan(-1);
		expect(libAt).toBeLessThan(bodyStart); // in the preamble, NOT in the body
		expect(w.tex.indexOf('\\usetikzlibrary', bodyStart)).toBe(-1);
	});

	it('settings dialog drives renderBg / renderRegion on the active model', async () => {
		await bootView();
		await sleep(20);
		// v0.9.6 migration: a legacy scaled shape loads as cm dimensions (scale 1)
		const rs = exportedModel().nodes.find((n: any) => n.id === 'rs');
		expect(rs.widthCm).toBe(2.4);
		expect(rs.heightCm).toBe(1.6);
		expect(rs.scaleX).toBe(1);
		// open File ▸ Canvas settings…
		fire(registry['menuFile'] as El, 'click', {});
		const entries = (registry['menuLayer'] as El).children.filter((c: El) => c._classes.has('menu-entry'));
		const entry = entries.find((e: El) => String(e.textContent).indexOf('Canvas settings') !== -1);
		expect(entry).toBeTruthy();
		fire(entry, 'click', {});
		expect((registry['canvasSettings'] as El).hidden).toBe(false);

		// background → dark
		const bgSel = registry['setRenderBg'] as El;
		bgSel.value = 'dark';
		fire(bgSel, 'change', {});
		expect(exportedModel().renderBg).toBe('dark');
		expect(generateTikz(exportedModel())).toContain('tk1a1d21');
		// background → transparent
		bgSel.value = 'transparent';
		fire(bgSel, 'change', {});
		expect(exportedModel().renderBg).toBe('transparent');
		// region → custom (defaults derived from content) then edit W
		const regSel = registry['setRenderRegion'] as El;
		regSel.value = 'custom';
		fire(regSel, 'change', {});
		expect(exportedModel().renderRegion).toBe('custom');
		expect(typeof exportedModel().regionW).toBe('number');
		const wIn = registry['setRegionW'] as El;
		wIn.value = '12';
		fire(wIn, 'change', {});
		expect(exportedModel().regionW).toBe(12);
		expect(generateTikz(exportedModel())).toContain('\\useasboundingbox');
		// undo reverts the last change
		docKeyDown({ key: 'z', ctrlKey: true });
		await sleep(10);
		expect(exportedModel().regionW).not.toBe(12);
		// region → A4 page
		regSel.value = 'a4';
		fire(regSel, 'change', {});
		expect(exportedModel().renderRegion).toBe('a4');
		expect(generateTikz(exportedModel())).toContain('\\useasboundingbox');
		// back to content → fields cleared
		regSel.value = 'content';
		fire(regSel, 'change', {});
		expect(exportedModel().renderRegion).toBeUndefined();
	});
});
