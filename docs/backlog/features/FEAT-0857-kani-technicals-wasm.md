---
id: FEAT-0857
title: Prove the technicals-wasm oscillator kernels panic-free and bounded by exhaustive enumeration
type: feature
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: indicators
data_class: none
adr: none
depends_on: []
assignee: opencode
branch: feat/kani-technicals-wasm
shipped: unreleased
---

# FEAT-0857 — Prove the technicals-wasm oscillator kernels panic-free and bounded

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

## What shipped instead, and why

**Kani could not decide the kernels.** Kani 0.68.0 with CBMC 6.11.0 was
installed and run against the extracted kernels. No harness finished:

| Domain | Result |
|---|---|
| 31-bit mantissa, scale `0..=4` | `VERIFICATION:- FAILED` after the 30 min timeout |
| `i8` mantissa, symbolic scale | 25 min; `rust_decimal`'s `rescale` loop unwound past 2 200 iterations |
| `i8`, `#[kani::unwind(30)]` | unwinding ends, then 20+ min in the SAT solver without an answer |
| `i8`, fixed scale 0 | no answer after 15 min |

The cost is `rust_decimal`'s 96-bit division and rescaling, which every kernel
goes through, not the kernels themselves. A proof over a hand-written model of
the arithmetic would prove the model, not the code that runs.

**Exhaustive enumeration proves the real code on a finite domain.** The
formulas were extracted unchanged into `technicals-wasm/src/kernels.rs`
(`ratio_oscillator` for RSI and MFI, `stochastic_k`, `williams_r`), replacing
six inline copies in `lib.rs`. Plain `#[test]`s walk every input of the stated
domains — on those domains the properties are proven, not sampled — and run in
the existing `cargo test` step of `rust-core.yml`, so CI enforces them, not
just reports them. The domains and properties are listed in
[`invariants.md`](../../verification/invariants.md#indicator-kernel-invariants).

## Acceptance criteria

The criteria as written assumed Kani; each is restated with what holds.

- [x] ~~Kani harnesses exist for at least the bounded-oscillator and
      array-in/array-out kernel families, each with a stated property.~~
      Exhaustive tests exist for the bounded-oscillator family, each with a
      stated property and domain. The crate has **no array-in/array-out
      kernels**: `initialize`, `update` and `shift` return a snapshot of the
      latest values, not a series, so `output.len() == input.len()` has no
      subject here. The window loops' slice indexing stays covered by the
      sampled `prop_tests.rs`, not proven.
- [x] ~~`cargo kani` passes locally, or every remaining failure is recorded as
      a bug item with its counterexample.~~ The exhaustive tests pass; the one
      failure they found is recorded as
      [BUG-0863](../bugs/BUG-0863-oscillator-kernel-overflow-on-close-outside-window.md)
      with its counterexample, and pinned by two tests that go red when it is
      fixed.
- [x] A CI job runs the checks — blocking, inside `cargo test`, rather than a
      separate non-blocking job — and `docs/verification/invariants.md` lists
      the proven properties.
- [x] The checks were shown to fail on deliberately broken kernels before
      being trusted: five mutations, each caught by the property it breaks
      (overflow branch reading 0, %K measured from the high, %R flat window
      reading 0, inverted RSI formula, %K flat-window guard removed). The
      first is caught only by the `up >= down ⇒ >= 50` property, which was
      added for that reason.

## Cost

In `rust-core.yml` the whole `cargo test` step took 15 s on the first run
(suite 5.4 s, all seven walks included); the job runs only on changes under
`technicals-wasm/`. Locally the walks took 36 s on a loaded machine. `rust_decimal` is compiled with `opt-level = 3` in
dev/test builds to keep it there; `opt-level = 1` for the whole test build
was measured at 155 s extra compile time and rejected.

## Out of scope

- SIMD and WebGPU acceleration, and the zero-copy calling convention.
- Numeric parity between the JS and WASM indicator paths — that is covered by
  `npm run test:gpu` and the existing parity suites.

## Links

- [`technicals-wasm/src/kernels.rs`](../../../technicals-wasm/src/kernels.rs)
- [`technicals-wasm/Cargo.toml`](../../../technicals-wasm/Cargo.toml)
- [`docs/verification/invariants.md`](../../verification/invariants.md)
