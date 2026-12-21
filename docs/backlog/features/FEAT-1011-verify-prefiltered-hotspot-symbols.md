---
id: FEAT-1011
title: Verify the 11 pre-filtered hotspot symbols individually
type: feature
status: done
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

## Results (2026-12-21, per-symbol source reads)

Test-path symbols (6) — all trivial test stubs/helpers, no production code:

- `backupService.test.ts::length@44` (44-46): storage mock getter `Object.keys(store).length`.
- `LiveGridConfirm.component.test.ts::click` (108-111): `querySelector(...).click()` + `flushSync()` helper.
- `indicatorConditions.integration.test.ts::gt` (254): `(a, b) => a > b`.
- `omsService.test.ts::push` (333-336): helper wrapping `omsService.updatePosition(...)`.
- `liveGridOmsBook.test.ts::push@141`: stub `listeners.forEach((fn) => fn(order))`.
- `BotsList.component.test.ts::click` (1412-1415): `querySelector(...).click()` + `flushSync()` helper.

Production generic names (5) — caller counts are the shown `relations` edges;
node lists truncate at total=50, and `ast_resolved` itself resolves by name
(unrelated `.set(...)` receivers included), so ast counts are upper bounds:

- `AlertEngine.new` (alert_engine.rs 51-56): empty `Vec`/`HashMap` constructor. Shown edges: 0 ast_resolved, 120 text_matched (50 distinct). Trivial; fan-in is name inflation.
- `MemoryCache.clear` (cache.ts 146-149): `this.cache.clear()`. ast_resolved 3 edges / 3 distinct, text_matched 81 / 47. Trivial.
- `FavoritesManager.has` (favorites.svelte.ts 125-129): empty-field guard + legacy-suffix-normalised `some(...)`. ast_resolved 1 / 1, text_matched 56 / 46. Small intentional predicate; genuinely central as a store read, body simple.
- `DBService.delete` (dbService.ts 101-111): IndexedDB `readwrite` delete wrapper with `onsuccess`/`onerror`, mirror of `get`. ast_resolved 1 / 1, text_matched 46 / 35. Trivial wrapper.
- `JournalManager.set` (journal.svelte.ts 793-806): fail-closed hydration guard (refuses pre-hydration replace), entry copy, dirty flags, `scheduleSave()`. ast_resolved 25 / 15, text_matched 72 / 32 — ast_resolved includes unrelated `.set` receivers (background engines/workers), so it is an upper bound, not a caller proof. Intentional safety guard, no defect seen.

No symbol needed a follow-up item; no production change is proposed.
## Acceptance criteria

- [x] Each of the 11 symbols has a recorded verdict with file + line range.
- [x] For new/clear/has/delete/set: ast-resolved caller count recorded.
- [x] Any symbol not fitting trivial/test-only/generic-inflated gets its own
      follow-up item before any change. (None did.)

## Out of scope

- Refactoring or renaming any hotspot symbol.
- Re-running the full health/hotspots audit.

## Open questions

- None blocking. Implementation only on explicit human instruction (ready).

## Links

- FEAT-1010 (filter + W0 fixtures this item verifies)
- `scripts/audit-filter.mjs`
