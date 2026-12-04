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

What already exists, so this ADR does not have to invent it:

- **The gate.** Every order passes `orderGate` (FEAT-0011). FEAT-0013
  registers the trader's limits (`registerRiskLimitCheck`,
  `src/services/rmsService.ts`) and the kill switch (`registerKillSwitch`),
  which blocks openings and lets closes and cancels through
  (`src/services/orderGate.ts`, `KillSwitchCheck`).
- **The account binding.** ADR-0028 decision 2 already says a `send` bot
  stores an explicit exchange account id *beside* its document, written once
  at arming and never re-resolved from the active account.
- **The venue.** Bitunix accepts `POST_ONLY` limits, one-way and hedge
  position modes (`src/services/exchange/bitunixCapabilities.ts`) and pushes
  private `order` and `position` updates (`src/services/bitunixWs.ts`,
  channel list).
- **The refusal.** `isGridPaperOnly` (`src/services/alertEngine/botAccount.ts`)
  makes every non-`simulate` grid fail with `level-not-supported`, and the
  trade service refuses a bot-origin request outside paper
  (`src/services/tradeService.ts`, BUG-0494).

What argues against it: a paper fill is synchronous and certain, a venue's
is neither. Orders fill partially, the socket drops, the venue answers late,
and the book the runtime reads is a copy. The paper runtime reads its book as
truth (`GridRuntimeEnv.positions/orders/fills`); a live one may not.

The owner decided on 2026-12-04: decouple live grids from FEAT-0035, start
with Bitunix, and refuse a live start unless the trader has set the limits
listed below.

## Decision

1. **A live grid is a grid at `consequence_level: "send"`, not an agent.** It
   is decided here, not by FEAT-0035. FEAT-0035 keeps the question of a
   strategy nobody authored.

2. **It trades exactly one exchange account, stored beside the document.**
   As ADR-0028 decision 2: the account id is written once, when the trader
   confirms the live start, and is never read from the active account. The
   document and its hash do not carry it. A grid whose account is not the
   executing one reads `account_unavailable` and places nothing.

3. **Bitunix first.** A live grid on any other venue is refused with a named
   reason until that venue has its own adapter and passes the same
   conformance tests.

4. **Every order goes through the gate, as the trader's own would.** No bot
   path, no latency exception. FEAT-0013's limits and kill switch apply
   unchanged; the switch stops new openings mid-run and lets the grid's
   closes and cancels through. It does not unwind the position.

5. **A live start needs the trader's limits, set.** The start is refused,
   naming the missing one, unless all of these are configured:
   - maximum leverage and maximum daily loss (FEAT-0013),
   - the kill switch's automatic engagement on daily loss (FEAT-0013),
   - **new:** a maximum budget per live grid, and a maximum budget across all
     live grids together.

   Cachy ships no default value for any of them. An unset limit means "no
   live grid", never "no limit". The grid's own budget and leverage are
   checked against them at start and at every resume.

6. **The venue is the book; the runtime's view is a cache.** Fills come from
   the private `order` channel and are confirmed against the venue's order
   and position state. After a socket gap, a restart or a refused request,
   the runtime reconciles from the venue's REST state *before* it places
   anything. A partial fill is a fill of that size. An order the runtime
   cannot account for stops the grid's placements and says so; it is never
   cancelled or adopted silently.

7. **Openings rest as `POST_ONLY`; closes are reduce-only.** ADR-0027
   point 13 holds on the venue: an opening that would take liquidity is
   refused by the venue rather than filled at a worse price.

8. **Live is opt-in and off by default.** A setting enables live grids at
   all; a live start asks for an explicit confirmation that names the
   account, the budget and the limits in force.

9. **Live grid state stays on the device** (Class A, ADR-0001): document,
   account binding, runtime record and decision log. Exchange credentials
   never leave it except as the signature of the trader's own request.

This amends ADR-0027 point 6. Everything else in ADR-0027 applies to a live
grid as written.

## Consequences

### What this enables

- A trader can run the grid they tested on paper on their Bitunix account,
  with the same document, the same hash and the same refusals.
- The limits FEAT-0013 built are reused instead of a second, grid-only set
  being invented.

### What this costs

- A second runtime environment: venue-backed placement, fill intake from the
  socket and REST reconciliation. That is the bulk of the work and the part
  most likely to be wrong, which is why the item ships in stages.
- Two new settings, and a start that refuses until the trader has filled
  five fields. That is deliberate friction.
- A Bitget trader waits for a second adapter.
- Behaviour that paper cannot rehearse: partial fills, venue refusals,
  socket gaps. The tests have to simulate them.

### What is now forbidden

- A live grid order that bypasses `orderGate`, or a bot-origin exception in
  the gate or the trade service that only grids use.
- A live start with any limit of decision 5 unset, or a default value shipped
  for one.
- Resolving a live grid's account from the active account, or storing it in
  the hashed document.
- Placing an order after a socket gap or restart before reconciling with the
  venue.
- Cancelling, adopting or ignoring an order the runtime cannot account for.
- A taker opening: openings are `POST_ONLY`.
- A live grid on a venue other than Bitunix before that venue's adapter
  passes the conformance tests.

## Alternatives considered

- **Keep live grids behind FEAT-0035.** Rejected by the owner on 2026-12-04:
  it couples a trader-authored strategy to the autonomy question of M9.
- **Grid-only limits, separate from FEAT-0013.** Rejected: two sets of limits
  that disagree is a worse failure than one set that is strict.
- **Ship sensible default limits.** Rejected: a limit the trader did not
  choose is a number Cachy chose with the trader's money.
- **Trust the socket alone.** Rejected: a missed push would leave the
  runtime placing against a book that no longer exists.
- **Bitunix and Bitget at once.** Rejected for the first stage: twice the
  conformance surface before one venue is proven.
