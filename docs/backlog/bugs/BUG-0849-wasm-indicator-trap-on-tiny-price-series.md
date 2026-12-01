---
id: BUG-0849
title: The WASM technicals calculator traps with an out-of-bounds memory access on tiny-price series
type: bug
status: ready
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

Unknown. Two candidates, neither proven:

1. A calculator is not freed between property runs (`runWasmTrace` never
   calls `free()`), so the WASM heap grows until an allocation traps. That
   would not depend on the input, which argues against it.
2. A Rust indicator path corrupts the heap for very small, 10-decimal
   prices; the next allocation then traps. That matches the counterexample
   and the trap site.

## Fix

Reproduce first: pin the printed seed on the failing property, or feed the
printed counterexample as a fixed case, and confirm it traps locally. Then
decide between (1) freeing the calculator per trace and (2) the Rust side.
Do not change indicator values to make the property pass.

## Acceptance criteria

- [ ] A deterministic test reproduces the trap from the recorded
      counterexample (fixed seed or fixed candles).
- [ ] The trap no longer occurs; the property suite is green in CI.
- [ ] If the cause is a leaked calculator, the trace frees it.
- [ ] Indicator values are unchanged (the parity properties still pass).

## Out of scope

- FEAT-0847, whose CI run surfaced this; the branch changes no indicator code.

## Links

- `src/services/indicators.parity.prop.test.ts`
- `static/wasm/technicals_wasm.js`
- #4658 (added the property suite), BUG-0314 (runtime-trap recovery)
