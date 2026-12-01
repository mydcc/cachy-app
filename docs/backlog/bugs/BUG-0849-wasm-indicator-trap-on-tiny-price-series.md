---
id: BUG-0849
title: The WASM technicals calculator traps with an out-of-bounds memory access on tiny-price series
type: bug
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: alerts
data_class: none
adr: none
depends_on: []
---

# BUG-0849 — The WASM technicals calculator traps on tiny-price series

## Symptom

The property suite added in #4658 (`src/services/indicators.parity.prop.test.ts`)
intermittently fails in CI with

```
RuntimeError: memory access out of bounds
  at new TechnicalsCalculator (static/wasm/technicals_wasm.js:134)
  at runWasmTrace (src/services/indicators.parity.prop.test.ts:184)
```

The trap happens while **constructing the next** calculator, after earlier
runs on a series with `basePrice: 0.0005` (10-decimal prices). In the app the
same trap would drop one indicator evaluation; `wasmCalculator` recreates the
instance on a runtime trap (BUG-0314), so the visible effect is a missing
reading for that tick, not a persistent failure.

## Evidence

**Demonstrated**, intermittently.

- CI, `Code Quality Audit` on `feature/automation-desk-master-detail`
  (`ff21e7d24`), Unit Tests: run
  [46593683844](https://github.com/mydcc/cachy-app/actions/runs/46593683844)
  failed 3 of 4 property tests; the re-run of job
  [142459704179](https://github.com/mydcc/cachy-app/actions/runs/46593683844/job/142459704179)
  failed 2 of 4. Both runs name
  `src/services/indicators.parity.prop.test.ts` only.
- The same branch at `e6c074456` passed Unit Tests, and the file passes
  locally on its own (4/4, four runs incl. the printed seed). Not
  deterministic.
- Counterexample from both runs uses `"open":"0.0005000000"` — the
  `fc.constantFrom(0.0005, 1, 50, 2500, 50_000)` branch. The file is
  unchanged by the branch that hit it.

## Cause

**Verified** via CI attempt 1 logs (`panicked at rust_decimal-1.42.1/src/arithmetic_impls.rs:218:44: Division overflowed`) and deterministic reproduction (`seed: -343289926`, path `377`):

1. `MfiState` tracked rolling `sum_p` / `sum_n` incrementally (`sum += x; sum -= old`) over `rmf = tp * volume`, where `tp = (h + l + c) / 3` produces a 28-digit repeating `Decimal`. Because `rust_decimal` rounds additions/multiplications at 28 significant digits, subtracting aged-out negative flows left a `~1e-24` residual in `sum_n` even after all negative flows left the 14-bar window.
2. Because `sum_n != 0`, `MFI` evaluated `sum_p / sum_n` (`~5e4 / 1e-25 > Decimal::MAX`), panicking with `Division overflowed`.
3. In WASM (`panic = "abort"`), that panic left the WASM stack pointer unwound; `fast-check` then shrunk 646 times on the poisoned module (shrinking `basePrice` to index 0 = `0.0005`), overflowing the WASM stack into `RuntimeError: memory access out of bounds` at `new TechnicalsCalculator()`.

## Fix

- Recompute MFI window sums directly from `pos_flow` / `neg_flow` in `update()` (eliminating incremental `Decimal` rounding drift) and guard `sum_p / sum_n` (and `1 + mr`) with `checked_div` / `checked_add` returning `100.0` on overflow.
- Apply the same `checked_div` / `checked_add` overflow guard to RSI (`ag / al`) and `safe_div` to CCI (`(tp - sma) / (0.015 * mean_dev)`).
- Free `TechnicalsCalculator` instances in `runWasmTrace` and the degenerate-series test in `src/services/indicators.parity.prop.test.ts`, and add deterministic Rust + JS regression tests.

## Acceptance criteria

- [x] A deterministic test reproduces the trap from the recorded
      counterexample (fixed seed or fixed candles).
- [x] The trap no longer occurs; the property suite is green in CI.
- [x] If the cause is a leaked calculator, the trace frees it.
- [x] Indicator values are unchanged (the parity properties still pass).

## Out of scope

- FEAT-0847, whose CI run surfaced this; the branch changes no indicator code.

## Links

- `src/services/indicators.parity.prop.test.ts`
- `static/wasm/technicals_wasm.js`
- #4658 (added the property suite), BUG-0314 (runtime-trap recovery)
