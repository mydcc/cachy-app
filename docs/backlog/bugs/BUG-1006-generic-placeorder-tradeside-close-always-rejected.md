---
id: BUG-1006
title: Generic placeOrder with tradeSide CLOSE is always rejected live on Bitunix
type: bug
status: done
assignee: opencode
branch: fix/bug1006-generic-close-refusal
priority: P2
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: none
depends_on: [BUG-1001]
---

# BUG-1006 — Generic placeOrder with tradeSide CLOSE is always rejected live on Bitunix

## Symptom

A Bitunix close sent through the generic `placeOrder` lane with
`tradeSide: "CLOSE"` is always refused: the lane builds a payload with
no `positionMode`, and the BUG-1001 gate check requires a mode whenever
a live Bitunix `place-order` carries `tradeSide: "CLOSE"`. No caller in
the codebase reaches this shape today, so the failure is latent rather
than a live loss path.

## Evidence

**Derived** — from the code at HEAD (PR #5080 review finding G):

- `src/services/trade/placeOrder.ts:138` copies `params.tradeSide`
  into the generic order payload and never sets `positionMode`;
  `PlaceOrderParams.tradeSide?: "OPEN" | "CLOSE"` is declared at
  `src/services/trade/tradeParams.ts:102`.
- `src/services/orderGate.ts` (`OrderGate.checkCloseAndIdentity`,
  BUG-1001 branch, around lines 1380–1417) refuses a live Bitunix
  `place-order` with `tradeSide: "CLOSE"` when `payload.positionMode`
  is neither `ONE_WAY` nor `HEDGE`; the generic lane can never supply
  it.
- `src/utils/exchange/bitunixBodies.ts`
  (`assertBitunixPlaceOrderCloseContract`) applies the same missing-mode
  refusal on the server payload scope.

The refusal is safe (nothing is sent) but only discovered at submit
time by a gate, not at the builder that produced the impossible shape.

## Cause

The generic open-order builder never learned the BUG-1001 mode-aware
close contract, so its CLOSE output cannot satisfy the gate.

## Fix

Pick one and make it explicit in code/tests:

- **Recommended:** refuse `tradeSide: "CLOSE"` at build time in the
  generic open lane (`createPlaceOrderService.placeOrder` in
  `src/services/trade/placeOrder.ts`) for live Bitunix with a translated
  `OrderRefusedError`, so the next caller fails loudly at the builder
  and is pointed at the close lanes (`buildCloseOrderFields`). Do not
  silently drop the field — that would turn it into an open order.
- If a future caller genuinely needs CLOSE through this lane, route it
  through `buildCloseOrderFields` with the resolved mode instead, and
  assert the gate approves the resulting payload.

Choose the recommended refusal unless a concrete caller requires the
second option.

## Acceptance criteria

- [x] Builder test: calling `placeOrder` with `tradeSide: "CLOSE"` on
      live Bitunix refuses before `gatedRequest`/transport is invoked
      (spy called 0 times) with a translated refusal; fails before the
      fix because the current builder emits the payload and reaches the
      gate
- [x] Test asserts the generic open lane still builds normal OPEN
      payloads unchanged (no `tradeSide` regression)
- [x] No generic-lane path emits a Bitunix `place-order` payload with
      `tradeSide: "CLOSE"` and no `positionMode`; if the routing option
      is chosen instead, a test shows resolved mode + matching
      `reduceOnly` and gate approval

## Resolution

`createPlaceOrderService.placeOrder` now throws
`OrderRefusedError(mismatch("tradeSide", "OPEN", "CLOSE"))` before
building the payload, so `gatedRequest` is never reached. Correction to
the Evidence above: the gate refused this shape earlier than the
BUG-1001 mode check — `checkCloseAndIdentity` already refuses every
non-`reduce` `place-order` intent carrying `tradeSide: "CLOSE"` (all
venues, paper included). The builder refusal therefore applies to all
venues too and uses the gate's own refusal shape; it only moves the
refusal earlier. `tradeSide: "OPEN"` still passes unchanged. Without the
guard, the new builder test fails with "promise resolved instead of
rejecting".

## Out of scope

- The dialog, flash-close and grid close lanes (BUG-1001).
- Non-Bitunix venues.

## Links

- BUG-1001 — mode-aware close contracts
- PR #5080 review finding G (derived from the code above; no GitHub
  review comment exists for that PR)
