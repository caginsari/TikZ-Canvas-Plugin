# Windows port plan (win32-x64)

Goal: the TikZ plugin renders, exports and round-trips diagrams on Windows 10/11
x64 machines with the same behaviour as Linux. Audit done 2026-12-06 against
commit 7dbe691; every claim below was verified by reading code or running a probe.

## Phase 0 — Audit: what is ALREADY Windows-ready

| Area | Evidence | Status |
|---|---|---|
| Binary names (`tectonic.exe`, `mutool.exe`) | CompilerService.ts:161,173-174,223; index.ts:69,476 | done |
| Platform key `win32-x64` | CompilerService.platformKey() | done |
| chmod / exec-bit handling | ensureExecutable() no-ops on win32; index.ts:97 chmod guarded | done |
| Binary lookup + persistence | binDirs(): installationDir → dataDir fallback; syncBinariesToDataDir survives cache wipes (observed on this machine) | done |
| Pinned toolchain downloads | build/checksums.json has `win32-x64` tectonic msvc zip + sha256; download-binaries.mjs extracts zips via Expand-Archive/unzip | done |
| mutool for Windows | no official binaries exist → built from pinned MuPDF source via build/build-mutool.ps1 (MSBuild) in CI | designed, **unverified** |
| Per-OS release artifacts | .github/workflows/release.yml matrix includes windows-latest → win32-x64 .jpl + npm test on each OS | done |
| Temp dirs / spawn hygiene | os.tmpdir() tempRoot(); no `shell: true` anywhere; absolute-path cwds for mutool/tectonic (spaces-safe, array args) | done |
| Missing-binary error path | CompileError kind 'missing-binary' when either exe absent | done |
| Licensing notes | THIRD-PARTY.md covers Tectonic (MIT) + MuPDF (AGPL), source-built mutool | done |

## Phase 1 — Toolchain provisioning (the real work)

1. **Download win32 tectonic** on a Windows box or CI:
   `node build/download-binaries.mjs --platform win32-x64 --force` → src/bin/win32-x64/tectonic.exe.
2. **Build mutool.exe** via `build-mutool.ps1` (MSBuild, pinned MuPDF 1.28.6 source).
   Risk: toolset/SDK version drift on CI runners; pin or document the VS toolset.
3. **PE dependency inspection** (the classic Windows trap): run
   `objdump -p tectonic.exe | grep "DLL Name"` and same for mutool.exe.
   - Rust msvc targets link the VC runtime dynamically unless crt-static.
     If `VCRUNTIME140.dll`/`MSVCP140.dll` appear: either (a) ship those DLLs
     beside the exe (loader searches the exe dir first — works with our
     restricted-PATH spawn), or (b) document "install VC++ 2015-2022 redist".
   - If MSBuild mutool pulls `mupdf.dll`/fz DLLs: place them beside mutool.exe
     and add them to the .jpl bin dir list.
4. **First-run TeX bundle**: verified that tectonic needs its ~44 MB resource
   bundle on first compile (`--only-cached` with an empty cache fails here).
   Windows users therefore need internet ONCE (cache lands in the per-user
   Tectonic cache dir; prewarm() at plugin start does it and toasts on failure).
   Plan: improve the prewarm failure message to say "one-time internet needed";
   optionally add an advanced setting for a bundle URL/path later (out of scope now).

## Phase 2 — Code hardening (small, targeted)

- [ ] Verify the missing-binary CompileError text names the platformKey dir and
      hints at reinstalling the matching .jpl (read message, tweak if terse).
- [ ] Confirm `PATH: this.binDir` spawn env is sufficient on Windows (system
      dirs are always searched by the loader; third-party DLLs sit beside the
      exe) — prove with the Phase-1 dependency list.
- [ ] win32-arm64: no pinned binaries → make sure the error says "unsupported
      architecture" instead of a generic missing-binary message.
- [ ] Grep-audit for any remaining POSIX assumptions (done in Phase 0 table;
      re-run after each change): `process.platform`, path separators, `chmod`.
- [ ] Keep LF line endings in generated TeX (tectonic on Windows reads LF fine).

## Phase 3 — CI: catch runtime issues unit tests miss

- [ ] Add a **toolchain smoke step** to release.yml's build job on every OS:
      compile one trivial diagram through CompilerService (or direct tectonic +
      mutool calls) and assert the PDF/SVG exist. svgToPng.test.ts only exercises
      mutool and skips when binaries are absent; nothing currently spawns
      tectonic in tests — this step closes that gap on windows-latest too.
- [ ] Keep `npm test` before `npm run dist` (already ordered correctly).

## Phase 4 — Real-machine verification (needs a Windows box)

1. Install the win32-x64 .jpl (Tools → Plugins → install from file).
2. Watch debug.log: `onStart: platform=win32 arch=x64`, prewarm OK/failed toast.
3. Open an existing diagram → Apply → rendered picture matches canvas.
4. Export PNG + SVG; round-trip a note (close/reopen Joplin).
5. Offline test after first success: disable network, render again (should work
   from cache), then delete the Tectonic cache and render offline (should toast
   the one-time-internet message, not crash).
Fallback if no machine is available: windows-latest smoke job + a tester install.

## Phase 5 — Docs & distribution

- [ ] README: per-OS .jpl table (linux-x64 / win32-x64 / darwin), one-time
      internet note for the TeX bundle, SmartScreen/AV note for unsigned exes.
- [ ] Release notes template mentioning Windows support + AGPL source-build note.

## Risks

| Risk | Likelihood | Mitigation |
|---|---|---|
| tectonic.exe needs VC redist DLLs | medium | ship DLLs beside exe or document redist (Phase 1.3) |
| MSBuild mutool build breaks on CI SDK updates | medium | pin toolset; smoke job fails loudly before release |
| SmartScreen blocks unsigned .jpl exes | low-med | documented workaround; signing out of scope |
| OneDrive/roaming %APPDATA% redirection slows dataDir bin sync | low | sync is once-per-install; existing fallback logic covers wipes |
| win-arm64 confusion | low | explicit unsupported-arch message (Phase 2) |

## Out of scope (for now)

win32-arm64 binaries, macOS real-machine verification, code signing, shipping a
pre-warmed TeX bundle inside the .jpl.

## Open questions for Çağın

1. Do you have a Windows machine (Win10/11 x64?) to test on, or do we rely on CI?
2. Distribution: GitHub Release per-platform .jpl (already wired) is fine, or do
   you want a single universal .jpl with both binaries (+70 MB)?
3. Is "internet once on first render" acceptable, or should offline-first matter?
