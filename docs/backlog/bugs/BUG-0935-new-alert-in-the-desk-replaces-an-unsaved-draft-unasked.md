---
id: BUG-0935
title: New alert in the desk replaces an unsaved pane draft without asking
type: bug
status: done
shipped: unreleased
assignee: claude
branch: fix/bug-0935-new-alert-discard
priority: P3
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: []
---

# BUG-0935 — New alert in the desk replaces an unsaved pane draft without asking

## Symptom

With unsaved edits in the desk's inspector, "New alert" discards them silently.

## Evidence

**Derived.** `openBuilder` in `ControlCenterView.svelte` calls
`openAlertPanelWith`, which seeds a new draft without checking
`hasUnsavedDraft`.

## Cause

`openBuilder` skips the question that `showAlertInDesk`, `startNewInDesk` and
`startGridInDesk` (`openAlertPanel.ts`) and the inspector's close ask.

## Fix

Ask the discard question in `openBuilder` before seeding, on the same
condition as the other entry points (`wouldLoseDraft`).

## Acceptance criteria

- [x] A test reproduces the silent replacement and fails without the fix
- [x] An untouched draft opens the composer without a question

## Out of scope

The other callers of `openAlertPanelWith`, until each is shown to lose a draft.

## Links

- [BUG-0877](BUG-0877-closing-the-desk-inspector-drops-an-unsaved-draft-unasked.md)
