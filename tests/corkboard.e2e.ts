import { expect, test, type Page } from '@playwright/test';
import { emptyBoard, makeCard, type Board } from '../src/lib/corkboard/board';

const baseURL = process.env.CORKBOARD_BASE_URL ?? 'http://localhost:4173';
const camera = { x: 50, y: 30, zoom: 0.75 };

function fixture(): Board {
	const board = emptyBoard();
	board.camera = { ...camera };
	board.cards = ['First', 'Second', '', 'Fourth'].map((title, index) => ({
		...makeCard('note', { x: 0, y: 0 }),
		id: `card-${index}`,
		title,
		x: index % 2 ? 530 : 150,
		y: index < 2 ? 80 : 420
	}));
	return board;
}

async function openBoard(page: Page, board = fixture()) {
	await page.setViewportSize({ width: 1280, height: 900 });
	await page.goto(`${baseURL}/corkboard/default`);
	await expect(page.locator('.save-status')).toHaveText('Saved in this browser');
	await page.getByLabel('Import board backup').setInputFiles({
		name: 'corkboard.json',
		mimeType: 'application/json',
		buffer: Buffer.from(JSON.stringify(board))
	});
	await expect(page.locator('.board-card')).toHaveCount(board.cards.length);
	await expect(page.locator('.save-status')).toHaveText('Saved in this browser');
}

async function point(page: Page, x: number, y: number) {
	const viewport = await page.getByRole('application').boundingBox();
	return {
		x: viewport!.x + camera.x + x * camera.zoom,
		y: viewport!.y + camera.y + y * camera.zoom
	};
}

async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
	await page.mouse.move(from.x, from.y);
	await page.mouse.down();
	await page.mouse.move(to.x, to.y, { steps: 12 });
	await page.mouse.up();
}

async function clickPoint(page: Page, x: number, y: number) {
	const p = await point(page, x, y);
	await page.mouse.click(p.x, p.y);
}

async function savedBoard(page: Page): Promise<Board> {
	await expect(page.locator('.save-status')).toHaveText('Saved in this browser');
	return page.evaluate(
		() =>
			new Promise((resolve, reject) => {
				const request = indexedDB.open('daily-quiz-corkboard', 1);
				request.onerror = () => reject(request.error);
				request.onsuccess = () => {
					const db = request.result;
					const read = db.transaction('boards').objectStore('boards').get('website-draft');
					read.onsuccess = () => {
						db.close();
						resolve(read.result.board);
					};
					read.onerror = () => {
						db.close();
						reject(read.error);
					};
				};
			})
	);
}

test('box selection moves and resizes only intersecting cards at a zoomed, panned camera', async ({
	page
}) => {
	await openBoard(page);
	await drag(page, await point(page, 120, 50), await point(page, 420, 670));
	await expect(page.locator('.board-card.chosen')).toHaveCount(2);
	await expect(page.locator('[data-card="card-0"]')).toHaveAttribute('aria-pressed', 'true');
	await expect(page.locator('[data-card="card-2"]')).toHaveAttribute('aria-pressed', 'true');
	await drag(page, await point(page, 210, 170), await point(page, 260, 190));
	const moved = await savedBoard(page);
	for (const card of moved.cards) {
		const before = fixture().cards.find((item) => item.id === card.id)!;
		const selected = card.id === 'card-0' || card.id === 'card-2';
		expect(card.x).toBeCloseTo(before.x + (selected ? 50 : 0));
		expect(card.y).toBeCloseTo(before.y + (selected ? 20 : 0));
	}
	expect(moved.camera).toEqual(camera);
	const handle = await page.getByRole('button', { name: 'Resize selected items' }).boundingBox();
	await drag(
		page,
		{ x: handle!.x + 10, y: handle!.y + 10 },
		{ x: handle!.x + 60, y: handle!.y + 90 }
	);
	const resized = await savedBoard(page);
	for (const id of ['card-1', 'card-3'])
		expect(resized.cards.find((card) => card.id === id)).toEqual(
			moved.cards.find((card) => card.id === id)
		);
	expect(resized.cards.find((card) => card.id === 'card-0')!.width).toBeGreaterThan(240);
	await page.getByRole('button', { name: 'Undo', exact: true }).click();
	expect((await savedBoard(page)).cards).toEqual(moved.cards);
});

test('reverse and Shift marquees, cancellation, empty clicks and panning preserve selection rules', async ({
	page
}) => {
	await openBoard(page);
	await drag(page, await point(page, 420, 330), await point(page, 120, 50));
	await expect(page.locator('.board-card.chosen')).toHaveCount(1);
	await page.keyboard.down('Shift');
	await drag(page, await point(page, 500, 390), await point(page, 800, 670));
	await page.keyboard.up('Shift');
	await expect(page.locator('.board-card.chosen')).toHaveCount(2);
	await expect(page.locator('[data-card="card-3"]')).toHaveAttribute('aria-pressed', 'true');
	await page.keyboard.down('Space');
	await drag(page, await point(page, 900, 100), await point(page, 950, 150));
	await page.keyboard.up('Space');
	await expect(page.locator('.board-card.chosen')).toHaveCount(2);
	expect((await savedBoard(page)).cards).toEqual(fixture().cards);
	await page.keyboard.press('Escape');
	await page.mouse.move(900, 300);
	await page.mouse.down();
	await page.mouse.move(250, 600, { steps: 8 });
	await expect(page.locator('.selection-marquee')).toBeVisible();
	await page.keyboard.press('Escape');
	await page.mouse.up();
	await expect(page.locator('.selection-marquee')).toHaveCount(0);
	await expect(page.locator('.board-card.chosen')).toHaveCount(0);
	await page.mouse.click(1000, 350);
	await expect(page.locator('.board-card.chosen')).toHaveCount(0);
});

test('notes can save and reload with an empty body and no displayed placeholder', async ({
	page
}) => {
	const board = fixture();
	board.cards[0].text = 'Remove this body';
	await openBoard(page, board);
	await page.locator('[data-card="card-0"]').dblclick();
	await page.getByLabel('Notes', { exact: true }).fill('');
	await page.getByRole('button', { name: 'Done', exact: true }).click();
	await expect(page.locator('[data-card="card-0"]')).toHaveText('First');
	await expect(page.locator('[data-card="card-2"]')).toHaveText('');
	expect((await savedBoard(page)).cards[0].text).toBe('');
	await page.reload();
	await expect(page.locator('[data-card="card-0"]')).toHaveText('First');
	await expect(page.locator('.card-text')).toHaveCount(0);
});

test('right-drag pans from board items and selection handles in any tool without changing content', async ({
	page
}) => {
	const initial = fixture();
	initial.threads = [{ id: 'existing-thread', from: 'card-0', to: 'card-1' }];
	await openBoard(page, initial);
	await page.locator('[data-card="card-0"]').click();
	await page.locator('[data-card="card-2"]').click({ modifiers: ['Shift'] });
	await page.evaluate(() =>
		document.addEventListener('contextmenu', (event) => {
			document.documentElement.dataset.contextPrevented = String(event.defaultPrevented);
		})
	);
	for (const [tool, target] of [
		['Select tool', 'cork'],
		['Note tool', '[data-card="card-0"]'],
		['Red thread tool', '[data-pin="card-0"]'],
		['Red thread tool', '.thread-hit'],
		['Select tool', '.group-resize'],
		['Select tool', '.selection-count']
	]) {
		await page.getByRole('button', { name: tool, exact: true }).click();
		const before = await savedBoard(page);
		const stackingOrder = await page
			.locator('[data-card]')
			.evaluateAll((cards) => cards.map((card) => card.getAttribute('data-card')));
		let start = { x: 1050, y: 420 };
		if (target === '.thread-hit') {
			start = await page.locator(target).evaluate((element) => {
				const path = element as SVGPathElement;
				const p = path
					.getPointAtLength(path.getTotalLength() / 2)
					.matrixTransform(path.getScreenCTM()!);
				return { x: p.x, y: p.y };
			});
		} else if (target !== 'cork') {
			const rect = await page.locator(target).boundingBox();
			start = { x: rect!.x + rect!.width / 2, y: rect!.y + rect!.height / 2 };
		}
		await page.evaluate(() => delete document.documentElement.dataset.contextPrevented);
		await page.mouse.move(start.x, start.y);
		await page.mouse.down({ button: 'right' });
		await expect(page.getByRole('application')).toHaveClass(/panning/);
		await page.mouse.move(start.x + 32, start.y + 18, { steps: 8 });
		await page.mouse.up({ button: 'right' });
		await expect(page.getByRole('application')).not.toHaveClass(/panning/);
		await expect(page.locator('html')).toHaveAttribute('data-context-prevented', 'true');
		const after = await savedBoard(page);
		expect(after.camera.x).toBeCloseTo(before.camera.x + 32);
		expect(after.camera.y).toBeCloseTo(before.camera.y + 18);
		expect(after.camera.zoom).toBe(before.camera.zoom);
		expect(after.cards.toSorted((a, b) => a.id.localeCompare(b.id))).toEqual(
			before.cards.toSorted((a, b) => a.id.localeCompare(b.id))
		);
		expect(
			await page
				.locator('[data-card]')
				.evaluateAll((cards) => cards.map((card) => card.getAttribute('data-card')))
		).toEqual(stackingOrder);
		expect(after.pins).toEqual(before.pins);
		expect(after.threads).toEqual(before.threads);
		await expect(page.locator('.board-card.chosen')).toHaveCount(2);
		await expect(page.getByRole('button', { name: tool, exact: true })).toHaveAttribute(
			'aria-pressed',
			'true'
		);
	}
	// Text editing keeps the browser's usual right-click menu.
	await page.locator('[data-card="card-0"]').dblclick();
	await page.getByLabel('Notes', { exact: true }).click({ button: 'right' });
	await expect(page.locator('html')).toHaveAttribute('data-context-prevented', 'false');
});

test('writing stays on the card with LaTeX, Markdown, resizing, moving and autosave', async ({
	page
}) => {
	await openBoard(page, emptyBoard());
	await page.getByRole('button', { name: 'Add writing card' }).click();
	const writer = page.getByRole('region', { name: 'Write on card', exact: true });
	await expect(writer).toBeVisible();
	await expect(page.getByRole('complementary', { name: 'Card editor' })).toHaveCount(0);
	await expect(page.getByText('Paper / link', { exact: true })).toHaveCount(0);
	await page.getByLabel('Title', { exact: true }).fill('Energy notes');
	const body = page.getByLabel('Notes', { exact: true });
	await body.fill(
		'# A useful equation\n\n**Energy** is $E = mc^2$.\n\n- first observation\n- next question\n\n<img src=x onerror=alert(1)>'
	);
	await page.getByRole('button', { name: 'Split', exact: true }).click();
	const preview = page.getByRole('region', { name: 'Writing preview' });
	await expect(preview.locator('h1')).toHaveText('A useful equation');
	await expect(preview.locator('strong')).toHaveText('Energy');
	await expect(preview.locator('.katex')).toHaveCount(1);
	await expect(preview.locator('img')).toHaveCount(0);
	await expect(preview).toContainText('<img src=x onerror=alert(1)>');
	await body.focus();
	await page.keyboard.press('Control+End');
	await page.getByLabel('Insert equation', { exact: true }).selectOption('fraction');
	await expect(preview.locator('.katex')).toHaveCount(2);
	await expect(body).toHaveValue(/\\frac\{a\}\{b\}/);
	const before = await savedBoard(page);
	const handle = await page
		.getByRole('button', { name: 'Resize Energy notes', exact: true })
		.boundingBox();
	await drag(
		page,
		{ x: handle!.x + 12, y: handle!.y + 12 },
		{ x: handle!.x + 112, y: handle!.y + 72 }
	);
	await expect(writer).toBeVisible();
	const resized = await savedBoard(page);
	expect(resized.cards[0].width).toBeGreaterThan(before.cards[0].width);
	expect(resized.cards[0].text).toBe(before.cards[0].text);
	const grip = await page.getByRole('button', { name: 'Move writing card' }).boundingBox();
	await drag(page, { x: grip!.x + 12, y: grip!.y + 12 }, { x: grip!.x + 52, y: grip!.y + 32 });
	await expect(writer).toBeVisible();
	expect((await savedBoard(page)).cards[0].x).toBeCloseTo(resized.cards[0].x + 40);
	await body.focus();
	await page.keyboard.press('Control+a');
	expect(
		await body.evaluate(
			(element: HTMLTextAreaElement) => element.selectionEnd - element.selectionStart
		)
	).toBe(before.cards[0].text.length);
	await page.getByRole('button', { name: 'Read', exact: true }).click();
	await expect(body).toBeHidden();
	await expect(preview.locator('.katex')).toHaveCount(2);
	await page.getByRole('button', { name: 'Done', exact: true }).click();
	await expect(page.locator('.card-text .katex')).toHaveCount(2);
	const saved = await savedBoard(page);
	await page.reload();
	await expect(page.locator('.card-text .katex')).toHaveCount(2);
	expect(await savedBoard(page)).toEqual(saved);
});

test('inline writing supports native text undo, board undo, images and backups', async ({
	page
}) => {
	await openBoard(page);
	await page.locator('[data-card="card-0"]').dblclick();
	const body = page.getByLabel('Notes', { exact: true });
	await body.pressSequentially('A new thought');
	await page.keyboard.press('Control+z');
	await expect(body).toHaveValue('');
	await body.fill('Keep this thought');
	await page.getByRole('button', { name: 'Bold', exact: true }).click();
	await expect(body).toHaveValue('Keep this thought**bold text**');
	const chooserEvent = page.waitForEvent('filechooser');
	await page.getByRole('button', { name: 'Insert image', exact: true }).click();
	await (await chooserEvent).setFiles('static/corkboard/pin.png');
	await expect(page.locator('.writing-preview img')).toHaveCount(1);
	const withImage = await savedBoard(page);
	const card = withImage.cards.find((item) => item.id === 'card-0')!;
	expect(Object.keys(card.attachments!)).toHaveLength(1);
	const downloadEvent = page.waitForEvent('download');
	await page.getByRole('button', { name: 'Export board' }).click();
	const download = await downloadEvent;
	const backupPath = await download.path();
	await page.getByRole('button', { name: 'Done', exact: true }).click();
	await page.getByRole('button', { name: 'Delete selection', exact: true }).click();
	await page.getByLabel('Import board backup').setInputFiles(backupPath!);
	await expect(page.locator('[data-card="card-0"] img')).toHaveCount(1);
	expect((await savedBoard(page)).cards.find((item) => item.id === 'card-0')).toEqual(card);
	await page.locator('[data-card="card-0"]').dblclick();
	await body.fill('Changed');
	await page.getByRole('button', { name: 'Done', exact: true }).click();
	await page.getByRole('button', { name: 'Undo', exact: true }).click();
	expect((await savedBoard(page)).cards.find((item) => item.id === 'card-0')!.text).toBe(card.text);
});

test('writing remains usable on a narrow board and saves when switching tools', async ({
	page
}) => {
	await openBoard(page, emptyBoard());
	await page.setViewportSize({ width: 390, height: 844 });
	await page.getByRole('button', { name: 'Add writing card' }).click();
	const writer = page.locator('.card-writing');
	const bounds = await writer.boundingBox();
	expect(bounds!.x).toBeGreaterThanOrEqual(16);
	expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(374);
	await page.getByLabel('Notes', { exact: true }).fill('## Mobile idea\n\n$\\alpha + \\beta$');
	await page.getByRole('button', { name: 'Split', exact: true }).click();
	await expect(page.locator('.writing-preview .katex')).toHaveCount(1);
	expect(await writer.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
	await page.getByRole('button', { name: 'Red thread tool' }).click();
	await expect(writer).toHaveCount(0);
	await expect(page.locator('.card-text .katex')).toHaveCount(1);
	await page.reload();
	await expect(page.locator('.card-text .katex')).toHaveCount(1);
});

test('multiple pins connect to reused pins, other threads and follow their card through edits', async ({
	page
}) => {
	await openBoard(page);
	await page.getByRole('button', { name: 'Red thread tool' }).click();
	await clickPoint(page, 180, 270);
	await page.locator('[data-pin="card-2"]').click();
	await clickPoint(page, 340, 270);
	await page.locator('[data-pin="card-3"]').click();
	await expect(page.locator('[data-pin-card="card-0"]')).toHaveCount(3);
	await expect(page.locator('.thread-hit')).toHaveCount(2);
	// Reuse a pin for another connection.
	const extraPins = (await savedBoard(page)).pins!;
	await page.locator(`[data-pin="${extraPins[0].id}"]`).click();
	await page.locator('[data-pin="card-1"]').click();
	await expect(page.locator('.thread-hit')).toHaveCount(3);
	// Join the middle of an existing thread with a shared junction.
	await page.locator('[data-pin="card-1"]').click();
	const hit = await page
		.locator('.thread-hit')
		.first()
		.evaluate((element) => {
			const path = element as SVGPathElement;
			const p = path
				.getPointAtLength(path.getTotalLength() / 2)
				.matrixTransform(path.getScreenCTM()!);
			return { x: p.x, y: p.y };
		});
	await page.mouse.click(hit.x, hit.y);
	await expect(page.locator('.thread-hit')).toHaveCount(5);
	const connected = await savedBoard(page);
	const junction = connected.pins!.find((pin) => !pin.cardId)!;
	expect(
		connected.threads.filter((thread) => thread.from === junction.id || thread.to === junction.id)
	).toHaveLength(3);
	await page.getByRole('button', { name: 'Undo', exact: true }).click();
	await expect(page.locator('.thread-hit')).toHaveCount(3);
	await page.getByRole('button', { name: 'Redo', exact: true }).click();
	await expect(page.locator('.thread-hit')).toHaveCount(5);
	await page.keyboard.press('Escape');
	const beforePin = await page.locator(`[data-pin="${extraPins[0].id}"]`).boundingBox();
	await drag(page, await point(page, 230, 170), await point(page, 260, 190));
	const afterPin = await page.locator(`[data-pin="${extraPins[0].id}"]`).boundingBox();
	expect(afterPin!.x - beforePin!.x).toBeCloseTo(30 * camera.zoom);
	expect(afterPin!.y - beforePin!.y).toBeCloseTo(20 * camera.zoom);
	await page.getByRole('button', { name: 'Delete selection' }).click();
	await expect(page.locator('[data-pin-card="card-0"]')).toHaveCount(0);
	await page.getByRole('button', { name: 'Undo', exact: true }).click();
	await expect(page.locator('[data-pin-card="card-0"]')).toHaveCount(3);
	const beforeReload = await savedBoard(page);
	await page.reload();
	await expect(page.locator('.thread-hit')).toHaveCount(5);
	expect(await savedBoard(page)).toEqual(beforeReload);
});

test('pin dragging and keyboard connections work, and mobile controls stay inside the viewport', async ({
	page
}) => {
	await openBoard(page);
	await page.locator('[data-card="card-0"]').click();
	await page.getByRole('button', { name: 'Add pin to selected card' }).click();
	await page.keyboard.press('Escape');
	const pin = (await savedBoard(page)).pins![0];
	const locator = page.locator(`[data-pin="${pin.id}"]`);
	const bounds = await locator.boundingBox();
	await drag(
		page,
		{ x: bounds!.x + 22 * camera.zoom, y: bounds!.y + 22 * camera.zoom },
		await point(page, 330, 220)
	);
	await locator.focus();
	await page.keyboard.press('ArrowLeft');
	await page.keyboard.press('Enter');
	await page.locator('[data-pin="card-1"]').focus();
	await page.keyboard.press('Enter');
	await expect(page.locator('.thread-hit')).toHaveCount(1);
	await page.setViewportSize({ width: 390, height: 844 });
	await page.getByRole('button', { name: 'Fit board to screen' }).click();
	await page.getByRole('button', { name: 'Select tool' }).click();
	await page.keyboard.press('Control+a');
	await expect(page.getByRole('button', { name: 'Resize selected items' })).toBeVisible();
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test('dragging a thread onto a card adds an endpoint and does not swallow the next placement', async ({
	page
}) => {
	await openBoard(page);
	await page.getByRole('button', { name: 'Red thread tool' }).click();
	const pin = await page.locator('[data-pin="card-0"]').boundingBox();
	await drag(
		page,
		{ x: pin!.x + pin!.width / 2, y: pin!.y + pin!.height / 2 },
		await point(page, 620, 250)
	);
	await expect(page.locator('.thread-hit')).toHaveCount(1);
	await expect(page.locator('[data-pin-card="card-1"]')).toHaveCount(2);
	await clickPoint(page, 180, 270);
	await expect(page.locator('[data-pin-card="card-0"]')).toHaveCount(2);
	await page.locator('[data-pin="card-2"]').click();
	await expect(page.locator('.thread-hit')).toHaveCount(2);
	const board = await savedBoard(page);
	expect(board.pins).toHaveLength(2);
	// Added pins and their positions are copied when a card is duplicated.
	await page.keyboard.press('Escape');
	await page.locator('[data-card="card-0"]').click();
	await page.getByRole('button', { name: 'Duplicate selected card' }).click();
	const copied = await savedBoard(page);
	expect(copied.cards).toHaveLength(5);
	expect(copied.pins).toHaveLength(3);
	expect(new Set(copied.pins!.map((pin) => pin.id)).size).toBe(3);
	expect(copied.threads).toEqual(board.threads);
});
