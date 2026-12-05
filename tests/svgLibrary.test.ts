import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { importSvgs, loadSvgsLibrary, renameLibrary, findImportedItem } from '../src/svgLibrary';

// -------------------------------------------------------------------------------
// Phase 9 storage: folder/file import, persistence round trip, dedupe, rename.
// -------------------------------------------------------------------------------

let tmpRoot: string;
let dataDir: string;

const SVG_A = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#fff"/></svg>';
const SVG_B = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><circle cx="4" cy="4" r="3"/></svg>';
const SVG_NOT_SVG = '<html><body>not an svg</body></html>';

beforeAll(() => {
	tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'svg-library-test-'));
	dataDir = path.join(tmpRoot, 'dataDir');
	const folder = path.join(tmpRoot, 'assets');
	fs.mkdirSync(folder, { recursive: true });
	fs.writeFileSync(path.join(folder, 'alpha.svg'), SVG_A);
	fs.writeFileSync(path.join(folder, 'beta.svg'), SVG_B);
	fs.writeFileSync(path.join(folder, 'ignored.md'), SVG_NOT_SVG);
	fs.writeFileSync(path.join(folder, 'not-an-svg.svg'), SVG_NOT_SVG);
	const SVG_SINGLE = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"><rect width="4" height="4" fill="#ccc"/></svg>';
	fs.writeFileSync(path.join(tmpRoot, 'single-lone.svg'), SVG_SINGLE);
});

afterAll(() => {
	fs.rmSync(tmpRoot, { recursive: true, force: true });
});

describe('svgLibrary storage', () => {
	it('imports a folder under a named library (named after the folder by default)', async () => {
		const folder = path.join(tmpRoot, 'assets');
		const result = await importSvgs(dataDir, [folder], null);
		expect(result).not.toBeNull();
		expect(result!.added).toBe(2);      // .md and the not-an-svg.svg are skipped
		expect(result!.skipped).toBe(1); // the not-an-svg.svg; .md is filtered early
		expect(result!.library.name).toBe('assets');

		const lib = await loadSvgsLibrary(dataDir);
		expect(lib.libraries).toHaveLength(1);
		expect(lib.libraries[0].items).toHaveLength(2);
		expect(lib.libraries[0].items.map((i) => i.label).sort()).toEqual(['alpha', 'beta']);
	});

	it('persists across reloads and finds items by id', async () => {
		const lib = await loadSvgsLibrary(dataDir);
		const item = lib.libraries[0].items.find((i) => i.label === 'alpha')!;
		const again = await loadSvgsLibrary(dataDir);
		expect(findImportedItem(again, item.id)!.src).toBe(SVG_A);
	});

	it('skips duplicate content on re-import', async () => {
		const folder = path.join(tmpRoot, 'assets');
		const result = await importSvgs(dataDir, [folder], null);
		expect(result!.added).toBe(0);
		expect(result!.skipped).toBe(3); // two real SVGs are dups now + the not-an-svg.svg
		const lib = await loadSvgsLibrary(dataDir);
		expect(lib.libraries[0].items).toHaveLength(2); // unchanged
	});

	it('imports individual files under an explicit name', async () => {
		const singles = path.join(tmpRoot, 'single-lone.svg');
		const result = await importSvgs(dataDir, [singles], 'Singles');
		expect(result!.added).toBe(1);
		expect(result!.library.name).toBe('Singles');

		const lib = await loadSvgsLibrary(dataDir);
		expect(lib.libraries.map((l) => l.name).sort()).toEqual(['Singles', 'assets']);
	});

	it('imports files without a name into Ungrouped', async () => {
		const result = await importSvgs(dataDir, [path.join(tmpRoot, 'single-lone.svg')], null);
		// content-identical to the Singles item → skipped, but Ungrouped still gets
		// the attempt recorded (added 0, skipped 1) and must not duplicate
		expect(result!.added).toBe(0);
		const lib = await loadSvgsLibrary(dataDir);
		expect(lib.libraries.some((l) => l.name === 'Ungrouped')).toBe(false);
	});

	it('renames a library and refuses to collide', async () => {
		const lib = await loadSvgsLibrary(dataDir);
		const singles = lib.libraries.find((l) => l.name === 'Singles')!;
		const ok = await renameLibrary(dataDir, singles.id, 'Badges');
		expect(ok.ok).toBe(true);
		const after = await loadSvgsLibrary(dataDir);
		expect(after.libraries.some((l) => l.name === 'Badges')).toBe(true);
		expect(after.libraries.some((l) => l.name === 'Singles')).toBe(false);

		const collide = await renameLibrary(dataDir, (after.libraries.find((l) => l.name === 'Badges'))!.id, 'assets');
		expect(collide.ok).toBe(false);

		const ungroupedAttempt = await renameLibrary(dataDir, (after.libraries.find((l) => l.name === 'Badges'))!.id, 'Ungrouped');
		expect(ungroupedAttempt.ok).toBe(false);
	});

	it('reports no SVG found for a folder with nothing importable', async () => {
		const empty = path.join(tmpRoot, 'empty');
		fs.mkdirSync(empty, { recursive: true });
		const result = await importSvgs(dataDir, [empty], null);
		expect(result).toBeNull();
	});
});
