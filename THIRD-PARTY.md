# Third-party components

This plugin bundles two separately-compiled command-line tools inside its
`.jpl` archives. Neither is linked into, nor shares code with, the plugin's
JavaScript/TypeScript code; the plugin communicates with them purely by
spawning processes and passing files. Exact versions and SHA-256 checksums
are pinned in [`build/checksums.json`](build/checksums.json).

## Tectonic (MIT License)

- Version: 0.17.0
- Homepage: https://tectonic-typesetting.github.io/
- Source: https://github.com/tectonic-typesetting/tectonic
- License: [MIT](https://github.com/tectonic-typesetting/tectonic/blob/master/LICENSE)
- Redistribution: official release binaries are downloaded from the upstream
  GitHub release and checksum-verified by `build/download-binaries.mjs`.

Note: Tectonic's binary embeds a self-contained TeX support bundle that it
downloads on first use; the licenses of individual TeX packages in that
bundle are those of TeX Live (mostly LPPL and other free licenses).

## MuPDF / mutool (GNU AGPL v3, or commercial from Artifex)

- Version: 1.28.6
- Homepage: https://mupdf.com/
- Source: https://github.com/ArtifexSoftware/mupdf
- License: [GNU AGPL v3](https://mupdf.readthedocs.io/en/latest/license.html)
  (also available under a commercial license from
  [Artifex](https://artifex.com/licensing))
- Redistribution: `mutool` is **built by us from the exact upstream source
  tarball** pinned in `build/checksums.json` (`build/build-mutool.sh` for
  Linux/macOS, `build/build-mutool.ps1` for Windows). No upstream binaries
  exist; none are redistributed.

### AGPL compliance notes

- The complete corresponding source for every bundled `mutool` binary is the
  pinned tarball referenced above (URL + SHA-256), plus the build scripts in
  this repository — satisfying AGPL §6 source availability for the binary.
- The plugin's own code remains under the MIT license (see LICENSE): it does
  not incorporate MuPDF code and interacts with `mutool` only as a separate
  program, per the AGPL's treatment of "aggregate" works.
- If you modify `mutool` itself, you must publish your changes under the AGPL
  (or obtain a commercial Artifex license).

## Plugin code

Everything in this repository outside `src/bin/` (the bundled binaries) is
licensed under the MIT license.
