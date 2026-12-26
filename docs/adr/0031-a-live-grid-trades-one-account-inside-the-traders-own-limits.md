# ADR-0031: A live grid trades one account, behind the gate and inside the trader's own limits

- **Status:** Proposed
- **Date:** 2026-12-04
- **Deciders:** mydcc

## Context

ADR-0027 point 6 keeps every grid on the paper account and ties live
execution to [`FEAT-0035`](../backlog/features/FEAT-0035-autonomous-execution-agent.md)
"and its own gate decision". FEAT-0035 is a different thing: an agent that
*picks* a strategy and trades it without a human. A grid picks nothing. The
trader writes the document — range, levels, budget, stop, leverage
(ADR-0027 point 18) — and starts it; the runtime only keeps that order set in
place. Waiting for M9 would hold a trader-authored strategy hostage to an
autonomy question it does not raise.

What exists today:

- **The gate.** Every order passes `orderGate` (FEAT-0011). FEAT-0013's limits
  are registered there (`registerRiskLimitCheck`, `src/services/rmsService.ts`)
  and so is the kill switch, whose scope (`rmsService.killSwitchBlocks`) blocks
  openings and grid placements and lets reduces and cancels through. Its
  automatic engagement on daily loss is FEAT-0526. For `kind: "grid"`,
  `checkLimits` runs daily loss, open positions, leverage and position size,
  not loss per trade: a grid has a stop-out, not a per-slot stop. The limits
  and the daily-loss counter are one device-wide set, not per account
  (`src/stores/riskLimits.svelte.ts`).
- **Provenance.** The gate refuses every `origin: "bot"` intent outside paper
  and a `kind: "grid"` intent that is not a paper bot order
  (`src/services/orderGate.ts`, BUG-0494); the trade service repeats the
  refusal (`src/services/tradeService.ts`). A live grid order is impossible
  until a decision narrows that.
- **The account binding.** ADR-0028 decision 2: a `send` bot stores an
  explicit exchange account id *beside* its document, written once and never
  re-resolved from the active account.
- **The document.** `consequence_level` is hashed
  (`GRID_EXCLUDED_FROM_HASH`, `technicals-wasm/src/rule/grid.rs`) and the core
  refuses a non-`simulate` grid (`GridPaperOnly`), as does
  `isGridPaperOnly` (`src/services/alertEngine/botAccount.ts`).
- **The runtime.** It runs in the browser. Its price stop is checked on each
  settled tick; placement, stop-out and close use paper ports
  (`GridRuntimeEnvironment`, `src/services/alertEngine/gridRuntime.ts`).
  Nothing of it runs while the tab is closed, the machine sleeps or after a
  crash. Grid orders carry deterministic client ids
  (`grid:<id>:s<n>:open|close`), sent as `clientId`.
- **The venue.** Bitunix accepts `POST_ONLY` limits and `clientId`, cancels by
  `orderId` or `clientId`, limits `place_order` to 10 requests per second per
  user, pushes private `order` and `position` updates, and offers one
  position TP/SL per position that closes the position's *current* quantity
  at market on a mark- or last-price trigger
  (`docs/bitunix-api/06_tp_sl.md`, `07_trade.md`). Leverage and margin mode
  are per-symbol account settings, position mode is account-wide and cannot
  change while anything is open (`docs/bitunix-api/02_account.md`). The
  liquidation gate of ADR-0027 point 17 models isolated margin only
  (`src/lib/calculators/gridLiquidation.ts`).
- **The journal.** Daily loss is summed from non-paper journal entries
  (`rmsService.assessDailyLoss`); live entries arrive today only through a
  manual history sync, and a sync older than the UTC day makes the day
  incomplete, which refuses openings.

The owner decided on 2026-12-04: decouple live grids from FEAT-0035; start
with Bitunix; refuse a live start unless the trader's limits are set; protect
a live grid at the venue while Cachy is not running; make going live a
derived copy; check the venue's account settings and refuse, never change
them.

## Decision

1. **A live grid is decided here, not by FEAT-0035.** It is a trader-authored
   grid at `consequence_level: "send"`. FEAT-0035 keeps the question of a
   strategy nobody authored.

2. **Going live makes a derived copy.** "Run live" writes a new `send` grid
   with `provenance.derived_from_hash` pointing at the paper grid it came
   from. It has its own hash; the paper grid and its track record stay as
   they were. The core accepts `send` for a grid; `GridPaperOnly` is replaced
   by the refusals of this ADR.

3. **It trades exactly one Bitunix account, bound at confirmation.** The
   account id is stored beside the document (ADR-0028 decision 2) when the
   trader confirms a live start or arms a live trigger — never when a trigger
   fires. A triggered start uses the stored binding or refuses with
   `account_unavailable`. Any other venue is refused with a named reason until
   it has its own adapter and passes the conformance tests.
   The binding is for the grid's life: a start or an arming on another account
   is refused (`account_unavailable`), never a rebinding (BUG-0890).

4. **Every order goes through the gate; the gate learns the live grid.**
   Provenance stays `origin: "bot"`. The gate and the trade service admit a
   bot-origin `grid` or `reduce` intent outside paper only when it names a
   running live grid whose stored account is the executing account. An
   opening (`grid`) also needs the run active and its readiness (decision 6)
   to hold at approval time; a close (`reduce`) does not, so switching live
   grids off or unsetting a limit mid-run stops new openings without trapping
   the position — as the kill switch lets closes through. A cancel (`cancel`)
   is admitted on a live grid in any state, because withdrawing its resting
   orders is the last thing a stop-out or an account switch does; the gate
   still checks the order identity it carries. That is a narrower check, not
   a bypass: everything else the gate checks still runs. FEAT-0013's limits and
   the kill switch apply as described above; the switch stops new openings
   mid-run, lets closes and cancels through, and does not unwind the
   position.

5. **Every live position carries a stop at the venue.** At the first fill of
   each direction the runtime places the position TP/SL at the grid's price
   stop, triggered on mark price. It is the backstop for every moment Cachy
   does not run; the in-app stop-out (ADR-0027 points 3 and 16) stays the
   primary path. A live grid without a price stop is refused. If the venue
   stop cannot be placed or later disappears, the grid stops placing
   openings and says so.
   The grid's price is the widest the stop may be, not the only one
   (BUG-1039, owner decision 2026-12-26). A stop the trader moved closer to
   the price still protects and is kept, if it covers the whole position and
   the mark price has not passed it. Triggered on mark price it does not halt
   the openings; triggered on the last price it is kept and named, and the
   grid opens nothing new. A missing or wider stop is restored, and when the
   grid's own stop moves, the tighter of the two holds. A write that changes
   a resting TP/SL plan carries both legs as read right before it, so a
   take-profit the trader set survives and a deleted one stays deleted. A
   plan that cannot be read is not written to; the openings stay halted. Only
   the first stop of a position the grid has just opened is placed even then,
   because no stop is worse than a lost take-profit; the plan is read back
   afterwards. The grid names every stop it changes.
   If the venue keeps refusing the stop, the grid keeps trying, warns, and
   offers the trader to close the position; it does not close it unasked
   (BUG-1037, FEAT-1052, owner decision 2026-12-26).

6. **A live start needs the trader's limits, set.** The start, arming and
   every resume are refused, naming the missing one, unless all of these are
   configured: maximum leverage and maximum daily loss (FEAT-0013), automatic
   engagement on daily loss (FEAT-0526), and — new — a maximum budget per live
   grid and a maximum budget across all live grids. Cachy ships no default for
   any of them; unset means "no live grid", never "no limit". The grid's
   budget and leverage are checked against them. The total is reserved
   atomically before the first placement and released on failure, with one
   owner of live grids per device (one tab holds the lock), so two starts on
   one candle or in two tabs cannot both pass it.

7. **The venue's settings are checked, never changed.** A live start is
   refused unless the symbol is in isolated margin, the symbol's leverage on
   the account equals the grid's, and the account is in hedge mode: one-way
   netting would let an opposite order consume the grid's position, and the
   venue documents `tradeSide` for hedge mode only. Cachy changes no account
   setting. ADR-0027 point 8 applies: a manual position or order on the symbol
   and side refuses the start, and while the grid runs the order gate refuses a
   manual open or add there, because the venue keeps one position per side and
   the grid's stop would close the addition with it.

8. **The venue is the book; the runtime's view is a cache.** Fills come from
   the private `order` channel and are confirmed against the venue's order
   and position state, matched by the deterministic `clientId`. An id the venue accepted is not
   sent again; a slot's later orders carry a cycle suffix. After a socket
   gap, a restart, a refused request or a rate-limit answer, the runtime
   reconciles from the venue's REST state *before* it places anything;
   placements are throttled below the venue's limit. A partial fill is a fill
   of that size. An order the runtime cannot account for halts the grid's
   placements and is reported; it is never cancelled or adopted silently.
   A resting order that left the venue's pending list and whose detail the
   venue does not give is settled only on the trader's confirmation that it no
   longer rests: its trades are booked as filled, the rest counts as
   cancelled. Trades that cannot be read, name another order or prove less
   than was already booked settle nothing. Only the account that cached the
   order can settle it, never one the grid is not bound to, and a failed
   settlement or an account switch spends the confirmation.

9. **Openings rest as `POST_ONLY`; closes are reduce-only; cancels name the
   order.** ADR-0027 point 13 holds on the venue. A stop-out cancels exactly
   the grid's own resting orders by `clientId` (never `cancel-all`) and closes
   the grid's own position. Those cancels keep `origin: "bot"`: they are
   admitted by the same check as decision 4.

10. **Every live fill and close is journalled at once.** The runtime writes
    the journal entry itself (`origin: "bot"`, the grid's `botId`, not
    paper), so the daily-loss limit and its automatic engagement see a live
    grid's loss without waiting for a history sync.

11. **No human confirms inside a run.** A live start is refused while the
    confirmation policy (FEAT-0024) would ask per order for a placement,
    cancel or close the run needs; the start's own confirmation names the
    account, the budget, the venue stop and the limits in force.

12. **When the account stops executing, the grid stops opening.** On a switch
    away from its account, removed credentials or `account_unavailable`, the
    runtime cancels its resting openings by `clientId` while it still can,
    leaves the position and its venue stop in place, and reports the state.
    The switch waits for that at most 30 seconds, then happens and reports what
    may still rest. While a live grid runs on an account, the account cannot be
    removed, its keys cannot be edited while the grid is active or paused (a
    stopping grid must accept replacement keys), and a tab that does not run
    the grid refuses to switch away. A grid whose account no longer exists can
    be ended on the device only. A restored backup that changes the account or
    its keys is not intercepted.

13. **Live is opt-in and off by default**, in every edition: a live grid has
    no server dependency (ADR-0003).

14. **Live grid state stays on the device** (Class A, ADR-0001): document,
    account binding, runtime record, budget reservation and journal entries.
    Exchange credentials never leave it except as the signature of the
    trader's own request.

This amends ADR-0027 point 6 and its closing prohibition. Everything else in
ADR-0027 applies to a live grid as written.

## Consequences

### What this enables

- A trader can run a grid they tested on paper on their Bitunix account, as a
  derived copy whose lineage points at the paper version.
- A live position is never without a stop, whether or not Cachy runs.
- The limits FEAT-0013 and FEAT-0526 built are reused, and see live grid
  losses as they happen.

### What this costs

- A second runtime environment: venue-backed placement, fill intake,
  reconciliation, journal writes and a venue stop. That is the bulk of the
  work and the part most likely to be wrong, which is why FEAT-0879 ships in
  stages.
- The venue stop fires on the price alone; a grid's candle-based stop-out
  conditions are not replicated at the venue, so the backstop can close
  where the in-app rule would not have, or later than it.
- Five settings to fill before the first live start, and account settings
  the trader adjusts at Bitunix themselves.
- A live grid has its own hash and track record, apart from its paper
  ancestor.
- A Bitget trader waits for a second adapter.

### What is now forbidden

- A live grid order that skips `orderGate`, or an admission rule in the gate
  or trade service that does not check the stored account against the
  executing one and the readiness of decision 6 at approval time.
- A live position without a venue stop, or a live grid without a price stop.
- Widening a stop the trader tightened, or a change to a resting TP/SL plan
  that omits one of its legs or was not preceded by a fresh read, except the
  first stop of a new position as described in decision 5.
- A live start, arming or resume with any limit of decision 6 unset, or a
  default value shipped for one.
- Changing a venue account setting (leverage, margin mode, position mode)
  from Cachy.
- Resolving a live grid's account from the active account, binding it when a
  trigger fires, or storing it in the hashed document.
- Turning a paper grid into a live one in place; going live writes a copy.
- Placing an order after a socket gap, restart, refusal or rate-limit answer
  before reconciling with the venue.
- Cancelling, adopting or ignoring an order the runtime cannot account for;
  cancelling with `cancel-all`.
- A taker opening: openings are `POST_ONLY`.
- A live fill or close that reaches the daily-loss counter only through a
  history sync.

## Alternatives considered

- **Keep live grids behind FEAT-0035.** Rejected by the owner on 2026-12-04:
  it couples a trader-authored strategy to the autonomy question of M9.
- **Run live grids only while attended.** Rejected by the owner: a closed tab
  would leave a leveraged position without a stop.
- **Same hash for paper and live (level out of the hash).** Rejected by the
  owner: it empties `consequence_level` of meaning and needs a core change to
  every grid hash, while a derived copy keeps the lineage honest.
- **Set leverage and margin mode through the API.** Rejected by the owner:
  Cachy would change a real account's settings, with effects on manual
  trading on the same symbol.
- **A separate live-grid origin instead of narrowing BUG-0494.** Rejected: a
  new origin would need every provenance check re-audited; one narrowed rule
  in the gate is smaller and reviewable.
- **Grid-only limits, separate from FEAT-0013.** Rejected: two sets of limits
  that disagree is a worse failure than one set that is strict.
- **Ship sensible default limits.** Rejected: a limit the trader did not
  choose is a number Cachy chose with the trader's money.
- **Trust the socket alone.** Rejected: a missed push would leave the
  runtime placing against a book that no longer exists.
