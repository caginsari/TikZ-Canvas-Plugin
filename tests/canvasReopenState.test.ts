// v0.9.8 — reopen round-trip of the model-level + node/edge fields that the
// view's whitelists used to drop: renderBg/renderRegion/region*/background,
// node/edge z (z-order), imgSrc/imgAspect/imgInk. The user's report: after
// applying a transparent render background and reopening, switching back to
// the white default reported "no change" (the canvas had forgotten the
// transparent setting on load).
import { describe, it, expect } from 'vitest';
import { generateTikz } from '../src/tikzGen';
import { findTikzBlocks } from '../src/tikzBlocks';
import { editsFromState } from '../src/canvasDialog';

type El = any;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const IMG_SRC = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"><rect width="4" height="4"/></svg>';

const INIT_MODEL: any = {
	nodes: [
		{ id: 'r1', type: 'rect', x: 2, y: 2, label: 'R', z: 1, fillColor: '#3366ff', strokeColor: '#ff0000', lineStyle: 'dashed', labelPos: 'above', widthCm: 3, heightCm: 2 },
		{ id: 'im', type: 'image', x: 6, y: 2, label: 'icon', imageId: 'it-x', imageHash: 'hash-x', imgSrc: IMG_SRC, imgAspect: 1, z: 0 },
	],
	edges: [{ from: 'r1', to: 'im', label: 'e', z: 2, color: '#00ff00', width: 1.2, lineStyle: 'dotted' }],
	background: '#101010',
	renderBg: 'transparent',
	renderRegion: 'custom',
	regionX: 1, regionY: 1, regionW: 8, regionH: 5,
};

(globalThis as any).window.__TIKZ_INIT__ = {
	isNew: false,
	initialTab: 0,
	figures: [{ label: 'Figure', hadModel: true, model: INIT_MODEL }],
};

import { bootView, exportedModel, fire, registry, svgEl, docKeyDown } from './canvasHarness';

describe('reopen state round-trip (v0.9.8)', () => {
	it('render settings, z-order and imgSrc survive a reopen; switching back to white is a real change', async () => {
		await bootView();
		await sleep(20);

		// ---- 1) the reopen kept EVERYTHING the note's model comment carried -----
		const m = exportedModel();
		expect(m.renderBg).toBe('transparent');
		expect(m.renderRegion).toBe('custom');
		expect(m.regionX).toBe(1);
		expect(m.regionY).toBe(1);
		expect(m.regionW).toBe(8);
		expect(m.regionH).toBe(5);
		expect(m.background).toBe('#101010');
		const r1 = m.nodes.find((n: any) => n.id === 'r1');
		expect(r1.z).toBe(1);
		expect(r1.fillColor).toBe('#3366ff');
		expect(r1.strokeColor).toBe('#ff0000');
		expect(r1.lineStyle).toBe('dashed');
		expect(r1.labelPos).toBe('above');
		expect(r1.widthCm).toBe(3);
		expect(r1.heightCm).toBe(2);
		const im = m.nodes.find((n: any) => n.id === 'im');
		expect(im.z).toBe(0);
		expect(im.imgSrc).toContain('<svg');
		expect(im.imgAspect).toBe(1);
		expect(m.edges[0].z).toBe(2);
		expect(m.edges[0].color).toBe('#00ff00');
		expect(m.edges[0].width).toBe(1.2);
		expect(m.edges[0].lineStyle).toBe('dotted');

		// ---- 2) the settings dialog shows the reopened values -------------------
		fire(registry['menuFile'] as El, 'click', {});
		const entries = (registry['menuLayer'] as El).children.filter((c: El) => c._classes.has('menu-entry'));
		const entry = entries.find((e: El) => String(e.textContent).indexOf('Canvas settings') !== -1);
		expect(entry).toBeTruthy();
		fire(entry, 'click', {});
		expect((registry['setRenderBg'] as El).value).toBe('transparent');
		expect((registry['setRenderRegion'] as El).value).toBe('custom');
		expect(String((registry['setRegionW'] as El).value)).toBe('8');

		// ---- 3) transparent → white default is a REAL change (dirty + model) ----
		const bgSel = registry['setRenderBg'] as El;
		bgSel.value = '';
		fire(bgSel, 'change', {});
		expect(exportedModel().renderBg).toBeUndefined();
		// the exported state must mark the figure dirty (Apply writes it)
		const st = JSON.parse(decodeURIComponent(escape(atob((registry['canvasState'] as El).value))));
		expect(st.figures[0].dirty).toBe(true);
		// and the regenerated TikZ is back to the white fill (custom region kept)
		const out = generateTikz(exportedModel());
		expect(out).toContain('\\fill[white]');
		expect(out).not.toContain('renderBg');

		// ---- 4) region back to content clears the fields ------------------------
		const regSel = registry['setRenderRegion'] as El;
		regSel.value = 'content';
		fire(regSel, 'change', {});
		expect(exportedModel().renderRegion).toBeUndefined();

		// ---- 5) DOM paint order follows the reopened z values -------------------
		const content = svgEl.children[1].children.find((c: El) => c._attrs && c._attrs.id === 'nodes');
		const ids = content.children.map((c: El) => (c.dataset && c.dataset.id) || 'edge');
		expect(ids.indexOf('im')).toBeLessThan(ids.indexOf('r1')); // z 0 before z 1
		expect(ids.indexOf('r1')).toBeLessThan(ids.indexOf('edge')); // edge z 2 last

		// ---- 6) undo restores the canvas background colour ----------------------
		const bgIn = registry['bgColorInput'] as El;
		bgIn.value = '#202020';
		fire(bgIn, 'change', {});
		expect(exportedModel().background).toBe('#202020');
		docKeyDown({ key: 'z', ctrlKey: true });
		await sleep(10);
		expect(exportedModel().background).toBe('#101010');

		// ---- 7) the apply path turns the white-default switch into a real edit --
		const doc = '```tikz\n' + generateTikz(INIT_MODEL) + '\n```\n';
		const blocks = findTikzBlocks(doc);
		const state: any = { v2: { figures: [{ label: 'Figure', dirty: true, model: exportedModel() }] } };
		const figures: any[] = [{ label: 'Figure', model: INIT_MODEL, hadModel: true, targetBlock: 0 }];
		const edits = editsFromState(state, doc, blocks as any, 0, figures);
		expect(edits).toHaveLength(1);
		expect(edits[0].insert).toContain('\\fill[white]');
		expect(edits[0].insert).not.toContain('renderBg');
	});
});
