// Minimal 'vitest' stand-in for the standalone v0.8.8 boot smoke (no test
// runner on this host — see HANDOFF item 18). Matchers are no-op chains; the
// smoke asserts on captured postMessage traffic instead of vitest expectations.
const noop = () => {};
function chain() {
	return new Proxy(noop, {
		get(_t, prop) {
			if (prop === 'then') return undefined; // never look thenable
			return chain();
		},
		apply() { return chain(); },
	});
}
module.exports = {
	expect: () => chain(),
	describe: (_n, f) => f(),
	it: (_n, f) => f(),
	test: (_n, f) => f(),
	beforeEach: noop, afterEach: noop, beforeAll: noop, afterAll: noop,
	vi: { useFakeTimers: noop, useRealTimers: noop, advanceTimersByTime: noop },
};
