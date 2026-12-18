---
id: BUG-1004
title: 1m chart shows a data gap while candles resume at the current price
type: bug
status: specced
priority: P2
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: [FEAT-0984]
---

# BUG-1004 — 1m chart shows a data gap while candles resume at the current price

## Symptom

2026-12-18 on `dev.cachy.app`: on the 1m timeframe the candles stopped
mid-session and a long empty stretch followed, after which the current
candles resumed near the live price; indicator lines were drawn
straight through the gap. The 3m chart looked correct at the same
time.

## Evidence

**Demonstrated** — observed live by the account holder in the
FEAT-0984 session (screenshot-level observation, no series dump
captured). Chart series preparation is in
`src/components/shared/windows/CandleChartView.svelte` and
`src/components/shared/CandlestickChart.svelte`
(`prepareChartData`); kline dispatch timestamps come from
`src/services/bitunixWs/channelDispatch.ts` (`withKlineTime`).

## Cause

Unknown. Candidates: the 1m REST history fetch returned a truncated
series while the live stream appended current candles, a timestamp
unit/scale mismatch for one timeframe, or de-duplication dropping the
middle of the merged series.

## Fix

Reproduce with a recorded or synthetic kline series first; fix the
fetch/merge path for the affected timeframe only. A genuine venue gap
must render as a gap, not be papered over.

## Acceptance criteria

- [ ] A test feeds a 1m series with a timestamp hole (and the merge
      of REST history + live appends) and reproduces the wrong render
      or series before the fix
- [ ] After the fix the 1m series is continuous or shows the hole
      honestly; indicators do not silently bridge missing candles
- [ ] Live re-check by the account holder on 1m and 3m

## Out of scope

- Changing indicator mathematics.

## Links

- FEAT-0984 — session where this was observed
