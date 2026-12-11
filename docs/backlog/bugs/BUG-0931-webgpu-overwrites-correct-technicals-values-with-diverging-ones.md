---
id: BUG-0931
title: WebGPU overwrites correct technicals values with diverging ones
type: bug
status: specced
priority: P2
milestone: none
editions: [community, pro, private]
area: indicators
data_class: none
adr: none
depends_on: []
---

# BUG-0931 — WebGPU overwrites correct technicals values with diverging ones

## Symptom

With the indicator engine set to WebGPU, the panel and the AI context can show
values the other engines do not:

| Field | TS reference | WebGPU |
| :--- | :--- | :--- |
| ATR, too few candles | field absent | `0` |
| MFI, too few candles | `0`, action `Buy` | `50`, action `Neutral` |
| Bollinger Bands and volume MA, too few candles | `NaN` | `0` |
| VWAP, anchor `fixed` | anchored at `anchorPoint` | always reset per UTC day |

"Too few candles" is less than the indicator's length plus one for ATR and MFI,
and less than the length for Bollinger Bands and volume MA. Only the WebGPU
engine is affected, and only while SMA is enabled. No order or risk calculation
reads these fields.

## Evidence

The reference column of the three warm-up rows is **demonstrated**:
`calculateAllIndicators` on 12 candles with default lengths returns no
`volatility.atr`, `advanced.mfi = { value: 0, action: "Buy" }`,
`advanced.volumeMa = NaN` and Bollinger values of `NaN`.

The WebGPU column and the VWAP row are **derived** from the code:

- `src/services/webGpuCalculator.ts`, `calculate`: runs
  `calculateIndicatorsFromArrays` and then assigns ATR, MFI, Bollinger Bands,
  volume MA and VWAP again from the shader results.
- `src/shaders/atr.wgsl`: returns without writing when `count <= len`, so the
  zero-initialised buffer is read.
- `src/shaders/mfi.wgsl`: writes `50.0` for `id < params.length`.
- `src/shaders/sma.wgsl`: writes `0.0` before the window is full.
- `calculate` passes `utcSessionStarts(times)` to the VWAP shader and never reads
  `settings.vwap.anchor` or `anchorPoint`; the reference does
  (`src/utils/technicalsCalculator.ts`).

## Cause

The reference already computes all of these fields. The shader results replace
them without the reference's warm-up rules or its VWAP settings.

## Fix

Recommended: remove the shader overwrites, so every field is the reference's.
That also covers SuperTrend and Choppiness, which have no known difference. The
consequence is that the WebGPU engine does no GPU work in `calculate`, so
whether the engine option stays selectable has to be decided with it.

Alternative: keep the overwrites and guard each one (absent when there are too
few candles, VWAP only for the `session` anchor). That keeps GPU work in f32 for
values the CPU has already computed.

The reference's own MFI warm-up (`0`, which reads as `Buy`) is not a value to
copy: omit the field until `length + 1` candles exist, on both paths.

## Acceptance criteria

- [ ] A test reproduces each row of the table and fails without the fix
- [ ] With too few candles no engine reports ATR, MFI, volume MA or Bollinger
      values, and none reports an MFI action
- [ ] With VWAP anchor `fixed`, the WebGPU result equals the reference's

## Out of scope

- The numerical parity of the shaders (`npm run test:gpu`).
- The warm-up behaviour of the WASM path, which has not been checked here.

## Links

- BUG-0930 (#4885), `src/services/webGpuCalculator.ts`,
  `src/utils/technicalsCalculator.ts`
