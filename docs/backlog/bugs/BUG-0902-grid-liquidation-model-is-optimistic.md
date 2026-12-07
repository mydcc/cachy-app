---
id: BUG-0902
title: The liquidation gate models the path more favourably than the venue
type: bug
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: ADR-0027
depends_on: []
---

# BUG-0902 — The liquidation gate models the path more favourably than the venue

## Problem

The path liquidation ignores part of what the venue charges (funding, taker fees on the way, cross-margin effects), so a start can clear the gate and still liquidate before the stop.

## Proposal

List each venue term the model leaves out, include the ones that move the result, and state the rest on the gate's output.

## Money consequence

Money: a start the gate called safe liquidates before its stop.

## Acceptance criteria

- [ ] A test reproduces the problem and fails without the fix
- [ ] The test passes with the fix

## Out of scope

Everything not named in the proposal.

## Open questions

None yet. Found in the reconciliation of the grid implementation against `docs/RAG/Technische Architektur von Futures-Grid-Bots.md`.

## State

Checked against Bitunix's "Forced Liquidation in Futures Trading and Its Calculation Rules": its formula (`entry × [1 − (margin − notional × MMR) / notional]`) is the one the model uses, and the example excludes fees and funding. Changed: the liquidating close's fee now counts (`P = (cost − M) / (Q·(1 − MMR − f))`, short mirrored), so a start that only the close fee pushes before its stop is refused. Stated on every gate verdict (`unmodelled`): `funding` (accrues over the run), `tier-per-fill` (one maintenance rate for the ladder's total notional), `partial-reduction` (the venue's tiered reductions before a full liquidation). Not built: showing that list in the editor.
