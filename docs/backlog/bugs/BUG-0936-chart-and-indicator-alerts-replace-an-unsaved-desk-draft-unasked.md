---
id: BUG-0936
title: Creating an alert from the chart or an indicator replaces an unsaved desk draft without asking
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

# BUG-0936 — Creating an alert from the chart or an indicator replaces an unsaved desk draft without asking

## Symptom

With unsaved edits in the desk's inspector, "alert at this price" on the chart or
the alert action of an indicator discards them silently.

## Evidence

**Derived**, found in the review of BUG-0935. `CandleChartView.svelte` and
`IndicatorAlertAction.svelte` call `openAlertPanelWith` directly, which seeds a
new draft and takes the host from the desk.

## Cause

These entry points skip the discard question.

## Fix

Call `startNewInComposer` from those sites.

## Acceptance criteria

- [ ] A test reproduces the silent replacement and fails without the fix
- [ ] An untouched or invisible draft opens the composer without a question

## Out of scope

Changing the discard dialog itself.

## Links

- [BUG-0935](BUG-0935-new-alert-in-the-desk-replaces-an-unsaved-draft-unasked.md)
