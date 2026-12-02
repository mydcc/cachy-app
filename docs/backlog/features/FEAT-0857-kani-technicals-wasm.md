---
id: FEAT-0857
title: Prove technicals-wasm indicator kernels panic-free with Kani
type: feature
status: ready
priority: P2
milestone: none
editions: [community, pro, private]
area: indicators
data_class: none
adr: none
depends_on: []
---

# FEAT-0857 — Prove technicals-wasm indicator kernels panic-free with Kani

## Problem

The indicator kernels in `technicals-wasm/` are compiled to WASM and called on
every candle update. A panic there is not a caught exception — it aborts the
module and the caller has to reinitialize it. The existing Rust tests and
`prop_tests.rs` sample inputs, but sampling cannot show that no input reaches
an out-of-bounds index, a division by zero, or an output length that disagrees
with the input length.

## Proposal

Add Kani proof harnesses for the kernels where the property is worth the proof
cost:

- bounds safety for every slice index (no `get_unchecked` escape)
- no division by zero on constant or empty windows
- `output.len() == input.len()` for the array-in / array-out kernels
- range invariants for bounded oscillators (RSI in `[0, 100]`)

The harnesses live next to the kernels and run through a `cargo kani` job that
stays out of the default `cargo test` path, so local and CI test times are
unchanged for contributors without Kani installed.

## Acceptance criteria

- [ ] Kani harnesses exist for at least the bounded-oscillator and
      array-in/array-out kernel families, each with a stated property.
- [ ] `cargo kani --manifest-path technicals-wasm/Cargo.toml` passes locally,
      or every remaining failure is recorded as a bug item with its
      counterexample.
- [ ] A CI job runs the harnesses (non-blocking while the first proofs are
      being stabilised), and `docs/verification/invariants.md` lists the proven
      properties.
- [ ] At least one harness is shown to fail on a deliberately broken kernel
      before it is trusted.

## Out of scope

- SIMD and WebGPU acceleration, and the zero-copy calling convention.
- Numeric parity between the JS and WASM indicator paths — that is covered by
  `npm run test:gpu` and the existing parity suites.

## Open questions

- Whether Kani is pinned in the toolchain image or installed per CI run. The
  job is non-blocking at first, so per-run installation is acceptable until
  the harness set stabilises.

## Links

- [`technicals-wasm/Cargo.toml`](../../../technicals-wasm/Cargo.toml)
- [`docs/verification/invariants.md`](../../verification/invariants.md)
