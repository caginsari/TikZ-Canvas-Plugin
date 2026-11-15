// TikZ Canvas — visual diagram editor running inside the plugin's Joplin
// dialog webview. Plain JS + SVG, no dependencies.
//
// The plugin embeds initial state in the page as window.__TIKZ_INIT__ =
//   { model: {nodes, edges}, isNew: bool, hadModel: bool }
// and reads the edited model back from a hidden form field (name
// "canvasState", base64-encoded JSON) via the dialog's formData mechanism.

(function () {
	'use strict';

	var init = window.__TIKZ_INIT__ || { model: { nodes: [], edges: [] }, isNew: true, hadModel: false };
	var model = {
		nodes: (init.model.nodes || []).map(function (n) { return { id: n.id, type: n.type, x: n.x, y: n.y, label: n.label || '' }; }),
		edges: (init.model.edges || []).map(function (e) { return { from: e.from, to: e.to, label: e.label || '', dashed: !!e.dashed }; }),
	};

	var SCALE = 45; // px per cm
	var SNAP = 0.25; // cm

	// Fixed view transform chosen once from the initial model (avoids jumps).
	var viewOrigin = { x: 0, y: 10 };
	if (model.nodes.length) {
		viewOrigin.x = Math.min.apply(null, model.nodes.map(function (n) { return n.x; })) - 1.2;
		viewOrigin.y = Math.max.apply(null, model.nodes.map(function (n) { return n.y; })) + 1.2;
	}

	function toPx(x, y) { return [(x - viewOrigin.x) * SCALE, (viewOrigin.y - y) * SCALE]; }
	function toCm(px, py) {
		var x = px / SCALE + viewOrigin.x;
		var y = viewOrigin.y - py / SCALE;
		return [Math.round(x / SNAP) * SNAP, Math.round(y / SNAP) * SNAP];
	}

	var NODE_DEFS = {
		router:   { rx: 14, ry: 14, label: 'Router' },
		switch:   { rx: 12, ry: 12, label: 'Switch' },
		firewall: { rx: 14, ry: 11, label: 'Firewall' },
		server:   { rx: 13, ry: 10, label: 'Server' },
		host:     { rx: 9,  ry: 7,  label: 'Host' },
		cloud:    { rx: 22, ry: 13, label: 'Cloud' },
		box:      { rx: 14, ry: 10, label: 'Box' },
	};
	var AUTO_LABEL_PREFIX = { router: 'R', switch: 'SW', firewall: 'FW', server: 'SRV', host: 'PC', cloud: 'NET', box: 'BOX' };

	// ---------- DOM shell ----------
	var banner = document.getElementById('banner');
	if (init.isNew) {
		banner.textContent = 'New diagram — it will be inserted as a new ```tikz block at the cursor position.';
	} else if (!init.hadModel) {
		banner.textContent = '⚠ This block has no canvas model (hand-written code). Applying will REPLACE its TikZ content.';
		banner.className = 'warn';
	} else {
		banner.style.display = 'none';
	}

	var svg = document.getElementById('canvas');

	// Layers are created in the dialog HTML; create any missing ones here so
	// an HTML/JS mismatch can never crash the view (a crash before syncState()
	// would leave the hidden form field empty and Apply would report
	// "the canvas returned no model").
	function ensureLayer(id, index) {
		var g = document.getElementById(id);
		if (!g) {
			g = el('g', { id: id });
			svg.insertBefore(g, svg.children[index] || null);
		}
		return g;
	}

	var edgeLayer = ensureLayer('edges', 1);
	var nodeLayer = ensureLayer('nodes', 2);
	var hint = document.getElementById('hint');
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

	var tool = 'select'; // select | add:<type> | edge | edgeDashed | delete
	var edgeSource = null;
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

	function el(tag, attrs) {
		var e = document.createElementNS('http://www.w3.org/2000/svg', tag);
		if (attrs) for (var k in attrs) e.setAttribute(k, attrs[k]);
		return e;
	}

	function line(x1, y1, x2, y2, attrs) {
		return el('line', Object.assign({ x1: x1, y1: y1, x2: x2, y2: y2 }, attrs || {}));
	}

	// ---------- glyph drawing ----------
	function drawGlyph(g, type) {
		var d = NODE_DEFS[type] || NODE_DEFS.box;
		if (type === 'router') {
			g.appendChild(el('circle', { cx: 0, cy: 0, r: d.rx, 'class': 'glyph-body fill-router' }));
			g.appendChild(line(-5.5, -3, 5.5, -3, { 'class': 'glyph-fg', 'marker-end': 'url(#arrow)' }));
			g.appendChild(line(5.5, 3, -5.5, 3, { 'class': 'glyph-fg', 'marker-end': 'url(#arrow)' }));
		} else if (type === 'switch') {
			g.appendChild(el('rect', { x: -d.rx, y: -d.ry, width: 2 * d.rx, height: 2 * d.ry, 'class': 'glyph-body fill-switch' }));
			g.appendChild(line(-d.rx + 2, -d.ry + 2, d.rx - 2, d.ry - 2, { 'class': 'glyph-fg', 'marker-start': 'url(#arrow)', 'marker-end': 'url(#arrow)' }));
			g.appendChild(line(-d.rx + 2, d.ry - 2, d.rx - 2, -d.ry + 2, { 'class': 'glyph-fg', 'marker-start': 'url(#arrow)', 'marker-end': 'url(#arrow)' }));
		} else if (type === 'firewall') {
			g.appendChild(el('rect', { x: -d.rx, y: -d.ry, width: 2 * d.rx, height: 2 * d.ry, 'class': 'glyph-body fill-fw' }));
			for (var i = -1; i <= 1; i++) g.appendChild(line(-d.rx, i * d.ry / 2, d.rx, i * d.ry / 2, { 'class': 'glyph-thin' }));
			g.appendChild(line(0, -d.ry, 0, -d.ry / 2, { 'class': 'glyph-thin' }));
			g.appendChild(line(-d.rx / 2, -d.ry / 2, -d.rx / 2, 0, { 'class': 'glyph-thin' }));
			g.appendChild(line(d.rx / 2, -d.ry / 2, d.rx / 2, 0, { 'class': 'glyph-thin' }));
			g.appendChild(line(-d.rx / 4, 0, -d.rx / 4, d.ry / 2, { 'class': 'glyph-thin' }));
			g.appendChild(line(d.rx / 4, 0, d.rx / 4, d.ry / 2, { 'class': 'glyph-thin' }));
		} else if (type === 'server') {
			g.appendChild(el('rect', { x: -d.rx, y: -d.ry, width: 2 * d.rx, height: 2 * d.ry, 'class': 'glyph-body fill-server' }));
			g.appendChild(line(-d.rx + 2, -d.ry / 3, d.rx - 2, -d.ry / 3, { 'class': 'glyph-fg-thin' }));
			g.appendChild(line(-d.rx + 2, d.ry / 3, d.rx - 2, d.ry / 3, { 'class': 'glyph-fg-thin' }));
			g.appendChild(el('circle', { cx: -d.rx + 4, cy: -2 * d.ry / 3, r: 1, 'class': 'glyph-dot' }));
			g.appendChild(el('circle', { cx: -d.rx + 4, cy: 2 * d.ry / 3, r: 1, 'class': 'glyph-dot' }));
		} else if (type === 'cloud') {
			g.appendChild(el('ellipse', { cx: 0, cy: 0, rx: d.rx, ry: d.ry, 'class': 'glyph-body fill-cloud glyph-dashed' }));
		} else if (type === 'host') {
			g.appendChild(el('rect', { x: -d.rx, y: -d.ry, width: 2 * d.rx, height: 2 * d.ry, 'class': 'glyph-body fill-host' }));
		} else {
			g.appendChild(el('rect', { x: -d.rx, y: -d.ry, width: 2 * d.rx, height: 2 * d.ry, 'class': 'glyph-body fill-box' }));
		}
	}

	function nodeById(id) {
		for (var i = 0; i < model.nodes.length; i++) if (model.nodes[i].id === id) return model.nodes[i];
		return null;
	}

	// Boundary point of a node along the direction to another point.
	function clipToBoundary(node, tx, ty) {
		var d = NODE_DEFS[node.type] || NODE_DEFS.box;
		var p = toPx(node.x, node.y);
		var dx = tx - p[0], dy = ty - p[1];
		if (!dx && !dy) return p;
		var t = 1 / Math.sqrt((dx * dx) / (d.rx * d.rx) + (dy * dy) / (d.ry * d.ry));
		return [p[0] + dx * Math.min(t, 1), p[1] + dy * Math.min(t, 1)];
	}

	// ---------- rendering ----------
	function render() {
		while (edgeLayer.firstChild) edgeLayer.removeChild(edgeLayer.firstChild);
		while (nodeLayer.firstChild) nodeLayer.removeChild(nodeLayer.firstChild);

		model.edges.forEach(function (e, idx) {
			var a = nodeById(e.from), b = nodeById(e.to);
			if (!a || !b) return;
			var pa = toPx(a.x, a.y), pb = toPx(b.x, b.y);
			var c1 = clipToBoundary(a, pb[0], pb[1]);
			var c2 = clipToBoundary(b, pa[0], pa[1]);
			var g = el('g', { 'class': 'edge' + (e.dashed ? ' edge-dashed' : '') + (selected && selected.kind === 'edge' && selected.index === idx ? ' selected' : '') });
			var hit = line(c1[0], c1[1], c2[0], c2[1], { 'class': 'edge-hit' });
			hit.addEventListener('click', function (ev) { onEdgeClick(ev, idx); });
			hit.addEventListener('dblclick', function (ev) { startLabelEdit('edge', idx, (c1[0] + c2[0]) / 2, (c1[1] + c2[1]) / 2 - 14); });
			g.appendChild(hit);
			g.appendChild(line(c1[0], c1[1], c2[0], c2[1], { 'class': 'edge-line' }));
			if (e.label) {
				var t = el('text', { x: (c1[0] + c2[0]) / 2, y: (c1[1] + c2[1]) / 2 - 6, 'class': 'edge-label' });
				t.textContent = e.label;
				g.appendChild(t);
			}
			edgeLayer.appendChild(g);
		});

		model.nodes.forEach(function (n) {
			var p = toPx(n.x, n.y);
			var g = el('g', {
				transform: 'translate(' + p[0] + ',' + p[1] + ')',
				'class': 'node' + (selected && selected.kind === 'node' && selected.id === n.id ? ' selected' : '') + (edgeSource === n.id ? ' edge-source' : ''),
			});
			g.dataset.id = n.id;
			drawGlyph(g, n.type);
			var t = el('text', { y: (NODE_DEFS[n.type] || NODE_DEFS.box).ry + 14, 'class': 'node-label' });
			t.textContent = n.label;
			g.appendChild(t);
			g.addEventListener('pointerdown', function (ev) { onNodePointerDown(ev, n.id); });
			g.addEventListener('dblclick', function (ev) { ev.stopPropagation(); startLabelEdit('node', n.id, p[0], p[1] - 24); });
			nodeLayer.appendChild(g);
		});

		syncState();
	}

	function syncState() {
		var json = JSON.stringify(model);
		stateInput.value = btoa(unescape(encodeURIComponent(json)));
	}

	// ---------- tools & interaction ----------
	function setTool(t) {
		tool = t;
		edgeSource = null;
		selected = null;
		document.querySelectorAll('#toolbar button').forEach(function (b) {
			b.classList.toggle('active', b.dataset.tool === t);
		});
		svg.classList.toggle('crosshair', t !== 'select');
		hint.textContent =
			t === 'select' ? 'Drag to move · double-click to rename · click to select, Del to remove' :
			t === 'delete' ? 'Click a node or edge to delete it' :
			t.indexOf('add:') === 0 ? 'Click on the canvas to place the ' + t.slice(4) :
			'Click a source node, then a target node';
		render();
	}

	document.querySelectorAll('#toolbar button').forEach(function (b) {
		b.addEventListener('click', function () { setTool(b.dataset.tool); });
	});

	var dragging = null;
	function onNodePointerDown(ev, id) {
		ev.stopPropagation();
		if (tool === 'delete') {
			model.edges = model.edges.filter(function (e) { return e.from !== id && e.to !== id; });
			model.nodes = model.nodes.filter(function (n) { return n.id !== id; });
			render();
			return;
		}
		if (tool === 'edge' || tool === 'edgeDashed') {
			if (!edgeSource) {
				edgeSource = id;
			} else if (edgeSource !== id) {
				model.edges.push({ from: edgeSource, to: id, label: '', dashed: tool === 'edgeDashed' });
				edgeSource = null;
			}
			render();
			return;
		}
		if (tool !== 'select') return;
		selected = { kind: 'node', id: id };
		dragging = { id: id, moved: false };
		svg.setPointerCapture(ev.pointerId);
		render();
	}

	svg.addEventListener('pointermove', function (ev) {
		if (!dragging) return;
		var pt = svgPoint(ev);
		var n = nodeById(dragging.id);
		if (!n) return;
		var cm = toCm(pt[0], pt[1]);
		n.x = cm[0]; n.y = cm[1];
		dragging.moved = true;
		render();
	});
	svg.addEventListener('pointerup', function () { dragging = null; });

	svg.addEventListener('click', function (ev) {
		if (tool.indexOf('add:') === 0) {
			var type = tool.slice(4);
			var pt = svgPoint(ev);
			var cm = toCm(pt[0], pt[1]);
			model.nodes.push({ id: nextId(), type: type, x: cm[0], y: cm[1], label: nextAutoLabel(type) });
			render();
			return;
		}
		if (tool === 'select') { selected = null; render(); }
	});

	function onEdgeClick(ev, idx) {
		ev.stopPropagation();
		if (tool === 'delete') {
			model.edges.splice(idx, 1);
			render();
			return;
		}
		if (tool === 'select') { selected = { kind: 'edge', index: idx }; render(); }
	}

	document.addEventListener('keydown', function (ev) {
		if (ev.key === 'Escape') { closeLabelEdit(false); if (tool !== 'select') setTool('select'); }
		if ((ev.key === 'Delete' || ev.key === 'Backspace') && selected && !labelEditor) {
			if (selected.kind === 'node') {
				model.edges = model.edges.filter(function (e) { return e.from !== selected.id && e.to !== selected.id; });
				model.nodes = model.nodes.filter(function (n) { return n.id !== selected.id; });
			} else {
				model.edges.splice(selected.index, 1);
			}
			selected = null;
			render();
		}
	});

	function svgPoint(ev) {
		var r = svg.getBoundingClientRect();
		return [ev.clientX - r.left, ev.clientY - r.top];
	}

	// ---------- inline label editing (window.prompt is NOT available in Electron webviews) ----------
	var labelEditor = null;
	function startLabelEdit(kind, ref, px, py) {
		closeLabelEdit(false);
		var current = kind === 'node' ? (nodeById(ref) || {}).label || '' : (model.edges[ref] || {}).label || '';
		var input = document.createElement('input');
		input.className = 'label-input';
		input.value = current;
		input.style.left = px + 'px';
		input.style.top = py + 'px';
		document.getElementById('wrap').appendChild(input);
		labelEditor = { input: input, kind: kind, ref: ref };
		setTimeout(function () { input.focus(); input.select(); }, 0);
		input.addEventListener('keydown', function (ev) {
			if (ev.key === 'Enter') closeLabelEdit(true);
			if (ev.key === 'Escape') closeLabelEdit(false);
			ev.stopPropagation();
		});
		input.addEventListener('blur', function () { closeLabelEdit(true); });
	}
	function closeLabelEdit(commit) {
		if (!labelEditor) return;
		var le = labelEditor;
		labelEditor = null;
		if (commit) {
			if (le.kind === 'node') {
				var n = nodeById(le.ref);
				if (n) n.label = le.input.value;
			} else if (model.edges[le.ref]) {
				model.edges[le.ref].label = le.input.value;
			}
			render();
		}
		le.input.remove();
	}

	setTool('select');
	render();
})();
