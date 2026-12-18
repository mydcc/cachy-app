---
id: FEAT-0993
title: Measure the alert desk layout in a browser
type: feature
status: done
priority: P3
milestone: none
editions: [community, pro, private]
area: alerts
data_class: none
adr: none
depends_on: [FEAT-0990]
---

# FEAT-0993 — Measure the alert desk layout in a browser

Follow-up to the review of FEAT-0990.

## Problem

The desk's layout lives in stylesheets that happy-dom does not evaluate: no
container query, no `:has()`, no sticky, no real box sizes.
`deskLayoutRules.component.test.ts` therefore reads the stylesheet text back and
pins the rules, which stops a rule being deleted but not a rule that stops
working: a header that overflows, a button pushed out of the window, a filter
bar that jumps between tabs. No Playwright spec covered the alert desk, the
bots or the grids.

## Proposal

One spec, `tests/e2e/alert-desk-layout.spec.ts`, opens the desk from the
navigation rail on an empty store and measures it at a wide and a narrow
window:

- the desk has no horizontal overflow
- the filter tabs, the log button and "New alert" are visible and inside the
  window frame
- the filter bar keeps its height across the All, Alerts, Bots and Grids tabs
  (the rule from FEAT-0990 that stops the list from jumping)

An empty store keeps the spec independent of the rule schema: it measures the
desk's own chrome, not data. Rows (the narrow-table swap, the sticky actions
column) stay with the stylesheet pin until a fixture for stored rules exists.

Like the other specs it is a local gate; no workflow runs Playwright.

## Acceptance criteria

- [x] A Playwright spec opens the alert desk in a browser and measures it at two
      widths
- [x] External requests are aborted and the disclaimer is pre-accepted, as in
      `density.spec.ts`
- [x] It fails when the header overflows or the filter bar changes height
      between tabs (shown by breaking the rule on a scratch copy)

## Out of scope

- Rows, the sticky actions column and the narrow-table swap: they need stored
  rules
- Visual baselines (screenshots): the desk shows live state
- Running Playwright in CI

## Open questions

None.

## Links

- [FEAT-0990](FEAT-0990-alert-composer-and-desk-layout.md)
- `src/components/alerts/controlcenter/deskLayoutRules.component.test.ts`
- `tests/e2e/density.spec.ts`
