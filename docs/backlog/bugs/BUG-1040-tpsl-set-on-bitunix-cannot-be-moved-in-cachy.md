---
id: BUG-1040
title: "Cachy takes a Bitunix position TP/SL for a partial one and can delete its stop"
type: bug
status: done
priority: P1
milestone: none
editions: [community, pro, private]
area: exchange
data_class: none
adr: ADR-0031
depends_on: []
---

# BUG-1040 — Cachy takes a Bitunix position TP/SL for a partial one and can delete its stop

## Symptom

A TP/SL for the whole position was set on Bitunix.

- The TP/SL window of the position in Cachy shows empty fields and **Create**
  instead of the existing levels and **Save**.
- Creating a take-profit there **deletes the position's stop**, without a warning.
- Dragging a level in the chart failed once because Bitunix named no quantity for one
  of the two levels (message `tpSlQtyMissing`, trader screenshot, 2026-12-25). The
  TP/SL tab listed the TP with quantity 0. This one was not seen again.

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

A position plan that was placed through the API position endpoint, as Cachy and the
live grid do it, carried **no** quantity at all. The `id` of a row never equalled its
`positionId`, so it does not tell the plans apart either.

**Not seen yet:** a partial plan with both levels in one row. An entry with both
levels produced two rows.

**Derived:** a live grid that has to write its stop reads the same rows
(`readPositionStopPlan`). It takes the position plan for a partial one, finds no stop
and no take-profit, and sends `place-position` with its stop only. A take-profit in
that plan is lost.

## Cause

`isPositionWide` (`src/services/trade/tpSlRestingPlan.ts`) and `scopeGuess`
(`src/services/tpslNormalize.ts`) expect a position plan to have no quantity.
Bitunix sends one for both levels, even for a level that is not set. The socket path
has the same rule: `updateFromWs` (`src/stores/tpsl.svelte.ts`) calls a level partial
as soon as a message names a quantity, and never takes that back.

The window then uses `place-position`, which replaces the whole plan
([BUG-0687](BUG-0687-second-position-wide-leg-replaces-the-first.md)). It decides from
what it read when it opened, not from what rests when it sends.

## Fix

One function reads the kind of a plan from the whole row. The window, the chart drag,
the TP/SL tab, the socket path and the live grid all use it. Only a quantity above 0
counts; null, empty and `"0"` mean "none".

| Row | Kind |
|---|---|
| No quantity on either level | position |
| A quantity on a level without a price | position |
| One level with price and quantity, nothing on the other | partial |
| Both prices, only one quantity | partial, and refused as today: the missing quantity is not guessed |
| Both prices, two different quantities | partial |
| Both prices, equal quantities, equal to the position size | position |
| Both prices, equal quantities below the position size | partial; while no position plan is found, no new one is placed beside it |
| Both prices, equal quantities, size not known or smaller than the quantity | unknown |
| A quantity that is present but no number above or equal to 0 | unknown, never read as "none" |

- **Unknown sends nothing** and says why. A row of this kind also blocks placing a
  new plan while no position plan is found.
- The size is read from the exchange in the same step as the plan, not taken from the
  screen.
- The window reads the plan again right before it sends, in the per-symbol queue that
  the chart drag and the grid use. If the resting levels differ from the form in any
  way (added, removed, moved, or another kind) from the levels the form was opened with,
  nothing is sent and the form says so.
- An existing position plan is changed with **both** levels (`modify-position`), never
  replaced. `place-position` is only used when no row of this position can be its plan.
- The retry that places the stop of an entry reads the plan the same way. It keeps a
  take-profit that rests. Unread it sends only when the plans could not be read right
  after the entry.
- On a plan for the whole position, a limit order on either level stops a move from the
  chart or the tab: the request would rewrite it as a market order.
- After a new plan was placed, the levels that rested before are read again. A level
  that is gone is named to the trader.
- If the plan cannot be read, nothing is sent from the window, the chart or the tab,
  also when a stop is named. The one exception belongs to the live grid, as
  [BUG-1039](BUG-1039-live-grid-silently-resets-a-manually-set-stop.md) built it under
  ADR-0031 (decision 5): the first stop of a position that this session's own fills
  opened in full, read back afterwards, with a lost take-profit named.
- A partial level never becomes one for the whole position, apart from the two
  full-size cases below.

**Decided residual:** a row with one level over the full size stays partial. It has the
same shape as a stop that an entry attaches, and such a stop stayed when a position
plan was placed beside it. Refusing would block the most common case. The deformed
shape in the last row of the first table comes from Cachy's old partial change, which
this item ends. Should a level be lost all the same, the read after placing names it.

**Decided trade-off:** a partial plan with both levels equal to the position size looks exactly
like a position plan. It is treated as one, because `modify-position` names both
levels: no stop is lost, at worst the old levels stay as well and are visible.
Refusing would block the most common case, both levels set together on Bitunix.

**What remains:** a change made on Bitunix between the read and the request cannot be
excluded. The exchange has no conditional write.

## Money consequence

A trader who adds a take-profit loses the stop and does not notice. The position
runs unprotected.

## Acceptance criteria

- [x] The real shape of the plan is recorded here (field names, which are empty)
- [x] The window shows both levels of a Bitunix position plan and offers **Save**; the test fails without the fix
- [x] A take-profit set where a stop rests is sent together with that stop; the test fails without the fix
- [x] A level that was added, moved or removed on the exchange after the form opened stops the request; the test fails without the fix
- [x] An unreadable plan sends nothing from the window, the chart and the tab; the grid exception above is unchanged; the test fails without the fix
- [x] A level that a new plan removed is named to the trader; the test fails without the fix
- [x] An unknown kind sends nothing and names the reason; with such a row and no position plan, saving places no new plan either; the test fails without the fix
- [x] A change of kind at unchanged prices stops the window request, and a save that starts during a chart drag of the symbol waits and reads after it; the test fails without the fix
- [x] What is sent is decided with the size read from the exchange, also when the size on the screen differs; the test fails without the fix
- [x] An unreadable quantity or trigger type on a leg that would be rewritten sends nothing
- [x] Each row of the table above has a test, including a quantity of `"0"` and an unknown position size
- [x] Both levels of a position plan can be moved in the chart and in the tab; the other one keeps its price
- [x] A partial level never becomes one for the whole position, apart from the two full-size cases decided above; the test fails without the fix
- [x] A socket message that names a quantity does not turn a position plan into a partial one
- [x] A live grid that sets its stop keeps the take-profit of the position plan; the test fails without the fix
- [x] A live grid still keeps a stop that is its own or closer ([BUG-1039](BUG-1039-live-grid-silently-resets-a-manually-set-stop.md))
- [x] Emptying a level that rests is refused as today, with the way to remove it (the TP/SL tab)
- [x] New texts exist in German and English and are announced as an alert
- [ ] Verified live: after adding a take-profit and after moving one level, Bitunix shows the other one unchanged

## Out of scope

Creating partial TP/SL in Cachy. A partial plan that already exists must be moved
safely or refused. Drawing several levels in the chart
([BUG-1058](BUG-1058-chart-and-card-show-one-tpsl-per-symbol.md)).
