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

**Demonstrated:** the screenshot. The cause is not investigated; whether the
candle loading or the stop ends the run is open.

## Fix

Find why one candle was read. A run over far fewer candles than the period must
say so instead of looking like a result.

## Money consequence

A trader may judge a grid by a backtest that tested nothing.

## Acceptance criteria

- [ ] The cause is recorded here and covered by a test
- [ ] An incomplete candle range is stated in the result

## Out of scope

The fill model.
