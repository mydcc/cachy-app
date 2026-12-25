---
id: FEAT-1027
title: "Show hints without moving the layout"
type: feature
status: idea
priority: P2
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: []
---

# FEAT-1027 — Show hints without moving the layout

**Before any design or code: interview the owner** to work out the solutions.

## Problem

Reported 2026-12-25. Hints appear directly below the element they belong to. Each
time one appears, even briefly, everything below it moves. The interface jumps
and feels restless.

## Proposal

Open. Options to compare in the interview: reserved space, an overlay anchored to
the field, a fixed message area per panel, or a short delay for hints that
usually disappear again.

## Money consequence

A button that moves while the trader clicks can turn into a click on another one.

## Acceptance criteria

- [ ] The interview is held and its decisions are recorded here
- [ ] The hints that move the layout are listed
- [ ] A test shows that a hint appearing does not move "Place Order"
- [ ] Blocking reasons stay visible and are announced to screen readers

## Out of scope

The wording of the order panel hints
([BUG-1021](../bugs/BUG-1021-order-panel-hints-do-not-say-what-to-do.md)).

## Open questions

All design decisions: see the interview note at the top.

## Links

- [BUG-1021](../bugs/BUG-1021-order-panel-hints-do-not-say-what-to-do.md) — includes a hint that flickers with the price
