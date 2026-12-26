---
id: BUG-1042
title: "The 24h funding income estimate contradicts the funding rate"
type: bug
status: specced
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
0.00336559 USDT, exactly the funding the venue credited.

## Cause

`fetchBitunixFundingRateHistory` (`src/services/api/marketData.ts`) treats the
history rate as a fraction. It is a percentage, so every figure built on it is
100 times too large. The minus sign is Cachy's convention (negative = received),
but the label already says "Income".

## Fix

- Divide the history rate by 100 at ingestion, once, like the batch rate.
- Show income as a positive amount, or drop the word "Income".
- Check every reader of the history: the 24h estimate, `FundingRatePopover`, and
  the funding line of the grid backtest.
- The "7 day" average uses 30 values, which is 10 days at 8 hours. Take the
  period from the settlement times.
- Correct `docs/bitunix-api/04_market.md` and `QUICK_REFERENCE.md`, which state
  the opposite as settled.

## Money consequence

Expected funding is overstated 100 times: a trader may hold a position for income
that is not there, or avoid one for a cost that is not there. The grid backtest
states the same wrong funding.

## Acceptance criteria

- [ ] A test with rate 0.007684 on 43.8 USDT yields 0.00336559 per settlement and fails without the fix
- [ ] A short with a positive rate reads as income, a long as a cost
- [ ] Popover, 24h estimate and grid backtest agree
- [ ] The averaging period matches its label for 4 h and 8 h contracts
- [ ] The vendor mirror states the scale with its evidence

## Out of scope

Funding in the journal (FEAT-0904).
