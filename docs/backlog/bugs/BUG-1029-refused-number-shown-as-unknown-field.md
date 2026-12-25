---
id: BUG-1029
title: "A refused number is shown as rules.refusal.unknownField"
type: bug
status: specced
priority: P2
milestone: none
editions: [community, pro, private]
area: alerts
data_class: none
adr: none
depends_on: []
---

# BUG-1029 — A refused number is shown as rules.refusal.unknownField

## Symptom

The grid backtest reports "The backtest could not run: rules.refusal.unknownField".
The trader sees an internal key and neither the field nor the reason.

## Evidence

**Demonstrated** (2026-12-25): screenshot of the message after `,3` had been
entered in the trend filter. The rule core refuses a grid with that value:

```text
code: unknown_field, field: "",
detail: grid document does not match schema v1: invalid value: string ",3",
        expected a Decimal type representing a fixed-point number
```

The same grid with `0.3` is accepted. That the comma was still in the form when
the backtest ran is **inferred**.

**Derived**, two causes:

- `GridBacktestPanel.svelte` puts the reason into the text without translating it.
- The core reports a value it cannot read as `unknown_field` with an empty field
  name. Translating the key alone would still blame an unknown field.

## Fix

Report an unreadable number as such, with the name of the field, and translate
every reason the backtest can return. Mark the field, as saving already does.

## Acceptance criteria

- [ ] A test with `,3` in the trend filter fails without the fix
- [ ] The message names the field and says that the number is not readable
- [ ] No backtest reason is shown as a raw key, in German and English

## Out of scope

Accepting the comma ([BUG-1028](BUG-1028-number-fields-treat-decimal-separators-differently.md)).
