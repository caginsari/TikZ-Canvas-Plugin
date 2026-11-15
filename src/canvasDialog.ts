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
import { generateTikz, parseCanvasModel, CANVAS_NODE_TYPES, CanvasModel } from './tikzGen';
import { CompileError } from './CompilerService';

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
	try {
		canvasDialog = await joplin.views.dialogs.create('tikzCanvas');
	} catch (err) {
		// A view with this ID survived a previous plugin session in the same
		// app run. Fall back to a unique ID so we get a fresh, usable dialog.
		console.warn('[tikz] canvas dialog create("tikzCanvas") failed, retrying with unique id:', (err as Error).message);
		canvasDialog = await joplin.views.dialogs.create('tikzCanvas-' + Date.now().toString(36));
	}
	return canvasDialog;
}

const CSS = `
:root { color-scheme: light dark; }
html, body { margin:0; padding:0; height:100%; font-family: var(--joplin-font-family, sans-serif); font-size:13px; color: var(--joplin-color, #333); }
#banner { background: var(--joplin-background-color-hover2, #ececec); padding: 4px 10px; color: var(--joplin-color2, #666); font-size:12px; }
#banner.warn { background:#fdecea; color:#c0392b; }
#toolbar { display:flex; align-items:center; gap:6px; flex-wrap:wrap; padding:6px 10px; border-bottom:1px solid var(--joplin-divider-color, #ccc); }
#toolbar button { border:1px solid var(--joplin-divider-color, #aaa); background:var(--joplin-background-color, #fff); color:var(--joplin-color, #333); border-radius:4px; padding:3px 8px; cursor:pointer; font-size:12px; }
#toolbar button.active { background: var(--joplin-color, #444); color: var(--joplin-background-color, #fff); }
#toolbar button svg { margin-right:5px; display:inline-block; vertical-align:middle; }
#toolbar .sep { width:1px; height:22px; background:var(--joplin-divider-color, #ccc); }
#wrap { height: calc(100% - 92px); overflow:auto; background: var(--joplin-background-color, #fff); cursor:default; }
#canvas { display:block; }
#hint { padding:3px 10px; font-size:11px; color:var(--joplin-color2, #777); }
.edge-line { stroke:var(--joplin-color2, #666); stroke-width:1.6; fill:none; pointer-events:none; }
.edge-hit { stroke:transparent; stroke-width:10; fill:none; cursor:pointer; }
.edge-dashed .edge-line { stroke-dasharray:6 4; }
.edge.selected .edge-line { stroke:#e67e22; stroke-width:2.4; }
.edge-label { fill:var(--joplin-color, #333); font-size:9px; pointer-events:none; text-anchor:middle; }
.node .glyph-body { pointer-events:none; }
.node .glyph-fg, .node .glyph-fg-thin, .node .glyph-dot, .node .glyph-thin { stroke:var(--joplin-color, #333); }
.node .glyph-fg { stroke-width:1.6; pointer-events:none; }
.node .glyph-fg-thin { stroke-width:1.2; pointer-events:none; }
.node .glyph-thin { stroke-width:0.8; pointer-events:none; }
.node .glyph-dot { fill:var(--joplin-color, #333); stroke:none; pointer-events:none; }
.node .glyph-dashed { stroke-dasharray:5 3; }
.node-label { fill:var(--joplin-color, #333); font-size:11px; text-anchor:middle; stroke:none; }
.fill-router { fill:#d6eaff; stroke:#222; stroke-width:1.4; }
.fill-switch { fill:#dff5df; stroke:#222; stroke-width:1.4; }
.fill-fw { fill:#fae3e0; stroke:#222; stroke-width:1.4; }
.fill-server { fill:#ffe9cf; stroke:#222; stroke-width:1.4; }
.fill-host { fill:#e8e8ff; stroke:#222; stroke-width:1.4; }
.fill-cloud { fill:#eee; stroke:#222; stroke-width:1.4; }
.fill-box { fill:#efe9fa; stroke:#222; stroke-width:1.4; }
.node.selected .glyph-body { stroke:#e67e22 !important; stroke-width:2.4 !important; }
.node.edge-source .glyph-body { stroke:#27ae60; stroke-width:2.2; }
.grid { stroke:var(--joplin-divider-color, #e0e0e0); stroke-width:0.6; }
.label-input { position:absolute; border:1px solid #ccc; border-radius:3px; font-size:12px; padding:2px 4px; z-index:10; }
`;

// Build the dialog HTML. initJson is embedded as a JS literal the webview reads.
function buildHtml(initJson: string): string {
	const paletteButtons = CANVAS_NODE_TYPES.map((nt) => {
		const color = { router: '#d6eaff', switch: '#dff5df', firewall: '#fae3e0', server: '#ffe9cf', host: '#e8e8ff', cloud: '#eee', box: '#efe9fa' }[nt.type] || '#eee';
		return `<button data-tool="add:${nt.type}" title="Add ${nt.label}">${miniGlyph(nt.type, color)}<span>${nt.label}</span></button>`;
	}).join('');

	return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${CSS}</style></head>
<body>
  <div id="banner"></div>
  <div id="toolbar">
    ${paletteButtons}
    <span class="sep"></span>
    <button data-tool="edge" title="Connect (solid edge)">🔗 Link</button>
    <button data-tool="edgeDashed" title="Connect (dashed edge)">〰 eBGP</button>
    <button data-tool="delete" title="Delete a node or edge">🗑 Delete</button>
    <button data-tool="select" title="Move / select">✋ Move</button>
  </div>
  <div id="wrap"><svg id="canvas" width="1000" height="640"><g id="gridLayer"></g><g id="edges"></g><g id="nodes"></g></svg></div>
  <div id="hint"></div>
  <form name="tikzcanvas"><input type="hidden" name="canvasState" id="canvasState" /></form>
  <script>window.__TIKZ_INIT__=${initJson};</script>
  <script>${inlineSvgDefs()}</script>
</body></html>`;
}

function inlineSvgDefs(): string {
	// arrow marker + grid helper injected fresh per open
	return `(function(){var svg=document.getElementById('canvas');var defs=document.createElementNS('http://www.w3.org/2000/svg','defs');
var m=document.createElementNS('http://www.w3.org/2000/svg','marker');m.setAttribute('id','arrow');m.setAttribute('markerWidth','8');m.setAttribute('markerHeight','8');m.setAttribute('refX','6');m.setAttribute('refY','3');m.setAttribute('orient','auto');m.setAttribute('class','glyph-fg');
var p=document.createElementNS('http://www.w3.org/2000/svg','path');p.setAttribute('d','M0,0 L6,3 L0,6 z');var c=getComputedStyle(document.body).getPropertyValue('--joplin-color')||'#333';p.setAttribute('fill',c.trim()||'#333');m.appendChild(p);defs.appendChild(m);svg.appendChild(defs);
drawGrid();
function drawGrid(){var g=document.getElementById('gridLayer')||svg;for(var x=45;x<1000;x+=45){var l=document.createElementNS('http://www.w3.org/2000/svg','line');l.setAttribute('x1',x);l.setAttribute('y1',0);l.setAttribute('x2',x);l.setAttribute('y2',640);g.appendChild(l);}for(var y=45;y<640;y+=45){var l2=document.createElementNS('http://www.w3.org/2000/svg','line');l2.setAttribute('x1',0);l2.setAttribute('y1',y);l2.setAttribute('x2',1000);l2.setAttribute('y2',y);g.appendChild(l2);}}
})();`;
}

function miniGlyph(type: string, color: string): string {
	const rect = `<circle cx="6" cy="6" r="5" fill="${color}" stroke="#333"/>`;
	const switchGlyph = `<rect x="1" y="1" width="10" height="10" fill="${color}" stroke="#333"/>`;
	const cloudGlyph = `<ellipse cx="6" cy="6" rx="6" ry="4" fill="${color}" stroke="#333"/>`;
	const rectGlyph = `<rect x="1" y="2" width="10" height="8" fill="${color}" stroke="#333"/>`;
	switch (type) {
		case 'router': return `<svg width="14" height="14" viewBox="0 0 12 12">${rect}</svg>`;
		case 'switch': return `<svg width="14" height="14" viewBox="0 0 12 12">${switchGlyph}</svg>`;
		case 'cloud': return `<svg width="14" height="14" viewBox="0 0 12 12">${cloudGlyph}</svg>`;
		default: return `<svg width="14" height="14" viewBox="0 0 12 12">${rectGlyph}</svg>`;
	}
}

// Base64/UTF-8 round-trip helpers (the webview uses the same).
function decodeModel(b64: string): CanvasModel {
	const json = decodeURIComponent(escape(atob(b64)));
	return JSON.parse(json);
}

async function getEditorStateForCanvas(): Promise<{ doc: string; cursor: number; blocks: import('./tikzBlocks').TikzBlock[] }> {
	const { findTikzBlocks } = await import('./tikzBlocks');
	const state = await joplin.commands.execute('editor.execCommand', { name: 'tikz-get-state', args: [] });
	if (!state || typeof state.doc !== 'string') {
		throw new CompileError('TikZ Renderer: could not read the editor. Open the note in the Markdown editor.');
	}
	return { doc: state.doc, cursor: state.cursor, blocks: findTikzBlocks(state.doc) };
}

export async function openTikzCanvas(): Promise<CanvasEdits | null> {
	if (canvasBusy) {
		throw new CompileError('TikZ Canvas: already opening — wait for the dialog to close and try again.');
	}
	canvasBusy = true;
	try {
		return await openTikzCanvasInner();
	} finally {
		canvasBusy = false;
	}
}

async function openTikzCanvasInner(): Promise<CanvasEdits | null> {
	const { doc, cursor, blocks } = await getEditorStateForCanvas();

	// The block under the cursor, if any; otherwise we'll insert a new one.
	let targetIndex = -1;
	for (let i = 0; i < blocks.length; i++) {
		const b = blocks[i];
		if (cursor >= b.start && cursor <= b.end) { targetIndex = i; break; }
	}

	let model: CanvasModel | null = null;
	let hadModel = false;
	let isNew = false;

	if (targetIndex >= 0) {
		model = parseCanvasModel(blocks[targetIndex].content);
		hadModel = !!model;
		if (!model) model = { nodes: [], edges: [] };
	} else {
		isNew = true;
		model = { nodes: [], edges: [] };
	}

	// Reuse the session dialog (see ensureCanvasDialog). The content is
	// re-set on every open, so a stale page from a previous session can never
	// be shown.
	const handle = await ensureCanvasDialog();
	const initJson = JSON.stringify({ model, isNew, hadModel });
	await joplin.views.dialogs.setHtml(handle, buildHtml(initJson));
	await joplin.views.dialogs.setButtons(handle, [
		{ id: 'apply', title: 'Apply & insert' },
		{ id: 'cancel', title: 'Cancel' },
	]);
	await joplin.views.dialogs.addScript(handle, './canvasView.js');
	await joplin.views.dialogs.setFitToContent(handle, true);

	const result = await joplin.views.dialogs.open(handle);
	if (!result || result.id === 'cancel') return null;

	// Extract the hidden model from formData (defensive against shape variations).
	const fd = result.formData || {};
	let b64 = fd?.canvasState ?? fd?.tikzcanvas?.canvasState;
	if (typeof b64 !== 'string' || !b64) {
		// fallback: search any nested value
		b64 = deepFindFormValue(fd, 'canvasState');
	}
	if (!b64) throw new CompileError('TikZ Renderer: the canvas returned no model. Please retry.');

	const edited = decodeModel(b64);
	const code = generateTikz(edited);

	// Compute the edit that replaces (or inserts) the block's content.
	let edits: Array<{ from: number; to: number; insert: string }> = [];
	if (targetIndex >= 0) {
		const b = blocks[targetIndex];
		// interior of the block: after the opening fence line, before the closing fence line
		const openEnd = doc.indexOf('\n', b.start);
		const interiorStart = openEnd >= 0 ? openEnd + 1 : b.start;
		const closingLineEnd = b.end - 1; // closing fence line minus trailing newline
		let closeStart = closingLineEnd;
		while (closeStart > interiorStart && doc[closeStart - 1] !== '\n') closeStart--;
		if (closeStart > interiorStart) {
			edits.push({ from: interiorStart, to: closeStart - 1, insert: code });
		} else {
			edits.push({ from: b.end, to: b.end, insert: `\n${code.replace(/\\begin\{tikzpicture\}/, '')}\n` });
		}
	} else {
		// insert a fresh fenced block at the cursor
		edits.push({ from: cursor, to: cursor, insert: `\n\n\`\`\`tikz\n${code}\n\`\`\`\n` });
	}

	// Return the edits to the caller (index.ts), which applies them and
	// re-renders — avoids a circular dependency and keeps side effects in one place.
	return edits;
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