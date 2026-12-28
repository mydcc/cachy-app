---
id: BUG-1070
title: Refused CSV rows and AI actions give the user too little to act on
type: bug
status: specced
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

Name the affected columns in the warning and aggregate the console output;
detect the separator from the header line; decide on comma exponents and on an
action cap.

## Acceptance criteria

- [ ] A test reproduces each defect taken on and fails without the fix
- [ ] The test passes with the fix

## Out of scope

Guessing any separator inside a number.

## Links

- BUG-1067
