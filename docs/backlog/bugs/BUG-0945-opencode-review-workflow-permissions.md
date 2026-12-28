---
id: BUG-0945
title: opencode review workflow fails on the bot permission assertion
type: bug
status: specced
priority: P3
milestone: none
editions: [community, pro, private]
area: ci
data_class: none
adr: none
depends_on: []
---

# BUG-0945 — opencode review workflow fails on the bot permission assertion

Filed from GitHub issue #2331 (2026-08-25). This file is the backlog home
of that issue; the issue closes as superseded once the mirror sync has
created this item's issue.

## Symptom

The `opencode` review workflow (`.github/workflows/opencode.yml`) failed on
PRs (e.g. #2312, run 32887068864 and successors) with:

```
User github-actions[bot] does not have write permissions
##[error]Process completed with exit code 1.
```

The jobs declare `pull-requests: write` / `issues: write`, but the action's
own collaborator-permission assertion for `github-actions[bot]` resolves to
`none`, so comment creation is refused. Substantive reviews still arrive via
other paths, but a red check from this assertion blocks clean merges.

## Evidence

**Demonstrated (2026-08-25, #2331)** — failing runs quoted there.
**Intermittent / not since observed:** sampled `opencode.yml` runs on
2026-12-11 completed successfully. The workflow still passes
`GITHUB_TOKEN: ${{ github.token }}` (checked 2026-12-11), so the structural
cause named in #2331 is unchanged; whether the assertion still trips needs
a failing run as current proof before any fix is attempted.

## Cause

Derived from #2331: the action asserts collaborator permissions for
`github-actions[bot]`, which GitHub resolves to `none` for the default
token, regardless of the job's declared `permissions:` block.

## Finding (2026-12-28)

The review job did not run at all: the step `Detect code changes` had no
`id: gate`, so `needs.changes.outputs.code` was empty and `review` was skipped
while the run stayed green. The missing line is added. The permission assertion
can only be judged once a review has run on a PR that touches code, so this item
stays open until then.

## Fix

Decide between the directions from #2331, then apply one:

- pass an explicit PAT / GitHub-App token instead of `GITHUB_TOKEN`, or
- disable the action's permission assertion, or
- mark the check non-required until the token question is settled.

Step one is the same as for any intermittent CI failure: capture a current
failing run. If none occurs on the next several PRs, close this item as not
reproducible instead of changing the workflow on suspicion.

## Acceptance criteria

- [ ] A current failing run is captured here, or the item is closed as not reproducible after several green PR runs
- [ ] The chosen fix direction is recorded here with its reason
- [ ] An `opencode.yml` run completes including its comment path on a PR; no `Process completed with exit code 1` from the permission assertion
- [ ] `npm run backlog:check` passes with this item (the index is generated on demand and never committed)

## Out of scope

- Which model/provider the review workflow uses.
- The other agent review paths that already deliver substantive reviews.

## Links

- GitHub #2331 — originating issue with the failing run references
- `.github/workflows/opencode.yml`
