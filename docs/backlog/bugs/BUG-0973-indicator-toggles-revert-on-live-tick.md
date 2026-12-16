---
id: BUG-0973
title: Indicator toggles in settings revert in the Technicals panel on the next live tick
type: bug
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: []
---

# BUG-0973 — Indicator toggles in settings revert in the Technicals panel on the next live tick

## Symptom

In Settings → Chart → Indicator Configuration the trader can switch individual
indicators on and off. The Technicals panel is supposed to show only the enabled
indicators, but the effect is missing or short-lived: a toggled-off indicator
disappears briefly after the change and reappears on the next live update,
while indicator settings otherwise look saved in the settings UI.

## Evidence

**Demonstrated** — a failing test reproduces the missing handoff and the
mechanism is visible in the code:

- Settings toggles bind `indicatorState.<name>.enabled`
  (`src/components/settings/tabs/IndicatorSettings.svelte`).
- The settings hash changes, so `CalculationExecutor.performCalculation`
  re-initializes the worker with the new settings via
  `technicalsService.initializeTechnicals(..., settings)`
  (`src/services/activeTechnicals/calculationExecutor.ts:131-137`).
- On the next tick on the same candle the executor takes the UPDATE branch and
  called `technicalsService.updateTechnicals(symbol, timeframe, lastK)`
  without settings (`calculationExecutor.ts:142-144`). The service forwards
  that optional value to the worker, and the worker's UPDATE handler runs
  `calculateIndicatorsFromArrays(..., payload.settings)` with `undefined`
  (`src/workers/technicals.worker.ts`).
- `isEnabled` treats missing settings as "every indicator enabled"
  (`src/utils/technicalsCalculator.ts:570-578`), so the worker's update result
  contains all oscillators and moving averages again.
- `src/services/activeTechnicals/calculationExecutor.test.ts` fails before the
  fix with `expected undefined to match object { rsi: { enabled: false } }`.

## Cause

The UPDATE branch of `CalculationExecutor.performCalculation` dropped the
current `IndicatorSettings` argument. The worker recalculated every tick with
defaults, overwriting the correctly filtered INITIALIZE result.

## Fix

Pass the current `settings` snapshot to
`technicalsService.updateTechnicals(symbol, timeframe, lastK, settings)` so
the worker UPDATE path applies the same enabled flags and parameters as
INITIALIZE.

## Acceptance criteria

- [x] A test reproduces the missing settings handoff and fails without the fix
- [x] The test passes with the fix
- [x] The service-to-worker UPDATE payload forwards the current settings snapshot
- [x] The existing technicals manager and service tests stay green

## Out of scope

- Chart-window visibility toggles (`showInChart`) and settings-search indexing.
- Changing the worker protocol or the indicator calculator itself.

## Links

- `src/services/activeTechnicals/calculationExecutor.ts`
- `src/services/activeTechnicals/calculationExecutor.test.ts`
- `src/services/technicalsService.updateTechnicals.test.ts`
- `src/services/technicalsService.ts`
- `src/workers/technicals.worker.ts`
- `src/utils/technicalsCalculator.ts`
