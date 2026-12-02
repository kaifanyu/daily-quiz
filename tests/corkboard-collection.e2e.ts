import { test, expect, type Page } from '@playwright/test';
import { emptyBoard } from '../src/lib/corkboard/board';

async function createBoard(page: Page, name: string) {
	await page.goto('/corkboard');
	await page.getByRole('button', { name: 'New corkboard', exact: true }).click();
	await expect(page.getByLabel('Corkboard name')).toBeFocused();
	await page.getByLabel('Corkboard name').fill(name);
	await page.getByRole('button', { name: 'Create corkboard', exact: true }).click();
	await expect(page.getByLabel('Board name', { exact: true })).toHaveValue(name);
	await expect(page.locator('.save-status')).toHaveText('Saved in this browser');
	return new URL(page.url()).pathname;
}

test('creates independent named boards, preserves drafts and publishes renames to the dashboard', async ({
	page,
	request
}) => {
	const suffix = crypto.randomUUID().slice(0, 8);
	const firstName = `Alpha research ${suffix}`;
	const secondName = `Beta research ${suffix}`;
	const first = await createBoard(page, firstName);
	await page.getByLabel('Board name', { exact: true }).fill(`Private draft ${suffix}`);
	await page.getByLabel('Board name', { exact: true }).press('Tab');
	await expect(page.locator('.save-status')).toHaveText('Saved in this browser');
	await page.getByRole('link', { name: 'Back to corkboards' }).click();
	await expect(page.getByRole('link', { name: `Edit ${firstName}`, exact: true })).toBeVisible();
	const second = await createBoard(page, secondName);
	expect(second).not.toBe(first);
	await expect(page.locator('.board-card')).toHaveCount(0);
	// Leaving a named editor must never create/overwrite the legacy draft key.
	expect(
		await page.evaluate(
			() =>
				new Promise((resolve, reject) => {
					const open = indexedDB.open('daily-quiz-corkboard', 1);
					open.onerror = () => reject(open.error);
					open.onsuccess = () => {
						const db = open.result;
						const read = db.transaction('boards').objectStore('boards').get('website-draft');
						read.onsuccess = () => {
							db.close();
							resolve(read.result ?? null);
						};
						read.onerror = () => {
							db.close();
							reject(read.error);
						};
					};
				})
		)
	).toBeNull();
	await page.goto(first);
	await expect(page.getByLabel('Board name', { exact: true })).toHaveValue(
		`Private draft ${suffix}`
	);
	await page.getByRole('button', { name: 'Save to website', exact: true }).click();
	await expect(page.locator('.board-publishing')).toContainText('Saved to website');
	await page.getByRole('link', { name: 'Back to corkboards' }).click();
	await expect(
		page.getByRole('link', { name: `Edit Private draft ${suffix}`, exact: true })
	).toBeVisible();
	await page.getByLabel('Search corkboards').fill(suffix);
	await page.getByLabel('Sort by').selectOption('name');
	await expect(page.locator('.corkboard-card .card-title')).toHaveText([
		secondName,
		`Private draft ${suffix}`
	]);
	await page.getByLabel('Search corkboards').fill(`missing-${suffix}`);
	await expect(
		page.getByRole('heading', { name: 'No corkboards match your search.' })
	).toBeVisible();
	await page.getByRole('button', { name: 'clear your search' }).click();
	await page.getByRole('link', { name: `Edit ${secondName}`, exact: true }).click();
	await expect(page.getByLabel('Board name', { exact: true })).toHaveValue(secondName);
	expect((await (await request.get(`/api${first}`)).json()).board.name).toBe(
		`Private draft ${suffix}`
	);
	expect((await (await request.get(`/api${second}`)).json()).board.name).toBe(secondName);
	await page.getByRole('link', { name: 'View published board' }).click();
	await expect(page.getByRole('heading', { name: secondName })).toBeVisible();
	await page.getByRole('link', { name: 'Edit board', exact: true }).click();
	await expect(page.getByLabel('Board name', { exact: true })).toHaveValue(secondName);
});

test('legacy browser drafts stay discoverable without leaking into new boards', async ({
	page
}) => {
	await page.goto('/corkboard/default');
	await expect(page.locator('.save-status')).toHaveText('Saved in this browser');
	await page.getByLabel('Board name', { exact: true }).fill('Original browser draft');
	await page.getByLabel('Board name', { exact: true }).press('Tab');
	await expect(page.locator('.save-status')).toHaveText('Saved in this browser');
	await page.getByRole('link', { name: 'Back to corkboards' }).click();
	await expect(page.locator('a.corkboard-card[href="/corkboard/default"]')).toBeVisible();
	await createBoard(page, 'A fresh empty board');
	await expect(page.getByLabel('Board name', { exact: true })).toHaveValue('A fresh empty board');
	await page.goto('/corkboard/default');
	await expect(page.getByLabel('Board name', { exact: true })).toHaveValue(
		'Original browser draft'
	);
});

test('collection and create form work on mobile with long names', async ({ page }, testInfo) => {
	await page.setViewportSize({ width: 390, height: 844 });
	const name = `${crypto.randomUUID().slice(0, 8)} ${'connections '.repeat(7)}`;
	await createBoard(page, name.trim());
	await page.getByRole('link', { name: 'Back to corkboards' }).click();
	await page.getByLabel('Search corkboards').fill(name.trim());
	await expect(page.locator('.corkboard-card')).toHaveCount(1);
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
	await page.screenshot({ path: testInfo.outputPath('collection-mobile.png'), fullPage: true });
	await page.getByRole('button', { name: 'New corkboard', exact: true }).click();
	await expect(page.getByLabel('Corkboard name')).toBeFocused();
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
	await page.getByRole('button', { name: 'Cancel', exact: true }).click();
	await expect(page.getByLabel('Corkboard name')).toHaveCount(0);
});

test('creation validates names and owner access; unknown boards return 404', async ({
	request
}) => {
	const origin = 'http://127.0.0.1:5183';
	for (const name of ['   ', 'x'.repeat(101)]) {
		const response = await request.post('/corkboard?/create', {
			form: { name },
			headers: { origin, accept: 'application/json' }
		});
		expect(await response.json()).toMatchObject({ type: 'failure', status: 400 });
	}
	expect(
		(
			await request.post('/corkboard?/create', {
				form: { name: 'No access' },
				headers: { host: '127.0.0.2:5183', origin: 'http://127.0.0.2:5183' }
			})
		).status()
	).toBe(401);
	expect(
		(
			await request.post('/corkboard?/create', {
				form: { name: 'Cross origin' },
				headers: { origin: 'https://untrusted.example' }
			})
		).status()
	).toBe(403);
	for (const id of ['not-a-board', crypto.randomUUID()]) {
		expect((await request.get(`/corkboard/${id}`)).status()).toBe(404);
		expect((await request.get(`/api/corkboard/${id}`)).status()).toBe(404);
		expect(
			(
				await request.put(`/api/corkboard/${id}`, {
					data: { revision: 0, board: emptyBoard() },
					headers: { origin }
				})
			).status()
		).toBe(404);
	}
	const dashboard = await request.get('/corkboard');
	expect(await dashboard.text()).not.toContain('Your corkboards could not be loaded.');
});
