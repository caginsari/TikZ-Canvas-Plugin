// v0.9.9 — scientific figure tab, Phase 1: safe expression evaluator, axes +
// function plot export pins, wrapper serif typography (no \sfdefault), reopen
// round-trip (kind + axes/plot fields), canvas glyphs, Inspector editing and
// the "+" kind/template menu. ONE boot per file.
import { describe, it, expect } from 'vitest';
import { generateTikz, sciCompile, axesSpec, axesTicks, sciPlotRuns } from '../src/tikzGen';
import { buildWrapper } from '../src/CompilerService';

type El = any;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const AX: any = { id: 'ax1', type: 'axes', x: 0, y: 0, label: '', widthCm: 10, heightCm: 6, xMin: 0, xMax: 10, yMin: -1.5, yMax: 1.5, tickX: 1, tickY: 0.5, grid: true, box: true, arrows: false, xLabel: 'Time t (s)', yLabel: 'v(t)' };
const PL: any = { id: 'pl1', type: 'plot', x: 0, y: 0, label: '', axesId: 'ax1', expr: 'exp(-0.25*x)*sin(2*x)', samples: 120, strokeColor: '#3b82f6' };
const SCI_MODEL: any = { kind: 'sci', nodes: [AX, PL], edges: [] };

(globalThis as any).window.__TIKZ_INIT__ = {
	isNew: false,
	initialTab: 0,
	figures: [{ label: 'Sci', hadModel: true, model: SCI_MODEL }],
};

import { bootView, exportedModel, fire, registry, svgEl } from './canvasHarness';

const WS = { iconRenderMode: 'color', extraPackages: [], fixedPreamble: '', timeoutSec: 60 } as any;

describe('scientific figure tab — phase 1 (v0.9.9)', () => {
	it('expression evaluator: precedence, functions, whitelist errors', () => {
		const f = (s: string, x: number) => sciCompile(s)(x);
		expect(f('exp(-0.25*x)*sin(2*x)', 1)).toBeCloseTo(Math.exp(-0.25) * Math.sin(2), 9);
		expect(f('x^2/10', 3)).toBeCloseTo(0.9, 9);
		expect(f('-x^2', 3)).toBe(-9);
		expect(f('2^3^2', 0)).toBe(512);
		expect(f('0.8*tanh(x-5)', 5)).toBeCloseTo(0, 9);
		expect(f('sqrt(x)', 9)).toBe(3);
		expect(f('sin(pi*x)', 0.5)).toBeCloseTo(1, 9);
		expect(() => sciCompile('foo(x)')).toThrow();
		expect(() => sciCompile('1+')).toThrow();
	});

	it('axes helpers: spec defaults, tick values, plot runs', () => {
		expect(axesSpec({ id: 'a', type: 'axes', x: 0, y: 0, label: '' } as any)).toEqual({
			xmin: 0, xmax: 10, ymin: 0, ymax: 6, tickX: 2, tickY: 2, grid: true, box: true, arrows: false, xLabel: '', yLabel: '',
		});
		expect(axesTicks(0, 1, 0.25)).toEqual([0, 0.25, 0.5, 0.75, 1]);
		expect(axesTicks(-1, 1, 0.5)).toEqual([-1, -0.5, 0, 0.5, 1]);
		const runs = sciPlotRuns(PL, AX);
		expect(runs.length).toBe(1);
		expect(runs[0].length).toBe(121); // samples + 1
		for (const [px, py] of runs[0]) {
			expect(Math.abs(px)).toBeLessThanOrEqual(5.01);
			expect(Math.abs(py)).toBeLessThanOrEqual(3.1);
		}
		expect(sciPlotRuns(PL, null)).toEqual([]);
	});

	it('export: axes frame, ticks, labels, plot coordinates + wrapper serif', () => {
		const out = generateTikz(SCI_MODEL);
		expect(out).toContain('\\definecolor{tk3b82f6}{HTML}{3B82F6}');
		expect(out).toContain('\\draw[axframe] (-5,-3) rectangle (5,3);');
		expect(out).toContain('\\node[axticklbl, anchor=north] at (-5,-3.16) {$0$};');
		expect(out).toContain('\\node[axticklbl, anchor=east] at (-5.16,-3) {$-1.5$};');
		expect(out).toContain('\\node[axlabel, anchor=north] at (0,-3.62) {Time t (s)};');
		expect(out).toContain('\\node[axlabel, rotate=90, anchor=south] at (-5.95,0) {v(t)};');
		expect(out).toContain('\\draw[draw=tk3b82f6] plot coordinates {');
		// dashed + default colour for a plot without strokeColor
		const dashed = generateTikz({ kind: 'sci', nodes: [AX, { ...PL, strokeColor: undefined, lineStyle: 'dashed' }], edges: [] } as any);
		expect(dashed).toContain('\\definecolor{tk3b82f6}{HTML}{3B82F6}');
		expect(dashed).toMatch(/\\draw\[draw=tk3b82f6, dashed\] plot coordinates/);
		// arrows mode: L-axes with -latex tips
		const arrows = generateTikz({ kind: 'sci', nodes: [{ ...AX, box: false, arrows: true, grid: false }], edges: [] } as any);
		expect(arrows).toContain('\\draw[axframe, -latex] (-5,3) -- (-5,-3);');
		// plot without axes → comment, never a compile error
		const noAx = generateTikz({ kind: 'sci', nodes: [{ ...PL, axesId: 'missing' }], edges: [] } as any);
		expect(noAx).toContain('% plot pl1: no axes attached');
		// wrapper: sci figures keep the Roman family (lmodern, no \sfdefault)
		const w = buildWrapper(out, WS);
		expect(w.tex).toContain('\\usepackage{lmodern}');
		expect(w.tex).not.toContain('\\sfdefault');
		const wNormal = buildWrapper(generateTikz({ nodes: [{ id: 'n0', type: 'rect', x: 0, y: 0, label: 'R' }], edges: [] } as any), WS);
		expect(wNormal.tex).toContain('\\sfdefault');
	});

	it('reopen keeps kind + axes/plot fields; canvas paints the curve; inspector edits it; "+" menu templates', async () => {
		await bootView();
		await sleep(20);

		// ---- reopen round-trip --------------------------------------------------
		const m = exportedModel();
		expect(m.kind).toBe('sci');
		const ax = m.nodes.find((n: any) => n.id === 'ax1');
		expect(ax.xMin).toBe(0); expect(ax.xMax).toBe(10); expect(ax.yMin).toBe(-1.5); expect(ax.yMax).toBe(1.5);
		expect(ax.tickX).toBe(1); expect(ax.tickY).toBe(0.5);
		expect(ax.widthCm).toBe(10); expect(ax.heightCm).toBe(6);
		expect(ax.grid).toBe(true); expect(ax.box).toBe(true); expect(ax.arrows).toBe(false);
		expect(ax.xLabel).toBe('Time t (s)'); expect(ax.yLabel).toBe('v(t)');
		const pl = m.nodes.find((n: any) => n.id === 'pl1');
		expect(pl.axesId).toBe('ax1'); expect(pl.expr).toBe('exp(-0.25*x)*sin(2*x)'); expect(pl.samples).toBe(120);
		expect(pl.strokeColor).toBe('#3b82f6');

		// sci-mode class on the svg root → serif labels CSS
		expect(svgEl._classes && svgEl._classes.has('sci-mode')).toBe(true);

		// ---- canvas glyphs -------------------------------------------------------
		const content = (): El => svgEl.children[1].children.find((c: El) => c._attrs && c._attrs.id === 'nodes');
		const axG = content().children.find((c: El) => c.dataset && c.dataset.id === 'ax1');
		expect(axG.children.some((c: El) => c._classes && c._classes.has('ax-frame'))).toBe(true);
		expect(axG.children.some((c: El) => c._classes && c._classes.has('ax-ticklbl'))).toBe(true);
		const plG = content().children.find((c: El) => c.dataset && c.dataset.id === 'pl1');
		const findPath = (g: El): El => g.children.find((c: El) => c.tagName === 'PATH' && String(c.getAttribute('d') || '').indexOf('L') !== -1);
		const path0 = findPath(plG);
		expect(path0).toBeTruthy();
		const d0 = String(path0.getAttribute('d'));

		// ---- select the plot → Inspector expression → live re-sample -------------
		fire(plG, 'pointerdown', {});
		fire(svgEl, 'pointerup', {});
		await sleep(10);
		const exprInp = registry['inspPlotExpr'] as El;
		expect(exprInp, 'plot expression input').toBeTruthy();
		exprInp.value = 'x^2/10';
		fire(exprInp, 'input', {});
		await sleep(10);
		expect(exportedModel().nodes.find((n: any) => n.id === 'pl1').expr).toBe('x^2/10');
		const plG2 = content().children.find((c: El) => c.dataset && c.dataset.id === 'pl1');
		expect(String(findPath(plG2).getAttribute('d'))).not.toBe(d0);

		// ---- select the axes → Inspector fields → edit x max ----------------------
		const axG2 = content().children.find((c: El) => c.dataset && c.dataset.id === 'ax1');
		fire(axG2, 'pointerdown', {});
		fire(svgEl, 'pointerup', {});
		await sleep(10);
		const xmaxInp = registry['inspAxXMax'] as El;
		expect(xmaxInp, 'axes x max input').toBeTruthy();
		xmaxInp.value = '20';
		fire(xmaxInp, 'input', {});
		await sleep(10);
		expect(exportedModel().nodes.find((n: any) => n.id === 'ax1').xMax).toBe(20);
		expect(generateTikz(exportedModel())).toContain('\\node[axticklbl, anchor=north] at (0,-3.16) {$10$};');

		// ---- "+" kind menu → Scientific — function demo template ------------------
		fire(registry['figAddBtn'] as El, 'click', {});
		const menu = registry['menuLayer'] as El;
		const demo = menu.children.find((c: El) => c._classes && c._classes.has('menu-entry') && String(c.textContent).indexOf('function demo') !== -1);
		expect(demo, 'template menu entry').toBeTruthy();
		fire(demo, 'click', {});
		await sleep(20);
		const m2 = exportedModel();
		expect(m2.kind).toBe('sci');
		expect(m2.nodes.filter((n: any) => n.type === 'axes').length).toBe(1);
		expect(m2.nodes.filter((n: any) => n.type === 'plot').length).toBe(2);

		// ---- palette drop: 'plot' attaches to the existing axes --------------------
		fire(registry['canvasWrap'] as El, 'drop', { clientX: 400, clientY: 300, dataTransfer: { getData: () => 'plot' } });
		await sleep(10);
		const m3 = exportedModel();
		const dropped = m3.nodes.filter((n: any) => n.type === 'plot');
		expect(dropped.length).toBe(3);
		expect(dropped[2].expr).toBe('sin(x)');
		expect(dropped[2].axesId).toBe(m3.nodes.find((n: any) => n.type === 'axes').id);
	});
});
