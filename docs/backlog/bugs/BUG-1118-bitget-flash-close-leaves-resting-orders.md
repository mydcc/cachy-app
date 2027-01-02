---
id: BUG-1118
title: Flash close on Bitget leaves resting orders because cancel-all cannot be built
type: bug
status: done
priority: P0
milestone: none
editions: [community, pro, private]
area: exchange
data_class: none
adr: none
depends_on: []
assignee: claude
branch: fix/bug-1117-1118-bitget-margin-and-cancel-all
shipped: unreleased
---

# BUG-1118 — Flash close on Bitget leaves resting orders because cancel-all cannot be built

## Symptom

After a flash close, Cachy cancels the symbol's resting orders. On Bitget that
cancel cannot be built. The flash close still reports success and the trader is
not told that the orders are still resting.

## Evidence

**Demonstrated:** `buildVenueBody("bitget", { type: "cancel-all", … })` throws
`bitunixErrors.VALIDATION_ERROR` (`src/utils/exchange/venueBodies.ts:164`).

**Demonstrated** through the real signer with the margin mode set by hand: a
Bitget flash close resolves and sends the close only, no cancel request.

`src/services/trade/flashClose.ts:317` calls
`ports.cancelAllOrders` without a venue check; its `catch` only logs. The Bitget
adapter exposes `cancelAllOrders` (`bitgetAdapter.ts:235`) and no declaration
says it is missing.

Not reachable in the app today, because BUG-1117 refuses the flash close before the cancel.

## Cause

Only Bitunix has a cancel-all body and `BITGET_ORDER_PATHS`
(`src/utils/exchange/restSigningPlan.ts:311`) has no entry for it.

## Money consequence

A resting order can fill after an emergency close and open a position the trader
believes is gone, without a stop.

## Fix

Either build `POST /api/v3/trade/cancel-symbol-order` — documented, unverified
(`docs/bitget-api/15_uta_writes.md`) — or declare the verb unsupported and tell
the trader the orders are still resting. A request without `symbol` acts on the
whole category, so the symbol must be required.

## Acceptance criteria

- [x] A test reproduces the uncancelled orders and fails without the fix
- [x] A Bitget flash close cancels the symbol's resting orders, or says that it
      did not
- [x] A failed cancel is visible to the trader, not only logged
- [x] A cancel-all without a symbol cannot be built for Bitget from a flash close
- [x] 👤 Human review before merge (two agent review rounds; merged on the maintainer's instruction)

## Out of scope

Cancel-all as its own button.

## Links

- FEAT-1112, BUG-1117, BUG-0597
- `docs/adr/0008-refuse-unsupported-verbs-before-they-travel.md`
