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

`JournalContent.svelte` and its child views compute dozens of `$derived` KPI, chart, and breakdown metrics over `journalState.entries`. Even after switching `JournalManager.entries` to `$state.raw` (`FEAT-0959`), every background mutation (such as live grid-bot fills or background ATR/MFE repairs) invalidates and recomputes derivations for tabs the trader is not currently viewing (Overview, Table, Deep Dive). On journals with 5,000–20,000+ entries, this creates unnecessary main-thread work.

## Proposal

- Gate heavy tab-specific `$derived` analytics and chart aggregations so only the currently active journal tab (and safety-critical summaries if visible) evaluates against the full filtered entry list.
- Avoid recomputing hidden-tab breakdowns on every store version bump; compute them lazily when the user switches to that tab.
- Keep `JournalTable` pagination, bulk selection, and RMS daily-loss calculations unaffected.

## Acceptance criteria

- [ ] While Tab I (Table) is active, background journal mutations (`patchEntries` / `addEntry`) do not recompute Overview or Deep Dive chart aggregations until those tabs are selected.
- [ ] Switching to Overview or Deep Dive immediately renders up-to-date metrics matching the full journal and active filters.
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
