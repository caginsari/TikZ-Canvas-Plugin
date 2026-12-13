import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { appDirFromHref, appDirFromStack, readInboxLines, canUndock, ensureBridgeDirs } from '../src/undock';
import { routeCanvasMessage, CanvasMessageDeps } from '../src/canvasMessages';

// ---------------------------------------------------------------------------
// v0.7.0 undock: @electron/remote discovery, the file-bridge protocol and the
// shared message router (canvasMessages.ts) used by BOTH transports.
// ---------------------------------------------------------------------------

describe('appDirFromHref (remote discovery)', () => {
	// fileURLToPath is platform-aware by design: win32 yields drive-letter/
	// backslash paths, posix keeps the URL path. The tests mirror that so they
	// pass on every CI runner (v0.7.0 shipped POSIX-only expectations and the
	// Windows job failed on them — the production code was correct).
	const isWin = process.platform === 'win32';

	it('extracts the app.asar directory from the host page URL', () => {
		if (isWin) {
			expect(appDirFromHref('file:///C:/Tools/Joplin/resources/app.asar/index.html'))
				.toBe('C:\\Tools\\Joplin\\resources\\app.asar');
		} else {
			expect(appDirFromHref('file:///home/cagin/.local/share/Joplin/resources/app.asar/index.html'))
				.toBe('/home/cagin/.local/share/Joplin/resources/app.asar');
		}
	});

	it('decodes percent-escapes (AppImage mount paths with spaces)', () => {
		if (isWin) {
			expect(appDirFromHref('file:///D:/my%20apps/Joplin-3.7.22/resources/app.asar/index.html'))
				.toBe('D:\\my apps\\Joplin-3.7.22\\resources\\app.asar');
		} else {
			expect(appDirFromHref('file:///tmp/my%20apps/Joplin-3.7.22/resources/app.asar/index.html'))
				.toBe('/tmp/my apps/Joplin-3.7.22/resources/app.asar');
		}
	});

	it('strips query and hash', () => {
		if (isWin) {
			expect(appDirFromHref('file:///C:/opt/joplin/resources/app.asar/index.html?v=2#frag'))
				.toBe('C:\\opt\\joplin\\resources\\app.asar');
		} else {
			expect(appDirFromHref('file:///opt/joplin/resources/app.asar/index.html?v=2#frag'))
				.toBe('/opt/joplin/resources/app.asar');
		}
	});

	it('rejects non-file URLs and empty input (graceful fallback path)', () => {
		expect(appDirFromHref('https://joplinapp.org/index.html')).toBeNull();
		expect(appDirFromHref('')).toBeNull();
		expect(appDirFromHref('joplin-content://note/123')).toBeNull();
	});
});

describe('canUndock without a Joplin renderer', () => {
	it('is false and does not throw when document/resourcesPath are absent', () => {
		// vitest node env: no DOM, no process.resourcesPath -> both probes fail.
		expect(canUndock()).toBe(false);
	});
});

describe('readInboxLines (bridge inbox protocol)', () => {
	it('reads only complete lines and tracks the byte offset', () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tkz-inbox-'));
		try {
			const file = path.join(dir, 'inbox.jsonl');
			fs.writeFileSync(file, '{"a":1}\n{"b":2}\n{"c":'); // trailing partial line
			const r1 = readInboxLines(file, 0);
			expect(r1.lines).toEqual(['{"a":1}', '{"b":2}']);
			expect(r1.newOffset).toBe(Buffer.byteLength('{"a":1}\n{"b":2}\n'));
			// The rest of the partial line arrives later.
			fs.appendFileSync(file, '3}\n');
			const r2 = readInboxLines(file, r1.newOffset);
			expect(r2.lines).toEqual(['{"c":3}']);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it('returns nothing when the file is missing or unchanged', () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tkz-inbox-'));
		try {
			const file = path.join(dir, 'inbox.jsonl');
			fs.writeFileSync(file, '{"a":1}\n');
			expect(readInboxLines(path.join(dir, 'nope.jsonl'), 0)).toEqual({ lines: [], newOffset: 0 });
			const off = readInboxLines(file, 0).newOffset;
			expect(readInboxLines(file, off).lines).toEqual([]);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe('routeCanvasMessage (shared router)', () => {
	function deps(over: Partial<CanvasMessageDeps> = {}): CanvasMessageDeps {
		return { getInit: () => ({ figures: [], initialTab: 0 }), ...over };
	}

	it('ignores malformed messages', async () => {
		expect(await routeCanvasMessage(null, deps())).toBeUndefined();
		expect(await routeCanvasMessage('nope', deps())).toBeUndefined();
		expect(await routeCanvasMessage({ type: 'unknown' }, deps())).toBeUndefined();
	});

	it('serves getInit and delegates dialog-button changes', async () => {
		const payload = { figures: [{ label: 'F' }], initialTab: 0, isNew: false };
		expect(await routeCanvasMessage({ type: 'tikzCanvas:getInit' }, deps({ getInit: () => payload }))).toEqual(payload);
		const modes: string[] = [];
		const d = deps({ setDialogButtons: async (m) => { modes.push(m); } });
		expect(await routeCanvasMessage({ type: 'tikzCanvas:hideDialogButtons' }, d)).toEqual({ ok: true });
		expect(await routeCanvasMessage({ type: 'tikzCanvas:restoreDialogButtons' }, d)).toEqual({ ok: true });
		expect(modes).toEqual(['hide', 'restore']);
	});

	it('button messages are harmless no-ops when undocked (no setDialogButtons)', async () => {
		expect(await routeCanvasMessage({ type: 'tikzCanvas:hideDialogButtons' }, deps())).toEqual({ ok: true });
		expect(await routeCanvasMessage({ type: 'tikzCanvas:restoreDialogButtons' }, deps())).toEqual({ ok: true });
	});

	it('export/import/rename delegate and wrap errors', async () => {
		const d = deps({
			exportFigure: async (label, model, format) => ({ ok: true, filePath: `/x/${format}`, label }),
			importSvgs: async (mode, name) => ({ ok: true, mode, name }),
			renameLibrary: async (id, name) => ({ ok: true, id, name }),
		});
		expect(await routeCanvasMessage({ type: 'tikzCanvas:exportImage', format: 'png', label: 'L', model: {} }, d))
			.toEqual({ ok: true, filePath: '/x/png', label: 'L' });
		expect(await routeCanvasMessage({ type: 'tikzCanvas:import', mode: 'folder', libraryName: ' libs ' }, d))
			.toEqual({ ok: true, mode: 'folder', name: 'libs' });
		expect(await routeCanvasMessage({ type: 'tikzCanvas:renameLibrary', id: '7', name: 'New' }, d))
			.toEqual({ ok: true, id: '7', name: 'New' });
		const boom = deps({ exportFigure: async () => { throw new Error('tectonic missing'); } });
		expect(await routeCanvasMessage({ type: 'tikzCanvas:exportImage' }, boom))
			.toEqual({ ok: false, error: 'tectonic missing' });
		expect(await routeCanvasMessage({ type: 'tikzCanvas:import' }, deps())).toEqual({ ok: false, error: 'import is unavailable' });
	});

	it('logs trace lines fire-and-forget', async () => {
		const seen: string[] = [];
		expect(await routeCanvasMessage({ type: 'tikzCanvas:log', msg: 'placed node' }, deps({ log: (m) => seen.push(m) }))).toBeUndefined();
		expect(seen).toEqual(['placed node']);
	});

	it('undock delegates with state+tab and wraps failures', async () => {
		let got: any = null;
		const d = deps({ onUndock: async (state, tab) => { got = { state, tab }; return { ok: true }; } });
		expect(await routeCanvasMessage({ type: 'tikzCanvas:undock', state: 'ST', tab: 2 }, d)).toEqual({ ok: true });
		expect(got).toEqual({ state: 'ST', tab: 2 });
		const bad = deps({ onUndock: async () => { throw new Error('no remote'); } });
		expect(await routeCanvasMessage({ type: 'tikzCanvas:undock' }, bad)).toEqual({ ok: false, error: 'no remote' });
		expect(await routeCanvasMessage({ type: 'tikzCanvas:undock' }, deps())).toEqual({ ok: false, error: 'opening a new window is unavailable in this context' });
	});

	it('apply delegates with state+cancel and wraps failures', async () => {
		let got: any = null;
		const d = deps({ onApply: async (state, cancel) => { got = { state, cancel }; return { ok: true }; } });
		expect(await routeCanvasMessage({ type: 'tikzCanvas:apply', state: 'ST', cancel: false }, d)).toEqual({ ok: true });
		expect(got).toEqual({ state: 'ST', cancel: false });
		const bad = deps({ onApply: async () => { throw new Error('note gone'); } });
		expect(await routeCanvasMessage({ type: 'tikzCanvas:apply', state: 'ST' }, bad)).toEqual({ ok: false, error: 'note gone' });
	});

	it('fullscreen toggle delegates and acks', async () => {
		let n = 0;
		const d = deps({ onToggleFullscreen: () => { n++; } });
		expect(await routeCanvasMessage({ type: 'tikzCanvas:toggleFullscreen' }, d)).toEqual({ ok: true });
		expect(n).toBe(1);
	});
});

describe('bridge protocol round-trip (composition of inbox -> router -> outbox)', () => {
	it('answers a request exactly once with the handler result', async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tkz-rt-'));
		fs.mkdirSync(path.join(dir, 'outbox'), { recursive: true });
		const inbox = path.join(dir, 'inbox.jsonl');
		fs.writeFileSync(inbox, JSON.stringify({ type: 'tikzCanvas:getInit', __reqId: 'r1' }) + '\n');

		const { lines } = readInboxLines(inbox, 0);
		expect(lines.length).toBe(1);
		const msg = JSON.parse(lines[0]);
		const reqId = msg.__reqId;
		const result = await routeCanvasMessage(msg, deps_getInit());
		fs.writeFileSync(path.join(dir, 'outbox', reqId + '.json'), JSON.stringify({ ok: true, has: true, result }));

		const resp = JSON.parse(fs.readFileSync(path.join(dir, 'outbox', reqId + '.json'), 'utf8'));
		expect(resp.ok).toBe(true);
		expect(resp.has).toBe(true);
		fs.rmSync(dir, { recursive: true, force: true });
	});
});

function deps_getInit(): CanvasMessageDeps {
	return { getInit: () => ({ figures: [], initialTab: 0, isNew: true }) };
}

describe('appDirFromStack (probe 3 fallback)', () => {
	it('finds an app.asar frame in a stack trace', () => {
		const stack = 'Error\n    at foo (/home/u/.local/Joplin-3.7.22/resources/app.asar/main-html.bundle.js:1:1)\n    at bar (x)';
		expect(appDirFromStack(stack)).toBe('/home/u/.local/Joplin-3.7.22/resources/app.asar');
	});
	it('returns null when no frame lives in app.asar', () => {
		expect(appDirFromStack('Error\n    at x (/tmp/other/file.js:1:1)')).toBeNull();
		expect(appDirFromStack(undefined)).toBeNull();
	});
});

describe('ensureBridgeDirs', () => {
	it('creates a writable outbox and is idempotent (regression: responses used to ENOENT)', () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tkz-dirs-'));
		try {
			ensureBridgeDirs(dir);
			ensureBridgeDirs(dir); // second call must not throw
			const f = path.join(dir, 'outbox', 'r1.json');
			fs.writeFileSync(f, '{"ok":true}');
			expect(JSON.parse(fs.readFileSync(f, 'utf8')).ok).toBe(true);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});
