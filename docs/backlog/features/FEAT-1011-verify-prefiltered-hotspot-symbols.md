---
id: FEAT-1011
title: Verify the 11 pre-filtered hotspot symbols individually
type: feature
status: ready
priority: P3
milestone: none
editions: [community, pro, private]
area: repo
data_class: none
adr: none
depends_on: [FEAT-1010]
---

# FEAT-1011 — Verify the 11 pre-filtered hotspot symbols individually

## Problem

FEAT-1010 pre-filters 17 of 20 W0 hotspot rows by test path or generic name
without an individual source read. Acting on that classification alone would
repeat the sloppy-error risk the filter exists to remove: a generic name can
still be genuinely central (`set`, `has`, `clear`), and a test-path row can
hide a production-relevant helper. 9 of 20 rows were read individually during
W0; these 11 were not:

- `src/services/backupService.test.ts::length@44`
- `src/components/alerts/bots/LiveGridConfirm.component.test.ts::click`
- `src/services/alertEngine/indicatorConditions.integration.test.ts::gt`
- `technicals-wasm/src/alert_engine.rs::AlertEngine.new`
- `src/lib/server/cache.ts::MemoryCache.clear`
- `src/stores/favorites.svelte.ts::FavoritesManager.has`
- `src/services/dbService.ts::DBService.delete`
- `src/stores/journal.svelte.ts::JournalManager.set`
- `src/services/omsService.test.ts::push`
- `src/services/alertEngine/liveGridOmsBook.test.ts::push@141`
- `src/components/shared/BotsList.component.test.ts::click`

## Proposal

Per symbol: read the source body via Gortex `read`, and for the five
production generic names (new/clear/has/delete/set) also count `ast_resolved`
vs `text_matched` callers via `relations`. Record one verdict line per
symbol in this item (trivial / test-only / genuinely central). No code change
in this item.

## Acceptance criteria

- [ ] Each of the 11 symbols has a recorded verdict with file + line range.
- [ ] For new/clear/has/delete/set: ast-resolved caller count recorded.
- [ ] Any symbol not fitting trivial/test-only/generic-inflated gets its own
      follow-up item before any change.

## Out of scope

- Refactoring or renaming any hotspot symbol.
- Re-running the full health/hotspots audit.

## Open questions

- None blocking. Implementation only on explicit human instruction (ready).

## Links

- FEAT-1010 (filter + W0 fixtures this item verifies)
- `scripts/audit-filter.mjs`
