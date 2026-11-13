#!/usr/bin/env node
// Downloads and verifies the pinned Tectonic binary for one or more platforms
// into src/bin/<platform>-<arch>/ (which webpack copies into dist/ and the .jpl).
//
// Usage:
//   node build/download-binaries.mjs                 # current platform
//   node build/download-binaries.mjs --all           # every platform in checksums.json
//   node build/download-binaries.mjs --platform win32-x64
//   node build/download-binaries.mjs --force         # re-download even if present
//
// No third-party dependencies: Node >= 18 (global fetch) + the system `tar`
// (present on Linux, macOS and Windows 10+).

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(here, '..');
const checksums = JSON.parse(fs.readFileSync(path.join(here, 'checksums.json'), 'utf8'));

const args = process.argv.slice(2);
const force = args.includes('--force');
const all = args.includes('--all');
const platformArgIdx = args.indexOf('--platform');
const requestedPlatform = platformArgIdx >= 0 ? args[platformArgIdx + 1] : null;

function currentPlatformKey() {
	const p = process.platform === 'win32' ? 'win32' : process.platform; // linux | darwin | win32
	const a = process.arch === 'x64' ? 'x64' : process.arch === 'arm64' ? 'arm64' : process.arch;
	return `${p}-${a}`;
}

function sha256File(filePath) {
	const data = fs.readFileSync(filePath);
	return createHash('sha256').update(data).digest('hex');
}

async function download(url, destPath) {
	// Stream to file so we don't hold multi-MB archives in memory.
	const res = await fetch(url);
	if (!res.ok) throw new Error(`download failed: ${url} -> HTTP ${res.status}`);
	const buf = Buffer.from(await res.arrayBuffer());
	fs.writeFileSync(destPath, buf);
	return buf.length;
}

function extractTarGz(archivePath, destDir) {
	execFileSync('tar', ['-xzf', archivePath, '-C', destDir], { stdio: 'inherit' });
}

function extractZip(archivePath, destDir) {
	if (process.platform === 'win32') {
		execFileSync('powershell', [
			'-NoProfile', '-Command',
			`Expand-Archive -LiteralPath '${archivePath}' -DestinationPath '${destDir}' -Force`,
		], { stdio: 'inherit' });
	} else {
		// Fallback for testing on unix (e.g. verifying the Windows asset).
		execFileSync('unzip', ['-q', '-o', archivePath, '-d', destDir], { stdio: 'inherit' });
	}
}

async function installTectonic(platformKey) {
	const spec = checksums.tectonic.assets[platformKey];
	if (!spec) throw new Error(`no Tectonic asset defined for platform "${platformKey}"`);

	const binDir = path.join(rootDir, 'src', 'bin', platformKey);
	const binPath = path.join(binDir, spec.binary);
	if (fs.existsSync(binPath) && !force) {
		console.log(`[skip] ${platformKey}: ${spec.binary} already present`);
		return;
	}

	const url = checksums.tectonic.baseUrl + spec.file;
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tikz-bin-'));
	const archivePath = path.join(tmpDir, spec.file);
	try {
		console.log(`[fetch] ${platformKey}: ${url}`);
		await download(url, archivePath);

		const actual = sha256File(archivePath);
		if (actual !== spec.sha256) {
			throw new Error(
				`SHA-256 mismatch for ${spec.file}:\n  expected ${spec.sha256}\n  actual   ${actual}\nRefusing to install an unverified binary.`,
			);
		}
		console.log(`[ok]    ${platformKey}: checksum verified`);

		fs.mkdirSync(binDir, { recursive: true });
		if (spec.file.endsWith('.tar.gz')) extractTarGz(archivePath, binDir);
		else if (spec.file.endsWith('.zip')) extractZip(archivePath, binDir);
		else throw new Error(`unsupported archive type: ${spec.file}`);

		// The archive may nest the binary in a subdirectory; find it.
		let found = binPath;
		if (!fs.existsSync(found)) {
			const walk = (dir) => {
				for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
					const full = path.join(dir, entry.name);
					if (entry.isDirectory()) { const r = walk(full); if (r) return r; }
					else if (entry.name === spec.binary) return full;
				}
				return null;
			};
			found = walk(binDir);
			if (!found) throw new Error(`binary ${spec.binary} not found after extracting ${spec.file}`);
			if (found !== binPath) fs.renameSync(found, binPath);
		}

		if (process.platform !== 'win32') fs.chmodSync(binPath, 0o755);
		console.log(`[done]  ${platformKey}: installed ${binPath}`);
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
}

async function main() {
	const platforms = all
		? Object.keys(checksums.tectonic.assets)
		: [requestedPlatform || currentPlatformKey()];

	for (const p of platforms) {
		await installTectonic(p);
	}
	console.log('Tectonic installation complete. (mutool is built from pinned source — see build/build-mutool.sh / CI.)');
}

main().catch((err) => {
	console.error(err.message || err);
	process.exit(1);
});
