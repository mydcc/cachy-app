---
id: BUG-0900
title: A live grid does not notice auto-deleveraging or a delisting symbol
type: bug
status: in-progress
assignee: opencode
branch: fix/grid-adl-detection
priority: P1
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: ADR-0027
depends_on: []
---

# BUG-0900 — A live grid does not notice auto-deleveraging or a delisting symbol

## Problem

An ADL event or a delisting notice changes the position under the grid without a fill of its own. The grid keeps placing against a position it no longer holds.

## Proposal

Read the position against the grid's expected size on every reconcile; on a mismatch with no own fill, pause the grid and tell the trader. Stop on a delisting notice.

## Money consequence

Money: orders against a wrong position; unprotected exposure after the venue reduced it.

## Acceptance criteria

- [ ] A test reproduces the problem and fails without the fix
- [ ] The test passes with the fix

## Out of scope

Everything not named in the proposal.

## Open questions

None yet. Found in the reconciliation of the grid implementation against `docs/RAG/Technische Architektur von Futures-Grid-Bots.md`.

## State

Shipped: a live grid's position is watched against its own closes. A shortfall that no booked close explains and that stands for 15 s halts the run: openings are refused, its orders are withdrawn, it is paused with `stopReason: position_mismatch`, the trader gets a toast, and a resume is refused until the grid is stopped. The position is not flattened. A position that vanishes completely was already handled (venue exit explained from trades, run stopped).

Bitunix check: the position channel (`OPEN/UPDATE/CLOSE`, `qty`) carries no ADL or liquidation reason, so the quantity comparison is the only signal; Bitunix's tiered liquidation reduces positions by FOK orders without a fill of the grid's own (help center, "Liquidation Mechanism and Tiered Risk Limit"). No Bitunix ADL document was found.

Open: a delisting notice. An order on a symbol whose status is not `OPEN` is already refused by the order gate, so nothing is placed, but the grid is not paused visibly.
