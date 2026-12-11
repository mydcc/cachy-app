---
id: BUG-0931
title: WebGPU overwrites correct technicals values with diverging ones
type: bug
status: done
shipped: unreleased
priority: P2
milestone: none
editions: [community, pro, private]
area: indicators
data_class: none
adr: none
depends_on: []
assignee: opencode
branch: fix/remove-webgpu-engine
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

The WebGPU engine is removed: `webGpuCalculator.ts`, the shaders, the engine
option, WebGPU detection and the `npm run test:gpu` suite. With the overwrites
gone the engine did no GPU work in `calculate`. A stored `gpu` preference is
read as `ts`, the reference those rows already came from.

## Acceptance criteria

- [x] No engine option, setting or code path selects WebGPU, so none of the
      values in the table can be produced
- [x] A stored `gpu` preference loads as `ts`, covered by a test that fails
      without the change

## Out of scope

- The reference's own MFI warm-up (`0`, which reads as `Buy`) on too few
  candles.
- The warm-up behaviour of the WASM path, which has not been checked here.

## Links

- BUG-0930 (#4885), `src/services/webGpuCalculator.ts`,
  `src/utils/technicalsCalculator.ts`
