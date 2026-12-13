import { describe, it, expect } from 'vitest';
import { bootView, exportedModel, fire, registry } from './canvasHarness';
import { rasterToSvgWrapper } from '../src/tikzGen';

// v0.8.0 Insert ▸ Add image: rasters get an SVG carrier so the existing library
// pipeline (preview → ink measure → rasterise → \includegraphics) applies
// unchanged; SVG sources go in verbatim. The item is persisted plugin-side and
// placed like a library drop — connectable like any node.
type El = any;

const INIT = { figures: [{ label: 'Fig 1', hadModel: false, model: { nodes: [], edges: [] } }], initialTab: 0 };

function flush(): Promise<void> { return new Promise((r) => setTimeout(r, 0)); }

describe('insert image (v0.8.0)', () => {
	it('rasterToSvgWrapper embeds the data URL at the given pixel size', () => {
		const svg = rasterToSvgWrapper('data:image/png;base64,AAAA', 64, 32);
		expect(svg).toContain('viewBox="0 0 64 32"');
		expect(svg).toContain('xlink:href="data:image/png;base64,AAAA"');
		expect(svg.startsWith('<svg')).toBe(true);
	});

	it('Insert ▸ Add image stores the asset and places a connectable image node', async () => {
		(globalThis as any).window.__TIKZ_INIT__ = INIT;
		const msgs: any[] = [];
		(globalThis as any).window.webviewApi = {
			postMessage: async (msg: any) => {
				if (msg.type === 'tikzCanvas:addImageItem') { msgs.push(msg); return { ok: true, id: 'item-ins-1', hash: 'h1' }; }
				return { ok: true };
			},
		};
		await bootView();
		await flush();

		const inp = registry['insertImageInput'] as El;
		expect(inp).toBeTruthy();
		inp.files = [{ name: 'logo.svg', type: 'image/svg+xml', text: async () => '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>' }];
		fire(inp, 'change', {});
		await flush();

		expect(msgs.length).toBe(1);
		expect(msgs[0].name).toBe('logo.svg');
		expect(msgs[0].src).toContain('<svg');
		const nodes = exportedModel().nodes;
		expect(nodes).toHaveLength(1);
		expect(nodes[0].type).toBe('image');
		expect(nodes[0].imageId).toBe('item-ins-1');
		expect(registry['stHint']!.textContent).toContain('Inserted');
	});
});
