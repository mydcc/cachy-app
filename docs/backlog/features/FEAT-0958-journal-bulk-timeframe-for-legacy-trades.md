---
id: FEAT-0958
title: Add fail-closed bulk timeframe assignment for legacy journal trades in Tab I
type: feature
status: specced
priority: P1
milestone: none
editions: [community, pro, private]
area: ui
data_class: A
adr: ADR-0034
depends_on: []
---

# FEAT-0958 — Add fail-closed bulk timeframe assignment for legacy journal trades in Tab I

## Problem

Under `ADR-0034`, new trades record their `timeframe` automatically at creation/sync/import, and `dataRepairService.repairMissingAtr` operates fail-closed (never guessing a global 15m fallback). Traders with dozens or hundreds of legacy trades created before `ADR-0034` currently have to open `TradeDetailDrawer.svelte` one trade at a time to assign a `timeframe` and compute ATR.

## Proposal

1. **Multi-select in Tab I (`src/components/shared/journal/JournalTable.svelte`, `src/components/shared/JournalContent.svelte`):**
   - Add row selection checkboxes in `JournalTable.svelte` (with `stopPropagation()` so checkbox clicks do not open the detail drawer) and a select-all-visible header checkbox.
   - Define explicit `groupBySymbol` behavior: either select/deselect all child entries of a group row cleanly or restrict selection to ungrouped rows with clear UI state.
   - Automatically prune/clear `selectedIds` whenever active filters, search query, or trade mode (Live/Paper) change so hidden trades can never be mutated accidentally.
2. **Fail-closed bulk timeframe action bar (`src/components/shared/JournalContent.svelte`):**
   - When `selectedIds.size > 0`, show a compact bulk action bar above the table with a `SelectDropdown` (`1m`–`1d`) and an Apply action.
   - **Protect existing money/risk metrics by default:** Only populate entries where `timeframe` is currently missing (`!trade.timeframe`). Overwriting already-labeled trades (which clears their existing `atrValue`) requires an explicit opt-in checkbox and displays exact counts ("X without timeframe, Y already set").
   - Distinguish/exclude paper trades (`isPaper: true`) and open trades from the ATR-repairable count so users are not misled about what will be repaired.
3. **Atomic batch update (`src/stores/journal.svelte.ts`):**
   - Add `patchEntries(patches: Array<{ id: string | number; partial: Partial<JournalEntry> }>)` to `JournalManager` so bulk updates mutate `entries` once and schedule a single debounced save instead of triggering N× recomputations of all 29 `$derived` metrics.
   - Trigger one `dataRepairService.repairMissingAtr(() => {})` pass after the batch write.

## Acceptance criteria

- [ ] Selecting multiple legacy trades without `timeframe` and applying `1h` sets `timeframe: "1h"`, clears `atrValue`, and triggers a single ATR repair pass
- [ ] By default, already-labeled trades in the selection keep their existing `timeframe` and `atrValue` untouched unless the user explicitly enables overwrite
- [ ] Changing filters, search query, or Live/Paper trade mode prunes/clears hidden selections so unseen trades are never mutated
- [ ] `JournalManager.patchEntries()` applies all patches in a single store mutation and single `scheduleSave()` call
- [ ] All new UI labels exist in both `src/locales/locales/en.json` and `src/locales/locales/de.json`

## Out of scope

- Re-introducing a global `repairTimeframe` fallback setting (forbidden by `ADR-0034`).
- Bulk deletion or bulk PnL/price editing.

## Open questions

- Should `groupBySymbol` group rows toggle all their child trade IDs, or disable bulk selection while grouped? (Decide before moving to `ready`.)

## Links

- `docs/adr/0034-every-journal-entry-carries-its-own-timeframe.md`
- `src/components/shared/journal/JournalTable.svelte`
- `src/components/shared/JournalContent.svelte`
- `src/stores/journal.svelte.ts`
- `src/services/dataRepairService.ts`
