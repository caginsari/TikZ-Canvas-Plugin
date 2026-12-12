import { defineConfig } from 'vitest/config';
import * as path from 'path';

export default defineConfig({
	resolve: {
		alias: {
			// The production bundle resolves `import joplin from 'api'` to the
			// global Joplin injects; unit tests get this inert stub instead.
			api: path.resolve(__dirname, 'tests', 'apiStub.ts'),
		},
	},
	test: {
		environment: 'node',
		include: ['tests/**/*.test.ts'],
	},
});
