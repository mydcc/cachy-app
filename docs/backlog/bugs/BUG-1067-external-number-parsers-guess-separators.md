---
id: BUG-1067
title: Parsers for exchange and AI values guess what a separator means
type: bug
status: specced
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

Unknown.

## Fix

Investigate first. For each parser record who calls it, which source its text
comes from, and what `1,000`, `1.000` and `1.000,5` turn into. Then decide
whether a parser stays, is replaced, or refuses ambiguous text.

Keyboard and clipboard input is covered by BUG-1028 and must not be mixed in.

## Acceptance criteria

- [ ] Every parser is listed with its callers and sources
- [ ] A test pins what each one does with ambiguous text
- [ ] No ambiguous text becomes a money value by guessing

## Out of scope

Input fields (BUG-1028).

## Links

- BUG-1028
