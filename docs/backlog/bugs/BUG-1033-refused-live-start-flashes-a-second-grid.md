---
id: BUG-1033
title: "A refused live start shows a second grid for a moment"
type: bug
status: specced
priority: P2
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: ADR-0027
depends_on: []
---

# BUG-1033 — A refused live start shows a second grid for a moment

## Symptom

Bitunix account in one-way mode. Each click on "Run live" shows a second grid of
the same name for a moment, marked "Live" and "Account unavailable" with a
warning that it cannot be read, in the sidebar and in the list. It disappears and
nothing has changed (trader report and screenshots, 2026-12-25). After switching
the account to hedge mode the grid started.

## Evidence

**Demonstrated:** the screenshots, one of them with the dialog saying that a live
grid needs hedge mode. That the one-way mode caused the refusal in the flashing
attempts is **inferred**.

## Fix

Check the preconditions before anything is shown as a live grid. State the hedge
mode requirement when the dialog opens, not after the click, and make the refusal
as visible as the action.

## Money consequence

A grid that appears and vanishes leaves the trader unsure whether real orders
exist, and invites repeated clicks.

## Acceptance criteria

- [ ] A test with a one-way account fails without the fix
- [ ] A refused start never shows a live grid
- [ ] The dialog names the hedge mode requirement before "Run live" is clicked

## Out of scope

Switching the account mode for the trader.
