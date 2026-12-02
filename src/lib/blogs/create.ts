/** A failed create acknowledgement must never be shown as a raw JSON parser error. */
export async function createBlogPost(
	category: string,
	request: typeof fetch = fetch
): Promise<string> {
	let response: Response;
	let body: unknown;
	try {
		response = await request('/api/notes', {
			method: 'POST',
			headers: { 'content-type': 'application/json', accept: 'application/json' },
			body: JSON.stringify({ category }),
			signal: AbortSignal.timeout(25000)
		});
		body = await response.json().catch(() => undefined);
	} catch {
		throw new Error(
			'The connection was interrupted. Check the post list before trying again; the post may have been created.'
		);
	}
	if (response.status === 401) throw new Error('Sign in again before creating a post.');
	if (
		!response.ok ||
		!body ||
		typeof body !== 'object' ||
		!('id' in body) ||
		typeof body.id !== 'string' ||
		!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(body.id)
	) {
		throw new Error(
			'The server did not confirm the new post. Check the post list before trying again.'
		);
	}
	return body.id;
}
