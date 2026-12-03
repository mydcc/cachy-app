---
id: BUG-0861
title: JS MFI leaves the 0 to 100 range when a slid window sum keeps a rounding residue
type: bug
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: alerts
data_class: none
adr: none
depends_on: []
assignee: opencode
branch: fix/mfi-rolling-sum-bound
shipped: unreleased
---

# BUG-0861 — JS MFI leaves the 0 to 100 range on a slid window sum

## Symptom

`JSIndicators.mfi` can return values above 100 or below 0, and misses an exact
100 or 0 when every bar of one direction has left the window. The series feeds
the chart and the rule engine.

## Evidence

**Demonstrated.** CI Unit Tests run
[47060758736](https://github.com/mydcc/cachy-app/actions/runs/47060758736)
failed in `indicators.parity.prop.test.ts` with
`JS MFI[42] > 100: expected 100.00000000001671`. Seed `-1191109177`
reproduces it without the fix; two deterministic cases in
`src/utils/indicators.test.ts` pin both directions.

## Cause

The window sums were slid (`sum + new - agedOut`). In `f64` that does not
return to zero once the last flow of one direction ages out; a negative residue
puts the ratio, and so MFI, outside its range. Same construction as the WASM
side of [BUG-0849](BUG-0849-wasm-indicator-trap-on-tiny-price-series.md).

## Fix

Sum each window from its own flows. The bounds in the property test stay
strict; a tolerance there would have hidden the defect.

## Acceptance criteria

- [x] A test reproduces the defect and fails without the fix
- [x] The test passes with the fix
- [x] The recorded CI seed passes

## Out of scope

- Other slid sums, including choppiness; no failure has been observed there.

## Links

- `src/utils/indicators.ts` (`JSIndicators.mfi`)
