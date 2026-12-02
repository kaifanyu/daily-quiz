import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { verifyCloudflareBuild } from '../scripts/verify-cloudflare-build.mjs';

const start = '_app/immutable/entry/start.current.js';
const app = '_app/immutable/entry/app.current.js';
const node = '_app/immutable/nodes/0.current.js';
const css = '_app/immutable/assets/page.current.css';
const font = '_app/immutable/assets/font.current.woff2';
const manifest = (entry = start) =>
	`export const manifest = { _: { client: {start:${JSON.stringify(entry)},app:${JSON.stringify(app)},imports:${JSON.stringify([entry, app])},stylesheets:[],fonts:[]} } };`;

function fixture(t) {
	const root = mkdtempSync(path.join(os.tmpdir(), 'labbook-build-check-'));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const write = (relative, content) => {
		const filename = path.join(root, relative);
		mkdirSync(path.dirname(filename), { recursive: true });
		writeFileSync(filename, content);
	};
	for (const asset of [start, app, node, css, font, '_app/version.json']) {
		for (const directory of ['output/client', 'cloudflare']) {
			write(`.svelte-kit/${directory}/${asset}`, `same bytes: ${asset}`);
		}
	}
	write(
		'.svelte-kit/output/client/.vite/manifest.json',
		JSON.stringify({
			start: { file: start },
			app: { file: app },
			page: { file: node, css: [css], assets: [font] }
		})
	);
	write('.svelte-kit/output/server/manifest.js', manifest());
	write('.svelte-kit/cloudflare-tmp/manifest.js', manifest());
	write(
		'.svelte-kit/output/server/nodes/0.js',
		`export const imports = ${JSON.stringify([node])};\nexport const stylesheets = ${JSON.stringify([css])};\nexport const fonts = ${JSON.stringify([font])};`
	);
	write('.svelte-kit/cloudflare/_worker.js', 'import "../output/server/index.js";');
	return { root, write };
}

test('a matching client, server and adapter build passes', (t) => {
	const { root } = fixture(t);
	assert.deepEqual(verifyCloudflareBuild(root), { assets: 6, nodes: 1 });
});

test('an interrupted build with old adapter assets is rejected', (t) => {
	const { root } = fixture(t);
	rmSync(path.join(root, '.svelte-kit/cloudflare', node));
	assert.throws(
		verifyCloudflareBuild.bind(null, root),
		/cloudflare\/_app\/immutable\/nodes\/0\.current\.js: ENOENT/
	);
});

test('the same asset filename with different deployed bytes is rejected', (t) => {
	const { root, write } = fixture(t);
	write(`.svelte-kit/cloudflare/${app}`, 'old build under the same name');
	assert.throws(
		verifyCloudflareBuild.bind(null, root),
		/app\.current\.js: Cloudflare asset differs/
	);
});

test('a stale adapter manifest cannot select an entry from a previous build', (t) => {
	const { root, write } = fixture(t);
	const old = '_app/immutable/entry/start.previous.js';
	write(`.svelte-kit/cloudflare/${old}`, 'old entry is still deployed');
	write('.svelte-kit/cloudflare-tmp/manifest.js', manifest(old));
	assert.throws(
		verifyCloudflareBuild.bind(null, root),
		/output\/client\/_app\/immutable\/entry\/start\.previous\.js: ENOENT/
	);
});

test('server-only preload references are checked even when absent from the client manifest', (t) => {
	const { root, write } = fixture(t);
	write(
		'.svelte-kit/output/server/nodes/0.js',
		'export const imports = ["_app/immutable/nodes/0.previous.js"];\nexport const stylesheets = [];\nexport const fonts = [];'
	);
	assert.throws(verifyCloudflareBuild.bind(null, root), /nodes\/0\.previous\.js: ENOENT/);
});

test('a stale server manifest fails independently of the adapter manifest', (t) => {
	const { root, write } = fixture(t);
	write(
		'.svelte-kit/output/server/manifest.js',
		manifest('_app/immutable/entry/start.previous.js')
	);
	assert.throws(verifyCloudflareBuild.bind(null, root), /start\.previous\.js: ENOENT/);
});

test('the SvelteKit version file must match the client build', (t) => {
	const { root, write } = fixture(t);
	write('.svelte-kit/cloudflare/_app/version.json', '{"version":"old"}');
	assert.throws(verifyCloudflareBuild.bind(null, root), /version\.json: Cloudflare asset differs/);
});

test('missing generated metadata fails closed instead of reporting a successful check', (t) => {
	const { root, write } = fixture(t);
	write('.svelte-kit/cloudflare-tmp/manifest.js', 'export const manifest = {};');
	assert.throws(verifyCloudflareBuild.bind(null, root), /missing generated client metadata/);
});

test('the command exits nonzero with a useful repair instruction on an invalid build', (t) => {
	const { root } = fixture(t);
	rmSync(path.join(root, '.svelte-kit/cloudflare', css));
	const script = fileURLToPath(new URL('../scripts/verify-cloudflare-build.mjs', import.meta.url));
	const result = spawnSync(process.execPath, [script], { cwd: root, encoding: 'utf8' });
	assert.equal(result.status, 1);
	assert.match(result.stderr, /Run a complete build before preview or deployment/);
	assert.match(result.stderr, /page\.current\.css: ENOENT/);
});
