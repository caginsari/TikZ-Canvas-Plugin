import { describe, it, expect } from 'vitest';
import { bootView, registry, fire } from './canvasHarness';

// ---------------------------------------------------------------------------
// Phase 8d: SVG/PNG export. The view sends the ACTIVE figure's label + model
// to the plugin over webviewApi; the plugin compiles and writes the file
// (tested here at the webview↔plugin contract, not the OS write).
// ---------------------------------------------------------------------------

type El = any;

function flush(): Promise<void> {
	return new Promise((r) => setTimeout(r, 0));
}

const INIT = {
	figures: [
		{ label: 'Fig 1', hadModel: true, model: { nodes: [{ id: 'n0', type: 'rect', x: 0, y: 0, label: 'A' }], edges: [] } },
	],
	initialTab: 0,
};

describe('export (phase 8d)', () => {
	it('sends an exportImage message with the active figure and shows the result', async () => {
		const msgs: any[] = [];
		(globalThis as any).window.__TIKZ_INIT__ = INIT;
		(globalThis as any).window.webviewApi = {
			postMessage: async (msg: any) => { if (msg.type === 'tikzCanvas:exportImage') msgs.push(msg); return { ok: true, filePath: '/tmp/exported/tikz-fig-1.svg' }; },
		};
		await bootView();
		await flush(); // the view boots over the getInit postMessage channel

		fire(registry['exportSvgBtn'] as El, 'click', {});
		await flush();

		expect(msgs.length).toBe(1);
		expect(msgs[0].type).toBe('tikzCanvas:exportImage');
		expect(msgs[0].format).toBe('svg');
		expect(msgs[0].label).toBe('Fig 1');
		expect(msgs[0].model.nodes[0].type).toBe('rect');
		expect(registry['stHint']!.textContent).toContain('/tmp/exported/tikz-fig-1.svg');
	});

	it('exports png and surfaces a compile failure', async () => {
		const msgs: any[] = [];
		(globalThis as any).window.webviewApi = {
			postMessage: async (msg: any) => { if (msg.type === 'tikzCanvas:exportImage') msgs.push(msg); return { ok: false, error: 'compile failed' }; },
		};

		fire(registry['exportPngBtn'] as El, 'click', {});
		await flush();

		expect(msgs.length).toBe(1);
		expect(msgs[0].format).toBe('png');
		expect(registry['stHint']!.textContent).toContain('compile failed');
	});

	it('exports pdf through the same message contract', async () => {
		const msgs: any[] = [];
		(globalThis as any).window.__TIKZ_INIT__ = INIT;
		(globalThis as any).window.webviewApi = {
			postMessage: async (msg: any) => { if (msg.type === 'tikzCanvas:exportImage') msgs.push(msg); return { ok: true, filePath: '/tmp/exported/tikz-fig-1.pdf' }; },
		};
		await bootView();
		await flush();

		fire(registry['exportPdfBtn'] as El, 'click', {});
		await flush();

		expect(msgs.length).toBe(1);
		expect(msgs[0].format).toBe('pdf');
		expect(registry['stHint']!.textContent).toContain('/tmp/exported/tikz-fig-1.pdf');
	});

	it('degrades gracefully when webviewApi is missing (standalone harness)', async () => {
		delete (globalThis as any).window.webviewApi;

		fire(registry['exportSvgBtn'] as El, 'click', {});
		await flush();

		expect(registry['stHint']!.textContent).toContain('only available inside Joplin');
	});
});
