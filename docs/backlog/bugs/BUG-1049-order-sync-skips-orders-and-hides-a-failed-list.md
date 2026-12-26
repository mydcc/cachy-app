---
id: BUG-1049
title: "The order sync can skip orders and hides a list that failed to load"
type: bug
status: specced
priority: P2
milestone: none
editions: [community, pro, private]
area: journal
data_class: A
adr: none
depends_on: []
---

# BUG-1049 — The order sync can skip orders and hides a list that failed to load

## Symptom

Orders can be missing from a sync that reports success. The trader sees nothing.

## Evidence

**Derived** from the code, not reproduced. Split from
[BUG-1045](BUG-1045-synced-position-loses-stop-loss-and-shows-wrong-rr.md) by owner
decision, 2026-12-26.

## Cause

`src/routes/api/sync/orders/+server.ts` reads three order lists per page.

- The next page starts at the oldest time found in *any* of them. If one list is
  denser than the others, its orders between two pages are never read.
- A list that fails is only logged on the server. The page is returned without
  it, and the client takes it for complete.

## Money consequence

The stop of a synced position comes from these orders. A skipped order means a
missing stop, and since known positions are not synced again, it stays missing.

## Fix

- Each list continues from its own oldest entry until it is exhausted. The
  request is signed on the device, so client, signature and route change together.
- The answer names a list that failed. The sync is then partial and says so.
- A walk that ends at the page limit is partial too.

## Acceptance criteria

- [ ] A test with one dense and two sparse lists returns every order and fails without the fix
- [ ] A test with one failing list reports a partial sync and names the list
- [ ] Reaching the page limit reports a partial sync
- [ ] No order is returned twice
- [ ] The API secret still never leaves the device
- [ ] It is decided here whether positions imported in a partial sync get their stop later

## Out of scope

Which order is the stop of a position (BUG-1045).
