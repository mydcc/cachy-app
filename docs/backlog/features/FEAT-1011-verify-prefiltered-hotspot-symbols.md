---
id: FEAT-1011
title: Verify the 11 pre-filtered hotspot symbols individually
type: feature
status: done
shipped: unreleased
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
symbol in this item (trivial / test-only / generic-inflated). No code change
in this item.

## Results (2026-12-21, per-symbol source reads)

Test-path symbols (6) — all trivial test stubs/helpers, no production code:

- `backupService.test.ts::length@44` (44-46): storage mock getter `Object.keys(store).length`.
- `LiveGridConfirm.component.test.ts::click` (108-111): `querySelector(...).click()` + `flushSync()` helper.
- `indicatorConditions.integration.test.ts::gt` (254): `(a, b) => a > b`.
- `omsService.test.ts::push` (333-336): helper wrapping `omsService.updatePosition(...)`.
- `liveGridOmsBook.test.ts::push@141` (141, single line): stub `listeners.forEach((fn) => fn(order))`.
- `BotsList.component.test.ts::click` (1412-1415): `querySelector(...).click()` + `flushSync()` helper.

Production generic names (5) — counts from Gortex `relations(operation:"callers")`
on 2026-12-21, shown edges only: `N / M` = N edges / M distinct caller nodes
among returned edges. Node lists cap at total=50, so M can undercount (50 means
≥50, truncated). `ast_resolved` over-matches generic names within a language
(upper bound on real callers) but can undercount cross-language/WASM
constructors — see `AlertEngine.new` below. `relations(operation:"usages")`
returns different totals; do not mix the two operations.

- `AlertEngine.new` (alert_engine.rs 51-56): empty `Vec`/`HashMap` constructor. Verified call sites in source: `alert_exports.rs:16` and `rule/legacy.rs:187` (production), `alert_engine_tests.rs:26,50,67` (tests) — 5 real callers. `relations callers` showed 0 ast_resolved / 120 text_matched (≥50 distinct, truncated): a cross-language undercount, not absence of callers. Trivial body; fan-in small but real, mostly name inflation.
- `MemoryCache.clear` (cache.ts 146-149): `this.cache.clear()`. ast_resolved 3 edges / 3 distinct (incl. self-edge at line 147 from `this.cache.clear()`; real callers: `cache.test.ts`, `klineCache.ts::clearKlineCache`), text_matched 81 / 47. Trivial.
- `FavoritesManager.has` (favorites.svelte.ts 125-129): empty-symbol guard + legacy-suffix-normalised `some(...)`. ast_resolved 1 / 1 (sole caller `FavoritesManager.toggleFavorite`), text_matched 56 / 46. Small intentional predicate, body simple, name-inflated fan-in.
- `DBService.delete` (dbService.ts 101-111): IndexedDB `readwrite` delete wrapper with `onsuccess`/`onerror`, mirror of `get`. ast_resolved 1 / 1 is a self-edge (`store.delete(key)` at line 106 name-resolves to this method) — zero external ast callers shown; text_matched 46 / 35. Trivial wrapper.
- `JournalManager.set` (journal.svelte.ts 793-806): fail-closed hydration guard (refuses pre-hydration replace), shallow array copy (`[...entries]`), dirty flags, `scheduleSave()`. callers: ast_resolved 25 / 15, text_matched 72 / 32; `usages` confirms the ast callers are `JournalManager` methods plus journal tests/benchmark (15 distinct). Intentional safety guard; no defect identified in the body read — callers not audited (rejection is signaled by `false` + `console.warn`).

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

- None. Verification complete; no follow-up item needed.

## Links

- FEAT-1010 (filter + W0 fixtures this item verifies)
- `scripts/audit-filter.mjs`
