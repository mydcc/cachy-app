---
id: FEAT-0925
title: Build VWAP's session Date once per UTC day, not once per candle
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

# FEAT-0925 — Build VWAP's session Date once per UTC day, not once per candle

## Problem

`JSIndicators.vwap` in session mode built a `Date` for every candle to read
its UTC day of month and reset the accumulation when it changed. In a CPU
profile of one technicals-worker update (750 candles, default settings) that
made `vwap` about 8 % of the update, more than any other single indicator.

## Proposal

Cache the day of month per UTC day key (`floor(ms / 86 400 000)`) and build
the `Date` only when the key changes. The key truncates the time like `Date`
does (`Math.trunc`), and a time outside `Date`'s range (±8.64e15) gets no
key, so it falls through to `Date` and yields the same NaN day as before. The
reset rule itself (compare day of month with the previous candle's) is
unchanged.

## Acceptance criteria

- [x] Same output, bit for bit, as the previous implementation: 23 000 generated inputs (unsorted, fractional, negative, NaN, ±Infinity and range-limit times; both anchor modes and none; plain and typed arrays; sorted multi-month candle streams from 1-minute to weekly)
- [x] Dropping the truncation or the range guard makes that comparison fail, and makes one committed test fail each; both tests pass on the previous implementation
- [x] `vwap` in session mode: ×7.0 at 200 candles, ×7.5 at 750, ×7.7 at 5 000 (best of seven interleaved rounds)
- [x] Existing indicator, technicals, worker and WASM-parity tests pass unchanged

## Out of scope

- The reset rule's own quirk: consecutive candles exactly a month apart on the same day of month do not reset. Kept as is.
- The WASM VWAP.

## Open questions

None.

## Links

- `src/utils/indicators.ts`
- `docs/backlog/features/FEAT-0924-divergence-scan-recent-window.md`
