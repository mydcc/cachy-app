---
id: BUG-0897
title: A trailing grid shifts its window without passing the liquidation gate
type: bug
status: done
priority: P1
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: ADR-0027
depends_on: [BUG-0896]
assignee: claude
---

# BUG-0897 — A trailing grid shifts its window without passing the liquidation gate

## Symptom

A trailing long grid moves its ladder up one step on a close beyond the next
line (FEAT-0872). The shifted window sits at higher prices, so its notional and
the distance from its lowest level to a fixed stop both change. Nothing asked
whether the shifted window still clears the venue's leverage tier for its
notional, or still liquidates beyond its stop.

## Evidence

**Demonstrated.** A test in `gridRuntime.test.ts` starts a window of notional
7040 (tier 1, up to 10x) and trails it to 7240 (tier 2, up to 2x) at a stated
leverage of 5. Before the fix `trailShifts` became 1 and the grid placed orders
the venue limits to 2x. It fails without the fix.

A second finding came out of the fix: with a fixed `stop_out` of 38000 at 10x,
the start window just clears its stop and the shifted one does not (`stop_out`
conditions do not move with the window). Seven existing trailing tests used
that setup and now state 5x.

## Cause

Start and resume run `liquidationGateOf` (ADR-0027 point 17). `trailOnClose`
only checked that the next window can be built (`ladderOf`) and then wrote
`trailShifts`.

## Fix

`trailOnClose` runs the same gate on the shifted window before it writes
`trailShifts`. A refusal, or a risk the trader did not accept at the start,
keeps the old window and logs the reason. The check is repeated on the next
close.

Money consequence: the grid keeps trading the old window instead of placing
orders the venue rejects or that liquidate before the stop. Fail closed.

## Acceptance criteria

- [x] A test reproduces the defect and fails without the fix
- [x] The test passes with the fix
- [x] A window the gate accepts still shifts (existing trailing tests)

## Out of scope

- Moving `stop_out` conditions with the window.
- Findings 2 to 7 of the document reconciliation (own entries).
