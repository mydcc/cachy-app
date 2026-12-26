---
id: BUG-1032
title: "The grid backtest reads a single candle and reports it as a result"
type: bug
status: specced
priority: P2
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: ADR-0027
depends_on: []
---

# BUG-1032 — The grid backtest reads a single candle and reports it as a result

## Symptom

A 30-day backtest of SOLUSDT on 1m reported "Read 1 candles, 0 fills", a range
from 2026-11-25 15:33 to the same minute, and "Stopped out at candle 0 (price
67)" (screenshot, 2026-12-25).

## Evidence

**Demonstrated:** the screenshot.

**Derived:** probably not a loading fault. The report counts candles only up to
the stop (`gridBacktestOnCache.ts`, `gridBacktest.ts`). The run was stopped out at
candle 0, so it "read" one candle and its range is one minute. The report looks
the same if only one candle was available, so the cause stays open until tested.

## Fix

Report the candles available and the candles evaluated separately. That settles
the cause, and the two cases need different messages:

- **Enough candles, stopped at the first one:** a valid result. Say that the grid
  was stopped out at once, and name the stop and the candle's price that reached it.
- **Far fewer candles than the period asks for:** say that the result is
  incomplete, whatever ended the run.

## Money consequence

A trader may judge a grid by a backtest that tested nothing.

## Acceptance criteria

- [ ] The cause is recorded here and covered by a test
- [ ] An incomplete candle range is stated in the result
- [ ] A stop-out at the first candle names the stop and the price that reached it
- [ ] Both cases have a test
- [ ] New texts exist in German and English

## Out of scope

The fill model.
