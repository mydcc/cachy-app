---
id: BUG-0970
title: Account-wide Bitunix close-all without symbol fails with a generic toast and closes nothing
type: bug
status: specced
priority: P1
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: none
depends_on: []
---

# BUG-0970 — Account-wide Bitunix close-all without symbol fails with a generic toast and closes nothing

## Symptom

2026-12-15 on `dev.cachy.app` (Bitunix live, one open position):
confirming Close All account-wide failed with the toast
"Close-All fehlgeschlagen für: all" and nothing was closed. The trader
then closed the position manually a few minutes later (with profit), so
there was no loss, but the emergency flatten did nothing at all.

## Evidence

**Demonstrated** — live incident above. The failing branch is derived
from the code:

- Entry: `confirmAndCloseAllPositions(symbol?)`
  (`src/stores/closeAllFlow.ts:71`) with `symbol === undefined` for
  account-wide, after the confirm dialog.
- Bitunix path: one gated request, `kind: "bulk"`,
  `POST /api/orders` with `{ type: "close-all-positions", symbol: undefined }`
  (`src/services/trade/closeAllPositions.ts:73-82`). The venue body is
  `{}` when no symbol is given
  (`src/utils/exchange/bitunixBodies.ts:268-272`); the local API
  reference lists `symbol` as optional
  (`docs/bitunix-api/07_trade.md:193`).
- The exact toast text comes from `reportCloseAllFailure`
  (`src/services/tradeService.ts:1100-1104`, `symbol || "all"`), which is
  reached from the service catch when the error is not already
  `CLOSE_ALL_FAILED` — i.e. the gated request (or another step before
  verification) threw.
- It was not the post-flatten shortfall path: `verifyFlat` never throws
  (a failed read returns unverified,
  `src/services/trade/positionLifecycle.ts:373`), and the shortfall
  toast either says unverified or names the leftover symbols
  (`reportFlattenShortfall`, `src/services/tradeService.ts:1200-1218`).
  Neither matches "für: all".
- Coverage gap: the native bulk route test exercises close-all only
  symbol-scoped (`orders_native_bulk.test.ts`, `symbol: "ETHUSDT"`). The
  symbol-less account-wide body `{}` has no end-to-end test through
  signing and routing.

## Cause

Unknown. The failure happened inside the native bulk request before
verification; the generic toast discards the venue/gate reason (the
service logs the cause, the toast does not show it). Ranked candidates:

1. The venue rejects the empty body `{}` for account-wide close despite
   the reference listing `symbol` as optional.
2. Client-side signing/rebuild mismatch for the empty body on the
   `/api/orders` route (FEAT-0405 cutover), so the venue answers with a
   signature/auth error.
3. The order gate refuses the bulk intent without a symbol/displayed
   symbol.
4. The venue rate limit for this endpoint is 1 request/second/uid
   (`docs/bitunix-api/07_trade.md:182`); a retry within a second of a
   prior write would be rejected. (The incident followed a failed TP/SL
   modify shortly before, so timing cannot be excluded.)

## Fix

- Add the missing symbol-less case to the native bulk route test
  (forwarded body and signature for `{}`), reproducing the defect before
  changing behaviour.
- Surface the real cause in the generic close-all toast/log (raw venue
  message where available), so a failed flatten names its reason instead
  of only the scope.
- If the venue requires a symbol in practice, close per symbol over a
  fresh position list through the same native endpoint, keeping the
  existing `verifyFlat` guarantee: never report success while anything
  remains open. Do not guess wire formats beyond the documented body.
- Leave the symbol-scoped path unchanged.

## Acceptance criteria

- [ ] A test reproduces the symbol-less close-all failure (route/signing
      level) and fails without the fix
- [ ] Account-wide close-all either flattens and verifies flat, or the
      toast/log shows the real venue or gate reason
- [ ] No success is reported while a position remains open (existing
      `verifyFlat` guarantee intact)
- [ ] Live verification by the account holder only — no position is
      opened or closed by the agent for this item

## Out of scope

- Bitget close-all (BUG-0514 owns the fallback path there).
- Changing the confirm dialog or the symbol-scoped close-all.

## Links

- BUG-0513, BUG-0514 — close-all reachability and Bitget fallback
- FEAT-0071 — native Bitunix bulk endpoints
- FEAT-0405 — client-side signing cutover (body rebuild on the route)
