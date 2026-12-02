import assert from 'node:assert/strict';
import { Server } from '../.svelte-kit/output/server/index.js';
import { manifest } from '../.svelte-kit/output/server/manifest.js';

// Exercise the actual production server without credentials or database writes.
// Staggering requests across microtasks reproduces the shared SSR path race.
const server = new Server(manifest);
await server.init({ env: {} });
const respond = (saving) =>
	server.respond(
		new Request(
			`https://routing-check.invalid${saving ? '/api/notes/00000000-0000-4000-8000-000000000001' : '/login'}`,
			saving
				? {
						method: 'PATCH',
						headers: {
							origin: 'https://routing-check.invalid',
							'content-type': 'application/json'
						},
						body: '{}'
					}
				: undefined
		),
		{ getClientAddress: () => '127.0.0.1' }
	);
await (await respond(false)).text();
for (const mixed of [false, true]) {
	const work = [];
	for (let index = 0; index < 160; index++) {
		const saving = mixed && index % 2 === 1;
		work.push(
			respond(saving).then(async (response) => ({
				saving,
				status: response.status,
				body: await response.text()
			}))
		);
		await Promise.resolve();
	}
	for (const { saving, status, body } of await Promise.all(work)) {
		assert.equal(status, saving ? 401 : 200, `${saving ? 'Save endpoint' : 'Page'} lost its route`);
		if (saving) assert.equal(JSON.parse(body).message, 'Sign in before changing your notebook.');
	}
}
console.log(
	'Verified 320 overlapping page/save requests: no false 404s; save authentication preserved.'
);
