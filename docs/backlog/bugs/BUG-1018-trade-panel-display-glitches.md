---
id: BUG-1018
title: "Trade panel display glitches seen in the live run"
type: bug
status: specced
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

- [ ] Both are fixed or closed with a reason

## Out of scope

Calculation values themselves.
