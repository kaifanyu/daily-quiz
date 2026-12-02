import assert from 'node:assert/strict';
import test from 'node:test';
import { createBlogPost } from '../src/lib/blogs/create.ts';
import { handleError } from '../src/hooks.client.ts';

test('creating a blog verifies the returned ID and does not reload page data', async () => {
	let calls = 0;
	const id = '00000000-0000-4000-8000-000000000099';
	assert.equal(
		await createBlogPost('Research', async (url, request) => {
			calls++;
			assert.equal(url, '/api/notes');
			assert.equal(request.method, 'POST');
			assert.deepEqual(JSON.parse(request.body), { category: 'Research' });
			assert.ok(request.signal);
			return Response.json({ id });
		}),
		id
	);
	assert.equal(calls, 1);
});

for (const status of [200, 503]) {
	test(`an HTML creation response (${status}) produces a recoverable message without retrying the mutation`, async () => {
		let calls = 0;
		await assert.rejects(
			createBlogPost('General', async () => {
				calls++;
				return new Response('<!DOCTYPE html><title>Worker exceeded resource limits</title>', {
					status
				});
			}),
			(error) => {
				assert.match(error.message, /check the post list/i);
				assert.doesNotMatch(error.message, /JSON|unexpected|DOCTYPE/);
				return true;
			}
		);
		assert.equal(calls, 1);
	});
}

test('truncated JSON and invalid IDs never become editor URLs', async () => {
	for (const body of [
		'{"id":',
		'{}',
		'{"id":1}',
		'{"id":"undefined"}',
		'{"id":"javascript:alert(1)"}'
	]) {
		await assert.rejects(
			createBlogPost('General', async () => new Response(body)),
			/did not confirm/
		);
	}
});

test('lost creation responses are not retried and expired sessions request sign-in', async () => {
	await assert.rejects(
		createBlogPost('General', async () => {
			throw new TypeError('Network error');
		}),
		/may have been created/
	);
	await assert.rejects(
		createBlogPost('General', async () => new Response('Unauthorized', { status: 401 })),
		/sign in again/i
	);
});

test('navigation errors hide HTML/JSON parser messages in Firefox and Chromium', () => {
	for (const message of [
		'JSON.parse: unexpected character at line 1 column 1 of the JSON data',
		`Unexpected token '<', "<!DOCTYPE "... is not valid JSON`,
		'Unexpected end of JSON input'
	]) {
		const result = handleError({ error: new SyntaxError(message), message: 'Internal Error' });
		assert.match(result.message, /server could not load/i);
		assert.doesNotMatch(result.message, /JSON|DOCTYPE/);
	}
	assert.deepEqual(
		handleError({ error: new Error('Internal private detail'), message: 'Internal Error' }),
		{ message: 'Internal Error' }
	);
});
