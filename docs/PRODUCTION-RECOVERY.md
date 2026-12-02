# Production recovery — December 2, 2026

The November corkboard deployments used `C:/Users/aishi/Documents/REPO/daily-quiz`.
Earlier notebook, blog and navigation updates had been developed and deployed from
`C:/Users/aishi/Documents/Upenn/daily-quiz` but remained uncommitted there. Both
checkouts used the same GitHub remote and Cloudflare Worker.

The last shared commit was `0cf4b2e` (September 24). The corkboard addition
`5cfa301` was rebased onto that commit on November 19. It did not modify the
notebook implementation; it deployed the older notebook alongside the new board.
The newer Upenn worktree still had HEAD at `0cf4b2e`, explaining why searching
the committed history did not find the later fixes. The GitHub repository had
only `main`, no pull requests, and no later commits for these notebook changes.

The recovery copies the newer source and tests, merges the shared navigation,
layout, dependencies and README, and preserves the current corkboard collection
and publishing implementation. Private libraries, credentials, Git metadata and
generated builds are excluded from the copy.

Recovered behavior includes:

- Bottom Save controls, Ctrl/Cmd+S and five-minute autosave for Papers/Concepts.
- Literal four-digit year validation (`pattern={'[0-9]{4}'}`); the old Svelte
  attribute compiled to `[0-9]4`, which rejected years such as 2023.
- Removal of The Writing Desk and the older notebook presentation.
- Markdown/LaTeX blog editing, article formatting, image resizing and arrangement,
  explicit blog saves, local drafts and revision-aware merging.
- Papers/Logo navigation fixes and Daily Quiz removed from the main navigation.
  Existing quiz URLs and historical content remain available, as in the recovered source.
- Thirty-day renewable owner sessions, editor undo/indentation and preserved
  cursor/scroll position.
- Fresh builds on direct Wrangler deploys and checks for mismatched assets and
  concurrent server routing failures.

Use this `REPO/daily-quiz` checkout for subsequent builds and deployments. Commit
all application source and tests before deployment; a production fix left only
in another checkout can disappear when a different checkout deploys the Worker.

Validation commands:

```powershell
yarn run check
node --test tests/*.test.mjs src/lib/corkboard/board.test.mjs
yarn test:labbook:e2e
yarn test:corkboard:e2e
yarn build
```

Stop local dev/preview servers before the production build on Windows. The
browser test libraries live under ignored `.labbook/` directories, separate from
the user's library. Recovery and deployment do not run database migrations or
write user content.
