---
id: BUG-0877
title: Closing the desk's inspector drops an unsaved draft without asking
type: bug
status: done
shipped: unreleased
assignee: opencode
branch: fix/bug-0877-inspector-discard
priority: P3
milestone: none
editions: [community, pro, private]
area: ui
data_class: A
adr: none
depends_on: []
---

# BUG-0877 — Closing the desk's inspector drops an unsaved draft without asking

## Symptom

A trader who types into a rule or a grid in the desk's inspector and then
closes the pane (its close button, Escape, or closing the desk) loses the
input without a question. Every other path that replaces an inspector draft
(`startNewInDesk`, `startGridInDesk`, `showAlertInDesk`, `showGridInDesk`)
asks first. Since FEAT-0853 the grid form, the largest form in the desk, is
only reachable there.

## Evidence

**Derived** — found in the review of FEAT-0853 (PR #4745); not reproduced.

- `src/components/alerts/controlcenter/ControlCenterView.svelte`
  `closeInspector()` calls `alertPanelState.closeDeskHost()` directly.
- `src/stores/alertPanel.svelte.ts` `closeDeskHost()` ends in
  `this.reset(this.draft.symbol)`; no `hasUnsavedDraft` or
  `confirmDiscard()` on the way.

## Cause

The close path predates the discard question of FEAT-0842/0848.

## Fix

Ask through `confirmDiscard()` when `hasUnsavedDraft` before
`closeDeskHost()` on the pane's close and on Escape; keep the desk's own
unmount as it is or decide it explicitly (an unmount cannot wait for a
dialog).

## Acceptance criteria

- [x] A test reproduces the defect and fails without the fix
- [x] The test passes with the fix
- [x] Closing the pane with an untouched draft still asks nothing

## Implementation notes

- The pane's close button and Escape ask `confirmDiscard()` while
  `hasUnsavedDraft`.
- Closing the desk window itself still drops the draft without asking: an
  unmount cannot wait for a dialog.
- Found in review and not fixed here (outside this item):
  - "New alert" in the desk still replaces an unsaved pane draft without
    asking (`openBuilder` → `openAlertPanelWith`).
  - `WindowContainer` stops `keydown` propagation, so Escape pressed on a
    focused element inside a window never reaches the desk's
    `<svelte:window>` handler; it works only with the focus outside.
  - The discard dialog itself takes no focus and cannot be dismissed with
    Escape.

## Out of scope

- The composer window's own close.

## Links

- [FEAT-0853](../features/FEAT-0853-grid-creation-in-the-desk-inspector.md)
