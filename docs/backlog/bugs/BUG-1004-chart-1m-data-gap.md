---
id: BUG-1004
title: 1m chart shows a data gap while candles resume at the current price
type: bug
status: done
assignee: opencode
branch: fix/bug1004-history-gap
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

- [x] A test feeds the reproduced 1m series (symbol/time window noted)
      through the chart series preparation and asserts the observed
      defect before the fix
- [x] Conditioned on the reproduced cause: app-side loss → the series
      is continuous after the fix; genuine venue gap → the series shows
      the hole honestly and indicators do not bridge it. The test pins
      the chosen outcome (not an "either" over both)
- [x] The 1m fetch/merge change does not alter the 3m series; the
      shared merge path has a 3m regression check
- [ ] Live re-check by the account holder on 1m and 3m

## Resolution

The app lost the candles; the venue was never asked for them. The hole was
already in the stored series, so the chart drew what it was given.

Every load path added candles at one end only: the newest 200, or ones older
than the oldest. Nothing looked between two neighbouring candles.

- **Opening a chart.** Cached candles end before a pause and the newest 200
  are added after it. 200 candles are 3 h 20 min on 1m and 10 h on 3m, so a
  pause in between tears a hole into 1m only. If the cache alone was deep
  enough, nothing was loaded at all and the live candles were appended
  straight to it.
- **An open chart.** After standby or a dropped socket, the first live candle
  marks the series as fresh. Polling then skips it and never sees the gap.

`HistoryFetcher` now loads the candles missing inside the series, newest hole
first, both when history is loaded and every 10 s for a live series. It
spends at most 10 requests per run and continues in the next one. A hole the
venue has no candles for stays visible and is asked about once. Cached
candles with old holes are repaired when a chart loads them.

The test series is synthetic: SOLUSDT, cached candles, a five hour pause, then
the present (`historyGap.test.ts`). It checks the stored series, not
`prepareChartData`, which belongs to the pattern charts and never sees live
candles.

**Inferred, not confirmed:** that a pause caused the hole seen on 2026-12-18.
It explains why 3m was whole at the same moment, but no series was captured.

**Unchanged:**

- `fillGaps` still writes flat candles when a single venue response skips
  some, as it did before.
- The repair covers Bitunix only, like the history loading it belongs to.

## Out of scope

- Indicator mathematics.
- Other timeframes unless they share the reproduced defect path.

## Links

- FEAT-0984 — live session where this was observed
