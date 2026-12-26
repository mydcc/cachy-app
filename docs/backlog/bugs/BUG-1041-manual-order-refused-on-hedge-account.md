---
id: BUG-1041
title: "A manual Bitunix order is refused on a hedge-mode account (10002)"
type: bug
status: specced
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

Send `tradeSide: "OPEN"` on a Bitunix open when the account is in hedge mode,
and omit it in one-way mode. Refuse if the position mode is unknown. The limit entry uses the same lane (`placeEntryGroup`). Add-to-position builds
its own payload and always sends `tradeSide: "OPEN"`; check that this is
accepted in one-way mode.

## Money consequence

Fails closed: no order is placed. The trader cannot open a position from Cachy
in hedge mode and has to use the venue, without Cachy's size and risk checks.

## Acceptance criteria

- [ ] A test for a hedge-mode Bitunix open without `tradeSide` fails without the fix
- [ ] One-way payloads stay unchanged
- [ ] An unknown position mode refuses the order and says why
- [ ] Limit entry and add-to-position are covered in both modes
- [ ] Verified live: a manual market entry with stop on a hedge account

## Out of scope

Closing positions.
