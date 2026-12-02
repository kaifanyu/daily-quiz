import { defineConfig } from '@playwright/test';

process.env.CORKBOARD_BASE_URL = 'http://127.0.0.1:5183';
export default defineConfig({
	testMatch: '**/corkboard*.e2e.ts',
	workers: 1,
	use: { baseURL: process.env.CORKBOARD_BASE_URL },
	webServer: {
		command: 'node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5183 --strictPort',
		url: process.env.CORKBOARD_BASE_URL,
		env: { LABBOOK_LOCAL_DIR: '.labbook/corkboard-publish-tests' },
		reuseExistingServer: !process.env.CI,
		timeout: 120_000
	}
});
