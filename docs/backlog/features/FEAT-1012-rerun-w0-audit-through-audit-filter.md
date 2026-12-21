---
id: FEAT-1012
title: Re-run the W0 audit through audit-filter on current develop
type: feature
status: done
shipped: unreleased
priority: P3
milestone: none
editions: [community, pro, private]
area: repo
data_class: none
adr: none
depends_on: [FEAT-1010, FEAT-1011]
assignee: opencode
---

# FEAT-1012 — Re-run the W0 audit through audit-filter on current develop

Branch: `docs/feat-1012-reaudit-with-filter` (session worktree `reaudit`).
Human instruction: explicit ("ok" to the proposed re-audit step, 2026-12-21).

## Problem

FEAT-1011 verified the W0 pre-filtered rows on the 2026-12-21 graph, and
FEAT-1010's filter counts are pinned by fixtures from that same day. Nothing
proves the filter still reproduces those counts on live `analyze` output, or
detects drift since W0. Acting on the stale W0 lists would repeat exactly the
risk the filter exists to remove.

## Proposal

Re-run `analyze` (health, hotspots, cycles, dead_code, clones) on develop
`4aefe1a8`, save the output, run `scripts/audit-filter.mjs` over it, and
source-read only the `review_required` survivors (dead_code findings are read
individually regardless). Record counts, drift vs W0, and one verdict per
survivor in this item. No production change in this item; a genuine defect
gets its own follow-up item before any change.

## Results (2026-12-21, develop `4aefe1a8`, fresh `analyze` + filter CLI)

Raw vs filtered counts — identical to the W0 fixture expectations:

| kind | raw | review_required | pre_filtered |
| --- | --- | --- | --- |
| health (worst 5 shown) | 5 | 0 | 5 (generic_name 5, test_path 3) |
| hotspots | 20 | 3 | 17 (generic_name 17, test_path 9) |
| cycles | 16 | 7 | 9 (generic_name 8, test_node 4) |
| dead_code | 2 | 0 | 2 (test_path 2; also read individually below) |
| clones | 0 clusters, 0 pairs | — | — |

Health drift vs W0: symbol_count 12,873 → 12,889 (+16), mean 70.4 / grade B
unchanged; grade counts A 4385 / B 2650 / C 2576 / D 1763 / F 1515
(deltas +2/+3/+4/+6/+1). Worst 5 identical to W0: `toString` (formal test,
score 0.8), `push` (volumeScale), `now` (test), `find` (test), `get`
(dbService).

Hotspot drift: the same 20 rows in the same order as the W0 fixture
(`audit_filter.test.ts`); the same 3 survivors — `SafeLocalStorage.setItem`
(score 42.67, fan_in 495), `OrderGate.verify` (36.04, 417), `saveGrid`
(25.26, 292).

Cycle drift: counts unchanged and the same 7 survivor families, but node
sets expanded vs the W0 fixtures — bitunixWs/bitgetWs grew from 2 to 4 nodes
(probe/error handlers included), the gridRuntime survivor pair
(`reconcileGrid`/`reconcileGridUnlocked`) is now a 4-node `stopGrid` cycle,
and the pre-filtered paperExchange cycle is now a 6-node cross-community
cycle. All verdicts below are fresh reads of today's nodes, not carried-over
fixture shapes.

Survivor verdicts:

- `SafeLocalStorage.setItem` (`storageWrapper.ts:70-93`): browser guard,
  `try`/`catch` with quota handling, boolean result. Central storage write,
  intentional.
- `OrderGate.verify` (`orderGate.ts:966-992`): fail-closed `??` chain of
  checks (kill switch → … → confirmation) returning the first refusal plus
  the `checked` audit list. Intentional safety gate; no defect identified in
  the body read, and no change proposed.
- `saveGrid` (`gridStore.ts:237-246`): Rust-core validation, upsert by `id`,
  raw write, change emission. Intentional persistence entry point.
- RateLimiter cycle (`rateLimiter.ts:67-79` ↔ `:53-65`): `processQueue`
  calls `scheduleRefill`, which arms a guarded `setTimeout`. Timer-mediated
  refill loop, intentional.
- GridRuntime cycle (`gridRuntime.ts:2162-2173` → `:2175-2312` → `:969-993`
  → `:3405-3444`): `runSelfMutation` defers `reconcileAllGrids` via
  `queueMicrotask`, which re-enters `stopGrid`. Deferred self-mutation,
  intentional.
- evaluate cycle (`evaluate.rs:861-975` ↔ `:983-1017`): `eval` dispatches
  `Condition::Group` to `eval_group`, which recurses via `eval`. Structural
  recursion over the nested condition tree.
- bitunixWs cycle (`bitunixWs.ts:781-845`, `:586-701`, `:1601-1634`,
  `:703-771`): `setTimeout`-armed reconnect with a pre-schedule budget check
  (12th attempt queues no backoff timer) and exhausted-probe re-arming.
  Timer state machine, intentional.
- bitgetWs cycle (`bitgetWs.ts:585-635`, `:320-533`, `:652-661`,
  `:535-575`): same shape — watchdog `setTimeout`, budget-checked
  `scheduleReconnect`. Intentional.
- ruleSentence cycle (`ruleSentence.ts:315-338` ↔ `:252-313`): `formatGroup`
  renders children via `formatCondition` and vice versa. Structural recursion
  over the rule tree.
- MarketAnalyst cycle (`marketAnalyst.ts:460-469` ↔ `:181-436`):
  `scheduleNext` arms `setTimeout` → `processNext` → `scheduleNext`.
  Timer loop, intentional.

dead_code re-verified individually (both unchanged false alarms):

- `tpslNormalize.typecheck.ts:44-91`: `@ts-expect-error` brand-boundary
  assertions, closed by `void _verifyVenueOrderIdBoundary;`. Typecheck-only.
- `news_slice.bench.ts:21`: `vi.mock` property invoked through the mocked
  i18n consumer. Bench-only.

No new defect identified; no follow-up item and no production change. The
filter's W0 fixture counts (hotspots 3, cycles 7, health worst 0) reproduce
exactly on live output, and `audit_filter.test.ts` passes 11/11 unchanged.

## Acceptance criteria

- [x] All five `analyze` kinds re-run on develop `4aefe1a8` (2026-12-21),
      output saved and dated.
- [x] `audit-filter` CLI counts recorded per kind (table above).
- [x] Every `review_required` survivor source-read with a recorded verdict
      (3 hotspots, 7 cycles).
- [x] dead_code findings individually re-verified; clones confirmed 0/0.
- [x] Drift vs W0 recorded (health +16 symbols, hotspot membership
      identical, cycle node sets expanded in 3 families).
- [x] No production change; a genuine defect would have received its own
      follow-up item first (none found).

## Out of scope

- Refactoring or renaming any survivor (filter decides reading order only).
- Turning the filter into a CI gate (exit code stays 0 by design, FEAT-1010).
- Suppress comments for the two dead_code false alarms (churn, FEAT-1011).

## Open questions

- None. Re-audit complete; verdicts rest on today's graph.

## Links

- FEAT-1010 (filter + W0 fixtures), FEAT-1011 (per-symbol verification)
- `scripts/audit-filter.mjs`, `src/tests/architecture/audit_filter.test.ts`
