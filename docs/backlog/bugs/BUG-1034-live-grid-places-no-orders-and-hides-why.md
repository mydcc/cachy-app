---
id: BUG-1034
title: "A live grid places no orders and does not say why"
type: bug
status: specced
priority: P1
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: ADR-0027
depends_on: []
---

# BUG-1034 — A live grid places no orders and does not say why

## Symptom

A live short grid (SOLUSDT, 3 levels, 25 USDT, Bitunix in hedge mode) showed
"Active" but no order appeared in Cachy or on Bitunix. After a pause, "Resume
live" is refused with only "The grid action was refused." (trader report and
screenshots, 2026-12-25).

## Evidence

**Derived:** `gridRefusalKey.ts` maps every unlisted reason to that sentence,
including the message of a failed order placement (`firstError` in
`gridRuntime.ts`). The sidebar does not log the reason.

The actual reason is not known yet.

## Fix

Find the reason. Show it, or the venue's own message, at the grid; show on an
active grid why it has no resting order.

## Money consequence

The trader believes a grid is trading when it is not, and cannot tell whether
repeating the action is safe.

## Acceptance criteria

- [ ] The cause of this case is recorded here and covered by a test
- [ ] A refused placement names its reason at the grid
- [ ] An active grid without resting orders says why

## Out of scope

The grid's placement rules.
