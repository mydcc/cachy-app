---
id: FEAT-1010
title: Pre-filter analyze findings before source reads
type: feature
status: done
shipped: unreleased
priority: P3
milestone: none
editions: [community, pro, private]
area: repo
data_class: none
adr: none
depends_on: []
assignee: opencode
---

# FEAT-1010 — Pre-filter analyze findings before source reads

Branch: `feature/audit-filter` (session worktree `audit-filter`). Human
instruction: explicit ("wenn es das Risiko für Fehler mindert, dann sollten
wir das tun"), after the W0 audit classification below.

## Problem

Gortex `analyze` raw lists (health worst symbols, hotspots, cycles) are
dominated by two artefacts: test-path rows and generic-name collisions
(`get`, `push`, `decrypt`, `dispose`, ... resolving across unrelated
receivers). In the 2026-12-21 W0 audit, 8 of 16 cycles were false edges, 17
of 20 hotspot rows were test/generic, and all 5 health worst rows were
test/generic. Reading every row back to source costs ~40 minutes per audit
and invites acting on false findings.

## Proposal

`scripts/audit-filter.mjs`: pure classification functions plus a CLI over
saved GCX1/JSON analyze output. Rows/cycles sort into `review_required`
(source-read these) or `pre_filtered` (artefact pattern: test path/node or
exact generic name; still counted with reasons). This mirrors the
`scripts/arch-cycles.mjs` shape (BUG-0799): exported pure functions, CLI
guard, tests under `src/tests/architecture/`.

## Acceptance criteria

- [x] `classifyRows` on the 20 W0 hotspot rows keeps exactly `setItem`,
      `verify`, `saveGrid` as `review_required` (3), 17 pre-filtered.
- [x] `classifyCycles` on the 16 W0 cycles keeps 7, pre-filters 9 (incl.
      one-test-node contamination).
- [x] Health worst-5 fixture yields 0 survivors.
- [x] Generic matching is exact: `getOrFetch`/`setItem` survive, `get`/`set` do not.
- [x] Symbol ids with `::` scope and `@line` suffixes classify correctly.
- [x] Filter verdicts never claim defect/no-defect; survivors require a
      source read (documented in the script header).

## Out of scope

- Changing any production code flagged (or falsely flagged) by analyze.
- Turning the filter into a CI gate (exit code stays 0 by design).
- Proving receiver mismatches from names alone (`subtle.decrypt` class).

## Open questions

- None blocking. Creating a GitHub issue/mirror for the PR description is a
  release-process choice for the pushing session.

## Links

- `scripts/audit-filter.mjs`, `src/tests/architecture/audit_filter.test.ts`
- BUG-0799 (same script shape and test location)
