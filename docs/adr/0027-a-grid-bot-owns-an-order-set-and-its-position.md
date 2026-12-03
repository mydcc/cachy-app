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
- Live grid execution before FEAT-0035 and its own gate decision.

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
  the levels above the start at once ("open position on creation") needs its
  own document field and its own worst-case display; until then it is not
  possible.

### What is now forbidden

- An opening order that is marketable when it is placed.
- A start that picks which levels rest without a live price.
