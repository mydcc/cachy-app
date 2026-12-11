---
id: BUG-0891
title: An unreadable journal keeps a grid with a stored fill undeletable
type: bug
status: done
priority: P3
milestone: none
editions: [community, pro, private]
area: journal
data_class: A
adr: required
depends_on: [BUG-0889]
---

# BUG-0891 — An unreadable journal keeps a grid with a stored fill undeletable

## Symptom

While the stored journal cannot be parsed, a grid with a stored fill cannot be
deleted, and the app offers no way to repair or export the journal.

## Evidence

**Derived.** `gridJournalHold`
(`src/services/alertEngine/liveGridFillHold.ts`) answers `journal-unreadable`.

## Cause

Nothing tells a booked fill from one still owed, so the delete fails closed.

## Fix

Let the trader save the stored journal text and repair or reset the journal on
an explicit confirmation.

## Acceptance criteria

- [x] A test with an unreadable journal reaches a readable one only through an
      explicit confirmation
- [x] The unreadable text can be saved before anything replaces it

## Resolution

Per [`ADR-0032`](../../adr/0032-an-unreadable-journal-is-saved-before-it-is-replaced.md):
the delete dialog offers to save the journal text, then a second confirmation
resets it to `[]` (a copy stays under `cachy_journal_unreadable:`). The reset is
refused unless every grid is idle. Each fill still stored is withheld from the
engine and the grid halted until the trader journals or discards it.

## Out of scope

- Guessing journal entries.

## Links

- [`ADR-0032`](../../adr/0032-an-unreadable-journal-is-saved-before-it-is-replaced.md)
- [`BUG-0889`](BUG-0889-unreadable-fill-store-blocks-every-grid-delete.md)
