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
depends_on: []
---

# BUG-1004 — 1m chart shows a data gap while candles resume at the current price

## Symptom

2026-12-18 during the same live session on `dev.cachy.app` (SOLUSDT,
beta-723 build): on the 1m timeframe the candles stopped mid-session
(around 13:45 on the chart's time axis), a long empty stretch followed,
and then live candles resumed near the current market price. Indicator
lines were drawn straight through the gap. The 3m chart looked correct
at the same moment.

## Evidence

**Demonstrated live** (screenshot-level observation, no series dump
captured). Relevant code:
`src/components/shared/windows/CandleChartView.svelte` and
`src/components/shared/CandlestickChart.svelte` (`prepareChartData`),
with kline timestamps dispatched by
`src/services/bitunixWs/channelDispatch.ts` (`withKlineTime`).

## Cause

Unknown. Candidates to distinguish with the series capture: the 1m
REST history returned a truncated interval while live candles appended
normally; a timestamp unit/scale or ordering mismatch specific to 1m;
or de-duplication dropped the middle of the merged series. Do not
assume the venue sent a genuine gap.

## Fix

Reproduce from the captured 1m series (or a synthetic series matching
its timestamp hole) before choosing the fix.

- If the series in memory already has the hole because app-side
  fetching/merging dropped candles, fix that path so the 1m series is
  continuous.
- If the venue genuinely sent no candles for the interval, render the
  gap honestly: no synthetic candles, and indicators must not silently
  bridge the missing interval.

Do not change indicator mathematics.

## Acceptance criteria

- [ ] A test feeds the reproduced 1m series (symbol/time window noted)
      through the chart series preparation and asserts the observed
      defect before the fix
- [ ] Conditioned on the reproduced cause: app-side loss → the series
      is continuous after the fix; genuine venue gap → the series shows
      the hole honestly and indicators do not bridge it. The test pins
      the chosen outcome (not an "either" over both)
- [ ] The 1m fetch/merge change does not alter the 3m series; the
      shared merge path has a 3m regression check
- [ ] Live re-check by the account holder on 1m and 3m

## Out of scope

- Indicator mathematics.
- Other timeframes unless they share the reproduced defect path.

## Links

- FEAT-0984 — live session where this was observed
