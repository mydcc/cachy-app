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
depends_on: []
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

- **Where does per-run funding come from?** Bitunix states `funding` (total funding fee during the position) on pending and history positions and on the WebSocket `position` channel (`docs/bitunix-api/08_websocket.md`), and its `realizedPNL` excludes funding and trading fees (`docs/bitunix-api/05_position.md`). That is a cumulative position figure, not a per-run one: attributing it to one grid run needs a decision (read at start and end? what about partial reductions? settlements, whose interval is per contract: `fundingInterval` in `docs/bitunix-api/04_market.md`?).
- **Can the backtest model it?** The venue publishes funding *rates*; the amount actually settled per position is a different figure.
