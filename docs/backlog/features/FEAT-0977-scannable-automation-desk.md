---
id: FEAT-0977
title: Make the automation desk scannable with one filter bar and row menus
type: feature
status: in-progress
priority: P2
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: [BUG-0975]
assignee: claude
---

# FEAT-0977 — Scannable automation desk

Branch: `feature/automation-overview`

## Problem

Alarms were filtered by rows of chips, bots and grids not at all. Every row
carried up to five buttons. In a narrow window the tables scrolled sideways
and the inspector and firing log competed for the same space.

## Proposal

One search, filter and sort bar as in the trading journal; a "⋯" menu for rare
row actions; one side region at a time; a layout that follows the window width.

## Acceptance criteria

- [ ] Search and sort apply to alarms, bots and grids; alarm filters are
      dropdowns; hidden entries are counted as "n of m"
- [ ] Pause, resume and the grid controls stay on the row; test, duplicate,
      delete and "Run live" are in the row menu; no function is lost
- [ ] At 900 px and 620 px no table scrolls sideways, and name, symbol, mode,
      status, PnL and actions stay visible
- [ ] Inspector and firing log are never open together
- [ ] German and English wording follows one glossary

## Out of scope

Trading, risk and persistence logic. Theme colours and contrast. Navigation
and density.

## Open questions

None.

## Links

`src/components/alerts/controlcenter/ControlCenterView.svelte`, BUG-0975.
