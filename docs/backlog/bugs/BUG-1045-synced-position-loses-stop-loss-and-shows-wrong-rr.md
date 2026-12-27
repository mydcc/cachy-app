---
id: BUG-1045
title: "A synced position has no stop loss and a meaningless R/R"
type: bug
status: ready
priority: P1
milestone: none
editions: [community, pro, private]
area: journal
data_class: A
adr: none
depends_on: []
---

# BUG-1045 — A synced position has no stop loss and a meaningless R/R

## Symptom

The position had a stop (60.65, moved to 60.37) and a target (59.3) on the
venue. The journal shows SL 0, SL ATR "—", risk amount 0 and still "R/R 2.33R"
on a trade it books as lost. The CSV states R/R 0.00.

## Evidence

**Demonstrated** (2026-12-26): venue lifecycle, journal screenshot, CSV.

**Demonstrated in a test:** a TP/SL history row as documented
(`docs/bitunix-api/06_tp_sl.md`), linked to the position by `positionId`, leaves
the synced position without a stop.

**Demonstrated** (2026-12-27, live Bitunix account, 1.6.0-beta.748): after a sync
into an empty journal, no closed position had a stop, nor had an open one whose
stop rested on the exchange. Direction, prices and net result matched the exchange
wherever they were compared.

**Derived:** 2.33R comes from the ATR fallback in `calculateTradeRMultiple`
(`src/lib/calculators/stats.ts`). It divides the price move by 1.5 ATR when no
stop is known, and it is the only branch left when stop, risk and R/R are 0. The
drawer shows it like a real R.

## Cause

`syncService.ts` builds its stop list only from orders whose `type` is
`STOP_MARKET`, `TAKE_PROFIT_MARKET` or `STOP_LIMIT` and reads `stopPrice` or
`triggerPrice`. The venue's TP/SL rows have none of these; they carry `slPrice`
and `positionId`.

A second cause hides behind it. The sync reads three order lists.
The one for trigger orders (`plan`,
`/api/v1/futures/plan/get_history_plan_orders`) is not in the vendor's
documentation and answered "Not Found" (**demonstrated**, 2026-12-27). A list that fails before its first page
sets `completeFrom` to infinity (`src/services/syncOrderHistory.ts`), and
`syncService.ts` then drops every stop of every list. So matching the rows
correctly would still leave all stops empty.

One more defect in the same place, **derived**: a take-profit counts as a stop,
and the latest order of the same *symbol* up to 60 days before the opening is
taken. An older trade's price can become this trade's stop.

## Fix

The real fields of an ended TP/SL row are recorded in
[BUG-1017](BUG-1017-tpsl-history-tab-empty.md).

- An incomplete list only affects the stops that list could have carried. The
  TP/SL list decides about stops matched by `positionId`; a failed `plan` list does
  not empty them.
- Check whether the `plan` list exists at the vendor at all. If not, stop asking
  for it instead of reporting an incomplete sync every time.
- An open position takes its stop from the resting TP/SL.
- Match TP/SL rows by `positionId` and read `slPrice`. Drop the match by symbol
  and time; a take-profit is never a stop.
- R uses the stop that was in force at the opening. The documented row has a
  creation and a trigger time but no earlier price, so the first stop may not be
  readable after a move. Then R is shown as unknown, never calculated from the
  moved stop as if it were the first.
- A synced entry without a stop has no R. The ATR figure may stay only if it is
  labelled as an estimate, and it does not enter averages.
- Manual entries planned with an ATR stop keep their R.
- A synced entry whose stop is empty because an order list was incomplete at its
  import gets it at the next complete read, matched by position id
  ([BUG-1049](BUG-1049-order-sync-skips-orders-and-hides-a-failed-list.md)). The
  text `apiErrors.syncOrdersIncomplete` says it does not, and changes with this.
- Read an order's time from `ctime` too, as the documented rows name it.

## Money consequence

Risk and R statistics of the journal are wrong, and a foreign stop looks as
trustworthy as the real one.

## Acceptance criteria

- [ ] A synced position with a TP/SL plan carries its own stop; the test fails without the fix
- [ ] A failed `plan` list does not remove the stops the TP/SL list carries
- [ ] An open position with a resting stop is imported with that stop
- [ ] A take-profit, or a stop of another position, is never used as the stop
- [ ] After a stop was moved, R uses the first stop or is shown as unknown
- [ ] Without a stop, no R value is shown as real, the CSV leaves it blank, and averages leave it out
- [ ] A blank R survives CSV export and import as unknown, not as 0
- [ ] The R of manual, paper and bot entries is unchanged
- [ ] An entry imported while an order list was incomplete gets its stop at the next complete read
- [ ] New texts exist in German and English

## Out of scope

Net PnL ([BUG-1014](BUG-1014-synced-bitunix-trades-subtract-fees-twice.md)); reading
the order lists completely
([BUG-1049](BUG-1049-order-sync-skips-orders-and-hides-a-failed-list.md)); entries already
synced with a wrong stop
([FEAT-1051](../features/FEAT-1051-correct-already-synced-bitunix-entries.md)).
