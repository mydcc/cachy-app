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

1. Margin Mode briefly reads `— • One-way` while a position is open.
2. Account Balance shows the raw long decimal, cut off by the field.
3. The Close All dialog states a total notional computed at entry prices, while the panel shows the current exposure; the dialog does not say which.

## Evidence

**Demonstrated** (2026-12-25, screenshots). Item 3 is derived: the dialog figure equals the sum of size times entry price. Causes unknown.

## Fix

Keep the last known margin mode, or mark it as loading; format the balance to venue precision for display only; label or mark-price the dialog figure.

## Acceptance criteria

- [ ] Each of the three is fixed or closed with a reason

## Out of scope

Calculation values themselves.
