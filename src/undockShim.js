// undockShim.js — runs inside the UNDOCKED canvas window (a plain Electron
// BrowserWindow created by undock.ts), before canvasView.js.
//
// Its job: make the undocked window speak exactly the dialog's webviewApi
// protocol, so canvasView.js needs zero undock-specific code. The transport is
// a small file protocol inside <dataDir>/undock/<winId>/:
//
//   inbox.jsonl        view -> plugin, one JSON message per line (+__reqId)
//   outbox/<reqId>.json  plugin -> view, {ok, has, result} response files
//   heartbeat          view liveness stamp (the plugin sweeps stale windows)
//
// File-based on purpose: plugin code cannot register ipcMain handlers (it runs
// in the renderer), and every canvas message is user-action-paced anyway.
// If anything here fails, window.webviewApi stays absent and canvasView.js
// degrades through its own built-in guards — the same state as a very old
// Joplin build.

(function () {
	var cfg = (typeof window !== 'undefined' && window.__TKZ_UNDOCK__) || null;
	if (!cfg || !cfg.dir) return;

	var fs = null;
	try { fs = require('fs'); } catch (e) { fs = null; }
	if (!fs) return; // no Node access -> leave webviewApi absent (graceful degrade)

	var path = null;
	try { path = require('path'); } catch (e) { path = null; }

	var dir = cfg.dir;
	var inbox = path ? path.join(dir, 'inbox.jsonl') : dir + '/inbox.jsonl';
	var outboxDir = path ? path.join(dir, 'outbox') : dir + '/outbox';
	var heartbeatFile = path ? path.join(dir, 'heartbeat') : dir + '/heartbeat';

	var seq = 0;
	var POLL_MS = 60;
	var TIMEOUT_POLLS = 130; // ~8s — long enough for a slow export compile ack

	function beat() {
		try { fs.writeFileSync(heartbeatFile, String(Date.now())); } catch (e) { /* sweep cleans up */ }
	}

	function readResponse(reqId) {
		var f = path ? path.join(outboxDir, reqId + '.json') : outboxDir + '/' + reqId + '.json';
		var raw = fs.readFileSync(f, 'utf8');
		fs.unlinkSync(f); // one-shot: never answer the same request twice
		return JSON.parse(raw);
	}

	function postMessage(msg) {
		if (!msg || typeof msg !== 'object') return Promise.resolve(undefined);
		var reqId = 'r' + (++seq) + '_' + Date.now();
		var payload = {};
		for (var k in msg) if (Object.prototype.hasOwnProperty.call(msg, k)) payload[k] = msg[k];
		payload.__reqId = reqId;
		try { fs.appendFileSync(inbox, JSON.stringify(payload) + '\n'); } catch (e) {
			return Promise.resolve(undefined); // bridge dead — behave like "no plugin"
		}
		// Trace logs are fire-and-forget in the dialog too (handler returns
		// undefined); don't wait for a response file on every trace line.
		if (msg.type === 'tikzCanvas:log') return Promise.resolve(undefined);

		return new Promise(function (resolve) {
			var polls = 0;
			var timer = setInterval(function () {
				polls++;
				try {
					if (fs.existsSync(path ? path.join(outboxDir, reqId + '.json') : outboxDir + '/' + reqId + '.json')) {
						clearInterval(timer);
						var r = readResponse(reqId);
						resolve(r && r.ok ? (r.has ? r.result : undefined) : { ok: false, error: (r && r.error) || 'bridge error' });
						return;
					}
				} catch (e) { /* response not written yet */ }
				if (polls >= TIMEOUT_POLLS) {
					clearInterval(timer);
					resolve(undefined); // timeout: canvasView falls back to its baked init
				}
			}, POLL_MS);
		});
	}

	if (typeof window !== 'undefined') {
		window.webviewApi = { postMessage: postMessage };
		window.__tkzUndockBridge = { postMessage: postMessage, dir: dir };
	}

	// ---- Apply / Cancel: intercept the form submit canvasView performs and
	// turn it into a bridge message. On success the plugin side closes this
	// window; on failure show a banner and keep the user's work.
	function findField(form, name) {
		if (!form || !form.elements) return null;
		var el = form.elements[name];
		return el && typeof el.value === 'string' ? el.value : '';
	}

	function showError(text) {
		try {
			var old = document.getElementById('tkzShimBanner');
			if (old && old.parentNode) old.parentNode.removeChild(old);
			var d = document.createElement('div');
			d.id = 'tkzShimBanner';
			d.textContent = String(text || 'Something went wrong.');
			d.style.cssText = 'position:fixed;top:10px;left:50%;transform:translateX(-50%);z-index:99999;' +
				'background:#7a1f2b;color:#fff;padding:8px 16px;border-radius:6px;font:13px sans-serif;' +
				'max-width:80%;box-shadow:0 2px 10px rgba(0,0,0,.4);';
			document.body.appendChild(d);
			setTimeout(function () { try { if (d.parentNode) d.parentNode.removeChild(d); } catch (e) {} }, 9000);
		} catch (e) { /* banner is best-effort */ }
	}

	if (typeof document !== 'undefined') {
		document.addEventListener('submit', function (ev) {
			var form = ev.target;
			if (!form || !form.tagName || String(form.tagName).toLowerCase() !== 'form') return;
			ev.preventDefault();
			if (ev.stopPropagation) ev.stopPropagation();
			var state = findField(form, 'canvasState');
			var cancel = findField(form, 'canvasCancel') === '1';
			postMessage({ type: 'tikzCanvas:apply', state: state, cancel: cancel }).then(function (r) {
				if (r && r.ok === false) showError('Could not insert into the note: ' + r.error);
				// ok:true -> undock.ts closes this window (it holds the real reference).
			});
		}, true);

		// Native fullscreen toggle for the undocked window.
		document.addEventListener('keydown', function (ev) {
			if (ev && ev.key === 'F11') {
				ev.preventDefault();
				if (ev.stopPropagation) ev.stopPropagation();
				postMessage({ type: 'tikzCanvas:toggleFullscreen' });
			}
		}, true);
	}

	beat();
	var hbTimer = setInterval(beat, 2000);
	if (hbTimer && typeof hbTimer.unref === 'function') hbTimer.unref();
})();
