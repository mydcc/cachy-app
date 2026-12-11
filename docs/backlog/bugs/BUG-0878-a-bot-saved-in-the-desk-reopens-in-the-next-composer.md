---
id: BUG-0878
title: A bot reopened in the desk's inspector after a save reappears in the next composer
type: bug
status: done
shipped: unreleased
assignee: opencode
branch: fix/bug-0878-desk-reload-seed
priority: P3
milestone: none
editions: [community, pro, private]
area: ui
data_class: A
adr: none
depends_on: []
---

# BUG-0878 — A bot reopened in the desk after a save reappears in the next composer

## Symptom

After a bot is saved from the desk's inspector and reopened there, opening
the composer while the desk stays open shows that bot instead of a blank
draft.

## Evidence

**Derived** — found in the review of FEAT-0853 (PR #4745); not reproduced.

- `src/stores/alertPanel.svelte.ts` `loadForEdit()` sets
  `this.seedPending = !this.panelMounted;`, and `panelMounted` only reflects
  the composer, so a load for the desk's own pane marks a seed.
- `openFor()` then keeps the draft on the next composer mount.
- FEAT-0853 fixed the grid counterpart (`loadGridForEdit` skips the seed
  while the desk hosts the pane). The same change is not safe here as-is:
  FEAT-0843 loads a rule from the desk and then opens the composer on it,
  which relies on the seed.

## Cause

`seedPending` cannot tell a load for the desk's pane from a load for the
composer that is about to open.

## Fix

Give the FEAT-0843 path an explicit seed (or a load parameter) instead of
inferring it from `panelMounted`, then skip the seed for loads that stay in
the desk.

## Acceptance criteria

- [x] A test reproduces the defect and fails without the fix
- [x] The test passes with the fix
- [x] FEAT-0843's "open in composer" from the desk still opens on the rule

## Implementation notes

- No production path loads from the desk and then opens the composer any
  more: since FEAT-0848 `showAlertInDesk` hands the host to the desk itself.
  `loadForEdit` therefore uses the same condition as `loadGridForEdit`, with
  no extra parameter. A load while the composer hosts the draft is still kept
  for the following mount. The third criterion is therefore superseded: the
  desk-to-composer path it protects no longer exists.

## Links

- [FEAT-0853](../features/FEAT-0853-grid-creation-in-the-desk-inspector.md)
