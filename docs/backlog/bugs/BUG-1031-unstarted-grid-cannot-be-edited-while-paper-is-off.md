---
id: BUG-1031
title: "A grid that never ran cannot be edited or deleted while paper trading is off"
type: bug
status: specced
priority: P2
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: ADR-0027
depends_on: []
---

# BUG-1031 — A grid that never ran cannot be edited or deleted while paper trading is off

## Symptom

A grid was saved and never started. Saving a change to it is refused with "This
grid is running or still holds a position or an order. Stop it before editing."
It holds no order and no position, in Cachy and on Bitunix (trader report and
screenshot, 2026-12-25). The row shows "Paper" and "Account unavailable".

The grid cannot be deleted either: the UI offers no delete and no edit action
(trader report). The row menu only allows "Run live".

## Evidence

**Derived:** `BotsTab.svelte` shows delete only for the states `armed` and
`closed`, so an "account unavailable" grid has none.

**Derived:** `isGridEditable` in `services/alertEngine/editGrid.ts` allows only
the states `armed` and `closed`; any other state raises the "running" message.
That this grid's state is "account unavailable" is **inferred** from its badge.

## Fix

Allow editing a grid that holds nothing and whose account is only switched off,
or say what really blocks it and what to do. For a live grid an unreadable venue
book must keep blocking the edit.

## Money consequence

The trader could not correct a grid with the wrong direction. A wrong message
about orders makes them search for orders that do not exist.

## Acceptance criteria

- [ ] A test with a never-started grid and paper trading off fails without the fix
- [ ] A grid that holds nothing can be deleted in this state
- [ ] No message claims an order or position that does not exist
- [ ] A live grid with an unreadable venue book stays locked

## Out of scope

Editing running grids.
