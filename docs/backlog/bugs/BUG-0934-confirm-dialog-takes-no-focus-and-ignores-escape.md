---
id: BUG-0934
title: The confirm dialog takes no focus and cannot be dismissed with Escape
type: bug
status: done
shipped: unreleased
assignee: claude
branch: fix/bug-0934-dialog-focus
priority: P3
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: []
---

# BUG-0934 — The confirm dialog takes no focus and cannot be dismissed with Escape

## Symptom

The discard question stays open when Escape is pressed.

## Evidence

**Derived.** `DialogView.svelte` handles Escape on its own `div` only and moves
the focus only to the prompt input, so a confirm or alert dialog never receives
the key.

## Cause

No element of a confirm or alert dialog is focused on open.

## Fix

Focus the dialog on open, the dismissing button for a confirm so that Enter
cannot accept a destructive question by accident. Focus alone is not enough:
`handleKeydown` answers "yes" to any Enter that bubbles up, so the Enter branch
needs to be limited to the prompt. `DialogWindow.destroy()` already resolves a
closed dialog with "no".

## Acceptance criteria

- [x] Escape answers a confirm dialog with "no", proven by a test
- [x] Enter right after opening does not accept a confirm dialog

## Out of scope

Window-level Escape propagation (BUG-0933).

## Notes

Not done: focus is not handed back to the opening control after the dialog
closes; it could take the focus from a caller that places it itself.

## Links

- [BUG-0877](BUG-0877-closing-the-desk-inspector-drops-an-unsaved-draft-unasked.md)
