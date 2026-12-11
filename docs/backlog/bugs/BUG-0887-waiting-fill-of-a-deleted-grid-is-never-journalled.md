---
id: BUG-0887
title: A fill still waiting when its grid is deleted is never journalled
type: bug
status: done
assignee: claude
priority: P2
milestone: none
editions: [community, pro, private]
area: execution
data_class: A
adr: ADR-0031
depends_on: []
---

# BUG-0887 — A fill still waiting when its grid is deleted is never journalled

## Symptom

If a live grid is deleted, or stops being a sending grid, while one of its
fills is not yet journalled, that fill never reaches the journal or the
daily-loss counter. It stays stored on the device.

## Evidence

**Derived.** `env.fills()` drains the fill book only for grids in `liveGrids()`
(`src/services/alertEngine/liveGridEnvironment.ts`), and a journal entry needs
the grid document (`liveGridJournalEntry`).

## Cause

The stored fill does not carry what a journal entry needs from its grid.

## Fix

A grid is not removed while the stored journal lacks one of its fills
(`gridJournalHold`). It reads the device, so it holds without a live engine and
in a second tab, and it refuses when the stored fills cannot be read.

- The delete dialog asks it before removing a grid.
- "Run live" keeps the copy of a refused start once a placement was tried (a
  thrown one may still have reached the venue) or a fill waits; after a tried
  placement the copy stays closed and bound to that account.
- A grid whose account was removed has its waiting fills journalled under that
  account, when it is ended and again before it is deleted. Only the tab that
  trades writes the journal.

## Acceptance criteria

- [x] A test deletes a grid with a waiting fill and fails without the fix
- [x] The fill is journalled exactly once, or the deletion is refused

## Out of scope

- Changing how fills are priced.

## Links

- [`BUG-0885`](BUG-0885-live-grid-fills-of-a-stopped-grid-stay-in-memory.md)
- [ADR-0031](../../adr/0031-a-live-grid-trades-one-account-inside-the-traders-own-limits.md)
