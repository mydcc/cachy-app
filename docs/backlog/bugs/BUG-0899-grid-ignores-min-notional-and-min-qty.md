---
id: BUG-0899
title: A grid places orders below the venue's minimum notional or quantity
type: bug
status: in-progress
assignee: opencode
branch: fix/grid-order-rounding
priority: P1
milestone: none
editions: [community, pro, private]
area: exchange
data_class: none
adr: ADR-0027
depends_on: []
---

# BUG-0899 — A grid places orders below the venue's minimum notional or quantity

## Problem

Levels whose quantity or notional is under the venue's minimum are rejected at placement. The grid runs with holes in its ladder and the trader is not told.

## Proposal

Check minNotional and minQty per level at start and refuse a start where any level falls short; show the figure at the field.

## Money consequence

Money: a missing take-profit or opening leg on a live position.

## Acceptance criteria

- [ ] A test reproduces the problem and fails without the fix
- [ ] The test passes with the fix

## Out of scope

Everything not named in the proposal.

## Open questions

None yet. Found in the reconciliation of the grid implementation against `docs/RAG/Technische Architektur von Futures-Grid-Bots.md`.

## State

Shipped for the minimum quantity (`minTradeVolume`): a live start is refused with `grid-below-min-quantity`. The symbol metadata carries no minimum notional, so that half is not checked; it needs the venue's contract data first.
