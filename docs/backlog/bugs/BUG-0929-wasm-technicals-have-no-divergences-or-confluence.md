---
id: BUG-0929
title: Technicals from the WASM engine carry no divergences, summary or confluence
type: bug
status: done
shipped: unreleased
priority: P1
milestone: none
editions: [community, pro, private]
area: indicators
data_class: none
adr: none
depends_on: []
assignee: opencode
branch: fix/wasm-divergences
---

# BUG-0929 — Technicals from the WASM engine carry no divergences, summary or confluence

## Symptom

`technicalsService.calculateTechnicals` feeds the market analyst and the AI
context. With the default engine setting (`auto`) it pins WASM. Every result
from that path had:

- `divergences`: missing. The AI context reported no divergence for the
  timeframes it had to calculate itself.
- `confluence`: missing. The analyst stores `confluence?.score || 0`, so the
  market dashboard showed a score of 0/100 for every symbol. All rows sorted
  equal, and "top opportunity" picked whichever row came first, because every
  score sat the same 50 points from neutral.
- `summary`: always 0 buy / 0 sell / 0 neutral, `Neutral`.
- `pivotBasis`: all zeros, so confluence could not weigh price against VWAP.

The chart's technicals panel was not affected: it calculates through the TS
worker (`initializeTechnicals`/`updateTechnicals`).

## Evidence

Read in the code, then pinned by tests; not observed in a running build.

- `wasmCalculator.convertResult` starts from `getEmptyData()` and maps only
  the latest value of each indicator the module returns. It never sets the
  four fields.
- `calculationStrategy.selectEngine` returns `wasm` in `auto` mode whenever
  WASM is available.
- `technicalsService.engineCompletion.test.ts` hands the service a result
  shaped the way WASM returns one. Without the fix the case fails:
  `divergences` is `undefined` where the reference has entries.

## Cause

Divergences are scanned over whole oscillator series, and summary and
confluence are built from all rows. WASM returns latest values only, and
nothing after it derived those fields. The TS reference
(`calculateIndicatorsFromArrays`) derives all four inline.

## Fix

`completeEngineResult` (`src/utils/technicalsCalculator.ts`) derives the four
fields from the same candles and settings, the way the reference does.
`technicalsService.calculateTechnicals` applies it to every WASM result before
caching. WebGPU is left alone: `webGpuCalculator.calculate` runs the TS
reference itself, so its result already carries the four fields (wrong ones,
see BUG-0930), and a re-vote over the rows it appends would flip its summary. If it throws, the existing catch serves the complete TS
path. The reference now shares `isEnabled` and `summarize` with it. Its
divergence scan stays inline, so the panel worker does no extra work.
`scanDivergences` repeats that scan for WASM, and a parity test holds the two
equal.

## Acceptance criteria

- [x] On the WASM path, `calculateTechnicals` returns the reference's
      divergences, summary and confluence for the engine's rows, and keeps the
      engine's rows. On the WebGPU path it returns the engine's result as is.
- [x] The summary vote is pinned by fixed row sets, not only by parity with
      the reference that shares it.
- [x] Over 40 fixtures and five settings variants (default, shipped, custom
      sources, custom lengths, scanners off), the completion rebuilds the
      reference's divergences, pivot basis, summary and confluence exactly.
      Every scanner a variant switches on reports at least once.
- [x] Every mutation of the scan, the pivot basis, the summary, the confluence
      input or the service call turns a test red. So does mutating the
      engine's result in place.

## Out of scope

- The WebGPU path's wrong arrays and duplicate rows: BUG-0930.
- The engines' own rows still differ from the reference's. WASM has no
  Stoch RSI, AO or Ichimoku row, names the stochastic `Stoch` instead of
  `Stoch.K`, and judges RSI against a fixed 70/30 instead of the configured
  bands. Confluence on those paths therefore weighs a different set of rows
  than the panel does. That is row parity, a separate defect.
- The remaining `advanced` fields WASM never fills (`stochRsi`, `ichimoku`,
  `obv`, `atrTrailingStop`, `volumeProfile`, `adx`).

## Links

- `src/services/wasmCalculator.ts` (`convertResult`),
  `src/services/calculationStrategy.ts` (`selectEngine`)
- BUG-0317 (WASM-to-TS parity of indicator values), FEAT-0367 (WASM in a worker)
