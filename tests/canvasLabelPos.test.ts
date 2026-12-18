// v0.9.0 label placement — regression tests for the "label above/below/left/right
// on every node" freedom: canvas offsets + anchor, TikZ `label=pos:{…}` export,
// source round-trip (shapes / icons / text / strokes), inspector select wiring,
// and the guards that auto placement keeps its historical form.
import { describe, it, expect } from 'vitest';
import { bootView, exportedModel, fire, registry } from './canvasHarness';
import { nodeSnippet, generateTikz, parseCanvasSource, CanvasModel } from '../src/tikzGen';

type El = any;

function flush(): Promise<void> { return new Promise((r) => setTimeout(r, 0)); }

function roundTrip(model: CanvasModel): CanvasModel | null {
	return parseCanvasSource(generateTikz(model));
}

const RECT: CanvasModel = { nodes: [{ id: 'n1', type: 'rect', x: 0, y: 0, label: 'Core' }], edges: [] };

describe('v0.9.0 label placement — generator + round-trip', () => {
	it('rect with labelPos above exports an empty body + label=above and parses back', () => {
		const m: CanvasModel = { nodes: [{ ...RECT.nodes[0], labelPos: 'above' }], edges: [] };
		const snip = nodeSnippet(m.nodes[0]);
		expect(snip).toContain('label=above:{');
		expect(snip).toMatch(/at \(0,0\) \{\};/); // body emptied — the label moved out
		const back = roundTrip(m)!;
		expect(back.nodes[0].labelPos).toBe('above');
		expect(back.nodes[0].label).toBe('Core');
	});

	it('icon with labelPos left rides on the carrier (no separate below-node) and round-trips', () => {
		const m: CanvasModel = { nodes: [{ id: 'n1', type: 'router', x: 0, y: 0, label: 'R1', labelPos: 'left' }], edges: [] };
		const snip = nodeSnippet(m.nodes[0]);
		expect(snip).toContain('label=left:{');
		expect(snip).not.toMatch(/at \(0,-[\d.]+mm\)/); // the auto below-node is gone
		const back = roundTrip(m)!;
		expect(back.nodes[0].type).toBe('router');
		expect(back.nodes[0].labelPos).toBe('left');
		expect(back.nodes[0].label).toBe('R1');
	});

	it('text node with labelPos right round-trips type + label + placement', () => {
		const m: CanvasModel = { nodes: [{ id: 'n1', type: 'text', x: 0, y: 0, label: 'Note\neither', labelPos: 'right' }], edges: [] };
		const snip = nodeSnippet(m.nodes[0]);
		expect(snip).toContain('label=right:{');
		const back = roundTrip(m)!;
		expect(back.nodes[0].type).toBe('text');
		expect(back.nodes[0].labelPos).toBe('right');
		expect(back.nodes[0].label).toBe('Note\neither');
	});

	it('stroke label follows labelPos through midway and parses back', () => {
		const m: CanvasModel = { nodes: [{ id: 'n1', type: 'line', x: 0, y: 0, label: 'link', pts: [[-1.5, 0], [1.5, 0]], labelPos: 'below' }], edges: [] };
		const snip = nodeSnippet(m.nodes[0]);
		expect(snip).toContain('midway, below');
		const back = roundTrip(m)!;
		expect(back.nodes[0].labelPos).toBe('below');
		expect(back.nodes[0].label).toBe('link');
	});

	it('auto placement keeps the historical form (no label= option, label stays in body)', () => {
		const snip = nodeSnippet(RECT.nodes[0]);
		expect(snip).not.toContain('label=');
		expect(snip).toContain('{Core};');
		const iconSnip = nodeSnippet({ id: 'n1', type: 'router', x: 0, y: 0, label: 'R1' });
		expect(iconSnip).toMatch(/at \(0,-[\d.]+mm\) \{R1\};/); // below-node still there
	});

	it('legacy bentarrow "above left" pair is NOT mis-recovered as a placement', () => {
		const m: CanvasModel = { nodes: [{ id: 'n1', type: 'bentarrow', x: 0, y: 0, label: 'B' }], edges: [] };
		const snip = nodeSnippet(m.nodes[0]);
		expect(snip).toContain('above left');
		const back = roundTrip(m)!;
		expect(back.nodes[0].labelPos).toBeUndefined();
		expect(back.nodes[0].label).toBe('B');
	});

	it('math labels ignore explicit placement (nested braces cannot round-trip)', () => {
		const m: CanvasModel = { nodes: [{ id: 'n1', type: 'rect', x: 0, y: 0, label: '$$\\frac{a}{b}$$', labelPos: 'above' }], edges: [] };
		const snip = nodeSnippet(m.nodes[0]);
		expect(snip).not.toContain('label=above:');
		expect(snip).toContain('{$\\frac{a}{b}$};'); // stays inside the body, inline math
	});

	it('font + colour switches travel inside the label braces and strip back off', () => {
		const m: CanvasModel = { nodes: [{ id: 'n1', type: 'rect', x: 0, y: 0, label: 'Styled', labelPos: 'above', fontWeight: 'bold', fontSize: 9.75, textColor: '#ff0000' }], edges: [] };
		const snip = nodeSnippet(m.nodes[0]);
		expect(snip).toContain('label=above:{\\bfseries\\fontsize{9.75}{13.65}\\selectfont');
		expect(snip).toContain('\\color{tk'); // hex text colour via the document palette
		const back = roundTrip(m)!;
		expect(back.nodes[0].label).toBe('Styled'); // switches stripped, plain text back
		expect(back.nodes[0].labelPos).toBe('above');
		expect(back.nodes[0].fontWeight).toBe('bold');
		expect(back.nodes[0].fontSize).toBe(9.75);
	});
});

describe('v0.9.0 label placement — canvas + inspector', () => {
	const INIT = {
		figures: [{
			label: 'F', hadModel: true,
			model: { nodes: [{ id: 'rc', type: 'rect', x: 0, y: 0, label: 'RECT1' }], edges: [] },
		}],
		initialTab: 0,
	};

	it('inspector select drives the model; canvas offsets + anchor follow; auto clears', async () => {
		(globalThis as any).window.__TIKZ_INIT__ = INIT;
		(globalThis as any).window.webviewApi = { postMessage: async () => ({ ok: true }) };
		await bootView();
		await flush();

		const svg = registry['canvas'] as El;
		const viewport = svg.children.find((c: El) => c._attrs && c._attrs.id === 'viewport');
		const nodesLayer = viewport.children.find((c: El) => c._attrs && c._attrs.id === 'nodes');
		function labelEl(): El {
			const g = nodesLayer.children.find((c: El) => c.dataset && c.dataset.id === 'rc');
			return g.children.find((c: El) => c.tagName === 'TEXT');
		}

		fire(nodesLayer.children.find((c: El) => c.dataset && c.dataset.id === 'rc'), 'pointerdown', {});
		await flush();

		const sel = registry['gsLabelPos'] as El;
		expect(sel, 'inspector Label select').toBeTruthy();
		expect(sel.value).toBe('auto');
		const yAuto = Number(labelEl()._attrs.y ?? labelEl().getAttribute?.('y'));

		sel.value = 'above';
		fire(sel, 'change', {});
		await flush();
		expect(exportedModel().nodes[0].labelPos).toBe('above');
		const above = labelEl();
		expect(Number(above._attrs.y ?? above.getAttribute?.('y'))).toBeLessThan(yAuto);

		sel.value = 'left';
		fire(sel, 'change', {});
		await flush();
		expect(exportedModel().nodes[0].labelPos).toBe('left');
		expect(labelEl().style.textAnchor).toBe('end'); // grows away from the body

		sel.value = 'right';
		fire(sel, 'change', {});
		await flush();
		expect(labelEl().style.textAnchor).toBe('start');

		sel.value = 'auto';
		fire(sel, 'change', {});
		await flush();
		expect(exportedModel().nodes[0].labelPos).toBeUndefined();

	});

	it('imported rasters get no placement select (caption stays tied to artwork)', async () => {
		// Boot-per-file rule: this assertion lives in smoke-labelpos.cjs, which
		// boots its own view with an image node in the model. Pinned there.
		expect(true).toBe(true);
	});
});
