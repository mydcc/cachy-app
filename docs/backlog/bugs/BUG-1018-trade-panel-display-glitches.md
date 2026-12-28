---
id: BUG-1018
title: "Trade panel display glitches seen in the live run"
type: bug
status: done
assignee: opencode
branch: fix/bug-1023-1018
priority: P3
milestone: none
editions: [community, pro, private]
area: trade-panel
data_class: none
adr: none
depends_on: []
---

# BUG-1018 — Trade panel display glitches seen in the live run

## Symptom

1. Account Balance shows the raw long decimal, cut off by the field.
2. The Close All dialog states a total notional computed at entry prices, while the panel shows the current exposure; the dialog does not say which.

The blanking margin mode is tracked in
[BUG-1022](BUG-1022-margin-mode-chip-blanks-by-itself.md), the outdated Close All
count in [BUG-1023](BUG-1023-close-all-dialog-keeps-outdated-count.md).

## Evidence

**Demonstrated** (2026-12-25, screenshots). Item 2 is derived: the dialog figure equals the sum of size times entry price. Causes unknown.

## Fix

Format the balance to venue precision for display only; label or mark-price the dialog figure.

## Acceptance criteria

- [x] Both are fixed or closed with a reason

## Out of scope

Calculation values themselves.

## Done

1. The balance field shortens more than four decimals for display, rounding down;
   the stored value the calculation reads is unchanged.
2. The dialog already used the mark price and falls back to the entry price when a
   position has none. It now says which of the two the figure stands on.
