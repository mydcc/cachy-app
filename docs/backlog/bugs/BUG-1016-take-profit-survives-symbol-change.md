---
id: BUG-1016
title: "Take-profit target of the previous symbol survives a symbol change"
type: bug
status: specced
priority: P1
milestone: none
editions: [community, pro, private]
area: calculation
data_class: none
adr: none
depends_on: []
---

# BUG-1016 — Take-profit target of the previous symbol survives a symbol change

## Symptom

After switching the calculator from one symbol to another, TP1 keeps the old symbol's price. R/R and profit become meaningless, and Place Order would attach the foreign target.

## Evidence

**Demonstrated** (2026-12-25, screenshot): symbol LINKUSDT (price about 8) with TP1 = 63 carried over from SOLUSDT; R/R shown as 1962.78. Not sent to the venue. Cause unknown.

Seen again 2026-12-25: after switching from SOLUSDT to LINKUSDT, TP1 stayed 63 at an
entry of 7.99, and the panel showed `+$55.53 R/R: 735.86` with "Place Order"
enabled (screenshot).

## Fix

Decide: clear the targets on symbol change, or block submission while a target belongs to another symbol.

## Acceptance criteria

- [ ] A test changes the symbol with a target set and fails without the fix
- [ ] No order can carry a target entered for a different symbol

## Out of scope

Preset loading that sets symbol and targets together.
