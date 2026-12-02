import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Reject mixed SvelteKit output before Wrangler bundles the server and uploads its assets. */
export function verifyCloudflareBuild(projectRoot = process.cwd()) {
	const root = path.resolve(projectRoot);
	const issues = [];
	const checkedAssets = new Set();
	const files = new Map();
	const read = (relative) => {
		if (files.has(relative)) return files.get(relative);
		let content = null;
		try {
			content = readFileSync(path.join(root, relative));
		} catch (error) {
			issues.push(`${relative}: ${error.code ?? error.message}`);
		}
		files.set(relative, content);
		return content;
	};
	const checkAsset = (asset, source) => {
		if (
			typeof asset !== 'string' ||
			!asset ||
			asset.includes('\\') ||
			path.posix.isAbsolute(asset) ||
			asset.split('/').some((part) => part === '..' || part === '.')
		) {
			issues.push(`${source}: invalid asset path ${JSON.stringify(asset)}`);
			return;
		}
		if (checkedAssets.has(asset)) return;
		checkedAssets.add(asset);
		const client = read(`.svelte-kit/output/client/${asset}`);
		const deployed = read(`.svelte-kit/cloudflare/${asset}`);
		if (client && deployed && !client.equals(deployed)) {
			issues.push(`${asset}: Cloudflare asset differs from the current client build`);
		}
	};
	const array = (text, expression, source) => {
		const match = text.match(expression);
		if (!match) {
			issues.push(`${source}: missing generated asset list`);
			return [];
		}
		try {
			const parsed = JSON.parse(match[1]);
			if (!Array.isArray(parsed)) throw new Error('expected array');
			return parsed;
		} catch {
			issues.push(`${source}: invalid generated asset list`);
			return [];
		}
	};

	const manifestPath = '.svelte-kit/output/client/.vite/manifest.json';
	const manifestBytes = read(manifestPath);
	if (manifestBytes) {
		try {
			const manifest = JSON.parse(manifestBytes.toString());
			if (!manifest || typeof manifest !== 'object' || !Object.keys(manifest).length) {
				throw new Error('empty manifest');
			}
			for (const record of Object.values(manifest)) {
				checkAsset(record.file, manifestPath);
				for (const field of ['css', 'assets']) {
					if (record[field] !== undefined && !Array.isArray(record[field])) {
						throw new Error(`invalid ${field} list`);
					}
					for (const asset of record[field] ?? []) checkAsset(asset, manifestPath);
				}
			}
		} catch (error) {
			issues.push(`${manifestPath}: invalid manifest (${error.message})`);
		}
	}

	// Both manifests matter: the adapter manifest selects the entry point, while
	// server nodes contribute the page's preload links. They must name one build.
	for (const manifest of [
		'.svelte-kit/output/server/manifest.js',
		'.svelte-kit/cloudflare-tmp/manifest.js'
	]) {
		const bytes = read(manifest);
		if (!bytes) continue;
		const client = bytes.toString().match(/\bclient:\s*\{([\s\S]*?)\}/)?.[1];
		if (!client) {
			issues.push(`${manifest}: missing generated client metadata`);
			continue;
		}
		for (const field of ['start', 'app']) {
			const value = client.match(new RegExp(`\\b${field}:\\s*("(?:\\\\.|[^"\\\\])*")`))?.[1];
			if (value) checkAsset(JSON.parse(value), manifest);
			else issues.push(`${manifest}: missing client ${field} entry`);
		}
		for (const field of ['imports', 'stylesheets', 'fonts']) {
			for (const asset of array(
				client,
				new RegExp(`\\b${field}:\\s*(\\[[\\s\\S]*?\\])`),
				manifest
			)) {
				checkAsset(asset, manifest);
			}
		}
	}

	const nodesPath = '.svelte-kit/output/server/nodes';
	let nodes = [];
	try {
		nodes = readdirSync(path.join(root, nodesPath)).filter((file) => /^\d+\.js$/.test(file));
		if (!nodes.length) issues.push(`${nodesPath}: no generated server nodes`);
	} catch (error) {
		issues.push(`${nodesPath}: ${error.code ?? error.message}`);
	}
	for (const node of nodes) {
		const source = `${nodesPath}/${node}`;
		const text = read(source)?.toString();
		if (text === undefined) continue;
		for (const field of ['imports', 'stylesheets', 'fonts']) {
			const expression = new RegExp(`export const ${field}\\s*=\\s*(\\[[\\s\\S]*?\\])\\s*;`);
			for (const asset of array(text, expression, source)) checkAsset(asset, source);
		}
	}

	read('.svelte-kit/cloudflare/_worker.js');
	checkAsset('_app/version.json', 'SvelteKit version');
	if (issues.length) {
		throw new Error(
			`Cloudflare build is incomplete or inconsistent. Run a complete build before preview or deployment.\n${issues.map((issue) => `- ${issue}`).join('\n')}`
		);
	}
	return { assets: checkedAssets.size, nodes: nodes.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	try {
		const result = verifyCloudflareBuild();
		console.log(
			`Cloudflare build verified: ${result.assets} assets, ${result.nodes} server nodes.`
		);
	} catch (error) {
		console.error(error.message);
		process.exitCode = 1;
	}
}
