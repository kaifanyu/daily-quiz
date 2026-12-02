import { fail, redirect } from '@sveltejs/kit';
import { resolve } from '$app/paths';
import type { Actions, PageServerLoad } from './$types';
import { boardNameSchema } from '$lib/corkboard/collection';
import { getNotebookAccess } from '$lib/server/labbook/auth';
import { createPublishedBoard, listPublishedBoards } from '$lib/server/corkboard/storage';

export const load: PageServerLoad = async (event) => {
	if (event.url.searchParams.get('view') === 'public')
		redirect(307, `${resolve('/corkboard/[id]', { id: 'default' })}?view=public`);
	try {
		return { boards: await listPublishedBoards(event), boardError: '' };
	} catch {
		return { boards: [], boardError: 'Your corkboards could not be loaded. Reload to try again.' };
	}
};

export const actions: Actions = {
	create: async (event) => {
		if (!(await getNotebookAccess(event)).canEdit)
			return fail(401, { message: 'Sign in before creating a corkboard.', name: '' });
		if (event.request.headers.get('origin') !== event.url.origin)
			return fail(403, { message: 'Create your corkboard from this website.', name: '' });
		const form = await event.request.formData();
		const name = boardNameSchema.safeParse(form.get('name'));
		if (!name.success)
			return fail(400, {
				message: 'Give your corkboard a name between 1 and 100 characters.',
				name: String(form.get('name') ?? '').slice(0, 100)
			});
		let id: string;
		try {
			id = await createPublishedBoard(event, name.data);
		} catch {
			return fail(503, {
				message: 'Your corkboard could not be created. Please try again.',
				name: name.data
			});
		}
		redirect(303, resolve('/corkboard/[id]', { id }));
	}
};
