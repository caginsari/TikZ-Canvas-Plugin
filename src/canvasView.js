// TikZ Canvas — visual diagram editor running inside the plugin's Joplin
// dialog webview. Plain JS + SVG; the shared TikZ generator comes from
// tikzGen.ts (bundled in by webpack), so the Source panel always shows
// exactly the code that Apply will insert.
//
// The plugin embeds initial state in the page as window.__TIKZ_INIT__ =
//   { model: {nodes, edges}, isNew: bool, hadModel: bool }
// and reads the edited model back from a hidden form field (name
// "canvasState", base64-encoded JSON) via the dialog's formData mechanism.
//
// View model: all diagram content is drawn in WORLD pixels
// (1 cm = PX_PER_CM world px, y flipped vs TikZ) inside one #viewport <g>.
// Pan and zoom only change that group's transform (translate + scale), so
// the rendering stays fully vector and crisp at any zoom. The selection
// overlay (bounding box, handles) lives OUTSIDE the viewport in screen
// space so handles keep a constant pixel size at every zoom.
//
// Element transform convention (matches the TikZ export): a node is drawn
// at the glyph origin, then scaled, then rotated, then shifted — i.e.
// screen = view · shift · rotate(-θ) · scale · glyph. TikZ rotation θ is
// counterclockwise in y-up coordinates, which is -θ in y-down screen
// coordinates (SVG rotate(-θ)).
//
// Drag performance rule: while an element is being moved/resized/rotated we
// only patch its transform attribute plus the dependent layers (edges,
// overlay, source, inspector) — a full re-render happens on pointer-up.

(function () {
	'use strict';

	// v0.8.8 startup instrumentation: FIRST executable statement of the view.
	// Its debug.log line ('[view] view: script-eval-start') vs the plugin's
	// 'calling dialogs.open' line splits "Joplin mounting the dialog iframe /
	// loading its host page" from "our own boot work" — the two halves of the
	// user-reported slow first start. trace() is a hoisted function declaration,
	// so it is callable here before its definition below.
	var viewT0 = (typeof performance !== 'undefined' ? performance.now() : Date.now());
	trace('view: script-eval-start');

	// v0.8.9 startup fix: hide the native button bar at the FIRST statement of the
	// view instead of after first paint — the user-visible "canvas started" moment
	// (the blank cancel pill in the lower-right corner) then ends ~0.2 s into the
	// click rather than after boot + preview traffic. Inlined guard because the
	// shared postPluginMessage helper lives in a nested scope further down. If
	// the view dies mid-boot Escape still cancels (the Dialog's onCancel stays).
	(function earlyHide() {
		if (!window.webviewApi || typeof window.webviewApi.postMessage !== 'function') return;
		try {
			var p = window.webviewApi.postMessage({ type: 'tikzCanvas:hideDialogButtons' });
			if (p && typeof p.catch === 'function') p.catch(function () { });
		} catch (e) { }
	})();

	// v0.8.1: 'color' (current look) or 'bw' (old v0.7 silhouette icons + Roman
	// font). Chosen in File ▸ Canvas settings… ▸ Export settings; the plugin
	// persists it and gates rasterisation/compilation on it. Declared at IIFE
	// top so every scope below (settings dialog, bootStart) sees one binding.
	var renderStyle = 'color';

	// v0.8.9 startup fix: lazy library bytes. The init payload carries item
	// METADATA only (id/label/hash), so first paint and the native-bar hide never
	// wait on megabytes of base64 over IPC; `src` arrives in batches through
	// tikzCanvas:getLibraryImages (figure-used images first, palette thumbnails
	// in background chunks). libSrcCache is session-scoped: one fetch per item.
	var libSrcCache = {};
	var libImgPending = {};
	var libImgQueue = [];
	var libImgRetry = {}; // v0.9.3: per-id retry counter so a deleted item can't loop forever
	var libImgScheduled = false;
	// v0.8.9: render() lives INSIDE start(), so the top-level lazy-image helpers
	// repaint through this hook (start() assigns it right after boot).
	var viewRepaint = null;

	// Explicit .ts extension: webpack resolves it fine, and it keeps the view
	// loadable from Node-based test harnesses (plain './tikzGen' is not).
	var tikzGen = require('./tikzGen.ts');
	var canvasHistory = require('./canvasHistory');

	var DEFAULT_INIT = { model: { nodes: [], edges: [] }, isNew: true, hadModel: false };

	// Trace lines go to the plugin's debug.log via webviewApi.postMessage.
	// Must NEVER break the view (e.g. in the standalone test harness).
	function trace(msg) {
		try {
			if (window.webviewApi && typeof window.webviewApi.postMessage === 'function') {
				var p = window.webviewApi.postMessage({ type: 'tikzCanvas:log', msg: String(msg) });
				if (p && typeof p.catch === 'function') p.catch(function () {});
			}
		} catch (e) { /* ignore */ }
	}

	function start(init) {
	var first = (init.figures && init.figures[0] && init.figures[0].model) || init.model;
	trace('boot: init nodes=' + ((first && first.nodes) || []).length + ' edges=' + ((first && first.edges) || []).length +
		' figures=' + ((init.figures && init.figures.length) || (init.model ? 1 : 0)) +
		' isNew=' + init.isNew + ' hadModel=' + init.hadModel + ' build=' + (init.build || 'unknown'));

	function mapNode(n) {
		var m = {
			id: n.id, type: n.type, x: n.x, y: n.y, label: n.label || '',
			scaleX: n.scaleX || 1, scaleY: n.scaleY || 1, rotation: n.rotation || 0,
			snippet: n.snippet || undefined,
		};
		passStyle(m, n); // Inspector v2 style fields (phase 8a)
		if (n.pts) m.pts = n.pts.map(function (p) { return [p[0], p[1]]; }); // stroke geometry (phase 8b)
		if (n.group) m.group = n.group; // group membership (v0.8.0) — survives reopen like every other field
		if (n.imageId) m.imageId = n.imageId; // imported SVG asset (phase 9)
		// Content hash of the placed artwork (v0.3.11): lets the resolver find the
		// item again after a library re-import assigned it a fresh id elsewhere.
		if (n.imageHash) m.imageHash = n.imageHash;
		// v0.9.8: reopen must not lose paint order or the inline artwork copy —
		// the old whitelist dropped node z (z-order) and imgSrc (the self-contained
		// copy of a removed library's icon). imgAspect/imgInk ride along so the
		// reopened canvas doesn't re-measure asynchronously (healImageAspects
		// still backfills them for older documents).
		if (typeof n.z === 'number') m.z = n.z;
		if (typeof n.imgSrc === 'string' && n.imgSrc) m.imgSrc = n.imgSrc;
		if (typeof n.imgAspect === 'number') m.imgAspect = n.imgAspect;
		if (n.imgInk && typeof n.imgInk === 'object') m.imgInk = { l: n.imgInk.l, t: n.imgInk.t, r: n.imgInk.r, b: n.imgInk.b };
		// v0.9.6: legacy scaled shapes migrate to cm dimensions on load (scale
		// would otherwise multiply the stroke width — see shapeDimsCm). NODE_DEFS
		// is not populated yet when the first figures load, so look the base
		// extents up in the shared CANVAS_TYPES registry.
		if (isShapeType(n.type)) {
			var ct0 = null;
			for (var ti0 = 0; ti0 < tikzGen.CANVAS_TYPES.length; ti0++) {
				if (tikzGen.CANVAS_TYPES[ti0].type === n.type) { ct0 = tikzGen.CANVAS_TYPES[ti0]; break; }
			}
			if (ct0) {
				// PX_PER_CM is declared later in start() — the first figures load
				// before it is assigned, so fall back to its constant value (45).
				var pxc0 = PX_PER_CM || 45;
				var sx0 = n.scaleX || 1, sy0 = n.scaleY || 1;
				if (m.widthCm === undefined && sx0 !== 1) m.widthCm = r2((ct0.rx * 2 * sx0) / pxc0);
				if (m.heightCm === undefined && sy0 !== 1) m.heightCm = r2((ct0.ry * 2 * sy0) / pxc0);
				if (m.widthCm !== undefined || m.heightCm !== undefined) { m.scaleX = 1; m.scaleY = 1; }
			}
		}
		return m;
	}

	function passStyle(dst, src) {
		for (var i = 0; i < tikzGen.STYLE_KEYS.length; i++) {
			var k = tikzGen.STYLE_KEYS[i];
			if (src[k] !== undefined) dst[k] = src[k];
		}
	}

	// The node's style fields as a plain object (stable key order — used for
	// change detection in the snippet editor).
	function styleFields(n) {
		var o = {};
		for (var i = 0; i < tikzGen.STYLE_KEYS.length; i++) {
			var k = tikzGen.STYLE_KEYS[i];
			if (n[k] !== undefined) o[k] = n[k];
		}
		return o;
	}

	// ---------- figures (phase 8c): one tab per diagram in the note ----------
	// Each figure owns its model, undo/redo history and view state (pan/zoom/
	// selection). The closure vars `model` and `history` below always alias
	// the ACTIVE figure's slot, so no other code needs to know about tabs.
	function makeFigure(label, hadModel, m) {
		var fig = {
			label: label,
			hadModel: !!hadModel,
			model: {
				nodes: ((m && m.nodes) || []).map(mapNode),
				// Keep EVERY edge field across a reopen — this mapping used to keep
				// only {from,to,label,dashed}, silently dropping user stroke colours,
				// widths and (v0.8.0) line styles/arrowheads whenever a note was
				// reopened: the canvas forgot what Apply had written.
				edges: ((m && m.edges) || []).map(function (e) {
					var out = { from: e.from, to: e.to, label: e.label || '', dashed: !!e.dashed };
					if (e.lineStyle === 'solid' || e.lineStyle === 'dashed' || e.lineStyle === 'dotted' || e.lineStyle === 'dashdot') out.lineStyle = e.lineStyle;
					// Routing (v0.8.6): the whitelist must not eat elbow/zigzag/curve.
					if (e.route === 'elbow' || e.route === 'zigzag' || e.route === 'curve') out.route = e.route;
					if (e.arrow === 'end' || e.arrow === 'both') out.arrow = e.arrow;
					if (typeof e.color === 'string' && e.color) out.color = e.color;
					if (typeof e.width === 'number') out.width = e.width;
					// Graphic Styles (v0.8.4): explicit tips + paint options survive
					// a reopen like every other field — the whitelist must not eat them.
					var TIP_STYLES = ['none', 'arrow', 'open', 'stealth', 'bar'];
					if (TIP_STYLES.indexOf(e.startArrow) !== -1) out.startArrow = e.startArrow;
					if (TIP_STYLES.indexOf(e.endArrow) !== -1) out.endArrow = e.endArrow;
					if (typeof e.startArrowW === 'number') out.startArrowW = e.startArrowW;
					if (typeof e.endArrowW === 'number') out.endArrowW = e.endArrowW;
					if (typeof e.opacity === 'number') out.opacity = e.opacity;
					if (e.lineCap === 'butt' || e.lineCap === 'round') out.lineCap = e.lineCap;
					if (e.lineJoin === 'miter' || e.lineJoin === 'round') out.lineJoin = e.lineJoin;
					// v0.9.8: edge z-order survives a reopen too (zOrder writes dense z on
					// edges as well; the whitelist used to drop it).
					if (typeof e.z === 'number') out.z = e.z;
					// v0.9.11: the pins a link attaches to (B54 — the whitelist used to
					// drop them, so a reopened note re-picked pins by nearest-centre).
					if (typeof e.fromPort === 'string' && e.fromPort) out.fromPort = e.fromPort;
					if (typeof e.toPort === 'string' && e.toPort) out.toPort = e.toPort;
					return out;
				}),
			},
			history: canvasHistory.createHistory(200),
			panX: 0, panY: 0, zoom: 1, selected: null,
			dirty: false, fitted: false,
		};
		// A renamed figure stores its label inside the model comment so it survives
		// Apply → note → reopen (the dialog prefers model.label over "Fig N").
		if (m && typeof m.label === 'string' && m.label) fig.model.label = m.label;
		// v0.9.8: the render-output + canvas background fields must survive a
		// reopen like the label. The model above is rebuilt from nodes/edges only,
		// which silently dropped these: a transparent render background was
		// forgotten on reopen — switching back to white then compared equal and
		// reported "no change" — and any later Apply would have erased the saved
		// render settings.
		if (m) {
			if (typeof m.background === 'string' && m.background) fig.model.background = m.background;
			if (typeof m.renderBg === 'string' && m.renderBg) fig.model.renderBg = m.renderBg;
			if (typeof m.renderRegion === 'string' && m.renderRegion) fig.model.renderRegion = m.renderRegion;
			if (typeof m.regionX === 'number') fig.model.regionX = m.regionX;
			if (typeof m.regionY === 'number') fig.model.regionY = m.regionY;
			if (typeof m.regionW === 'number') fig.model.regionW = m.regionW;
			if (typeof m.regionH === 'number') fig.model.regionH = m.regionH;
		}
		return fig;
	}

	// Imported SVG libraries (phase 9) — plain data, resolved by id on render.
	function normalizeLibraries(raw) {
		if (!Array.isArray(raw)) return [];
		return raw.map(function (l) {
			if (!l || typeof l !== 'object') return null;
			// v0.8.9: items may arrive WITHOUT src (metadata-only init payload);
			// the bytes are fetched on demand into libSrcCache.
			var items = Array.isArray(l.items) ? l.items.filter(function (i) { return i && typeof i.id === 'string' && i.id; }).map(function (i) {
				return {
					id: i.id,
					label: typeof i.label === 'string' && i.label ? i.label : i.id,
					src: typeof i.src === 'string' ? i.src : undefined,
					hash: typeof i.hash === 'string' && i.hash ? i.hash : undefined,
				};
			}) : [];
			return {
				id: typeof l.id === 'string' && l.id ? l.id : ('lib-' + items.length + '-' + String(items[0] && items[0].id || Math.random().toString(36).slice(2, 8))),
				name: typeof l.name === 'string' && l.name ? l.name : 'Ungrouped',
				items: items,
			};
		}).filter(Boolean);
	}
	var importedLibraries = normalizeLibraries(init.libraries);
	viewRepaint = render; // v0.8.9: expose the in-start render() to top-level helpers
	// v0.8.9 startup fix: bytes for images the figures actually use go out
	// immediately (one batch); the rest of the library follows in background
	// chunks so palette thumbnails fill without ever blocking paint or the
	// native-bar hide.
	var usedImg = {};
	try {
		var figsInit = (init && init.figures) || [];
		for (var fui = 0; fui < figsInit.length; fui++) {
			var nsInit = (figsInit[fui].model && figsInit[fui].model.nodes) || [];
			for (var nii = 0; nii < nsInit.length; nii++) if (nsInit[nii].imageId) usedImg[nsInit[nii].imageId] = 1;
		}
	} catch (e) { /* boot must never die on this */ }
	requestLibImages(Object.keys(usedImg));
	setTimeout(function () {
		var rest = [];
		for (var lri = 0; lri < importedLibraries.length; lri++) {
			var itsRest = importedLibraries[lri].items || [];
			for (var jri = 0; jri < itsRest.length; jri++) if (!libSrcCache[itsRest[jri].id]) rest.push(itsRest[jri].id);
		}
		requestLibImages(rest);
	}, 1500);

	var figures = (init.figures && init.figures.length)
		? init.figures.map(function (f) { return makeFigure(f.label || 'Figure', f.hadModel, f.model); })
		: [makeFigure('Figure', init.hadModel, init.model)]; // legacy single-figure init
	if (!figures.length) figures.push(makeFigure('New', false, null));
	var initialFigCount = figures.length;
	var activeFig = Math.max(0, Math.min(init.initialTab || 0, figures.length - 1));

	// ---------- undo / redo (phase 7) ----------
	// One history entry per user operation: add, move, resize, rotate, nudge,
	// delete, duplicate, label edit, snippet edit, source commit, edge create.
	// Each snapshot is a deep copy of {nodes, edges, selected} taken BEFORE the
	// mutation it describes. Undo/redo restore a whole snapshot and re-render,
	// so canvas, Inspector and Source (all derived from `model` on every
	// render) can never desync. History is per-figure (phase 8c).
	var model = figures[activeFig].model;
	var history = figures[activeFig].history;

	function snapshot() {
		var s = {
			nodes: model.nodes, edges: model.edges, selected: selected,
			selectedMulti: selectedMulti.slice(),
		};
		// v0.9.5: render output settings (background / region) ride the undo history
		// too — otherwise Ctrl+Z after changing them would silently do nothing.
		for (var i = 0; i < RENDER_MODEL_KEYS.length; i++) {
			var k = RENDER_MODEL_KEYS[i];
			if (model[k] !== undefined) s[k] = model[k];
		}
		return JSON.parse(JSON.stringify(s));
	}
	// v0.9.8: `background` (the canvas background colour) joins the list — its
	// change handler records an undo step, but the snapshot didn't carry it, so
	// Ctrl+Z after picking a background colour did nothing.
	var RENDER_MODEL_KEYS = ['background', 'renderBg', 'renderRegion', 'regionX', 'regionY', 'regionW', 'regionH'];

	// Record one undo step. `preSnap` is the state captured before the
	// mutation; when omitted the current (not-yet-mutated) state is used.
	function recordStep(preSnap) {
		history.push(preSnap || snapshot());
		figures[activeFig].dirty = true; // phase 8c: Apply only writes changed figures
		updateHistoryButtons();
	}

	function applySnapshot(snap) {
		model.nodes = snap.nodes || [];
		model.edges = snap.edges || [];
		// v0.9.5: restore (or clear) the render output settings with the snapshot.
		for (var ri = 0; ri < RENDER_MODEL_KEYS.length; ri++) {
			var rk = RENDER_MODEL_KEYS[ri];
			if (snap[rk] !== undefined) model[rk] = snap[rk]; else delete model[rk];
		}
		selected = null;
		if (snap.selected && snap.selected.kind === 'node' && nodeById(snap.selected.id)) {
			selected = { kind: 'node', id: snap.selected.id };
		} else if (snap.selected && snap.selected.kind === 'edge' && model.edges[snap.selected.index]) {
			selected = { kind: 'edge', index: snap.selected.index };
		}
		selectedMulti = (snap.selectedMulti || []).filter(function (id) {
			return nodeById(id);
		});
		edgeSource = null; edgeSourcePort = null; connectDrag = null; dragOp = null;
		render();
	}

	function closeTransientEditors() {
		if (snippetTimer) { clearTimeout(snippetTimer); snippetTimer = null; }
		closeLabelEdit(false);
		endSourceEdit();
	}

	function doUndo() {
		if (!history.canUndo()) return;
		if (dragOp || connectDrag || panning) return; // never undo mid-gesture
		closeTransientEditors();
		var prev = history.popUndo();
		history.stashRedo(snapshot());
		applySnapshot(prev);
	}

	function doRedo() {
		if (!history.canRedo()) return;
		if (dragOp || connectDrag || panning) return;
		closeTransientEditors();
		var next = history.popRedo();
		history.pushNoClear(snapshot());
		applySnapshot(next);
	}

	function updateHistoryButtons() {
		var u = document.getElementById('undoBtn');
		var r = document.getElementById('redoBtn');
		if (u) u.disabled = !history.canUndo();
		if (r) r.disabled = !history.canRedo();
	}

	// THE canvas↔TikZ constant: 1 cm = PX_PER_CM px at 100% zoom. Rulers,
	// drag math and exported coordinates all derive from it.
	var PX_PER_CM = 45;
	var SNAP = 0.25; // cm
	// Phase 8e: grid snapping is a toggleable work mode (toolbar button). All
	// placement/drag/commit conversions funnel through toCm() or snapCmPt(),
	// which both read this flag — no other code knows about the toggle.
	var snapEnabled = true;
	function gridSnap(v) { return snapEnabled ? Math.round(v / SNAP) * SNAP : v; }
	var RULER = 24; // px, ruler width/height
	var ZOOM_MIN = 0.5, ZOOM_MAX = 4;
	var SCALE_MIN = 0.2, SCALE_MAX = 10;

	// View state: screen_px = world_px * zoom + pan.
	var zoom = 1;
	var panX = 0, panY = 0;

	// Glyph half-extents in world px, matching the TikZ icons 1:1
	// (mm × PX_PER_CM / 10) so the canvas looks like the compiled output.
	// Per-type metadata is derived from the shared registry (tikzGen.CANVAS_TYPES)
	// — that table is the single place to add/rename a node type. See README →
	// "Extending the canvas".
	var NODE_DEFS = {};
	tikzGen.CANVAS_TYPES.forEach(function (t) {
		NODE_DEFS[t.type] = { rx: t.rx, ry: t.ry, label: t.label };
	});
	// Imported SVG assets are not a built-in type: fixed-size box + the SVG
	// drawn inside, rendered from the library registry by id.
	NODE_DEFS.image = { rx: 40, ry: 25, label: 'Image' };
	var ICON_TYPES = { router: 1, switch: 1, firewall: 1, server: 1, host: 1, cloud: 1, box: 1,
		database: 1, laptop: 1, mobile: 1, printer: 1, ap: 1, internet: 1,
		modem: 1, vpn: 1, monitor: 1, image: 1,
		// Electrical & Electronic library
		resistor: 1, reszig: 1, capacitor: 1, ecap: 1, inductor: 1, transformer: 1,
		diode: 1, led: 1, battery: 1, ground: 1, acsource: 1, vsource: 1,
		isource: 1, spst: 1, npn: 1, nmos: 1, opamp: 1, andgate: 1, orgate: 1,
		notgate: 1, nandgate: 1, xorgate: 1, chip: 1, motor: 1,
		// Legacy glyphs (v0.9.9 Physics / EM) — hidden from the library, still drawn
		axes: 1, mass: 1, pulley: 1, spring: 1, pendulum: 1, incline: 1,
		projectile: 1, wave: 1, lensconvex: 1, lensconcave: 1, prism: 1,
		mirror: 1, atom: 1, orbit: 1,
		dipole: 1, monopole: 1, loop: 1, patch: 1, horn: 1, dish: 1, yagi: 1,
		array: 1, lensant: 1, waveguide: 1, coax: 1, emwave: 1, pattern: 1 };
	var AUTO_LABEL_PREFIX = {};
	tikzGen.CANVAS_TYPES.forEach(function (t) { AUTO_LABEL_PREFIX[t.type] = t.autoPrefix; });

	// v0.9.6: basic shapes (rect/circle/diamond) size by explicit cm DIMENSIONS,
	// not by scale — TikZ `scale=` multiplies the stroke width too, which the
	// user reported as a bug. The canvas mirrors tikzGen.shapeDimsCm exactly.
	function isShapeType(t) { return t === 'rect' || t === 'circle' || t === 'diamond'; }
	function shapeDimsCm(n) {
		var d = NODE_DEFS[n.type] || NODE_DEFS.rect;
		var bw = (d.rx * 2) / PX_PER_CM, bh = (d.ry * 2) / PX_PER_CM;
		if (n.type === 'circle') {
			var w = n.widthCm !== undefined ? n.widthCm : (n.heightCm !== undefined ? n.heightCm : bw);
			var h = n.heightCm !== undefined ? n.heightCm : w;
			return { w: w, h: h };
		}
		return {
			w: n.widthCm !== undefined ? n.widthCm : bw,
			h: n.heightCm !== undefined ? n.heightCm : bh,
		};
	}

	// ---------- coordinate helpers ----------
	function toWorld(x, y) { return [x * PX_PER_CM, -y * PX_PER_CM]; }
	function toScreen(x, y) {
		var w = toWorld(x, y);
		return [w[0] * zoom + panX, w[1] * zoom + panY];
	}
	function toCm(sx, sy) {
		var x = (sx - panX) / (zoom * PX_PER_CM);
		var y = -(sy - panY) / (zoom * PX_PER_CM);
		// 2 decimals always (export precision); snap conditional on the work mode.
		return [r2(gridSnap(x)), r2(gridSnap(y))];
	}
	function worldToScreen(wx, wy) { return [wx * zoom + panX, wy * zoom + panY]; }

	// Pointer capture is the only gesture state Electron/Chromium can refuse
	// (synthetic events, released pointers) — a throw here would kill the
	// whole selection/drag path, so it is always best-effort.
	function capturePointer(ev) {
		// Capturing routes every later pointermove to the svg even when the
		// cursor leaves the canvas — without it a drag freezes as soon as the
		// pointer crosses the toolbar/inspector.
		try { svg.setPointerCapture(ev.pointerId); } catch (e) { }
	}

	function nodeTransformAttr(n) {
		var p = toWorld(n.x, n.y);
		return 'translate(' + p[0] + ',' + p[1] + ') rotate(' + (-(n.rotation || 0)) + ') scale(' + (n.scaleX || 1) + ',' + (n.scaleY || 1) + ')';
	}

	// Glyph-local point (unscaled, glyph at origin) → world px.
	function nodeLocalToWorld(n, lx, ly) {
		var x = lx * (n.scaleX || 1), y = ly * (n.scaleY || 1);
		var a = -(n.rotation || 0) * Math.PI / 180; // screen-space rotation
		var ca = Math.cos(a), sa = Math.sin(a);
		var c = toWorld(n.x, n.y);
		return [c[0] + x * ca - y * sa, c[1] + x * sa + y * ca];
	}
	function nodeLocalToScreen(n, lx, ly) {
		var w = nodeLocalToWorld(n, lx, ly);
		return worldToScreen(w[0], w[1]);
	}
	// Screen point → the node's rotated local frame (still scaled: divide by
	// the handle's unscaled local coords to get scale ratios).
	function screenToNodeLocal(n, sx, sy) {
		var wx = (sx - panX) / zoom, wy = (sy - panY) / zoom;
		var c = toWorld(n.x, n.y);
		var dx = wx - c[0], dy = wy - c[1];
		var a = (n.rotation || 0) * Math.PI / 180; // inverse of rotate(-θ)
		var ca = Math.cos(a), sa = Math.sin(a);
		return [dx * ca - dy * sa, dx * sa + dy * ca];
	}

	// ---------- stroke geometry (phase 8b) ----------
	// Strokes carry `pts` in cm (y up) relative to the element origin (chord
	// midpoint): line/drawn-arrow = [start, end], curve = [start, c1, c2, end].
	// They live in the same local frame as glyph coordinates, so the existing
	// scale/rotation transform (nodeLocalToWorld) applies to them unchanged.
	function strokePtsLocalPx(n) {
		var pts = n.pts; if (!pts) return null;
		function P(q) { return [q[0] * PX_PER_CM, -q[1] * PX_PER_CM]; } // cm → glyph px (y down)
		if (n.type === 'ink') { // freehand polyline: every sample, no resampling
			var outI = [];
			for (var ki = 0; ki < pts.length; ki++) outI.push(P(pts[ki]));
			return outI;
		}
		if (n.type === 'curve' && pts.length >= 4) {
			var out = [];
			for (var t = 0; t <= 24; t++) {
				var u = t / 24, w = 1 - u;
				var a = P(pts[0]), b = P(pts[1]), c = P(pts[2]), d = P(pts[3]);
				out.push([
					w * w * w * a[0] + 3 * w * w * u * b[0] + 3 * w * u * u * c[0] + u * u * u * d[0],
					w * w * w * a[1] + 3 * w * w * u * b[1] + 3 * w * u * u * c[1] + u * u * u * d[1],
				]);
			}
			return out;
		}
		return [P(pts[0]), P(pts[pts.length - 1])];
	}

	function strokeSamplesWorld(n) {
		var local = strokePtsLocalPx(n);
		if (!local) return null;
		// v0.8.1: straight strokes sample ALONG the segment too — clicking the
		// middle of a long line selects it (with only the two ends sampled, body
		// clicks missed unless they landed within 6 px of an endpoint, which made
		// snapped lines hard to grab and edit). nodeExtents min/max are unchanged.
		if (local.length === 2 && (n.type === 'line' || n.type === 'arrow')) {
			var a = local[0], b = local[1];
			local = [a];
			for (var si = 1; si < 12; si++) {
				var u = si / 12;
				local.push([a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u]);
			}
			local.push(b);
		}
		return local.map(function (p) { return nodeLocalToWorld(n, p[0], p[1]); });
	}

	// The SVG path d for a curve in glyph px (y down).
	function cubicPathD(n) {
		var pts = n.pts; if (!pts || pts.length < 4) return '';
		function P(q) { return q[0] * PX_PER_CM + ',' + (-q[1] * PX_PER_CM); }
		return 'M' + P(pts[0]) + ' C' + P(pts[1]) + ' ' + P(pts[2]) + ' ' + P(pts[3]);
	}

	// Smoothed path through a polyline (glyph px): quadratic segments through
	// edge midpoints with the samples as control points — the classic ink
	// smoothing, close enough to TikZ's plot[smooth] that canvas and note agree.
	function smoothPathD(points) {
		if (!points || points.length < 2) return '';
		var d = 'M' + r2p(points[0][0]) + ',' + r2p(points[0][1]);
		for (var i = 1; i < points.length - 1; i++) {
			var mx = (points[i][0] + points[i + 1][0]) / 2, my = (points[i][1] + points[i + 1][1]) / 2;
			d += ' Q' + r2p(points[i][0]) + ',' + r2p(points[i][1]) + ' ' + r2p(mx) + ',' + r2p(my);
		}
		var last = points[points.length - 1];
		d += ' L' + r2p(last[0]) + ',' + r2p(last[1]);
		return d;
	}
	function r2p(v) { return Math.round(v * 100) / 100; }

	// Half-extents of a node in glyph px: fixed per type, or the (padded) bbox
	// of the stroke for drawn elements.
	// Math nodes ($$…$$) render at 14px via KaTeX — their visible size comes
	// from the equation, not the raw-TeX text, so estimate it from the TeX
	// (commands → one glyph each, braces dropped). This drives the selection
	// box, resize handles, hit rect and edge clipping for equations.
	function mathExtents(n) {
		var tex = mathLabelInner(n.label);
		if (tex === null) return null;
		var vis = tex.replace(/\\[a-zA-Z]+/g, 'X').replace(/[{}]/g, '');
		return { rx: Math.max(13, Math.min(95, vis.length * 3.2 + 8)), ry: 17 };
	}

	// ---------- text-box metrics (shared: glyph, extents, label wrap) ----------
	var LABEL_FONT_PX = 11; // matches the .node-label CSS font-size (the default pt)
	// v0.9.1: the model's fontSize is a POINT number now — one numeric owner of
	// label size, shared with the export through tikzGen.FONT_PT_LEGACY. px =
	// pt × 96/72 reproduces the old tier table exactly for legacy documents and
	// keeps canvas and compiled figure on the same size to the decimal.
	function labelFontPx(n) {
		var pt = typeof n.fontSize === 'number' && isFinite(n.fontSize)
			? n.fontSize : (tikzGen.FONT_PT_LEGACY[n.fontSize] || 8.25);
		return Math.round(pt * (96 / 72) * 100) / 100;
	}
	// v0.9.4: what the numeric size fields show — a legacy tier NAME (old docs)
	// maps to its point value so the Inspector never shows blank while the label
	// is actually rendered at 'large'.
	function fontSizeFieldValue(n) {
		var pt = tikzGen.fontPtOf(n);
		return pt === null ? '' : String(pt);
	}
	// v0.9.5 parity: equations render at 14px (10.5pt) by default — the export
	// uses the same base now — and follow an explicit font size when set (the
	// export does too).
	function mathFontPx(n) {
		return (n.fontSize !== undefined && n.fontSize !== '') ? labelFontPx(n) : 14;
	}
	// Default text-box size on placement: 4:3 (40×30 mm = 180×135 px, matching
	// the popup editor width). Pasted/typed text wraps inside it and grows the
	// height as needed — the ratio is a starting floor, never a hard lock.
	var TEXT_BOX_DEFAULT_MM = { w: 40, h: 30 };
	function measureTextWidth(str, fontPx) {
		// Real metrics in the browser (canvas 2D); deterministic approximation
		// elsewhere (tests/Node). Greedy wrap only needs relative widths.
		try {
			if (!measureTextWidth._ctx && document.createElement) {
				var cv = document.createElement('canvas');
				measureTextWidth._ctx = cv.getContext ? cv.getContext('2d') : null;
			}
			var ctx = measureTextWidth._ctx;
			if (ctx) { ctx.font = fontPx + 'px sans-serif'; return ctx.measureText(str).width; }
		} catch (e) { /* fall through to the approximation */ }
		return str.length * fontPx * 0.55;
	}
	// Text-box layout: hard lines (`\n`) plus word wrap inside the minW box
	// width when set. One source of truth for the glyph hit area, the dashed
	// frame, nodeExtents (selection/resize box) and the rendered tspans — they
	// can never disagree about where the box is.
	function textBoxMetrics(n) {
		var def = NODE_DEFS.text || { rx: 30, ry: 12 };
		var fp = labelFontPx(n);
		var boxW = n.minW !== undefined ? n.minW * (PX_PER_CM / 10) : 0; // mm → px
		var lineH = Math.round(fp * 1.4);
		var lines = [];
		String(n.label || '').split('\n').forEach(function (hard) {
			if (!boxW) { lines.push(hard); return; }
			var cur = '';
			hard.split(' ').forEach(function (w) {
				var test = cur ? cur + ' ' + w : w;
				if (cur && measureTextWidth(test, fp) > boxW) { lines.push(cur); cur = w; }
				else cur = test;
			});
			lines.push(cur);
		});
		var maxW = 0;
		lines.forEach(function (l) { maxW = Math.max(maxW, measureTextWidth(l, fp)); });
		// minH is the box's minimum height (TikZ `minimum height` parity): the
		// canvas box never shrinks below it, and y-handles drag it directly.
		var boxH = n.minH !== undefined ? n.minH * (PX_PER_CM / 10) : 0; // mm → px
		return {
			lines: lines, lineH: lineH, fontPx: fp, boxed: boxW > 0 || boxH > 0,
			w: Math.max(boxW || maxW, 2 * def.rx), h: Math.max(lines.length * lineH, 2 * def.ry, boxH),
		};
	}

	function nodeExtents(n) {
		var m = mathExtents(n);
		if (m) return m;
		// Text boxes size to their wrapped content (+ the minW box width when
		// set) — the old fixed NODE_DEFS guess made selection/resize boxes miss.
		if (n.type === 'text') { var tmx = textBoxMetrics(n); return { rx: tmx.w / 2, ry: tmx.h / 2 }; }
		if (n.type === 'image') {
			// Mirror tikzGen.imageCarrierMm EXACTLY: letterbox the viewBox box to
			// the SVG aspect, then shrink further to the measured INK box. Library
			// icons (Fortinet & co.) carry transparent padding INSIDE their viewBox,
			// so a viewBox-sized carrier still left line tips ~1-3mm short of the
			// glyph in both views; hugging the ink makes edges clip onto the artwork.
			var bw = (n.minW !== undefined ? n.minW : 24) * PX_PER_CM / 10;
			var bh = (n.minH !== undefined ? n.minH : 15) * PX_PER_CM / 10;
			var a = n.imgAspect;
			var rx, ry;
			if (!a || a <= 0) { rx = bw / 2; ry = bh / 2; }
			else if (bw / bh > a) { rx = (bh * a) / 2; ry = bh / 2; }
			else { rx = bw / 2; ry = (bw / a) / 2; }
			var ink = n.imgInk;
			if (ink && ink.r - ink.l > 0.001 && ink.b - ink.t > 0.001) {
				rx *= Math.min(1, ink.r - ink.l);
				ry *= Math.min(1, ink.b - ink.t);
			}
			return { rx: rx, ry: ry };
		}
		var d = NODE_DEFS[n.type] || NODE_DEFS.box;
		// v0.9.6: shapes with explicit cm dimensions report those half-extents
		// (scale stays 1 — the dimensions own the size).
		if (isShapeType(n.type) && (n.widthCm !== undefined || n.heightCm !== undefined)) {
			var sdim = shapeDimsCm(n);
			return { rx: sdim.w * PX_PER_CM / 2, ry: sdim.h * PX_PER_CM / 2 };
		}
		if (!n.pts) return d;
		var s = strokeSamplesWorld(n);
		var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
		s.forEach(function (p) {
			minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]);
			minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]);
		});
		return { rx: Math.max((maxX - minX) / 2, 4), ry: Math.max((maxY - minY) / 2, 4) };
	}

	// ---------- DOM shell ----------
	var banner = document.getElementById('banner');
	if (figures.length > 1) {
		banner.textContent = figures.length + ' figures in this note — use the tabs to switch between them; Apply updates only the ones you change.';
	} else if (!figures[0].hadModel && !init.isNew) {
		banner.textContent = '⚠ This figure has no canvas model (hand-written code). If you change it, Apply will REPLACE its TikZ content.';
		banner.className = 'warn';
	} else if (init.isNew) {
		banner.textContent = 'New diagram — it will be inserted as a new ```tikz block at the cursor position.';
	} else {
		banner.style.display = 'none';
	}

	var svg = document.getElementById('canvas');

	function el(tag, attrs) {
		var e = document.createElementNS('http://www.w3.org/2000/svg', tag);
		if (attrs) for (var k in attrs) e.setAttribute(k, attrs[k]);
		return e;
	}

	// Layers are created in the dialog HTML; create any missing ones here so
	// an HTML/JS mismatch can never crash the view (a crash before syncState()
	// would leave the hidden form field empty and Apply would report
	// "the canvas returned no model").
	function ensureLayer(id, parent, index) {
		var g = document.getElementById(id);
		if (!g) {
			g = el('g', { id: id });
			parent.insertBefore(g, parent.children[index] || null);
		}
		return g;
	}

	var gridLayer = ensureLayer('gridLayer', svg, 0);
	var viewport = ensureLayer('viewport', svg, 1);
	// v0.9.1: ONE content layer for nodes AND links — the global paint order
	// (tikzGen.drawOrderTokens) interleaves them, so two stacked layers could
	// never express "send this shape behind its links" (the user's report: links
	// vanished under a sent-to-back rectangle). `nodeLayer` stays as an alias for
	// the queries that only care about node groups; live previews (connect rubber
	// band, snap dots) ride a thin layer ABOVE the content.
	// The merged layer keeps the historical 'nodes' id — hit-test helpers and
	// tests look layers up by id.
	var contentLayer = ensureLayer('nodes', viewport, 0);
	var previewLayer = ensureLayer('preview', viewport, 1);
	var nodeLayer = contentLayer;
	var overlayLayer = ensureLayer('overlay', svg, 2);
	var rulerTop = document.getElementById('rulerTop');
	var rulerLeft = document.getElementById('rulerLeft');
	var sourceView = document.getElementById('sourceView');
	var inspectorBody = document.getElementById('inspectorBody');
	var canvasWrap = document.getElementById('canvasWrap');
	var stMode = document.getElementById('stMode');
	var stSel = document.getElementById('stSel');
	var stEl = document.getElementById('stEl');
	var stPerf = document.getElementById('stPerf');
	var stHint = document.getElementById('stHint');
	var zoomPct = document.getElementById('zoomPct');
	var emptyState = document.getElementById('emptyState');
	var snippetTimer = null; // pending debounced snippet-edit commit (inspector)
	var stateInput = document.getElementById('canvasState');
	if (!stateInput) {
		var form = document.createElement('form');
		form.setAttribute('name', 'tikzcanvas');
		stateInput = document.createElement('input');
		stateInput.type = 'hidden';
		stateInput.name = 'canvasState';
		stateInput.id = 'canvasState';
		form.appendChild(stateInput);
		document.body.appendChild(form);
	}

	var tool = 'select'; // select | edge | line | arrow | curve | text | delete
	// Stroke pattern for NEW links (v0.8.0 §4.5): the Link tool's dropdown.
	// Replaces the old separate eBGP/dashed-link buttons — one connector, a
	// style selector next to it, and per-edge overrides in the format row.
	var newEdgeStyle = 'solid';
	// Routing + arrowheads for NEW links (v0.8.6): the Link caret's gallery picks
	// both; per-edge overrides live in the format row and on the selected link.
	var newEdgeRoute = 'straight';
	// v0.8.6: new links keep the historical no-arrow look until the gallery
	// picks arrowheads — the phase-7 acceptance contract stays byte-identical.
	var newEdgeTips = 'none';
	var edgeSource = null;
	// v0.9.11: the pin (ICON_PORTS name) the armed link starts from — chosen at
	// the press point so a link leaves the pin the user actually clicked.
	var edgeSourcePort = null;
	var selected = null; // {kind:'node'|'edge', id|index}
	var labelCounter = 1;

	function nextAutoLabel(type) {
		var prefix = AUTO_LABEL_PREFIX[type] || 'N';
		while (model.nodes.some(function (n) { return n.label === prefix + labelCounter; })) labelCounter++;
		return prefix + labelCounter++;
	}

	function nextId() {
		var i = 0;
		while (model.nodes.some(function (n) { return n.id === 'n' + i; })) i++;
		return 'n' + i;
	}

	function line(x1, y1, x2, y2, attrs) {
		return el('line', Object.assign({ x1: x1, y1: y1, x2: x2, y2: y2 }, attrs || {}));
	}

	// ---------- glyph drawing ----------
	// Glyphs replicate the TikZ style definitions (same mm geometry, y-flipped)
	// so the canvas matches the compiled preview/output. Arrowheads are drawn
	// as explicit polygons — SVG markers scale with stroke width × zoom and
	// render inconsistently across environments.

	// Filled arrow tip at (x2,y2), pointing away from (x1,y1).
	function arrowHead(g, x2, y2, x1, y1, cls, L, W) {
		var dx = x2 - x1, dy = y2 - y1, len = Math.sqrt(dx * dx + dy * dy) || 1;
		var ux = dx / len, uy = dy / len;
		var bx = x2 - ux * L, by = y2 - uy * L;
		var p = el('polygon', {
			points: x2 + ',' + y2 + ' ' + (bx - uy * W) + ',' + (by + ux * W) + ' ' + (bx + uy * W) + ',' + (by - ux * W),
			'class': cls,
		});
		g.appendChild(p);
		return p; // callers may recolour it inline (edge arrows follow e.color)
	}

	// Graphic Styles (v0.8.4): styled arrow tip at (x2,y2), pointing away from
	// (x1,y1). 'arrow'/'stealth' are filled polygons (stealth = narrower);
	// 'open' is a V of two strokes; 'bar' a perpendicular stroke. wMm scales the
	// tip length (px = mm × 4.5, the canvas's PX_PER_CM/10); absent = defL/defW.
	function styledArrowHead(g, x2, y2, x1, y1, style, wMm, color, defL, defW) {
		var L = defL || 7, W = defW || 3.5;
		if (wMm !== undefined && wMm > 0) { L = Math.max(4, wMm * 4.5); W = L * 0.5; }
		var dx = x2 - x1, dy = y2 - y1, len = Math.sqrt(dx * dx + dy * dy) || 1;
		var ux = dx / len, uy = dy / len;
		var bx = x2 - ux * L, by = y2 - uy * L; // tip base point
		if (style === 'open') {
			// V of two strokes from the tip to the base corners — mirrors TikZ's `To`.
			var o1 = line(x2, y2, bx - uy * W, by + ux * W, { 'class': 'gs-head-open' });
			var o2 = line(x2, y2, bx + uy * W, by - ux * W, { 'class': 'gs-head-open' });
			if (color) { o1.style.stroke = color; o2.style.stroke = color; }
			g.appendChild(o1); g.appendChild(o2);
			return [o1, o2];
		}
		if (style === 'bar') {
			// Perpendicular bar at the tip — mirrors TikZ's `Bar`.
			var h = L * 0.45;
			var b = line(x2 - uy * h, y2 + ux * h, x2 + uy * h, y2 - ux * h, { 'class': 'gs-head-bar' });
			if (color) b.style.stroke = color;
			g.appendChild(b);
			return [b];
		}
		// Filled: 'arrow' at the default width, 'stealth' narrowed to ~62%.
		var WW = style === 'stealth' ? W * 0.62 : W;
		var p = arrowHead(g, x2, y2, x1, y1, 'glyph-arrowhead', L, WW);
		if (color) p.style.fill = color;
		return [p];
	}

	// Graphic Styles (v0.8.4): drawn-arrow body + tips. Default = the historical
	// single filled head at the end point; explicit start/end styles paint their
	// variants, and both-none paints a plain line — exactly what nodeTipPrefix
	// emits for the export.
	function drawArrowStroke(g, n, p1, p2) {
		if (n.startArrow === undefined && n.endArrow === undefined) {
			arrowLine(g, p1[0], p1[1], p2[0], p2[1], false);
			return;
		}
		g.appendChild(line(p1[0], p1[1], p2[0], p2[1], { 'class': 'glyph-fg' }));
		var t = tikzGen.effNodeTips(n);
		if (t.end !== 'none') styledArrowHead(g, p2[0], p2[1], p1[0], p1[1], t.end, n.endArrowW, n.strokeColor, 6, 3);
		if (t.start !== 'none') styledArrowHead(g, p1[0], p1[1], p2[0], p2[1], t.start, n.startArrowW, n.strokeColor, 6, 3);
	}

	function arrowLine(g, x1, y1, x2, y2, bothEnds) {
		g.appendChild(line(x1, y1, x2, y2, { 'class': 'glyph-fg' }));
		arrowHead(g, x2, y2, x1, y1, 'glyph-arrowhead', 6, 3);
		if (bothEnds) arrowHead(g, x1, y1, x2, y2, 'glyph-arrowhead', 6, 3);
	}

	// Small white arrow for the black silhouette icons.
	function arrowLineW(g, x1, y1, x2, y2) {
		g.appendChild(line(x1, y1, x2, y2, { 'class': 'glyph-fg-w' }));
		arrowHead(g, x2, y2, x1, y1, 'glyph-arrowhead-w', 4.5, 2.2);
	}

	function drawGlyph(g, n) {
		var type = n.type;
		var d = NODE_DEFS[type] || NODE_DEFS.box;
		if (type === 'router') {
			g.appendChild(el('path', {
				d: 'M-22.5,-4.5 L-22.5,4.5 A22.5,9 0 0 0 22.5,4.5 L22.5,-4.5 A22.5,9 0 0 0 -22.5,-4.5 Z',
				'class': 'glyph-body glyph-silhouette',
			}));
			arrowLineW(g, -3.6, -9.45, -16.2, -9.45);
			arrowLineW(g, 3.6, -9.45, 16.2, -9.45);
			arrowLineW(g, -16.2, -2.7, -3.6, -2.7);
			arrowLineW(g, 16.2, -2.7, 3.6, -2.7);
		} else if (type === 'switch') {
			g.appendChild(el('rect', { x: -22.5, y: -11.25, width: 45, height: 22.5, 'class': 'glyph-body glyph-silhouette' }));
			arrowLineW(g, -18, -5.4, -3.6, -5.4);
			arrowLineW(g, 3.6, -5.4, 18, -5.4);
			arrowLineW(g, 18, 5.4, 3.6, 5.4);
			arrowLineW(g, -3.6, 5.4, -18, 5.4);
		} else if (type === 'firewall') {
			g.appendChild(el('rect', { x: -15.75, y: -22.5, width: 31.5, height: 45, 'class': 'glyph-body glyph-whitebody' }));
			g.appendChild(line(-15.75, -11.25, 15.75, -11.25, { 'class': 'glyph-brick' }));
			g.appendChild(line(-15.75, 0, 15.75, 0, { 'class': 'glyph-brick' }));
			g.appendChild(line(-15.75, 11.25, 15.75, 11.25, { 'class': 'glyph-brick' }));
			g.appendChild(line(0, -22.5, 0, -11.25, { 'class': 'glyph-brick' }));
			g.appendChild(line(-7.875, -11.25, -7.875, 0, { 'class': 'glyph-brick' }));
			g.appendChild(line(7.875, -11.25, 7.875, 0, { 'class': 'glyph-brick' }));
			g.appendChild(line(0, 0, 0, 11.25, { 'class': 'glyph-brick' }));
			g.appendChild(line(-7.875, 11.25, -7.875, 22.5, { 'class': 'glyph-brick' }));
			g.appendChild(line(7.875, 11.25, 7.875, 22.5, { 'class': 'glyph-brick' }));
		} else if (type === 'server') {
			g.appendChild(el('rect', { x: -11.25, y: -22.5, width: 22.5, height: 45, 'class': 'glyph-body glyph-silhouette' }));
			g.appendChild(el('polygon', { points: '-11.25,-22.5 -5.4,-29.7 17.1,-29.7 11.25,-22.5', 'class': 'glyph-silhouette' }));
			g.appendChild(el('polygon', { points: '11.25,-22.5 17.1,-29.7 17.1,15.3 11.25,22.5', 'class': 'glyph-silhouette' }));
			g.appendChild(line(-6.75, -11.25, 6.75, -11.25, { 'class': 'glyph-fg-w' }));
			g.appendChild(line(-6.75, -4.5, 6.75, -4.5, { 'class': 'glyph-fg-w' }));
			g.appendChild(line(-6.75, 2.25, 6.75, 2.25, { 'class': 'glyph-fg-w' }));
			[-11.25, -4.5, 2.25].forEach(function (ly) { // status LED per rack unit
				g.appendChild(el('circle', { cx: 8.55, cy: ly, r: 1.35, 'class': 'glyph-arrowhead-w' }));
			});
			g.appendChild(el('circle', { cx: 0, cy: 11.25, r: 1.8, 'class': 'glyph-arrowhead-w' }));
		} else if (type === 'host') {
			g.appendChild(el('rect', { x: -18, y: -11.25, width: 36, height: 22.5, 'class': 'glyph-body glyph-silhouette' }));
			g.appendChild(el('polygon', { points: '-18,-11.25 -9,-20.25 27,-20.25 18,-11.25', 'class': 'glyph-silhouette' }));
			g.appendChild(el('polygon', { points: '18,-11.25 27,-20.25 27,2.25 18,11.25', 'class': 'glyph-silhouette' }));
			g.appendChild(line(-13.5, -5.4, 13.5, -5.4, { 'class': 'glyph-fg-w' }));
			g.appendChild(line(-13.5, 0.9, 13.5, 0.9, { 'class': 'glyph-fg-w' }));
			g.appendChild(el('circle', { cx: -12.6, cy: 6.75, r: 1.6, 'class': 'glyph-arrowhead-w' })); // power button
			g.appendChild(line(2.25, 6.75, 12.6, 6.75, { 'class': 'glyph-fg-w' })); // drive slot
		} else if (type === 'cloud') {
			g.appendChild(el('path', {
				d: 'M-42,8 A13,13 0 0 1 -32,-14 A16,16 0 0 1 -2,-26 A13,13 0 0 1 22,-20 A14,14 0 0 1 40,-2 A12,12 0 0 1 30,18 A14,14 0 0 1 2,24 A13,13 0 0 1 -26,20 A12,12 0 0 1 -42,8 Z',
				'class': 'glyph-body glyph-whitebody',
			}));
			g.appendChild(line(-7.2, 9.9, -7.2, -8.1, { 'class': 'glyph-arc' })); // upload
			arrowHead(g, -7.2, -8.1, -7.2, 9.9, 'glyph-arc-dot', 5, 2.5);
			g.appendChild(line(7.2, -8.1, 7.2, 9.9, { 'class': 'glyph-arc' })); // download
			arrowHead(g, 7.2, 9.9, 7.2, -8.1, 'glyph-arc-dot', 5, 2.5);
		} else if (type === 'box') {
			g.appendChild(el('rect', { x: -22.5, y: -13.5, width: 45, height: 27, 'class': 'glyph-body glyph-whitebody' }));
		} else if (type === 'database') {
			// Cylinder silhouette (pill like the router puck) + two white front
			// rims — mirrors tikzGen's database pic arc-for-arc.
			g.appendChild(el('path', {
				d: 'M-14.4,-11.7 L-14.4,11.7 A14.4,6.3 0 0 0 14.4,11.7 L14.4,-11.7 A14.4,6.3 0 0 0 -14.4,-11.7 Z',
				'class': 'glyph-body glyph-silhouette',
			}));
			g.appendChild(el('path', { d: 'M-14.4,-8.55 A14.4,5.4 0 0 0 14.4,-8.55', 'class': 'glyph-fg-w' }));
			g.appendChild(el('path', { d: 'M-14.4,2.25 A14.4,5.4 0 0 0 14.4,2.25', 'class': 'glyph-fg-w' }));
		} else if (type === 'laptop') {
			g.appendChild(el('rect', { x: -16.2, y: -17.1, width: 32.4, height: 18, 'class': 'glyph-body glyph-silhouette' }));
			g.appendChild(el('polygon', { points: '-21.6,7.2 21.6,7.2 16.2,0.9 -16.2,0.9', 'class': 'glyph-silhouette' }));
			g.appendChild(el('rect', { x: -12.15, y: -13.05, width: 24.3, height: 9.9, 'class': 'glyph-fg-w' }));
		} else if (type === 'mobile') {
			g.appendChild(el('rect', { x: -9, y: -18, width: 18, height: 36, 'class': 'glyph-body glyph-silhouette' }));
			g.appendChild(line(-4.95, -13.95, 4.95, -13.95, { 'class': 'glyph-fg-w' }));
			g.appendChild(el('circle', { cx: 0, cy: 14.4, r: 1.8, 'class': 'glyph-arrowhead-w' }));
		} else if (type === 'printer') {
			g.appendChild(el('rect', { x: -18, y: -4.5, width: 36, height: 18, 'class': 'glyph-body glyph-silhouette' }));
			g.appendChild(el('rect', { x: -11.25, y: -15.3, width: 22.5, height: 10.8, 'class': 'glyph-silhouette' }));
			g.appendChild(line(-11.7, 4.05, 11.7, 4.05, { 'class': 'glyph-fg-w' }));
			g.appendChild(el('circle', { cx: 13.05, cy: 8.55, r: 1.8, 'class': 'glyph-arrowhead-w' }));
		} else if (type === 'ap') {
			// Box + wifi arcs OUTSIDE the body: .glyph-arc strokes them in the
			// silhouette family so they stay visible on the dark canvas (the
			// export draws them black on paper — white would vanish there).
			g.appendChild(el('rect', { x: -11.7, y: 11.7, width: 23.4, height: 9, 'class': 'glyph-body glyph-silhouette' }));
			g.appendChild(el('circle', { cx: 0, cy: 6.75, r: 1.8, 'class': 'glyph-arc-dot' }));
			g.appendChild(el('path', { d: 'M6.89,0.95 A9,9 0 0 0 -6.89,0.95', 'class': 'glyph-arc' }));
			g.appendChild(el('path', { d: 'M11.48,-4.73 A16.2,16.2 0 0 0 -11.48,-4.73', 'class': 'glyph-arc' }));
		} else if (type === 'internet') {
			g.appendChild(el('circle', { cx: 0, cy: 0, r: 18, 'class': 'glyph-body glyph-whitebody' }));
			g.appendChild(el('path', { d: 'M0,-18 A7.2,18 0 0 0 0,18', 'class': 'glyph-brick' }));
			g.appendChild(el('path', { d: 'M0,18 A7.2,18 0 0 0 0,-18', 'class': 'glyph-brick' }));
			g.appendChild(el('path', { d: 'M-18,0 A18,5.85 0 0 0 18,0', 'class': 'glyph-brick' }));
		} else if (type === 'modem') {
			g.appendChild(el('rect', { x: -14.4, y: -2.7, width: 28.8, height: 12.6, 'class': 'glyph-body glyph-silhouette' }));
			g.appendChild(line(9.9, -2.7, 13.5, -15.3, { 'class': 'glyph-arc' })); // antenna
			g.appendChild(el('circle', { cx: 13.5, cy: -15.3, r: 1.6, 'class': 'glyph-arc-dot' }));
			[-9.45, -3.15, 3.15, 9.45].forEach(function (lx) { // status LEDs
				g.appendChild(el('circle', { cx: lx, cy: 3.6, r: 1.35, 'class': 'glyph-arrowhead-w' }));
			});
		} else if (type === 'vpn') {
			// shackle first so the body covers its post ends cleanly
			g.appendChild(el('path', { d: 'M-7.2,-3.6 L-7.2,-9.9 A7.2,7.2 0 0 1 7.2,-9.9 L7.2,-3.6', 'class': 'glyph-arc' }));
			g.appendChild(el('rect', { x: -11.7, y: -3.6, width: 23.4, height: 18.9, 'class': 'glyph-body glyph-silhouette' }));
			g.appendChild(el('circle', { cx: 0, cy: 4.5, r: 2.5, 'class': 'glyph-arrowhead-w' })); // keyhole
			g.appendChild(line(0, 6.3, 0, 11.7, { 'class': 'glyph-fg-w' }));
		} else if (type === 'monitor') {
			g.appendChild(el('rect', { x: -18, y: -15.75, width: 36, height: 18, 'class': 'glyph-body glyph-silhouette' }));
			g.appendChild(el('rect', { x: -2.7, y: 2.25, width: 5.4, height: 6.75, 'class': 'glyph-silhouette' })); // neck
			g.appendChild(el('polygon', { points: '-9.9,12.6 9.9,12.6 6.3,9 -6.3,9', 'class': 'glyph-silhouette' })); // base
			g.appendChild(el('rect', { x: -14.4, y: -12.15, width: 28.8, height: 10.8, 'class': 'glyph-fg-w' })); // screen
		} else if (type === 'resistor') {
			g.appendChild(el('rect', { x: -11.25, y: -4.5, width: 22.5, height: 9, 'class': 'glyph-body glyph-whitebody' }));
			g.appendChild(line(-24.75, 0, -11.25, 0, { 'class': 'glyph-arc' }));
			g.appendChild(line(11.25, 0, 24.75, 0, { 'class': 'glyph-arc' }));
		} else if (type === 'reszig') {
			g.appendChild(el('path', { d: 'M-24.75,0 L-15.75,0 L-13.14,-5.4 L-7.88,5.4 L-2.61,-5.4 L2.61,5.4 L7.88,-5.4 L13.14,5.4 L15.75,0 L24.75,0', 'class': 'glyph-body glyph-arc' }));
		} else if (type === 'capacitor') {
			g.appendChild(el('path', { d: 'M-24.75,0 L-3.15,0 M-3.15,-9.9 L-3.15,9.9 M3.15,-9.9 L3.15,9.9 M3.15,0 L24.75,0', 'class': 'glyph-body glyph-arc' }));
		} else if (type === 'ecap') {
			g.appendChild(el('path', { d: 'M-24.75,0 L-3.15,0 M-3.15,-9.9 L-3.15,9.9 M4.95,9.9 C9,0 9,0 4.95,-9.9 M8.01,0 L24.75,0', 'class': 'glyph-body glyph-arc' }));
			g.appendChild(line(-12.15, -6.75, -7.65, -6.75, { 'class': 'glyph-arc' }));
			g.appendChild(line(-9.9, -4.5, -9.9, -9, { 'class': 'glyph-arc' }));
		} else if (type === 'inductor') {
			g.appendChild(el('path', { d: 'M-24.75,1.98 L-15.75,1.98 a3.94,3.94 0 0 1 7.875,0 a3.94,3.94 0 0 1 7.875,0 a3.94,3.94 0 0 1 7.875,0 a3.94,3.94 0 0 1 7.875,0 L24.75,1.98', 'class': 'glyph-body glyph-arc' }));
		} else if (type === 'transformer') {
			g.appendChild(el('path', { d: 'M-4.5,10.8 a3.6,3.6 0 0 1 0,-7.2 a3.6,3.6 0 0 1 0,-7.2 a3.6,3.6 0 0 1 0,-7.2', 'class': 'glyph-body glyph-arc' }));
			g.appendChild(el('path', { d: 'M4.5,10.8 a3.6,3.6 0 0 0 0,-7.2 a3.6,3.6 0 0 0 0,-7.2 a3.6,3.6 0 0 0 0,-7.2', 'class': 'glyph-body glyph-arc' }));
			g.appendChild(line(-1.35, -10.8, -1.35, 10.8, { 'class': 'glyph-body glyph-arc' }));
			g.appendChild(line(1.35, -10.8, 1.35, 10.8, { 'class': 'glyph-body glyph-arc' }));
		} else if (type === 'diode') {
			g.appendChild(el('polygon', { points: '-6.75,-6.75 6.75,0 -6.75,6.75', 'class': 'glyph-body glyph-silhouette' }));
			g.appendChild(line(6.75, -6.75, 6.75, 6.75, { 'class': 'glyph-arc' }));
			g.appendChild(line(-24.75, 0, -6.75, 0, { 'class': 'glyph-arc' }));
			g.appendChild(line(6.75, 0, 24.75, 0, { 'class': 'glyph-arc' }));
		} else if (type === 'led') {
			g.appendChild(el('polygon', { points: '-6.75,-4.05 6.75,2.7 -6.75,9.45', 'class': 'glyph-body glyph-silhouette' }));
			g.appendChild(line(6.75, -4.05, 6.75, 9.45, { 'class': 'glyph-arc' }));
			g.appendChild(line(-24.75, 2.7, -6.75, 2.7, { 'class': 'glyph-arc' }));
			g.appendChild(line(6.75, 2.7, 24.75, 2.7, { 'class': 'glyph-arc' }));
			g.appendChild(line(0.9, -4.95, 5.4, -9.45, { 'class': 'glyph-arc' }));
			arrowHead(g, 5.4, -9.45, 0.9, -4.95, 'glyph-arc-dot', 4.5, 2.2);
			g.appendChild(line(4.5, -3.6, 9, -8.1, { 'class': 'glyph-arc' }));
			arrowHead(g, 9, -8.1, 4.5, -3.6, 'glyph-arc-dot', 4.5, 2.2);
		} else if (type === 'battery') {
			g.appendChild(el('path', { d: 'M-24.75,0 L-5.4,0 M-5.4,-9.9 L-5.4,9.9 M-1.8,-4.95 L-1.8,4.95 M1.8,-9.9 L1.8,9.9 M5.4,-4.95 L5.4,4.95 M5.4,0 L24.75,0', 'class': 'glyph-body glyph-arc' }));
		} else if (type === 'ground') {
			g.appendChild(el('path', { d: 'M0,-7.2 L0,0 M-7.65,0 L7.65,0 M-4.73,3.6 L4.73,3.6 M-2.25,7.2 L2.25,7.2', 'class': 'glyph-body glyph-arc' }));
		} else if (type === 'acsource') {
			g.appendChild(el('circle', { cx: 0, cy: 0, r: 11.7, 'class': 'glyph-body glyph-whitebody' }));
			g.appendChild(el('path', { d: 'M-6.3,0 Q-3.15,-8.1 0,0 Q3.15,8.1 6.3,0', 'class': 'glyph-arc' }));
			g.appendChild(line(-24.75, 0, -11.7, 0, { 'class': 'glyph-arc' }));
			g.appendChild(line(11.7, 0, 24.75, 0, { 'class': 'glyph-arc' }));
		} else if (type === 'vsource') {
			g.appendChild(el('circle', { cx: 0, cy: 0, r: 11.7, 'class': 'glyph-body glyph-whitebody' }));
			g.appendChild(line(-3.6, -4.95, 3.6, -4.95, { 'class': 'glyph-arc' }));
			g.appendChild(line(0, -1.35, 0, -8.55, { 'class': 'glyph-arc' }));
			g.appendChild(line(-3.6, 4.95, 3.6, 4.95, { 'class': 'glyph-arc' }));
			g.appendChild(line(-24.75, 0, -11.7, 0, { 'class': 'glyph-arc' }));
			g.appendChild(line(11.7, 0, 24.75, 0, { 'class': 'glyph-arc' }));
		} else if (type === 'isource') {
			g.appendChild(el('circle', { cx: 0, cy: 0, r: 11.7, 'class': 'glyph-body glyph-whitebody' }));
			g.appendChild(line(0, 6.3, 0, -6.3, { 'class': 'glyph-arc' }));
			arrowHead(g, 0, -6.3, 0, 6.3, 'glyph-arc-dot', 5, 2.5);
			g.appendChild(line(-24.75, 0, -11.7, 0, { 'class': 'glyph-arc' }));
			g.appendChild(line(11.7, 0, 24.75, 0, { 'class': 'glyph-arc' }));
		} else if (type === 'spst') {
			g.appendChild(el('path', { d: 'M-24.75,3.15 L-9.9,3.15 L8.1,-4.95 M9.9,3.15 L24.75,3.15', 'class': 'glyph-body glyph-arc' }));
			g.appendChild(el('circle', { cx: -9.9, cy: 3.15, r: 1.58, 'class': 'glyph-arc-dot' }));
			g.appendChild(el('circle', { cx: 9.9, cy: 3.15, r: 1.58, 'class': 'glyph-arc-dot' }));
		} else if (type === 'npn') {
			g.appendChild(el('path', { d: 'M3.15,-8.1 L3.15,8.1 M-13.95,0 L3.15,0 M3.15,-4.05 L13.95,-10.8 L13.95,-14.4', 'class': 'glyph-body glyph-arc' }));
			g.appendChild(line(3.15, 4.05, 13.95, 10.8, { 'class': 'glyph-arc' }));
			arrowHead(g, 13.95, 10.8, 3.15, 4.05, 'glyph-arc-dot', 5, 2.5);
			g.appendChild(line(13.95, 10.8, 13.95, 14.4, { 'class': 'glyph-arc' }));
		} else if (type === 'nmos') {
			g.appendChild(el('path', { d: 'M-12.6,0 L-2.25,0 M-2.25,-7.2 L-2.25,7.2 M0.45,-4.05 L0.45,-8.1 M0.45,-2.02 L0.45,2.02 M0.45,4.05 L0.45,8.1 M0.45,-6.08 L12.6,-6.08 L12.6,-14.4 M0.45,6.08 L12.6,6.08 L12.6,14.4 M12.6,0 L12.6,6.08', 'class': 'glyph-body glyph-arc' }));
			g.appendChild(line(12.6, 0, 0.45, 0, { 'class': 'glyph-arc' }));
			arrowHead(g, 0.45, 0, 12.6, 0, 'glyph-arc-dot', 5, 2.5);
		} else if (type === 'opamp') {
			g.appendChild(el('polygon', { points: '-10.8,-14.4 -10.8,14.4 14.4,0', 'class': 'glyph-body glyph-whitebody' }));
			g.appendChild(line(-24.75, -7.2, -10.8, -7.2, { 'class': 'glyph-arc' }));
			g.appendChild(line(-24.75, 7.2, -10.8, 7.2, { 'class': 'glyph-arc' }));
			g.appendChild(line(14.4, 0, 24.75, 0, { 'class': 'glyph-arc' }));
			g.appendChild(line(-9.23, -7.2, -5.63, -7.2, { 'class': 'glyph-arc' }));
			g.appendChild(line(-7.43, -5.4, -7.43, -9, { 'class': 'glyph-arc' }));
			g.appendChild(line(-9.23, 7.2, -5.63, 7.2, { 'class': 'glyph-arc' }));
		} else if (type === 'andgate') {
			g.appendChild(el('path', { d: 'M-11.7,-10.8 L0,-10.8 A10.8,10.8 0 0 1 0,10.8 L-11.7,10.8 Z', 'class': 'glyph-body glyph-whitebody' }));
			g.appendChild(line(-24.75, -5.4, -11.7, -5.4, { 'class': 'glyph-arc' }));
			g.appendChild(line(-24.75, 5.4, -11.7, 5.4, { 'class': 'glyph-arc' }));
			g.appendChild(line(10.8, 0, 24.75, 0, { 'class': 'glyph-arc' }));
		} else if (type === 'orgate') {
			g.appendChild(el('path', { d: 'M-13.5,-10.8 C-9,-3.6 -9,3.6 -13.5,10.8 C0,10.8 7.2,5.4 11.7,0 C7.2,-5.4 0,-10.8 -13.5,-10.8 Z', 'class': 'glyph-body glyph-whitebody' }));
			g.appendChild(line(-24.75, -5.4, -11.02, -5.4, { 'class': 'glyph-arc' }));
			g.appendChild(line(-24.75, 5.4, -11.02, 5.4, { 'class': 'glyph-arc' }));
			g.appendChild(line(11.7, 0, 24.75, 0, { 'class': 'glyph-arc' }));
		} else if (type === 'notgate') {
			g.appendChild(el('polygon', { points: '-10.8,-9.9 -10.8,9.9 6.3,0', 'class': 'glyph-body glyph-whitebody' }));
			g.appendChild(el('circle', { cx: 9, cy: 0, r: 2.7, 'class': 'glyph-body glyph-whitebody' }));
			g.appendChild(line(-24.75, 0, -10.8, 0, { 'class': 'glyph-arc' }));
			g.appendChild(line(11.7, 0, 24.75, 0, { 'class': 'glyph-arc' }));
		} else if (type === 'nandgate') {
			g.appendChild(el('path', { d: 'M-11.7,-10.8 L0,-10.8 A10.8,10.8 0 0 1 0,10.8 L-11.7,10.8 Z', 'class': 'glyph-body glyph-whitebody' }));
			g.appendChild(el('circle', { cx: 13.5, cy: 0, r: 2.7, 'class': 'glyph-body glyph-whitebody' }));
			g.appendChild(line(-24.75, -5.4, -11.7, -5.4, { 'class': 'glyph-arc' }));
			g.appendChild(line(-24.75, 5.4, -11.7, 5.4, { 'class': 'glyph-arc' }));
			g.appendChild(line(16.2, 0, 24.75, 0, { 'class': 'glyph-arc' }));
		} else if (type === 'xorgate') {
			g.appendChild(el('path', { d: 'M-11.7,-10.8 C-7.65,-3.6 -7.65,3.6 -11.7,10.8 C1.8,10.8 9,5.4 13.5,0 C9,-5.4 1.8,-10.8 -11.7,-10.8 Z', 'class': 'glyph-body glyph-whitebody' }));
			g.appendChild(el('path', { d: 'M-15.3,-10.8 C-11.25,-3.6 -11.25,3.6 -15.3,10.8', 'class': 'glyph-body glyph-whitebody' }));
			g.appendChild(line(-24.75, -5.4, -13.05, -5.4, { 'class': 'glyph-arc' }));
			g.appendChild(line(-24.75, 5.4, -13.05, 5.4, { 'class': 'glyph-arc' }));
			g.appendChild(line(13.5, 0, 24.75, 0, { 'class': 'glyph-arc' }));
		} else if (type === 'chip') {
			g.appendChild(el('rect', { x: -13.5, y: -11.7, width: 27, height: 23.4, 'class': 'glyph-body glyph-whitebody' }));
			[-8.1, -2.7, 2.7, 8.1].forEach(function (py) {
				g.appendChild(line(-24.75, py, -13.5, py, { 'class': 'glyph-arc' }));
				g.appendChild(line(13.5, py, 24.75, py, { 'class': 'glyph-arc' }));
			});
			g.appendChild(el('circle', { cx: -9.45, cy: -7.65, r: 1.58, 'class': 'glyph-arc-dot' }));
		} else if (type === 'motor') {
			g.appendChild(el('circle', { cx: 0, cy: 0, r: 11.7, 'class': 'glyph-body glyph-whitebody' }));
			g.appendChild(el('path', { d: 'M-4.5,4.05 L-4.5,-4.05 L0,0 L4.5,-4.05 L4.5,4.05', 'class': 'glyph-arc' }));
			g.appendChild(line(-24.75, 0, -11.7, 0, { 'class': 'glyph-arc' }));
			g.appendChild(line(11.7, 0, 24.75, 0, { 'class': 'glyph-arc' }));
		} else if (type === 'axes') {
			g.appendChild(line(-9.9, 9.9, 9, 9.9, { 'class': 'glyph-arc' }));
			arrowHead(g, 9, 9.9, -9.9, 9.9, 'glyph-arc-dot', 5, 2.5);
			g.appendChild(line(-9.9, 9.9, -9.9, -9, { 'class': 'glyph-arc' }));
			arrowHead(g, -9.9, -9, -9.9, 9.9, 'glyph-arc-dot', 5, 2.5);
			var axT = el('text', { x: 11.25, y: 12.4, 'class': 'glyph-arc-text' }); axT.textContent = 'x'; g.appendChild(axT);
			var ayT = el('text', { x: -11.7, y: -11.2, 'class': 'glyph-arc-text' }); ayT.textContent = 'y'; g.appendChild(ayT);
		} else if (type === 'mass') {
			g.appendChild(el('rect', { x: -9.9, y: -10.35, width: 19.8, height: 17.1, 'class': 'glyph-body glyph-whitebody' }));
			g.appendChild(line(-20.25, 6.75, 20.25, 6.75, { 'class': 'glyph-arc' }));
			[[-18.9, -15.3], [-13.5, -9.9], [-8.1, -4.5], [-2.7, 0.9], [2.7, 6.3], [8.1, 11.7], [13.5, 17.1]].forEach(function (hx) {
				g.appendChild(line(hx[0], 10.35, hx[1], 6.75, { 'class': 'glyph-arc' }));
			});
		} else if (type === 'pulley') {
			g.appendChild(line(-9.9, -12.6, 9.9, -12.6, { 'class': 'glyph-arc' }));
			g.appendChild(line(0, -12.6, 0, -7.2, { 'class': 'glyph-arc' }));
			g.appendChild(el('circle', { cx: 0, cy: -0.9, r: 6.3, 'class': 'glyph-body glyph-whitebody' }));
			g.appendChild(el('circle', { cx: 0, cy: -0.9, r: 1.35, 'class': 'glyph-arc-dot' }));
			g.appendChild(line(-6.3, -0.9, -6.3, 6.3, { 'class': 'glyph-arc' }));
			g.appendChild(el('rect', { x: -9.9, y: 6.3, width: 7.2, height: 6.3, 'class': 'glyph-body glyph-whitebody' }));
			g.appendChild(line(6.3, -0.9, 6.3, 5.4, { 'class': 'glyph-arc' }));
		} else if (type === 'spring') {
			g.appendChild(el('path', { d: 'M-24.75,0 L-17.1,0 L-13.95,-5.85 L-7.65,5.85 L-1.35,-5.85 L4.95,5.85 L11.25,-5.85 L17.1,0 L24.75,0', 'class': 'glyph-body glyph-arc' }));
		} else if (type === 'pendulum') {
			g.appendChild(line(-9, -11.7, 1.8, -11.7, { 'class': 'glyph-arc' }));
			g.appendChild(line(-3.6, -11.7, 5.85, 8.1, { 'class': 'glyph-arc' }));
			g.appendChild(el('circle', { cx: 5.85, cy: 8.1, r: 3.38, 'class': 'glyph-body glyph-silhouette' }));
			g.appendChild(line(-3.6, -11.7, -3.6, 8.1, { 'class': 'glyph-arc', 'stroke-dasharray': '4 3' }));
		} else if (type === 'incline') {
			g.appendChild(el('path', { d: 'M-15.75,8.1 L15.75,8.1 L15.75,-8.1 Z', 'class': 'glyph-body glyph-whitebody' }));
			g.appendChild(el('path', { d: 'M9.45,8.1 A6.3,6.3 0 0 1 10.15,5.22', 'class': 'glyph-arc' }));
		} else if (type === 'projectile') {
			g.appendChild(el('path', { d: 'M-20.25,6.3 L20.25,6.3 M-16.2,6.3 C-7.2,-10.8 7.2,-10.8 16.2,6.3', 'class': 'glyph-body glyph-arc' }));
			arrowHead(g, 16.2, 6.3, 7.2, -10.8, 'glyph-arc-dot', 5, 2.5);
			[[-8.6, -3.33], [0, -6.53], [8.6, -3.33]].forEach(function (dp) {
				g.appendChild(el('circle', { cx: dp[0], cy: dp[1], r: 1.35, 'class': 'glyph-arc-dot' }));
			});
		} else if (type === 'wave') {
			g.appendChild(line(-22.5, 0, 22.5, 0, { 'class': 'glyph-arc' }));
			g.appendChild(el('path', { d: 'M-22.5,0 Q-16.88,-14.4 -11.25,0 Q-5.63,14.4 0,0 Q5.63,-14.4 11.25,0 Q16.88,14.4 22.5,0', 'class': 'glyph-body glyph-arc' }));
		} else if (type === 'lensconvex') {
			g.appendChild(el('path', { d: 'M0,-12.6 A5.4,12.6 0 0 0 0,12.6 A5.4,12.6 0 0 0 0,-12.6 Z', 'class': 'glyph-body glyph-whitebody' }));
			g.appendChild(line(-22.5, 0, 22.5, 0, { 'class': 'glyph-arc', 'stroke-dasharray': '4 3' }));
			g.appendChild(el('circle', { cx: -12.6, cy: 0, r: 1.26, 'class': 'glyph-arc-dot' }));
			g.appendChild(el('circle', { cx: 12.6, cy: 0, r: 1.26, 'class': 'glyph-arc-dot' }));
		} else if (type === 'lensconcave') {
			g.appendChild(el('path', { d: 'M-4.5,-12.6 L4.5,-12.6 C1.35,-4.05 1.35,4.05 4.5,12.6 L-4.5,12.6 C-1.35,4.05 -1.35,-4.05 -4.5,-12.6 Z', 'class': 'glyph-body glyph-whitebody' }));
			g.appendChild(line(-22.5, 0, 22.5, 0, { 'class': 'glyph-arc', 'stroke-dasharray': '4 3' }));
			g.appendChild(el('circle', { cx: -12.6, cy: 0, r: 1.26, 'class': 'glyph-arc-dot' }));
			g.appendChild(el('circle', { cx: 12.6, cy: 0, r: 1.26, 'class': 'glyph-arc-dot' }));
		} else if (type === 'prism') {
			g.appendChild(el('polygon', { points: '-9.9,9.9 9.9,9.9 0,-9', 'class': 'glyph-body glyph-whitebody' }));
			g.appendChild(line(-21.6, 2.25, -4.73, -0.45, { 'class': 'glyph-arc' }));
			arrowHead(g, -4.73, -0.45, -21.6, 2.25, 'glyph-arc-dot', 5, 2.5);
			g.appendChild(line(-4.73, -0.45, 7.65, 4.95, { 'class': 'glyph-arc' }));
			g.appendChild(line(7.65, 4.95, 21.6, 4.95, { 'class': 'glyph-arc' }));
			arrowHead(g, 21.6, 4.95, 7.65, 4.95, 'glyph-arc-dot', 5, 2.5);
		} else if (type === 'mirror') {
			g.appendChild(el('path', { d: 'M-4.28,-11.7 A13.5,13.5 0 0 1 -4.28,11.7', 'class': 'glyph-body glyph-arc' }));
			g.appendChild(line(0.9, -1.58, 4.5, 2.03, { 'class': 'glyph-arc' }));
			g.appendChild(line(-4.5, -8.33, -0.9, -4.73, { 'class': 'glyph-arc' }));
			g.appendChild(line(-4.5, 5.18, -0.9, 8.78, { 'class': 'glyph-arc' }));
		} else if (type === 'atom') {
			[0, 60, 120].forEach(function (ang) {
				g.appendChild(el('ellipse', { cx: 0, cy: 0, rx: 13.5, ry: 4.95, transform: 'rotate(' + ang + ')', 'class': 'glyph-body glyph-arc' }));
			});
			g.appendChild(el('circle', { cx: 0, cy: 0, r: 2.7, 'class': 'glyph-arc-dot' }));
			g.appendChild(el('circle', { cx: 13.5, cy: 0, r: 1.35, 'class': 'glyph-arc-dot' }));
		} else if (type === 'orbit') {
			g.appendChild(el('ellipse', { cx: 0, cy: 0, rx: 18, ry: 9.9, 'class': 'glyph-body glyph-whitebody' }));
			g.appendChild(el('circle', { cx: 0, cy: 0, r: 4.05, 'class': 'glyph-arc-dot' }));
			g.appendChild(el('circle', { cx: 18, cy: 0, r: 2.03, 'class': 'glyph-arc-dot' }));
		} else if (type === 'dipole') {
			g.appendChild(el('path', { d: 'M-20.7,-6.75 L-2.25,-6.75 M2.25,-6.75 L20.7,-6.75 M-2.25,-6.75 L-2.25,2.57 M2.25,-6.75 L2.25,2.57', 'class': 'glyph-body glyph-arc' }));
			g.appendChild(el('circle', { cx: 0, cy: 4.05, r: 2.7, 'class': 'glyph-arc' }));
		} else if (type === 'monopole') {
			g.appendChild(el('path', { d: 'M0,-9.9 L0,6.3 M-13.5,6.3 L13.5,6.3', 'class': 'glyph-body glyph-arc' }));
			[[-11.7, -8.1], [-6.3, -2.7], [-0.9, 2.7], [4.5, 8.1], [9.9, 13.5]].forEach(function (hx) {
				g.appendChild(line(hx[0], 9.9, hx[1], 6.3, { 'class': 'glyph-arc' }));
			});
		} else if (type === 'loop') {
			g.appendChild(el('circle', { cx: 0, cy: -1.8, r: 11.7, 'class': 'glyph-body glyph-arc' }));
			g.appendChild(line(-2.25, 9.68, -2.25, 13.5, { 'class': 'glyph-body glyph-arc' }));
			g.appendChild(line(2.25, 9.68, 2.25, 13.5, { 'class': 'glyph-body glyph-arc' }));
		} else if (type === 'patch') {
			g.appendChild(el('rect', { x: -18, y: -6.75, width: 36, height: 9, 'class': 'glyph-body glyph-whitebody' }));
			g.appendChild(line(-18, 2.25, 18, 2.25, { 'class': 'glyph-arc', 'stroke-width': 2.6 }));
			g.appendChild(line(-11.7, -6.75, 11.7, -6.75, { 'class': 'glyph-arc' }));
			g.appendChild(line(0, 2.25, 0, -6.75, { 'class': 'glyph-arc' }));
			g.appendChild(line(0, 2.25, 0, 6.75, { 'class': 'glyph-arc' }));
			g.appendChild(el('circle', { cx: 0, cy: 6.75, r: 1.58, 'class': 'glyph-arc-dot' }));
		} else if (type === 'horn') {
			g.appendChild(el('rect', { x: -20.7, y: -4.05, width: 11.7, height: 8.1, 'class': 'glyph-body glyph-whitebody' }));
			g.appendChild(el('polygon', { points: '-9,4.05 18.9,-11.7 18.9,11.7 -9,-4.05', 'class': 'glyph-body glyph-whitebody' }));
		} else if (type === 'dish') {
			g.appendChild(el('path', { d: 'M6.3,-12.6 C-9.45,-5.85 -9.45,5.85 6.3,12.6', 'class': 'glyph-body glyph-arc' }));
			g.appendChild(line(6.3, -12.6, -3.15, 0, { 'class': 'glyph-arc' }));
			g.appendChild(line(6.3, 12.6, -3.15, 0, { 'class': 'glyph-arc' }));
			g.appendChild(el('circle', { cx: -3.15, cy: 0, r: 2.03, 'class': 'glyph-arc-dot' }));
		} else if (type === 'yagi') {
			g.appendChild(el('path', { d: 'M-18,0 L18,0 M-18,-9.9 L-18,9.9 M-7.2,-8.1 L-7.2,-1.13 M-7.2,1.13 L-7.2,8.1 M2.7,-6.75 L2.7,6.75 M10.8,-5.85 L10.8,5.85 M18,-4.95 L18,4.95', 'class': 'glyph-body glyph-arc' }));
		} else if (type === 'array') {
			g.appendChild(el('rect', { x: -19.8, y: -7.2, width: 39.6, height: 14.4, 'class': 'glyph-body glyph-whitebody' }));
			[[-18, -11.7], [-8.1, -1.8], [1.8, 8.1], [11.7, 18]].forEach(function (px) {
				g.appendChild(el('rect', { x: px[0], y: -3.15, width: 6.3, height: 6.3, 'class': 'glyph-arc-dot' }));
			});
		} else if (type === 'lensant') {
			g.appendChild(el('polygon', { points: '-22.05,-3.15 -22.05,3.15 -16.2,0', 'class': 'glyph-body glyph-whitebody' }));
			g.appendChild(el('path', { d: 'M0,-11.7 A4.5,11.7 0 0 0 0,11.7 A4.5,11.7 0 0 0 0,-11.7 Z', 'class': 'glyph-body glyph-whitebody' }));
			g.appendChild(line(-16.2, 0, -3.78, -6.3, { 'class': 'glyph-arc' }));
			g.appendChild(line(-16.2, 0, -3.78, 6.3, { 'class': 'glyph-arc' }));
			g.appendChild(line(3.78, -6.3, 20.7, -6.3, { 'class': 'glyph-arc' }));
			arrowHead(g, 20.7, -6.3, 3.78, -6.3, 'glyph-arc-dot', 5, 2.5);
			g.appendChild(line(3.78, 6.3, 20.7, 6.3, { 'class': 'glyph-arc' }));
			arrowHead(g, 20.7, 6.3, 3.78, 6.3, 'glyph-arc-dot', 5, 2.5);
		} else if (type === 'waveguide') {
			g.appendChild(el('rect', { x: -16.2, y: -5.85, width: 21.6, height: 16.2, 'class': 'glyph-body glyph-whitebody' }));
			g.appendChild(el('polygon', { points: '-16.2,-5.85 -6.3,-10.35 15.3,-10.35 5.4,-5.85', 'class': 'glyph-body glyph-whitebody' }));
			g.appendChild(el('polygon', { points: '5.4,10.35 15.3,5.85 15.3,-10.35 5.4,-5.85', 'class': 'glyph-body glyph-whitebody' }));
		} else if (type === 'coax') {
			g.appendChild(el('circle', { cx: 0, cy: 0, r: 12.6, 'class': 'glyph-body glyph-whitebody' }));
			g.appendChild(el('circle', { cx: 0, cy: 0, r: 7.2, 'class': 'glyph-arc' }));
			g.appendChild(el('circle', { cx: 0, cy: 0, r: 2.25, 'class': 'glyph-arc-dot' }));
		} else if (type === 'emwave') {
			g.appendChild(line(-22.5, 0, 22.5, 0, { 'class': 'glyph-arc' }));
			arrowHead(g, 22.5, 0, 12, 0, 'glyph-arc-dot', 5, 2.5);
			g.appendChild(el('path', { d: 'M-18,0 C-17,-1.3 -14,-8.1 -12,-8.1 C-10,-8.1 -8,-2.7 -6,0 C-4,2.7 -2,8.1 0,8.1 C2,8.1 4,2.7 6,0 C8,-2.7 10,-8.1 12,-8.1 C14,-8.1 17,-1.3 18,0', 'class': 'glyph-body glyph-arc' }));
			g.appendChild(el('path', { d: 'M-18,0 C-16.2,0.6 -9.3,3.4 -7.3,3.4 C-5.3,3.4 -6.4,1.1 -6,0 C-5.6,-1.1 -6.7,-3.4 -4.7,-3.4 C-2.7,-3.4 2.4,-1.1 6,0 C9.6,1.1 14.7,3.4 16.7,3.4 C18.7,3.4 17.8,0.6 18,0', 'class': 'glyph-body glyph-arc' }));
		} else if (type === 'pattern') {
			g.appendChild(el('path', { d: 'M-8.1,0 C-1.8,-3.51 7.2,-2.79 11.7,0 C7.2,2.79 -1.8,3.51 -8.1,0 C-8.1,-2.79 -6.21,-5.18 -4.55,-5.72 C-4.41,-4.14 -5.58,-1.26 -8.1,0 C-5.58,1.26 -4.41,4.14 -4.55,5.72 C-6.21,5.18 -8.1,2.79 -8.1,0 C-8.55,-1.44 -10.58,-0.99 -11.7,0 C-10.58,0.99 -8.55,1.44 -8.1,0 Z', 'class': 'glyph-body glyph-whitebody' }));
		} else if (type === 'rect') {
			// v0.9.6: dims-aware half-extents (nodeExtents honours widthCm/heightCm;
			// with no dims set it equals the old NODE_DEFS d.rx/d.ry exactly).
			var rhx = nodeExtents(n).rx, rhy = nodeExtents(n).ry;
			var rectAttrs = { x: -rhx, y: -rhy, width: 2 * rhx, height: 2 * rhy, 'class': 'glyph-body fill-basic' };
			// v0.8.5: corner radius (mm → px at PX_PER_CM/10) rounds the body —
			// mirrors TikZ `rounded corners=` on the brect frame.
			if (n.cornerRadius !== undefined && n.cornerRadius > 0) rectAttrs.rx = Math.max(0, round2(n.cornerRadius * (PX_PER_CM / 10)));
			g.appendChild(el('rect', rectAttrs));
		} else if (type === 'circle') {
			var chx = nodeExtents(n).rx, chy = nodeExtents(n).ry;
			if (Math.abs(chx - chy) < 0.01) g.appendChild(el('circle', { cx: 0, cy: 0, r: chx, 'class': 'glyph-body fill-basic' }));
			else g.appendChild(el('ellipse', { cx: 0, cy: 0, rx: chx, ry: chy, 'class': 'glyph-body fill-basic' }));
		} else if (type === 'diamond') {
			var dhx = nodeExtents(n).rx, dhy = nodeExtents(n).ry;
			g.appendChild(el('polygon', { points: '0,' + (-dhy) + ' ' + dhx + ',0 0,' + dhy + ' ' + (-dhx) + ',0', 'class': 'glyph-body fill-basic' }));
		} else if (type === 'arrow') {
			if (n.pts) { // drawn arrow (phase 8b): free endpoints from pts
				var ep = strokePtsLocalPx(n);
				g.appendChild(line(ep[0][0], ep[0][1], ep[1][0], ep[1][1], { 'class': 'glyph-hitline' }));
				drawArrowStroke(g, n, ep[0], ep[1]);
			} else {
				g.appendChild(line(-d.rx, 0, d.rx, 0, { 'class': 'glyph-hitline' }));
				drawArrowStroke(g, n, [-d.rx, 0], [d.rx, 0]);
			}
		} else if (type === 'line') {
			var ep2 = strokePtsLocalPx(n);
			g.appendChild(line(ep2[0][0], ep2[0][1], ep2[1][0], ep2[1][1], { 'class': 'glyph-hitline' }));
			g.appendChild(line(ep2[0][0], ep2[0][1], ep2[1][0], ep2[1][1], { 'class': 'glyph-fg' }));
		} else if (type === 'curve') {
			var cd = cubicPathD(n);
			g.appendChild(el('path', { d: cd, 'class': 'glyph-hitline' }));
			g.appendChild(el('path', { d: cd, 'class': 'glyph-fg', fill: 'none' }));
		} else if (type === 'ink') {
			// Freehand stroke (v0.4.0): midpoint-smoothed quadratic path through
			// the sampled polyline — visually matches the export's plot[smooth].
			var ip = strokePtsLocalPx(n);
			if (ip && ip.length >= 2) {
				var id3 = smoothPathD(ip);
				g.appendChild(el('path', { d: id3, 'class': 'glyph-hitline' }));
				g.appendChild(el('path', { d: id3, 'class': 'glyph-fg', fill: 'none' }));
			}
		} else if (type === 'bentarrow') {
			var bend = 'M' + (-d.rx) + ',' + d.ry + ' V' + (-d.ry + 4.5) + ' Q' + (-d.rx) + ',' + (-d.ry) + ' ' + (-d.rx + 4.5) + ',' + (-d.ry) + ' H' + d.rx;
			g.appendChild(el('path', { d: bend, 'class': 'glyph-hitline' }));
			g.appendChild(el('path', { d: bend, 'class': 'glyph-fg', fill: 'none' }));
			// Graphic Styles (v0.8.4): explicit tips replace the fixed end head.
			// Path geometry (canvas y down): starts at (-rx, ry) heading up and
			// ends at (rx, -ry) heading right — the tip "from" points sit 6px behind.
			if (n.startArrow === undefined && n.endArrow === undefined) {
				arrowHead(g, d.rx, -d.ry, d.rx - 6, -d.ry, 'glyph-arrowhead', 6, 3);
			} else {
				var bt = tikzGen.effNodeTips(n);
				if (bt.end !== 'none') styledArrowHead(g, d.rx, -d.ry, d.rx - 6, -d.ry, bt.end, n.endArrowW, n.strokeColor, 6, 3);
				if (bt.start !== 'none') styledArrowHead(g, -d.rx, d.ry, -d.rx, d.ry + 6, bt.start, n.startArrowW, n.strokeColor, 6, 3);
			}
		} else if (type === 'image') {
			// Imported SVG asset (phase 9) — drawn borderless from the library
			// registry by id (no white backing frame: the icon renders exactly
			// as authored). A transparent hit rect keeps the whole element box
			// grabbable even where the SVG itself is transparent. The <image>
			// tag with a data URI is scriptless in the dialog, so arbitrary
			// user SVGs can't run anything.
			// Geometry comes from nodeExtents (the ink-hugging carrier), NOT the
			// fixed NODE_DEFS.image box: the old fixed 80×50px draw disagreed with
			// both the edge clipping and the export — half of the "canvas view vs
			// rendered picture" mismatch. Letterbox/ink math lives in nodeExtents.
			var de = nodeExtents(n);
			g.appendChild(el('rect', { x: -de.rx, y: -de.ry, width: 2 * de.rx, height: 2 * de.ry, 'class': 'glyph-hitbox' }));
			var item = findImportedItem(n.imageId, n.imageHash);
			// v0.8.6: library removed from the sidebar — the node carries its own copy.
			if (!item && n.imgSrc) item = { id: n.imageId, src: n.imgSrc };
			if (item && item.src) {
				// When the ink box is known, crop the viewBox so the <image> shows
				// ONLY the artwork — it then fills the (ink-sized) extents exactly,
				// matching what the export renders with the cropped PNG.
				var drawSrc = n.imgInk ? cropSvgToInk(item.src, n.imgInk) : item.src;
				var im = el('image', {
					x: -de.rx, y: -de.ry,
					width: 2 * de.rx, height: 2 * de.ry,
					preserveAspectRatio: 'xMidYMid meet',
				});
				im.setAttribute('href', svgDataUri(drawSrc));
				im.setAttribute('xlink:href', svgDataUri(drawSrc));
				g.appendChild(im);
			} else {
				// v0.8.9: metadata-only init — kick the lazy byte fetch for this
				// node's item; the repaint lands via requestLibImages' callback.
				if (n.imageId) requestLibImages([n.imageId]);
				// Dashed frame mirrors the note's placeholder box (tikzGen's
				// imagePlaceholderSnippet) so canvas and rendered picture agree on
				// what an unresolvable icon looks like; paintNodeG still draws the
				// label below, exactly as in the export.
				g.appendChild(el('rect', { x: -de.rx, y: -de.ry, width: 2 * de.rx, height: 2 * de.ry, rx: 2, 'class': 'glyph-missingbox' }));
				var hint = el('text', { y: 4, 'class': 'image-missing' });
				hint.textContent = 'missing';
				g.appendChild(hint);
			}
		} else if (type === 'text') {
			// No body: an invisible hit rectangle keeps the element grabbable; a
			// dashed placeholder marks empty text so placement is visible. When a
			// wrapping width (minW) is set, a subtle dashed frame shows the box —
			// same metrics drive extents and the label wrap.
			var tm = textBoxMetrics(n);
			g.appendChild(el('rect', { x: -tm.w / 2, y: -tm.h / 2, width: tm.w, height: tm.h, 'class': 'glyph-hitbox' }));
			// The frame doubles as the fill/stroke target — show it whenever a
			// style override exists so the colour has somewhere visible to land.
			// v0.8.5: the frame's corner radius follows the model field (default 3).
			var tbRx = n.cornerRadius !== undefined && n.cornerRadius > 0 ? Math.max(0, round2(n.cornerRadius * (PX_PER_CM / 10))) : 3;
			if (tm.boxed || n.fillColor || n.strokeColor || n.lineWidth !== undefined) g.appendChild(el('rect', { x: -tm.w / 2, y: -tm.h / 2, width: tm.w, height: tm.h, rx: tbRx, 'class': 'glyph-textbox' }));
			else if (!n.label) g.appendChild(el('rect', { x: -tm.w / 2, y: -tm.h / 2, width: tm.w, height: tm.h, rx: 3, 'class': 'glyph-text-empty' }));
		} else {
			g.appendChild(el('rect', { x: -d.rx, y: -d.ry, width: 2 * d.rx, height: 2 * d.ry, 'class': 'glyph-body glyph-whitebody' }));
		}
		// Style overrides paint via INLINE style — presentation attributes and the
		// .glyph-* class rules would otherwise win. The families mirror tikzGen's
		// styleOverrideOpts/strokeOverrideOpts so canvas and note never disagree:
		//  - shapes (rect/circle/diamond): fill + stroke + width on .glyph-body
		//  - text boxes: fill + stroke + width on the dashed .glyph-textbox frame
		//  - strokes (line/arrow/bentarrow/curve): stroke + width on .glyph-fg /
		//    .glyph-arrowhead (no fill — they are lines)
		// Network icons are \pic exports with fixed Cisco colours — recoloring is
		// a plan item, so their bodies stay untouched rather than disagreeing.
		var hasStyle = !!(n.fillColor || n.strokeColor || n.lineWidth !== undefined);
		if (hasStyle && styleableNodeType(n.type)) {
			var shapeBody = n.type === 'rect' || n.type === 'circle' || n.type === 'diamond';
			var textFrame = n.type === 'text';
			var strokeEl = isStrokeType(n.type);
			// Pic-exported icons (incl. box): silhouette faces carry glyph-body
			// and/or glyph-silhouette; detail marks (white arrows, bricks) are
			// left alone — the export variants keep them too.
			var iconBody = ICON_TYPES[n.type] && n.type !== 'image';
			// Stroke-only symbols (PIC_SPEC kind 'strokes' — most circuit/physics
			// glyphs) export no fill in their variant pic, so the canvas must not
			// paint one either.
			var strokeOnlyIcon = iconBody && tikzGen.iconStyleKind(n.type) === 'strokes';
			var allowFill = (shapeBody || textFrame || iconBody) && !strokeOnlyIcon;
			for (var bi = 0; bi < g.children.length; bi++) {
				var bEl = g.children[bi];
				var bCls = String(bEl.getAttribute ? bEl.getAttribute('class') || '' : '');
				var hit = (shapeBody && bCls.indexOf('glyph-body') !== -1)
					|| (iconBody && (bCls.indexOf('glyph-body') !== -1 || bCls.indexOf('glyph-silhouette') !== -1))
					|| (textFrame && bCls.indexOf('glyph-textbox') !== -1)
					|| (strokeEl && (bCls.indexOf('glyph-fg') !== -1 || bCls.indexOf('glyph-arrowhead') !== -1));
				if (!hit) continue;
				// v0.8.10: 'none' sentinel = no fill; transparent (not none) keeps
				// the body clickable as a hit target.
				if (allowFill && n.fillColor === 'none') bEl.style.fill = 'transparent';
				else if (allowFill && n.fillColor) bEl.style.fill = n.fillColor;
				if (n.strokeColor) bEl.style.stroke = n.strokeColor;
				if (n.lineWidth !== undefined) bEl.style.strokeWidth = String(n.lineWidth);
			}
		}
		// Graphic Styles (v0.8.4): cap/join/transparency + dash pattern paint on
		// the glyph group — inherited by every stroke child, mirroring TikZ's
		// `line cap` / `line join` / draw+fill opacity options and the edge dash
		// patterns. Dotted forces round caps so the samples read as dots (the
		// export's `dotted` pattern does the same regardless of cap style).
		if (n.lineCap) g.setAttribute('stroke-linecap', n.lineCap); else g.removeAttribute('stroke-linecap');
		if (n.lineJoin) g.setAttribute('stroke-linejoin', n.lineJoin); else g.removeAttribute('stroke-linejoin');
		if (n.opacity !== undefined && n.opacity > 0) g.setAttribute('opacity', String(Math.round((1 - n.opacity / 100) * 100) / 100));
		else g.removeAttribute('opacity');
		var gsDash = n.lineStyle === 'dashed' ? '6 4' : n.lineStyle === 'dotted' ? '0.1 5' : n.lineStyle === 'dashdot' ? '9 3 2 3' : '';
		// v0.8.5: shape frames (rect/circle/diamond) and the text-box frame join
		// the dash loop — TikZ styles a node border with the same patterns. Icons
		// stay solid: their variant pics carry colours/width but no pattern field.
		var gsDashBody = n.type === 'rect' || n.type === 'circle' || n.type === 'diamond' || n.type === 'text';
		for (var gi = 0; gi < g.children.length; gi++) {
			var gEl = g.children[gi];
			var gCls = String(gEl.getAttribute ? gEl.getAttribute('class') || '' : '');
			var isFg = gCls.indexOf('glyph-fg') !== -1;
			var isFrame = gsDashBody && (gCls.indexOf('glyph-body') !== -1 || gCls.indexOf('glyph-textbox') !== -1);
			if (!isFg && !isFrame) continue; // filled heads carry no dash
			if (gsDash) {
				gEl.style.strokeDasharray = gsDash;
				if (n.lineStyle === 'dotted') gEl.style.strokeLinecap = 'round';
			} else { gEl.style.strokeDasharray = ''; gEl.style.strokeLinecap = ''; }
		}
	}

	// Node families whose fill/stroke/width the canvas paints AND tikzGen exports.
	// Every icon type is styleable (its PIC_SPEC variant pic carries the colours);
	// imported 'image' nodes keep their own artwork.
	function styleableNodeType(t) {
		return t === 'rect' || t === 'circle' || t === 'diamond' || t === 'text'
			|| isStrokeType(t)
			|| (ICON_TYPES[t] && t !== 'image');
	}

	// Drawn-stroke families: free `pts` geometry, stroke-colour overrides, label
	// above the line. Single source of truth — every paint/extent/label site asks
	// this instead of re-listing the types (v0.4.0 added 'ink' to all of them).
	function isStrokeType(t) {
		return t === 'arrow' || t === 'bentarrow' || t === 'line' || t === 'curve' || t === 'ink';
	}

	function nodeById(id) {
		for (var i = 0; i < model.nodes.length; i++) if (model.nodes[i].id === id) return model.nodes[i];
		return null;
	}

	// Boundary point of a node along the direction to another point (world px).
	// Accounts for the node's scale; rotation is approximated away (the
	// unrotated ellipse is close enough for edge attachment).
	function clipToBoundary(node, tx, ty) {
		var d = nodeExtents(node);
		var rx = d.rx * (node.scaleX || 1), ry = d.ry * (node.scaleY || 1);
		var p = toWorld(node.x, node.y);
		var dx = tx - p[0], dy = ty - p[1];
		if (!dx && !dy) return p;
		var t = 1 / Math.sqrt((dx * dx) / (rx * rx) + (dy * dy) / (ry * ry));
		return [p[0] + dx * Math.min(t, 1), p[1] + dy * Math.min(t, 1)];
	}

	// Logical connection points (electrical library): wires and stroke ends attach
	// to a PORT of the icon (the lead end / pin) instead of clipping to the
	// bounding ellipse. `portName` pins the attachment to a specific port (the
	// edge's recorded fromPort/toPort); without it the port nearest to (tx,ty)
	// wins — an op-amp lands on in+/in−/out, a resistor on the lead end nearest
	// the pointer. Nodes without ports keep the historical boundary clip. The
	// port list lives in tikzGen.ICON_PORTS (glyph-local mm, y up) — the same
	// table the export reads, so canvas and compiled note pick the same pin.
	function nodeAnchor(node, tx, ty, portName) {
		var ports = tikzGen.ICON_PORTS[node.type];
		if (ports && ports.length) {
			var mm = PX_PER_CM / 10; // glyph-local mm → world px
			if (portName) {
				for (var k = 0; k < ports.length; k++) {
					if (ports[k].name === portName) return nodeLocalToWorld(node, ports[k].x * mm, -ports[k].y * mm);
				}
			}
			var best = null, bestD = Infinity;
			for (var i = 0; i < ports.length; i++) {
				var w = nodeLocalToWorld(node, ports[i].x * mm, -ports[i].y * mm);
				var d = (w[0] - tx) * (w[0] - tx) + (w[1] - ty) * (w[1] - ty);
				if (d < bestD) { best = w; bestD = d; }
			}
			return best;
		}
		return clipToBoundary(node, tx, ty);
	}

	// Name of the pin of `node` nearest to a world point — the pin a link gesture
	// started/ended on. Same tie-break as nodeAnchor (first port wins).
	function portNear(node, wx, wy) {
		var ports = node && tikzGen.ICON_PORTS[node.type];
		if (!ports || !ports.length) return null;
		var mm = PX_PER_CM / 10;
		var best = null, bestD = Infinity;
		for (var i = 0; i < ports.length; i++) {
			var w = nodeLocalToWorld(node, ports[i].x * mm, -ports[i].y * mm);
			var d = (w[0] - wx) * (w[0] - wx) + (w[1] - wy) * (w[1] - wy);
			if (d < bestD) { best = ports[i]; bestD = d; }
		}
		return best ? best.name : null;
	}

	// World-px position of a pointer event (the same conversion the pointer
	// handlers use: svgPoint → viewport-local px → world px).
	function evWorld(ev) {
		var p = svgPoint(ev);
		return [(p[0] - panX) / zoom, (p[1] - panY) / zoom];
	}

	// ---------- grid & rulers (view-dependent) ----------
	function clearEl(e) { while (e.firstChild) e.removeChild(e.firstChild); }

	// The grid lives in SCREEN space (outside the viewport transform) with
	// lines snapped to device pixels — otherwise fractional positions at
	// odd zoom levels render as blurry, unevenly-spaced doubled lines.
	function drawGrid() {
		clearEl(gridLayer);
		var w = svg.clientWidth || 1200, h = svg.clientHeight || 700;
		var s = PX_PER_CM * zoom;
		for (var k = Math.ceil(-panX / s), k1 = Math.floor((w - panX) / s); k <= k1; k++) {
			var x = Math.round(k * s + panX) + 0.5;
			gridLayer.appendChild(line(x, 0, x, h, { 'class': k === 0 ? 'grid-axis' : 'grid' }));
		}
		for (var j = Math.ceil(-panY / s), j1 = Math.floor((h - panY) / s); j <= j1; j++) {
			var y = Math.round(j * s + panY) + 0.5;
			gridLayer.appendChild(line(0, y, w, y, { 'class': j === 0 ? 'grid-axis' : 'grid' }));
		}
	}

	function fmtCm(cm) {
		var r = Math.round(cm * 10) / 10;
		if (Object.is(r, -0)) r = 0;
		return r % 1 === 0 ? String(r) : r.toFixed(1);
	}

	function drawRulerTop() {
		var w = rulerTop.clientWidth, h = rulerTop.clientHeight;
		if (!w || !h) return;
		rulerTop.setAttribute('width', w);
		rulerTop.setAttribute('height', h);
		clearEl(rulerTop);
		var pxCm = PX_PER_CM * zoom;   // screen px per cm
		var offX = panX - RULER;       // cm=0 sits at this ruler-x
		var k0 = Math.ceil(-offX / pxCm / 0.5), k1 = Math.floor((w - offX) / pxCm / 0.5);
		for (var k = k0; k <= k1; k++) {
			var cm = k * 0.5;
			var sx = cm * pxCm + offX;
			var major = k % 5 === 0;   // every 2.5 cm
			rulerTop.appendChild(line(sx, major ? h - 9 : h - 5, sx, h, { 'class': 'ruler-tick' }));
			if (major) {
				var t = el('text', { x: sx + 3, y: h - 12, 'class': 'ruler-num' });
				t.textContent = fmtCm(cm);
				rulerTop.appendChild(t);
			}
		}
	}

	function drawRulerLeft() {
		var w = rulerLeft.clientWidth, h = rulerLeft.clientHeight;
		if (!w || !h) return;
		rulerLeft.setAttribute('width', w);
		rulerLeft.setAttribute('height', h);
		clearEl(rulerLeft);
		var pxCm = PX_PER_CM * zoom;
		var offY = panY - RULER;       // cm=0 sits at this ruler-y (cm grows upward)
		var k0 = Math.ceil((offY - h) / pxCm / 0.5), k1 = Math.floor(offY / pxCm / 0.5);
		for (var k = k0; k <= k1; k++) {
			var cm = k * 0.5;
			var sy = offY - cm * pxCm;
			var major = k % 5 === 0;
			rulerLeft.appendChild(line(major ? w - 9 : w - 5, sy, w, sy, { 'class': 'ruler-tick' }));
			if (major) {
				var t = el('text', { x: w - 10, y: sy - 2, 'class': 'ruler-num', 'text-anchor': 'end' });
				t.textContent = fmtCm(cm);
				rulerLeft.appendChild(t);
			}
		}
	}

	function drawRulers() {
		drawRulerTop();
		drawRulerLeft();
	}

	// Applies the view state: viewport transform + grid + rulers + zoom label
	// + the screen-space selection overlay. Diagram content is NOT
	// re-rendered, so it stays crisp vector at every zoom level.
	function updateView() {
		viewport.setAttribute('transform', 'translate(' + panX + ',' + panY + ') scale(' + zoom + ')');
		zoomPct.textContent = Math.round(zoom * 100) + '%';
		if (footerZoom) footerZoom.textContent = zoomPct.textContent; // footer mirror (UI re-design)
		drawGrid();
		drawRulers();
		renderOverlay();
		renderMathOverlays(); // pan/zoom move the HTML math overlays with the model
		if (labelEditor && labelEditor.inline) positionInlineEditor(labelEditor); // keep the in-place editor glued to its box
	}

	// ---------- $$…$$ math overlays (KaTeX) ----------
	// SVG <text> can't render LaTeX, so math labels are HTML overlays over the
	// canvas, positioned from the element's screen anchor (label below icons,
	// centered on free text). KaTeX ships with the plugin; without it the
	// canvas falls back to the raw-TeX label inside the SVG.
	var mathLayer = null;
	var mathAnchor = null; // per-node screen offset { dx, dy } in px, from renderMathOverlays
	var mathRetry = null;  // KaTeX-async self-heal timer
	var mathHintShown = false;
	var mathRetries = 0;

	function mathLabelInner(label) {
		var t = String(label || '').trim();
		if (/^\$\$[\s\S]+\$\$$/.test(t) && t.length > 4) return t.slice(2, -2);
		return null;
	}

	function mathLabelY(n, labelY) {
		// Same anchor the SVG label uses: below icons/images, above strokes,
		// on the element for free text.
		if (isStrokeType(n.type)) return -labelY;
		if (ICON_TYPES[n.type]) return labelY;
		return 0; // text/equation nodes: centered on the element
	}

	function renderMathOverlays() {
		if (!mathLayer) mathLayer = document.getElementById('mathLayer');
		if (!mathLayer) return;
		clearEl(mathLayer);
		var hasMathNodes = model.nodes.some(function (n2) { return mathLabelInner(n2.label) !== null; });
		if (!hasMathNodes) {
			if (mathRetry) { clearTimeout(mathRetry); mathRetry = null; }
			return;
		}
		var hasKatex = typeof window.katex !== 'undefined' && typeof window.katex.render === 'function';
		mathAnchor = {};
		if (!hasKatex) {
			// KaTeX may still be downloading — retry a few times so the raw-TeX
			// label flips to a rendered equation without a user action, then stop.
			if (!mathRetry && mathRetries < 20) {
				if (!mathHintShown) {
					mathHintShown = true;
					stHint.textContent = 'Rendering math — waiting for the math engine…';
				}
				mathRetries++;
				mathRetry = setTimeout(renderMathOverlays, 250);
			}
			return; // fallback: the SVG keeps the raw-TeX label
		}
		if (mathRetry) { clearTimeout(mathRetry); mathRetry = null; }
		mathRetries = 0;
		for (var i = 0; i < model.nodes.length; i++) {
			(function (n) {
				var tex = mathLabelInner(n.label);
				if (tex === null) return;
				var d = nodeExtents(n);
				var labelY = isStrokeType(n.type)
					? -(d.ry + 6)
					: ICON_TYPES[n.type] ? d.ry + 13
					: 0;
				var dy = mathLabelY(n, labelY);
				// Position in screen px, computed inline: the composed helper call
				// (worldToScreen(toWorld(...))) returns NaN for these nodes in the
				// built bundle, while the equivalent arithmetic is correct.
				var spx = n.x * PX_PER_CM * zoom + panX;
				var spy = -n.y * PX_PER_CM * zoom + panY;
				var sp = [spx, spy];

				// NOTE: katex.render() clears/clobbers the element's inline style,
				// so the position must be applied AFTER rendering.
				var div = document.createElement('div');
				div.className = 'math-overlay';
				try {
					window.katex.render(tex, div, { throwOnError: false, displayMode: false });
				} catch (e) {
					div.textContent = tex;
				}
				div.style.left = Math.round(sp[0]) + 'px';
				div.style.top = Math.round(sp[1] + dy * zoom) + 'px';
				// v0.9.1: the equation's size is its own — it scales with the ZOOM
				// and rotates with the node, but never with the node's scale handles
				// (the export dropped `transform shape` on text scopes for this).
				// A label's size belongs to its font size alone, on both surfaces.
				div.style.fontSize = Math.round(mathFontPx(n) * zoom) + 'px';
				div.style.transform = 'translate(-50%,-50%) rotate(' + (-(n.rotation || 0)) + 'deg)';
				mathLayer.appendChild(div);
				mathAnchor[n.id] = { div: div, dy: dy };
			})(model.nodes[i]);
		}
		// The KaTeX overlay replaces the raw-TeX label VISUALLY, but that SVG
		// text is also the node's only pointer target (select / drag / rename /
		// link endpoints). So instead of hiding it (which makes the node
		// unclickable), make it transparent — the overlay (pointer-events:none)
		// covers it visually while clicks fall through to this text → the node g.
		if (hasKatex && nodeLayer.querySelectorAll) {
			var labels = nodeLayer.querySelectorAll('text.node-math');
			for (var k = 0; k < labels.length; k++) {
				labels[k].style.fill = 'transparent';
				labels[k].style.pointerEvents = 'all';
			}
		}
	}

	// Zoom to `z`, keeping the world point under screen (sx,sy) stationary.
	function zoomAt(z, sx, sy) {
		var wx = (sx - panX) / zoom, wy = (sy - panY) / zoom;
		zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));
		panX = sx - wx * zoom;
		panY = sy - wy * zoom;
		updateView();
	}

	function zoomTo100() {
		var w = svg.clientWidth || 1200, h = svg.clientHeight || 700;
		zoomAt(1, w / 2, h / 2);
	}

	function fitToContent() {
		var w = svg.clientWidth || 1200, h = svg.clientHeight || 700;
		if (!model.nodes.length) {
			zoom = 1;
			panX = w / 2;
			panY = h / 2;
			updateView();
			return;
		}
		// Content bbox in world px, with the same 1.2 cm margin the TikZ
		// generator uses around diagrams. v0.9.7: include each element's real
		// half-extents (nodeExtents) — the old centre-only box ignored enlarged
		// shapes (cm dimensions) just like the export background did.
		var m = 1.2 * PX_PER_CM;
		var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
		model.nodes.forEach(function (n) {
			var p = toWorld(n.x, n.y);
			var e = nodeExtents(n);
			var ex = e.rx * (n.scaleX || 1), ey = e.ry * (n.scaleY || 1);
			minX = Math.min(minX, p[0] - ex); maxX = Math.max(maxX, p[0] + ex);
			minY = Math.min(minY, p[1] - ey); maxY = Math.max(maxY, p[1] + ey);
		});
		minX -= m; maxX += m; minY -= m; maxY += m;
		var bw = maxX - minX, bh = maxY - minY;
		var pad = 2 * RULER; // keeps the bbox clear of the rulers
		zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.min((w - pad) / bw, (h - pad) / bh)));
		panX = (w - bw * zoom) / 2 - minX * zoom;
		panY = (h - bh * zoom) / 2 - minY * zoom;
		updateView();
	}

	// ---------- rendering ----------
	// Routing geometry in viewport-local px (v0.8.6): mirrors tikzGen.edgeRouteBends'
	// axis rules so a canvas bend and its export bend land on the same spot.
	// Straight links keep the historical two-point chord byte-for-byte.
	function edgeScreenGeom(route, c1, c2) {
		var pts = [c1, c2];
		var d = '';
		var r10 = function (v) { return Math.round(v * 10) / 10; };
		if (route === 'elbow' || route === 'zigzag') {
			var dx = c2[0] - c1[0], dy = c2[1] - c1[1];
			var horizFirst = Math.abs(dx) >= Math.abs(dy);
			if (route === 'elbow') {
				pts = [c1, horizFirst ? [c2[0], c1[1]] : [c1[0], c2[1]], c2];
			} else {
				var mx = (c1[0] + c2[0]) / 2, my = (c1[1] + c2[1]) / 2;
				pts = horizFirst ? [c1, [mx, c1[1]], [mx, c2[1]], c2] : [c1, [c1[0], my], [c2[0], my], c2];
			}
		} else if (route === 'curve') {
			// Quadratic bend: control = chord mid + perpendicular quarter length.
			var cdx = c2[0] - c1[0], cdy = c2[1] - c1[1];
			var len = Math.sqrt(cdx * cdx + cdy * cdy) || 1;
			var cx = (c1[0] + c2[0]) / 2 - (cdy / len) * len * 0.25;
			var cy = (c1[1] + c2[1]) / 2 + (cdx / len) * len * 0.25;
			d = 'M' + r10(c1[0]) + ',' + r10(c1[1]) + ' Q' + r10(cx) + ',' + r10(cy) + ' ' + r10(c2[0]) + ',' + r10(c2[1]);
			return { d: d, pts: [c1, c2], mid: [(c1[0] + 2 * cx + c2[0]) / 4, (c1[1] + 2 * cy + c2[1]) / 4] };
		}
		for (var i = 0; i < pts.length; i++) d += (i === 0 ? 'M' : ' L') + r10(pts[i][0]) + ',' + r10(pts[i][1]);
		// Midpoint at half the polyline length — label anchor and dblclick target.
		var total = 0, segs = [];
		for (var s = 1; s < pts.length; s++) {
			var sl = Math.abs(pts[s][0] - pts[s - 1][0]) + Math.abs(pts[s][1] - pts[s - 1][1]);
			segs.push(sl); total += sl;
		}
		var half = total / 2, acc = 0, mid = pts[pts.length - 1];
		for (var q = 0; q < segs.length; q++) {
			if (acc + segs[q] >= half) {
				var f = segs[q] ? (half - acc) / segs[q] : 0;
				mid = [pts[q][0] + (pts[q + 1][0] - pts[q][0]) * f, pts[q][1] + (pts[q + 1][1] - pts[q][1]) * f];
				break;
			}
			acc += segs[q];
		}
		return { d: d, pts: pts, mid: mid };
	}

	// v0.9.1: one edge <g> per call, no layer writes — the merged render appends
	// them in global paint order and lightRender swaps a single one in place at
	// its own DOM slot, so interleaved z survives every drag frame.
	function buildEdgeG(e, idx) {
		// Edges whose BOTH endpoints are in the current multi-node selection get a
		// lighter highlight: they reference node ids, so they follow the selection
		// on move and die with it on delete — highlighting keeps that honest for
		// marquee and ctrl+click results alike. User edge colours paint inline and
		// still win (same lesson as .edge.selected).
		var selIds = selected && selected.kind === 'node' && selectionIds().length > 1 ? selectionIds() : [];
		var a = nodeById(e.from), b = nodeById(e.to);
		if (!a || !b) return null;
			var pa = toWorld(a.x, a.y), pb = toWorld(b.x, b.y);
			// Recorded pins win (the gesture's press/release pin); otherwise the
			// nearest pin to the other node's centre (the v0.9.10 heuristic).
			var c1 = nodeAnchor(a, pb[0], pb[1], e.fromPort);
			var c2 = nodeAnchor(b, pa[0], pa[1], e.toPort);
			var ls = tikzGen.edgeLineStyle(e);
			var g = el('g', { 'class': 'edge' + (ls === 'dashed' ? ' edge-dashed' : ls === 'dashdot' ? ' edge-dashdot' : ls === 'dotted' ? ' edge-dotted' : '') + (selIds.length && selIds.indexOf(e.from) !== -1 && selIds.indexOf(e.to) !== -1 ? ' edge-linked' : '') + (selected && selected.kind === 'edge' && selected.index === idx ? ' selected' : '') });
			// Routing (v0.8.6): elbow / zigzag / curve links draw their real path;
			// the hit target follows the same geometry so routed links stay
			// clickable along every bend, not just across the chord.
			var eg = edgeScreenGeom(e.route, c1, c2);
			var hit = el('path', { d: eg.d, 'class': 'edge-hit' });
			// B16 (user report: "can't select the link between two nodes"): a left
			// press on a link used to fall through to the svg's marquee branch,
			// which calls capturePointer() — pointer capture retargets the
			// subsequent click to the svg, so this hit line's click listener never
			// fired in real browsers and the background-click handler then CLEARED
			// the selection. The harness dispatches clicks straight at the element
			// (no press first), which is why tests stayed green — same class as the
			// v0.8.2 context-menu bug. Stopping propagation for exactly the presses
			// that would start a marquee keeps click on the hit line → selection.
			// Capture-phase handlers (menu close) still run before this.
			hit.addEventListener('pointerdown', function (ev) {
				if (tool === 'select' && ev.button === 0 && !spaceDown) ev.stopPropagation();
			});
			hit.addEventListener('click', function (ev) { onEdgeClick(ev, idx); });
			hit.addEventListener('dblclick', function (ev) {
				var mx = eg.mid[0] * zoom + panX;
				var my = eg.mid[1] * zoom + panY;
				startLabelEdit('edge', idx, mx, my - 14);
			});
			g.appendChild(hit);
			var fgL = el('path', { d: eg.d, 'class': 'edge-line', fill: 'none' });
			// Edge stroke overrides paint inline (beats .edge-line CSS; the
			// .edge.selected highlight has no !important, so user colours win
			// even while selected — same lesson as the node fix).
			if (e.color) fgL.style.stroke = e.color;
			if (e.width !== undefined) fgL.style.strokeWidth = String(e.width);
			g.appendChild(fgL);
			// Graphic Styles (v0.8.4): cap/join/transparency paint on the group —
			// inherited by line, heads and label alike, mirroring TikZ's `line
			// cap`/`line join` + draw/fill opacity options.
			if (e.lineCap) g.setAttribute('stroke-linecap', e.lineCap); else g.removeAttribute('stroke-linecap');
			if (e.lineJoin) g.setAttribute('stroke-linejoin', e.lineJoin); else g.removeAttribute('stroke-linejoin');
			if (e.opacity !== undefined && e.opacity > 0) g.setAttribute('opacity', String(Math.round((1 - e.opacity / 100) * 100) / 100));
			else g.removeAttribute('opacity');
			// Arrowheads (v0.8.0; styled variants v0.8.4): explicit shapes like the
			// glyph arrows — SVG markers would scale with stroke width × zoom and
			// drift from the tips. Explicit start/end styles supersede the legacy
			// none/end/both mirror, which derives plain filled tips.
			var eTips = tikzGen.effEdgeTips(e);
			// Arrowheads follow the LAST/FIRST segment direction of a routed path,
			// so a tip on an elbow lands along the bend it actually arrives on.
			var egPts = eg.pts;
			if (eTips.end !== 'none') styledArrowHead(g, c2[0], c2[1], egPts[egPts.length - 2][0], egPts[egPts.length - 2][1], eTips.end, e.endArrowW, e.color, 7, 3.5);
			if (eTips.start !== 'none') styledArrowHead(g, c1[0], c1[1], egPts[1][0], egPts[1][1], eTips.start, e.startArrowW, e.color, 7, 3.5);
			if (e.label) {
				var t = el('text', { x: eg.mid[0], y: eg.mid[1] - 6, 'class': 'edge-label' });
				t.textContent = e.label;
				g.appendChild(t);
			}
		g.setAttribute('data-eidx', String(idx));
		return g;
	}

	// v0.9.1: the merged paint — nodes and links interleaved by the shared global
	// order (tikzGen.drawOrderTokens), so canvas and compiled figure cover each
	// other identically and send-to-back really sinks a shape behind its links.
	function renderContent() {
		healImageAspects();
		clearEl(contentLayer);
		clearEl(previewLayer);
		var toks = tikzGen.drawOrderTokens(model.nodes, model.edges);
		for (var ti = 0; ti < toks.length; ti++) {
			var tok = toks[ti];
			if (tok.kind === 'edge') {
				var eg2 = buildEdgeG(model.edges[tok.index], tok.index);
				if (eg2) contentLayer.appendChild(eg2);
			} else {
				contentLayer.appendChild(buildNodeG(model.nodes[tok.index]));
			}
		}
	}

	// Intrinsic width/height ratio of an SVG source (viewBox, else width/height
	// attrs). Stored on image nodes so canvas and export can shrink the carrier
	// box to the visible glyph — undefined falls back to the old behaviour.
	function svgAspect(src) {
		if (!src) return undefined;
		var m = /viewBox\s*=\s*["']\s*[-+0-9.eE]+\s+[-+0-9.eE]+\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)\s*["']/.exec(src);
		if (m) {
			var vw = parseFloat(m[1]), vh = parseFloat(m[2]);
			if (vw > 0 && vh > 0) return Math.round((vw / vh) * 1e4) / 1e4;
		}
		var mw = /<svg[^>]*\swidth\s*=\s*["']([\d.]+)(?:px)?["']/i.exec(src);
		var mh = /<svg[^>]*\height\s*=\s*["']([\d.]+)(?:px)?["']/i.exec(src);
		if (mw && mh) {
			var aw = parseFloat(mw[1]), ah = parseFloat(mh[1]);
			if (aw > 0 && ah > 0) return Math.round((aw / ah) * 1e4) / 1e4;
		}
		return undefined;
	}

	// Rewrite an SVG's viewBox to its ink sub-rectangle (mirror of tikzGen.
	// cropSvgViewBox — canvasView ships standalone, so the logic is duplicated).
	function cropSvgToInk(src, ink) {
		if (!src || !ink) return src;
		var m = /viewBox\s*=\s*["']\s*([-+0-9.eE]+)\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)\s*["']/.exec(src);
		if (!m) return src;
		var x = parseFloat(m[1]), y = parseFloat(m[2]), w = parseFloat(m[3]), h = parseFloat(m[4]);
		if (!(w > 0 && h > 0)) return src;
		var fw = ink.r - ink.l, fh = ink.b - ink.t;
		if (!(fw > 0.001 && fh > 0.001)) return src;
		var f = function (v) { return Math.round(v * 1e4) / 1e4; };
		return src.replace(/viewBox\s*=\s*["'][^"']*["']/i,
			'viewBox="' + f(x + ink.l * w) + ' ' + f(y + ink.t * h) + ' ' + f(fw * w) + ' ' + f(fh * h) + '"');
	}

	// Rasterize the SVG offscreen and scan alpha for the artwork's ink box as
	// viewBox fractions {l,t,r,b}. Async via Image.onload; cb(null) on ANY failure
	// (no viewBox, tainted canvas, decode error) so callers keep the old
	// viewBox-sized behaviour. Fortinet-style SVGs ship without width/height attrs,
	// so a pixel size is injected first — otherwise Chromium defaults to 300x150.
	function measureInkBox(src, cb) {
		// No Image/canvas support (jsdom harnesses, exotic webviews) → no ink info;
		// callers keep the viewBox-sized carrier instead of crashing.
		if (typeof Image === 'undefined' || typeof document.createElement !== 'function') { cb(null); return; }
		var m = /viewBox\s*=\s*["']\s*([-+0-9.eE]+)\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)\s*["']/.exec(src);
		if (!m) { cb(null); return; }
		var vw = parseFloat(m[3]), vh = parseFloat(m[4]);
		if (!(vw > 0 && vh > 0)) { cb(null); return; }
		var scale = 256 / Math.max(vw, vh);
		var meas = src.replace(/<svg([^>]*)>/i, function (all, attrs) {
			return '<svg' + attrs
				.replace(/\swidth\s*=\s*["'][^"']*["']/i, '')
				.replace(/\sheight\s*=\s*["'][^"']*["']/i, '')
				+ ' width="' + Math.max(1, Math.round(vw * scale)) + '" height="' + Math.max(1, Math.round(vh * scale)) + '">';
		});
		var img = new Image();
		img.onload = function () {
			try {
				var w0 = img.naturalWidth || Math.round(vw * scale);
				var h0 = img.naturalHeight || Math.round(vh * scale);
				var cv = document.createElement('canvas');
				cv.width = w0; cv.height = h0;
				var ctx = cv.getContext('2d');
				ctx.drawImage(img, 0, 0, w0, h0);
				var data = ctx.getImageData(0, 0, w0, h0).data;
				var minx = w0, miny = h0, maxx = -1, maxy = -1;
				for (var y = 0; y < h0; y++) {
					for (var x = 0; x < w0; x++) {
						if (data[(y * w0 + x) * 4 + 3] > 10) {
							if (x < minx) minx = x;
							if (x > maxx) maxx = x;
							if (y < miny) miny = y;
							if (y > maxy) maxy = y;
						}
					}
				}
				if (maxx < 0) { cb(null); return; }
				var r4 = function (v) { return Math.round(v * 1e4) / 1e4; };
				cb({ l: r4(minx / w0), t: r4(miny / h0), r: r4((maxx + 1) / w0), b: r4((maxy + 1) / h0) });
			} catch (e) { cb(null); }
		};
		img.onerror = function () { cb(null); };
		img.src = svgDataUri(meas);
	}

	// Kick off an ink measurement for a node (idempotent per node id). On success
	// the node gains imgInk and the canvas repaints with the tight carrier; on
	// failure nothing changes (old viewBox-sized behaviour).
	var inkPending = {};
	function measureInkAsync(node, srcHint) {
		if (!node || inkPending[node.id]) return;
		var src = srcHint;
		if (!src && node.imageId) {
			var it = findImportedItem(node.imageId, node.imageHash);
			if (it && it.src) src = it.src;
		}
		if (!src && node.imgSrc) src = node.imgSrc; // library removed (v0.8.6)
		if (!src) return;
		inkPending[node.id] = true;
		measureInkBox(src, function (ink) {
			delete inkPending[node.id];
			if (!ink) return;
			var live = nodeById(node.id);
			if (live && !live.imgInk) { live.imgInk = ink; render(); }
		});
	}

	// Two-pass lookup (v0.3.11): id first, then the content hash the node carried
	// from placement — a library re-imported on another machine assigns fresh ids,
	// but the artwork hash still identifies the same item.
	function findImportedItem(itemId, imageHash) {
		var i, j, lib;
		for (i = 0; i < importedLibraries.length; i++) {
			lib = importedLibraries[i];
			for (j = 0; j < lib.items.length; j++) {
				if (lib.items[j].id === itemId) return resolveSrc(lib.items[j]);
			}
		}
		if (!imageHash) return null;
		for (i = 0; i < importedLibraries.length; i++) {
			lib = importedLibraries[i];
			for (j = 0; j < lib.items.length; j++) {
				if (lib.items[j].hash && lib.items[j].hash === imageHash) return resolveSrc(lib.items[j]);
			}
		}
		return null;
	}

	function svgDataUri(src) {
		return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(src);
	}

	function healImageAspects() {
		// Self-heal: image nodes placed before imgAspect existed get their SVG
		// ratio backfilled here (idempotent, cheap) so the carrier-box fix also
		// repairs existing diagrams on the next Apply.
		for (var hi = 0; hi < model.nodes.length; hi++) {
			var hn = model.nodes[hi];
			if (hn.type === 'image' && !hn.imgAspect && hn.imageId) {
				var hitItem = findImportedItem(hn.imageId, hn.imageHash);
				if (hitItem && hitItem.src) hn.imgAspect = svgAspect(hitItem.src);
			}
			// Ink-box backfill for icons placed before imgInk existed (async; the
			// repaint when it lands tightens the carrier so edges touch the glyph).
			if (hn.type === 'image' && hn.imageId && !hn.imgInk) measureInkAsync(hn, null);
		}
	}

	// One node's <g>: structure + gesture listeners. The content lives in
	// paintNodeG so a live update can repaint an EXISTING g in place (lightRender
	// for text boxes) without rebuilding layers or stealing focus from a focused
	// Inspector input.
	// v0.9.1: signature of everything that changes a node's PAINTED content beyond
	// position (scale / rotation / font size) — lightRender compares it against
	// the <g>'s data-sig and swaps in a fresh one when it moves.
	function sigOf(n) {
		return String(n.scaleX || 1) + ',' + String(n.scaleY || 1) + ',' +
			String(n.rotation || 0) + ',' + (n.fontSize === undefined ? '' : String(n.fontSize)) +
			// v0.9.6: shape dimensions repaint the body too
			',' + (n.widthCm === undefined ? '' : String(n.widthCm)) +
			',' + (n.heightCm === undefined ? '' : String(n.heightCm));
	}

	function buildNodeG(n) {
		var g = el('g', {
				transform: nodeTransformAttr(n),
				'class': 'node' + (selected && selected.kind === 'node' && selected.id === n.id ? ' selected' : '') + (edgeSource === n.id ? ' edge-source' : ''),
			});
		g.dataset.id = n.id;
		// v0.9.1: signature of everything that changes the node's PAINTED content
		// beyond position — lightRender compares it and swaps in a fresh <g>
		// (listeners included) when it moves, instead of repainting in place and
		// dropping the gesture listeners with the old children.
		g.setAttribute('data-sig', sigOf(n));
		paintNodeG(g, n);
		g.addEventListener('pointerdown', function (ev) { onNodePointerDown(ev, n.id); });
		g.addEventListener('dblclick', function (ev) {
			ev.stopPropagation();
			// Modifier double-clicks are selection gestures, never rename
			// (mirrors the pointerdown guard above; this listener fires when
			// no pointer capture retargeted the sequence away from the node).
			if (ev.ctrlKey || ev.metaKey) return;
			var sp = toScreen(n.x, n.y);
			startLabelEdit('node', n.id, sp[0], sp[1] - 24, true); // double-click edits text boxes in place
		});
		return g;
	}

	function paintNodeG(g, n) {
		drawGlyph(g, n);
			// Electrical symbols: paint the logical connection points (pins) as
			// small dots at the lead ends — wires land exactly on them, so the
			// terminals are visible and selectable targets. Glyph-local coords
			// (mm → px, y flipped), so they scale/rotate with the node.
			var ports = tikzGen.ICON_PORTS[n.type];
			if (ports) {
				// B50 (user report: "hard to move newly created icons"): the circuit
				// symbols are drawn with .glyph-arc strokes (pointer-events:none) and
				// have no filled body, so the DOM had NOTHING to click — a press on
				// the glyph fell through to the canvas marquee and the node could not
				// be selected or dragged. A transparent hit rect behind the glyph
				// (the same .glyph-hitbox the text/image nodes use) makes the whole
				// icon grabbable; thin symbols (resistor/inductor) get a minimum
				// hit height so they are comfortable to grab at any zoom.
				var hd = nodeExtents(n);
				var hx = Math.max(hd.rx, 12), hy = Math.max(hd.ry, 8);
				g.insertBefore(el('rect', { x: -hx, y: -hy, width: 2 * hx, height: 2 * hy, 'class': 'glyph-hitbox' }), g.firstChild);
				var pmm = PX_PER_CM / 10;
				for (var pi = 0; pi < ports.length; pi++) {
					g.appendChild(el('circle', { cx: ports[pi].x * pmm, cy: -ports[pi].y * pmm, r: 2.2, 'class': 'glyph-port' }));
				}
			}
			// Icon elements carry their label below (Cisco style); strokes get
			// it above the line/curve; basic shapes have it centered inside.
			var ext = nodeExtents(n);
			var strokeLike = isStrokeType(n.type);
			// v0.9.0: explicit label placement (inspector "Label" select) overrides
			// the type default. Offsets live in the node frame; left/right flip the
			// text-anchor so the label grows AWAY from the body instead of over it.
			// Math labels ignore it (the export keeps them inside the body — nested
			// braces cannot round-trip through a label= option).
			var lp = n.labelPos && !/^\$\$[\s\S]+\$\$$/.test(String(n.label || '').trim()) ? n.labelPos : '';
			var labelX = 0, labelAnchor = null;
			if (lp === 'left') { labelX = -(ext.rx + 8); labelAnchor = 'end'; }
			else if (lp === 'right') { labelX = ext.rx + 8; labelAnchor = 'start'; }
			// Text nodes centre their label block on the node origin (y=0) so it is
			// concentric with the box frame, the hit area and the in-place editor —
			// the old +4 fudge made the text sit visibly below the dashed box.
			var labelY = strokeLike ? -(ext.ry + 6)
				: ICON_TYPES[n.type] ? ext.ry + 13
				: n.type === 'text' ? 0
				: 4;
			if (lp === 'above') labelY = -(ext.ry + 8);
			else if (lp === 'below') labelY = ext.ry + 16;
			else if (labelAnchor) labelY = n.type === 'text' ? 0 : 4;
			// rect/circle/diamond render their label INSIDE a light paper body
			// (dark text); every other label sits on the dark canvas (light text).
			var onPaper = n.type === 'rect' || n.type === 'circle' || n.type === 'diamond';
			var t = el('text', { y: labelY, 'class': onPaper ? 'node-label on-paper' : 'node-label' });
			// Inline style beats the .node-label CSS text-anchor (a presentation
			// attribute would lose to the stylesheet rule).
			if (labelAnchor) t.style.textAnchor = labelAnchor;
			// Icon/image labels never transform: resize/rotate moves the anchor
			// point but the glyphs stay upright at their set font size — the
			// inverse of the parent transform, exactly like the TikZ export
			// (which keeps transform shape off the label node).
			if (ICON_TYPES[n.type] || n.type === 'image') {
				var isx = 1 / (n.scaleX || 1), isy = 1 / (n.scaleY || 1);
				t.setAttribute('transform', 'translate(' + labelX + ',' + labelY + ') scale(' + isx + ',' + isy + ') rotate(' + (n.rotation || 0) + ')');
				t.setAttribute('y', '0');
			} else if ((n.scaleX !== undefined && n.scaleX !== 1) || (n.scaleY !== undefined && n.scaleY !== 1)) {
				// v0.9.1: a label's size is owned by its font size ALONE — the glyph
				// counter-scales inside the node transform, so resizing a shape never
				// inflates or deflates its text (the user's giant "RECT1" report).
				// The anchor offset still rides the body edge and rotation stays
				// coupled to the body; the export drops `transform shape` for the
				// same reason, so both surfaces agree.
				var isx2 = 1 / (n.scaleX || 1), isy2 = 1 / (n.scaleY || 1);
				t.setAttribute('transform', 'translate(' + labelX + ',' + labelY + ') scale(' + isx2 + ',' + isy2 + ')');
				t.setAttribute('y', '0');
			}
			// Label typography (font family / size) mirrors the TikZ font switch.
			var famCls = n.fontFamily === 'sffamily' ? ' label-sans' : n.fontFamily === 'rmfamily' ? ' label-serif' : n.fontFamily === 'ttfamily' ? ' label-mono' : '';
			if (famCls) t.setAttribute('class', t.getAttribute('class') + famCls);
			// v0.9.1: always painted from the numeric pt size — the node's scale
			// never touches it (see the counter-scale transform below).
			t.setAttribute('style', 'font-size:' + labelFontPx(n) + 'px');
			// B/I/U typography — presentation attributes on the <text> element.
			// Without these the model fields only reached the TikZ export and the
			// canvas never showed bold/italic/underline ("B does nothing").
			// v0.8.5: B and I are independent — 'bolditalic' paints both.
			var fwv = n.fontWeight || '';
			if (fwv === 'bold' || fwv === 'bolditalic') t.setAttribute('font-weight', 'bold');
			if (fwv === 'italic' || fwv === 'bolditalic') t.setAttribute('font-style', 'italic');
			if (n.underline) t.setAttribute('text-decoration', 'underline');
			// Text color paints via INLINE style so it beats the .node-label CSS
			// fill — the canvas used to ignore n.textColor entirely ("stuck white").
			// v0.8.5: named palette OR any hex (the custom swatch pick).
			if (n.textColor) {
				var tcFill = SWATCH_CSS[n.textColor] || (/^#[0-9a-fA-F]{6}$/.test(n.textColor) ? n.textColor : '');
				if (tcFill) t.style.fill = tcFill;
			}
			// `$$…$$` labels are LaTeX math: the canvas shows the TeX source
			// (the compiled note renders the real equation).
			var lbl = n.label || '';
			if (/^\$\$[\s\S]+\$\$$/.test(lbl.trim()) && lbl.trim().length > 4) {
				t.textContent = lbl.trim().slice(2, -2);
				if (lbl.trim().slice(2, -2).length === 0) t.textContent = '\u2211 equation';
				else t.setAttribute('class', t.getAttribute('class') + ' node-math');
				// The raw-TeX <text> bbox is a thin strip that does not match
				// the rendered fraction — pressing the equation body would miss
				// it. An invisible rect behind the label gives the whole
				// equation area a hit target (it scales/rotates with the node).
				var mh = nodeExtents(n);
				g.appendChild(el('rect', {
					x: -mh.rx, y: -mh.ry, width: 2 * mh.rx, height: 2 * mh.ry,
					'class': 'math-hit',
				}));
			} else if (n.type === 'text' && lbl) {
				// Text box: hard lines (`\n`) + word wrap inside the minW box,
				// rendered as <tspan> lines centred vertically on the anchor —
				// mirrors the TikZ export (text width + align + \\ breaks).
				var tmL = textBoxMetrics(n);
				for (var li = 0; li < tmL.lines.length; li++) {
					var ts = el('tspan', { x: 0, dy: li === 0 ? -((tmL.lines.length - 1) / 2) * tmL.lineH : tmL.lineH });
					ts.textContent = tmL.lines[li];
					t.appendChild(ts);
				}
			} else {
				t.textContent = lbl;
			}
			g.appendChild(t);
	}

	// Selection overlay: dashed bounding box (in the element's rotated frame),
	// 8 square handles (corners = proportional resize, edges = single-axis)
	// and a rotation handle above top-center. Screen space → constant sizes.
	function renderOverlay() {
		clearEl(overlayLayer);
		// Multi-selection members get a lighter dashed box (the primary keeps
		// the full handle set below). The box is a SCREEN-space polygon projected
		// through nodeLocalToScreen, exactly like the primary's — NOT a rect with
		// nodeTransformAttr: overlayLayer hangs off <svg> (no pan/zoom transform)
		// while nodeTransformAttr is WORLD space, so the old rect landed at model
		// coordinates and, whenever the view was panned or zoomed, drew on top of
		// other nodes — "ctrl+click selects the wrong node / nothing".
		if (selectedMulti.length && selected && selected.kind === 'node') {
			for (var mi = 0; mi < selectedMulti.length; mi++) {
				var mn = nodeById(selectedMulti[mi]);
				if (!mn || (selected.id === mn.id)) continue;
				var md = nodeExtents(mn);
				var mc = [[-md.rx - 4, -md.ry - 4], [md.rx + 4, -md.ry - 4],
				          [md.rx + 4, md.ry + 4], [-md.rx - 4, md.ry + 4]];
				var mpts = mc.map(function (c) { return nodeLocalToScreen(mn, c[0], c[1]); });
				overlayLayer.appendChild(el('polygon', {
					points: mpts.map(function (p) { return p[0] + ',' + p[1]; }).join(' '),
					'class': 'sel-box', opacity: '0.85',
				}));
			}
		}
		if (!selected || selected.kind !== 'node') return;
		var n = nodeById(selected.id);
		if (!n) return;
		var d = nodeExtents(n);
		var hw = d.rx;
		// Strokes extend the box to cover their label above the line/curve;
		// icon elements include their label below.
		var strokeLike = isStrokeType(n.type);
		// B52: thin icons (resistor ry=4.5px, inductor 2px, spst 5px) had their
		// top-mid resize handle sitting ON the glyph body — a press on the upper
		// half started a resize instead of a move. Lift the box top to at least
		// 8px so the whole symbol body stays a move target (thicker icons keep
		// their historical box unchanged).
		var top = -d.ry - (ICON_TYPES[n.type] ? Math.max(0, 8 - d.ry) : 0) - (strokeLike && n.label ? 14 : 0);
		var bot = d.ry + (ICON_TYPES[n.type] ? 14 : 0);
		var mid = (top + bot) / 2;

		var corners = [[-hw, top], [hw, top], [hw, bot], [-hw, bot]];
		var pts = corners.map(function (c) { return nodeLocalToScreen(n, c[0], c[1]); });
		overlayLayer.appendChild(el('polygon', {
			points: pts.map(function (p) { return p[0] + ',' + p[1]; }).join(' '),
			'class': 'sel-box',
		}));

		// Drawn strokes with free geometry edit by their VERTICES (v0.4.0), not
		// by a scale box: endpoints as squares, curve controls as circles — the
		// corner/edge handles would overlap them and only distort the shape.
		var vtxMode = isStrokeType(n.type) && n.pts && n.pts.length >= 2;
		if (vtxMode) drawVertexHandles(n);
		var handles = [
			{ lx: -hw, ly: top, ax: 'xy', cursor: 'nwse-resize' },
			{ lx: 0,   ly: top, ax: 'y',  cursor: 'ns-resize' },
			{ lx: hw,  ly: top, ax: 'xy', cursor: 'nesw-resize' },
			{ lx: hw,  ly: mid, ax: 'x',  cursor: 'ew-resize' },
			{ lx: hw,  ly: bot, ax: 'xy', cursor: 'nwse-resize' },
			{ lx: 0,   ly: bot, ax: 'y',  cursor: 'ns-resize' },
			{ lx: -hw, ly: bot, ax: 'xy', cursor: 'nesw-resize' },
			{ lx: -hw, ly: mid, ax: 'x',  cursor: 'ew-resize' },
		];
		if (!vtxMode) handles.forEach(function (hd) {
			var p = nodeLocalToScreen(n, hd.lx, hd.ly);
			var h = el('rect', { x: p[0] - 3.5, y: p[1] - 3.5, width: 7, height: 7, 'class': 'sel-handle' });
			h.style.cursor = hd.cursor;
			h.addEventListener('pointerdown', function (ev) {
				if (ev.button !== 0) return;
				ev.stopPropagation();
				suppressClick = true;
				dragOp = { kind: 'resize', id: n.id, handle: hd, pushed: false };
				capturePointer(ev);
			});
			overlayLayer.appendChild(h);
		});

		// Rotation handle: on the ray from the bbox center through top-center.
		var tc = nodeLocalToScreen(n, 0, top);
		var ce = nodeLocalToScreen(n, 0, mid);
		var dx = tc[0] - ce[0], dy = tc[1] - ce[1];
		var len = Math.sqrt(dx * dx + dy * dy) || 1;
		var rp = [tc[0] + (dx / len) * 22, tc[1] + (dy / len) * 22];
		overlayLayer.appendChild(line(tc[0], tc[1], rp[0], rp[1], { 'class': 'sel-rot-line' }));
		var rot = el('circle', { cx: rp[0], cy: rp[1], r: 5, 'class': 'sel-rot' });
		rot.addEventListener('pointerdown', function (ev) {
			if (ev.button !== 0) return;
			ev.stopPropagation();
			suppressClick = true;
			dragOp = { kind: 'rotate', id: n.id, pushed: false };
			capturePointer(ev);
		});
		overlayLayer.appendChild(rot);
		var arrow = el('text', { x: rp[0], y: rp[1] + 2.5, 'text-anchor': 'middle', 'class': 'sel-rot-arrow' });
		arrow.textContent = '↻';
		overlayLayer.appendChild(arrow);

		// Alignment guides (v0.4.0): pink smart-guide lines painted while a move
		// gesture is magnetised onto another element's edge/centre.
		for (var sgi = 0; sgi < snapGuides.length; sgi++) {
			var gd = snapGuides[sgi];
			if (gd.axis === 'v') {
				var gx = gd.x * PX_PER_CM * zoom + panX;
				var gya = -gd.y0 * PX_PER_CM * zoom + panY, gyb = -gd.y1 * PX_PER_CM * zoom + panY;
				overlayLayer.appendChild(line(gx, Math.min(gya, gyb) - 4, gx, Math.max(gya, gyb) + 4, { 'class': 'snap-guide' }));
			} else {
				var gsy = -gd.y * PX_PER_CM * zoom + panY;
				var gxa = gd.x0 * PX_PER_CM * zoom + panX, gxb = gd.x1 * PX_PER_CM * zoom + panX;
				overlayLayer.appendChild(line(Math.min(gxa, gxb) - 4, gsy, Math.max(gxa, gxb) + 4, gsy, { 'class': 'snap-guide' }));
			}
		}
	}

	// Vertex-editing handles for a drawn stroke (v0.4.0): endpoints as squares,
	// curve control points as circles with dashed arms back to their endpoint —
	// the Figma/PowerPoint Bézier affordance. Screen space like every other
	// overlay element → constant size at any zoom; dragging routes through the
	// 'vtx' branch of the shared pointermove handler (one undo step per drag).
	function drawVertexHandles(n) {
		var isCurveV = n.type === 'curve' && n.pts.length === 4;
		function sp(i) { return nodeLocalToScreen(n, n.pts[i][0] * PX_PER_CM, -n.pts[i][1] * PX_PER_CM); }
		if (isCurveV) {
			var aS = sp(0), c1S = sp(1), c2S = sp(2), bS = sp(3);
			overlayLayer.appendChild(line(aS[0], aS[1], c1S[0], c1S[1], { 'class': 'sel-arm' }));
			overlayLayer.appendChild(line(bS[0], bS[1], c2S[0], c2S[1], { 'class': 'sel-arm' }));
		}
		for (var vi = 0; vi < n.pts.length; vi++) {
			(function (idx) {
				var p = sp(idx);
				var isCtrl = isCurveV && (idx === 1 || idx === 2);
				var hEl = isCtrl
					? el('circle', { cx: p[0], cy: p[1], r: 4.5, 'class': 'sel-ctrl' })
					: el('rect', { x: p[0] - 3.5, y: p[1] - 3.5, width: 7, height: 7, 'class': 'sel-vtx' });
				hEl.style.cursor = 'grab';
				hEl.addEventListener('pointerdown', function (ev) {
					if (ev.button !== 0) return;
					ev.stopPropagation();
					suppressClick = true;
					dragOp = { kind: 'vtx', id: n.id, index: idx, pushed: false };
					capturePointer(ev);
				});
				overlayLayer.appendChild(hEl);
			})(vi);
		}
	}

	// Structural validation of the model — the "✗ error" condition for the
	// status bar. (Canvas elements are drawn as glyphs, so a per-element
	// render failure surfaces here: anything that would break the export or
	// leave an element unplaceable.)
	function validateModel() {
		var problems = [];
		var seen = {};
		model.nodes.forEach(function (n) {
			if (seen[n.id]) problems.push('duplicate element id "' + n.id + '"');
			seen[n.id] = true;
			if (!isFinite(n.x) || !isFinite(n.y)) problems.push('element ' + n.id + ' has a non-numeric position');
			if (n.pts) {
				for (var pi = 0; pi < n.pts.length; pi++) {
					if (!isFinite(n.pts[pi][0]) || !isFinite(n.pts[pi][1])) {
						problems.push('element ' + n.id + ' has a non-numeric stroke point');
						break;
					}
				}
			}
		});
		model.edges.forEach(function (e, i) {
			if (!seen[e.from]) problems.push('edge ' + (i + 1) + ' references missing node "' + e.from + '"');
			else if (!seen[e.to]) problems.push('edge ' + (i + 1) + ' references missing node "' + e.to + '"');
		});
		return problems;
	}

	var lastStyledHintId = null; // v0.8.6: gate for the non-styleable explainer
	var styleHintSkipOnce = false; // v0.8.6: gesture commits speak first (marquee)
	function syncPanels(t0) {
		syncState();
		renderSource();
		renderInspector();
		syncFormatRow();
		renderStatus(performance.now() - t0);
		var problems = validateModel();
		setStatus(problems.length === 0, problems[0] || 'OK');
	}

	// Full re-render: model edits, tool changes, pointer-up after a drag.
	function render() {
		var t0 = performance.now();
		// v0.8.6 hardening: a throwing render used to leave the DOM half-painted
		// (the "canvas went crazy" reports) — now it is traced to debug.log and
		// swallowed, so one bad element can never freeze or blank the editor.
		try {
			// The figure background colour lives on the svg root — re-applied on every
			// render so tab switches, undo and format-bar changes all stick.
			if (svg && svg.style) svg.style.background = model.background || '';
			renderContent();
			renderOverlay();
			renderMathOverlays();
			syncPanels(t0);
			if (emptyState) emptyState.style.display = model.nodes.length ? 'none' : '';
			updateHistoryButtons();
		} catch (e) {
			trace('RENDER-ERR: ' + (e && e.message) + ' | ' + String((e && e.stack) || '').split('\n').slice(1, 3).join(' / '));
		}
	}

	// Drag-time update: patch only the dragged node's transform plus the
	// dependent layers (edges follow the node; overlay/source/inspector show
	// live values). No node-layer rebuild, so drags stay at 60fps.
	function lightRender(n) {
		var t0 = performance.now();
		var g = nodeLayer.querySelector('g.node[data-id="' + n.id + '"]');
		if (g) g.setAttribute('transform', nodeTransformAttr(n));
		// Text boxes: wrap lines, box frame and hit area depend on minW/minH/
		// fontSize — repaint the node's <g> in place so live gestures (drag
		// resize) and Inspector typing reflow without a full render() (which
		// would rebuild the Inspector and steal focus mid-typing).
		// v0.9.1: scale/rotation/font-size changes repaint the node by SWAPPING in a
		// fresh <g> at its own DOM slot (buildNodeG carries the gesture listeners —
		// clearEl+paintNodeG would drop them), and never via a full render() that
		// would steal focus from the Inspector input being typed.
		if (g && (n.type === 'text' || g.getAttribute('data-sig') !== sigOf(n))) {
			var ng = buildNodeG(n);
			if (g.parentNode) g.parentNode.replaceChild(ng, g);
		}
		// v0.9.1: links follow the dragged node without a layer rebuild — each
		// affected edge <g> is rebuilt and swapped at its own DOM slot.
		var lids = selectionIds();
		if (lids.indexOf(n.id) === -1) lids = [n.id];
		for (var ei = 0; ei < model.edges.length; ei++) {
			var le = model.edges[ei];
			if (lids.indexOf(le.from) === -1 && lids.indexOf(le.to) === -1) continue;
			var oldG = contentLayer.querySelector('g.edge[data-eidx="' + ei + '"]');
			var newG = buildEdgeG(le, ei);
			if (!newG) continue;
			if (oldG && oldG.parentNode) oldG.parentNode.replaceChild(newG, oldG);
			else contentLayer.appendChild(newG);
		}
		renderOverlay();
		// Live math overlay follow: the dragged/resized node's fraction moves
		// and scales with it (multi-selection moves the whole group).
		if (mathAnchor) {
			var ids = selectionIds();
			if (ids.indexOf(n.id) === -1) ids = [n.id];
			for (var qi = 0; qi < ids.length; qi++) {
				var ma = mathAnchor[ids[qi]];
				if (!ma || !ma.div) continue;
				var qn = nodeById(ids[qi]);
				if (!qn) continue;
				ma.div.style.left = Math.round(qn.x * PX_PER_CM * zoom + panX) + 'px';
				ma.div.style.top = Math.round(-qn.y * PX_PER_CM * zoom + panY + ma.dy * zoom) + 'px';
				ma.div.style.fontSize = Math.round(mathFontPx(qn) * zoom) + 'px';
				ma.div.style.transform = 'translate(-50%,-50%) rotate(' + (-(qn.rotation || 0)) + 'deg)';
			}
		}
		syncPanels(t0);
	}

	function syncState() {
		// v2 (phase 8c): all figures with per-figure dirty flags; the plugin
		// writes back only changed existing figures and inserts new ones.
		var json = JSON.stringify({
			v: 2, active: activeFig,
			figures: figures.map(function (f) { return { model: f.model, dirty: f.dirty }; }),
		});
		stateInput.value = btoa(unescape(encodeURIComponent(json)));
	}

	// ---------- source panel ----------
	function escapeHtml(s) {
		return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
	}

	// Basic TikZ highlighting: \commands, numbers, and % comments (an escaped
	// \% does not start a comment).
	function highlightLine(lineText) {
		var cut = lineText.length;
		for (var i = 0; i < lineText.length; i++) {
			if (lineText.charAt(i) === '%' && lineText.charAt(i - 1) !== '\\') { cut = i; break; }
		}
		var head = escapeHtml(lineText.slice(0, cut))
			.replace(/\\[a-zA-Z@]+|\\./g, '<span class="tk-cmd">$&</span>')
			.replace(/(^|[^\w.-])(-?\d+(?:\.\d+)?)/g, '$1<span class="tk-num">$2</span>');
		if (cut < lineText.length) return head + '<span class="tk-com">' + escapeHtml(lineText.slice(cut)) + '</span>';
		return head.length ? head : '&nbsp;';
	}

	// The `%% tikz-canvas:v1:` model comment is plugin plumbing (it carries the
	// model through note round-trips). It is noise for humans — and editing IT
	// does nothing, which read as "source edits don't work" — so it is hidden
	// from the panel and the editor. It is regenerated automatically on Apply
	// / export; the panel always shows the code that matters.
	function stripModelComment(text) {
		var lines = text.split('\n');
		var out = [];
		for (var i = 0; i < lines.length; i++) {
			if (lines[i].trim().indexOf('%% tikz-canvas:v1:') === 0) continue;
			out.push(lines[i]);
		}
		return out.join('\n');
	}

	function renderSource() {
		// Empty canvas: show a plain hint instead of the full (~150 line)
		// generated preamble, so first-start doesn't look like an error.
		if (!model.nodes.length && !model.edges.length) {
			sourceView.innerHTML = '<div class="source-empty">No diagram yet — pick an element from the Library, then the source appears here.</div>';
			return;
		}
		var lines = stripModelComment(tikzGen.generateTikz(model)).split('\n');
		var html = '';
		for (var i = 0; i < lines.length; i++) {
			html += '<div class="srcline"><span class="ln">' + (i + 1) + '</span><span class="lc">' + highlightLine(lines[i]) + '</span></div>';
		}
		sourceView.innerHTML = html;
	}

	// ---------- source editing ----------
	// The Source panel is read-only until the ✎ button opens it as a text
	// area. Ctrl+Enter (or leaving the field) parses the code back into the
	// model via tikzGen.parseCanvasSource; Esc cancels. Parse failures keep
	// the model untouched and show the red status indicator.
	var sourceEditor = null;
	var stOk = document.getElementById('stOk');

	function setStatus(ok, msg) {
		stOk.textContent = ok ? '✓ OK' : '✗ ' + msg;
		stOk.classList.toggle('err', !ok);
	}

	// Footer "Ln x, Col y" — tracks the source editor caret while editing;
	// resets to 1/1 when the read-only view is showing (UI re-design footer).
	function updateLnCol() {
		if (!lnCol) return;
		if (!sourceEditor) { lnCol.textContent = 'Ln 1, Col 1'; return; }
		var pos = sourceEditor.selectionStart || 0;
		var upto = sourceEditor.value.slice(0, pos);
		var nl = upto.lastIndexOf('\n');
		lnCol.textContent = 'Ln ' + upto.split('\n').length + ', Col ' + (pos - nl);
	}

	function startSourceEdit() {
		if (sourceEditor) return;
		var ta = document.createElement('textarea');
		ta.id = 'sourceEdit';
		ta.value = stripModelComment(tikzGen.generateTikz(model));
		ta.spellcheck = false;
		sourceView.style.display = 'none';
		sourceView.parentNode.insertBefore(ta, sourceView.nextSibling);
		sourceEditor = ta;
		stHint.textContent = 'Editing source — Ctrl+Enter to apply · Esc to cancel';
		// Focus places the caret at the END of the source, which would auto-scroll
		// the textarea to the bottom — put the caret at the start and reset the
		// scroll position instead.
		setTimeout(function () {
			ta.focus();
			try { ta.setSelectionRange(0, 0); } catch (e) { }
			ta.scrollTop = 0;
			updateLnCol();
		}, 0);
		ta.addEventListener('keydown', function (ev) {
			ev.stopPropagation();
			if (ev.key === 'Escape') cancelSourceEdit();
			if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); commitSourceEdit(); }
			updateLnCol();
		});
		ta.addEventListener('keyup', updateLnCol);
		ta.addEventListener('click', updateLnCol);
		ta.addEventListener('input', updateLnCol);
		ta._orig = ta.value;
		ta._onBlur = function () { commitSourceEdit(); };
		ta.addEventListener('blur', ta._onBlur);
	}

	function endSourceEdit() {
		if (!sourceEditor) return;
		// v0.8.10: detach the blur-commits handler BEFORE removing — some engines
		// fire blur on removal, which used to turn Esc (cancel) into a silent
		// commit and rescale imported icons through a lossy re-parse.
		if (sourceEditor._onBlur) sourceEditor.removeEventListener('blur', sourceEditor._onBlur);
		sourceEditor.remove();
		sourceEditor = null;
		sourceView.style.display = '';
		updateLnCol(); // back to the read-only view: reset the footer caret
		setTool(tool); // restores the hint text
	}

	function cancelSourceEdit() {
		endSourceEdit();
		render();
	}

	function commitSourceEdit() {
		if (!sourceEditor) return;
		// v0.8.10: untouched source never re-parses — Esc and click-away stay no-ops
		// instead of round-tripping the model through the parser (which used to
		// rescale imported-SVG icons that carry no size in the markup).
		if (sourceEditor.value === sourceEditor._orig) { endSourceEdit(); setStatus(true, 'OK'); return; }
		var parsed = tikzGen.parseCanvasSource(sourceEditor.value);
		trace('source commit: ' + (parsed ? 'ok (' + parsed.nodes.length + ' nodes, ' + parsed.edges.length + ' edges)' : 'parse failed'));
		if (parsed) {
			// The scopes cannot express every model field — the imported-SVG
			// back-reference (imageId) lives only in the model. Re-attach it by
			// node id so a source round-trip never turns icons into "missing".
			var prevById = {};
			for (var pi = 0; pi < model.nodes.length; pi++) prevById[model.nodes[pi].id] = model.nodes[pi];
			for (var pj = 0; pj < parsed.nodes.length; pj++) {
				var pn = parsed.nodes[pj], prev = prevById[pn.id];
				// Bug-hunt cycle 4 (B10): the image metadata the markup cannot
				// express — library back-references and the measured ink/aspect
				// boxes — rides along by node id, so a source commit never turns
				// icons into "missing" nor changes their crop/letterbox.
				if (prev && pn.type === 'image') {
					if (prev.imageId) pn.imageId = prev.imageId;
					if (prev.imageHash !== undefined && pn.imageHash === undefined) pn.imageHash = prev.imageHash;
					if (prev.imgAspect !== undefined && pn.imgAspect === undefined) pn.imgAspect = prev.imgAspect;
					if (prev.imgInk && !pn.imgInk) pn.imgInk = prev.imgInk;
				}
			}
		}
		if (!parsed) {
			// Untouched generated empty document — a no-op, the canvas stays empty.
			if (sourceEditor.value.trim() === stripModelComment(tikzGen.generateTikz({ nodes: [], edges: [] })).trim()) {
				endSourceEdit();
				setStatus(true, 'OK');
				stHint.textContent = 'Nothing to apply yet — the canvas is empty.';
				return;
			}
			setStatus(false, 'source is not a canvas diagram — fix the markup or press Esc to discard');
			sourceEditor.focus();
			return;
		}
		recordStep();
		model.nodes = parsed.nodes;
		model.edges = parsed.edges;
		selected = null;
		endSourceEdit();
		setStatus(true, 'OK');
		render();
	}

	document.getElementById('srcEditBtn').addEventListener('click', function () {
		if (sourceEditor) commitSourceEdit();
		else startSourceEdit();
	});
	// The panel is read-only until ✎ — say so when users try to type in it.
	sourceView.addEventListener('click', function () {
		if (sourceEditor) return;
		stHint.textContent = 'Read-only — press ✎ Edit (top of this panel) to modify the code.';
	});

	// ---------- copy & export & insert ----------
	function copySource() {
		var text = tikzGen.generateTikz(model);
		function done(ok) {
			stHint.textContent = ok ? 'TikZ copied to the clipboard ✓' : 'Copy failed — select the source text and copy it manually';
			trace('copy source: ' + (ok ? 'ok' : 'failed'));
		}
		function legacy() {
			try {
				var ta = document.createElement('textarea');
				ta.value = text;
				ta.style.position = 'fixed';
				ta.style.opacity = '0';
				document.body.appendChild(ta);
				ta.select();
				var ok = document.execCommand('copy');
				ta.remove();
				done(!!ok);
			} catch (e2) { done(false); }
		}
		try {
			if (navigator.clipboard && navigator.clipboard.writeText) {
				navigator.clipboard.writeText(text).then(function () { done(true); }, legacy);
			} else legacy();
		} catch (e) { legacy(); }
	}
	document.getElementById('srcCopyBtn').addEventListener('click', copySource);
	// One-click "export as TikZ": the generated source is copied to the clipboard
	// so it can be pasted into any TikZ-capable renderer.
	var exportTikzBtn = document.getElementById('exportTikzBtn');
	if (exportTikzBtn) exportTikzBtn.addEventListener('click', copySource);

	// ---------- toolbar: grid snap (phase 8e) ----------
	// Placement, node-move, text placement and drawn free-end commits all
	// funnel through toCm()/snapCmPt(), which read snapEnabled — so a single
	// toggle covers every snap-aware path, and registry-driven placements stay
	// consistent without the toggle reaching them.
	var snapBtn = document.getElementById('snapBtn');
	if (snapBtn) {
		snapBtn.classList.toggle('active', snapEnabled); // mirror the static HTML (and stay consistent if it changes)
		snapBtn.addEventListener('click', function () {
			setSnap(!snapEnabled);
			stHint.textContent = snapEnabled
				? 'Snap on — placements align to the 0.25 cm grid.'
				: 'Snap off — placements use exact (2-decimal) coordinates.';
		});
	}

	// ---------- toolbar action: export (phase 8d) ----------
	// Export the ACTIVE figure to a file the user picks: compile the TikZ source
	// via the plugin (which owns the shared compiler) and write it to a folder
	// the user chooses in a native directory picker.
	var exporting = false;
	function exportCurrentFigure(format) {
		if (exporting) return;
		var btnSvg = document.getElementById('exportSvgBtn');
		var btnPng = document.getElementById('exportPngBtn');
		var btnPdf = document.getElementById('exportPdfBtn');
		if (!window.webviewApi || typeof window.webviewApi.postMessage !== 'function') {
			stHint.textContent = 'Export is only available inside Joplin — the file is written to a folder you pick.';
			return;
		}
		exporting = true;
		if (btnSvg) btnSvg.disabled = true;
		if (btnPng) btnPng.disabled = true;
		if (btnPdf) btnPdf.disabled = true;
		var f = figures[activeFig];
		stHint.textContent = 'Exporting ' + format.toUpperCase() + ' — compiling “' + f.label + '”…';
		window.webviewApi.postMessage({
			type: 'tikzCanvas:exportImage', format: format, label: f.label, model: f.model,
		}).then(function (r) {
			exporting = false;
			if (btnSvg) btnSvg.disabled = false;
			if (btnPng) btnPng.disabled = false;
			if (btnPdf) btnPdf.disabled = false;
			if (r && r.ok) {
				stHint.textContent = 'Exported  “' + r.filePath + '”';
			} else if (r && r.cancelled) {
				stHint.textContent = 'Export cancelled — no file written.';
			} else {
				stHint.textContent = 'Export failed: ' + ((r && r.error) || 'unknown error');
			}
		}, function (err) {
			exporting = false;
			if (btnSvg) btnSvg.disabled = false;
			if (btnPng) btnPng.disabled = false;
			if (btnPdf) btnPdf.disabled = false;
			stHint.textContent = 'Export failed: ' + (err || 'unknown error');
		});
	}
	var exportSvgBtn = document.getElementById('exportSvgBtn');
	if (exportSvgBtn) exportSvgBtn.addEventListener('click', function () { exportCurrentFigure('svg'); });
	var exportPngBtn = document.getElementById('exportPngBtn');
	if (exportPngBtn) exportPngBtn.addEventListener('click', function () { exportCurrentFigure('png'); });
	var exportPdfBtn = document.getElementById('exportPdfBtn');
	if (exportPdfBtn) exportPdfBtn.addEventListener('click', function () { exportCurrentFigure('pdf'); });

	// ---------- Insert ▸ Add image + clipboard paste (v0.8.0) ----------
	// PNG/JPG become an SVG carrier (tikzGen.rasterToSvgWrapper) so the whole
	// library → preview → ink-measure → rasterise pipeline applies unchanged;
	// SVG sources go in verbatim. The item is persisted plugin-side and lands in
	// the reserved "Inserted images" library, then gets placed like a drop.
	function insertImageFile(file) {
		if (!file) return;
		var name = String(file.name || 'image');
		var isSvg = /\.svg$/i.test(name) || (file.type && file.type.indexOf('svg') !== -1);
		var done = function (src) {
			if (!window.webviewApi || typeof window.webviewApi.postMessage !== 'function') return;
			window.webviewApi.postMessage({ type: 'tikzCanvas:addImageItem', name: name, src: src }).then(function (r) {
				if (!r || !r.ok) { stHint.textContent = 'Insert image failed: ' + ((r && r.error) || 'unknown error'); return; }
				var lib = null;
				for (var i = 0; i < importedLibraries.length; i++) if (importedLibraries[i].name === 'Inserted images') lib = importedLibraries[i];
				if (!lib) { lib = { id: 'inserted-images-local', name: 'Inserted images', items: [] }; importedLibraries.push(lib); }
				var item = { id: r.id, label: name, src: src, hash: r.hash || undefined };
				lib.items.push(item);
				placeImage(item, viewCenterCm());
				stHint.textContent = 'Inserted “' + name + '” — lines and arrows can connect to it like a library icon.';
			});
		};
		if (isSvg && typeof file.text === 'function') {
			file.text().then(function (t) { done(t); }, function () { stHint.textContent = 'Insert image failed: could not read the file.'; });
			return;
		}
		if (!isSvg && typeof FileReader !== 'undefined') {
			var fr = new FileReader();
			fr.onload = function () {
				var dataUrl = String(fr.result || '');
				var finish = function (w, h) { done(tikzGen.rasterToSvgWrapper(dataUrl, w, h)); };
				if (typeof Image !== 'undefined') {
					var im = new Image();
					im.onload = function () { finish(im.naturalWidth || 300, im.naturalHeight || 150); };
					im.onerror = function () { finish(300, 150); };
					im.src = dataUrl;
				} else { finish(300, 150); }
			};
			fr.readAsDataURL(file);
			return;
		}
		stHint.textContent = 'Insert image failed: this host cannot read the picked file.';
	}
	var insertImageInput = document.getElementById('insertImageInput');
	if (insertImageInput) insertImageInput.addEventListener('change', function () {
		var f = insertImageInput.files && insertImageInput.files[0];
		insertImageFile(f);
		insertImageInput.value = '';
	});
	document.addEventListener('paste', function (ev) {
		var cd = ev.clipboardData;
		if (!cd || !cd.items) return;
		for (var i = 0; i < cd.items.length; i++) {
			var it = cd.items[i];
			if (it.kind === 'file' && /^image\/(png|jpeg|jpg|svg\+xml)/.test(it.type || '')) {
				ev.preventDefault();
				insertImageFile(it.getAsFile ? it.getAsFile() : null);
				return;
			}
		}
		// Bug-hunt cycle 2 (B6): pasting text or other non-image content used to do
		// nothing at all, with no feedback. Hint once — skipped while typing in a
		// field so ordinary Ctrl+V inside editors stays quiet.
		var tgt = ev.target;
		if (tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'TEXTAREA')) return;
		stHint.textContent = 'Clipboard has no png/jpg/svg image — copy an image file, or use Insert ▸ Add image…';
	});

	// "Insert into note" = the dialog's Apply button: Joplin's webview host
	// forwards a form submit to the dialog's submit button (id 'submit'),
	// which closes the dialog with the model in formData.
	document.getElementById('insertBtn').addEventListener('click', function () {
		syncState(); // belt & braces — formData must carry the latest model
		trace('insert into note requested');
		var form = document.querySelector('form[name="tikzcanvas"]') || document.querySelector('form');
		if (!form) return;
		if (typeof form.requestSubmit === 'function') {
			form.requestSubmit();
		} else {
			form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
		}
	});

	// ---------- inspector ----------
	function inspRow(k, v) {
		return '<div class="insp-row"><span class="insp-k">' + k + '</span><span class="insp-v">' + escapeHtml(v) + '</span></div>';
	}

	function round2(n) { return (Math.round(n * 100) / 100).toString(); }

	// ---------- Inspector v2 style controls (phase 8a) ----------
	// Library elements only: the Style section is hidden for raw-snippet
	// nodes, whose code we do not own. Every control edits plain TikZ node
	// options inside the element's generated snippet (tikzGen.nodeSnippet),
	// so the canvas glyph is untouched — the exported/compiled output is
	// what changes.

	var STYLE_COLOR_NAMES = ['red', 'blue', 'green', 'orange', 'purple', 'cyan', 'magenta', 'yellow', 'gray', 'darkgray', 'lightgray', 'black'];

	function selOpt(value, text, current) {
		return '<option value="' + value + '"' + (value === current ? ' selected' : '') + '>' + text + '</option>';
	}

	function shapeOptions(current) {
		// One <optgroup> per library category, in CANVAS_CATEGORIES order — the
		// same registry that drives the Library sidebar sections.
		var html = '';
		tikzGen.CANVAS_CATEGORIES.forEach(function (cat) {
			var types = tikzGen.CANVAS_TYPES.filter(function (t) { return t.category === cat.id; });
			if (!types.length) return;
			html += '<optgroup label="' + escapeHtml(cat.label) + '">';
			types.forEach(function (t) { html += selOpt(t.type, NODE_DEFS[t.type].label, current); });
			html += '</optgroup>';
		});
		// Legacy (removed-library) types are not listed; keep the node's own shape
		// visible in the select so the Inspector does not show a wrong entry.
		if (current && html.indexOf('value="' + current + '"') === -1) {
			html = '<option value="' + current + '" selected>' + escapeHtml((NODE_DEFS[current] && NODE_DEFS[current].label) || current) + '</option>' + html;
		}
		return html;
	}

	// ---------- Graphic Styles panel (v0.8.4) ----------
	// yEd-style "Graphic Styles" controls shared by the link inspector and
	// drawn elements: Line Properties / Corner and Cap Styles / Arrow Styles.
	// Thickness works in mm (the model keeps pt — PT_PER_MM converts), tip
	// lengths are mm, transparency is %. Absent fields = the TikZ defaults.
	var PT_PER_MM = 2.8346;

	function gsOpt(v, cur, txt) { return '<option value="' + v + '"' + (v === cur ? ' selected' : '') + '>' + txt + '</option>'; }

	function gsTipOpts(cur) {
		return gsOpt('none', cur, '- none -') + gsOpt('arrow', cur, 'Arrow (filled)') +
			gsOpt('open', cur, 'Open arrow') + gsOpt('stealth', cur, 'Stealth') + gsOpt('bar', cur, 'Bar');
	}

	/** Thickness spinner value in mm — links store `width`, elements `lineWidth`
	    (both pt); empty = the type's default. */
	function gsThickVal(t) {
		var w = t.width !== undefined ? t.width : t.lineWidth;
		return w !== undefined ? round2(w / PT_PER_MM) : '';
	}

	/** Line Properties + Corner and Cap rows — shared by links and elements.
	    `t` reads color (links) or strokeColor (elements); `withStyle` offers the
	    dash-pattern select (strokes only — shape frames stay solid). */
	function gsLineRows(t, styleVal, withStyle) {
		return '<div class="insp-section">Line Properties</div>' +
			'<div class="insp-form">' +
				(withStyle ? '<label for="gsStyle" title="Stroke pattern — exports as TikZ dashed / dotted / dash dot">Style</label><select id="gsStyle">' +
					gsOpt('solid', styleVal, 'Continuous') + gsOpt('dashed', styleVal, 'Dashed') + gsOpt('dotted', styleVal, 'Dotted') + gsOpt('dashdot', styleVal, 'Dash-dot') +
				'</select>' : '') +
				'<label for="gsColor" title="Line colour — any colour; the export defines it via \\definecolor">Color</label><input type="color" id="gsColor" class="swatch-input" value="' + (t.color || t.strokeColor || '#e8eaed') + '">' +
				'<label for="gsThick" title="Line thickness in mm (1 mm ≈ 2.83 pt). Empty = default width.">Thickness (mm)</label><input id="gsThick" type="number" min="0.05" step="0.1" value="' + gsThickVal(t) + '">' +
				'<label for="gsTransp" title="Transparency 0–100 % — exports as TikZ draw/fill opacity">Transparency (%)</label><input id="gsTransp" type="number" min="0" max="100" step="5" value="' + (t.opacity !== undefined ? t.opacity : 0) + '">' +
			'</div>' +
			'<div class="insp-section">Corner and Cap Styles</div>' +
			'<div class="insp-form">' +
				'<label for="gsCorner" title="Stroke corner/join rendering — exports as TikZ line join">Corner style</label><select id="gsCorner">' +
					gsOpt('miter', t.lineJoin || 'miter', 'Mitered') + gsOpt('round', t.lineJoin || 'miter', 'Rounded') +
				'</select>' +
				'<label for="gsCap" title="Stroke end caps — exports as TikZ line cap">Cap style</label><select id="gsCap">' +
					gsOpt('butt', t.lineCap || 'butt', 'Flat') + gsOpt('round', t.lineCap || 'butt', 'Round') +
				'</select>' +
			'</div>';
	}

	/** Arrow Styles rows — independent start/end tip styles, per-tip lengths and
	    a Synchronize-ends checkbox (UI behaviour: editing one end mirrors style
	    and length onto the other). */
	function gsArrowRows(tips, startW, endW) {
		return '<div class="insp-section">Arrow Styles</div>' +
			'<div class="insp-form">' +
				'<label for="gsStartStyle" title="Tip at the start point — exports via arrows.meta">Start style</label><select id="gsStartStyle">' + gsTipOpts(tips.start) + '</select>' +
				'<label for="gsEndStyle" title="Tip at the end point — exports via arrows.meta">End style</label><select id="gsEndStyle">' + gsTipOpts(tips.end) + '</select>' +
				'<label for="gsStartW" title="Tip length in mm. Empty = the tip\'s default size.">Width (mm)</label><input id="gsStartW" type="number" min="0.5" step="0.5" value="' + (startW !== undefined ? startW : '') + '">' +
				'<label for="gsEndW" title="Tip length in mm. Empty = the tip\'s default size.">Width (mm)</label><input id="gsEndW" type="number" min="0.5" step="0.5" value="' + (endW !== undefined ? endW : '') + '">' +
				'<label for="gsSync" title="Mirror edits from one end onto the other">Synchronize ends</label><input id="gsSync" type="checkbox">' +
			'</div>';
	}

	function styleSection(n) {
		if (n.snippet) return ''; // raw snippet: not a library element, no v2 controls
		var isStroke = isStrokeType(n.type);
		// Graphic Styles (v0.8.4): the yEd-style panel for every styleable
		// element — strokes get pattern + cap/join/transparency (+ tip styles for
		// drawn arrows), shapes get line colour/thickness/transparency/cap/join.
		// v0.8.5: shape frames join the dash-pattern select too (TikZ styles a
		// node border with `dashed` & friends); icons stay solid — their variant
		// pics carry colours/width but no pattern field.
		var shapeBody = n.type === 'rect' || n.type === 'circle' || n.type === 'diamond';
		var gsHtml = styleableNodeType(n.type)
			? gsLineRows(n, n.lineStyle || 'solid', isStroke || shapeBody || n.type === 'text') +
			  ((n.type === 'arrow' || n.type === 'bentarrow') ? gsArrowRows(tikzGen.effNodeTips(n), n.startArrowW, n.endArrowW) : '')
			: '';
		return '<div class="insp-section">Style</div>' +
			'<div class="insp-form">' +
				'<label for="inspShape">Shape</label><select id="inspShape" title="Change this element&#39;s shape — any library shape works">' + shapeOptions(n.type) + '</select>' +
				(isStroke ? '' : '<label for="inspSep" title="Padding around the content inside the element body. Leave empty for the default.">Inner sep (mm)</label><input id="inspSep" type="number" min="0" step="0.5" value="' + (n.innerSep !== undefined ? round2(n.innerSep) : '') + '">') +
				(isStroke ? '' : '<label for="inspMinW" title="' + (n.type === 'text' ? 'Wrapping width of the text box — the label wraps inside it (TikZ text width). Leave empty for free-flowing text.' : 'Minimum width of the element body. Leave empty for the default.') + '">' + (n.type === 'text' ? 'Text width (mm)' : 'Min width (mm)') + '</label><input id="inspMinW" type="number" min="0" step="1" value="' + (n.minW !== undefined ? round2(n.minW) : '') + '">') +
				(isStroke ? '' : '<label for="inspMinH" title="Minimum height of the element body. Leave empty for the default.">Min height (mm)</label><input id="inspMinH" type="number" min="0" step="1" value="' + (n.minH !== undefined ? round2(n.minH) : '') + '">') +
				// v0.8.5: corner radius — rounds the rect body / text-box frame
				// (TikZ `rounded corners=`); meaningless on circles/diamonds.
				((n.type === 'rect' || n.type === 'text') ? '<label for="inspCornerR" title="Corner radius of the body — exports as TikZ rounded corners. Leave empty for sharp corners.">Corner radius (mm)</label><input id="inspCornerR" type="number" min="0" step="0.5" value="' + (n.cornerRadius !== undefined ? round2(n.cornerRadius) : '') + '">' : '') +
				'<label for="inspAlign">Text align</label><select id="inspAlign">' +
					selOpt('', 'Center', n.align || '') + selOpt('left', 'Left', n.align || '') + selOpt('right', 'Right', n.align || '') + '</select>' +
				// v0.8.5: B and I are independent checkboxes (was one mutually
				// exclusive select) — bold+italic combines into 'bolditalic'.
				'<label for="inspBold">Bold</label><input id="inspBold" type="checkbox"' + (isBoldWeight(n) ? ' checked' : '') + '>' +
				'<label for="inspItalic">Italic</label><input id="inspItalic" type="checkbox"' + (isItalicWeight(n) ? ' checked' : '') + '>' +
				'<label for="inspUnderline" title="Underline the element&#39;s label — independent of bold/italic">Underline</label><input id="inspUnderline" type="checkbox"' + (n.underline ? ' checked' : '') + '>' +
				(isStroke ? '' : '<label for="inspFamily">Font family</label><select id="inspFamily">' +
					selOpt('', 'Default', n.fontFamily || '') + selOpt('sffamily', 'Sans', n.fontFamily || '') + selOpt('rmfamily', 'Serif', n.fontFamily || '') + selOpt('ttfamily', 'Mono', n.fontFamily || '') + '</select>' +
				// v0.9.1: font size is a NUMERIC point value now — the one owner of
				// label size (node scale never touches it). Empty = element base.
				'<label for="inspSize">Font size</label><input id="inspSize" type="number" min="4" max="96" step="0.5" value="' + fontSizeFieldValue(n) + '" title="Label size in points — the one owner of label size; node scale never touches it">') +
				'<label for="inspColor">Text color</label><button type="button" id="inspColorBtn" class="dd-toggle" aria-haspopup="listbox">' + colorLabelFor(n.textColor || '') + '</button>' +
			'</div>' +
			// v0.8.5: the Fill section — body fill colour for every styleable
			// non-stroke family (strokes are lines; they have no fill).
			// Imported rasters keep their caption tied to the artwork: the export
			// carrier regex is strict, so a moved label node would break the
			// round-trip identity — no placement control for type 'image'.
			(n.type !== 'image' ? gsLabelRows(n) : '') +
			(!isStroke && styleableNodeType(n.type) ? gsFillRows(n) : '') + gsHtml;
	}

	// v0.8.5: bold/italic helpers — the model keeps ONE fontWeight field whose
	// domain grew 'bolditalic'; these read it, and weightFrom() rebuilds it.
	function isBoldWeight(n) { var w = n.fontWeight || ''; return w === 'bold' || w === 'bolditalic'; }
	function isItalicWeight(n) { var w = n.fontWeight || ''; return w === 'italic' || w === 'bolditalic'; }
	function weightFrom(bold, italic) { return bold && italic ? 'bolditalic' : bold ? 'bold' : italic ? 'italic' : ''; }

	/** Fill section (v0.8.5): body fill colour + a Default button that clears
	    the override. Hexes export via a generated \definecolor; network icons
	    recolour through their variant pics — same field, same panel. */
	/** Label placement (v0.9.0): every node type gets the same freedom — Auto
	    keeps the type default (shapes/text inside, icons below, strokes above);
	    the four directions move the label outside the body on canvas AND export. */
	function gsLabelRows(n) {
		var cur = n.labelPos || 'auto';
		function o(v, t) { return '<option value="' + v + '"' + (cur === v ? ' selected' : '') + '>' + t + '</option>'; }
		return '<div class="insp-section">Label</div>' +
			'<div class="insp-form">' +
				'<label for="gsLabelPos" title="Where the label sits relative to the body — Auto keeps the type default">Position</label>' +
				'<select id="gsLabelPos">' + o('auto', 'Auto') + o('above', 'Above') + o('below', 'Below') + o('left', 'Left') + o('right', 'Right') + '</select>' +
			'</div>';
	}

	function gsFillRows(n) {
		var cur = /^#[0-9a-fA-F]{6}$/.test(n.fillColor || '') ? n.fillColor : '#2f6fed';
		return '<div class="insp-section">Fill</div>' +
			'<div class="insp-form">' +
				'<label for="gsFillColor" title="Body fill colour — any colour; the export defines it via \\definecolor (icons recolour through their variant pics)">Fill color</label>' +
				'<input type="color" id="gsFillColor" class="swatch-input" value="' + cur + '">' +
				'<span></span><button type="button" id="inspFillNone" title="No fill — body stays transparent (the shape stays clickable)">None</button>' +
				'<button type="button" id="inspFillDefault" title="Remove the fill override — back to the element default">Default</button>' +
			'</div>';
	}

	function renderInspector() {
		// Never rebuild while the user is typing in one of the inspector's
		// inputs — it would steal focus and reset the caret. The next render
		// after blur re-syncs everything.
		var ae = document.activeElement;
		if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA') && inspectorBody.contains(ae)) return;

		if (!selected || (selected.kind === 'node' && !nodeById(selected.id))) {
			inspectorBody.innerHTML = '<div class="insp-empty">Nothing selected. Click a node or edge with the Select tool.</div>';
			return;
		}

		if (selected.kind === 'edge') {
			var e = model.edges[selected.index];
			if (!e) { inspectorBody.innerHTML = '<div class="insp-empty">Nothing selected.</div>'; return; }
			// v0.8.4: the link inspector IS the Graphic Styles panel — Line
			// Properties / Corner and Cap / Arrow Styles (independent start+end
			// tips with lengths and sync), plus the editable label and delete.
			inspectorBody.innerHTML =
				'<div class="section-title">Link · ' + escapeHtml(e.from) + ' → ' + escapeHtml(e.to) + '</div>' +
				gsLineRows(e, tikzGen.edgeLineStyle(e), true) +
				gsArrowRows(tikzGen.effEdgeTips(e), e.startArrowW, e.endArrowW) +
				'<div class="insp-section">Label</div>' +
				'<input id="inspEdgeLabel" type="text" value="' + escapeHtml(e.label || '') + '" placeholder="(none — or double-click the link)">' +
				'<div class="insp-actions">' +
					'<button id="inspEdgeDelete" title="Delete this link · Del"><span class="tbtn-ic">' + IC + '<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/></svg></span>Delete</button>' +
				'</div>';
			wireEdgeInspector();
			return;
		}

		var n = nodeById(selected.id);
		var def = NODE_DEFS[n.type] || NODE_DEFS.box;
		// The input values use round2 — exactly what the exported scope shows.
		inspectorBody.innerHTML =
			'<div class="section-title">' + escapeHtml(def.label) + ' · ' + escapeHtml(n.id) + '</div>' +
			'<div class="insp-section">Transform</div>' +
			'<div class="insp-form">' +
				'<label for="inspX">X (cm)</label><input id="inspX" type="number" step="0.25" value="' + round2(n.x) + '">' +
				'<label for="inspY">Y (cm)</label><input id="inspY" type="number" step="0.25" value="' + round2(n.y) + '">' +
				(isShapeType(n.type)
					? '<label for="inspWidth">Width (cm)</label><input id="inspWidth" type="number" step="0.1" min="0.4" value="' + round2(shapeDimsCm(n).w) + '">' +
					  '<label for="inspHeight">Height (cm)</label><input id="inspHeight" type="number" step="0.1" min="0.4" value="' + round2(shapeDimsCm(n).h) + '">'
					: '<label for="inspSX">Scale X</label><input id="inspSX" type="number" step="0.1" min="0.2" value="' + round2(n.scaleX || 1) + '">' +
					  '<label for="inspSY">Scale Y</label><input id="inspSY" type="number" step="0.1" min="0.2" value="' + round2(n.scaleY || 1) + '">') +
				'<label for="inspRot">Rotate (°)</label><input id="inspRot" type="number" step="5" value="' + round2(n.rotation || 0) + '">' +
			'</div>' +
			// v0.8.5: the Label field — edit an element's text from the inspector
			// like links always could (multi-line via hard breaks; `$$…$$` math
			// labels stay verbatim). Snippet nodes skip it: their textarea IS the
			// editor, and a second label source would fight it.
			(n.snippet ? '' : '<div class="insp-section">Label</div>' +
				'<textarea id="inspNodeLabel" rows="2" spellcheck="false" placeholder="(empty label)">' + escapeHtml(n.label || '') + '</textarea>') +
			styleSection(n) +
			'<div class="insp-section">Snippet</div>' +
			'<textarea id="inspSnippet" spellcheck="false"></textarea>' +
			(n.snippet ? '<div class="insp-note">custom snippet — the canvas shows the standard glyph, the export uses your code verbatim</div>' : '') +
			'<div class="insp-actions">' +
				'<button id="inspFront" title="Bring to front — draw on top of overlapping elements (z-order)"><span class="tbtn-ic">' + IC + '<path d="M12 20V7"/><path d="M6 13l6-6 6 6"/><path d="M5 4h14"/></svg></span>Front</button>' +
				'<button id="inspBack" title="Send to back — draw under overlapping elements (z-order)"><span class="tbtn-ic">' + IC + '<path d="M12 4v13"/><path d="M6 11l6 6 6-6"/><path d="M5 20h14"/></svg></span>Back</button>' +
				'<button id="inspDelete" title="Delete this element · Del"><span class="tbtn-ic">' + IC + '<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/></svg></span>Delete</button>' +
				'<button id="inspDuplicate" title="Duplicate this element · Ctrl+D"><span class="tbtn-ic">' + IC + '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg></span>Duplicate</button>' +
			'</div>';
		document.getElementById('inspSnippet').value = tikzGen.nodeSnippet(n);
		wireInspector(n);
	}

	// v0.8.4: Graphic Styles wiring for the selected link — every control writes
	// its model field through one undo step, then re-renders (the selects
	// re-mirror from the model on the next render).
	function wireEdgeInspector() {
		var e = selected && selected.kind === 'edge' ? model.edges[selected.index] : null;
		if (!e) return;
		function gsEdge(fn) { recordStep(); fn(); render(); }
		var st = document.getElementById('gsStyle');
		if (st) st.addEventListener('change', function () { applyEdgeLineStyle(st.value); });
		var col = document.getElementById('gsColor');
		if (col) col.addEventListener('change', function () { gsEdge(function () { e.color = col.value; }); });
		var th = document.getElementById('gsThick');
		if (th) th.addEventListener('change', function () {
			gsEdge(function () {
				var v = parseFloat(th.value);
				if (v > 0) e.width = Math.round(v * PT_PER_MM * 100) / 100; else delete e.width;
			});
		});
		var tr = document.getElementById('gsTransp');
		if (tr) tr.addEventListener('change', function () {
			var v = Math.max(0, Math.min(100, parseFloat(tr.value) || 0));
			tr.value = String(v);
			gsEdge(function () { if (v > 0) e.opacity = v; else delete e.opacity; });
		});
		var co = document.getElementById('gsCorner');
		if (co) co.addEventListener('change', function () { gsEdge(function () { if (co.value === 'round') e.lineJoin = 'round'; else delete e.lineJoin; }); });
		var cp = document.getElementById('gsCap');
		if (cp) cp.addEventListener('change', function () { gsEdge(function () { if (cp.value === 'round') e.lineCap = 'round'; else delete e.lineCap; }); });
		// Arrow styles: explicit tip fields supersede the legacy `arrow` mirror.
		var sync = document.getElementById('gsSync');
		function applyTip(changed) {
			var sEl = document.getElementById('gsStartStyle'), eEl = document.getElementById('gsEndStyle');
			var swEl = document.getElementById('gsStartW'), ewEl = document.getElementById('gsEndW');
			if (!sEl || !eEl) return;
			if (sync && sync.checked) {
				// Mirror the edited end onto the other BEFORE writing both.
				if (changed === 'start') { eEl.value = sEl.value; ewEl.value = swEl.value; }
				else { sEl.value = eEl.value; swEl.value = ewEl.value; }
			}
			gsEdge(function () {
				delete e.arrow; // the legacy mirror must not fight the explicit fields
				var sv = sEl.value, ev = eEl.value;
				if (sv === 'none' && ev === 'none') { delete e.startArrow; delete e.endArrow; }
				else { e.startArrow = sv; e.endArrow = ev; }
				var sw = parseFloat(swEl.value), ew = parseFloat(ewEl.value);
				if (sw > 0) e.startArrowW = sw; else delete e.startArrowW;
				if (ew > 0) e.endArrowW = ew; else delete e.endArrowW;
			});
		}
		var ss = document.getElementById('gsStartStyle');
		if (ss) ss.addEventListener('change', function () { applyTip('start'); });
		var es = document.getElementById('gsEndStyle');
		if (es) es.addEventListener('change', function () { applyTip('end'); });
		var swI = document.getElementById('gsStartW');
		if (swI) swI.addEventListener('change', function () { applyTip('start'); });
		var ewI = document.getElementById('gsEndW');
		if (ewI) ewI.addEventListener('change', function () { applyTip('end'); });
		var lb = document.getElementById('inspEdgeLabel');
		if (lb) lb.addEventListener('change', function () {
			if ((e.label || '') === lb.value) return;
			recordStep();
			e.label = lb.value;
			render();
		});
		var del = document.getElementById('inspEdgeDelete');
		if (del) del.addEventListener('click', function () {
			if (!selected || selected.kind !== 'edge') return;
			recordStep();
			model.edges.splice(selected.index, 1);
			selected = null;
			render();
		});
	}

	// Graphic Styles (v0.8.4) wiring for a selected ELEMENT — same shapes as the
	// link panel; every getElementById is null-guarded because icons/snippets
	// render no Graphic-Styles controls.
	function wireGraphicStylesNode(n) {
		function gsNode(fn) { recordStep(); fn(); render(); }
		var st = document.getElementById('gsStyle');
		if (st) st.addEventListener('change', function () { gsNode(function () { if (st.value === 'solid') delete n.lineStyle; else n.lineStyle = st.value; }); });
		var col = document.getElementById('gsColor');
		if (col) col.addEventListener('change', function () { gsNode(function () { n.strokeColor = col.value; }); });
		var th = document.getElementById('gsThick');
		if (th) th.addEventListener('change', function () {
			gsNode(function () {
				var v = parseFloat(th.value);
				if (v > 0) n.lineWidth = Math.round(v * PT_PER_MM * 100) / 100; else delete n.lineWidth;
			});
		});
		var tr = document.getElementById('gsTransp');
		if (tr) tr.addEventListener('change', function () {
			var v = Math.max(0, Math.min(100, parseFloat(tr.value) || 0));
			tr.value = String(v);
			gsNode(function () { if (v > 0) n.opacity = v; else delete n.opacity; });
		});
		var co = document.getElementById('gsCorner');
		if (co) co.addEventListener('change', function () { gsNode(function () { if (co.value === 'round') n.lineJoin = 'round'; else delete n.lineJoin; }); });
		var cp = document.getElementById('gsCap');
		if (cp) cp.addEventListener('change', function () { gsNode(function () { if (cp.value === 'round') n.lineCap = 'round'; else delete n.lineCap; }); });
		// v0.8.5: the Fill section — swatch writes fillColor, Default clears it.
		var fcol = document.getElementById('gsFillColor');
		if (fcol) fcol.addEventListener('change', function () { gsNode(function () { n.fillColor = fcol.value; }); });
		var fnone = document.getElementById('inspFillNone');
		if (fnone) fnone.addEventListener('click', function () { gsNode(function () { n.fillColor = 'none'; }); });
		var fdef = document.getElementById('inspFillDefault');
		if (fdef) fdef.addEventListener('click', function () { gsNode(function () { delete n.fillColor; }); });
		// v0.9.0: label placement select — 'auto' clears the field back to the
		// type default, the four directions pin it.
		var lpos = document.getElementById('gsLabelPos');
		if (lpos) lpos.addEventListener('change', function () {
			gsNode(function () { if (lpos.value === 'auto') delete n.labelPos; else n.labelPos = lpos.value; });
		});
		var sync = document.getElementById('gsSync');
		function applyTip(changed) {
			var sEl = document.getElementById('gsStartStyle'), eEl = document.getElementById('gsEndStyle');
			var swEl = document.getElementById('gsStartW'), ewEl = document.getElementById('gsEndW');
			if (!sEl || !eEl) return;
			if (sync && sync.checked) {
				if (changed === 'start') { eEl.value = sEl.value; ewEl.value = swEl.value; }
				else { sEl.value = eEl.value; swEl.value = ewEl.value; }
			}
			gsNode(function () {
				var sv = sEl.value, ev = eEl.value;
				if (sv === 'none' && ev === 'none') { delete n.startArrow; delete n.endArrow; }
				else { n.startArrow = sv; n.endArrow = ev; }
				var sw = parseFloat(swEl.value), ew = parseFloat(ewEl.value);
				if (sw > 0) n.startArrowW = sw; else delete n.startArrowW;
				if (ew > 0) n.endArrowW = ew; else delete n.endArrowW;
			});
		}
		var ss = document.getElementById('gsStartStyle');
		if (ss) ss.addEventListener('change', function () { applyTip('start'); });
		var es = document.getElementById('gsEndStyle');
		if (es) es.addEventListener('change', function () { applyTip('end'); });
		var swI = document.getElementById('gsStartW');
		if (swI) swI.addEventListener('change', function () { applyTip('start'); });
		var ewI = document.getElementById('gsEndW');
		if (ewI) ewI.addEventListener('change', function () { applyTip('end'); });
	}

	function wireInspector(n) {
		// One undo step per focus session: the pre-edit state is captured on
		// focus, live typing only patches the model, and the first real
		// change records that snapshot — so typing "3" into X is ONE undo
		// step, not one per keystroke.
		function applyNum(id, fn, min) {
			var input = document.getElementById(id);
			if (!input) return;
			var focusSnap = null, pushed = false;
			input.addEventListener('focus', function () { focusSnap = snapshot(); pushed = false; });
			input.addEventListener('input', function () {
				var v = parseFloat(input.value);
				if (isNaN(v)) return;
				if (min !== undefined && v < min) return;
				fn(v);
				if (!pushed) { recordStep(focusSnap); pushed = true; }
				lightRender(n);
			});
			input.addEventListener('change', function () { render(); });
		}
		applyNum('inspX', function (v) { n.x = v; });
		applyNum('inspY', function (v) { n.y = v; });
		// v0.9.6: shapes edit Width/Height (cm) instead of Scale X/Y.
		if (isShapeType(n.type)) {
			applyNum('inspWidth', function (v) { n.widthCm = v; if (n.type === 'circle') n.heightCm = v; }, 0.4);
			applyNum('inspHeight', function (v) { n.heightCm = v; if (n.type === 'circle') n.widthCm = v; }, 0.4);
		} else {
			applyNum('inspSX', function (v) { n.scaleX = v; }, SCALE_MIN);
			applyNum('inspSY', function (v) { n.scaleY = v; }, SCALE_MIN);
		}
		applyNum('inspRot', function (v) { n.rotation = ((v + 180) % 360 + 360) % 360 - 180; });
		// Graphic Styles (v0.8.4) — the same control set as the link panel, on
		// the element's own fields (null-guarded inside; icons render no controls).
		wireGraphicStylesNode(n);

		// v0.8.5: the Label field — commits on blur/Enter (one undo step), then
		// the whole inspector re-renders so the Snippet textarea shows the new
		// label inside the generated markup. Keydown stops propagating like the
		// snippet editor's, so canvas shortcuts can't fire mid-typing.
		var lblTa = document.getElementById('inspNodeLabel');
		if (lblTa) {
			lblTa.addEventListener('keydown', function (ev) { ev.stopPropagation(); });
			lblTa.addEventListener('change', function () {
				if ((n.label || '') === lblTa.value) return;
				recordStep();
				n.label = lblTa.value;
				render();
			});
		}

		// Raw snippet editing, debounced ~300ms. Recognized shapes map back to
		// type/label (canvas glyph swaps live); anything else is kept as a raw
		// override and exported verbatim.
		var ta = document.getElementById('inspSnippet');
		ta.addEventListener('input', function () {
			if (snippetTimer) clearTimeout(snippetTimer);
			snippetTimer = setTimeout(function () {
				snippetTimer = null;
				var preSnap = snapshot();
				var beforeType = n.type, beforeLabel = n.label, beforeSnip = n.snippet;
				var beforeStyle = JSON.stringify(styleFields(n));
				var beforePts = JSON.stringify(n.pts);
				var text = ta.value.trim();
				var parsed = tikzGen.parseElementSnippet(ta.value);
				if (parsed) {
					n.type = parsed.type;
					n.label = parsed.label;
					delete n.snippet;
					// The typed snippet is now the source of truth for style:
					// apply what it carries, drop what it does not.
					for (var i = 0; i < tikzGen.STYLE_KEYS.length; i++) {
						var sk = tikzGen.STYLE_KEYS[i];
						if (parsed.style && parsed.style[sk] !== undefined) n[sk] = parsed.style[sk];
						else delete n[sk];
					}
					if (parsed.pts) n.pts = parsed.pts; else delete n.pts; // stroke geometry (phase 8b)
					trace('snippet edit: parsed as ' + parsed.type);
				} else if (text) {
					n.snippet = text;
					trace('snippet edit: raw override (' + text.length + ' chars)');
				} else {
					delete n.snippet;
				}
				if (n.type !== beforeType || n.label !== beforeLabel || n.snippet !== beforeSnip ||
					beforeStyle !== JSON.stringify(styleFields(n)) || beforePts !== JSON.stringify(n.pts)) recordStep(preSnap);
				render();
			}, 300);
		});
		ta.addEventListener('keydown', function (ev) { ev.stopPropagation(); });

		// Style controls (phase 8a). Dropdowns commit one change at a time, so
		// each `change` is exactly one undo step; the size fields behave like
		// the transform inputs (one step per focus session), and an empty
		// value resets to the default.
		function applySelect(id, fn) {
			var sel = document.getElementById(id);
			if (!sel) return;
			sel.addEventListener('change', function () {
				recordStep(); // pre-change state — one undo step per selection
				fn(sel.value);
				render();
			});
		}
		applySelect('inspShape', function (v) { if (NODE_DEFS[v]) changeType(n, v); });
		applySelect('inspAlign', function (v) { if (v && v !== 'center') n.align = v; else delete n.align; });
		// v0.8.5: B and I are independent checkboxes — either one reads BOTH
		// states and rebuilds the single fontWeight field ('bolditalic' when both).
		var inspB = document.getElementById('inspBold');
		var inspI = document.getElementById('inspItalic');
		function applyWeightCbs() {
			recordStep();
			var w = weightFrom(inspB.checked, inspI.checked);
			if (w) n.fontWeight = w; else delete n.fontWeight;
			render();
		}
		if (inspB) inspB.addEventListener('change', applyWeightCbs);
		if (inspI) inspI.addEventListener('change', applyWeightCbs);
		var inspU = document.getElementById('inspUnderline');
		if (inspU) inspU.addEventListener('change', function () {
			recordStep();
			if (inspU.checked) n.underline = true; else delete n.underline;
			render();
		});
		applySelect('inspFamily', function (v) { if (v) n.fontFamily = v; else delete n.fontFamily; });
		applyNumOpt('inspSize', 'fontSize'); // v0.9.1: numeric pt, empty clears back to base
		// Custom colour dropdown (same component as the format row) — the popup is
		// cached by id, so re-rendering the inspector only rebinds the new toggle.
		// v0.8.5: allowCustom adds the native swatch row — any hex works for
		// labels now (the export \definecolors it).
		attachColorDropdown(document.getElementById('inspColorBtn'), 'inspColorPop', function () {
			var cur = selectedStyleNode();
			return (cur && cur.textColor) || '';
		}, function (v) {
			var target = selectedStyleNode();
			if (!target) return;
			recordStep();
			if (v) target.textColor = v; else delete target.textColor;
			render();
		}, true);

		function applyNumOpt(id, key) {
			var input = document.getElementById(id);
			if (!input) return;
			var focusSnap = null, pushed = false;
			input.addEventListener('focus', function () { focusSnap = snapshot(); pushed = false; });
			input.addEventListener('input', function () {
				var before = JSON.stringify(n);
				if (input.value === '') delete n[key];
				else { var v = parseFloat(input.value); if (!isNaN(v) && v >= 0) n[key] = v; }
				if (before === JSON.stringify(n)) return; // no real change yet
				if (!pushed) { recordStep(focusSnap); pushed = true; }
				lightRender(n);
			});
			// v0.9.1: a bare `change` (tests, programmatic value sets) must APPLY
			// the value too, not just repaint — the old select fired change with
			// the new tier attached.
			input.addEventListener('change', function () {
				var snap = snapshot();
				var before = JSON.stringify(n);
				if (input.value === '') delete n[key];
				else { var v = parseFloat(input.value); if (!isNaN(v) && v >= 0) n[key] = v; }
				if (before !== JSON.stringify(n)) recordStep(snap);
				render();
			});
		}
		applyNumOpt('inspSep', 'innerSep');
		applyNumOpt('inspMinW', 'minW');
		applyNumOpt('inspMinH', 'minH');
		applyNumOpt('inspCornerR', 'cornerRadius'); // v0.8.5: rounded rect/text bodies

		document.getElementById('inspDelete').addEventListener('click', deleteSelected);
		document.getElementById('inspDuplicate').addEventListener('click', duplicateSelected);
		var frontBtn = document.getElementById('inspFront');
		var backBtn = document.getElementById('inspBack');
		if (frontBtn) frontBtn.addEventListener('click', function () { reorderSelected(1); });
		if (backBtn) backBtn.addEventListener('click', function () { reorderSelected(-1); });
	}

	// Z-order (v0.4.0): draw order IS the model array order, so front/back move
	// the selected node to the end/start of the list — one undo step each.
	function reorderSelected(dir) {
		if (!selected || selected.kind !== 'node') return;
		var idx = -1;
		for (var i = 0; i < model.nodes.length; i++) if (model.nodes[i].id === selected.id) { idx = i; break; }
		if (idx < 0) return;
		var to = dir > 0 ? model.nodes.length - 1 : 0;
		if (idx === to) return;
		recordStep();
		var moved = model.nodes.splice(idx, 1)[0];
		model.nodes.splice(to, 0, moved);
		trace(dir > 0 ? 'brought ' + moved.id + ' to front' : 'sent ' + moved.id + ' to back');
		render();
	}

	// Inspector shape change. Stroke geometry migrates with the element:
	// 2-point types keep the chord (or get a default one), a curve is derived
	// from it when needed, non-stroke shapes drop it.
	function changeType(n, t) {
		var from = n.pts;
		function chord2(src) { return [[src[0][0], src[0][1]], [src[src.length - 1][0], src[src.length - 1][1]]]; }
		if (t === 'line' || t === 'arrow') {
			n.pts = from && from.length >= 2 ? chord2(from) : [[-0.75, 0], [0.75, 0]];
		} else if (t === 'curve') {
			var c4 = from && from.length === 4 ? from.map(function (p) { return [p[0], p[1]]; }) : null;
			if (!c4) {
				var ch = from && from.length >= 2 ? chord2(from) : [[-0.75, 0], [0.75, 0]];
				var cc = tikzGen.curveControls(ch[0], ch[1]);
				c4 = [ch[0], [r2(cc[0][0]), r2(cc[0][1])], [r2(cc[1][0]), r2(cc[1][1])], ch[1]];
			}
			n.pts = c4;
		} else if (t === 'ink') {
			// Freehand target: keep the chord as a 2-point starter stroke.
			n.pts = from && from.length >= 2 ? chord2(from) : [[-0.75, 0], [0.75, 0]];
		} else {
			delete n.pts;
		}
		n.type = t;
		// v0.9.11: pins are per-type — a link attached to a pin of the old symbol
		// falls back to the nearest pin of the new one.
		for (var ei = 0; ei < model.edges.length; ei++) {
			var ee = model.edges[ei];
			if (ee.from === n.id) delete ee.fromPort;
			if (ee.to === n.id) delete ee.toPort;
		}
	}

	function deleteSelected() {
		if (!selected) return;
		recordStep();
		if (selected.kind === 'node') {
			var ids = selectionIds();
			model.edges = model.edges.filter(function (e) {
				return ids.indexOf(e.from) === -1 && ids.indexOf(e.to) === -1;
			});
			model.nodes = model.nodes.filter(function (n) { return ids.indexOf(n.id) === -1; });
			trace('deleted ' + ids.length + ' element(s)');
		} else {
			model.edges.splice(selected.index, 1);
			trace('deleted edge #' + selected.index);
		}
		selected = null;
		selectedMulti = [];
		render();
	}

	function duplicateSelected() {
		if (!selected || selected.kind !== 'node') return;
		var src = nodeById(selected.id);
		if (!src) return;
		recordStep();
		var copy = {
			id: nextId(), type: src.type, label: nextAutoLabel(src.type),
			x: src.x + 0.5, y: src.y - 0.5,
			scaleX: src.scaleX || 1, scaleY: src.scaleY || 1, rotation: src.rotation || 0,
		};
		if (src.snippet) copy.snippet = src.snippet;
		passStyle(copy, src); // style fields travel with the element
		if (src.pts) copy.pts = src.pts.map(function (p) { return [p[0], p[1]]; }); // stroke geometry too
		model.nodes.push(copy);
		selected = { kind: 'node', id: copy.id };
		trace('duplicated ' + src.id + ' -> ' + copy.id);
		render();
	}

	// ---------- groups (v0.8.0) ----------
	// Right-click ▸ Group / Ungroup / Clone / Export. A click on any member of a
	// group selects the WHOLE group (plain left click), so move/delete/clone act
	// on it through the existing multi-selection machinery.
	function groupIdsOf(n) {
		if (!n || !n.group) return [];
		var out = [];
		for (var i = 0; i < model.nodes.length; i++) if (model.nodes[i].group === n.group) out.push(model.nodes[i].id);
		return out;
	}
	function selectionNodeIds() {
		var ids = selectedMulti.slice();
		if (selected && selected.kind === 'node' && ids.indexOf(selected.id) === -1) ids.push(selected.id);
		return ids;
	}
	function groupSelection() {
		var ids = selectionNodeIds();
		if (ids.length < 2) { stHint.textContent = 'Group needs at least two selected elements — Ctrl+click or marquee first.'; return; }
		recordStep();
		var gid = 'g' + Date.now().toString(36);
		for (var i = 0; i < ids.length; i++) { var n = nodeById(ids[i]); if (n) n.group = gid; }
		stHint.textContent = 'Grouped ' + ids.length + ' elements — click any member to select the whole group.';
		render();
	}
	function ungroupSelection() {
		var ids = selectionNodeIds();
		// Bug-hunt cycle 4 (B11): collect the targets BEFORE recording — a no-op
		// "ungroup" used to push an empty undo snapshot, so the next Ctrl+Z was
		// silently consumed and looked dead. (The menu only offers Ungroup when
		// something is grouped, so this is defensive hardening like B1.)
		var targets = [];
		for (var i = 0; i < ids.length; i++) { var n = nodeById(ids[i]); if (n && n.group) targets.push(n); }
		if (!targets.length) { stHint.textContent = 'Nothing in the selection is grouped.'; return; }
		recordStep();
		for (var t = 0; t < targets.length; t++) delete targets[t].group;
		stHint.textContent = 'Ungrouped ' + targets.length + ' element(s).';
		render();
	}
	// v0.8.10: z-order — bring/send the selection AND the links attached to it
	// forward/backward within their draw layer. TikZ paints in array order, so
	// reordering the model IS the z-order change: canvas and export agree.
	function zSetForSelection() {
		var ids = selectionNodeIds();
		if (!ids.length) return null;
		var set = {};
		for (var i = 0; i < ids.length; i++) set[ids[i]] = true;
		return { set: set };
	}
	// v0.9.1: ONE global paint order over nodes AND links (tikzGen.drawOrderTokens).
	// The old per-array moves could never put a shape behind its links, because
	// links lived in a layer below every node — exactly the user's "links not
	// visible when I sent the rectangle back" report. The move now reorders the
	// merged token list and writes dense `z` values back onto the items; the
	// canvas render and the TikZ export both read that order, so the two surfaces
	// can never disagree about what covers what.
	function zOrder(mode) {
		var z = zSetForSelection();
		if (!z) return;
		var toks = tikzGen.drawOrderTokens(model.nodes, model.edges);
		function itemOf(t) { return t.kind === 'edge' ? model.edges[t.index] : model.nodes[t.index]; }
		function inSet(t) {
			var it = itemOf(t);
			return t.kind === 'edge' ? (!!z.set[it.from] || !!z.set[it.to]) : !!z.set[it.id];
		}
		// front/back pin the block to an end; fwd/back1 swap it one slot with its
		// nearest neighbour on that side (insertion index derived in rest-space so
		// non-contiguous picks stay sane).
		var picked = [], rest = [], i;
		for (i = 0; i < toks.length; i++) (inSet(toks[i]) ? picked : rest).push(toks[i]);
		if (!picked.length) return;
		var a = -1, cnt = 0;
		for (i = 0; i < toks.length; i++) {
			if (!inSet(toks[i])) { cnt++; continue; }
			if (a < 0) a = cnt;
		}
		var idx;
		if (mode === 'front') idx = rest.length;
		else if (mode === 'back') idx = 0;
		else if (mode === 'fwd') { if (a + 1 > rest.length) return; idx = a + 1; }
		else { if (a <= 0) return; idx = a - 1; }
		var out = rest.slice(0, idx).concat(picked, rest.slice(idx));
		// Record only when something can actually move — a no-op at the edge must
		// not consume the next Ctrl+Z (B11 class, found in cycle-8 hunt).
		var noop = out.length === toks.length;
		for (i = 0; noop && i < out.length; i++) noop = out[i].kind === toks[i].kind && out[i].index === toks[i].index;
		if (noop) return;
		recordStep();
		for (i = 0; i < out.length; i++) itemOf(out[i]).z = i;
		setStatus(true, 'Z-order: ' + ({ front: 'front', back: 'back', fwd: 'forward', back1: 'backward' })[mode]);
		render();
	}

	function cloneSelectionAsGroup() {
		var ids = selectionNodeIds();
		if (!ids.length) return;
		recordStep();
		var gid = 'g' + Date.now().toString(36);
		var idMap = {};
		var copies = [];
		for (var i = 0; i < ids.length; i++) {
			var src = nodeById(ids[i]);
			if (!src) continue;
			var copy = JSON.parse(JSON.stringify(src));
			copy.id = gid + '-' + i;
			copy.group = gid;
			idMap[src.id] = copy.id;
			model.nodes.push(copy);
			copies.push(copy);
		}
		// Edges between cloned members come along, remapped to the copies.
		// Bug-hunt cycle 3 (B7): copy EVERY field — this used to rebuild the edge
		// from label+dashed only, so clones silently lost dash pattern, arrowheads,
		// colour and width (same stripping family as the old makeFigure bug).
		for (var e = 0; e < model.edges.length; e++) {
			var ed = model.edges[e];
			if (idMap[ed.from] && idMap[ed.to]) {
				var ne = JSON.parse(JSON.stringify(ed));
				ne.from = idMap[ed.from];
				ne.to = idMap[ed.to];
				model.edges.push(ne);
			}
		}
		selectedMulti = copies.map(function (c) { return c.id; });
		selected = selectedMulti.length ? { kind: 'node', id: selectedMulti[0] } : null;
		stHint.textContent = 'Cloned group (' + copies.length + ' elements).';
		render();
	}
	function exportSelectionGroup() {
		var ids = selectionNodeIds();
		if (!ids.length || !window.webviewApi || typeof window.webviewApi.postMessage !== 'function') return;
		var set = {};
		for (var i = 0; i < ids.length; i++) set[ids[i]] = true;
		var sub = {
			nodes: model.nodes.filter(function (n) { return !!set[n.id]; }),
			edges: model.edges.filter(function (e) { return !!set[e.from] && !!set[e.to]; }),
			// Bug-hunt cycle 4 (B12): model-level fields — without the figure's
			// custom background a group export always rendered on white even when
			// the canvas itself was tinted.
			background: model.background,
		};
		var f = figures[activeFig];
		stHint.textContent = 'Exporting group…';
		window.webviewApi.postMessage({ type: 'tikzCanvas:exportImage', format: 'svg', label: (f.label || 'figure') + '-group', model: sub }).then(function (r) {
			if (r && r.ok) stHint.textContent = 'Exported  “' + r.filePath + '”';
			else if (r && r.cancelled) stHint.textContent = 'Export cancelled — no file written.';
			else stHint.textContent = 'Export failed: ' + ((r && r.error) || 'unknown error');
		});
	}

	// ---------- status bar ----------
	function renderStatus(ms) {
		var modeLabel = tool === 'select' ? 'select' :
			tool === 'edge' ? 'link' :
			isDrawTool(tool) ? 'draw:' + tool : tool;
		stMode.textContent = 'Mode: ' + modeLabel;
		stSel.textContent = 'Sel: ' + (selected ? (selectedMulti.length + (selected.kind === 'node' ? 1 : 0)) : 0);
		stEl.textContent = 'Elements: ' + (model.nodes.length + model.edges.length);
		stPerf.textContent = 'Render: ' + ms.toFixed(1) + ' ms';
	}

	// ---------- tools & interaction ----------
	// ---------- tool registry: the single place toolbar tools are defined ----------
	// Adding/removing a tool = editing this table (and its behavior branch in
	// the pointer handlers below). Buttons are built from it at boot into the
	// #toolButtons span of the dialog HTML; `section` controls the separators.
	// Tool icons are inline SVGs (24×24 viewBox, stroke=currentColor) instead of
	// emoji: emoji render with different glyphs/metrics/colours per OS font stack
	// (Segoe UI Emoji on Windows, Noto on Linux, Apple Color on macOS), which is
	// what made the tool row look uneven. SVGs are identical everywhere and pick
	// up the button's text colour for free.
	var IC = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">';
	var TOOLS = [
		{ id: 'select', key: 'v', icon: IC + '<path d="M3 3l7.07 16.97 2.51-7.39 7.39-2.51L3 3z"/></svg>', label: 'Select', section: 'select', title: 'Select / move — drag empty canvas to marquee-select · Esc deselects' },
		{ id: 'equation', key: 'm', icon: IC + '<path d="M18 4H6l7 8-7 8h12"/></svg>', label: 'Equation', section: 'select', title: 'Place a LaTeX math equation — click the canvas, then type TeX between the $$ markers · the note render shows the real math' },
		{ id: 'edge', key: 'n', icon: IC + '<path d="M10 13a5 5 0 0 0 7.54-.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>', label: 'Link', section: 'link', title: 'Connect two nodes — drag from a source to a target (or click both) · the ▾ beside this button picks the stroke pattern for new links' },
		{ id: 'line', key: 'l', icon: IC + '<path d="M5 19L19 5"/></svg>', label: 'Line', section: 'draw', title: 'Draw a straight line — drag on the canvas, release commits · endpoints snap to nodes' },
		{ id: 'arrow', key: 'a', icon: IC + '<path d="M5 12h14"/><path d="M13 6l6 6-6 6"/></svg>', label: 'Arrow', section: 'draw', title: 'Draw an arrow — drag from tail to head · endpoints snap to nodes' },
		{ id: 'curve', key: 'c', icon: IC + '<path d="M4 18Q12 4 20 18"/></svg>', label: 'Curve', section: 'draw', title: 'Draw a Bézier curve — drag from start to end · Shift flips the bend · after drawing, drag its handles to shape it freely' },
		{ id: 'pen', key: 'p', icon: IC + '<path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/><path d="m15 5 4 4"/></svg>', label: 'Pen', section: 'draw', title: 'Freehand pen — draw a smooth stroke by hand · it exports as a TikZ plot · the box handles scale it' },
		{ id: 'text', key: 't', icon: IC + '<path d="M4 7V5h16v2"/><path d="M12 5v14"/><path d="M9 19h6"/></svg>', label: 'Text', section: 'draw', title: 'Place free text — click on the canvas, then type' },
		{ id: 'delete', key: 'x', icon: IC + '<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>', label: 'Delete', section: 'edit', title: 'Delete a node or edge — Del/Backspace deletes the selection' },
	];
	// Single-key tool activation (v0.3.10): lowercase key → tool id. Only plain
	// keys qualify — Ctrl/Cmd/Alt combos keep their existing meanings.
	var TOOL_KEYS = { v: 'select', m: 'equation', n: 'edge', l: 'line', a: 'arrow', c: 'curve', p: 'pen', t: 'text', x: 'delete' };

	function buildToolbar() {
		var tb = document.getElementById('toolButtons');
		if (!tb) return;
		var lastSection = null;
		TOOLS.forEach(function (t) {
			if (lastSection && t.section !== lastSection) {
				var s = document.createElement('span');
				s.className = 'sep';
				tb.appendChild(s);
			}
			lastSection = t.section;
			var host = tb;
			if (t.id === 'edge') {
				// v0.8.2: main face + caret share ONE stretching flex box
				// (align-items:stretch) so the caret is exactly as tall as the
				// Link button; as free siblings in the toolbar row the caret
				// came out visibly shorter (user screenshot 2026-12-14).
				var split = document.createElement('span');
				split.className = 'split-btn';
				tb.appendChild(split);
				host = split;
			}
			var b = document.createElement('button');
			b.className = 'tbtn';
			b.id = 'tool-' + t.id; // menus/tests drive tools by id
			b.dataset.tool = t.id;
			// Shortcut hint in the tooltip (v0.3.10) — same keys as TOOL_KEYS below.
			b.title = t.title + (t.key ? ' · ' + t.key.toUpperCase() : '');
			var icWrap = document.createElement('span');
			icWrap.className = 'tbtn-ic';
			icWrap.innerHTML = t.icon; // real DOM parses the SVG; harness stores it
			var lbSpan = document.createElement('span');
			lbSpan.className = 'tbtn-lb'; // icon-only mode (v0.3.14 fix: the class was missing, so the CSS selector matched nothing)
			lbSpan.textContent = t.label;
			b.appendChild(icWrap);
			b.appendChild(lbSpan);
			host.appendChild(b);
			// v0.8.1: the stroke-pattern picker is a split-caret ATTACHED to the
			// Link button (one control, like every other editor's split buttons) —
			// the old separate <select> next to the tool read as a stray widget.
			if (t.id === 'edge' && !document.getElementById('linkStyleBtn')) {
				var caret = document.createElement('button');
				caret.type = 'button';
				caret.className = 'tbtn tbtn-caret';
				caret.id = 'linkStyleBtn';
				caret.title = 'Link styles — routing (straight / elbow / zigzag / curve) and arrowheads. With a link selected these edit it; otherwise they set the defaults for new links.';
				var cvIc = document.createElement('span');
				cvIc.className = 'tbtn-ic';
				cvIc.innerHTML = IC + '<path d="m6 9 6 6 6-6"/></svg>';
				caret.appendChild(cvIc);
				caret.addEventListener('click', function (ev) {
					if (ev && ev.stopPropagation) ev.stopPropagation();
					toggleLinkStylePop(caret);
				});
				host.appendChild(caret);
			}
		});
	}

	// ---------- Link-tool pattern popup (v0.8.1 split caret) ----------
	var linkStylePop = null;
	function closeLinkStylePop() {
		if (linkStylePop && !linkStylePop.hidden) linkStylePop.hidden = true;
		var cb = document.getElementById('linkStyleBtn');
		if (cb) cb.classList.remove('open');
	}
	// One icon per routing × arrowhead preset: 4 routes × 3 tip states = the
	// twelve connector options on the Link button's caret (v0.8.6 user request).
	var LINK_ROUTES = ['straight', 'elbow', 'zigzag', 'curve'];
	var LINK_TIPS = ['none', 'end', 'both'];
	function routeIconSvg(route, tips) {
		// Icon space is y-down; edgeScreenGeom's axis rules are sign-symmetric so
		// the same helper draws the preview icon and the canvas path.
		var eg = edgeScreenGeom(route, [4, 6], [28, 16]);
		function head(p, prev) {
			var dx = p[0] - prev[0], dy = p[1] - prev[1];
			var L = Math.sqrt(dx * dx + dy * dy) || 1; dx /= L; dy /= L;
			var px = -dy, py = dx;
			var bx = p[0] - dx * 4.5, by = p[1] - dy * 4.5;
			return 'M' + p[0] + ',' + p[1] + ' L' + (bx + px * 2.4) + ',' + (by + py * 2.4) + ' L' + (bx - px * 2.4) + ',' + (by - py * 2.4) + ' Z';
		}
		var heads = '';
		var n = eg.pts.length;
		if (tips !== 'none') heads += '<path d="' + head(eg.pts[n - 1], eg.pts[n - 2]) + '" fill="currentColor" stroke="none"/>';
		if (tips === 'both') heads += '<path d="' + head(eg.pts[0], eg.pts[1]) + '" fill="currentColor" stroke="none"/>';
		return '<svg viewBox="0 0 32 22" width="30" height="21" aria-hidden="true"><path d="' + eg.d + '" fill="none" stroke="currentColor" stroke-width="1.7"/>' + heads + '</svg>';
	}
	// What the gallery should show as active: the selected link's effective state,
	// or the new-link defaults when nothing is selected.
	function currentLinkPreset() {
		var e = selectedEdge();
		if (e) {
			var t = tikzGen.effEdgeTips(e);
			return {
				route: e.route || 'straight',
				tips: (t.start !== 'none' && t.end !== 'none') ? 'both' : (t.end !== 'none' ? 'end' : 'none'),
				ls: tikzGen.edgeLineStyle(e),
			};
		}
		return { route: newEdgeRoute, tips: newEdgeTips, ls: newEdgeStyle };
	}
	function toggleLinkStylePop(caret) {
		if (linkStylePop && !linkStylePop.hidden) { closeLinkStylePop(); return; }
		if (!linkStylePop) {
			linkStylePop = document.createElement('div');
			linkStylePop.id = 'linkStylePop';
			linkStylePop.hidden = true;
			document.body.appendChild(linkStylePop);
			// Pattern row first — stroke pattern is not visible in the icons.
			var patRow = document.createElement('div');
			patRow.className = 'ls-pat-row';
			[['solid', 'Solid'], ['dashed', 'Dashed'], ['dotted', 'Dotted'], ['dashdot', 'Dash-dot']].forEach(function (o) {
				var b = document.createElement('button');
				b.type = 'button';
				b.className = 'ctx-item ls-chip';
				b.dataset.ls = o[0];
				b.textContent = o[1];
				b.addEventListener('click', function (ev) {
					if (ev && ev.stopPropagation) ev.stopPropagation();
					applyLinkPattern(o[0]);
				});
				patRow.appendChild(b);
			});
			linkStylePop.appendChild(patRow);
			var grid = document.createElement('div');
			grid.className = 'ls-grid';
			LINK_ROUTES.forEach(function (rt) {
				LINK_TIPS.forEach(function (tp) {
					var b = document.createElement('button');
					b.type = 'button';
					b.className = 'ctx-item ls-preset';
					b.dataset.route = rt;
					b.dataset.tips = tp;
					b.title = rt + ' routing · arrows: ' + tp;
					b.innerHTML = routeIconSvg(rt, tp);
					b.addEventListener('click', function (ev) {
						if (ev && ev.stopPropagation) ev.stopPropagation();
						setLinkPreset(rt, tp);
					});
					grid.appendChild(b);
				});
			});
			linkStylePop.appendChild(grid);
		}
		// Mark the active pattern + preset, then position under the caret.
		var cur = currentLinkPreset();
		for (var li = 0; li < linkStylePop.children.length; li++) {
			var it = linkStylePop.children[li];
			if (it.className === 'ls-pat-row') {
				for (var ci = 0; ci < it.children.length; ci++) {
					it.children[ci].classList.toggle('on', it.children[ci].dataset.ls === cur.ls);
				}
			} else if (it.className === 'ls-grid') {
				for (var gi = 0; gi < it.children.length; gi++) {
					var gc = it.children[gi];
					gc.classList.toggle('on', gc.dataset.route === cur.route && gc.dataset.tips === cur.tips);
				}
			}
		}
		var r = caret.getBoundingClientRect ? caret.getBoundingClientRect() : { left: 0, bottom: 0 };
		linkStylePop.style.left = Math.max(4, (r && r.left) || 0) + 'px';
		linkStylePop.style.top = (((r && r.bottom) || 0) + 4) + 'px';
		linkStylePop.hidden = false;
		caret.classList.add('open');
	}
	// Gallery click: edits the selected link when there is one, otherwise stores
	// the defaults every new link inherits.
	function setLinkPreset(route, tips) {
		var e = selectedEdge();
		if (e) {
			recordStep();
			if (route === 'straight') delete e.route; else e.route = route;
			if (tips === 'none') { delete e.arrow; delete e.startArrow; delete e.endArrow; }
			else if (tips === 'end') { delete e.startArrow; delete e.endArrow; e.arrow = 'end'; }
			else { delete e.startArrow; delete e.endArrow; e.arrow = 'both'; }
			stHint.textContent = 'Link updated — ' + route + ' routing, arrows: ' + tips + '.';
			render();
		} else {
			newEdgeRoute = route;
			newEdgeTips = tips;
			stHint.textContent = 'New links will be ' + route + ' with ' + (tips === 'none' ? 'no arrowheads' : tips === 'end' ? 'an arrow at the target' : 'arrowheads on both ends') + '.';
		}
		closeLinkStylePop();
	}
	function applyLinkPattern(v) {
		var e = selectedEdge();
		if (e) {
			recordStep();
			if (v === 'dashed') { e.dashed = true; delete e.lineStyle; }
			else if (v === 'solid') { e.dashed = false; delete e.lineStyle; }
			else { e.dashed = v === 'dashdot'; e.lineStyle = v; }
			stHint.textContent = 'Link pattern set to ' + v + '.';
			render();
		} else {
			setNewEdgeStyle(v);
		}
		closeLinkStylePop();
	}
	function setNewEdgeStyle(v) {
		newEdgeStyle = v === 'dashed' || v === 'dashdot' ? v : 'solid';
		stHint.textContent = 'New links will be ' + (newEdgeStyle === 'dashdot' ? 'dash-dot' : newEdgeStyle) + '.';
	}

	// ---------- figure tabs (phase 8c) ----------
	var figBar = null, figPlusBtn = null;

	function makeTabButton(f, i) {
		var b = document.createElement('button');
		b.className = 'fig-tab';
		b.dataset.fig = String(i);
		b.title = (f.hadModel
			? 'Existing figure in the note — Apply replaces its TikZ if changed'
			: 'New figure — inserted as a new ```tikz block on Apply') + ' · double-click to rename';
		b.textContent = f.label;
		b.addEventListener('click', function () { setFigure(i); });
		b.addEventListener('dblclick', function (ev) {
			if (ev && ev.stopPropagation) ev.stopPropagation();
			startRename(f, b);
		});
		// Close button — only when more than one tab exists (a canvas always keeps
		// at least one figure). stopPropagation so the tab click doesn't fire too.
		if (figures.length > 1) {
			var x = document.createElement('span');
			x.className = 'fig-close';
			x.textContent = '\u00d7';
			x.title = 'Close this tab';
			x.addEventListener('click', function (ev) {
				if (ev && ev.stopPropagation) ev.stopPropagation();
				askCloseFigure(i);
			});
			b.appendChild(x);
		}
		return b;
	}

	function markActiveTab() {
		if (!figBar) return;
		for (var i = 0; i < figBar.children.length; i++) {
			var b = figBar.children[i];
			if (b.dataset && b.dataset.fig !== undefined) b.classList.toggle('active', Number(b.dataset.fig) === activeFig);
		}
	}

	function buildFigureTabs() {
		var bar = document.getElementById('figureTabs');
		if (!bar) return;
		figBar = bar;
		while (bar.children.length) bar.removeChild(bar.children[0]);
		figures.forEach(function (f, i) { bar.appendChild(makeTabButton(f, i)); });
		figPlusBtn = document.createElement('button');
		figPlusBtn.className = 'fig-add';
		figPlusBtn.id = 'figAddBtn'; // id so menus/tests can drive it (and the harness registry picks it up)
		figPlusBtn.title = 'Add a new figure — inserted as a new ```tikz block on Apply';
		figPlusBtn.textContent = '+';
		figPlusBtn.addEventListener('click', function () { addFigure(); });
		bar.appendChild(figPlusBtn);
		markActiveTab();
	}

	function setFigure(idx) {
		if (idx < 0 || idx >= figures.length || idx === activeFig) return;
		// Commit any pending label text into the CURRENT figure before leaving.
		closeLabelEdit(true);
		endSourceEdit();
		var cur = figures[activeFig];
		cur.panX = panX; cur.panY = panY; cur.zoom = zoom; cur.selected = selected;
		loadFigure(idx);
	}

	// Switches the canvas to figure idx WITHOUT the same-index guard — used by
	// setFigure and by tab close (the active tab disappears under us).
	function loadFigure(idx) {
		if (idx < 0 || idx >= figures.length) return;
		activeFig = idx;
		var f = figures[idx];
		model = f.model;
		history = f.history;
		panX = f.panX; panY = f.panY; zoom = f.zoom || 1;
		selected = f.selected || null;
		if (!f.fitted && model.nodes.length) fitToContent(); // first visit: center the content
		f.fitted = true;
		edgeSource = null; edgeSourcePort = null; connectDrag = null; drawDrag = null; dragOp = null;
		removeDrawPreview();
		markActiveTab();
		updateHistoryButtons();
		trace('figure ' + idx + ' (' + f.label + ') active');
		render();
	}

	function addFigure() {
		var extra = figures.length - initialFigCount; // count of "+" figures so far
		var f = makeFigure(extra > 0 ? 'New ' + (extra + 1) : 'New', false, null);
		figures.push(f);
		buildFigureTabs();
		loadFigure(figures.length - 1);
	}

	// ---------- tab close (confirmation modal) + rename (v0.3.9) ----------
	var pendingCloseFig = -1;

	function closeTabConfirm() {
		var el = document.getElementById('tabConfirm');
		if (!el || el.hidden) return false;
		el.hidden = true;
		pendingCloseFig = -1;
		return true;
	}

	function askCloseFigure(i) {
		if (figures.length <= 1) {
			stHint.textContent = 'A canvas needs at least one tab — clear the figure instead of closing it.';
			return;
		}
		var el = document.getElementById('tabConfirm');
		if (!el) return;
		pendingCloseFig = i;
		var f = figures[i];
		var sub = document.getElementById('tabConfirmSub');
		if (sub) {
			sub.textContent = f.dirty
				? '\u201c' + f.label + '\u201d has unapplied changes — closing the tab discards them. Diagrams already applied to the note are not touched.'
				: '\u201c' + f.label + '\u201d will be removed from the tab bar. Diagrams already applied to the note are not touched.';
		}
		el.hidden = false;
	}

	function removeFigure(i) {
		closeTabConfirm();
		if (i < 0 || i >= figures.length || figures.length <= 1) return;
		closeLabelEdit(true);
		endSourceEdit();
		var wasActive = i === activeFig;
		figures.splice(i, 1);
		buildFigureTabs();
		if (wasActive) loadFigure(Math.min(i, figures.length - 1));
		else { if (i < activeFig) activeFig--; markActiveTab(); }
		syncState(); // Apply must see the new tab list / active index
		trace('closed figure tab ' + i + ' — ' + figures.length + ' left');
	}

	(function wireTabConfirm() {
		var el = document.getElementById('tabConfirm');
		if (!el) return;
		var ok = document.getElementById('tabConfirmOk');
		var cancel = document.getElementById('tabConfirmCancel');
		if (ok) ok.addEventListener('click', function () { removeFigure(pendingCloseFig); });
		if (cancel) cancel.addEventListener('click', closeTabConfirm);
		el.addEventListener('click', function (ev) { if (ev && ev.target === el) closeTabConfirm(); });
	})();

	// Double-click a tab → inline rename. Enter/blur commits, Esc cancels; the
	// name is stored on the figure AND inside its model comment so it survives
	// Apply → note → reopen.
	function startRename(f, btn) {
		if (btn._renaming) return;
		btn._renaming = true;
		var inp = document.createElement('input');
		inp.className = 'fig-rename';
		inp.value = f.label;
		inp.spellcheck = false;
		btn.textContent = '';
		btn.appendChild(inp);
		var done = false;
		function commit(ok) {
			if (done) return;
			done = true;
			var v = String(inp.value || '').trim().slice(0, 40);
			if (ok && v && v !== f.label) {
				f.label = v;
				if (f.model && typeof f.model === 'object') f.model.label = v;
			}
			buildFigureTabs(); // restores label + close button on every tab
			syncState(); // the hidden form field must carry the new label for Apply
		}
		inp.addEventListener('keydown', function (ev) {
			if (ev && ev.stopPropagation) ev.stopPropagation();
			if (!ev) return;
			if (ev.key === 'Enter') commit(true);
			else if (ev.key === 'Escape') commit(false);
		});
		inp.addEventListener('blur', function () { commit(true); });
		if (inp.focus) { try { inp.focus(); } catch (e) { /* harness */ } }
	}

	function setTool(t) {
		tool = t;
		trace('setTool ' + t);
		edgeSource = null;
		edgeSourcePort = null;
		selected = null;
		dragOp = null;
		connectDrag = null;
		drawDrag = null;
		penDrag = null;
		snapGuides = [];
		removeDrawPreview();
		document.querySelectorAll('[data-tool]').forEach(function (b) {
			b.classList.toggle('active', b.dataset.tool === t);
		});
		svg.classList.toggle('crosshair', t !== 'select');
		stHint.textContent =
			t === 'select' ? 'Drag to move · handles resize/rotate · arrows nudge (Shift=10px) · Ctrl+D duplicates · Del deletes · Ctrl+Z undo / Ctrl+Shift+Z redo · space/middle-drag pans · wheel zooms' :
			isDrawTool(t) ? 'Drag on the canvas to draw a ' + NODE_DEFS[t].label.toLowerCase() + ' — endpoints snap to nodes · release commits, Esc cancels' :
			t === 'curve' ? 'Drag to draw a curve (Shift flips the bend) — then drag its ○ handles to shape it freely · endpoints snap to nodes' :
			t === 'pen' ? 'Draw freehand by dragging — the stroke is smoothed and exported as a TikZ plot · release commits, Esc cancels' :
			t === 'equation' ? 'Click the canvas to place a math equation — type LaTeX between the $$ markers · the note render shows the real math' :
			t === 'text' ? 'Click on the canvas to place text, then type it · Esc exits' :
			t === 'delete' ? 'Click a node or edge to delete it' :
			'Drag from a source node onto a target node — or click source, then target';
		render();
	}

	// ---------- SVG library import (phase 9) ----------
	// Imported libraries are persisted plugin-side (dataDir) and arrive as
	// plain data in the init payload. Cards are rendered dynamically, so a
	// freshly imported library appears without re-opening the dialog.
	var importedSectionEls = [];
	// Per-library collapsed state (session-only, keyed by library id) — the
	// section titles act as collapse toggles.
	var collapsedLibs = {};
	var importBarEl = document.getElementById('libImportBar');
	var importHint = document.getElementById('importHint');
	var importNameInput = document.getElementById('importNameInput');
	var importFolderBtn = document.getElementById('importFolderBtn');
	var importFilesBtn = document.getElementById('importFilesBtn');
	var importCancelBtn = document.getElementById('importCancelBtn');
	var libImportBtn = document.getElementById('libImportBtn');

	function importBarShow(show) { if (importBarEl) importBarEl.hidden = !show; }
	function importBarHint(msg, isError) {
		if (!importHint) return;
		importHint.textContent = msg || '';
		importHint.classList.toggle('err', !!isError);
	}
	function closeImportBar() { importBarShow(false); }
	function openImportBar() {
		// Import lives inside the Library panel, but the Tools menu can be opened
		// while that panel is collapsed — expand it first so the import bar (and
		// the library list) is actually visible when the request arrives.
		var rp = document.getElementById('rightPanel');
		if (rp && rp.classList.contains('collapsed')) {
			rp.classList.remove('collapsed');
			updatePanelToggles();
		}
		// Preserve the Library panel's scroll position across the reflow —
		// toggling the bar must not yank the panel to the top.
		var wrap = document.getElementById('libraryWrap');
		var st = wrap ? wrap.scrollTop : 0;
		importBarShow(true);
		importBarHint('');
		if (wrap) wrap.scrollTop = st;
		if (importNameInput) {
			importNameInput.value = '';
			setTimeout(function () { importNameInput.focus(); }, 0);
		}
	}
	function currentImportName() {
		if (!importNameInput) return null;
		var v = String(importNameInput.value || '').trim();
		return v ? v : null;
	}

	// ---------- library removal (v0.8.6) ----------
	var libConfirmEl = null;
	function closeLibConfirm() {
		if (libConfirmEl && libConfirmEl.parentNode) libConfirmEl.parentNode.removeChild(libConfirmEl);
		libConfirmEl = null;
	}
	function confirmLibraryRemove(lib) {
		closeLibConfirm();
		// How many placed nodes reference this library? They get an inline copy of
		// the src on confirm, so removal never blanks a diagram.
		var itemIds = {};
		for (var ii = 0; ii < lib.items.length; ii++) itemIds[lib.items[ii].id] = true;
		var placed = 0;
		for (var fi = 0; fi < figures.length; fi++) {
			var fn = (figures[fi].model && figures[fi].model.nodes) || [];
			for (var ni = 0; ni < fn.length; ni++) if (fn[ni].imageId && itemIds[fn[ni].imageId]) placed++;
		}
		libConfirmEl = document.createElement('div');
		libConfirmEl.id = 'libConfirm';
		var card = document.createElement('div');
		card.className = 'tkz-confirm-card';
		var h = document.createElement('div');
		h.className = 'tkz-confirm-title';
		h.textContent = 'Remove library?';
		var body = document.createElement('div');
		body.className = 'tkz-confirm-body';
		body.textContent = '"' + lib.name + '" (' + lib.items.length + ' icon' + (lib.items.length === 1 ? '' : 's') + ') will be removed from the plugin.' + (placed ? ' ' + placed + ' placed node(s) keep their artwork as an inline copy — re-exporting still works.' : '');
		var row = document.createElement('div');
		row.className = 'tkz-confirm-row';
		var cancelBtn = document.createElement('button');
		cancelBtn.type = 'button';
		cancelBtn.className = 'mini-btn';
		cancelBtn.textContent = 'Cancel';
		cancelBtn.addEventListener('click', closeLibConfirm);
		var okBtn = document.createElement('button');
		okBtn.type = 'button';
		okBtn.className = 'mini-btn danger';
		okBtn.textContent = 'Remove library';
		okBtn.addEventListener('click', function () {
			if (!window.webviewApi || typeof window.webviewApi.postMessage !== 'function') { closeLibConfirm(); return; }
			window.webviewApi.postMessage({ type: 'tikzCanvas:removeLibrary', id: lib.id }).then(function (r) {
				closeLibConfirm();
				if (!r || !r.ok) { stHint.textContent = 'Could not remove the library: ' + ((r && r.error) || 'unknown error'); return; }
				// Inline-copy the artwork of still-placed nodes BEFORE the list drops.
				for (var fi2 = 0; fi2 < figures.length; fi2++) {
					var fn2 = (figures[fi2].model && figures[fi2].model.nodes) || [];
					for (var ni2 = 0; ni2 < fn2.length; ni2++) {
						if (!fn2[ni2].imageId || !itemIds[fn2[ni2].imageId] || fn2[ni2].imgSrc) continue;
						var itm = null;
						for (var i2 = 0; i2 < lib.items.length; i2++) if (lib.items[i2].id === fn2[ni2].imageId) itm = lib.items[i2];
						if (itm && itm.src) fn2[ni2].imgSrc = itm.src;
					}
				}
				applyImportedLibraries(r.libraries);
				render();
				stHint.textContent = 'Removed library "' + ((r.removed && r.removed.name) || lib.name) + '".';
			}, function (err) { closeLibConfirm(); stHint.textContent = 'Could not remove the library: ' + err; });
		});
		row.appendChild(cancelBtn);
		row.appendChild(okBtn);
		card.appendChild(h); card.appendChild(body); card.appendChild(row);
		libConfirmEl.appendChild(card);
		libConfirmEl.addEventListener('click', function (ev) { if (ev.target === libConfirmEl) closeLibConfirm(); });
		document.body.appendChild(libConfirmEl);
	}

	function applyImportedLibraries(libs) {
		importedLibraries = normalizeLibraries(Array.isArray(libs) ? libs : []);
		renderImportedLibraries();
	}

	function renderImportedLibraries() {
		var wrap = document.getElementById('libraryWrap');
		if (!wrap) return;
		// Rebuild in place: preserve the scroll position so importing or renaming
		// doesn't yank the panel to the top or bottom.
		var savedScrollTop = wrap.scrollTop;
		for (var i = 0; i < importedSectionEls.length; i++) {
			var oldSec = importedSectionEls[i];
			if (oldSec && oldSec.parentNode) oldSec.parentNode.removeChild(oldSec);
		}
		importedSectionEls = [];
		for (var li = 0; li < importedLibraries.length; li++) {
			(function (lib) {
			if (!lib || !lib.items || !lib.items.length) return;
			var sec = document.createElement('div');
			sec.className = 'lib-imported-section';
			sec.setAttribute('data-lib-id', lib.id);
			// Section title: click anywhere on it to collapse/expand this
			// library; the ✎ on the right renames it (persisted plugin-side).
			var collapsed = !!collapsedLibs[lib.id];
			var title = document.createElement('div');
			title.className = 'section-title lib-section-title';
			title.title = collapsed ? 'Expand this library' : 'Collapse this library';
			var titleLeft = document.createElement('span');
			titleLeft.className = 'lib-section-title-left';
			var caret = document.createElement('span');
			caret.className = 'lib-caret';
			caret.textContent = collapsed ? '▶' : '▼';
			var nameSpan = document.createElement('span');
			nameSpan.className = 'lib-section-name';
			nameSpan.textContent = lib.name + ' (' + lib.items.length + ')';
			titleLeft.appendChild(caret);
			titleLeft.appendChild(nameSpan);
			var renameBtn = document.createElement('button');
			renameBtn.className = 'lib-rename';
			renameBtn.title = 'Rename this library';
			renameBtn.textContent = '✎';
			renameBtn.setAttribute('data-lib-id', lib.id);
			// The Ungrouped bucket is reserved — renaming it would rename the umbrella.
			if (lib.name === 'Ungrouped') renameBtn.hidden = true;
			renameBtn.addEventListener('click', function (ev) {
				if (ev && ev.stopPropagation) ev.stopPropagation();
				startLibraryRename(lib, titleLeft, renameBtn);
			});
			// v0.8.6: removal — every imported library gets an ✕ next to the .
			var removeBtn = document.createElement('button');
			removeBtn.className = 'lib-rename lib-remove';
			removeBtn.title = 'Remove this library from the plugin (placed nodes keep their artwork)';
			removeBtn.textContent = '\u2715';
			removeBtn.setAttribute('data-lib-id', lib.id);
			removeBtn.addEventListener('click', function (ev) {
				if (ev && ev.stopPropagation) ev.stopPropagation();
				confirmLibraryRemove(lib);
			});
			title.appendChild(titleLeft);
			title.appendChild(renameBtn);
			title.appendChild(removeBtn);
			title.addEventListener('click', function (ev) {
				if (ev && ev.stopPropagation) ev.stopPropagation();
				if (collapsedLibs[lib.id]) {
					delete collapsedLibs[lib.id];
					grid.hidden = false;
					caret.textContent = '▼';
				} else {
					collapsedLibs[lib.id] = true;
					grid.hidden = true;
					caret.textContent = '▶';
				}
				title.title = collapsedLibs[lib.id] ? 'Expand this library' : 'Collapse this library';
			});
			var grid = document.createElement('div');
			grid.className = 'lib-grid';
			if (collapsed) grid.hidden = true;
			for (var j = 0; j < lib.items.length; j++) {
				(function (item) {
					var card = document.createElement('div');
					card.className = 'lib-card';
					card.dataset.lib = 'img:' + item.id;
					card.dataset.kind = 'node';
					card.dataset.imported = '1';
					card.draggable = true;
					card.title = item.label + ' — imported SVG';
					// v0.8.9: shimmer placeholder until the lazy byte batch lands.
					// v0.9.1: a rebuild (rename / import / removal) must not blank cards
					// whose bytes already landed — paint from the cache too, or the
					// shimmer sticks forever (cached ids are skipped by the fetch queue,
					// so nothing would ever swap them back in).
					var prevSrc = item.src || libSrcCache[item.id];
					card.innerHTML = '<div class="lib-head"><span class="lib-name">' + escapeHtml(item.label) + '</span></div>' +
						'<div class="lib-preview">' + (prevSrc ? importedPreviewInline(prevSrc) : '<span class="lib-pending lib-imgpending" aria-hidden="true"></span>') + '</div>' +
						'<div class="lib-sub">IMPORTED</div>';
					card.addEventListener('click', function () {
						if (tool !== 'select') setTool('select');
						placeImage(item, viewCenterCm());
					});
					card.addEventListener('dragstart', function (ev) {
						ev.dataTransfer.setData('text/x-tikz-lib', 'img:' + item.id);
						ev.dataTransfer.effectAllowed = 'copy';
					});
					grid.appendChild(card);
				})(lib.items[j]);
			}
			requestLibImages(lib.items.map(function (it) { return it.id; })); // v0.8.9 lazy thumbnails
			sec.appendChild(title);
			sec.appendChild(grid);
			wrap.appendChild(sec);
			importedSectionEls.push(sec);
			})(importedLibraries[li]);
		}
		wrap.scrollTop = savedScrollTop;
		applyLibFilter(); // keep the search filter applied over the fresh cards
	}

	// Inline rename — swaps the section name span for an input; Enter commits,
	// Esc/blur discards. The plugin owns the data (rename is persisted).
	function startLibraryRename(lib, nameSpan, renameBtn) {
		if (!lib) return;
		if (typeof window === 'undefined' || !window.webviewApi || typeof window.webviewApi.postMessage !== 'function') {
			stHint.textContent = 'Library rename is only available inside Joplin.';
			return;
		}
		var finished = false;
		var input = document.createElement('input');
		input.type = 'text';
		input.className = 'lib-rename-input';
		input.value = lib.name;
		input.maxLength = 120;
		input.spellcheck = false;
		input.addEventListener('click', function (ev) { if (ev && ev.stopPropagation) ev.stopPropagation(); });
		var title = nameSpan.parentNode;
		var before = renameBtn;
		title.removeChild(nameSpan);
		title.insertBefore(input, before);
		renameBtn.hidden = true;
		setTimeout(function () { input.focus(); input.select(); }, 0);
		function done(commit) {
			if (finished) return;
			finished = true;
			var name = String(input.value || '').trim();
			if (input.parentNode) input.parentNode.removeChild(input);
			renameBtn.hidden = false;
			if (!commit || !name || name === lib.name) { renderImportedLibraries(); return; }
			window.webviewApi.postMessage({ type: 'tikzCanvas:renameLibrary', id: lib.id, name: name }).then(function (r) {
				if (r && r.ok) {
					applyImportedLibraries(r.libraries);
					stHint.textContent = 'Renamed library to “' + name + '”';
				} else {
					stHint.textContent = (r && r.error) || 'Rename failed';
					renderImportedLibraries();
				}
			}, function (err) {
				stHint.textContent = 'Rename failed: ' + (err || 'unknown error');
				renderImportedLibraries();
			});
		}
		input.addEventListener('keydown', function (ev) {
			ev.stopPropagation();
			if (ev.key === 'Enter') { ev.preventDefault(); done(true); }
			else if (ev.key === 'Escape') { ev.preventDefault(); done(false); }
		});
		input.addEventListener('blur', function () { done(true); });
	}

	function runImport(mode) {
		var wrap = document.getElementById('libraryWrap');
		var st = wrap ? wrap.scrollTop : 0;
		var name = currentImportName();
		if (!window.webviewApi || typeof window.webviewApi.postMessage !== 'function') {
			importBarHint('Import is only available inside Joplin.', true);
			return;
		}
		if (importFolderBtn) importFolderBtn.disabled = true;
		if (importFilesBtn) importFilesBtn.disabled = true;
		importBarHint('Picking files…');
		window.webviewApi.postMessage({
			type: 'tikzCanvas:import', mode: mode, libraryName: name || null,
		}).then(function (r) {
			if (importFolderBtn) importFolderBtn.disabled = false;
			if (importFilesBtn) importFilesBtn.disabled = false;
			if (!r || !r.ok) {
				if (r && r.cancelled) { closeImportBar(); return; }
				importBarHint((r && r.error) || 'Import failed', true);
				return;
			}
			applyImportedLibraries(r.libraries);
			closeImportBar();
			var wrap2 = document.getElementById('libraryWrap');
			if (wrap2) wrap2.scrollTop = st;
			stHint.textContent = 'Added ' + (r.added || 0) + ' SVG(s) to “' + (r.library ? r.library.name : 'Ungrouped') + '”' + (r.skipped ? ' (' + r.skipped + ' skipped)' : '');
		}, function (err) {
			if (importFolderBtn) importFolderBtn.disabled = false;
			if (importFilesBtn) importFilesBtn.disabled = false;
			importBarHint('Import failed: ' + (err || 'unknown error'), true);
		});
	}

	if (libImportBtn) libImportBtn.addEventListener('click', openImportBar);
	if (importCancelBtn) importCancelBtn.addEventListener('click', closeImportBar);
	if (importFolderBtn) importFolderBtn.addEventListener('click', function () { runImport('folder'); });
	if (importFilesBtn) importFilesBtn.addEventListener('click', function () { runImport('file'); });
	if (importNameInput) {
		importNameInput.addEventListener('keydown', function (ev) {
			ev.stopPropagation();
			if (ev.key === 'Enter') { ev.preventDefault(); runImport('file'); }
			else if (ev.key === 'Escape') { ev.preventDefault(); closeImportBar(); }
		});
	}
	renderImportedLibraries();

	// ---------- formatting row (UI re-design) ----------
	// Real mappings only (confirmed design): B/I ↔ the selected node's
	// fontWeight (model domain ''|'bold'|'italic'|'bolditalic' — v0.8.5: the
	// two parts toggle independently, same as the Inspector checkboxes),
	// Text color ↔ textColor (named TikZ colors,
	// same domain as the Inspector), ▤ ↔ the Inspector tab, ▦ Grid ↔
	// gridLayer visibility, ⊞ Snap ↔ the existing snap toggle (static HTML).
	// The remaining mockup controls (object style, label font/size, underline,
	// fill/stroke color + width, alignment, layer order, canvas background)
	// are visual-only placeholders — disabled in the HTML, nothing wired here.
	var styleToggleBtn = document.getElementById('styleToggleBtn');
	var boldBtn = document.getElementById('boldBtn');
	var italicBtn = document.getElementById('italicBtn');
	var underlineBtn = document.getElementById('underlineBtn');
	var labelFontDd = document.getElementById('labelFontDd');
	var labelSizeDd = document.getElementById('labelSizeDd');
	var fmtTextColorBtn = document.getElementById('fmtTextColorBtn');
	var textColorSwatch = document.getElementById('textColorSwatch');
	var gridBtn = document.getElementById('gridBtn');
	// ---------- canvas settings dialog (v0.3.14) ----------
	// File ▸ Canvas settings… — persisted UI prefs live here (localStorage).
	// Replaces the v0.3.12 toolbar toggle button, which users found intrusive
	// (and which silently did nothing until the tbtn-lb class fix above).
	function prefGet(k) { try { return window.localStorage ? window.localStorage.getItem(k) : null; } catch (e) { return null; } }
	function prefSet(k, on) { try { if (window.localStorage) window.localStorage.setItem(k, on ? '1' : '0'); } catch (e) { /* private mode */ } }
	function applyIconOnly(on) {
		var tb = document.getElementById('toolbar');
		if (tb) tb.classList.toggle('icon-only', !!on);
		prefSet('tikzCanvasIconOnly', on);
	}
	function setSnap(on, persist) {
		snapEnabled = !!on;
		if (snapBtn) snapBtn.classList.toggle('active', snapEnabled);
		if (persist !== false) prefSet('tikzCanvasSnap', snapEnabled);
	}
	function setGrid(on, persist) {
		gridVisible = !!on;
		if (gridLayer && gridLayer.style) gridLayer.style.display = gridVisible ? '' : 'none';
		if (gridBtn) gridBtn.classList.toggle('active', gridVisible);
		if (persist !== false) prefSet('tikzCanvasGrid', gridVisible);
	}
	function applyStoredPrefs() {
		applyIconOnly(prefGet('tikzCanvasIconOnly') === '1');
		setGrid(prefGet('tikzCanvasGrid') !== '0', false);
		setSnap(prefGet('tikzCanvasSnap') !== '0', false);
	}
	var settingsEl = document.getElementById('canvasSettings');
	var syncRenderControlsFn = null; // v0.9.5: set by the settings block below; read when the dialog opens
	function openCanvasSettings() {
		if (!settingsEl) return;
		var tb = document.getElementById('toolbar');
		var io = document.getElementById('setIconOnly');
		var gr = document.getElementById('setGrid');
		var sn = document.getElementById('setSnap');
		if (io) io.checked = !!(tb && tb.classList.contains('icon-only'));
		if (gr) gr.checked = gridVisible;
		if (sn) sn.checked = snapEnabled;
		// v0.8.1: Export settings — rendering style radios mirror the stored mode.
		var rc = document.getElementById('setRenderColor');
		var rb = document.getElementById('setRenderBw');
		if (rc) rc.checked = renderStyle !== 'bw';
		if (rb) rb.checked = renderStyle === 'bw';
		// v0.9.5: render background / region controls mirror the ACTIVE figure.
		if (syncRenderControlsFn) syncRenderControlsFn();
		settingsEl.hidden = false;
	}
	function closeCanvasSettings() {
		if (!settingsEl || settingsEl.hidden) return false;
		settingsEl.hidden = true;
		return true;
	}
	if (settingsEl) {
		var ioCb = document.getElementById('setIconOnly');
		var grCb = document.getElementById('setGrid');
		var snCb = document.getElementById('setSnap');
		if (ioCb) ioCb.addEventListener('change', function () { applyIconOnly(ioCb.checked); });
		if (grCb) grCb.addEventListener('change', function () { setGrid(grCb.checked); });
		if (snCb) snCb.addEventListener('change', function () {
			setSnap(snCb.checked);
			stHint.textContent = snapEnabled
				? 'Snap on — placements align to the 0.25 cm grid.'
				: 'Snap off — placements use exact (2-decimal) coordinates.';
		});
		var rcCb = document.getElementById('setRenderColor');
		var rbCb = document.getElementById('setRenderBw');
		function onRenderStyleChange() {
			var mode = (rbCb && rbCb.checked) ? 'bw' : 'color';
			renderStyle = mode;
			postPluginMessage({ type: 'tikzCanvas:setRenderStyle', mode: mode });
			stHint.textContent = mode === 'bw'
				? 'Rendering style: black & white icons + old Roman font — re-render the note to apply.'
				: 'Rendering style: colour icons + sans labels — re-render the note to apply.';
		}
		if (rcCb) rcCb.addEventListener('change', onRenderStyleChange);
		if (rbCb) rbCb.addEventListener('change', onRenderStyleChange);
		// v0.9.5: render output — background & region. Per-figure: stored on the
		// active model (rides canvasState + the TikZ model comment), so each tab
		// keeps its own render setup.
		var rbgSel = document.getElementById('setRenderBg');
		var rbgColor = document.getElementById('setRenderBgColor');
		var rregSel = document.getElementById('setRenderRegion');
		var rregRow = document.getElementById('setRegionRow');
		var rInX = document.getElementById('setRegionX');
		var rInY = document.getElementById('setRegionY');
		var rInW = document.getElementById('setRegionW');
		var rInH = document.getElementById('setRegionH');
		function isHexColor(v) { return /^#[0-9a-fA-F]{6}$/.test(String(v || '')); }
		function syncRenderControls() {
			var bg = model.renderBg || '';
			if (rbgSel) rbgSel.value = (bg === 'dark' || bg === 'transparent') ? bg : (isHexColor(bg) ? 'custom' : '');
			if (rbgColor) {
				rbgColor.value = isHexColor(bg) ? bg : (isHexColor(model.background) ? model.background : '#1a1d21');
				rbgColor.hidden = !(rbgSel && rbgSel.value === 'custom');
			}
			var rg = model.renderRegion || 'content';
			if (rregSel) rregSel.value = rg;
			if (rregRow) rregRow.hidden = rg !== 'custom';
			if (rInX) rInX.value = model.regionX !== undefined ? String(model.regionX) : '';
			if (rInY) rInY.value = model.regionY !== undefined ? String(model.regionY) : '';
			if (rInW) rInW.value = model.regionW !== undefined ? String(model.regionW) : '';
			if (rInH) rInH.value = model.regionH !== undefined ? String(model.regionH) : '';
		}
		if (rbgSel) rbgSel.addEventListener('change', function () {
			recordStep();
			var v = rbgSel.value;
			if (!v) delete model.renderBg;
			else if (v === 'custom') model.renderBg = (rbgColor && isHexColor(rbgColor.value)) ? rbgColor.value : '#1a1d21';
			else model.renderBg = v;
			render();
			syncRenderControls();
			stHint.textContent = 'Render background: ' + (model.renderBg || 'white') + ' — re-render the note to apply.';
		});
		if (rbgColor) rbgColor.addEventListener('change', function () {
			recordStep();
			model.renderBg = rbgColor.value;
			render();
			syncRenderControls();
			stHint.textContent = 'Render background: ' + model.renderBg + ' — re-render the note to apply.';
		});
		if (rregSel) rregSel.addEventListener('change', function () {
			recordStep();
			var v = rregSel.value;
			if (!v || v === 'content') delete model.renderRegion;
			else {
				model.renderRegion = v;
				if (v === 'custom' && (model.regionW === undefined || model.regionH === undefined)) {
					// default custom area: the current content bbox + 1.2 cm margin
					var xs = model.nodes.map(function (n) { return n.x; });
					var ys = model.nodes.map(function (n) { return n.y; });
					var mnx = xs.length ? Math.min.apply(null, xs) : 0, mxx = xs.length ? Math.max.apply(null, xs) : 10;
					var mny = ys.length ? Math.min.apply(null, ys) : 0, mxy = ys.length ? Math.max.apply(null, ys) : 6;
					model.regionX = Math.floor(mnx - 1.2);
					model.regionY = Math.floor(mny - 1.2);
					model.regionW = Math.max(4, Math.ceil(mxx - mnx + 2.4));
					model.regionH = Math.max(4, Math.ceil(mxy - mny + 2.4));
				}
			}
			render();
			syncRenderControls();
			stHint.textContent = 'Render region: ' + (model.renderRegion || 'content') + ' — re-render the note to apply.';
		});
		function onRegionInput() {
			var vx = rInX ? parseFloat(rInX.value) : NaN;
			var vy = rInY ? parseFloat(rInY.value) : NaN;
			var vw = rInW ? parseFloat(rInW.value) : NaN;
			var vh = rInH ? parseFloat(rInH.value) : NaN;
			if (isFinite(vx)) model.regionX = vx;
			if (isFinite(vy)) model.regionY = vy;
			if (isFinite(vw) && vw >= 0.5) model.regionW = vw;
			if (isFinite(vh) && vh >= 0.5) model.regionH = vh;
			render();
		}
		[rInX, rInY, rInW, rInH].forEach(function (el) {
			if (el) el.addEventListener('change', function () { recordStep(); onRegionInput(); });
		});
		syncRenderControlsFn = syncRenderControls;
		syncRenderControls();
		var scBtn = document.getElementById('settingsCloseBtn');
		if (scBtn) scBtn.addEventListener('click', closeCanvasSettings);
		settingsEl.addEventListener('click', function (ev) { if (ev && ev.target === settingsEl) closeCanvasSettings(); });
	}
	var footerZoom = document.getElementById('footerZoom');
	var lnCol = document.getElementById('lnCol');
	var gridVisible = true;

	// Named TikZ colors → CSS swatch approximations (the model stores NAMES).
	var SWATCH_CSS = { red: '#e05252', blue: '#4a86e8', green: '#4caf6d', orange: '#e8944a', purple: '#9b6bd6', cyan: '#4ac3d6', magenta: '#d66bb0', yellow: '#e8d44a', gray: '#8a8f98', darkgray: '#5c6169', lightgray: '#c9cdd3', black: '#22262b' };

	// ---------- custom colour dropdowns (v0.3.9) ----------
	// Native <select> popups are drawn by the OS/webview chrome: on some platforms
	// they come back white with washed-out option text, which made the named TikZ
	// colours unreadable. One shared component replaces every text-colour select:
	// a toggle button + a fixed-positioned popup of real colour chips on the
	// dialog's own dark palette — identical rendering on Windows/macOS/Linux.
	function capName(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
	var colorPopCache = {};
	var openColorPop = null;

	function closeColorPop() {
		if (!openColorPop) return false;
		var p = openColorPop;
		openColorPop = null;
		p.hidden = true;
		return true;
	}

	function getColorPop(popId) {
		if (colorPopCache[popId]) return colorPopCache[popId];
		var pop = document.createElement('div');
		pop.className = 'color-pop';
		pop.id = popId;
		pop.hidden = true;
		document.body.appendChild(pop);
		colorPopCache[popId] = pop;
		return pop;
	}

	// v0.8.5: a hex value (custom swatch pick) shows as the hex itself — there
	// is no name to capitalise.
	function colorLabelFor(v) { return v ? (/^#/.test(v) ? v : capName(v)) : 'Default'; }

	function attachColorDropdown(toggle, popId, getCurrent, onPick, allowCustom) {
		if (!toggle) return null;
		var pop = getColorPop(popId);
		// Keyboard navigation (v0.3.13): arrows move a marked row, Enter/Space
		// picks it, Home/End jump. stopPropagation keeps the canvas gesture
		// handlers (nudge/tool keys) from acting behind an open popup.
		var kbIdx = -1;
		function kbMark() {
			for (var i = 0; i < pop.children.length; i++) pop.children[i].classList.toggle('kbd', i === kbIdx);
		}
		pop.addEventListener('keydown', function (ev) {
			if (!ev || pop.hidden) return;
			var n = pop.children.length;
			if (!n) return;
			if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
				ev.preventDefault(); ev.stopPropagation();
				kbIdx = kbIdx < 0 ? 0 : (kbIdx + (ev.key === 'ArrowDown' ? 1 : -1) + n) % n;
				kbMark();
			} else if (ev.key === 'Home') { ev.preventDefault(); ev.stopPropagation(); kbIdx = 0; kbMark(); }
			else if (ev.key === 'End') { ev.preventDefault(); ev.stopPropagation(); kbIdx = n - 1; kbMark(); }
			else if (ev.key === 'Enter' || ev.key === ' ') {
				if (kbIdx < 0) return;
				ev.preventDefault(); ev.stopPropagation();
				var row = pop.children[kbIdx];
				// The custom-swatch row commits through its own input — Enter on
				// it must not pick a (nonexistent) named colour.
				if (row && String(row.className || '').indexOf('color-custom') !== -1) return;
				closeColorPop();
				onPick(row.dataset.color || '');
			}
		});
		toggle.addEventListener('click', function (ev) {
			if (ev && ev.stopPropagation) ev.stopPropagation();
			if (openColorPop === pop) { closeColorPop(); return; }
			closeColorPop();
			while (pop.children.length) pop.removeChild(pop.children[0]);
			var cur = getCurrent() || '';
			var entries = [{ name: '', chip: '#e8eaed' }];
			for (var i = 0; i < STYLE_COLOR_NAMES.length; i++) {
				entries.push({ name: STYLE_COLOR_NAMES[i], chip: SWATCH_CSS[STYLE_COLOR_NAMES[i]] || '#888888' });
			}
			kbIdx = -1;
			for (var ei = 0; ei < entries.length; ei++) if (entries[ei].name === cur) { kbIdx = ei; break; }
			entries.forEach(function (en) {
				var row = document.createElement('button');
				row.type = 'button';
				row.className = 'color-opt' + (en.name === cur ? ' current' : '');
				row.dataset.color = en.name;
				var chip = document.createElement('span');
				chip.className = 'co-chip';
				chip.style.background = en.chip;
				var lb = document.createElement('span');
				lb.textContent = en.name ? capName(en.name) : 'Default';
				row.appendChild(chip);
				row.appendChild(lb);
				row.addEventListener('click', function (ev2) {
					if (ev2 && ev2.stopPropagation) ev2.stopPropagation();
					closeColorPop();
					onPick(en.name);
				});
				pop.appendChild(row);
			});
			// v0.8.5: optional native swatch row — picks ANY hex (the model
			// stores it verbatim; the export \definecolors generated names).
			// Clicks stop propagating so the popup survives until the OS picker
			// confirms; the commit rides the input's `change`.
			if (allowCustom) {
				var crow = document.createElement('div');
				crow.className = 'color-opt color-custom';
				var cinp = document.createElement('input');
				cinp.type = 'color';
				cinp.value = /^#[0-9a-fA-F]{6}$/.test(cur) ? cur : '#e8eaed';
				cinp.addEventListener('click', function (ev2) { if (ev2 && ev2.stopPropagation) ev2.stopPropagation(); });
				cinp.addEventListener('mousedown', function (ev2) { if (ev2 && ev2.stopPropagation) ev2.stopPropagation(); });
				cinp.addEventListener('change', function () {
					closeColorPop();
					onPick(cinp.value);
				});
				var clb = document.createElement('span');
				clb.textContent = 'Custom…';
				crow.appendChild(cinp);
				crow.appendChild(clb);
				pop.appendChild(crow);
			}
			// Fixed positioning escapes the panels' overflow clipping; guarded so
			// the headless harness (no layout) still works.
			if (toggle.getBoundingClientRect) {
				var r = toggle.getBoundingClientRect();
				pop.style.left = Math.max(4, Math.min(r.left, (window.innerWidth || 1200) - 160)) + 'px';
				pop.style.top = (r.bottom + 4) + 'px';
			}
			pop.tabIndex = -1;
			pop.hidden = false;
			kbMark();
			if (pop.focus) { try { pop.focus(); } catch (e) { /* harness */ } }
			openColorPop = pop;
		});
		function refresh() {
			var cur = getCurrent() || '';
			toggle.textContent = colorLabelFor(cur);
			toggle.dataset.current = cur;
		}
		refresh();
		return { refresh: refresh };
	}

	// Any click outside a popup closes it (option/toggle clicks stop propagation).
	document.addEventListener('click', function () { closeColorPop(); });
	// Scrolling/resize would strand the fixed-positioned popup next to a control
	// that moved — capture-phase scroll catches every scrolling container.
	window.addEventListener('scroll', closeColorPop, true);
	window.addEventListener('resize', closeColorPop);

	function selectedStyleNode() {
		if (!selected || selected.kind !== 'node') return null;
		return nodeById(selected.id);
	}

	// v0.8.5: B and I toggle INDEPENDENTLY (was: one mutually-exclusive weight).
	// Each click flips its own part of the single fontWeight field — 'bolditalic'
	// when both are on — so the row buttons match the Inspector checkboxes.
	function toggleWeightPart(part) {
		var n = selectedStyleNode();
		if (!n) { stHint.textContent = 'Select an element first — B/I apply to the selection.'; return; }
		recordStep();
		var w = weightFrom(part === 'bold' ? !isBoldWeight(n) : isBoldWeight(n),
						   part === 'italic' ? !isItalicWeight(n) : isItalicWeight(n));
		if (w) n.fontWeight = w; else delete n.fontWeight;
		render();
	}

	if (boldBtn) boldBtn.addEventListener('click', function () { toggleWeightPart('bold'); });
	if (italicBtn) italicBtn.addEventListener('click', function () { toggleWeightPart('italic'); });
	// Underline is an independent flag — U toggles it on/off for the selection.
	function applyUnderlineFromRow() {
		var n = selectedStyleNode();
		if (!n) { stHint.textContent = 'Select an element first — U applies to the selection.'; return; }
		recordStep();
		if (n.underline) delete n.underline; else n.underline = true;
		render();
	}
	if (underlineBtn) underlineBtn.addEventListener('click', applyUnderlineFromRow);
	// Shared by the row's select and the Format ▸ Text color menu entries.
	function applyRowTextColor(v) {
		var n = selectedStyleNode();
		if (!n) { stHint.textContent = 'Select an element first — the text color applies to the selection.'; syncFormatRow(); return; }
		recordStep();
		if (v) n.textColor = v; else delete n.textColor;
		render();
	}
	// v0.8.5: allowCustom — the row dropdown gets the same native hex swatch
	// as the Inspector's Text color control.
	var fmtColorCtl = attachColorDropdown(fmtTextColorBtn, 'fmtColorPop', function () {
		var n = selectedStyleNode();
		return (n && n.textColor) || '';
	}, applyRowTextColor, true);
	var alignBtns = { alignLeftBtn: 'left', alignCenterHBtn: 'centerH', alignRightBtn: 'right', alignTopBtn: 'top', alignMiddleVBtn: 'centerV' };
	for (var abId in alignBtns) {
		(function (id, mode) {
			var b = document.getElementById(id);
			if (b) b.addEventListener('click', function () { alignSelected(mode); });
		})(abId, alignBtns[abId]);
	}
	var distHBtn = document.getElementById('distHBtn');
	if (distHBtn) distHBtn.addEventListener('click', function () { distributeSelected('h'); });
	var distVBtn = document.getElementById('distVBtn');
	if (distVBtn) distVBtn.addEventListener('click', function () { distributeSelected('v'); });
	var bringFwd = document.getElementById('bringFwdBtn');
	if (bringFwd) bringFwd.addEventListener('click', function () { orderSelected(1); });
	var sendBwd = document.getElementById('sendBwdBtn');
	if (sendBwd) sendBwd.addEventListener('click', function () { orderSelected(-1); });
	if (labelFontDd) labelFontDd.addEventListener('change', function () { applyRowFont('fontFamily', labelFontDd.value); });
	if (labelSizeDd) labelSizeDd.addEventListener('change', function () {
		// v0.9.1: numeric pt in, numeric pt onto the model; empty clears to base.
		var v = parseFloat(labelSizeDd.value);
		applyRowFont('fontSize', isNaN(v) ? '' : v);
	});

	// ---- style overrides: fill / stroke / line width / canvas background ----
	var fillColorInput = document.getElementById('fillColorInput');
	var strokeColorInput = document.getElementById('strokeColorInput');
	var strokeWidthDdEl = document.getElementById('strokeWidthDd');
	var edgeStyleDd = document.getElementById('edgeStyleDd');
	var edgeArrowDd = document.getElementById('edgeArrowDd');
	var edgeRouteDd = document.getElementById('edgeRouteDd');
	var bgColorInput = document.getElementById('bgColorInput');
	function selectedEdge() {
		if (!selected || selected.kind !== 'edge') return null;
		return model.edges[selected.index] || null;
	}
	// Canonical edge shape for a stroke pattern: solid leaves the legacy fields
	// untouched, dashed uses the historical flag, dash-dot needs lineStyle.
	function makeEdge(from, to, ls, route, tips, fromPort, toPort) {
		var e = { from: from, to: to, label: '', dashed: ls === 'dashed' };
		if (ls === 'dashdot') e.lineStyle = 'dashdot';
		else if (ls === 'dotted') e.lineStyle = 'dotted';
		// v0.8.6 gallery defaults ride along on every new link.
		if (route && route !== 'straight') e.route = route;
		if (tips === 'end') e.arrow = 'end';
		else if (tips === 'both') e.arrow = 'both';
		// v0.9.11: the pins the gesture started/ended on (ICON_PORTS names).
		if (fromPort) e.fromPort = fromPort;
		if (toPort) e.toPort = toPort;
		return e;
	}
	function applyRowStyle(key, v) {
		var n = selectedStyleNode();
		if (n) {
			recordStep();
			if (v) n[key] = v; else delete n[key];
			render();
			styleHintIfNotStyleable(n);
			return;
		}
		var e = selectedEdge();
		if (e) {
			if (key === 'fillColor') { stHint.textContent = 'Edges have no fill — use the stroke colour.'; syncFormatRow(); return; }
			recordStep();
			var ek = key === 'strokeColor' ? 'color' : key;
			if (v) e[ek] = v; else delete e[ek];
			render();
			return;
		}
		stHint.textContent = 'Select an element first — style controls apply to the selection.'; syncFormatRow();
	}
	function applyRowLineWidth(v) {
		var n = selectedStyleNode();
		if (n) {
			recordStep();
			if (v === '') delete n.lineWidth; else n.lineWidth = parseFloat(v);
			render();
			styleHintIfNotStyleable(n);
			return;
		}
		var e = selectedEdge();
		if (e) {
			recordStep();
			if (v === '') delete e.width; else e.width = parseFloat(v);
			render();
			return;
		}
		stHint.textContent = 'Select an element first — stroke width applies to the selection.'; syncFormatRow();
	}

	// §4.3 edge inspector: stroke pattern + arrowheads of the SELECTED link.
	// Same apply-record-render shape as the row controls above.
	function applyEdgeLineStyle(v) {
		var e = selectedEdge();
		if (!e) { stHint.textContent = 'Select a link first — line style applies to links.'; syncFormatRow(); return; }
		recordStep();
		// Canonical shape per pattern: solid = no fields, dashed = legacy flag,
		// dotted/dash-dot = lineStyle. Keeps models (and test snapshots) minimal.
		if (v === 'solid') { delete e.lineStyle; e.dashed = false; }
		else if (v === 'dashed') { delete e.lineStyle; e.dashed = true; }
		else if (v === 'dotted') { e.lineStyle = 'dotted'; e.dashed = false; }
		else { e.lineStyle = 'dashdot'; e.dashed = false; }
		render();
	}
	function applyEdgeArrow(v) {
		var e = selectedEdge();
		if (!e) { stHint.textContent = 'Select a link first — arrowheads apply to links.'; syncFormatRow(); return; }
		recordStep();
		if (v === 'end' || v === 'both') e.arrow = v; else delete e.arrow;
		// v0.8.4: the legacy mirror supersedes explicit tip fields — keeping both
		// would let the generator's explicit path win over this toolbar change.
		delete e.startArrow; delete e.endArrow; delete e.startArrowW; delete e.endArrowW;
		render();
	}
	// Honest feedback: only rect/circle/diamond compile fill/stroke/width today
	// (network icons are fixed-colour \pic exports — recoloring is planned).
	function styleHintIfNotStyleable(n) {
		if (n && !styleableNodeType(n.type)) {
			stHint.textContent = 'Imported icons keep their artwork colours — fill/stroke/width apply to built-in shapes, text boxes, lines/arrows and network icons.';
		}
	}
	// 'change' (not 'input') so dragging inside the OS colour picker doesn't spam
	// the undo history with intermediate colours.
	if (fillColorInput) fillColorInput.addEventListener('change', function () { applyRowStyle('fillColor', fillColorInput.value); });
	if (strokeColorInput) strokeColorInput.addEventListener('change', function () { applyRowStyle('strokeColor', strokeColorInput.value); });
	if (strokeWidthDdEl) strokeWidthDdEl.addEventListener('change', function () { applyRowLineWidth(strokeWidthDdEl.value); });
	if (edgeStyleDd) edgeStyleDd.addEventListener('change', function () { applyEdgeLineStyle(edgeStyleDd.value); });
	if (edgeArrowDd) edgeArrowDd.addEventListener('change', function () { applyEdgeArrow(edgeArrowDd.value); });
	// Routing dropdown (v0.8.6): same four routes as the Link caret gallery.
	if (edgeRouteDd) edgeRouteDd.addEventListener('change', function () {
		var e = selectedEdge();
		if (!e) return;
		recordStep();
		if (edgeRouteDd.value === 'straight') delete e.route; else e.route = edgeRouteDd.value;
		render();
	});
	// Canvas background is MODEL-level, not per-node.
	if (bgColorInput) bgColorInput.addEventListener('change', function () {
		recordStep();
		if (bgColorInput.value) model.background = bgColorInput.value; else delete model.background;
		render(); // render() re-applies svg.style.background
	});
	// ⟲ Default — clears the custom background back to the figure default and
	// resets the swatch to its nominal value (undoable like any model edit).
	var bgDefaultBtn = document.getElementById('bgDefaultBtn');
	if (bgDefaultBtn) bgDefaultBtn.addEventListener('click', function () {
		recordStep();
		delete model.background;
		if (bgColorInput) bgColorInput.value = '#191b1f';
		render();
		stHint.textContent = 'Canvas background reset to the figure default.';
	});
	if (gridBtn) {
		gridBtn.classList.toggle('active', gridVisible); // mirror the static HTML (same idiom as snapBtn)
		gridBtn.addEventListener('click', function () { setGrid(!gridVisible); });
	}
	if (styleToggleBtn) styleToggleBtn.addEventListener('click', function () {
		var rp = document.getElementById('rightPanel');
		if (rp && rp.classList.contains('collapsed')) { rp.classList.remove('collapsed'); updatePanelToggles(); }
		setRightTab(rightTab === 'inspector' ? 'library' : 'inspector');
	});

	// ---------- alignment + layer order (the format bar's ↑↓ / align buttons) ----------
	function alignSelected(mode) {
		var ids = selectionIds();
		if (!ids.length) { stHint.textContent = 'Select an element first — alignment moves the selection.'; syncFormatRow(); return; }
		var nodes = ids.map(function (id) { return nodeById(id); });
		var worldL = -panX / zoom, worldT = -panY / zoom;
		var worldR = ((svg.clientWidth || 1200) - panX) / zoom;
		var worldB = ((svg.clientHeight || 700) - panY) / zoom;
		var margin = 45; // 1 cm of breathing room inside the visible area
		function halfW(n) { return nodeExtents(n).rx * (n.scaleX || 1); }
		function halfH(n) { return nodeExtents(n).ry * (n.scaleY || 1); }
		recordStep();
		if (nodes.length === 1) {
			// Single selection: align within the visible canvas.
			var n1 = nodes[0], nx = n1.x, ny = n1.y;
			if (mode === 'left') nx = worldL + margin + halfW(n1);
			else if (mode === 'centerH') nx = (worldL + worldR) / 2;
			else if (mode === 'right') nx = worldR - margin - halfW(n1);
			else if (mode === 'top') ny = worldT + margin + halfH(n1);
			else if (mode === 'centerV') ny = (worldT + worldB) / 2;
			if (snapEnabled) { nx = Math.round(nx / 0.25) * 0.25; ny = Math.round(ny / 0.25) * 0.25; }
			n1.x = Math.round(nx * 100) / 100;
			n1.y = Math.round(ny * 100) / 100;
		} else {
			// Group: align the members to each other (the group's extremes).
			var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
			for (var gi = 0; gi < nodes.length; gi++) {
				var g = nodes[gi];
				minX = Math.min(minX, g.x - halfW(g));
				maxX = Math.max(maxX, g.x + halfW(g));
				minY = Math.min(minY, g.y - halfH(g));
				maxY = Math.max(maxY, g.y + halfH(g));
			}
			for (var gj = 0; gj < nodes.length; gj++) {
				var gn = nodes[gj];
				if (mode === 'left') gn.x = Math.round((minX + halfW(gn)) * 100) / 100;
				else if (mode === 'right') gn.x = Math.round((maxX - halfW(gn)) * 100) / 100;
				else if (mode === 'centerH') gn.x = Math.round(((minX + maxX) / 2) * 100) / 100;
				else if (mode === 'top') gn.y = Math.round((minY + halfH(gn)) * 100) / 100;
				else if (mode === 'centerV') gn.y = Math.round(((minY + maxY) / 2) * 100) / 100;
			}
		}
		render();
		stHint.textContent = 'Aligned ' + mode + (nodes.length > 1 ? ' across ' + nodes.length + ' elements' : ' within the visible canvas');
	}

	// Equal spacing for 3+ selected nodes: outer two stay put, the gaps between
	// neighbours become identical (edge-gap based like PowerPoint; when the
	// selection overlaps it falls back to evenly spaced centres).
	function distributeSelected(axis) {
		var ids = selectionIds();
		var nodes = ids.map(function (id) { return nodeById(id); }).filter(Boolean);
		if (nodes.length < 3) {
			stHint.textContent = 'Select 3 or more elements to distribute them with equal spacing.';
			syncFormatRow();
			return;
		}
		function half(n) { var e = nodeExtents(n); return axis === 'h' ? e.rx * (n.scaleX || 1) : e.ry * (n.scaleY || 1); }
		function lead(n) { return axis === 'h' ? n.x - half(n) : n.y - half(n); }
		nodes.sort(function (a, b) { return lead(a) - lead(b); });
		var first = nodes[0], last = nodes[nodes.length - 1];
		var middles = nodes.slice(1, -1);
		var sumW = 0;
		middles.forEach(function (m) { sumW += 2 * half(m); });
		var gap = (lead(last) + half(last) - lead(first) - sumW) / (middles.length + 1);
		recordStep();
		if (gap >= 0) {
			var cursor = lead(first) + 2 * half(first) + gap;
			middles.forEach(function (m) {
				var pos = Math.round((cursor + half(m)) * 100) / 100;
				if (axis === 'h') m.x = pos; else m.y = pos;
				cursor += 2 * half(m) + gap;
			});
		} else {
			var c0 = axis === 'h' ? first.x : first.y;
			var c1 = axis === 'h' ? last.x : last.y;
			var step = (c1 - c0) / (nodes.length - 1);
			nodes.forEach(function (m, i) {
				var pos = Math.round((c0 + step * i) * 100) / 100;
				if (axis === 'h') m.x = pos; else m.y = pos;
			});
		}
		render();
		stHint.textContent = 'Distributed ' + nodes.length + ' elements with equal ' + (axis === 'h' ? 'horizontal' : 'vertical') + ' spacing';
	}

	function orderSelected(dir) {
		var n = selectedStyleNode();
		if (!n) { stHint.textContent = 'Select an element first — layer order moves the selection.'; syncFormatRow(); return; }
		var idx = model.nodes.indexOf(n);
		var to = idx + dir;
		if (to < 0 || to >= model.nodes.length) {
			stHint.textContent = dir > 0 ? 'Already the topmost element' : 'Already the bottom element';
			return;
		}
		recordStep();
		model.nodes.splice(idx, 1);
		model.nodes.splice(to, 0, n);
		render();
		stHint.textContent = dir > 0 ? 'Brought one step forward' : 'Sent one step backward';
	}

	// Shared by the row dropdowns and the Inspector (same model fields).
	function applyRowFont(key, v) {
		var n = selectedStyleNode();
		if (!n) { stHint.textContent = 'Select an element first — font controls apply to the selection.'; syncFormatRow(); return; }
		recordStep();
		if (v) n[key] = v; else delete n[key];
		render();
	}

	// Reflect the selection in the formatting row (called from syncPanels).
	function syncFormatRow() {
		var n = selectedStyleNode();
		if (boldBtn) boldBtn.classList.toggle('active', !!(n && isBoldWeight(n)));
		if (italicBtn) italicBtn.classList.toggle('active', !!(n && isItalicWeight(n)));
		if (underlineBtn) underlineBtn.classList.toggle('active', !!(n && n.underline));
		if (fmtColorCtl) fmtColorCtl.refresh();
		// v0.8.5: the swatch mirrors named colours AND custom hexes.
		if (textColorSwatch) textColorSwatch.style.background = (n && n.textColor && (SWATCH_CSS[n.textColor] || (/^#[0-9a-fA-F]{6}$/.test(n.textColor) ? n.textColor : ''))) || '#e8eaed';
		if (labelFontDd) labelFontDd.value = (n && n.fontFamily) || '';
		if (labelSizeDd) labelSizeDd.value = n ? fontSizeFieldValue(n) : '';
		if (fillColorInput) fillColorInput.value = (n && n.fillColor) || '#2f6fed';
		var eSel = selectedEdge();
		if (strokeColorInput) strokeColorInput.value = (n && n.strokeColor) || (eSel && eSel.color) || '#f0b429';
		if (strokeWidthDdEl) strokeWidthDdEl.value = (n && n.lineWidth !== undefined) ? String(n.lineWidth) : ((eSel && eSel.width !== undefined) ? String(eSel.width) : '');
		// Edge-only controls: live only while a link is selected.
		if (edgeStyleDd) {
			edgeStyleDd.disabled = !eSel;
			edgeStyleDd.value = eSel ? tikzGen.edgeLineStyle(eSel) : 'solid';
		}
		if (edgeArrowDd) {
			edgeArrowDd.disabled = !eSel;
			// v0.8.4: mirror the EFFECTIVE tips — explicit start/end styles map
			// back onto the legacy quick control (start-only shows as 'none';
			// the Inspector's Graphic Styles panel is the full editor).
			var eT = eSel ? tikzGen.effEdgeTips(eSel) : null;
			edgeArrowDd.value = !eT ? 'none' : (eT.start !== 'none' && eT.end !== 'none') ? 'both' : eT.end !== 'none' ? 'end' : 'none';
		}
		if (edgeRouteDd) {
			edgeRouteDd.disabled = !eSel;
			edgeRouteDd.value = eSel ? (eSel.route || 'straight') : 'straight';
		}
		if (bgColorInput) bgColorInput.value = model.background || '#191b1f';
		if (styleToggleBtn) styleToggleBtn.classList.toggle('active', rightTab === 'inspector');
		// Immediate feedback: selecting a fixed-colour pic/image explains up front
		// why the fill/stroke/width controls will not repaint it (no more silent
		// "the button does nothing" moments — probe20 user report).
		// v0.8.6: fire the "icons keep their artwork colours" explainer only on
		// SELECTION change — re-firing it on every render stomped fresher hints
		// (marquee commit, gallery feedback) off the bar the moment an image node
		// was the primary selection.
		if (n && !styleableNodeType(n.type)) {
			if (styleHintSkipOnce) { styleHintSkipOnce = false; lastStyledHintId = n.id; }
			else if (lastStyledHintId !== n.id) { lastStyledHintId = n.id; styleHintIfNotStyleable(n); }
		} else {
			lastStyledHintId = null;
		}
	}

	// Default library categories collapse like the imported-library sections:
	// the section title is the toggle, state is session-only (a DOM class).
	// Imported sections keep their own collapsedLibs logic — skip them.
	document.querySelectorAll('.section-title').forEach(function (titleEl) {
		var sec = titleEl.parentNode;
		if (!sec || !sec.getAttribute) return;
		if (String(sec.getAttribute('class') || '').indexOf('lib-imported-section') !== -1) return;
		titleEl.classList.add('lib-collapsible');
		titleEl.addEventListener('click', function () {
			if (sec.classList) sec.classList.toggle('collapsed');
		});
	});

	buildToolbar();
	buildFigureTabs();
	applyStoredPrefs(); // File ▸ Canvas settings… prefs restored before first paint
	document.querySelectorAll('[data-tool]').forEach(function (b) {
		b.addEventListener('click', function () { setTool(b.dataset.tool); });
	});

	// Exports + Insert live in the File menu / menubar now (phase 10) — the
	// buttons stay in the DOM so menus/tests drive the same handlers.
	['exportTikzBtn', 'exportSvgBtn', 'exportPngBtn', 'exportPdfBtn', 'insertBtn', 'menuLayer', 'helpOverlay'].forEach(function (id) {
		var b = document.getElementById(id);
		if (b) b.hidden = true; // mirror the static HTML (harness stubs default to visible)
	});

	// ---------- library search (phase 10) ----------
	var libSearch = document.getElementById('libSearch');
	function applyLibFilter() {
		if (!libSearch) return;
		var q = String(libSearch.value || '').trim().toLowerCase();
		var wrap = document.getElementById('libraryWrap');
		if (!wrap || !wrap.querySelectorAll) return;
		var cards = wrap.querySelectorAll('.lib-card');
		for (var i = 0; i < cards.length; i++) {
			var c = cards[i];
			var hay = String(c.title || '') + ' ' + String(c.textContent || '');
			c.classList.toggle('filtered-out', !!q && hay.toLowerCase().indexOf(q) === -1);
		}
		// Sections (built-in .lib-section + imported .lib-imported-section) hide
		// entirely when none of their cards match.
		var sections = wrap.querySelectorAll('.lib-section, .lib-imported-section');
		for (var j = 0; j < sections.length; j++) {
			var secEl = sections[j];
			var vis = 0;
			var secCards = secEl.querySelectorAll('.lib-card');
			for (var k = 0; k < secCards.length; k++) {
				if (!secCards[k].classList.contains('filtered-out')) vis++;
			}
			secEl.classList.toggle('filtered-out', !!q && vis === 0);
		}
	}
	if (libSearch) {
		libSearch.addEventListener('input', applyLibFilter);
		libSearch.addEventListener('change', applyLibFilter);
		// Joplin's host page submits the WHOLE dialog on Enter in any text
		// input — keep field keystrokes away from it.
		libSearch.addEventListener('keydown', function (ev) {
			ev.stopPropagation();
			if (ev.key === 'Enter') { ev.preventDefault(); libSearch.blur(); }
			if (ev.key === 'Escape') { libSearch.value = ''; applyLibFilter(); }
		});
	}

	// ---------- menubar menus + help + top-bar Apply/Cancel (phase 10) ----------
	var menuLayer = document.getElementById('menuLayer');
	var helpOverlay = document.getElementById('helpOverlay');
	var helpCloseBtn = document.getElementById('helpCloseBtn');
	var applyBtn = document.getElementById('applyBtn');
	var cancelBtn = document.getElementById('cancelBtn');
	var openMenuBtn = null;

	function clickBtn(id) {
		var b = document.getElementById(id);
		if (b && typeof b.click === 'function') b.click();
	}
	function clickPanelToggle(panel) {
		var btns = document.querySelectorAll('.panel-toggle');
		for (var i = 0; i < btns.length; i++) {
			if (btns[i].dataset && btns[i].dataset.panel === panel) { btns[i].click(); return; }
		}
	}
	function submitCanvasForm(cancel) {
		var submitNow = function () {
			var flag = document.getElementById('canvasCancel');
			if (flag) flag.value = cancel ? '1' : '';
			syncState(); // formData must carry the latest model (same as the old Insert button)
			var form = document.querySelector('form[name="tikzcanvas"]') || document.querySelector('form');
			if (!form) return;
			if (typeof form.requestSubmit === 'function') form.requestSubmit();
			else form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
		};
		// The native forwarder button was hidden after boot; Joplin's close
		// mechanism needs it back in the list before the form can be
		// forwarded. Restore it, wait for the plugin's ack, then submit.
		if (!window.webviewApi || typeof window.webviewApi.postMessage !== 'function') { submitNow(); return; }
		try {
			window.webviewApi.postMessage({ type: 'tikzCanvas:restoreDialogButtons' }).then(submitNow, submitNow);
		} catch (e) {
			submitNow();
		}
	}
	function openHelpAt(sectionId) {
		if (!helpOverlay) return;
		helpOverlay.hidden = false;
		var sec = sectionId ? document.getElementById(sectionId) : null;
		if (sec && typeof sec.scrollIntoView === 'function') {
			try { sec.scrollIntoView(); } catch (e) { }
		}
	}
	function closeHelp() {
		if (helpOverlay && !helpOverlay.hidden) { helpOverlay.hidden = true; return true; }
		return false;
	}
	function closeOpenMenu() {
		if (menuLayer && !menuLayer.hidden) {
			menuLayer.hidden = true;
			// Clear entry elements explicitly (works on the real DOM and the
			// harness's fake DOM, where innerHTML='' leaves children intact).
			while (menuLayer.children.length) {
				menuLayer.removeChild(menuLayer.children[menuLayer.children.length - 1]);
			}
			if (openMenuBtn) openMenuBtn.classList.remove('open');
			openMenuBtn = null;
			return true;
		}
		return false;
	}

	// Menu definitions. Actions reuse the exact handlers the toolbar buttons
	// use (clickBtn) so there is one implementation of every behavior.
	var MENU_DEFS = {
		file: [
			{ label: 'Export', arrow: true, sub: [
				{ label: 'TikZ — copy source to clipboard', act: function () { clickBtn('exportTikzBtn'); } },
				{ label: 'SVG — save a vector file…', act: function () { clickBtn('exportSvgBtn'); } },
				{ label: 'PNG — save a raster file…', act: function () { clickBtn('exportPngBtn'); } },
				{ label: 'PDF — save a vector print file…', act: function () { clickBtn('exportPdfBtn'); } },
			] },
			{ sep: true },
			{ label: 'Open in new window', mk: 'F11', hideWhenUndocked: true, act: function () { undockToWindow(); } },
			{ label: 'Canvas settings…', act: function () { openCanvasSettings(); } },
			{ sep: true },
			{ label: 'Close (cancel)', mk: 'Esc', act: function () { submitCanvasForm(true); } },
		],
		edit: [
			{ label: 'Undo', mk: 'Ctrl+Z', act: function () { clickBtn('undoBtn'); } },
			{ label: 'Redo', mk: 'Ctrl+Y', act: function () { clickBtn('redoBtn'); } },
			{ sep: true },
			{ label: 'Duplicate selection', mk: 'Ctrl+D', act: function () { if (selected && selected.kind === 'node') duplicateSelected(); } },
			{ label: 'Delete selection', mk: 'Del', act: function () { if (selected) deleteSelected(); } },
		],
		view: [
			{ label: 'Zoom in', act: function () { clickBtn('zoomIn'); } },
			{ label: 'Zoom out', act: function () { clickBtn('zoomOut'); } },
			{ label: 'Zoom 100%', act: function () { clickBtn('zoom100'); } },
			{ label: 'Fit to window', act: function () { clickBtn('zoomFit'); } },
			{ sep: true },
			{ label: 'Toggle grid', act: function () { clickBtn('gridBtn'); } },
			{ label: 'Toggle snap', act: function () { clickBtn('snapBtn'); } },
			{ sep: true },
			{ label: 'Show/hide Source panel', act: function () { clickPanelToggle('leftPanel'); } },
			{ label: 'Show/hide Library panel', act: function () { clickPanelToggle('rightPanel'); } },
		],
		insert: [
			{ label: 'Add equations', act: function () { clickBtn('tool-equation'); } },
			{ label: 'Add image…', act: function () { var inp = document.getElementById('insertImageInput'); if (inp) inp.click(); } },
			{ label: 'New figure tab', act: function () { clickBtn('figAddBtn'); } },
		],
		format: [
			{ label: 'Bold', act: function () { clickBtn('boldBtn'); } },
			{ label: 'Italic', act: function () { clickBtn('italicBtn'); } },
			{ label: 'Underline', act: function () { clickBtn('underlineBtn'); } },
			{ sep: true },
			{ label: 'Text color', arrow: true, sub: (function () {
				var entries = [{ label: 'Default', act: function () { applyRowTextColor(''); } }];
				for (var i = 0; i < STYLE_COLOR_NAMES.length; i++) {
					(function (cn) {
						entries.push({ label: cn.charAt(0).toUpperCase() + cn.slice(1), act: function () { applyRowTextColor(cn); } });
					})(STYLE_COLOR_NAMES[i]);
				}
				return entries;
			})() },
		],
		tools: [
			{ label: 'Import SVG library…', act: function () { clickBtn('libImportBtn'); } },
		],
		help: [
			{ label: 'Getting started', act: function () { openHelpAt('help-getting-started'); } },
			{ label: 'Canvas & tools', act: function () { openHelpAt('help-canvas'); } },
			{ label: 'Figure tabs', act: function () { openHelpAt('help-figures'); } },
			{ label: 'Text, labels & equations', act: function () { openHelpAt('help-text'); } },
			{ label: 'Source code panel', act: function () { openHelpAt('help-source'); } },
			{ label: 'Library & import', act: function () { openHelpAt('help-library'); } },
			{ label: 'Formatting row', act: function () { openHelpAt('help-format'); } },
			{ label: 'Export', act: function () { openHelpAt('help-export'); } },
			{ label: 'Rendering & settings', act: function () { openHelpAt('help-render'); } },
			{ label: 'Tips & tricks', act: function () { openHelpAt('help-tips'); } },
			{ label: 'Troubleshooting', act: function () { openHelpAt('help-troubleshoot'); } },
			{ label: 'Keyboard shortcuts', act: function () { openHelpAt('help-shortcuts'); } },
		],
	};

	function buildMenuEntries(parent, entries, depth) {
		for (var i = 0; i < entries.length; i++) {
			(function (e) {
				if (e.hideWhenUndocked && typeof window !== 'undefined' && window.__TKZ_UNDOCK__) return;
				if (e.sep) {
					var s = document.createElement('div');
					s.className = 'menu-sep';
					parent.appendChild(s);
					return;
				}
				var b = document.createElement('button');
				b.type = 'button';
				b.className = 'menu-entry' + (depth > 0 ? ' sub' : '');
				b.textContent = e.label;
				if (e.mk) {
					var mk = document.createElement('span');
					mk.className = 'mk';
					mk.textContent = e.mk;
					b.appendChild(mk);
				}
				if (e.sub) {
					var arrow = document.createElement('span');
					arrow.className = 'arrow';
					arrow.textContent = '▸';
					b.appendChild(arrow);
					var sub = document.createElement('div');
					sub.className = 'menu-sub';
					sub.hidden = true;
					buildMenuEntries(sub, e.sub, depth + 1);
					b.addEventListener('click', function (ev) {
						if (ev && ev.stopPropagation) ev.stopPropagation();
						sub.hidden = !sub.hidden;
					});
					parent.appendChild(b);
					parent.appendChild(sub);
					return;
				}
				b.addEventListener('click', function (ev) {
					if (ev && ev.stopPropagation) ev.stopPropagation();
					closeOpenMenu();
					if (e.act) e.act();
				});
				parent.appendChild(b);
			})(entries[i]);
		}
	}

	function toggleMenu(key, btn) {
		// Assumes any open menu was already closed by the caller (wireMenus).
		if (!menuLayer) return;
		var def = MENU_DEFS[key];
		if (!def) return;
		menuLayer.innerHTML = '';
		buildMenuEntries(menuLayer, def, 0);
		var r = btn.getBoundingClientRect();
		var maxLeft = (window.innerWidth || 1200) - 260;
		menuLayer.style.left = Math.max(6, Math.min(r.left, maxLeft)) + 'px';
		menuLayer.style.top = (r.bottom + 4) + 'px';
		menuLayer.hidden = false;
		btn.classList.add('open');
		openMenuBtn = btn;
	}

	(function wireMenus() {
		var ids = { file: 'menuFile', edit: 'menuEdit', view: 'menuView', insert: 'menuInsert', format: 'menuFormat', tools: 'menuTools', help: 'menuHelp' };
		for (var key in ids) {
			(function (k, id) {
				var btn = document.getElementById(id);
				if (!btn) return;
				btn.addEventListener('click', function (ev) {
					if (ev && ev.stopPropagation) ev.stopPropagation();
					var wasOpen = openMenuBtn === btn;
					closeOpenMenu();
					if (!wasOpen) toggleMenu(k, btn);
				});
			})(key, ids[key]);
		}
	})();

	document.addEventListener('click', function (ev) {
		// Click anywhere outside an open menu closes it. Menu-internal clicks
		// stop propagation, so reaching here means "outside".
		if (openMenuBtn) closeOpenMenu();
		closeLinkStylePop(); // the caret's own click stops propagation — this is "outside"
	});

	if (helpCloseBtn) helpCloseBtn.addEventListener('click', closeHelp);
	if (helpOverlay) helpOverlay.addEventListener('click', function (ev) {
		// Backdrop click closes; clicks inside the panel stop propagation.
		if (ev && ev.target === helpOverlay) closeHelp();
	});
	if (applyBtn) applyBtn.addEventListener('click', function () { submitCanvasForm(false); });
	if (cancelBtn) cancelBtn.addEventListener('click', function () { submitCanvasForm(true); });

	// The native button bar shows a blank forwarder pill (the close mechanism
	// needs a submit-id button in Joplin's list). Once the view is up, ask the
	// plugin to empty the list — the bar and its margin disappear; the
	// forwarder is restored only during the Apply/Cancel handshake.
	function postPluginMessage(msg) {
		if (!window.webviewApi || typeof window.webviewApi.postMessage !== 'function') return;
		try {
			var p = window.webviewApi.postMessage(msg);
			if (p && typeof p.catch === 'function') p.catch(function () { });
		} catch (e) { }
	}
	postPluginMessage({ type: 'tikzCanvas:hideDialogButtons' });

	// ---------- library: click to add at center, drag-and-drop to place ----------
	function placeNode(type, cm) {
		recordStep();
		var node = { id: nextId(), type: type, x: cm[0], y: cm[1], label: nextAutoLabel(type), scaleX: 1, scaleY: 1, rotation: 0 };
		model.nodes.push(node);
		trace('placed ' + type + ' as ' + node.id + ' at (' + cm[0] + ',' + cm[1] + ')');
		if (tool !== 'select') setTool('select'); // otherwise the render below suffices
		selected = { kind: 'node', id: node.id };
		render();
	}

	// Imported SVG asset placement (phase 9) — stores only the item id; the
	// source resolves via the library registry at render time.
	function placeImage(item, cm) {
		recordStep();
		var node = { id: nextId(), type: 'image', x: cm[0], y: cm[1], label: item.label, imageId: item.id, imageHash: item.hash || undefined, scaleX: 1, scaleY: 1, rotation: 0, imgAspect: item.src ? svgAspect(item.src) : undefined };
		model.nodes.push(node);
		trace('placed image ' + item.id + ' as ' + node.id + ' at (' + cm[0] + ',' + cm[1] + ')');
		if (tool !== 'select') setTool('select');
		selected = { kind: 'node', id: node.id };
		render();
		measureInkAsync(node, item.src);
	}

	function viewCenterCm() {
		return toCm((svg.clientWidth || 1200) / 2, (svg.clientHeight || 700) / 2);
	}

	document.querySelectorAll('.lib-card').forEach(function (card) {
		// v0.9.3: imported cards are bound by renderImportedLibraries itself — the
		// boot-time pass used to bind them AGAIN (renderImportedLibraries runs
		// earlier in start, so they are already in the DOM), which made one click
		// place TWO image nodes (bug-hunt cycle 13).
		if (card.dataset && card.dataset.imported) return;
		var id = card.dataset.lib;
		var kind = card.dataset.kind;
		card.addEventListener('click', function () {
			if (kind === 'edge') {
				setTool('edge');
				return;
			}
			if (id.indexOf('img:') === 0) {
				var item = findImportedItem(id.slice(4));
				if (item) placeImage(item, viewCenterCm());
				return;
			}
			placeNode(id, viewCenterCm());
		});
		card.addEventListener('dragstart', function (ev) {
			if (kind !== 'node') { ev.preventDefault(); return; }
			ev.dataTransfer.setData('text/x-tikz-lib', id);
			ev.dataTransfer.effectAllowed = 'copy';
		});
	});
	canvasWrap.addEventListener('dragover', function (ev) {
		if (ev.dataTransfer && Array.prototype.indexOf.call(ev.dataTransfer.types, 'text/x-tikz-lib') >= 0) {
			ev.preventDefault();
			ev.dataTransfer.dropEffect = 'copy';
		}
	});
	canvasWrap.addEventListener('drop', function (ev) {
		var id = ev.dataTransfer.getData('text/x-tikz-lib');
		if (!id) return;
		ev.preventDefault();
		var pt = svgPoint(ev);
		if (id.indexOf('img:') === 0) {
			var item = findImportedItem(id.slice(4));
			if (item) placeImage(item, toCm(pt[0], pt[1]));
			return;
		}
		placeNode(id, toCm(pt[0], pt[1]));
	});

	// ---------- zoom & pan ----------
	document.getElementById('zoomIn').addEventListener('click', function () {
		zoomAt(zoom * 1.25, (svg.clientWidth || 1200) / 2, (svg.clientHeight || 700) / 2);
	});
	document.getElementById('zoomOut').addEventListener('click', function () {
		zoomAt(zoom / 1.25, (svg.clientWidth || 1200) / 2, (svg.clientHeight || 700) / 2);
	});
	document.getElementById('zoom100').addEventListener('click', zoomTo100);
	document.getElementById('zoomFit').addEventListener('click', fitToContent);

	// ---------- undo / redo buttons (phase 7) ----------
	document.getElementById('undoBtn').addEventListener('click', function () { doUndo(); });
	document.getElementById('redoBtn').addEventListener('click', function () { doRedo(); });

	canvasWrap.addEventListener('wheel', function (ev) {
		ev.preventDefault();
		var pt = svgPoint(ev);
		zoomAt(zoom * Math.pow(1.0015, -ev.deltaY), pt[0], pt[1]);
	}, { passive: false });

	var spaceDown = false;
	var panning = null;
	var suppressClick = false;
	// Active element gesture: { kind:'move'|'resize'|'rotate', id, handle? }.
	var dragOp = null;
	// Active drag-to-connect gesture: { from, dashed, moved, px:[worldX,worldY]|null }.
	var connectDrag = null;
	// Active drag-to-draw gesture (phase 8b): { type, sx, sy, cm, px, moved, flip? }.
	var drawDrag = null;
	// Active freehand-pen gesture (v0.4.0): { pts:[[worldPx,worldPx]…], moved }.
	var penDrag = null;
	// Active marquee-selection drag (v0.7.4): { sx, sy, moved, band } — screen-px
	// anchor of the rubber band started on empty background in select mode.
	var marquee = null;
	// Alignment guides shown while a single node is being moved (v0.4.0):
	// screen-space descriptors {axis:'v'|'h', …} painted by renderOverlay.
	var snapGuides = [];

	function isDrawTool(t) { return t === 'line' || t === 'arrow' || t === 'curve'; }

	// Topmost node whose (scaled, unrotated) bbox contains the world point.
	// A small tolerance makes drops near the edge count too.
	function nodeAtWorld(wx, wy) {
		var PAD = 4;
		for (var i = model.nodes.length - 1; i >= 0; i--) {
			var n = model.nodes[i];
			if (n.pts) {
				// Strokes: distance to the sampled shape (a thin bbox would be
				// unclickable).
				var s = strokeSamplesWorld(n);
				for (var j = 0; j < s.length; j++) {
					var ddx = wx - s[j][0], ddy = wy - s[j][1];
					if (ddx * ddx + ddy * ddy <= 36) return n; // 6 world px
				}
				continue;
			}
			var d = nodeExtents(n);
			var c = toWorld(n.x, n.y);
			if (Math.abs(wx - c[0]) <= d.rx * (n.scaleX || 1) + PAD && Math.abs(wy - c[1]) <= d.ry * (n.scaleY || 1) + PAD) return n;
		}
		return null;
	}

	// Rubber-band line from the source node's boundary to the cursor.
	function drawConnectPreview() {
		var old = document.getElementById('connectPreview');
		if (old) old.parentNode.removeChild(old);
		if (!connectDrag || !connectDrag.px) return;
		var a = nodeById(connectDrag.from);
		if (!a) return;
		// v0.9.11: the rubber band leaves the pin the gesture started on and lands
		// on the pin under the pointer — exactly what the finished link records.
		var c = nodeAnchor(a, connectDrag.px[0], connectDrag.px[1], connectDrag.fromPort);
		var endPt = [connectDrag.px[0], connectDrag.px[1]];
		var tgt = nodeAtWorld(connectDrag.px[0], connectDrag.px[1]);
		if (tgt && tgt.id !== connectDrag.from) {
			if (tikzGen.ICON_PORTS[tgt.type]) {
				// Pin icon: the pin under the pointer (the drop records it).
				endPt = nodeAnchor(tgt, connectDrag.px[0], connectDrag.px[1]);
			} else {
				// Portless target: the same clip the finished edge uses (toward the
				// source centre).
				var pac = toWorld(a.x, a.y);
				endPt = clipToBoundary(tgt, pac[0], pac[1]);
			}
		}
		// v0.8.6: the rubber band previews the routing picked in the gallery, so
		// what you drag is what gets created.
		var egp = edgeScreenGeom(connectDrag.route || 'straight', c, endPt);
		var l = el('path', { id: 'connectPreview', d: egp.d, 'class': 'edge-line connect-preview', fill: 'none' });
		var dash = connectDrag.ls === 'dashed' ? '6 4' : connectDrag.ls === 'dashdot' ? '9 3 2 3' : '';
		if (dash) l.setAttribute('stroke-dasharray', dash);
		previewLayer.appendChild(l);
	}

	// ---------- drawing tools (phase 8b) ----------
	// Line/arrow/curve: drag on empty canvas from start to end. Curve control
	// points are auto-derived from the chord (tikzGen.curveControls). Text:
	// click places a text element at the cursor and opens its label editor.
	function removeDrawPreview() {
		var p = document.getElementById('drawPreview');
		if (p && p.parentNode) p.parentNode.removeChild(p);
	}

	// Effective endpoints of an in-flight draw gesture (world px). An end snaps
	// to the boundary of a node when the pointer is over one — so you can
	// start on one node and release on another, like drawing a link. Free ends
	// stay at the raw position (grid-snapped on commit).
	// v0.8.0 §P1 — stroke-endpoint snapping. While a line/curve/arrow is being
	// drawn, the free ends of every existing stroke become snap targets (user:
	// "match a second line from the end of the first line"). Candidates are the
	// world-px positions of pts[0] / pts[last] of every drawn-stroke node;
	// drawDrawPreview marks them on the canvas so the attach points are visible.
	function strokeSnapCandidates() {
		var out = [];
		for (var i = 0; i < model.nodes.length; i++) {
			var n = model.nodes[i];
			if (!isStrokeType(n.type) || !n.pts || n.pts.length < 2) continue;
			var first = n.pts[0], last = n.pts[n.pts.length - 1];
			// v0.8.1: carry the owning node id so a vertex drag can exclude its
			// OWN ends (snapping an endpoint onto itself would freeze the drag).
			out.push({ x: nodeLocalToWorld(n, first[0] * PX_PER_CM, -first[1] * PX_PER_CM)[0], y: nodeLocalToWorld(n, first[0] * PX_PER_CM, -first[1] * PX_PER_CM)[1], id: n.id });
			out.push({ x: nodeLocalToWorld(n, last[0] * PX_PER_CM, -last[1] * PX_PER_CM)[0], y: nodeLocalToWorld(n, last[0] * PX_PER_CM, -last[1] * PX_PER_CM)[1], id: n.id });
		}
		return out;
	}
	// Nearest candidate within a screen-space threshold (12 px at any zoom).
	function nearestSnapCandidate(wx, wy, excludeId) {
		var thr = 12 / (zoom || 1);
		var best = null, bestD = Infinity;
		var cands = strokeSnapCandidates();
		for (var i = 0; i < cands.length; i++) {
			if (excludeId && cands[i].id === excludeId) continue;
			var d = Math.hypot(cands[i].x - wx, cands[i].y - wy);
			if (d <= thr && d < bestD) { best = cands[i]; bestD = d; }
		}
		return best;
	}

	function drawDragPoints(dd, cwx, cwy) {
		var w0 = toWorld(dd.cm[0], dd.cm[1]);
		var sx = w0[0], sy = w0[1];
		var aSnap = !!dd.anchorId;
		if (dd.anchorId) {
			var a = nodeById(dd.anchorId);
			if (a) {
				// v0.9.11: on a pin icon the start pin is the one under the PRESS
				// point (dd.rx/ry); portless nodes keep the historical rule (clip
				// toward the moving cursor, i.e. along the chord).
				var ca = tikzGen.ICON_PORTS[a.type]
					? nodeAnchor(a, dd.rx !== undefined ? dd.rx : cwx, dd.ry !== undefined ? dd.ry : cwy)
					: clipToBoundary(a, cwx, cwy);
				sx = ca[0]; sy = ca[1];
			}
		} else {
			// Start free → may attach to an existing stroke end instead. Test the
			// RAW down point: dd.cm is grid-snapped and can sit ~11 px off it.
			var cs = nearestSnapCandidate(dd.rx !== undefined ? dd.rx : sx, dd.ry !== undefined ? dd.ry : sy, null);
			if (cs) { sx = cs.x; sy = cs.y; aSnap = true; }
		}
		// v0.8.1: ENDPOINT candidates are tested FIRST and win over everything.
		// The old order magnetised to any stroke's boundary rectangle before the
		// end-snap ran, which landed the free end mid-line ("it tries to snap to
		// the middle of the line"). Stroke BODIES no longer magnetise at all —
		// only their marked ends do; shapes/icons keep boundary clipping.
		var ce = nearestSnapCandidate(cwx, cwy, dd.anchorId || null);
		if (ce) return { sx: sx, sy: sy, ex: ce.x, ey: ce.y, aSnap: aSnap, bSnap: true };
		var e = nodeAtWorld(cwx, cwy);
		if (e && (!dd.anchorId || e.id !== dd.anchorId)) {
			if (e.pts) return { sx: sx, sy: sy, ex: cwx, ey: cwy, aSnap: aSnap, bSnap: false };
			// Pin icons: the end pin is the one under the cursor. Portless nodes
			// keep the historical rule — clip toward the start point.
			var cb = tikzGen.ICON_PORTS[e.type] ? nodeAnchor(e, cwx, cwy) : clipToBoundary(e, sx, sy);
			return { sx: sx, sy: sy, ex: cb[0], ey: cb[1], aSnap: aSnap, bSnap: true };
		}
		return { sx: sx, sy: sy, ex: cwx, ey: cwy, aSnap: aSnap, bSnap: false };
	}

	function drawDrawPreview() {
		removeDrawPreview();
		if (!drawDrag || !drawDrag.px) return;
		var ep = drawDragPoints(drawDrag, drawDrag.px[0], drawDrag.px[1]);
		var a = [ep.sx, ep.sy];
		var b = [ep.ex, ep.ey];
		var g = el('g', { id: 'drawPreview' });
		if (drawDrag.type === 'curve') {
			var relA = [a[0] / PX_PER_CM, -a[1] / PX_PER_CM];
			var relB = [b[0] / PX_PER_CM, -b[1] / PX_PER_CM];
			var cc = tikzGen.curveControls(relA, relB, drawDrag.flip ? -1 : 1);
			function W(p) { return p[0] * PX_PER_CM + ',' + (-p[1] * PX_PER_CM); }
			g.appendChild(el('path', {
				d: 'M' + a[0] + ',' + a[1] + ' C' + W(cc[0]) + ' ' + W(cc[1]) + ' ' + b[0] + ',' + b[1],
				'class': 'edge-line connect-preview',
			}));
		} else {
			g.appendChild(line(a[0], a[1], b[0], b[1], { 'class': 'edge-line connect-preview' }));
			if (drawDrag.type === 'arrow') arrowHead(g, b[0], b[1], a[0], a[1], 'glyph-arrowhead', 6, 3);
		}
		// Snap markers: every attachable stroke end while drawing, the live one
		// (the end currently snapped) filled in — "mark the places I can snap".
		var cands = strokeSnapCandidates();
		var rad = Math.max(3, 5 / (zoom || 1));
		for (var ci = 0; ci < cands.length; ci++) {
			var c = cands[ci];
			var live = (Math.hypot(c.x - ep.sx, c.y - ep.sy) < 0.5 || Math.hypot(c.x - ep.ex, c.y - ep.ey) < 0.5);
			g.appendChild(el('circle', { cx: c.x, cy: c.y, r: rad, 'class': 'snap-dot' + (live ? ' snap-dot-active' : '') }));
		}
		previewLayer.appendChild(g);
	}

	function r2(v) { return Math.round(v * 100) / 100; } // export precision: model must match what nodeSnippet emits
	function snapCmPt(v) { return r2(gridSnap(v)); } // 2 decimals always; snap conditional

	// a/b in cm (y up): node-snapped ends keep their exact boundary point, free
	// ends are grid-snapped like every other placement. Everything is rounded
	// to the export precision (2 decimals) so parse(generate(model)) === model.
	// `flip` (Shift held during a curve drag) bends the auto controls to the
	// other side of the chord.
	function commitDraw(type, awx, awy, bwx, bwy, aSnap, bSnap, flip) {
		recordStep();
		function ptCm(wx, wy, snap) {
			return snap ? [r2(wx / PX_PER_CM), r2(-wy / PX_PER_CM)] : [snapCmPt(wx / PX_PER_CM), snapCmPt(-wy / PX_PER_CM)];
		}
		var a = ptCm(awx, awy, aSnap), b = ptCm(bwx, bwy, bSnap);
		var m = [r2((a[0] + b[0]) / 2), r2((a[1] + b[1]) / 2)];
		var rel = [[r2(a[0] - m[0]), r2(a[1] - m[1])], [r2(b[0] - m[0]), r2(b[1] - m[1])]];
		var node;
		if (type === 'curve') {
			var cc = tikzGen.curveControls(rel[0], rel[1], flip ? -1 : 1);
			node = {
				id: nextId(), type: 'curve', x: m[0], y: m[1], label: '', scaleX: 1, scaleY: 1, rotation: 0,
				pts: [rel[0], [r2(cc[0][0]), r2(cc[0][1])], [r2(cc[1][0]), r2(cc[1][1])], rel[1]],
			};
		} else {
			node = {
				id: nextId(), type: type, x: m[0], y: m[1],
				label: type === 'arrow' ? nextAutoLabel(type) : '',
				scaleX: 1, scaleY: 1, rotation: 0, pts: rel,
			};
		}
		model.nodes.push(node);
		selected = { kind: 'node', id: node.id };
		trace('drew ' + type + ' as ' + node.id);
		stHint.textContent = type === 'curve'
			? 'Drew a curve — drag its ○ handles to shape it freely · keep drawing, Esc exits the tool'
			: 'Drew a ' + NODE_DEFS[type].label.toLowerCase() + ' — keep drawing, Esc exits the tool';
		render();
	}

	// ---------- freehand pen (v0.4.0) ----------
	// Live preview of the ink gesture: the raw sample polyline in world px.
	function drawPenPreview() {
		removeDrawPreview();
		if (!penDrag || penDrag.pts.length < 2) return;
		// previewLayer lives INSIDE the pan/zoom-transformed viewport group, so the
		// samples go in as raw world px — pre-transforming here double-applies
		// pan/zoom and throws the preview far from the cursor.
		var d = '';
		for (var i = 0; i < penDrag.pts.length; i++) {
			var p = penDrag.pts[i];
			d += (i === 0 ? 'M' : ' L') + Math.round(p[0]) + ',' + Math.round(p[1]);
		}
		previewLayer.appendChild(el('path', { d: d, 'class': 'edge-line connect-preview', fill: 'none' }));
	}

	// Perpendicular distance from p to the segment a→b (RDP core).
	function perpDistPt(p, a, b) {
		var dx = b[0] - a[0], dy = b[1] - a[1];
		var L = Math.sqrt(dx * dx + dy * dy);
		if (L === 0) return Math.sqrt(Math.pow(p[0] - a[0], 2) + Math.pow(p[1] - a[1], 2));
		return Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / L;
	}

	// Ramer–Douglas–Peucker: drop the points that deviate less than eps from
	// the simplified polyline — turns a shaky hand stroke into a few dozen
	// clean samples the smooth plot can interpolate.
	function rdpSimplify(pts, eps) {
		if (pts.length < 3) return pts.slice();
		var a = pts[0], b = pts[pts.length - 1];
		var dmax = 0, index = 0;
		for (var i = 1; i < pts.length - 1; i++) {
			var d = perpDistPt(pts[i], a, b);
			if (d > dmax) { dmax = d; index = i; }
		}
		if (dmax > eps) {
			var left = rdpSimplify(pts.slice(0, index + 1), eps);
			var right = rdpSimplify(pts.slice(index), eps);
			return left.slice(0, -1).concat(right);
		}
		return [a, b];
	}

	// Commit the ink gesture: simplify → cap the sample count → store as an
	// 'ink' node whose pts are cm (y up) relative to the stroke's bbox centre.
	// Freehand geometry is NOT grid-snapped (snapping would facet the curve);
	// it only carries the 2-decimal export precision, so the round-trip holds.
	function commitInk(wpts) {
		var simp = rdpSimplify(wpts, 1.6);
		if (simp.length > 90) { // even decimation keeps the shape, caps the TeX
			var thin = [];
			for (var ti = 0; ti < 90; ti++) thin.push(simp[Math.round(ti * (simp.length - 1) / 89)]);
			if (thin[thin.length - 1] !== simp[simp.length - 1]) thin.push(simp[simp.length - 1]);
			simp = thin;
		}
		recordStep();
		var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
		simp.forEach(function (p) {
			minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]);
			minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]);
		});
		var mwx = (minX + maxX) / 2, mwy = (minY + maxY) / 2;
		var pts = simp.map(function (p) {
			return [r2((p[0] - mwx) / PX_PER_CM), r2(-(p[1] - mwy) / PX_PER_CM)];
		});
		var node = {
			id: nextId(), type: 'ink', x: r2(mwx / PX_PER_CM), y: r2(-mwy / PX_PER_CM),
			label: '', scaleX: 1, scaleY: 1, rotation: 0, pts: pts,
		};
		model.nodes.push(node);
		selected = { kind: 'node', id: node.id };
		trace('drew ink as ' + node.id + ' (' + pts.length + ' samples)');
		stHint.textContent = 'Drew a freehand stroke — corner handles scale it · Del removes · keep drawing, Esc exits the tool';
		render();
	}

	// ---------- vertex editing (v0.4.0: Bézier freedom) ----------
	// World px → the node's local cm frame (inverse of nodeLocalToWorld, so a
	// rotated/scaled stroke edits in its own coordinates like the glyph does).
	function worldToLocalCm(n, wxp, wyp) {
		var c = toWorld(n.x, n.y);
		var dx = wxp - c[0], dy = wyp - c[1];
		var a = (n.rotation || 0) * Math.PI / 180;
		var ca = Math.cos(a), sa = Math.sin(a);
		return [r2((dx * ca - dy * sa) / (PX_PER_CM * (n.scaleX || 1))),
			r2(-(dx * sa + dy * ca) / (PX_PER_CM * (n.scaleY || 1)))];
	}

	// Drag one vertex of a drawn stroke: endpoints (squares) and — on curves —
	// the two control points (circles). Endpoints magnet to another node's
	// boundary when the pointer is over one (the same clipToBoundary used while
	// drawing) and grid-snap otherwise; control handles move free (r2 only) so
	// the bend can be shaped smoothly. Moving a curve endpoint carries its
	// control arm along, preserving the tangent shape at that end.
	function applyVertexDrag(n, idx, pt) {
		if (!n.pts || !n.pts[idx]) return;
		var isCurveV = n.type === 'curve' && n.pts.length === 4;
		var isEnd = idx === 0 || idx === n.pts.length - 1;
		var l = screenToNodeLocal(n, pt[0], pt[1]); // rotated local frame, scaled px
		var sx = n.scaleX || 1, sy = n.scaleY || 1;
		var free = [r2(l[0] / (PX_PER_CM * sx)), r2(-l[1] / (PX_PER_CM * sy))];
		var np;
		if (isEnd) {
			var wx = (pt[0] - panX) / zoom, wy = (pt[1] - panY) / zoom;
			// v0.8.1: other strokes' ENDS win first (exact attach); a stroke BODY
			// never magnetises (the old clipToBoundary landed mid-line and made
			// snapped lines hard to edit); shapes/icons still clip to boundary.
			var csV = nearestSnapCandidate(wx, wy, n.id);
			if (csV) {
				np = worldToLocalCm(n, csV.x, csV.y);
			} else {
				var target = nodeAtWorld(wx, wy);
				if (target && target.id !== n.id && !target.pts) {
					// Pin icons: the pin nearest the dragged endpoint. Portless nodes
					// keep the historical clip toward the other endpoint.
					var cbp;
					if (tikzGen.ICON_PORTS[target.type]) {
						cbp = nodeAnchor(target, wx, wy);
					} else {
						var otherIdx = idx === 0 ? n.pts.length - 1 : 0;
						var oW = nodeLocalToWorld(n, n.pts[otherIdx][0] * PX_PER_CM, -n.pts[otherIdx][1] * PX_PER_CM);
						cbp = clipToBoundary(target, oW[0], oW[1]);
					}
					np = worldToLocalCm(n, cbp[0], cbp[1]);
				} else {
					np = [snapCmPt(free[0]), snapCmPt(free[1])];
				}
			}
		} else {
			np = free; // control handles: free movement, export precision only
		}
		var old = n.pts[idx];
		if (np[0] === old[0] && np[1] === old[1]) return;
		n.pts[idx] = np;
		if (isCurveV && isEnd) {
			var ci = idx === 0 ? 1 : 2;
			n.pts[ci] = [r2(n.pts[ci][0] + (np[0] - old[0])), r2(n.pts[ci][1] + (np[1] - old[1]))];
		}
		lightRender(n);
	}

	// ---------- alignment snapping (v0.4.0) ----------
	// While a single element is moved, its left/centre/right and top/middle/
	// bottom magnet to the same references of every other element within ~7
	// screen px — the closest candidate per axis wins. Returns [x, y, guides];
	// each guide is a screen-space line renderOverlay paints in pink while the
	// snap is live (PowerPoint's smart guides).
	function alignSnap(n, cx, cy) {
		var th = 7 / (zoom * PX_PER_CM); // ~7 screen px, in cm
		var d = nodeExtents(n);
		var rx = d.rx / PX_PER_CM, ry = d.ry / PX_PER_CM;
		var bx = null, by = null;
		for (var i = 0; i < model.nodes.length; i++) {
			var o = model.nodes[i];
			if (o.id === n.id) continue;
			var od = nodeExtents(o);
			var orx = od.rx / PX_PER_CM, ory = od.ry / PX_PER_CM;
			var refsX = [o.x - orx, o.x, o.x + orx];
			var mineX = [cx - rx, cx, cx + rx];
			for (var ax = 0; ax < 3; ax++) {
				for (var bxp = 0; bxp < 3; bxp++) {
					var ddx = mineX[ax] - refsX[bxp];
					if (Math.abs(ddx) <= th && (!bx || Math.abs(ddx) < Math.abs(bx.d))) {
						bx = { d: ddx, tx: refsX[bxp], oy: o.y, ory: ory };
					}
				}
			}
			var refsY = [o.y - ory, o.y, o.y + ory];
			var mineY = [cy - ry, cy, cy + ry];
			for (var ay = 0; ay < 3; ay++) {
				for (var byp = 0; byp < 3; byp++) {
					var ddy = mineY[ay] - refsY[byp];
					if (Math.abs(ddy) <= th && (!by || Math.abs(ddy) < Math.abs(by.d))) {
						by = { d: ddy, ty: refsY[byp], ox: o.x, orx: orx };
					}
				}
			}
		}
		var guides = [];
		if (bx) {
			cx = r2(cx - bx.d);
			guides.push({ axis: 'v', x: bx.tx, y0: Math.min(cy - ry, bx.oy - bx.ory), y1: Math.max(cy + ry, bx.oy + bx.ory) });
		}
		if (by) {
			cy = r2(cy - by.d);
			guides.push({ axis: 'h', y: by.ty, x0: Math.min(cx - rx, by.ox - by.orx), x1: Math.max(cx + rx, by.ox + by.orx) });
		}
		return [cx, cy, guides];
	}

	function placeTextAt(ev, math) {
		ev.preventDefault();
		var pt = svgPoint(ev);
		var cm = toCm(pt[0], pt[1]);
		recordStep();
		var node = { id: nextId(), type: 'text', x: cm[0], y: cm[1], label: math ? '$$$$' : '', scaleX: 1, scaleY: 1, rotation: 0 };
		// Plain text boxes start at the 4:3 default so pasted multi-line text
		// wraps inside a sane frame instead of becoming a tall narrow sliver.
		// Equations keep their content-driven sizing (no wrap box).
		if (!math) { node.minW = TEXT_BOX_DEFAULT_MM.w; node.minH = TEXT_BOX_DEFAULT_MM.h; }
		model.nodes.push(node);
		selected = { kind: 'node', id: node.id };
		trace('placed text as ' + node.id + ' at (' + cm[0] + ',' + cm[1] + ')');
		stHint.textContent = 'Text placed at (' + cm[0] + ', ' + cm[1] + ') cm — type it now · Enter starts a new line, Ctrl+Enter or clicking away applies';
		render();
		// Anchor the label editor to the COMMITTED position (same math as
		// double-click labeling), never to the raw cursor — so box and element
		// can't disagree about where the text is.
		var sp = toScreen(node.x, node.y);
		startLabelEdit('node', node.id, sp[0], sp[1] - 24);
		if (math && labelEditor) {
			// Put the caret between the $$ markers so typing lands inside them.
			try { labelEditor.input.setSelectionRange(2, 2); } catch (e) { }
		}
	}

	function startPan(ev) {
		panning = { x: ev.clientX, y: ev.clientY, moved: false };
		capturePointer(ev);
		svg.classList.add('panning');
	}

	svg.addEventListener('pointerdown', function (ev) {
		if (ev.button === 1 || (ev.button === 0 && spaceDown)) {
			ev.preventDefault();
			startPan(ev);
			return;
		}
		if (isDrawTool(tool) && ev.button === 0) {
			ev.preventDefault();
			var dp = svgPoint(ev);
			var dwx = (dp[0] - panX) / zoom, dwy = (dp[1] - panY) / zoom;
			var anchorNode = nodeAtWorld(dwx, dwy); // start on a node → snap to it
			// v0.8.1: a stroke BODY is not an anchor (its ends snap as candidates);
			// anchoring to one would clip the start onto the boundary mid-line.
			if (anchorNode && anchorNode.pts) anchorNode = null;
			drawDrag = {
				type: tool, sx: ev.clientX, sy: ev.clientY,
				// svgPoint (rect-corrected) local px — NOT raw client coords: in
				// Joplin the canvas svg sits below the menu/toolbar/format rows, so
				// clientX/Y would offset every drawn element by the svg's position.
				cm: toCm(dp[0], dp[1]), px: null, moved: false,
				// Raw (un-grid-snapped) down point in world px: stroke-endpoint
				// snapping tests the pointer itself, not the grid-rounded cm.
				rx: dwx, ry: dwy,
				anchorId: anchorNode ? anchorNode.id : null,
				flip: false,
			};
			capturePointer(ev);
			return;
		}
		if (tool === 'pen' && ev.button === 0) {
			// Freehand pen (v0.4.0): collect world-px samples until release.
			ev.preventDefault();
			var ppd = svgPoint(ev);
			penDrag = { pts: [[(ppd[0] - panX) / zoom, (ppd[1] - panY) / zoom]], moved: false };
			capturePointer(ev);
			return;
		}
		if ((tool === 'text' || tool === 'equation') && ev.button === 0) placeTextAt(ev, tool === 'equation');
		if (tool === 'select' && ev.button === 0 && !spaceDown) {
			// Marquee selection (v0.7.4): a left-drag on empty background starts a
			// rubber band. Node presses and resize/rotate handles stopPropagation
			// before this point, so only genuine background reaches here; a press
			// that never passes the jitter threshold stays a plain click (the svg
			// click handler then clears the selection, exactly as before).
			ev.preventDefault();
			var mp = svgPoint(ev);
			marquee = { sx: mp[0], sy: mp[1], moved: false, band: null };
			capturePointer(ev);
		}
	});
	// Background double-click → fit (the Fit tooltip promises this; manual
	// detection, same reason as the node double-click above).
	var lastBgDown = 0;
	svg.addEventListener('pointerdown', function (ev) {
		// Diagnostic trace (debug.log): every press reaching the canvas SVG —
		// background or node — with raw button/modifier codes. Node presses also
		// emit a node-pdown line from onNodePointerDown; if NEITHER appears for a
		// click, the host/OS never delivered the event to the webview at all.
		try {
			var t = ev.target;
			var td = (t && t.tagName) ? t.tagName : '?';
			var gn = (t && t.closest) ? t.closest('g.node') : null;
			if (gn && gn.dataset) td += '#' + gn.dataset.id;
			trace('svg-pdown btn=' + ev.button + ' ctrl=' + !!ev.ctrlKey + ' meta=' + !!ev.metaKey + ' tgt=' + td);
		} catch (e) { /* tracing must never break input */ }
		// Select-mode background presses only: placement tools consume their
		// clicks, and presses on elements/handles target those nodes (capture
		// sees the real target), so they never count toward a fit gesture.
		if (ev.button !== 0 || spaceDown || isDrawTool(tool) || tool === 'text' || tool === 'equation' || tool !== 'select') { lastBgDown = 0; return; }
		var tgt = ev.target;
		if (tgt && tgt !== svg && !(tgt.id === 'canvas')) { lastBgDown = 0; return; }
		var now = (typeof performance !== 'undefined' ? performance.now() : Date.now());
		// `lastBgDown > 0` guards the 0-sentinel: without it, a SINGLE select-mode
		// background press inside the first DBL_CLICK_MS after boot (performance.now()
		// starts near zero) counts as the second half of a double-click and fires an
		// unexpected Fit — a real surprise-zoom on fast opens, and a test-poisoner.
		if (lastBgDown > 0 && now - lastBgDown < DBL_CLICK_MS) { lastBgDown = 0; fitToContent(); return; }
		lastBgDown = now;
	}, true);
	// Middle-click autoscroll in Chromium is not stopped by pointerdown alone.
	svg.addEventListener('mousedown', function (ev) { if (ev.button === 1) ev.preventDefault(); });
	// With a modifier held, ctrl/cmd+click is a selection gesture — suppress the
	// native context menu (macOS fires one for ctrl+click) so it cannot cover the
	// canvas mid-multi-select. A plain right-click keeps its default.
	var ctxMenu = null;
	function closeCtxMenu() { if (ctxMenu && ctxMenu.parentNode) ctxMenu.parentNode.removeChild(ctxMenu); ctxMenu = null; }
	function openCtxMenu(ev, ids) {
		closeCtxMenu();
		ctxMenu = document.createElement('div');
		ctxMenu.id = 'ctxMenu';
		// v0.8.1 fix: the class carries ALL the styling (position:absolute, panel
		// colours, border, shadow). Without it the menu rendered as an unstyled
		// in-flow div — invisible/misplaced in real Joplin ("right-click … nothing
		// happens") even though the harness tests passed.
		ctxMenu.className = 'ctx-menu';
		var groupsSeen = {};
		for (var i = 0; i < ids.length; i++) { var n = nodeById(ids[i]); if (n && n.group) groupsSeen[n.group] = true; }
		var anyGroup = Object.keys(groupsSeen).length > 0;
		var items = [];
		if (ids.length >= 2) items.push({ label: 'Group', act: groupSelection });
		if (anyGroup) items.push({ label: 'Ungroup', act: ungroupSelection });
		if (ids.length) {
			items.push({ label: 'Clone', act: cloneSelectionAsGroup });
			items.push({ label: 'Export…', act: exportSelectionGroup });
		}
		if (selectionNodeIds().length) {
			items.push({ label: 'Bring to front', act: function () { zOrder('front'); } });
			items.push({ label: 'Bring forward', act: function () { zOrder('fwd'); } });
			items.push({ label: 'Send backward', act: function () { zOrder('back1'); } });
			items.push({ label: 'Send to back', act: function () { zOrder('back'); } });
		}
		for (var k = 0; k < items.length; k++) {
			(function (it) {
				var b = document.createElement('button');
				b.className = 'ctx-item';
				b.textContent = it.label;
				b.addEventListener('click', function () { closeCtxMenu(); it.act(); });
				ctxMenu.appendChild(b);
			})(items[k]);
		}
		canvasWrap.appendChild(ctxMenu);
		// Position in canvasWrap-local coordinates (the wrap sits below the
		// menubar/toolbar — raw clientX/Y would land the menu ~120 px low/right)
		// and clamp it inside the visible canvas.
		var wr = canvasWrap.getBoundingClientRect ? canvasWrap.getBoundingClientRect() : { left: 0, top: 0 };
		var mw = 170, mh = items.length * 30 + 12;
		var ww = canvasWrap.clientWidth || 1200, wh = canvasWrap.clientHeight || 700;
		var lx = ev.clientX - (wr.left || 0), ly = ev.clientY - (wr.top || 0);
		if (lx + mw > ww) lx = Math.max(4, ww - mw - 4);
		if (ly + mh > wh) ly = Math.max(4, wh - mh - 4);
		ctxMenu.style.left = Math.max(4, lx) + 'px';
		ctxMenu.style.top = Math.max(4, ly) + 'px';
	}
	svg.addEventListener('contextmenu', function (ev) {
		if (ev.ctrlKey || ev.metaKey) { ev.preventDefault(); return; } // trackpad pinch gesture
		// v0.8.1: right-clicking an element that is NOT selected makes it the
		// selection first — "select the icons and right-click" now works even when
		// only one of them was picked up, and a lone right-click on an icon still
		// offers Clone/Export.
		var t = ev.target;
		var g = t && t.closest ? t.closest('g.node') : null;
		if (g && g.dataset && g.dataset.id) {
			var gid = g.dataset.id;
			if (selectionNodeIds().indexOf(gid) === -1) {
				selected = { kind: 'node', id: gid };
				selectedMulti = [];
				render();
			}
		}
		var ids = selectionNodeIds();
		if (!ids.length) return; // nothing selected: leave the browser/default menu alone
		ev.preventDefault();
		openCtxMenu(ev, ids);
	});
	// Any press OUTSIDE an open inline editor commits it first. Blur alone is not
	// enough: embedded webviews can swallow the focus change, which used to leave
	// the textarea covering its box — presses then landed on the textarea instead
	// of the node and the box "couldn't be moved". Capture phase = this runs before
	// any canvas handler sees the press.
	// True when `n` is `root` or sits inside it. parentNode-walk instead of
	// closest() so the harness (which has no closest()) exercises the same path.
	function elContains(root, n) { while (n) { if (n === root) return true; n = n.parentNode; } return false; }

	canvasWrap.addEventListener('pointerdown', function (ev) {
		// v0.8.2: a press INSIDE the open right-click menu must not close it —
		// removing the item button mid-gesture killed its click event in real
		// browsers ("Group/Clone/Export do nothing") while harness tests passed,
		// because they fire click straight at the button.
		if (ctxMenu && elContains(ctxMenu, ev.target)) return;
		closeCtxMenu();
		if (!labelEditor) return;
		var t = ev.target;
		if (t && labelEditor.input.contains && labelEditor.input.contains(t)) return; // caret click inside the editor
		closeLabelEdit(true);
	}, true);

	document.addEventListener('keydown', function (ev) {
		var typing = labelEditor || (ev.target && (ev.target.tagName === 'INPUT' || ev.target.tagName === 'TEXTAREA'));
		if (ev.code === 'Space' && !typing) {
			spaceDown = true;
			svg.classList.add('pan-ready');
			ev.preventDefault();
		}
	});
	document.addEventListener('keyup', function (ev) {
		if (ev.code === 'Space') {
			spaceDown = false;
			svg.classList.remove('pan-ready');
		}
	});
	window.addEventListener('blur', function () {
		spaceDown = false;
		svg.classList.remove('pan-ready');
		// B60: a window/app switch mid-gesture never delivers pointerup — abort
		// the in-flight gesture instead of leaving it armed.
		abortPointerGesture();
	});

	if (typeof ResizeObserver !== 'undefined') {
		new ResizeObserver(function () { updateView(); }).observe(canvasWrap);
	}

	// Double-click detection: real browsers re-target click/dblclick to the
	// pointer-capture element (svg.setPointerCapture in this handler), so the
	// node's own dblclick listener never fires. Count consecutive press-downs
	// on the same node within the OS double-click window instead.
	var lastNodeDown = { id: null, time: 0 };
	var DBL_CLICK_MS = 450;
	// Ctrl+click multi-select: extra node ids besides the primary selection.
	var selectedMulti = [];

	function selectionIds() {
		var ids = [];
		if (selected && selected.kind === 'node' && nodeById(selected.id)) ids.push(selected.id);
		for (var i = 0; i < selectedMulti.length; i++) {
			var id2 = selectedMulti[i];
			if (nodeById(id2) && ids.indexOf(id2) === -1) ids.push(id2);
		}
		return ids;
	}

	// Ctrl/Cmd+click toggles a node in/out of the multi-selection. The clicked
	// node stays the primary (the Inspector shows it) when added; group actions
	// (move/nudge/delete/align) act on primary + members. Toggling the PRIMARY
	// off promotes the first member, so a selection always keeps one primary —
	// without one nothing renders and multi-select reads as broken.
	function toggleMultiSelect(id) {
		if (!selected || selected.kind !== 'node') selected = { kind: 'node', id: id };
		var mi = selectedMulti.indexOf(id);
		if (mi >= 0) {
			selectedMulti.splice(mi, 1);
			if (selected.id === id && selectedMulti.length) {
				selected = { kind: 'node', id: selectedMulti[0] };
				selectedMulti.splice(0, 1);
			}
		} else if (id !== selected.id) {
			selectedMulti.push(id);
		} else if (selectedMulti.length) {
			selected = { kind: 'node', id: selectedMulti[0] };
			selectedMulti.splice(0, 1);
		}
		trace('multi-toggle ' + id + ' -> sel=' + (selected ? selected.id : '-') + ' multi=[' + selectedMulti.join(',') + ']');
	}

	// Screen-space axis-aligned box of a node: project its four extent corners
	// through nodeLocalToScreen (scale + rotation included — the same projection
	// the selection overlay uses), then take min/max. Marquee containment tests
	// against this, so a node joins the selection only when its whole visual
	// box lies inside the band.
	function nodeScreenAABB(n) {
		var d = nodeExtents(n);
		var corners = [[-d.rx, -d.ry], [d.rx, -d.ry], [d.rx, d.ry], [-d.rx, d.ry]];
		var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
		for (var i = 0; i < corners.length; i++) {
			var p = nodeLocalToScreen(n, corners[i][0], corners[i][1]);
			if (p[0] < minX) minX = p[0];
			if (p[0] > maxX) maxX = p[0];
			if (p[1] < minY) minY = p[1];
			if (p[1] > maxY) maxY = p[1];
		}
		return [minX, minY, maxX, maxY];
	}

	// Marquee commit: every node whose screen AABB lies fully inside the band
	// becomes the selection — first in model order is primary, the rest members.
	// Edges need no explicit selection: they reference node ids, so moving or
	// deleting the selection carries them along automatically (renderEdges()
	// highlights exactly those).
	function commitMarquee(x0, y0, x1, y1) {
		// The marquee message owns the bar for this render; syncPanels must not
		// stomp it with the non-styleable explainer when hits[0] is an icon.
		styleHintSkipOnce = true;
		var mx0 = Math.min(x0, x1), mx1 = Math.max(x0, x1);
		var my0 = Math.min(y0, y1), my1 = Math.max(y0, y1);
		var hits = [];
		for (var i = 0; i < model.nodes.length; i++) {
			var b = nodeScreenAABB(model.nodes[i]);
			if (b[0] >= mx0 && b[2] <= mx1 && b[1] >= my0 && b[3] <= my1) hits.push(model.nodes[i].id);
		}
		// v0.8.6 diagnostics: the select-all "canvas went crazy" report on Linux
		// KDE needs environment facts next to the selection size in debug.log.
		trace('marquee commit: ' + hits.length + ' node(s) fully inside; view=' + (window.innerWidth || 0) + 'x' + (window.innerHeight || 0) + '@' + (window.devicePixelRatio || 1));
		if (!hits.length) {
			selected = null; selectedMulti = [];
			stHint.textContent = 'Marquee selection — no element fully inside the band';
			return;
		}
		selected = { kind: 'node', id: hits[0] };
		selectedMulti = hits.slice(1);
		stHint.textContent = 'Marquee selected ' + hits.length + ' node(s) — drag to move · Del removes them and their edges';
	}

	function onNodePointerDown(ev, id) {
		// Diagnostic trace (debug.log): record EVERY press that reaches a node with
		// the raw button/modifier codes — if multi-select ever fails again inside a
		// host environment this shows exactly what the OS delivered.
		trace('node-pdown ' + id + ' btn=' + ev.button + ' ctrl=' + !!ev.ctrlKey + ' meta=' + !!ev.metaKey + ' tool=' + tool);
		var modGest = ev.ctrlKey || ev.metaKey;
		// v0.8.0: a PLAIN click on a grouped member selects the WHOLE group, so
		// move/delete/clone act on it through the multi-selection machinery.
		if (!modGest && tool === 'select' && !spaceDown) {
			var gn = nodeById(id);
			if (gn && gn.group) {
				// Disjoint invariant like the ctrl+click toggle: `selected` holds
				// the clicked member, selectedMulti the REST of the group.
				selected = { kind: 'node', id: id };
				selectedMulti = groupIdsOf(gn).filter(function (x) { return x !== id; });
				render();
			}
		}
		// A modifier press on a node is ALWAYS the multi-select toggle — whatever
		// button code the OS delivered it with. macOS maps ctrl+click to a secondary
		// click (button 2) and some touchpad/WM configs map it to middle-click
		// (button 1); both used to fall through to `return` or startPan, so
		// multi-select silently failed (and the stray pan gesture read as "the
		// canvas froze for a moment"). Unmodified middle-click still pans.
		if (modGest && tool === 'select' && !spaceDown) {
			if (ev.button !== 0 && ev.preventDefault) ev.preventDefault(); // suppress native context menu / autoscroll
			ev.stopPropagation();
			suppressClick = true; // the click after pointerup must not deselect
			lastNodeDown = { id: id, time: (typeof performance !== 'undefined' ? performance.now() : Date.now()) };
			// Diagnostic round 20: the events demonstrably arrive with ctrl=true in
			// the user's Joplin, yet nothing selects — so instrument everything AFTER
			// the toggle: state result, render errors, and render duration (the
			// "canvas freezes for a moment" report suggests a slow/throwing render).
			var t0 = (typeof performance !== 'undefined' ? performance.now() : Date.now());
			try {
				toggleMultiSelect(id);
				dragOp = null;
				render();
			} catch (e) {
				trace('MODBRANCH-ERR: ' + (e && e.message) + ' | ' + String((e && e.stack) || '').split('\n').slice(1, 3).join(' / '));
			}
			trace('modbranch-done dt=' + ((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0).toFixed(1) + 'ms');
			return;
		}
		if (ev.button === 1 || (ev.button === 0 && spaceDown)) return; // bubble to the pan handler
		if (isDrawTool(tool) || tool === 'pen' || tool === 'text' || tool === 'equation') return; // bubble: drawing tools draw from anywhere
		ev.stopPropagation();
		if (ev.button !== 0) return;
		var now = (typeof performance !== 'undefined' ? performance.now() : Date.now());
		// Modifier presses already returned above — the !modGest guard stays as
		// defense-in-depth: a modifier gesture must never open the double-press
		// rename window (rapid ctrl+clicks on one node would pop the label editor
		// instead of toggling).
		if (tool === 'select' && !modGest && lastNodeDown.id === id && (now - lastNodeDown.time) < DBL_CLICK_MS) {
			lastNodeDown = { id: null, time: 0 };
			dragOp = null; // the second press must not start a move gesture
			var dblTarget = nodeById(id);
			if (dblTarget) {
				var dblSp = toScreen(dblTarget.x, dblTarget.y);
				startLabelEdit('node', id, dblSp[0], dblSp[1] - 24, true);
			}
			return;
		}
		// Modifier presses DO refresh the tracker (a ctrl+press on node X moves
		// the double-press window off any earlier press on X) — but the window
		// itself never fires for modifier gestures (see !modGest above).
		lastNodeDown = { id: id, time: now };
		if (tool === 'delete') {
			recordStep();
			model.edges = model.edges.filter(function (e) { return e.from !== id && e.to !== id; });
			model.nodes = model.nodes.filter(function (n) { return n.id !== id; });
			render();
			return;
		}
		if (tool === 'edge' || tool === 'edgeDashed') {
			if (!edgeSource) {
				edgeSource = id;
				// v0.9.11: the pin under the press point is the link's start pin —
				// pressing the resistor's LEFT lead end starts from that end, even
				// when the target sits to the right.
				var pw0 = evWorld(ev);
				edgeSourcePort = portNear(nodeById(id), pw0[0], pw0[1]);
				trace('link armed from ' + id + (edgeSourcePort ? ' pin ' + edgeSourcePort : '') + ' (tool=' + tool + ')');
				stHint.textContent = 'Link armed from ' + id + ' — drag onto a target node, or click it · Esc to cancel';
				// Arm a potential drag-to-connect; if the pointer comes up
				// without moving (a click), edgeSource stays armed for the
				// click-click flow. Real clicks jitter a few px, so 'moved'
				// is only set past a threshold.
				connectDrag = { from: id, fromPort: edgeSourcePort, ls: newEdgeStyle, route: newEdgeRoute, tips: newEdgeTips, moved: false, px: null, sx: ev.clientX, sy: ev.clientY };
				capturePointer(ev);
			} else if (edgeSource !== id) {
				recordStep();
				// The click-click flow: the second click's pin ends the link.
				var pw1 = evWorld(ev);
				var tgt1 = nodeById(id);
				model.edges.push(makeEdge(edgeSource, id, newEdgeStyle, newEdgeRoute, newEdgeTips, edgeSourcePort, portNear(tgt1, pw1[0], pw1[1])));
				trace('link created (click): ' + edgeSource + ' -> ' + id);
				var srcId = edgeSource; // keep the pair for the hint
				edgeSource = null;
				edgeSourcePort = null;
				// Click-click stays armed for the next link (multi-link flow) and
			// nothing is auto-selected — click the new link to inspect it. The
			// DRAG flow does select its target (one-shot gesture, see pointerup).
				stHint.textContent = 'Link created: ' + srcId + ' → ' + id + ' — double-click it to label · pattern/arrowheads in the bar & Inspector';
			}
			render();
			return;
		}
		if (tool !== 'select') return;
		suppressClick = true; // the click after pointerup must not deselect
		// (Modifier presses were handled at the top of this function — for ANY
		// button code the OS delivers.)
		if (selectedMulti.length && selectedMulti.indexOf(id) === -1 && selected && selected.id !== id) {
			// A plain click on an unselected element collapses the group.
			selectedMulti = [];
		}
		selected = { kind: 'node', id: id };
		dragOp = { kind: 'move', id: id, pushed: false, start: snapshotPositions() };
		capturePointer(ev);
		render();
	}

	// v0.8.10: Esc-cancel for drags — a move-drag carries the pre-drag positions
	// so Escape reverts instead of leaving the node where the pointer left it.
	function snapshotPositions() {
		var out = [];
		for (var i = 0; i < model.nodes.length; i++) out.push({ id: model.nodes[i].id, x: model.nodes[i].x, y: model.nodes[i].y });
		return out;
	}
	function restoreDragStart(op) {
		if (!op || !op.start) return;
		for (var i = 0; i < op.start.length; i++) {
			var n = nodeById(op.start[i].id);
			if (n) { n.x = op.start[i].x; n.y = op.start[i].y; }
		}
	}

	// v0.8.10: Ctrl+C / Ctrl+V — clipboard buffer of cloned selection (nodes plus
	// the links between them); paste offsets and re-selects.
	var clipBuffer = null;
	function copySelection() {
		var ids = selectionNodeIds();
		if (!ids.length) return false;
		var set = {};
		for (var i = 0; i < ids.length; i++) set[ids[i]] = true;
		var nodes = [], edges = [];
		for (var j = 0; j < model.nodes.length; j++) if (set[model.nodes[j].id]) nodes.push(JSON.parse(JSON.stringify(model.nodes[j])));
		for (var k = 0; k < model.edges.length; k++) {
			var e = model.edges[k];
			if (set[e.from] && set[e.to]) edges.push(JSON.parse(JSON.stringify(e)));
		}
		clipBuffer = { nodes: nodes, edges: edges };
		setStatus(true, 'Copied ' + nodes.length + ' node(s)' + (edges.length ? ' + ' + edges.length + ' link(s)' : ''));
		return true;
	}
	function pasteClipboard() {
		if (!clipBuffer || !clipBuffer.nodes.length) return false;
		recordStep();
		var idMap = {}, copies = [];
		for (var i = 0; i < clipBuffer.nodes.length; i++) {
			var c = JSON.parse(JSON.stringify(clipBuffer.nodes[i]));
			idMap[c.id] = nextId();
			c.id = idMap[c.id];
			c.x += 0.75; c.y += 0.75;
			model.nodes.push(c); copies.push(c);
		}
		for (var k = 0; k < clipBuffer.edges.length; k++) {
			var e = JSON.parse(JSON.stringify(clipBuffer.edges[k]));
			if (!idMap[e.from] || !idMap[e.to]) continue;
			e.from = idMap[e.from]; e.to = idMap[e.to];
			model.edges.push(e);
		}
		selectedMulti = copies.length > 1 ? copies.map(function (c) { return c.id; }) : [];
		selected = copies.length === 1 ? copies[0].id : null;
		render();
		setStatus(true, 'Pasted ' + copies.length + ' node(s)');
		return true;
	}

	function clampScale(s) {
		return Math.min(SCALE_MAX, Math.max(SCALE_MIN, Math.round(s * 20) / 20)); // 0.05 steps
	}

	function applyResize(n, hd, pt) {
		var l = screenToNodeLocal(n, pt[0], pt[1]); // rotated local frame, scaled
		// Equation labels ($$…, including the $$$$ placeholder) keep the classic
		// proportional scale — resizing an equation scales it in the note (the
		// export's scope xscale/yscale), which is what its tikzGen test pins.
		// v0.9.6: shapes resize by DIMENSIONS in cm, not by scale — the stroke width
		// stays fixed (TikZ scale= multiplies line width, the user's report). The
		// dragged edge follows the pointer; the other axis keeps its size.
		if (isShapeType(n.type)) {
			var extS = nodeExtents(n);
			var wcm = function (px) { return Math.max(0.4, Math.min(80, Math.round((px * 2 / PX_PER_CM) * 100) / 100)); };
			if (n.type === 'circle') {
				// circle stays round: both dimensions follow the drag factor
				var sc = Math.max(Math.abs(l[0]) / Math.max(1, extS.rx), Math.abs(l[1]) / Math.max(1, extS.ry));
				n.widthCm = wcm(extS.rx * sc);
				n.heightCm = n.widthCm;
			} else if (hd.ax === 'xy') {
				var s2 = Math.max(Math.abs(l[0]) / Math.max(1, extS.rx), Math.abs(l[1]) / Math.max(1, extS.ry));
				n.widthCm = wcm(extS.rx * s2);
				n.heightCm = wcm(extS.ry * s2);
			} else if (hd.ax === 'x') {
				n.widthCm = wcm(Math.abs(l[0]));
			} else {
				n.heightCm = wcm(Math.abs(l[1]));
			}
			if (n.scaleX !== undefined) delete n.scaleX;
			if (n.scaleY !== undefined) delete n.scaleY;
			return;
		}
		if (n.type === 'text' && !/^\$\$/.test(String(n.label || '').trim())) {
			// Text boxes resize by BOX DIMENSIONS, not font stretch: the dragged
			// edge follows the pointer and minW/minH (mm) drive the wrap — so the
			// canvas and the TikZ `text width`/`minimum height` agree exactly.
			// Any leftover scale from the old stretch behaviour is cleared to keep
			// the two in sync. x-handles (incl. corners) → width, y-handles → height.
			var mmPerPx = PX_PER_CM / 10;
			if (hd.ax !== 'y') n.minW = Math.max(4, r2(Math.abs(l[0]) * 2 / mmPerPx));
			if (hd.ax !== 'x') n.minH = Math.max(4, r2(Math.abs(l[1]) * 2 / mmPerPx));
			if (n.scaleX !== undefined) delete n.scaleX;
			if (n.scaleY !== undefined) delete n.scaleY;
			return;
		}
		if (hd.ax === 'xy') {
			// Corner handle: proportional — one factor for both axes.
			var s = clampScale(Math.max(Math.abs(l[0]) / Math.abs(hd.lx), Math.abs(l[1]) / Math.abs(hd.ly)));
			n.scaleX = s;
			n.scaleY = s;
		} else if (hd.ax === 'x') {
			n.scaleX = clampScale(Math.abs(l[0]) / Math.abs(hd.lx));
		} else {
			n.scaleY = clampScale(Math.abs(l[1]) / Math.abs(hd.ly));
		}
	}

	function applyRotate(n, pt, fine) {
		var c = toWorld(n.x, n.y);
		var wx = (pt[0] - panX) / zoom - c[0], wy = (pt[1] - panY) / zoom - c[1];
		// TikZ angle (CCW, y up); the handle sits at 90° (above the node), so
		// subtract it: handle straight up = no rotation.
		var deg = Math.atan2(-wy, wx) * 180 / Math.PI - 90;
		if (!fine) deg = Math.round(deg / 5) * 5;
		deg = ((deg + 180) % 360 + 360) % 360 - 180;
		if (Object.is(deg, -0)) deg = 0;
		n.rotation = Math.round(deg * 10) / 10;
	}

	svg.addEventListener('pointermove', function (ev) {
		if (panning) {
			var dx = ev.clientX - panning.x, dy = ev.clientY - panning.y;
			if (dx || dy) {
				panning.moved = true;
				panning.x = ev.clientX;
				panning.y = ev.clientY;
				panX += dx;
				panY += dy;
				updateView();
			}
			return;
		}
		if (drawDrag) {
			if (!drawDrag.moved) {
				var jdd = Math.sqrt(Math.pow(ev.clientX - drawDrag.sx, 2) + Math.pow(ev.clientY - drawDrag.sy, 2));
				if (jdd < 4) return; // click jitter, not a drag
				drawDrag.moved = true;
			}
			var cdp = svgPoint(ev);
			drawDrag.px = [(cdp[0] - panX) / zoom, (cdp[1] - panY) / zoom];
			drawDrag.flip = !!ev.shiftKey; // Shift flips the curve's bend side
			drawDrawPreview();
			return;
		}
		if (penDrag) {
			var ppt = svgPoint(ev);
			var pwx = (ppt[0] - panX) / zoom, pwy = (ppt[1] - panY) / zoom;
			var lastPP = penDrag.pts[penDrag.pts.length - 1];
			// Thin the raw stream: one sample per ≥2.5 world px keeps gestures
			// light without visible faceting (RDP smooths the rest on commit).
			if (Math.sqrt(Math.pow(pwx - lastPP[0], 2) + Math.pow(pwy - lastPP[1], 2)) >= 2.5) {
				penDrag.pts.push([pwx, pwy]);
				penDrag.moved = true;
				drawPenPreview();
			}
			return;
		}
		if (connectDrag) {
			if (!connectDrag.moved) {
				var jit = Math.sqrt(Math.pow(ev.clientX - connectDrag.sx, 2) + Math.pow(ev.clientY - connectDrag.sy, 2));
				if (jit < 4) return; // click jitter, not a drag
				connectDrag.moved = true;
				trace('connect drag started from ' + connectDrag.from);
			}
			var cpt = svgPoint(ev);
			connectDrag.px = [(cpt[0] - panX) / zoom, (cpt[1] - panY) / zoom];
			drawConnectPreview();
			return;
		}
		if (marquee) {
			var mq = svgPoint(ev);
			if (!marquee.moved) {
				var jmq = Math.sqrt(Math.pow(mq[0] - marquee.sx, 2) + Math.pow(mq[1] - marquee.sy, 2));
				if (jmq < 4) return; // click jitter, not a drag
				marquee.moved = true;
			}
			if (!marquee.band) {
				marquee.band = el('rect', { 'class': 'marquee-band' });
				overlayLayer.appendChild(marquee.band);
			}
			var bnd = marquee.band;
			bnd.setAttribute('x', String(Math.min(mq[0], marquee.sx)));
			bnd.setAttribute('y', String(Math.min(mq[1], marquee.sy)));
			bnd.setAttribute('width', String(Math.abs(mq[0] - marquee.sx)));
			bnd.setAttribute('height', String(Math.abs(mq[1] - marquee.sy)));
			return;
		}
		if (!dragOp) return;
		var n = nodeById(dragOp.id);
		if (!n) { dragOp = null; return; }
		var pt = svgPoint(ev);
		// The first real change of the gesture records ONE undo step (the
		// pre-gesture state); plain clicks never push anything.
		if (!dragOp.pushed) { recordStep(); dragOp.pushed = true; }
		if (dragOp.kind === 'move') {
			var cm = toCm(pt[0], pt[1]);
			// Multi-selection: the whole group moves by the primary's delta.
			var ids = selectionIds();
			if (ids.length > 1) {
				snapGuides = []; // group moves keep raw grid snapping
				var dx = cm[0] - n.x, dy = cm[1] - n.y;
				for (var gi = 0; gi < ids.length; gi++) {
					var gn = nodeById(ids[gi]);
					if (!gn) continue;
					gn.x = r2(gridSnap(gn.x + dx));
					gn.y = r2(gridSnap(gn.y + dy));
				}
			} else {
				// Single move: PowerPoint-style alignment snapping — edges and
				// centres of other elements magnet the dragged one, with pink
				// guides painted while the snap is live (v0.4.0).
				var adj = alignSnap(n, cm[0], cm[1]);
				n.x = adj[0]; n.y = adj[1];
				snapGuides = adj[2];
			}
		} else if (dragOp.kind === 'resize') {
			applyResize(n, dragOp.handle, pt);
		} else if (dragOp.kind === 'rotate') {
			applyRotate(n, pt, ev.shiftKey);
		} else if (dragOp.kind === 'vtx') {
			applyVertexDrag(n, dragOp.index, pt);
		}
		lightRender(n);
	});

	// B60: a cancelled pointer (native text drag, window/app switch, touch
	// interruption) never sends pointerup — without this the in-flight gesture
	// (move / connect / marquee / draw / pen / pan) stayed armed forever and the
	// next clicks acted on the stale gesture (the canvas "felt stuck"). Abort
	// like Esc does; a move-drag reverts to its start position.
	function abortPointerGesture() {
		var any = false;
		if (dragOp) { restoreDragStart(dragOp); dragOp = null; any = true; }
		if (connectDrag) { connectDrag = null; any = true; }
		if (panning) { panning = false; svg.classList.remove('panning'); any = true; }
		if (marquee) { marquee = null; any = true; }
		if (drawDrag) { drawDrag = null; removeDrawPreview(); any = true; }
		if (penDrag) { penDrag = null; removeDrawPreview(); any = true; }
		if (any) { suppressClick = false; render(); }
	}
	svg.addEventListener('pointercancel', abortPointerGesture);
	// B59: Chromium starts a native drag-and-drop when a drag begins on a text
	// selection — that swallowed the pointer stream. With user-select:none on
	// the canvas there is no text selection to drag, and this is the belt.
	svg.addEventListener('dragstart', function (ev) { ev.preventDefault(); });

	svg.addEventListener('pointerup', function (ev) {
		if (dragOp && dragOp.moved) lastNodeDown = { id: null, time: 0 }; // a dragged gesture is never a double-click
		if (panning) {
			if (panning.moved) suppressClick = true;
			panning = null;
			svg.classList.remove('panning');
		}
		if (marquee) {
			var mqDone = marquee;
			marquee = null;
			if (!mqDone.moved) return; // plain click — the svg click handler clears the selection as before
			suppressClick = true; // the click after pointerup must not wipe the new selection
			var upq = svgPoint(ev);
			commitMarquee(mqDone.sx, mqDone.sy, upq[0], upq[1]);
			render(); // full rebuild: sel boxes for primary + members, linked-edge highlight
			return;
		}
		if (penDrag) {
			var pdone = penDrag;
			penDrag = null;
			removeDrawPreview();
			if (!pdone.moved || pdone.pts.length < 3) {
				stHint.textContent = 'Pen stroke too short — drag a longer path';
				return;
			}
			commitInk(pdone.pts);
			return;
		}
		if (drawDrag) {
			var dd = drawDrag;
			drawDrag = null;
			removeDrawPreview();
			if (!dd.moved) {
				stHint.textContent = 'Draw cancelled — drag a little further';
				return;
			}
			var udp = svgPoint(ev);
			var uwx = (udp[0] - panX) / zoom, uwy = (udp[1] - panY) / zoom;
			var ep = drawDragPoints(dd, uwx, uwy);
			commitDraw(dd.type, ep.sx, ep.sy, ep.ex, ep.ey, ep.aSnap, ep.bSnap, dd.flip);
			return;
		}
		if (connectDrag) {
			var cd = connectDrag;
			connectDrag = null;
			if (cd.moved) {
				// Use the release point itself (not the last pointermove,
				// which lags behind on fast flicks).
				var upt = svgPoint(ev);
				var wx = (upt[0] - panX) / zoom, wy = (upt[1] - panY) / zoom;
				var target = nodeAtWorld(wx, wy);
				trace('connect drop at world(' + Math.round(wx) + ',' + Math.round(wy) + ') target=' + (target ? target.id : 'none'));
				if (target && target.id !== cd.from) {
					recordStep();
					// v0.9.11: the drop point's pin ends the link (and the press
					// point's pin started it).
					model.edges.push(makeEdge(cd.from, target.id, cd.ls, cd.route || 'straight', cd.tips || 'none', cd.fromPort || null, portNear(target, wx, wy)));
					// v0.8.1: land in Select mode WITH the new link selected — the
					// Link tool used to stay armed and existing links looked
					// unselectable ("I can't select the links once they are added").
					setTool('select');
					selected = { kind: 'edge', index: model.edges.length - 1 };
					// B58: the browser's click after this pointerup (pointer capture
					// retargets it to the svg) reached the svg click handler and
					// cleared the fresh selection again — swallow it.
					suppressClick = true;
					stHint.textContent = 'Link created: ' + cd.from + ' → ' + target.id + ' — double-click it to label · pattern/arrowheads in the bar & Inspector';
					edgeSource = null; edgeSourcePort = null;
				} else if (target && target.id === cd.from) {
					// B57 (user report: "linking … is really hard. I need to click many
					// times"): a click with a few px of pointer jitter passes the 4 px
					// drag threshold and releases on the SOURCE node — that used to
					// count as "drop on no target" and CANCEL the armed link. It is a
					// click on the source: stay armed for the click-click flow.
					trace('connect drag released on source — stays armed');
					stHint.textContent = 'Link armed from ' + cd.from + ' — drag onto a target node, or click it · Esc to cancel';
				} else {
					stHint.textContent = 'Link cancelled — no target node at the drop point (' + Math.round(wx / PX_PER_CM * 10) / 10 + ', ' + Math.round(-wy / PX_PER_CM * 10) / 10 + ' cm)';
					edgeSource = null; edgeSourcePort = null; // gesture over — drop on empty canvas cancels
				}
				render();
			} else {
				trace('connect click (no drag) on ' + cd.from + ' — stays armed');
			}
			// else: a plain click — edgeSource stays armed for click-click.
			return;
		}
		if (dragOp) {
			dragOp = null;
			snapGuides = []; // alignment guides live only during the drag
			render(); // full rebuild once the gesture ends
		}
	});

	svg.addEventListener('click', function (ev) {
		// Diagnostic round 20: log every click reaching the svg and whether it was
		// suppressed or CLEARED the selection — a phantom second click here would
		// wipe the multi-selection immediately after the toggle drew it.
		var ct = ev.target;
		var ctd = (ct && ct.tagName) ? ct.tagName : '?';
		var cgn = (ct && ct.closest) ? ct.closest('g.node') : null;
		if (cgn && cgn.dataset) ctd += '#' + cgn.dataset.id;
		trace('svgclick suppressed=' + suppressClick + ' tgt=' + ctd);
		if (suppressClick) { suppressClick = false; return; }
		if (ev.target && ev.target.closest && ev.target.closest('#overlay')) return;
		if (tool === 'select') {
			trace('svgclick-CLEAR sel=' + (selected ? selected.id : '-') + ' multi=[' + selectedMulti.join(',') + ']');
			selected = null; selectedMulti = []; render();
		}
	});

	function onEdgeClick(ev, idx) {
		ev.stopPropagation();
		if (tool === 'delete') {
			recordStep();
			model.edges.splice(idx, 1);
			// Bug-hunt cycle 1 (B1): an edge selection stored by INDEX would point
			// at whatever link shifted into its slot after the splice — clear it or
			// shift it so the Inspector never edits the wrong link.
			if (selected && selected.kind === 'edge') {
				if (selected.index === idx) selected = null;
				else if (selected.index > idx) selected = { kind: 'edge', index: selected.index - 1 };
			}
			render();
			return;
		}
		if (tool === 'select') { selectedMulti = []; selected = { kind: 'edge', index: idx }; render(); }
	}

	document.addEventListener('keydown', function (ev) {
		if (ev.key === 'Escape') {
			// The right-click menu is the most modal overlay and takes Escape
			// first (bug-hunt cycle 1, B4): it used to survive Esc and hang over
			// the canvas while the selection behind it was cleared. It also has to
			// outrank the gesture-cancel branches below — a press that opened the
			// menu leaves dragOp armed, and swallowing Esc there would leave the
			// menu hanging (canvasBugHunt B-chain test pins this order).
			if (ctxMenu) { closeCtxMenu(); return; }
			// In-progress gestures own the pointer too (v0.8.10): Esc releases a
			// node drag / connect drag / pan instead of leaving it stuck, and a
			// move-drag reverts to where it started.
			if (dragOp) { restoreDragStart(dragOp); dragOp = null; render(); return; }
			if (connectDrag) { connectDrag = null; render(); return; }
			if (panning) { panning = false; render(); return; }
			// An in-progress marquee band is cancelled first — it owns the pointer,
			// and Esc must never leave a half-drawn band stuck on the canvas.
			if (marquee) { marquee = null; render(); return; }
			// Remaining overlays next, then the selection fall-through.
			if (closeOpenMenu()) return;
			if (closeHelp()) return;
			if (closeTabConfirm()) return;
			if (closeCanvasSettings()) return;
			if (closeColorPop()) return;
			if (linkStylePop && !linkStylePop.hidden) { closeLinkStylePop(); return; }
			closeLabelEdit(false);
			if (selectedMulti.length || selected) { selectedMulti = []; selected = null; render(); return; }
			if (tool !== 'select') setTool('select');
			else if (selected) { selected = null; render(); }
			return;
		}
		var target = ev.target;
		var isInspectorField = target && (target.id === 'inspX' || target.id === 'inspY' ||
			target.id === 'inspSX' || target.id === 'inspSY' || target.id === 'inspRot' ||
			target.id === 'inspSnippet');
		// Undo/redo from inside an inspector field: the model is already
		// live-updated, so route to the canvas history (blur first) — native
		// text-undo would desync the field from the model.
		if (isInspectorField && (ev.ctrlKey || ev.metaKey) &&
			(ev.key === 'z' || ev.key === 'Z' || ev.key === 'y' || ev.key === 'Y')) {
			ev.preventDefault();
			target.blur();
			if (ev.shiftKey || ev.key === 'y' || ev.key === 'Y') doRedo(); else doUndo();
			return;
		}
		// Never steal other keys from form fields (label editor, inspector
		// inputs, snippet textarea, source editor).
		var typing = labelEditor || (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA'));
		if (typing) return;

		// Single-key tool activation (v0.3.10) — the hints shown in each tool
		// button's tooltip and in Help ▸ Keyboard shortcuts.
		if (!ev.ctrlKey && !ev.metaKey && !ev.altKey && menuLayer.hidden) {
			var tk = TOOL_KEYS[String(ev.key || '').toLowerCase()];
			if (tk) { ev.preventDefault(); setTool(tk); return; }
		}

		// Ctrl/Cmd+C / V: copy & paste the selection (v0.8.10).
		if ((ev.ctrlKey || ev.metaKey) && !typing && (ev.key === 'c' || ev.key === 'C')) {
			if (copySelection()) ev.preventDefault();
			return;
		}
		if ((ev.ctrlKey || ev.metaKey) && !typing && (ev.key === 'v' || ev.key === 'V')) {
			if (pasteClipboard()) ev.preventDefault();
			return;
		}

		// Ctrl/Cmd+D: duplicate the selected node with a small offset.
		if ((ev.ctrlKey || ev.metaKey) && (ev.key === 'd' || ev.key === 'D')) {
			if (selected && selected.kind === 'node') {
				ev.preventDefault();
				duplicateSelected();
			}
			return;
		}

		// Ctrl+Z / Ctrl+Shift+Z (or Ctrl+Y): undo/redo canvas operations.
		if ((ev.ctrlKey || ev.metaKey) && (ev.key === 'z' || ev.key === 'Z' || ev.key === 'y' || ev.key === 'Y')) {
			if (!dragOp && !connectDrag && !panning) {
				ev.preventDefault();
				if (ev.shiftKey || ev.key === 'y' || ev.key === 'Y') doRedo(); else doUndo();
			}
			return;
		}

		// Arrow keys: nudge 1 screen px (10 with Shift).
		if (selected && selected.kind === 'node' && ev.key.indexOf('Arrow') === 0) {
			var step = (ev.shiftKey ? 10 : 1) / (zoom * PX_PER_CM); // px → cm
			var ids = selectionIds();
			if (!ids.length) return;
			ev.preventDefault();
			recordStep(); // one undo step per nudge press
			for (var ni = 0; ni < ids.length; ni++) {
				var n = nodeById(ids[ni]);
				if (!n) continue;
				if (ev.key === 'ArrowLeft') n.x -= step;
				else if (ev.key === 'ArrowRight') n.x += step;
				else if (ev.key === 'ArrowUp') n.y += step;
				else if (ev.key === 'ArrowDown') n.y -= step;
				n.x = Math.round(n.x * 1000) / 1000;
				n.y = Math.round(n.y * 1000) / 1000;
			}
			render();
			return;
		}

		if (ev.key === 'F11') {
			ev.preventDefault();
			// Inside an undocked window the shim handles F11 natively.
			if (!window.__TKZ_UNDOCK__) undockToWindow();
			return;
		}
		if ((ev.key === 'Delete' || ev.key === 'Backspace') && selected) {
			deleteSelected();
		}
	});

	function svgPoint(ev) {
		var r = svg.getBoundingClientRect();
		return [ev.clientX - r.left, ev.clientY - r.top];
	}

	// ---------- inline label editing (window.prompt is NOT available in Electron webviews) ----------
	var labelEditor = null;
	// In-place editor geometry: the textarea lands exactly over a text box —
	// same width/height/font metrics as the canvas copy (zoom-scaled), rotated
	// with the node. updateView re-calls this so pan/zoom keep it glued.
	function positionInlineEditor(le) {
		var n = nodeById(le.ref);
		if (!n || !le.input) return;
		var tm = textBoxMetrics(n);
		var sp = toScreen(n.x, n.y);
		var st = le.input.style;
		// Width matches the canvas box EXACTLY (the CSS is border-box with zero
		// padding, so the dashed editor frame lands on the box edge). Height hugs
		// the content — measured after the font metrics are applied — and the block
		// centres on the node origin like the canvas tspans do.
		var w = tm.w * zoom;
		st.width = w + 'px';
		st.fontSize = Math.max(8, tm.fontPx * zoom) + 'px';
		st.lineHeight = tm.lineH * zoom + 'px';
		st.height = 'auto'; // re-measure the natural height first
		var ch = le.input.scrollHeight ? le.input.scrollHeight + 2 : Math.max(tm.h * zoom, 20);
		st.height = ch + 'px';
		var sr = svg.getBoundingClientRect(), wr = canvasWrap.getBoundingClientRect();
		var z = (svg.clientWidth && sr.width) ? sr.width / svg.clientWidth : 1;
		// Same rendered-units → local-units correction as the popup positioner.
		st.left = (sr.left - wr.left + sp[0] - w / 2) / z + 'px';
		st.top = (sr.top - wr.top + sp[1] - ch / 2) / z + 'px';
		// TikZ rotation is CCW; screen/CSS rotation is CW → negate.
		st.transform = n.rotation ? 'rotate(' + (-n.rotation) + 'deg)' : '';
	}

	function startLabelEdit(kind, ref, px, py, inPlace) {
		closeLabelEdit(false);
		var nodeRef = kind === 'node' ? nodeById(ref) : null;
		var current = nodeRef ? (nodeRef.label || '') : (model.edges[ref] || {}).label || '';
		// Text boxes are multi-line: a textarea where Enter starts a new line and
		// Ctrl+Enter applies. Every other label stays a single-line input —
		// including equation labels ($$…, and the $$$$ placement placeholder),
		// which are one-line TeX by nature.
		var multiline = !!(nodeRef && nodeRef.type === 'text' && !/^\$\$/.test(String(current).trim()));
		// In-place editing is for DOUBLE-CLICK only: placement keeps the old popup.
		// A covering editor over a just-placed box swallowed every drag attempt
		// ("I can't move the text box") — and Alt+drag moves the node from inside
		// any multiline editor as an explicit escape hatch while editing.
		var inlineMode = multiline && !!inPlace;
		var input = document.createElement(multiline ? 'textarea' : 'input');
		input.className = inlineMode ? 'label-input inline-edit' : 'label-input';
		input.value = current;
		var hiddenText = null;
		if (multiline) {
			input.rows = Math.min(14, String(current).split('\n').length + 1);
			input.title = 'Ctrl+Enter applies · Esc cancels · Alt+drag moves the box';
			if (!inlineMode) input.style.width = Math.max(180, Math.round(textBoxMetrics(nodeRef).w)) + 'px';
			input.addEventListener('input', function () {
				if (!(labelEditor && labelEditor.input === input)) return;
				if (labelEditor.inline) positionInlineEditor(labelEditor); // grow + re-centre in one place
				else if (input.scrollHeight) input.style.height = Math.min(480, input.scrollHeight + 6) + 'px';
			});
			input.addEventListener('pointerdown', function (ev) {
				// Alt+drag = move the NODE even mid-edit: commit first (the text is
				// never lost), then hand the gesture to the canvas move path.
				if (!ev.altKey || ev.button !== 0) return;
				closeLabelEdit(true);
				var n2 = nodeById(ref);
				if (!n2) return;
				selected = { kind: 'node', id: ref };
				dragOp = { kind: 'move', id: ref, pushed: false, start: snapshotPositions() };
				capturePointer(ev);
				ev.preventDefault();
				ev.stopPropagation();
			});
			if (inlineMode) {
				// Hide the canvas copy so the textarea IS the text while editing.
				var gg = nodeLayer.querySelector('g.node[data-id="' + ref + '"]');
				if (gg) {
					for (var ci = 0; ci < gg.children.length; ci++) {
						if (String(gg.children[ci].tagName).toUpperCase() === 'TEXT') { hiddenText = gg.children[ci]; break; }
					}
				}
				if (hiddenText) hiddenText.setAttribute('visibility', 'hidden');
			}
		}
		labelEditor = { input: input, kind: kind, ref: ref, orig: current, inline: inlineMode, hiddenText: hiddenText };
		canvasWrap.appendChild(input);
		if (inlineMode) {
			positionInlineEditor(labelEditor); // in place over the box; updateView keeps it glued
		} else {
			// Position with live layout rects, not offsetLeft/offsetTop: offsets
			// ignore ancestor transforms/zoom. Divide by the rendered/layout scale
			// so it also stays correct when the dialog webview is zoomed (Joplin
			// font-size / zoomFactor): clientX and rect pixels are RENDERED units,
			// while style.left/top are LOCAL units — without this the box landed
			// far from the element in real dialogs.
			var sr = svg.getBoundingClientRect(), wr = canvasWrap.getBoundingClientRect();
			var z = (svg.clientWidth && sr.width) ? sr.width / svg.clientWidth : 1;
			input.style.left = (sr.left - wr.left + px) / z + 'px';
			input.style.top = (sr.top - wr.top + py) / z + 'px';
		}
		setTimeout(function () { input.focus(); if (!multiline) input.select(); }, 0);
		input.addEventListener('keydown', function (ev) {
			// Textarea: plain Enter inserts a newline (default), Ctrl+Enter applies.
			if (ev.key === 'Enter' && !(multiline && !ev.ctrlKey)) closeLabelEdit(true);
			if (ev.key === 'Escape') closeLabelEdit(false);
			ev.stopPropagation();
		});
		input.addEventListener('blur', function () { closeLabelEdit(true); });
	}
	function closeLabelEdit(commit) {
		if (!labelEditor) return;
		var le = labelEditor;
		labelEditor = null;
		// Restore the canvas copy on BOTH paths — cancel must not leave the
		// box's text invisible (commit re-renders anyway).
		if (le.hiddenText) le.hiddenText.setAttribute('visibility', 'visible');
		if (commit && le.input.value !== le.orig) {
			recordStep();
			if (le.kind === 'node') {
				var n = nodeById(le.ref);
				if (n) n.label = le.input.value;
			} else if (model.edges[le.ref]) {
				model.edges[le.ref].label = le.input.value;
			}
			render();
		}
		le.input.remove();
		// One-shot placement: after dropping a text/equation and closing its
		// editor, return to the select tool so the element is immediately
		// clickable/movable/editable instead of every click placing another one.
		if (tool === 'text' || tool === 'equation') setTool('select');
	}

	setTool('select');
	updatePanelToggles();

	// ---------- right-panel tabs (Library | Inspector) ----------
	var rightTab = 'library';
	function setRightTab(tab) {
		rightTab = tab;
		document.querySelectorAll('.rp-tab').forEach(function (b) {
			b.classList.toggle('active', b.dataset.tab === tab);
		});
		document.getElementById('libraryWrap').hidden = tab !== 'library';
		document.getElementById('inspectorBody').hidden = tab !== 'inspector';
		if (styleToggleBtn) styleToggleBtn.classList.toggle('active', tab === 'inspector');
	}
	document.querySelectorAll('.rp-tab').forEach(function (b) {
		b.addEventListener('click', function () { setRightTab(b.dataset.tab); });
	});

	// Joplin's host page submits the dialog on Enter in text inputs — block
	// that for every Inspector field (Enter in a field means "done typing").
	if (inspectorBody) inspectorBody.addEventListener('keydown', function (ev) {
		if (ev.key === 'Enter' || ev.key === 'Escape') ev.stopPropagation();
	});

	// ---------- collapsible panels ----------
	function updatePanelToggles() {
		document.querySelectorAll('.panel-toggle').forEach(function (btn) {
			var collapsed = document.getElementById(btn.dataset.panel).classList.contains('collapsed');
			var isLeft = btn.dataset.panel === 'leftPanel';
			btn.textContent = isLeft ? (collapsed ? '»' : '«') : (collapsed ? '«' : '»');
			btn.title = collapsed ? 'Expand panel' : 'Collapse panel';
		});
	}
	document.querySelectorAll('.panel-toggle').forEach(function (btn) {
		btn.addEventListener('click', function () {
			document.getElementById(btn.dataset.panel).classList.toggle('collapsed');
			updatePanelToggles();
		});
	});
	// Safety net (§4.2): the dialog template now ships BOTH panels with the
	// `collapsed` class already, so they never flash open→close at boot — this
	// loop stays idempotent for any HTML path that forgets it (standalone
	// harness, older builds). The « / » strip buttons bring either panel back.
	['leftPanel', 'rightPanel'].forEach(function (pid) {
		var p = document.getElementById(pid);
		if (p) p.classList.add('collapsed');
	});
	updatePanelToggles();

	// File ▸ Open in new window (F11): move the canvas into a real OS window
	// (undock.ts — an Electron BrowserWindow reached through Joplin's own
	// @electron/remote). The dialog closes through its normal cancel path once
	// the plugin confirms the new window is up; unsaved edits travel with the
	// request, and Apply from the new window inserts into the note exactly like
	// the dialog's Apply does. Inside an undocked window this item is hidden
	// (there is no dialog to close) and F11 toggles native fullscreen via the
	// shim instead.
	function undockToWindow() {
		if (typeof window !== 'undefined' && window.__TKZ_UNDOCK__) return; // already undocked
		if (!window.webviewApi || typeof window.webviewApi.postMessage !== 'function') {
			stHint.textContent = 'Opening a new window needs Joplin desktop.';
			return;
		}
		syncState();
		var el = document.getElementById('canvasState');
		var state = el && typeof el.value === 'string' ? el.value : '';
		stHint.textContent = 'Opening the canvas in a new window…';
		try {
			window.webviewApi.postMessage({ type: 'tikzCanvas:undock', state: state, tab: activeFig }).then(function (r) {
				if (r && r.ok) {
					submitCanvasForm(true); // dialog closes via its cancel path; the edits live on in the new window
				} else {
					stHint.textContent = 'Could not open a new window — ' + ((r && r.error) || 'undocking unavailable') + '. Staying in this dialog.';
				}
			}, function (err) {
				stHint.textContent = 'Could not open a new window: ' + err;
			});
		} catch (e) {
			stHint.textContent = 'Could not open a new window: ' + e;
		}
	}

	// Initial view of the ACTIVE figure: fit its content, else center origin.
	if (model.nodes.length) {
		fitToContent();
	} else {
		zoom = 1;
		panX = (svg.clientWidth || 1200) / 2;
		panY = (svg.clientHeight || 700) / 2;
		updateView();
	}
	var initFig = figures[activeFig];
	initFig.panX = panX; initFig.panY = panY; initFig.zoom = zoom; initFig.fitted = true;
	render();
	// v0.8.8: the canvas is painted and interactive from here — dt measures our
	// own boot cost (script eval → first render), independent of Joplin's iframe
	// spawn time that 'view: script-eval-start' helps isolate.
	trace('view: first-render-done dt=' + Math.round(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - viewT0)) +
		'ms nodes=' + model.nodes.length + ' edges=' + model.edges.length);
	}

	// Bootstrap: Joplin injects the dialog HTML via innerHTML, so the inline
	// window.__TIKZ_INIT__ <script> never executes in the real dialog (it only
	// works in the standalone harness). The reliable channel is to ASK the
	// plugin for the init payload over webviewApi.postMessage.
	// ---------- library preview streaming (§4.2) ----------
	// First descendant with a class — works on the real DOM and the test
	// harness's fake elements alike (querySelector is not available there).
	function classWithin(root, cls) {
		var kids = (root && root.children) || [];
		for (var i = 0; i < kids.length; i++) {
			if (kids[i].classList && kids[i].classList.contains(cls)) return kids[i];
			var deep = classWithin(kids[i], cls);
			if (deep) return deep;
		}
		return null;
	}

	// Mirror of canvasDialog.centerPreviewSvg: strip fixed width/height, keep
	// the viewBox, letterbox into the card box. Duplicated (not imported)
	// because this file is a standalone IIFE — keep the two in sync.
	function centerPreviewInline(svg) {
		return String(svg).replace(/<svg([^>]*)>/, function (whole, attrs) {
			if (!/\bviewBox=/i.test(attrs)) return whole;
			var a = attrs.replace(/\swidth="[^"]*"/i, '').replace(/\sheight="[^"]*"/i, '');
			if (!/preserveAspectRatio/i.test(a)) a += ' preserveAspectRatio="xMidYMid meet"';
			return '<svg' + a + ' width="100%" height="100%">';
		});
	}

	// v0.9.3: imported previews render as INLINE SVG — the same leg the built-in
	// cards already prove works in the real dialog — instead of an
	// <img src="data:image/svg+xml,…"> that kept coming back blank for
	// third-party icons (user report 2026-12-18). User SVGs go straight into the
	// live DOM, so scripts / event handlers / foreignObject are stripped first;
	// innerHTML never executes <script>, but inline on* handlers WOULD fire.
	function sanitizePreviewSvg(src) {
		var s = String(src || '');
		s = s.replace(/<script[\s\S]*?<\/script\s*>/gi, '');
		s = s.replace(/<foreignObject[\s\S]*?<\/foreignObject\s*>/gi, '');
		s = s.replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
		s = s.replace(/javascript:/gi, '');
		return s;
	}
	function importedPreviewInline(src) {
		return centerPreviewInline(sanitizePreviewSvg(src));
	}

	var previewsRequested = false;
	// After first paint, every built-in library card still showing the
	// placeholder asks the plugin for its preview (compile-on-miss, disk-cached
	// by the caller); each response swaps exactly that one card in. The canvas
	// is fully usable while the thumbnails trickle — on a cold cache they used
	// to ALL block setHtml (~20 s of blank dialog on Linux). v0.8.7: cards now
	// ship as `.lib-pending` shimmer boxes (previews are NEVER embedded in the
	// HTML), so that is the placeholder this pass looks for; `.lib-noprev`
	// stays accepted for older baked-in markup.
	function fetchMissingPreviews() {
		if (previewsRequested) return;
		if (!window.webviewApi || typeof window.webviewApi.postMessage !== 'function') return;
		previewsRequested = true;
		var cards = document.querySelectorAll('.lib-card');
		var pendingCards = [];
		for (var i = 0; i < cards.length; i++) {
			var card = cards[i];
			var id = card.getAttribute ? card.getAttribute('data-lib') : null;
			if (!id) continue; // v0.8.10: imported cards join the same preview hop (dialog falls back to their SVG bytes)
			var prevBox = classWithin(card, 'lib-preview');
			// v0.9.3: imported cards (lib-imgpending) join this hop as an
			// INDEPENDENT leg — even if the lazy byte fetch stalls, the preview
			// still lands through getPreviews (dialog answers img: ids with the
			// raw SVG bytes).
			if (prevBox && !classWithin(prevBox, 'lib-noprev') && !classWithin(prevBox, 'lib-pending') && !classWithin(prevBox, 'lib-imgpending')) continue;
			pendingCards.push({ card: card, id: id });
		}
		trace('previews: ' + pendingCards.length + ' card(s) requested after boot');
		if (!pendingCards.length) return;
		var swap = function (entry, svg) {
			if (!svg) return; // failure keeps the placeholder
			var box = classWithin(entry.card, 'lib-preview');
			// v0.9.3: imported cards arrive through this hop too (their "preview"
			// is the raw SVG bytes) — sanitize before inlining user markup.
			if (box) box.innerHTML = entry.id.indexOf('img:') === 0 ? importedPreviewInline(svg) : centerPreviewInline(svg);
		};
		// v0.8.9: ONE hop for all missing previews — the per-id storm used to
		// compete with boot messages and delayed the hide-bar round-trip.
		window.webviewApi.postMessage({ type: 'tikzCanvas:getPreviews', ids: pendingCards.map(function (e) { return e.id; }) }).then(function (res) {
			if (!res || !res.ok || !res.previews) {
				for (var f = 0; f < pendingCards.length; f++) fetchOnePreview(pendingCards[f]); // old-bridge fallback
				return;
			}
			for (var g = 0; g < pendingCards.length; g++) swap(pendingCards[g], res.previews[pendingCards[g].id] || null);
		}, function () {
			for (var f = 0; f < pendingCards.length; f++) fetchOnePreview(pendingCards[f]);
		});
	}

	// v0.8.9 fallback: single-card preview request (kept for bridges that predate
	// the batched message).
	function fetchOnePreview(entry) {
		window.webviewApi.postMessage({ type: 'tikzCanvas:getPreview', id: entry.id }).then(function (res) {
			if (!res || !res.ok || !res.svg) return;
			var box = classWithin(entry.card, 'lib-preview');
			if (box) box.innerHTML = entry.id.indexOf('img:') === 0 ? importedPreviewInline(res.svg) : centerPreviewInline(res.svg);
		}, function () { /* channel error — keep the placeholder */ });
	}

	// v0.8.9: overlay the lazily fetched bytes on a metadata-only item.
	function resolveSrc(item) {
		if (item && !item.src && libSrcCache[item.id]) return { id: item.id, label: item.label, hash: item.hash, src: libSrcCache[item.id] };
		return item;
	}

	// v0.8.9: batched lazy fetch of library item bytes. Ids are deduped against
	// cache/pending/queue and drained in chunks so a big library never sends one
	// multi-megabyte message; each landed batch repaints the affected nodes and
	// swaps the palette thumbnails that were waiting for them.
	function requestLibImages(ids) {
		if (!window.webviewApi || typeof window.webviewApi.postMessage !== 'function') return;
		var i;
		for (i = 0; i < ids.length; i++) {
			var id = ids[i];
			if (!id || libSrcCache[id] || libImgPending[id] || libImgQueue.indexOf(id) >= 0) continue;
			libImgQueue.push(id);
		}
		if (libImgScheduled || !libImgQueue.length) return;
		libImgScheduled = true;
		setTimeout(function () {
			// Re-check the channel at fire time: a queued batch must not throw if
			// the webview (or its API) went away between queueing and draining.
			if (!window.webviewApi || typeof window.webviewApi.postMessage !== 'function') { libImgScheduled = false; return; }
			var batch = libImgQueue.splice(0, 24);
			libImgScheduled = false;
			for (var b = 0; b < batch.length; b++) libImgPending[batch[b]] = true;
			trace('lib-images: requesting ' + batch.length + ' item(s)');
			window.webviewApi.postMessage({ type: 'tikzCanvas:getLibraryImages', ids: batch }).then(function (res) {
				var got = 0;
				// v0.9.3: clear the pending flag for EVERY id in the batch FIRST.
				// Budget-capped responses leave ids out of res.images; their stale
				// pending flag made the retry below a silent no-op (requestLibImages
				// dedupes on libImgPending) — the exact reason the remainder of a
				// library stayed shimmer-forever.
				for (var pb = 0; pb < batch.length; pb++) delete libImgPending[batch[pb]];
				if (res && res.ok && res.images) {
					for (var k in res.images) {
						if (!Object.prototype.hasOwnProperty.call(res.images, k)) continue;
						var val = res.images[k];
						if (typeof val !== 'string' || !val) continue; // never cache undefined/null
						libSrcCache[k] = val;
						got++;
					}
				}
				if (got) {
					trace('lib-images: ' + got + ' item(s) cached');
					refreshLibImageCards();
					if (viewRepaint) viewRepaint(); // render() is scoped to start()
				}
				// v0.9.1: budgeted responses — the plugin caps bytes per hop, so a
				// library bigger than the cap answers partial; keep draining the
				// remainder instead of leaving shimmer cards behind forever.
				if (res && res.ok) {
					var missing = batch.filter(function (bid) { return !libSrcCache[bid]; });
					// v0.9.3: PROGRESS-AWARE drain — a budget-capped hop that delivered
					// something resets the stall counters (a library bigger than 3 hops
					// simply needs more hops); only a hop with zero progress counts
					// toward the cap, so a deleted/undeliverable id stops after 3 stalls
					// instead of looping forever.
					var retry = [];
					for (var mi = 0; mi < missing.length; mi++) {
						var mid = missing[mi];
						libImgRetry[mid] = got > 0 ? 0 : (libImgRetry[mid] || 0) + 1;
						if (libImgRetry[mid] <= 3) retry.push(mid);
					}
					if (retry.length) setTimeout(function () { requestLibImages(retry); }, 0);
				}
			}, function () {
				for (var c = 0; c < batch.length; c++) delete libImgPending[batch[c]];
			});
			if (libImgQueue.length) requestLibImages([]); // keep draining in chunks
		}, 0);
	}

	// v0.8.9: swap a palette thumbnail in once its bytes have landed.
	function refreshLibImageCards() {
		var cards = document.querySelectorAll('.lib-card');
		for (var i = 0; i < cards.length; i++) {
			var card = cards[i];
			var id = card.getAttribute ? card.getAttribute('data-lib') : null;
			// v0.9.3: indexOf('img:') returns 0 for a prefix match — the old
			// `!== 4` check (confused with the prefix LENGTH) skipped EVERY imported
			// card, so this swap never ran once since v0.8.9 (the real reason the
			// imported previews stayed shimmer-forever).
			if (!id || id.indexOf('img:') !== 0) continue;
			var src = libSrcCache[id.slice(4)];
			if (!src) continue;
			var box = classWithin(card, 'lib-preview');
			if (!box || !classWithin(box, 'lib-imgpending')) continue;
			// v0.9.3: inline sanitized SVG (not <img src="data:…">) — see
			// importedPreviewInline. Same rendering leg as the built-in previews.
			box.innerHTML = importedPreviewInline(src);
		}
	}

	function bootStart(init) {
		if (init && (init.renderStyle === 'bw' || init.renderStyle === 'color')) renderStyle = init.renderStyle;
		start(init);
		fetchMissingPreviews(); // stream library previews AFTER first paint (§4.2)
	}

	var fallbackInit = window.__TIKZ_INIT__ || DEFAULT_INIT;
	if (window.webviewApi && typeof window.webviewApi.postMessage === 'function') {
		window.webviewApi.postMessage({ type: 'tikzCanvas:getInit' }).then(function (payload) {
			trace('boot: getInit OK');
			bootStart((payload && (payload.figures || payload.model)) ? payload : fallbackInit);
		}, function (err) {
			trace('boot: getInit failed: ' + err + ' — using inline fallback');
			bootStart(fallbackInit);
		});
	} else {
		bootStart(fallbackInit);
	}
})();
