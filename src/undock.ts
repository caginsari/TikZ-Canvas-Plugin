// undock.ts — the undocked canvas window: a real OS window (Electron
// BrowserWindow) so the canvas can be resized freely, moved to another
// monitor, and go genuinely fullscreen with native F11.
//
// Why this is possible on Joplin 3.7.x (verified against the installed
// app.asar, 2026-12-12):
//   * The main window runs with nodeIntegration:true / contextIsolation:false
//     (ElectronAppWrapper.js webPreferences) and loads over file:// — so
//     plugin code (same renderer) can see document.location.href and point
//     require() at the app bundle.
//   * Joplin calls require('@electron/remote/main').enable(win.webContents),
//     so @electron/remote is live for this renderer. We require Joplin's OWN
//     copy of it (app.asar/node_modules/@electron/remote) via an absolute
//     path — the IPC protocol then always matches the main process, with no
//     dependency added to the plugin and nothing for webpack to bundle.
//   * If either probe fails (future Joplin sandboxing, mobile), canUndock()
//     reports false and the menu falls back with an honest message.
//
// Bridge (view <-> plugin): a small file protocol under
// <dataDir>/undock/<winId>/ — inbox.jsonl (view->plugin JSONL), outbox/
// (one response file per request), heartbeat (liveness). File-based because
// plugin code cannot register ipcMain handlers (renderer-side only) and every
// canvas message is user-action-paced. See undockShim.js for the view side.

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath } from 'url';
import * as nodeModule from 'module';
import joplin from 'api';
import { routeCanvasMessage, CanvasMessageDeps } from './canvasMessages';

// ---------------------------------------------------------------------------
// @electron/remote discovery (memoized, fully guarded)
// ---------------------------------------------------------------------------

let remoteTried = false;
let remoteMod: any = null;

/** Pure helper (exported for tests): file:// href -> app directory path. */
export function appDirFromHref(href: string): string | null {
	if (!href || !/^file:\/\/\//i.test(href)) return null;
	let p = href.split('#')[0].split('?')[0];
	p = p.replace(/\/index\.html$/i, '');
	if (!p) return null;
	try {
		return fileURLToPath(decodeURI(p));
	} catch {
		return null;
	}
}

/**
 * Last discovery failure reason (human-readable), for diagnostics: the status
 * hint and debug.log both surface it so a failed undock is self-explaining.
 */
let lastDiscoveryReason = '';

/**
 * Probe 3 fallback: scan an Error stack for any frame inside app.asar. Works
 * regardless of whether plugin code can see `document` (Joplin's loader realm
 * may differ), because the frontend bundle that calls into plugins appears in
 * the call chain.
 */
export function appDirFromStack(stack: string | undefined): string | null {
	if (!stack) return null;
	const m = /([A-Za-z]:\\[\s\S]*?app\.asar|\/[^\n]*?app\.asar)(?:[\\/]|\b|$)/.exec(stack);
	if (!m) return null;
	let p = m[1].replace(/[\\/]$/, '');
	return p || null;
}

function tryLoadRemoteFrom(appDir: string | null, reasons: string[]): any {
	if (!appDir) return null;
	const remotePath = path.join(appDir, 'node_modules', '@electron', 'remote');
	try {
		if (!fs.existsSync(remotePath)) {
			reasons.push(`no @electron/remote at ${remotePath}`);
			return null;
		}
		const req = nodeModule.createRequire(path.join(appDir, 'tikz-undock-probe.js'));
		const mod = req(remotePath);
		if (!mod || typeof mod.BrowserWindow !== 'function') {
			reasons.push('remote module loaded but has no BrowserWindow');
			return null;
		}
		return mod;
	} catch (err) {
		reasons.push(`load from ${appDir} failed: ${(err as Error).message}`);
		return null;
	}
}

/** Locates Joplin's @electron/remote copy. Returns null when unavailable. */
export function discoverRemote(): any | null {
	if (remoteTried) return remoteMod;
	remoteTried = true;
	const reasons: string[] = [];
	try {
		// Probe 1: the host page URL (file:///.../resources/app.asar/index.html).
		const doc: any = (globalThis as any).document;
		if (doc && doc.location && typeof doc.location.href === 'string') {
			const href = doc.location.href;
			const appDir = appDirFromHref(href);
			if (!appDir) reasons.push(`probe1: page URL is not file://…/app.asar (${href.slice(0, 60)})`);
			remoteMod = tryLoadRemoteFrom(appDir, reasons);
			if (remoteMod) return remoteMod;
		} else {
			reasons.push('probe1: no document/location in plugin context');
		}
		// Probe 2: process.resourcesPath, when this Electron build exposes it
		// to the renderer (some do with nodeIntegration on).
		const rp = (process as any).resourcesPath;
		if (typeof rp === 'string' && rp) {
			remoteMod = tryLoadRemoteFrom(path.join(rp, 'app.asar'), reasons);
			if (remoteMod) return remoteMod;
		} else {
			reasons.push('probe2: process.resourcesPath unavailable');
		}
		// Probe 3: any app.asar frame in the call stack.
		const stackDir = appDirFromStack(new Error('tikz-undock-probe').stack);
		if (stackDir) {
			remoteMod = tryLoadRemoteFrom(stackDir, reasons);
			if (remoteMod) return remoteMod;
		} else {
			reasons.push('probe3: no app.asar frame in stack');
		}
		lastDiscoveryReason = reasons.join('; ');
		return null;
	} catch (err) {
		lastDiscoveryReason = `discovery threw: ${(err as Error).message}`;
		remoteMod = null;
		return null;
	}
}

/** Human-readable reason the last discovery attempt failed ('' on success). */
export function discoveryReason(): string {
	return lastDiscoveryReason;
}

/** True when a real OS window can be created (desktop Joplin with remote on). */
export function canUndock(): boolean {
	return discoverRemote() !== null;
}

// ---------------------------------------------------------------------------
// Plugin-side configuration (injected by index.ts — avoids import cycles)
// ---------------------------------------------------------------------------

interface UndockConfig {
	/** Decodes a canvas state and inserts/updates it in the active note. */
	applyToNote: (stateB64: string) => Promise<void>;
	log: (msg: string) => void;
}
let cfg: UndockConfig | null = null;

export function initUndock(config: UndockConfig): void {
	cfg = config;
	// Startup sweep: no undocked window can be alive when the plugin loads, so
	// anything left under the base dir is debris from previous sessions (each
	// window dir carries a copy of the KaTeX fonts). Remove it fire-and-forget.
	void undockBaseDir().then((base) => {
		try { fs.rmSync(base, { recursive: true, force: true }); } catch { /* best effort */ }
	}).catch(() => { /* sweep is best effort */ });
}

// ---------------------------------------------------------------------------
// Live undocked windows + file bridge
// ---------------------------------------------------------------------------

interface LiveWindow {
	winId: string;
	dir: string;
	win: any; // remote.BrowserWindow proxy
	pollTimer: ReturnType<typeof setInterval> | null;
	watcher: fs.FSWatcher | null;
	inboxOffset: number;
	closed: boolean;
	/** When the window was created — a missing heartbeat is only fatal after a grace period. */
	bornAt: number;
}

const live = new Map<string, LiveWindow>();
let sweepTimer: ReturnType<typeof setInterval> | null = null;

/** Pure helper (exported for tests): read complete JSONL lines from a byte offset. */
export function readInboxLines(file: string, fromOffset: number): { lines: string[]; newOffset: number } {
	let buf: Buffer;
	try {
		const st = fs.statSync(file);
		if (st.size <= fromOffset) return { lines: [], newOffset: fromOffset };
		buf = Buffer.alloc(st.size - fromOffset);
		const fd = fs.openSync(file, 'r');
		try { fs.readSync(fd, buf, 0, buf.length, fromOffset); } finally { fs.closeSync(fd); }
	} catch {
		return { lines: [], newOffset: fromOffset };
	}
	const text = buf.toString('utf8');
	const lastNl = text.lastIndexOf('\n');
	if (lastNl < 0) return { lines: [], newOffset: fromOffset }; // partial line — wait for the rest
	const complete = text.slice(0, lastNl + 1);
	const lines = complete.split('\n').filter((l) => l.trim().length > 0);
	return { lines, newOffset: fromOffset + Buffer.byteLength(complete, 'utf8') };
}

function cleanup(entry: LiveWindow): void {
	if (entry.closed) return;
	entry.closed = true;
	if (entry.pollTimer) clearInterval(entry.pollTimer);
	if (entry.watcher) { try { entry.watcher.close(); } catch { /* already gone */ } }
	live.delete(entry.winId);
	try { entry.win.destroy(); } catch { /* window already destroyed by the user */ }
	try { fs.rmSync(entry.dir, { recursive: true, force: true }); } catch { /* best effort */ }
}

/** Creates the bridge subdirectories a live window needs. Idempotent. */
export function ensureBridgeDirs(dir: string): void {
	fs.mkdirSync(path.join(dir, 'outbox'), { recursive: true });
}

function respond(dir: string, reqId: string, value: any): void {
	// `has:false` mirrors Joplin's postMessage resolving with undefined.
	const body = value === undefined ? { ok: true, has: false } : { ok: true, has: true, result: value };
	try { fs.writeFileSync(path.join(dir, 'outbox', reqId + '.json'), JSON.stringify(body)); } catch { /* shim times out */ }
}

function processInbox(entry: LiveWindow, deps: CanvasMessageDeps): void {
	const inbox = path.join(entry.dir, 'inbox.jsonl');
	const { lines, newOffset } = readInboxLines(inbox, entry.inboxOffset);
	if (!lines.length) return;
	entry.inboxOffset = newOffset;
	// Sequential: preserves message order (init before edits, etc.).
	(async () => {
		for (const line of lines) {
			let msg: any;
			try { msg = JSON.parse(line); } catch { continue; }
			const reqId = typeof msg.__reqId === 'string' ? msg.__reqId : null;
			delete msg.__reqId;
			let result: any;
			try {
				result = await routeCanvasMessage(msg, deps);
			} catch (err) {
				result = { ok: false, error: (err as Error).message };
			}
			if (reqId) respond(entry.dir, reqId, result);
		}
	})();
}

function ensureWatcher(entry: LiveWindow, deps: CanvasMessageDeps): void {
	const inbox = path.join(entry.dir, 'inbox.jsonl');
	try {
		entry.watcher = fs.watch(inbox, { persistent: false }, () => processInbox(entry, deps));
		entry.watcher.on('error', () => { /* fall back to polling */ });
	} catch {
		// File may not exist yet — the poll loop covers it.
	}
}

function startSweep(): void {
	if (sweepTimer) return;
	sweepTimer = setInterval(() => {
		const now = Date.now();
		for (const entry of Array.from(live.values())) {
			if (entry.closed) continue;
			try {
				const st = fs.statSync(path.join(entry.dir, 'heartbeat'));
				if (now - st.mtimeMs > 15000) cleanup(entry); // user closed the window (X)
			} catch {
				// No heartbeat file yet: fatal only after a grace period — on slow
				// machines the page (and thus the shim's first beat) can take many
				// seconds to load, and killing it here would close fresh windows.
				if (now - entry.bornAt > 30000) cleanup(entry);
			}
		}
	}, 5000);
	if (typeof (sweepTimer as any).unref === 'function') (sweepTimer as any).unref();
}

async function undockBaseDir(): Promise<string> {
	try {
		return path.join(await joplin.plugins.dataDir(), 'undock');
	} catch {
		return path.join(os.tmpdir(), 'joplin-tikz-undock');
	}
}

function copyFonts(installDir: string, dir: string): void {
	try {
		const src = path.join(installDir, 'fonts');
		if (!fs.existsSync(src)) return;
		const dst = path.join(dir, 'fonts');
		fs.mkdirSync(dst, { recursive: true });
		for (const f of fs.readdirSync(src)) {
			const s = path.join(src, f);
			if (fs.statSync(s).isFile()) fs.copyFileSync(s, path.join(dst, f));
		}
	} catch { /* KaTeX falls back to system fonts — cosmetic only */ }
}

export interface UndockOpenOpts {
	/** Full HTML document with the literal token __TKZ_UNDOCK_DIR__ where the bridge dir goes. */
	html: string;
	getInit: () => any | Promise<any>;
	setRenderStyle?: CanvasMessageDeps['setRenderStyle'];
	exportFigure?: CanvasMessageDeps['exportFigure'];
	importSvgs?: CanvasMessageDeps['importSvgs'];
	renameLibrary?: CanvasMessageDeps['renameLibrary'];
	addImageItem?: CanvasMessageDeps['addImageItem'];
	removeLibrary?: CanvasMessageDeps['removeLibrary'];
	/** §4.2: library preview streaming for the undocked window's view. */
	getPreview?: CanvasMessageDeps['getPreview'];
	/** v0.8.9: lazy library item bytes (init payloads are metadata-only). */
	getLibraryImages?: CanvasMessageDeps['getLibraryImages'];
	/** v0.8.9: batched built-in previews over the bridge. */
	getPreviewsBatch?: CanvasMessageDeps['getPreviewsBatch'];
	log?: (msg: string) => void;
}

/**
 * Probe 4 (diagnostic): can this WebContents open popup BrowserWindows at all?
 *
 * Joplin's dialog windows do NOT have @electron/remote enabled: the gate lives
 * in the MAIN process (app.asar node_modules/@electron/remote/dist/src/main/
 * server.js rejects every call from a non-enabled sender), so no renderer-side
 * bypass exists and probes 1-3 can never succeed on a dialog window. The only
 * remaining route to a real OS window is window.open() plus a postMessage
 * bridge. This probe answers, on the user's machine, whether that route exists:
 * open about:blank, inject a one-line script that posts a message back, wait up
 * to 2s for the handshake. The result goes into the undock failure hint and
 * debug.log; nothing else changes.
 */
export async function probePopupWindow(): Promise<string> {
	try {
		const win = (globalThis as any).window;
		if (!win || typeof win.open !== 'function') return 'probe4: no window.open in this realm';
		const popup = win.open('about:blank', 'tikz-popup-probe', 'width=700,height=500');
		if (!popup || popup.closed) return 'probe4: window.open blocked (no handle)';
		try {
			popup.document.write(
				'<script>window.opener&&window.opener.postMessage({__tikzProbe:"alive"},"*");<\/script>'
			);
			popup.document.close();
		} catch {
			return 'probe4: popup opened but document not writable (cross-origin)';
		}
		const alive = await new Promise<boolean>((resolve) => {
			const timer = setTimeout(() => resolve(false), 2000);
			const onMsg = (ev: MessageEvent) => {
				if (ev.data && (ev.data as any).__tikzProbe === 'alive') { clearTimeout(timer); resolve(true); }
			};
			win.addEventListener('message', onMsg);
			setTimeout(() => win.removeEventListener('message', onMsg), 2100);
		});
		try { popup.close(); } catch { /* best effort */ }
		return alive
			? 'probe4: popup window OK (window.open + postMessage route viable)'
			: 'probe4: popup opened but handshake failed (scripts or messaging blocked)';
	} catch (err) {
		return `probe4 threw: ${(err as Error).message}`;
	}
}

/**
 * Opens the canvas in a real OS window. Resolves {ok:true} once the window is
 * created and its bridge is running; {ok:false,error} when undocking is not
 * available (the caller then keeps the dialog open and explains why).
 */
export async function openUndockedCanvas(opts: UndockOpenOpts): Promise<{ ok: boolean; error?: string }> {
	const remote = discoverRemote();
	if (!remote) {
		const why = discoveryReason() || 'unknown';
		if (cfg && cfg.log) cfg.log(`[undock] discovery failed: ${why}`);
		const popup = await probePopupWindow();
		if (cfg && cfg.log) cfg.log(`[undock] ${popup}`);
		return { ok: false, error: `new windows are unavailable here (${why}; ${popup}) — see debug.log` };
	}

	let dir: string;
	let winId: string;
	try {
		winId = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
		const base = await undockBaseDir();
		dir = path.join(base, winId);
		fs.mkdirSync(dir, { recursive: true });
		ensureBridgeDirs(dir); // outbox/ must exist before the first response lands

		// Bridge config token -> real (JSON-escaped) directory path.
		const html = opts.html.split('__TKZ_UNDOCK_DIR__').join(JSON.stringify(dir).slice(1, -1));
		fs.writeFileSync(path.join(dir, 'index.html'), html);

		let installDir = '';
		try { installDir = await joplin.plugins.installationDir(); } catch { /* fonts optional */ }
		if (installDir) copyFonts(installDir, dir);
	} catch (err) {
		return { ok: false, error: `could not prepare the new window: ${(err as Error).message}` };
	}

	const log = opts.log || (cfg && cfg.log) || (() => { /* silent */ });
	log(`undock: opening window ${winId}`);

	let win: any;
	try {
		const scr: any = (globalThis as any).screen;
		const w = Math.round(((scr && scr.availWidth) || 1400) * 0.85);
		const h = Math.round(((scr && scr.availHeight) || 900) * 0.85);
		win = new remote.BrowserWindow({
			width: w,
			height: h,
			minWidth: 720,
			minHeight: 480,
			title: 'TikZ Canvas',
			show: true,
			webPreferences: {
				nodeIntegration: true,
				contextIsolation: false,
				spellcheck: false,
			},
		});
	} catch (err) {
		try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
		return { ok: false, error: `could not create the window: ${(err as Error).message}` };
	}

	const entry: LiveWindow = { winId, dir, win, pollTimer: null, watcher: null, inboxOffset: 0, closed: false, bornAt: Date.now() };
	live.set(winId, entry);

	const deps: CanvasMessageDeps = {
		getInit: opts.getInit,
		setRenderStyle: opts.setRenderStyle,
		exportFigure: opts.exportFigure,
		importSvgs: opts.importSvgs,
		renameLibrary: opts.renameLibrary,
		addImageItem: opts.addImageItem,
		removeLibrary: opts.removeLibrary,
		getPreview: opts.getPreview,
		getLibraryImages: opts.getLibraryImages,
		getPreviewsBatch: opts.getPreviewsBatch,
		// No setDialogButtons / onUndock: an undocked window has no native bar
		// and cannot re-undock itself.
		onApply: async (stateB64: string, cancel: boolean) => {
			if (!cancel) {
				if (!cfg) throw new Error('the plugin is not ready to apply edits yet');
				await cfg.applyToNote(stateB64);
			}
			log(`undock: ${cancel ? 'cancelled' : 'applied'} from window ${winId}`);
			// Close shortly after the response flushes, like the dialog closing.
			setTimeout(() => cleanup(entry), 150);
			return { ok: true };
		},
		onToggleFullscreen: () => {
			try {
				const on = win.isFullScreen();
				win.setFullScreen(!on);
				log(`undock: fullscreen ${!on}`);
			} catch (err) {
				log(`undock: fullscreen toggle failed: ${(err as Error).message}`);
			}
		},
		log: (m: string) => log(m),
	};

	try { await win.loadFile(path.join(dir, 'index.html')); } catch (err) {
		log(`undock: loadFile failed: ${(err as Error).message}`);
		// Keep the window open — the shim degrades and the user still sees the canvas.
	}

	ensureWatcher(entry, deps);
	entry.pollTimer = setInterval(() => processInbox(entry, deps), 150);
	if (typeof (entry.pollTimer as any).unref === 'function') (entry.pollTimer as any).unref();
	startSweep();

	return { ok: true };
}
