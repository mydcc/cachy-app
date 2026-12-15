---
id: FEAT-0965
title: Scope journal analytics derivations to the active tab to avoid fan-out on large journals
type: feature
status: specced
priority: P2
milestone: none
editions: [community, pro, private]
area: journal
data_class: A
adr: ADR-0036
depends_on: []
---

# FEAT-0965 — Scope journal analytics derivations to the active tab to avoid fan-out on large journals

## Problem

While inactive tab child components (`JournalStatistics`, `JournalCharts`, `JournalDeepDive`, `JournalBotCards`) are conditionally unmounted behind `{#if activeMainTab === ...}` in `JournalContent.svelte`, parent-level `$derived` chains and reactive effects still run on every background journal mutation (`patchEntries`, `addEntry`) or live market tick: the `filteredPerformance` → `filteredJournal` → `performanceData` / `qualityData` pipeline (consumed by the always-visible header stats), `processedTrades`, the bulk-selection `$effect` reading `processedTrades` even when no rows are selected, `botOptions` coupled to live-ticking `gridMarks`, and O(N²) symbol grouping in `groupedTrades`. On journals with 5,000–20,000+ entries, this creates unnecessary main-thread work while viewing Tab I (Table).

## Proposal

- Gate parent-level `$derived` analytics (`performanceData`, `qualityData`) and header-summary derivations so Overview-only metrics do not recompute on every background mutation while Tab I (Table) is active.
- Decouple `botOptions` from live-ticking `gridMarks`, guard the selection `$effect` so it skips `processedTrades` when selection is empty, and replace O(N²) symbol grouping in `groupedTrades` with an O(N) pass.
- Keep `JournalTable` pagination, bulk selection, and RMS daily-loss calculations unaffected.

## Acceptance criteria

- [ ] While Tab I (Table) is active, background journal mutations (`patchEntries` / `addEntry`) or live `gridMarks` ticks do not recompute Overview-only `performanceData` / `qualityData` pipelines or `botOptions`, and the selection `$effect` does not scan `processedTrades` when no rows are selected.
- [ ] Switching to Overview, Deep Dive, or Bots immediately renders up-to-date metrics matching the full journal and active filters.
- [ ] Existing `JournalContent` component tests and scale benchmarks pass without regressions.

## Out of scope

- Moving analytics calculations into a Web Worker (can be evaluated separately if lazy tab evaluation is insufficient).
- Altering any KPI formula, decimal precision, or filter semantics.

## Open questions

- None; ready for implementation planning when scheduled.

## Links

- `src/components/shared/JournalContent.svelte`
- `src/stores/journal.svelte.ts`
- [`ADR-0036`](../../adr/0036-journal-indexeddb-persistence-and-sync-wal.md)
- [`FEAT-0959`](FEAT-0959-journal-indexeddb-storage-scaling.md)
