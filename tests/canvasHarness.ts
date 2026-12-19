// ---------------------------------------------------------------------------
// Shared fake-DOM harness for driving the REAL canvasView.js under Node.
//
// The view is browser code, so a minimal DOM stub is installed at import
// time; the IIFE in canvasView.js then boots against it exactly like it does
// in Joplin's dialog webview (no webviewApi → inline fallback init). State is
// read back through the same hidden form field ("canvasState") that Joplin
// uses when Apply is clicked — i.e. the exported model itself.
//
// renderInspector() writes the inspector as an HTML string and then grabs
// the inputs by id — onInnerHTML materializes those fake elements whenever
// that happens, picking up value="..." / selected options the way a browser
// would parse them.
// ---------------------------------------------------------------------------

import { expect } from 'vitest';

type El = any;

export const registry: Record<string, El> = {};
const docListeners: Record<string, Array<(...a: any[]) => void>> = {};

function makeEl(tag: string): El {
	const el: El = {
		tagName: String(tag).toUpperCase(),
		children: [] as El[],
		parent: null as El | null,
		_attrs: {} as Record<string, string>,
		dataset: {} as Record<string, string>,
		_classes: new Set<string>(),
		style: {} as Record<string, any>,
		listeners: {} as Record<string, Array<(...a: any[]) => void>>,
		clientWidth: 0, clientHeight: 0,
		offsetLeft: 0, offsetTop: 0,
		hidden: false, disabled: false, checked: false, value: '', spellcheck: true,
		_text: '', _innerHTML: '',
	};
	el.classList = {
		add: (...c: string[]) => c.forEach((x) => el._classes.add(x)),
		remove: (...c: string[]) => c.forEach((x) => el._classes.delete(x)),
		toggle: (c: string, force?: boolean) => {
			const want = force === undefined ? !el._classes.has(c) : force;
			if (want) el._classes.add(c); else el._classes.delete(c);
		},
		contains: (c: string) => el._classes.has(c),
	};
	Object.defineProperty(el, 'textContent', { get: () => el._text, set: (v: string) => { el._text = String(v); } });
	Object.defineProperty(el, 'className', {
		get: () => Array.from(el._classes).join(' '),
		set: (v: string) => { el._classes = new Set(String(v).split(/\s+/).filter(Boolean)); },
	});
	Object.defineProperty(el, 'innerHTML', {
		get: () => el._innerHTML,
		// v0.9.3: library cards / preview boxes get REAL child materialization —
		// the view queries them with classWithin (lib-preview → lib-pending /
		// lib-imgpending) and swaps their innerHTML, so a string-only stub could
		// never exercise the imported-preview path (bug-hunt cycle 13).
		set: (v: string) => {
			el._innerHTML = String(v);
			if (el._classes && (el._classes.has('lib-card') || el._classes.has('lib-preview'))) {
				el.children.slice().forEach((c: El) => el.removeChild(c));
				if (el._classes.has('lib-card')) {
					const mk = (cls: string): El => { const d = makeEl('div'); d.setAttribute('class', cls); return d; };
					if (/class="lib-head"/.test(el._innerHTML)) el.appendChild(mk('lib-head'));
					const prev = mk('lib-preview');
					const ph = /<span class="([^"]*lib-(?:pending|imgpending)[^"]*)"/.exec(el._innerHTML);
					if (ph) { const s = makeEl('span'); s.setAttribute('class', ph[1]); prev.appendChild(s); }
					el.appendChild(prev);
					if (/class="lib-sub"/.test(el._innerHTML)) el.appendChild(mk('lib-sub'));
				}
			}
			onInnerHTML(el);
		},
	});
	el.click = () => {
		const e: any = { target: el, button: 0, stopPropagation: () => { }, preventDefault: () => { } };
		(el.listeners.click || []).slice().forEach((f) => f(e));
	};
	el.setAttribute = (k: string, v: string) => {
		el._attrs[k] = String(v);
		if (k === 'data-id') el.dataset.id = String(v);
		if (k === 'class') el._classes = new Set(String(v).split(/\s+/).filter(Boolean)); // keep classList in sync
	};
	el.getAttribute = (k: string) => (k in el._attrs ? el._attrs[k] : null);
	// v0.9.3: dataset ↔ attribute sync (real DOM parity). The view sets
	// card.dataset.lib = 'img:…' and the preview helpers look it up with
	// getAttribute('data-lib') — a plain object stub made every imported card
	// invisible to refreshLibImageCards/fetchMissingPreviews (cycle-13 hunt).
	const _ds: Record<string, string> = {};
	el.dataset = new Proxy(_ds, {
		set: (t, k: string, v) => {
			const s = String(v);
			t[k] = s;
			el._attrs['data-' + String(k).replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())] = s;
			return true;
		},
	});
	// Real DOM parity (Graphic Styles v0.8.4): the view clears presentation
	// attributes with removeAttribute when a style field goes back to default.
	el.removeAttribute = (k: string) => { delete el._attrs[k]; };
	el.appendChild = (c: El) => { c.parent = el; el.children.push(c); return c; };
	el.insertBefore = (c: El, ref: El | null) => {
		c.parent = el;
		const i = ref ? el.children.indexOf(ref) : -1;
		el.children.splice(i === -1 ? el.children.length : i, 0, c);
		return c;
	};
	el.removeChild = (c: El) => { const i = el.children.indexOf(c); if (i >= 0) el.children.splice(i, 1); c.parent = null; return c; };
	// v0.9.1: the merged content layer swaps single <g>s in place (lightRender for
	// dragged nodes and their links) — the fake DOM needs replaceChild too.
	el.replaceChild = (nu: El, old: El) => {
		const i = el.children.indexOf(old);
		if (i < 0) return old;
		el.children[i] = nu;
		nu.parent = el;
		old.parent = null;
		return old;
	};
	Object.defineProperty(el, 'firstChild', { get: () => el.children[0] || null });
	Object.defineProperty(el, 'parentNode', { get: () => el.parent });
	Object.defineProperty(el, 'nextSibling', {
		get: () => {
			if (!el.parent) return null;
			const sibs = el.parent.children;
			return sibs[sibs.indexOf(el) + 1] || null;
		},
	});
	el.addEventListener = (t: string, f: (...a: any[]) => void) => { (el.listeners[t] = el.listeners[t] || []).push(f); };
	// Real DOM parity (v0.8.10 endSourceEdit): the view detaches its own blur
	// handler before removing the source editor — without removeEventListener on
	// the fake El, every source-commit test died inside endSourceEdit.
	el.removeEventListener = (t: string, f: (...a: any[]) => void) => {
		const list = el.listeners[t];
		if (!list) return;
		const i = list.indexOf(f);
		if (i !== -1) list.splice(i, 1);
	};
	el.contains = (c: El) => { let n: El | null = c; while (n) { if (n === el) return true; n = n.parent; } return false; };
	el.querySelector = (sel: string) => findInTree(el, sel);
	// Simple class-selector walker (".foo, .bar") — enough for the library
	// search filter and menu-free DOM walks in tests.
	el.querySelectorAll = (sel: string) => {
		const classes = sel.split(',').map((p) => p.trim().replace(/^\./, '')).filter(Boolean);
		const out: El[] = [];
		(function walk(n: El) {
			n.children.forEach((c: El) => {
				if (classes.some((k) => c._classes && c._classes.has(k))) out.push(c);
				walk(c);
			});
		})(el);
		return out;
	};
	el.getBoundingClientRect = () => ({ left: 0, top: 0, right: 1200, bottom: 700 });
	el.focus = () => { }; el.select = () => { };
	el.blur = () => { fire(el, 'blur', {}); };
	el.remove = () => { if (el.parent) el.parent.removeChild(el); };
	el.setPointerCapture = () => { };
	Object.defineProperty(el, 'id', {
		get: () => el._id,
		set: (v: string) => { el._id = v; if (v) registry[v] = el; },
	});
	return el;
}

function findInTree(root: El, sel: string): El | null {
	const m = /^g\.node\[data-id="(.+)"\]$/.exec(sel);
	if (!m) return null;
	for (const c of root.children) {
		if (c.tagName === 'G' && c._classes.has('node') && c.dataset.id === m[1]) return c;
	}
	return null;
}

// Returns the tag AND its end index — the block slice must start at the tag's
// position in the html, not at the tag string's length (that bug made every
// non-first <select> parse the FIRST select's options).
function tagFor(html: string, id: string): { tag: string; end: number } {
	const re = new RegExp(`<\\w+[^>]*id="${id}"[^>]*>`);
	const m = re.exec(html);
	return m ? { tag: m[0], end: m.index + m[0].length } : { tag: '', end: 0 };
}

function onInnerHTML(el: El): void {
	if (el.id !== 'inspectorBody') return; // sourceView HTML is never read back
	// v0.8.4: materialized controls whose id vanished from the new render must
	// also leave the registry — real getElementById would return null, and tests
	// assert absence (e.g. shapes have no dash-pattern select).
	el.children.slice().forEach((old) => {
		if (!old._inspChild) return;
		if (registry[old.id] === old) delete registry[old.id];
		el.removeChild(old);
	});
	const html = el._innerHTML;
	// v0.8.4: the inspector grew Graphic-Styles controls with `gs*` ids — they
	// are materialized like the classic `insp*` ones.
	for (const m of html.matchAll(/id="((?:insp|gs)\w+)"/g)) {
		const id = m[1];
		// v0.8.5: the Label textarea carries its content between tags like
		// inspSnippet's programmatic value — materialize it as .value so the
		// fake DOM matches what a real browser shows.
		const child = makeEl(id === 'inspSnippet' || id === 'inspNodeLabel' ? 'textarea' : 'input');
		child.id = id;
		child._inspChild = true;
		if (id !== 'inspSnippet') {
			const { tag, end } = tagFor(html, id);
			if (tag.startsWith('<select')) {
				const block = html.slice(end, html.indexOf('</select>', end));
				const selM = /<option value="([^"]*)" selected>/.exec(block);
				child.value = selM ? selM[1] : '';
			} else if (id === 'inspNodeLabel') {
				const cM = /<textarea id="inspNodeLabel"[^>]*>([\s\S]*?)<\/textarea>/.exec(html);
				child.value = cM ? cM[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&') : '';
			} else {
				const vM = /value="([^"]*)"/.exec(tag);
				child.value = vM ? vM[1] : '';
				// v0.8.5: checkboxes mirror their `checked` attribute — the real
				// DOM initialises .checked from it, and the view reads .checked
				// when combining B+I into 'bolditalic'.
				if (/type="checkbox"/.test(tag)) child.checked = /\bchecked\b/.test(tag);
			}
		}
		el.appendChild(child);
	}
}

// Real elements expose .click(); the fake DOM needs the same so view code
// that drives buttons programmatically (menu actions) works in tests.
// Installed per-element below once `fire` exists (see makeEl tail).

// Opens a custom colour dropdown (v0.3.9) and picks an entry by name — the
// replacement for driving the old native <select id="fmtTextColor">.
export function pickColor(toggleId: string, color: string): void {
	const t = registry[toggleId] as El;
	expect(t).toBeTruthy();
	fire(t, 'click', {});
	let pop: El | null = null;
	for (const c of bodyEl.children.slice().reverse()) {
		if (c._classes.has('color-pop') && !c.hidden) { pop = c; break; }
	}
	expect(pop).toBeTruthy();
	const opt = (pop as El).children.find((c: El) => c.dataset.color === color);
	expect(opt).toBeTruthy();
	fire(opt as El, 'click', {});
}

export function fire(el: El, type: string, ev: Record<string, any> = {}): void {
	const e: any = Object.assign({
		target: el, button: 0, clientX: 0, clientY: 0, pointerId: 1,
		shiftKey: false, ctrlKey: false, metaKey: false, key: '',
		stopPropagation: () => { }, preventDefault: () => { }, dataTransfer: null,
	}, ev);
	(el.listeners[type] || []).slice().forEach((f) => f(e));
}

const bodyEl = makeEl('body');
export const testBody = bodyEl;
// The view registers its key handlers on `document`, not on the body.
/** Fire a document-level event (paste etc.) through the harness's listener map. */
export function docFire(type: string, ev: Record<string, any> = {}): void {
	const e: any = Object.assign({ target: bodyEl, preventDefault: () => { }, stopPropagation: () => { } }, ev);
	(docListeners[type] || []).slice().forEach((f) => f(e));
}

export function docKeyDown(ev: Record<string, any> = {}): void {
	const e: any = Object.assign({
		target: bodyEl, button: 0, clientX: 0, clientY: 0, pointerId: 1,
		shiftKey: false, ctrlKey: false, metaKey: false, key: '',
		stopPropagation: () => { }, preventDefault: () => { }, dataTransfer: null,
	}, ev);
	(docListeners['keydown'] || []).slice().forEach((f) => f(e));
}
const documentStub: any = {
	body: bodyEl,
	createElement: (t: string) => makeEl(t),
	createElementNS: (_ns: string, t: string) => makeEl(t),
	getElementById: (id: string) => registry[id] || null,
	querySelectorAll: (sel: string) => {
		if (sel === '[data-tool]') {
			const out: El[] = [];
			(function walk(n: El): void {
				n.children.forEach((c: El) => { if (c.dataset && c.dataset.tool !== undefined) out.push(c); walk(c); });
			})(toolButtonsEl);
			return out;
		}
		if (sel === '.section-title') {
			const out: El[] = [];
			(function walk(n: El): void {
				n.children.forEach((c: El) => { if (c._classes && c._classes.has('section-title')) out.push(c); walk(c); });
			})(registry['libraryWrap']);
			return out;
		}
		// Generic single-class fallback (§4.2 preview streaming): walk the test
		// body so view code querying static dialog markup (e.g. '.lib-card') can
		// be driven here too. The two scoped selectors above keep priority.
		const m = /^\.([\w-]+)$/.exec(sel);
		if (m) {
			const out: El[] = [];
			(function walk(n: El): void {
				n.children.forEach((c: El) => { if (c._classes && c._classes.has(m[1])) out.push(c); walk(c); });
			})(bodyEl);
			return out;
		}
		return [];
	},
	querySelector: () => null,
	addEventListener: (t: string, f: (...a: any[]) => void) => { (docListeners[t] = docListeners[t] || []).push(f); },
	activeElement: null as El | null,
};

function registerId(id: string, el: El): void { el.id = id; } // the id setter registers in `registry`

export const svgEl = makeEl('svg'); svgEl.clientWidth = 1200; svgEl.clientHeight = 700;
registerId('canvas', svgEl);
for (const id of ['banner', 'sourceView', 'inspectorBody', 'canvasWrap', 'stMode', 'stSel', 'stEl', 'stPerf', 'stHint',
	'zoomPct', 'emptyState', 'undoBtn', 'redoBtn', 'zoomIn', 'zoomOut', 'zoom100', 'zoomFit', 'srcCopyBtn',
	'srcEditBtn', 'insertBtn', 'stOk', 'figureTabs', 'exportSvgBtn', 'exportPngBtn', 'exportPdfBtn', 'exportTikzBtn', 'snapBtn',
	'libraryWrap', 'libImportBar', 'importHint', 'importNameInput', 'libImportBtn',
	'importFolderBtn', 'importFilesBtn', 'importCancelBtn',
	'toolbar', 'canvasSettings', 'setIconOnly', 'setGrid', 'setSnap', 'setRenderColor', 'setRenderBw', 'settingsCloseBtn',
	// v0.9.5: render output controls (background + region)
	'setRenderBg', 'setRenderBgColor', 'setRenderRegion', 'setRegionRow', 'setRegionX', 'setRegionY', 'setRegionW', 'setRegionH',
	'styleToggleBtn', 'boldBtn', 'italicBtn', 'underlineBtn', 'fmtTextColorBtn', 'edgeStyleDd', 'edgeArrowDd', 'edgeRouteDd', 'insertImageInput',
	'textColorSwatch', 'gridBtn', 'footerZoom', 'lnCol', 'rightPanel',
	'tabConfirm', 'tabConfirmMsg', 'tabConfirmSub', 'tabConfirmCancel', 'tabConfirmOk', 'leftPanel',
	'libSearch', 'menuLayer', 'helpOverlay', 'helpCloseBtn', 'applyBtn', 'cancelBtn', 'labelFontDd', 'labelSizeDd',
	'alignLeftBtn', 'alignCenterHBtn', 'alignRightBtn', 'alignTopBtn', 'alignMiddleVBtn', 'distHBtn', 'distVBtn', 'bringFwdBtn', 'sendBwdBtn', 'overlayLayer', 'mathLayer',
	'canvasCancel', 'menuFile', 'menuEdit', 'menuView', 'menuInsert', 'menuFormat',
	'menuTools', 'menuHelp',
	'fillColorInput', 'strokeColorInput', 'strokeWidthDd', 'bgColorInput', 'bgDefaultBtn']) {
	registerId(id, makeEl('div'));
}
// v0.9.3: libraryWrap must be IN the document tree — the view queries
// document.querySelectorAll('.lib-card') for the preview stream (fetchMissingPreviews
// + refreshLibImageCards), which walks bodyEl.
bodyEl.appendChild(registry['libraryWrap']);
// The template ships these overlays hidden; mirror that in the fixture.
registry['tabConfirm'].hidden = true;
registry['canvasSettings'].hidden = true;

// Static library category sections mirror the dialog HTML so the collapsible-
// category binding (canvasView init) has something to bind to.
(function buildLibSections(): void {
	['Network', 'Basic', 'Electrical & Electronic', 'Physics', 'EM & Antenna'].forEach((name) => {
		const sec = makeEl('div');
		sec.setAttribute('class', 'lib-section');
		const title = makeEl('div');
		title.setAttribute('class', 'section-title');
		title.textContent = name;
		const grid = makeEl('div');
		grid.setAttribute('class', 'lib-grid');
		sec.appendChild(title);
		sec.appendChild(grid);
		registry['libraryWrap'].appendChild(sec);
	});
})();
// The Source panel lives inside the left panel body in the dialog HTML; give
// it a parent so startSourceEdit() can insert its editor next to it.
const sourceBody = makeEl('div');
sourceBody.appendChild(documentStub.getElementById('sourceView')!);
const rulerTop = makeEl('svg'); rulerTop.clientWidth = 800; rulerTop.clientHeight = 24; registerId('rulerTop', rulerTop);
const rulerLeft = makeEl('svg'); rulerLeft.clientWidth = 24; rulerLeft.clientHeight = 650; registerId('rulerLeft', rulerLeft);

// Tool buttons are built by the VIEW itself (TOOLS registry in canvasView.js)
// inside #toolButtons; toolbarBtns is filled from that container at boot.
export const toolbarBtns: El[] = [];
const toolButtonsEl = makeEl('span'); registerId('toolButtons', toolButtonsEl);
function collectToolButtons(): void {
	toolbarBtns.length = 0;
	(function walk(n: El): void {
		n.children.forEach((c: El) => { if (c.dataset && c.dataset.tool !== undefined) toolbarBtns.push(c); walk(c); });
	})(toolButtonsEl);
}

// Boot the real view against the stub.
(globalThis as any).window = {
	addEventListener: () => { },
	// Minimal localStorage stub so persisted UI prefs (icon-only mode) are testable.
	localStorage: (() => {
		const store: Record<string, string> = {};
		return {
			getItem: (k: string) => (k in store ? store[k] : null),
			setItem: (k: string, v: string) => { store[k] = String(v); },
			removeItem: (k: string) => { delete store[k]; },
		};
	})(),
};
(globalThis as any).document = documentStub;

export async function bootView(): Promise<void> {
	await import('../src/canvasView');
	collectToolButtons(); // the view builds its own toolbar (TOOLS registry)
}

/** The ACTIVE figure's model, read back through the hidden canvasState form field. */
export function exportedModel(): any {
	const stateEl = registry['canvasState']!;
	const json = decodeURIComponent(escape(atob(stateEl.value)));
	const parsed = JSON.parse(json);
	if (parsed && parsed.v === 2 && Array.isArray(parsed.figures)) {
		const i = Math.max(0, Math.min(parsed.active ?? 0, parsed.figures.length - 1));
		return parsed.figures[i].model;
	}
	return parsed.model; // legacy single-figure state
}

/** The full v2 state (all figures + dirty flags), for multi-figure tests. */
export function exportedState(): any {
	const stateEl = registry['canvasState']!;
	return JSON.parse(decodeURIComponent(escape(atob(stateEl.value))));
}
