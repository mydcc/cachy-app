---
id: BUG-0930
title: WebGPU technicals run the TS reference on swapped price arrays
type: bug
status: specced
priority: P1
milestone: none
editions: [community, pro, private]
area: indicators
data_class: none
adr: none
depends_on: []
---

# BUG-0930 — WebGPU technicals run the TS reference on swapped price arrays

## Symptom

With the indicator engine set to WebGPU, `technicalsService.calculateTechnicals`
returns indicator rows, divergences, summary and confluence computed from the
wrong price series. The market analyst and the AI context read these values.
The chart's technicals panel is not affected: it calculates through the TS
worker.

On top of that, the GPU rows are appended next to the reference rows instead of
replacing them. Each indicator then appears twice, and the copy from the GPU
carries no signal.

## Evidence

**Derived.** Found by the review of BUG-0929 (#4882). Not observed in a running
build.

- `calculateIndicatorsFromArrays(highsNum, lowsNum, closesNum, opensNum,
  volumesNum, timesNum, settings)` (`src/utils/technicalsCalculator.ts:90-98`).
- `webGpuCalculator.calculate` calls it as
  `calculateIndicatorsFromArrays(times, opens, highs, lows, closes, volumes,
  settings)` (`src/services/webGpuCalculator.ts:336-339`). So `highs` gets the
  timestamps, `lows` the opens, `closes` the highs, `opens` the lows, `volumes`
  the closes and `times` the volumes. RSI, MACD and the divergence scan run on
  the highs, the volume-based indicators on the closes, and the VWAP sessions
  on volumes read as timestamps.
- `injectResult` (`src/services/webGpuCalculator.ts:544-563`) looks for an
  existing row by `name`. The GPU names are `SMA20`, `RSI14`, `MACD_Line`,
  `StochK` and so on (`:347-470`). The reference names them `SMA`, `RSI`,
  `MACD`, `Stoch.K`. No name matches, so each GPU value is pushed as a new row
  with `action: "Neutral"`.
- The review of #4882 simulated the swapped call on one fixture: RSI 83.43
  instead of 81.30, 23 divergences instead of 11, summary 7/3/1 instead of
  5/4/2. Re-voting the summary over the rows after one SMA injection moved it
  from `Buy` (3/2/0) to `Neutral` (3/2/5).

`preferredEngine` defaults to `auto`, which pins WASM, so only a trader who
picks WebGPU in the indicator settings is affected.

## Cause

The argument order of the reference call does not match its signature, and
the GPU row names were never aligned with the reference's.

## Fix

- Pass the arrays in the signature's order.
- Make `injectResult` replace the reference row it computes (map the GPU names
  to the reference names, and keep the reference's action and params), or drop
  the GPU injection where the reference row already has the value.
- Once the result carries no foreign rows, decide whether
  `completeEngineResult` (BUG-0929) should also run on this path; today
  `technicalsService` applies it to WASM only.

## Acceptance criteria

- [ ] A test feeds `webGpuCalculator.calculate` (with the GPU compute stubbed)
      a fixture and fails without the fix: the result's RSI, divergences and
      summary differ from `calculateAllIndicators` on the same candles.
- [ ] With the fix, those fields equal the reference's.
- [ ] Every oscillator and moving average appears once in the result.

## Out of scope

- The GPU shaders' own numerical parity (`npm run test:gpu` holds them to the
  JS path).
- WASM row parity with the reference (noted in BUG-0929).

## Links

- BUG-0929 (#4882), `src/services/webGpuCalculator.ts`,
  `src/services/technicalsService.ts`
