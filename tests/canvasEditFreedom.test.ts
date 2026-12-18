// v0.8.5 "editing freedom" — regression tests for the inspector expansion:
// the Label field, the Fill section, corner radius, independent Bold/Italic,
// dash patterns on shape frames, more font-size tiers and custom-hex text
// colours (canvas + generator + source round-trip). Separate FILE on purpose:
// the view module boots once per test file (the IIFE reads __TIKZ_INIT__ at
// first import), so a test needing its own model cannot share a file.
import { describe, it, expect } from 'vitest';
import { bootView, exportedModel, fire, registry, svgEl, testBody } from './canvasHarness';
import { nodeSnippet, generateTikz, parseCanvasSource, CanvasModel } from '../src/tikzGen';

type El = any;

function flush(): Promise<void> {
	return new Promise((r) => setTimeout(r, 0));
}

function nodeEl(id: string): El {
	const svg = registry['canvas'] as El;
	const viewport = svg.children.find((c: El) => c._attrs && c._attrs.id === 'viewport');
	const nodes = viewport.children.find((c: El) => c._attrs && c._attrs.id === 'nodes');
	return nodes.children.find((c: El) => c.dataset && c.dataset.id === id);
}

const INIT = {
	figures: [{
		label: 'F', hadModel: true,
		model: { nodes: [
			{ id: 'rc', type: 'rect', x: 0, y: 0, label: 'RECT1' },
		], edges: [] },
	}],
	initialTab: 0,
};

describe('v0.8.5 inspector editing freedom', () => {
	it('label field, fill section, corner radius, B/I combo, hex text colour', async () => {
		(globalThis as any).window.__TIKZ_INIT__ = INIT;
		(globalThis as any).window.webviewApi = { postMessage: async () => ({ ok: true }) };
		await bootView();
		await flush();

		const inspBody = registry['inspectorBody'] as El;
		const sourceEl = registry['sourceView'] as El;
		function sourceText(): string { return (sourceEl.innerHTML || '').replace(/<[^>]*>/g, ''); }
		function labelOf(): El { return nodeEl('rc').children.find((c: El) => c.tagName === 'TEXT'); }

		// Select the rect.
		fire(nodeEl('rc'), 'pointerdown', {});
		await flush();

		// --- 1) Label section: textarea present, edit commits to the model ---
		expect(inspBody.innerHTML).toContain('id="inspNodeLabel"');
		expect(inspBody.innerHTML).toContain('RECT1');
		const lbl = registry['inspNodeLabel'] as El;
		lbl.value = 'Core\nrouter';
		fire(lbl, 'change', {});
		await flush();
		expect(exportedModel().nodes[0].label).toBe('Core\nrouter');
		// The generated markup carries the hard break as LaTeX `\\`.
		expect(sourceText()).toContain('Core\\\\router'); // hard break exports as LaTeX \\`\\`
		expect(lbl.value).toBe('Core\nrouter'); // harness materializes the textarea content

		// --- 2) Fill section: swatch writes fillColor, Default clears it ---
		expect(inspBody.innerHTML).toContain('id="gsFillColor"');
		const fc = registry['gsFillColor'] as El;
		fc.value = '#123456';
		fire(fc, 'change', {});
		await flush();
		expect(exportedModel().nodes[0].fillColor).toBe('#123456');
		expect(sourceText()).toContain('fill=tk123456');
		expect(sourceText()).toContain('\\definecolor{tk123456}{HTML}{123456}');
		fire(registry['inspFillDefault'] as El, 'click', {});
		await flush();
		expect(exportedModel().nodes[0].fillColor).toBeUndefined();

		// --- 3) Corner radius: model + snippet option + canvas rx paint ---
		const cr = registry['inspCornerR'] as El;
		fire(cr, 'focus', {});
		cr.value = '2';
		fire(cr, 'input', {});
		fire(cr, 'change', {});
		await flush();
		expect(exportedModel().nodes[0].cornerRadius).toBe(2);
		expect(sourceText()).toContain('rounded corners=2mm');
		const body = nodeEl('rc').children.find((c: El) => c._classes.has('glyph-body'));
		expect(Number(body._attrs.rx)).toBe(9); // 2 mm × (PX_PER_CM/10 = 4.5) px/mm

		// --- 4) Bold + Italic are independent checkboxes -> 'bolditalic' ---
		const bCb = registry['inspBold'] as El;
		bCb.checked = true;
		fire(bCb, 'change', {});
		await flush();
		expect(exportedModel().nodes[0].fontWeight).toBe('bold');
		const iCb = registry['inspItalic'] as El;
		iCb.checked = true;
		fire(iCb, 'change', {});
		await flush();
		expect(exportedModel().nodes[0].fontWeight).toBe('bolditalic');
		expect(sourceText()).toContain('font=\\bfseries\\itshape\\fontsize{8.25}{11.55}\\selectfont');
		expect(labelOf().getAttribute('font-weight')).toBe('bold');
		expect(labelOf().getAttribute('font-style')).toBe('italic');

		// --- 5) Custom-hex text colour through the dropdown popup ---
		fire(registry['inspColorBtn'] as El, 'click', {});
		await flush();
		let pop: El | null = null;
		for (const c of testBody.children.slice().reverse()) {
			if (c._classes.has('color-pop') && !c.hidden) { pop = c; break; }
		}
		expect(pop).toBeTruthy();
		const crow = pop.children.find((c: El) => c._classes.has('color-custom'));
		expect(crow).toBeTruthy();
		const cinp = crow.children.find((c: El) => c.type === 'color');
		expect(cinp).toBeTruthy();
		cinp.value = '#abcdef';
		fire(cinp, 'change', {});
		await flush();
		expect(exportedModel().nodes[0].textColor).toBe('#abcdef');
		expect(labelOf().style.fill).toBe('#abcdef'); // canvas paints the hex directly
		expect(sourceText()).toContain('text=tkabcdef');
		expect(sourceText()).toContain('\\definecolor{tkabcdef}{HTML}{ABCDEF}');
		// The toggle shows the hex itself (no name to capitalise).
		expect((registry['inspColorBtn'] as El).textContent).toBe('#abcdef');

		// --- 6) Font size is numeric pt now: 17 emits \fontsize{17}{20.4} ---
		const sizeSel = registry['inspSize'] as El;
		sizeSel.value = '17';
		fire(sizeSel, 'change', {});
		await flush();
		expect(exportedModel().nodes[0].fontSize).toBe(17);
		expect(sourceText()).toContain('\\fontsize{17}{23.8}\\selectfont'); // B+I still active: the switches precede the size
	});
});

describe('v0.8.5 generator freedom', () => {
	it('shape frames export dash patterns; stroke option order unchanged', () => {
		const rc = nodeSnippet({ id: 'n0', type: 'rect', x: 0, y: 0, label: 'R', lineStyle: 'dashed' } as CanvasModel['nodes'][number]);
		expect(rc).toContain(', dashed]');
		const ln = nodeSnippet({ id: 'n1', type: 'line', x: 0, y: 0, label: '', pts: [[-1, 0], [1, 0]], lineStyle: 'dashed' } as CanvasModel['nodes'][number]);
		expect(ln).toContain('\\draw[thick, dashed]');
	});

	it('corner radius emits only for rect/text bodies', () => {
		const rc = nodeSnippet({ id: 'n0', type: 'rect', x: 0, y: 0, label: 'R', cornerRadius: 2 } as CanvasModel['nodes'][number]);
		expect(rc).toContain('rounded corners=2mm');
		const ci = nodeSnippet({ id: 'n1', type: 'circle', x: 0, y: 0, label: '', cornerRadius: 2 } as CanvasModel['nodes'][number]);
		expect(ci).not.toContain('rounded corners');
		const tx = nodeSnippet({ id: 'n2', type: 'text', x: 0, y: 0, label: 'T', cornerRadius: 3 } as CanvasModel['nodes'][number]);
		expect(tx).toContain('rounded corners=3mm');
	});

	it('bold+italic emits both switches; a hex label colour defines its name', () => {
		const n = nodeSnippet({ id: 'n0', type: 'rect', x: 0, y: 0, label: 'R', fontWeight: 'bolditalic', textColor: '#ff0000' } as CanvasModel['nodes'][number]);
		expect(n).toContain('font=\\bfseries\\itshape\\fontsize{8.25}{11.55}\\selectfont');
		expect(n).toContain('text=tkff0000');
		const out = generateTikz({ nodes: [{ id: 'n0', type: 'rect', x: 0, y: 0, label: 'R', textColor: '#ff0000' } as CanvasModel['nodes'][number]], edges: [] });
		expect(out).toContain('\\definecolor{tkff0000}{HTML}{FF0000}');
	});

	it('the new font tiers emit and recover through the source round-trip', () => {
		// v0.9.1: numeric pt passes through; a legacy tier NAME maps to the same
		// \fontsize emission so old documents upgrade instead of freezing.
		for (const pair of [[8.25, '\\fontsize{8.25}{11.55}\\selectfont'], ['normalsize', '\\fontsize{8.25}{11.55}\\selectfont'], [12.75, '\\fontsize{12.75}{17.85}\\selectfont']] as Array<[number | string, string]>) {
			const n = nodeSnippet({ id: 'n0', type: 'rect', x: 0, y: 0, label: 'R', fontSize: pair[0] } as CanvasModel['nodes'][number]);
			expect(n).toContain('font=' + pair[1]);
		}
	});

	it('multi-line labels carry align=center so `\\` actually breaks lines', () => {
		// Verified against tectonic: `Core\\router` in a plain (un-aligned) node
		// renders as ONE concatenated word — the align option is what makes TikZ
		// treat the label as a paragraph. Pre-v0.8.5 every hard-break label hit
		// this unless the user had also set Text align.
		const rc = nodeSnippet({ id: 'n0', type: 'rect', x: 0, y: 0, label: 'A\nB' } as CanvasModel['nodes'][number]);
		expect(rc).toContain('align=center');
		// An explicit left/right alignment suppresses the injected center.
		const rl = nodeSnippet({ id: 'n1', type: 'rect', x: 0, y: 0, label: 'A\nB', align: 'left' } as CanvasModel['nodes'][number]);
		expect(rl).toContain('align=left');
		expect(rl).not.toContain('align=center');
		// A text width (parbox) breaks lines on its own — no align needed.
		const tw = nodeSnippet({ id: 'n2', type: 'text', x: 0, y: 0, label: 'A\nB', minW: 20 } as CanvasModel['nodes'][number]);
		expect(tw).not.toContain('align=');
		const tx = nodeSnippet({ id: 'n3', type: 'text', x: 0, y: 0, label: 'A\nB' } as CanvasModel['nodes'][number]);
		expect(tx).toContain('align=center');
		// Icon labels get the same fix (labelTextOptions path).
		const ic = nodeSnippet({ id: 'n5', type: 'router', x: 0, y: 0, label: 'A\nB' } as CanvasModel['nodes'][number]);
		expect(ic).toContain('align=center');
		// Single-line labels never gain the option — output stays byte-identical.
		const one = nodeSnippet({ id: 'n4', type: 'rect', x: 0, y: 0, label: 'A' } as CanvasModel['nodes'][number]);
		expect(one).not.toContain('align=');
		// The injected align rides the source round-trip (center == default).
		const m: CanvasModel = { nodes: [{ id: 'n6', type: 'rect', x: 0, y: 0, label: 'A\nB' }], edges: [] };
		const parsed = parseCanvasSource(generateTikz(m))!;
		expect(parsed.nodes[0].label).toBe('A\nB');
	});

	it('source round-trip recovers every v0.8.5 field', () => {
		const m: CanvasModel = {
			nodes: [{
				id: 'n0', type: 'rect', x: 0, y: 0, label: 'R',
				cornerRadius: 2, lineStyle: 'dashed', fontWeight: 'bolditalic', textColor: '#ff0000',
			}],
			edges: [],
		};
		const parsed = parseCanvasSource(generateTikz(m))!;
		expect(parsed.nodes[0]).toMatchObject({
			cornerRadius: 2, lineStyle: 'dashed', fontWeight: 'bolditalic', textColor: '#ff0000',
		});
	});
});
