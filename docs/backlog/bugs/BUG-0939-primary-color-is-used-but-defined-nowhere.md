---
id: BUG-0939
title: --primary-color is used but defined nowhere
type: bug
status: specced
priority: P3
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: []
---

# BUG-0939 — `--primary-color` is used but defined nowhere

## Symptom

Borders, text colours and the checkbox accent in the calculation settings and the
calculation dashboard fall back to the browser's defaults instead of following
the theme.

## Evidence

**Demonstrated** by search: `CalculationSettings.svelte` and
`CalculationDashboard.svelte` read `var(--primary-color)`, and nothing under
`src/` declares it. Some uses carry a fallback, most do not.

## Cause

The token does not exist.

## Fix

Use the theme's accent token at these sites.

## Acceptance criteria

- [ ] No `var(--primary-color)` is left under `src/`

## Out of scope

Adding new theme tokens.

## Links

- [BUG-0932](BUG-0932-white-and-black-labels-on-semantic-fills.md)
