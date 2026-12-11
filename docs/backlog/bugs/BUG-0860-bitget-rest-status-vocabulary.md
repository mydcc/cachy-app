---
id: BUG-0860
title: Bitget pending orders reach the open-orders book in the venue's lowercase status spelling
type: bug
status: done
shipped: unreleased
assignee: opencode
branch: fix/bug-0860-bitget-order-status
priority: P3
milestone: none
editions: [community, pro, private]
area: exchange
data_class: none
adr: none
depends_on: []
---

# BUG-0860 — Bitget REST hydration stores `live`/`partially_filled` in `openOrders`

## Symptom

One resting Bitget order shows two different status strings in the Orders tab,
depending on which path wrote it last: `NEW` after a WebSocket push, `LIVE`
after the tab's REST refetch. Nothing breaks; the row is just inconsistent
with the same row one refresh earlier.

## Evidence

**Read from the code and the API mirror.**

- `src/utils/server/venues/bitget.ts:261` maps `status: o.orderStatus` — a
  verbatim pass-through — for the `unfilled-orders` read. `:305` does the
  same for `orders-history`.
- `docs/bitget-api/04_trade.md:689` documents that field as
  `live` / `partially_filled`; `07_websocket_private.md:552-556` records the
  same four values for the WS surface.
- `src/stores/account.svelte.ts:643` (`hydrateOpenOrders`) stores `o.status`
  verbatim, so the venue spelling lands in `openOrders`.
- `src/services/bitgetWs.ts` now translates the WS side
  (`normalizeBitgetOrderStatus`, BUG-0858), so the two paths disagree.
- `PositionsSidebar.svelte:541` replaces the whole array on every Orders-tab
  activation, so the flip is easy to hit and easy to see:
  `OpenOrdersList.svelte:527` renders `{order.status}` raw.

## Why it is not the BUG-0858 defect

The book feeds the close set only from `updateOrderFromWs`, and the pending
read returns non-terminal orders by definition. So no order can get stuck
here, and the stated symptom of BUG-0858 ("a filled order stays in the book")
cannot recur through this path.

## Fix

Translate at the venue boundary, so `NormalizedOrder.status` carries the
store's vocabulary from every producer:

1. Move `normalizeBitgetOrderStatus` out of `src/services/bitgetWs.ts` into a
   dependency-free module both sides may import — the server venue mapper must
   not pull a WebSocket service into its bundle.
2. Call it in `fetchBitgetPendingOrders` and `fetchBitgetHistoryOrders`.
3. Update `src/utils/server/venues/bitgetUtaReads.test.ts`, which currently
   asserts `"live"` and `"filled"` verbatim (`:303`, `:319`).

## Acceptance criteria

- [x] A Bitget pending read maps `live` → `NEW` and `partially_filled` →
      `PART_FILLED`.
- [x] A Bitget history read maps `filled` → `FILLED` and `canceled` →
      `CANCELED`.
- [x] `omsService` classification is unchanged. `mappers.ts` uppercases
      before its own lookup and `PART_FILLED` already falls through to
      `pending` (its map spells `PARTIALLY_FILLED`), so both spellings land
      on the same OMS status.
- [x] The WS and REST paths produce the same string for the same order.

## Implementation notes

- `normalizeBitgetOrderStatus` lives in
  `src/utils/exchange/bitgetOrderStatus.ts`; the WS service and both REST
  reads call it.
- `liveBookOrderOf` benefits too: it read a REST `partially_filled` as `NEW`
  and now reads it as `PARTIALLY_FILLED`.
- Checked against the documented vocabulary and fixtures only, not against a
  live account.

## Links

- [`src/utils/server/venues/bitget.ts`](../../../src/utils/server/venues/bitget.ts)
- [`src/services/bitgetWs.ts`](../../../src/services/bitgetWs.ts)
- [BUG-0858](BUG-0858-bitget-terminal-status-case.md) — the WS half, fixed
  without this one
- [`docs/verification/invariants.md`](../../verification/invariants.md) — I6
