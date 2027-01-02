---
id: BUG-1108
title: "Bitget position pushes miss the rows the REST read created"
type: bug
status: done
priority: P1
milestone: none
editions: [community, pro, private]
area: exchange
data_class: none
adr: none
depends_on: []
---

# BUG-1108 — Bitget position pushes miss the rows the REST read created

## Symptom

A Bitget position update adds a second row next to the one already shown, a close
leaves that row in place, and in hedge mode the long and the short side of one
pair share one id in the push path.

## Evidence

**Demonstrated** by `src/services/bitgetWs.positionIds.test.ts`; six of its tests
failed before the fix. Bitget's REST rows carry no `positionId`, so
`hydratePositions` made one up from symbol, side and index, while the WS path
used `instId` alone.

## Cause

The two paths built the row id differently.

## Fix

One key for both paths, pair and side (`src/utils/exchange/positionKey.ts`). A
push without a side names no row: nothing is booked and a read is requested. A
snapshot that no longer lists a shown position requests a read, and again for the
same rows only after 5 s; absence alone removes nothing. The paper book is left
alone.

## Acceptance criteria

- [x] A push updates the REST row instead of adding one
- [x] Long and short of one pair stay separate
- [x] A size of zero removes the row
- [x] A position missing from a snapshot triggers one read and is not removed
- [x] A push without a side changes no row and triggers a read, also for a close
- [x] A failed read is asked for again while the position stays unlisted

## Not verified

Not observed on a live account. Whether the v2 socket delivers position pushes to
a UTA account at all is BUG-1019; a move to the v3 format has to build the same
key from `symbol` and `posSide`. The requested read only runs while
`PositionsSidebar` is mounted.
