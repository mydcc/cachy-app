# ADR-0034: Every JournalEntry carries its own timeframe for fail-closed ATR

- **Status:** Accepted
- **Date:** 2026-12-13
- **Deciders:** pat, coding agent

## Context

Previously, `settingsState.repairTimeframe` (default `"15m"`) was used as a global fallback by `dataRepairService.repairMissingAtr` (`src/services/dataRepairService.ts`). A single global timeframe cannot represent a real trading journal where a trader mixes 5m scalps, 1h intraday setups, and 4h/1d swing trades: applying 15m ATR to a 4h setup distorts `ATR`, `SL/ATR`, and the ATR-based `R` fallback (`gainDist / (1.5 * atr)`).

## Decision

Every `JournalEntry` (`src/stores/types.ts`) carries an optional `timeframe?: string` validated against `VALID_REPAIR_TIMEFRAMES` (`src/lib/journalEntry.ts`). Every entry-creation path that knows its setup timeframe (`app.ts` from `tradeState.atrTimeframe`, `syncService.ts` from the kline sync interval, `liveGridOps.ts` from `grid.evaluation_timeframe`, `csvService.ts` from the `Timeframe` column, and `TradeDetailDrawer.svelte`) writes it at creation or edit time.

`dataRepairService.scanForMissingAtr` and `repairMissingAtr` operate **fail-closed**: trades without a valid `timeframe` are skipped (and counted by `scanForBlockedAtr()` in `DataMaintenance.svelte`) rather than guessed. The global `repairTimeframe` setting is removed.

## Consequences

### What this enables

- Accurate per-trade ATR(14) calculation on each trade's actual setup timeframe.
- Safe background auto-repair (`journal.svelte.ts`) without requiring the trader to guess a global timeframe in Settings.

### What this costs

- Legacy trades created before this ADR have `timeframe: undefined` and will not receive an automatic ATR until the trader sets a timeframe in `TradeDetailDrawer.svelte` or re-imports via CSV.

### What is now forbidden

- Re-introducing a global `repairTimeframe` setting or guessing `"15m"` when `JournalEntry.timeframe` is missing or unknown.
- Leaving `atrValue` populated when `timeframe` is changed on an existing entry without clearing/recomputing it.

## Alternatives considered

- **Keep `"15m"` as a global fallback:** Rejected because it silently produces financially wrong ATR and `SL/ATR` metrics on higher-timeframe trades.
- **Derive ATR timeframe from trade duration (`selectMfeMaeInterval`):** Rejected because trade holding duration (e.g. a 4h setup stopped out in 5 minutes) does not equal the setup timeframe on which the stop loss was placed.
