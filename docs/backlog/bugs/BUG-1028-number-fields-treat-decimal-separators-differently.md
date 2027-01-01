---
id: BUG-1028
title: "Number fields treat a comma and a missing zero differently"
type: bug
status: done
assignee: opencode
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

- [x] A test with `.5` and `,5` in the grid form fails without the fix
- [x] The multiplier and account balance examples have a test, or are recorded as
      not reproducible
- [x] Every number field in the Automation window follows the shared rule
- [x] Other number fields are checked and deviations are listed here
- [x] Unreadable input is kept and marked, never replaced or emptied

## Done

On branch `fix/bug-1028-comma-input`. The rule is `readNumberText` in
`utils/inputUtils.ts`: a single comma or point is the decimal separator, so
`1,000` reads as 1. Text with two separators or any other character is kept,
marked and not used. The account fields then count as 0, so no size is
calculated from a value that is no longer on screen.

Causes of the two main form examples: the multiplier field was rewritten on
leaving without telling the form, which then restored the old value; the
account balance handler rejected the comma before it was turned into a point.

Deviations outside the shared rule:

- Indicator periods, window lookbacks and regime period/lookback in the
  Automation window are whole counts. They take no separator and keep the
  previous value.
- Paper trading and risk limit settings: the store refuses a comma and `,5`,
  and the field is marked.
- Add to position, partial close and TP/SL price fields: a comma shows an
  inline error; the TP/SL price field then shows the previous value again.
- Margin and leverage dialogs: a comma is not converted.
- Fee fields: an unreadable fee is marked and the previous fee stays in force.
- Native `type="number"` fields (indicator settings, AI, system and layout
  settings, TP/SL dialogs): the browser decides.

## Out of scope

How numbers are displayed outside input fields.

Decided by the trader (2026-12-28): a typed comma is the decimal sign; a pasted text
with a comma is refused with a message and the field keeps its value.

### One rule for every field (2026-12-28)

- `src/config/numberInput.ts` holds the rule; `guardNumberFields` applies it to every number field.
- Like the Bitunix form, typed keys other than digits, `.` and `,` are ignored; `data-signed` fields also take a minus.
- The unresolved-result dialog uses the same rule: `1.200` is now read as 1.2 and no longer refused.
- `src/tests/numberFields.structure.test.ts` fails for a new field that is neither marked as a number nor listed as something else.
- Exchange and AI values are not input: BUG-1067.
- Not covered: a comma committed by an input-method composition.
- Not checked: WebKit; Bitunix with a second decimal point or a pasted `1.000`.
