---
id: BUG-1065
title: "Cancelling one TP/SL level may cancel both levels of the row"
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

# BUG-1065 — Cancelling one TP/SL level may cancel both levels of the row

## Symptom

Not seen yet. A trader cancels the take-profit of a plan in the TP/SL tab, and the
stop of the same row may be gone as well. The window for the position names this
cancel as the way to remove a single level.

## Evidence

**Derived.** `cancelTpSlOrder` (`src/services/trade/tpSlService.ts`) sends `orderId`
and `planType`. `docs/bitunix-api/06_tp_sl.md` documents `orderId` only for the
cancel request, so the exchange may cancel the whole row. Paper trading cancels the
named level alone (`src/services/paperExchange.ts`).

## Cause

Unknown until seen on a live account.

## Fix

Check on a live account first. If the whole row is cancelled, the confirmation names
both levels, or the other level is kept, and paper trading does the same.

## Acceptance criteria

- [ ] What Bitunix does with `planType` on cancel is recorded here
- [ ] A trader who cancels one level of a two-level row does not lose the other one unnamed; the test fails without the fix
- [ ] Paper trading behaves as the exchange does

## Out of scope

Moving a level.

## Links

- [BUG-1040](BUG-1040-tpsl-set-on-bitunix-cannot-be-moved-in-cachy.md)
