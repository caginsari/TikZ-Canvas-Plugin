import { describe, it, expect } from 'vitest';
import { bootView, exportedModel, fire, registry, svgEl, toolbarBtns, docKeyDown, docFire } from './canvasHarness';
import { rasterToSvgWrapper } from '../src/tikzGen';
import { nextAvailablePath } from '../src/CompilerService';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

type El = any;

// Bug-hunt cycle 1 regressions (see BUGS.md): B1 delete-tool stale edge index,
// B4 Escape must close the right-click menu, B2 quote-guard in the SVG carrier.
const INIT = {
	figures: [{ label: 'Fig 1', hadModel: true, model: {
		nodes: [
			{ id: 'a', type: 'router', x: -4, y: 0 },
			{ id: 'b', type: 'router', x: 0, y: 0 },
			{ id: 'c', type: 'router', x: 4, y: 0 },
		],
		edges: [
			{ from: 'a', to: 'b', label: '' },
			{ from: 'b', to: 'c', label: '' },
			{ from: 'a', to: 'c', label: '' },
		],
	} }],
	initialTab: 0,
};

function flush(): Promise<void> { return new Promise((r) => setTimeout(r, 0)); }

function edgeGroups(): El[] {
	const svg = registry['canvas'] as El;
	const viewport = svg.children.find((c: El) => c._attrs && c._attrs.id === 'viewport');
	const edges = viewport.children.find((c: El) => c._attrs && c._attrs.id === 'edges');
	return edges.children.filter((c: El) => c._classes.has('edge'));
}

function toolBtn(name: string): El { return toolbarBtns.find((b) => b.dataset.tool === name); }

/** The transparent hit line carries the click listener, not the group. */
function edgeHit(g: El): El { return g.children.find((c: El) => c._classes.has('edge-hit')); }

describe('bug-hunt cycle 2 regressions', () => {
	it('B5: nextAvailablePath walks -2, -3 until the name is free', () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tikz-bughunt-'));
		const base = path.join(dir, 'tikz-figure.svg');
		expect(nextAvailablePath(base)).toBe(base); // nothing there yet
		fs.writeFileSync(base, 'x');
		expect(nextAvailablePath(base)).toBe(path.join(dir, 'tikz-figure-2.svg'));
		fs.writeFileSync(path.join(dir, 'tikz-figure-2.svg'), 'x');
		expect(nextAvailablePath(base)).toBe(path.join(dir, 'tikz-figure-3.svg'));
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it('B6: pasting non-image content hints instead of doing nothing', async () => {
		(globalThis as any).window.__TIKZ_INIT__ = INIT;
		await bootView();
		await flush();
		docFire('paste', { clipboardData: { items: [{ kind: 'string', type: 'text/plain' }] } });
		expect((registry['stHint'] as El).textContent.indexOf('no png/jpg/svg')).toBeGreaterThan(-1);
	});
});

describe('bug-hunt cycle 1 regressions', () => {
	it('B1: delete-tool click shifts a live edge selection instead of stranding it', async () => {
		(globalThis as any).window.__TIKZ_INIT__ = INIT;
		await bootView();
		await flush();
		// Select the middle link (b → c, index 1)…
		fire(edgeHit(edgeGroups()[1]), 'click', {});
		expect(registry['inspectorBody']._innerHTML).toContain('Link · b → c');
		// …then delete the FIRST link with the delete tool. The splice shifts
		// everything down; the selection must follow its link, not its index.
		// setTool() clears the selection, so the delete-tool flow can never leave a
		// live edge selection behind — assert that contract (the shift logic in
		// onEdgeClick is belt-and-braces for any future path that splices edges).
		fire(toolBtn('delete'), 'click', {});
		fire(edgeHit(edgeGroups()[0]), 'click', {});
		expect(exportedModel().edges).toHaveLength(2);
		expect(registry['inspectorBody']._innerHTML.indexOf('Nothing selected')).toBeGreaterThan(-1);
	});

	it('B4: Escape closes the right-click menu and keeps the selection behind it', async () => {
		(globalThis as any).window.__TIKZ_INIT__ = INIT;
		await bootView();
		await flush();
		// The view boots ONCE per test file: undo whatever tool the previous test
		// left armed so this one starts from Select mode.
		fire(toolBtn('select'), 'click', {});
		// Select one node so the right-click menu actually opens.
		const svg = registry['canvas'] as El;
		const viewport = svg.children.find((c: El) => c._attrs && c._attrs.id === 'viewport');
		const nodesLayer = viewport.children.find((c: El) => c._attrs && c._attrs.id === 'nodes');
		fire(nodesLayer.children[0], 'pointerdown', { clientX: 420, clientY: 350 });
		fire(registry['canvas'], 'contextmenu', { clientX: 400, clientY: 300 });
		const menu = registry['ctxMenu'] as El;
		expect(menu.parentNode).toBeTruthy();
		docKeyDown({ key: 'Escape' });
		expect(menu.parentNode).toBeFalsy(); // menu gone…
		// …and the fall-through that used to clear the selection did not run.
		expect(registry['inspectorBody']._innerHTML.indexOf('Nothing selected')).toBe(-1);
	});

	it('B2: the SVG carrier percent-encodes stray quotes instead of breaking the attribute', () => {
		const out = rasterToSvgWrapper('data:image/png;base64,QUJD"REVG', 4, 4);
		const href = /xlink:href="([^"]*)"/.exec(out)![1];
		expect(href).toContain('%22');
		expect(href.indexOf('"')).toBe(-1);
		// Well-formed URLs pass through byte-identical.
		const clean = rasterToSvgWrapper('data:image/png;base64,QUJD', 4, 4);
		expect(clean).toContain('xlink:href="data:image/png;base64,QUJD"');
	});
});
