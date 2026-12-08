---
id: BUG-0912
title: A live grid's refused trend withdrawal is not retried until the next close
type: bug
status: done
assignee: claude
priority: P2
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: ADR-0031
depends_on: []
---

# BUG-0912 — A live grid's refused trend withdrawal is not retried until the next close

## Symptom

When a live grid's trend filter turns false and the venue refuses to cancel an opening order, the order keeps resting and can fill although the filter blocks entries. Nothing repeats the cancel before the next candle close.

## Evidence

*Derived.* The live `cancelOpeningOrdersOwnedBy` (`src/services/alertEngine/liveGridEnvironment.ts`) returns at once and does not throw on a venue refusal, so the runtime records the filter's answer as handled.

## Cause

The withdrawal's result does not reach the caller.

## Fix

Let the runtime learn of a failed withdrawal and repeat it while the filter stays false.

## Acceptance criteria

- [x] A test reproduces the defect and fails without the fix
- [x] The test passes with the fix

## As built

Branch `fix/grid-trend-withdrawal-retry`. While the filter blocks and an opening of the grid still rests, the pass withdraws it again, at most every 10 s (price tick or book change). Every trend withdrawal waits for the venue's answer, which also fixes a second defect: a refused trend cancel made the next stop fail once with `cancel-failed`.

## Out of scope

Exits, counter-orders and stop-out.

## Links

- BUG-0911
- ADR-0031
