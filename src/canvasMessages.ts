// Shared message router for the TikZ canvas view.
//
// The same webview protocol runs over two transports:
//   1. Joplin's dialog webviewApi (the plugin dialog), and
//   2. the file-based bridge used by the undocked OS window (see undock.ts).
// Both funnel every message through routeCanvasMessage() below, so the two
// transports can never drift apart in behaviour.
//
// Types are intentionally loose here: canvasDialog.ts owns the precise
// ExportFigure/ImportSvgs/RenameLibrary signatures, and importing them from
// there would create a cycle (canvasDialog -> undock -> canvasMessages).

export interface CanvasMessageDeps {
	/** Payload for `tikzCanvas:getInit` ({figures, initialTab, isNew, build, libraries, renderStyle}). */
	getInit: () => any | Promise<any>;
	/** v0.8.1: persist the rendering style chosen in File ▸ Canvas settings… ▸ Export settings. */
	setRenderStyle?: (mode: string) => Promise<void>;
	exportFigure?: (label: string, model: any, format: 'svg' | 'png' | 'pdf') => Promise<any>;
	/** v0.8.0 Insert ▸ Add image / paste: persist an asset as a library item. */
	addImageItem?: (name: string, src: string) => Promise<any>;
	importSvgs?: (mode: 'file' | 'folder', libraryName: string | null) => Promise<any>;
	renameLibrary?: (id: string, name: string) => Promise<any>;
	/** v0.8.6: delete one imported library from the persisted store. */
	removeLibrary?: (id: string) => Promise<any>;
	/** Compiles (or cache-reads) one built-in library preview SVG — streamed to
	 *  the view after first paint so a cold cache never blocks the dialog (§4.2). */
	getPreview?: (id: string) => Promise<string | null>;
	/** v0.8.9: lazy library item bytes — init payloads carry metadata only, so
	 *  the view pulls `src` on demand in batches (figure images first). */
	getLibraryImages?: (ids: string[]) => Promise<Record<string, string>>;
	/** v0.8.9: batched built-in previews — one IPC hop for N ids instead of N
	 *  round-trips competing with boot messages (the hide-bar call used to land
	 *  behind a 22-message preview storm in the user's log). */
	getPreviewsBatch?: (ids: string[]) => Promise<Record<string, string | null>>;
	/** Dialog transport only: show/hide the native button bar. Absent when undocked. */
	setDialogButtons?: (mode: 'hide' | 'restore') => Promise<void>;
	/** Dialog transport only: the user asked to move the canvas into a new OS window. */
	onUndock?: (stateB64: string | null, tab: number) => Promise<{ ok: boolean; error?: string }>;
	/** Undocked transport only: Apply/Cancel submitted from the new window. */
	onApply?: (stateB64: string, cancel: boolean) => Promise<any>;
	/** Undocked transport only: F11 fullscreen toggle. */
	onToggleFullscreen?: () => void;
	log?: (msg: string) => void;
}

/**
 * Routes one webview message to the right dependency. Returns whatever the
 * dialog's postMessage promise should resolve with (`undefined` is allowed —
 * fire-and-forget messages like trace logs). Never throws: handler failures
 * are reported as `{ok:false, error}` exactly like the original dialog code.
 */
export async function routeCanvasMessage(message: any, deps: CanvasMessageDeps): Promise<any> {
	if (!message || typeof message !== 'object') return undefined;
	switch (message.type) {
		case 'tikzCanvas:getInit':
			return await deps.getInit();

		case 'tikzCanvas:setRenderStyle':
			return await deps.setRenderStyle?.(message.mode === 'bw' ? 'bw' : 'color');

		case 'tikzCanvas:hideDialogButtons':
			// The native bar is empty while the user edits. Undocked windows have
			// no native bar at all, so this is a no-op ack there.
			if (deps.setDialogButtons) await deps.setDialogButtons('hide');
			return { ok: true };

		case 'tikzCanvas:restoreDialogButtons':
			if (deps.setDialogButtons) await deps.setDialogButtons('restore');
			return { ok: true };

		case 'tikzCanvas:exportImage': {
			if (typeof deps.exportFigure !== 'function') return { ok: false, error: 'export is unavailable' };
			try {
				const format = message.format === 'png' ? 'png' : message.format === 'pdf' ? 'pdf' : 'svg';
				return await deps.exportFigure(String(message.label || 'figure'), message.model, format);
			} catch (err) {
				return { ok: false, error: (err as Error).message };
			}
		}

		case 'tikzCanvas:addImageItem': {
			if (typeof deps.addImageItem !== 'function') return { ok: false, error: 'image insert is unavailable' };
			try {
				return await deps.addImageItem(String(message.name || 'image'), String(message.src || ''));
			} catch (err) {
				return { ok: false, error: (err as Error).message };
			}
		}

		case 'tikzCanvas:import': {
			if (typeof deps.importSvgs !== 'function') return { ok: false, error: 'import is unavailable' };
			try {
				const mode = message.mode === 'folder' ? 'folder' : 'file';
				const name = typeof message.libraryName === 'string' && message.libraryName.trim() ? message.libraryName.trim() : null;
				return await deps.importSvgs(mode, name);
			} catch (err) {
				return { ok: false, error: (err as Error).message };
			}
		}

		case 'tikzCanvas:renameLibrary': {
			if (typeof deps.renameLibrary !== 'function') return { ok: false, error: 'library rename is unavailable' };
			try {
				return await deps.renameLibrary(String(message.id || ''), String(message.name || ''));
			} catch (err) {
				return { ok: false, error: (err as Error).message };
			}
		}

		case 'tikzCanvas:removeLibrary': {
			if (typeof deps.removeLibrary !== 'function') return { ok: false, error: 'library removal is unavailable' };
			try {
				return await deps.removeLibrary(String(message.id || ''));
			} catch (err) {
				return { ok: false, error: (err as Error).message };
			}
		}

		case 'tikzCanvas:getPreview': {
			if (typeof deps.getPreview !== 'function') return { ok: false, error: 'preview unavailable' };
			try {
				const id = String(message.id || '');
				return { ok: true, id, svg: (await deps.getPreview(id)) ?? null };
			} catch (err) {
				return { ok: false, error: (err as Error).message };
			}
		}

		case 'tikzCanvas:getLibraryImages': {
			// v0.8.9: lazy item bytes for the metadata-only init payload.
			if (typeof deps.getLibraryImages !== 'function') return { ok: false, error: 'library image fetch unavailable' };
			try {
				const ids = Array.isArray(message.ids) ? message.ids.map(String) : [];
				return { ok: true, images: await deps.getLibraryImages(ids) };
			} catch (err) {
				return { ok: false, error: (err as Error).message };
			}
		}

		case 'tikzCanvas:getPreviews': {
			// v0.8.9: one hop for all missing built-in previews.
			if (typeof deps.getPreviewsBatch !== 'function' && typeof deps.getPreview !== 'function') return { ok: false, error: 'preview unavailable' };
			try {
				const ids = Array.isArray(message.ids) ? message.ids.map(String) : [];
				if (typeof deps.getPreviewsBatch === 'function') return { ok: true, previews: await deps.getPreviewsBatch(ids) };
				const out: Record<string, string | null> = {};
				for (const id of ids) out[id] = (await deps.getPreview?.(id)) ?? null;
				return { ok: true, previews: out };
			} catch (err) {
				return { ok: false, error: (err as Error).message };
			}
		}

		case 'tikzCanvas:log':
			if (deps.log) deps.log(String(message.msg));
			return undefined;

		case 'tikzCanvas:undock':
			if (!deps.onUndock) return { ok: false, error: 'opening a new window is unavailable in this context' };
			try {
				return await deps.onUndock(typeof message.state === 'string' ? message.state : null, Number(message.tab) || 0);
			} catch (err) {
				return { ok: false, error: (err as Error).message };
			}

		case 'tikzCanvas:apply':
			if (!deps.onApply) return { ok: false, error: 'apply is unavailable in this context' };
			try {
				return await deps.onApply(String(message.state || ''), message.cancel === true);
			} catch (err) {
				return { ok: false, error: (err as Error).message };
			}

		case 'tikzCanvas:toggleFullscreen':
			if (deps.onToggleFullscreen) deps.onToggleFullscreen();
			return { ok: true };

		default:
			return undefined;
	}
}
