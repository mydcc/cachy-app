---
id: BUG-0864
title: Paper resting limit fills pay the taker fee and fill at a better price than their limit
type: bug
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: alerts
data_class: none
adr: none
depends_on: []
assignee: opencode
branch: fix/paper-maker-fee-resting-fills
shipped: unreleased
---

# BUG-0864 — Paper resting limit fills pay the taker fee and fill at a better price than their limit

## Symptom

The paper account has a maker fee setting, but no fill ever pays it. Every
limit order that rested in the book is charged the taker fee. When the feed
jumps through a resting limit, the order fills at the new feed price instead
of its own limit. A buy resting at 45 000 fills at 44 000 if the next tick is
44 000. Grid bots work almost entirely with resting limits, so their
simulated fees are three times too high (6 vs 2 bps by default), and their
fill prices are better than any venue would give.

## Evidence

**Demonstrated.** A paper session on 2026-12-03 recorded 129 LIMIT fills, all
charged at 6.0 bps. `src/services/paperExchange.makerFee.test.ts` reproduces
both halves. Four cases fail without the fix: the maker fee on a resting buy,
sell and reduce-only close, and the maker flag surviving a reload. The two
taker cases pass without the fix and pin that behaviour.

## Cause

`paperExchange.ts` had a single `takerFee()` and read `makerFeeBps` nowhere.
`settleRestingOrders` filled a crossed buy limit at `min(limit, price)` and a
crossed sell limit at `max(limit, price)`, which treats a resting order as if
it had arrived at the moment of the cross.

## Fix

When a plain limit order is placed, the exchange records whether it rests on
the maker side of the price at that moment (`PaperOrder.liquidity`, which is
persisted). When it fills later, a maker order trades at its own limit and
pays `makerFeeBps`. A limit that was marketable at placement, a limit placed
without a known price, trigger and plan orders, and orders persisted before
the field existed all keep the taker fee and the existing price rule. The
maker fee setting now has its own hint explaining when it applies.

## Acceptance criteria

- [x] A test reproduces the defect and fails without the fix
- [x] The test passes with the fix
- [x] A resting buy, sell or reduce-only close pays the maker fee at its limit price
- [x] A marketable limit and a limit placed without a price keep the taker fee
- [x] The maker flag survives a reload of the paper book

## Out of scope

- The grid editor's and runtime's fee rate for budget, minimum spacing and
  worst-case loss stays the taker rate. It is the conservative estimate,
  because the stop-out closes at the market.
- Queue position and partial fills at the limit.

## Links

- Related: BUG-0875 (grid opening orders rest as makers)
