---
id: BUG-1042
title: "The 24h funding income estimate contradicts the funding rate"
type: bug
status: done
assignee: claude
priority: P2
milestone: none
editions: [community, pro, private]
area: trade-panel
data_class: none
adr: none
depends_on: []
---

# BUG-1042 — The 24h funding income estimate contradicts the funding rate

## Symptom

Trade setup for a SOLUSDT short, size 0.73 at 60.16, funding rate 0.008 %:
"Est. 24h Funding Income: -0.3 USDT" (trader screenshot, 2026-12-26).

## Evidence

**Demonstrated:** the screenshot. A positive rate pays the short, and three
settlements on 43.9 USDT are about +0.01 USDT.

**Demonstrated** (public endpoint, 2026-12-26): `get_funding_rate_history`
returned 0.002808 to 0.01 for SOLUSDT, the same scale as the single-rate endpoint
(0.006961). The rate 0.007684 read as percent gives 0.73 x 60 x 0.007684 % =
0.003365592 USDT, which matches the 0.00336559 USDT the venue credited.

## Cause

`fetchBitunixFundingRateHistory` (`src/services/api/marketData.ts`) treats the
history rate as a fraction. It is a percentage, so every figure built on it is
100 times too large. The minus sign is Cachy's convention (negative = received),
but the label already says "Income".

## Fix

- Divide the history rate by 100 at ingestion, once, like the batch rate.
- Show income as a positive amount under "Income", and a cost under "Cost".
- Check every reader of the history: the 24h estimate, `FundingRatePopover`, and
  the funding line of the grid backtest.
- The "7 day" average uses 30 values: 10 days at 8 hours, only 5 at 4 hours. Load
  enough values, average those of the last 7 days by their settlement times, and
  say so if fewer exist.
- The estimate takes the funding per day from those settlements and the time they
  cover, not from an interval. That one was taken as 8 hours while unknown, half the
  funding of the many 4 h contracts, and it is wrong for a week in which it changed.
- A pause of more than 9 hours ends the average, and the days named are those after
  it. A narrower gap counts as time without funding.
- The first settlement of a new contract or after a pause only marks where the time
  starts, as the time before it is not known; its rate is not averaged. The days
  covered are rounded down, and below a tenth of a day there is no average.
- An interval that is not known is shown as "-", not as 8h. The estimate, the rate
  and its popover write numbers the way the app language does, and the popover's
  trigger tells assistive technology what it says.
- A test in `apiService_fundingRate.test.ts` pins the wrong scale and has to
  change.
- Correct every place in `docs/bitunix-api/` that calls the history rate a
  fraction: `04_market.md`, `QUICK_REFERENCE.md`, `README.md`, `08_websocket.md`
  and `12_doc_defects.md`.

## Money consequence

Expected funding is overstated 100 times: a trader may hold a position for income
that is not there, or avoid one for a cost that is not there. The grid backtest
states the same wrong funding.

## Acceptance criteria

- [x] A test with rate 0.007684 on 43.8 USDT yields 0.00336559 per settlement and fails without the fix
- [x] A short with a positive rate shows a positive income, a long a cost; a negative rate the other way round
- [x] Popover, 24h estimate and grid backtest agree on Bitunix
- [x] The average covers 7 days for 4 h and 8 h contracts, or says that it covers less
- [x] No place in the vendor mirror calls the history rate a fraction any more
- [x] New texts exist in German and English

## Out of scope

Funding in the journal (FEAT-0904). Bitget: the estimate and the popover read the
Bitunix history there too, and the grid backtest gets none.
