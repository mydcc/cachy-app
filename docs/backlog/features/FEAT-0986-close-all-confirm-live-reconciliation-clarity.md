---
id: FEAT-0986
title: Clarify live exchange reconciliation in account-wide Close All confirmation
type: feature
status: done
assignee: antigravity
branch: feature/feat-0986-close-all-confirm-clarity
priority: P2
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: none
depends_on: []
---

# FEAT-0986 — Clarify live exchange reconciliation in account-wide Close All confirmation

## Problem

When `confirmAndCloseAllPositions` runs an account-wide Close All while the
local cache has zero positions, it shows `trade.closeAllConfirmVerifyMessage`,
explicitly telling the trader that the exchange will still be checked live.
When the local cache has one or more positions (`inScope.length > 0`), however,
`trade.closeAllConfirmMessage` states only *"This closes {count} position(s)..."*
without noting that account-wide Close All also reconciles against the live
exchange book and closes any additional open positions (e.g. opened elsewhere or
delayed by WebSocket sync). That understates the blast radius of an account-wide
flatten when local cache is stale.

## Proposal

Add a dedicated account-wide confirmation message key
(`trade.closeAllConfirmAccountWideMessage`) in both `en.json` and `de.json`
(and regenerate `src/locales/schema.d.ts`) used whenever `!scopedSymbol && inScope.length > 0`.
It states the cached count and notional **and** explicitly notes that the
exchange will be checked live so any additional open positions on the account
are also closed at market. Keep `trade.closeAllConfirmMessage` for
symbol-scoped Close All (`scopedSymbol` set) and
`trade.closeAllConfirmVerifyMessage` for empty-cache account-wide Close All.

## Acceptance criteria

- [x] `src/locales/locales/en.json`, `src/locales/locales/de.json`, and
      `src/locales/schema.d.ts` define `trade.closeAllConfirmAccountWideMessage`
      with `{count}` and `{notional}` placeholders
- [x] `src/stores/closeAllFlow.ts` uses `trade.closeAllConfirmAccountWideMessage`
      when `!scopedSymbol && inScope.length > 0`, `trade.closeAllConfirmMessage`
      when `scopedSymbol` is provided, and `trade.closeAllConfirmVerifyMessage`
      when `!scopedSymbol && inScope.length === 0`
- [x] Unit tests in `src/stores/closeAllFlow.test.ts` assert the exact
      confirmation copy for all three branches

## Out of scope

- Fetching live positions before opening the confirmation modal (adds latency
  to the panic button).
- Changing `tradeService.closeAllPositions` execution or verification behavior.

## Open questions

None.

## Links

- `src/stores/closeAllFlow.ts`
- `src/stores/closeAllFlow.test.ts`
- `BUG-0970`
