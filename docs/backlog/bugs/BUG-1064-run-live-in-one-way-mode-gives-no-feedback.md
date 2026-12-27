---
id: BUG-1064
title: "Run live gives no visible answer when the account is in one-way mode"
type: bug
status: ready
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

Disable the button while the account is known to be in one-way mode and connect it
to the notice as its reason. As soon as hedge mode is read, it is enabled. While
the mode is unknown it stays enabled: the start checks the mode itself.

## Money consequence

None: nothing is placed.

## Acceptance criteria

- [ ] In one-way mode the button is disabled and names its reason; a test fails without the fix
- [ ] After a switch to hedge mode it is enabled without reopening the dialog
- [ ] With an unknown mode it is enabled, and the start still refuses a one-way account

## Out of scope

Switching the position mode from this dialog.
