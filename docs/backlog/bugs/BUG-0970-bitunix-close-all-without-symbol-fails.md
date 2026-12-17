---
id: BUG-0970
title: Account-wide Bitunix close-all without symbol fails with a generic toast and closes nothing
type: bug
status: done
assignee: antigravity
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

Verified against the signing, route, and order-gate layers:

- Client signing (`signCachyRequest`), server body rebuild (`buildBitunixCloseAllPositionsBody` → `"{}"`), presigned verification, and `orderGate` (`kind: "bulk"`, no symbol) all agree byte-for-byte — no signing or gate defect.
- Despite `docs/bitunix-api/07_trade.md:193` marking `symbol` as optional, Bitunix live rejects empty `{}` on `POST /api/v1/futures/trade/close_all_position` with `10002` (Parameter Error), and rate-limits the endpoint to 1 req/sec/uid (`docs/bitunix-api/07_trade.md:182`).
- `tradeService.reportCloseAllFailure` and `reportFlattenShortfall` discarded `cause` (`BitunixApiError.rawMessage` / `OrderRefusedError`) from the error toast, showing only `"Close-All fehlgeschlagen für: all"`.

## Fix

- Branch `fix/bug-0970-bitunix-close-all-no-symbol`:
  - Added symbol-less `{}` signing/forwarding and `10002` error-propagation tests in `src/routes/api/orders/orders_native_bulk.test.ts`, and mapped `exchangeError.venueCode` onto the `/api/orders` JSON error `code` field.
  - Updated account-wide Bitunix close-all in `src/services/trade/closeAllPositions.ts` to capture pre-read cached/UI positions, union with `readFreshPositions("bitunix")` (closing cached symbols and staying fail-closed `unverified` on empty-vs-cached contradiction or transient read failure), pin account/epoch/paper-mode identity across awaits, honour `AbortSignal` + progress callbacks (still running `verifyFlat` on abort), reject whitespace-only symbols without widening scope, and serialize all live Bitunix `close-all-positions` dispatches per account via a shared 1050 ms dispatch-spacing limiter (`1 req/sec/uid`, 0 ms in paper mode).
  - Surfaced sanitized venue/gate reasons (`getDisplayMessage` with guarded formatter, `SIGNING_*` masking, dotted i18n key translation including `orderEntry.errors.statusUnknown`, and suppression of uninterpolated `{placeholder}` templates) in `reportCloseAllFailure` and `reportFlattenShortfall` via `trade.closeAllFailedWithReason` and `trade.closeAllProgress` (`en.json`, `de.json`, `schema.d.ts`), plus consistent non-secret error logging and a `beforeunload` guard in `src/stores/closeAllFlow.ts`.

## Acceptance criteria

- [x] A test reproduces the symbol-less close-all failure (route/signing
      level + lane/toast level) and fails without the fix
- [x] Account-wide close-all flattens per fresh symbol and verifies flat, and
      the toast/log shows the real venue or gate reason on failure
- [x] No success is reported while a position remains open (existing
      `verifyFlat` guarantee intact)
- [ ] Live verification by the account holder only — tracked in
      `docs/TODO.md` (#39); no position is opened or closed by the agent

## Out of scope

- Bitget close-all (BUG-0514 owns the fallback path there).
- Changing the confirm dialog or the symbol-scoped close-all.

## Links

- BUG-0513, BUG-0514 — close-all reachability and Bitget fallback
- FEAT-0071 — native Bitunix bulk endpoints
- FEAT-0405 — client-side signing cutover (body rebuild on the route)
