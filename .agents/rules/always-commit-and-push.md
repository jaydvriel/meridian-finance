---
description: Automatically commit and push verified changes to origin/main in meridian-finance so the Fly.io deploy workflow runs without waiting for a follow-up prompt.
---

# Always Commit & Push Verified Changes

Whenever you complete a requested code change in `meridian-finance` and verification passes:

1. **Verify first** — run `npm run typecheck` and the relevant test suite(s) before committing. Never push failing code.
2. **Stage only task-relevant files** — use explicit paths with `git add` (avoid `git add -A` when unrelated untracked files exist).
3. **Commit with a concise message** — summarize the change clearly.
4. **Push to `origin main`** — pushing to `main` automatically triggers the Fly.io deploy workflow (`.github/workflows/fly-deploy.yml`).
5. **Report the result** — include the commit hash, brief summary, and confirmation that the push succeeded (and skip pushing if the user explicitly asked for a PR/branch or local-only change).
