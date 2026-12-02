# Make the repository public

## Objective
`getpontix/pontix` becomes public with no secret or personal data anywhere in its history, and the release gates described in `docs/releasing.md` become active.

## Problem
While the repository is private on the free plan, three things are off. The `main` ruleset (PR with code-owner review) and the `npm-release` environment reviewer are not enforced. npm does not generate provenance attestations either. The community-adapter plan (step 2) also needs a public repository.

## Why
"Nothing done from the console" includes trusting what ships: public code, enforced gates, provenance on every package.

## Scope
- Audit the whole history (all refs) for secrets and personal data. The last scrub was on 2026-11-15; since then many fixtures were captured from the owner's real accounts (Mercadona, Wallapop, Telegram, DUIN, Google Calendar).
- Remediate what is found: change the files on `main` for anything only on the tip, and rewrite history only with the owner's OK.
- Turn on the `npm-release` environment reviewer and the `main` ruleset.
- Switch visibility to public, but only after the owner confirms. This step is irreversible in practice.

## Constraints
- Never print a secret. Report only the location, kind and whether it is real.
- History rewrite, force-push, visibility change and ruleset changes need the owner's explicit OK.
- `docs/research/` stays gitignored. Never push the pre-scrub bundle or the `pre-agpl-history` tag.
- English artifacts.

## Tasks
- [x] T1: audit all history for secrets (gitleaks triage) and personal data in tracked files, commit metadata and fixtures. Route: delegated direct, mapping trigger (357 commits, many files); read-only.
- [x] T2: remediate the findings. Route: decided after T1; rewriting history needs the owner's OK.
- [x] T3: activate the gates (environment reviewer, `main` ruleset) and switch to public. Route: inline `gh api`, with the owner's OK.

## Acceptance criteria
- A fresh mirror clone has no real secret and no third party's personal data in any blob or commit message.
- The owner's own data that remains public is a conscious decision recorded here.
- The repository is public, `npm-release` requires the maintainer's approval, and `main` requires a PR with code-owner review.

## Checks
`gitleaks git` on a fresh mirror clone; targeted `git log -p --all` searches for the patterns found by T1.

## TDD
Mode: off (no project/session setting). There are no code changes, so no runner applies.

## Delivery
Mostly repository settings; any file fix goes on a small branch and PR. Strategy `ask-on-risk`.

## Progress
- 2026-12-01: document created. `gitleaks git` on all 357 commits found 19 `generic-api-key` hits, all in test files or fixtures (likely dummies; T1 triages them).
- 2026-12-01: T1 done (delegated, read-only, all refs). Secrets: none real. The 16 test constants are `0123456789ab…`; `adapters/x/src/oauth1.test.ts` holds Twitter's published OAuth1 documentation sample. Third-party personal data: none.
  - One finding is only in history: `adapters/wallapop/src/__fixtures__/users-me.capture.json` at 7caa776 holds the owner's real Wallapop profile (id, first name, web slug, register date). 53640f5 scrubbed it at the tip.
  - Owner's own data, acceptable unless the owner decides otherwise: name and gmail in commit metadata; GitHub handle in CODEOWNERS and docs; "Angel Ravelo" in `mapper.test.ts`; Mercadona list names and warehouse 4045.
  - Postal code 08990 in a Wallapop item fixture. Probably synthetic; not verified.
  - Pending: the owner's choice on rewriting history.
- 2026-12-01: T2 done, with the owner's OK. Backup bundle `../pontix-backup-pre-public-20261201.bundle`, which holds the old history; never push or share it. `git filter-repo` on a fresh mirror did three things: mailmap from the gmail to `46872830+angeltonio@users.noreply.github.com`; replaced the old `users-me.capture.json` blob with the scrubbed one; replaced the real Wallapop id, slug and name in tests with `--replace-text`. Verified: 0 gmail, 0 real values, tip tree identical. Gitleaks still flags only the dummy test constants. Every commit hash changed, so hashes quoted in earlier progress lines are stale.
- 2026-12-01: T3 done.
  - Why a new repository: a force-push would have kept the old commits reachable through `refs/pull/*` and by SHA. So the old repository was renamed to `getpontix/pontix-archive-20261201` and kept private.
  - A new `getpontix/pontix` received the rewritten `main` and tags, was verified from a fresh mirror clone, and was made public.
  - Environment `npm-release`: the reviewer is the maintainer; deploys only from `main`.
  - Ruleset `main` (active): PR with code-owner review, no force push, no deletion. Admin bypass, so release bumps can still go straight to `main`.
  - Local clone realigned; repo-local `user.email` set to the noreply address.
- Pending (owner):
  - Re-activate the repository in Woodpecker; the old webhook pointed at the archived repository's id.
  - Check that npm Trusted Publishing still accepts `getpontix/pontix` on the next release.
  - Turn on "Keep my email addresses private" and "Block command line pushes that expose my email" in GitHub settings.
  - Delete the archive repository when no longer needed.
- 2026-12-01: cleanup and hardening.
  - Removed the 13 local branches that held the old history; their work is in `main`. The `feat/x-adapter` standby commit survives only in the backup bundle.
  - Removed the rewrite mirror and the audit scratch files. Ran `git gc --prune=now`: no commit or blob left in the local clone contains the owner's gmail address.
  - Enabled on GitHub: secret scanning, push protection, Dependabot alerts and security updates, private vulnerability reporting.
  - Repo metadata: homepage `https://pontix.dev`, plus topics.
  - Added `SECURITY.md` through a PR.
- 2026-12-02: pre-launch exposure check, read-only.
  - Anonymous mirror clone of the public repository (336 commits, every ref): no real secret and no real Wallapop data. Gitleaks flags 14 hits, all dummy test constants.
  - One finding: the merge commit GitHub generated for PR #1 (`refs/pull/1/merge`) had the owner's gmail as author, because it was created before "Keep my email addresses private" was turned on. Fixed by pushing to the PR branch, which regenerates that ref.
  - All 36 published npm tarballs: no fixtures, no personal data, gitleaks clean.
  - `pontix.dev` (Cloudflare Pages, output `site/`) serves only the landing; unknown paths fall back to the home page.
  - GitHub: no Actions or environment secrets, no deploy keys, single collaborator, secret scanning and push protection on, no alerts, workflow token read-only.
  - Local store: `secrets.json` and the key file are `600`; all 14 values are AES-256-GCM sealed. The backup bundles were `644` and are now `600`.
  - Pending (owner): confirm 2FA on the GitHub account.
