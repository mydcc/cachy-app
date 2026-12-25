---
id: BUG-1023
title: "Close All confirmation keeps the old position count after a position closed"
type: bug
status: specced
priority: P3
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: []
---

# BUG-1023 — Close All confirmation keeps the old position count

## Symptom

A position was closed by its stop while the "Close all positions?" dialog was
open. The dialog kept saying "2 cached position(s)" and the old total notional,
while the Positions tab already showed one.

## Evidence

**Demonstrated** (2026-12-25, screenshot). Confirming closed the remaining
position without error and the toast reported one.

## Fix

Update count and notional while the dialog is open, or mark them as the state at
opening time and point out that the positions have changed.

## Acceptance criteria

- [ ] A test that removes a position while the dialog is open fails without the fix
- [ ] The dialog does not present an outdated count as current

## Out of scope

The live reconciliation that Close All performs after confirmation.
