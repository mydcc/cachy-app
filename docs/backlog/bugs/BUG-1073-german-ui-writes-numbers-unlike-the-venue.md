---
id: BUG-1073
title: "The German UI writes numbers unlike the venue and the input fields"
type: bug
status: done
assignee: opencode
priority: P2
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: ADR-0039
depends_on: []
---

# BUG-1073 — The German UI writes numbers unlike the venue and the input fields

## Symptom

In German the app shows `65.000,50`, while the input fields and the venue use
`65,000.50`. `1.000` is ambiguous between one and one thousand.

## Fix

ADR-0039: finance format everywhere. Branch `fix/number-display-en`.

## Acceptance criteria

- [x] Money figures, percentages and market figures read `65,000.50` in German.
- [x] Chart axes and tooltips do not follow the browser locale.
- [x] Number examples in German texts use the same format.
- [x] Dates and texts stay German.

## Out of scope

- How the browser renders `type="number"` fields.
- Comma thousands where a surface prints an ungrouped figure (BUG-1074).
