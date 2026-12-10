---
id: FEAT-0924
title: Scan divergences only where a reported one can end
type: feature
status: done
shipped: unreleased
priority: P3
milestone: none
editions: [community, pro, private]
area: indicators
data_class: none
adr: none
depends_on: []
---

# FEAT-0924 — Scan divergences only where a reported one can end

## Problem

Every indicator update in the technicals worker recomputes all indicators over
the trimmed history (default 750 candles). A CPU profile of that update put
about a third of its time in `DivergenceScanner` (`scan`, `getMinInWindow`,
`getMaxInWindow`, `findPivots`), which runs once per oscillator (RSI,
StochRSI, Stoch, CCI, AO, MACD). `scan` paired every indicator pivot in the
whole history and then kept only divergences ending in the last 15 bars, so
nearly all of that work was thrown away.

## Proposal

Do only the work the filter keeps. A reported divergence ends at a pivot in
the last 15 bars, and its first pivot lies at most 60 bars before that. So:

- the pivot loops walk newest first and stop at the first `p2` older than the
  reported window;
- `findPivots` takes an optional `from` and searches only from
  `length − 15 − 60` on. A pivot at `i` depends only on `values[i−2 … i+2]`, so
  the pivots it finds there are the ones a full search finds.

## Acceptance criteria

- [x] `scan` returns the same divergences, in the same order, as the full-history scan: 25 000 generated inputs (plateaus, NaN warm-up, lengths 0–1 200, plain and typed arrays; 20 891 with divergences) compared against the previous implementation
- [x] Shifting either window edge by one bar makes that comparison fail, and makes the committed tests fail
- [x] `scan` alone: ×13 at 200 candles, ×31 at 750, ×147 at 2 000, ×693 at 5 000 (best of seven interleaved rounds)
- [x] One full worker update: about 3.5 → 2.3 ms at 750 candles and 18 → 9.4 ms at 5 000 (noisy, low-priority runs)
- [x] Existing indicator, technicals, worker and WASM-parity tests pass unchanged

## Out of scope

- The other indicator costs in the update (`vwap`, `stochRsi`, `bb`, `superTrend`).
- Incremental (per-tick) indicator state in the worker.

## Open questions

None.

## Links

- `src/utils/divergenceScanner.ts`
- `src/utils/technicalsCalculator.ts`
- `src/workers/technicals.worker.ts`
