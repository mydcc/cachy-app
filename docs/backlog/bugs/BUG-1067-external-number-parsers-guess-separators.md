---
id: BUG-1067
title: Parsers for exchange and AI values guess what a separator means
type: bug
status: done
priority: P1
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: none
depends_on: []
---

# BUG-1067 — Parsers for exchange and AI values guess what a separator means

## Symptom

Not observed. A number from an exchange response, an AI answer or another
non-keyboard source could be read with the wrong magnitude.

## Evidence

*Derived*, and only from a text search; the code has not been read.

- `src/utils/utils.ts`, around lines 158-171 and 539-571: several paths remove
  `.` or `,` depending on the shape of the text.
- `src/lib/ai/actionValidation.ts`, around lines 109-116: the same pattern.

## Cause

Read on 2026-12-28. Two parsers guessed that a comma before three digits
separates thousands; a third read the same text the other way round.

| Parser | Callers and source | `1,250` before | `1,250` now |
|---|---|---|---|
| `parseAiValue` | `executeAction`, context check; AI answers | 1250 | refused |
| `toFiniteNumber` | `validateAiAction`; AI answers | 1250 | refused |
| `parseDecimal` in the CSV import | imported files | 1.25 | row skipped |
| `parseDecimal`, `parseDecimalOrUndefined` | venue mappers, stored journal, calculator state | 1.25 | 1.25 |

`TradeSetupInputs.svelte` and `app.ts` also strip commas, from the
calculator's own formatted results and input state, not from external text.

## Fix

Decided 2026-12-28 by the trader. AI and CSV text is read by
`src/utils/externalNumber.ts`, which refuses instead of guessing: a point is
the decimal sign, and a single comma before exactly three digits is refused
unless a lone zero precedes it. A refused AI action appears in the blocked
notice; a refused CSV row is skipped and counted.

`parseDecimal` stays for venue responses and stored values, which are
machine-written with a point. A CSV cell without any digit (`n/a`) is still
imported as zero.

Keyboard and clipboard input is covered by BUG-1028 and is unchanged.

## Acceptance criteria

- [x] Every parser is listed with its callers and sources
- [x] A test pins what each one does with ambiguous text
- [x] No ambiguous text becomes a money value by guessing

## Out of scope

Input fields (BUG-1028).

## Links

- BUG-1028
