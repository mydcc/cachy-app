---
id: FEAT-0957
title: Defer journal network repairs to first Journal open and surface repair diagnostics in the drawer
type: feature
status: done
priority: P1
milestone: none
editions: [community, pro, private]
area: journal
data_class: A
adr: ADR-0034
depends_on: []
---

# FEAT-0957 — Defer journal network repairs to first Journal open and surface repair diagnostics in the drawer

## Problem

1. **Unnecessary boot-time network traffic:** `JournalManager.load()` (`src/stores/journal.svelte.ts`) starts background ATR and MFE/MAE kline fetches on every app boot, even when the trader never opens the Journal window during that session.
2. **Stale 24h cooldown after user edits:** When a trade fails repair (e.g. missing `exitDate` or wrong symbol) it enters the 24h cooldown map (`cachy_repair_cooldown_v1`). If the trader subsequently fixes `timeframe`, `symbol`, `entryDate`, or `exitDate` in `TradeDetailDrawer.svelte`, the stale cooldown still suppresses background repair for 24 hours, and `deleteEntry()` / `clear()` leave orphaned IDs behind.
3. **Opaque `—` values and oversized single-edit repairs:** When ATR or MFE/MAE is unavailable for a trade, `TradeDetailDrawer.svelte` shows only `—` with no explanation. Changing `timeframe` in the drawer currently triggers `repairMissingAtr()` across the entire journal rather than targeting only the edited trade, and provides no loading or error state.

## Proposal

1. **Defer background repair (`src/stores/journal.svelte.ts`, `src/components/shared/JournalContent.svelte`):**
   - Defer background repair (`repairSymbols`, `repairMissingAtr`, `repairMfeMae`) to `journalState.ensureBackgroundRepair()` triggered on first `JournalContent` mount (via `requestIdleCallback(..., { timeout: 4000 })` / `setTimeout(..., 0)`), guarded once per session so app boot never mutates Class A journal data when the Journal is not opened.
   - Update `src/stores/journal_atrRepair.test.ts` (`BUG-0852`) to verify unhandled-rejection safety on `ensureBackgroundRepair()`.
2. **Cooldown lifecycle hygiene (`src/services/dataRepairService.ts`, `src/stores/journal.svelte.ts`):**
   - Store structured cooldown entries `{ ts, reason: "no-klines" | "api-error" | "truncated-window" }`.
   - Clear cooldown entries whenever a trade's `timeframe`, `symbol`, `entryDate`, or `exitDate` changes, when `deleteEntry(id)` runs, or when `clear()` runs.
3. **Truthful Drawer diagnostics and single-trade ATR repair (`src/services/dataRepairService.ts`, `src/components/shared/journal/TradeDetailDrawer.svelte`):**
   - Add `getRepairDiagnostic(trade)` that evaluates current trade facts **first** (`isPaper`, open status, missing `timeframe`, missing/invalid `exitDate`) and falls back to the stored failure reason only when all prerequisites are present.
   - Add `repairTradeAtr(tradeId)` so editing `timeframe` in `TradeDetailDrawer.svelte` fetches klines only for that single entry and shows localized loading/error feedback in the drawer.

## Acceptance criteria

- [x] App boot (`new JournalManager()`) does not trigger network kline fetches (`repairMissingAtr` / `repairMfeMae`) until `ensureBackgroundRepair()` is called on Journal mount
- [x] `ensureBackgroundRepair()` remains single-flight per session and catches all rejections (`BUG-0852` contract preserved)
- [x] Editing `timeframe`, `symbol`, `entryDate`, or `exitDate` — or deleting/clearing trades — clears the corresponding entry from `cachy_repair_cooldown_v1`
- [x] `getRepairDiagnostic(trade)` checks live trade state (`isPaper`, open, missing timeframe, missing exitDate) before reading cooldown reasons
- [x] Changing `timeframe` in `TradeDetailDrawer.svelte` repairs only that single trade via `repairTradeAtr(tradeId)` and displays localized status/diagnostic text in both `en.json` and `de.json`

## Out of scope

- Multi-select bulk timeframe editing for legacy trades (tracked in `FEAT-0958`).
- Journal storage migration from `localStorage` to IndexedDB (tracked in `FEAT-0959`).

## Open questions

- None; ready for implementation once prioritized.

## Links

- `docs/adr/0034-every-journal-entry-carries-its-own-timeframe.md`
- `src/stores/journal.svelte.ts`
- `src/stores/journal_atrRepair.test.ts`
- `src/services/dataRepairService.ts`
- `src/components/shared/JournalContent.svelte`
- `src/components/shared/journal/TradeDetailDrawer.svelte`
