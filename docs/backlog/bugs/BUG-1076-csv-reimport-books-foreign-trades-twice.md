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

Numbers, UUIDs and derived ids are kept as written. Any other row gets an id from
five values that closing a trade leaves alone: the ID cell if usable, the contract
(`BTCUSDT.P` is `BTCUSDT`), the direction, the entry price as a number and the open time,
read independently of the time zone setting. Rows without a usable id that agree
in all of them are numbered; with a foreign id they are skipped when they differ.

## Acceptance criteria

- [x] A test reproduces the defect and fails without the fix
- [x] The test passes with the fix
- [x] Cachy's own export of an imported trade keeps its id

## Out of scope

- Trades imported before this change keep their random id, so importing their
  file again adds them once more.
- Two trades agreeing in all five values across two files: the second replaces
  the first. The dialog names only how many are replaced.
- A later change of the entry price or open time books the trade twice, as does a
  long id that a spreadsheet shortens between two imports.
- Choosing between rows that share an identity comes with the import review step.
