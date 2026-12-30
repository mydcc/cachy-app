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
depends_on: [BUG-1040]
---

# BUG-1045 — A synced position has no stop loss and a meaningless R/R

> **State note.** Split into two stages.
> Stage 1 (branch `fix/synced-position-stop`): the stop for R comes from the entry
> order only, nothing is guessed, and an unknown R is blank everywhere. A different
> stop the open entry held is kept as a note line and does not count for R.
> Stage 2a (#5266, merged): the `plan` list is no longer requested.
> Stage 2, open: current stop from the TP/SL lists by position id, open positions,
> backfill of entries imported while a list was incomplete, and the text of
> `apiErrors.syncOrdersIncomplete`. Waits on a human decision: whether a stop of 0
> keeps meaning unknown, or the field becomes optional as described under Fix.
> Not yet observed live: which field links an entry order to its position. Cachy reads
> `positionId` where the row names one and otherwise takes only a single order that
> matches side, fill time and entry price.

## Symptom

The position had a stop (60.65, moved to 60.37) and a target (59.3) on the
venue. The journal shows SL 0, SL ATR "—", risk amount 0 and still "R/R 2.33R"
on a losing trade. The CSV states R/R 0.00.

## Evidence

**Demonstrated** (2026-12-26): venue lifecycle, journal screenshot, CSV.

**Derived** from the code path under Cause: a TP/SL history row as documented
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

A second cause hides behind it. The sync reads three order lists and merges them into
one with a single "complete from" time (`src/services/syncOrderHistory.ts`). The list
for trigger orders (`plan`, `/api/v1/futures/plan/get_history_plan_orders`) is not in
the vendor's documentation and answered "Not Found" (**demonstrated**, 2026-12-27). A
list that fails before its first page sets that time to infinity, and `syncService.ts`
then drops every stop of every list. So matching the rows correctly would still leave
all stops empty.

One more defect in the same place, **derived**: a take-profit counts as a stop,
and the latest order of the same *symbol* up to 60 days before the opening is
taken. An older trade's price can become this trade's stop.

Open positions: the resting stop is in none of the three lists. `pendingEntry` writes
0, a later sync never updates it, and closing writes over it.

## Fix

The real fields of an ended TP/SL row are recorded in
[BUG-1017](BUG-1017-tpsl-history-tab-empty.md).

**Which stop counts for R.** Only the stop the entry order itself carried (`slPrice` of
the order). A stop read later cannot count: a plan can be moved in place, which leaves
no earlier row and keeps its creation time, so no later read proves what rested at the
opening.

An order row names no `positionId` (`docs/bitunix-api/07_trade.md`). Record first which
live field links an entry order to its position. Without one, the order counts only if
it is the single order that matches symbol, side, opening time and entry price; several
candidates mean unknown. No search over a window of days. With several entry or add
orders only the first fill's stop counts.

**Two stops are stored.** The journal entry keeps the stop used for R apart from the
current or last stop. The first is written once, from the entry order, and never by a
later sync. The second follows the exchange. Closing calculates R from the first only;
without it R is unknown. Both are absent when unknown, so `stopLossPrice` in
`src/stores/types.ts` can no longer be required, and every place that reads it changes
with this item.

**Current or last stop.**

- Match TP/SL rows by `positionId` and read `slPrice`. Drop the match by symbol and
  time; a take-profit is never a stop.
- The stop of the position plan is taken (kinds as in
  [BUG-1040](BUG-1040-tpsl-set-on-bitunix-cannot-be-moved-in-cachy.md)). Without one, a
  single stop is taken. Several other stops with different prices mean unknown.
- An open position takes it from the resting TP/SL list, and every later successful
  read updates or clears it. If the list cannot be read, a known stop stays and an
  unknown one stays unknown, not 0. Closing keeps it.

**Reading.**

- The order reader returns each list with its own "complete from" time. A failed `plan`
  list no longer empties stops that the TP/SL list carries. A failed TP/SL list still
  does. This narrows the rule of
  [BUG-1049](BUG-1049-order-sync-skips-orders-and-hides-a-failed-list.md), where any
  failed list suppressed every stop, and only because the match is now by position id.
- Check whether the `plan` list exists at the vendor at all. If not, stop asking for it
  instead of reporting an incomplete sync every time.
- An entry whose stop is missing because a list was incomplete at its import gets it at
  the next complete read: the current or last stop by position id, the R stop only from
  the entry order by the rule above. That needs its own step, since the sync skips
  positions it has already booked. The text `apiErrors.syncOrdersIncomplete` says it
  does not happen, and changes with this.

**Showing.** Unknown is stored as unknown, not as 0. Then none of the four ways to
calculate R (planned R/R, risk amount, stop distance, ATR) may fill it. Manual, paper
and bot entries keep the R they have, including manual ones planned with an ATR stop.

## Money consequence

Risk and R statistics of the journal are wrong, and a foreign stop looks as
trustworthy as the real one.

## Acceptance criteria

- [ ] A synced position whose entry order carried a stop has that stop and its R; the test fails without the fix
- [ ] A position whose entry order carried no stop has an unknown R, also with a resting or ended stop, which is shown; the test fails without the fix
- [ ] A stop moved on the exchange shows the new price, and R stays as it was; the test fails without the fix
- [ ] Two matching entry orders with different stops and no link give an unknown R; neither is picked
- [ ] With several entry orders only the first fill's stop counts
- [ ] Several stops and no position plan give an unknown current stop
- [ ] A failed `plan` list does not remove the stops the TP/SL list carries; a failed TP/SL list does
- [ ] A `plan` list that does not exist is not asked again and is not reported as incomplete
- [ ] An open position with a resting stop is imported with that stop; moving or removing it is taken over by the next sync
- [ ] An unreadable resting list clears no known stop
- [ ] Closing the position keeps both stops
- [ ] A take-profit, or a stop of another position, is never used as the stop
- [ ] An unknown R is blank in the table, the drawer, the group rows and the CSV, sorts after the known ones, and is left out of averages
- [ ] It survives CSV export and import as unknown, not as 0
- [ ] The R of manual, paper and bot entries is unchanged, including manual ones with an ATR stop
- [ ] An entry imported while an order list was incomplete gets its stop at the next complete read
- [ ] New and changed texts, including `apiErrors.syncOrdersIncomplete`, exist in German and English

## Out of scope

Net PnL ([BUG-1014](BUG-1014-synced-bitunix-trades-subtract-fees-twice.md)); reading
the order lists completely
([BUG-1049](BUG-1049-order-sync-skips-orders-and-hides-a-failed-list.md)); entries already
synced with a wrong stop
([FEAT-1051](../features/FEAT-1051-correct-already-synced-bitunix-entries.md)).
