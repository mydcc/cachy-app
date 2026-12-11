---
id: FEAT-0926
title: Drop per-candle rescans from the WASM engine's VWAP and Stoch initialize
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

# FEAT-0926 — Drop per-candle rescans from the WASM engine's VWAP and Stoch initialize

## Problem

`wasmCalculator.calculate` (market analyst, AI chat) runs a full
`TechnicalsCalculator.initialize` on every call that cannot `shift()`, which is
every analyst call: each timeframe has its own history start. At 750 candles
that is about 15–18 ms of synchronous main-thread work per timeframe. Timing
`initialize` with one indicator enabled at a time put Stoch and session VWAP
among the largest costs, and both did avoidable per-candle work:

- Stoch rescanned the last K highs and lows for every bar (O(n·K) Decimal
  comparisons);
- session VWAP turned every candle's time into a string and parsed it back
  into a `Decimal` to find its UTC day.

## Proposal

- Stoch: window max/min from monotonic index deques. Ties keep the candle the
  rescan picked (`cmp::max` keeps the later of two equal values, `cmp::min` the
  earlier), so equal values written with a different scale still produce the
  same `Decimal` text.
- VWAP: cache the day bucket with its `[b·DAY, (b+1)·DAY)` bounds and reuse it
  for times inside them. Only buckets `1 ..= 2^53/DAY − 1` are cached; zero,
  negative, NaN, infinite and huge times take the uncached path unchanged.

`rust_decimal` arithmetic and every output stay as they were.

## Acceptance criteria

- [x] Same JSON content as the develop binary for 168 series (2–750 candles, 0/2/8 decimals, `update` before and after `shift`)
- [x] Rust test: cached bucket equals the uncached one for 20 000+ times, in arbitrary and sorted order, including NaN, ±∞, fractions, negatives and the cache edge
- [x] Rust test: Stoch state (raw K, smoothed K, D) equals the per-bar rescan down to each value's text, for 400 series full of mixed-scale ties
- [x] Flipping either deque's tie rule or the cache's upper bound turns one of them red
- [x] `cargo test` (392), `check:wasm`, and the 43 unit test files that load the real module (incl. `wasm_parity`, `crossPathParity`) pass
- [x] `initialize`: ×1.17 at 200 candles, ×1.12 at 750, ×1.10 at 2 000

## Out of scope

- The remaining cost: `rust_decimal` arithmetic (ADX, EMA, MACD) and the string boundary. Switching the engine to f64 would reverse a deliberate decision and needs an ADR.
- Running `wasmCalculator` off the main thread.

## Open questions

None.

## Links

- `technicals-wasm/src/lib.rs`
- `src/services/wasmCalculator.ts`
- `docs/adr/0021-decimal-money-boundary-display-stays-f64.md`
