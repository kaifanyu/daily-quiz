import { expect, test, type Page } from '@playwright/test';

test.beforeEach(async ({ request, page }) => {
	const response = await request.get('/api/library');
	expect(response.ok()).toBe(true);
	const library = await response.json();
	const reset = await request.put('/api/library', {
		headers: { origin: 'http://127.0.0.1:5184' },
		data: { version: 2, revision: library.revision, papers: [], concepts: [], attachments: {} }
	});
	expect(reset.ok()).toBe(true);
	await page.goto('/');
	await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
});

async function save(page: Page) {
	await page.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(page.locator('.manual-save-message')).toHaveText('Saved');
}

async function addPaper(page: Page) {
	await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
	await page.getByRole('button', { name: 'Add a paper', exact: false }).first().click();
	await page.getByLabel('Paper title', { exact: true }).fill('Year regression test');
	await page.getByLabel('Year', { exact: true }).fill('2023');
	await expect(page.getByLabel('Year', { exact: true })).toHaveAttribute('pattern', '[0-9]{4}');
	await page.locator('dialog[open] button[type="submit"]').click();
	await expect(page.locator('dialog[open]')).toHaveCount(0);
	await expect(
		page.getByRole('heading', { name: 'Year regression test', exact: true })
	).toBeVisible();
}

test('2023 creates, edits and reloads; the removed Writing Desk stays absent', async ({ page }) => {
	await addPaper(page);
	await save(page);
	await page.getByRole('button', { name: 'Edit details', exact: true }).click();
	await expect(page.getByLabel('Year', { exact: true })).toHaveValue('2023');
	await page.getByLabel('Year', { exact: true }).fill('abcd');
	expect(
		await page
			.getByLabel('Year', { exact: true })
			.evaluate((input: HTMLInputElement) => input.checkValidity())
	).toBe(false);
	await page.getByLabel('Year', { exact: true }).fill('2023');
	await page.locator('dialog[open] button[type="submit"]').click();
	await save(page);
	await page.reload();
	await expect(page.locator('.paper-meta')).toContainText('2023');
	await expect(page.getByText('The writing desk', { exact: false })).toHaveCount(0);
});

test('manual saving, keyboard shortcut and five-minute autosave retain the original behavior', async ({
	page,
	request
}) => {
	await page.clock.install();
	await page.reload();
	await addPaper(page);
	await expect(page.locator('.manual-save-message')).toContainText('Autosaves every 5 min');
	await page
		.getByRole('textbox', { name: 'What it does', exact: true })
		.fill('Saved with the bottom button.');
	await page.clock.fastForward(1000);
	expect((await (await request.get('/api/library')).json()).papers).toHaveLength(0);
	await save(page);
	await page
		.getByRole('textbox', { name: 'What it does', exact: true })
		.fill('Saved with Control S.');
	await page.keyboard.press('Control+s');
	await expect(page.locator('.manual-save-message')).toHaveText('Saved');
	await page
		.getByRole('textbox', { name: 'What it does', exact: true })
		.fill('Saved after five minutes.');
	await page.clock.fastForward(5 * 60 * 1000);
	await expect(page.locator('.manual-save-message')).toHaveText('Saved');
	const after = await (await request.get('/api/library')).json();
	expect(after.papers[0].notes['what-it-does']).toBe('Saved after five minutes.');
	await page.reload();
	await expect(page.getByRole('textbox', { name: 'What it does', exact: true })).toHaveValue(
		'Saved after five minutes.'
	);
});

test('failed saves retain the draft and can be retried', async ({ page }) => {
	await addPaper(page);
	await save(page);
	await page
		.getByRole('textbox', { name: 'What it does', exact: true })
		.fill('Keep this after a failed save.');
	await page.route('**/api/library', (route) =>
		route.request().method() === 'PUT'
			? route.fulfill({ status: 503, json: { message: 'Temporary test failure' } })
			: route.continue()
	);
	await page.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(page.locator('.manual-save-message')).toContainText('Not saved');
	await expect(page.getByRole('textbox', { name: 'What it does', exact: true })).toHaveValue(
		'Keep this after a failed save.'
	);
	await page.unroute('**/api/library');
	await save(page);
	await page.reload();
	await expect(page.getByRole('textbox', { name: 'What it does', exact: true })).toHaveValue(
		'Keep this after a failed save.'
	);
});

test('concepts save on mobile and Papers and the logo return to the collection', async ({
	page
}) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await expect(
		page
			.getByRole('navigation', { name: 'Main navigation' })
			.getByRole('link', { name: 'Daily Quiz', exact: true })
	).toHaveCount(0);
	await expect(page.getByRole('link', { name: 'Corkboards', exact: true })).toBeVisible();
	await page.getByRole('link', { name: 'Concepts', exact: true }).first().click();
	await page.getByRole('button', { name: 'Add a topic', exact: false }).first().click();
	await page.getByLabel('Topic name', { exact: true }).fill('Concept regression test');
	await page.locator('dialog[open] button[type="submit"]').click();
	await page.getByRole('textbox', { name: 'Notes', exact: true }).fill('Concepts still save.');
	await save(page);
	await expect(page.locator('.manual-save-controls')).toBeInViewport();
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
	await page.screenshot({ path: '.codex/notebook-fixed-mobile.png', fullPage: true });
	await page.getByRole('link', { name: 'Papers', exact: true }).first().click();
	await expect(
		page.getByRole('heading', { name: 'Research Paper Collection', exact: true })
	).toBeVisible();
	await page.getByRole('link', { name: 'Concepts', exact: true }).first().click();
	await page.getByRole('link', { name: 'Labbook home', exact: true }).click();
	await expect(
		page.getByRole('heading', { name: 'Research Paper Collection', exact: true })
	).toBeVisible();
});
