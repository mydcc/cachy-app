---
id: BUG-0950
title: Journal Tab I KPIs and table show unexplained 0 / 0.0R values and miscalculate losses and R-multiples (Wave 2)
type: bug
status: done
priority: P0
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: []
---

# BUG-0950 — Journal Tab I KPIs and table show unexplained 0 / 0.0R values and miscalculate losses and R-multiples (Wave 2)

## Symptom

1. In the Journal header bar (`JournalStatistics` `minimal` mode) and Overview KPIs, **Average R:R** frequently displays `0.0R` (and Win Rate `0%`, Profit Factor `0.0`, Max DD `-0 USDT`) even when closed trades exist in the table.
2. When there are 0 closed trades (or only trades with `status === "Closed"`), KPIs show `0` instead of `—` (not applicable / no data), making it impossible for traders to tell "zero result" apart from "missing data".
3. In `JournalTable.svelte`, `totalFees` renders `-0.00` when zero, `fundingFee` renders `0.00` when `undefined`, and grouped symbol rows (`groupBySymbol`) always show `0.00R` and `-0.00` fees.
4. In `DataMaintenance.svelte` / `dataRepairService.ts`, users must pick a single global `repairTimeframe` (e.g. `15m` or `1h`) for ATR repair across all journal trades, even though trades come from different timeframes and venues; `scanForMissingAtr()` also ignores `status === "Closed"` trades and repair is never triggered automatically.

## Evidence

**Derived** from inspecting the calculation and rendering pipeline:

1. **`avgRMultiple` ignores `stopLossPrice`, `totalRR`, and `atrValue`, and hardcodes `-1` for losses (`src/lib/calculators/stats.ts:199-211, 243`):**
   - `calculatePerformanceStats` only increments `tradesWithRisk` when `trade.riskAmount > 0`. Exchange-synced trades (Bitunix/Bitget) and many paper/bot trades lack `riskAmount`, so `tradesWithRisk === 0` and `avgRMultiple` returns `new Decimal(0)` → `0.0R` in the header (`JournalContent.svelte:704`, `JournalStatistics.svelte:96`).
   - Meanwhile `JournalTable.svelte:246-277` and `TradeDetailDrawer.svelte:132-161` compute per-trade R using a 4-step fallback (`totalRR` → `pnl / riskAmount` → `gainDist / |entry - sl|` → `gainDist / (1.5 * atr)`), so the table shows `R` values while the header shows `0.0R`.
   - For losing trades that *do* have `riskAmount`, `stats.ts:205-207` hardcodes `const rMultiple = isWin ? pnl.div(riskVal) : new Decimal(-1)`, ignoring actual realized loss vs. risk (e.g. `-0.5R` early exit or `-2.0R` slippage).
2. **`calculatePerformanceStats` uses `trade.riskAmount` for `totalLoss` instead of realized PnL (`src/lib/calculators/stats.ts:170-178`):**
   - `calculateJournalStats` (`stats.ts:84`) sums `pnl.abs()` for `totalLossPnl`, whereas `calculatePerformanceStats` (`stats.ts:173-176`) sums `trade.riskAmount || 0` for `totalLoss`. When `riskAmount` is missing, `totalLoss === 0`, causing `profitFactor` to become `Infinity` (rendered literally as `"Infinity"` in `JournalStatistics.svelte:80, 144`) and distorting `avgLossOnly`, `winLossRatio`, and `expectancy`.
3. **`status === "Closed"` trades are excluded from both stats functions (`src/lib/calculators/stats.ts:68, 117`):**
   - Both `calculateJournalStats` and `calculatePerformanceStats` filter `t.status === "Won" || t.status === "Lost"`, silently dropping `"Closed"` trades.
4. **Grouped rows hardcode zero (`src/components/shared/JournalContent.svelte:616-617`):**
   - `groupedTrades` sets `totalRR: new Decimal(0)` and `totalFees: new Decimal(0)` instead of aggregating them from `trades`.
5. **Missing vs. zero display ambiguity (`JournalStatistics.svelte:55-106`, `JournalTable.svelte:620, 625`):**
   - `JournalContent.svelte:697-705` coerces `null` `filteredPerformance` fields to `0`; `JournalTable.svelte:625` renders `"0.00"` when `fundingFee` is `undefined`.
6. **Global `repairTimeframe` in `dataRepairService.ts:228` and `scanForMissingAtr:194`:**
   - `repairMissingAtr()` applies one global `settingsState.repairTimeframe || "15m"` to every trade regardless of trade duration/timeframe, and `scanForMissingAtr()` skips `status === "Closed"`.

## Cause

Multiple independent R-multiple and PnL/loss formulas evolved across `stats.ts`, `JournalTable.svelte`, and `TradeDetailDrawer.svelte` without a shared helper or null-vs-zero semantics. Data provenance gaps from exchange sync (`riskAmount`, `atrValue`, `stopLossPrice`) were masked by `|| 0` fallbacks.

## Fix

1. Extract a single canonical `calculateTradeRMultiple(trade)` helper used consistently by `stats.ts`, `JournalTable.svelte`, and `TradeDetailDrawer.svelte`, using realized `pnl / riskAmount` (including actual negative R on losses, not hardcoded `-1`), falling back to `|entry - sl|` and `totalRR` (and optionally `1.5 * atr` clearly marked/documented).
2. Fix `calculatePerformanceStats` to compute `totalLoss` from realized `pnl.abs()` (matching `calculateJournalStats`), include `status === "Closed"` closed trades, and return `null` for metrics without a valid denominator (e.g. `avgRMultiple: null` when `tradesWithRisk === 0`, `profitFactor: null` or capped display when `totalLoss === 0`).
3. Render `—` instead of `0.0R`, `0%`, `0.0`, `-0.00`, or `0.00` whenever the underlying metric is `null` / `undefined` / has no closed trades or no risk basis.
4. Aggregate `totalFees` and weighted/average `totalRR` in `groupedTrades` (`JournalContent.svelte:601-621`).
5. Review `dataRepairService.ts`: use per-trade timeframe when present (or derive an appropriate candle interval from trade duration for MFE/MAE, keeping `15m` only as a clearly explained ATR fallback), include `status === "Closed"` in scans, and auto-run lightweight repair or prompt after sync/import.

## Acceptance criteria

- [ ] Tests reproduce the `0.0R` / hardcoded `-1R` / `riskAmount`-as-`totalLoss` / `Infinity` Profit Factor / `"Closed"`-exclusion defects and fail before the fix
- [ ] All tests pass with the fix; `JournalStatistics`, `JournalTable`, and `TradeDetailDrawer` agree on R-multiple and PnL/loss numbers
- [ ] Metrics without valid input (e.g. no closed trades, no SL/risk for R) display `—` instead of `0` / `0.0R` / `Infinity`
- [ ] `groupedTrades` displays real aggregated fees and R:R
- [ ] `dataRepairService` handles `"Closed"` trades and does not require a confusing global timeframe setting to produce accurate MFE/MAE

## Out of scope

- Tab I UI/UX layout & native control replacement (`FEAT-0948`)
- CSV import/export (`BUG-0950`)
- Other Journal tabs (`overview`, `deepDive`, `bots`)

## Links

- `src/lib/calculators/stats.ts`
- `src/components/shared/JournalContent.svelte`
- `src/components/shared/journal/JournalStatistics.svelte`
- `src/components/shared/journal/JournalTable.svelte`
- `src/components/shared/journal/TradeDetailDrawer.svelte`
- `src/services/dataRepairService.ts`
- `src/components/settings/DataMaintenance.svelte`

## Follow-up (PR #4950 / ADR-0034)

- Replaced the global `repairTimeframe` fallback with per-trade `JournalEntry.timeframe` (fail-closed in `dataRepairService.ts`, populated at trade creation/sync/bot/CSV/drawer, and surfaced via `scanForBlockedAtr()` in `DataMaintenance.svelte`).

