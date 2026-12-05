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

The deletion is refused while a fill of the grid is unsettled, in this page or
as another page stored it (`gridAwaitsJournal`). The delete dialog is the only
path that removes a grid with a run, and the editor never changes a grid's
`consequence_level`.

## Acceptance criteria

- [x] A test deletes a grid with a waiting fill and fails without the fix
- [x] The fill is journalled exactly once, or the deletion is refused

## Out of scope

- Changing how fills are priced.

## Links

- [`BUG-0885`](BUG-0885-live-grid-fills-of-a-stopped-grid-stay-in-memory.md)
- [ADR-0031](../../adr/0031-a-live-grid-trades-one-account-inside-the-traders-own-limits.md)
