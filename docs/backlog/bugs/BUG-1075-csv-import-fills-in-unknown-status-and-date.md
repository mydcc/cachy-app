---
id: BUG-1075
title: "CSV import fills in an unknown status and an empty date"
type: bug
status: specced
priority: P2
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: none
depends_on: []
---

# BUG-1075 — CSV import fills in an unknown status and an empty date

## Symptom

A row with a status the journal does not know (`Offen`) is booked as `Closed`.
A row with an empty date is dated at the time of the import.

## Evidence

*Derived*, from the code: `coerceJournalStatus` returns `Closed` for any unknown
value, `parseDateString` returns the current time for an empty date.

## Cause

Both fallbacks are applied to imported text.

## Fix

Skip and name such rows, or ask the trader. Decide before implementing.

## Acceptance criteria

- [ ] A test reproduces each defect and fails without the fix
- [ ] No status or date is invented for an imported row

## Out of scope

Other readers of stored journal entries.

## Links

- BUG-1070
