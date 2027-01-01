---
id: BUG-1064
title: "Run live gives no visible answer when the account is in one-way mode"
type: bug
status: done
assignee: opencode
branch: fix/bug-1064
priority: P3
milestone: none
editions: [community, pro, private]
area: alerts
data_class: none
adr: none
depends_on: []
---

# BUG-1064 — Run live gives no visible answer when the account is in one-way mode

## Symptom

On an account in one-way mode the dialog already says that a live grid needs hedge
mode. Pressing **Run live** changes nothing on the screen. The press looks lost, so
the trader presses again.

## Evidence

**Demonstrated** (2026-12-27, live Bitunix account, 1.6.0-beta.748): four presses,
no visible change and, correctly, no order.

## Cause

The refusal has the same text as the notice that was there before
(`LiveGridConfirm.svelte`). It is announced to screen readers again, but it looks
identical.

## Fix

A press always gives a visible new answer: the refusal appears as its own message at the
button, different from the notice, and a repeated press is visible as a new one. This
holds for every action of the dialog (start, arm, resume, run live).

The button stays usable. [BUG-1033](BUG-1033-refused-live-start-flashes-a-second-grid.md)
decided that the start checks the mode, not the dialog, and the mode the dialog knows
can be old ([BUG-1057](BUG-1057-live-grid-trusts-an-old-position-mode.md)).

## Money consequence

None: nothing is placed.

## Acceptance criteria

- [x] In one-way mode a press shows a refusal that was not there before; a test fails without the fix
- [x] A second press is visible as a new answer
- [x] The button can be reached and pressed with the keyboard, and the answer is announced as an alert
- [x] After a switch to hedge mode a press starts the grid without reopening the dialog
- [x] With an unknown mode the refusal names that the mode is not known
- [x] The same holds for start, arm and resume
- [x] New texts exist in German and English

## Out of scope

Switching the position mode from this dialog. How old the known mode may be (BUG-1057).

## Done

A refusal after a press reads "Attempt N: reason", so it differs from the standing
notice and a repeated press gets a new number. A refusal over an unknown position
mode says that the mode is not known. All four dialog actions share the component.
