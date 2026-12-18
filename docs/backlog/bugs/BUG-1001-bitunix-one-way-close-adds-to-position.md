---
id: BUG-1001
title: Bitunix close-position dialog adds to a one-way position instead of closing it
type: bug
status: done
assignee: opencode
branch: fix/bitunix-one-way-close-adds
priority: P0
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: none
depends_on: [BUG-0971]
---

# BUG-1001 — Bitunix close-position dialog adds to a one-way position instead of closing it

## Symptom

2026-12-18 on `dev.cachy.app` (Bitunix live, account in Isolated •
One-way, 2x, SOLUSDT) during the FEAT-0984 live verification: a 3 SOL
long was open, and a 50 % close through the close-position dialog
**bought 1.5 SOL more** instead of selling 1.5 SOL. A second attempt
was rejected with `Bitunix Error: 20003 Insufficient balance` after
another small buy. Bitunix order history:

| Time  | Order                         | Reduce-only |
|-------|-------------------------------|-------------|
| 17:12 | MARKET BUY 3 (the open)       | no          |
| 17:15 | MARKET BUY 1.5 (dialog close) | no          |
| 17:16 | MARKET BUY 0.22 (2nd attempt) | no          |
| 17:17 | MARKET SELL 4.72 (Flash Close)| yes         |

Flash Close (native `flash-close-position` endpoint) closed everything.
Production (`main`) was not affected: the BUG-0971 change is not on it.

## Evidence

**Demonstrated** — live incident with the venue's own order history.
Mechanism from the code on `develop`:

- `buildCloseOrderFields` (`src/services/trade/flashClose.ts`) returned
  the position's own side (long → `BUY`) with `tradeSide: "CLOSE"` and
  `positionId`, and BUG-0971 (#5010) set `reduceOnly: false` in
  `closePosition`, the flash-close `place-order` fallback and the grid
  close leg.
- On a one-way account Bitunix ignores `tradeSide`; `BUY` without
  `reduceOnly` is an ordinary buy, so the "close" increased the long.
- The gate classified the intent as `reduce` and compared `side` with
  `displayed.side` for parity, so nothing refused it.
- Live matrix on one-way: same side + `CLOSE` + `reduceOnly: true` →
  30019 (BUG-0971); same side + `CLOSE` + `reduceOnly: false` → adds
  (this bug); inverted side without `tradeSide`/`positionId` → 500
  "must not be null" (BUG-0063). Bitunix's own UI closes a one-way
  position with the opposite side and reduce-only.

## Cause

The close shape did not depend on the position mode. The documented
same-side `tradeSide: "CLOSE"` shape is only a close in hedge mode.

## Fix

- `src/services/trade/closeOrderFields.ts`: `resolveClosePositionMode`
  takes the position's mode, falls back to the account's, refuses when
  both are unknown or disagree (`tradeErrors.positionModeUnknown`).
  `buildCloseOrderFields` builds one-way as opposite side +
  `reduceOnly: true` (+ `tradeSide: "CLOSE"`, `positionId`), hedge as the
  documented same side + `reduceOnly: false`. The payload names the
  mode (`positionMode`, Cachy-only; the venue body never carries it).
- Used by the close-position dialog, the flash-close `place-order`
  fallback and the grid close leg. Bitget UTA fields unchanged.
- Gate: a Bitunix one-way close must invert the displayed side; a live
  Bitunix `tradeSide: "CLOSE"` without a mode is refused, and
  `reduceOnly` must match the mode.
- Server guard `assertBitunixPlaceOrderCloseContract`: the Cachy
  payload must name the mode with a matching `reduceOnly`; the wire
  body must not carry `positionMode`.
- The refusal is an `OrderRefusedError`, so the dialog and the toast show the
  translated sentence and the grid wrappers treat it as "not sent". Before
  refusing, the lanes re-read the account's position mode once and
  re-resolve; the grid close leg prefers the mode the venue stamped on the
  position (OMS lookup by `positionId`) over the account snapshot. The OMS
  mapper keeps an undocumented mode spelling unknown instead of guessing
  `one_way`.
- Paper: the simulator's positions are hedge-shaped
  (`positionMode: "hedge"`), and its close resolution inverts the side
  for a one-way payload.

## Acceptance criteria

- [x] A test reproduces the same-side one-way close and fails without
      the fix (`closePosition.test.ts`, BUG-1001 describe: 6 RED on the
      old code)
- [x] One-way closes send the opposite side with `reduceOnly: true`;
      hedge closes keep the documented shape (dialog, flash-close
      fallback, grid close leg)
- [x] Unknown or contradictory position mode refuses before any side
      effect
- [x] Gate and server guard refuse a mode-less or mode-contradicting
      Bitunix close
- [x] Live check by the account holder: partial and full close through
      the dialog on one-way (FEAT-0984 Step 3)

## Out of scope

- TP/SL modal prefill and chart drag 30006 from the same session
  (separate items: BUG-1002, BUG-1003).
- Changing Bitunix's native flash-close path.

## Live verification

2026-12-18 on `dev.cachy.app` (beta 723, build `1797619424022`), account
holder at the controls, Bitunix one-way account, SOLUSDT short at 2x:
a partial close and then a 100 % close through the close-position dialog
both sent the opposite side with `reduceOnly: true`,
`tradeSide: "CLOSE"`, `positionId` and `positionMode: "ONE_WAY"` in the
Cachy payload, and Bitunix accepted both. Bitunix's own Trade History
shows the matching Sell fill followed by two Buy fills closing it, and
the account ended flat (0 positions, 0 open orders, 0 used margin).
The Order History tab itself showed "No Data" for the filled orders.
Merged as PR #5080 (`7f2478db8`); shipped on `develop` in
`1.6.0-beta.723` (`ac241a7f0`).

## Links

- BUG-0062, BUG-0063, BUG-0971 — earlier close-shape contracts
- BUG-1002, BUG-1003, BUG-1004 — same-session follow-ups; BUG-1005,
  BUG-1006, BUG-1007, BUG-1008 — PR #5080 review findings F–I
- FEAT-0984 — Bitunix live verification
- `docs/bitunix-api/07_trade.md`, `docs/bitunix-api/09_error_codes.md`
