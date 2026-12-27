---
id: BUG-1021
title: "Order panel hints do not say what is wrong, why, or what to do"
type: bug
status: done
assignee: opencode
priority: P2
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: []
---

# BUG-1021 — Order panel hints do not say what is wrong, why, or what to do

## Symptom

With a risk too small for the instrument, two separate hints appear and neither
tells the trader what to change:

- above the button: "Not current — these figures and the order they would
  produce no longer match what the form says."
- below the button: "Size 0.04 is below the instrument minimum of 0.1."

The summary meanwhile shows `Size 0.1`, not the 0.04 the second hint names, and
"Place Order" looks enabled.

## Evidence

**Demonstrated** (2026-12-25, screenshot): SOLUSDT, 2x, ATR stop 1h, risk per
trade 0.02 %.

**Derived** from `components/results/PlaceOrderPanel.svelte`: a submit with stale
inputs is refused (`staleInputs`), but the button is only disabled by `ready`,
direction and `submitting`. **Inferred:** the refused size leaves the previous
calculation in the summary, which then reads as stale.

The stale hint also appears and disappears by itself (trader observation). The
screenshot shows entry 62.32 in the form and 62.34 in the summary.
**Inferred** from `lib/tradeStaleness.ts`: the live price moves the form's
entry, the size is below the minimum so no new calculation replaces the old
one, and the hint clears whenever the price returns to the old value.

## Fix

Rewrite the hints (German and English) so that each names the cause and the next
step, e.g. the risk per trade needed to reach the minimum size. Show one combined
hint where one cause produces both. Do not show figures of an earlier
calculation as if they were this one, and make the blocked button look blocked.

## Acceptance criteria

- [x] A test with a size below the minimum fails without the fix
- [x] The hint names the cause, the minimum and what to change
- [x] A live price tick alone does not make the hint flicker
- [x] Only one hint appears for one cause
- [x] The button is visibly blocked while submit would be refused
- [x] Stale hints (`staleCalculation`, `staleStopCleared`) name a next step

## Done

On branch `fix/bug-1021-panel-hint`. A refused calculation (size below or above
the venue's bounds, leverage above the maximum, an invalid input) marks the
result as refused. The panel then shows neither the earlier figures nor a second
note, and the button is disabled; the error line is the one hint. Below the
minimum it names the risk per trade (or risk amount) that reaches it. While the
figures are stale the button looks and reads as blocked, and a press still says
why.

## Out of scope

The sizing calculation and the order gate's refusal rules.
