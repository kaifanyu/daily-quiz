import type { HandleClientError } from '@sveltejs/kit';

// SvelteKit also decodes JSON during navigation, outside the editor's fetch calls.
export const handleError: HandleClientError = ({ error, message }) => {
	const detail = error instanceof Error ? error.message : '';
	if (/JSON\.parse|unexpected (?:token|character|end).*JSON|not valid JSON/i.test(detail)) {
		return {
			message:
				'The server could not load this page. Please retry. Keep any editor with unsaved changes open.'
		};
	}
	return { message };
};
