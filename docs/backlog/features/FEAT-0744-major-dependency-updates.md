---
id: FEAT-0744
title: Major dependency updates
type: feature
status: done
priority: P3
milestone: none
editions: [community, pro, private]
area: deps
data_class: none
adr: none
depends_on: []
---

# FEAT-0744 — Major dependency updates

## Problem

There are several major dependency updates available that were not applied during the routine weekly dependency update pass because they represent breaking changes (according to SemVer) and require human review or explicit instruction.

## Proposal

The following packages have major updates available:

- `conventional-changelog-conventionalcommits`: 9.3.1 -> 10.4.1
- `katex`: 0.18.10 -> 0.19.1

TypeScript 7 is *not* part of this item — it is tracked in
[`FEAT-0224`](FEAT-0224-typescript-7-update.md), blocked on SvelteKit /
svelte-check / typescript-eslint support.

Investigate each major version bump, review their changelogs and migration guides, and apply them individually or in logical groups, ensuring no regressions.

## Acceptance criteria

- [x] `conventional-changelog-conventionalcommits` is updated to 10.x.x.
- [x] `katex` is updated to 0.19.x — via FEAT-0641's direct-katex route:
      `marked-katex-extension` removed, in-house tokenizer in
      `src/utils/markdownUtils.ts`, `katex` at `^0.19.1` with no overrides.
- [x] All tests pass after applying the updates. — targeted suites green
      locally (markdown corpus, `indicatorFormulas`, `markdownLoader`,
      sanitizer, fast-check props, release-guard). The full suite ran on
      `develop` after the #5099 squash-merge (`5818dc4eb`): 950/952 files
      green; the two failures were #5099 fallout (ESLint escape in the new
      math regex; a journal-hydration race in one component test exposed by
      faster transforms) and are fixed by the follow-up PR (#5113). Merge
      order for the pair is #5114 first, then #5113: the two PRs' checks are
      mutually red until both land (this flip clears the stale-claim check
      that fails #5113's docs job; #5113 clears the ESLint failure red on
      this PR), so no order is green pre-merge — `develop` is fully green
      once #5113 lands. Shipped in PR #5099 (`5818dc4eb`).

## Out of scope

- Application of these updates to the codebase directly without human review or explicit testing.
- Updates to `svelte` / `svelte-check` / `svelte-eslint-parser` because they cause issues with strict `$props` typings that are out of scope for the deps lane.
