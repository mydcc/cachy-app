---
id: FEAT-0871
title: Neutral grid with a buffer line at the start price
type: feature
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: alerts
data_class: none
adr: ADR-0027
depends_on: [BUG-0875]
assignee: opencode
branch: feat/grid-neutral-side
---

# FEAT-0871 — Neutral grid with a buffer line at the start price

## Problem

A grid is long or short. A trader who expects a sideways market and wants to
earn on both swings has no neutral mode.

## Proposal

ADR-0027 point 14: `side: "neutral"` in core and TS types; two reservations
(`findGridSlotConflict` for both sides); levels below the start price open
longs, above it shorts; the line nearest the start price is a buffer with no
opening order; stop closes both positions; editor side option, worst case per
direction, PnL split per side.

## Acceptance criteria

- [x] Core accepts `neutral`; a relative neutral range states its stop on both sides.
- [x] A neutral start refuses while either side holds a foreign position or bot.
- [x] No opening order is ever placed on the buffer line (test at several start prices).
- [x] Long cells counter one step up, short cells one step down; fills attribute to the right position.
- [x] A stop cancels every order and closes both positions.
- [x] The editor offers neutral and shows the worst case of each direction.

## Out of scope

Trailing a neutral grid (point 15), live execution.

## Open questions

None.

## Links

ADR-0027 point 14, ADR-0026, `src/services/alertEngine/gridRuntime.ts`, `src/lib/calculators/gridLadder.ts`
