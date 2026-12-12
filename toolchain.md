# Toolchain — pinned versions, checksums, and Phase 0 fidelity results

Phase 0 of the development plan. All findings below were produced by actually
running the pipeline on this machine (Linux x86_64) in `2026-11`; see the test
corpus in `.spike/*.tex` and outputs in `.spike/out/`.

## Pinned versions

| Component | Version | Source URL | SHA-256 |
|---|---|---|---|
| Tectonic (linux x86_64, musl) | 0.17.0 | https://github.com/tectonic-typesetting/tectonic/releases/download/tectonic%400.17.0/tectonic-0.17.0-x86_64-unknown-linux-musl.tar.gz | `8533d07f9ccbd7a65824b9e0459041bca34af1eb33daba48f59215593753a3b7` (matches GitHub API `digest`) |
| MuPDF source (for building mutool) | 1.28.6 | https://github.com/ArtifexSoftware/mupdf-downloads/releases/download/1.28.6/mupdf-1.28.6-source.tar.gz | `dc85000640a45d90ca9b77b061f6ca67cce0c4d4fbecf8819647baf573eef101` (matches GitHub API `digest`) |

Other Tectonic 0.17.0 platform assets (same release, digests published by the
GitHub API — record them in `build/checksums.json` when each platform is
built):

| Platform | Asset | Size |
|---|---|---|
| Windows x86_64 | tectonic-0.17.0-x86_64-pc-windows-msvc.zip | ~21 MB |
| Linux x86_64 (gnu) | tectonic-0.17.0-x86_64-unknown-linux-gnu.tar.gz | ~23 MB |
| macOS x86_64 | tectonic-0.17.0-x86_64-apple-darwin.tar.gz | ~22 MB |
| macOS arm64 | tectonic-0.17.0-aarch64-apple-darwin.tar.gz | ~22 MB |

**Linux build choice: the `musl` variant.** It is statically linked (no glibc
version coupling across distros). The musl binary runs on this machine and all
compiles in the spike used it.

## Why mutool is built from source (important deviation from the original plan)

The original plan assumed downloadable per-platform converter binaries for both
`pdf2svg` and `mutool`. Verified false:

- **MuPDF publishes no standalone Linux/macOS `mutool` binaries** — current
  releases contain only the source tarball, a Windows *viewer* zip (~90 MB) and
  Android APKs (checked `ArtifexSoftware/mupdf-downloads` GitHub releases and
  the mupdf.com/releases page data). Last per-platform tools tarballs are from
  many years ago.
- **pdf2svg** ([dawbarton/pdf2svg](https://github.com/dawbarton/pdf2svg)) is
  unmaintained (last release ~2013, v0.2.2), depends on Poppler+Cairo, and has
  no official Windows binaries (only a community `pdf2svg-windows` repo).

Decision: **pin the MuPDF source tarball (SHA-256 above) and build `mutool` in
CI per platform** (`make tools -j$(nproc)`; on Linux verify with
`ldd mutool`). Build is ~1–2 min on a 16-core machine.

Licensing: MuPDF is dual-licensed AGPL-3.0 / commercial (Artifex). We ship
`mutool` as a *separately compiled binary* that the plugin invokes via the
command line with file-based I/O — no linking, no code sharing — and we make
the exact pinned source available (URL + SHA-256 in `build/checksums.json`,
built by `build/build-mutool.sh`). See `THIRD-PARTY.md`. Tectonic itself is
MIT-licensed.

## Fidelity test matrix results (Linux x86_64, Tectonic 0.17.0 + mutool 1.28.6)

Test corpus: `.spike/test1-unicode.tex`, `test2-t1.tex`, `test3-shading.tex`,
`test4-fontspec.tex`, `test5-pdftexdriver.tex`, `test6-patterns.tex`,
`evil-write18.tex`.

### 1. Turkish / Unicode — ✅ works with Tectonic defaults, ❌ NOT with T1+Latin Modern

- **Tectonic default fonts (no encoding packages): Turkish renders correctly**
  (`ş ğ İ ı ç ö ü`), zero "Missing character" warnings, warm compile 1.8 s.
- **`\usepackage[utf8]{inputenc}` + `\usepackage[T1]{fontenc}` + `lmodern`:
  FAILS** — `Missing character: There is no ş ("15F) in font ec-lmr9!` (same
  for ğ, İ, ı). The original plan's assumption "T1 encoding + Latin Modern must
  cover it" is **wrong under Tectonic/XeTeX**: the EC font set simply lacks
  Turkish glyphs.
- `fontspec` + DejaVu Serif: fails — DejaVu is not in Tectonic's font bundle.

**Consequence:** the wrapper preamble must NOT add `inputenc`/`fontenc`.
Users who need a specific font can supply their own fixed preamble (setting),
using only fonts present in Tectonic's bundle.

### 2. Shading — ❌ NOT supported by Tectonic at all (biggest finding)

`\shade[shading=radial|axial]`, `top color=`/`bottom color=`, functional
shadings: **the produced PDF contains zero Shading objects** — the shapes come
out unfilled. This is not a converter limitation:

- Tectonic is XeTeX-only (`--pass` accepts only `default` and `tex`; no
  pdfLaTeX/LuaTeX passes exist).
- PGF's XeTeX driver (`pgfsys-xetex.def`, verified in the Tectonic bundle) has
  **no shading implementation at all**.
- Forcing pgf's pdftex driver under Tectonic fails: `\pdfobj` is not defined
  in Tectonic's XeTeX.

**Consequence (v1 policy):** ship with a source-level detector for
`\shade`, `shading=`, `top color=`, `bottom color=`, `left color=`,
`right color=` etc.; when found, warn the user that the rendered image may be
incomplete. Full shading fidelity requires a pdfLaTeX/LuaLaTeX engine —
roadmap item "system TeX engine mode" (user points the plugin at their own
`pdflatex`/`lualatex`).

### 3. Everything else Tectonic can produce — ✅ mutool SVG is faithful

From `test1` and `test6` (converted with `mutool draw -q -F svg`):

- Text → **vector paths** (no `<text>` elements; font-independent rendering).
- Tiling patterns (`\fill[pattern=north east lines]`, `crosshatch dots`) →
  proper `<pattern>` elements.
- Dash styles (`dashed`, `dash dot`) → correct `stroke-dasharray`.
- `fill opacity` / transparency → `fill-opacity` attributes preserved.
- Math, arrows.meta, positioning, calc, decorations, shapes.geometric: all
  compile and convert without errors (visual spot-check pending on a real
  display; structure verified).

### 4. Security — ✅ shell escape is inert

`evil-write18.tex` contains `\write18{touch …/PWNED}`. Tectonic output:
`runsystem(touch …)…disabled.` and **no PWNED file was created**. The document
still compiles (warning only). We additionally run Tectonic with `--untrusted`
(disables all known-insecure features) and with cwd set to a fresh temp dir.

Note: `\input{<absolute path>}` could still read local files into the
document; acceptable under the "users compile their own notes" threat model,
documented in README.

### 5. Performance (this machine, network-dependent for cold)

| Scenario | Time |
|---|---|
| Cold first compile (Tectonic fetches TeX packages from its CDN) | **85 s** |
| Warm compile, unicode+arrows doc | 1.8 s |
| Warm compile, shading doc (6 shapes + libs) | 5.5 s |
| mutool PDF→SVG (small doc) | < 0.3 s |

**Consequence:** the original "<2 s warm / <30 s cold" budget is unrealistic.
Revised: warm ≤ 5 s typical; cold first compile up to ~90–120 s, mitigated by
(a) a background pre-warm compile at plugin start and (b) an explicit
"Fetching TeX packages — first run only" notification.

## Exact commands used in the spike

```bash
# Tectonic (linux x64 musl)
curl -sL -o tectonic.tar.gz \
  "https://github.com/tectonic-typesetting/tectonic/releases/download/tectonic%400.17.0/tectonic-0.17.0-x86_64-unknown-linux-musl.tar.gz"
echo "8533d07f9ccbd7a65824b9e0459041bca34af1eb33daba48f59215593753a3b7  tectonic.tar.gz" | sha256sum -c -
tar xzf tectonic.tar.gz

# MuPDF source → mutool
curl -sL -o mupdf-src.tar.gz \
  "https://github.com/ArtifexSoftware/mupdf-downloads/releases/download/1.28.6/mupdf-1.28.6-source.tar.gz"
echo "dc85000640a45d90ca9b77b061f6ca67cce0c4d4fbecf8819647baf573eef101  mupdf-src.tar.gz" | sha256sum -c -
tar xzf mupdf-src.tar.gz && cd mupdf-1.28.6
make tools -j$(nproc)        # → build/release/mutool

# Compile + convert (Tectonic cache isolated via XDG_CACHE_HOME in the spike)
tectonic main.tex -o outdir/          # writes outdir/main.pdf (+main.log)
mutool draw -q -F svg -o main.svg outdir/main.pdf
```

## Open items for Phase 0 completion (CI matrix)

- [ ] Windows x86_64: Tectonic MSVC zip + `make tools` via MSBuild/MinGW in
      GitHub Actions; run the same test corpus.
- [ ] macOS x86_64 + arm64: Tectonic darwin tarballs + `make tools`; same
      corpus.
- [ ] Record per-platform mutool build SHA-256s into release notes (mutool is
      built, not downloaded — the *source* hash above is the pin).
- [ ] Visual spot-check of test1/test3/test6 SVGs in a browser on each OS.

## Undocked window bridge (v0.7.0)

The canvas can be moved into a real OS window (File ▸ *Open in new window*,
F11). It is created through Joplin's own `@electron/remote` copy — located at
runtime from the host page URL (`file:///…/app.asar/index.html`) — so the IPC
protocol always matches the running Joplin build, with no dependency added to
the plugin.

The window talks back to the plugin through a small **file protocol** under
`<dataDir>/undock/<winId>/`:

- `index.html` + `fonts/` — the self-contained canvas page (shim + view inlined)
- `inbox.jsonl` — view → plugin messages (one JSON per line, `__reqId` tagged)
- `outbox/<reqId>.json` — plugin → view responses (one-shot, deleted on read)
- `heartbeat` — view liveness stamp; the plugin sweeps windows silent for >15 s

Security notes:

- Files live inside the Joplin profile dir — same trust domain as the rest of
  the plugin (which already compiles arbitrary TikZ from the user's notes).
- No network listeners, no ipcMain registration (plugin code is renderer-side;
  it cannot add main-process handlers — hence files).
- If discovery or the bridge fails, `canUndock()` reports false and the menu
  item degrades with an honest message; the dialog remains fully functional.
- Stale window dirs are swept at plugin startup (each dir carries a copy of
  the KaTeX fonts, so debris would otherwise accumulate across sessions).
