---
id: FEAT-0906
title: A live grid can open its start position on creation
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

# FEAT-0906 — A live grid can open its start position on creation

## Problem

'Open position on start' works in paper only. A live grid starts with an empty book, so the first levels wait for the price.

## Proposal

Place the start position on a live grid after an explicit confirmation that shows size, expected fill and fee. Needs its own ADR.

## Money consequence

Money: a market order on start at a taker fee and a slippage the trader should see before confirming.

## Acceptance criteria

- [ ] A test reproduces the problem and fails without the fix
- [ ] The test passes with the fix

## Out of scope

Everything not named in the proposal.

## Open questions

None yet. Found in the reconciliation of the grid implementation against `docs/RAG/Technische Architektur von Futures-Grid-Bots.md`.
