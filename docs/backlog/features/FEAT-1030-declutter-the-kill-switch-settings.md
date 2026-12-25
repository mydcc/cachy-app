---
id: FEAT-1030
title: "Redesign the kill switch area in Settings with less red and less text"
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

# FEAT-1030 — Redesign the kill switch area in Settings with less red and less text

## Problem

Reported 2026-12-25 by the owner.

- The kill switch area has a large red background that is unpleasant to read.
- There are too many hints; the area is mostly text instead of controls.
- The input fields are wider than their values need.

The same text overload shows elsewhere: under Confirmations, two switches come
with seven lines of text. That is an example of the problem, not part of this item.

## Proposal

Redesign the kill switch area: controls first, short labels, compact fields, red
only as a small accent.

**Note for the implementing agent:** hint texts are not the problem and may be
used. The problem is a missing UI/UX concept: agents stack switch, hint line,
hint line, heading, one below the other. Design an interface that has a planned
place for explanations. The owner: "We are building a trading platform, not a
book."

## Money consequence

The kill switch must stay recognisable and its state unambiguous. A text that is
removed must not be the only place that says what the switch does not do.

## Acceptance criteria

- [ ] No large red surface; the active state is still obvious at a glance
- [ ] Controls dominate; explanations sit in a planned place instead of stacked
      lines under each control
- [ ] Input fields are sized to their values
- [ ] Theme variables only; switch behaviour and limits are unchanged

## Out of scope

The kill switch logic and the Confirmations page.

## Open questions

Which texts may go entirely, and which move behind a tooltip?

## Links

- [FEAT-0526](FEAT-0526-kill-switch-explained-and-configurable-in-settings.md) — added the explanations
- [FEAT-0800](FEAT-0800-settings-trading-tooltips.md) — help text moved into tooltips
- [FEAT-1027](FEAT-1027-hints-must-not-move-the-layout.md)
