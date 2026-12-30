---
id: BUG-1086
title: The hold for unresolved import rows can be missed or released too early
type: bug
status: in-progress
assignee: opencode
priority: P2
milestone: none
editions: [community, pro, private]
area: data
data_class: A
adr: none
depends_on: []
---

# BUG-1086 — The hold for unresolved import rows can be missed or released too early

Branch: `fix/csv-hold-hardening`.

## Symptom

A closed trade of today can be missing from the daily-loss limit without the
orders being held.

## Evidence

*Derived* from the code, not observed.

1. An ID collision disables "Import", so the trader can only cancel. A cancel
   stores nothing, and the rows that would have been booked are not held.
2. Held rows are told apart and released by a 64-bit hash of the line alone.
3. A build that predates the hold accepts a current backup and silently drops it.
4. An import the app gives up after the trader confirmed it, or cannot save,
   neither books nor holds its rows.

## Fix

1. A cancel forced by a collision holds every row of the file that would have
   reached the journal, as well as the unresolved ones.
2. A held row is identified by its hash and by what it says.
3. The backup version becomes 6. Version 5 backups still replace in full.
4. Those rows are held in exactly these cases.

## Acceptance criteria

- [ ] A test reproduces each defect and fails without the fix
- [ ] The tests pass with the fix

## Out of scope

Builds older than this change cannot read version 6 backups. That is the intent.
