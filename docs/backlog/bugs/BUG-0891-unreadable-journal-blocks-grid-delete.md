---
id: BUG-0891
title: An unreadable journal keeps a grid with a stored fill undeletable
type: bug
status: specced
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

- [ ] A test with an unreadable journal reaches a readable one only through an
      explicit confirmation
- [ ] The unreadable text can be saved before anything replaces it

## Out of scope

- Guessing journal entries.

## Links

- [`ADR-0032`](../../adr/0032-an-unreadable-journal-is-saved-before-it-is-replaced.md)
- [`BUG-0889`](BUG-0889-unreadable-fill-store-blocks-every-grid-delete.md)
