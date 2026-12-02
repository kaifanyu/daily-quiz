import { test, expect } from '@playwright/test';
import { emptyBoard, makeCard } from '../src/lib/corkboard/board';

const image =
	'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aB1cAAAAASUVORK5CYII=';
const fixture = () => ({
	...emptyBoard(),
	name: 'Shared research',
	cards: [
		{ ...makeCard('image', { x: 160, y: 160 }), id: 'picture', title: 'Research image', image },
		{
			...makeCard('paper', { x: 460, y: 160 }),
			id: 'writing',
			title: 'Research notes',
			text: '# Shared findings\n\n**A complete note** with $x^2$ and an embedded image.\n\n![Diagram](attachment:diagram)',
			attachments: { diagram: { name: 'diagram.png', mime: 'image/png' as const, data: image } },
			url: 'https://example.com/paper'
		}
	],
	threads: [{ id: 'thread', from: 'picture', to: 'writing' }]
});

test('edits during a save remain a draft, and importing after a save uses the latest revision', async ({
	page,
	request
}) => {
	await page.goto('/corkboard/default');
	await expect(page.locator('.save-status')).toHaveText('Saved in this browser');
	await page.getByLabel('Board name').fill('First website save');
	await page.getByLabel('Board name').press('Tab');
	let release!: () => void;
	let started!: () => void;
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	const saving = new Promise<void>((resolve) => {
		started = resolve;
	});
	await page.route('**/api/corkboard/default', async (route) => {
		started();
		await gate;
		await route.continue();
	});
	await page.getByRole('button', { name: 'Save to website', exact: true }).click();
	await saving;
	await page.getByLabel('Board name').fill('Changed during save');
	await page.getByLabel('Board name').press('Tab');
	release();
	await expect(page.getByRole('button', { name: 'Save to website', exact: true })).toBeEnabled();
	await expect(page.locator('.board-publishing')).toContainText('Draft changes are not public');
	expect((await (await request.get('/api/corkboard/default')).json()).board.name).toBe(
		'First website save'
	);
	const next = { ...fixture(), name: 'Imported after saving' };
	await page.getByLabel('Import board backup').setInputFiles({
		name: 'board.json',
		mimeType: 'application/json',
		buffer: Buffer.from(JSON.stringify(next))
	});
	await page.getByRole('button', { name: 'Save to website', exact: true }).click();
	await expect(page.locator('.board-publishing')).toContainText('Saved to website');
	expect((await (await request.get('/api/corkboard/default')).json()).board.name).toBe(
		'Imported after saving'
	);
});

test('owner publishes images, notes and threads; a fresh browser reads the saved board', async ({
	page,
	browser,
	request
}, testInfo) => {
	await page.goto('/corkboard/default');
	await expect(page.locator('.save-status')).toHaveText('Saved in this browser');
	const board = fixture();
	await page.getByLabel('Import board backup').setInputFiles({
		name: 'board.json',
		mimeType: 'application/json',
		buffer: Buffer.from(JSON.stringify(board))
	});
	await page.getByRole('button', { name: 'Save to website', exact: true }).click();
	await expect(page.locator('.board-publishing')).toContainText('Saved to website');
	const remote = await (await request.get('/api/corkboard/default')).json();
	expect(remote.board).toEqual(board);
	const viewer = await browser.newContext({ viewport: { width: 1280, height: 900 } });
	const publicPage = await viewer.newPage();
	await publicPage.goto(`${testInfo.project.use.baseURL}/corkboard/default?view=public`);
	await expect(publicPage.locator('.board-card')).toHaveCount(2);
	await expect(
		publicPage.getByRole('button', { name: 'Save to website', exact: true })
	).toHaveCount(0);
	await expect(publicPage.locator('.red-thread')).toHaveCount(1);
	expect(
		await publicPage
			.locator('.pinned-image')
			.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)
	).toBe(true);
	await publicPage.screenshot({ path: testInfo.outputPath('public-desktop.png') });
	await publicPage.getByRole('button', { name: 'Read Research notes', exact: true }).click();
	await expect(publicPage.locator('.public-card-list')).toBeVisible();
	await expect(publicPage.locator('.public-card-list')).toContainText('A complete note');
	await expect(publicPage.locator('.public-card-list img')).toHaveCount(2);
	await expect(publicPage.getByRole('link', { name: 'Open linked source' })).toHaveAttribute(
		'href',
		'https://example.com/paper'
	);
	await publicPage.setViewportSize({ width: 390, height: 844 });
	await publicPage.screenshot({ path: testInfo.outputPath('public-mobile-reading.png') });
	await publicPage.getByRole('button', { name: 'Show board' }).click();
	await publicPage.getByRole('button', { name: 'Fit board to screen' }).click();
	await publicPage.screenshot({ path: testInfo.outputPath('public-mobile.png') });
	expect(await publicPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
		true
	);
	const html = await (await request.get('/corkboard/default?view=public')).text();
	expect(html).toContain('Shared findings');
	expect(html).toContain(image);
	await viewer.close();
});

test('conflicts and failed saves preserve the draft and the published version', async ({
	page,
	request
}) => {
	await page.goto('/corkboard/default');
	await expect(page.locator('.save-status')).toHaveText('Saved in this browser');
	await page.getByLabel('Board name').fill('My unsaved draft');
	await page.getByLabel('Board name').press('Tab');
	const old = await (await request.get('/api/corkboard/default')).json();
	const newer = { ...old, board: { ...old.board, name: 'Newer website version' } };
	expect(
		(
			await request.put('/api/corkboard/default', {
				data: newer,
				headers: { origin: 'http://127.0.0.1:5183' }
			})
		).ok()
	).toBe(true);
	await page.getByRole('button', { name: 'Save to website', exact: true }).click();
	await expect(page.getByRole('alert')).toContainText('Another tab saved a newer board');
	await expect(page.getByLabel('Board name')).toHaveValue('My unsaved draft');
	expect((await (await request.get('/api/corkboard/default')).json()).board.name).toBe(
		'Newer website version'
	);
	await page.reload();
	await expect(page.getByRole('button', { name: 'Restore browser draft' })).toBeVisible();
	await page.getByRole('button', { name: 'Restore browser draft' }).click();
	await expect(page.getByLabel('Board name')).toHaveValue('My unsaved draft');
	await page.route('**/api/corkboard/default', (route) => route.abort());
	await page.getByRole('button', { name: 'Save to website', exact: true }).click();
	await expect(page.getByRole('alert')).toBeVisible();
	await expect(page.getByLabel('Board name')).toHaveValue('My unsaved draft');
});

test('API rejects anonymous, cross-origin and invalid writes without changing the board', async ({
	request
}) => {
	const original = await (await request.get('/api/corkboard/default')).json();
	const anonymous = await request.put('/api/corkboard/default', {
		data: original,
		headers: { host: '127.0.0.2:5183', origin: 'http://127.0.0.2:5183' }
	});
	expect(anonymous.status()).toBe(401);
	expect(
		(
			await request.put('/api/corkboard/default', {
				data: original,
				headers: { origin: 'https://untrusted.example' }
			})
		).status()
	).toBe(403);
	expect(
		(
			await request.put('/api/corkboard/default', {
				data: { revision: 0, board: {} },
				headers: { origin: 'http://127.0.0.1:5183' }
			})
		).status()
	).toBe(400);
	expect(
		(
			await request.put('/api/corkboard/default', {
				data: '{',
				headers: { origin: 'http://127.0.0.1:5183', 'content-type': 'application/json' }
			})
		).status()
	).toBe(400);
	expect(await (await request.get('/api/corkboard/default')).json()).toEqual(original);
});
