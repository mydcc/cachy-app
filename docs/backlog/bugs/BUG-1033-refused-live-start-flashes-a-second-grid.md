---
id: BUG-1033
title: "A refused live start shows a second grid for a moment"
type: bug
status: done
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

## Cause

"Run live" stored the live copy first and let its start check everything
afterwards (`runGridLive.ts`). Those checks read the exchange. Until they
refused and the copy was deleted, every list showed it as a second grid, without
a run and so as "Account unavailable".

## Fix

Check the preconditions before anything is shown as a live grid. State the hedge
mode requirement when the dialog opens, not after the click, and make the refusal
as visible as the action.

**Built:**

- The start stores the copy together with its run, once every check has passed.
  This covers all refusals before the first order, not only the one-way mode.
- The unstored copy takes the same lock as every live start, so two starts cannot
  share one free budget.
- The dialog names the account's position mode and that hedge mode is required.
  In a one-way account it says so at once. A refusal has a frame and larger text,
  is announced again when it repeats, and a refusal over the mode goes away once
  another mode is known.
- The button stays usable in one-way mode: the start decides, not the dialog.
- When orders were tried and refused, the copy stays, because an order may have
  reached the exchange (BUG-0887). This now also holds when the start breaks off
  with an error after orders went out.
- A start that breaks off before its first order leaves no active or waiting run
  behind. A stored grid gets its former state back.
- A copy never replaces a stored grid with the same id.

**Left open:** the mode shown and checked can be an old reading. That was so
before and is BUG-1057.

## Money consequence

A grid that appears and vanishes leaves the trader unsure whether real orders
exist, and invites repeated clicks.

## Acceptance criteria

- [x] A test with a one-way account fails without the fix
- [x] A refused start never shows a live grid (until orders are tried, see Built)
- [x] The dialog names the hedge mode requirement before "Run live" is clicked
- [ ] Verified live: "Run live" on a one-way account shows no second grid

## Out of scope

Switching the account mode for the trader.
