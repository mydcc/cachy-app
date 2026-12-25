---
id: BUG-1028
title: "Number fields treat a comma and a missing zero differently"
type: bug
status: specced
priority: P1
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: []
---

# BUG-1028 — Number fields treat a comma and a missing zero differently

## Symptom

- `.5` stays `.5` in the grid form instead of becoming `0.5`.
- `,3` stays `,3`; the sentence below reads "the close is at least ,3".

Examples from the main form (trader report, 2026-12-25):

| Field | Behaviour |
| --- | --- |
| ATR multiplier | empties itself on losing focus |
| Account balance | `.5` becomes `0.5`; an entry starting with `,` is not accepted |
| TP1 | correct |

These are examples, not a complete list. The owner wants to handle number fields
as one larger task.

## Evidence

**Demonstrated** (2026-12-25): screenshots for `.5` and `,3`. The rule core from
`static/wasm` was called with grid documents:

| Input | Result |
| --- | --- |
| `.5` (range), `.3` (trend filter) | accepted as `0.5`, `0.3` |
| `,3`, `7,8` (trend filter) | refused |
| `,5` (range), `25,5` (budget) | refused |

So a comma is never calculated with a wrong value there: the document is refused.
The message shown for it is [BUG-1029](BUG-1029-refused-number-shown-as-unknown-field.md).

**Derived:** `utils/inputUtils.ts` turns commas into points and rewrites the value
on blur. The number fields in `GridBotEditor.svelte` do not use it.

**Not reproduced or traced in code:** the main form examples.

## Fix

One shared rule for every number field: accept comma and point, show `0.5` for
`.5` and `,5` on leaving the field, and never empty a field silently. Input that
cannot be read stays visible and is marked. Never guess between a decimal and a
thousands separator.

## Money consequence

Prices, budgets and leverage pass through these fields. A guessed or lost value
would size or place an order differently from what was typed.

## Acceptance criteria

- [ ] A test with `.5` and `,5` in the grid form fails without the fix
- [ ] The multiplier and account balance examples have a test, or are recorded as
      not reproducible
- [ ] Every number field in the Automation window follows the shared rule
- [ ] Other number fields are checked and deviations are listed here
- [ ] Unreadable input is kept and marked, never replaced or emptied

## Out of scope

How numbers are displayed outside input fields.
