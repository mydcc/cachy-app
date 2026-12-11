---
id: BUG-0888
title: Rebinding a live grid to another account drops its waiting fills
type: bug
status: done
assignee: claude
priority: P2
milestone: none
editions: [community, pro, private]
area: execution
data_class: A
adr: ADR-0031
depends_on: [BUG-0887]
---

# BUG-0888 — Rebinding a live grid to another account drops its waiting fills

## Symptom

A fill still waiting for the journal is lost when its grid is started or armed
on another account. It is logged as a warning and never counts toward the day's
loss.

## Evidence

**Derived.** `dropReboundFills` (`src/services/alertEngine/gridRuntime.ts`)
calls `dropForeignFills` (`src/services/alertEngine/liveGridEnvironment.ts`),
which discards the queued fills of the previous account and only logs them.

## Cause

BUG-0884 decided this to keep a fill from being journalled under the new
account. BUG-0887 added a way to book a fill under the account its order went
to.

## Fix

A start or an arming that binds another account journals the waiting fills under
the account the grid leaves (for a grid never bound, under the account each was
seen under) before the binding is written. While one cannot be stored the start
is refused (`fills-unjournalled`). This replaces BUG-0884's drop.

A slot's remembered opening belongs to the account that filled it. Binding the
grid elsewhere sets the left account's openings aside, stored as
`<slot>@<account>`, and brings them back when the grid returns to it.

## Acceptance criteria

- [x] A test rebinds a grid with a waiting fill and fails without the fix
- [x] The fill is journalled under the previous account, never the new one

## Out of scope

- Trading two accounts at once.

## Links

- [`BUG-0884`](BUG-0884-live-grid-reads-another-accounts-cached-orders.md)
- [`BUG-0887`](BUG-0887-waiting-fill-of-a-deleted-grid-is-never-journalled.md)
