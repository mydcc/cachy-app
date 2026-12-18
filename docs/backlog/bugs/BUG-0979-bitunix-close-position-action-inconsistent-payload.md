---
id: BUG-0979
title: Bitunix close-position API action emits reduceOnly=true without tradeSide or positionId
type: bug
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: none
depends_on: []
assignee: antigravity
branch: fix/bug-0979-bitunix-close-position-dead-path
---

# BUG-0979 — Bitunix close-position API action emits reduceOnly=true without tradeSide or positionId

## Symptom

The `/api/orders` `close-position` action (`type: "close-position"`) constructs a
Bitunix `place_order` payload with `reduceOnly: true` and without `tradeSide`
or `positionId`. If any caller sends `type: "close-position"` on Bitunix with
the position-side convention (`BUY` for long, `SELL` for short), Bitunix
rejects it with error `30019 Reduce-Only order must be in the opposite
direction` (or with missing `tradeSide` / `positionId` in hedge mode).

Codebase audit confirmed zero production callers currently dispatch
`type: "close-position"` on Bitunix (all active close lanes use `place-order`,
`flash-close-position`, or `close-all-positions`; `"close-position"` in
`confirmationPolicy.ts` / `orderGate.ts` / locales is the UI confirmation
policy key, not the `/api/orders` wire action).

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
- Note: Client `orderGate.ts:1363-1370` (pinned by `orderGate.test.ts:2539`)
  already strictly refuses any non-`reduce` `place-order` intent carrying
  `tradeSide: "CLOSE"`.

## Cause

`buildBitunixClosePositionPayload` predates the `BUG-0062`/`BUG-0063` and
`BUG-0971` Bitunix `tradeSide: "CLOSE"` + `positionId` + `reduceOnly: false`
contract and was never retired when active close callers moved to `place-order`
and `flash-close-position`.

## Fix

**Chosen approach (money-first, fail-closed):** Remove the unused Bitunix
`close-position` wire path instead of maintaining a dead second close shape
that can drift again, while leaving Bitget UTA `close-position` untouched:

1. Remove `buildBitunixClosePositionPayload` from `src/utils/exchange/bitunixBodies.ts`,
   refuse `payload.type === "close-position"` for `venue === "bitunix"` in
   `src/utils/exchange/venueBodies.ts` (before any envelope can be signed) and
   in `src/utils/server/venues/bitunix.ts` (`executeOrder`) / Bitunix signing
   tables if listed there. Keep `ClosePositionSchema` and Bitget UTA
   `close-position` untouched.
2. Add server-side validation on `/api/orders` Bitunix `place-order`
   (`buildBitunixOrderPayload` / `buildBitunixPlaceOrderBody` and route
   validation) rejecting `tradeSide: "CLOSE"` when paired with
   `reduceOnly: true` or missing `positionId` (defense-in-depth mirroring the
   client `orderGate` guard from `BUG-0971`).
3. Update codec and route tests (`bitunixBodies.test.ts`, `venueBodies.test.ts`,
   `exchangeCodecs.prop.test.ts`, `orders_place_order_ordertype.test.ts`) to
   assert that Bitunix `close-position` is refused fail-closed and invalid
   Bitunix `place-order` `tradeSide: "CLOSE"` payloads are rejected before
   upstream dispatch.

## Acceptance criteria

- [x] `buildBitunixClosePositionPayload` is removed and `type: "close-position"`
      on `venue === "bitunix"` is refused fail-closed in `venueBodies.ts` and
      `venues/bitunix.ts` (Bitget UTA `close-position` and UI confirmation
      policy `"close-position"` remain untouched)
- [x] Both the shared Bitunix `place-order` codec (`bitunixBodies.ts` /
      `venueBodies.ts`) **and** the `/api/orders` server dispatch path
      (`venues/bitunix.ts`) reject `tradeSide: "CLOSE"` when paired with
      `reduceOnly: true` or missing `positionId` before upstream dispatch
- [x] Codec and route tests (`bitunixBodies.test.ts`, `venueBodies.test.ts`,
      `exchangeCodecs.prop.test.ts`, `orders_place_order_ordertype.test.ts`)
      pin: (a) fail-closed Bitunix `close-position` refusal, (b) positive
      Bitget UTA `close-position` body construction still succeeding, and (c)
      Bitunix `place-order` CLOSE guard rejecting `reduceOnly: true` or missing
      `positionId`

## Out of scope

- Active `closePosition`, `flashClosePosition`, and `gridOrder` close lanes
  (already fixed in `BUG-0971`).
- Client `orderGate.ts:1363-1370` (already enforces strict refusal for
  non-`reduce` `place-order` carrying `tradeSide: "CLOSE"`; must not be
  weakened).
- Bitget UTA `close-position` and UI `confirmationPolicy` `"close-position"`
  catalogue entry.

## Links

- `BUG-0971` — Close-position dialog order rejected on Bitunix with 30019
- `docs/bitunix-api/07_trade.md`
