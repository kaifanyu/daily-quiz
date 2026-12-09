# Labbook

A SvelteKit research notebook using the original Labbook design. Papers are the homepage, Concepts are freeform topic notes, Blogs are public posts, and Daily Quiz lives at `/daily-quiz`. Papers, concepts, and blogs are readable without an account; sign in only to write and manage content.

Owner logins last 30 days and renew on authenticated use at most once per day. Unexpired older logins upgrade automatically; expired logins require signing in again. Changing the owner password invalidates existing login tokens.

Use this `REPO/daily-quiz` checkout for deployments. It combines the previously deployed notebook/blog updates with the corkboard collection. See [production recovery](docs/PRODUCTION-RECOVERY.md) for the two-checkout regression and validation steps. Commit application changes before deploying so another checkout cannot silently replace unpublished source updates.

## Run locally

Use Node.js 24 and Yarn. Run `yarn install`, then `yarn dev --host 127.0.0.1`, or double-click `start-labbook.cmd`.

Local Vite development reads and saves `.labbook/library.json`, with `.labbook/library.backup.json` holding the previous save. The initial library was copied from `../Research/_Paper/data/library.json`; the original app and its data are preserved. The two local apps are separate copies after import, so continue editing in the integrated app or import a newer backup when switching.

`.labbook/` and `.dev.vars` are ignored by Git. Notes, PDFs, images, and owner credentials are never bundled into the public static assets. Development editing is enabled only on loopback hosts. Existing quiz services still require their Supabase and OpenAI settings.

## Daily Quiz

New quizzes contain exactly **10 short-answer questions**, each intended for one short paragraph. They keep the weighted topic mix, with C++ limited to fundamentals such as stack vs heap, object lifetime, pointers/references, compilation vs runtime, and basic time/space complexity. The chosen difficulty applies to other topics. There are no multiple-choice or coding exercises in newly generated quizzes. Historical quizzes and submissions remain readable in their original format.

The generator validates the exact question count and retries malformed output once. These format rules also apply to older saved prompt overrides. Generation uses the configured OpenAI API; submitting answers compares them with stored model answers without another AI call.

On **Generate a new quiz**, use **Copy ChatGPT prompt**, then **Open ChatGPT** and paste it. This prepares a prompt from your enabled topic bank without an OpenAI API call or API key. ChatGPT generates the questions and accepts your replies in that chat, under your ChatGPT plan's usage limits. It does not sync answers back to this site or include source uploads and private topic notes.

For daily delivery, ask ChatGPT to repeat the quiz in that same chat at a chosen time and time zone. Availability depends on your plan/workspace; no schedule is created by copying the prompt. See [scheduled tasks](https://learn.chatgpt.com/docs/automations) and [usage limits](https://learn.chatgpt.com/docs/pricing). The site's **Generate quiz** button still uses the API. Automatic generation of saved website pages would require a separately configured scheduler and generation backend.

## Notebook

- Papers: What it does, How it does it, and Results.
- Concepts: one freeform notes box.
- Markdown, inline/display LaTeX, equations, image upload/paste, and PDF attachments.
- Search, tags, sorting, collapsible sidebar, and Write / Split / Read modes.
- Save immediately with **Ctrl+S** (**Cmd+S** on Mac) on a Papers or Concepts writing page, or use the **Save** button at the bottom. Unsaved notebook changes also save automatically every five minutes while the notebook is open; unchanged notebooks make no periodic save requests. Browser drafts are still kept between saves. JSON import/export remains available; importing an existing note updates that note locally instead of creating an imported copy.
- Public reading, owner-only editing. New paper/concept notes become public when saved to the hosted library.

## Corkboard

`/corkboard` displays a searchable dashboard of named corkboards, matching the papers collection. Owners can create boards and open them to edit at `/corkboard/<id>`. Each board has separate saved content and a private browser draft. Images, Markdown/LaTeX writing, card layout, pins and threads are published together with **Save to website**. Visitors can explore the collection, view the canvas, or read complete cards. The original board and its browser draft are preserved.

Before deploying, apply `supabase/migrations/0005_corkboard.sql` if needed, then `supabase/migrations/0006_corkboard_collection.sql` to the existing Supabase project. The collection migration preserves existing board data. It uses the existing server credentials and owner login, revision conflict protection and a previous-version backup per board. See [Corkboard usage and deployment](docs/CORKBOARD.md) for migration and recovery steps. Run `yarn test:corkboard:e2e` for collection, editor and publication checks.

## Blogs

`/blogs` lists public essays, and `/blogs/[id]` opens a long-form reading view with a table of contents, heading anchors, dates, reading time, equations, and captioned figures. Signed-in owners can create posts or select **Edit post**, then switch between **Write**, **Split**, and **Read**. The Markdown/LaTeX editor uses the same rendering and insertion tools as paper notes, including pasted/uploaded images and an equation dialog.

Posts save only when the bottom **Save** button is clicked. Each editor keeps a quiet local browser draft that restores on reload in the same tab; a second tab can edit independently. **Write**, **Split**, and **Read** preview the current local draft. **Open reading view** opens the published post in another tab; **Download a copy** exports the current text and image attachments. Blog edits become public only after a successful Save.

The editors do not poll or save on navigation. A Save uses atomic revision checks and, if necessary, fetches the latest version and reapplies this tab's changes while retaining unrelated changes. If the same field or overlapping text was edited in both tabs, the tab saving takes precedence. Text typed while a Save is in flight stays local until the next save. A failed request leaves the draft intact and reports the failure beside the button without a recovery-copy dialog or notification banner. Papers and Concepts retry unsaved changes at the next five-minute autosave; Blogs continue to save only on a button click. Saves never overlap, and leaving the notebook stops its autosave timer.

The version-2 save protocol sends only changed fields and newly uploaded images, acknowledges saves without echoing image data, and safely recognizes retries after a lost response. Conditional reads return 304 when unchanged; when text changes but images match the client's SHA-256 digest, image bytes are omitted. Legacy full-document saves remain supported. Run `node --test tests/*.test.mjs` for merge, request, draft-storage, and rendering regressions.

In **Split** view, drag an image’s **Move** handle beside another image to arrange up to three images side by side, or above/below content to put it on its own row. Captions travel with their images, corner handles resize them, and Ctrl/Cmd+Z undoes layout changes directly in the preview. Image rows stack on small screens.

Blogs reuse the `notes` table and `/api/notes` endpoints. New post content is a versioned `labbook-blog` JSON document containing Markdown, a description, an author, and attachment links. The blog index reads a cached `notes.summary` instead of post bodies. The original Daily Quiz notes have been moved into Concepts using deterministic `legacy-note-<id>` IDs; their categories become tags and their existing image files stay in storage. Migration takes a backup, checks the source snapshot and library revision, saves and verifies the concepts, then removes unchanged source rows. Older `/notes/[id]` and `/blogs/[id]` links redirect to the migrated concept.

The video-diffusion example contains original text and two original SVG diagrams under `static/blogs/video-diffusion/`. Its reading layout takes inspiration from Lilian Weng's technical essays; the source article and images are not copied. Edit the sample like any other post. Local migration snapshots are kept in the ignored `.labbook/backups/` directory.

## Hosted storage and owner access

This repo targets **Cloudflare Workers with static assets**, using `@sveltejs/adapter-cloudflare`. The webcam/live-stream feature, routes, and binding have been removed. Wrangler retains its original migration history and adds a deletion migration to retire the former Durable Object on the next deployment.

The hosted notebook uses the **same Supabase project as Daily Quiz**, in a separate `research_libraries` table. It keeps the full library document plus one previous version. Images and PDFs are not stored in it: see **File storage** below. A database function checks the expected revision and updates the library and backup atomically. The table and function are inaccessible to anonymous/browser database clients; all access passes through SvelteKit server routes.

Before deploying the new homepage:

1. Apply `supabase/migrations/0004_labbook.sql` in the existing project's Supabase SQL editor. It creates only the new library table and function; it does not modify quizzes or existing notes.
2. Set `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` in `.dev.vars` for the import command. Keep the existing production Worker secrets of the same names. Never use a public/VITE-prefixed service-role key.
3. Validate and import the local library:

   ```powershell
   node scripts/import-labbook.mjs --file .labbook/library.json
   node scripts/import-labbook.mjs --file .labbook/library.json --apply
   ```

   The first command is a dry run with no network or writes. The second saves local backups of the source and remote library before uploading. It refuses to replace a nonempty remote library. To add newer notes to an existing hosted collection, use `--apply --merge`; changed versions are retained as separate entries. The source file is never modified.

4. Set `LABBOOK_ADMIN_PASSWORD` as a Worker secret, using a randomly generated password of at least 20 characters. A local password is configured in the ignored `.dev.vars` file. Store the chosen password in your password manager. Reading papers, concepts, and blogs is always public; editing requires the owner password.
5. Authenticate Wrangler, then run the checks and deploy through the existing pipeline or CLI:

   ```powershell
   yarn wrangler login
   yarn wrangler secret put LABBOOK_ADMIN_PASSWORD
   yarn run check
   yarn deploy
   ```

Use **Owner sign in** or open `/login` on the deployed site to edit. This is a single shared owner password, with no account registration, email provider, or separate authentication service. Sessions use a signed, secure, HTTP-only cookie and last 30 days with renewal during continued use. Rotating the password invalidates prior sessions. **Sign out** returns to public reading.

Cloudflare Error 1102 means a Worker resource limit was exceeded. On October 2, 2026, live traces confirmed `exceededCpu` at the Free plan's 10 ms limit; the accompanying HTML error caused the notebook's JSON parse error. Both editors handle non-JSON failures without leaving the editor and retain local drafts. A subsequent Save reconciles a lost acknowledgement. Papers and Concepts autosave unsaved changes every five minutes; Blogs save on explicit clicks. Keeping files in Storage keeps documents small enough to parse well within this limit. Raising the CPU limit requires Workers Paid; adding `limits.cpu_ms` on Free is rejected. Check live traces before attributing future failures to authentication or the network. See [Workers limits](https://developers.cloudflare.com/workers/platform/limits/).

`yarn deploy` and direct `yarn wrangler deploy` both run a fresh production build and verify that the server's JavaScript/CSS references match the uploaded browser assets. A failed build stops deployment. Keep `wrangler types` out of the build script: Wrangler's type generation also invokes the custom build, so including it would recurse.

On Windows, stop `yarn dev` or `yarn preview` with Ctrl+C before building or deploying. Their local Cloudflare process can lock `.svelte-kit/cloudflare`, causing an `EPERM` build failure. Stop the server and rerun `yarn deploy`; do not deploy output left behind by a failed build. Missing JavaScript files appear as MIME-type errors in the browser and prevent buttons from working.

To test against Supabase during Vite development, set `LABBOOK_STORAGE=cloud` in `.dev.vars`. This also enables the normal owner-login requirement. Production always uses Supabase and never the local file store.

## File storage

Images and PDFs in papers, concepts, blog posts and corkboards are uploaded once to the public Supabase Storage bucket `labbook-files`, named by their SHA-256, through the owner-only `/api/files` route. Rows keep only each file's URL, so opening a page transfers text and the browser downloads (and caches) a file only when it is shown. Supabase's free plan allows 5 GB of egress per month; before this change every homepage view downloaded all embedded files (about 7 MB) from the database.

Apply `supabase/migrations/0007_file_storage.sql` (bucket and `notes.summary`). Older rows with embedded base64 files stay readable; move them with:

```powershell
node scripts/move-files-to-storage.mjs           # dry run
node scripts/move-files-to-storage.mjs --apply   # backs up to .labbook/backups/, then saves
```

Exports and backups now contain file links rather than file bytes. Local development notebooks still embed files.

## Checks

```powershell
yarn run check
node --test tests/*.test.mjs
yarn build
```

The import script requires Node.js 22.18 or newer for TypeScript loading; Node.js 24 is recommended. Database migrations and production data changes are separate from the build.
