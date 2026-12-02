import { defineConfig } from '@playwright/test';

export default defineConfig({
	testMatch: '**/labbook.e2e.ts',
	workers: 1,
	use: { baseURL: 'http://127.0.0.1:5184' },
	webServer: {
		command: 'node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5184 --strictPort',
		url: 'http://127.0.0.1:5184',
		env: {
			LABBOOK_LOCAL_DIR: '.labbook/notebook-regression-tests',
			LABBOOK_STORAGE: 'local',
			WRANGLER_LOG_PATH: '.codex/wrangler-notebook-tests.log'
		},
		reuseExistingServer: false,
		timeout: 120_000
	}
});
