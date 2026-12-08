---
id: BUG-0918
title: Editing a stopped live grid checks the paper book instead of the venue
type: bug
status: done
priority: P1
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: ADR-0031
depends_on: []
---

# BUG-0918 — Editing a stopped live grid checks the paper book instead of the venue

## Symptom

A stopped live grid can be rewritten while its account's book is unreadable, while another account or paper trading is executing, and while a fill still waits for the journal.

## Evidence

**Demonstrated** by tests: `saveGridEdit` wrote a closed live grid in all of these cases. Not observed in the app.

## Cause

The editor context had one book, the paper book. A closed grid's state is reported as closed without looking at any account.

## Money consequence

Rewriting a grid that still owes a fill or holds something at the venue changes the only document that can attribute it.

## Fix

A live grid is judged against the venue book. It is refused unless that book is readable and not owed a read, belongs to the grid's bound account and the journal holds nothing back. Each refusal names what to do.

## Acceptance criteria

- [x] A test reproduces the defect and fails without the fix
- [x] The test passes with the fix
- [x] A paper grid's edit behaves as before

## Out of scope

A live grid with no bound account, or one whose account was removed, stays uneditable; the refusal says so. With live grids switched off the venue book is not read, so the edit is refused until they are on.

A position left at the venue by a stopped grid is not attributed to it by the venue book, so this check cannot see it. The start's own slot check still applies.
