---
id: BUG-1072
title: ".5 stays .5 in the risk limit and paper trading fields"
type: bug
status: done
assignee: opencode
priority: P2
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: []
---

# BUG-1072 — .5 stays .5 in the risk limit and paper trading fields

## Symptom

Typing `.5` or `,5` and leaving the field leaves `.5` in every risk limit field,
the auto-engage threshold and every paper trading field. The order form and the
fee fields show `0.5`, as Bitunix does.

## Evidence

Measured 2026-12-28 in Chromium against the running app: 13 fields kept `.5`.
They are marked as number fields but attach neither `numberInput` nor
`decimalText`, and only those completed a number.

## Fix

The global input guard completes a half-written number when any number field is
left, so a field needs no action of its own for it.
Leaving a field also keeps the typed decimals: `1,000` stays `1.000` instead of
becoming `1`. Branch `fix/half-numbers`.

## Acceptance criteria

- [x] `.5` and `,5` read `0.5`, `5.` reads `5`, in every number field.
- [x] In text fields `.5` reads `0.5` with the first digit; the app sees the same.
- [x] Typed trailing zeros stay.
- [x] The stored value follows the completed text.
- [x] Other text is left as it is.

## Out of scope

- The risk amount field discarding input while it is not locked.
- A single take-profit target, which is always 100 %.
