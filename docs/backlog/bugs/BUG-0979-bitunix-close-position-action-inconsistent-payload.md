---
id: BUG-0979
title: Bitunix close-position API action emits reduceOnly=true without tradeSide or positionId
type: bug
status: ready
priority: P2
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: none
depends_on: []
---

# BUG-0979 — Bitunix close-position API action emits reduceOnly=true without tradeSide or positionId

## Symptom

The `/api/orders` `close-position` action (`type: "close-position"`) constructs a
Bitunix `place_order` payload with `reduceOnly: true` and without `tradeSide`
or `positionId`. If any caller sends `type: "close-position"` on Bitunix with
the position-side convention (`BUY` for long, `SELL` for short), Bitunix
rejects it with error `30019 Reduce-Only order must be in the opposite
direction` (or with missing `tradeSide` / `positionId` in hedge mode).

No production caller currently dispatches `type: "close-position"` (all active
close lanes use `place-order`, `flash-close-position`, or
`close-all-positions`), so this is latent dead code today.

## Evidence

**Derived** from reading the code and API reference:

- `src/utils/exchange/bitunixBodies.ts:110-122`
  (`buildBitunixClosePositionPayload`) returns
  `{ symbol, side, orderType: "MARKET", qty, reduceOnly: true }` with no
  `tradeSide` or `positionId`.
- `src/utils/exchange/venueBodies.ts:93-103` dispatches `payload.type ===
  "close-position"` for `venue === "bitunix"` to
  `buildBitunixPlaceOrderBody(buildBitunixClosePositionPayload(...))`.
- `src/types/orderSchemas.ts:131-139` (`ClosePositionSchema`) does not accept
  or require `tradeSide` / `positionId`.
- `docs/bitunix-api/07_trade.md:585-609` specifies `tradeSide` (`CLOSE`),
  `positionId` (required when `tradeSide = CLOSE`), and `reduceOnly: false`
  for same-side `place_order` closes.
- `src/utils/server/venues/bitunix.ts:913` dispatches the `close-position`
  action on the server.
- `src/routes/api/orders/orders_place_order_ordertype.test.ts:104-119` pins
  `reduceOnly: true` for `close-position`.

## Cause

`buildBitunixClosePositionPayload` predates the `BUG-0062`/`BUG-0063` and
`BUG-0971` Bitunix `tradeSide: "CLOSE"` + `positionId` + `reduceOnly: false`
contract and was never retired or updated when active close callers moved to
`place-order` and `flash-close-position`.

## Fix

Either:

1. Remove the unused Bitunix `close-position` action from `venueBodies.ts`,
   `bitunixBodies.ts`, `ClosePositionSchema`, and `executeOrder` (keeping Bitget
   UTA `close-position` if still used, or verifying its callers too); **or**
2. Align `ClosePositionSchema` and `buildBitunixClosePositionPayload` with the
   `tradeSide: "CLOSE"` + required `positionId` + `reduceOnly: false` contract.
   Never flip `reduceOnly` to `false` without requiring `tradeSide: "CLOSE"`
   and `positionId`.
3. Add server-side schema/codec validation on `/api/orders` `place-order`
   (`PlaceOrderSchema` / Bitunix codec) rejecting `tradeSide: "CLOSE"` when
   paired with `reduceOnly: true` or missing `positionId` (defense-in-depth
   mirroring the client `orderGate` guard from BUG-0971).
4. Tighten client `orderGate` so live Bitunix `place-order` intents carrying
   `tradeSide: "CLOSE"` are validated regardless of whether they arrive via
   `kind: "reduce"` or the open lane (`placeOrder`), preventing future callers
   from smuggling a CLOSE payload past the `positionId`/`positionAmount` and
   `reduceOnly: false` guard.

## Acceptance criteria

- [ ] Either no unused Bitunix `close-position` path remains, or a Bitunix
      `close-position` payload requires `tradeSide: "CLOSE"` + `positionId`
      and emits `reduceOnly: false`
- [ ] Server-side Bitunix `place-order` validation rejects `tradeSide: "CLOSE"`
      with `reduceOnly: true` or missing `positionId`
- [ ] Client `orderGate` enforces the live Bitunix CLOSE guard even if
      `tradeSide: "CLOSE"` arrives on a non-`reduce` `place-order` intent
- [ ] Codec and route tests (`bitunixBodies.test.ts`, `venueBodies.test.ts`,
      `exchangeCodecs.prop.test.ts`) verify the chosen contract

## Out of scope

- Active `closePosition`, `flashClosePosition`, and `gridOrder` close lanes
  (already fixed in BUG-0971).

## Links

- `BUG-0971` — Close-position dialog order rejected on Bitunix with 30019
- `docs/bitunix-api/07_trade.md`
