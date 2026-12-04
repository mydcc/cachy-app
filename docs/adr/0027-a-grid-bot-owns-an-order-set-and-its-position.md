# ADR-0027: A grid bot owns an order set and the position it accumulates

- **Status:** Accepted (2026-11-23)
- **Date:** 2026-11-06
- **Deciders:** mydcc

## Context

Nothing in the repository represents a grid bot: there is no document field, no
runtime, no UI and no backlog item. The current model is one bot to zero or one
position ([`ADR-0026`](0026-a-bot-owns-the-position-it-opens.md)), which fits a
conditional entry order but not a ladder.

A grid is a different shape: many resting limit orders around a base price, a
position that accumulates as levels fill, and a budget that is shared across the
whole ladder. The paper exchange already supports resting orders, partial fills
and attached plans (`src/services/paperExchange.ts`), so the execution
primitives exist. What does not exist is a way to say "these twelve orders are
one strategy and the exposure they build is one position".

Modelling a grid as N independent bots would lose the shared budget, the shared
stop-out, and the ability to pause the whole ladder; modelling it as one limit
order would lose the rebalancing. A grid needs its own ownership shape.

## Decision

**1. A grid bot is a bot kind with its own parameters.** The document carries
`grid`: lower and upper price, level count, spacing (`arithmetic` or
`geometric`), size per level or total budget, an optional trend filter, and a
stop-out rule set. The parameters are validated by the core like any other
strategy field and are part of the content hash.

**2. It owns an order set, not a single order.** Every resting order created by
the grid carries `ownerBotId`; the net position accumulated by those fills
belongs to the same bot. Ownership is per `(symbol, side)` as in ADR-0026, with
the grid's whole ladder counted as one owner.

**3. The lifecycle is explicit.** `armed → placing → active → paused →
stopping → closed`. Pausing stops new placements and leaves protective exits
running. Stopping cancels the resting orders and closes the owned position
through `OrderGate`; it never leaves orphaned orders behind.

**4. Fills rebalance the ladder.** A filled buy level becomes eligible for a
sell level one step up (and the mirror), within the configured range. The
rebalance is a function of the book and the grid parameters, not of a hidden
per-level state machine that a reload would lose.

**5. Budget and fees are decimal.** The ladder's total exposure, the reserved
budget and the fees are `Decimal` values; no grid arithmetic uses native
numbers. The paper account's fee model applies per fill, as it does today.

**6. Paper first.** A grid runs on the paper account. Live execution stays
[`FEAT-0035`](../backlog/features/FEAT-0035-autonomous-execution-agent.md) and
needs its own gate decision; this ADR does not authorise it.
_Amended by [ADR-0031](0031-a-live-grid-trades-one-account-inside-the-traders-own-limits.md):
the gate decision is taken there, decoupled from FEAT-0035._

**7. Netting must be explicit.** A grid declares whether it nets against
existing exposure on the symbol or refuses to start when a manual position
exists. It may not silently mix with exposure it does not own. Point 8 settles
which: a grid refuses.

**8. A grid is hedge-style and one-sided (decided 2026-11-23).** The paper book
keys positions by `(symbol, side)`, keeps a long and a short side by side, and
merges a same-side add into the existing position without re-attributing it
(`applyOpen` in `src/services/paperExchange.ts`). Netting a grid against a
same-side position would therefore pour its fills into exposure it does not own
and lose their attribution. So a grid is either a long grid (buy levels open,
sell levels close) or a short grid (the mirror), it reserves exactly one
`(symbol, side)`, and it refuses to start while that side holds a manual
position or another bot. The opposite side stays independent. A neutral grid
holding both sides would need two reservations and is out of scope until
ADR-0026 is extended for it.

**9. The trend filter withdraws entries, never exits (decided 2026-11-23).**
When the filter turns false, the grid cancels its resting, unfilled opening
orders; counter-orders on filled levels, protective exits and the stop-out stay.
When it turns true again, the ladder is rebuilt from the document and the book
(point 4). Merely vetoing *new* levels is rejected: in an adverse trend the
resting opening orders are exactly the ones that fill, so such a filter would
protect almost nothing.

**10. A grid is sized by a quote budget (decided 2026-11-23).** The document
carries a total budget in the quote currency, split evenly across the levels.
Each level's quantity is rounded down to the symbol's quantity step, so the
ladder never exceeds the budget. `percent_risk` sizing is refused for a grid,
because a ladder has no single stop distance. Before start, the editor shows the
worst-case loss — every opening level filled, the stop-out executed, fees on
both legs included — as an amount and as a share of the paper account.

## Consequences

### What this enables

- A second bot shape that reuses the same rule store, the same gate and the same
  journal, without pretending to be a conditional entry order.
- One row in the sidebar for a whole ladder, with its level progress and its
  accumulated PnL.
- A stop-out that is testable: cancel all, close the owner's position, leave
  nothing resting.

### What this costs

- A new document shape and a runtime that manages many orders per symbol; the
  paper book and its UI currently assume a handful of orders.
- Rebalance and restart semantics that need their own tests, because a reload in
  the middle of a ladder is the normal case, not an edge case.
- More risk surface: a grid can accumulate quickly, so budget and stop-out
  limits are not optional.

### What is now forbidden

- A grid that adds to a same-side position it does not own, or one that holds
  both sides of a symbol.
- A trend filter that leaves resting opening orders in the book while it reads
  false.
- A grid whose resting orders are indistinguishable from manual orders.
- A pause that leaves the ladder placing new orders.
- A stop that cancels the ladder but leaves the position open, or closes the
  position but leaves orders resting.
- Live grid execution outside the gate decision of
  [ADR-0031](0031-a-live-grid-trades-one-account-inside-the-traders-own-limits.md).

## Alternatives considered

- **N independent bots, one per level.** Rejected: no shared budget, no single
  pause, no single stop-out, and N journal identities for one strategy.
- **One large limit order with a take-profit.** Rejected: that is a bracket, not
  a grid; it cannot rebalance.
- **A market-making engine in the rule core.** Rejected for now: the core
  evaluates conditions on candles, and a grid is an execution policy, not a
  condition. Keeping it out of the evaluator preserves ADR-0012's division.
- **No grid support.** Rejected: the product goal is a bot system, and a grid is
  the shape most traders ask for after the conditional bot.

## Amendment (2026-12-01): a one-shot start trigger and a range relative to the start (FEAT-0851)

- **Amendment status:** Accepted (2026-12-01) — decisions taken by @mydcc on
  2026-12-01; accepted with the review and merge of FEAT-0851 (#4673)
- **Deciders:** @mydcc

### Context

A grid starts only by hand, at a fixed range. A trader who wants a ladder
"once BTC closes above 60 000, ±5 % around wherever it is then" has to watch
for the close and then retype the range. Both halves change what the grid
does without a person confirming it at the moment it happens: the start
places every opening order, and the range decides where they rest. That is a
change to points 1 and 3 above, so it is decided here and not in code.

### Decision

**11. A grid may wait for a one-shot start trigger.** The document carries an
optional `start_trigger`, an ordinary `Condition` validated at the trigger site
and evaluated by the core on each close of `evaluation_timeframe`, like the
trend filter and the stop-out. The lifecycle gains `waiting` between `armed`
and `active`: starting a grid that has a trigger arms it, and it waits. A
waiting grid holds no orders, reserves no `(symbol, side)` and no budget, and
may be disarmed back to `armed`. It cannot be edited while it waits.

- **It fires once.** The first close on which the trigger reads true starts
  the grid. An indeterminate reading does not fire and does not consume it.
- **A refused start consumes it** (decided 2026-12-01). When the triggered
  start is refused — the slot is held, the budget does not fit, paper trading
  is off, the book is unreadable — the grid goes to `closed` with the reason
  `start_refused` and says so. It does not retry on a later close, because a
  later start would happen at a price and time nobody chose.
- **Each run waits again** (decided 2026-12-01). Starting a closed grid that
  has a trigger arms it again; the trigger is one-shot per run, not per
  document.

**12. A grid's range may be relative to its start.** Instead of `lower_price`
and `upper_price` the document may carry `relative_range`: `below_pct`,
`above_pct` and `stop_pct`, each a percentage of an anchor price. A document
carries one form or the other, never both.

- **The anchor is a closed candle** (decided 2026-12-01). For a triggered
  start it is the close of the candle the trigger fired on; for a manual start
  it is the close of the last closed candle of `evaluation_timeframe`. Both
  are deterministic and replayable, unlike a live mark price.
- **The anchor is runtime state, not strategy.** It is written to the grid's
  runtime record when the run starts and read back on every reload, so the
  ladder is rebuilt from the same prices (point 4). The document, and with it
  the content hash, does not change when a run starts.
- **A relative range carries its own stop** (decided 2026-12-01). An absolute
  stop-out price can land inside a ladder whose position is not known until
  the start, so a relative range must state `stop_pct`, beyond the range on
  the grid's losing side: below `lower` for a long grid
  (`stop_pct > below_pct`, `stop_pct < 100`), above `upper` for a short one
  (`stop_pct > above_pct`). The core resolves it with the range and reads it on
  each close of `evaluation_timeframe`; a close at or through it stops the
  grid, exactly as a `stop_out` condition does. The `stop_out` list may then be
  empty; further conditions stay allowed.
- **A relative range is allowed for manual starts too** (decided 2026-12-01),
  so there is one rule for what a relative range means.

The range resolution is a core function: anchor and document in, `lower`,
`upper` and the stop price out, all `Decimal`. The runtime never computes it.

### Consequences

- An unattended start becomes possible. It is bounded by everything a manual
  start is bounded by — paper only, the slot check, the budget check — and by
  a mandatory stop on a relative range.
- The worst-case loss of a relative grid is known only at the start. The
  editor shows it for the current price as an estimate and says so.
- A grid's slot and budget are not held while it waits, so a waiting grid can
  lose its start to another bot. It then closes with `start_refused` instead
  of starting later.

### What is now forbidden

- A triggered start that retries after a refusal.
- A relative range without a stop beyond it, or one whose anchor is a live
  price rather than a closed candle.
- A run that recomputes its range after it started.

## Amendment (2026-12-03): opening orders rest on the maker side (BUG-0875)

- **Amendment status:** Accepted (2026-12-03) — decided by @mydcc on
  2026-12-03; accepted with the review and merge of BUG-0875
- **Deciders:** @mydcc

### Context

Point 4 says how the ladder rebalances, but not where it may rest. The runtime
placed the opening order of every level, including buy levels above the market
of a long grid. Those orders are marketable, so a start bought most of the
ladder at once, at the taker fee and above the market — a position nobody
asked for (BUG-0875).

### Decision

**13. An opening order rests on the maker side of the live price.** A long
grid places a level's buy only below the paper exchange's live price, a short
grid a level's sell only above it. A level on the other side is held back and
placed when the price passes it. Closing orders are not held back: a close that
crosses the market takes the profit it was placed for.

- **The live price decides placement, not the range.** The anchor of a
  relative range stays a closed candle (point 12); the live price only decides
  which of the resolved levels may rest now.
- **No live price, no start.** A start without a live price for the symbol is
  refused (`price-unavailable`); the runtime does not guess a side.
- **Opening at the start on purpose is a separate decision.** A grid that buys
  the levels above the start at once ("open position on creation") states it
  in its own document field, `open_on_start` (FEAT-0870), off unless set and
  part of the strategy hash. Only the start of a run opens through the price,
  each level at its own line and at the taker fee: a long grid's buy fills at
  the live price, a short grid's sell at its line. Every later pass holds those
  levels back as above. The editor states before the start how many levels open
  at once, their notional and their fee, estimated at the last closed candle.

### What is now forbidden

- An opening order that is marketable when it is placed, except at the start
  of a run whose document states `open_on_start`.
- A start that picks which levels rest without a live price.

## Amendment (2026-12-03): neutral grid, trailing, intra-candle stop, liquidation gate

- **Amendment status:** Accepted (2026-12-03) — decided by @mydcc on
  2026-12-03 after the first paper test of the grid bot; accepted with the
  review and merge of FEAT-0871 to FEAT-0874
- **Deciders:** @mydcc

### Context

Point 8 kept the neutral grid out, point 12 forbade moving a range after the
start, the stop-out was read only on a close of `evaluation_timeframe`, and the
liquidation estimate of FEAT-0867 only warned. The test showed what each costs:
a range that the price leaves stops earning, a stop read once an hour can exit
far beyond its price, and a paper account that never liquidates shows results
a live account would not have.

### Decision

**14. A grid may be neutral.** The document may state `side: "neutral"`. A
neutral grid reserves both `(symbol, long)` and `(symbol, short)` and owns one
position on each, each attributed to it as ADR-0026 point 2 requires; it
refuses to start while either side holds a position or a bot it does not own.
Below the start price its levels open longs that close one step up; above it
they open shorts that close one step down. **The line nearest the start price
is a buffer:** it carries no opening order on either side, so no interval is a
long cell and a short cell at once and no opening order collides with a
closing one. A stop closes both positions and cancels the whole order set. The
worst case is the larger of the two directions, each with every level on its
side filled. This extends ADR-0026 by the second reservation only; ownership
stays one owner per position.

**15. A grid may trail in its profitable direction only.** The document may
carry `trailing { max_shifts, limit_price }`: a long grid trails up, a short
grid down, a neutral grid not at all. After a close of `evaluation_timeframe`
beyond the range by one more step (`upper + step` for a long grid), the range
moves by exactly one step: the farthest opening level on the losing side is
withdrawn if it holds nothing, a new level is added on the winning side.

- **Fixed base quantity per level.** A shifted level keeps the base quantity
  of the level it replaces. A constant quote amount per level would sell more
  base on the way back than it bought and turn a long grid into a short one.
- **Bounded.** It stops shifting after `max_shifts` shifts or when the new
  outer line would pass `limit_price`; both are required.
- **Deterministic.** The shift count lives in the run's runtime record, not in
  the document, and is derived only from closed candles; the range is shifted
  by whole steps, never re-anchored. This is the one exception to "a run that
  recomputes its range after it started" (point 12).
- **The stop of a relative range moves with it**, by the same steps; `stop_out`
  conditions do not move.
- Trailing against the grid's direction (a long grid down) is not offered: it
  buys further into a falling market, which is what the lower bound is for.

**16. A price stop fires on the mark price, not at the close.** A stop that is
a pure price threshold — the stop of a relative range, or a top-level
`stop_out` comparison or cross of a price field against a constant — is checked
against every settled mark price and stops the grid when it is reached. Where
the feed carries no mark price, the last price is read instead, the way the
paper account values a position. Every other stop condition (indicators,
account values, groups) stays on the close of `evaluation_timeframe`, where it
has a meaning.

**17. A start whose liquidation comes before its stop is refused.** The
pre-start path liquidation of FEAT-0867 becomes a gate, at the leverage the
grid will fill at:

- Liquidation before the price stop, or a leverage above the exchange limit
  for the ladder's notional: the start is refused. The editor states the
  highest whole leverage whose liquidation lies beyond the stop and applies it
  with one click.
- No price stop can be derived (indicator stops only), or the maintenance tiers
  are unknown: the start needs an explicit confirmation naming the reason.
- Liquidation beyond the stop: shown, as before.

### Consequences

- A neutral grid occupies both sides of a symbol; no manual position on either
  side can coexist with it.
- A trailing grid's live range differs from its document; the runtime record
  and the UI show the shifted range and the shift count.
- A price stop no longer waits for a close, so a wick through it stops the
  grid. Mark price, not last price, keeps that to the moves the exchange itself
  would liquidate on.

### What is now forbidden

- A neutral grid that places an opening order on the buffer line.
- Trailing with a constant quote amount per level, without both bounds, against
  the grid's direction, or triggered by anything but a closed candle.
- Reading a pure price stop only at the close.
- Starting a grid whose estimated liquidation lies before its price stop.

## Amendment (2026-12-04): a grid states its own leverage (FEAT-0876)

- **Amendment status:** Accepted (2026-12-04) — decided by @mydcc on
  2026-12-04; accepted with the review and merge of FEAT-0876 (#4741)
- **Deciders:** @mydcc

### Context

Point 17 checks a grid's liquidation at the leverage it will fill at. A grid
that states no leverage of its own (FEAT-0869 kept that optional) fills at the
account's leverage when each level fills, not when it started, so raising the
account leverage after start books fills at a leverage the gate never checked.
A resume was not checked at all.

### Decision

**18. Every grid states its own leverage, and a resume is gated like a
start.** The account fallback goes. The leverage is part of the document:
hashed, visible, in the backup; changing it is an edit, which the gate checks
again. The editor requires it and prefills the account's leverage for the
symbol.

- The document schema keeps `leverage` optional, so a grid stored before this
  still loads, evaluates, reconciles and stops. A start, an arming or a resume
  of such a grid is refused (`leverage-required`); while it runs, it keeps
  closing its open levels, withdraws its resting opening orders and places no
  new one. One already waiting for its trigger stays armed and is refused
  when the trigger fires; the list names the missing leverage before that.
- A resume runs the gate of point 17 on the run's current window and the stop
  that moved with it. A risk the trader accepted for this run's strategy is
  not asked again; an edit asks again. A confirmation covers the risks the
  trader was shown, not one that appeared since.

Pinning the gated leverage in the runtime record was the alternative; it was
rejected because the number the bot uses would live outside the document and
need its own rules for edit, restart and restore.

### What is now forbidden

- An opening fill at a leverage the grid does not state.
- A resume that skips the liquidation gate.
