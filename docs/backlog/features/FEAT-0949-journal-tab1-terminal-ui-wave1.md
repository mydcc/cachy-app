---
id: FEAT-0949
title: Consolidate Trading Journal Tab I UI/UX into a responsive terminal layout (Wave 1)
type: feature
status: done
priority: P1
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: []
---

# FEAT-0949 — Consolidate Trading Journal Tab I UI/UX into a responsive terminal layout (Wave 1)

## Problem

Trading Journal Tab I (`activeMainTab === "table"` and its shared header KPI bar) currently feels cluttered, inconsistent with the rest of Cachy's trading terminal, and breaks down on narrower viewports:

1. **Native browser controls everywhere:**
   - `JournalFilters.svelte` uses 5 native `<select>` elements (Symbol, Origin, Bot, Status, Tag) and 2 native `<input type="date">` elements side-by-side (`date-range`).
   - `JournalTable.svelte` uses a native `<select>` for `itemsPerPage` pagination.
   - `TradeDetailDrawer.svelte` uses a native `<select>` for trade `status`.
   - `JournalContent.svelte` uses native `confirm()` for `confirmDeleteTrade()` instead of `ConfirmActionModal.svelte`, and native `<input type="checkbox">` for column visibility toggles.
2. **Broken responsiveness & missing labels on narrower windows:**
   - `JournalFilters.svelte` hardcodes `grid-template-columns: 1fr 0.8fr 0.8fr 1fr 1.3fr auto` at `@media (min-width: 1024px)` even though `.filter-controls` can contain up to 8 items (when `botOptions` and `availableTags` are present). This causes awkward wrapping and squeezes dropdowns and the 2-input `date-range` into narrow columns where native `<select>` text truncates and loses readability.
   - None of the filter dropdowns have visible field labels, so on narrower screens or when cleared, the control's purpose is unclear.
   - The date range filter (`input[type="date"] -> input[type="date"]`) and quick-date presets (`quickToday`, `quickWeek`, etc.) are disconnected across two rows without an active-range indicator.
   - `JournalContent.svelte` renders emoji icons (`📋`, `📊`, `🔬`, `🤖`, `🔀`, `🔍`) instead of the app's `Icon`/`CachyIcon` terminal iconography.
3. **Overwhelming default table density:**
   - `JournalContent.svelte` initializes `columnVisibility` with **all 24 columns enabled by default**, even though a `standard` preset already exists in `applyColumnPreset("standard")`.
4. **Data Maintenance hidden in Settings:**
   - `DataMaintenance.svelte` (scan & repair for missing ATR, MFE/MAE, invalid symbols) is buried under *Settings → System → Data & Backup* (`SystemTab.svelte`), invisible from the Journal where traders actually see the missing values.

## Proposal

1. **Replace native controls with Cachy primitives:**
   - Replace all `<select>` controls in `JournalFilters.svelte`, `JournalTable.svelte`, and `TradeDetailDrawer.svelte` with `SelectDropdown.svelte` (or a compact terminal variant) with explicit, persistent labels/prefixes so controls stay readable at every width.
   - Replace `confirm()` in `JournalContent.svelte` (`confirmDeleteTrade`) with `ConfirmActionModal.svelte` showing trade facts (symbol, side, PnL, date).
   - Redesign the date-range filter into a cohesive terminal control: grouped Start/End inputs with clear labels, active quick-preset highlight, and responsive wrapping (`flex-wrap` / `auto-fill` grid with sensible `minmax` bounds instead of hardcoded 6-column `1fr 0.8fr...`).
2. **Terminal visual hierarchy & sane defaults:**
   - Default `columnVisibility` in `JournalContent.svelte` to the `standard` preset (persisted in `localStorage` if customized), keeping `compact`, `fees`, and `all` one click away.
   - Replace raw emojis in tabs, mode switch, and action buttons with `Icon` / `CachyIcon` components.
   - Add a clear empty state / filter-reset CTA when `processedTrades.length === 0`.
3. **Surface Data Maintenance directly in Tab I:**
   - Expose a compact Data Maintenance status/action trigger in the Tab I toolbar (e.g., badge showing repairable trade count when issues exist, opening a dedicated `ModalFrame` or inline drawer) instead of forcing users into *Settings → System → Data & Backup*.
   - Keep `SystemTab.svelte` working (or link/share the same component) without duplicating logic.

## Acceptance criteria

- [ ] Zero native `<select>` elements or `window.confirm()` calls remain in Tab I (`JournalContent.svelte`, `JournalFilters.svelte`, `JournalTable.svelte`, `TradeDetailDrawer.svelte`)
- [ ] On medium/narrow viewports (e.g. 768px–1280px), all filter dropdowns retain visible labels/text without clipping or overlapping
- [ ] Date-range filter and quick-date presets form one cohesive, responsive control with active-preset feedback
- [ ] Default `columnVisibility` starts on the `standard` preset rather than all 24 columns
- [ ] Data Maintenance (scan & repair) is directly accessible from Tab I
- [ ] Existing component tests pass and new component tests cover filter responsiveness/labels and `ConfirmActionModal` deletion flow

## Out of scope

- Calculation formulas, `0`-value fixes, and `dataRepairService` timeframe logic (tracked in `BUG-0949`)
- CSV import/export changes (tracked in `BUG-0950`)
- Other Journal tabs (`overview`, `deepDive`, `bots`)

## Links

- `src/components/shared/JournalContent.svelte`
- `src/components/shared/journal/JournalFilters.svelte`
- `src/components/shared/journal/JournalTable.svelte`
- `src/components/shared/journal/TradeDetailDrawer.svelte`
- `src/components/shared/JournalEntryTags.svelte`
- `src/components/settings/DataMaintenance.svelte`
- `src/components/shared/SelectDropdown.svelte`
- `src/components/shared/ConfirmActionModal.svelte`

## Follow-up (PR #4950)

- Compacted the Tab I filter bar into a single-row toolbar with `Period` and `Filters` popovers, and replaced the manual Tab I Data Maintenance modal trigger with sequential background auto-repair on journal load (`src/stores/journal.svelte.ts`).

