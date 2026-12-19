// TikZ Canvas — the plugin side of the visual diagram editor.
//
// A modal Joplin dialog hosts a webview running `canvasView.js` (see
// src/canvasView.js). The plugin embeds the initial model in the page as
// `window.__TIKZ_INIT__` and reads the edited model back from a hidden form
// field ("canvasState", base64 JSON) when the user clicks Apply. On apply the
// model is turned into TikZ code and the ```tikz block is updated (or a new
// block is inserted at the cursor), then the note is re-rendered.

import joplin from 'api';
import type { ViewHandle } from 'api/types';
import * as path from 'path';
import * as fs from 'fs';
import { generateTikz, parseCanvasModel, CANVAS_LIBRARY, CANVAS_CATEGORIES, LibraryItem, CanvasModel } from './tikzGen';
import type { SvgsLibrary } from './svgLibrary';
import { libraryMeta, loadSvgsLibrary } from './svgLibrary';
import { CompileError } from './CompilerService';
import { routeCanvasMessage } from './canvasMessages';
import { openUndockedCanvas, canUndock, discoveryReason } from './undock';

// Injected into the status bar so the running build is identifiable at a glance.
const BUILD_TAG: string = 'v' + require('./manifest.json').version;

/**
 * The dialog webview has no console access; it posts trace lines over
 * webviewApi.postMessage (see canvasView.js) and we append them to the same
 * debug.log index.ts uses. Never throws.
 */
let debugLogPath: string | null = null;
let debugLogInit: Promise<void> | null = null;
function initDebugLog(): Promise<void> {
	if (!debugLogInit) {
		debugLogInit = (async () => {
			try {
				debugLogPath = path.join(await joplin.plugins.dataDir(), 'debug.log');
			} catch {
				// leave disabled
			}
		})();
	}
	return debugLogInit;
}
function debugLog(msg: string): void {
	try {
		if (debugLogPath) fs.appendFileSync(debugLogPath, `${new Date().toISOString()} ${msg}\n`, 'utf8');
	} catch {
		// logging must never break the dialog
	}
}

/**
 * The dialog handle is created ONCE per plugin session and reused for every
 * open. Joplin's dialog store keeps views alive across `open()` calls (and
 * even across plugin restarts within the same app run), and there is no
 * destroy API — calling `create('tikzCanvas')` a second time throws
 * "View already added or there is already a view with this ID".
 */
let canvasDialog: ViewHandle | null = null;
let canvasBusy = false;

async function ensureCanvasDialog(): Promise<ViewHandle> {
	if (canvasDialog) return canvasDialog;
	const t0 = Date.now(); // v0.8.8: view-creation cost belongs in the log — it
	// is one of the few plugin-side steps between the click and dialogs.open().
	try {
		canvasDialog = await joplin.views.dialogs.create('tikzCanvas');
	} catch (err) {
		// A view with this ID survived a previous plugin session in the same
		// app run. Fall back to a unique ID so we get a fresh, usable dialog.
		console.warn('[tikz] canvas dialog create("tikzCanvas") failed, retrying with unique id:', (err as Error).message);
		canvasDialog = await joplin.views.dialogs.create('tikzCanvas-' + Date.now().toString(36));
	}
	debugLog(`ensureCanvasDialog: created in ${Date.now() - t0}ms`);
	return canvasDialog;
}

/**
 * v0.8.8: pre-create the canvas dialog at plugin start (index.ts warm-up) so
 * the first click on the canvas button never pays view-creation cost. Safe to
 * call any number of times; failures are the caller's to log — this one throws
 * only if Joplin itself refuses both IDs.
 */
export async function warmCanvasDialog(): Promise<void> {
	await ensureCanvasDialog();
}

const CSS = `
/* ---------------------------------------------------------------------------
   Writer-style dark UI (mockup-faithful). The dialog carries its OWN palette
   (self-contained dark theme) instead of Joplin theme variables, so it looks
   identical in every Joplin theme. Canvas glyphs keep their "paper" palette
   (they mirror the compiled TikZ output, which stays light); labels/edges that
   sit directly on the dark canvas are light. Chrome-only — the exported TikZ
   and the compiled note render are untouched.
--------------------------------------------------------------------------- */
:root {
  color-scheme: dark;
  --bg:#1f2227; --panel:#24272d; --toolbar:#212429;
  --border:#34383f; --border-soft:#2e3239;
  --text:#e8eaed; --muted:#9aa0a6; --faint:#6b7078;
  --accent:#7aa2ff; --accent-dim:#3d5a94;
  --hover:#2c3037; --code-bg:#1e2126;
  --btn-bg:#2b2f36; --btn-border:#3a3f47; --btn-text:#dfe3e8;
  --canvas-bg:#191b1f; --ruler-bg:#202329;
}
* { box-sizing:border-box; scrollbar-width:thin; scrollbar-color:rgba(148,155,163,.45) transparent; }
html, body { margin:0; padding:0; width:100%; height:100vh; min-height:0; overflow:hidden; }
/* CRITICAL (real-dialog scroll fix): Joplin injects this HTML via innerHTML
   into #joplin-plugin-content > #joplin-plugin-content-root wrapper divs of
   its UserWebviewIndex host page, whose html is overflow:hidden and whose
   wrappers have AUTO height. Without bounding them, the layout grows past
   the viewport and is silently clipped — panels never overflow internally
   (no scrollbars, no wheel scroll, focus jumps scroll the clipped host with
   no way back). This <style> applies document-wide, so bound the wrappers
   here. Do NOT remove. Inert in standalone/harness contexts (ids absent). */
#joplin-plugin-content-root, #joplin-plugin-content { height:100% !important; min-height:0 !important; }
body { display:flex; flex-direction:column; font-family:"Segoe UI", system-ui, -apple-system, sans-serif; font-size:13px; color:var(--text); background:var(--bg); }
button { font-family:inherit; color:inherit; background:none; border:none; cursor:pointer; }
.icon { width:15px; height:15px; flex:0 0 auto; display:inline-block; vertical-align:-2px; }

/* Visible neutral scrollbars (both themes) */
::-webkit-scrollbar { width:12px; height:12px; }
::-webkit-scrollbar-track { background:rgba(128,128,128,0.12); border-radius:6px; }
::-webkit-scrollbar-thumb { background:rgba(148,155,163,0.45); border-radius:6px; border:2px solid transparent; background-clip:content-box; }
::-webkit-scrollbar-thumb:hover { background:rgba(148,155,163,0.75); background-clip:content-box; border:2px solid transparent; }
::-webkit-scrollbar-thumb:active { background:rgba(148,155,163,0.95); background-clip:content-box; }

/* ---------- menubar (decorative, per mockup) ---------- */
.menubar { height:32px; flex:0 0 auto; background:#1b1e22; border-bottom:1px solid var(--border); display:flex; align-items:center; padding:0 10px; gap:2px; }
.menubar .app { display:flex; align-items:center; gap:7px; font-weight:600; font-size:12.5px; margin-right:14px; color:#dfe3e8; }
.menubar .app .dot { width:10px; height:10px; border-radius:3px; background:linear-gradient(135deg,#7aa2ff,#4a6fd6); }
.menubar .app svg { display:block; flex:0 0 auto; }
/* Single layout root: the flex column must hang off OUR element, because
   Joplin may inject this HTML as a fragment into its dialog container (the
   <body> tag is then dropped by the parser and body rules never apply to us).
   Works either way: as body's only flex child, or at 100% of its container. */
#tkzRoot { display:flex; flex-direction:column; flex:1 1 auto; min-height:0; height:100%; }
.menu-item { padding:5px 9px; border-radius:5px; color:#c9cdd3; font-size:12.5px; cursor:default; }
.menu-item:hover { background:var(--hover); color:#fff; }

/* ---------- banner ---------- */
#banner { flex:0 0 auto; background:var(--toolbar); padding:6px 10px; color:var(--muted); font-size:12px; border-bottom:1px solid var(--border-soft); }
#banner:empty { display:none; }
#banner.warn { background:#4a2c2a; color:#ffb4ab; }
#banner button { margin-left:6px; border:1px solid var(--btn-border); background:var(--btn-bg); color:var(--accent); border-radius:4px; padding:1px 8px; cursor:pointer; font-size:12px; }

/* ---------- toolbars (two rows) ---------- */
.toolbar { display:flex; align-items:center; gap:6px; padding:6px 10px; background:var(--toolbar); border-bottom:1px solid var(--border); flex:0 0 auto; overflow-x:auto; scrollbar-width:thin; }
/* Icon-only mode (v0.3.12): hides tool labels so the row compacts on narrow
   windows; the horizontal scroll above is the safety net when it still overflows. */
.toolbar.icon-only .tbtn-lb { display:none; }
/* Keyboard focus ring (v0.3.13) — visible only for keyboard navigation. */
.tbtn:focus-visible, .fig-tab:focus-visible, .dd-toggle:focus-visible, .color-opt:focus-visible { outline:2px solid var(--accent); outline-offset:1px; }
.color-opt.kbd { outline:1px solid var(--accent); }
/* Canvas settings dialog (v0.3.14) — File ▸ Canvas settings… */
.settings-body { margin-top:12px; display:flex; flex-direction:column; gap:9px; }
.set-row { display:flex; align-items:center; gap:8px; font-size:12.5px; color:var(--text); cursor:pointer; }
.set-row input { accent-color:var(--accent); width:14px; height:14px; cursor:pointer; }
.set-group { margin:12px 0 6px; font-size:11px; font-weight:700; letter-spacing:.06em; text-transform:uppercase; opacity:.65; }
.toolbar .sep, .sep { width:1px; height:24px; background:var(--border); margin:0 5px; flex:0 0 auto; }
.toolbar .spacer, .spacer { flex:1 1 auto; }
.tbtn { display:inline-flex; align-items:center; gap:6px; padding:6px 9px; border-radius:6px; background:var(--btn-bg); border:1px solid var(--btn-border); color:var(--btn-text); font-size:12.5px; white-space:nowrap; cursor:pointer; transition:background .1s ease,border-color .1s ease; }
.tbtn:hover:not(.active):not(.primary):not(:disabled) { background:#343943; border-color:#454b55; }
.tbtn.active { background:var(--accent-dim); border-color:#5a7cc0; color:#eaf1ff; box-shadow:inset 0 -2px 0 var(--accent); }
/* Sticky active-tool underline (v0.3.10): the inset accent bar stays visible
   even when the button loses hover, so the current tool is readable at a glance. */
.tbtn.ghost { background:transparent; border-color:transparent; color:#c9cdd3; }
.tbtn.ghost:hover:not(.active):not(:disabled) { background:var(--hover); border-color:var(--border); }
.tbtn.primary { background:var(--accent); border-color:#8fb0ff; color:#10141c; font-weight:600; }
.tbtn.primary:hover { filter:brightness(1.08); }
.tbtn:disabled { opacity:.38; cursor:not-allowed; }
.tbtn.icon-only { padding:6px; }
.zoom-readout { min-width:52px; text-align:center; color:#c9cdd3; font-variant-numeric:tabular-nums; font-size:12.5px; }
.dd { position:relative; display:inline-flex; }
.dd select { appearance:none; -webkit-appearance:none; background:var(--btn-bg); border:1px solid var(--btn-border); color:var(--text); border-radius:6px; padding:6px 26px 6px 10px; font-size:12.5px; cursor:pointer; outline:none; max-width:190px; }
.dd select:hover:not(:disabled) { border-color:#4a515c; }
.dd select:disabled { opacity:.38; cursor:not-allowed; }
.dd::after { content:"▾"; position:absolute; right:9px; top:50%; transform:translateY(-54%); font-size:10px; color:var(--muted); pointer-events:none; }
.color-btn { display:inline-flex; align-items:center; gap:7px; padding:5px 8px; border-radius:6px; background:var(--btn-bg); border:1px solid var(--btn-border); }
.color-btn.inert { opacity:.55; }
.color-btn .swatch { width:16px; height:16px; border-radius:4px; border:1px solid rgba(255,255,255,.25); flex:0 0 auto; }
.color-btn .hex { font-size:11px; color:var(--muted); font-variant-numeric:tabular-nums; }
.color-btn select { appearance:none; -webkit-appearance:none; background:transparent; border:none; color:var(--text); font-size:11.5px; cursor:pointer; outline:none; max-width:96px; padding:0 2px; }

/* ---------- figure tabs (phase 8c — kept ABOVE the toolbars) ---------- */
#figureTabs { flex:0 0 auto; display:flex; align-items:center; gap:4px; padding:4px 10px 0; background:var(--bg); overflow-x:auto; overscroll-behavior:contain; }
#figureTabs:empty { display:none; }
.fig-tab, .fig-add { border:1px solid var(--btn-border); background:var(--btn-bg); color:var(--btn-text); border-radius:6px 6px 0 0; padding:3px 10px; cursor:pointer; font-size:12px; }
.fig-tab:hover:not(.active) { background:#343943; }
.fig-tab.active { background:var(--accent-dim); border-color:#5a7cc0; color:#eaf1ff; font-weight:600; }
.fig-add { min-width:26px; }
/* Figure-tab close button + inline rename (v0.3.9) */
.fig-tab { display:inline-flex; align-items:center; gap:4px; }
.fig-close { margin-left:2px; padding:0 3px; border-radius:4px; color:var(--muted); font-size:11px; line-height:1.5; opacity:.65; cursor:pointer; }
.fig-close:hover { background:#3a2c2e; color:#ff8f85; opacity:1; }
.fig-rename { width:96px; border:1px solid var(--accent); border-radius:4px; background:var(--btn-bg); color:var(--text); font-size:12px; padding:1px 4px; outline:none; }

/* Custom colour dropdown (v0.3.9) — replaces the native <select>, whose popup
   is drawn by the OS/webview chrome: on some platforms it comes back white with
   washed-out labels, which made the named TikZ colours unreadable. The popup
   uses the dialog's own dark palette + real colour chips, identical everywhere. */
.dd-toggle { display:inline-flex; align-items:center; gap:6px; border:none; background:transparent; color:var(--text); font-size:11.5px; cursor:pointer; padding:0 2px; max-width:96px; }
.color-pop { position:fixed; z-index:90; min-width:150px; background:var(--panel); border:1px solid var(--btn-border); border-radius:8px; box-shadow:0 10px 26px rgba(0,0,0,.55); padding:5px; }
.color-pop[hidden] { display:none; }
.color-opt { display:flex; align-items:center; gap:8px; width:100%; text-align:left; padding:5px 8px; border-radius:5px; color:var(--text); font-size:12px; cursor:pointer; border:none; background:none; white-space:nowrap; }
.color-opt:hover { background:var(--accent-dim); color:#eaf1ff; }
.color-opt.current { outline:1px solid var(--accent); }
.co-chip { width:14px; height:14px; border-radius:4px; border:1px solid rgba(255,255,255,.3); flex:0 0 auto; }
/* v0.8.5: the custom-hex row carries a native colour swatch instead of a chip */
.color-custom { cursor:default; }
.color-custom input[type=color] { width:22px; height:16px; padding:0; border:1px solid rgba(255,255,255,.3); border-radius:4px; background:none; cursor:pointer; flex:0 0 auto; }

/* Tool-button icon slot — unified monochrome SVG glyphs (v0.3.9). Emoji render
   with different metrics/colours per OS (Segoe UI Emoji vs Noto vs Apple Color),
   which is what made the tool row look uneven across platforms. */
.tbtn-ic { display:inline-flex; align-items:center; justify-content:center; width:14px; height:14px; flex:0 0 auto; }
.tbtn-ic svg { width:14px; height:14px; display:block; }

/* Tab-close confirmation — an in-dialog modal, because window.confirm() is
   blocked/ugly inside Joplin's injected webview (and platform-dependent). */
#tabConfirm { position:absolute; inset:0; z-index:80; background:rgba(10,12,15,.66); display:flex; align-items:center; justify-content:center; }
#tabConfirm[hidden] { display:none; }
.confirm-panel { width:min(380px, 90%); background:var(--panel); border:1px solid var(--btn-border); border-radius:10px; box-shadow:0 12px 30px rgba(0,0,0,.55); padding:16px 18px 14px; }
.confirm-msg { font-size:13px; font-weight:600; color:var(--text); }
.confirm-sub { margin-top:6px; font-size:12px; color:var(--muted); line-height:1.5; }
.confirm-actions { display:flex; justify-content:flex-end; gap:8px; margin-top:14px; }
.tbtn.danger { background:#8f3a35; border-color:#b0554e; color:#ffe9e7; font-weight:600; }
.tbtn.danger:hover { filter:brightness(1.12); }

/* ---------- main layout ---------- */
#main { flex:1 1 auto; min-height:0; display:flex; }
.panel { flex:0 0 auto; display:flex; flex-direction:column; min-height:0; background:var(--panel); }
#leftPanel { width:360px; border-right:1px solid var(--border); }
#rightPanel { width:300px; border-left:1px solid var(--border); }
.panel.collapsed { width:30px; }
/* ID selectors (#leftPanel/#rightPanel width) outrank .panel.collapsed —
   the collapsed width must be re-declared at ID specificity (a plain
   .panel.collapsed{width} silently loses and the strip never shrinks). */
#leftPanel.collapsed, #rightPanel.collapsed { width:30px; }
.panel.collapsed .panel-body { display:none; }
.panel-header { flex:0 0 auto; height:38px; display:flex; align-items:center; justify-content:space-between; padding:0 12px; border-bottom:1px solid var(--border-soft); font-size:12.5px; font-weight:600; }
.panel.collapsed .panel-header { justify-content:center; padding:5px 0; border-bottom:none; height:auto; }
.panel.collapsed .panel-title { display:none; }
.panel.collapsed .rp-tabs { display:none; }
.panel.collapsed .lib-head-tools #libImportBtn { display:none; }
.panel-toggle { border:none; background:transparent; color:var(--muted); cursor:pointer; font-size:12px; padding:2px 4px; border-radius:4px; }
.panel-toggle:hover { color:#fff; background:var(--hover); }
.panel-body { flex:1 1 auto; min-height:0; display:flex; flex-direction:column; overflow:hidden; }
.lib-head-tools { display:flex; align-items:center; gap:2px; }
#libImportBtn { border:none; background:transparent; color:var(--accent); cursor:pointer; font-size:10.5px; padding:2px 6px; border-radius:4px; }
#libImportBtn:hover { color:#eaf1ff; background:var(--hover); }

/* ---------- right panel tabs ---------- */
.rp-tabs { display:flex; }
.rp-tab { border:none; background:transparent; color:var(--muted); cursor:pointer; font-size:12.5px; font-weight:600; padding:2px 2px 8px; margin-right:16px; border-bottom:2px solid transparent; }
.rp-tab:hover { color:#fff; }
.rp-tab.active { color:#fff; border-bottom-color:var(--accent); }

/* ---------- library ---------- */
.section-title { padding:8px 12px 4px; font-size:10.5px; text-transform:uppercase; letter-spacing:.14em; color:var(--faint); }
#libraryWrap { flex:1 1 auto; min-height:0; overflow-y:auto; overscroll-behavior:contain; padding-bottom:14px; }
/* minmax(0,1fr): plain 1fr inflates a column to a long label's min-content
   (imported icon names are long) — cards then effectively stack one per row. */
.lib-grid { display:grid; grid-template-columns:repeat(2, minmax(0,1fr)); gap:9px; padding:6px 12px; }
.lib-grid[hidden] { display:none; }
.lib-card { background:#2a2e35; border:1px solid #363b43; border-radius:8px; padding:8px 6px 7px; cursor:grab; transition:border-color .12s ease, background .12s ease; }
.lib-card:hover { border-color:#4a5160; background:#2f343d; }
.lib-card:active { cursor:grabbing; }
.lib-head { display:flex; align-items:center; gap:5px; font-size:11.5px; color:#b9bec6; }
/* Mini glyphs are drawn with dark ink (#222) for light surfaces — invert them
   for the dark card (hue-rotate keeps the pastel shape fills recognizable). */
.lib-head svg { filter:invert(1) hue-rotate(180deg); opacity:.9; }
.lib-name { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.lib-preview { margin-top:5px; height:44px; display:flex; align-items:center; justify-content:center; overflow:hidden; border-radius:6px; background:#eef0f3; }
/* Natural aspect, centred on both axes: stretching to 100%/100% distorted
   the thumbnails and left the icon off-centre inside the light box. */
.lib-preview svg { max-width:100%; max-height:100%; width:auto; height:auto; display:block; margin:auto; }
.lib-preview img { max-width:100%; max-height:40px; width:auto; height:auto; display:block; }
/* Imported SVGs are usually light-on-dark art (user icon sets) — no light chip. */
.lib-imported-section .lib-preview { background:transparent; }
.lib-noprev { font-size:10px; color:#8a8f98; font-style:italic; }
.lib-pending { display:block; width:100%; height:100%; min-height:44px; border-radius:6px; background:linear-gradient(100deg, #23262c 40%, #2a2e35 50%, #23262c 60%); background-size:200% 100%; animation:tkzShimmer 1.2s ease-in-out infinite; }
@keyframes tkzShimmer { 0% { background-position:130% 0; } 100% { background-position:-30% 0; } }
.lib-sub { font-size:8.5px; color:var(--faint); letter-spacing:.06em; text-transform:uppercase; text-align:center; margin-top:2px; }

/* Imported-section title = collapse toggle; ✎ = rename */
.lib-imported-section .section-title.lib-section-title { display:flex; align-items:center; justify-content:space-between; gap:6px; padding-right:12px; }
.lib-section-title { cursor:pointer; user-select:none; }
.lib-section-title:hover .lib-section-name { color:var(--text); }
.lib-section-title-left { display:flex; align-items:center; gap:6px; min-width:0; }
.lib-caret { flex:0 0 auto; font-size:8px; color:var(--muted); }
.lib-section-name { font-weight:600; color:var(--muted); min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
/* Default library categories collapse like the imported-library sections. */
.lib-section > .section-title.lib-collapsible { cursor:pointer; user-select:none; display:flex; align-items:center; gap:5px; }
.lib-section > .section-title.lib-collapsible::before { content:"▾"; font-size:9px; color:var(--muted); }
.lib-section.collapsed > .section-title.lib-collapsible::before { content:"▸"; }
.lib-section.collapsed .lib-grid { display:none; }
/* Native colour pickers styled as format-row swatches. */
.swatch-input { width:26px; height:20px; padding:0 1px; border:1px solid var(--btn-border); border-radius:4px; background:none; cursor:pointer; }
.lib-rename { border:none; background:transparent; cursor:pointer; color:var(--muted); font-size:10px; padding:1px 5px; border-radius:4px; }
.lib-rename:hover { color:#fff; background:var(--hover); }
.lib-rename[hidden] { display:none; }
.lib-rename-input { flex:1 1 auto; min-width:60px; border:1px solid var(--btn-border); border-radius:4px; padding:1px 6px; font-size:11px; background:var(--btn-bg); color:var(--text); }
.lib-rename-input:focus { outline:1px solid var(--accent); }

/* ---------- import bar (phase 9) ---------- */
#libImportBar { padding:8px 10px; border-bottom:1px solid var(--border-soft); display:flex; flex-direction:column; gap:6px; background:var(--toolbar); }
#libImportBar[hidden] { display:none; }
.import-hint { font-size:11px; color:var(--muted); min-height:14px; }
.import-hint.err { color:#ff8f85; }
.import-row { display:flex; align-items:center; gap:6px; flex-wrap:wrap; }
#importNameInput { flex:1 1 130px; min-width:100px; border:1px solid var(--btn-border); border-radius:6px; padding:5px 8px; font-size:12px; background:var(--btn-bg); color:var(--text); }
#importNameInput:focus { outline:1px solid var(--accent); }
.import-row .mini-btn { border:1px solid var(--btn-border); background:var(--btn-bg); color:var(--btn-text); border-radius:6px; padding:5px 9px; cursor:pointer; font-size:11.5px; white-space:nowrap; }
.import-row .mini-btn:hover:not(:disabled) { background:#343943; border-color:#454b55; }
.import-row .mini-btn:disabled { opacity:.38; cursor:default; }

/* ---------- source panel ---------- */
#sourceView { flex:1 1 auto; min-height:0; overflow:auto; overscroll-behavior:contain; background:var(--code-bg); padding:10px 0 12px; font-family:"Cascadia Code", Consolas, "SF Mono", monospace; font-size:12.5px; line-height:1.65; user-select:text; }
.srcline { display:flex; white-space:pre; }
.srcline .ln { flex:0 0 38px; padding-right:12px; text-align:right; color:#4b5058; user-select:none; }
.srcline .lc { flex:1 1 auto; padding-right:10px; white-space:pre-wrap; overflow-wrap:anywhere; color:#c9cdd3; }
.tk-cmd { color:#6cb6ff; }
.tk-num { color:#d19a66; }
.tk-com { color:#6a737d; font-style:italic; }
.source-empty { flex:1 1 auto; display:flex; align-items:center; justify-content:center; text-align:center; color:var(--faint); font-size:12px; font-style:italic; padding:0 20px; user-select:none; }
#srcEditBtn, #srcCopyBtn { border:none; background:transparent; color:var(--muted); cursor:pointer; font-size:12px; padding:2px 6px; border-radius:4px; }
#srcCopyBtn:hover, #srcEditBtn:hover { color:#fff; background:var(--hover); }
#sourceEdit { flex:1 1 auto; min-height:0; resize:none; border:none; outline:none; padding:10px 12px; background:var(--code-bg); color:var(--text); font-family:"Cascadia Code", Consolas, "SF Mono", monospace; font-size:12.5px; line-height:1.65; }

/* ---------- canvas ---------- */
#canvasWrap { flex:1 1 auto; min-width:0; position:relative; overflow:hidden; background:var(--canvas-bg); }
#canvas { display:block; width:100%; height:100%; background:var(--canvas-bg); }
#canvas.crosshair { cursor:crosshair; }
#canvas.pan-ready { cursor:grab; }
#canvas.panning { cursor:grabbing; }
#rulerTop { position:absolute; top:0; left:24px; right:0; height:24px; pointer-events:none; z-index:5; background:var(--ruler-bg); border-bottom:1px solid var(--border); }
#rulerLeft { position:absolute; top:24px; left:0; bottom:0; width:24px; pointer-events:none; z-index:5; background:var(--ruler-bg); border-right:1px solid var(--border); }
#rulerCorner { position:absolute; top:0; left:0; width:24px; height:24px; z-index:6; pointer-events:none; background:var(--ruler-bg); border-right:1px solid var(--border); border-bottom:1px solid var(--border); display:flex; align-items:center; justify-content:center; font-size:8px; color:var(--muted); }
.ruler-tick { stroke:#5c636e; stroke-width:0.7; }
.ruler-num { font-size:8.5px; fill:#9aa0a6; font-family:"Segoe UI", system-ui, sans-serif; stroke:none; }
.grid { stroke:rgba(255,255,255,.07); stroke-width:1; pointer-events:none; }
.grid-axis { stroke:rgba(255,255,255,.22); stroke-width:1; pointer-events:none; }
#emptyState { position:absolute; left:24px; top:24px; right:0; bottom:0; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:8px; pointer-events:none; z-index:4; color:var(--faint); font-size:14px; text-align:center; }
#emptyState .sub { font-size:12px; opacity:.85; }

/* Canvas glyphs: "paper" palette (mirrors the compiled TikZ output — the
   note render stays light). Details that sit ON the dark canvas are light. */
.glyph-arrowhead { fill:#e8eaed; stroke:none; pointer-events:none; }
.glyph-arrowhead-w { fill:#fff; stroke:none; pointer-events:none; }
.connect-preview { stroke:var(--accent) !important; stroke-dasharray:5 4; pointer-events:none; }
.edge-line { stroke:#e8eaed; stroke-width:1.6; fill:none; pointer-events:none; }
.edge-hit { stroke:transparent; stroke-width:14; fill:none; cursor:pointer; }
.edge-dashed .edge-line { stroke-dasharray:6 4; }
.edge-dashdot .edge-line { stroke-dasharray:9 3 2 3; }
/* Dotted (v0.8.4): near-zero dashes + round caps read as dots — the export's
   TikZ dotted pattern does the same regardless of the cap-style setting. */
.edge-dotted .edge-line { stroke-dasharray:0.1 5; stroke-linecap:round; }
/* Graphic Styles (v0.8.4) stroked arrow tips — open (V, TikZ To) and
   bar (perpendicular, TikZ Bar). Filled variants reuse .glyph-arrowhead. */
.gs-head-open { fill:none; stroke:#e8eaed; stroke-width:1.7; pointer-events:none; }
.gs-head-bar { fill:none; stroke:#e8eaed; stroke-width:2.2; pointer-events:none; }
/* Both endpoints in the current node selection → the edge follows it on
   move/delete, so show it as part of the selection (user colours paint
   inline and still win). Listed BEFORE .edge.selected so an explicitly
   selected edge keeps its orange highlight. */
.edge.edge-linked .edge-line { stroke:var(--accent); stroke-width:2; }
.edge.selected .edge-line { stroke:#e67e22; stroke-width:2.4; }
.edge-label { fill:#9aa0a6; font-size:9px; pointer-events:none; text-anchor:middle; }
.node .glyph-fg, .node .glyph-fg-thin, .node .glyph-dot, .node .glyph-thin { stroke:#333; }
.node .glyph-fg { stroke-width:1.6; pointer-events:none; }
.node .glyph-fg-thin { stroke-width:1.2; pointer-events:none; }
.node .glyph-thin { stroke-width:0.8; pointer-events:none; }
.node .glyph-dot { fill:#333; stroke:none; pointer-events:none; }
.node .glyph-dashed { stroke-dasharray:5 3; }
.node-label { fill:#e8eaed; font-size:11px; text-anchor:middle; stroke:none; }
.node-label.node-math { fill:#e8c46a; font-family:Consolas, "Cascadia Code", monospace; }
.node-label.label-sans { font-family:"Segoe UI", system-ui, sans-serif; }
.node-label.label-serif { font-family:Georgia, "Times New Roman", serif; }
.node-label.label-mono { font-family:Consolas, "Cascadia Code", monospace; }
.math-overlay { position:absolute; color:#e8eaed; font-size:14px; transform:translate(-50%,-50%); white-space:nowrap; text-shadow:0 1px 2px rgba(0,0,0,.6); }
.math-hit { fill:transparent; pointer-events:all; }
.node-label.on-paper { fill:#2b2f36; }
.fill-router { fill:#e0e0ff; stroke:#222; stroke-width:1.4; }
.fill-switch { fill:#e0ffe0; stroke:#222; stroke-width:1.4; }
.fill-fw { fill:#ffe6e6; stroke:#222; stroke-width:1.4; }
.fill-server { fill:#ffecd9; stroke:#222; stroke-width:1.4; }
.fill-host { fill:#ebebff; stroke:#222; stroke-width:1.4; }
.fill-cloud { fill:#f0f0f0; stroke:#222; stroke-width:1.4; }
.fill-box { fill:#f6ebfb; stroke:#222; stroke-width:1.4; }
.fill-basic { fill:#f5f5f5; stroke:#222; stroke-width:1.4; }
.glyph-hitline { stroke:transparent; stroke-width:8; fill:none; }
.glyph-hitbox { fill:transparent; stroke:none; }
.glyph-text-empty { fill:none; stroke:var(--faint); stroke-width:1; stroke-dasharray:3 3; pointer-events:none; }
.glyph-textbox { fill:none; stroke:var(--faint); stroke-width:1; stroke-dasharray:4 3; pointer-events:none; }
.glyph-silhouette { fill:#3a3f47; stroke:none; }
.glyph-fg-w { stroke:#fff; stroke-width:1.1; fill:none; pointer-events:none; }
.glyph-brick { stroke:#222; stroke-width:0.8; fill:none; pointer-events:none; }
.glyph-whitebody { fill:#fff; stroke:#222; stroke-width:1.4; }
/* AP wifi arcs + dot (v0.4.0): silhouette-family marks OUTSIDE the body — a
   lighter gray so they read on the dark canvas (the export draws them black
   on paper, where white would vanish). */
.glyph-arc { stroke:#8b93a1; stroke-width:2; fill:none; pointer-events:none; }
.glyph-arc-dot { fill:#8b93a1; stroke:none; pointer-events:none; }
/* Axis letters on the Physics 'axes' glyph (x/y) — same grey as the arcs. */
.glyph-arc-text { fill:#8b93a1; stroke:none; font-size:8px; text-anchor:middle; pointer-events:none; }
.image-missing { fill:#ff8f85; font-size:10px; text-anchor:middle; }
.glyph-missingbox { fill:none; stroke:#ff8f85; stroke-width:1; stroke-dasharray:4 3; }
/* No !important here: the style controls only work WHILE a node is selected,
   so an important declaration would beat every user fill/stroke/width inline
   override (probe20 caught exactly this — "stroke colour does nothing").
   Specificity (0,2,0) still beats the base .glyph-body/.fill-basic classes,
   so unstyled nodes keep their orange selection highlight. */
.node.selected .glyph-body { stroke:#e67e22; stroke-width:2.4; }
.node.edge-source .glyph-body { stroke:#27ae60; stroke-width:2.2; }
.sel-box { fill:none; stroke:var(--accent); stroke-width:1.2; stroke-dasharray:4 3; pointer-events:none; }
/* Rubber band of the marquee selection (v0.7.4) — screen-space rect on the
   overlay layer, live-updated during the drag. */
.marquee-band { fill:rgba(122,162,255,0.10); stroke:var(--accent); stroke-width:1; stroke-dasharray:4 3; pointer-events:none; }
.sel-handle { fill:#fff; stroke:var(--accent); stroke-width:1.2; }
.sel-rot-line { stroke:var(--accent); stroke-width:1; pointer-events:none; }
.sel-rot { fill:#fff; stroke:var(--accent); stroke-width:1.2; cursor:grab; }
.sel-rot-arrow { fill:var(--accent); stroke:none; font-size:7px; pointer-events:none; }
/* Vertex-editing handles for drawn strokes (v0.4.0): endpoints = squares,
   curve control points = circles, arms = dashed lines back to the endpoint.
   Same screen-space overlay layer as .sel-handle → constant size at any zoom. */
.sel-vtx { fill:#fff; stroke:var(--accent); stroke-width:1.2; }
.sel-ctrl { fill:#fff; stroke:var(--accent); stroke-width:1.4; }
.sel-arm { stroke:var(--accent); stroke-width:1; stroke-dasharray:3 2; opacity:0.75; pointer-events:none; }
/* PowerPoint-style smart guides while a move snaps onto another element. */
.snap-guide { stroke:#f472b6; stroke-width:1; pointer-events:none; }
/* Stroke-endpoint snap markers (v0.8.0): open rings on every attachable end
   while drawing; the end currently snapped fills in. */
.snap-dot { fill:none; stroke:#f472b6; stroke-width:1.6; pointer-events:none; }
/* Right-click selection menu (v0.8.0): Group / Ungroup / Clone / Export. */
.ctx-menu { position:absolute; z-index:60; background:var(--btn-bg); border:1px solid var(--btn-border); border-radius:6px; padding:4px; display:flex; flex-direction:column; gap:2px; min-width:110px; box-shadow:0 4px 14px rgba(0,0,0,.45); }
/* Split-caret on the Link tool button (v0.8.1): one connector control — the
   main face arms the tool, the caret picks the stroke pattern for new links.
   Attached to the button (no gap) so it reads as ONE control, like a split
   button in every other editor. */
/* v0.8.2: the split box stretches both faces to one height — the caret used
   to come out shorter than the Link button (padding-only height). */
.split-btn { display:inline-flex; align-items:stretch; flex:0 0 auto; }
.tbtn-caret { margin-left:-1px; padding:0 5px; border-top-left-radius:0; border-bottom-left-radius:0; min-width:20px; height:auto; }
.tbtn-caret.open { background:var(--btn-hover, rgba(255,255,255,.08)); }
/* The pattern popup under the caret — fixed-positioned (viewport coords),
   same visual language as the right-click menu. */
#linkStylePop { position:fixed; z-index:70; background:var(--btn-bg); border:1px solid var(--btn-border); border-radius:6px; padding:4px; display:flex; flex-direction:column; gap:2px; min-width:130px; max-width:230px; box-shadow:0 6px 18px rgba(0,0,0,.5); }
/* v0.8.6 gallery: pattern chips over a 4×3 routing × arrowhead icon grid. */
.ls-pat-row { display:flex; gap:2px; flex-wrap:wrap; padding:2px 2px 5px; border-bottom:1px solid var(--border-soft); margin-bottom:4px; }
.ls-pat-row .ls-chip.on { background:var(--hover); color:#fff; }
.ls-grid { display:grid; grid-template-columns:repeat(3, 1fr); gap:2px; }
.ls-preset { display:flex; align-items:center; justify-content:center; padding:4px 6px; border:none; background:transparent; color:var(--text); border-radius:5px; cursor:pointer; }
.ls-preset:hover { background:var(--hover); }
.ls-preset.on { background:#2d4a63; outline:1px solid var(--accent); }
/* Library removal (v0.8.6): ✕ beside the ✎, and its confirm card. */
.lib-remove:hover { color:#ff8f85 !important; background:var(--hover); }
#libConfirm { position:fixed; inset:0; z-index:90; background:rgba(0,0,0,.45); display:flex; align-items:center; justify-content:center; }
.tkz-confirm-card { width:min(380px, 90vw); background:var(--btn-bg); border:1px solid var(--btn-border); border-radius:8px; padding:14px 16px; box-shadow:0 10px 30px rgba(0,0,0,.5); }
.tkz-confirm-title { font-size:13px; font-weight:600; margin-bottom:6px; color:var(--text); }
.tkz-confirm-body { font-size:12px; color:var(--muted); line-height:1.5; margin-bottom:12px; }
.tkz-confirm-row { display:flex; justify-content:flex-end; gap:8px; }
.tkz-confirm-row .mini-btn { border:1px solid var(--btn-border); background:var(--btn-bg); color:var(--btn-text); border-radius:6px; padding:5px 10px; cursor:pointer; font-size:11.5px; }
.tkz-confirm-row .mini-btn:hover { background:#343943; }
.tkz-confirm-row .mini-btn.danger { background:#7a2e2a; border-color:#93403b; color:#ffd7d4; }
.tkz-confirm-row .mini-btn.danger:hover { background:#8d3531; }
#linkStylePop[hidden] { display:none; }
#linkStylePop .ctx-item.on { color:var(--accent); }
.ctx-item { background:none; border:none; color:var(--text); font:inherit; text-align:left; padding:5px 9px; border-radius:4px; cursor:pointer; }
.ctx-item:hover { background:var(--btn-hover, rgba(255,255,255,.08)); }
.snap-dot.snap-dot-active { fill:#f472b6; }
.label-input { position:absolute; border:1px solid var(--btn-border); border-radius:4px; font-size:12px; padding:2px 5px; z-index:10; background:var(--btn-bg); color:var(--text); outline:none; }
.label-input:focus { border-color:var(--accent); }
textarea.label-input { resize:none; line-height:1.4; font-family:inherit; white-space:pre; }
/* In-place text-box editing: transparent over the canvas copy (which is hidden
   while editing), dashed accent frame mirrors the box, centred like the export. */
.label-input.inline-edit { background:transparent; border:1px dashed var(--accent); color:var(--text); text-align:center;
  box-sizing:border-box; padding:0; white-space:pre-wrap; overflow-wrap:break-word; }

/* ---------- inspector ---------- */
#inspectorBody { flex:1 1 auto; min-height:0; padding:2px 0 12px; overflow:auto; overscroll-behavior:contain; }
#inspectorBody[hidden] { display:none; }
.insp-row { display:flex; justify-content:space-between; gap:10px; padding:5px 12px; border-bottom:1px dotted var(--border-soft); font-size:12px; }
.insp-k { color:var(--muted); }
.insp-v { text-align:right; word-break:break-all; }
.insp-empty { color:var(--faint); font-style:italic; padding:8px 12px; }
.insp-section { padding:9px 12px 3px; font-size:10.5px; text-transform:uppercase; letter-spacing:.14em; color:var(--faint); }
.insp-form { display:grid; grid-template-columns:auto 1fr; gap:8px; padding:5px 10px; align-items:center; }
.insp-form label { font-size:11px; color:var(--muted); }
.insp-form input, .insp-form select { width:100%; box-sizing:border-box; font-size:12px; padding:3px 6px; border:1px solid var(--btn-border); border-radius:5px; background:var(--btn-bg); color:var(--text); }
.insp-form input:focus, .insp-form select:focus { outline:1px solid var(--accent); }
.insp-form select { cursor:pointer; }
#inspSnippet { width:calc(100% - 20px); margin:4px 10px; min-height:110px; resize:vertical; box-sizing:border-box; font-family:"Cascadia Code", Consolas, monospace; font-size:11px; line-height:1.45; padding:5px 7px; border:1px solid var(--btn-border); border-radius:5px; background:var(--code-bg); color:var(--text); }
.insp-note { padding:0 12px; font-size:10px; color:var(--faint); font-style:italic; }
.insp-actions { display:flex; gap:8px; padding:9px 10px; }
.insp-actions button { display:inline-flex; align-items:center; gap:6px; border:1px solid var(--btn-border); background:var(--btn-bg); color:var(--btn-text); border-radius:6px; padding:4px 11px; cursor:pointer; font-size:12px; }
.insp-actions button:hover { border-color:var(--accent); }
#inspDelete:hover { border-color:#ff8f85; color:#ff8f85; }

/* ---------- library search (phase 10) ---------- */
#libSearchRow { flex:0 0 auto; padding:7px 10px; border-bottom:1px solid var(--border-soft); }
#libSearch { width:100%; box-sizing:border-box; background:var(--btn-bg); border:1px solid var(--btn-border); border-radius:6px; padding:5px 10px; color:var(--text); font-size:12px; outline:none; }
#libSearch:focus { border-color:var(--accent); }
#libSearch::placeholder { color:var(--faint); }
/* Filter results: cards/sections that don't match the search */
.filtered-out { display:none !important; }

/* ---------- menubar dropdown menus (phase 10) ---------- */
.menubar .spacer { flex:1 1 auto; }
.menu-item.open { background:var(--accent-dim); color:#fff; }
#menuLayer { position:absolute; z-index:60; min-width:240px; background:var(--panel); border:1px solid var(--btn-border); border-radius:8px; box-shadow:0 10px 26px rgba(0,0,0,.55); padding:5px; }
#menuLayer[hidden] { display:none; }
.menu-entry { display:flex; width:100%; text-align:left; align-items:center; gap:8px; padding:7px 10px; border-radius:5px; color:var(--text); font-size:12.5px; cursor:pointer; border:none; background:none; white-space:nowrap; }
.menu-entry:hover { background:var(--accent-dim); color:#eaf1ff; }
.menu-entry .mk { margin-left:auto; padding-left:14px; color:var(--faint); font-size:11px; }
.menu-entry:hover .mk { color:#c9d8ff; }
.menu-entry.sub { padding-left:24px; }
.menu-entry .arrow { margin-left:auto; color:var(--faint); font-size:10px; }
.menu-sep { height:1px; background:var(--border-soft); margin:5px 6px; }
.menu-sub[hidden] { display:none; }

/* ---------- help overlay (phase 10) ---------- */
#helpOverlay { position:absolute; inset:0; z-index:70; background:rgba(10,12,15,.66); display:flex; align-items:center; justify-content:center; }
#helpOverlay[hidden] { display:none; }
.help-panel { width:min(720px, 92%); max-height:84%; display:flex; flex-direction:column; background:var(--panel); border:1px solid var(--btn-border); border-radius:10px; box-shadow:0 12px 30px rgba(0,0,0,.55); }
.help-head { display:flex; align-items:center; justify-content:space-between; padding:10px 14px; border-bottom:1px solid var(--border-soft); font-weight:600; font-size:13px; }
#helpCloseBtn { color:var(--muted); font-size:13px; padding:2px 8px; border-radius:4px; }
#helpCloseBtn:hover { color:#fff; background:var(--hover); }
.help-body { overflow:auto; overscroll-behavior:contain; padding:2px 18px 16px; font-size:12.5px; line-height:1.55; }
.help-article h3 { font-size:13px; color:var(--accent); margin:16px 0 6px; }
.help-article p, .help-article li { color:#c9cdd3; margin:4px 0; }
.help-article ul { padding-left:18px; margin:6px 0; }
.help-article b { color:var(--text); }
.help-article kbd { background:var(--btn-bg); border:1px solid var(--btn-border); border-radius:4px; padding:0 5px; font-family:Consolas, monospace; font-size:11px; color:var(--text); }

.tbtn[hidden] { display:none; }

/* ---------- footer (mockup status strip; Joplin renders Apply/Cancel below) ---------- */
#footer { flex:0 0 auto; min-height:36px; display:flex; align-items:center; justify-content:space-between; gap:14px; padding:0 14px; background:var(--panel); border-top:1px solid var(--border); font-size:11.5px; color:var(--faint); }
#footer .status { display:flex; gap:16px; align-items:center; min-width:0; }
#footer .status b { color:var(--muted); font-weight:500; }
#footer .fsep { width:1px; height:14px; background:var(--border); flex:0 0 auto; }
#lnCol, #footerZoom { font-variant-numeric:tabular-nums; }
#stMode, #stSel, #stEl, #stPerf { white-space:nowrap; }
#stHint { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--muted); }
#stOk { color:#7ee2a8; font-weight:600; white-space:nowrap; }
#stOk.err { color:#ff8f85; }
#stBuild { color:var(--faint); font-size:10px; white-space:nowrap; }

`;

const LIB_COLORS: Record<string, string> = {
	router: '#e0e0ff', switch: '#e0ffe0', firewall: '#ffe6e6', server: '#ffecd9',
	host: '#ebebff', cloud: '#f0f0f0', box: '#f6ebfb',
};

/**
 * Normalise a rendered preview SVG so it always fills its tile and centres its
 * ink: strip intrinsic width/height (pt units from Tectonic/mutool can overflow
 * or offset the tile) and let preserveAspectRatio do the centring. No-op when
 * the string is not an <svg> root.
 */
function centerPreviewSvg(svg: string): string {
	return svg.replace(/<svg([^>]*)>/, (whole, attrs: string) => {
		if (!/\bviewBox=/i.test(attrs)) return whole;
		let a = attrs
			.replace(/\swidth="[^"]*"/i, '')
			.replace(/\sheight="[^"]*"/i, '');
		if (!/preserveAspectRatio/i.test(a)) a += ' preserveAspectRatio="xMidYMid meet"';
		return `<svg${a} width="100%" height="100%">`;
	});
}

/** One library card: mini icon + label + shimmer box (thumbnail streams in later). */
function libraryCard(item: LibraryItem): string {
	const color = LIB_COLORS[item.id] || '#f4f4f4';
	// v0.8.7 perf: previews are NEVER embedded in the dialog HTML — every card
	// starts as a shimmer placeholder and streams its thumbnail in over
	// `tikzCanvas:getPreview` after first paint (disk-cache hit = instant).
	// Embedding ~30 compiled SVGs made setHtml parse megabytes on every open.
	const prev = '<span class="lib-pending" aria-hidden="true"></span>';
	const title = item.kind === 'edge'
		? 'Click to activate the connect tool'
		: 'Click to add at the canvas center · drag onto the canvas to place';
	return `<div class="lib-card" data-lib="${item.id}" data-kind="${item.kind}" data-dashed="${item.dashed ? 1 : 0}" draggable="${item.kind === 'node'}" title="${item.label} — ${title}">` +
		`<div class="lib-head">${miniGlyph(item.id, color)}<span>${item.label}</span></div>` +
		`<div class="lib-preview">${prev}</div>` +
		'</div>';
}

// Build the dialog HTML. `embedInit` controls whether initJson also rides
// along as an inline <script> literal: the undocked window (a real document)
// needs it, the Joplin dialog does NOT — Joplin injects dialog HTML via
// innerHTML, which inert-scripts inline <script>, so the dialog webview always
// asks for its init over `tikzCanvas:getInit` instead. Embedding a multi-megabyte
// library/figure payload there only made setHtml re-parse it on every open
// (v0.8.7 perf: first canvas start was slow once libraries grew).
export function buildHtml(initJson: string, embedInit: boolean): string {
	// One library section per category, in CANVAS_CATEGORIES order — adding a
	// category (or moving a type to another one) is a registry edit only.
	const librarySections = CANVAS_CATEGORIES.map((cat) => {
		const cards = CANVAS_LIBRARY.filter((i) => i.category === cat.id).map((i) => libraryCard(i)).join('');
		return `<div class="lib-section"><div class="section-title">${cat.label.replace(/&/g, '&amp;')}</div><div class="lib-grid">${cards}</div></div>`;
	}).join('\n          ');

	return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${CSS}</style></head>
<body>
  <div id="tkzRoot">
  <div id="banner"></div>
  <div id="menubar" class="menubar">
    <span class="app"><svg width="18" height="18" viewBox="0 0 64 64" aria-hidden="true"><path d="M17 21 H 30 M 44 21 L 20 45 H 40" fill="none" stroke="#dfe3e9" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/><line x1="30" y1="21" x2="36" y2="21" stroke="#dfe3e9" stroke-width="6"/><polygon points="42.5,21 34.8,25.2 34.8,16.8" fill="#ff4756"/><rect x="12" y="16" width="10" height="10" rx="2.4" fill="#ff4756"/><rect x="42" y="17" width="10" height="8" rx="1.8" fill="#eef0f3"/><circle cx="45.5" cy="45" r="5.2" fill="#8b93a1"/></svg>TikZ Canvas</span>
    <button id="menuFile" class="menu-item" type="button" data-menu="file">File</button><button id="menuEdit" class="menu-item" type="button" data-menu="edit">Edit</button><button id="menuView" class="menu-item" type="button" data-menu="view">View</button><button id="menuInsert" class="menu-item" type="button" data-menu="insert">Insert</button><button id="menuFormat" class="menu-item" type="button" data-menu="format">Format</button><button id="menuTools" class="menu-item" type="button" data-menu="tools">Tools</button><button id="menuHelp" class="menu-item" type="button" data-menu="help">Help</button>
    <span class="spacer"></span>
    <button id="applyBtn" class="tbtn primary" title="Apply & insert — writes the diagrams back as tikz code blocks (same as Joplin's Apply)">✓ Apply &amp; insert</button>
    <button id="cancelBtn" class="tbtn ghost" title="Cancel — discard changes and close the canvas">Cancel</button>
  </div>
  <div id="menuLayer" hidden></div>
  <div id="figureTabs"></div>
  <div id="toolbar" class="toolbar">
    <!-- Tool buttons are built by canvasView.js from its TOOLS registry -->
    <span id="toolButtons"></span>
    <span class="sep"></span>
    <button id="zoomFit" class="tbtn" title="Fit to window — or double-click the canvas background"><span class="tbtn-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M16 3h3a2 2 0 0 1 2 2v3"/><path d="M8 21H5a2 2 0 0 1-2-2v-3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/></svg></span>Fit</button>
    <button id="zoom100" class="tbtn ghost" title="Zoom to 100%">100%</button>
    <button id="zoomOut" class="tbtn icon-only" title="Zoom out — or mouse wheel over the canvas">−</button>
    <span id="zoomPct" class="zoom-readout">100%</span>
    <button id="zoomIn" class="tbtn icon-only" title="Zoom in — or mouse wheel over the canvas">+</button>
    <span class="sep"></span>
    <button id="undoBtn" class="tbtn" disabled title="Undo — Ctrl+Z"><span class="tbtn-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"/></svg></span>Undo</button>
    <button id="redoBtn" class="tbtn" disabled title="Redo — Ctrl+Shift+Z (or Ctrl+Y)"><span class="tbtn-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 7v6h-6"/><path d="M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3L21 13"/></svg></span>Redo</button>
    <span class="sep"></span>
    <!-- Exports moved into File ▸ Export (phase 10); the buttons stay in the
         DOM (hidden) so the menu entries and tests drive the same handlers. -->
    <button id="exportTikzBtn" class="tbtn" hidden title="Copy the generated TikZ source to the clipboard — paste it into any TikZ renderer">↓ TikZ</button>
    <button id="exportSvgBtn" class="tbtn" hidden title="Export this figure as a vector .svg file (pick a folder)">↓ SVG</button>
    <button id="exportPngBtn" class="tbtn" hidden title="Export this figure as a raster .png file (pick a folder)">↓ PNG</button>
    <button id="exportPdfBtn" class="tbtn" hidden title="Export this figure as a vector .pdf file (pick a folder) — crisp text, print quality">↓ PDF</button>
    <span class="spacer"></span>
    <button id="insertBtn" class="tbtn primary" hidden title="Insert the diagram as a tikz code block at the cursor (same as Apply & insert)">✓ Insert into note</button>
    <!-- v0.8.0 Insert ▸ Add image: file picker for png/jpg/svg; rasters are wrapped
         in an SVG carrier client-side and stored as library items. -->
    <input type="file" id="insertImageInput" accept=".png,.jpg,.jpeg,.svg,image/png,image/jpeg,image/svg+xml" style="display:none">
  </div>
  <div id="formatBar" class="toolbar">
    <button id="styleToggleBtn" class="tbtn ghost icon-only" title="Show the style panel — switches the right panel to the Inspector tab" aria-label="Show the style panel"><span class="tbtn-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M15 3v18"/></svg></span></button>
    <span class="sep"></span>
    <span class="dd" title="Label font family — applies to the selected element"><select id="labelFontDd" style="max-width:130px"><option value="">Default font</option><option value="sffamily">Sans (sffamily)</option><option value="rmfamily">Serif (rmfamily)</option><option value="ttfamily">Mono (ttfamily)</option></select></span>
    <span class="dd" title="Label size in points — the one owner of label size (node scale never touches it)"><input id="labelSizeDd" type="number" min="4" max="96" step="0.5" style="max-width:64px"></span>
    <button id="boldBtn" class="tbtn icon-only" title="Bold — applies to the selected element (same as Inspector → Font weight)"><b style="font-size:13px">B</b></button>
    <button id="italicBtn" class="tbtn icon-only" title="Italic — applies to the selected element (same as Inspector → Font weight)"><i>I</i></button>
    <button id="underlineBtn" class="tbtn icon-only" title="Underline — applies to the selected element (same as Inspector → Underline)"><u>U</u></button>
    <span class="sep"></span>
    <span class="color-btn" id="textColorBtn" title="Text color of the selected element (same as Inspector → Text color)"><span class="swatch" id="textColorSwatch" style="background:#e8eaed"></span><button type="button" class="dd-toggle" id="fmtTextColorBtn" aria-haspopup="listbox" title="Text color of the selected element — opens a palette">Default</button></span>
    <span class="color-btn" title="Fill color of the selected shape — any colour"><input type="color" id="fillColorInput" class="swatch-input" value="#2f6fed"></span>
    <span class="color-btn" title="Stroke color of the selected shape — any colour"><input type="color" id="strokeColorInput" class="swatch-input" value="#f0b429"></span>
    <span class="dd" title="Stroke width of the selected shape"><select id="strokeWidthDd" style="max-width:70px"><option value="">Default</option><option value="1">1 pt</option><option value="2">2 pt</option><option value="3">3 pt</option><option value="4">4 pt</option></select></span>
    <span class="dd" title="Stroke pattern of the selected link — solid, dashed, dotted or dash-dot (exports as TikZ dashed / dotted / dash dot)"><select id="edgeStyleDd" style="max-width:104px" disabled><option value="solid">Solid</option><option value="dashed">Dashed</option><option value="dotted">Dotted</option><option value="dashdot">Dash-dot</option></select></span>
    <span class="dd" title="Arrowheads of the selected link — none, one at the target end, or both ends (exports as TikZ -> / <->)"><select id="edgeArrowDd" style="max-width:96px" disabled><option value="none">No arrows</option><option value="end">Arrow →</option><option value="both">↔ Both ends</option></select></span>
    <span class="dd" title="Routing of the selected link — straight chord, right-angle elbow, three-segment zigzag or a curved bend (same four as the Link caret gallery)"><select id="edgeRouteDd" style="max-width:104px" disabled><option value="straight">Straight</option><option value="elbow">Elbow</option><option value="zigzag">Zigzag</option><option value="curve">Curve</option></select></span>
    <span class="sep"></span>
    <button id="alignLeftBtn" class="tbtn icon-only" title="Align the selected element to the left edge of the visible canvas"><svg class="icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2 3v10M5 4h9M5 8h6M5 12h8"/></svg></button>
    <button id="alignCenterHBtn" class="tbtn icon-only" title="Center the selected element horizontally on the visible canvas"><svg class="icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M8 3v10M2 4h12M4 8h8M3 12h10"/></svg></button>
    <button id="alignRightBtn" class="tbtn icon-only" title="Align the selected element to the right edge of the visible canvas"><svg class="icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M14 3v10M2 4h9M5 8h6M3 12h8"/></svg></button>
    <button id="alignTopBtn" class="tbtn icon-only" title="Align the selected element to the top edge of the visible canvas"><svg class="icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M3 2h10M4 5v9M8 5v6M12 5v8"/></svg></button>
    <button id="alignMiddleVBtn" class="tbtn icon-only" title="Center the selected element vertically on the visible canvas"><svg class="icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M3 8h10M4 2v12M8 4v8M12 3v10"/></svg></button>
    <button id="distHBtn" class="tbtn icon-only" title="Distribute 3+ selected elements with equal horizontal spacing"><svg class="icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2 2v12M8 4v8M14 2v12M4.5 8h1M10.5 8h1"/></svg></button>
    <button id="distVBtn" class="tbtn icon-only" title="Distribute 3+ selected elements with equal vertical spacing"><svg class="icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2 2h12M4 8h8M2 14h12M8 4.5v1M8 10.5v1"/></svg></button>
    <span class="sep"></span>
    <button id="bringFwdBtn" class="tbtn icon-only" title="Bring the selected element one step forward (draw on top)" aria-label="Bring forward"><span class="tbtn-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5"/><path d="M5 12l7-7 7 7"/></svg></span></button>
    <button id="sendBwdBtn" class="tbtn icon-only" title="Send the selected element one step backward" aria-label="Send backward"><span class="tbtn-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14"/><path d="M19 12l-7 7-7-7"/></svg></span></button>
    <span class="sep"></span>
    <span class="color-btn" title="Canvas background colour of this figure"><input type="color" id="bgColorInput" class="swatch-input" value="#191b1f"><span class="hex">Canvas</span></span>
    <button id="bgDefaultBtn" class="tbtn ghost icon-only" title="Reset the canvas background to the figure default (clears the custom colour)" aria-label="Reset canvas background"><span class="tbtn-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg></span></button>
    <span class="spacer"></span>
    <button id="snapBtn" class="tbtn ghost active" title="Snap placements and drawn endpoints to the 0.25 cm grid — click to toggle"><span class="tbtn-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4v8a7 7 0 0 0 14 0V4"/><path d="M5 9h4"/><path d="M15 9h4"/></svg></span>Snap</button>
    <button id="gridBtn" class="tbtn ghost active" title="Show or hide the canvas grid"><span class="tbtn-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18"/><path d="M3 15h18"/><path d="M9 3v18"/><path d="M15 3v18"/></svg></span>Grid</button>
  </div>
  <div id="main">
    <!-- Panels start COLLAPSED in the markup (§4.2): collapsing them from JS at
         view boot flashed open→close on slow machines. The «/» strip buttons bring
         them back; the view's boot-time collapse stays as a safety net. -->
    <div id="leftPanel" class="panel collapsed">
      <div class="panel-header"><span class="panel-title">Source</span><span><button id="srcCopyBtn" title="Copy the generated TikZ to the clipboard" aria-label="Copy the generated TikZ source"><span class="tbtn-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg></span></button><button id="srcEditBtn" title="Edit the TikZ source — Ctrl+Enter applies, Esc cancels"><span class="tbtn-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg></span>Edit</button><button class="panel-toggle" data-panel="leftPanel" title="Collapse / expand the Source panel">«</button></span></div>
      <div class="panel-body">
        <div id="sourceView"></div>
      </div>
    </div>
    <div id="canvasWrap">
      <svg id="canvas">
        <g id="gridLayer"></g>
        <g id="viewport">
          <g id="edges"></g>
          <g id="nodes"></g>
        </g>
        <g id="overlay"></g>
      </svg>
      <svg id="rulerTop"></svg>
      <svg id="rulerLeft"></svg>
      <div id="rulerCorner">cm</div>
      <div id="mathLayer" style="position:absolute;inset:24px 0 0 24px;overflow:hidden;pointer-events:none;z-index:3"></div>
      <div id="emptyState"><div>Pick an element from the library to start</div><div class="sub">Click a card to add it at the canvas center, or drag it onto the canvas. Double-click an element to rename it.</div></div>
    </div>
    <div id="rightPanel" class="panel collapsed">
      <div class="panel-header">
        <div class="rp-tabs">
          <button class="rp-tab active" data-tab="library">Library</button>
          <button class="rp-tab" data-tab="inspector">Inspector</button>
        </div>
        <span class="lib-head-tools">
          <button id="libImportBtn" title="Import SVG files or a folder of SVGs into a library — they stay here between canvas opens">＋ Import</button>
          <button class="panel-toggle" data-panel="rightPanel" title="Collapse / expand the Library/Inspector panel">»</button>
        </span>
      </div>
      <div class="panel-body">
        <div id="libSearchRow"><input id="libSearch" type="text" placeholder="Search library…" spellcheck="false" autocomplete="off"></div>
        <div id="libImportBar" hidden>
          <div class="import-hint" id="importHint"></div>
          <div class="import-row">
            <input id="importNameInput" type="text" placeholder="Library name — leave empty to use “Ungrouped”" maxlength="120" spellcheck="false" autocomplete="off">
            <button id="importFolderBtn" class="mini-btn" title="Pick a folder and import every SVG inside it">📁 Import folder…</button>
            <button id="importFilesBtn" class="mini-btn" title="Pick individual SVG files">📄 Import files…</button>
            <button id="importCancelBtn" class="mini-btn" title="Close the import bar">Cancel</button>
          </div>
        </div>
        <div id="libraryWrap">
          ${librarySections}
        </div>
        <div id="inspectorBody" hidden></div>
      </div>
    </div>
  </div>
  <div id="footer">
    <div class="status">
      <span id="lnCol">Ln 1, Col 1</span>
      <span>UTF-8</span>
      <span>TikZ source</span>
      <span id="footerZoom">100%</span>
      <span class="fsep"></span>
      <span id="stMode"></span>
      <span id="stSel"></span>
      <span id="stEl"></span>
      <span id="stPerf"></span>
      <span id="stHint"></span>
    </div>
    <div class="status">
      <span id="stBuild">${BUILD_TAG}</span>
      <span id="stOk">✓ OK</span>
    </div>
  </div>
  <div id="helpOverlay" hidden>
    <div class="help-panel">
      <div class="help-head"><span>TikZ Canvas — Help</span><button id="helpCloseBtn" title="Close help (Esc)" aria-label="Close help">✕</button></div>
      <div class="help-body">
        <div class="help-article" id="help-getting-started">
          <h3>Getting started</h3>
          <p>The canvas turns mouse work into real TikZ code. The workflow is always the same four steps:</p>
          <ul>
            <li><b>1 · Place</b> — click a card in the <b>Library</b> (right panel) to drop it at the canvas centre, or drag it onto the canvas where you want it. Draw connectors and strokes with the toolbar tools.</li>
            <li><b>2 · Style</b> — select an element and use the formatting row or the Inspector (fill, stroke, fonts, colours, size).</li>
            <li><b>3 · Check the source</b> — the left panel shows the exact TikZ that will be written; it stays in sync with every change.</li>
            <li><b>4 · Apply &amp; insert</b> — writes the diagram back into your note as a <b>tikz</b> code block at the cursor (or replaces the block this figure came from).</li>
          </ul>
          <p>After applying, run <b>Render TikZ</b> (toolbar or Tools menu) to compile every tikz block in the note into a picture. The first compile downloads the TeX package cache once; later renders are fast and skip unchanged blocks.</p>
        </div>
        <div class="help-article" id="help-canvas">
          <h3>Canvas &amp; tools</h3>
          <ul>
            <li><b>Select</b> — click an element to select it, drag to move. Eight handles resize (corners scale both axes), the round handle above rotates.</li>
            <li><b>Smart guides</b> — while moving a single element, its edges and centres magnet onto the matching lines of other elements (within ~7 px) and a pink guide shows the alignment. Works independently of the grid Snap toggle.</li>
            <li><b>Multi-select</b> — Ctrl/Cmd+click adds or removes elements; move, align, distribute or delete the whole group together.</li>
            <li><b>Drawing tools</b> — Line / Arrow / Curve: drag on empty canvas; endpoints snap to element boundaries AND to the free ends of existing strokes (pink rings mark every attachable end while you draw — release within ~12 px and the end attaches exactly). Link: drag from a source element onto a target (or click both); the small ▾ next to the Link button picks the stroke pattern (solid / dashed / dash-dot) for new links.</li>
            <li><b>Groups</b> — Ctrl/Cmd+click (or marquee) several elements, then right-click ▸ Group: they move/delete together and a plain click on any member selects the whole group. The same menu offers Clone, Export… (ships only the group) and Ungroup.</li>
            <li><b>Links</b> — after creating a link you stay in Select mode with it selected: double-click it to type a label; stroke pattern, arrowheads (→ / ↔), colour and width live in the formatting row and the Inspector's Edge section.</li>
            <li><b>Pen (freehand)</b> — drag to draw a stroke by hand; it is smoothed and exported as a TikZ <code>plot[smooth]</code>, so the note renders the same curve you drew. The box handles scale it like any other element.</li>
            <li><b>Curve editing</b> — select a drawn Line / Arrow / Curve to edit its <i>vertices</i>: square handles move the endpoints, and a curve additionally shows two round control handles (with dashed arms) that shape the bend freely — S-curves, loops, tight arcs. Dragging an endpoint carries its control arm along; endpoints re-magnet onto other elements. Holding <b>Shift</b> while drawing a curve flips the bend to the other side of the chord.</li>
            <li><b>Z-order</b> — the Inspector's <b>Front</b> / <b>Back</b> buttons move the selected element to the top / bottom of the draw order (what overlaps what in the canvas and in the TikZ).</li>
            <li><b>Keyboard</b> — every tool button shows its single-key shortcut in the tooltip (V, M, N, B, L, A, C, P, T, X). Arrow keys nudge the selection (Shift = bigger step).</li>
            <li><b>View</b> — mouse wheel zooms around the cursor; hold <kbd>Space</kbd> or use the middle mouse button to pan; double-click empty canvas background fits everything; <b>Snap</b> locks placements to the 0.25 cm grid, <b>Grid</b> shows/hides the grid.</li>
            <li><b>Delete tool</b> — click elements to remove them (selection + Del/Backspace also works).</li>
          </ul>
        </div>
        <div class="help-article" id="help-figures">
          <h3>Figure tabs</h3>
          <p>A note can hold several diagrams. Each tikz block the canvas finds becomes a <b>figure tab</b>; the <b>+</b> button adds a new one (inserted as a fresh tikz block at the cursor when you Apply).</p>
          <ul>
            <li><b>Rename</b> — double-click a tab and type; Enter or clicking away commits, Esc cancels. The name is stored inside the figure's TikZ model comment, so it survives Apply → note → reopen.</li>
            <li><b>Close</b> — the × on each tab asks for confirmation first (with an extra warning when the figure has changes that were never applied). Closing the active tab switches to its neighbour; the last remaining tab cannot be closed.</li>
            <li><b>Apply semantics</b> — only figures you actually changed are rewritten; untouched blocks stay as they are. Each tab keeps its own undo history (200 steps) and its own zoom/pan position.</li>
          </ul>
        </div>
        <div class="help-article" id="help-text">
          <h3>Text, labels &amp; equations</h3>
          <ul>
            <li><b>Rename an element</b> — double-click it and type. For text boxes the editor grows with your lines.</li>
            <li><b>Move while editing</b> — hold Alt and drag inside the open label box to reposition the element without closing the editor.</li>
            <li><b>Wrapping</b> — a text box wraps at its <i>Text width</i>; drag its side handles to change the wrap width instead of stretching the font.</li>
            <li><b>Equations</b> — the equation tool places a math label (<code>$$…$$</code>). The canvas previews it with KaTeX while you type; the note renders real LaTeX math after Apply + Render.</li>
            <li><b>Typography</b> — font family, size, bold/italic, underline and text colour live in the formatting row and mirrored in the Inspector; they apply to whatever is selected.</li>
          </ul>
        </div>
        <div class="help-article" id="help-source">
          <h3>Source code panel</h3>
          <p>The left panel shows the exact TikZ source that Apply will insert, with line numbers and syntax colouring. It is <b>read-only</b> until you press <b>Edit</b>: then you can modify the code directly. <kbd>Ctrl</kbd>+<kbd>Enter</kbd> applies your edit back onto the canvas, <kbd>Esc</kbd> discards it.</p>
          <p>Hand-written TikZ is parsed into canvas elements whenever it matches a known shape/link pattern; anything the canvas cannot represent is kept verbatim as that element's snippet and re-emitted unchanged on export.</p>
        </div>
        <div class="help-article" id="help-library">
          <h3>Library &amp; import</h3>
          <ul>
            <li><b>Built-in sets</b> — Network (router, switch, firewall, server with status LEDs, host with power button, cloud with upload/download arrows, box, database, laptop, phone, printer, access point, internet globe, modem, VPN padlock, monitor), Basic shapes, Electrical &amp; Electronic (resistor, capacitor, inductor, transformer, diode, LED, battery, ground, AC/DC/current sources, switch, NPN, NMOS, op-amp, AND/OR/NOT/NAND/XOR gates, IC chip, motor), Physics (axes, mass block, pulley, spring, pendulum, inclined plane, projectile, wave, lenses, prism, mirror, atom, orbit) and EM &amp; Antenna (dipole, monopole, loop, patch, horn, dish, Yagi, phased array, lens antenna, waveguide, coax, EM wave, radiation pattern). Click a section title to collapse/expand it.</li>
            <li><b>Search</b> — the box above the cards filters built-in and imported elements at once.</li>
            <li><b>Import</b> — load SVG files or a whole folder as a named library. Libraries persist in the plugin's data directory, so they are there next time you open the canvas (on this machine).</li>
            <li><b>Manage</b> — click an imported section title to collapse it; the pencil button renames the library.</li>
            <li><b>Placement</b> — imported icons keep their own artwork colours (fill/stroke controls apply to built-in shapes, text and strokes). On a machine where an imported item is missing, the export draws a labelled dashed placeholder and a toast tells you which ids were unresolved.</li>
          </ul>
        </div>
        <div class="help-article" id="help-format">
          <h3>Formatting row</h3>
          <p>All controls act on the current selection (or the canvas background, for the two right-most controls):</p>
          <ul>
            <li><b>B / I / U</b> — bold, italic and underline toggles for the selected label.</li>
            <li><b>Text colour</b> — opens a palette with real colour chips (named TikZ colours); the swatch mirrors the selection.</li>
            <li><b>Fill / stroke colour + stroke width</b> — shape bodies, text boxes and drawn strokes; edges use the stroke colour.</li>
            <li><b>Align &amp; distribute</b> — left/centre/right and top/middle/bottom against the visible canvas (works on multi-selections too); with 3+ elements selected the two distribute buttons space them with equal gaps.</li>
            <li><b>New window</b> — File ▸ <i>Open in new window</i> (or <kbd>F11</kbd>) moves the canvas into a real OS window: resize it freely, put it on a second monitor, press F11 there for native fullscreen. The dialog closes and Apply from the new window inserts into your note as usual. Source and Library start collapsed; the «/» strips bring them back.</li>
            <li><b>Layer order</b> — bring forward / send backward to change draw order.</li>
            <li><b>Canvas background</b> — colour picker plus a reset button; the export fills the diagram rectangle with it.</li>
            <li>The panel button opens the Inspector tab, which mirrors every control above plus shape swap, inner sep and the raw snippet box.</li>
          </ul>
        </div>
        <div class="help-article" id="help-export">
          <h3>Export (File menu)</h3>
          <ul>
            <li><b>TikZ</b> — copies the generated source to the clipboard; paste it into any LaTeX document or TikZ renderer.</li>
            <li><b>SVG</b> — compiles the current figure and saves a vector file into a folder you pick.</li>
            <li><b>PNG</b> — same, as a 300 dpi raster image.</li>
            <li><b>PDF</b> — ships the compile's own vector PDF: crisp text, true print geometry (no raster round-trip).</li>
          </ul>
          <p>Filenames follow <code>tikz-&lt;figure-label&gt;.svg|png|pdf</code>. Exports use the same compiler as the note render, so what you export is exactly what the note shows.</p>
        </div>
        <div class="help-article" id="help-render">
          <h3>Rendering &amp; settings</h3>
          <ul>
            <li><b>Render TikZ</b> compiles every tikz block of the open note with a bundled Tectonic + MuPDF toolchain and replaces each block with its picture.</li>
            <li><b>Rendering style</b> (File ▸ Canvas settings… ▸ Export settings) — <i>color</i>: imported icons keep their artwork colours and labels use the sans font. <i>bw</i>: the old v0.7 look — class-coloured icons render as solid black silhouettes and labels use the old Latin Modern Roman font. Switching re-renders existing blocks once.</li>
            <li><b>Caching</b> — blocks whose content (and compiler settings) did not change are skipped, so re-rendering a big note is cheap. The first compile downloads the TeX package cache and can take about a minute; a pre-warm runs shortly after Joplin starts.</li>
            <li><b>Settings</b> (Tools → Options → TikZ Renderer): <i>Extra LaTeX packages</i> (one per line, e.g. pgfplots), <i>Fixed preamble</i> (raw lines before \begin{document}), <i>Compile timeout</i> in seconds.</li>
            <li><b>Known gap</b> — shading features (\shade, colour gradients) are not supported by the bundled toolchain; the render toast tells you when a block used them.</li>
          </ul>
        </div>
        <div class="help-article" id="help-tips">
          <h3>Tips &amp; tricks</h3>
          <ul>
            <li>Double-click empty canvas = fit to window. Wheel-zoom keeps the point under the cursor fixed.</li>
            <li><kbd>Ctrl</kbd>+<kbd>D</kbd> duplicates with a small offset — handy for repeated devices; drag the copy straight into place.</li>
            <li>Arrow keys nudge by one pixel, Shift+arrows by ten — precise alignment without touching the mouse.</li>
            <li><kbd>Esc</kbd> always unwinds: menus → help → tab confirmations → colour popups → label editor → multi-selection → tool → selection.</li>
            <li>Snap on + 0.25 cm grid gives clean, consistent spacing for network diagrams without measuring anything.</li>
            <li>Rename your tabs (e.g. "Core", "Edge", "DC1") when a note holds several topologies — the names travel with the figure.</li>
            <li>Narrow window? The <b>Icons</b> button hides tool labels (remembered between sessions); the toolbar scrolls sideways instead of clipping if it still overflows.</li>
          </ul>
        </div>
        <div class="help-article" id="help-troubleshoot">
          <h3>Troubleshooting</h3>
          <ul>
            <li><b>Compile errors</b> — the dialog quotes Tectonic's message plus the offending line of <i>your</i> TikZ block, so you can fix the source directly.</li>
            <li><b>Debug log</b> — every compile and canvas action is appended to <code>debug.log</code> inside the plugin's data directory; its full path is printed in error dialogs.</li>
            <li><b>"binaries are missing"</b> — the plugin needs a Tectonic + MuPDF pair matching your OS/architecture (win32-x64, linux-x64, darwin-arm64…). Install the platform-matched build or run the repo's <code>npm run download-binaries</code> before building.</li>
            <li><b>First render is slow</b> — expected: Tectonic downloads its package cache once. Later renders reuse it.</li>
            <li><b>Timeouts</b> — very large documents can exceed the default 60 s; raise <i>Compile timeout</i> in the settings.</li>
            <li><b>Managed / locked-down machines</b> — binaries are copied into the plugin data directory on first use so renders keep working even when the install directory is read-only.</li>
          </ul>
        </div>
        <div class="help-article" id="help-shortcuts">
          <h3>Keyboard shortcuts</h3>
          <p><b>Tools (single key)</b></p>
          <ul>
            <li><kbd>V</kbd> Select · <kbd>M</kbd> Equation · <kbd>N</kbd> Link · <kbd>L</kbd> Line · <kbd>A</kbd> Arrow · <kbd>C</kbd> Curve · <kbd>P</kbd> Pen · <kbd>T</kbd> Text · <kbd>X</kbd> Delete tool</li>
            <li><kbd>L</kbd> Line · <kbd>A</kbd> Arrow · <kbd>C</kbd> Curve · <kbd>T</kbd> Text · <kbd>X</kbd> Delete tool</li>
          </ul>
          <p><b>Editing</b></p>
          <ul>
            <li><kbd>Del</kbd>/<kbd>Backspace</kbd> delete selection · <kbd>Ctrl</kbd>+<kbd>D</kbd> duplicate</li>
            <li><kbd>Ctrl</kbd>+<kbd>Z</kbd> undo · <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Z</kbd> or <kbd>Ctrl</kbd>+<kbd>Y</kbd> redo (per figure)</li>
            <li>Arrow keys nudge · <kbd>Shift</kbd>+arrows = bigger step</li>
            <li><kbd>Enter</kbd> / double-click — rename element or tab · <kbd>Ctrl</kbd>+<kbd>Enter</kbd> apply source edit</li>
          </ul>
          <p><b>View &amp; gestures</b></p>
          <ul>
            <li><kbd>Space</kbd>+drag or middle-drag — pan · mouse wheel — zoom · double-click background — fit</li>
            <li><kbd>Esc</kbd> — cancel the current gesture / close menus, help and dialogs</li>
          </ul>
        </div>
      </div>
    </div>
  </div>
  <div id="canvasSettings" hidden>
    <div class="confirm-panel">
      <div class="confirm-msg">Canvas settings</div>
      <div class="settings-body">
        <label class="set-row"><input type="checkbox" id="setIconOnly" /> Icon-only toolbar — hide tool labels (tooltips stay)</label>
        <label class="set-row"><input type="checkbox" id="setGrid" checked /> Show the canvas grid</label>
        <label class="set-row"><input type="checkbox" id="setSnap" checked /> Snap placements to the 0.25 cm grid</label>
        <div class="set-group">Export settings — rendering style</div>
        <label class="set-row"><input type="radio" name="renderStyle" id="setRenderColor" /> Colour icons + sans-serif labels (current look)</label>
        <label class="set-row"><input type="radio" name="renderStyle" id="setRenderBw" /> Black &amp; white icons + old Roman font (v0.7 look)</label>
        <div class="set-group">Render output — background &amp; region (this figure)</div>
        <label class="set-row">Background <select id="setRenderBg" class="set-select"><option value="">White (default)</option><option value="dark">Dark (canvas-like)</option><option value="transparent">Transparent (SVG/PDF)</option><option value="custom">Custom colour</option></select> <input type="color" id="setRenderBgColor" title="Custom render background colour"></label>
        <label class="set-row">Region <select id="setRenderRegion" class="set-select"><option value="content">Content fit (default)</option><option value="custom">Custom area (cm)</option><option value="a4">A4 portrait</option><option value="a4l">A4 landscape</option><option value="letter">Letter portrait</option><option value="letterl">Letter landscape</option><option value="16:9">Slide 16:9</option><option value="4:3">Slide 4:3</option></select></label>
        <span class="set-row" id="setRegionRow">X <input type="number" step="0.5" id="setRegionX" style="width:56px"> Y <input type="number" step="0.5" id="setRegionY" style="width:56px"> W <input type="number" step="0.5" min="0.5" id="setRegionW" style="width:56px"> H <input type="number" step="0.5" min="0.5" id="setRegionH" style="width:56px"> cm</span>
      </div>
      <div class="confirm-sub">Preferences are remembered on this machine.</div>
      <div class="confirm-actions"><button type="button" id="settingsCloseBtn" class="tbtn">Close</button></div>
    </div>
  </div>
  <div id="tabConfirm" hidden>
    <div class="confirm-panel">
      <div class="confirm-msg" id="tabConfirmMsg">Close this canvas tab?</div>
      <div class="confirm-sub" id="tabConfirmSub"></div>
      <div class="confirm-actions">
        <button type="button" id="tabConfirmCancel" class="tbtn ghost">Cancel</button>
        <button type="button" id="tabConfirmOk" class="tbtn danger">Close tab</button>
      </div>
    </div>
  </div>
  <form name="tikzcanvas"><input type="hidden" name="canvasState" id="canvasState" /><input type="hidden" name="canvasCancel" id="canvasCancel" value="" /></form>
  ${embedInit ? '<script>window.__TIKZ_INIT__=' + initJson + ';</script>' : ''}
  </div>
</body></html>`;
}

function miniGlyph(type: string, color: string): string {
	let inner: string;
	switch (type) {
		case 'router': inner = `<ellipse cx="6" cy="4" rx="5" ry="2" fill="#222"/><rect x="1" y="4" width="10" height="4" fill="#222"/><ellipse cx="6" cy="8" rx="5" ry="2" fill="#222"/>`; break;
		case 'switch': inner = `<rect x="1" y="3" width="10" height="6" fill="#222"/>`; break;
		case 'firewall': inner = `<rect x="3" y="1" width="6" height="10" fill="none" stroke="#222"/><path d="M3,4.3 H9 M3,7.6 H9 M6,1 V4.3 M4.5,4.3 V7.6 M7.5,4.3 V7.6 M6,7.6 V11" stroke="#222" stroke-width="0.7" fill="none"/>`; break;
		case 'server': inner = `<rect x="3" y="1" width="6" height="10" fill="#222"/>`; break;
		case 'host': inner = `<rect x="1" y="4.5" width="8" height="5" fill="#222"/><polygon points="1,4.5 3,2.5 11,2.5 9,4.5" fill="#222"/><polygon points="9,4.5 11,2.5 11,7.5 9,9.5" fill="#222"/>`; break;
		case 'cloud': inner = `<ellipse cx="6" cy="6" rx="6" ry="4" fill="none" stroke="#222"/>`; break;
		case 'box': inner = `<rect x="1" y="2" width="10" height="8" fill="none" stroke="#222"/>`; break;
		case 'circle': inner = `<circle cx="6" cy="6" r="5" fill="${color}" stroke="#333"/>`; break;
		case 'diamond': inner = `<polygon points="6,1 11,6 6,11 1,6" fill="${color}" stroke="#333"/>`; break;
		case 'arrow': inner = `<path d="M1,6 H10 M7,3 L10,6 L7,9" fill="none" stroke="#333"/>`; break;
		case 'bentarrow': inner = `<path d="M2,10 V4 H9 M7,2 L10,4 L7,6" fill="none" stroke="#333"/>`; break;
		case 'text': inner = `<text x="3" y="10" font-size="10" fill="#333" stroke="none">T</text>`; break;
		case 'link': inner = `<line x1="1" y1="6" x2="11" y2="6" stroke="#333" stroke-width="1.4"/>`; break;
		case 'bgp': inner = `<line x1="1" y1="6" x2="11" y2="6" stroke="#333" stroke-width="1.4" stroke-dasharray="3 2"/>`; break;
		case 'resistor': inner = `<rect x="2" y="4.5" width="8" height="3" fill="none" stroke="#222" stroke-width="0.9"/><path d="M0.5,6 H2 M10,6 H11.5" stroke="#222" stroke-width="0.9"/>`; break;
		case 'reszig': inner = `<path d="M0.5,6 H2.5 L3.5,3.5 L5,8.5 L6.5,3.5 L8,8.5 L9.5,3.5 L10,6 H11.5" fill="none" stroke="#222" stroke-width="0.9"/>`; break;
		case 'capacitor': inner = `<path d="M0.5,6 H5 M7,6 H11.5 M5,2 V10 M7,2 V10" fill="none" stroke="#222" stroke-width="0.9"/>`; break;
		case 'ecap': inner = `<path d="M0.5,6 H5 M7,6 H11.5 M5,2 V10 M7,3.5 C9,6 9,6 7,8.5" fill="none" stroke="#222" stroke-width="0.9"/>`; break;
		case 'inductor': inner = `<path d="M0.5,6 H3 M3,6 a1,1 0 0 1 2,0 a1,1 0 0 1 2,0 a1,1 0 0 1 2,0 a1,1 0 0 1 2,0 H11.5" fill="none" stroke="#222" stroke-width="0.9"/>`; break;
		case 'transformer': inner = `<path d="M4,2 V10 M8,2 V10 M2,2 a1,1 0 0 0 0,2 a1,1 0 0 0 0,2 a1,1 0 0 0 0,2 a1,1 0 0 0 0,2 M10,2 a1,1 0 0 1 0,2 a1,1 0 0 1 0,2 a1,1 0 0 1 0,2 a1,1 0 0 1 0,2" fill="none" stroke="#222" stroke-width="0.8"/>`; break;
		case 'diode': inner = `<polygon points="4,2.5 8,6 4,9.5" fill="#222"/><path d="M8,2.5 V9.5 M0.5,6 H4 M8,6 H11.5" stroke="#222" stroke-width="0.9" fill="none"/>`; break;
		case 'led': inner = `<polygon points="4,5 7.5,7 4,9" fill="#222"/><path d="M7.5,5 V9 M0.5,7 H4 M7.5,7 H11.5 M6,4.5 L8.5,2 M8,4 L10.5,1.5" stroke="#222" stroke-width="0.9" fill="none"/>`; break;
		case 'battery': inner = `<path d="M0.5,6 H3 M3,2 V10 M4.5,3.5 V8.5 M6,2 V10 M7.5,3.5 V8.5 M7.5,6 H11.5" fill="none" stroke="#222" stroke-width="0.9"/>`; break;
		case 'ground': inner = `<path d="M6,1.5 V5 M2,5 H10 M3.5,7 H8.5 M5,9 H7" fill="none" stroke="#222" stroke-width="0.9"/>`; break;
		case 'acsource': inner = `<circle cx="6" cy="6" r="3.5" fill="none" stroke="#222" stroke-width="0.9"/><path d="M3.5,6 C4.2,4 4.8,4 5.5,6 C6.2,8 6.8,8 7.5,6 M0.5,6 H2.5 M9.5,6 H11.5" fill="none" stroke="#222" stroke-width="0.8"/>`; break;
		case 'vsource': inner = `<circle cx="6" cy="6" r="3.5" fill="none" stroke="#222" stroke-width="0.9"/><path d="M4.5,4.3 H7.5 M6,2.8 V5.8 M4.5,7.7 H7.5 M0.5,6 H2.5 M9.5,6 H11.5" stroke="#222" stroke-width="0.8" fill="none"/>`; break;
		case 'isource': inner = `<circle cx="6" cy="6" r="3.5" fill="none" stroke="#222" stroke-width="0.9"/><path d="M6,8.5 V3.5 M4.7,4.8 L6,3.5 L7.3,4.8 M0.5,6 H2.5 M9.5,6 H11.5" stroke="#222" stroke-width="0.8" fill="none"/>`; break;
		case 'spst': inner = `<path d="M0.5,7 H3 L9,3 M9,7 H11.5" fill="none" stroke="#222" stroke-width="0.9"/><circle cx="3" cy="7" r="0.7" fill="#222"/><circle cx="9" cy="7" r="0.7" fill="#222"/>`; break;
		case 'npn': inner = `<path d="M5.5,2.5 V9.5 M1,6 H5.5 M5.5,4.5 L9.5,2.5 M5.5,7.5 L9.5,9.5 M9.5,2.5 V1.5 M9.5,9.5 V10.5" fill="none" stroke="#222" stroke-width="0.8"/>`; break;
		case 'nmos': inner = `<path d="M1.5,6 H4.5 M4.5,2.5 V9.5 M6,2 V3.5 M6,5.2 V6.8 M6,8.5 V10 M6,3.2 H9.5 V1.5 M6,8.8 H9.5 V10.5 M9.5,6 V8.8 M9.5,6 H6" fill="none" stroke="#222" stroke-width="0.8"/>`; break;
		case 'opamp': inner = `<polygon points="3,2.5 3,9.5 9.5,6" fill="none" stroke="#222" stroke-width="0.9"/><path d="M0.5,3.8 H3 M0.5,8.2 H3 M9.5,6 H11.5 M4,4 H5.6 M4.8,3.2 V4.8 M4,8 H5.6" stroke="#222" stroke-width="0.8" fill="none"/>`; break;
		case 'andgate': inner = `<path d="M2,3 H6 A3,3 0 0 1 6,9 H2 Z" fill="none" stroke="#222" stroke-width="0.9"/><path d="M0.5,4.5 H2 M0.5,7.5 H2 M9,6 H11.5" stroke="#222" stroke-width="0.8"/>`; break;
		case 'orgate': inner = `<path d="M2,3 C3,4 3,5 3,6 C3,7 3,8 2,9 C5,9 7,8 9,6 C7,4 5,3 2,3 Z" fill="none" stroke="#222" stroke-width="0.9"/><path d="M0.5,4.5 H2.6 M0.5,7.5 H2.6 M9,6 H11.5" stroke="#222" stroke-width="0.8"/>`; break;
		case 'notgate': inner = `<polygon points="2.5,3 2.5,9 8,6" fill="none" stroke="#222" stroke-width="0.9"/><circle cx="9" cy="6" r="1" fill="none" stroke="#222" stroke-width="0.8"/><path d="M0.5,6 H2.5 M10,6 H11.5" stroke="#222" stroke-width="0.8"/>`; break;
		case 'nandgate': inner = `<path d="M1.5,3 H5.5 A3,3 0 0 1 5.5,9 H1.5 Z" fill="none" stroke="#222" stroke-width="0.9"/><circle cx="9.2" cy="6" r="0.9" fill="none" stroke="#222" stroke-width="0.8"/><path d="M0.2,4.5 H1.5 M0.2,7.5 H1.5 M10.1,6 H11.5" stroke="#222" stroke-width="0.8"/>`; break;
		case 'xorgate': inner = `<path d="M1.5,3 C2.3,4 2.3,5 2.3,6 C2.3,7 2.3,8 1.5,9 C4.5,9 6.5,8 8.5,6 C6.5,4 4.5,3 1.5,3 Z" fill="none" stroke="#222" stroke-width="0.9"/><path d="M0.5,3 C1.3,4 1.3,5 1.3,6 C1.3,7 1.3,8 0.5,9" fill="none" stroke="#222" stroke-width="0.8"/><path d="M8.5,6 H11.5" stroke="#222" stroke-width="0.8"/>`; break;
		case 'chip': inner = `<rect x="2.5" y="2.5" width="7" height="7" fill="none" stroke="#222" stroke-width="0.9"/><path d="M0.5,4 H2.5 M0.5,6 H2.5 M0.5,8 H2.5 M9.5,4 H11.5 M9.5,6 H11.5 M9.5,8 H11.5" stroke="#222" stroke-width="0.8"/>`; break;
		case 'motor': inner = `<circle cx="6" cy="6" r="3.5" fill="none" stroke="#222" stroke-width="0.9"/><path d="M4.5,8 V4 L6,6 L7.5,4 V8 M0.5,6 H2.5 M9.5,6 H11.5" stroke="#222" stroke-width="0.8" fill="none"/>`; break;
		case 'axes': inner = `<path d="M2,10 V2 M2,10 H10 M8,1 L10,2 L8,3 M1,8 L2,10 L3,8" fill="none" stroke="#222" stroke-width="0.9"/>`; break;
		case 'mass': inner = `<rect x="3.5" y="2" width="5" height="6" fill="none" stroke="#222" stroke-width="0.9"/><path d="M1,8 H11 M2,10 L3,8 M4,10 L5,8 M6,10 L7,8 M8,10 L9,8" stroke="#222" stroke-width="0.7"/>`; break;
		case 'pulley': inner = `<path d="M2,1 H10 M6,1 V2.5" stroke="#222" stroke-width="0.8"/><circle cx="6" cy="4.5" r="2" fill="none" stroke="#222" stroke-width="0.9"/><path d="M4,4.5 V8.5 H3 V11 H5 V8.5 H4 M8,4.5 V7.5" stroke="#222" stroke-width="0.8" fill="none"/>`; break;
		case 'spring': inner = `<path d="M0.5,6 H2.5 L3.5,3 L5,9 L6.5,3 L8,9 L9.5,3 L10,6 H11.5" fill="none" stroke="#222" stroke-width="0.9"/>`; break;
		case 'pendulum': inner = `<path d="M2,1 H8 M4,1 L8,9" stroke="#222" stroke-width="0.9"/><circle cx="8" cy="9.5" r="1.6" fill="#222"/><path d="M4,1 V9.5" stroke="#222" stroke-width="0.6" stroke-dasharray="1.5 1.5"/>`; break;
		case 'incline': inner = `<path d="M1,10 L11,10 L11,2 Z" fill="none" stroke="#222" stroke-width="0.9"/><path d="M8.5,10 A3,3 0 0 0 7.5,8" fill="none" stroke="#222" stroke-width="0.8"/>`; break;
		case 'projectile': inner = `<path d="M0.5,10 H11.5 M1.5,10 C3,2 9,2 10.5,10" fill="none" stroke="#222" stroke-width="0.9"/><circle cx="6" cy="3.5" r="0.7" fill="#222"/>`; break;
		case 'wave': inner = `<path d="M0.5,6 H11.5" stroke="#222" stroke-width="0.7"/><path d="M0.5,6 C2,1 3.5,1 5,6 C6.5,11 8,11 9.5,6 C10.3,3.5 11,2.5 11.5,3" fill="none" stroke="#222" stroke-width="0.9"/>`; break;
		case 'lensconvex': inner = `<path d="M6,1.5 C9,4 9,8 6,10.5 C3,8 3,4 6,1.5 Z" fill="none" stroke="#222" stroke-width="0.9"/><path d="M0.5,6 H11.5" stroke="#222" stroke-width="0.6" stroke-dasharray="1.5 1.5"/>`; break;
		case 'lensconcave': inner = `<path d="M4.5,1.5 H7.5 C6,4 6,8 7.5,10.5 H4.5 C3,8 3,4 4.5,1.5 Z" fill="none" stroke="#222" stroke-width="0.9"/><path d="M0.5,6 H11.5" stroke="#222" stroke-width="0.6" stroke-dasharray="1.5 1.5"/>`; break;
		case 'prism': inner = `<polygon points="6,2 10.5,10 1.5,10" fill="none" stroke="#222" stroke-width="0.9"/><path d="M0.5,5.5 L4.5,6.5 M4.5,6.5 L8,9 M8,9 H11.5" stroke="#222" stroke-width="0.7" fill="none"/>`; break;
		case 'mirror': inner = `<path d="M7,1.5 A7,7 0 0 0 7,10.5" fill="none" stroke="#222" stroke-width="0.9"/><path d="M7.5,3.5 L9.5,5.5 M7.5,6 L9.5,8 M7.5,8.5 L9,10" stroke="#222" stroke-width="0.6"/>`; break;
		case 'atom': inner = `<ellipse cx="6" cy="6" rx="5.2" ry="2" fill="none" stroke="#222" stroke-width="0.7"/><ellipse cx="6" cy="6" rx="5.2" ry="2" transform="rotate(60 6 6)" fill="none" stroke="#222" stroke-width="0.7"/><ellipse cx="6" cy="6" rx="5.2" ry="2" transform="rotate(120 6 6)" fill="none" stroke="#222" stroke-width="0.7"/><circle cx="6" cy="6" r="1.1" fill="#222"/>`; break;
		case 'orbit': inner = `<ellipse cx="6" cy="6" rx="5.3" ry="3" fill="none" stroke="#222" stroke-width="0.9"/><circle cx="6" cy="6" r="1.4" fill="#222"/><circle cx="11.3" cy="6" r="0.8" fill="#222"/>`; break;
		case 'dipole': inner = `<path d="M0.5,5 H4.5 M7.5,5 H11.5 M4.5,5 V8 M7.5,5 V8" stroke="#222" stroke-width="0.9"/><circle cx="6" cy="8.8" r="1" fill="none" stroke="#222" stroke-width="0.7"/>`; break;
		case 'monopole': inner = `<path d="M6,1 V8 M1,8 H11 M1.5,10 L3,8 M4.5,10 L6,8 M7.5,10 L9,8" stroke="#222" stroke-width="0.9" fill="none"/>`; break;
		case 'loop': inner = `<circle cx="6" cy="5" r="4" fill="none" stroke="#222" stroke-width="0.9"/><path d="M4.5,8.5 V11 M7.5,8.5 V11" stroke="#222" stroke-width="0.8"/>`; break;
		case 'patch': inner = `<rect x="1" y="3" width="10" height="3" fill="none" stroke="#222" stroke-width="0.8"/><path d="M1,3 H11 M3,3 H9 M6,3 V9" stroke="#222" stroke-width="0.9"/><circle cx="6" cy="9.5" r="0.7" fill="#222"/>`; break;
		case 'horn': inner = `<path d="M1,4.5 H4 V7.5 H1 Z M4,4.5 L11,1.5 V10.5 L4,7.5 Z" fill="none" stroke="#222" stroke-width="0.9"/>`; break;
		case 'dish': inner = `<path d="M9,1.5 C3,4 3,8 9,10.5" fill="none" stroke="#222" stroke-width="0.9"/><path d="M9,1.5 L5,6 M9,10.5 L5,6" stroke="#222" stroke-width="0.7"/><circle cx="5" cy="6" r="0.9" fill="#222"/>`; break;
		case 'yagi': inner = `<path d="M0.5,6 H11.5 M1.5,3 V9 M4,3.7 V8.3 M6.5,4.2 V7.8 M8.5,4.6 V7.4 M10.5,5 V7" stroke="#222" stroke-width="0.8" fill="none"/>`; break;
		case 'array': inner = `<rect x="0.5" y="2.5" width="11" height="7" fill="none" stroke="#222" stroke-width="0.8"/><rect x="1.8" y="4" width="1.6" height="4" fill="#222"/><rect x="4.2" y="4" width="1.6" height="4" fill="#222"/><rect x="6.6" y="4" width="1.6" height="4" fill="#222"/><rect x="9" y="4" width="1.6" height="4" fill="#222"/>`; break;
		case 'lensant': inner = `<polygon points="0.5,4.5 0.5,7.5 2,6" fill="none" stroke="#222" stroke-width="0.8"/><path d="M5,2 C8,4 8,8 5,10 C2,8 2,4 5,2 Z" fill="none" stroke="#222" stroke-width="0.9"/><path d="M2,6 L4.5,4 M2,6 L4.5,8 M5.5,4 H11 M5.5,8 H11" stroke="#222" stroke-width="0.7" fill="none"/>`; break;
		case 'waveguide': inner = `<rect x="1" y="4" width="6.5" height="5.5" fill="none" stroke="#222" stroke-width="0.9"/><path d="M1,4 L3,2.5 H10 L7.5,4 M7.5,9.5 L10,8 V2.5" fill="none" stroke="#222" stroke-width="0.8"/>`; break;
		case 'coax': inner = `<circle cx="6" cy="6" r="5" fill="none" stroke="#222" stroke-width="0.9"/><circle cx="6" cy="6" r="2.8" fill="none" stroke="#222" stroke-width="0.8"/><circle cx="6" cy="6" r="1" fill="#222"/>`; break;
		case 'emwave': inner = `<path d="M0.5,6 H11.5" stroke="#222" stroke-width="0.7"/><path d="M1,6 C2.5,1 3.5,1 5,6 C6.5,11 7.5,11 9,6 C9.8,3.5 10.5,3 11,3.5" fill="none" stroke="#222" stroke-width="0.9"/>`; break;
		case 'pattern': inner = `<path d="M6,6 C8.5,5 9.5,5.5 10.5,6 C9.5,6.5 8.5,7 6,6 C6,5 6.8,4.2 7.8,4 C7.8,4.6 7.3,5.5 6,6 C7.3,6.5 7.8,7.4 7.8,8 C6.8,7.8 6,7 6,6 C5.7,6.4 4.9,6.4 4.5,6 C4.9,5.6 5.7,5.6 6,6 Z" fill="none" stroke="#222" stroke-width="0.6"/>`; break;
		default: inner = `<rect x="1" y="2" width="10" height="8" fill="${color}" stroke="#333"/>`;
	}
	return `<svg width="14" height="14" viewBox="0 0 12 12">${inner}</svg>`;
}

/** Legacy single-figure state the webview hands back. */
interface CanvasReturnState {
	model: CanvasModel;
	editingBlock: boolean;
}

/** Phase 8c multi-figure state: one entry per tab, in tab order. */
interface FigureState {
	model: CanvasModel;
	dirty: boolean;
}
interface CanvasReturnV2 {
	v: 2;
	active: number;
	figures: FigureState[];
}

// Base64/UTF-8 round-trip helpers (the webview uses the same).
function decodeState(b64: string): { v2?: CanvasReturnV2; legacy?: CanvasReturnState } {
	const json = decodeURIComponent(escape(atob(b64)));
	const parsed = JSON.parse(json);
	if (parsed && parsed.v === 2 && Array.isArray(parsed.figures)) return { v2: parsed as CanvasReturnV2 };
	// Back-compat: the old single-model wrapper (or a bare model).
	const legacy: CanvasReturnState = (parsed && Array.isArray(parsed.nodes) && Array.isArray(parsed.edges))
		? { model: parsed as CanvasModel, editingBlock: false }
		: (parsed as CanvasReturnState);
	return { legacy };
}

/**
 * Edit that replaces a block's TikZ interior with `code`, or null when the
 * interior is already exactly `code` (nothing to change).
 */
export function replaceBlockInterior(
	doc: string,
	b: import('./tikzBlocks').TikzBlock,
	code: string,
): { from: number; to: number; insert: string } | null {
	// interior of the block: after the opening fence line, before the closing fence line
	const openEnd = doc.indexOf('\n', b.start);
	const interiorStart = openEnd >= 0 ? openEnd + 1 : b.start;
	const closingLineEnd = b.end - 1; // closing fence line minus trailing newline
	let closeStart = closingLineEnd;
	while (closeStart > interiorStart && doc[closeStart - 1] !== '\n') closeStart--;
	if (closeStart > interiorStart) {
		if (doc.slice(interiorStart, closeStart - 1) === code) return null; // unchanged — no edit
		return { from: interiorStart, to: closeStart - 1, insert: code };
	}
	// Bug-hunt cycle 5 (B14): degenerate EMPTY block (```tikz\n``` with no
	// content lines) — the closing fence starts exactly where the interior
	// would, so the scan above collapses. The old fallback inserted raw TeX
	// OUTSIDE the fences (with \begin{tikzpicture} stripped!), corrupting the
	// note. Replace the whole block region with a freshly fenced one instead.
	return { from: b.start, to: b.end, insert: '```tikz\n' + code + '\n```\n' };
}

async function getEditorStateForCanvas(): Promise<{ doc: string; cursor: number; blocks: import('./tikzBlocks').TikzBlock[] }> {
	const { findTikzBlocks } = await import('./tikzBlocks');
	const state = await joplin.commands.execute('editor.execCommand', { name: 'tikz-get-state', args: [] });
	if (!state || typeof state.doc !== 'string') {
		throw new CompileError('TikZ Renderer: could not read the editor. Open the note in the Markdown editor.');
	}
	return { doc: state.doc, cursor: state.cursor, blocks: findTikzBlocks(state.doc) };
}

/**
 * Reply to a `tikzCanvas:exportImage` request from the view (phase 8d).
 */
export type FigureExportResult =
	| { ok: true; filePath: string }
	| { ok: false; cancelled?: boolean; error?: string };

/** Supplied by index.ts (owns the shared CompilerService). */
export type ExportFigure = (
	label: string,
	model: CanvasModel,
	format: 'svg' | 'png' | 'pdf',
) => Promise<FigureExportResult>;

/** One import attempt in the dialog — the plugin owns the file picker. */
export interface ImportSvgsResponse {
	ok: boolean;
	cancelled?: boolean;
	error?: string;
	libraries?: SvgsLibrary['libraries'];
	added?: number;
	skipped?: number;
	/** The library the items were added to (for the toast). */
	library?: { id: string; name: string } | null;
}

export type ImportSvgs = (mode: 'file' | 'folder', libraryName: string | null) => Promise<ImportSvgsResponse>;

export interface RenameLibraryResponse {
	ok: boolean;
	error?: string;
	libraries?: SvgsLibrary['libraries'];
}

export type RenameLibrary = (id: string, name: string) => Promise<RenameLibraryResponse>;

/**
 * Opens the visual editor. `renderPreview`, `exportFigure` and
 * `readCachedPreviews` are supplied by index.ts, which owns the shared
 * CompilerService. §4.2: previews are a disk-cache-only PEEK here — compiles
 * happen on demand over `tikzCanvas:getPreview` after first paint.
 */
export async function openTikzCanvas(
	renderPreview?: (item: LibraryItem) => Promise<string | null>,
	exportFigure?: ExportFigure,
	libraries?: SvgsLibrary['libraries'],
	importSvgs?: ImportSvgs,
	renameLibrary?: RenameLibrary,
	readCachedPreviews?: () => Promise<Record<string, string | null>>,
	addImageItem?: (name: string, src: string) => Promise<any>,
	removeLibrary?: (id: string) => Promise<any>,
): Promise<CanvasEdits | null> {
	if (canvasBusy) {
		throw new CompileError('TikZ Canvas: already opening — wait for the dialog to close and try again.');
	}
	canvasBusy = true;
	try {
		return await openTikzCanvasInner(renderPreview, exportFigure, libraries, importSvgs, renameLibrary, readCachedPreviews, addImageItem, removeLibrary);
	} finally {
		canvasBusy = false;
	}
}

async function openTikzCanvasInner(
	renderPreview?: (item: LibraryItem) => Promise<string | null>,
	exportFigure?: ExportFigure,
	libraries?: SvgsLibrary['libraries'],
	importSvgs?: ImportSvgs,
	renameLibrary?: RenameLibrary,
	readCachedPreviews?: () => Promise<Record<string, string | null>>,
	addImageItem?: (name: string, src: string) => Promise<any>,
	removeLibrary?: (id: string) => Promise<any>,
): Promise<CanvasEdits | null> {
	const { doc, cursor, blocks } = await getEditorStateForCanvas();

	// The block under the cursor, if any. It is OFFERED to the user (via a
	// "Load it" banner in the dialog) but never forced: the canvas always
	// opens as a new, empty diagram, and only loads the block when the user
	// explicitly asks. Applying then replaces that block; otherwise a new
	// block is inserted.
	// Figure tabs (phase 8c): every tikz block WITH a canvas model becomes a
	// tab. A hand-written block under the cursor also opens as a (warned) tab
	// so it can be taken over — but untouched figures are never rewritten.
	const { figures, initialTab } = buildNoteFigures(blocks, cursor);

	// Library previews (§4.2 — the Linux "first load takes ~20 s" fix): the
	// dialog must PAINT FIRST. This is a disk-cache-only peek — zero Tectonic
	// compiles, instant even on a cold cache — and every card that still shows
	// the placeholder asks for its preview over `tikzCanvas:getPreview` once
	// the view is up; responses stream in one by one while the user can already
	// draw. The old code awaited a compile per built-in icon BEFORE setHtml.
	const tPeek = Date.now();
	const previews: Record<string, string | null> = readCachedPreviews ? await readCachedPreviews() : {};
	debugLog(`openTikzCanvas: preview cache peek ${Object.values(previews).filter((v) => v).length}/${CANVAS_LIBRARY.length} cached in ${Date.now() - tPeek}ms`);

	// One wrapper for both transports (dialog + undocked bridge): id → compiled
	// (or cached) preview SVG. renderPreview stays compile-on-miss, so the
	// stream also WARMS the disk cache for the next open.
	const getPreviewDep = async (id: string): Promise<string | null> => {
		const item = CANVAS_LIBRARY.find((i) => i.id === id);
		if (item && renderPreview) return await renderPreview(item);
		// v0.8.10: imported-library cards ask through the same batch hop; their
		// "preview" is the SVG bytes themselves. v0.9.3: consult the in-memory
		// library FIRST (the batch hop calls this once per card — a disk read of
		// the whole registry per id made a 50-icon library 50 JSON parses).
		if (typeof id === 'string' && id.indexOf('img:') === 0) {
			const want = id.slice(4);
			for (const l of (libraries || [])) for (const it of l.items) if (it.id === want && typeof it.src === 'string') return it.src;
			const lib = await loadSvgsLibrary(await joplin.plugins.dataDir());
			for (const l of lib.libraries) for (const it of l.items) if (it.id === want) return it.src;
		}
		return null;
	};

	// v0.8.9 startup fix: lazy library bytes. Init carries metadata only (see
	// libraryMeta), so the view fetches item srcs on demand — figure-used images
	// first, palette thumbnails in background chunks. One disk read per batch.
	const getLibraryImagesDep = async (ids: string[]): Promise<Record<string, string>> => {
		const out: Record<string, string> = {};
		if (!Array.isArray(ids) || ids.length === 0) return out;
		const want = new Set(ids.map(String));
		const lib = await loadSvgsLibrary(await joplin.plugins.dataDir());
		// v0.9.1: byte budget per hop — a photo-heavy library used to answer in one
		// multi-megabyte message (the "imported previews never appear" report).
		// The view re-requests whatever is missing, so a capped response simply
		// drains over more hops instead of failing whole.
		let budget = 1500 * 1024;
		for (const l of lib.libraries) for (const it of l.items) {
			if (!want.has(it.id)) continue;
			const size = typeof it.src === 'string' ? it.src.length : 0;
			if (size > budget && Object.keys(out).length > 0) continue; // leave for the next hop
			budget -= size;
			out[it.id] = it.src;
		}
		return out;
	};
	// v0.8.9: one IPC hop for N previews instead of N round-trips that used to
	// compete with the boot messages (the hide-bar call landed behind them).
	const getPreviewsBatchDep = async (ids: string[]): Promise<Record<string, string | null>> => {
		const out: Record<string, string | null> = {};
		await Promise.all((Array.isArray(ids) ? ids : []).map(async (id) => { out[id] = await getPreviewDep(id); }));
		return out;
	};

	// Reuse the session dialog (see ensureCanvasDialog). The content is
	// re-set on every open, so a stale page from a previous session can never
	// be shown.
	const handle = await ensureCanvasDialog();
	// isNew: the note has no figure tabs at all — the dialog is "a new diagram
	// at the cursor" (the view then shows its single auto-created tab as such).
	// v0.8.1: the rendering style (colour vs old B&W) is chosen in File ▸
	// Canvas settings… ▸ Export settings; the plugin setting is its hidden store.
	const renderStyle = (await joplin.settings.values(['iconRenderMode'])).iconRenderMode === 'bw' ? 'bw' : 'color';
	// v0.8.9: metadata-only library payload — the bytes arrive lazily via
	// tikzCanvas:getLibraryImages so first paint never waits on megabytes.
	const initJson = JSON.stringify({ figures, initialTab, isNew: figures.length === 0, libraries: libraryMeta(libraries), renderStyle });
	const tHtml = Date.now();
	// Dialog transport: NO inline init payload (inert-scripts anyway — the view
	// fetches it via getInit) and NO embedded previews; both used to bloat every
	// setHtml by megabytes once the library/figures grew (v0.8.7 perf).
	const html = buildHtml(initJson, false);
	await joplin.views.dialogs.setHtml(handle, html);
	debugLog(`openTikzCanvas: setHtml done in ${Date.now() - tHtml}ms — html=${Math.round(html.length / 1024)}KB initJson=${Math.round(initJson.length / 1024)}KB (${BUILD_TAG})`);

	// Reliable init + trace channel. The inline __TIKZ_INIT__ <script> in the
	// HTML never executes (Joplin injects the dialog HTML via innerHTML,
	// which inert-scripts it), so the webview ASKS for its init payload over
	// webviewApi.postMessage instead, and posts trace lines back the same way.
	// The router is shared with the undocked-window bridge (canvasMessages.ts),
	// so dialog and new-window transports can never drift apart.
	await initDebugLog();
	try {
		await (joplin.views.panels as any).onMessage(handle, async (message: any) =>
			routeCanvasMessage(message, {
				getInit: () => ({ figures, initialTab, isNew: figures.length === 0, build: BUILD_TAG, libraries: libraryMeta(libraries), renderStyle }),
				setRenderStyle: async (mode: string) => {
					await joplin.settings.setValue('iconRenderMode', mode === 'bw' ? 'bw' : 'color');
				},
				exportFigure,
				importSvgs,
				renameLibrary,
				addImageItem,
				removeLibrary,
				getPreview: getPreviewDep,
				getLibraryImages: getLibraryImagesDep,
				getPreviewsBatch: getPreviewsBatchDep,
				setDialogButtons: async (mode) => {
					// The native bar is empty while the user edits; the close
					// mechanism (a submit-id button) is restored only for the
					// Apply/Cancel handshake — Joplin can only close a dialog
					// through a submit-id button in this list.
					const t = Date.now(); // v0.8.8: when the bar actually hides is
					// the user-visible "canvas started" moment — log it.
					await joplin.views.dialogs.setButtons(handle, mode === 'hide' ? [] : [{ id: 'submit', title: ' ' }]);
					debugLog(`setDialogButtons(${mode}) done in ${Date.now() - t}ms`);
				},
				onUndock: (stateB64, tab) => undockFromDialog(stateB64, tab, figures, libraries, exportFigure, importSvgs, renameLibrary, renderPreview, addImageItem, removeLibrary, getLibraryImagesDep),
				log: (m) => debugLog(`[view] ${m}`),
			}),
		);
		debugLog(`openTikzCanvas: onMessage registered (${BUILD_TAG}, ${figures.length} figure tab(s))`);
	} catch (err) {
		debugLog(`openTikzCanvas: onMessage registration failed: ${(err as Error).message}`);
	}
	// The id must be one of Joplin's submit ids (ok/yes/confirm/submit) so the
	// in-canvas "Insert into note" button can trigger the same flow via a form
	// submit (UserWebviewIndex forwards it to the submit button).
	// Apply & Cancel moved into the dialog's own top bar (phase 10). Joplin's
	// native button bar still hosts invisible one-space-titled buttons: the
	// in-canvas Apply/Cancel submit the form, which Joplin forwards to the
	// submit button (findSubmitButton needs the id present), and a bare-id
	// button would otherwise render its raw id as the label. Escape still
	// cancels (the cancel entry keeps the Dialog's onCancel wired).
	// The in-canvas Apply/Cancel buttons (top bar) submit the form, which
	// Joplin forwards to the submit button — the dialog API has no close
	// method, so a submit-id button MUST exist in the list or the dialog can
	// never close. One blank-titled forwarder is the least visible form that
	// keeps that mechanism alive (a bare id would render as the label).
	// Boot-time forwarder: the form-forwarding close mechanism needs a
	// submit-id button in this list. The view hides it (live setButtons([])
	// right after boot) and restores it only for the Apply/Cancel handshake.
	await joplin.views.dialogs.setButtons(handle, [
		{ id: 'submit', title: ' ' },
	]);
	// KaTeX renders $$…$$ math labels on the canvas (js + css + the woff/woff2/
	// ttf fonts it references, all shipped as plugin assets).
	await joplin.views.dialogs.addScript(handle, './katex.min.css');
	await joplin.views.dialogs.addScript(handle, './katex.min.js');
	await joplin.views.dialogs.addScript(handle, './canvasView.js');
	// fitToContent=false gives the editor the full-size dialog (90vw × 90vh in
	// current Joplin — see user-webview-dialog.scss), instead of a dialog
	// shrunk to the content size.
	await joplin.views.dialogs.setFitToContent(handle, false);

	// v0.8.8: timestamp the open call — together with the view's first
	// 'script-eval-start' trace this splits Joplin-side iframe/host-page time
	// from our own boot work in debug.log.
	debugLog('openTikzCanvas: calling dialogs.open() now');
	const result = await joplin.views.dialogs.open(handle);
	if (!result || result.id === 'cancel') return null;

	// Extract the hidden model from formData (defensive against shape variations).
	const fd = result.formData || {};
	// The in-canvas Cancel button (top bar) submits the form with this flag set;
	// treat it exactly like Joplin's native Cancel button.
	if (String(deepFindFormValue(fd, 'canvasCancel') || '') === '1') return null;
	let b64 = fd?.canvasState ?? fd?.tikzcanvas?.canvasState;
	if (typeof b64 !== 'string' || !b64) {
		// fallback: search any nested value
		b64 = deepFindFormValue(fd, 'canvasState');
	}
	if (!b64) throw new CompileError('TikZ Renderer: the canvas returned no model. Please retry.');

	const state = decodeState(b64);
	// Return the edits to the caller (index.ts), which applies them and
	// re-renders — avoids a circular dependency and keeps side effects in one place.
	return editsFromState(state, doc, blocks, cursor, figures);
}

/** Tries to find a form value by name, however the dialog nests formData. */
function deepFindFormValue(obj: any, key: string): string | null {
	if (!obj || typeof obj !== 'object') return null;
	for (const k of Object.keys(obj)) {
		if (k === key && typeof obj[k] === 'string') return obj[k];
		const r = deepFindFormValue(obj[k], key);
		if (r) return r;
	}
	return null;
}

export type CanvasEdits = Array<{ from: number; to: number; insert: string }>;

// ---------------------------------------------------------------------------
// Shared canvas helpers (dialog + undocked window)
// ---------------------------------------------------------------------------

/** Builds the figure tabs for a note's tikz blocks (cursor block included). */
function buildNoteFigures(blocks: Array<{ start: number; end: number; content: string }>, cursor: number): { figures: Array<{ label: string; model: CanvasModel; hadModel: boolean; targetBlock: number }>; initialTab: number } {
	const figures: Array<{ label: string; model: CanvasModel; hadModel: boolean; targetBlock: number }> = [];
	let initialTab = 0;
	blocks.forEach((b, i) => {
		const inCursor = cursor >= b.start && cursor <= b.end;
		const m = parseCanvasModel(b.content);
		if (m || inCursor) {
			figures.push({
				// A figure renamed in a previous session stores its label inside
				// the model comment — prefer it so tabs keep their names across reopens.
				label: (m && typeof m.label === 'string' && m.label) || ('Fig ' + (i + 1)),
				model: m || { nodes: [], edges: [] },
				hadModel: !!m,
				targetBlock: i,
			});
			if (inCursor) initialTab = figures.length - 1;
		}
	});
	return { figures, initialTab };
}

/** Turns a decoded canvas state into note edits (shared by both apply paths). */
export function editsFromState(state: any, doc: any, blocks: any[], cursor: number, figures: Array<{ label: string; model: CanvasModel; hadModel: boolean; targetBlock: number }>): CanvasEdits {
	debugLog(`canvasApply: decoded state v${state.v2 ? 2 : 'legacy'}, figures=${state.v2 ? state.v2.figures.length : 1}, dirty=[${(state.v2?.figures || []).map((f: any) => (f.dirty ? 1 : 0)).join('')}]`);
	let edits: CanvasEdits = [];

	if (state.v2) {
		// Phase 8c multi-figure: existing tabs replace their block ONLY when
		// changed (dirty); "+" tabs insert a fresh fenced block after the last
		// tikz block in the note (or at the cursor if there is none).
		let plusAt = -1; // chained insertion offset for consecutive "+" tabs (B15)
		for (let i = 0; i < state.v2.figures.length; i++) {
			const fig = state.v2.figures[i];
			if (i < figures.length) {
				if (!fig.dirty) continue;
				const e = replaceBlockInterior(doc, blocks[figures[i].targetBlock], generateTikz(fig.model));
				if (e) edits.push(e);
			} else if (fig.model.nodes.length || fig.model.edges.length) {
				// Bug-hunt cycle 5 (B15): consecutive "+" tabs used to all insert at
				// the SAME offset, leaving their relative order to CM6's internal
				// handling of simultaneous changes. Chain the offsets so each new
				// block lands after the previous one — edits stay sorted and
				// non-overlapping by construction.
				if (plusAt < 0) plusAt = blocks.length ? blocks[blocks.length - 1].end : cursor;
				const insert = `\n\n\`\`\`tikz\n${generateTikz(fig.model)}\n\`\`\`\n`;
				edits.push({ from: plusAt, to: plusAt, insert });
				plusAt += insert.length;
			}
		}
	} else {
		// Legacy single-figure state (older dialog pages / harness fallbacks).
		const edited = state.legacy!;
		let targetIndex = -1;
		for (let i = 0; i < blocks.length; i++) {
			if (cursor >= blocks[i].start && cursor <= blocks[i].end) { targetIndex = i; break; }
		}
		const code = generateTikz(edited.model);
		if (edited.editingBlock && targetIndex >= 0) {
			const e = replaceBlockInterior(doc, blocks[targetIndex], code);
			if (e) edits.push(e);
		} else {
			const at = targetIndex >= 0 ? blocks[targetIndex].end : cursor;
			edits.push({ from: at, to: at, insert: `\n\n\`\`\`tikz\n${code}\n\`\`\`\n` });
		}
	}

	debugLog(`canvasApply: produced ${edits.length} edit(s)`);
	return edits;
}

// ---------------------------------------------------------------------------
// Undocked window (v0.7.0): a real OS window via Joplin's @electron/remote
// (see undock.ts). The dialog stays the fallback; undocking moves the canvas
// out and closes the dialog through its normal cancel path once the plugin
// confirms the new window is up. Unsaved edits travel with the request.
// ---------------------------------------------------------------------------

/** Assembles the self-contained HTML document for an undocked window. */
async function buildUndockHtml(initJson: string): Promise<string> {
	const installDir = await joplin.plugins.installationDir();
	const read = (f: string) => fs.readFileSync(path.join(installDir, f), 'utf8');
	const katexCss = read('katex.min.css');
	const katexJs = read('katex.min.js');
	const shim = read('undockShim.js');
	const view = read('canvasView.js');
	// embedInit=true: a real document DOES run inline <script>, so the init
	// payload rides along as the shim-failure fallback (previews still stream
	// over the bridge — nothing is embedded in the cards).
	const body = buildHtml(initJson, true);
	return '<!DOCTYPE html>\n<html>\n<head>\n<meta charset="utf-8">\n<title>TikZ Canvas</title>\n' +
		'<style>\n' + katexCss + '\n</style>\n' +
		'</head>\n<body style="margin:0;height:100vh;overflow:hidden;">\n' + body + '\n' +
		'<script>window.__TKZ_UNDOCK__ = { dir: "__TKZ_UNDOCK_DIR__" };<\/script>\n' +
		'<script>\n' + shim + '\n<\/script>\n' +
		'<script>\n' + view + '\n<\/script>\n' +
		'</body>\n</html>';
}

/** Handles `tikzCanvas:undock` from the dialog: build + open the new window. */
async function undockFromDialog(
	stateB64: string | null,
	tab: number,
	figures: Array<{ label: string; model: CanvasModel; hadModel: boolean; targetBlock: number }>,
	libraries: SvgsLibrary['libraries'] | undefined,
	exportFigure?: ExportFigure,
	importSvgs?: ImportSvgs,
	renameLibrary?: RenameLibrary,
	renderPreview?: (item: LibraryItem) => Promise<string | null>,
	addImageItem?: (name: string, src: string) => Promise<any>,
	removeLibrary?: (id: string) => Promise<any>,
	getLibraryImages?: (ids: string[]) => Promise<Record<string, string>>,
): Promise<{ ok: boolean; error?: string }> {
	if (!canUndock()) {
		const why = discoveryReason() || 'unknown';
		debugLog(`undockFromDialog: discovery failed: ${why}`);
		return { ok: false, error: `new windows are unavailable here (${why}) — see debug.log` };
	}

	// The undocked view's init comes from the state travelling with the request
	// (live, unsaved edits), not from the note — decode it once here. If that
	// fails, fall back to the note's figures.
	let undockFigures = figures.map((f) => ({ label: f.label, model: f.model, hadModel: f.hadModel }));
	let isNew = figures.length === 0;
	if (stateB64) {
		try {
			const st = decodeState(stateB64);
			if (st && st.v2 && Array.isArray(st.v2.figures)) {
				undockFigures = st.v2.figures.map((f: any) => ({ label: f.label || 'Figure', model: f.model || { nodes: [], edges: [] }, hadModel: true }));
			} else if (st && st.legacy && st.legacy.model) {
				undockFigures = [{ label: 'Figure', model: st.legacy.model, hadModel: true }];
			}
		} catch { /* keep the note figures */ }
	}
	// A diagram that ends up empty after decoding is a "new" diagram again.
	isNew = undockFigures.length === 0;
	const initTab = Math.max(0, Math.min(Number(tab) || 0, Math.max(0, undockFigures.length - 1)));
	const renderStyle = (await joplin.settings.values(['iconRenderMode'])).iconRenderMode === 'bw' ? 'bw' : 'color';
	const html = await buildUndockHtml(
		JSON.stringify({ figures: undockFigures, initialTab: initTab, isNew, libraries: libraryMeta(libraries), renderStyle }),
	);
	return await openUndockedCanvas({
		html,
		getInit: () => ({ figures: undockFigures, initialTab: initTab, isNew, build: BUILD_TAG, libraries: libraryMeta(libraries), renderStyle }),
		setRenderStyle: async (mode: string) => {
			await joplin.settings.setValue('iconRenderMode', mode === 'bw' ? 'bw' : 'color');
		},
		exportFigure,
		importSvgs,
		renameLibrary,
		addImageItem,
		removeLibrary,
		// §4.2: the undocked window streams its own previews over the bridge
		// (the shim exposes the same webviewApi.postMessage channel).
		getPreview: async (id: string) => {
			const item = CANVAS_LIBRARY.find((i) => i.id === id);
			return item && renderPreview ? await renderPreview(item) : null;
		},
		// v0.8.9: same lazy-bytes contract as the dialog transport.
		getLibraryImages,
		getPreviewsBatch: async (ids: string[]): Promise<Record<string, string | null>> => {
			const out: Record<string, string | null> = {};
			await Promise.all((Array.isArray(ids) ? ids : []).map(async (id) => {
				const item = CANVAS_LIBRARY.find((i) => i.id === id);
				out[id] = item && renderPreview ? await renderPreview(item) : null;
			}));
			return out;
		},
		log: (m) => debugLog(`[undock] ${m}`),
	});
}

/** Apply endpoint for undocked windows — called by index.ts via initUndock. */
export async function produceEditsForUndock(stateB64: string): Promise<CanvasEdits | null> {
	const { doc, cursor, blocks } = await getEditorStateForCanvas();
	const { figures } = buildNoteFigures(blocks, cursor);
	const state = decodeState(stateB64);
	debugLog(`undockApply: decoded state v${state.v2 ? 2 : 'legacy'}, figures=${state.v2 ? state.v2.figures.length : 1}`);
	return editsFromState(state, doc, blocks, cursor, figures);
}