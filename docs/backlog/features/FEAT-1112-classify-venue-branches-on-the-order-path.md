---
id: FEAT-1112
title: Classify every venue-dependent branch on the order path
type: feature
status: in-progress
priority: P1
milestone: none
editions: [community, pro, private]
area: exchange
data_class: none
adr: none
depends_on: []
parent: FEAT-1107
assignee: claude
branch: docs/feat-1112-order-path-branches
---

# FEAT-1112 — Classify every venue-dependent branch on the order path

## Problem

Code on the way to an order decides by venue name. A wrong or one-sided branch
there changes what is sent, or whether an order is refused.

## Proposal

Write `docs/exchange-parity/branches-order-path.md` with every venue-dependent
branch in `src/services/trade/`, `src/services/tradeService.ts`,
`src/services/orderGate.ts`, `src/utils/exchange/`, `src/utils/server/` and
`src/routes/api/`, classified as defined in FEAT-1107.

At `72b559d63`: 45 lines in 23 files compare against a venue name (counting rule
in FEAT-1107). Comparisons are not the whole scope: defaults such as
`apiProvider || "bitunix"` (13 in `tradeService.ts`), venue-named imports,
functions and files, and a venue check that is missing where one venue needs it
count as well.

## Acceptance criteria

- [ ] Every venue-dependent branch (FEAT-1107) in the paths above is listed with
      file, line and class
- [x] The comparison and default rows reconcile with FEAT-1107's numbers, or the
      difference is explained
- [x] Each divergence states what is sent or refused differently per venue
- [x] Every divergence has its own backlog item stating the money consequence,
      or links the item that already covers it
- [x] Every order-path divergence item requires tests and human review before
      its fix merges
- [ ] 👤 Human review of the classification

## State

The classification is in `docs/exchange-parity/branches-order-path.md`;
BUG-1117 to BUG-1123 hold the new divergences. Open: the human review; the
funding-rate refusal, which FEAT-1110 files as a missing port; and the first
criterion, because missing checks cannot be listed mechanically (a review found
one the first pass had missed, BUG-1123).

## Out of scope

Changing any order-path code. Branches in other paths (FEAT-1113).

## Open questions

None blocking.

## Links

- FEAT-1107, BUG-0576, BUG-0597
- BUG-1117, BUG-1118, BUG-1119, BUG-1120, BUG-1121, BUG-1122, BUG-1123
- `docs/adr/0008-refuse-unsupported-verbs-before-they-travel.md`
