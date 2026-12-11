---
id: BUG-0940
title: --bg-hover is used but defined nowhere
type: bug
status: done
priority: P3
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: []
---

# BUG-0940 — `--bg-hover` is used but defined nowhere

## Symptom

Hovering a preset or timeframe button in the calculation settings changes only
its border, not its background.

The undeclared token also made the hover background transparent, so a selected
timeframe button lost its fill under the pointer while keeping the label colour
meant for that fill. The hover rule now leaves selected buttons alone.

## Evidence

**Derived** from a search: `CalculationSettings.svelte` reads
`var(--bg-hover)`, and nothing under `src/` declares it. Found in the review of
BUG-0939.

## Cause

The token does not exist.

## Fix

Use an existing background token at these sites.

## Acceptance criteria

- [x] No `var(--bg-hover)` is left under `src/`

## Out of scope

Adding new theme tokens.

## Links

- [BUG-0939](BUG-0939-primary-color-is-used-but-defined-nowhere.md)
