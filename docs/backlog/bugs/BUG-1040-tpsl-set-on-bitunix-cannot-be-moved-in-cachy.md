---
id: BUG-1040
title: "Cachy takes a Bitunix position TP/SL for a partial one and can delete its stop"
type: bug
status: ready
priority: P1
milestone: none
editions: [community, pro, private]
area: exchange
data_class: none
adr: none
depends_on: []
---

# BUG-1040 — Cachy takes a Bitunix position TP/SL for a partial one and can delete its stop

## Symptom

A TP/SL for the whole position was set on Bitunix.

- The TP/SL window of the position in Cachy shows empty fields and **Create**
  instead of the existing levels and **Save**.
- Creating a take-profit there **deletes the position's stop**, without a warning.
- Dragging a level in the chart failed once with "a level of this plan has no
  quantity at the venue; nothing was sent, change it at the venue"
  (`tpSlQtyMissing`, trader screenshot, 2026-12-25). The TP/SL tab listed the TP
  with quantity 0. This one was not seen again.

## Evidence

**Demonstrated** (2026-12-27, live Bitunix account, hedge mode, 1.6.0-beta.748):

1. A position plan with a take-profit and a stop rested. The window offered
   **Create** with empty fields.
2. A new take-profit was entered, the stop left empty. Cachy sent `place-position`
   with `tpPrice` only.
3. Bitunix replaced the plan under the same id. The take-profit had the new price,
   **the stop was gone**. A separate partial stop stayed.

Shapes of a row in `get_pending_orders`:

| Plan | Price fields | `tpQty` | `slQty` |
|---|---|---|---|
| Position plan, take-profit only | `tpPrice` set, `slPrice` null | set | **set** |
| Position plan, both levels | both set | set | set |
| Partial take-profit | `tpPrice` set, `slPrice` null | set | null |
| Partial stop, also one attached to an entry | `slPrice` set, `tpPrice` null | null | set |
| Position plan after Cachy changed it as a partial one | `tpPrice` set, `slPrice` null | set | null |

Both quantities of a position plan equal the position size. No field names the
kind of plan. The last row was still listed by Bitunix as the position's plan.

**Not seen yet:** a partial plan with both levels in one row. An entry with both
levels produced two rows.

**Derived:** a live grid reads the same rows (`readPositionStopPlan`). It takes the
position plan for a partial one, finds no stop and no take-profit, and sends
`place-position` with its stop only. A take-profit in that plan is lost.

## Cause

`isPositionWide` (`src/services/trade/tpSlRestingPlan.ts`) and `scopeGuess`
(`src/services/tpslNormalize.ts`) expect a position plan to have no quantity.
Bitunix sends one for both levels, even for a level that is not set.

The window then uses `place-position`, which replaces the whole plan
([BUG-0687](BUG-0687-second-position-wide-leg-replaces-the-first.md)).

## Fix

- A row is a position plan when it has no quantity at all, or a quantity for a
  level without a price.
- With both levels and both quantities it is a position plan when each quantity
  equals the position size, otherwise a partial one. If the size is not known,
  Cachy does not guess.
- One function decides this for the window, the chart drag, the TP/SL tab and the
  live grid.
- The window reads the plan from the exchange right before it sends. If that plan
  has a level the form did not show, nothing is sent and the form says so. An
  existing plan is changed with both levels, never replaced.
- If the plan cannot be read, a request that names no stop is not sent. One that
  sets a stop is: no stop is worse than a lost take-profit (ADR-0031).
- Never guess a quantity. A partial level never becomes one for the whole position.

## Money consequence

A trader who adds a take-profit loses the stop and does not notice. The position
runs unprotected.

## Acceptance criteria

- [x] The real shape of the plan is recorded here (field names, which are empty)
- [ ] The window shows both levels of a Bitunix position plan and offers **Save**; the test fails without the fix
- [ ] A level at the exchange that the form did not show is never removed; the test fails without the fix
- [ ] An unreadable plan never leads to a request without a stop
- [ ] Both levels of a position plan can be moved in the chart and in the tab; the other one keeps its price
- [ ] A partial level never becomes one for the whole position
- [ ] A live grid that sets its stop keeps the take-profit of the position plan
- [ ] Verified live: after adding a take-profit and after moving one level, Bitunix shows the other one unchanged

## Out of scope

Creating partial TP/SL in Cachy. A partial plan that already exists must be moved
safely or refused. Drawing several levels in the chart
([BUG-1058](BUG-1058-chart-and-card-show-one-tpsl-per-symbol.md)).
