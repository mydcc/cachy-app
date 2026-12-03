---
id: BUG-0875
title: Starting a grid fills every opening level on the wrong side of the market at once
type: bug
status: done
priority: P1
milestone: none
editions: [community, pro, private]
area: alerts
data_class: none
adr: ADR-0027
depends_on: []
assignee: opencode
branch: fix/grid-maker-side-placement
shipped: unreleased
---

# BUG-0875 — Starting a grid fills every opening level on the wrong side of the market at once

## Symptom

A long grid on a 60–70 range started at 61 opens a position on every level
above 61 within seconds of the start. The trader holds most of the ladder's
budget at once, bought above the market, and the grid is in loss before the
price has moved. A short grid does the mirror below the start price.

## Evidence

**Demonstrated.** A paper session on 2026-12-03 with long grids on BTCUSDT and
SOLUSDT recorded 38 opening fills within three seconds of the starts, all of
them buy limits priced above the market, filled at the market price and charged
the taker fee. Four tests in `src/services/alertEngine/gridRuntime.test.ts`
(`BUG-0875 — a grid start never buys or sells through the market`) reproduce
it: every one fails without the fix and passes with it.

## Cause

`GridRuntime.placeMissingOrders` placed the opening order of every free slot.
It never compared the order's price with the market. A buy limit above the
market (or a sell limit below it) is marketable, so the paper exchange filled
it on the next tick.

## Fix

An opening order is placed only when it rests on the maker side of the paper
exchange's live price: a long grid's buy below it, a short grid's sell above
it (ADR-0027 point 13). A level on the wrong side is held back; when the price
passes it, the runtime reconciles and the level is placed as a resting order.
A start without a live price for the symbol is refused (`price-unavailable`)
instead of guessing. Closing orders are unchanged.

## Acceptance criteria

- [x] A test reproduces the defect and fails without the fix
- [x] The test passes with the fix
- [x] A long grid started inside its range places opening orders only below
      the start price, a short grid only above it, and neither fills at start
- [x] A held-back level is placed once the price has passed it, and it rests
      rather than fills
- [x] A start without a live price is refused with a reason the editor shows
      in both languages

## Out of scope

- An "open position on creation" option that buys the levels above the start
  at once on purpose — a feature, not this fix.
- Charging the maker fee on resting limit fills; the paper exchange still
  charges the taker fee on every fill. Separate item.
- The Quint ownership model (`grid_ownership.qnt`), which does not model the
  price yet.

## Links

- ADR: [`0027`](../../adr/0027-a-grid-bot-owns-an-order-set-and-its-position.md), point 13
