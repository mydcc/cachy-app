---
id: BUG-1121
title: Only the first page of Bitget open orders is read
type: bug
status: specced
priority: P2
milestone: none
editions: [community, pro, private]
area: exchange
data_class: none
adr: none
depends_on: []
---

# BUG-1121 — Only the first page of Bitget open orders is read

## Symptom

A Bitget account with more open orders than one page shows only the first page.

## Evidence

**Derived:** `src/utils/exchange/venueQueries.ts:207` sends Bitget `category`
only, while Bitunix gets `limit` and `skip`.
`src/utils/server/venues/bitget.ts:260-264` maps `data.list` and drops
`cursor`. `PositionsSidebar.svelte:643` reads all pages for Bitunix only. The
venue's page size is not recorded in `docs/bitget-api/`.

## Cause

Cursor paging was never built for this read.

## Money consequence

A resting order that is not shown can fill unnoticed and cannot be cancelled
from Cachy.

## Fix

Follow the cursor until it is empty; if that stops early, mark the list as
incomplete.

## Acceptance criteria

- [ ] A test with two pages fails without the fix
- [ ] All pages are listed, or the list says it is incomplete
- [ ] The page size and cursor parameter are confirmed against the venue's
      documentation and recorded
- [ ] 👤 Human review before merge

## Out of scope

Order history paging.

## Links

- FEAT-1112, BUG-0576
