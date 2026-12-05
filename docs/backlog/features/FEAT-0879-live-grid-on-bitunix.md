---
id: FEAT-0879
title: Run a grid on a Bitunix account inside the trader's own limits
type: feature
status: done
assignee: claude
branch: feat/live-grid-surfaces
priority: P2
milestone: none
editions: [community, pro, private]
area: execution
data_class: A
adr: ADR-0031
depends_on: [FEAT-0011, FEAT-0013, FEAT-0526, FEAT-0819, FEAT-0876]
size: XL
---

# FEAT-0879 — Run a grid on a Bitunix account inside the trader's own limits

## Problem

A grid runs only on the paper account (ADR-0027 point 6). A trader who has
tested a grid there cannot run it on their Bitunix account.

## Proposal

Implement [ADR-0031](../../adr/0031-a-live-grid-trades-one-account-inside-the-traders-own-limits.md)
in stages, each its own PR with human review:

1. **Settings and readiness.** Two new limits beside FEAT-0013's: maximum
   budget per live grid and across all live grids. A "live grids" opt-in, off
   by default. A pure readiness check that names every unset limit and every
   budget or leverage above a limit. No live path yet.
2. **Document, binding and refusals.** The core accepts `send` grids; "Run
   live" writes a derived copy; the account id is stored beside it at
   confirmation or arming. Start, arming and resume refuse with a named
   reason (decisions 2, 3, 5–7, 11). The gate and trade service admit a live
   grid intent only for its bound, executing account.
3. **Venue runtime.** A live `GridRuntimeEnvironment`: throttled placement
   through the trade service and the gate (`POST_ONLY` openings, reduce-only
   closes), fills from the private `order` channel matched by `clientId`, REST
   reconciliation before any placement after a gap, restart, refusal or
   rate-limit answer, the venue position stop at each first fill, journal
   writes per fill and close, the stop-out by `clientId`, the budget
   reservation with one owner tab, and registration of the gate's live grid
   admission (`createLiveGridAdmission`) with its `otherLiveBudgets` port.
   The stage also switches the book the runtime reads: `positions`, `orders`,
   `fills`, the cancel and close ports, and the slot-conflict check must read
   the venue's book for a live grid instead of the paper book, and a paper
   book reset must not touch a live grid's record.
4. **Surfaces.** The live start confirmation (account, budget, venue stop,
   limits in force); the bot lists show live grids only under their account
   (ADR-0028); the account-unavailable state.

## Progress

- Stage 1 shipped (#4751): the two budget limits, the opt-in (off by
  default) and the pure readiness check
  (`src/services/alertEngine/liveGridReadiness.ts`), shown in the risk
  settings. Nothing reads them yet; no live path exists.
- Stage 2 shipped (#4753): the core accepts `send`
  grids and refuses a live grid without a price stop on its losing side; the
  derived live copy (`deriveLiveGrid`); the account binding in the runtime
  record; the live start, arming and resume checks
  (`src/services/alertEngine/liveGrid.ts`) in the grid runtime; the gate's
  live grid admission and its transport counterpart. Production wires no
  live ports and registers no admission, so every live start is refused
  with `live-runtime-missing` until stage 3. The runtime no longer needs the
  paper book to tick or to stop: it runs while paper or an exchange account
  executes, and each grid's own account check decides.
- Stage 3a shipped (#4757): the building blocks — throttled placement, fill
  intake by `clientId`, the venue book and its slot check, the grid's
  actions at the venue, and the environment that reads them.
- Stage 3b shipped (#4758): the production wiring, after
  closing the stage 3 review's findings. The environment reads the venue's
  book on every call rather than once at init; the venue slot check runs at
  start and resume; a stop closes only after its cancels settled; a
  stop-out's close carries a grid `clientId` and is journalled at its entry;
  openings halt while the venue refuses the position stop; the OMS serves
  several order listeners; the book is reconciled from the venue (all pages
  of pending orders, order detail for the rest) before any placement; the
  live balance and the venue's fee replace the paper ones; a start holds a
  lock in this tab and Web Locks across tabs; fills carry the venue's
  average price, fee and fill time and are journalled once. The account's
  leverage and margin mode are read for the grid's own symbol, for the
  executing account only (formerly stage 3c). `alerts.svelte.ts` mounts
  the live environment (`liveGridWiring.ts`, `src/stores/liveGridMount.ts`)
  and registers the admission. The editor still saves every grid as
  `simulate`, so no surface makes a grid live before stage 4.
  The second review of the wiring added: the book reads itself at mount,
  after every private-socket gap and on a back-off, and stays owed when a
  read cannot account for a grid order; partial fills reach the grid as
  they happen; positions are read from the venue when the book is read; the
  venue stop is kept per position and at the run's current price, and is
  checked at the venue; a position the venue closed itself (its stop, a
  liquidation, a close by hand) is read back through its trades
  (`/api/sync` by `positionId`/`orderId`), journalled once and stops the
  run; a recovered market close is priced by its trades; a live grid's
  position is not imported again by the history sync; a refused price stop
  is fired again.
  A third pass over the branch added: the venue stop request carries what
  the order gate checks, goes out at the symbol's tick toward the position
  and is compared as sent; a live order is booked only by its new part,
  fill and fee marks persisted; an exit is followed per venue position and
  only from a current book; an opening's journal row is closed with its
  slot; the history sync leaves a running live grid's open side alone;
  trade history is paged by `skip`, a trade without a side counts only
  where the order, the grid leg or reduce-only proves it; positions read
  while paper or another account executes never reach the live OMS.
  A fourth pass found the live path not driven end to end and closed it:
  grid fills and live prices drive the runtime, a beat reads an owed book
  and places missing stops, an accepted order is listed from its answer;
  the venue side survives booking; openings go `POST_ONLY` and open-on-start
  is refused live; each opening is dated by a read of its own symbol; a
  refused request owes a read with a growing back-off; manual orders and the
  venue's own stop owe a read; only a Bitunix account is read, and only for
  a trader with live grids; a closed opening row no longer unmeasures the
  day; reload restore keeps the position id; stop-outs close only from a
  current book; the history sync skips a position a grid fill falls into; a
  resume refuses a side the grid holds nothing of.
- Decided (owner): no manual add to a side a running live grid holds; the
  order gate refuses it in every tab. An amendment raising the size of a
  resting order placed outside Cachy is not covered.
- Known gaps after stage 3b: a live grid's cancel carries no bot
  attribution (the audit shows it as manual); an order the venue no longer
  knows keeps the book owed and can stall the grid; the
  cumulative `fee` on the Bitunix order channel and the fee sign in the
  trade history are taken from the docs, not verified on a live account.
- Not verifiable on a live account for now, so the grid no longer depends on
  it: live grids need hedge mode, where `tradeSide`/`positionId` are
  documented, and an accepted `clientId` is never sent again (a cycle suffix
  per slot and leg). Whether the venue limits the id's length is not
  documented and not verified.
- Stage 4 shipped (#4759): the surfaces. "Run live"
  writes the `send` copy after a confirmation naming account, budget, venue
  stop and limits; the editor keeps a grid's consequence level; paper and
  live grids no longer count against each other's slots; a live grid is
  listed only under its own account and read against the venue book; leaving
  that account (switch, removal of the executing account, paper trading on)
  first withdraws its resting openings (decision 12), waiting at most 30 s.
  An account a live grid runs on cannot be removed, its keys are locked while
  the grid is active or paused, and a tab not running the grid refuses to
  switch. A grid whose account is gone can be ended on the device. A restored
  backup is not intercepted.
- Acceptance audit after stage 4: four criteria lacked their test (two starts
  against one total and a refused start, the private socket dropped mid-run,
  the venue stop with the runtime stopped, a live loss engaging the switch);
  the tests were added without a production change. Hedge mode being required
  for every live grid covers the neutral-grid clause.
- Follow-ups: [`BUG-0882`](../bugs/BUG-0882-live-grid-cancel-shows-as-manual.md),
  [`BUG-0883`](../bugs/BUG-0883-live-grid-stalls-on-an-order-the-venue-forgot.md).

## Acceptance criteria

Settings and readiness

- [x] A live start with any ADR-0031 decision 6 limit unset is refused, and
      the refusal names it; a test per limit
- [x] No default value ships for any of those limits
- [x] A grid budget above the per-grid limit, or one that takes all live
      grids above the total, is refused at start, arming and resume
- [x] Two live starts in one tick, and in two tabs, cannot both pass the
      total; a failed start releases its reservation

Document and binding

- [x] "Run live" writes a `send` copy with `derived_from_hash`; the paper grid
      and its hash are unchanged
- [x] The account id is stored beside the document, written at confirmation
      or arming; a triggered start never binds, and refuses with
      `account_unavailable` when its account is not executing
- [x] A live grid without a price stop is refused
- [x] A non-Bitunix live grid is refused with a named reason
- [x] A start is refused, with the setting named, when the symbol is not
      isolated margin, the account's symbol leverage differs from the grid's,
      or a neutral grid's account is not in hedge mode; no account setting is
      changed
- [x] A start is refused while the confirmation policy would ask per order
      for a placement, cancel or close the run needs

Gate and execution

- [x] Every live grid order passes `orderGate`, proven by a test that adds a
      bypassing path and fails
- [x] The gate refuses a live grid intent whose bound account is not the
      executing one, and an opening whose readiness fails at approval time;
      a close of a running live grid still passes
- [x] The kill switch stops new openings mid-run and lets closes and cancels
      through, without unwinding the position
- [x] Openings are `POST_ONLY`, closes reduce-only
- [x] Placements stay below the venue's rate limit; a rate-limit answer leads
      to reconciliation before the next placement

Venue truth

- [x] After a socket gap or restart, nothing is placed before reconciliation;
      a test drops the socket mid-run
- [x] Fills are matched by `clientId`; a partial fill books exactly its size
- [x] An order the runtime cannot account for halts placements and is neither
      cancelled nor adopted

Protection and stop-out

- [x] The first fill of each direction places the position stop at the grid's
      price stop on mark price; a failed or vanished venue stop halts
      openings and is reported
- [x] A test with the runtime stopped shows the position still carries the
      venue stop
- [x] A live stop-out cancels exactly the grid's resting orders by `clientId`
      and closes its own position; no manual order or position on the symbol
      is touched, and `cancel-all` is never sent
- [x] Switching away from the bound account, or removing its credentials,
      cancels the grid's resting openings and leaves position and venue stop
      in place

Journal and limits

- [x] Each live fill and close writes a journal entry (`origin: "bot"`, the
      grid's `botId`, not paper) at once; a test shows a live grid loss
      reaching the daily-loss counter and engaging the switch without a sync

General

- [x] German and English strings
- [x] Live grid state never leaves the device

## Out of scope

- Bitget and other venues (own item once Bitunix is proven).
- Changing venue account settings from Cachy.
- An agent that chooses grids (FEAT-0035).
- Changing paper behaviour.

## Links

- [ADR-0027](../../adr/0027-a-grid-bot-owns-an-order-set-and-its-position.md)
- [ADR-0028](../../adr/0028-a-bot-executes-against-one-account.md)
- [`FEAT-0013`](FEAT-0013-risk-limits-and-kill-switch.md)
- [`FEAT-0024`](FEAT-0024-confirmation-policy.md)
- [`FEAT-0526`](FEAT-0526-kill-switch-explained-and-configurable-in-settings.md)
- [`FEAT-0035`](FEAT-0035-autonomous-execution-agent.md)
