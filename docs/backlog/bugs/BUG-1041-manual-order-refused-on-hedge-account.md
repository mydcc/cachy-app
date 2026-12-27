---
id: BUG-1041
title: "A manual Bitunix order is refused on a hedge-mode account (10002)"
type: bug
status: done
assignee: claude
priority: P1
milestone: none
editions: [community, pro, private]
area: exchange
data_class: none
adr: none
depends_on: []
---

# BUG-1041 — A manual Bitunix order is refused on a hedge-mode account

## Symptom

"Place order" for a SOLUSDT market short with stop and target (size 0.73, stop
60.67, target 59.3, isolated 2x, hedge mode) was refused: "Bitunix Error: 10002
Parameter error", HTTP 502 from `/api/orders?action=place-order` (trader
screenshot and console, 2026-12-26).

## Evidence

**Demonstrated:** the refusal. **Demonstrated in code:** `placeEntryGroup` passes
no `tradeSide`, and `placeOrder` (`services/trade/placeOrder.ts`) only forwards
what it gets, so a manual open carries none. The live grid does set
`tradeSide: "OPEN"` (`liveGridEnvironment.ts`) and placed orders on this account.
`docs/bitunix-api/07_trade.md` requires `tradeSide` in hedge mode.
**Demonstrated live** (same day): after the trader switched the account to
one-way mode, a market short of the same size with stop and target was placed
(screenshots: confirm dialog, then the open position). **Inferred:** the missing
`tradeSide` is what the venue rejected in hedge mode; price and stop differed
slightly between the two attempts.

## Fix

Send `tradeSide: "OPEN"` on a Bitunix open when the account is in hedge mode, and
omit it in one-way mode, where an order without it was accepted (see above; the
vendor's table contradicts itself: "required", but "only in hedge mode").

- The mode is `accountState.positionMode` with its time stamp, read for the
  executing account. The stamp is also set when the mode came back empty, so check
  the value too. It must be as recent as leverage and margin mode have to be
  (ADR-0037, 60 s). If it is unknown or older, read it again; if that fails,
  refuse. An account without a position has a mode too.
- The limit entry uses the same lane (`placeEntryGroup`).
- Add-to-position builds its own payload and always sends `tradeSide: "OPEN"`;
  check that this is accepted in one-way mode.
- Paper orders and Bitget orders do not change.

## Money consequence

Fails closed: no order is placed. The trader cannot open a position from Cachy
in hedge mode and has to use the venue, without Cachy's size and risk checks.

## Built

- `resolveOpenTradeSide` (`services/trade/openTradeSide.ts`) decides in the open
  lane, so market and limit entries share it. An `OPEN` the caller already set
  is sent as before.
- A mode counts only for the account session it was read in: after an edited API
  key it is read again. The second read has a 5 s deadline. A switch of account,
  venue or paper mode during that read is refused.
- Bot orders skip the check. They are paper-only, and the gate refuses a live one
  with that reason.
- Add-to-position is unchanged: it always names `tradeSide: "OPEN"`. That a
  one-way account accepts this is inferred from BUG-1001, where it ignored
  `tradeSide: "CLOSE"`; an add itself was not checked live.

## Acceptance criteria

- [x] A test for a hedge-mode Bitunix open without `tradeSide` fails without the fix
- [x] One-way payloads stay unchanged
- [x] An unknown or outdated position mode is read again; if that fails, the order is refused with the reason
- [x] It works on an account without open positions
- [x] Paper and Bitget payloads stay unchanged
- [x] Limit entry and add-to-position are covered in both modes
- [ ] Verified live: a manual market entry with stop on a hedge account and on a one-way account
- [x] New texts exist in German and English

## Out of scope

Closing positions.
