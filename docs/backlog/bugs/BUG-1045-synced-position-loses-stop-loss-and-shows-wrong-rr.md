---
id: BUG-1045
title: "A synced position has no stop loss and a meaningless R/R"
type: bug
status: specced
priority: P1
milestone: none
editions: [community, pro, private]
area: journal
data_class: none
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

**Derived:** 2.33R comes from the ATR fallback in `calculateTradeRMultiple`
(`src/lib/calculators/stats.ts`). It divides the price move by 1.5 ATR when no
stop is known, and it is the only branch left when stop, risk and R/R are 0. The
drawer shows it like a real R.

## Cause

`syncService.ts` builds its stop list only from orders whose `type` is
`STOP_MARKET`, `TAKE_PROFIT_MARKET` or `STOP_LIMIT` and reads `stopPrice` or
`triggerPrice`. The venue's TP/SL rows have none of these; they carry `slPrice`
and `positionId`.

Two more defects in the same place, **derived**:

- A take-profit counts as a stop, and the latest order of the same *symbol* up to
  60 days before the opening is taken. An older trade's price can become this
  trade's stop.
- `/api/sync/orders` merges three order lists and continues from the oldest time
  of all of them. If one list is denser than the others, orders between two pages
  are skipped.

## Fix

- Match TP/SL rows by `positionId` and read `slPrice`. Drop the match by symbol
  and time; a take-profit is never a stop.
- R uses the stop that was in force at the opening. A stop moved later does not
  change the planned risk. If the venue does not give the first stop, say so.
- Without a stop, show R as unknown. The ATR figure may stay only if it is
  labelled as an estimate.
- Page each order list on its own cursor.

## Money consequence

Risk and R statistics of the journal are wrong, and a foreign stop looks as
trustworthy as the real one.

## Acceptance criteria

- [ ] A synced position with a TP/SL plan carries its own stop; the test fails without the fix
- [ ] A take-profit, or a stop of another position, is never used as the stop
- [ ] A stop moved during the trade does not change the initial risk
- [ ] Without a stop, no R value is shown as real, and the CSV leaves it blank
- [ ] No order is skipped when the three lists differ in density
- [ ] The real fields of an ended TP/SL row are recorded (shared with [BUG-1017](BUG-1017-tpsl-history-tab-empty.md))

## Out of scope

Net PnL (BUG-1014).
