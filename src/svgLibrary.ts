// ---------------------------------------------------------------------------
// Persistent storage for user-imported SVG assets (phase: SVG library import).
//
// Imported SVGs live under the plugin's dataDir as a single registry JSON
// file (`svg-library.json`); each library holds named SVG items. The note
// itself only stores the image id of a placed node, so notes stay small — the
// SVG source is resolved here and through the dialog init payload.
// ---------------------------------------------------------------------------

import * as fs from 'fs';
import * as path from 'path';

export interface ImportedItem {
	id: string;
	label: string;
	src: string;
	/** sha256 of `src` — stable identity across machines/re-imports (v0.3.11). */
	hash?: string;
}

import { createHash } from 'crypto';

/** Content hash used as a machine-independent item identity. */
export function contentHash(src: string): string {
	return createHash('sha256').update(src, 'utf8').digest('hex');
}

export interface ImportedLibrary {
	id: string;
	name: string;
	items: ImportedItem[];
}

export interface SvgsLibrary {
	libraries: ImportedLibrary[];
}

/** v0.8.9: metadata-only projection of an item — no `src` bytes. */
export interface ImportedItemMeta {
	id: string;
	label: string;
	hash?: string;
}

/** v0.8.9: metadata-only projection of a library (items keep id/label/hash). */
export interface ImportedLibraryMeta {
	id: string;
	name: string;
	items: ImportedItemMeta[];
}

/**
 * v0.8.9 startup fix: the dialog init payload used to embed every imported
 * item's `src` (base64 SVG/raster) — a user library with a few photos made
 * initJson multi-megabyte and every open paid for serialise+IPC+parse before
 * first paint (user log: 3.6–10.4 s between view script-eval and getInit OK).
 * Init now carries metadata only; the view fetches bytes on demand through
 * `tikzCanvas:getLibraryImages` (figure-used images first, palette thumbnails
 * in background chunks), so nothing on the critical path waits for megabytes.
 */
export function libraryMeta(libs: SvgsLibrary['libraries'] | undefined): ImportedLibraryMeta[] {
	if (!Array.isArray(libs)) return [];
	return libs.map((l) => ({
		id: l.id,
		name: l.name,
		items: (Array.isArray(l.items) ? l.items : []).map((it) => ({ id: it.id, label: it.label, hash: it.hash })),
	}));
}

/** The bucket used when a file is imported without a library name. */
export const UNGROUPED_LIBRARY_NAME = 'Ungrouped';
/** v0.8.0: Insert ▸ Add image / clipboard paste land here (rasters wrapped in SVG). */
export const INSERTED_LIBRARY_NAME = 'Inserted images';

const REGISTRY_FILE = 'svg-library.json';

function libraryPath(dataDir: string): string {
	return path.join(dataDir, REGISTRY_FILE);
}

function normalizeLibrary(raw: any): ImportedLibrary | null {
	if (!raw || typeof raw !== 'object') return null;
	const id = typeof raw.id === 'string' && raw.id ? raw.id : '';
	const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : UNGROUPED_LIBRARY_NAME;
	if (!id) return null;
	const items: ImportedItem[] = [];
	if (Array.isArray(raw.items)) {
		for (const it of raw.items) {
			if (!it || typeof it !== 'object') continue;
			if (typeof it.id !== 'string' || !it.id) continue;
			if (typeof it.src !== 'string') continue;
			items.push({
				id: it.id,
				label: typeof it.label === 'string' && it.label ? it.label : it.id,
				src: it.src,
				hash: typeof it.hash === 'string' && it.hash ? it.hash : undefined,
			});
		}
	}
	return { id, name, items };
}

export async function loadSvgsLibrary(dataDir: string): Promise<SvgsLibrary> {
	try {
		const raw = await fs.promises.readFile(libraryPath(dataDir), 'utf8');
		const parsed = JSON.parse(raw);
		if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.libraries)) return { libraries: [] };
		const libraries = parsed.libraries.map(normalizeLibrary).filter((l): l is ImportedLibrary => !!l);
		return { libraries };
	} catch (e) {
		return { libraries: [] };
	}
}

async function saveSvgsLibrary(dataDir: string, lib: SvgsLibrary): Promise<void> {
	await fs.promises.mkdir(dataDir, { recursive: true });
	await fs.promises.writeFile(libraryPath(dataDir), JSON.stringify(lib, null, 2), 'utf8');
}

function isFolder(p: string): Promise<boolean> {
	return fs.promises.stat(p).then((s) => s.isDirectory()).catch(() => false);
}

/** Resolve each input (file/dir) to a flat list of readable SVG files. */
async function readSvgInputs(inputs: string[]): Promise<Array<{ filePath: string; fileName: string }>> {
	const out: Array<{ filePath: string; fileName: string }> = [];
	for (const input of inputs) {
		try {
			const stat = await fs.promises.stat(input);
			if (stat.isDirectory()) {
				const names = await fs.promises.readdir(input).catch(() => [] as string[]);
				for (const name of names.sort()) {
					if (!name.toLowerCase().endsWith('.svg')) continue;
					out.push({ filePath: path.join(input, name), fileName: name });
				}
			} else if (stat.isFile() && input.toLowerCase().endsWith('.svg')) {
				out.push({ filePath: input, fileName: path.basename(input) });
			}
		} catch (e) { /* unreadable input — skip */ }
	}
	return out;
}

function labelFromFileName(fileName: string): string {
	const base = fileName.replace(/\.svg$/i, '');
	const cleaned = base.replace(/[_-]+/g, ' ').trim();
	return cleaned || base || 'Image';
}

function makeId(prefix: string): string {
	return prefix + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
}

export interface ImportResult {
	library: ImportedLibrary;
	added: number;
	skipped: number;
}

/**
 * Reads the given files/folders and adds their SVGs to the library.
 * `libraryName` null/empty → the "Ungrouped" bucket (or the folder basename
 * when a single folder was imported). Re-importing an already-present SVG
 * (same content) skips the file instead of duplicating it.
 */
export async function importSvgs(
	dataDir: string,
	inputs: string[],
	libraryName: string | null,
): Promise<ImportResult | null> {
	const files = await readSvgInputs(inputs);
	if (!files.length) return null;

	const lib = await loadSvgsLibrary(dataDir);

	// Default library name for a folder import: the folder's basename.
	const firstIsFolder = inputs.length === 1 ? await isFolder(inputs[0]) : false;
	const fallback = firstIsFolder ? path.basename(inputs[0]) : UNGROUPED_LIBRARY_NAME;
	const desired = (libraryName || '').trim() || fallback || UNGROUPED_LIBRARY_NAME;

	let library = lib.libraries.find((l) => l.name.toLowerCase() === desired.toLowerCase());
	if (!library) {
		library = { id: makeId('lib'), name: desired, items: [] };
		lib.libraries.push(library);
	}

	let added = 0;
	let skipped = 0;
	// Dedupe by content across ALL libraries — re-importing the same SVG
	// anywhere in the store is a no-op instead of a duplicate.
	const seen = new Set<string>();
	for (const existing of lib.libraries) for (const i of existing.items) seen.add(i.src);
	for (const file of files) {
		let src = '';
		try { src = await fs.promises.readFile(file.filePath, 'utf8'); } catch (e) { skipped++; continue; }
		if (!/<svg[\s>]/i.test(src)) { skipped++; continue; } // not a real SVG
		if (seen.has(src)) { skipped++; continue; } // duplicate content
		seen.add(src);
		library.items.push({
			id: makeId('item'),
			hash: contentHash(src),
			label: labelFromFileName(file.fileName),
			src,
		});
		added++;
	}

	if (added === 0 && library.items.length === 0) {
		// Nothing new and no pre-existing items — drop the fresh empty library.
		lib.libraries = lib.libraries.filter((l) => l.id !== library!.id);
	}
	await saveSvgsLibrary(dataDir, lib);
	return { library, added, skipped };
}

/**
 * Store an inserted asset (Insert ▸ Add image, clipboard paste) as a library
 * item in the reserved `Inserted images` library. Rasters arrive already wrapped
 * in an SVG carrier (tikzGen.rasterToSvgWrapper); SVG sources go in verbatim.
 * Deduped by content like importSvgs so re-inserting is free.
 */
export async function appendImageItem(dataDir: string, name: string, src: string): Promise<ImportedItem> {
	const lib = await loadSvgsLibrary(dataDir);
	let target = lib.libraries.find((l) => l.name === INSERTED_LIBRARY_NAME);
	if (!target) {
		target = { id: makeId('lib'), name: INSERTED_LIBRARY_NAME, items: [] };
		lib.libraries.push(target);
	}
	const existing = target.items.find((i) => i.src === src);
	if (existing) return existing;
	const item: ImportedItem = { id: makeId('item'), hash: contentHash(src), label: name || 'image', src };
	target.items.push(item);
	await saveSvgsLibrary(dataDir, lib);
	return item;
}

/** Rename an imported library; refuses to collide with another library's name. */
export async function renameLibrary(
	dataDir: string,
	id: string,
	name: string,
): Promise<{ ok: boolean; error?: string; library?: ImportedLibrary }> {
	const lib = await loadSvgsLibrary(dataDir);
	const library = lib.libraries.find((l) => l.id === id);
	if (!library) return { ok: false, error: 'library not found' };
	const trimmed = name.trim();
	if (!trimmed) return { ok: false, error: 'name cannot be empty' };
	if (trimmed.toLowerCase() === UNGROUPED_LIBRARY_NAME.toLowerCase())
		return { ok: false, error: 'the Ungrouped bucket cannot be renamed' };
	if (lib.libraries.some((l) => l.id !== id && l.name.toLowerCase() === trimmed.toLowerCase()))
		return { ok: false, error: 'a library with that name already exists' };
	library.name = trimmed;
	await saveSvgsLibrary(dataDir, lib);
	return { ok: true, library };
}

/**
 * Remove a library and every item it owns (v0.8.6, user request: "after adding
 * the svg library there is no way to remove the library"). The reserved
 * 'Inserted images' bucket is removable too — the view inlines the src of any
 * still-placed node into the model before asking for this, so those nodes keep
 * rendering and exporting from their own copy.
 */
export async function removeLibrary(
	dataDir: string,
	id: string,
): Promise<{ ok: boolean; error?: string; removed?: ImportedLibrary }> {
	const lib = await loadSvgsLibrary(dataDir);
	const idx = lib.libraries.findIndex((l) => l.id === id);
	if (idx === -1) return { ok: false, error: 'library not found' };
	const removed = lib.libraries[idx];
	lib.libraries.splice(idx, 1);
	await saveSvgsLibrary(dataDir, lib);
	return { ok: true, removed };
}

/** Find an imported item by its id (across all libraries). */
/** Look an item up by content hash across all libraries (id-miss fallback). */
export function findItemByHash(libs: SvgsLibrary, hash: string): ImportedItem | null {
	if (!hash) return null;
	for (const lib of libs.libraries) {
		for (const it of lib.items) {
			if (it.hash === hash) return it;
		}
	}
	return null;
}

export function findImportedItem(lib: SvgsLibrary, itemId: string): ImportedItem | null {
	for (const library of lib.libraries) {
		for (const item of library.items) {
			if (item.id === itemId) return item;
		}
	}
	return null;
}
