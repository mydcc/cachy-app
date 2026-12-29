---
id: FEAT-1079
title: Unresolved CSV import rows hold the daily loss limit
type: feature
status: done
priority: P1
milestone: none
editions: [community, pro, private]
area: execution
data_class: A
adr: none
depends_on: [FEAT-1078]
---

# FEAT-1079 — Unresolved CSV import rows hold the daily loss limit

## Goal

A CSV row that never became a journal entry can hold a loss of today. The daily
loss limit counts the day as unmeasurable until the row is imported or the trader
discards it. Decided by the owner.

## Design

The rows stay on this device in their own store, which the gate reads on every
check. A row is harmless for a day when it says the trade is still open or names
a readable close date before that day. A row is released when a later import
books the trade of the same line, or books its ID while the journal holds that
trade as finished, and only after the journal has been saved. Paper entries
release nothing. While the trade picked for a shared ID is not closed, the other
rows of that ID stay held.

The hold covers all accounts, also with the per-account daily loss scope: a row
names no account that could be trusted. A file the parser rejects as a whole
keeps nothing and says so.

## Acceptance criteria

- [x] Unreadable rows, unassigned status words and undecided shared IDs are kept
- [x] Paper rows, repeated rows and rows the trader decided on are not
- [x] While a row may have closed today, the daily loss limit is unmeasurable
- [x] A cancelled import keeps nothing
- [x] Rows that cannot be stored stop the import before anything is booked
- [x] Stored text that cannot be read holds the limit until discarded
- [x] The journal lists the rows and discards one or all after a confirmation
- [x] A backup carries the rows, and a restore never removes one
- [x] A close that was neither chosen nor preselected is held
- [x] Clearing the journal keeps the rows

## Out of scope

Editing a row in place. A trade that arrives by exchange sync does not release a
row, and neither does a corrected line of a row without an ID; the trader
discards it. Another tab overwriting the journal is BUG-1081.

An app version from before this feature restores a newer backup without the rows
and reports success. It has no hold to begin with, so the backup version stays
(decided by the owner).
