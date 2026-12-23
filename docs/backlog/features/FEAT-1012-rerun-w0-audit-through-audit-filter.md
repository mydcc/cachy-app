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

FEAT-1011 verified the 11 pre-filtered W0 hotspot symbols on the 2026-12-21 graph, and
FEAT-1010's filter counts are pinned by fixtures from that same day. Nothing
proves the filter still reproduces those counts on live `analyze` output, or
detects drift since W0. Acting on the stale W0 lists would repeat exactly the
risk the filter exists to remove.

## Proposal

Re-run `analyze` (health, hotspots, cycles, dead_code) plus `find_clones` on
develop `4aefe1a8`, save the output, run `scripts/audit-filter.mjs` over the
three filter-scoped kinds (health worst-5, hotspots, cycles), and source-read
only the `review_required` survivors (dead_code findings are read individually
regardless; clones are read raw from the summary). Record counts, drift vs
W0, and one verdict per survivor in this item. No production change in this item; a genuine defect
gets its own follow-up item before any change.

## Results (2026-12-21, develop `4aefe1a8`, fresh `analyze` + filter CLI)

Raw vs filtered counts for the three filter-scoped kinds — bucket counts match
the W0 fixtures (`audit_filter.test.ts` pins health-worst/hotspot/cycle
buckets; reason tallies below are CLI output, not fixture assertions except
hotspot `test_path` 9). Reason tallies are per-row tags and may overlap (one
row can carry both reasons):

| kind | raw | review_required | pre_filtered |
| --- | --- | --- | --- |
| health (worst 5 shown, list cap) | 5 shown | 0 | 5 (generic_name 5, test_path 3) |
| hotspots (20 shown of 231 total, `truncated: true`) | 20 shown | 3 | 17 (generic_name 17, test_path 9) |
| cycles | 16 | 7 | 9 (generic_name 8, test_node 4) |

Outside filter scope (`scripts/audit-filter.mjs` covers health/hotspots/cycles
only; it cannot consume `find_clones` GCX1): `dead_code` — 2 function-level
findings, both false alarms read individually below (default `analyze` excludes
variables/fields/constants via `include_variables`/`include_fields`/
`include_constants`, so this is not a whole-graph dead-symbol census);
`clones` — read raw from `find_clones.summary`: 0 clusters, 0 pairs,
`truncated: false`.

Saved evidence (ephemeral scratch, 2026-12-21): `/tmp/opencode/reaudit/hotspots.gcx1`,
`cycles.gcx1`, `dead_code.gcx1`, `clones.gcx1`, `health_worst.json`,
`health_summary.json` (full health summary), `hotspots_meta.json`
(`total: 231, returned: 20, truncated: true`), `filter_hotspots.txt` /
`filter_cycles.txt` / `filter_health.txt`. Invocations: `analyze` GCX1 for
hotspots/cycles/dead_code, `analyze` JSON for health and for hotspot
total/truncated metadata, `find_clones` summary for clones.

Health drift vs W0: today symbol_count 12,889, mean 70.4 / grade B; grade
counts A 4385 / B 2650 / C 2576 / D 1763 / F 1515 (full summary in
`health_summary.json`). The W0 baseline figures from the 2026-12-21 W0 session
(12,873 symbols; grade deltas +2/+3/+4/+6/+1 summing to +16) were
session-recorded only — the raw W0 summary was not persisted in the repo, so
the deltas are not artifact-reproducible; today's counts above are. Worst 5
identical to W0: `toString` (formal test,
score 0.8), `push` (volumeScale), `now` (test), `find` (test), `get`
(dbService).

Hotspot drift: the same top-20 shown rows in the same order as the W0 fixture
(`audit_filter.test.ts`) — a top-20-to-top-20 comparison; the remaining 211
of 231 hotspot rows were not returned by `analyze`, not filtered, and not
read in this item. The same 3 survivors among the shown rows —
`SafeLocalStorage.setItem`
(score 42.67, fan_in 495), `OrderGate.verify` (36.04, 417), `saveGrid`
(25.26, 292).

Cycle drift: counts unchanged (16 total: 7 review_required, 9 pre_filtered)
and the same 7 survivor slots, but cycle shapes changed in 4 families vs the
W0 fixtures — bitunixWs/bitgetWs grew from 2 to 4 nodes (probe handler plus
error/watchdog handler added), the gridRuntime survivor is a replacement,
not an expansion (W0 pair `reconcileGrid`/`reconcileGridUnlocked` is absent
from today's returned cycle; today's is a 4-node `stopGrid` cycle), and the
pre-filtered paperExchange cycle grew to 6 nodes. 12 of 16 cycles unchanged.
All verdicts below are fresh reads of today's nodes, not carried-over
fixture shapes.

Survivor verdicts (body-only reads of the cited lines; callers/usages not
audited):

- `SafeLocalStorage.setItem` (`storageWrapper.ts:70-93`): browser guard,
  `try`/`catch` with quota handling, boolean result. Central storage write,
  intentional.
- `OrderGate.verify` (`orderGate.ts:966-992`): fail-closed `??` chain of
  checks (kill switch → … → confirmation) returning the first refusal plus
  the `checked` audit list. Intentional safety gate; no defect identified in
  the body read (callers not audited), and no change proposed.
- `saveGrid` (`gridStore.ts:237-246`): Rust-core validation, upsert by `id`,
  raw write, change emission. Intentional persistence entry point.
- RateLimiter cycle (`rateLimiter.ts:67-79` ↔ `:53-65`): `processQueue`
  calls `scheduleRefill`, which arms a guarded `setTimeout`. Timer-mediated
  refill loop, intentional.
- GridRuntime cycle (`gridRuntime.ts:2162-2173` → `:2175-2312` → `:969-993`
  → `:3405-3444`): `runSelfMutation` defers `reconcileAllGrids({ includeStopping: false })`
  via `queueMicrotask` when an external reconcile was deferred
  (`pendingExternalReconcile` guard); that deferred path skips stopping grids.
  The graph edge `reconcileAllGrids → stopGrid` fires only on the default
  `includeStopping: true` path (status `stopping`). Guarded deferred
  self-mutation, intentional (body read; callers not audited).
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

dead_code re-verified individually in source (2 findings; both false alarms;
function-level scope only — see default-exclusion note above):

- `tpslNormalize.typecheck.ts:44-91`: `@ts-expect-error` brand-boundary
  assertions, kept referenced by `void _verifyVenueOrderIdBoundary;` (line 93).
  Typecheck-only.
- `news_slice.bench.ts:21`: `vi.mock` property invoked through the mocked
  i18n consumer. Bench-only.

No defect identified in the 10 survivor bodies read (callers/usages not
audited; the 211 unreturned hotspot rows and the pre-filtered rows were not
audited); no follow-up item and no production change. Bucket counts
(hotspots shown 3, cycles 7, health worst 0) reproduce via the filter CLI on
the saved live output (table above); `audit_filter.test.ts` passes 11/11
unchanged — it classifies static W0 fixtures only and does not read the
live files.

## Acceptance criteria

- [x] Health, hotspots, cycles and dead_code re-run via `analyze` plus
      clones via `find_clones` on develop `4aefe1a8` (2026-12-21); output
      saved under `/tmp/opencode/reaudit/` and dated (paths above).
- [x] `audit-filter` CLI counts recorded for the three filter-scoped kinds
      (health worst-5, hotspots, cycles; table above); dead_code/clones
      recorded raw outside filter scope.
- [x] Every `review_required` survivor source-read with a recorded verdict
      (3 hotspots, 7 cycles).
- [x] dead_code findings individually re-verified; clones confirmed 0/0.
- [x] Drift vs W0 recorded (health session-recorded +16 symbols with
      today's summary saved, top-20 hotspot membership identical among shown
      rows, cycle shapes changed in 4 families).
- [x] No production change; a genuine defect in a read body would have
      received its own follow-up item first (none found in the bodies read).

## Out of scope

- Refactoring or renaming any survivor (filter decides reading order only).
- Turning the filter into a CI gate (exit code stays 0 by design, FEAT-1010).
- Suppress comments for the two dead_code false alarms (code churn; same
  no-production-change stance as FEAT-1011).

## Open questions

- None blocking. Scope limits recorded above (211 unreturned hotspot rows
  not audited; dead_code function-level only; W0 health baseline
  session-recorded, not persisted). No follow-up item opened: the unreturned
  rows sit below the top-20 shown cutoff by construction, and widening
  coverage needs a new explicit instruction.

## Links

- FEAT-1010 (filter + W0 fixtures), FEAT-1011 (per-symbol verification)
- `scripts/audit-filter.mjs`, `src/tests/architecture/audit_filter.test.ts`
- Saved evidence: `/tmp/opencode/reaudit/` (see Results)
