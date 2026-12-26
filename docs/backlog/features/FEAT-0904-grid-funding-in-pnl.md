---
id: FEAT-0904
title: Grid PnL includes funding payments
type: feature
status: idea
priority: P2
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: ADR-0027
depends_on: [FEAT-0913, BUG-1014]
---

# FEAT-0904 — Grid PnL includes funding payments

## Problem

A grid holds positions across funding times. Its PnL shows fills and fees only, so a run that earns steps can lose to funding unseen.

## Proposal

Read funding settlements for the grid's symbol and window and show them in the run PnL and the backtest.

## Money consequence

Money: the trader judges a run on a figure that leaves out a real cost.

## Acceptance criteria

- [ ] A test reproduces the problem and fails without the fix
- [ ] The test passes with the fix

## Out of scope

Everything not named in the proposal.

## Open questions

Found in the reconciliation of the grid implementation against `docs/RAG/Technische Architektur von Futures-Grid-Bots.md`.

- **Where does per-run funding come from?** Bitunix states `funding` (total funding fee during the position) on pending and history positions and on the WebSocket `position` channel (`docs/bitunix-api/08_websocket.md`), and its `realizedPNL` excludes funding and trading fees (`docs/bitunix-api/05_position.md`; disproved live on 2026-12-26, BUG-1014). That is a cumulative position figure, not a per-run one: attributing it to one grid run needs a decision (read at start and end? what about partial reductions? settlements, whose interval is per contract: `fundingInterval` in `docs/bitunix-api/04_market.md`?).
- **Can the backtest model it?** The venue publishes funding *rates*; the amount actually settled per position is a different figure.

## State

Branch `feat/grid-position-funding` (#4837):

- The venue's cumulative `funding` is read from REST and the WebSocket onto the position, as its own line; absent stays unknown.
- A live run records it per position from its start (a start refuses a position already on the grid's side, so each is counted from its opening) and shows it on the grid row, apart from the PnL.
- The row shows "—" for a position that is unread, holds an opening the grid did not make, or whose trades do not add up to its size yet (opens less closes).
- "(incomplete)" marks a frozen row, or a closed position whose final figure is not read yet.
- A position opened and closed while the app was not running is not in the figure.
- Which sign means "paid" is not documented by the venue (live: positive is received, FEAT-0913); the figure is shown uncoloured.

#4838: the backtest states an estimate from the venue's funding history on its own line, not in the result (ADR-0033 amendment). Bitunix only.

Branch `feat/grid-closed-position-funding`: a position that closes while the run is going gets its final figure from the position history (by `positionId`). It counts once a second read a minute later repeats it and the trades add up again; one read runs at a time.

Branch `feat/grid-ended-run-funding`: an ended run of the executing account is still read on every beat, so a position closed by what also ended the run (its stop, a venue stop, a liquidation, a close by hand) gets its final figure. With paper trading off, the sidebar keeps an ended live run of the active account with funding as a row without controls. A history row is taken only if it states the position's side, an opening not before the run and, for an ended run, a last change not after its end (clock difference allowed: 5 minutes before the start, 1 minute after the end).

Still open:

- The figure is not written to the journal. Positive means received (FEAT-0913,
  2026-12-26), and the journal's cost figures would read it as paid, so it needs
  the sign flipped. The live `realizedPNL` includes fee and funding (BUG-1014);
  fix that first, or funding is booked twice.
- A new run or an arming replaces the figure.
- An ended run is read only while its account is executing and the app is open.
- A position still listed after the run ended keeps its last sampled figure for good; the row stays incomplete.
- An ended run's history reads stop after 12 per app start, its trade checks after 12 failures.
- A run that ended before its end was recorded is not finalised.
