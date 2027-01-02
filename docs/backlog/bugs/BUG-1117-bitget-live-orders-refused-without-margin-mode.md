---
id: BUG-1117
title: Live Bitget orders, closes included, are refused for a margin mode nothing reads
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

# BUG-1117 — Live Bitget orders, closes included, are refused for a margin mode nothing reads

## Symptom

On a live Bitget account, closing a position from Cachy fails with "Validation
Error" and no order leaves the device. Opening, adding and grid orders take the
same field and are refused the same way. Bitget has no TP/SL in Cachy either, so
the only exit is the venue's own app.

## Evidence

**Demonstrated** for close and flash close, at `72b559d63`: run the setup of
`src/services/tradeService_closeSingleBitget.test.ts` with the real signer
(`browserSigning` not mocked), a stubbed `fetch` and without setting
`tradeState.remoteMarginMode` by hand. `closePosition` rejects with
`bitunixErrors.VALIDATION_ERROR`, `flashClosePosition` returns
`success: false`, and only the positions read is sent. With the value set to
`CROSS` both send the order. The existing test sets it by hand (line 179) and
mocks the signer, so neither half is exercised.

**Derived** for open, add and grid orders: `buildVenueBody("bitget", …)` throws
on a `place-order` without `marginMode` (run directly), and `placeOrder.ts:185`,
`addToPosition.ts:177` and `gridOrder.ts:136,203` take the field only from
`bitgetUtaOpenFields` / `bitgetUtaCloseFields`.

## Cause

- `src/utils/exchange/bitgetBodies.ts:84-96` requires `marginMode` and never
  defaults it.
- `src/services/tradeService.ts:1143,1171` take it from
  `tradeState.remoteMarginMode`.
- The only writer is `applyRemoteLeverageMargin` (`tradeService.ts:300`), called
  from `fetchLeverageMarginMode`, which returns early for every venue but
  Bitunix (`src/services/trade/accountSettings.ts:322`).
- The value is not persisted and is cleared on a session change.

## Money consequence

A Bitget position cannot be reduced or closed from Cachy. It stays exposed until
the trader notices and closes it at the venue. Opening fails closed.

## Fix

Give the order a margin mode the venue reported. A close or add acts on a
position that carries one (`src/utils/server/venues/bitget.ts:698`). An open has
no position: it needs a verified venue read or an explicit choice by the trader.
Do not default it. Whether UTA accepts the close body as built is not observed.

Fixing this makes flash close reachable on Bitget: BUG-1118 must ship with it or
before it, and BUG-1119 covers the position mode the same bodies assume.

## Acceptance criteria

- [x] A test through the real signer reproduces the refusal and fails without
      the fix
- [x] Close and flash close send the margin mode of the position they close
- [x] An open without a known margin mode is refused with a reason the trader
      can act on, never defaulted
- [x] 👤 Human review before merge (two agent review rounds; merged on the maintainer's instruction)

## Out of scope

Showing or switching margin mode on Bitget (BUG-0668).

## Links

- FEAT-1112, BUG-0597, BUG-0668
