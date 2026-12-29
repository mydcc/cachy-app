---
id: BUG-1074
title: "Some figures print without thousands separators"
type: bug
status: in-progress
assignee: opencode
priority: P3
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: ADR-0039
depends_on: []
---

# BUG-1074 — Some figures print without thousands separators

## Symptom

`65000.5` instead of `65,000.50`: surfaces that print the result of
`formatDynamicDecimal` directly (order entry, account summary, margin modal,
order and position lists, take-profit results), `.toFixed()` prices in the grid
and paper-trading settings, and German plural counts from 1000 up.

## Fix

Group at the display site. Leave `formatDynamicDecimal` and the calculator's
result strings ungrouped, because other code may parse them.

## Acceptance criteria

- [ ] Displayed figures and counts from 1000 up carry comma thousands.
- [x] No value that is parsed, copied into an input or sent to a venue changes.

Done (branch `fix/ungrouped-figures`): the listed figures, and the trade, import
and journal counts. Open: the remaining counters that can pass 1000, such as how
often a bot or an alert fired, grid cycles, funding settlements and analysed
articles.

## Out of scope

- Input field contents.
