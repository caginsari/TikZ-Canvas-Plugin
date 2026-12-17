// TikZ Renderer plugin for Joplin (desktop only).
//
// Flow:
//   1. User clicks the toolbar button (or runs "Render TikZ") while editing
//      a note in the Markdown (CodeMirror 6) editor.
//   2. We fetch the live editor document + cursor via the content script's
//      `tikz-get-state` editor command (so unsaved edits are included).
//   3. We locate every ```tikz fenced block, and for each one:
//      - compile it to PDF with the bundled Tectonic (--untrusted, restricted
//        PATH, temp cwd), then convert PDF->SVG with mutool;
//      - create a Joplin resource from the SVG;
//      - replace/insert the marked image block `<!-- tikz-local:v1 -->...![](:/<id>)`;
//      - delete the orphaned resource if we replaced an older render.
//   4. A toast summarises the result; compile errors open a dialog with the
//      TeX excerpt and the mapped line number inside the code block.

import joplin from 'api';
import { ToolbarButtonLocation, ContentScriptType, SettingItemType, SettingItem, ToastType, MenuItemLocation } from 'api/types';
import { CompilerService, RenderSettings, RenderResult, CompileError, sweepStaleTempDirs, platformKey, tempRoot, nextAvailablePath } from './CompilerService';
import { findTikzBlocks, computeAllRenderEdits, detectShading, findExistingRender, hashBlockContent, TikzEdit } from './tikzBlocks';
import { openTikzCanvas, produceEditsForUndock, warmCanvasDialog, FigureExportResult } from './canvasDialog';
import { initUndock } from './undock';
import { loadSvgsLibrary, importSvgs, renameLibrary, removeLibrary, appendImageItem, SvgsLibrary } from './svgLibrary';
import { LibraryItem, CanvasModel, CANVAS_LIBRARY, libraryPreviewSource, generateTikz, parseCanvasSource, parseCanvasModel, imagePngName, downgradeImageNode, upgradeImageNode, cropSvgViewBox, inlineSvgCss, stripSvgCss } from './tikzGen';
import { convertPdfToPng, svgToPng, toolBin } from './SvgConverter';
import * as path from 'path';
import * as fs from 'fs';

const TIMEOUT_DEFAULT = 60;

/**
 * Appends a line to the plugin's own debug log in its data dir. The plugin's
 * console output never reaches Joplin's log.txt (it runs in a hidden Electron
 * window), so this file is the only reliable way to diagnose what happens
 * inside the plugin on a user's machine. Never throws.
 */
let debugLogPath: string | null = null;
/** Bumped in lockstep with package.json; surfaced in failure dialogs for support. */
const PLUGIN_VERSION = '0.3.8';
function debugLog(msg: string): void {
	try {
		if (debugLogPath) {
			fs.appendFileSync(debugLogPath, `${new Date().toISOString()} ${msg}\n`, 'utf8');
		}
	} catch {
		// logging must never break the plugin
	}
}
async function initDebugLog(): Promise<void> {
	let dataDir: string | null = null;
	try {
		dataDir = await joplin.plugins.dataDir();
	} catch {
		dataDir = null; // some Joplin builds throw here; fall through to tmp
	}
	// Never silently lose the log: try the plugin data dir, then a temp fallback.
	const candidates = [dataDir, path.join(process.env.TEMP || process.env.TMP || '/tmp', 'joplin-tikz-render')];
	for (const dir of candidates) {
		if (!dir) continue;
		try {
			fs.mkdirSync(dir, { recursive: true });
			const p = path.join(dir, 'debug.log');
			fs.appendFileSync(
				p,
				`${new Date().toISOString()} [boot] TikZ Renderer v${PLUGIN_VERSION} platform=${process.platform} dataDir=${dataDir ?? '(unavailable)'}\n`,
				'utf8',
			);
			debugLogPath = p;
			return;
		} catch {
			// try the next candidate
		}
	}
}

/**
 * Directory holding the bundled `tectonic`/`mutool` binaries for this
 * platform. Resolved from the plugin's installation dir (NOT __dirname —
 * Joplin copies index.js to a temp dir before running it).
 *
 * Two candidate locations, in priority order:
 *   1. <installationDir>/bin/<platformKey> — the extracted .jpl contents.
 *      NOTE: Joplin may wipe this cache directory at any time during a session
 *      (observed on the user's machine: prewarm succeeded, then bin/ vanished
 *      ~10 minutes later with no plugin restart), so…
 *   2. <dataDir>/bin/<platformKey> — our own persistent copy made on start
 *      (syncBinariesToDataDir). Survives cache wipes and .jpl reinstalls.
 */
function binNames(): string[] {
	return process.platform === 'win32' ? ['tectonic.exe', 'mutool.exe'] : ['tectonic', 'mutool'];
}

function binariesPresent(dir: string): boolean {
	return binNames().every((n) => fs.existsSync(path.join(dir, n)));
}

async function binDirs(): Promise<string[]> {
	const installDir = await joplin.plugins.installationDir();
	const dataDir = await joplin.plugins.dataDir();
	const pk = platformKey();
	return [path.join(installDir, 'bin', pk), path.join(dataDir, 'bin', pk)];
}

/** Copies the bundled binaries into the plugin's persistent data dir (once). */
let binSyncPromise: Promise<void> | null = null;
function syncBinariesToDataDir(): Promise<void> {
	if (!binSyncPromise) {
		binSyncPromise = (async () => {
			try {
				const dirs = await binDirs();
				const src = dirs[0];
				const dst = dirs[1];
				if (binariesPresent(dst)) return; // already cached
				if (!binNames().every((n) => fs.existsSync(path.join(src, n)))) return; // nothing to cache yet
				fs.mkdirSync(dst, { recursive: true });
				for (const n of binNames()) {
					fs.copyFileSync(path.join(src, n), path.join(dst, n));
					if (process.platform !== 'win32') fs.chmodSync(path.join(dst, n), 0o755);
				}
				debugLog(`binaries cached in dataDir: ${dst}`);
			} catch (err) {
				debugLog(`syncBinariesToDataDir failed: ${(err as Error).message}`);
			}
		})();
	}
	return binSyncPromise;
}

async function getBinDir(): Promise<string> {
	await syncBinariesToDataDir(); // idempotent — makes the fallback exist before we look
	const dirs = await binDirs();
	for (const d of dirs) if (binariesPresent(d)) return d;
	return dirs[0]; // none found — callers surface a clear error for this path
}

/**
 * One shared CompilerService so the pre-warm and user-triggered renders are
 * serialized through the same single-flight queue (two concurrent Tectonic
 * runs would contend on the TeX bundle lock). Recreated if the resolved bin
 * dir changes (e.g. after a cache wipe moved us to the dataDir fallback).
 */
let sharedService: CompilerService | null = null;
async function getService(): Promise<CompilerService> {
	const binDir = await getBinDir();
	if (!sharedService || sharedService.binDir !== binDir) sharedService = new CompilerService(binDir);
	return sharedService;
}

async function showToast(message: string, type: ToastType = ToastType.Info) {
	try {
		await joplin.views.dialogs.showToast({ message, type, duration: 4000 });
	} catch {
		// toasts are non-critical
	}
}

async function getEditorState(): Promise<{ doc: string; cursor: number }> {
	// editor.execCommand forwards to the content script command registered in
	// contentScript.ts. If it returns undefined, the bridge isn't reachable
	// (e.g. a non-CM6 editor or the content script failed to load).
	const state = await joplin.commands.execute('editor.execCommand', {
		name: 'tikz-get-state',
		args: [],
	});
	if (!state || typeof state.doc !== 'string') {
		throw new CompileError(
			'TikZ Renderer: could not read the editor. Make sure the note is open in the Markdown editor ' +
				'(CodeMirror 6) and the plugin content script is active. Rich-text/HTML notes are not supported.',
			'io',
		);
	}
	return state as { doc: string; cursor: number };
}

async function applyEdits(edits: TikzEdit[]): Promise<void> {
	const res = await joplin.commands.execute('editor.execCommand', {
		name: 'tikz-apply-edits',
		args: [edits],
	});
	if (!res || res.ok !== true) {
		throw new CompileError('TikZ Renderer: failed to apply edits to the editor. ' + (res?.reason ?? ''));
	}
}

// Undocked canvas window (v0.7.0): wire the undock bridge's apply endpoint to
// this module's edit applier. The window itself is created on demand from the
// canvas's File ▸ Open in new window (see undock.ts / canvasDialog.ts); note
// context is re-acquired at apply time, so edits land in whatever note is
// active then — exactly like the dialog's Apply.
initUndock({
	applyToNote: async (stateB64: string) => {
		const edits = await produceEditsForUndock(stateB64);
		if (edits && edits.length) await applyEdits(edits);
	},
	log: (m: string) => debugLog(`[undock] ${m}`),
});

async function createSvgResource(svgPath: string): Promise<{ id: string }> {
	const resource = await joplin.data.post(
		['resources'],
		null,
		{
			title: `TikZ render ${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '')}`,
			mime: 'image/svg+xml',
		},
		[{ path: svgPath }],
	);
	return { id: resource.id };
}

async function deleteResource(resourceId: string): Promise<void> {
	try {
		await joplin.data.delete(['resources', resourceId], { permanent: 1 });
	} catch {
		// best-effort; leaving an orphan is acceptable
	}
}

async function resourceExists(resourceId: string): Promise<boolean> {
	try {
		await joplin.data.get(['resources', resourceId], { fields: ['id'] });
		return true;
	} catch {
		return false;
	}
}

async function readSettings(): Promise<RenderSettings> {
	const values = await joplin.settings.values(['extraPackages', 'fixedPreamble', 'timeoutSec', 'iconRenderMode']);
	const extraPackages: string[] = Array.isArray(values.extraPackages)
		? values.extraPackages.map((s) => String(s ?? '').trim()).filter((s) => s.length > 0)
		: (String(values.extraPackages ?? '').trim() ? [String(values.extraPackages)] : []);
	return {
		extraPackages,
		fixedPreamble: String(values.fixedPreamble ?? ''),
		timeoutSec: Number(values.timeoutSec ?? TIMEOUT_DEFAULT),
		iconRenderMode: String(values.iconRenderMode ?? 'color') === 'bw' ? 'bw' : 'color',
	};
}

async function renderNote() {
	debugLog('renderNote invoked');
	const noteIds = await joplin.workspace.selectedNoteIds();
	if (!noteIds || noteIds.length !== 1) {
		debugLog(`renderNote: expected 1 selected note, got ${noteIds?.length ?? 'none'}`);
		await showToast('TikZ Renderer: open a single note to render its TikZ blocks.', ToastType.Error);
		return;
	}

	let state: { doc: string; cursor: number };
	try {
		state = await getEditorState();
	} catch (err) {
		debugLog(`renderNote: getEditorState failed: ${(err as Error).message}`);
		await showToast((err as Error).message, ToastType.Error);
		return;
	}

	const blocks = findTikzBlocks(state.doc);
	debugLog(`renderNote: editor doc ${state.doc.length} chars, ${blocks.length} tikz block(s)`);
	if (blocks.length === 0) {
		await showToast('TikZ Renderer: no ```tikz code blocks found in this note.', ToastType.Info);
		return;
	}

	const compiler = await getService();
	const settings = await readSettings();
	debugLog(`renderNote: settings timeoutSec=${settings.timeoutSec}, extraPackages=${settings.extraPackages.length}`);

	let rendered = 0;
	let failed = 0;
	let skipped = 0;
	let firstErr: Error | null = null;
	let shadingWarning = false;
	/** Blocks whose icons were degraded to placeholders during a retry (1-based). */
	const degradedBlocks: number[] = [];
	/** imageIds whose library item is absent on THIS machine (downgraded to boxes). */
	const missingIconIds = new Set<string>();

	await showToast(
		`TikZ Renderer: compiling ${blocks.length} block(s)… (first run downloads TeX packages and can take ~a minute)`,
	);

	// Long compiles (cold TeX bundle download) can exceed a minute; re-toast
	// periodically so the user knows it is still working.
	const startTime = Date.now();
	const progressTicker = setInterval(() => {
		const secs = Math.round((Date.now() - startTime) / 1000);
		void showToast(`TikZ Renderer: still compiling… (${secs}s elapsed)`);
	}, 20_000);

	try {
	// Phase 1: compile every block (serialized through the shared queue) and
	// upload each SVG as a Joplin resource. Document edits happen only after
	// all compiles are known, so block offsets stay consistent.
	//
	// Blocks whose source (and the shared preamble) is unchanged since their
	// existing render — verified by the content hash stored in the marker — are
	// skipped entirely, as long as the referenced resource still exists.
	// RENDER_FORMAT_VERSION: bump when the generated source format changes in a
	// way that should force a ONE-TIME re-render of existing blocks. 'imgembed-v1'
	// (phase 9b): imported icons are now embedded via \includegraphics instead of
	// dashed placeholders, so pre-existing renders must be invalidated once —
	// otherwise the hash-skip below would keep showing the old placeholder boxes.
	const RENDER_FORMAT_VERSION = 'imgembed-v2'; // v0.8.1: icon render mode joins the fingerprint — toggling colour/bw re-renders once
	const settingsFingerprint = hashBlockContent(RENDER_FORMAT_VERSION + JSON.stringify([settings.extraPackages, settings.fixedPreamble, settings.iconRenderMode]));
	const compiledResources: ({ id: string; hash: string } | null)[] = new Array(blocks.length).fill(null);
	for (let i = 0; i < blocks.length; i++) {
		const block = blocks[i];
		const contentHash = hashBlockContent(settingsFingerprint + '\n' + block.content);
		const existing = findExistingRender(state.doc, block.end);
		if (existing && existing.hash === contentHash && (await resourceExists(existing.resourceId))) {
			skipped++;
			debugLog(`renderNote: block ${i} unchanged (h=${contentHash}), skipping`);
			continue;
		}
		try {
			const shading = detectShading(block.content);
			if (shading.found) shadingWarning = true;

			// Imported-SVG icons (phase 9b): rasterize to PNG and stage them for
			// \includegraphics. Old dashed-placeholder sources are upgraded in the
			// compiled copy; unresolved icons keep their placeholder box.
			let content = block.content;
			let assets: { name: string; data: Buffer }[] | undefined;
			// The JSON model comment is authoritative: it carries imageId, which the
			// TikZ source cannot express (parseCanvasSource recovers type/size but
			// NOT imageId — library lookups would silently fail). Fall back to source
			// parsing only for hand-written blocks without a comment.
			const model = parseCanvasModel(content) ?? parseCanvasSource(content);
			if (model && model.nodes.some((n) => n.type === 'image' && !n.snippet)) {
				const staged = await stageImageAssets(model, await joplin.plugins.dataDir(), compiler.binDir, settings.iconRenderMode);
				for (const n of model.nodes) {
					if (n.type !== 'image' || n.snippet) continue;
					// Drift-tolerant: the old exact-string match silently missed blocks
					// generated by older plugin versions, leaving a dangling
					// \includegraphics{tikzimg_<id>.png} that failed the whole compile.
					if (staged.unresolved.has(n.id)) {
						content = downgradeImageNode(content, n);
						if (n.imageId) missingIconIds.add(n.imageId);
					} else {
						content = upgradeImageNode(content, n);
					}
				}
				assets = staged.files.length > 0 ? staged.files : undefined;
			}

			debugLog(
				`renderNote: compiling block ${i} at line ${block.line} (${content.length} chars, staged assets: ${assets?.map((a) => a.name).join(', ') || 'none'})`,
			);
			let result: RenderResult;
			try {
				result = await compiler.render(content, settings, assets);
			} catch (err) {
				// Managed-laptop resilience: if a staged picture could not be read at
				// compile time — EDR/AV locking or quarantining the freshly-written
				// PNG between staging and XeTeX's read is common on corporate
				// machines — retry once with EVERY icon degraded to its dashed
				// placeholder. One unreadable icon must never fail the diagram, and
				// the note itself stays untouched (only the compiled copy degrades).
				const msg = (err as Error).message;
				if (assets && assets.length > 0 && /Unable to load picture|No pages of output|disappeared before compile/i.test(msg)) {
					debugLog(`renderNote: block ${i} failed on picture load — retrying with all icons downgraded (${msg.split('\n')[0]})`);
					for (const n of model?.nodes ?? []) if (n.type === 'image' && !n.snippet) content = downgradeImageNode(content, n);
					result = await compiler.render(content, settings, undefined);
					degradedBlocks.push(i + 1);
				} else {
					throw err;
				}
			}
			debugLog(`renderNote: block ${i} compiled in ${result.elapsedMs}ms`);

			const resource = await createSvgResource(result.svgPath);
			compiledResources[i] = { id: resource.id, hash: contentHash };
			rendered++;
		} catch (err) {
			failed++;
			if (!firstErr) firstErr = err as Error;
			debugLog(`renderNote: block ${i} failed: ${(err as Error).message}`);
		}
	}

	// Phase 2: apply all document edits in ONE editor transaction (offsets are
	// kept correct by computeAllRenderEdits' running delta; also a single undo
	// step for the user). On failure, delete the freshly-created resources so
	// they don't become orphans.
	const all = computeAllRenderEdits(state.doc, blocks, (i) => compiledResources[i]);
	if (all.edits.length > 0) {
		try {
			await applyEdits(all.edits);
			state.doc = all.doc;
			debugLog(`renderNote: applied ${all.edits.length} edit(s); replacing ${all.replacedResourceIds.length} old render(s)`);
		} catch (err) {
			for (const res of compiledResources) if (res) await deleteResource(res.id);
			failed += rendered;
			rendered = 0;
			if (!firstErr) firstErr = err as Error;
			debugLog(`renderNote: applying edits failed: ${(err as Error).message}`);
		}
	}
	for (const id of all.replacedResourceIds) await deleteResource(id);
	} finally {
		clearInterval(progressTicker);
	}

	debugLog(`renderNote: done — ${rendered} rendered, ${skipped} unchanged, ${failed} failed`);
	const summary = `TikZ Renderer: rendered ${rendered}/${blocks.length} block(s), ${failed} error(s)` +
		(skipped > 0 ? `, ${skipped} unchanged skipped` : '') + '.' +
		(shadingWarning ? '\n\nNote: shading features (\\shade, color gradients) are not supported by Tectonic and were skipped.' : '') +
		(degradedBlocks.length > 0
			? `\n\nNote: block${degradedBlocks.length > 1 ? 's' : ''} ${degradedBlocks.join(', ')} compiled with imported icons replaced by dashed placeholders — their images could not be staged on this machine (security software may have removed or locked them). The note itself is unchanged; re-render after fixing the icon library to restore them.`
			: '') +
		(missingIconIds.size > 0
			? `\n\nNote: ${missingIconIds.size} imported icon(s) rendered as dashed placeholders because their library items are not on this machine — Joplin syncs notes, but the icon library (svg-library.json in the plugin-data folder) is local per machine. Re-importing will NOT fix existing references (item ids are generated per import); instead copy svg-library.json from the machine that has the icons into this machine's plugin-data\com.cagin.joplin-tikz folder, then re-render.`
			: '');

	if (firstErr) {
		// Support diagnostics: version + where the debug log lives, so a screenshot
		// of this dialog is self-explanatory without hunting for files.
		firstErr.message += `\n\n[diag] TikZ Renderer v${PLUGIN_VERSION} · debug log: ${debugLogPath ?? '(unavailable)'}`;
		await showErrorDialog(firstErr);
		await showToast(summary, ToastType.Error);
	} else {
		await showToast(summary, failed === 0 ? ToastType.Success : ToastType.Info);
	}
}

async function showErrorDialog(err: Error) {
	let message: string;
	if (err instanceof CompileError) {
		if (err.kind === 'missing-binary') {
			message = 'The bundled Tectonic/mutool binaries are missing for this platform.';
		} else if (err.kind === 'compile') {
			message = 'Tectonic failed to compile the diagram.\n\n' + err.message;
		} else {
			message = err.message;
		}
	} else {
		message = err.message;
	}
	try {
		await joplin.views.dialogs.showMessageBox('TikZ Renderer\n\n' + message);
	} catch {
		// dialog failed; nothing else to do
	}
}

async function registerDefaultSettings() {
	await joplin.settings.registerSection('tikzRenderer', {
		label: 'TikZ Renderer',
		description: 'Settings for the TikZ Renderer plugin (LaTeX preamble and compile behaviour).',
	});

	const settings: Record<string, SettingItem> = {
		extraPackages: {
			value: '',
			type: SettingItemType.String,
			label: 'Extra LaTeX packages',
			description:
				'LaTeX packages to load after \\usepackage{tikz}. One per line — either a package name ' +
				'(\\usepackage will be added) or a full \\usepackage line. E.g. pgfplots.',
			public: true,
			section: 'tikzRenderer',
		},
		fixedPreamble: {
			value: '',
			type: SettingItemType.String,
			label: 'Fixed preamble',
			description:
				'Raw lines inserted before \\begin{document}. Use Tectonic bundle fonts only ' +
				'(do NOT add inputenc/fontenc — see toolchain.md).',
			public: true,
			section: 'tikzRenderer',
		},
		timeoutSec: {
			value: TIMEOUT_DEFAULT,
			type: SettingItemType.Int,
			label: 'Compile timeout (seconds)',
			description: 'Kills a Tectonic compile that exceeds this. Raise it for very large documents.',
			public: true,
			section: 'tikzRenderer',
		},
		iconRenderMode: {
			value: 'color',
			type: SettingItemType.String,
			label: 'Rendering style (icons + font)',
			description:
				'How renders/exports look. color — imported icons keep their artwork colours and labels use the sans font (current). ' +
				'bw — the old v0.7 look: class-coloured icons render as solid black silhouettes and labels use the old Latin Modern Roman font. ' +
				'Switching re-renders existing blocks once. Chosen in File ▸ Canvas settings… ▸ Export settings (hidden here on purpose).',
			public: false,
			section: 'tikzRenderer',
		},
	};
	await joplin.settings.registerSettings(settings);
}

/**
 * Renders one library item's preview SVG with the same Tectonic+mutool
 * pipeline as note rendering (shared single-flight service). Results are
 * cached on disk keyed by snippet + render-settings fingerprint, so the
 * compile cost is paid once per snippet/settings change, not per dialog open.
 * Returns null on failure — the library card then shows a placeholder
 * instead of blocking the dialog.
 */
async function renderLibraryPreview(item: LibraryItem): Promise<string | null> {
	try {
		const settings = await readSettings();
		const fingerprint = hashBlockContent(JSON.stringify([settings.extraPackages, settings.fixedPreamble]));
		const key = hashBlockContent(`preview:${fingerprint}\n${item.preview}`);
		const cacheDir = path.join(await joplin.plugins.dataDir(), 'preview-cache');
		const cachePath = path.join(cacheDir, `${key}.svg`);
		if (fs.existsSync(cachePath)) return fs.readFileSync(cachePath, 'utf8');

		const service = await getService();
		const result = await service.render(libraryPreviewSource(item.preview), settings);
		const svg = fs.readFileSync(result.svgPath, 'utf8');
		fs.mkdirSync(cacheDir, { recursive: true });
		fs.writeFileSync(cachePath, svg, 'utf8');
		return svg;
	} catch (err) {
		debugLog(`renderLibraryPreview(${item.id}) failed: ${(err as Error).message}`);
		return null;
	}
}

/**
 * §4.2 cache peek for the dialog open path: reads ONLY what is already on
 * disk (one settings read + one dataDir lookup, then sync file reads) and
 * never compiles — this is what lets the canvas paint instantly even when
 * every preview is missing. Misses come back as null; the view then fetches
 * them one by one over `tikzCanvas:getPreview` (which warms this cache).
 */
async function readCachedLibraryPreviews(): Promise<Record<string, string | null>> {
	const out: Record<string, string | null> = {};
	try {
		const settings = await readSettings();
		const fingerprint = hashBlockContent(JSON.stringify([settings.extraPackages, settings.fixedPreamble]));
		const cacheDir = path.join(await joplin.plugins.dataDir(), 'preview-cache');
		for (const item of CANVAS_LIBRARY) {
			const key = hashBlockContent(`preview:${fingerprint}\n${item.preview}`);
			const cachePath = path.join(cacheDir, `${key}.svg`);
			out[item.id] = fs.existsSync(cachePath) ? fs.readFileSync(cachePath, 'utf8') : null;
		}
	} catch (err) {
		debugLog(`readCachedLibraryPreviews failed: ${(err as Error).message}`);
	}
	return out;
}

/**
 * Phase 9b: rasterize every imported-SVG icon referenced by a canvas model
 * into PNG buffers ready for \includegraphics. Returns the staged files plus
 * the set of node ids whose asset could NOT be converted — those keep the
 * dashed-box placeholder in the generated source, so one broken icon never
 * fails a whole render.
 */
async function stageImageAssets(
	model: CanvasModel,
	dataDir: string,
	binDir: string,
	iconMode?: string,
): Promise<{ files: { name: string; data: Buffer }[]; unresolved: Set<string> }> {
	// v0.8.1: 'bw' reproduces the old (pre-v0.8.0) solid-black rendering by
	// stripping <style> blocks instead of inlining them; 'color' keeps the
	// artwork colours (v0.8.0 behaviour, unchanged).
	const bw = iconMode === 'bw';
	const files: { name: string; data: Buffer }[] = [];
	const unresolved = new Set<string>();
	const imageNodes = model.nodes.filter((n) => n.type === 'image' && !n.snippet);
	if (imageNodes.length === 0) return { files, unresolved };

	let library: SvgsLibrary | null = null;
	try {
		library = await loadSvgsLibrary(dataDir);
	} catch {
		// No library yet — every icon stays unresolved (placeholder fallback).
	}
	const srcById = new Map<string, string>();
	for (const lib of library?.libraries ?? []) {
		for (const it of lib.items) if (!srcById.has(it.id)) srcById.set(it.id, it.src);
	}
	// Content-hash index (v0.3.11): a library re-imported on this machine carries
	// fresh ids, so nodes placed elsewhere resolve via the hash they stored.
	const hashById = new Map<string, string>();
	for (const lib of library?.libraries ?? []) {
		for (const it of lib.items) if (it.hash && !hashById.has(it.hash)) hashById.set(it.hash, it.src);
	}
	// loadSvgsLibrary never throws (missing/corrupt file => empty list), so the
	// item count is the way to tell "library file absent on this machine" (0)
	// from "items present but ids don't match" (>0 + per-node misses below).
	debugLog(`stageImageAssets: svg-library loaded with ${srcById.size} item(s)`);

	const scratch = fs.mkdtempSync(path.join(tempRoot(), 'assets-'));
	try {
		for (const n of imageNodes) {
			let src = srcById.get(n.imageId ?? '');
			if (!src && n.imageHash) src = hashById.get(n.imageHash); // id-miss → hash fallback
			// v0.8.6: library removed from the sidebar — the view inlined the src
			// into the node, so placed artwork keeps exporting.
			if (!src && n.imgSrc) src = n.imgSrc;
			if (!src) {
				debugLog(`stageImageAssets(${n.id}): no library item for imageId=${n.imageId ?? '(none)'}`);
				unresolved.add(n.id);
				continue;
			}
			try {
				const outPng = path.join(scratch, `${n.id}.png`);
				// Ink-crop the viewBox when the canvas measured one: the PNG then
				// contains ONLY the artwork, its aspect matches imageCarrierMm, and
				// \includegraphics fills the carrier exactly — edge tips touch the glyph
				// instead of stopping at the icon's internal transparent padding.
				// Colour mode: inline <style> CSS classes first — MuPDF ignores them
				// and would rasterise class-coloured icons pure black (v0.8.0 fix).
				// B&W mode (v0.8.1): strip the CSS entirely for the old silhouette look.
				const cropped = cropSvgViewBox(src, n.imgInk);
				const rasterSrc = bw ? stripSvgCss(cropped) : inlineSvgCss(cropped);
				await svgToPng(toolBin(binDir, 'mutool'), rasterSrc, outPng, { timeoutMs: 15_000, dpi: 300 });
				files.push({ name: imagePngName(n.id), data: fs.readFileSync(outPng) });
			} catch (err) {
				debugLog(`stageImageAssets(${n.id}) failed: ${(err as Error).message}`);
				unresolved.add(n.id);
			}
		}
	} finally {
		fs.rmSync(scratch, { recursive: true, force: true });
	}
	return { files, unresolved };
}

/**
 * Phase 8d: export a canvas figure to a file on disk. The view sends the
 * active figure's label + model over webviewApi; the file is written into a
 * folder the user picks in a native directory picker (compiled first —
 * Tectonic can take a minute on a cold cache).
 */
/** v0.8.0 Insert ▸ Add image / paste: persist the picked asset as a library item. */
async function handleAddImageItem(name: string, src: string) {
	const item = await appendImageItem(await joplin.plugins.dataDir(), name, src);
	return { ok: true, id: item.id, hash: item.hash, label: item.label };
}

async function exportFigure(
	label: string,
	model: CanvasModel,
	format: 'svg' | 'png' | 'pdf',
): Promise<FigureExportResult> {
	try {
		// Pick the folder BEFORE compiling — compilation can take a minute.
		const sel = await (joplin.views.dialogs as any).showOpenDialog({
			title: `Export "${label}" — choose a folder`,
			properties: ['openDirectory', 'promptToCreate'],
		}) as string[] | null;
		if (!sel || sel.length === 0) return { ok: false, cancelled: true };
		const destDir = sel[0];

		const service = await getService();
		// Rasterize imported icons first; unresolved ones fall back to the
		// dashed placeholder inside generateTikz.
		const settings = await readSettings();
		const staged = await stageImageAssets(model, await joplin.plugins.dataDir(), service.binDir, settings.iconRenderMode);
		const code = generateTikz(model, [...staged.unresolved]);
		const result = await service.render(code, settings, staged.files.length > 0 ? staged.files : undefined);
		let outPath = result.svgPath;
		if (format === 'png') {
			const pngPath = path.join(path.dirname(result.pdfPath), 'render.png');
			await convertPdfToPng(toolBin(service.binDir, 'mutool'), result.pdfPath, pngPath, { timeoutMs: 30_000, dpi: 300 }); // 300 dpi — standard print quality
			outPath = pngPath;
		} else if (format === 'pdf') {
			// The compile already produced the PDF — ship it as-is: vector text,
			// vector strokes, true print geometry (no mutool round-trip).
			outPath = result.pdfPath;
		}

		const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'figure';
		// Bug-hunt cycle 2 (B5): never clobber an earlier export with the same slug.
		const target = nextAvailablePath(path.join(destDir, `tikz-${slug}.${format}`));
		fs.copyFileSync(outPath, target);
		await showToast(`Exported tikz-${slug}.${format} → ${destDir}`);
		return { ok: true, filePath: target };
	} catch (err) {
		const msg = (err as Error).message;
		await showToast(msg, ToastType.Error);
		return { ok: false, error: msg };
	}
}

/**
 * Import handler (phase 9): pick files/a folder, persist the SVGs under the
 * plugin's dataDir, and respond with the fresh library so the dialog can
 * refresh its Library panel.
 */
async function handleImportSvgs(mode: 'file' | 'folder', libraryName: string | null) {
	const dataDir = await joplin.plugins.dataDir();
	const pick = await (joplin.views.dialogs as any).showOpenDialog({
		title: mode === 'folder' ? 'Import SVG folder' : 'Import SVG files',
		properties: mode === 'folder' ? ['openDirectory'] : ['openFile', 'multiSelections'],
	});
	if (!pick || pick.length === 0) return { ok: false, cancelled: true };
	const result = await importSvgs(dataDir, pick, libraryName);
	if (!result) return { ok: false, error: 'no SVG files found in the selection' };
	const libraries = (await loadSvgsLibrary(dataDir)).libraries;
	return { ok: true, libraries, added: result.added, skipped: result.skipped, library: result.library ? { id: result.library.id, name: result.library.name } : null };
}

/** Rename handler (phase 9): persists the new name and returns the fresh library. */
async function handleRenameLibrary(id: string, name: string) {
	const dataDir = await joplin.plugins.dataDir();
	const result = await renameLibrary(dataDir, id, name);
	if (!result.ok) return { ok: false, error: result.error || 'rename failed' };
	const libraries = (await loadSvgsLibrary(dataDir)).libraries;
	return { ok: true, libraries };
}

/** Remove handler (v0.8.6): deletes one imported library and returns the fresh list. */
async function handleRemoveLibrary(id: string) {
	const dataDir = await joplin.plugins.dataDir();
	const result = await removeLibrary(dataDir, id);
	if (!result.ok) return { ok: false, error: result.error || 'remove failed' };
	const libraries = (await loadSvgsLibrary(dataDir)).libraries;
	return { ok: true, libraries, removed: result.removed ? { id: result.removed.id, name: result.removed.name, items: result.removed.items.length } : null };
}

async function openCanvasCommand() {
	try {
		const dataDir = await joplin.plugins.dataDir();
		const libraries = (await loadSvgsLibrary(dataDir)).libraries;
		const edits = await openTikzCanvas(renderLibraryPreview, exportFigure, libraries, handleImportSvgs, handleRenameLibrary, readCachedLibraryPreviews, handleAddImageItem, handleRemoveLibrary);
		if (edits === null) return; // user cancelled — stay silent
		debugLog(`openCanvasCommand: canvas returned ${edits.length} edit(s)`);
		if (edits.length > 0) {
			await applyEdits(edits);
			await showToast('Diagram applied — rendering…');
		} else {
			// Nothing was dirty (the figures already match the note). Still run a
			// render pass so stale renders get refreshed — e.g. blocks rendered
			// before the icon-embed upgrade, or blocks whose marker went missing.
			// The content-hash skip keeps genuinely fresh blocks cheap.
			debugLog('openCanvasCommand: no dirty figures — running render pass anyway');
		}
		await renderNote();
	} catch (err) {
		debugLog(`openCanvasCommand failed: ${(err as Error).message}`);
		await showToast((err as Error).message, ToastType.Error);
	}
}

async function prewarm() {
	try {
		debugLog('prewarm: starting');
		const settings = await readSettings();
		const service = await getService();
		await service.render(
			'\\begin{tikzpicture}\n\\draw (0,0) -- (1,0);\n\\end{tikzpicture}',
			settings,
		);
		console.info('[tikz] pre-warm completed (TeX package cache ready)');
		debugLog('prewarm: completed OK');
	} catch (err) {
		console.warn('[tikz] pre-warm failed:', (err as Error).message);
		debugLog(`prewarm: FAILED: ${(err as Error).message}`);
		// Make pre-warm failures visible: if spawning the toolchain is broken on
		// this system, the user should know before they rely on the render button.
		await showToast('TikZ Renderer: pre-warm failed — rendering may not work. ' + (err as Error).message, ToastType.Error);
	}
}

joplin.plugins.register({
	onStart: async function () {
		console.info('[tikz] TikZ Renderer starting…');

		await initDebugLog();
		debugLog(`onStart: platform=${process.platform} arch=${process.arch}`);
		try {
			debugLog(`onStart: binDir=${await getBinDir()}`);
			debugLog(`onStart: tempRoot=${tempRoot()}`);
		} catch (err) {
			debugLog(`onStart: environment probe failed: ${(err as Error).message}`);
		}

		await registerDefaultSettings();

		await joplin.contentScripts.register(
			ContentScriptType.CodeMirrorPlugin,
			'com.cagin.joplin-tikz-cm',
			'./contentScript.js',
		);

		// Markdown-it plugin: collapses ```tikz source blocks in the note viewer
		// (source stays fully visible in the editor).
		await joplin.contentScripts.register(
			ContentScriptType.MarkdownItPlugin,
			'com.cagin.joplin-tikz-mdit',
			'./markdownItPlugin.js',
		);

		await joplin.commands.register({
			name: 'renderTikz',
			label: 'Render TikZ',
			iconName: 'fas fa-drafting-compass',
			enabledCondition: 'markdownEditorVisible',
			execute: renderNote,
		});

		await joplin.views.toolbarButtons.create(
			'renderTikzButton',
			'renderTikz',
			ToolbarButtonLocation.EditorToolbar,
		);

		// Also expose the command in the Tools menu so it stays reachable when
		// the editor toolbar isn't visible (e.g. viewer-only layout).
		await joplin.views.menuItems.create(
			'renderTikzMenuItem',
			'renderTikz',
			MenuItemLocation.Tools,
		);

		// Sweep temp dirs left over from previous sessions.
		sweepStaleTempDirs();

		// "TikZ Canvas" — open the visual diagram editor (modal dialog).
		await joplin.commands.register({
			name: 'openTikzCanvas',
			label: 'TikZ Canvas…',
			// Pencil + ruler = "draw it visually" (distinct from the drafting
			// compass of Render TikZ). Verified to exist in Joplin's bundled
			// Font Awesome (fa-pencil-ruler) — see build notes.
			iconName: 'fas fa-pencil-ruler',
			enabledCondition: 'markdownEditorVisible',
			execute: openCanvasCommand,
		});
		await joplin.views.toolbarButtons.create(
			'openTikzCanvasButton',
			'openTikzCanvas',
			ToolbarButtonLocation.EditorToolbar,
		);
		await joplin.views.menuItems.create(
			'openTikzCanvasMenuItem',
			'openTikzCanvas',
			MenuItemLocation.Tools,
		);

		// Background pre-warm: fetch Tectonic packages so the first real render
		// is fast, and surface a missing-binaries error early.
		setTimeout(() => {
			void prewarm();
		}, 15_000);

		// v0.8.8: warm the canvas dialog view ~25 s after start (once Joplin
		// itself is idle and prewarm's Tectonic run is done). Creating the view
		// early means the first click on the canvas button skips view creation;
		// if Joplin also mounts the dialog's iframe hidden, the whole webview is
		// warm before the user ever asks for it. Fire-and-forget: a failure here
		// must never break plugin start — the open path creates it on demand.
		setTimeout(() => {
			void (async () => {
				try {
					const t = Date.now();
					await warmCanvasDialog();
					debugLog(`prewarm: canvas dialog warmed in ${Date.now() - t}ms`);
				} catch (err) {
					debugLog(`prewarm: canvas dialog warm-up failed: ${(err as Error).message}`);
				}
			})();
		}, 25_000);

		console.info('[tikz] TikZ Renderer ready');
	},
});