# TikZ Renderer — Joplin plugin

Render [TikZ/PGF](https://pgf-tikz.github.io/) diagrams in your Joplin notes
to crisp, theme-friendly **SVG** images — locally, with no external service.

The plugin ships a self-contained toolchain per platform:

- **[Tectonic](https://tectonic-typesetting.github.io/)** (MIT) — a modern
  XeTeX engine that fetches its own TeX packages on first use;
- **[mutool](https://mupdf.com/)** (AGPL, see `THIRD-PARTY.md`) — converts the
  compiled PDF to SVG (text → vector paths, so diagrams look identical on
  every device).

**Desktop only** (Linux, Windows, macOS; x64 and Apple Silicon). Requires
Joplin ≥ 3.7 and the **Markdown (CodeMirror 6) editor** — the default.

## Installation

1. Go to the [Releases](../../releases) page and download the `.jpl` matching
   your OS/architecture (e.g. `joplin-tikz-linux-x64.jpl`).
2. In Joplin: **Tools → Options → Plugins → (gear icon) → Install from file**
   and pick the downloaded `.jpl`.
3. Restart Joplin.

## Usage

Write a TikZ block anywhere in a note:

    ```tikz
    \begin{tikzpicture}
      \draw[thick,->] (0,0) -- (2,1) node[right] {merhaba dünya};
    \end{tikzpicture}
    ```

Then click the **Render TikZ** button in the editor toolbar. The plugin
compiles every ` ```tikz ` block in the note and inserts a marked image right
after each block:

    <!-- tikz-local:v1 r=<resourceId> -->
    ![](:/<resourceId>)
    <!-- /tikz-local:v1 -->

Re-rendering later (after editing the diagram) **replaces** the image in
place and cleans up the old attachment. The markers are invisible in the
rendered note — don't delete them if you want updates to land in the same
spot. (To stop tracking an image, delete the two marker lines.)

Notes:

- The **first render ever** downloads Tectonic's TeX package bundle and can
  take around a minute (a toast tells you this is happening). After that,
  rendering is typically 2–6 s per block. The plugin also pre-warms the
  package cache in the background on startup.
- Diagrams are plain Joplin resources, so they **sync** like any other
  attachment and render in the note preview, including on mobile.
- The rendered SVG scales with Joplin's theme zoom; text is vector outlines.

## Settings (Tools → Options → TikZ Renderer)

| Setting | Meaning |
|---|---|
| **Extra LaTeX packages** | One per line; inserted after `\usepackage{tikz}`. Either a bare name (`pgfplots`) or a full `\usepackage{...}` line. |
| **Fixed preamble** | Raw lines inserted before `\begin{document}` (e.g. `\usetikzlibrary{arrows.meta}`). |
| **Compile timeout** | Seconds before a stuck compile is killed (default 60). |

## Known limitations

- **Shading/gradients are not rendered.** Tectonic is XeTeX-only and PGF's
  XeTeX driver has no shading support: `\shade`, `shading=…`,
  `top color=…` etc. produce unfilled shapes. The plugin detects these
  constructs and warns you. (Roadmap: optional "system TeX engine" mode using
  your own pdfLaTeX/LuaLaTeX.)
- **Encoding/fonts:** do **not** add `inputenc`/`fontenc` — XeTeX doesn't
  need them and the EC font set lacks Turkish glyphs (`ş ğ İ ı`). Tectonic's
  default fonts render Unicode (Turkish, math, …) correctly out of the box.
  Custom fonts are limited to those in Tectonic's bundle.
- **Rich-text (WYSIWYG) notes are not supported** — use the Markdown editor.
- Rendering uses the **live editor contents** (unsaved edits included); the
  cursor position is not yet used — every block in the note is rendered.
  (Roadmap: "render block at cursor".)

## Security

- Compiles run with Tectonic's shell escape disabled (verified) plus
  `--untrusted`, a restricted `PATH` (only the plugin's own bin dir), a fresh
  temp working directory, and a timeout.
- This is still **a TeX compiler**: a malicious note could `\input{...}` local
  files into the rendered document. Only render notes you trust — the same
  rule as compiling any TeX file. See `toolchain.md` §4.

## Developing / building from source

```bash
npm install
node build/download-binaries.mjs          # pinned Tectonic → src/bin/<platform>/
bash build/build-mutool.sh                # pinned MuPDF → src/bin/<platform>/mutool
npm test                                  # vitest unit tests
npm run dist                              # → publish/com.cagin.joplin-tikz.jpl
```

Windows: `powershell -ExecutionPolicy Bypass -File build\build-mutool.ps1`
instead of the shell script (needs MSBuild on PATH).

Tagged releases are built per-platform by
[`.github/workflows/release.yml`](.github/workflows/release.yml).

## Links

- `toolchain.md` — pinned toolchain, measured performance, and the full
  fidelity/security test matrix behind the decisions above.
- `THIRD-PARTY.md` — licenses and AGPL compliance notes for the bundled
  binaries.
