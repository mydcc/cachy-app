---
id: BUG-1070
title: Refused CSV rows and AI actions give the user too little to act on
type: bug
status: done
assignee: opencode
priority: P3
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: none
depends_on: []
---

# BUG-1070 — Refused CSV rows and AI actions give the user too little to act on

## Symptom

Nothing is booked wrongly. The user cannot tell why something was refused, or
cannot import a file at all.

## Evidence

*Derived*, from the review of BUG-1067.

- The skipped-rows warning in `src/services/app.ts` states a count; the column
  is only in the console, one warning per skipped row (`csvService.ts`).
- A CSV saved by a German spreadsheet uses `;` as separator. `splitCSV` splits
  on commas only, so the file is rejected for missing columns.
- A comma decimal with exponent (`1,23E-05`) is refused.
- The number of actions in one AI answer is not capped.
- `setRisk` under an amount lock reads the calculator's account size with the
  external-text parser, so a grouped value is refused rather than computed.
- Actions applied without confirmation (notes, tags) ignore a `false` result.

## Cause

The code paths named above.

## Fix

The warning names the unreadable columns and the console gets one line with
column and row numbers. A semicolon header selects semicolon parsing; there a
lone point before three digits skips the row, because `65.000` may mean
sixty-five thousand. `1,23E-05` is read. Rows are also skipped for a date or
time that could be read two ways, a wrong cell count or an unknown true/false
cell; an id that is not a plain number or UUID gets a new one.

Not taken on:

- No cap on actions: every trade-changing action needs a confirmation.
- `setRisk` keeps refusing an ambiguously grouped account size instead of guessing it.
- Ignored `false` result: only notes and tags apply unconfirmed, and both
  succeed after validation.

## Acceptance criteria

- [x] A test reproduces each defect taken on and fails without the fix
- [x] The test passes with the fix

## Out of scope

Guessing any separator inside a number.

## Links

- BUG-1067
