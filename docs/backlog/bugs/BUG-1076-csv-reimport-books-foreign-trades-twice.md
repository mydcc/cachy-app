---
id: BUG-1076
title: Importing a CSV file twice books trades with a foreign or missing id twice
type: bug
status: done
priority: P1
milestone: none
editions: [community, pro, private]
area: ui
data_class: A
adr: none
depends_on: [BUG-1075]
---

# BUG-1076 — Re-import books foreign trades twice

## Symptom

A row whose ID is neither a number nor a UUID (`t1`, `007`, empty) is added again
on every import of the same file, so the journal and the daily loss sum count the
trade more than once.

## Evidence

*Demonstrated* — `csvService.bug1076.test.ts` imports one row twice and got two
different ids.

## Cause

`parseCSVContentDetailed` gave such a row a random `generateId()`.

## Fix

Derive the id: from the ID cell, symbol and open time for a foreign id, so a
trade closed since the last import replaces its open version; from the whole row
when the ID is missing or was shortened by a spreadsheet, numbering identical
rows. Two rows sharing a foreign id but not a symbol or open time are two trades.

## Acceptance criteria

- [x] A test reproduces the defect and fails without the fix
- [x] The test passes with the fix
- [x] Cachy's own export of an imported trade keeps its id

## Out of scope

Trades imported before this change keep their random id, so importing their file
again adds them once more. Choosing between rows that share an id, symbol and
open time comes with the import review step.
