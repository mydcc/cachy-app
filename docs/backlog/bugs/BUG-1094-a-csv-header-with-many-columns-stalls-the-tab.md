---
id: BUG-1094
title: "A CSV header with a huge number of columns stalls the tab"
type: bug
status: done
priority: P3
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: []
---

# BUG-1094 — A CSV header with a huge number of columns stalls the tab

## Symptom

A file under the 5 MB limit whose header holds a very large number of columns
keeps the tab busy while it is imported. Nothing is booked.

## Evidence

*Derived*: the import reads every header column for each of up to 1,000 rows
(`parseCSVContentDetailed` in `src/services/csvService.ts`), and the header's
length was not limited. The stall itself was not reproduced.

## Cause

No limit on the number of columns.

## Fix

Refuse a header with more than 200 columns, with a message.

## Acceptance criteria

- [x] A test reproduces the defect and fails without the fix
- [x] The test passes with the fix

## Out of scope

- The row and file size limits.
