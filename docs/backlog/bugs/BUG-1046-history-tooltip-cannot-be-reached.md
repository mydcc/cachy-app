---
id: BUG-1046
title: "The order history tooltip closes before its details can be clicked"
type: bug
status: specced
priority: P2
milestone: none
editions: [community, pro, private]
area: trade-panel
data_class: none
adr: none
depends_on: [BUG-1045]
---

# BUG-1046 — The order history tooltip closes before its details can be clicked

## Symptom

In the sidebar "History" tab the tooltip vanishes as soon as the pointer leaves
the symbol, so "Details..." cannot be clicked. The tooltip also shows no funding.

## Evidence

**Demonstrated:** trader report and screenshot (2026-12-26).

## Fix

The view needs a redesign. Trader's reference: the Bitunix position details,
with closed PnL, fees, funding and a lifecycle (open, TP/SL set and changed,
funding, close), opened by click and staying open.

### First step (2026-12-28, agreed with the trader)

History and open orders share `OrderDetailsDisclosure.svelte`: the panel sits
beside the row, stays while the pointer or focus is inside, and a click pins it.
Still open: closed PnL, fees, funding and the lifecycle view.

## Money consequence

The trader cannot check what a trade cost in Cachy.

## Acceptance criteria

- [x] The details open and stay reachable with mouse, touch and keyboard
- [ ] The details show closed PnL, fees and funding
- [ ] The redesign is agreed with the trader before implementation

## Out of scope

Journal figures (BUG-1014).
