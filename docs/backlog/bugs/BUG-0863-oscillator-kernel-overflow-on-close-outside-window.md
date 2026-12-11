---
id: BUG-0863
title: Stochastic and Williams %R panic in WASM when a close lies far outside its window's range
type: bug
status: done
shipped: unreleased
assignee: opencode
branch: fix/bug-0863-oscillator-overflow
priority: P3
milestone: none
editions: [community, pro, private]
area: indicators
data_class: none
adr: none
depends_on: []
---

# BUG-0863 — Stochastic and Williams %R panic when a close lies far outside its window

## Symptom

The WASM calculator panics, which tears down the module and the Technicals
panel with it, when a Stochastic or Williams %R window has a close far outside
its high–low range. A malformed candle is enough: `parse_decimals` reads an
unparseable high as `0`, so a window with highs `"x"`, lows `1e-28` and close
`0.5` has `max_high = 0 < close`.

## Evidence

**Demonstrated.**

- The exhaustive kernel tests of FEAT-0857 (`technicals-wasm/src/kernels.rs`)
  found it: 384 of the 2 744 extreme triples panic, every one of them with
  `close` outside `[low, high]`. No well-formed triple panics.
- Smallest counterexample, pinned by
  `bug_0863_stochastic_k_overflows_on_a_close_far_outside_its_window` and its
  `williams_r` twin: `stochastic_k(0, 1e-28, 0.5)` →
  `Multiplication overflowed`.
- Through the public API: `initialize` with closes `["0.5", "0.5"]`, highs
  `["x", "x"]`, lows `["1e-28" written out, twice]` and settings
  `{"stoch":[{"k":1,"d":1,"smooth":1}]}` panics in
  `kernels::stochastic_k` ← `TechnicalsCalculator::initialize` (backtrace taken
  while writing this item).
- `update` and `shift` call the same kernels on the same kind of window; that
  they reach it too is **derived**, not reproduced.

## Cause

Both kernels assume `min_low <= close <= max_high`, which bounds the quotient
`(close - min_low) / (max_high - min_low)` by 1. Nothing enforces it: highs,
lows and closes are parsed independently, and an unparseable value becomes
`0`. With the close outside the window and a range near `1e-28`, the quotient
exceeds `Decimal::MAX` — in the division or, as in the counterexample, in the
`* 100` after it. `rust_decimal`'s plain operators panic on overflow.

## Fix

In `kernels::stochastic_k` and `kernels::williams_r` only: use `checked_div`
and `checked_mul`, and clamp the result to the oscillator's scale (`[0, 100]`
and `[-100, 0]`), so a close outside its window reads as the nearer end. Leave
`parse_decimals` alone — its zero fallback keeps the OHLCV buffers aligned
(see its doc comment).

Open question for the fix: the JS path (`src/utils/indicators.ts`) returns an
out-of-range number for the same input instead of a clamped one. Whether the
fix clamps on both sides or only removes the panic decides what the parity
suites compare.

## Acceptance criteria

- [x] The two `bug_0863_…` pins in `kernels.rs` fail with the fix (they assert
      the panic) and are deleted.
- [x] `stochastic_and_williams_hold_on_every_well_formed_extreme_triple` drops
      its well-formed filter and passes on every extreme triple.
- [x] The `initialize` reproduction above returns a value instead of panicking.

## Implementation notes

- A close outside its window returns the nearer end before any division, so
  the quotient is only ever computed for a close between the two bounds and
  cannot overflow. Well-formed windows take the same arithmetic as before.
- Open question settled: Rust clamps; the JS path is unchanged. The two differ
  only on malformed candles, which the parity suites do not feed.

## Out of scope

- Rejecting or repairing malformed candles at the parse boundary.
- The other oscillators: `ratio_oscillator` (RSI, MFI) is already proven
  panic-free on the extreme pairs.

## Links

- [`technicals-wasm/src/kernels.rs`](../../../technicals-wasm/src/kernels.rs)
- [FEAT-0857](../features/FEAT-0857-kani-technicals-wasm.md)
