---
id: BUG-1075
title: "CSV import fills in an unknown status and an empty date"
type: bug
status: ready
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

Related, from the review of BUG-1070:

- The import replaces a stored trade with the same id without saying how many.
- An empty symbol or entry price is imported; `n/a` becomes zero.
- A percent cell exported as a fraction (`0,05` for 5 %) is read as 0.05 %.
- A row with an empty id is imported again on every import.
- In a `;` file, `065.000` or `1234.000` is read with a decimal point.
- The line splitter is quadratic and no file size is checked.

## Evidence

*Derived*, from the code: `coerceJournalStatus` returns `Closed` for any unknown
value, `parseDateString` returns the current time for an empty date.

## Cause

Both fallbacks are applied to imported text.

## Fix

Skip and name such rows, or ask the trader. Decide before implementing.

## Acceptance criteria

- [x] A test reproduces each defect and fails without the fix
- [x] No status or date is invented for an imported row

## State

Done: a row with an empty or unknown status, an empty date, an empty symbol or a
placeholder entry price is skipped and its column named. The confirmation says
how many stored trades the file replaces and how many rows are left out, and
asks again when the replaced count changes while it is open.

Accepted consequences: a skipped row does not reach the daily loss limit, and a
stored trade with the same id stays as it was. A Cachy export of a stored entry
with an unreadable date or an empty symbol loses that row on re-import. Foreign
files with other status words are skipped.

Open: whether an empty entry price should skip the row (Cachy exports synced
trades without one), a percent cell written as a fraction, a row with an empty
id, two rows with the same id (the last one wins, uncounted), `065.000` in `;`
files, the quadratic splitter and the missing size check.

## Out of scope

Other readers of stored journal entries.

## Links

- BUG-1070
