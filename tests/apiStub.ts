// Runtime stub for the types-only `api` module (see vitest.config.ts alias).
// The real Joplin runtime injects a global `joplin`; plugin code only calls
// into it from inside functions, so an inert object is enough for unit tests.
const joplin: any = {
	plugins: {
		dataDir: async () => '/tmp/joplin-tikz-test-data',
		installationDir: async () => '/tmp/joplin-tikz-test-install',
	},
};
export default joplin;
