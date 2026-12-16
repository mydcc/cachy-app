---
id: BUG-0975
title: Live grid start, arming and resume place orders without a confirmation
type: bug
status: in-progress
priority: P1
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: ADR-0031
depends_on: []
assignee: claude
---

# BUG-0975 — Live grid start, arming and resume place orders without a confirmation

Branch: `fix/live-grid-confirmations`

## Problem

On the Automation desk a stopped or new live grid offers the same Start (or Arm)
button as a paper grid, and Resume asks nothing either. The sidebar bot list
also resumes a live grid on one click. Only "Run live" (the copy of a paper
grid) asks first. The grid list does not say which grid is live, and the desk
does not warn when the alert engine failed to load while the inspector is
closed. The grid stop question ignores Escape, which then closes the desk.

## Money consequence

A misclick can place real orders. A trader can read "Armed" while nothing
evaluates the alarm.

## Acceptance criteria

- [ ] Start, Arm and Resume of a live grid do nothing until confirmed; the
      confirmation names account, market, budget, venue stop and limits
      (ADR-0031 decision 11), on the desk and for Resume in the sidebar
- [ ] Every grid row and the desk header say Live or Paper in text
- [ ] The desk shows the engine-failure warning without an open inspector
- [ ] Delete, stop, orphan-end and live questions sit at their row, Escape
      closes only the question, and focus returns to where it came from

## Out of scope

Trading, risk and persistence logic. Pause and stop behaviour. The layout,
filter and wording changes, which follow in a separate change.
