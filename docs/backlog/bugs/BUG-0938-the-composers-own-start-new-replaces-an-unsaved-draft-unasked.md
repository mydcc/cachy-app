---
id: BUG-0938
title: The composer's own "start new" replaces an unsaved draft without asking
type: bug
status: specced
priority: P3
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: []
---

# BUG-0938 — The composer's own "start new" replaces an unsaved draft without asking

## Symptom

With unsaved edits on a stored rule or a grid, "start new" in the alert panel
discards them silently.

## Evidence

**Derived**, found in the review of BUG-0935. `startNew()` in
`AlertPanelView.svelte` calls `alertPanelState.startSignal` directly.

## Cause

The button skips the discard question.

## Fix

Ask through `alertPanelState.confirmDiscard` when the draft has unsaved edits.

## Acceptance criteria

- [ ] A test reproduces the silent replacement and fails without the fix
- [ ] An untouched draft is replaced without a question

## Out of scope

Changing the discard dialog itself.

## Links

- [BUG-0936](BUG-0936-chart-and-indicator-alerts-replace-an-unsaved-desk-draft-unasked.md)
