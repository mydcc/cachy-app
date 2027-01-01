---
id: BUG-1046
title: "The order history tooltip closes before its details can be clicked"
type: bug
status: done
assignee: claude
branch: feature/history-positions-view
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

### Second step (2026-12-30, decision of the trader: variant A)

The History tab gets a second view, "Positions": closed positions from
`get_history_positions`, each with price result, fees, funding and net. A click
opens the lifecycle (opened, TP/SL rows, closed) and it stays open. Everything is
matched by position id; nothing is assigned by symbol or time. The order view
stays without funding.

Limits of the venue: funding is a total per position, not per payment; a stop
moved in place leaves no row of its own. Bitunix only, not for paper trading.

## Money consequence

The trader cannot check what a trade cost in Cachy.

## Acceptance criteria

- [x] The details open and stay reachable with mouse, touch and keyboard
- [x] The details show closed PnL, fees and funding
- [x] The redesign is agreed with the trader before implementation

## Out of scope

Journal figures (BUG-1014).
