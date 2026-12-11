---
id: FEAT-0908
title: Chart history loaded by scrolling back survives a reload
type: feature
status: idea
priority: P3
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: ADR-0027
depends_on: []
---

# FEAT-0908 — Chart history loaded by scrolling back survives a reload

## Problem

Candles the trader scrolled back to are lost on reload and fetched again.

## Proposal

Cache loaded candle ranges in IndexedDB (Class C data, never next to an identity).

## Money consequence

None on money.

## Acceptance criteria

- [ ] A test reproduces the problem and fails without the fix
- [ ] The test passes with the fix

## Out of scope

Everything not named in the proposal.

## Open questions

None yet. Found in the reconciliation of the grid implementation against `docs/RAG/Technische Architektur von Futures-Grid-Bots.md`.
