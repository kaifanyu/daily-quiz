import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';

// Exercise the production authentication implementation with a fake cookie jar and clock.
const source = (
	await readFile(new URL('../src/lib/server/labbook/auth.ts', import.meta.url), 'utf8')
).replace("import { dev } from '$app/environment';", 'const dev = false;');
const { createOwnerSession, getNotebookAccess, SESSION_COOKIE } = await import(
	`data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(source, { mode: 'transform' })).toString('base64')}`
);
const DAY = 24 * 60 * 60;
const NOW = Date.UTC(2026, 8, 28, 12);
const secret = 'test-only-owner-password-at-least-20-characters';

function event(token, password = secret) {
	const jar = new Map(token ? [[SESSION_COOKIE, token]] : []);
	const writes = [];
	return {
		url: new URL('https://example.test/blogs'),
		platform: { env: { LABBOOK_ADMIN_PASSWORD: password } },
		cookies: {
			get: (name) => jar.get(name),
			set(name, value, options) {
				jar.set(name, value);
				writes.push({ name, value, options });
			}
		},
		writes
	};
}
const payload = (token) => JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString());
async function signed(exp) {
	const data = Buffer.from(JSON.stringify({ exp, nonce: 'test-nonce' })).toString('base64url');
	const key = await crypto.subtle.importKey(
		'raw',
		new TextEncoder().encode(secret),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign']
	);
	const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data));
	return `${data}.${Buffer.from(signature).toString('base64url')}`;
}

test('owner login issues a protected cookie and signed token that both last 30 days', async (t) => {
	t.mock.timers.enable({ apis: ['Date'], now: NOW });
	const request = event();
	await createOwnerSession(request);
	assert.equal(request.writes.length, 1);
	assert.equal(payload(request.writes[0].value).exp, NOW / 1000 + 30 * DAY);
	assert.deepEqual(request.writes[0].options, {
		path: '/',
		httpOnly: true,
		secure: true,
		sameSite: 'strict',
		maxAge: 30 * DAY
	});
	assert.equal((await getNotebookAccess(request)).canEdit, true);
	assert.equal(request.writes.length, 1, 'a fresh token is not rewritten for each request');
});

test('continued use renews after one day and keeps the renewed login valid past the original deadline', async (t) => {
	t.mock.timers.enable({ apis: ['Date'], now: NOW });
	const request = event();
	await createOwnerSession(request);
	const original = request.cookies.get(SESSION_COOKIE);
	t.mock.timers.setTime(NOW + (DAY - 1) * 1000);
	assert.equal((await getNotebookAccess(request)).canEdit, true);
	assert.equal(request.writes.length, 1);
	t.mock.timers.setTime(NOW + DAY * 1000);
	assert.equal((await getNotebookAccess(request)).canEdit, true);
	assert.equal(request.writes.length, 2);
	assert.notEqual(request.cookies.get(SESSION_COOKIE), original);
	assert.equal(payload(request.cookies.get(SESSION_COOKIE)).exp, NOW / 1000 + 31 * DAY);
	t.mock.timers.setTime(NOW + 30 * DAY * 1000);
	assert.equal((await getNotebookAccess(request)).canEdit, true);
	assert.equal(payload(request.cookies.get(SESSION_COOKIE)).exp, NOW / 1000 + 60 * DAY);
});

test('an unexpired old 12-hour login upgrades automatically without signing in again', async (t) => {
	t.mock.timers.enable({ apis: ['Date'], now: NOW });
	const request = event(await signed(NOW / 1000 + 12 * 60 * 60));
	assert.equal((await getNotebookAccess(request)).canEdit, true);
	assert.equal(request.writes.length, 1);
	assert.equal(payload(request.cookies.get(SESSION_COOKIE)).exp, NOW / 1000 + 30 * DAY);
});

test('expired, missing, malformed, or overlong sessions cannot gain access through renewal', async (t) => {
	t.mock.timers.enable({ apis: ['Date'], now: NOW });
	for (const token of [
		undefined,
		'bad.token',
		'x'.repeat(1024),
		await signed(NOW / 1000),
		await signed(NOW / 1000 - 1),
		await signed(NOW / 1000 + 30 * DAY + 1),
		await signed('never')
	]) {
		const request = event(token);
		assert.equal((await getNotebookAccess(request)).canEdit, false);
		assert.equal(request.writes.length, 0);
	}
});

test('a tampered token and a token signed with the previous owner password remain invalid', async (t) => {
	t.mock.timers.enable({ apis: ['Date'], now: NOW });
	const token = await signed(NOW / 1000 + DAY);
	const altered = token.split('.');
	altered[0] = Buffer.from(JSON.stringify({ exp: NOW / 1000 + 30 * DAY })).toString('base64url');
	for (const request of [event(altered.join('.')), event(token, `${secret}-changed`)]) {
		assert.equal((await getNotebookAccess(request)).canEdit, false);
		assert.equal(request.writes.length, 0);
	}
});

test('30 days without use still requires a fresh sign-in', async (t) => {
	t.mock.timers.enable({ apis: ['Date'], now: NOW });
	const request = event();
	await createOwnerSession(request);
	t.mock.timers.setTime(NOW + 30 * DAY * 1000);
	assert.equal((await getNotebookAccess(request)).canEdit, false);
	assert.equal(request.writes.length, 1);
});
