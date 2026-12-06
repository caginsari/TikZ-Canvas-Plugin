// Regression guard for the v0.3.0 Windows bug: two call sites passed a bare
// 'mutool' to the converter, so on win32 the plugin reported "binary is
// missing" even though the .jpl contained mutool.exe (user report 2026-12-06).
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { toolBin } from '../src/SvgConverter';

const realPlatform = process.platform;
function stubPlatform(p: string) {
	Object.defineProperty(process, 'platform', { value: p, configurable: true });
}
afterEach(() => stubPlatform(realPlatform));

describe('toolBin (win32 .exe suffix)', () => {
	// Assert on basenames: the `path` module is bound to the RUNNER's OS at
	// import time, so joining posix-style strings on a Windows runner yields
	// backslashes and separator-sensitive expectations would be meaningless.
	it('appends .exe on win32 for both binaries', () => {
		stubPlatform('win32');
		expect(path.basename(toolBin('C:\\bin\\win32-x64', 'mutool'))).toBe('mutool.exe');
		expect(path.basename(toolBin('/b', 'tectonic'))).toBe('tectonic.exe');
	});

	it('leaves names untouched on unix platforms', () => {
		stubPlatform('linux');
		expect(path.basename(toolBin('/b', 'mutool'))).toBe('mutool');
		stubPlatform('darwin');
		expect(path.basename(toolBin('/b', 'tectonic'))).toBe('tectonic');
	});

	it('every converter call site in src/ routes through toolBin()', () => {
		for (const f of ['src/CompilerService.ts', 'src/index.ts']) {
			const lines = fs.readFileSync(path.join(__dirname, '..', f), 'utf8').split('\n');
			for (const line of lines) {
				if (/convertPdfToSvg\(|convertPdfToPng\(|svgToPng\(/.test(line)) {
					expect(line, `${f}: ${line.trim()}`).toContain('toolBin(');
				}
			}
		}
	});
});
