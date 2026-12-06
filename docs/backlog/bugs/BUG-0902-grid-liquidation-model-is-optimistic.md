---
id: BUG-0902
title: The liquidation gate models the path more favourably than the venue
type: bug
status: idea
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
