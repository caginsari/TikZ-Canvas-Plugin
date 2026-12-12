import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vm from 'vm';

// ---------------------------------------------------------------------------
// v0.7.0 undock shim: runs inside the undocked OS window before canvasView.js.
// Tested here by executing the real src/undockShim.js in a VM context with a
// fake window/document and the REAL fs against a temp dir — the same file
// protocol the plugin side speaks (inbox.jsonl / outbox/<reqId>.json).
// ---------------------------------------------------------------------------

interface FakeEl { id: string; textContent: string; style: any; parentNode: any; }

function makeDoc() {
	const handlers: Array<{ type: string; fn: any; capture: boolean }> = [];
	const bodyChildren: FakeEl[] = [];
	const doc: any = {
		body: { appendChild: (el: FakeEl) => { bodyChildren.push(el); el.parentNode = doc.body; }, removeChild: () => {} },
		addEventListener: (type: string, fn: any, capture: boolean) => { handlers.push({ type, fn, capture }); },
		getElementById: (id: string) => (id === 'tkzShimBanner' ? null : null),
		createElement: (tag: string): FakeEl => ({ id: '', textContent: '', style: {}, parentNode: null }),
		_dispatch: (type: string, ev: any) => {
			for (const h of handlers) if (h.type === type) h.fn(ev);
		},
	};
	return doc;
}

function bootShim(dir: string) {
	const src = fs.readFileSync(path.resolve(__dirname, '..', 'src', 'undockShim.js'), 'utf8');
	const window: any = { __TKZ_UNDOCK__: { dir } };
	const document = makeDoc();
	const ctx: any = vm.createContext({
		window,
		document,
		require: (name: string) => {
			if (name === 'fs') return fs;
			if (name === 'path') return path;
			throw new Error('unexpected require: ' + name);
		},
		setInterval: globalThis.setInterval,
		clearInterval: globalThis.clearInterval,
		setTimeout: globalThis.setTimeout,
		Date, JSON, Promise, Object, String, console,
	});
	vm.runInContext(src, ctx);
	return { window, document };
}

function inboxLines(dir: string): any[] {
	const f = path.join(dir, 'inbox.jsonl');
	if (!fs.existsSync(f)) return [];
	return fs.readFileSync(f, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
}

describe('undockShim', () => {
	it('installs a webviewApi polyfill and writes trace logs fire-and-forget', async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tkz-shim-'));
		const { window } = bootShim(dir);
		expect(window.webviewApi, 'webviewApi polyfill missing').toBeTruthy();
		expect(typeof window.webviewApi.postMessage).toBe('function');

		const r = await window.webviewApi.postMessage({ type: 'tikzCanvas:log', msg: 'hello' });
		expect(r).toBeUndefined(); // logs never wait for a response
		const lines = inboxLines(dir);
		expect(lines.length).toBe(1);
		expect(lines[0].type).toBe('tikzCanvas:log');
		expect(typeof lines[0].__reqId).toBe('string');

		// Heartbeat is stamped immediately at boot.
		expect(fs.existsSync(path.join(dir, 'heartbeat'))).toBe(true);
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it('resolves request messages from the outbox response file', async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tkz-shim-'));
		fs.mkdirSync(path.join(dir, 'outbox'), { recursive: true });
		const { window } = bootShim(dir);

		const pending = window.webviewApi.postMessage({ type: 'tikzCanvas:getInit' });
		// The plugin side would write the response once it has processed the inbox line.
		await new Promise((res) => setTimeout(res, 120));
		const lines = inboxLines(dir);
		expect(lines.length).toBe(1);
		const reqId = lines[0].__reqId;
		fs.writeFileSync(path.join(dir, 'outbox', reqId + '.json'),
			JSON.stringify({ ok: true, has: true, result: { figures: [{ label: 'F' }] } }));

		const payload: any = await pending;
		expect(payload).toEqual({ figures: [{ label: 'F' }] });
		// Response files are one-shot.
		expect(fs.existsSync(path.join(dir, 'outbox', reqId + '.json'))).toBe(false);
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it('intercepts form submits and turns them into apply messages', async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tkz-shim-'));
		const { document } = bootShim(dir);
		let prevented = false;
		const form: any = {
			tagName: 'FORM',
			elements: { canvasState: { value: 'STATE-B64' }, canvasCancel: { value: '' } },
		};
		document._dispatch('submit', {
			target: form,
			preventDefault: () => { prevented = true; },
			stopPropagation: () => {},
		});
		expect(prevented).toBe(true); // the page must not navigate/reload
		await new Promise((res) => setTimeout(res, 50));
		const lines = inboxLines(dir);
		const apply = lines.find((l) => l.type === 'tikzCanvas:apply');
		expect(apply, 'no apply message posted').toBeTruthy();
		expect(apply.state).toBe('STATE-B64');
		expect(apply.cancel).toBe(false);
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it('cancel flag travels with the submit interception', async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tkz-shim-'));
		const { document } = bootShim(dir);
		document._dispatch('submit', {
			target: { tagName: 'FORM', elements: { canvasState: { value: 'S' }, canvasCancel: { value: '1' } } },
			preventDefault: () => {}, stopPropagation: () => {},
		});
		await new Promise((res) => setTimeout(res, 50));
		const apply = inboxLines(dir).find((l) => l.type === 'tikzCanvas:apply');
		expect(apply.cancel).toBe(true);
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it('F11 posts a fullscreen toggle', async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tkz-shim-'));
		const { document } = bootShim(dir);
		document._dispatch('keydown', { key: 'F11', preventDefault: () => {}, stopPropagation: () => {} });
		await new Promise((res) => setTimeout(res, 50));
		expect(inboxLines(dir).some((l) => l.type === 'tikzCanvas:toggleFullscreen')).toBe(true);
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it('degrades silently without a config dir (no webviewApi installed)', () => {
		const src = fs.readFileSync(path.resolve(__dirname, '..', 'src', 'undockShim.js'), 'utf8');
		const window: any = {}; // no __TKZ_UNDOCK__
		const ctx: any = vm.createContext({
			window, document: makeDoc(),
			require: (n: string) => (n === 'fs' ? fs : n === 'path' ? path : (() => { throw new Error(n); })()),
			setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval, setTimeout: globalThis.setTimeout,
			Date, JSON, Promise, Object, String, console,
		});
		vm.runInContext(src, ctx);
		expect(window.webviewApi).toBeUndefined(); // canvasView's own guards take over
	});
});
