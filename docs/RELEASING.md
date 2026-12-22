# Maintainer notes

## Repository protections

`.github/CODEOWNERS` assigns every file to the repository owner.
`.github/rulesets.json` contains three policies:

1. **Main safety:** the `verify` status check must come from GitHub Actions and
   pass against the latest base branch; no force pushes, main deletion or merge
   commits. Nobody, including the owner, bypasses this ruleset.
2. **Owner approval:** pull requests need code-owner approval, latest-push
   approval and resolved conversations. Changes dismiss stale approvals.
   Only the owner's exact GitHub user ID can
   bypass the review rules, **through a PR only**, since GitHub does not permit
   self-approval. There is no role-wide, app or deploy-key bypass.
3. **Release tags:** only the owner can create, change or delete `v*` tags.
   Treat published tags as immutable even though the owner retains recovery
   authority.

Visitors can fork the source and open PRs, not push to this repository. Only
the owner should have write access. Actions allow only the reviewed checkout
and setup-node SHAs, with read-only tokens and bot review approval disabled.
Keep auto-merge off. Account administrators can change these
settings, so protect the owner account with a passkey or MFA.

The verifier rejects extra writers, deploy keys and pending invitations.
GitHub did not persist the per-user review-dismissal option for this personal
repository, so that option is not listed as an enforced rule.

## Configure and verify

Use an authenticated GitHub CLI with repository administration permission.
Replace `OWNER/REPOSITORY` with the intended personal repository:

```sh
npm run repo:check -- --repo OWNER/REPOSITORY
npm run repo:protect -- --repo OWNER/REPOSITORY
npm run repo:check -- --repo OWNER/REPOSITORY
```

`repo:check` reads back remote settings and fails if required controls are
missing. Files in `.github/` do not enforce protections by themselves.
`repo:protect` applies the policy and verifies the result. It does not change
visibility, collaborators, Git history or Cloudflare resources.

The public-repository policy also requires approval before workflows from
external contributors run, private vulnerability reporting, secret scanning
and secret push protection. GitHub Free supports rulesets on public repos;
private repos need a supported paid plan.

## Release procedure

### Source and attribution

Run the [local checks](../CONTRIBUTING.md#local-checks) with the optional Office
runtime. Review the complete diff, staged objects, reachable history, author
and committer metadata and [screenshot contents](../CONTRIBUTING.md#documentation-screenshots).
Pattern scanning can miss private data. Inspect the output of `npm run export:template`;
this command copies publishable source and excludes configuration, Git history,
mail and backups. It publishes nothing.

Use a GitHub noreply address for local commits **and GitHub squash merges**.
Check **Settings → Emails → Keep my email addresses private** before merging.
An address on the PR does not determine all squash metadata. The scanner
recognizes GitHub system and bot attribution and blocks personal emails in
source commits. In PR CI it checks the temporary merge's SHA, parents, message
and GitHub committer before normalizing only its generated attribution emails.
All source commits and trees remain scanned.

A metadata rewrite changes commit IDs and invalidates old signatures. Obtain
approval and keep a private recovery backup. Check cached commits and PR
references separately; rewriting a branch leaves other references intact.

### Approval and publication

Require `verify` on the latest changes and keep CODEOWNERS on `main`. Review
fork code before approving a workflow run. Merge approval is separate. CI has
no production credentials, deployment job, `pull_request_target` trigger or mail
artifacts. Review collaborators, invitations, deploy keys, installed apps,
Actions secrets and write tokens. Confirm MFA, private reporting, recovery
methods and authorized applications with the account owner.

Run `repo:check` after every safeguard change. Changing visibility or publishing
a tag or release requires explicit owner approval. No license has been selected.
Any open-source release requires license and dependency attribution review,
an approved `LICENSE`, any required notices and matching package metadata.

### Deployment

Use the [Cloudflare deployment guide](DEPLOYMENT.md) for migrations, live
login, delivery, calendar and Office checks and D1/R2 recovery. Test separate
owner and member accounts before widening access. Never revert a populated
multi-user installation to single-user code. Calls open Cloudflare's public
Meet demo; anyone with the room link can join.

## Temporary development dependency override

The pinned Miniflare versions used by Wrangler and the Worker test plugin
require an older `ws` with
[GHSA-37g9-w4hg-h9qr](https://github.com/advisories/GHSA-37g9-w4hg-h9qr).
`package.json` overrides only Miniflare's `ws` to the patched `8.23.1`; this
does not change the deployed mailbox runtime. Remove the override after the
pinned upstream tools supply a patched version and the full checks pass.
Do not use `npm audit fix --force` to replace the Worker test plugin with an
incompatible version.
