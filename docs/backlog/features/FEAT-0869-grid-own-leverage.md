---
id: FEAT-0869
title: Let a grid state its own leverage and book its fills at it
type: feature
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: alerts
data_class: none
adr: none
depends_on: []
assignee: opencode
branch: feat/grid-leverage
shipped: unreleased
---

# FEAT-0869 — Let a grid state its own leverage and book its fills at it

## Problem

A grid has no leverage of its own. Its fills take whatever leverage the trade
panel shows at the moment a level fills, so changing the panel for a manual
trade silently changes the margin and the liquidation of a running grid. Two
grids on different symbols cannot run at different leverage.

A resting paper order also did not remember a leverage at all. Even a stated
one would have been dropped, and the fill booked at the panel's value.

## Proposal

- **Document:** the grid document gains an optional `leverage`, a whole number
  from 1 to 125. It is validated by the core, normalised (`10.0` → `10`) and
  part of the content hash. A grid without one keeps the identity it had
  before the field existed and keeps using the account's leverage.
- **Order path:** the runtime sends the grid's leverage with every opening
  order. The order gate checks margin at that leverage, and the paper exchange
  stores it on the resting order (`PaperOrder.leverage`, persisted) and opens
  the position at it when the order fills.
- **Editor:** a leverage field, empty by default ("Account"), refused outside
  1–125 or when it is not a whole number.

## Acceptance criteria

- [x] The core refuses 0, negative, fractional and above-125 leverage, and a
      leverage moves the hash while its spelling does not (`grid.rs` tests)
- [x] A resting limit opens at the leverage it was placed with, also after a
      reload, and at the account's without one (`paperExchange.test.ts`)
- [x] A grid with a leverage rests its opening orders with it and opens its
      position at it, and a grid without one keeps the account's
      (`gridRuntime.test.ts`)
- [x] The editor writes the field, leaves it out when empty, and refuses bad
      values in both languages (`GridBotEditor.component.test.ts`)

## Out of scope

- The liquidation estimate of FEAT-0867 reads the account's leverage. Once
  both are merged it should read the grid's leverage when one is set.
- Live venues: the leverage is account state there, set by a separate call.
  Grids are paper-only (ADR-0027 point 6).
- A manual add to a grid's position keeps the position's leverage.

## Open questions

None for this scope.

## Links

- Related: FEAT-0867
