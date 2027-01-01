---
id: FEAT-1078
title: Review a CSV import before it is written
type: feature
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: ui
data_class: A
adr: none
depends_on: []
---

# FEAT-1078 — Review a CSV import before it is written

## Goal

The trader sees which trades an import adds, changes and leaves out, and decides
every case the file cannot settle. Decided by the owner.

## Design

`buildImportPlan` is a pure function of the file, the journal and the choices; the
dialog shows its result and the import writes it. "Changed" is judged on the CSV
form of both trades, so fields a CSV cannot hold do not count and an unchanged
trade is never rewritten.

## Acceptance criteria

- [x] Unchanged trades are not rewritten
- [x] A changed stored trade defaults to replace while it is open, otherwise to keep
- [x] An unknown status word can be assigned for this import; it is not saved
- [x] Differing rows with one ID are left out unless the trader picks one or all
- [x] Unreadable rows are listed with row and column
- [x] A choice is dropped when its stored trade changes under the open dialog
- [x] A replaced trade keeps stored times the file does not change
- [x] A UUID matches in either case
- [x] A choice made for an earlier state of a trade writes nothing
- [x] A replace changes only what the file's columns state; everything else stays
- [x] A status alone does not close a synced position
- [x] A trade deleted during the review is not booked again
- [x] Two writes under one ID stop the import
- [x] A file over 5 MB is refused
- [x] An empty cell states nothing: the stored value stays
- [x] A close without a close date or amount in the file is not preselected
- [x] A new entry price that would keep the stored targets is not preselected
- [x] Another instrument or direction under one ID is not preselected for replace

## Out of scope

Keeping unresolved rows so that they hold the daily loss limit. IDs of rows split
from one shared ID depend on the date parsing setting; after a change of setting
"all" may not be offered for the same file.
