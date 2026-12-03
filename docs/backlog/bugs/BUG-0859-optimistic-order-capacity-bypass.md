---
id: BUG-0859
title: Optimistic order adds bypass the OMS ring-buffer capacity check
type: bug
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: none
depends_on: []
assignee: opencode
branch: fix/optimistic-order-capacity
shipped: unreleased
---

# BUG-0859 — Optimistic order adds bypass the OMS ring-buffer capacity check

## Symptom

`omsService.orders` can grow past `MAX_ORDERS` and stay there. Once it is
over the cap, every venue update prunes one entry and adds one, so the map
never returns to its bound even after the optimistic orders are gone.

## Evidence

**Derived.** Two entry points into the same map disagree:

- `src/services/omsService.ts:78-81` (`updateOrder`) prunes before inserting
  when `!isKnown && this.orders.size >= this.MAX_ORDERS`.
- `src/services/omsService.ts:115` (`addOptimisticOrder`) does a bare
  `this.orders.set(order.id, order)` — no capacity check, no prune.

`addOptimisticOrder` is used by the flash-close path
(`src/services/trade/flashClose.ts:263`), so the bypass is reachable from
normal trading, not only from a test.

## Cause

The ring-buffer policy lives inside `updateOrder` instead of on the write
path both callers share.

## Fix

Move the capacity check into a single private insert used by both entry
points, or call `pruneOrders(true)` from `addOptimisticOrder` when the map is
at capacity. Keep the optimistic flag and timestamp on the inserted order —
the watchdog identifies orphans by them.

Do not "fix" this by raising `MAX_ORDERS`: the bound exists so a long session
cannot grow the map without limit.

## Acceptance criteria

- [x] A test fills the map to `MAX_ORDERS` via `updateOrder`, adds an
      optimistic order, and asserts the size stays at `MAX_ORDERS`.
- [x] The test fails without the fix.
- [x] The optimistic order that was added survives the eviction of an older
      entry, and the watchdog still removes it after its TTL.
- [x] The formal model in
      [`docs/verification/quint/oms_reconciliation.qnt`](../../verification/quint/oms_reconciliation.qnt)
      drops its over-capacity tolerance once the code enforces the bound
      (the shipped model expressed it as "an optimistic order is resident"
      rather than a separate marker).

## Links

- [`src/services/omsService.ts`](../../../src/services/omsService.ts)
- [BUG-0003](BUG-0003-oms-preserve-latest-unenforced.md) — the ring-buffer eviction
  path this bypasses
- [`docs/verification/invariants.md`](../../verification/invariants.md) — I7
