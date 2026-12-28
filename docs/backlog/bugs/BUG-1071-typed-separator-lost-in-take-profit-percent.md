---
id: BUG-1071
title: "A typed 10,5 becomes 105 in the take-profit percent field"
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

# BUG-1071 — A typed 10,5 becomes 105 in the take-profit percent field

## Symptom

- Typing `10,5` or `10.5` into a take-profit percent field leaves `105`.
- In any field using `numberInput`, selecting `10.5` and typing `,5` leaves `5`
  instead of `.5`.

## Evidence

Reproduced 2026-12-28 on `develop` in a component test, and the first symptom in
Chromium and Firefox against the running app (one target; the field showed `105`). The percent field was declared
whole-number only, so the separator key was dropped. The key handler also
counted a separator inside the selection that was about to be replaced.

## Fix

The percent field takes decimals like the other fields, and a selected separator
no longer blocks a new one. The results list and the total show up to two decimal
places instead of rounding `10.5` to `11`. Branch `fix/tp-percent-decimal`.

## Acceptance criteria

- [x] A typed `10,5` reads as `10.5` in both take-profit fields.
- [x] With two targets the typed percent is stored and the other takes the rest.
- [x] Replacing a selection that holds the separator keeps the new separator.

## Out of scope

- Whole-number fields (leverage, grid counts, open-position limit).
- Pasted text with a comma, which stays refused (BUG-1028).
- A single target is always 100 %; its field still accepts typing and shows the
  typed number until reload.
- The risk amount field discarding input while it is not locked.
